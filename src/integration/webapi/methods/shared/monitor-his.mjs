// ============================================================================
// 二次处理方法库 · 监测监控历史数据（跨域共用）
// ----------------------------------------------------------------------------
// 三个接口各出一条动作，都挂进 8 个域（与 shared/alarm.mjs 同一套 CROSS_DOMAINS）：
//   · /Monitor/MHis/GetStaRecord          → analog-sta   （模拟量周期统计，
//     reportCode=Monitor_MHis_FindStatData，模板 TempletID=46）
//   · /Monitor/MHis/GetRunRecord          → run-record    （测点运行记录快照，
//     reportCode=Monitor_MHis_FindRunRecord，模板 TempletID=44）
//   · /Monitor/MChart/GetRateChartData    → rate-chart    （开关量开机率统计，
//     reportCode=Monitor_MChart_FindRunningRateData，模板 TempletID=58）
//   · /Base/Dev_HisStaRecord/QueryPointMaxAvgValue → point-max-avg（测点在整段区间内的最值/均值，
//     一段一行的"全期统计"；与 GetStaRecord 的逐周期明细互补，无对应报表模板故不声明 reportCode）
//
// 实测要点（2026-11-07 直连 UPSTREAM_BASE，单矿安全监控子系统）：
//   · GetStaRecord 30 列，每 point×每 cycle 一行（Max/Min/Avg + StatusName + StaIndexTxt）；
//     cycle 单位分钟（5/10/30/60/120/1440）；statusIds 只认空串——传任何值（包括"1"）都回 0 行！
//     1852 气体测点 cycle=60 一天约 3345 行，cycle=5 可达 57350 行触发 10000 截断。
//   · GetRunRecord 40 列，是测点值变化时的状态快照；需传大量 pointIds 才能命中（单系统1852 气体
//     点一天仅 79 行）。10000 行截断同 alarm-detail，total 为全量计数。
//     仅近期有数据（Nov=6415, Apr=28140），Oct/May 为 0——系统中间有断档。
//   · GetRateChartData 17 列（开机率/停机率/故障率 + 时长/次数），本部署全部返回 0 行——
//     系统未配置开机率数据采集。接口存在、模板注册但无数据，需 caveats 说明。
//     cycle 使用枚举(1时/2班/3天/4旬/5月)而非分钟，与 GetStaRecord 不同。
//   · 三个接口都是 GET 前缀、POST 方法，符合 READ_RE 判别规则。
// ============================================================================
import { rowsOf } from '../../../../domain/primitives.mjs';

const URL_STA = '/Monitor/MHis/GetStaRecord';
const URL_RUN = '/Monitor/MHis/GetRunRecord';
const URL_RATE = '/Monitor/MChart/GetRateChartData';
const URL_MAXAVG = '/Base/Dev_HisStaRecord/QueryPointMaxAvgValue';

const REPORT_STA = 'Monitor_MHis_FindStatData';
const REPORT_RUN = 'Monitor_MHis_FindRunRecord';
const REPORT_RATE = 'Monitor_MChart_FindRunningRateData';

const CROSS_DOMAINS = ['gas', 'geology', 'equipment', 'video', 'location', 'disaster', 'comms', 'dataops'];

// ─── helpers ────────────────────────────────────────────────────────────────
const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const dayOf = (v) => {
  const s = str(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
};
const hasTime = (v) => /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(str(v).slice(0, 19));
const normTime = (v) => str(v).slice(0, 19).replace('T', ' ');
const shiftDay = (day, delta) => {
  const [y, m, d] = day.split('-').map(Number);
  return ymd(new Date(Date.UTC(y, m - 1, d + delta)));
};
const dayCount = (a, b) => {
  const [ya, ma, da] = a.split('-').map(Number);
  const [yb, mb, db] = b.split('-').map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86400000) + 1;
};

// GetRunRecord 10000 行截断，建议单次跨度不超 7 天
const MAX_RUN_DAYS = 7;
// GetStaRecord 也 10000 行截断，cycle 越小行越多
const MAX_STA_DAYS = 3;
// GetRateChartData 跨度可到 31 天（每点×每周期一行，数据少时安全）
const MAX_RATE_DAYS = 31;

const timeRange = (p, maxDays, action) => {
  const startDay = dayOf(p.startDate);
  if (!startDay) {
    throw new Error(`${action} 需要 startDate（YYYY-MM-DD）；请给出具体日期。`);
  }
  const endDay = dayOf(p.endDate) || startDay;
  if (endDay < startDay) throw new Error(`endDate(${endDay}) 早于 startDate(${startDay})。`);
  const days = dayCount(startDay, endDay);
  if (days > maxDays) {
    throw new Error(`${action} 跨度 ${days} 天超过 ${maxDays} 天上限，请缩小日期范围分段查询。`);
  }
  return {
    bTime: hasTime(p.startDate) ? normTime(p.startDate) : `${startDay} 00:00:00`,
    eTime: hasTime(p.endDate) ? normTime(p.endDate) : `${shiftDay(endDay, 1)} 00:00:00`,
  };
};

