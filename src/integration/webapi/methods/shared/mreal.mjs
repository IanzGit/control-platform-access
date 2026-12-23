// ============================================================================
// 二次处理方法库 · 监测点实时数据（跨域共用）
// ----------------------------------------------------------------------------
// 一条动作挂进 8 个域（与 shared/alarm.mjs、shared/monitor-his.mjs 同一套 CROSS_DOMAINS）：
//   · /Monitor/MReal/GetPointRealData2 → point-realtime
//     （实时数据列表监视，reportCode=Monitor_MReal_FindPointRealData，模板 TempletID=52）
//   上游清单注明本接口是 GetPointRealData 的替代版（sLevel 定义与标准相符），故只接 GetPointRealData2，
//   不接 GetPointRealData / _MultiSubsysId / _Alarm / GetPointRealDatas 兄弟（schema 不同或语义重复）。
//
// 实测要点（2026-11-07 直连 UPSTREAM_BASE，单个实际煤矿）：
//   · 【性能/截断坑】只给 unitId、不限 subSysId 时全矿实时点 total=18716、rows 被上游按 10000 硬截断、
//     单次耗时约 30 秒（近乎超时）。限定 subSysId=1001（安全监控）后 total=1852 约 3 秒。
//     → 问"全部实时"务必带 subSysId 或 sLevel 收窄，否则既慢又静默截断，stats/alarmPoints 只覆盖已返回部分。
//   · 上游 92 列宽表，模板 52 呈现可见列：SubSysName/Code/Name/ValueTypeName/Unit/UAlarm/ShowText/
//     StatusTxt/ValueTime/ope（"操作"是模板虚拟列，上游无此字段）。列名大小写与上游一致，无 MinSUmpHeight
//     那种别名坑，故行原样透传即可让模板渲列。
//   · 【实时值冻结】所有 ValueTime 停在 2026-05-14（距今数月），是采集/服务停更不是"当前时刻"读数——
//     transform 用 byValueTimeMonth + latestTime 点名，回答别说成"此刻"。
//   · sLevel 实测：-1全部=1852、200无效=1433、201正常=382、210预警=0、220报警=1、230断电=0、999断线=0。
//     无值(200)那 1433 条的 Value/StatusTxt/ValueStatusName 全为 null（未上送，不是 0）。
//     报警样本：Code=014A05 温度 25.1℃ / UAlarm=30 / ValueStatusId=20 / AlarmLevel=220 / StatusTxt=报警。
//   · filterTxt 实测匹配 设备编号/监测量类型/安装位置（与清单一致，支持中文与拼音首字母，不同于
//     monitor-his 只匹地址）：'甲烷' 51 条。本接口是瞬时快照无历史，问"某时段实时值"须转 point-history。
// ============================================================================
import { rowsOf } from '../../../../domain/primitives.mjs';

const URL_REAL = '/Monitor/MReal/GetPointRealData2';
const REPORT_REAL = 'Monitor_MReal_FindPointRealData';

const CROSS_DOMAINS = ['gas', 'geology', 'equipment', 'video', 'location', 'disaster', 'comms', 'dataops'];

// ─── helpers ────────────────────────────────────────────────────────────────
const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const topList = (m, n = 10) =>
  Object.entries(m)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, n);

// sLevel：状态等级。中文→上行码；纯数字（含 -1）透传。
const SLEVEL_CN = { 全部: -1, 所有: -1, 无效: 200, 无值: 200, 无监测值: 200, 正常: 201, 预警: 210, 报警: 220, 断电: 230, 停: 230, 停电: 230, 断线: 999, 通讯异常: 999 };

// 取整型或整型逗号串才透传（防 LIKE 注入 / 类型不匹配静默 0 行）
const csvInt = (v) => (/^[\d,，\s]+$/.test(String(v ?? '')) ? String(v).replace(/，/g, ',').trim() : '');

