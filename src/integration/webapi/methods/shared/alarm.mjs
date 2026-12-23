// ============================================================================
// 二次处理方法库 · 监测监控历史报警（跨域共用）
// ----------------------------------------------------------------------------
// 两个接口各出一条动作，都挂进 8 个域（与 shared/point.mjs 同一份实现）：
//   · /Monitor/MHis/GetPointHisExRecord   → alarm-detail  （报警/异常明细，
//     reportCode=Monitor_MHis_FindPointAlarmDetail，模板 TempletID=39）
//   · /Monitor/MHis/GetMValueTypeAlarmSta → exception-sta （异常分类型统计，
//     reportCode=Monitor_MHis_FindPointExceptionSta，模板 TempletID=41）
//
// 实测（2026-11-06 直连 UPSTREAM_BASE，单矿安全监控子系统）：
//   · 明细 59 列，模板只显示 14 列（点号 / 地址 / 类型 / 单位 / 上限报警 / 上限断电 / 开始 / 结束 /
//     时长 / 期间最值 / 最值时间 / 状态 / 报警原因 / 操作），故行必须保持上游字段名原样：
//     投影或改名会让模板列空掉（"操作"列 Field=ope 上游本就没有，属模板虚拟列）；
//   · **明细里不止"报警"**：ValueStatusId 实测五种——20 报警 / 21 上限报警 / 11 上限预警 /
//     0 无监测值（断线） / 1 正常；AlarmLevel 对应 220 报警级 / 210 预警级 / 201 正常级 / null。
//     两周窗口 3077 条里有 543 条"无监测值"、8 条"正常"，不加 statuses 就等于把断线也当报警；
//   · ExTime 是异常持续秒数（与 ETIme−STime 一致）；ReasonDes（报警原因）与 LHTime 只有 403/3077 有值，
//     其余为未填报；开关量行的状态写在 DiscrText（无电 / 断开 / 有烟 / 无风 / 风门开 …）；
//   · **行内时间戳错位缺陷**：部分行 STime 是 2026 年，而 MaxValueTime / MinValueTime / LHTime
//     停在 2025-09-04（同一条行内），不能用 MaxValueTime 判断"最值发生在本次异常期间"；
//   · **上游按 10000 行硬截断**：total 是全量计数，rows最多 10000 条且按 STime 升序；
//     pageIndex / pageSize 传了不生效（实测 pageSize=100 仍回 8767 条）。2026-06 一个月 10137 条 → 已截断；
//   · 参数实测生效：statusIds（ValueStatusId，逗号多值 20+0=2963）、statusLevels（220/210/201）、
//     pointId（PointId，逗号多值 5+29=34）、mValueTypeId、subSysId、addrTypeIds、unitId；
//     minLen / maxLen 按 ExTime 秒过滤（minLen=600→450、maxLen=60→1132）；
//   · **conDebug（是否含调校）是死参数**：0 / 1 / true 都回 3077 条，故本层不暴露；
//   · **filterTxt 只匹配测点名称**：'皮带' 856 条、'甲烷' 285 条；点号 '032D10'、类型名 '其他开关量'、
//     地址类型 '其他位置类型' 全是 0 条（静默空，不报错）——点号/拉丁串不能交给 filterTxt，须本地比对；
//   · 时间：eTime 传空＝查到当前（05-01 起 → 26037 条）；bTime>eTime 静默 0 条、不报错；
//     'YYYY-MM-DD' 不带时分秒可用。数据保留期实测从 2026-03-28 起（2026-01/02 = 0 条），
//     2026-07、2026-08 为 0 条、2026-09 仅 4 条——连续空缺是采集/同步断档，不是"没报警"；
//   · 统计 16 列（isAddrTypeAlone=true 时 18 列，多 AddrTypeName/AddrTypeId）：TypeId/TypeName/
//     UnitId/UnitName/warnin/electric/fault/fault1/warninExTime/electricExtime/faultExTime/one~four；
//     次数三列 + 时长三列（秒），one~four 是分级（一级~四级，实测全 null、模板 IsShow=false）；
//   · **electric / fault / fault1 实测恒 0**（9 个月 21 类全 0）：本部署不统计断电与故障次数；
//     断电类事件只体现为类型"断电控制"（339 次）/"馈电"（562 次）的 warnin，不能说成"没有断电"；
//   · 统计与明细口径**不严格相等**：同窗口（05-01~05-14）甲烷 明细 报警132+上限报警79=211 vs 统计 200、
//     馈电 675 vs 562、风门 254 vs 254；引用哪个就以哪个为准，不要互相换算或校验；
//   · 统计**缺类型**：明细该窗口有 18 类（含 氧气 / 二氧化碳 / 其他模拟量），统计只有 15 类；
//     "统计里没有" ≠ "没发生"；
//   · subSysId 缺省（＝全部子系统）时统计会多出一行 TypeId/TypeName 为 null 的"未分类"汇总
//     （05-01~05-14 为 298 次，跨 9 个月 4536 次）；unitId 缺省走当前矿，实测不跨矿求和；
//   · 统计没有分页/周期参数，回包就是整段区间的单行汇总（每类一行），不受 10000 行限制，也不要
//     拿它当"按天趋势"——要逐日起伏得自己按日分别调用。
// ============================================================================
import { rowsOf } from '../../../../domain/primitives.mjs';

