import { z } from 'zod';
import { completeTable } from '../disaster/safety-situation.mjs';
import alarm from '../shared/alarm.mjs';
import realtime from '../shared/mreal.mjs';
import prediction from './prediction.mjs';
const id = z.union([z.number().int().positive().safe(), z.string().regex(/^[1-9]\d*$/).refine(value => Number.isSafeInteger(Number(value)))]);

export default { domain: 'gas', methods: [
  {
    action: 'mine-monitoring-summary',
    url: '/internal/gas/mine-monitoring-summary',
    method: 'POST',
    desc: '汇总全矿甲烷监测的实时状态、浓度区间分布与趋势波动，返回按点号去重的异常明细。',
    input: { unitId: id },
    params: { unitId: '必填，已核验的单个煤矿 ID' },
    returns: { stats: '状态、浓度分布和缺测统计', rows: '按点号去重的异常明细', sourceSummary: '实时和趋势各自的范围与完整性' },
    modelProjection: { snapshotOnly: ['tables'] },
    async fetch(fetchData, { unitId }) {
      const pointRealtime = realtime.methods.find(({ action }) => action === 'point-realtime');
      const pointTrend = prediction.methods.find(({ action }) => action === 'point-trend-warning');
      const safetyMonitor = 1001;
      const methane = 10101;
      const scope = { unitId: Number(unitId), subSysId: safetyMonitor };
      const inScope = row => matches(row.UnitId, unitId) && matches(row.SubSysId, safetyMonitor) && matches(row.ValueTypeId ?? row.MValueTypeId, methane);
      const [current, trend] = await Promise.all([
        readSource(fetchData, pointRealtime, '环境甲烷实时监测', pointRealtime.mapParams({ ...scope, mValueTypeId: methane, sLevel: -1, devicePropImportance: '0,1,2,3' }), inScope, row => recordTime(row.ValueTime)),
        readSource(fetchData, pointTrend, '环境甲烷趋势波动', pointTrend.mapParams({ ...scope, valueTypeId: methane, type: 5 }), inScope, row => recordTime(row.ATime) ?? recordTime(row.ValueTime)),
      ]);
      if ([current, trend].every(({ source }) => source.status === 'failed')) {
        return { error: 'gas_monitoring_sources_failed', message: '甲烷实时和趋势来源均查询失败', sourceSummary: { realtime: current.source, trend: trend.source } };
      }
      return { data: { current, trend } };
    },
    transform({ current, trend }) {
      const labels = { alarm: '瓦斯报警', warning: '瓦斯超限预警', powerCut: '瓦斯断电', offline: '通讯断线', fluctuation: '瓦斯波动异常' };
      const statusRank = ['alarm', 'powerCut', 'warning', 'offline', 'fluctuation'];
      const bins = [
        ['0%-0.1%', 0, 0.1], ['0.1%-0.2%', 0.1, 0.2], ['0.2%-0.3%', 0.2, 0.3],
        ['0.3%-0.5%', 0.3, 0.5], ['0.5%-0.8%', 0.5, 0.8], ['0.8%-1.0%', 0.8, 1],
        ['1.0%-1.5%', 1, 1.5], ['1.5%-2.0%', 1.5, 2], ['2.0%-10.0%', 2, 10],
      ];
      const abnormalColumns = [
        { field: 'pointCode', label: '点号', importance: 'normal' },
        { field: 'address', label: '地址', importance: 'normal' },
        { field: 'displayValue', label: '值', importance: 'normal' },
        { field: 'reason', label: '异常原因', importance: 'normal' },
      ];

      const statuses = Object.fromEntries(statusRank.map(status => [status, new Set()]));
      const latest = new Map();
      const abnormal = new Map();
      const fluctuations = new Map();
      let missingCode = 0;
      let missingTrendCode = 0;
      for (const row of current.rows) {
        const pointCode = text(row.Code);
        if (!pointCode) {
          missingCode++;
          continue;
        }
        const key = pointCode.toUpperCase();
        const time = recordTime(row.ValueTime);
        const level = number(row.AlarmLevel);
        const status = statusByLevel[level];
        const invalidReading = [false, 0, '0', 'false'].includes(row.ValueValid);
        const value = level === 200 || level === 999 || number(row.ValueStatusId) === 0 || invalidReading
          ? null : measurement(row, 'Value');
        if (!latest.has(key) || (time ?? '') > (latest.get(key).time ?? '')) latest.set(key, { value, time });
        if (!status) continue;
        statuses[status].add(key);
        const prior = abnormal.get(key);
        if (!prior || statusRank.indexOf(status) < statusRank.indexOf(prior.status)
            || (status === prior.status && (time ?? '') > (prior.time ?? ''))) {
          abnormal.set(key, {
            pointCode, address: text(row.Name || row.SName || row.DevAddrName || row.AddrTagName), value, unit: methaneUnit, status, time,
            reason: text(row.StatusTxt || row.ValueStatusName) || labels[status],
          });
        }
      }
      for (const row of trend.rows) {
        if (number(row.StatusId) !== 210) continue;
        const pointCode = text(row.PointCode || row.Code);
        if (!pointCode) {
          missingTrendCode++;
          continue;
        }
        const key = pointCode.toUpperCase();
        const time = recordTime(row.ATime) ?? recordTime(row.ValueTime);
        statuses.fluctuation.add(key);
        if (!fluctuations.has(key) || (time ?? '') > (fluctuations.get(key).time ?? '')) {
          fluctuations.set(key, {
            pointCode, address: text(row.PointName || row.Name || row.SName), value: measurement(row, 'Value'),
            unit: methaneUnit, status: 'fluctuation', time, reason: text(row.ADesc || row.ReasonDes) || labels.fluctuation,
          });
        }
      }
      for (const [key, point] of fluctuations) {
        const prior = abnormal.get(key);
        abnormal.set(key, { ...(prior ?? point), fluctuationReason: point.reason });
      }
      const rows = [...abnormal.values()]
        .sort((a, b) => statusRank.indexOf(a.status) - statusRank.indexOf(b.status) || a.pointCode.localeCompare(b.pointCode))
        .map(({ status, reason, fluctuationReason, ...row }) => {
          const statusText = labels[status];
          const cause = status === 'fluctuation' || reason === statusText ? reason : `${statusText}（${reason}）`;
          return {
            ...row, displayValue: percent(row.value), status: statusText, isFluctuation: Boolean(fluctuationReason), fluctuationReason,
            reason: status !== 'fluctuation' && fluctuationReason ? `${cause}；同时波动：${fluctuationReason}` : cause,
            valueSource: status === 'fluctuation' ? '趋势记录' : '实时记录',
          };
        });

      const distribution = bins.map(([range]) => ({ range, count: 0 }));
      let missingValues = 0;
      let outOfRange = 0;
      for (const { value } of latest.values()) {
        const bucket = value === null ? -1 : bins.findIndex(([, min, max]) => value >= min && value < max);
        if (value === null) missingValues++;
        else if (bucket < 0) outOfRange++;
        else distribution[bucket].count++;
      }
      const statusCounts = Object.fromEntries(Object.entries(statuses).map(([status, keys]) => {
        const source = status === 'fluctuation' ? trend : current;
        return [status, source.source.complete || keys.size ? keys.size : null];
      }));
      const distributionComplete = current.source.complete && missingCode === 0;
      const source = { ...current.source, complete: distributionComplete };
      const truncated = !distributionComplete || !trend.source.complete || missingTrendCode > 0;
      const currentKnown = current.source.complete || latest.size > 0;
      const highest = Math.max(...distribution.map(row => row.count));
      return {
        total: rows.length, rows, columns: abnormalColumns, truncated,
        displayNote: truncated ? '表中只列出本次已核实的异常测点。' : '',
        stats: {
          statusCounts,
          abnormalCount: !truncated || rows.length ? rows.length : null,
          pointCount: currentKnown ? latest.size : null,
          validValues: currentKnown ? latest.size - missingValues - outOfRange : null,
          missingValues: currentKnown ? missingValues : null, outOfRange: currentKnown ? outOfRange : null,
          missingCode, missingTrendCode, distribution: currentKnown ? distribution : null,
          leadingRanges: currentKnown ? distribution.filter(row => highest > 0 && row.count === highest).map(row => row.range) : null,
        },
        sourceSummary: { realtime: current.source, trend: trend.source },
        attachments: [{ dataset: 'table:0', title: '瓦斯实时值分布', exportable: distributionComplete && distribution.some(row => row.count > 0) }],
        tables: [{ title: '瓦斯实时值分布', total: distribution.length, rows: distribution, source }],
      };
    },
  },
  {
    action: 'point-anomaly-history',
    url: '/internal/gas/point-anomaly-history',
    method: 'POST',
    desc: '查询单一甲烷测点最近30天或指定时段的报警、断电及预警记录，汇总已知时长和峰值。',
    input: { unitId: id, pointId: id, startDate: z.string().optional(), endDate: z.string().optional() },
    params: {
      unitId: '必填，已核验的单个煤矿 ID', pointId: '必填，已唯一定位的甲烷测点 PointId',
      startDate: '北京时间开始日期或时刻，省略则从结束边界向前推 30 天',
      endDate: '北京时间结束日期或时刻，纯日期含全天，省略则截至查询时刻',
    },
    returns: { stats: '报警、断电及预警次数，已知累计秒数和峰值', window: '实际查询区间', rows: '按开始时间倒序的异常明细' },
    async fetch(fetchData, args) {
      const alarmDetail = alarm.methods.find(({ action }) => action === 'alarm-detail');
      const dayMs = 86_400_000;
      function historyRequest({ unitId, pointId, startDate, endDate }, now = Date.now()) {
        const end = endDate === undefined ? null : beijingDate(endDate, 'endDate');
        const endTime = end ? end.timestamp + (end.dayOnly ? dayMs : 0) : Math.floor(now / 1000) * 1000 + 8 * 3_600_000;
        const start = startDate === undefined ? null : beijingDate(startDate, 'startDate');
        if (start && start.timestamp >= endTime) throw new Error('开始时间须早于结束时间');
        return alarmDetail.mapParams({
          unitId, pointId, startDate: start?.date ?? clockTime(endTime - 30 * dayMs),
          endDate: end?.date ?? clockTime(endTime),
        });
      }

      let params;
      try {
        params = historyRequest(args);
      } catch (error) {
        return { error: 'invalid_action_params', message: error.message };
      }
      const inScope = row => matches(row.UnitId, args.unitId) && matches(row.PointId, args.pointId);
      const result = await readSource(fetchData, alarmDetail, '甲烷测点历史异常记录', params, inScope, row => recordTime(row.STime));
      if (result.source.status === 'failed') return { error: result.source.reason, message: '测点历史异常查询失败', sourceSummary: result.source };
      const { bTime, eTime } = params;
      return { data: { result, window: { bTime, eTime, timezone: 'Asia/Shanghai' } } };
    },
    transform({ result, window }) {
      const historyThreshold = { alarm: 'Alarm', warning: 'Warn', powerCut: 'Cut' };
      const historyTypes = { alarm: '报警', warning: '预警', powerCut: '断电' };
      const historyColumns = [
        { field: 'startTime', label: '日期时间', importance: 'normal' },
        { field: 'type', label: '类型', importance: 'normal' },
        { field: 'durationSeconds', label: '持续/s', importance: 'normal' },
        { field: 'displayPeak', label: '峰值', importance: 'normal' },
        { field: 'reason', label: '归因', importance: 'normal' },
      ];

      const counts = { alarm: 0, powerCut: 0, warning: 0 };
      let durationSeconds = 0;
      let missingDuration = 0;
      let peakValue = null;
      let normal = 0;
      let missingMonitoring = 0;
      let unclassified = 0;
      const rows = [];
      for (const row of result.rows) {
        const level = number(row.AlarmLevel);
        const status = statusByLevel[level];
        if (!Object.hasOwn(counts, status)) {
          const valueStatus = number(row.ValueStatusId);
          if (valueStatus === 0 || [200, 999].includes(level)) missingMonitoring++;
          else if (valueStatus === 1 || level === 201) normal++;
          else unclassified++;
          continue;
        }
        counts[status]++;
        const duration = number(row.ExTime);
        const peak = measurement(row, 'MaxValue');
        if (duration === null || duration < 0) missingDuration++;
        else durationSeconds += duration;
        if (peak !== null && (peakValue === null || peak > peakValue)) peakValue = peak;
        const recordedReason = text(row.ReasonDes);
        const lowerLimit = [12, 22, 32].includes(number(row.ValueStatusId)) || text(row.ValueStatusName).includes('下限');
        rows.push({
          startTime: recordTime(row.STime), endTime: recordTime(row.ETIme ?? row.ETime), type: historyTypes[status],
          threshold: number(row[(lowerLimit ? 'D' : 'U') + historyThreshold[status]]), durationSeconds: duration !== null && duration >= 0 ? duration : null,
          peakValue: peak, unit: methaneUnit, displayPeak: percent(peak),
          reason: recordedReason || text(row.ValueStatusName || row.StatusTxt || row.DiscrText) || null,
          recordedReason: recordedReason || null,
        });
      }
      rows.sort((a, b) => (b.startTime ?? '').localeCompare(a.startTime ?? ''));
      const countsKnown = result.source.complete || rows.length > 0;
      const seconds = countsKnown && (!rows.length || missingDuration < rows.length) ? durationSeconds : null;
      return {
        total: rows.length, rows, columns: historyColumns, truncated: !result.source.complete, window, sourceSummary: result.source,
        displayNote: result.source.complete ? '' : '表中只列出本次已核实的异常片段。',
        stats: {
          counts: countsKnown ? counts : null,
          normal: result.source.complete || normal > 0 ? normal : null,
          missingMonitoring: result.source.complete || missingMonitoring > 0 ? missingMonitoring : null,
          unclassified: result.source.complete || unclassified > 0 ? unclassified : null,
          missingDuration: countsKnown ? missingDuration : null,
          durationSeconds: seconds, durationText: seconds === null ? null : `${Math.floor(seconds / 60)}分${seconds % 60}秒`,
          peakValue,
        },
      };
    },
  },
] };

