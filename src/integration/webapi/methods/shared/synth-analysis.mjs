// ============================================================================
// 二次处理方法库 · 综合决策分析（跨域共用）
// ----------------------------------------------------------------------------
// 两个 Synth 接口各出一条动作，都挂进 8 个域（与 shared/alarm.mjs、shared/monitor-his.mjs
// 同一套 CROSS_DOMAINS）：
//   · /Synth/V1/SafeHome_StaticData_runRate → run-rate-24h
//     （安全态势·最近24小时设备开机率，reportCode=EquipMonitor_EquipHis_FindQueryLast24hourRunReport）
//   · /Synth/Decision/GetWaterDumpAnalysis  → water-dump-analysis
//     （排水能耗分析，reportCode=Synth_Decision_FindWaterDumpAnalysis，模板 TempletID=5296）
//
// 实测要点（2026-11-28 直连 UPSTREAM_BASE，单个实际煤矿）：
//   · SafeHome_StaticData_runRate 仍回 IsSuccess=false、Message「获取安全态势-最近24小时开机率出错」、
//     Data=null，SQL 异常为 Invalid object name Dev_HisDeviceRunningRate2026。上游 SQL 已明确输出
//     SubSysId/SubSysName/DeviceId/DeviceName/RunLen/RunNum/StopLen/StopNum/RunRate 九列；
//     本层据此完成行透传与开机率统计，但业务失败仍由 collapse 直接返回 upstream_business_error。
//   · 报表模板 EquipMonitor_EquipHis_FindQueryLast24hourRunReport 经 POST /Core/Report/GetReportConfig
//     实测【未注册】（form/query/点号变体都回「没有查询到定义数据」）。仍按用户指定声明 reportCode，
//     待后端补数据源 + 建模板后即刻可用。
//   · GetWaterDumpAnalysis 正常返回（IsSuccess=true）但本部署【0 行】：unitId/deviceId 遍历（1/2/3/10/
//     100/1000）在全日期段都 total=0——排水能耗采集未接入。0 行不能推断为「没排水」。
//   · 上游 19 列（Id/DeviceId/UnitId/BeginTime/EndTime/Second/DrainageSum/DrainageSpeed/PowerConsump/
//     EnergyConsump/MaxSumpHeight/MinSumpHeight/RunPumps/RunPumpsNames/SumpPointId/SumpPointIdNames/
//     InstallAddr/LUTime/Sys_RowIndex_Number）。模板 5296 呈现 11 列：BeginTime/EndTime/Second/
//     RunPumpsNames/DrainageSum/PowerConsump/DrainageSpeed/EnergyConsump/SumpPointIdNames/MaxSumpHeight/
//     MinSUmpHeight。⚠ 模板末列拼作「MinSUmpHeight」（大写 U），上游字段是「MinSumpHeight」（小写 u），
//     报表按 Field 取值会拿不到 → transform 为每行补 MinSUmpHeight 同值别名，否则该列空白。
//   · 两个 action 都以 Get/静态数据语义走只读；GetWaterDumpAnalysis 上游 post=false（GET），
//     SafeHome_StaticData_runRate 清单未收录但实测 POST 可通，collapse 按方法声明决定动词。
// ============================================================================
import { rowsOf } from '../../../../domain/primitives.mjs';

const URL_RUNRATE = '/Synth/V1/SafeHome_StaticData_runRate';
const URL_DUMP = '/Synth/Decision/GetWaterDumpAnalysis';

const REPORT_RUNRATE = 'EquipMonitor_EquipHis_FindQueryLast24hourRunReport';
const REPORT_DUMP = 'Synth_Decision_FindWaterDumpAnalysis';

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

// 排水分析按设备×时段聚合、数据量小，跨度上限 31 天
const MAX_DUMP_DAYS = 31;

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

const topList = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));