const URL_ALARM_DETAIL = '/Monitor/MHis/GetPointHisExRecord';
const URL_EXCEPTION_STA = '/Monitor/MHis/GetMValueTypeAlarmSta';
// 两个报表模板（C# 端维护）：只决定呈现列，方法侧不写死组件名。
const REPORT_ALARM = 'Monitor_MHis_FindPointAlarmDetail';
const REPORT_STA = 'Monitor_MHis_FindPointExceptionSta';

// 报警明细与异常统计都是"各系统通用"的监测历史，八个域都能问，一份实现绑 8 个插槽。
const CROSS_DOMAINS = ['gas', 'geology', 'equipment', 'video', 'location', 'disaster', 'comms', 'dataops'];

// 明细：单次最多 10000 行 + 2026-06 一个月就 10137 条，跨度放开只会静默截断。
const MAX_DETAIL_DAYS = 31;
// 统计：每类只回一行汇总（实测 9 个月 0.7s），跨度可以放到一年。
const MAX_STA_DAYS = 366;

const HAS_HAN = /[\u4e00-\u9fa5]/;
// 上行 ValueStatusId ↔ 中文名（实测全部取值：0/1/11/20/21）
const STATUS_TO_ID = { 报警: 20, 上限报警: 21, 上限预警: 11, 无监测值: 0, 正常: 1 };
// AlarmLevel ↔ 中文级（实测 201 正常级 / 210 预警级 / 220 报警级，null = 未定级）
const LEVEL_TO_ID = { 报警级: 220, 预警级: 210, 正常级: 201 };
const LEVEL_NAME = { 220: '报警级', 210: '预警级', 201: '正常级' };
// 本地关键词要比对的列：filterTxt 只管 Name，点号/类型名/地址类型都归本地
const DETAIL_TEXT_FIELDS = ['Code', 'Name', 'ValueTypeName', 'AddrTypeName', 'DiscrText', 'SubSysName'];

const pad = (n) => String(n).padStart(2, '0');
const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const blank = (v) => (typeof v === 'string' && v.trim() === '' ? null : v);
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const dayOf = (v) => {
  const s = str(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
};
const hasTime = (v) => /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(str(v).slice(0, 19));
const normTime = (v) => str(v).slice(0, 19).replace('T', ' ');
// 'YYYY-MM-DD' → 自然日序号（UTC 计算，避免本机时区把天数算歪）
const msOf = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const shiftDay = (day, delta) => {
  const [y, m, d] = day.split('-').map(Number);
  return ymd(new Date(Date.UTC(y, m - 1, d + delta)));
};
const dayCount = (start, end) => Math.round((msOf(end) - msOf(start)) / 86400000) + 1;
const dayOfTime = (v) => str(v).slice(0, 10);
const topList = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));

