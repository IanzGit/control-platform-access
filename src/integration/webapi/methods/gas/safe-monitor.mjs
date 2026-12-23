// ============================================================================
// 二次处理方法库 · 一通三防（gas）· 安全监控系统（/SafeMonitor/）历史记录
// ----------------------------------------------------------------------------
// 取数走注入的 fetchData（catalog 管线，只读闸门 + 参数白名单过滤），故 mapParams 必须把用户参数
// 翻译成 allWebapi.json 里声明的上游参数名，并给必填项兜底（否则会被丢弃或触发 missing_required_params）。
// 通用处理来自 @local/mine-core/primitives；本文件由 gas/index.mjs 汇总后由 registry 绑进 gas 域插槽。
//
// 为什么归 gas 域：安全监控系统（KJ 系列监控主机）就是甲烷/CO/风速/馈电等测点值的来源，
//   “断电（馈电）回路”属一通三防的监测口径（domains.yaml 的 gas 关键词里本来就有“断电”）。
//   安全监控调校能力也归本域，独立放在 calibration.mjs；本文件只承载馈电异常与控馈关系。
//
// 【当前状态】
//   · GetFeedbackExRecord 已于 2026-11-06 实证（2023-01-01 至 2026-11-07 共 173 行）：
//     触发点 Tri*、控制点 Ctrl*、馈电点 Feed* 及 CtrlTypeName/CtrlTime/BTime/ETIme/ExTime 等列齐全，
//     因此做列白名单投影 + 全量次数/类型/按日/按小时统计；仍只有 bTime/eTime 两个查询参数。
//   · GetOnePointControlRelaData 仍为观察期：多类测点均返回空串，只做 JSON 解析与原样透传。
// ============================================================================
import { project, rowsOf } from '../../../../domain/primitives.mjs';
import { compact } from '../../client.mjs';

const ROW_CAP = 30;    // 明细行上限（模型侧再经视图通道裁到 10 行预览，全量落快照）
const CELL_MAX = 120;  // 单格文本上限：异常描述、处理意见这类长字段一律折叠

const clip = (v) => (typeof v === 'string' && v.length > CELL_MAX ? `${v.slice(0, CELL_MAX)}…` : v);

// 全量分组计数；sort=true 时按 key 排序，供按日/按小时分布直接读趋势
const countBy = (rows, fn, sort = false) => {
  const m = {};
  for (const r of rows) {
    const raw = fn(r);
    const k = raw === undefined || raw === null || raw === '' ? '(空)' : String(raw);
    m[k] = (m[k] || 0) + 1;
  }
  return sort ? Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b))) : m;
};

const FEEDBACK_KEEP = [
  'TriPointId', 'TriCode', 'TriName', 'TriValueTypeName',
  'CtrlPointId', 'CtrlCode', 'CtrlName', 'CtrlValueTypeName',
  'FeedPointId', 'FeedCode', 'FeedName', 'FeedValueTypeName',
  'CtrlType', 'CtrlTypeName', 'CtrlTime', 'BTime', 'ETIme', 'ExTime',
];

const pad2 = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
const num = (v) => (v === undefined ? undefined : Number(v));

// 只认本地时区的 'YYYY-MM-DD[ HH:mm[:ss]]'：new Date('2026-10-01') 按 UTC 解析，
// 直接用它会在东八区把零点挪到 08:00，等于整批记录的边界都偏 8 小时。
// 回读校验：2026-02-31 这类会被 Date 顺延到 3 月，不能当有效日期发给上游。
const parseLocal = (value) => {
  const text = String(value ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!m) return null;
  const [y, mo, d] = [num(m[1]), num(m[2]), num(m[3])];
  const date = new Date(y, mo - 1, d, num(m[4]) ?? 0, num(m[5]) ?? 0, num(m[6]) ?? 0);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return { date, hasTime: m[4] !== undefined };
};