export default {
  domain: CROSS_DOMAINS,
  methods: [
    {
      action: 'point-realtime',
      url: URL_REAL,
    desc: '监测点实时数据列表（各行以 ValueTime 为数据时点，替代 GetPointRealData 的标准版）：按子系统/状态等级/类型/地址/关键词筛测点，'
      + '回各行实时值（列原样透传，可导出 Excel，reportCode=Monitor_MReal_FindPointRealData）。'
      + 'unitId 定位矿井；subSysId 强烈建议给（否则全矿 1.8 万点、约 30 秒且被上游按 10000 行截断）；'
      + 'sLevel 状态等级（可中文：全部/无效/正常/预警/报警/断电/断线，或上行码 -1/200/201/210/220/230/999）；'
      + 'mValueTypeId 类型、addrId 安装位置、keyword 模糊词（匹配 设备编号/类型名/位置，支持拼音首字母）、'
      + 'pointIds 逗号点集、devicePropImportance 重要度（0不重要/1一般/2重要/3核心，默认 1,2,3）。'
      + '⚠ 本部署实时值冻结在 2026-05-14（非"此刻"）；无值(200)那批 Value/状态文本全 null 是"未上送"不是 0。'
      + '只问瞬时值，问某时段用 monitor-his 的 point-history。stats 给状态分布/报警点/值新鲜度。',
    params: {
      unitId: '可选，煤矿 Id（来自 resolve_unit_id）',
      subSysId: '可选但强烈建议，业务系统 Id（来自 resolve_subsystem_id）；不给＝全矿 1.8 万点、慢且被截断',
      mValueTypeId: '可选，监测点类型 Id（来自 resolve_测点类型字典，含子类型）',
      sLevel: '可选，状态等级：全部/无效/正常/预警/报警/断电/断线，或上行码 -1/200/201/210/220/230/999',
      vStatusId: '可选，监测值状态 Id（见值状态字典）',
      devId: '可选，设备通讯状态 Id',
      keyword: '可选，模糊词（上游 filterTxt）：匹配 设备编号/监测量类型/安装位置，支持中文与拼音首字母',
      addrId: '可选，安装位置 Id（来自 resolve_地址配置）',
      containSubAddr: '可选，addrId 时是否含子区域，布尔透传（默认不含）',
      pointIds: '可选，逗号分隔的监测点 Id 集合（如 1,2,3），纯数字才生效',
      devicePropImportance: '可选，重要度逗号集合 0/1/2/3（不给＝上游默认 1,2,3；要含不重要设备传 0,1,2,3）',
      isLogic: '可选，是否逻辑点 0/1，整数透传',
    },
    caveats: [
      '只给 unitId 不限 subSysId 时实测 total=18716、约 30 秒、rows 被上游按 10000 硬截断：问"全部实时"务必带 subSysId 或 sLevel 收窄，且截断后 stats/alarmPoints 只覆盖已返回部分。',
      '本部署所有 ValueTime 停在 2026-05-14（采集/服务停更）：这是最后一批已上报数据，不是"当前时刻"，回答"现在/此刻多少"要说清时点，别当实时读数。',
      'sLevel=200（无效/无值）那批的 Value/StatusTxt/ValueStatusName 全为 null，表示"未上送数据"，不是数值 0，也不是设备异常；不要把无值条数当成异常数。',
      '正常≠报警：实测某矿安全监控共 1852 点里正常 382、无值 1433、报警 1、预警/断电/断线 0。报"哪些点在报警"只看 alarmPoints（ValueStatusId 20/21 或预警/报警/断电级），0 条时按"当前无报警点位"回答但注明数据时点。',
      '本接口只返回各测点最近一次上报值，没有日期区间参数：问"某天的实时值/趋势"须改用 monitor-his 的 point-history（有 eTime/bTime）。',
      'Excel 导出只含已返回行；被 10000 截断时需要全量台账请按 subSysId 分批取。',
    ],
    mapParams: (p = {}) => {
      const up = {};
      // 仅纯数字才透传 Id 类参数（防脏值把结果清零）
      if (/^\d+$/.test(String(p.unitId ?? ''))) up.unitId = p.unitId;
      if (/^\d+$/.test(String(p.subSysId ?? ''))) up.subSysId = p.subSysId;
      if (/^\d+$/.test(String(p.mValueTypeId ?? ''))) up.mValueTypeId = p.mValueTypeId;
      if (/^\d+$/.test(String(p.vStatusId ?? ''))) up.vStatusId = p.vStatusId;
      if (/^\d+$/.test(String(p.devId ?? ''))) up.devId = p.devId;
      if (/^\d+$/.test(String(p.addrId ?? ''))) up.addrId = p.addrId;
      if (/^[01]$/.test(String(p.isLogic ?? ''))) up.isLogic = p.isLogic;
      const sLv = str(p.sLevel);
      if (sLv !== '') {
        const code = SLEVEL_CN[sLv] ?? (/^-?\d+$/.test(sLv) ? Number(sLv) : null);
        if (code !== null) up.sLevel = code;
      }
      // 四个清单 required:true 项必须始终下发（空串＝不过滤，实测可用；否则 collapse.invoke 报 missing_required_params）：
      //   addrTypeIds 地址类型集（本层不暴露，恒空＝全部）；filterTxt ← keyword；pointIds ← 点号集；devicePropImportance ← 重要度集。
      up.addrTypeIds = '';
      up.filterTxt = str(p.keyword);
      up.pointIds = csvInt(p.pointIds);
      up.devicePropImportance = csvInt(p.devicePropImportance);
      if (p.containSubAddr === true || String(p.containSubAddr) === 'true' || p.containSubAddr === 1 || p.containSubAddr === '1') up.containSubAddr = true;
      return up;
    },
    transform: (data, p = {}) => {
      const rows = rowsOf(data);
      // 上游信封 Data.total 是全量计数（随第一参 data 传入，不在 upstreamMeta）；与 rows.length 不等即被 10000 行截断
      const upstreamTotal = num(data?.total) ?? rows.length;
      const truncated = upstreamTotal > rows.length;

      const bySubSys = {};
      const byStatus = {};
      const byLevel = {};
      const byValueTimeMonth = {};
      const alarmPoints = [];
      let noValue = 0;
      let latest = '';
      for (const r of rows) {
        const row = r || {};
        const sub = str(row.SubSysName) || '(未知系统)';
        bySubSys[sub] = (bySubSys[sub] || 0) + 1;
        const vsn = str(row.ValueStatusName);
        if (row.Value === null || row.Value === undefined || (!vsn && str(row.ShowText) === '')) noValue++;
        byStatus[vsn || '(无监测值)'] = (byStatus[vsn || '(无监测值)'] || 0) + 1;
        const lv = num(row.AlarmLevel);
        if (lv !== null) byLevel[lv] = (byLevel[lv] || 0) + 1;
        const vt = str(row.ValueTime).slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(vt)) byValueTimeMonth[vt] = (byValueTimeMonth[vt] || 0) + 1;
        if (str(row.ValueTime) > latest) latest = str(row.ValueTime);
        // 报警/预警/断电点：ValueStatusId 20报警/21上限报警/11上限预警，或 AlarmLevel 210~230，或状态文本含关键词
        const isAlarm = lv === 210 || lv === 220 || lv === 230
          || vsn.includes('报警') || vsn.includes('预警') || vsn.includes('断电')
          || str(row.StatusTxt).includes('报警') || str(row.StatusTxt).includes('断电');
        if (isAlarm && alarmPoints.length < 50) {
          alarmPoints.push({
            Code: str(row.Code),
            Name: str(row.Name),
            SubSysName: sub,
            ValueTypeName: str(row.ValueTypeName),
            Value: row.Value ?? null,
            Unit: str(row.Unit),
            StatusTxt: str(row.StatusTxt) || vsn,
            AlarmLevel: lv,
            UAlarm: row.UAlarm ?? null,
            ValueTime: str(row.ValueTime),
          });
        }
      }

      const notes = [];
      if (!str(p.subSysId)) notes.push('未限定 subSysId：全矿实时点约 1.8 万条、单次近 30 秒且被上游按 10000 行截断，加 subSysId 或 sLevel 后重查更准更快。');
      if (truncated) notes.push(`上游共 ${upstreamTotal} 点，单次只回 ${rows.length} 条（10000 行截断）：stats 与 alarmPoints 仅覆盖已返回部分，按子系统分批取。`);
      if (latest && /^\d{4}-\d{2}$/.test(latest.slice(0, 7))) {
        notes.push(`本批实时值时间戳最新为 ${latest}；该时刻即为数据时点，距今若有间隔说明采集停更，不能当作"此刻"读数。`);
      }
      if (!rows.length) notes.push('本次 0 点：先确认 unitId/subSysId/sLevel/keyword 是否同一矿同一系统，或换更宽的过滤（去掉 sLevel/keyword）；0 点不等于测点都不报警。');

      const scope = [
        str(p.subSysId) && `subSys=${p.subSysId}`,
        str(p.sLevel) && `状态「${p.sLevel}」`,
        str(p.keyword) && `关键词「${p.keyword}」`,
      ].filter(Boolean).join(' · ');
      return {
        total: rows.length,
        upstreamTotal,
        returned: rows.length,
        truncated,
        // 只声明模板代码，view 由 core 的 publish 统一挂 report-table（方法侧不写死组件名）
        reportCode: REPORT_REAL,
        title: `测点实时数据${scope ? ` · ${scope}` : ''}`,
        ...(notes.length ? { notes } : {}),
        stats: {
          pointCount: rows.length,
          bySubSys: topList(bySubSys, 20),
          byStatus: topList(byStatus, 12),
          byAlarmLevel: topList(byLevel, 12),
          noValue,
          alarmCount: alarmPoints.length,
          byValueTimeMonth: topList(byValueTimeMonth, 12),
          latestValueTime: latest || null,
        },
        alarmPoints,
        // 行原样透传（92 列）：模板按 Field 取值，改名/裁剪会让列空掉
        rows: rows.map((r) => ({ ...(r || {}) })),
      };
    },
    returns: {
      total: '本次命中并回传行数（受 10000 截断影响）',
      upstreamTotal: '上游该条件全量计数，与 returned 不等即被截断',
      returned: '实际回传行数（模型侧预览前 10 行，完整数据可通过 dataRef 读取）',
      truncated: 'true＝上游只回了部分行（returned < upstreamTotal）',
      reportCode: '报表模板代码 Monitor_MReal_FindPointRealData（决定呈现列，方法侧不写死组件名）',
      title: '随信封下发的标题（含 subSysId/状态/关键词条件）',
      stats: '{ pointCount 点数, bySubSys 按子系统, byStatus 按状态名(含"无监测值"), byAlarmLevel 按等级(201正常/210预警/220报警), noValue 无值点数, alarmCount 报警点条数, byValueTimeMonth 值时间月份分布, latestValueTime 最新值时间 }',
      alarmPoints: '[前 50 条 报警/预警/断电 点：{Code,Name,SubSysName,ValueTypeName,Value,Unit,StatusTxt,AlarmLevel,UAlarm,ValueTime}]',
      rows: '上游原始行（92 列，字段名未改）。关键列：Code 点号 / Name 测点名 / SubSysName 子系统 / ValueTypeName 类型 / Value 当前值 / ShowText 展示值 / Unit 单位 / StatusTxt·ValueStatusName 状态 / AlarmLevel 等级 / UAlarm 上限报警值 / ValueTime 值时间 / DeviceId / AddrId',
      notes: '可选，说明缺 subSysId 的性能/截断、数据时点和空结果原因',
    },
    },
  ],
};
