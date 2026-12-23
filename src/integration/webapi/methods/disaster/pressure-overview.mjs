import { z } from 'zod';
import { pressureGroups } from '../geology/pressure.mjs';
import { completeTable } from './safety-situation.mjs';
import { warningStatus } from './disaster-warning.mjs';

const warningOverview = {
  action: 'pressure-mine-overview-stats',
  desc: '汇总当前矿井顶板矿压预警目录及巷道指标，统计预警分级、重点工作面和巷道地点。',
  url: '/internal/mine-pressure/overview-stats',
  input: { unitId: z.union([z.number(), z.string()]).refine(value => id(value) !== null, '煤矿 ID 须为正整数').optional() },
  params: { unitId: '煤矿 ID，可选，省略使用上游当前矿井' },
  returns: {
    stats: '顶板预警目录的分级记录数、按地址去重的地点数、最高等级、风险及查询所见的最新预警源时间',
    scope: '本次矿井 ID 和完整目录中的巷道地址 ID 分段，供同矿井监测查询使用',
    rows: '按地点归并的工作面及巷道预警状态、原因及指标源时间',
    quality: '目录完整性、来源失败数、无地址记录数及其他或分类不明地点数',
    attachments: '工作面、巷道预警附表的编号、行数及是否可以完整导出',
  },
  async fetch(fetchData, { unitId }) {
    function kindOf(row) {
      const name = text(row.CategoryName);
      if (id(row.Category) === 21 || name === '采煤工作面') return 'workface';
      if (id(row.Category) === 22 || (name && /掘进工作面|巷道/.test(name))) return 'roadway';
      return null;
    }

    function summarizeLocation(addrId, records, unitId) {
      const kinds = new Set(records.map(({ row }) => kindOf(row)).filter(Boolean));
      const ranks = records.map(({ rank }) => rank);
      const highest = ranks.reduce((max, n) => n !== null && (max === null || n > max) ? n : max, null);
      // 有未知等级的地点只有在已知部分有活动预警时，才显示已知的最高预警等级。
      const rank = highest === 0 && ranks.includes(null) ? null : highest;
      const reasons = [...new Set(records.filter(({ rank }) => rank !== 0).map(({ row }) => text(row.WDes)).filter(Boolean))];
      const name = records.map(({ row }) => text(row.addrName) ?? text(row.MineAddressName)).find(Boolean) ?? `地址${addrId}`;
      return {
        addrId, unitId, name, kind: kinds.size === 1 ? [...kinds][0] : 'other', rank,
        reason: reasons.join('；') || null, sourceTime: latestTime(records.map(({ time }) => time)),
      };
    }

    function warningRank(value) {
      const n = integer(value);
      return n !== null && n <= 4 ? n : null;
    }

    const warningTime = row => timeOf(row.ATime) ?? timeOf(row.WBTime) ?? timeOf(row.HBTime);
    const indicatorTime = row => timeOf(row.HBTime) ?? timeOf(row.ATime);
    const directory = await readSource(fetchData, 'pressure-warnings', '顶板矿压预警目录', 'WLevel',
      { unitId }, warningTime, warningStatus.transform);
    const records = directory.rows.map(row => ({ row, addrId: addressOf(row), rank: warningRank(row.WLevel), time: warningTime(row) }));
    const byAddress = new Map();
    const resolvedUnit = unitId ?? directory.rows.map(unitOf).find(Boolean);
    for (const record of records) {
      const { addrId } = record;
      if (addrId === null) continue;
      if (!byAddress.has(addrId)) byAddress.set(addrId, []);
      byAddress.get(addrId).push(record);
    }
    const locations = Array.from(byAddress, ([addrId, rows]) => summarizeLocation(addrId, rows, resolvedUnit));

    const roads = locations.filter(row => row.kind === 'roadway' && row.rank > 0);
    const monitored = await readAtAddresses(roads, async ({ addrId }) => {
      const result = await readSource(fetchData, 'pressure-indicators', '巷道矿压预警指标', 'Id',
        { unitId: resolvedUnit, addrId }, indicatorTime);
      return { ...result, rows: result.rows.map(row => ({ reason: text(row.WDes), rank: warningRank(row.WLevel ?? row.IndexWLevel) })) };
    });
    return { data: { directory, records, locations, monitored, unitId: resolvedUnit ?? null } };
  },
  transform({ directory, records, locations, monitored, unitId }) {
    const levels = ['none', 'blue', 'yellow', 'orange', 'red'];
    const labels = ['无预警', '蓝色预警', '黄色预警', '橙色预警', '红色预警'];
    const risk = ['低风险', '一般风险', '一般风险', '较高风险', '高风险'];
    function addressBatches(roadways) {
      const batches = [];
      // 分段保留目录中的真实地址，避免长字符串触发模型回包的单字段裁剪。
      for (let i = 0; i < roadways.length; i += 50) batches.push(roadways.slice(i, i + 50).map(row => row.addrId).join(','));
      return batches;
    }

    function distribution(ranks) {
      const counts = { none: 0, blue: 0, yellow: 0, orange: 0, red: 0, unknown: 0 };
      for (const rank of ranks) counts[levels[rank] ?? 'unknown']++;
      return counts;
    }

    const { source } = directory;
    const names = new Map();
    for (const row of locations) names.set(row.name, (names.get(row.name) ?? 0) + 1);
    const displayLocations = locations.map(row => ({
      ...row, level: labels[row.rank] ?? '未知',
      name: names.get(row.name) > 1 ? `${row.name}（地址${row.addrId}）` : row.name,
    }));
    const workfaces = displayLocations.filter(row => row.kind === 'workface');
    const byAddress = new Map(monitored.map(({ row, result }) => [row.addrId, result]));
    const roadways = displayLocations.filter(row => row.kind === 'roadway').map(row => {
      const result = byAddress.get(row.addrId);
      const indicatorReasons = result?.rows.filter(item => item.rank > 0).map(item => item.reason).filter(Boolean);
      return {
        ...row, indicatorReasons: result?.source.complete ? [...new Set(indicatorReasons)] : null,
        indicatorTime: result?.source.sourceTime ?? null,
      };
    });
    const others = locations.filter(row => row.kind === 'other');
    const sources = [source, ...monitored.map(({ result }) => result.source)];
    const issues = sourceIssues(sources);
    const recordDistribution = distribution(records.map(row => row.rank));
    const highest = levels.findLastIndex(key => recordDistribution[key] > 0);
    const rows = [];
    // 让默认预览同时覆盖两节表格，优先展示各类别已知的较高等级。
    const bySeverity = (a, b) => (b.rank ?? -1) - (a.rank ?? -1);
    workfaces.sort(bySeverity);
    roadways.sort(bySeverity);
    for (let i = 0; i < Math.max(workfaces.length, roadways.length); i++) {
      if (workfaces[i]) rows.push(workfaces[i]);
      if (roadways[i]) rows.push(roadways[i]);
    }
    const tables = [
      { title: '重点工作面矿压状态', rows: workfaces, total: workfaces.length, source },
      { title: '主要巷道预警与指标', rows: roadways, total: roadways.length, source: { ...source, complete: issues.length === 0 } },
    ];
    const missingAddressRecords = records.filter(row => row.addrId === null).length;
    return {
      title: '矿井矿压安全态势汇总', scope: { unitId, roadwayAddressBatches: addressBatches(roadways) }, total: rows.length, rows, truncated: issues.length > 0,
      stats: source.complete ? {
        records: directory.rows.length, locations: locations.length, recordDistribution,
        locationDistribution: distribution(locations.map(row => row.rank)),
        workfaces: workfaces.length, roadways: roadways.length,
        highestLevel: labels[highest] ?? null, risk: risk[highest] ?? null,
        highestLevelLocations: highest < 1 ? [] : displayLocations.filter(row => row.rank === highest).map(row => row.name),
        latestSourceTime: source.sourceTime,
      } : null,
      quality: { directory: source.status, missingAddressRecords, otherLocations: others.length, unavailableSources: issues.length,
        missingSourceTimeRecords: records.filter(row => !row.time).length },
      notes: ['统计范围为上游顶板预警目录。分级地点数按地点已知最高等级归并。预警数量与测点总数的来源时间可能不同。'],
      sources, issues, tables,
      attachments: tables.map((table, i) => ({ dataset: `table:${i}`, title: table.title, rows: table.total, exportable: table.source.complete && table.total > 0 })),
    };
  },
  modelProjection: { snapshotOnly: ['sources', 'tables'], dropOnOverflow: ['issues'] },
};