// "报警,上限报警" / "20,21" / 数组 → 上游 statusIds 文本；不能识别的词直接报错，别静默丢掉条件。
const statusIdsOf = (value) => {
  const text = (Array.isArray(value) ? value.join(',') : str(value));
  if (!text) return '';
  const ids = text.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    if (/^\d+$/.test(s)) return s;
    const id = STATUS_TO_ID[s];
    if (id === undefined) {
      throw new Error(`statuses 里的「${s}」不认识：只能是 报警 / 上限报警 / 上限预警 / 无监测值 / 正常，或对应 Id 20 / 21 / 11 / 0 / 1。`);
    }
    return String(id);
  });
  return [...new Set(ids)].join(',');
};
const levelIdsOf = (value) => {
  const text = (Array.isArray(value) ? value.join(',') : str(value));
  if (!text) return '';
  const ids = text.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    if (/^\d+$/.test(s)) return s;
    const id = LEVEL_TO_ID[s];
    if (id === undefined) {
      throw new Error(`levels 里的「${s}」不认识：只能是 报警级(220) / 预警级(210) / 正常级(201)。`);
    }
    return String(id);
  });
  return [...new Set(ids)].join(',');
};
const idListOf = (value, name) => {
  const text = (Array.isArray(value) ? value.join(',') : str(value));
  if (!text) return '';
  const ids = text.split(',').map((s) => s.trim()).filter(Boolean);
  if (ids.some((id) => !/^\d+$/.test(id))) {
    throw new Error(`${name} 只认数字 Id（多个用英文逗号分隔），收到 ${JSON.stringify(value)}；点号/名称请用 keyword，别塞进 Id 参数。`);
  }
  return ids.join(',');
};
// bTime/eTime 组装：只给日期＝按自然日（endDate 含当天，右开补到次日零点）；带时分秒＝按该时刻右开。
const timeRange = (p, maxDays, action) => {
  const startDay = dayOf(p.startDate);
  if (!startDay) {
    throw new Error(`${action} 需要 startDate（开始日期，格式 YYYY-MM-DD）；"最近一周""本月中旬"这类说法先换算成具体起止日期。`);
  }
  const endDay = dayOf(p.endDate) || startDay;
  if (!dayOf(p.endDate) && str(p.endDate)) {
    throw new Error(`endDate 不是合法日期（收到 ${JSON.stringify(p.endDate)}）；请传 YYYY-MM-DD，或省略表示只查 startDate 当天。`);
  }
  if (endDay < startDay) throw new Error(`endDate(${endDay}) 早于 startDate(${startDay})；起止写反了，请调整后重试。`);
  const days = dayCount(startDay, endDay);
  if (days > maxDays) {
    throw new Error(`跨度 ${days} 天超过 ${maxDays} 天上限；请缩小到 ${maxDays} 天内分段查询（本接口按月/按周取数更稳）。`);
  }
  return {
    startDay,
    endDay,
    bTime: hasTime(p.startDate) ? normTime(p.startDate) : `${startDay} 00:00:00`,
    eTime: hasTime(p.endDate) ? normTime(p.endDate) : `${shiftDay(endDay, 1)} 00:00:00`,
  };
};

