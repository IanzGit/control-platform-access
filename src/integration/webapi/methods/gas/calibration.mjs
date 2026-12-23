// ============================================================================
// 二次处理方法库 · 一通三防（gas）· 安全监控传感器/设备调校
// ----------------------------------------------------------------------------
// 域归属：GetDeviceCalibrationReal / GetFindDeviceCalibrationHis 属于安全监控系统，
//   Query1001LastDebugTime 也明确限定安全监控 1001，因此三项调校能力统一放在 gas 域。
//
// 已直连上游实证（2026-11-06，单个实际煤矿）：
//   · GetDeviceCalibrationReal：多组筛选均返回 0 行，但 columns 给出了完整字段结构；
//     可确认 LastIsPass/LastIsPassName、UseStatus/UseStatusName、timestatus、Nexttime 等列。
//   · GetFindDeviceCalibrationHis：命中 196 行，IsPass=true 126 / false 70；
//     列为 DeviceId/PointId/PointName/BeginTime/PlanCycle/StdValue/RealValue/IsPass 等。
//   · Query1001LastDebugTime：默认甲烷+一氧化碳共 365 行，364 行 LastDebugTime 为空；
//     唯一非空值却是未来日期，因此“超期/临期”只能做日期窗口候选统计，不能直接当合规结论。
// ============================================================================
import { rowsOf, project, groupCount } from '../../../../domain/primitives.mjs';

const ROW_CAP = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const pad2 = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
const round2 = (n) => Math.round(n * 100) / 100;

// 本地时间解析并回读校验，拒绝 2026-02-31 这类会被 Date 自动顺延的假日期
const parseLocal = (value) => {
  const text = String(value ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d, Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return { date, hasTime: m[4] !== undefined };
};

const oneId = (value, name) => {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`${name} 须为单个正整数 Id，不能用 0/-1 等伪选项`);
  return Number(text);
};

const ids = (value, name) => {
  const text = (Array.isArray(value) ? value.join(',') : String(value ?? '')).trim();
  if (!text) return '';
  const list = text.split(',').map((x) => x.trim()).filter(Boolean);
  if (list.some((x) => !/^[1-9]\d*$/.test(x))) throw new Error(`${name} 须为正整数 Id，多个以英文逗号分隔；省略才表示不限定`);
  return [...new Set(list)].join(',');
};

const enumInt = (value, name, allowed) => {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!allowed.includes(n)) throw new Error(`${name} 只能取 ${allowed.join('/')}`);
  return n;
};