const methaneUnit = '%CH4';
const statusByLevel = { 220: 'alarm', 210: 'warning', 230: 'powerCut', 999: 'offline' };
const percentFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 3, useGrouping: false });
const percent = (value) => value === null ? null : percentFormat.format(value) + '%';
const text = (value) => String(value ?? '').trim();
const number = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim())) && Number.isFinite(Number(value))
  ? Number(value) : null;
const matches = (actual, expected) => !text(actual) || Number(actual) === Number(expected);
const clockTime = (time) => new Date(time).toISOString().slice(0, 19).replace('T', ' ');
const timePattern = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/;

// 把无时区的业务时刻放在北京时间日历上计算，避免受部署机时区影响。
function beijingDate(value, field) {
  const date = text(value).replace('T', ' ');
  if (!timePattern.test(date)) throw new Error(`${field} 须为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss`);
  const normalized = date.length === 10 ? `${date} 00:00:00` : date.padEnd(19, ':00');
  const timestamp = Date.parse(normalized.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(timestamp) || clockTime(timestamp) !== normalized) throw new Error(`${field} 日期或时刻无效`);
  return { date: date.length === 10 ? date : normalized, timestamp, dayOnly: date.length === 10 };
}

function recordTime(value) {
  const time = text(value).slice(0, 19);
  if (!timePattern.test(time)) return null;
  try {
    return clockTime(beijingDate(time, '记录时间').timestamp);
  } catch {
    return null;
  }
}