export default {
  domain: CROSS_DOMAINS,
  methods: [
    {
      action: 'alarm-detail',
      fieldUnits: {ExTime:'秒', MaxValue:{column:'Unit'}, MinValue:{column:'Unit'}, AvgValue:{column:'Unit'}, UAlarm:{column:'Unit'}, UCut:{column:'Unit'}},
      desc: '监测监控历史报警/异常明细（一条异常片段一行）：点号 Code、测点 Name、类型 ValueTypeName、单位 Unit、'
        + '起止 STime/ETIme、时长 ExTime(秒)、期间最值 MaxValue/MaxValueTime、状态 statustxt（报警 / 上限报警 / 上限预警 / 无监测值 / 正常）、'
        + '报警原因 ReasonDes、限值 UAlarm/UCut、状态文本 DiscrText（无电 / 断开 / 有烟 / 无风 / 风门开 …）。'
        + '按日期区间必填查询；unitId/subSysId/valueTypeId/pointId/addrTypeIds 收窄范围，statuses 与 levels 选状态（不传＝连"无监测值""正常"一起回），'
        + 'minSeconds/maxSeconds 按持续时长过滤。total 是上游全量计数、returned 是实际回传行数，二者不等＝被上游 10000 行截断；'
        + 'stats 给出按状态/级别/类型/测点/按日的分布与时长汇总，以及无监测值条数、未填原因条数、行内时间戳错位的条数和最新数据时间。'
        + '问"某段时间报警多少条、哪些点最多、持续多久、什么原因"用本动作；问"按类型统计次数与时长"用 exception-sta。',
      url: URL_ALARM_DETAIL,
      params: {
        startDate: '开始日期（含），必填，格式 YYYY-MM-DD（也可带时分秒按时刻开始）',
        endDate: '结束日期（含当天，本层补到次日零点），省略＝startDate 当天；带时分秒则按该时刻右开。与 startDate 跨度不得超过 31 天',
        unitId: '煤矿 Id，可选（来自 resolve_unit_id）；省略走当前矿，实测不跨矿求和',
        subSysId: '子系统 Id，可选（来自 resolve_subsystem_id）；省略＝所有有数据的子系统。本部署报警只在 1001 安全监控下有数据',
        valueTypeId: '监测值类型 Id，可选（来自 resolve_value_type_id），如甲烷 10101 / 一氧化碳 10102；上游单值',
        pointId: '测点 Id（数字，多个英文逗号分隔，来自 point-def-list 的 PointId）；上游只认 Id，不认点号/名称',
        addrTypeIds: '地址类型 Id，可选，多个逗号分隔；传不存在的 Id 上游静默回 0 条',
        statuses: '状态筛选，可选：报警(20) / 上限报警(21) / 上限预警(11) / 无监测值(0) / 正常(1)，多个逗号分隔；不传＝全部状态（含断线与正常片段）',
        levels: '状态级别筛选，可选：报警级(220) / 预警级(210) / 正常级(201)，多个逗号分隔；用于只要报警级或只要预警级',
        minSeconds: '异常持续时长下限（秒，含），可选；上游按 ExTime 过滤',
        maxSeconds: '异常持续时长上限（秒，含），可选',
        keyword: '关键词，可选：含汉字时交给上游 filterTxt（实测只匹配测点名称，如"皮带""甲烷"）；点号/拉丁串由本层在点号·名称·类型·地址类型·状态文本上本地比对（上游 filterTxt 对点号恒回 0 条）',
      },
      caveats: [
        '明细里混着非报警状态：不传 statuses 时同一批数据含"无监测值（断线）"和"正常"片段（实测两周 3077 条里 543 条无监测值、8 条正常）。回答"报警多少条"必须传 statuses（或 levels 报警级/预警级），并把口径写清楚，不能把全部行数当报警次数。',
        '上游单次最多回 10000 行且按 STime 升序，total 才是全量计数：returned < total 就是截断（实测 2026-06 一个月 10137 条已截断）。截断时明细与 stats 都只覆盖区间前段，必须缩小日期或加 statuses/pointId 后再答，不能说"总共就这些"。',
        '数据连续性与保留期（实测 2026-11-06）：明细最早到 2026-03-28（2026-01/02 回 0 条），2026-07、2026-08 为 0 条、2026-09 仅 4 条。这些月份 0 条是采集/同步断档，不是"没有报警"；作答前先看 stats.latestTime 与返回的月份分布。',
        '"期间最值 / 最值对应时间"存在行内时间戳错位：部分行 STime 是 2026 年，而 MaxValueTime / MinValueTime / LHTime 停在 2025-09-04（同一条行里）。不要用 MaxValueTime 反推本次异常的峰值时刻，也不要据此算跨度；只有 stats.exceptions.staleTimestamp 为 0 时才可放心引用。',
        '时长口径用 ExTime（秒）或 stats.duration（分钟/小时），模板"时长"列也是这个秒数；ReasonDes/LHTime 只有约 13% 的行填报（实测 403/3077），为空不等于"没有原因"文档记录，只能报"未填原因条数"。',
        '关键词与状态/时长都属于查询条件：含汉字的关键词走上游 filterTxt（只匹配测点名称），点号/拉丁串走本地比对，因此 total 是过滤后的条数，stats.upstreamTotal 才是上游该区间的全量；界面重查按上游参数执行，本地过滤不会带回。',
      ],
      mapParams: (p = {}) => {
        const range = timeRange(p, MAX_DETAIL_DAYS, 'alarm-detail');
        const kw = str(p.keyword);
        const up = {
          bTime: range.bTime,
          eTime: range.eTime,
          unitId: str(p.unitId),
          subSysId: str(p.subSysId),
          mValueTypeId: str(p.valueTypeId),
          addrTypeIds: idListOf(p.addrTypeIds, 'addrTypeIds'),
          pointId: idListOf(p.pointId, 'pointId'),
          statusIds: statusIdsOf(p.statuses),
          statusLevels: levelIdsOf(p.levels),
          filterTxt: HAS_HAN.test(kw) ? kw : '', // 非汉字交给 transform 本地比对（上游对点号恒回 0 条）
        };
        const min = num(p.minSeconds);
        const max = num(p.maxSeconds);
        if (min != null) up.minLen = Math.round(min);
        if (max != null) up.maxLen = Math.round(max);
        return up;
      },
      transform: (data, p = {}) => {
        const raw = rowsOf(data);
        const upstreamTotal = num(data?.total) ?? raw.length;

        // 本地关键词（上游 filterTxt 只匹配名称，点号/类型/地址类型都要本地比对）
        const kw = str(p.keyword ?? p.filterTxt);
        const localFilter = Boolean(kw) && !HAS_HAN.test(kw);
        const hit = (r) => DETAIL_TEXT_FIELDS.some((k) => str(r?.[k]).toLowerCase().includes(kw.toLowerCase()));
        const rows = localFilter ? raw.filter(hit) : raw;
        const filteredOut = raw.length - rows.length;

        const byStatus = new Map();
        const byLevel = new Map();
        const byType = new Map();
        const byPoint = new Map();
        const byDay = new Map();
        const durations = [];
        let noValue = 0;
        let normal = 0;
        let reasonFilled = 0;
        let staleStamp = 0;
        let analogRows = 0;
        for (const r of rows) {
          const statusName = str(r.ValueStatusName) || '(空)';
          byStatus.set(statusName, (byStatus.get(statusName) ?? 0) + 1);
          const lv = r.AlarmLevel == null ? '(未定级)' : `${r.AlarmLevel} ${LEVEL_NAME[r.AlarmLevel] ?? ''}`.trim();
          byLevel.set(lv, (byLevel.get(lv) ?? 0) + 1);
          const type = str(r.ValueTypeName) || '(空)';
          byType.set(type, (byType.get(type) ?? 0) + 1);
          const name = str(r.Name) || '(空)';
          byPoint.set(name, (byPoint.get(name) ?? 0) + 1);
          const day = dayOfTime(r.STime);
          if (day) byDay.set(day, (byDay.get(day) ?? 0) + 1);
          if (r.ValueStatusId === 0) noValue++;
          if (r.ValueStatusId === 1) normal++;
          if (str(r.ReasonDes)) reasonFilled++;
          if (r.MaxValue !== null && r.MaxValue !== undefined) analogRows++;
          const y = day.slice(0, 4);
          const stale = [r.MaxValueTime, r.MinValueTime, r.LHTime].some((t) => {
            const ty = str(t).slice(0, 4);
            return /^\d{4}$/.test(ty) && /^\d{4}$/.test(y) && ty !== y;
          });
          if (stale) staleStamp++;
          const sec = num(r.ExTime);
          if (sec != null && sec > 0) durations.push(sec);
        }
        const durSum = durations.reduce((n, s) => n + s, 0);
        const dayKeys = [...byDay.keys()].sort();
        const latestTime = rows.reduce((acc, r) => (str(r.STime) > acc ? str(r.STime) : acc), '');

        const truncated = upstreamTotal > raw.length;
        const notes = [];
        if (truncated) {
          notes.push(`上游该区间共 ${upstreamTotal} 条，单次只回 ${raw.length} 条（按 STime 升序截断在 10000 行）：明细与 stats 都只覆盖区间前段，缩小日期或加 statuses / pointId 后重查。`);
        }
        if (localFilter) {
          notes.push(`关键词「${kw}」不含汉字，已改为取回结果后本地比对点号·名称·类型·地址类型·状态文本（上游 filterTxt 对点号恒回 0 条）；命中 ${rows.length} 条${truncated ? '，且受上面截断影响可能不全' : ''}。`);
        } else if (kw) {
          notes.push(`关键词「${kw}」走上游 filterTxt，实测它只匹配测点名称（不匹配点号/类型名/地址类型）；命中 ${rows.length} 条。`);
        }
        if (!kw && filteredOut === 0 && (noValue || normal)) {
          notes.push(`本批含 ${noValue} 条"无监测值（断线）"与 ${normal} 条"正常"片段，它们不是报警；报"报警次数/条数"请加 statuses（报警/上限报警/上限预警）或 levels=报警级。`);
        }
        if (staleStamp) {
          notes.push(`有 ${staleStamp} 条行的最值时间/原因录入时间与 STime 不同年份（实测停在 2025-09-04）：这些行不要用 MaxValueTime 反推峰值时刻。`);
        }
        if (!rows.length) {
          notes.push('本次 0 条：先确认 unitId / subSysId / valueTypeId / pointId 是否同一矿同一系统，再确认日期落在有数据的区间（实测保留期自 2026-03-28 起，2026-07/08 无数据）；0 条不能推断为"没有报警"。');
        }
        if (!str(p.unitId)) notes.push('未传 unitId：上游按当前默认煤矿查询，不是多矿汇总。');

        const scope = [
          `${p.startDate ?? ''} 至 ${p.endDate ?? ''}`,
          str(p.statuses) && `状态含「${str(p.statuses)}」`,
          str(p.keyword) && `关键词「${str(p.keyword)}」`,
        ].filter(Boolean).join(' · ');
        return {
          total: rows.length,
          upstreamTotal,
          returned: rows.length,
          truncated,
          // 只声明模板代码，view 由 core 的 publish 统一挂 report-table（方法侧不写死组件名）
          reportCode: REPORT_ALARM,
          title: `报警/异常明细${scope ? ` · ${scope}` : ''}`,
          ...(notes.length ? { notes } : {}),
          stats: {
            byStatus: topList(byStatus, 10),
            byLevel: topList(byLevel, 10),
            byType: topList(byType, 30),
            topPoints: topList(byPoint, 10),
            byDay: dayKeys.map((d) => ({ name: d, count: byDay.get(d) })),
            duration: durations.length
              ? {
                count: durations.length,
                minSeconds: Math.min(...durations),
                maxSeconds: Math.max(...durations),
                avgSeconds: Math.round((durSum / durations.length) * 10) / 10,
                sumHours: Math.round((durSum / 3600) * 10) / 10,
              }
              : null,
            exceptions: { noValue, normal, reasonFilled, analogRows, staleTimestamp: staleStamp },
            latestTime: latestTime || null,
          },
          // 行原样透传（59 列）：模板按 Field 取值，改名/裁剪会让列空掉
          rows: rows.map((r) => ({ ...(r || {}) })),
        };
      },
      returns: {
        total: '命中条数（本地关键词过滤后）',
        upstreamTotal: '上游该区间的全量计数（未本地过滤），与 returned 不等即被 10000 行截断',
        returned: '实际回传行数，回给模型的预览只有前 10 行，完整数据可通过 dataRef 读取',
        truncated: 'true＝上游只回了部分行（returned < upstreamTotal）',
        reportCode: '报表模板代码 Monitor_MHis_FindPointAlarmDetail（决定呈现列，方法侧不写死组件名）',
        title: '随信封下发的标题（含起止日期 / 状态 / 关键词条件）',
        stats: '{ byStatus 按状态条数, byLevel 按 AlarmLevel 条数, byType 按监测类型条数, topPoints 报警最多的 10 个测点, byDay 按日条数, duration { count,minSeconds,maxSeconds,avgSeconds,sumHours }（口径用这个）, exceptions { noValue 无监测值条数, normal 正常条数, reasonFilled 已填报警原因条数, analogRows 有最值的模拟量行数, staleTimestamp 行内时间戳错位条数 }, latestTime 本批最新开始时间 }',
        rows: '上游原始行（59 列，字段名未改、值未改写）。关键列：Code 点号 / Name 测点 / ValueTypeName 类型 / Unit 单位 / UAlarm·UCut 限值 / STime·ETIme 起止 / ExTime 时长(秒) / MaxValue·MaxValueTime 期间最值 / statustxt 状态 / ValueStatusId·ValueStatusName / AlarmLevel / ReasonDes 报警原因 / LHTime 原因录入时间 / DiscrText 状态文本',
        notes: '可选，说明截断、本地关键词、非报警状态混入、时间戳错位、空结果原因与缺省 unitId',
      },
    },
    {
      action: 'exception-sta',
      desc: '监测监控异常分类型统计（每类监测值一行）：TypeName 类型、warnin 报警次数、warninExTime 报警累计时长(秒)、'
        + 'electric/fault 断电·故障次数（本部署实测恒 0）、one~four 分级次数（实测全 null）。'
        + '按日期区间必填查询，跨度可到 366 天（上游只回汇总行、不受 10000 行限制）；unitId/subSysId/addrTypeIds 收窄范围，'
        + 'byAddrType=true 让上游按地址类型拆分（多回 AddrTypeName/AddrTypeId 两列）。'
        + 'stats 给出类型数、报警总次数、累计时长（小时）、按次数排序的类型榜与"次数为零"的类型清单。'
        + '不传 subSysId（＝全部子系统）时会多出一行 TypeId/TypeName 为空的"未分类"汇总，notes 会点名。',
      url: URL_EXCEPTION_STA,
      params: {
        startDate: '开始日期（含），必填，格式 YYYY-MM-DD（也可带时分秒）',
        endDate: '结束日期（含当天，本层补到次日零点），省略＝startDate 当天；带时分秒则按该时刻右开。跨度上限 366 天',
        unitId: '煤矿 Id，可选（来自 resolve_unit_id）；省略走当前矿，实测不跨矿求和',
        subSysId: '子系统 Id，可选（来自 resolve_subsystem_id）；省略＝全部子系统（会多一行"未分类"汇总）',
        addrTypeIds: '地址类型 Id，可选，多个逗号分隔；传不存在的 Id 静默回 0 行',
        byAddrType: 'true＝按地址类型单独统计（多回 AddrTypeName/AddrTypeId 两列、可能多行）；默认 false',
      },
      caveats: [
        'electric（断电次数）/ fault（故障次数）/ fault1 实测恒 0（9 个月 21 类全 0）：本部署不统计这两类次数。不能据此回答"没有断电/没有故障"——断电类事件只体现在类型"断电控制"/"馈电"的 warnin 与时长里。',
        '统计与明细口径不严格相等：同窗口甲烷明细报警 132+上限报警 79=211 vs 统计 200、馈电 675 vs 562、风门 254 vs 254。引用哪个口径就以哪个为准，不要互相换算、相加或拿一方校验另一方。',
        '统计类型不全：明细同一窗口有 18 类（含 氧气 / 二氧化碳 / 其他模拟量），统计只有 15 类。"统计里没有这一类"不等于没发生，需要该类请改用 alarm-detail 按类型过滤。',
        '类型名为空的行是"未分类"报警汇总（TypeId/TypeName 为 null），只在 subSysId 缺省（全部子系统）时出现：实测 05-01~05-14 为 298 次、跨 9 个月 4536 次。报"总报警次数"时应把它单独说明，不要并入某个类型。',
        'warninExTime 单位是秒（馈电 562 次 / 1356480 秒 ≈ 2413 秒/次），模板里"时长"按原始秒数显示；引用时长统一用 stats 里的小时数，别把秒当分钟。',
        '上游只有整段区间汇总，没有按天/按小时的周期参数：要逐日趋势必须自己按日分别调用，不要拿一次汇总结果画趋势或说"某天最高"。',
      ],
      mapParams: (p = {}) => {
        const range = timeRange(p, MAX_STA_DAYS, 'exception-sta');
        return {
          bTime: range.bTime,
          eTime: range.eTime,
          unitId: str(p.unitId),
          subSysId: str(p.subSysId),
          addrTypeIds: idListOf(p.addrTypeIds, 'addrTypeIds'),
          isAddrTypeAlone: p.byAddrType === true || str(p.byAddrType) === 'true' ? 'true' : 'false',
        };
      },
      transform: (data, p = {}) => {
        const rows = rowsOf(data);
        const upstreamTotal = num(data?.total) ?? rows.length;

        const byType = rows.map((r) => ({
          typeId: r.TypeId ?? null,
          typeName: blank(r.TypeName),
          addrTypeName: blank(r.AddrTypeName),
          alarmCount: num(r.warnin) ?? 0,
          alarmSeconds: num(r.warninExTime) ?? 0,
          alarmHours: Math.round(((num(r.warninExTime) ?? 0) / 3600) * 10) / 10,
          cutCount: num(r.electric) ?? 0,
          faultCount: num(r.fault) ?? 0,
        }));
        const sum = (k) => byType.reduce((n, r) => n + (r[k] ?? 0), 0);
        const alarmCount = sum('alarmCount');
        const alarmSeconds = sum('alarmSeconds');
        const unclassified = byType.filter((r) => r.typeName === null);
        const ranked = [...byType].filter((r) => r.typeName !== null).sort((a, b) => b.alarmCount - a.alarmCount);
        const cutTotal = sum('cutCount');
        const faultTotal = sum('faultCount');
        const cutFaultAllZero = cutTotal === 0 && faultTotal === 0;

        const notes = [];
        if (!rows.length) {
          notes.push('本次 0 行：确认 unitId / subSysId / addrTypeIds 是否有效、日期是否落在有数据的区间（实测有效数据自 2026-03 起）；0 行不能推断为"没有异常"。');
        }
        if (unclassified.length) {
          notes.push(`有 ${unclassified.length} 行未分类报警（TypeId/TypeName 为空，共 ${unclassified.reduce((n, r) => n + r.alarmCount, 0)} 次）：这是 subSysId 缺省（全部子系统）时的汇总行，不等于某个监测类型。`);
        }
        if (cutFaultAllZero) {
          notes.push('electric / fault 全为 0：本部署不统计断电与故障次数（不是"本期无断电"）；断电事件看"断电控制"/"馈电"类型的 warnin 与时长。');
        }
        if (str(p.byAddrType) === 'true' || p.byAddrType === true) {
          notes.push('已按地址类型拆分（isAddrTypeAlone=true）：本矿这些测点全在"其他位置类型"(99)，故行数不变、只多两列。');
        }
        if (!str(p.unitId)) notes.push('未传 unitId：上游按当前默认煤矿统计，不是多矿汇总。');

        const scope = [str(p.startDate) && `${str(p.startDate)} 至 ${str(p.endDate) || str(p.startDate)}`].filter(Boolean).join('');
        return {
          total: rows.length,
          upstreamTotal,
          returned: rows.length,
          truncated: false,
          // 只声明模板代码，view 由 core 的 publish 统一挂 report-table（方法侧不写死组件名）
          reportCode: REPORT_STA,
          title: `异常分类型统计${scope ? ` · ${scope}` : ''}`,
          ...(notes.length ? { notes } : {}),
          stats: {
            typeCount: ranked.length,
            unclassifiedCount: unclassified.length,
            alarmCount,
            alarmHours: Math.round((alarmSeconds / 3600) * 10) / 10,
            cutCount: cutTotal,
            faultCount: faultTotal,
            measured: { cut: !cutFaultAllZero, fault: !cutFaultAllZero },
            topType: ranked[0] ? { name: ranked[0].typeName, count: ranked[0].alarmCount, hours: ranked[0].alarmHours } : null,
            byType: ranked,
            zeroTypes: ranked.filter((r) => r.alarmCount === 0).map((r) => r.typeName),
          },
          // 行原样透传（16/18 列）：模板按 Field 取值（含 warnin/electric/fault/warninExTime 这些上游小写列名）
          rows: rows.map((r) => ({ ...(r || {}) })),
        };
      },
      returns: {
        total: '类型行数（上游每类一行）',
        upstreamTotal: '上游计数，通常等于 total；不等时以 total 为准',
        returned: '实际回传行数（这个接口不截断，一般等于 total）',
        reportCode: '报表模板代码 Monitor_MHis_FindPointExceptionSta（决定呈现列，方法侧不写死组件名）',
        title: '随信封下发的标题（含起止日期）',
        stats: '{ typeCount 已分类类型数, unclassifiedCount 未分类行数, alarmCount 报警总次数, alarmHours 报警累计小时（时长口径用这个）, cutCount/faultCount 断电·故障次数（本部署恒 0）, measured { cut, fault } 该两项是否可信, topType 次数最多的类型, byType 按次数降序的类型明细 [{ typeId, typeName, addrTypeName, alarmCount, alarmSeconds, alarmHours, cutCount, faultCount }], zeroTypes 次数为 0 的类型名 }',
        rows: '上游原始行（16 列；byAddrType=true 时 18 列）。关键列：TypeId/TypeName 类型 / warnin 报警次数 / warninExTime 报警累计秒数 / electric·fault·fault1 断电·故障次数（恒 0）/ one~four 分级次数（全 null）/ AddrTypeName·AddrTypeId（仅拆分时）',
        notes: '可选，说明空结果、未分类行、electric/fault 恒 0、按地址类型拆分与缺省 unitId',
      },
    },
  ],
};