const pointOverview = {
  action: 'pressure-mine-point-stats',
  desc: '按给定巷道地址汇总离层、锚杆索、表面位移和围岩应力的测点数及测点状态预警数。',
  url: '/internal/mine-pressure/point-stats',
  input: {
    unitId: z.union([z.number(), z.string()]).refine(value => id(value) !== null, '煤矿 ID 须为正整数').optional(),
    addrIds: z.string().regex(/^[1-9]\d{0,9}(?:,[1-9]\d{0,9})*$/)
      .refine(value => value.split(',').every(item => Number(item) <= 2147483647), '地址 ID 超出范围'),
  },
  params: { unitId: '煤矿 ID，可选，省略使用上游当前矿井', addrIds: '必填，巷道地址 ID，多个用英文逗号分隔' },
  returns: {
    stats: '请求和已取得来源的巷道数量',
    rows: '每个巷道地址的四类测点总数、测点状态预警数和源时间',
    quality: '未取得完整测点统计的地点数量',
  },
  async fetch(fetchData, { unitId, addrIds }) {
    const pointTime = row => timeOf(row.ValueTime) ?? timeOf(row.StaTime) ?? timeOf(row.ATime);
    const locations = [...new Set(addrIds.split(',').map(Number))].map(addrId => ({ unitId: unitId ?? null, addrId }));
    // 全矿分组无法覆盖全部目录地址，逐地址保持原测点统计口径。
    const monitoring = await readAtAddresses(locations, row => readSource(fetchData, 'pressure-point-status', '主要巷道测点状态统计', 'DevClassId',
      { unitId, addrId: row.addrId }, pointTime));
    return { data: { monitoring, unitId: unitId ?? null } };
  },
  transform({ monitoring, unitId }) {
    const sensors = [
      { key: 'separation', model: 141 },
      { key: 'anchor', model: 143 },
      { key: 'displacement', model: 142 },
      { key: 'stress', model: 145 },
    ];

    function sumKnown(rows, field) {
      const values = rows.map(row => integer(row[field]));
      return values.length && !values.includes(null) ? values.reduce((sum, n) => sum + n, 0) : null;
    }

    function pointCounts(points, { key, model }) {
      const models = points.filter(row => id(row.DevClassId) === model);
      return { [`${key}Warned`]: sumKnown(models, 'Warn_Num'), [`${key}Total`]: sumKnown(models, 'Point_Num') };
    }

    const rows = monitoring.map(({ row, result }) => ({ ...row,
      ...Object.assign({}, ...sensors.map(sensor => pointCounts(result.rows, sensor))), pointTime: result.source.sourceTime,
    }));
    const sources = monitoring.map(({ result }) => result.source);
    const issues = sourceIssues(sources);
    return {
      title: '主要巷道测点统计', scope: { unitId }, total: rows.length, rows, truncated: issues.length > 0,
      stats: { requestedLocations: rows.length, availableLocations: rows.length - issues.length },
      quality: { unavailableSources: issues.length }, sources, issues,
    };
  },
  modelProjection: { snapshotOnly: ['sources'], dropOnOverflow: ['issues'] },
};