// ─── cycle 处理 ──────────────────────────────────────────────────────────────
// GetStaRecord: cycle=分钟数; GetRateChartData: cycle=枚举 1-5
const STA_CYCLES = [5, 10, 15, 30, 60, 120, 240, 480, 720, 1440];
const STA_CYCLE_LABEL = { 5: '5分钟', 10: '10分钟', 15: '15分钟', 30: '30分钟', 60: '1小时', 120: '2小时', 240: '4小时', 480: '8小时', 720: '12小时', 1440: '24小时' };
const RATE_CYCLES = { 1: '小时', 2: '班', 3: '天', 4: '旬', 5: '月' };

const parseStaCycle = (v) => {
  const n = num(v);
  if (n !== null && STA_CYCLES.includes(n)) return String(n);
  // 中文简写兼容
  const s = str(v);
  if (/^(\d+)(分钟|min)/.test(s)) { const m = s.match(/^(\d+)/); if (STA_CYCLES.includes(+m[1])) return m[1]; }
  if (/^(\d+)(小时|h)$/.test(s)) { const m = s.match(/^(\d+)/); const mins = +m[1] * 60; if (STA_CYCLES.includes(mins)) return String(mins); }
  if (/^(\d+)(天|d)$/.test(s)) { const m = s.match(/^(\d+)/); const mins = +m[1] * 1440; if (STA_CYCLES.includes(mins)) return String(mins); }
  throw new Error(`analog-sta cycle 只认分钟数值（${STA_CYCLES.join('/')}），收到 ${JSON.stringify(v)}；也可用"1小时""2小时""1天"等简写。`);
};
const parseRateCycle = (v) => {
  const n = num(v);
  if (n !== null && RATE_CYCLES[n]) return String(n);
  const s = str(v);
  const idx = Object.values(RATE_CYCLES).indexOf(s);
  if (idx >= 0) return String(idx + 1);
  throw new Error(`rate-chart cycle 只认枚举 1(小时)/2(班)/3(天)/4(旬)/5(月)，收到 ${JSON.stringify(v)}。`);
};

// ─── pointIds 处理 ──────────────────────────────────────────────────────────
const idListOf = (value, name) => {
  const text = (Array.isArray(value) ? value.join(',') : str(value));
  if (!text) return '';
  const ids = text.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean);
  if (ids.some((id) => !/^\d+$/.test(id))) {
    throw new Error(`${name} 只认数字 PointId（多个用英文逗号分隔），收到 ${JSON.stringify(value)}；点号/名称请先用 point-def-list 解析。`);
  }
  return ids.join(',');
};

// ─── stats helper ───────────────────────────────────────────────────────────
const topList = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));

