import { rowsOf, project } from '../../../../domain/primitives.mjs';
import monitorHis from '../shared/monitor-his.mjs';

const analogSta = monitorHis.methods.find((method) => method.action === 'analog-sta');

const DEFAULT_GAS_EXTERNAL_QUERY_URL = 'http://82.157.111.245:8000/api/application/prompt/stream';
const DEFAULT_GAS_PREDICTION_SERVICE_URL = 'http://123.184.7.235:7000';
const text = (value) => String(value ?? '').trim();
const numeric = (value) => value === null || value === undefined || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const usableHistory = (row) => {
  const status = numeric(row.ValueStatusId ?? row.status ?? row.AlarmLevel);
  // 旧上游正常历史也可能 ValueValid=0，有效性以值状态/报警状态为准。
  return text(row.ValueTime) && numeric(row.Value) !== null && !(status !== null && [2, 3, 4, 5, 110, 200, 230].includes(status));
};
const rounded = (value, digits = 3) => Number(value.toFixed(digits));
const predictionStats = (predictions, remote, thresholds) => {
  const values = predictions.map((row) => numeric(row.prediction)).filter((value) => value !== null);
  if (!values.length) return {};
  const maximum = Math.max(...values), minimum = Math.min(...values), net = rounded(values.at(-1) - values[0]);
  return {
    max: numeric(remote.max) ?? rounded(maximum), min: numeric(remote.min) ?? rounded(minimum),
    avg: numeric(remote.avg) ?? rounded(values.reduce((sum, value) => sum + value, 0) / values.length),
    range: rounded(maximum - minimum), trend: remote.trend || (values.at(-1) > values[0] ? '上升' : '下降'),
    safety_status: (numeric(remote.max) ?? maximum) >= thresholds.alarm ? '报警风险' : (numeric(remote.max) ?? maximum) >= thresholds.warning ? '预警关注' : '安全',
    net_change: net, minute_rate: rounded(net / values.length), thresholds,
  };
};
const id = (value, name, optional = true) => {
  if (optional && (value === undefined || value === null || value === '')) return undefined;
  if (!/^[1-9]\d*$/.test(text(value))) throw new Error(`${name} 须为正整数 Id`);
  return Number(value);
};
const time = (value, name, required = false) => {
  const raw = text(value);
  if (!raw) { if (required) throw new Error(`${name} 必填`); return undefined; }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(raw);
  if (!match) throw new Error(`${name} 时间格式无效`);
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? 0));
  const date = new Date(year, month - 1, day, hour, minute, second);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second) throw new Error(`${name} 时间格式无效`);
  return raw.replace('T', ' ');
};

const post = async (url, body, timeout = 60000, accept = 'application/json, text/event-stream') => {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`外部服务 HTTP ${response.status}`);
  return response;
};
const predictionRows = (payload) => {
  const source = payload.predictions ?? payload.data?.predictions ?? [];
  return source.map((item) => ({ time: item.time ?? item.timestamp, prediction: item.prediction ?? item.value ?? item.val, lower_bound: item.lower_bound ?? item.lower, upper_bound: item.upper_bound ?? item.upper }));
};
const externalRows = async (url, question) => {
  const rawQuestion = text(question), prompt = rawQuestion.startsWith('瓦斯分院') ? rawQuestion : `瓦斯分院：${rawQuestion}`;
  const response = await post(url, { prompt, appId: 'smart_router', parameters: {} }, 300000, 'text/event-stream'), raw = await response.text();
  let answer = '';
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    try {
      const event = JSON.parse(line.slice(5).trim()), data = event.data;
      if (event.eventType === 'INTENT_PROCESSING_PROGRESS' && event.outputType === 'LLM_STREAM') answer += data?.text ?? '';
      if (['INTENT_PROCESSING_COMPLETE', 'COMPLETE'].includes(event.eventType)) answer = data?.finalResult ?? data?.answer ?? data?.text ?? answer;
    } catch { /* 忽略不完整 SSE 行 */ }
  }
  return [{ answer }];
};