export const minePressureOverviewGroups = [
  { domain: 'disaster', methods: [warningOverview] },
  { domain: 'geology', methods: [pointOverview] },
];

const pressureMethods = new Map(pressureGroups.flatMap(group => group.methods.map(method => [method.action, method])));
const text = value => typeof value === 'string' ? value.trim() || null : null;
const integer = value => {
  const n = typeof value === 'number' || text(value) != null ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const id = value => integer(value) || null;
const unitOf = row => id(row.UnitId ?? row.UnitID ?? row.unitId);
const addressOf = row => id(row.AddrId ?? row.addrId);

function timeOf(value) {
  const raw = text(value);
  if (!raw || !/^\d{4}-\d{2}-\d{2}[T ]\d\d:\d\d:\d\d/.test(raw)) return null;
  const iso = raw.replace(' ', 'T');
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + '+08:00');
  return Number.isFinite(ms) ? { raw, ms } : null;
}

function latestTime(times) {
  return times.reduce((latest, time) => time && (!latest || time.ms > latest.ms) ? time : latest, null)?.raw ?? null;
}

async function readSource(fetchData, action, title, singleRowKey, scope, time, transform = completeTable) {
  const method = pressureMethods.get(action);
  const params = method.mapParams(scope);
  const source = { title, action, url: method.url, addrId: scope.addrId ?? null, queriedAt: new Date().toISOString() };
  const unavailable = (status, reason) => ({ rows: [], source: { ...source, status, reason, complete: false, rowCount: null, sourceTime: null } });
  try {
    const response = await fetchData(method.url, params, action);
    if (response.error || response.data?.error) return unavailable('failed', '上游查询失败');
    // 兼容旧矿压动作支持的单行对象，同时要求能识别为对应接口的业务记录。
    const data = response.data;
    const singleton = data && typeof data === 'object' && !Array.isArray(data) &&
      !Object.hasOwn(data, 'rows') && !Object.hasOwn(data, 'total') && Object.hasOwn(data, singleRowKey);
    const { rows, truncated } = transform(singleton ? [data] : data, params, response.upstreamMeta);
    if (truncated || data?.truncated === true) return unavailable('incomplete', '来源缺表或回包不完整');
    const units = new Set(rows.map(unitOf).filter(Boolean));
    if (units.size > 1 || (scope.unitId && units.size && !units.has(id(scope.unitId))) ||
        (scope.addrId && rows.some(row => addressOf(row) !== null && addressOf(row) !== scope.addrId))) {
      return unavailable('incomplete', '返回记录超出本次煤矿或地点范围');
    }
    return { rows, source: { ...source, status: rows.length ? 'ready' : 'empty', complete: true, rowCount: rows.length, sourceTime: latestTime(rows.map(time)) } };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return unavailable('failed', '读取上游失败');
  }
}

async function readAtAddresses(locations, read) {
  const results = [];
  for (let i = 0; i < locations.length; i += 8) {
    const batch = await Promise.all(locations.slice(i, i + 8).map(async row => ({ row, result: await read(row) })));
    results.push(...batch);
  }
  return results;
}

function sourceIssues(sources) {
  return sources.filter(item => !item.complete).map(({ title, addrId, reason }) => ({ title, addrId, reason }));
}