async function readSource(fetchData, spec, title, params, inScope, timeOf) {
  const stamp = { title, domain: 'gas', tool: 'gas', url: spec.url, method: 'POST', action: spec.action, queriedAt: new Date().toISOString() };
  let response;
  try {
    response = await fetchData(spec.url, params, spec.action);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    response = { error: 'upstream_unreachable' };
  }
  if (response.error) {
    return { rows: [], source: { ...stamp, status: 'failed', complete: false, reason: response.error, rowCount: null, sourceTime: null } };
  }
  const table = completeTable(response.data, params, response.upstreamMeta);
  const rows = table.rows.filter(inScope);
  const complete = !table.truncated && rows.length === table.rows.length;
  const sourceTime = rows.reduce((latest, row) => {
    const time = timeOf(row);
    return time && (!latest || time > latest) ? time : latest;
  }, null);
  return {
    rows,
    source: {
      ...stamp, status: complete ? (rows.length ? 'ready' : 'empty') : 'incomplete',
      complete, rowCount: rows.length, upstreamTotal: table.total, sourceTime,
      ...(!complete ? { reason: '来源缺表、记录不完整或含超出查询范围的记录' } : {}),
    },
  };
}

function measurement(row, field) {
  const value = number(row[field]);
  const unit = text(row.Unit).replace(/％/g, '%').replace(/₄/g, '4');
  return value !== null && value >= 0 && (!unit || /^%(CH4)?$|^vol\s*%$/i.test(unit)) ? value : null;
}