export default { domain: 'gas', methods: [
  {
    action: 'point-trend-warning', desc: '查询趋势预警和波动异常，不能与实时报警混算。', url: '/Monitor/MReal/GetPointTrendWarningData',
    mapParams: (p = {}) => ({ unitId: id(p.unitId, 'unitId'), subSysId: id(p.subSysId, 'subSysId'), isReal: true, mValueTypeId: id(p.valueTypeId ?? p.mValueTypeId, 'valueTypeId'), type: Number(p.type ?? 5), status: -1, sTime: time(p.startDate, 'startDate'), eTime: time(p.endDate, 'endDate'), mTypes: '' }),
    transform: (data) => project(rowsOf(data), ['PointId', 'UnitId', 'SubSysId', 'PointCode', 'Code', 'PointName', 'Name', 'ValueTypeId', 'ValueTypeName', 'Value', 'ShowText', 'Unit', 'ValueTime', 'StatusId', 'AlarmLevel', 'StatusTxt', 'WarningType', 'TypeName', 'ADesc', 'ReasonDes'], 500),
  },
  {
    action: 'point-chart-data', desc: '查询数字 PointId 的原始历史曲线，供预测和报警核查。', url: '/Base/Dev_HisRecord/QueryChartData',
    mapParams: (p = {}) => {
      const pointIds = text(Array.isArray(p.pointIds) ? p.pointIds.join(',') : p.pointIds ?? p.pointId);
      if (!pointIds || pointIds.split(',').some((item) => !/^[1-9]\d*$/.test(item.trim()))) throw new Error('pointIds 须为数字 PointId');
      const startDate = time(p.startDate ?? p.beginTime, 'startDate', true), endDate = time(p.endDate ?? p.endTime, 'endDate', true);
      if (Date.parse(startDate.replace(' ', 'T')) >= Date.parse(endDate.replace(' ', 'T'))) throw new Error('开始时间须早于结束时间');
      return { unitId: id(p.unitId, 'unitId'), pointIds, beginTime: startDate, endTime: endDate, isFilterRepeatRecord: p.filterRepeat === true };
    },
    transform: (data) => project(rowsOf(data), ['UnitId', 'SubSysId', 'PointId', 'Code', 'Name', 'Value', 'ShowText', 'Unit', 'ValueTime', 'ValueStatusId', 'ValueStatusName', 'DevStatusId', 'DevStatusName', 'AlarmLevel', 'ValueValid'], 10000),
  },
  {
    action: 'device-adjustment', desc: '按真实 DeviceId 查询瓦斯设备调校；无记录不等于设备正常。', url: '/Base/GasInspect_DeviceAdjustInfo/Query',
    mapParams: (p = {}) => {
      const ids = text(p.deviceId ?? p.deviceIds ?? p.ids);
      if (!ids || ids.split(',').some((item) => !/^[1-9]\d*$/.test(item.trim()))) throw new Error('deviceId 须为数字设备 Id');
      const status = p.status === undefined || p.status === null || p.status === '' ? undefined : Number(p.status);
      if (status !== undefined && ![0, 1, 2].includes(status)) throw new Error('status 只能为0/1/2');
      return { unitId: id(p.unitId, 'unitId'), ids, models: '', filterText: text(p.keyword), status };
    },
    transform: (data) => project(rowsOf(data), ['Id', 'UnitId', 'DeviceId', 'DeviceName', 'PointId', 'PointCode', 'InstallAddr', 'LastAdjustTime', 'Timeout', 'Status', 'StatusName', 'Result', 'RealValue', 'StdValue', 'Remark'], 500),
  },
  {
    action: 'methane-correlation', desc: '按同时间窗计算甲烷测点相关性和样本滞后，不作因果推断。', url: '/Monitor/MHis/GetStaRecord',
    mapParams: (p = {}) => analogSta.mapParams(p),
    transform: (data) => {
      const rows = rowsOf(data), ids = [...new Set(rows.map((row) => row.PointId))], pairs = [];
      const align = (left, right) => {
        const other = new Map(right.map((row) => [text(row.StaTime ?? row.StaIndexTxt), numeric(row.AvgValue)]));
        return left.flatMap((row) => {
          const time = text(row.StaTime ?? row.StaIndexTxt), x = numeric(row.AvgValue), y = other.get(time);
          return time && x !== null && y !== undefined && y !== null && Number.isFinite(y) ? [{ time, x, y }] : [];
        }).sort((a, b) => a.time.localeCompare(b.time));
      };
      const pearson = (items) => {
        if (items.length < 2) return null;
        const mx = items.reduce((a, b) => a + b.x, 0) / items.length, my = items.reduce((a, b) => a + b.y, 0) / items.length;
        let numerator = 0, dx = 0, dy = 0;
        for (const item of items) { const x = item.x - mx, y = item.y - my; numerator += x * y; dx += x * x; dy += y * y; }
        return dx && dy ? numerator / Math.sqrt(dx * dy) : null;
      };
      for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) {
        const left = rows.filter((row) => row.PointId === ids[i]), right = rows.filter((row) => row.PointId === ids[j]), joined = align(left, right), result = { leftPointId: ids[i], rightPointId: ids[j], alignedCount: joined.length, pearson: pearson(joined), bestLagSamples: null, bestCrossCorrelation: null };
        if (joined.length >= 24) {
          let best = null;
          for (let lag = -12; lag <= 12; lag += 1) {
            const x = lag > 0 ? joined.slice(0, -lag) : lag < 0 ? joined.slice(-lag) : joined;
            const y = lag > 0 ? joined.slice(lag) : lag < 0 ? joined.slice(0, lag) : joined;
            const shifted = x.map((item, index) => ({ x: item.x, y: y[index].y }));
            if (shifted.length < 24) continue;
            const value = pearson(shifted);
            if (value !== null && (!best || Math.abs(value) > Math.abs(best.value) || Math.abs(value) === Math.abs(best.value) && Math.abs(lag) < Math.abs(best.lag))) best = { lag, value };
          }
          if (best && Math.abs(best.value) >= 0.3 && Math.abs(best.lag) !== 12) { result.bestLagSamples = best.lag; result.bestCrossCorrelation = best.value; }
        }
        pairs.push(result);
      }
      return { total: pairs.length, returned: pairs.length, truncated: false, rows: pairs };
    },
  },
  {
    action: 'gas-emission', desc: '按回风减进风的同期甲烷与风速计算瞬时和累计涌出量。', url: '/Monitor/MHis/GetStaRecord',
    mapParams: (p = {}) => analogSta.mapParams(p),
    transform: (data, p = {}) => {
      const rows = rowsOf(data), areaReturn = Number(p.areaReturn), rawAreaIntake = p.areaIntake;
      const areaIntake = rawAreaIntake === undefined || rawAreaIntake === null || rawAreaIntake === '' || Number(rawAreaIntake) === 0 ? areaReturn : Number(rawAreaIntake);
      if (!(areaReturn > 0 && areaIntake > 0)) throw new Error('巷道断面积必须大于0');
      const times = [...new Set(rows.map((row) => text(row.StaTime ?? row.StaIndexTxt)).filter(Boolean))].sort(), curve = [];
      for (const time of times) {
        const at = rows.filter((row) => text(row.StaTime ?? row.StaIndexTxt) === time), value = (pointId) => Number(at.find((row) => String(row.PointId) === String(pointId))?.AvgValue);
        const cr = value(p.returnPointId), wind = value(p.windPointId), ci = p.intakePointId ? value(p.intakePointId) : 0;
        if (![cr, wind, ci].every(Number.isFinite)) continue;
        const rawRate = wind * areaReturn * 60 * cr / 100 - wind * areaIntake * 60 * ci / 100;
        curve.push({ time, rawRate, rate: Math.max(0, rawRate), excludedNegative: rawRate < 0 ? 1 : 0 });
      }
      let total = 0;
      for (let i = 0; i < curve.length; i += 1) { const minutes = i ? Math.min(15, Math.max(0, (Date.parse(curve[i].time.replace(' ', 'T')) - Date.parse(curve[i - 1].time.replace(' ', 'T'))) / 60000)) : 5; total += curve[i].rate * minutes; curve[i].cumulative = total; }
      return { total: curve.length, returned: curve.length, truncated: false, rows: curve, stats: { totalEmissionM3: total, excludedNegativeSampleCount: curve.filter((row) => row.excludedNegative).length, areaReturn, areaIntake, relativeEmission: Number(p.production) > 0 ? total / Number(p.production) : null } };
    },
  },
  {
    action: 'sensor-prediction', desc: '用真实历史曲线调用受信时序预测服务；默认使用旧版地址，可由受信环境变量覆盖。', url: '/Base/Dev_HisRecord/QueryChartData',
    mapParams: (p = {}) => ({ ...p, isFilterRepeatRecord: false }),
    fetch: async (fetchData, p = {}) => {
      const base = (text(process.env.GAS_PREDICTION_SERVICE_URL) || text(process.env.PREDICTION_SERVICE_URL) || DEFAULT_GAS_PREDICTION_SERVICE_URL).replace(/\/$/, '');
      const history = await fetchData('/Base/Dev_HisRecord/QueryChartData', { unitId: p.unitId, pointIds: p.pointIds, beginTime: p.beginTime, endTime: p.endTime, isFilterRepeatRecord: false });
      if (history.error) return history;
      const source = rowsOf(history.data).filter(usableHistory).map((row) => ({ time: text(row.ValueTime), val: numeric(row.Value) }));
      const minimum = p.modelId === 'timer' ? 101 : p.modelId === 'arima' ? 37 : 61;
      if (source.length < minimum) throw new Error(`有效数据不足：当前${source.length}个有效历史点，至少需要${minimum}个`);
      const response = await post(base + '/timeseries/api/predict_direct', { data: source, model_id: p.modelId ?? 'sundial', forecast_length: Number(p.horizonMinutes ?? 30) });
      const payload = await response.json(), predictions = predictionRows(payload);
      const thresholds = { warning: numeric(p.warningThreshold) ?? 0.5, alarm: numeric(p.alarmThreshold) ?? 0.8, powerCut: numeric(p.powerCutThreshold) ?? 1 };
      return { data: { predictions, history: source.slice(-60).map((row) => ({ time: row.time, value: row.val })), stats: predictionStats(predictions, payload.stats ?? payload.data?.stats ?? {}, thresholds), model: payload.model ?? p.modelId ?? 'sundial' } };
    },
    transform: (data) => ({ total: data.predictions.length, returned: data.predictions.length, truncated: false, rows: data.predictions, history: data.history, stats: data.stats, model: data.model }),
  },
  {
    action: 'external-query', desc: '调用受信旧外部瓦斯问答服务并保留原始回答；默认使用旧版地址，可由受信环境变量覆盖。', url: '/external/gas-warning-qa', method: 'POST',
    fetch: async (_fetchData, p = {}) => {
      const endpoint = text(process.env.GAS_EXTERNAL_QUERY_URL) || DEFAULT_GAS_EXTERNAL_QUERY_URL;
      if (!text(p.question)) throw new Error('question 必填');
      return { data: await externalRows(endpoint, p.question) };
    },
    transform: (data) => ({ total: data.length, returned: data.length, truncated: false, rows: data }),
  },
] };