export default {
  domain: 'gas',
  methods: [

    // ── 1. GetFeedbackExRecord · 馈电异常记录查询 ──────────────────────────
    // 上游：POST，仅 bTime/eTime 两个必填 DateTime，无其它筛选参数。
    // 2026-11-06 已实证 173 行真实回包，故按 Tri/Ctrl/Feed 三组字段投影并做全量统计。
    {
      action: 'list-feedback-exception',
      desc: '按时间段查询安全监控系统的馈电（断电回路）异常记录：触发点 Tri*、控制点 Ctrl*、馈电点 Feed*、控制类型 CtrlTypeName、控制时间 CtrlTime 及起止/异常时长等。startDate/endDate 必填、按“含当天”填写：只给日期时加工层把结束日补到次日零点，给到时刻则原样使用。total 为异常记录总次数；stats.byCtrlType 为断电/复电等类型次数，byDate 为按日次数，byHour 为按小时（00—23）次数，byTriValueType 为触发点监测类型分布，timeRange 为实际记录时间范围，均按全量计算、不受 rows 30 行截断影响。本接口只有时间段参数，不能按煤矿、测点或异常类型收窄，返回范围由服务端默认矿井决定。',
      url: '/SafeMonitor/SafeMHis/GetFeedbackExRecord',
      params: {
        startDate: '开始日期（含），必填，如 2026-10-01；也可传 2026-10-01 08:00 精确到时刻',
        endDate: '结束日期（含当天），必填，如 2026-10-23；只给日期时加工层补到次日零点，给到时刻则原样使用',
      },
      caveats: [
        '本接口只声明了 bTime/eTime：不能按煤矿、测点或异常类型收窄，返回范围由服务端默认矿井决定；问“某矿/某测点的馈电异常”时不得把本结果当作该范围的答案，须说明范围不可控。',
        '馈电异常只覆盖断电（馈电）回路异常，不等于全部安全监控报警：甲烷超限、断电闭锁失败、传感器故障、通讯中断都不在这里，也不在本动作里；问“监控异常/报警有多少”须先指明类别，不能拿本动作的条数代表全部。',
        'stats.byDate/byHour 按 CtrlTime 分组：byHour 是把查询范围内所有日期按 00—23 小时汇总，不是逐日逐小时曲线；总次数看 total，明细只看 rows，截断不影响统计。',
        '结束边界未实证：加工层按全局左闭右开口径把 endDate 补到次日零点；若上游实际按闭区间过滤，最多次日零点整一条会被并入，按“含当天”表述即可，不必单独说明。',
      ],
      // 上游 bTime/eTime 必填且未给默认值：缺一不可，缺失时宁可报错也不发全量的空值查询。
      mapParams: (p = {}) => {
        const begin = parseLocal(p.startDate)?.date ?? null;
        const endInfo = parseLocal(p.endDate);
        if (!begin || !endInfo) {
          throw new Error('startDate/endDate 必填，格式为 2026-10-01 或 2026-10-01 08:00（上游 bTime/eTime 为必填 DateTime，空值查询不可用）');
        }
        // 只给日期时补到次日零点（对齐全局左闭右开）；给到时刻则遵从用户给的那一刻，不再加一天。
        const end = new Date(endInfo.date);
        if (!endInfo.hasTime) end.setDate(end.getDate() + 1);
        if (begin.getTime() >= end.getTime()) throw new Error('startDate 须早于 endDate');
        return { bTime: fmt(begin), eTime: fmt(end) };
      },
      transform: (data) => {
        const raw = rowsOf(data);
        const projected = project(raw, FEEDBACK_KEEP, ROW_CAP);
        const rows = projected.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, clip(v)])));
        const times = raw.map((r) => r?.CtrlTime).filter(Boolean).sort();
        const stats = {
          byCtrlType: countBy(raw, (r) => r?.CtrlTypeName ?? r?.CtrlType),
          byDate: countBy(raw, (r) => String(r?.CtrlTime ?? '').slice(0, 10) || null, true),
          byHour: countBy(raw, (r) => String(r?.CtrlTime ?? '').slice(11, 13) || null, true),
          byTriValueType: countBy(raw, (r) => r?.TriValueTypeName),
          timeRange: { first: times[0] ?? null, last: times.at(-1) ?? null },
        };
        const notes = ['总次数看 total；stats 按本次全量命中记录计算，不受 rows 截断影响。byDate 按日、byHour 按 00—23 小时汇总（均取 CtrlTime）；timeRange 是实际记录范围，不是请求范围。'];
        if (raw.length > ROW_CAP) notes.push(`命中 ${raw.length} 行，rows 只返回前 ${ROW_CAP} 行；要逐条看完须缩小时间范围重查，不能拿已返回行数当总次数。`);
        return { ...projected, rows, stats, notes };
      },
      returns: {
        total: '馈电异常记录总次数（全量口径）',
        returned: '已返回行数（≤30）',
        truncated: '是否因超过 30 行被截断',
        stats: '{byCtrlType,byDate,byHour,byTriValueType,timeRange}，全量统计',
        rows: 'Tri/Ctrl/Feed 三组测点与控制类型、时间、异常时长等实证列，长文本折叠到 120 字',
        notes: '统计口径与截断说明',
      },
    },

    // ── 2. Sta1001InfoByUnit · 安全监控系统测点统计（一个煤矿一条）─────────────
    // 已直连上游实证（2026-11-06，单个实际煤矿）：返回 UnitId/UnitName/PointNum/AnalogNum/
    //   SwitchNum/ControlNum/GasNum/CONum/DustNum；上游把子系统固定为 1001（安全监控），只收 unitIds。
    {
      action: 'point-summary-by-unit',
      desc: '统计安全监控系统（子系统 1001）的测点数量，一个煤矿一条：PointNum 测点总数、AnalogNum 模拟量、SwitchNum 开关量、ControlNum 控制量（断电控制回路）、GasNum 瓦斯、CONum 一氧化碳、DustNum 粉尘。sum 为全部命中煤矿的逐列合计（单矿时与该行一致）。unitIds 省略=不限定煤矿。适合“某矿安全监控有多少测点/瓦斯测点多少个”；要按具体监测点类型拆开看用 point-count-by-unit-type，要明细用 points。',
      url: '/Base/Dev_PointInfo/Sta1001InfoByUnit',
      params: {
        unitIds: '可选，煤矿 Id，多个以英文逗号分隔（来自 resolve_unit_id）；省略=不限定煤矿',
      },
      caveats: [
        '只覆盖安全监控系统（1001）的测点定义数量：电力监控、人员定位、顶板监测等其它子系统不在内，不能当作全平台测点总数。',
        '这是测点台账数量，不是实时报警/异常条数，也不代表这些测点当前在线或数据正常。',
        'GasNum/CONum/DustNum 是瓦斯/一氧化碳/粉尘测点数量口径，与按监测点类型统计的 point-count-by-unit-type 结果可能因分类口径不同而有差异，不要交叉相减。',
        'ControlNum（断电控制回路）是开关量内的嵌套子集，实测麦垛山 AnalogNum 755 + SwitchNum 1097 = PointNum 1852；构成图不得把 ControlNum 与模拟量/开关量并列成扇区。',
      ],
      mapParams: (p = {}) => {
        const raw = p.unitIds ?? p.unitId;
        const text = (Array.isArray(raw) ? raw.join(',') : String(raw ?? '')).trim();
        const list = text ? text.split(',').map((x) => x.trim()).filter(Boolean) : [];
        if (list.some((x) => !/^[1-9]\d*$/.test(x))) {
          throw new Error('unitIds 须为正整数煤矿 Id，多个以英文逗号分隔（中文名先用 resolve_unit_id 解析）；0、-1 是伪选项，省略该参数才表示不限定');
        }
        // 上游 unitIds 为必填且无默认值：不限定时给空串（invoke 会保留空串、必填校验不拦）
        return { unitIds: [...new Set(list)].join(',') };
      },
      transform: (data) => {
        const rows = rowsOf(data);
        const NUM = ['PointNum', 'AnalogNum', 'SwitchNum', 'ControlNum', 'GasNum', 'CONum', 'DustNum'];
        const sum = Object.fromEntries(NUM.map((k) => [k, rows.reduce((acc, r) => acc + (Number(r?.[k]) || 0), 0)]));
        return {
          ...project(rows, ['UnitId', 'UnitName', ...NUM], 50),
          sum,
          // 图块数据在加工层先算好（与 point-count-tree 的 stats 同思路）：
          // 模拟量+开关量实测等于 PointNum；ControlNum 嵌套在开关量内不参与构成；气类三项是模拟量下的分类。
          breakdown: { 模拟量: sum.AnalogNum, 开关量: sum.SwitchNum },
          gasTypes: { 瓦斯: sum.GasNum, 一氧化碳: sum.CONum, 粉尘: sum.DustNum },
        };
      },
      returns: {
        total: '命中煤矿条数',
        returned: '已返回行数（≤50）',
        truncated: '是否超行数上限',
        sum: '全部命中煤矿的逐列合计（不受行数截断影响）',
        breakdown: '{模拟量, 开关量} 构成图数据（两者之和等于 PointNum）',
        gasTypes: '{瓦斯, 一氧化碳, 粉尘} 分类数量图数据',
        rows: '[{UnitId,UnitName,PointNum,AnalogNum,SwitchNum,ControlNum,GasNum,CONum,DustNum}]',
      },
    },

    // ── 3. GetOnePointControlRelaData · 与某点有控馈关系的点及实时数据 ─────────────
    // 安全监控专用入口（与 /Monitor/MPoint/ 同功能）。上游参数：unitId/pointId 必填 Int32，
    //   isReal 可选（1=查实时），btime/etime 可选 DateTime。
    // 【观察期】2026-11-06 实测：麦垛山煤矿的断电控制/馈电/甲烷等多种测点，isReal=0/1、带不带时间段，
    //   本接口与 MPoint 通用版均返回空串 data:""，真实字段结构未取证。
    //   故 transform 只做「空串识别 + JSON 解析 + 原样透传限行」，不套列白名单、不做分组统计。
    {
      action: 'point-control-rela',
      desc: '查询与某个安全监控测点有控馈（断电控制/馈电）关系的关联测点及其实时数据，用于安全监控控制关系场景。unitId、pointId 必填（pointId 先用 points 或 resolve_point_id 解析，不要编造）；isReal=1 表示查实时数据。btime/etime 可选成对出现。返回 rows 为关联点行（列名以真实回包为准，原样透传前 30 行）；total=0 且 rows 为空表示上游没有返回控馈关系数据（实测本矿多种测点均为空），这不等于“控馈关系正常”，也不等于该点自身实时值正常。要查测点本身的实时值或明细请改用 points 等动作。',
      keywords: ['测点控馈关系', '断电控馈', '控制关系', '馈电关系', '控馈关联测点', '关联测点实时数据', '断电控制关系', '馈电关联点'],
      url: '/SafeMonitor/SafeMPoint/GetOnePointControlRelaData',
      params: {
        unitId: '必填，单个煤矿 Id（通过 resolve_unit_id 按实际煤矿名称解析）',
        pointId: '必填，单个监测点 Id（先用 points 按名称/点号查，或 resolve_point_id 解析）',
        isReal: '可选，1=查询实时数据；0 或省略的含义上游未声明，实测均返回空',
        startDate: '可选，开始时间 YYYY-MM-DD[ HH:mm[:ss]]（上游 btime），须与 endDate 同时传；只给日期表示当天 00:00',
        endDate: '可选，结束时间（上游 etime），须与 startDate 同时传且晚于开始时间；不自动补次日',
      },
      caveats: [
        '本接口查的是“与该点有控馈关系的其它点及其实时数据”，不是该点本身的实时值，也不是全矿测点清单。',
        '回包结构未实证：returnDes 仅“data 中的 JSON”，且 2026-11-06 实测多种测点均返回空串；加工层按 JSON 解析后原样透传 + 限 30 行，不套列白名单、不做分类统计，正文只能引用 rows 里实际出现的字段。',
        'total=0 是“上游未返回控馈关系数据”（可能未配置控馈关系），不能解读成控馈关系正常/异常，也不能据此断言测点实时状态。',
        'isReal=0 与 btime/etime 的具体口径上游未声明（实测带不带都返回空），不要把它当作历史曲线接口使用。',
      ],
      mapParams: (p = {}) => {
        const oneId = (value, name) => {
          const text = String(value ?? '').trim();
          if (!/^[1-9]\d*$/.test(text)) {
            throw new Error(`${name} 必填且须为单个正整数 Id（煤矿用 resolve_unit_id、测点用 points/resolve_point_id 解析，不要编造）`);
          }
          return Number(text);
        };
        const out = { unitId: oneId(p.unitId, 'unitId'), pointId: oneId(p.pointId, 'pointId') };
        if (p.isReal !== undefined && p.isReal !== null && p.isReal !== '') {
          const n = Number(p.isReal);
          if (![0, 1].includes(n)) throw new Error('isReal 只能取 0 或 1（1=查实时数据）');
          out.isReal = n;
        }
        const beginText = String(p.startDate ?? '').trim();
        const endText = String(p.endDate ?? '').trim();
        if (beginText || endText) {
          const begin = parseLocal(beginText)?.date;
          const end = parseLocal(endText)?.date;
          if (!begin || !end) throw new Error('startDate/endDate 须成对出现，格式为 2026-11-05 或 2026-11-05 08:00:00');
          if (begin.getTime() >= end.getTime()) throw new Error('startDate 须早于 endDate');
          out.btime = fmt(begin);
          out.etime = fmt(end);
        }
        return out;
      },
      transform: (data, p = {}) => {
        const echo = { unitId: p.unitId ?? null, pointId: p.pointId ?? null, isReal: p.isReal ?? null };
        // 实测常态：上游返回空串。明确翻译成“无控馈关系数据”，而不是报错或“一切正常”
        if (data === '' || data === null || data === undefined) {
          return {
            ...echo, total: 0, returned: 0, truncated: false, rows: [],
            notes: ['上游返回空串：该测点在当前条件下没有控馈关系数据（可能未配置控馈关系）。这不代表控馈关系正常，也不代表该点实时值正常；2026-11-06 实测本矿断电控制/馈电/甲烷等测点均为此结果。'],
          };
        }
        // returnDes 为“data 中的 JSON”：非空字符串先试解析，解析不了就保留原文，绝不编造结构
        let payload = data;
        if (typeof data === 'string') {
          try { payload = JSON.parse(data); } catch {
            return { ...echo, total: 0, returned: 0, truncated: false, rows: [], raw: clip(data), notes: ['上游返回了非 JSON 文本，已原样保留在 raw（列结构未实证，未做加工）。'] };
          }
        }
        // 与其它未取证列结构的接口一致，复用 compact：去全空列、折叠长文本、限制行数。
        const result = compact(rowsOf(payload), { rowCap: ROW_CAP });
        const notes = ['列名以真实回包为准（上游未声明结构）：本处使用通用紧凑加工，不套列白名单、不做分类统计。'];
        if (result.truncated) notes.push(`命中 ${result.total} 行，rows 只透传前 ${ROW_CAP} 行；要逐条看完须收窄条件重查，不能拿已透传行数当总数。`);
        if (!result.total) notes.push('上游返回了空集合：该条件下无控馈关系数据，含义同空串，不代表控馈关系正常。');
        return { ...echo, ...result, notes };
      },
      returns: {
        unitId: '查询煤矿 Id（回显）',
        pointId: '查询测点 Id（回显）',
        isReal: '是否查实时（回显，未传为 null）',
        total: '关联点行数；0 表示上游未返回控馈关系数据',
        returned: '已透传行数（≤30）',
        truncated: '是否超 30 行被截断',
        rows: '关联点原始行（列名以真实回包为准，长文本折叠到 120 字）',
        notes: '空结果含义与列结构未实证的提醒',
      },
    },

  ],
};