export default {
  domain: CROSS_DOMAINS,
  methods: [
    // ──────────────────────────────────────────────────────────────────────────
    {
      action: 'analog-sta',
      desc: '监测监控模拟量周期统计（每测点×每统计周期一行）：点号 Code、测点 Name、类型 ValueTypeName、'
        + '单位 Unit、统计周期文本 StaIndexTxt、最大值 MaxValue/MaxValueTime、最小值 MinValue/MinValueTime、'
        + '平均值 AvgValue、状态 StatusName、上限报警值 UAlarm。'
        + 'startDate/endDate 必填，cycle 为分钟制统计周期（5/10/30/60/120/1440），pointIds 为数字测点 ID 集（来自 point-def-list）。'
        + 'statusIds 本层强制置空（上游传任何值都导致 0 行）。subSysId/mTypeId 可选收窄。'
        + '10000 行截断：total 为全量，returned 为实回行数，二者不等即被截断（cycle=5 一天可超 5 万行）。',
      url: URL_STA,
      params: {
        startDate: '开始日期（含），必填，格式 YYYY-MM-DD',
        endDate: '结束日期（含当天），省略＝startDate 当天。跨度上限 3 天（防截断）',
        pointIds: '测点 PointId（数字，多个英文逗号分隔，来自 point-def-list），必填',
        cycle: '统计周期（分钟），必填：5/10/15/30/60/120/240/480/720/1440，也支持"1小时""1天"等简写',
        unitId: '煤矿 Id，可选（来自 resolve_unit_id）；省略走当前矿',
        subSysId: '子系统 Id，可选（来自 resolve_subsystem_id）',
        valueTypeId: '监测值类型 Id（mTypeId），可选；如 10101=甲烷。不传则不过滤',
        addrId: '地址 Id，可选',
      },
      caveats: [
        'statusIds 是个"必填但不可填值"的陷阱参数：上游实测传任何非空值（包括"1"对应数据中存在的正常状态）都会导致 0 行。本层强制发空串，不对外暴露。',
        'cycle 越小行数越多（如 1000 点×cycle=5×一天=28.8万行），远超 10000 行上限；建议 cycle≥60 且跨度≤1天，必要时分日查询。',
        '10000 行截断：total 为全量计数，rows 最多 10000。截断时 stats 只覆盖前段。',
        '本接口无关键词过滤，只按 PointId 直接命中。若用户只有点号/名称，须先走 point-def-list 解析。',
      ],
      mapParams: (p = {}) => {
        const range = timeRange(p, MAX_STA_DAYS, 'analog-sta');
        const pid = idListOf(p.pointIds, 'pointIds');
        if (!pid) throw new Error('analog-sta 的 pointIds 不能为空，请提供至少一个数字 PointId。');
        return {
          unitId: str(p.unitId),
          subSysId: str(p.subSysId),
          pointIds: pid,
          mTypeId: str(p.valueTypeId),
          bTime: range.bTime,
          eTime: range.eTime,
          cycle: parseStaCycle(p.cycle ?? 60),
          addrId: str(p.addrId),
          devClassId: '',
          propId: '',
          statusIds: '',
          thanLevel: '',
        };
      },
      transform: (data, p = {}) => {
        const rows = rowsOf(data);
        const upstreamTotal = num(data?.total) ?? rows.length;
        const truncated = upstreamTotal > rows.length;

        // stats
        const byType = new Map();
        const byStatus = new Map();
        const byPoint = new Map();
        const values = [];
        for (const r of rows) {
          const type = str(r.ValueTypeName) || '(空)';
          byType.set(type, (byType.get(type) ?? 0) + 1);
          const st = str(r.StatusName) || '(空)';
          byStatus.set(st, (byStatus.get(st) ?? 0) + 1);
          const pn = str(r.Name) || str(r.Code) || '(空)';
          byPoint.set(pn, (byPoint.get(pn) ?? 0) + 1);
          const mv = num(r.MaxValue);
          if (mv !== null) values.push(mv);
        }

        const notes = [];
        if (truncated) {
          notes.push(`上游该区间共 ${upstreamTotal} 行，实回 ${rows.length} 行（10000 行截断）：stats 只覆盖前段，请增大 cycle 或缩短日期。`);
        }
        if (!rows.length) {
          notes.push('0 行：确认 pointIds 正确、日期有数据（本部署保留期不规则）、cycle 不为 0。');
        }

        const cycleMin = num(p.cycle ?? 60) ?? 60;
        const scope = `${p.startDate ?? ''} 至 ${p.endDate ?? ''} · ${STA_CYCLE_LABEL[cycleMin] ?? cycleMin + '分钟'}`;
        return {
          total: rows.length,
          upstreamTotal,
          returned: rows.length,
          truncated,
          reportCode: REPORT_STA,
          title: `模拟量周期统计 · ${scope}`,
          ...(notes.length ? { notes } : {}),
          stats: {
            cycleMinutes: cycleMin,
            byType: topList(byType, 20),
            byStatus: topList(byStatus, 10),
            pointCount: byPoint.size,
            topPoints: topList(byPoint, 10),
            maxValue: values.length ? Math.max(...values) : null,
            minValue: values.length ? Math.min(...values) : null,
          },
          rows: rows.map((r) => ({ ...(r || {}) })),
        };
      },
      returns: {
        total: '实回行数',
        upstreamTotal: '上游全量计数（不等＝截断）',
        reportCode: '报表模板 Monitor_MHis_FindStatData（TempletID=46）',
        title: '标题（含日期/cycle）',
        stats: '{ cycleMinutes, byType, byStatus, pointCount, topPoints, maxValue, minValue }',
        rows: '上游原始行（30 列，字段名未改）。关键列：Code 点号 / Name 测点 / ValueTypeName 类型 / Unit 单位 / StaIndexTxt 周期文本 / MaxValue·MinValue·AvgValue 最值均值 / StatusName 状态 / UAlarm 报警限值',
        notes: '截断/空结果提示',
      },
    },
    // ──────────────────────────────────────────────────────────────────────────
    {
      action: 'run-record',
      desc: '监测监控运行记录（测点值变化时的状态记录，一行一个变化点）：PointId、Code 点号、Name 测点、'
        + 'Value 数值、ShowText 显示值、ValueTime 值时间、StatusTxt 状态、IsRunState 是否运行态、'
        + 'ValueStatusName 值状态、DevStatusName 设备状态、UAlarm/UCut/UWarn 限值、SubSysId/SubSysName 子系统。'
        + 'startDate/endDate 必填，pointIds 为数字测点 ID 集。'
        + '40 列全量透传走报表模板。10000 行截断同 alarm-detail。'
        + '本部署数据保留不规则（Oct/May=0，Apr/Nov=有），0 行不等于没有运行。',
      url: URL_RUN,
      params: {
        startDate: '开始日期（含），必填，格式 YYYY-MM-DD',
        endDate: '结束日期（含当天），省略＝startDate 当天。跨度上限 7 天',
        pointIds: '测点 PointId（数字，多个英文逗号分隔），必填；注意需传足够多点才有数据',
        unitId: '煤矿 Id，可选（来自 resolve_unit_id）',
      },
      caveats: [
        'GetRunRecord 数据分布不均匀：本部署实测仅个别日期有运行记录（Nov5=79行/仅气体类，Apr1≈28000行），中间月份（Oct/May）全部为 0。0 行不代表系统没有运行，只代表没有采样记录。',
        'pointIds 不能为空：与 alarm-detail 不同，此接口必须显式传 PointId 集。单传 5-50 个可能返回 0，传数百至千余才能覆盖有数据的测点。建议来自 point-def-list 全量结果。',
        '10000 行截断（同 alarm-detail）：total 为全量计数，rows 最多 10000；大跨度或大批量点时容易触发。缩小日期/减点可缓解。',
        '本接口不暴露 subSysId 过滤——上游按 pointIds 直接定位，子系统信息只在回包列中体现。',
      ],
      mapParams: (p = {}) => {
        const range = timeRange(p, MAX_RUN_DAYS, 'run-record');
        const pid = idListOf(p.pointIds, 'pointIds');
        if (!pid) throw new Error('run-record 的 pointIds 不能为空。');
        return {
          unitId: str(p.unitId),
          bTime: range.bTime,
          eTime: range.eTime,
          pointIds: pid,
        };
      },
      transform: (data, p = {}) => {
        const rows = rowsOf(data);
        const upstreamTotal = num(data?.total) ?? rows.length;
        const truncated = upstreamTotal > rows.length;

        const byType = new Map();
        const byStatus = new Map();
        const bySubSys = new Map();
        let runCount = 0;
        for (const r of rows) {
          const type = str(r.ValueTypeName) || '(空)';
          byType.set(type, (byType.get(type) ?? 0) + 1);
          const st = str(r.StatusTxt) || '(空)';
          byStatus.set(st, (byStatus.get(st) ?? 0) + 1);
          const ss = str(r.SubSysName) || (r.SubSysId ? String(r.SubSysId) : '(空)');
          bySubSys.set(ss, (bySubSys.get(ss) ?? 0) + 1);
          if (r.IsRunState === true) runCount++;
        }

        const notes = [];
        if (truncated) {
          notes.push(`上游共 ${upstreamTotal} 行，实回 ${rows.length} 行（10000 行截断）：stats 只覆盖前段，缩小日期或减点重查。`);
        }
        if (!rows.length) {
          notes.push('0 行：本部署运行记录数据不连续（部分月份无采样），且需传足够多 pointIds（数百以上）才能命中。0 行不能推断为"没有运行"。');
        }

        const scope = p.startDate ? `${p.startDate} 至 ${p.endDate || p.startDate}` : '';
        return {
          total: rows.length,
          upstreamTotal,
          returned: rows.length,
          truncated,
          reportCode: REPORT_RUN,
          title: `运行记录${scope ? ` · ${scope}` : ''}`,
          ...(notes.length ? { notes } : {}),
          stats: {
            byType: topList(byType, 20),
            byStatus: topList(byStatus, 10),
            bySubSys: topList(bySubSys, 10),
            runCount,
            pointCount: new Set(rows.map((r) => r.PointId)).size,
          },
          rows: rows.map((r) => ({ ...(r || {}) })),
        };
      },
      returns: {
        total: '实回行数',
        upstreamTotal: '上游全量计数',
        reportCode: '报表模板 Monitor_MHis_FindRunRecord（TempletID=44）',
        title: '标题',
        stats: '{ byType, byStatus, bySubSys, runCount, pointCount }',
        rows: '上游原始行（40 列，字段名未改）。关键列：PointId/Code/Name 测点 / Value/ShowText 值 / ValueTime 时间 / StatusTxt 状态 / IsRunState 运行态 / ValueStatusName/DevStatusName 值/设备状态 / UAlarm/UCut/UWarn 限值 / SubSysId/SubSysName 子系统',
        notes: '截断/空结果提示',
      },
    },
    // ──────────────────────────────────────────────────────────────────────────
    {
      action: 'point-trend',
      desc: '取测点最近的连续变化序列，直接用于画折线趋势图。上游单次周期统计有 3 天跨度与 10000 行限制，'
        + '本动作先查该测点最后一次统计时间，再以它为准往前取 days 天，自动按 3 天分段拼接、去重、按时间排序。'
        + '输出两种形状：rows 为长表（每行一天/一个周期，含 time/max/min/avg），seriesRows 为宽表（字段 p1..pN 对应各测点的取值），'
        + 'stats.pointNames 给出 p1..pN 对应的测点名与单位。画多测点折线时用 seriesRows 配 series。'
        + '⚠ 时间基准是"数据最后一天"而不是今天：上游某些子系统的数据可能停在几个月前，返回值里 stats.dataTo 会说明真实截止时间，正文必须据此说明趋势区间，不能表述成"最近几天"。',
      url: URL_STA,
      params: {
        pointIds: '测点 PointId（数字，多个英文逗号分隔，来自 point-def-list），必填',
        days: '取数据最后一天往前多少天（1～31，默认 7）',
        cycle: '统计周期（分钟）：5/10/15/30/60/120/240/480/720/1440，默认 1440（每日一点）',
        unitId: '煤矿 Id，可选；省略走当前矿',
        subSysId: '子系统 Id，可选',
        addrId: '地址 Id，可选',
        valueTypeId: '监测值类型 Id（mTypeId），可选',
      },
      caveats: [
        '时间基准取该测点最后一次统计时间：数据可能停在数月前，区间由 stats.dataFrom/dataTo 给出，不能表述为"近期趋势"。',
        '上游单次最多回 10 行（实测），本动作已按 3 天分段拼接；分段失败会在 stats.failedRanges 里计数，成功段照常返回。',
        '数值为 null 的周期表示该周期无统计，折线会断开；不要把 null 当 0。',
        '多测点共用同一时间轴；某测点缺某个周期时该点为空，不代表该周期整体无数据。',
      ],
      mapParams: (p = {}) => {
        const pid = idListOf(p.pointIds, 'pointIds');
        if (!pid) throw new Error('point-trend 的 pointIds 不能为空，请提供至少一个数字 PointId。');
        // unitId/subSysId/addrId 保持原值（不要 str）：编排的数据范围校验按 JSON 全等比对，
        //   把数字 UnitId 转成字符串会被判成"查询范围不匹配"。编码成查询串由底层处理。
        return {
          unitId: p.unitId ?? undefined,
          subSysId: p.subSysId ?? undefined,
          pointIds: pid,
          addrId: p.addrId ?? undefined,
          mTypeId: p.valueTypeId ?? undefined,
          days: Math.min(Math.max(num(p.days) ?? 7, 1), 31),
          cycle: parseStaCycle(p.cycle ?? 1440),
        };
      },
      // 多请求：探最后时间 → 分段取周期统计 → 合并去重。
      fetch: async (fetchData, p) => {
        const pad = (n) => String(n).padStart(2, '0');
        const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        const dayMs = 86400000;

        // ① 先确认该测点数据到底停在哪天（宽区间取最值统计，顺带拿 dataRange）。
        //   mValueTypeIds 是目录里的必填项，这里传空串表示不按类型过滤。
        const probe = await fetchData(URL_MAXAVG, {
          beginTime: '2000-01-01 00:00:00', endTime: '2099-12-31 00:00:00',
          unitId: p.unitId, subSysIds: p.subSysId, addrIds: p.addrId, mValueTypeIds: '', pointIds: p.pointIds,
        });
        const probeRows = probe.error ? [] : (Array.isArray(probe.data) ? probe.data : probe.data?.rows ?? []);
        const latestStr = probeRows.map((r) => str(r?.MaxStaTime) || str(r?.MaxValueTime)).filter(Boolean).sort().pop() ?? null;
        if (probe.error) return { ok: true, data: { error: probe.error, rows: [], seriesRows: [], pointNames: {}, failures: 1 } };
        if (!latestStr) return { ok: true, data: { rows: [], seriesRows: [], pointNames: {}, failures: 0, noData: true } };

        const latest = new Date(`${latestStr.slice(0, 10)}T00:00:00`);
        const from = new Date(latest.getTime() - (p.days - 1) * dayMs);
        const to = latest;

        // ② 按 3 天一段（上游跨度上限）切分，逐段取周期统计。
        const chunks = [];
        for (let s = new Date(from); s <= to; s = new Date(s.getTime() + 3 * dayMs)) {
          const e = new Date(Math.min(s.getTime() + 2 * dayMs, to.getTime()));
          chunks.push([fmt(s), fmt(e)]);
        }
        const results = await Promise.all(chunks.map(([b, e]) => fetchData(URL_STA, {
          unitId: p.unitId, subSysId: p.subSysId, pointIds: p.pointIds, mTypeId: p.mTypeId,
          addrId: p.addrId, devClassId: '', propId: '', statusIds: '', thanLevel: '',
          bTime: `${b} 00:00:00`, eTime: `${fmt(new Date(new Date(`${e}T00:00:00`).getTime() + dayMs))} 00:00:00`, cycle: p.cycle,
        })));
        const failures = results.filter((r) => r.error).length;
        const all = results.flatMap((r) => (r.error ? [] : (Array.isArray(r.data) ? r.data : r.data?.rows ?? [])));

        // ③ 去重并按时间排序。
        //   ⚠ 不能用 StaIndex 去重：它是"段内周期序号"，每次请求都从 0 重新计数，
        //   多段拼接时会把这几天都当成 0 号周期而互相覆盖。用真实时间（StaTime / StaIndexTxt）才唯一。
        const seen = new Set();
        const dedup = [];
        for (const r of all) {
          const key = `${r?.PointId}#${str(r?.StaTime) || str(r?.StaIndexTxt)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          dedup.push(r);
        }
        dedup.sort((a, b) => (str(a?.StaTime) || str(a?.StaIndexTxt)).localeCompare(str(b?.StaTime) || str(b?.StaIndexTxt)));

        const pointNames = {};
        const names = [...new Set(dedup.map((r) => str(r?.Name) || str(r?.Code) || '(空)'))];
        names.forEach((n, i) => { pointNames[`p${i + 1}`] = n; });
        return {
          ok: true,
          data: {
            days: p.days, cycleMinutes: Number(p.cycle), dataFrom: fmt(from), dataTo: fmt(to),
            pointNames, failures, chunks: chunks.length,
            rows: dedup,
          },
        };
      },
      transform: (data = {}) => {
        const raw = data.rows ?? [];
        const pointNames = data.pointNames ?? {};
        const nameToKey = Object.fromEntries(Object.entries(pointNames).map(([k, v]) => [v, k]));
        const label = (r) => str(r?.StaIndexTxt) || str(r?.StaTime) || str(r?.StaIndex) || '';
        // 时间轴：所有出现过的统计周期并集，保证多测点对同一时间刻度。
        // 时间轴按真实统计时间排序：StaIndex 在分段拼接后每段从 0 重来，不能用来排序。
        const timeOf = new Map();
        for (const r of raw) {
          const t = str(r?.StaTime);
          if (t && !timeOf.has(label(r))) timeOf.set(label(r), t);
        }
        const times = [...new Set(raw.map(label))].sort((a, b) => (timeOf.get(a) ?? a).localeCompare(timeOf.get(b) ?? b));
        const byTime = new Map(times.map((t) => [t, { time: t }]));
        const series = {};
        for (const r of raw) {
          const nm = str(r?.Name) || str(r?.Code) || '(空)';
          const key = nameToKey[nm];
          const row = byTime.get(label(r));
          if (!row || !key) continue;
          row[key] = num(r?.MaxValue);
          series[key] ??= { name: nm, unit: str(r?.Unit), points: 0 };
          if (num(r?.MaxValue) !== null) series[key].points += 1;
        }
        const seriesRows = [...byTime.values()];
        // 长表只留画图与正文需要的列。
        const rows = raw.map((r) => ({
          time: label(r),
          name: str(r?.Name) || str(r?.Code),
          valueType: str(r?.ValueTypeName),
          unit: str(r?.Unit),
          max: num(r?.MaxValue),
          min: num(r?.MinValue),
          avg: num(r?.AvgValue),
          status: str(r?.StatusName),
        }));
        return {
          total: rows.length,
          returned: rows.length,
          truncated: (data.failures ?? 0) > 0,
          title: `测点趋势 · ${data.dataFrom ?? ''} 至 ${data.dataTo ?? ''}`,
          ...(rows.length ? {} : { notes: ['该测点在查询范围内没有周期统计，画不出趋势；先确认数据是否上送。'] }),
          stats: {
            dataFrom: data.dataFrom ?? null,
            dataTo: data.dataTo ?? null,
            days: data.days ?? null,
            cycleMinutes: data.cycleMinutes ?? null,
            chunks: data.chunks ?? 0,
            failedRanges: data.failures ?? 0,
            pointNames,
            series,
            times: times.length,
          },
          rows,
          seriesRows,
        };
      },
    },
    // ──────────────────────────────────────────────────────────────────────────
    {
      action: 'rate-chart',
      desc: '监测监控开关量开机率统计（每测点×每统计周期一行）：Code 点号、Name 测点、ValueTypeName 类型、'
        + 'StaTime 统计时间、TotalRunLen 运行时长、TotalStopLen 停机时长、TotalRunNum 开机次数、'
        + 'RunPercent 开机率(%)、StopPercent 停机率(%)、TotalExLen 故障时长、TotalExNum 故障次数、ExPercent 故障率(%)。'
        + 'startDate/endDate 必填，pointIds 必填（开关量测点 ID 集），cycle 枚举：1(小时)/2(班)/3(天)/4(旬)/5(月)。'
        + 'isCompletion 控制是否补全无数据周期。⚠ 本部署全部返回 0 行（未接入开机率采集），接口与模板存在但无数据。',
      url: URL_RATE,
      params: {
        startDate: '开始日期（含），必填，格式 YYYY-MM-DD',
        endDate: '结束日期（含当天），省略＝startDate 当天。跨度上限 31 天',
        pointIds: '开关量测点 PointId（数字，多个英文逗号分隔），必填',
        cycle: '统计周期枚举：1=小时 / 2=班 / 3=天 / 4=旬 / 5=月。默认 3（天）',
        unitId: '煤矿 Id，可选（来自 resolve_unit_id）',
        isCompletion: '是否补全空闲周期（true/false），默认 false',
      },
      caveats: [
        '本部署实测所有开关量测点（含开停/主扇/局扇/馈电/皮带等）在全日期范围内均返回 0 行——开机率采集未接入。接口与模板(TempletID=58)注册但无数据源。0 行不能推断为"设备没运行"。',
        'cycle 是枚举值（1-5）而非分钟数，与 analog-sta 的 cycle 含义完全不同。传 60 不会报错但上游只认 1/2/3/4/5。',
      ],
      mapParams: (p = {}) => {
        const range = timeRange(p, MAX_RATE_DAYS, 'rate-chart');
        const pid = idListOf(p.pointIds, 'pointIds');
        if (!pid) throw new Error('rate-chart 的 pointIds 不能为空。');
        return {
          unitId: str(p.unitId),
          pointIds: pid,
          bTime: range.bTime,
          eTime: range.eTime,
          cycle: parseRateCycle(p.cycle ?? 3),
          isCompletiondData: p.isCompletion === true || str(p.isCompletion) === 'true' ? 'true' : 'false',
        };
      },
      transform: (data, p = {}) => {
        const rows = rowsOf(data);
        const upstreamTotal = num(data?.total) ?? rows.length;
        const truncated = upstreamTotal > rows.length;

        let avgRun = 0;
        let avgStop = 0;
        let avgEx = 0;
        let cnt = 0;
        const byPoint = new Map();
        for (const r of rows) {
          const rp = num(r.RunPercent);
          if (rp !== null) { avgRun += rp; cnt++; }
          const sp = num(r.StopPercent);
          if (sp !== null) avgStop += sp;
          const ep = num(r.ExPercent);
          if (ep !== null) avgEx += ep;
          const pn = str(r.Name) || str(r.Code) || '(空)';
          byPoint.set(pn, (byPoint.get(pn) ?? 0) + 1);
        }

        const notes = [];
        if (!rows.length) {
          notes.push('0 行：本部署开机率采集未接入（实测全部测点全部日期回 0），不是"设备没有运行"。若后续接入，本动作可直接取数。');
        } else if (truncated) {
          notes.push(`上游共 ${upstreamTotal} 行，实回 ${rows.length}（10000 截断），缩小日期或减点。`);
        }

        const cycleLabel = RATE_CYCLES[num(p.cycle ?? 3)] || '天';
        const scope = `${p.startDate ?? ''} 至 ${p.endDate ?? ''} · ${cycleLabel}`;
        return {
          total: rows.length,
          upstreamTotal,
          returned: rows.length,
          truncated,
          reportCode: REPORT_RATE,
          title: `开机率统计 · ${scope}`,
          ...(notes.length ? { notes } : {}),
          stats: rows.length ? {
            pointCount: byPoint.size,
            topPoints: topList(byPoint, 10),
            avgRunPercent: cnt ? Math.round((avgRun / cnt) * 100) / 100 : null,
            avgStopPercent: cnt ? Math.round((avgStop / cnt) * 100) / 100 : null,
            avgExPercent: cnt ? Math.round((avgEx / cnt) * 100) / 100 : null,
          } : null,
          rows: rows.map((r) => ({ ...(r || {}) })),
        };
      },
      returns: {
        total: '实回行数',
        upstreamTotal: '上游全量计数',
        reportCode: '报表模板 Monitor_MChart_FindRunningRateData（TempletID=58）',
        title: '标题（含日期/cycle）',
        stats: '{ pointCount, topPoints, avgRunPercent, avgStopPercent, avgExPercent }（无数据时 null）',
        rows: '上游原始行（17 列）。关键列：Code 点号 / Name 测点 / ValueTypeName 类型 / StaTime 统计时间 / TotalRunLen·TotalStopLen·TotalExLen 时长 / RunPercent·StopPercent·ExPercent 百分比 / TotalRunNum·TotalExNum 次数',
        notes: '截断/空结果（本部署无开机率数据）',
      },
    },
    // ──────────────────────────────────────────────────────────────────────────
    {
      action: 'point-max-avg',
      desc: '测点全期最值/均值（每测点一行，不是逐周期明细）：Name 测点、ValueTypeName 类型、Unit 单位、'
        + 'MaxValue·MaxValueTime 最大值及出现时间、MinValue·MinValueTime 最小值及出现时间、AvgValue 平均值、'
        + 'MinStaTime·MaxStaTime 该测点有统计记录的起止时间。'
        + 'beginTime/endTime 是查询区间（可给很早下限与远期上界），真实数据范围看 stats.dataRange，不要把请求上下限当成首末记录时间。'
        + 'pointIds 必填（数字 PointId），subSysIds、addrIds 必填；stats.points 按测点名给出同一组数字。'
        + '测点没有统计值时该点 max/min/avg 全为 null（未上送，不是 0），stats.validCount 给出有值的测点数。',
      url: URL_MAXAVG,
      params: {
        beginTime: '查询开始时间（含），必填，YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss',
        endTime: '查询结束时间（不含），省略＝不限上界；给远期日期即"查到最新"',
        pointIds: '测点 PointId（数字，多个英文逗号分隔），必填',
        subSysIds: '业务系统 Id（数字，多个英文逗号分隔），必填',
        addrIds: '地址 Id（数字，多个英文逗号分隔），必填',
        unitId: '煤矿 Id，可选（来自 resolve_unit_id）',
        valueTypeIds: '监测值类型 Id 集，可选；空串＝不过滤',
        excludeDebug: '是否排除调试数据（true/false），默认 false',
      },
      caveats: [
        '一个测点只回一行，是本区间的最大/最小/平均，不是趋势曲线；要看逐周期变化用 analog-sta（GetStaRecord）。',
        '测点没有统计值时返回行仍存在但 max/min/avg 全为 null，表示"该区间未上送数据"，不是数值 0，也不能据此判正常。',
        '平均值是上游对区间内各统计周期 AvgValue 的平均，与最小/最大不是同一批样本，三者不能互相推算。',
      ],
      mapParams: (p = {}) => {
        const beginTime = str(p.beginTime);
        if (!beginTime) throw new Error('point-max-avg 需要 beginTime（YYYY-MM-DD 或带时分秒）；查"有记录以来"可传很早的下限。');
        const pid = idListOf(p.pointIds, 'pointIds');
        if (!pid) throw new Error('point-max-avg 的 pointIds 不能为空，请提供至少一个数字 PointId。');
        const csvIds = (value, name) => {
          const text = (Array.isArray(value) ? value.join(',') : str(value)).replace(/，/g, ',');
          if (!text) return '';
          if (!/^[\d,]+$/.test(text)) throw new Error(`${name} 只认数字 Id（多个用英文逗号分隔），收到 ${JSON.stringify(value)}。`);
          return text;
        };
        const subSysIds = csvIds(p.subSysIds ?? p.subSysId, 'subSysIds');
        const addrIds = csvIds(p.addrIds ?? p.addrId, 'addrIds');
        if (!subSysIds) throw new Error('point-max-avg 的 subSysIds 不能为空。');
        if (!addrIds) throw new Error('point-max-avg 的 addrIds 不能为空。');
        return {
          beginTime,
          endTime: str(p.endTime),
          unitId: num(p.unitId) ?? 0,
          subSysIds,
          addrIds,
          mValueTypeIds: csvIds(p.valueTypeIds ?? p.mValueTypeIds, 'valueTypeIds'),
          pointIds: pid,
          excludeDebug: p.excludeDebug === true || str(p.excludeDebug) === 'true',
        };
      },
      transform: (data, p = {}) => {
        const rows = rowsOf(data);
        const upstreamTotal = num(data?.total) ?? rows.length;
        const byType = {};
        const points = {};
        let validCount = 0;
        let earliest = '';
        let latest = '';
        for (const r of rows) {
          const name = str(r.Name) || str(r.Code) || `点${str(r.PointId)}`;
          const type = str(r.ValueTypeName) || '(空)';
          const max = num(r.MaxValue);
          const min = num(r.MinValue);
          const avg = num(r.AvgValue);
          byType[type] = (byType[type] ?? 0) + 1;
          if (max !== null || min !== null || avg !== null) validCount += 1;
          const from = str(r.MinStaTime).slice(0, 19);
          const to = str(r.MaxStaTime).slice(0, 19);
          if (/^\d{4}-\d{2}-\d{2}/.test(from) && (!earliest || from < earliest)) earliest = from;
          if (/^\d{4}-\d{2}-\d{2}/.test(to) && (!latest || to > latest)) latest = to;
          points[name] = {
            type, unit: str(r.Unit), max, min, avg,
            maxTime: str(r.MaxValueTime).slice(0, 19) || null,
            minTime: str(r.MinValueTime).slice(0, 19) || null,
          };
        }

        const notes = [];
        if (!rows.length) notes.push('0 行：确认 pointIds/subSysIds/addrIds 属同一矿同一子系统，且这些点在该区间有统计记录；0 行不等于数值 0。');
        else if (!validCount) notes.push(`${rows.length} 个测点在该区间都没有统计值（未上送），max/min/avg 全为 null，不能当 0、也不能据此说"正常"。`);

        const scope = `${str(p.beginTime) || '(不限)'} 至 ${str(p.endTime) || '(不限)'}`;
        return {
          total: rows.length,
          upstreamTotal,
          returned: rows.length,
          truncated: upstreamTotal > rows.length,
          title: `测点历史最值/均值 · ${scope}`,
          ...(notes.length ? { notes } : {}),
          stats: {
            pointCount: rows.length,
            validCount,
            byType,
            // 真实统计区间（上游首末统计时间），与请求上下限无关；全无记录时两值为 null
            dataRange: { earliest: earliest || null, latest: latest || null },
            points,
          },
          rows: rows.map((r) => ({
            PointId: num(r.PointId),
            Name: str(r.Name) || str(r.Code),
            ValueTypeName: str(r.ValueTypeName),
            Unit: str(r.Unit),
            MaxValue: num(r.MaxValue),
            MinValue: num(r.MinValue),
            AvgValue: num(r.AvgValue),
            MaxValueTime: str(r.MaxValueTime),
            MinValueTime: str(r.MinValueTime),
          })),
        };
      },
      returns: {
        total: '命中测点数（每点一行）',
        upstreamTotal: '上游全量计数，与 returned 不等即截断',
        title: '标题（含请求区间）',
        stats: '{ pointCount 测点数, validCount 有统计值的测点数, byType 按类型计数, dataRange.earliest/latest 真实统计首末时间, points.{测点名} = {type,unit,max,min,avg,maxTime,minTime} }',
        rows: '每点一行（供表格/图表）：PointId / Name / ValueTypeName / Unit / MaxValue / MinValue / AvgValue / MaxValueTime / MinValueTime；无值时数值字段为 null',
        notes: '空结果/全部未上送提示',
      },
    },
  ],
};