export default {
  domain: CROSS_DOMAINS,
  methods: [
    // ──────────────────────────────────────────────────────────────────────────
    {
      action: 'run-rate-24h',
      desc: '安全态势·最近24小时设备开机率（上游 /Synth/V1/SafeHome_StaticData_runRate）。'
        + '一行 = 一台设备最近24小时的汇总：SubSysId/SubSysName 子系统、DeviceId/DeviceName 设备、'
        + 'RunLen/StopLen 运行与停止时长、RunNum/StopNum 运行与停止次数、RunRate 开机率(%)。'
        + 'stats 给出设备数、子系统数、开机率最值与算术平均值，以及按运行/停止时长加权的整体开机率。'
        + '⚠ 本部署上游仍返回业务错误「获取安全态势-最近24小时开机率出错」，客户端不能绕过；'
        + '报表模板 EquipMonitor_EquipHis_FindQueryLast24hourRunReport 实测未注册，仍保留 reportCode 供后端补建后使用。',
      url: URL_RUNRATE,
      params: {
        unitId: '煤矿 Id，可选（来自 resolve_unit_id）；省略走当前矿',
        subSysId: '子系统 Id，可选（来自 resolve_subsystem_id）；当前上游报错，过滤效果未实测',
      },
      caveats: [
        '2026-11-28 复测仍返回 IsSuccess=false、Data=null，SQL 异常为 Invalid object name Dev_HisDeviceRunningRate2026；collapse 对业务失败直接返回 upstream_business_error，不进入 transform。',
        '接口报错或返回 0 行都不代表“设备没开机”或“开机率为 0”。需要判断实时运行状态时，改用 run-record；rate-chart 是另一套按测点、按周期统计的口径。',
        'RunRate 是上游按 RunLen/(RunLen+StopLen) 计算的百分比；stats.avgRunRate 是各设备算术平均值，stats.overallRunRate 是时长加权值，两者不能混用。总时长为 0 或时长缺失时 overallRunRate=null。',
        'RunLen/StopLen 原样透传，上游未在接口声明中给出时长单位，本层不擅自换算。报表模板未注册不影响 rows 和 stats 返回，但 report-table 视图需后端补建模板。',
      ],
      mapParams: (p = {}) => {
        const out = {};
        const u = str(p.unitId);
        if (/^\d+$/.test(u)) out.unitId = u;
        const s = str(p.subSysId);
        if (/^\d+$/.test(s)) out.subSysId = s;
        return out;
      },
      transform: (data) => {
        const rows = rowsOf(data).map((r) => ({ ...(r || {}) }));
        const upstreamTotal = num(data?.total) ?? rows.length;
        const truncated = upstreamTotal > rows.length;
        const rates = [];
        const subsystems = new Set();
        let runLen = 0; let stopLen = 0;
        let runLenCount = 0; let stopLenCount = 0;
        for (const r of rows) {
          const rate = num(r.RunRate);
          if (rate !== null) rates.push(rate);
          const subsystem = str(r.SubSysId) || str(r.SubSysName);
          if (subsystem) subsystems.add(subsystem);
          const run = num(r.RunLen);
          if (run !== null) { runLen += run; runLenCount++; }
          const stop = num(r.StopLen);
          if (stop !== null) { stopLen += stop; stopLenCount++; }
        }
        const round2 = (v) => Math.round(v * 100) / 100;
        const totalRunLen = runLenCount ? runLen : null;
        const totalStopLen = stopLenCount ? stopLen : null;
        const totalLen = totalRunLen !== null && totalStopLen !== null ? totalRunLen + totalStopLen : null;
        const notes = [];
        if (!rows.length) {
          notes.push('0 行：上游没有返回最近24小时设备开机率统计，不能据此推断设备未运行或开机率为 0。');
        } else if (truncated) {
          notes.push(`上游共 ${upstreamTotal} 行，本次实回 ${rows.length} 行；stats 只覆盖本次返回部分，请按子系统收窄后重查。`);
        }
        notes.push(`报表模板 ${REPORT_RUNRATE} 当前未注册；rows 与 stats 可直接使用，report-table 视图需后端补建模板。`);
        return {
          total: rows.length,
          upstreamTotal,
          returned: rows.length,
          truncated,
          reportCode: REPORT_RUNRATE,
          title: '最近24小时设备开机率',
          stats: rows.length ? {
            deviceCount: rows.length,
            subSystemCount: subsystems.size,
            validRateCount: rates.length,
            avgRunRate: rates.length ? round2(rates.reduce((a, b) => a + b, 0) / rates.length) : null,
            minRunRate: rates.length ? Math.min(...rates) : null,
            maxRunRate: rates.length ? Math.max(...rates) : null,
            totalRunLen,
            totalStopLen,
            overallRunRate: totalLen > 0 ? round2(100 * totalRunLen / totalLen) : null,
          } : null,
          rows,
          notes,
        };
      },
      returns: {
        total: '实回行数（每行一台设备）',
        upstreamTotal: '上游全量计数；大于 total 时 truncated=true',
        returned: '实回行数',
        truncated: '上游计数大于实回行数时为 true，stats 只覆盖实回部分',
        reportCode: '报表模板代码 EquipMonitor_EquipHis_FindQueryLast24hourRunReport（当前未注册，待后端建）',
        title: '最近24小时设备开机率',
        stats: '{ deviceCount, subSystemCount, validRateCount, avgRunRate, minRunRate, maxRunRate, totalRunLen, totalStopLen, overallRunRate }；无数据时 null，无有效值或总时长为 0 时对应统计项为 null',
        rows: '上游原始行：SubSysId/SubSysName/DeviceId/DeviceName/RunLen/RunNum/StopLen/StopNum/RunRate',
        notes: '空结果、截断和报表模板状态说明',
      },
    },
    // ──────────────────────────────────────────────────────────────────────────
    {
      action: 'water-dump-analysis',
      desc: '排水能耗分析（上游 /Synth/Decision/GetWaterDumpAnalysis：按泵房设备×时段聚合的排水量、能耗、水仓水位）。'
        + '一行 = 一台排水设备在一个统计段的汇总：BeginTime/EndTime 时段、Second 时长秒、DrainageSum 排水量、'
        + 'DrainageSpeed 排水速度、PowerConsump 电耗、EnergyConsump 能耗、MaxSumpHeight/MinSumpHeight 水仓水位峰谷、'
        + 'RunPumpsNames 运行泵名称、SumpPointIdNames 水仓测点、InstallAddr 安装地点。'
        + 'startDate/endDate 必填（映射上游 bTime/eTime），unitId/deviceId/addrId 可选收窄。'
        + '⚠ 本部署实测 0 行（unitId/deviceId 遍历在全日期段都 total=0）——排水能耗采集未接入，0 行不代表"没排水"。'
        + '报表模板 Synth_Decision_FindWaterDumpAnalysis（TempletID=5296）呈现 11 列；其末列拼作 MinSUmpHeight（大写 U）'
        + '与上游字段 MinSumpHeight（小写 u）不一致，本层已为每行补同值别名，否则报表该列空白。',
      url: URL_DUMP,
      params: {
        startDate: '开始日期（含），必填，格式 YYYY-MM-DD',
        endDate: '结束日期（含当天），省略＝startDate 当天。跨度上限 31 天',
        unitId: '煤矿 Id，可选（来自 resolve_unit_id）；省略走当前矿',
        deviceId: '排水设备 Id，可选（来自 resolve_device_id）；省略则不限设备',
        addrId: '安装地址 Id，可选（来自 resolve_addr_id）',
      },
      caveats: [
        'bTime/eTime 是上游必填 DateTime，本层由 startDate/endDate 映射（endDate 取次日 00:00:00 右开区间）。缺 startDate 直接报错、不打上游。',
        '本部署实测所有 unitId/deviceId 组合在 2026 全年都 total=0：排水能耗数据未接入采集。0 行不能回答"排水量为0/没排水"，只能说"本部署无排水能耗统计数据"。',
        '模板 5296 末列 MinSUmpHeight（大写 U）与上游字段 MinSumpHeight（小写 u）拼写不一致，报表按 Field 取值会落空；transform 已给每行补 MinSUmpHeight 别名，模型读原始行时仍以 MinSumpHeight 为准。',
        'DrainageSum/PowerConsump/EnergyConsump 的单位与统计口径（累计 vs 区间增量）上游未声明、本部署无数据无法实测，不要臆断单位（如"m³""kWh"）。',
      ],
      mapParams: (p = {}) => {
        const range = timeRange(p, MAX_DUMP_DAYS, 'water-dump-analysis');
        const out = { bTime: range.bTime, eTime: range.eTime };
        const u = str(p.unitId); if (/^\d+$/.test(u)) out.unitId = u;
        const d = str(p.deviceId); if (/^\d+$/.test(d)) out.deviceId = d;
        const a = str(p.addrId); if (/^\d+$/.test(a)) out.addrId = a;
        return out;
      },
      transform: (data, p = {}) => {
        const rows = rowsOf(data);
        const upstreamTotal = num(data?.total) ?? rows.length;

        const devices = new Map();
        const pumps = new Map();
        const addrs = new Set();
        let drainage = 0; let power = 0; let energy = 0;
        const speeds = [];
        let maxSump = null; let minSump = null;
        for (const r of rows) {
          const dev = str(r.DeviceId) || '(空)';
          devices.set(dev, (devices.get(dev) ?? 0) + 1);
          const pn = str(r.RunPumpsNames);
          if (pn) pumps.set(pn, (pumps.get(pn) ?? 0) + 1);
          const ad = str(r.InstallAddr);
          if (ad) addrs.add(ad);
          const ds = num(r.DrainageSum); if (ds !== null) drainage += ds;
          const pc = num(r.PowerConsump); if (pc !== null) power += pc;
          const ec = num(r.EnergyConsump); if (ec !== null) energy += ec;
          const sp = num(r.DrainageSpeed); if (sp !== null) speeds.push(sp);
          const mx = num(r.MaxSumpHeight); if (mx !== null) maxSump = maxSump === null ? mx : Math.max(maxSump, mx);
          const mn = num(r.MinSumpHeight); if (mn !== null) minSump = minSump === null ? mn : Math.min(minSump, mn);
        }

        const notes = [];
        if (!rows.length) {
          notes.push('0 行：本部署实测排水能耗采集未接入（unitId/deviceId 遍历全日期段都 total=0）。0 行只代表"无统计数据"，不能推断为"没排水"或"排水量为0"。');
        }

        // 模板末列拼作 MinSUmpHeight（大写 U），补同值别名供报表取值；原始 MinSumpHeight 保留。
        const outRows = rows.map((r) => {
          const o = { ...(r || {}) };
          if ('MinSumpHeight' in o && !('MinSUmpHeight' in o)) o.MinSUmpHeight = o.MinSumpHeight;
          return o;
        });

        const scope = `${p.startDate ?? ''} 至 ${p.endDate ?? ''}`;
        return {
          total: rows.length,
          upstreamTotal,
          reportCode: REPORT_DUMP,
          title: `排水能耗分析 · ${scope}`,
          ...(notes.length ? { notes } : {}),
          stats: {
            deviceCount: devices.size,
            topDevices: topList(devices, 10),
            pumpGroupCount: pumps.size,
            topPumpGroups: topList(pumps, 10),
            addrCount: addrs.size,
            drainageSum: rows.length ? drainage : null,
            powerConsumpSum: rows.length ? power : null,
            energyConsumpSum: rows.length ? energy : null,
            avgDrainageSpeed: speeds.length ? Number((speeds.reduce((a, b) => a + b, 0) / speeds.length).toFixed(3)) : null,
            sumpHeightMax: maxSump,
            sumpHeightMin: minSump,
          },
          rows: outRows,
        };
      },
      returns: {
        total: '实回行数（本部署恒 0：排水能耗未接入）',
        upstreamTotal: '上游全量计数',
        reportCode: '报表模板 Synth_Decision_FindWaterDumpAnalysis（TempletID=5296，呈现 11 列）',
        title: '标题（含日期区间）',
        stats: '{ deviceCount, topDevices, pumpGroupCount, topPumpGroups, addrCount, drainageSum, powerConsumpSum, energyConsumpSum, avgDrainageSpeed, sumpHeightMax, sumpHeightMin }：仅对有数据的行求和/统计',
        rows: '上游 19 列原样透传（Id/DeviceId/UnitId/BeginTime/EndTime/Second/DrainageSum/DrainageSpeed/PowerConsump/EnergyConsump/MaxSumpHeight/MinSumpHeight/RunPumps/RunPumpsNames/SumpPointId/SumpPointIdNames/InstallAddr/LUTime/Sys_RowIndex_Number）+ 补 MinSUmpHeight 别名（供模板大写 U 末列取值）',
        notes: '0 行 / 采集未接入提示',
      },
    },
  ],
};
