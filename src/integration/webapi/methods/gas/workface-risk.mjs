import { rowsOf } from '../../../../domain/primitives.mjs';

const text = (value) => String(value ?? '').trim();
const num = (value) => value === null || value === undefined || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const dateTime = (value) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
};
const historyRange = (p, now) => {
  const end = text(p.endDate) || dateTime(now), timestamp = Date.parse(end.replace(' ', 'T'));
  if (!Number.isFinite(timestamp)) throw new Error('endDate 时间格式无效');
  return { start: text(p.startDate) || dateTime(new Date(timestamp - 30 * 86400000)), end };
};
const statusOf = (row) => {
  const level = num(row.AlarmLevel);
  return level === 220 ? 'alarm' : level === 210 ? 'warning' : level === 230 ? 'disconnected' : null;
};
const primaryRank = { alarm: 0, warning: 1, fluctuation: 2, disconnected: 3 };
const reasonOf = (status, row) => status === 'fluctuation' ? text(row.ADesc ?? row.ReasonDes) || '波动异常'
  : status === 'alarm' ? text(row.StatusTxt) || '瓦斯报警' : status === 'warning' ? text(row.StatusTxt) || '超限预警' : text(row.StatusTxt) || '瓦斯断线';

export default { domain: 'gas', methods: [{
  action: 'workface-risk-screen', url: '/Monitor/MReal/GetPointRealData2', method: 'POST',
  desc: '按工作面合并实时报警、预警、断线和趋势波动，分别计数并选择后续分析的主异常测点。',
  params: {
    faceName: '必填：真实工作面名称或编号，例如 110205工作面；不能用 point/name 等参数替代',
    unitId: '煤矿 Id，来自可信绑定或 ID 解析',
    subSysId: '可选，安全监控子系统 Id，默认 1001',
    valueTypeId: '可选，甲烷监测值类型 Id，默认 10101',
    startDate: '可选，最近30天历史的自定义起点',
    endDate: '可选，最近30天历史的自定义终点',
  },
  mapParams: (p = {}) => ({
    unitId: p.unitId, subSysId: p.subSysId, mValueTypeId: p.valueTypeId ?? 10101, sLevel: -1,
    addrTypeIds: '', filterTxt: '', pointIds: '', devicePropImportance: '',
    faceName: text(p.faceName), startDate: text(p.startDate), endDate: text(p.endDate),
  }),
  fetch: async (fetchData, p = {}) => {
    const faceName = text(p.faceName);
    if (!faceName) throw new Error('工作面名称必填');
    const code = faceName.match(/\d{4,6}/)?.[0] ?? faceName;
    const currentResult = await fetchData('/Monitor/MReal/GetPointRealData2', {
      unitId: p.unitId, subSysId: p.subSysId ?? 1001, mValueTypeId: p.valueTypeId ?? 10101,
      sLevel: -1, addrTypeIds: '', filterTxt: '', pointIds: '', devicePropImportance: '',
    });
    if (currentResult.error) return currentResult;
    const trendResult = await fetchData('/Monitor/MReal/GetPointTrendWarningData', {
      unitId: p.unitId, subSysId: p.subSysId ?? 1001, isReal: true, mValueTypeId: p.valueTypeId ?? 10101, type: 5, status: -1, mTypes: '',
    });
    if (trendResult.error) return trendResult;
    const currentRows = rowsOf(currentResult.data).filter((row) => text(row.Name ?? row.SName).includes(code));
    const trendRows = rowsOf(trendResult.data).filter((row) => text(row.PointName ?? row.Name ?? row.SName).includes(code));
    const counts = { alarm: 0, warning: 0, fluctuation: 0, disconnected: 0 };
    const realtimeCodes = { alarm: new Set(), warning: new Set(), disconnected: new Set() };
    const fluctuationCodes = new Set();
    const best = new Map();
    for (const row of currentRows) {
      const status = statusOf(row);
      if (!status) continue;
      const pointCode = text(row.Code);
      if (!pointCode) continue;
      realtimeCodes[status].add(pointCode);
      best.set(pointCode, { pointCode, address: text(row.Name ?? row.SName), value: num(row.Value), unit: text(row.Unit) || '%CH4', status, reason: reasonOf(status, row), isFluctuation: false });
    }
    for (const row of trendRows) {
      if (num(row.StatusId) !== 210) continue;
      const pointCode = text(row.PointCode ?? row.Code);
      if (!pointCode) continue;
      fluctuationCodes.add(pointCode);
      const point = { pointCode, address: text(row.PointName ?? row.Name ?? row.SName), value: num(row.Value) ?? 0, unit: text(row.Unit) || '%CH4', status: 'fluctuation', reason: reasonOf('fluctuation', row), isFluctuation: true };
      if (!best.has(pointCode)) best.set(pointCode, point);
    }
    for (const [pointCode, point] of best) if (fluctuationCodes.has(pointCode)) point.isFluctuation = true;
    counts.alarm = realtimeCodes.alarm.size; counts.warning = realtimeCodes.warning.size; counts.disconnected = realtimeCodes.disconnected.size; counts.fluctuation = fluctuationCodes.size;
    const abnormal = [...best.values()].sort((a, b) => primaryRank[a.status] - primaryRank[b.status] || a.pointCode.localeCompare(b.pointCode));
    const primary = abnormal[0] ?? null, range = historyRange(p, new Date());
    return { data: {
      total: currentRows.length, returned: currentRows.length, truncated: false, rows: currentRows, abnormal, primary,
      stats: { pointCount: currentRows.length, abnormalCount: abnormal.length, statusCounts: counts, primary, historyStart: range.start, historyEnd: range.end, unitId: text(p.unitId) },
    } };
  },
  transform: (data) => data,
}] };