const integer = (value, name, { min = -2147483648 } = {}) => {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} 须为不小于 ${min} 的整数`);
  return n;
};

// 历史接口的 beginTime/endTime 必填；只给结束日期时按“含当天”补到次日零点
const historyRange = (p) => {
  const begin = parseLocal(p.startDate)?.date;
  const endInfo = parseLocal(p.endDate);
  if (!begin || !endInfo) throw new Error('startDate/endDate 必填，格式为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss，且须为真实日期');
  const end = new Date(endInfo.date);
  if (!endInfo.hasTime) end.setDate(end.getDate() + 1);
  if (begin.getTime() >= end.getTime()) throw new Error('startDate 须早于 endDate');
  return { beginTime: fmt(begin), endTime: fmt(end) };
};

const countBy = (rows, fn, sort = false) => {
  const m = {};
  for (const r of rows) {
    const raw = fn(r);
    const k = raw === undefined || raw === null || raw === '' ? '(空)' : String(raw);
    m[k] = (m[k] || 0) + 1;
  }
  return sort ? Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b))) : m;
};

const passKind = (v) => (v === true || v === 1 ? '达标' : v === false || v === 0 ? '不达标' : '(未标记)');
const passNum = (rows, field) => rows.filter((r) => r?.[field] === true || r?.[field] === 1).length;
const failNum = (rows, field) => rows.filter((r) => r?.[field] === false || r?.[field] === 0).length;

const REAL_KEEP = [
  'DeviceId', 'UnitId', 'SubSysId', 'PointId', 'PointCode', 'PointName', 'Name', 'InstallAddr',
  'DeviceTypeName', 'Model', 'PlanCycle', 'LastCycle', 'LastOMTime', 'LastIsPass', 'LastIsPassName',
  'StdValue', 'RealValue', 'MinValue', 'KeepTime', 'NonconfDes', 'RealTime', 'Nexttime',
  'UseStatus', 'UseStatusName', 'lintime', 'timestatus',
];
const HIS_KEEP = [
  'UnitId', 'SubSysId', 'DeviceId', 'PointId', 'PointCode', 'PointName', 'DeviceName', 'InstallAddr',
  'ValueTypeName', 'BeginTime', 'PlanCycle', 'StdValue', 'RealValue', 'KeepTime', 'MinValue',
  'IsPass', 'DeviceTypeName', 'Model',
];
const LAST_KEEP = ['PointId', 'UnitId', 'UnitName', 'Code', 'Name', 'ValueTypeId', 'ValueTypeName', 'LastDebugTime', 'DaysFromNow', 'DueWindow'];

export default {
  domain: 'gas',
  methods: [
    {
      action: 'calibration-real',
      desc: '查询设备当前实时调校状态，并按全量结果统计：stats.byTimeStatus（timestatus 临期/已过期等状态分布）、stats.byLastIsPass（最近调校达标/不达标）、stats.byUseStatus（设备使用状态），另给 passNum/failNum。支持煤矿、子系统、监测点类型、设备类型、测点集、模糊词和 lastIsPass 过滤；lastIsPass=1 达标、0 不达标、-1 或不传为全部。rows 为设备状态明细（≤60 行），统计不受截断影响。total=0 只表示当前条件无记录，不代表全部设备调校正常。',
      url: '/SafeMonitor/SafeMReal/GetDeviceCalibrationReal',
      params: {
        unitId: '可选，单个煤矿 Id；省略=不限定煤矿',
        subSysId: '可选，单个业务系统 Id；省略=不限定',
        mValueTypeId: '可选，单个监测点类型 Id（大于 0 有效）',
        deviceTypeId: '可选，设备类型 Id',
        status: '可选，状态整数，原样传上游；元数据同时提及临期/已过期和设备使用状态（1未启用/2正在使用/3备用/4报废），编码未完全实证，问临期统计优先看返回的 timestatus',
        keyword: '可选，安装位置、设备类型、型号等模糊词；省略=不过滤',
        lastIsPass: '可选，最近调校是否达标：1达标/0不达标/-1全部；省略=全部',
        pointIds: '可选，测点 Id，多个英文逗号分隔；省略=全部测点',
      },
      caveats: [
        '这是设备当前调校状态，不是历史调校记录；要达标率和调校次数用 calibration-history。',
        'timestatus 是返回列，status 是请求参数，二者不能混为一谈；status 编码未完全实证时不要编造“临期=某数字”。',
        '2026-11-06 实测多组条件均返回 0 行，但上游 columns 已证实投影字段；空结果不能解释为全部达标或无需调校。',
      ],
      mapParams: (p = {}) => ({
        FiletTxt: String(p.keyword ?? p.filetTxt ?? '').trim(),
        pointIds: ids(p.pointIds ?? p.pointId, 'pointIds'),
        unitId: oneId(p.unitId, 'unitId'),
        subSysId: oneId(p.subSysId, 'subSysId'),
        mValueTypeId: oneId(p.mValueTypeId ?? p.valueTypeId, 'mValueTypeId'),
        DeviceTypeId: oneId(p.deviceTypeId, 'deviceTypeId'),
        status: integer(p.status, 'status'),
        lastIsPass: enumInt(p.lastIsPass, 'lastIsPass', [-1, 0, 1]),
      }),
      transform: (data) => {
        const rows = rowsOf(data);
        const passed = passNum(rows, 'LastIsPass');
        const failed = failNum(rows, 'LastIsPass');
        return {
          ...project(rows, REAL_KEEP, ROW_CAP),
          stats: {
            passNum: passed,
            failNum: failed,
            unmarkedNum: rows.length - passed - failed,
            byTimeStatus: groupCount(rows, 'timestatus'),
            byLastIsPass: countBy(rows, (r) => r?.LastIsPassName ?? passKind(r?.LastIsPass)),
            byUseStatus: countBy(rows, (r) => r?.UseStatusName ?? r?.UseStatus),
          },
          notes: ['统计基于本次全量命中行，rows 截断不影响 stats；total=0 时各计数为 0，只表示无返回记录，不作“全部正常”解释。'],
        };
      },
      returns: {
        total: '设备状态行数', returned: '已返回行数（≤60）', truncated: '是否截断',
        stats: '{passNum,failNum,unmarkedNum,byTimeStatus,byLastIsPass,byUseStatus}',
        rows: '设备实时调校状态明细', notes: '统计与空结果口径',
      },
    },

    {
      action: 'calibration-history',
      desc: '按时间段查询设备历史调校记录，并统计调校次数与达标率：total 为调校记录次数，stats.passNum/failNum 为达标/不达标次数，passRate 为达标率（%），byMonth 为按月调校次数，另有 uniqueDeviceNum/uniquePointNum 和时间范围。startDate/endDate 必填，只给结束日期时按含当天补到次日零点；支持 isPass=1达标/0不达标/-1全部、测点集、设备集、设备类型和模糊词过滤。明细≤60 行，所有统计基于全量命中记录。',
      url: '/SafeMonitor/SafeMHis/GetFindDeviceCalibrationHis',
      params: {
        startDate: '必填，开始日期/时间，如 2026-01-01 或 2026-01-01 08:00:00',
        endDate: '必填，结束日期/时间；只给日期时含当天（加工层补到次日零点）',
        unitId: '可选，单个煤矿 Id；省略=不限定煤矿',
        subSysId: '可选，单个业务系统 Id；省略=不限定',
        isPass: '可选，调校是否达标：1达标/0不达标/-1全部；省略=全部',
        pointIds: '可选，测点 Id，多个英文逗号分隔；省略=全部测点',
        deviceIds: '可选，设备 Id，多个英文逗号分隔；省略=全部设备',
        deviceTypeId: '可选，设备类型 Id',
        keyword: '可选，安装位置、设备类型、型号等模糊词；省略=不过滤',
      },
      caveats: [
        'total 是调校记录次数，不是设备台数；同一设备多次调校会重复计入，设备数看 uniqueDeviceNum。',
        'passRate = passNum ÷ (passNum+failNum) × 100；未标记 IsPass 的记录计入 total、但不进入达标率分母。',
        'PointId/DeviceName 等标识列在上游可能为空，空值记录不能被静默漏算，也不能据此编造设备或测点名称。',
      ],
      mapParams: (p = {}) => ({
        ...historyRange(p),
        filetTxt: String(p.keyword ?? p.filetTxt ?? '').trim(),
        pointIds: ids(p.pointIds ?? p.pointId, 'pointIds'),
        deviceIds: ids(p.deviceIds ?? p.deviceId, 'deviceIds'),
        unitId: oneId(p.unitId, 'unitId'),
        subSysId: oneId(p.subSysId, 'subSysId'),
        isPass: enumInt(p.isPass, 'isPass', [-1, 0, 1]),
        deviceTypeId: oneId(p.deviceTypeId, 'deviceTypeId'),
      }),
      transform: (data) => {
        const rows = rowsOf(data);
        const passed = passNum(rows, 'IsPass');
        const failed = failNum(rows, 'IsPass');
        const times = rows.map((r) => r?.BeginTime).filter(Boolean).sort();
        const devices = new Set(rows.map((r) => r?.DeviceId).filter((v) => v !== null && v !== undefined));
        const points = new Set(rows.map((r) => r?.PointId).filter((v) => v !== null && v !== undefined));
        return {
          ...project(rows, HIS_KEEP, ROW_CAP),
          stats: {
            passNum: passed,
            failNum: failed,
            unmarkedNum: rows.length - passed - failed,
            passRate: passed + failed > 0 ? round2((passed / (passed + failed)) * 100) : null,
            uniqueDeviceNum: devices.size,
            uniquePointNum: points.size,
            byMonth: countBy(rows, (r) => String(r?.BeginTime ?? '').slice(0, 7) || null, true),
            byIsPass: countBy(rows, (r) => passKind(r?.IsPass)),
            timeRange: { first: times[0] ?? null, last: times.at(-1) ?? null },
          },
          notes: ['total 为调校次数；达标率与按月次数均基于全量命中记录，不受 rows 截断影响。timeRange 是实际记录时间范围，不等同于请求时间范围。'],
        };
      },
      returns: {
        total: '调校记录次数', returned: '已返回行数（≤60）', truncated: '是否截断',
        stats: '{passNum,failNum,unmarkedNum,passRate,uniqueDeviceNum,uniquePointNum,byMonth,byIsPass,timeRange}',
        rows: '历史调校明细', notes: '次数、达标率与时间范围口径',
      },
    },

    {
      action: 'sensor-last-calibration',
      desc: '查询安全监控（1001）当前有效传感器在最后 4 个月回溯口径下的最后调校时间，一个测点一行；省略类型时上游默认甲烷、一氧化碳。返回 stats.withTimeNum/missingTimeNum、byValueType，以及按 statWindowDays（默认 30 天，仅加工统计窗口）计算的 overdueCandidateNum（时间早于查询时，超期候选）、dueSoonCandidateNum（未来且处于窗口内，临期候选）、laterThanWindowNum。deadlineDays 可选并会作为上游临期天数过滤条件。⚠ 上游字段称“最后调校时间”且实测出现未来值，超期/临期只能作为候选筛查，不能直接判定合规；无时间记录必须单独报告，不能算作超期。',
      url: '/Base/Dev_HisPointExcept/Query1001LastDebugTime',
      params: {
        unitIds: '可选，煤矿 Id，多个英文逗号分隔（来自 resolve_unit_id）；省略=不限定煤矿',
        mValueTypeIds: '可选，监测点类型 Id，多个英文逗号分隔；省略时上游默认甲烷、一氧化碳',
        deadlineDays: '可选，临期天数（非负整数），传给上游过滤；省略则上游不用此条件，加工统计窗口默认 30 天',
      },
      caveats: [
        '该接口只覆盖安全监控 1001、最近 4 个月回溯口径，不是全部设备完整调校档案；无 LastDebugTime 不等于从未调校。',
        'overdueCandidateNum/dueSoonCandidateNum 是日期窗口候选，不是合规结论：上游称最后调校时间，却可能出现未来日期，必须结合调校周期或原始记录复核。',
        '传 deadlineDays 后上游仍可能返回 LastDebugTime 为空的行，因此返回 total 不能直接当临期数量，临期候选只看 stats.dueSoonCandidateNum。',
      ],
      mapParams: (p = {}) => ({
        unitIds: ids(p.unitIds ?? p.unitId, 'unitIds'),
        mValueTypIds: ids(p.mValueTypeIds ?? p.mValueTypIds ?? p.valueTypeId, 'mValueTypeIds'),
        deadlineDays: integer(p.deadlineDays, 'deadlineDays', { min: 0 }),
      }),
      transform: (data, p = {}) => {
        const rows = rowsOf(data);
        const now = new Date();
        const windowDays = p.deadlineDays ?? 30;
        const enriched = rows.map((r) => {
          const parsed = parseLocal(r?.LastDebugTime)?.date ?? null;
          const diffMs = parsed ? parsed.getTime() - now.getTime() : null;
          let DueWindow = '无调校时间';
          if (parsed && diffMs < 0) DueWindow = '超期候选（时间早于查询时）';
          else if (parsed && diffMs <= windowDays * DAY_MS) DueWindow = `临期候选（${windowDays}天内）`;
          else if (parsed) DueWindow = `超出${windowDays}天窗口`;
          return { ...r, DaysFromNow: parsed ? round2(diffMs / DAY_MS) : null, DueWindow };
        });
        const overdue = enriched.filter((r) => r.DaysFromNow !== null && r.DaysFromNow < 0).length;
        const dueSoon = enriched.filter((r) => r.DaysFromNow !== null && r.DaysFromNow >= 0 && r.DaysFromNow <= windowDays).length;
        const later = enriched.filter((r) => r.DaysFromNow !== null && r.DaysFromNow > windowDays).length;
        return {
          queriedAt: fmt(now),
          statWindowDays: windowDays,
          ...project(enriched, LAST_KEEP, ROW_CAP),
          stats: {
            withTimeNum: rows.length - enriched.filter((r) => r.DaysFromNow === null).length,
            missingTimeNum: enriched.filter((r) => r.DaysFromNow === null).length,
            overdueCandidateNum: overdue,
            dueSoonCandidateNum: dueSoon,
            laterThanWindowNum: later,
            byValueType: groupCount(rows, 'ValueTypeName'),
          },
          notes: [
            `statWindowDays=${windowDays} 仅用于加工层候选统计；未显式传 deadlineDays 时默认 30，不会改变上游查询条件。`,
            'DaysFromNow 为 LastDebugTime 减查询时刻的天数：负数早于查询时，正数晚于查询时。LastDebugTime 为空的行必须单独看 missingTimeNum，不得算作超期或临期。',
          ],
        };
      },
      returns: {
        queriedAt: '候选统计的查询时刻', statWindowDays: '临期候选统计窗口天数（默认30）',
        total: '测点行数', returned: '已返回行数（≤60）', truncated: '是否截断',
        stats: '{withTimeNum,missingTimeNum,overdueCandidateNum,dueSoonCandidateNum,laterThanWindowNum,byValueType}',
        rows: '[{PointId,UnitName,Code,Name,ValueTypeName,LastDebugTime,DaysFromNow,DueWindow}]',
        notes: '候选窗口与空时间口径',
      },
    },
  ],
};
