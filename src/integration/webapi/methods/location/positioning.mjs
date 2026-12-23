import { z } from 'zod';

const int32Number = z.number().int().min(-2147483648).max(2147483647);
const int32 = z.union([int32Number, z.string().regex(/^-?\d+$/).transform(Number).pipe(int32Number)]);
const id = int32.pipe(z.number().positive());
const calendarDate = z.string().date();
const calendarDateTime = z.string().datetime({ local: true, offset: true });

// 平台未声明时区的日期时间按中国时区解释；非法日历日期不能由 Date.parse 自动进位。
function toTime(value) {
  if (typeof value !== 'string') return NaN;
  const s = value.replace(' ', 'T');
  if (s.length === 10) return calendarDate.safeParse(s).success ? Date.parse(s + 'T00:00:00+08:00') : NaN;
  if (!calendarDateTime.safeParse(s).success) return NaN;
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(s) ? s : s + '+08:00');
}

const cacheTimeCaveats = [
  'LUTime 是定位缓存更新时间；缓存刷新、人员实际采集时间、设备 IOTime 和查询时间口径不同。即使缓存近期更新，也须核实人员源时效才可确认当前实时状态。',
  'stats.staffCount 按有效 UnitId + StaffId 去重；缺少身份键或返回不完整时，仅统计可识别人员。',
];
const groupedCountCaveats = [
  'StaffNum 为提供方井下分组人数，total 为分组行数。分组可能重叠，不能累加作为全矿井下去重人数。',
  'stats.maxProvidedValue、topGroups 按本次有效返回集计算；没有可靠人员源时间，无法确认当前实时状态。',
];

export default {
  domain: 'location',
  methods: [
    // 实时定位与人员人数统计
    {
      action: 'list-underground-staff',
      desc: '查询当前井下人员名单，查看全矿井下还有多少人、指定人员现在在什么位置、何时入井及入井时长。可按煤矿、部门、工种、职务、班次或人员信息筛选，返回定位明细及去重人数。',
      url: '/StaffOrient/Real/GetStaffRealData',
      params: {
        unitId: '煤矿 ID，省略使用上游默认煤矿；指定矿名先 resolve_unit_id',
        keyword: '姓名、卡号或工号模糊词',
        staffId: '真实人员 StaffId，本地精确筛选，可先 resolve_staff_id',
        departName: '部门名称本地模糊筛选，不自动展开部门层级',
        jobName: '工种名称本地模糊筛选，缺少独立列时匹配职务/工种组合名称',
        dutyName: '职务名称本地模糊筛选，缺少独立列时匹配职务/工种组合名称',
        departId: '部门 ID，可用逗号分隔；层级语义以上游为准',
        jobId: '工种 ID，可由 list-job-staff-ledger-counts 查询',
        dutyId: '职务 ID，可由 list-staff-duty-dictionary 查询',
        areaId: '定位区域 ID，由 list-location-area-definitions 查询，不使用 AddrId',
        currPointId: '当前基站 ID，可先 resolve_point_id',
        alarmFlag: '上游报警筛选代码，先核对 describe_api，不直接使用返回行 AlarmFlag',
        className: '班次名称，空串不过滤',
        areaTypeId: '区域类型 ID',
        Isteamleader: '上游班组长过滤布尔值',
        IsSpStaff: '上游特殊人员过滤布尔值',
      },
      input: {
        unitId: id.optional(), keyword: z.string().max(200).optional(), staffId: id.optional(),
        departName: z.string().max(200).optional(), jobName: z.string().max(200).optional(), dutyName: z.string().max(200).optional(),
        departId: z.union([id, z.string().regex(/^\d+(,\d+)*$/)]).optional(),
        jobId: id.optional(), dutyId: id.optional(), areaId: id.optional(), currPointId: id.optional(),
        alarmFlag: int32.pipe(z.number().nonnegative()).optional(), className: z.string().max(200).optional(),
        areaTypeId: int32.optional(), Isteamleader: z.boolean().optional(), IsSpStaff: z.boolean().optional(),
      },
      caveats: [...cacheTimeCaveats, '名称筛选命中组合列 DutyJobName 时只代表组合名称匹配；精确职务、工种筛选请传对应 ID。'],
      mapParams: (p) => ({
        unitId: p.unitId, departId: p.departId ?? '', jobId: p.jobId, dutyId: p.dutyId,
        areaId: p.areaId, currPointId: p.currPointId, alarmFlag: p.alarmFlag, className: p.className ?? '',
        areaTypeId: p.areaTypeId, staffLikeStr: String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim(),
        Isteamleader: p.Isteamleader, IsSpStaff: p.IsSpStaff,
      }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['PName', 'CardNum', 'WorkNum'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          if (p.staffId != null && (typeof p.staffId !== 'string' || p.staffId.trim() !== '')) {
            const validStaffId = ['number', 'string'].includes(typeof row.StaffId) && /^\d+$/.test(String(row.StaffId)) && Number.isSafeInteger(Number(row.StaffId)) && Number(row.StaffId) > 0;
            if (!validStaffId || Number(row.StaffId) !== Number(p.staffId)) return false;
          }
          for (const [param, candidates] of [['departName', ['DepartName']], ['jobName', ['JobName', 'DutyJobName']], ['dutyName', ['DutyName', 'DutyJobName']]]) {
            if (p[param] == null || (typeof p[param] === 'string' && p[param].trim() === '')) continue;
            const field = candidates.find((name) => row[name] != null && (typeof row[name] !== 'string' || row[name].trim() !== ''));
            if (!field || !String(row[field]).toLowerCase().includes(String(p[param]).trim().toLowerCase())) return false;
          }
          return true;
        });

        const people = new Set();
        const groups = { byDepart: new Map(), byJob: new Map(), byDuty: new Map(), byClass: new Map(), byAlarmFlag: new Map() };
        for (const row of rows) {
          const personValues = [row.UnitId, row.StaffId];
          const validPerson = personValues.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          if (!validPerson) continue;
          const personKey = JSON.stringify(personValues.map(Number));
          people.add(personKey);
          for (const [stat, idField, nameField] of [['byDepart', 'DepartID', 'DepartName'], ['byJob', 'JobID', 'DutyJobName'], ['byDuty', 'DutyID', 'DutyName'], ['byClass', 'ClassName', 'ClassName'], ['byAlarmFlag', 'AlarmFlag', 'AlarmFlag']]) {
            const groupId = row[idField] != null && (typeof row[idField] !== 'string' || row[idField].trim() !== '') ? String(row[idField]) : '未提供';
            const label = row[nameField] != null && (typeof row[nameField] !== 'string' || row[nameField].trim() !== '') ? String(row[nameField]) + '（' + groupId + '）' : groupId;
            const members = groups[stat].get(label) ?? new Set();
            members.add(personKey);
            groups[stat].set(label, members);
          }
        }
        const groupStats = Object.fromEntries(Object.entries(groups).map(([stat, values]) => [stat, Object.fromEntries([...values].map(([name, members]) => [name, members.size]).sort((a, b) => b[1] - a[1]))]));
        const notes = [];
        let latest = null;
        let latestMs = -Infinity;
        let timedRows = 0;
        for (const row of rows) {
          const ms = toTime(row.LUTime);
          if (!Number.isFinite(ms)) continue;
          timedRows++;
          if (ms > latestMs) { latestMs = ms; latest = String(row.LUTime); }
        }
        const ageHours = latest ? (Date.now() - latestMs) / 3600000 : null;
        const dataFreshness = {
          fields: ['LUTime'], latest, ageHours: ageHours == null ? null : Math.round(ageHours * 100) / 100,
          thresholdHours: 24, timedRows, missingRows: rows.length - timedRows,
          status: !latest ? 'unknown' : ageHours < -1 ? 'future' : ageHours > 24 ? 'stale' : 'recent',
        };
        if (dataFreshness.status === 'stale') notes.push(`定位缓存更新时间最新为 ${latest}，距查询约 ${dataFreshness.ageHours} 小时，超过 24 小时；不能据此断言当前实时状态。`);
        if (dataFreshness.status === 'unknown') notes.push('本接口未提供可用的定位缓存更新时间，无法确认当前实时状态。');
        if (dataFreshness.status === 'future') notes.push('定位缓存更新时间晚于查询时间，请核对源时钟。');
        if (dataFreshness.missingRows && dataFreshness.timedRows) notes.push(`${dataFreshness.missingRows} 条记录缺少可用的定位缓存更新时间。`);
        return {
          reportCode: 'StaffOrient_Real_FindStaffRealData',
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            staffCount: people.size, ...groupStats, dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-realtime-area-staff',
      desc: '查询定位区域或工作面现在有哪些人员、区域内人数及人员进入区域的时间和停留情况。可按区域、部门及人员信息筛选，支持包含临近区域人员。',
      url: '/StaffOrient/Real/GetStaffAreaRealData',
      params: {
        unitId: '煤矿 ID，省略使用上游默认值', areaId: '定位区域 ID，由 list-location-area-definitions 查询',
        areaName: '定位区域名称本地模糊筛选', isConNear: '是否包含临近区域关系，默认 false',
        departId: '部门 ID', keyword: '姓名、卡号或工号模糊词', staffId: '真实 StaffId，本地精确筛选，可先 resolve_staff_id',
        departName: '部门名称本地模糊筛选', jobName: '工种名称本地模糊筛选，缺少独立列时匹配组合列 DutyJobName',
        dutyName: '职务名称本地模糊筛选，缺少独立列时匹配组合列 DutyJobName',
        alarmFlag: '筛选代码：10全部预警、11超时预警、12临近限制区预警、20全部报警、21超时报警、22进入限制区、23求救、24卡欠压',
        areaTypeId: '区域类型 ID：-1全部、1一般、2重点、3其他',
      },
      input: {
        unitId: id.optional(), areaId: id.optional(), areaName: z.string().max(200).optional(), isConNear: z.boolean().optional(), departId: id.optional(),
        keyword: z.string().max(200).optional(), staffId: id.optional(), departName: z.string().max(200).optional(), jobName: z.string().max(200).optional(), dutyName: z.string().max(200).optional(),
        alarmFlag: int32.pipe(z.number().nonnegative()).optional(), areaTypeId: int32.optional(),
      },
      caveats: [
        ...cacheTimeCaveats,
        'total 为区域关系记录数；stats.relationCount 按 UnitId+StaffId+AreaId 去重，stats.staffCount 为跨区域去重人数。区域人数不可直接加总为全矿人数。',
        'DutyJobName 是职务/工种组合名称，缺少独立职务或工种字段时按组合名称模糊匹配，不能据此判定精确职务或工种。',
        'InFlag 区分进入区域和临近区域；byArea 统计本次包含的区域关系，byAreaEntered/byAreaNearby 仅统计能确认进入/临近标记的关系内去重人数。unknownAreaRelationRecords 是标记无法判定的记录数。',
      ],
      mapParams: (p) => ({
        unitId: p.unitId, areaId: p.areaId, isConNear: p.isConNear ?? false, departId: p.departId,
        alarmFlag: p.alarmFlag, areaTypeId: p.areaTypeId, staffLikeStr: String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim(),
      }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['PName', 'CardNum', 'WorkNum'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          if (p.staffId != null && (typeof p.staffId !== 'string' || p.staffId.trim() !== '')) {
            const validStaffId = ['number', 'string'].includes(typeof row.StaffId) && /^\d+$/.test(String(row.StaffId)) && Number.isSafeInteger(Number(row.StaffId)) && Number(row.StaffId) > 0;
            if (!validStaffId || Number(row.StaffId) !== Number(p.staffId)) return false;
          }
          for (const [param, candidates] of [['departName', ['DepartName']], ['jobName', ['JobName', 'DutyJobName']], ['dutyName', ['DutyName', 'DutyJobName']], ['areaName', ['AreaName']]]) {
            if (p[param] == null || (typeof p[param] === 'string' && p[param].trim() === '')) continue;
            const field = candidates.find((name) => row[name] != null && (typeof row[name] !== 'string' || row[name].trim() !== ''));
            if (!field || !String(row[field]).toLowerCase().includes(String(p[param]).trim().toLowerCase())) return false;
          }
          return true;
        });

        const people = new Set();
        const relations = new Set();
        const groups = { byDepart: new Map(), byJob: new Map(), byDuty: new Map(), byClass: new Map(), byAlarmFlag: new Map(), byArea: new Map(), byAreaEntered: new Map(), byAreaNearby: new Map() };
        for (const row of rows) {
          const personValues = [row.UnitId, row.StaffId];
          const relationValues = [row.UnitId, row.StaffId, row.AreaId];
          const validPerson = personValues.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          const validRelation = relationValues.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          if (validRelation) relations.add(JSON.stringify(relationValues.map(Number)));
          if (!validPerson) continue;
          const personKey = JSON.stringify(personValues.map(Number));
          people.add(personKey);
          const areaTargets = row.InFlag === true ? ['byArea', 'byAreaEntered'] : row.InFlag === false ? ['byArea', 'byAreaNearby'] : ['byArea'];
          for (const [stat, idField, nameField] of [['byDepart', 'DepartID', 'DepartName'], ['byJob', 'JobID', 'DutyJobName'], ['byDuty', 'DutyID', 'DutyName'], ['byClass', 'ClassName', 'ClassName'], ['byAlarmFlag', 'AlarmFlag', 'AlarmFlag'], ...areaTargets.map((stat) => [stat, 'AreaId', 'AreaName'])]) {
            const groupId = row[idField] != null && (typeof row[idField] !== 'string' || row[idField].trim() !== '') ? String(row[idField]) : '未提供';
            const label = row[nameField] != null && (typeof row[nameField] !== 'string' || row[nameField].trim() !== '') ? String(row[nameField]) + '（' + groupId + '）' : groupId;
            const members = groups[stat].get(label) ?? new Set();
            members.add(personKey);
            groups[stat].set(label, members);
          }
        }
        const groupStats = Object.fromEntries(Object.entries(groups).map(([stat, values]) => [stat, Object.fromEntries([...values].map(([name, members]) => [name, members.size]).sort((a, b) => b[1] - a[1]))]));
        const notes = [];
        let latest = null;
        let latestMs = -Infinity;
        let timedRows = 0;
        for (const row of rows) {
          const ms = toTime(row.LUTime);
          if (!Number.isFinite(ms)) continue;
          timedRows++;
          if (ms > latestMs) { latestMs = ms; latest = String(row.LUTime); }
        }
        const ageHours = latest ? (Date.now() - latestMs) / 3600000 : null;
        const dataFreshness = {
          fields: ['LUTime'], latest, ageHours: ageHours == null ? null : Math.round(ageHours * 100) / 100,
          thresholdHours: 24, timedRows, missingRows: rows.length - timedRows,
          status: !latest ? 'unknown' : ageHours < -1 ? 'future' : ageHours > 24 ? 'stale' : 'recent',
        };
        if (dataFreshness.status === 'stale') notes.push(`定位缓存更新时间最新为 ${latest}，距查询约 ${dataFreshness.ageHours} 小时，超过 24 小时；不能据此断言当前实时状态。`);
        if (dataFreshness.status === 'unknown') notes.push('本接口未提供可用的定位缓存更新时间，无法确认当前实时状态。');
        if (dataFreshness.status === 'future') notes.push('定位缓存更新时间晚于查询时间，请核对源时钟。');
        if (dataFreshness.missingRows && dataFreshness.timedRows) notes.push(`${dataFreshness.missingRows} 条记录缺少可用的定位缓存更新时间。`);
        return {
          reportCode: 'StaffOrient_Real_FindstaffAreaRealData',
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            staffCount: people.size, ...groupStats, relationCount: relations.size, dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-staff-near-point',
      desc: '查询指定定位基站附近一定距离范围内有哪些人员，返回人员位置和提供方距离信息。',
      url: '/StaffOrient/Real/FindPointNearStaff',
      params: {
        unitId: '煤矿 ID，省略使用上游默认值', pointId: '必填定位基站 ID，可用 resolve_point_id 并限定定位子系统',
        distance: '邻近距离，上游默认 300；具体距离单位待核实', way: '查询方式，上游默认 1，其他方式语义待核实',
      },
      input: { unitId: id.optional(), pointId: id, distance: int32.pipe(z.number().positive().max(100000)).optional(), way: id.optional() },
      caveats: [...cacheTimeCaveats, '空间邻近范围与当前基站 ID 筛选的含义不同。历史验证仅覆盖 distance=300、way=1，保留原始距离字段。'],
      mapParams: (p) => ({ unitId: p.unitId, pointId: p.pointId, distance: p.distance ?? 300, way: p.way ?? 1 }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const people = new Set();
        const groups = { byDepart: new Map(), byJob: new Map(), byDuty: new Map(), byClass: new Map(), byAlarmFlag: new Map() };
        for (const row of rows) {
          const personValues = [row.UnitId, row.StaffId];
          const validPerson = personValues.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          if (!validPerson) continue;
          const personKey = JSON.stringify(personValues.map(Number));
          people.add(personKey);
          for (const [stat, idField, nameField] of [['byDepart', 'DepartID', 'DepartName'], ['byJob', 'JobID', 'DutyJobName'], ['byDuty', 'DutyID', 'DutyName'], ['byClass', 'ClassName', 'ClassName'], ['byAlarmFlag', 'AlarmFlag', 'AlarmFlag']]) {
            const groupId = row[idField] != null && (typeof row[idField] !== 'string' || row[idField].trim() !== '') ? String(row[idField]) : '未提供';
            const label = row[nameField] != null && (typeof row[nameField] !== 'string' || row[nameField].trim() !== '') ? String(row[nameField]) + '（' + groupId + '）' : groupId;
            const members = groups[stat].get(label) ?? new Set();
            members.add(personKey);
            groups[stat].set(label, members);
          }
        }
        const groupStats = Object.fromEntries(Object.entries(groups).map(([stat, values]) => [stat, Object.fromEntries([...values].map(([name, members]) => [name, members.size]).sort((a, b) => b[1] - a[1]))]));
        const notes = [];
        let latest = null;
        let latestMs = -Infinity;
        let timedRows = 0;
        for (const row of rows) {
          const ms = toTime(row.LUTime);
          if (!Number.isFinite(ms)) continue;
          timedRows++;
          if (ms > latestMs) { latestMs = ms; latest = String(row.LUTime); }
        }
        const ageHours = latest ? (Date.now() - latestMs) / 3600000 : null;
        const dataFreshness = {
          fields: ['LUTime'], latest, ageHours: ageHours == null ? null : Math.round(ageHours * 100) / 100,
          thresholdHours: 24, timedRows, missingRows: rows.length - timedRows,
          status: !latest ? 'unknown' : ageHours < -1 ? 'future' : ageHours > 24 ? 'stale' : 'recent',
        };
        if (dataFreshness.status === 'stale') notes.push(`定位缓存更新时间最新为 ${latest}，距查询约 ${dataFreshness.ageHours} 小时，超过 24 小时；不能据此断言当前实时状态。`);
        if (dataFreshness.status === 'unknown') notes.push('本接口未提供可用的定位缓存更新时间，无法确认当前实时状态。');
        if (dataFreshness.status === 'future') notes.push('定位缓存更新时间晚于查询时间，请核对源时钟。');
        if (dataFreshness.missingRows && dataFreshness.timedRows) notes.push(`${dataFreshness.missingRows} 条记录缺少可用的定位缓存更新时间。`);
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > rows.length || data?.pageCount > 1,
          stats: {
            staffCount: people.size, ...groupStats, dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-realtime-area-staff-counts',
      desc: '查询各定位区域、各工作面的实时人数统计及人员分布，可按区域名称或平台地址筛选，返回区域类型、当前统计人数、核定人数及预警阈值。',
      url: '/StaffOrient/Real/StaAreaRealStaffCount',
      params: {
        unitId: '煤矿 ID', keyword: '区域名称、编码、地点本地模糊筛选',
        areaId: '定位区域 ID，本地精确筛选', addrIds: '平台地址 ID，逗号分隔；可先 resolve_address_id',
        relaUnitId: '组织机构 ID', isOnlyHaveStaff: '仅查询有人员的区域', isConWholeMine: '是否含全矿区域',
        statusFlag: '上游区域状态代码，具体含义待核实',
      },
      input: {
        unitId: id.optional(), keyword: z.string().max(200).optional(), areaId: id.optional(), addrIds: z.string().max(200).optional(), relaUnitId: id.optional(),
        isOnlyHaveStaff: z.boolean().optional(), isConWholeMine: z.boolean().optional(), statusFlag: int32.optional(),
      },
      caveats: [...groupedCountCaveats, '区域定义时间 DefTime/DFTime 不能用于判断人员时效；上游区域统计与区域名单去重可能存在口径差异。'],
      mapParams: (p) => ({
        unitId: p.unitId, relaUnitId: p.relaUnitId, isOnlyHaveStaff: p.isOnlyHaveStaff,
        isConWholeMine: p.isConWholeMine, statusFlag: p.statusFlag, addrIds: p.addrIds ?? '',
      }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['AName', 'AName2', 'ACode', 'AddrName'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          if (p.areaId != null && (typeof p.areaId !== 'string' || p.areaId.trim() !== '')) {
            const validAreaId = ['number', 'string'].includes(typeof row.Id) && /^\d+$/.test(String(row.Id)) && Number.isSafeInteger(Number(row.Id)) && Number(row.Id) > 0;
            if (!validAreaId || Number(row.Id) !== Number(p.areaId)) return false;
          }
          return true;
        });
        const areas = new Set();
        for (const row of rows) {
          const identity = [row.UnitId, row.Id];
          const valid = identity.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          if (valid) areas.add(JSON.stringify(identity.map(Number)));
        }
        const usable = rows.filter((row) => row.StaffNum != null && (typeof row.StaffNum !== 'string' || row.StaffNum.trim() !== '') && ['number', 'string'].includes(typeof row.StaffNum) && Number.isFinite(Number(row.StaffNum)) && Number(row.StaffNum) >= 0);
        const ranked = [...usable].sort((a, b) => Number(b.StaffNum) - Number(a.StaffNum));
        const notes = [];
        const dataFreshness = { fields: [], latest: null, ageHours: null, thresholdHours: 24, timedRows: 0, missingRows: rows.length, status: 'unknown' };
        notes.push('本接口未提供可用的人员源时间，无法确认当前实时状态。');
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            areaCount: areas.size,
            zeroMetricGroups: usable.filter((row) => Number(row.StaffNum) === 0).length,
            maxProvidedValue: ranked.length ? Number(ranked[0].StaffNum) : null,
            topGroups: ranked.slice(0, 10).map((row) => ({ id: row.Id ?? null, name: row.AName ?? null, value: Number(row.StaffNum) })),
            topGroupsLimited: ranked.length > 10,
            dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-realtime-point-staff-counts',
      desc: '查询各定位基站的当前人数分布和相关报警计数，可按基站名称、点号或地址筛选。',
      url: '/StaffOrient/Real/StaPointStaffCount',
      params: { unitId: '煤矿 ID，省略使用上游默认值', isOnlyHaveStaff: '仅返回有人的基站，默认 false', keyword: '基站名称、点号或地址本地模糊筛选' },
      input: { unitId: id.optional(), isOnlyHaveStaff: z.boolean().optional(), keyword: z.string().max(200).optional() },
      caveats: [...groupedCountCaveats, '设备 IOTime/ValueTime 不代表人员定位源更新时间。'],
      mapParams: (p) => ({ unitId: p.unitId, isOnlyHaveStaff: p.isOnlyHaveStaff }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['Code', 'Name', 'AddrName'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          return true;
        });
        const usable = rows.filter((row) => row.StaffNum != null && (typeof row.StaffNum !== 'string' || row.StaffNum.trim() !== '') && ['number', 'string'].includes(typeof row.StaffNum) && Number.isFinite(Number(row.StaffNum)) && Number(row.StaffNum) >= 0);
        const ranked = [...usable].sort((a, b) => Number(b.StaffNum) - Number(a.StaffNum));
        const notes = [];
        const dataFreshness = { fields: [], latest: null, ageHours: null, thresholdHours: 24, timedRows: 0, missingRows: rows.length, status: 'unknown' };
        notes.push('本接口未提供可用的人员源时间，无法确认当前实时状态。');
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            zeroMetricGroups: usable.filter((row) => Number(row.StaffNum) === 0).length,
            maxProvidedValue: ranked.length ? Number(ranked[0].StaffNum) : null,
            topGroups: ranked.slice(0, 10).map((row) => ({ id: row.PointId ?? null, name: row.Name ?? null, value: Number(row.StaffNum) })),
            topGroupsLimited: ranked.length > 10,
            dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-realtime-department-staff-counts',
      desc: '查询各部门当前井下人数统计，比较哪个部门井下人数最多，返回部门名称、井下人数和相关统计指标。',
      url: '/StaffOrient/Real/StaDepartStaffCount',
      params: { unitId: '煤矿 ID，省略使用上游默认值', isOnlyHaveStaff: '仅返回有人员在井下的部门，默认 false', keyword: '部门名称本地模糊筛选' },
      input: { unitId: id.optional(), isOnlyHaveStaff: z.boolean().optional(), keyword: z.string().max(200).optional() },
      caveats: [...groupedCountCaveats, '层级部门可能重叠；DepartStaffCount 为部门登记员工数，StaffNum 为井下人数。'],
      mapParams: (p) => ({ unitId: p.unitId, isOnlyHaveStaff: p.isOnlyHaveStaff }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['DepartName'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          return true;
        });
        const usable = rows.filter((row) => row.StaffNum != null && (typeof row.StaffNum !== 'string' || row.StaffNum.trim() !== '') && ['number', 'string'].includes(typeof row.StaffNum) && Number.isFinite(Number(row.StaffNum)) && Number(row.StaffNum) >= 0);
        const ranked = [...usable].sort((a, b) => Number(b.StaffNum) - Number(a.StaffNum));
        const notes = [];
        const dataFreshness = { fields: [], latest: null, ageHours: null, thresholdHours: 24, timedRows: 0, missingRows: rows.length, status: 'unknown' };
        notes.push('本接口未提供可用的人员源时间，无法确认当前实时状态。');
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            zeroMetricGroups: usable.filter((row) => Number(row.StaffNum) === 0).length,
            maxProvidedValue: ranked.length ? Number(ranked[0].StaffNum) : null,
            topGroups: ranked.slice(0, 10).map((row) => ({ id: row.DepartId ?? null, name: row.DepartName ?? null, value: Number(row.StaffNum) })),
            topGroupsLimited: ranked.length > 10,
            dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-realtime-duty-staff-counts',
      desc: '查询各职务的当前井下人数统计，查看不同职务人员的井下分布，可按职务名称筛选。',
      url: '/StaffOrient/Real/StaDutyStaffNum',
      params: { unitId: '煤矿 ID，省略使用上游默认值', isOnlyHaveStaff: '仅返回有人员在井下的职务，默认 false', keyword: '职务名称本地模糊筛选' },
      input: { unitId: id.optional(), isOnlyHaveStaff: z.boolean().optional(), keyword: z.string().max(200).optional() },
      caveats: groupedCountCaveats,
      mapParams: (p) => ({ unitId: p.unitId, isOnlyHaveStaff: p.isOnlyHaveStaff }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['DutyName'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          return true;
        });
        const usable = rows.filter((row) => row.StaffNum != null && (typeof row.StaffNum !== 'string' || row.StaffNum.trim() !== '') && ['number', 'string'].includes(typeof row.StaffNum) && Number.isFinite(Number(row.StaffNum)) && Number(row.StaffNum) >= 0);
        const ranked = [...usable].sort((a, b) => Number(b.StaffNum) - Number(a.StaffNum));
        const notes = [];
        const dataFreshness = { fields: [], latest: null, ageHours: null, thresholdHours: 24, timedRows: 0, missingRows: rows.length, status: 'unknown' };
        notes.push('本接口未提供可用的人员源时间，无法确认当前实时状态。');
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            zeroMetricGroups: usable.filter((row) => Number(row.StaffNum) === 0).length,
            maxProvidedValue: ranked.length ? Number(ranked[0].StaffNum) : null,
            topGroups: ranked.slice(0, 10).map((row) => ({ id: row.DutyId ?? null, name: row.DutyName ?? null, value: Number(row.StaffNum) })),
            topGroupsLimited: ranked.length > 10,
            dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-realtime-job-staff-counts',
      desc: '查询当前井下各工种人员分布及人数统计，可按工种名称筛选，返回各工种的井下人数。',
      url: '/StaffOrient/Real/StaJobStaffNum',
      params: { unitId: '煤矿 ID，省略使用上游默认值', isOnlyHaveStaff: '仅返回有井下人员的分组，默认 false', keyword: '工种名称本地模糊筛选' },
      input: { unitId: id.optional(), isOnlyHaveStaff: z.boolean().optional(), keyword: z.string().max(200).optional() },
      caveats: groupedCountCaveats,
      mapParams: (p) => ({ unitId: p.unitId, isOnlyHaveStaff: p.isOnlyHaveStaff }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['JobName'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          return true;
        });
        const usable = rows.filter((row) => row.StaffNum != null && (typeof row.StaffNum !== 'string' || row.StaffNum.trim() !== '') && ['number', 'string'].includes(typeof row.StaffNum) && Number.isFinite(Number(row.StaffNum)) && Number(row.StaffNum) >= 0);
        const ranked = [...usable].sort((a, b) => Number(b.StaffNum) - Number(a.StaffNum));
        const notes = [];
        const dataFreshness = { fields: [], latest: null, ageHours: null, thresholdHours: 24, timedRows: 0, missingRows: rows.length, status: 'unknown' };
        notes.push('本接口未提供可用的人员源时间，无法确认当前实时状态。');
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            zeroMetricGroups: usable.filter((row) => Number(row.StaffNum) === 0).length,
            maxProvidedValue: ranked.length ? Number(ranked[0].StaffNum) : null,
            topGroups: ranked.slice(0, 10).map((row) => ({ id: row.JobId ?? null, name: row.JobName ?? null, value: Number(row.StaffNum) })),
            topGroupsLimited: ranked.length > 10,
            dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-realtime-underground-duration-counts',
      desc: '按上游定义的入井时长区间统计当前井下人数，查看各时长区间分别有多少人。',
      url: '/StaffOrient/Real/StaTimeSpanStaffNum',
      params: { unitId: '单个煤矿 ID，省略可能覆盖组织机构内多矿', relaUnitId: '组织机构 ID，省略使用当前用户范围；单矿查询且省略此参数时兼容映射为 0' },
      input: { unitId: id.optional(), relaUnitId: id.optional() },
      caveats: ['保留上游 Key/Value 原始区间和人数，不重算区间边界或按本机时间重算时长。缺少人员源时间时无法确认当前实时。'],
      // 旧部署省略机构参数时空引用，单矿显式 0 已实测可用。
      mapParams: (p) => ({ unitId: p.unitId, relaUnitId: p.relaUnitId ?? (p.unitId ? 0 : undefined) }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const usable = rows.filter((row) => row.Value != null && (typeof row.Value !== 'string' || row.Value.trim() !== '') && ['number', 'string'].includes(typeof row.Value) && Number.isFinite(Number(row.Value)) && Number(row.Value) >= 0);
        const ranked = [...usable].sort((a, b) => Number(b.Value) - Number(a.Value));
        const notes = [];
        const dataFreshness = { fields: [], latest: null, ageHours: null, thresholdHours: 24, timedRows: 0, missingRows: rows.length, status: 'unknown' };
        notes.push('本接口未提供可用的人员源时间，无法确认当前实时状态。');
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > rows.length || data?.pageCount > 1,
          stats: {
            zeroMetricGroups: usable.filter((row) => Number(row.Value) === 0).length,
            maxProvidedValue: ranked.length ? Number(ranked[0].Value) : null,
            topGroups: ranked.slice(0, 10).map((row) => ({ id: row.Key ?? null, name: row.Key ?? null, value: Number(row.Value) })),
            topGroupsLimited: ranked.length > 10,
            dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },

    // 定位区域定义与基站配置
    {
      action: 'list-location-area-definitions',
      desc: '查询矿井内有哪些定位区域及其基础定义与配置阈值，可按区域名称或 ID 筛选，返回区域 ID、平台地址 ID、类型及定位区域的核定人数、预警人数和停留时长阈值。',
      url: '/StaffOrient/Config/GetAreaBaseInfo',
      params: {
        unitId: '煤矿 ID，省略使用上游默认值', areaId: '定位区域 ID，省略查询所有区域',
        isConDelete: '是否包含已删除区域，默认 false；指定 areaId 时上游忽略此条件',
        keyword: '区域名称、区域编码或地址名称本地模糊筛选',
      },
      input: { unitId: id.optional(), areaId: id.optional(), isConDelete: z.boolean().optional(), keyword: z.string().max(200).optional() },
      caveats: ['定位区域 Id、平台地址 AddrId、基站 PointId 是不同身份。DefTime/DFTime 为区域定义相关时间，不能作为人员源时间。'],
      mapParams: (p) => ({ unitId: p.unitId, areaId: p.areaId, isConDelete: p.isConDelete }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['AName', 'AName2', 'ACode', 'AddrName'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          return true;
        });
        const areas = new Set();
        for (const row of rows) {
          const identity = [row.UnitId, row.Id];
          const valid = identity.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          if (valid) areas.add(JSON.stringify(identity.map(Number)));
        }
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            areaCount: areas.size,
          },
          rows,
        };
      },
    },
    {
      action: 'list-location-area-point-mappings',
      desc: '查询定位区域与定位基站的配置关联关系，返回区域 ID、基站 ID、配置距离和临近区域标记。',
      url: '/StaffOrient/Config/GetAreaManagerPoint',
      params: {
        unitId: '必填煤矿 ID，先 resolve_unit_id', subSysId: '定位子系统 ID，可先 resolve_subsystem_id',
        areaId: '定位区域 ID，由 list-location-area-definitions 查询', keyword: '基站名称或点号本地模糊筛选',
      },
      input: { unitId: id, subSysId: id.optional(), areaId: id.optional(), keyword: z.string().max(200).optional() },
      caveats: ['AreaId、PointId 为配置关联键；MinDis/MaxDis 保留上游配置值。配置关系数与人员实时人数口径不同。'],
      mapParams: (p) => ({ unitId: p.unitId, subSysId: p.subSysId, areaId: p.areaId }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['PointName', 'Code'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          return true;
        });
        const relations = new Set();
        const points = new Set();
        const areas = new Set();
        for (const row of rows) {
          const relation = [row.AreaId, row.PointId];
          const validRelation = relation.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          if (validRelation) relations.add(JSON.stringify(relation.map(Number)));
          const pointValid = ['number', 'string'].includes(typeof row.PointId) && /^\d+$/.test(String(row.PointId)) && Number.isSafeInteger(Number(row.PointId)) && Number(row.PointId) > 0;
          const areaValid = ['number', 'string'].includes(typeof row.AreaId) && /^\d+$/.test(String(row.AreaId)) && Number.isSafeInteger(Number(row.AreaId)) && Number(row.AreaId) > 0;
          if (pointValid) points.add(JSON.stringify([Number(row.PointId)]));
          if (areaValid) areas.add(JSON.stringify([Number(row.AreaId)]));
        }
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            relationCount: relations.size, pointCount: points.size, areaCount: areas.size,
          },
          rows,
        };
      },
    },

    // 历史人数与人员轨迹
    {
      action: 'list-area-staff-count-history',
      desc: '查询指定区域最近24小时或指定时段的历史人数变化，按平台地址返回区域人数历史观测数据，分析人员数量变化趋势。',
      url: '/StaffOrient/His/OrientHisData',
      params: {
        unitId: '煤矿 ID，省略使用上游默认值',
        addrId: '必填平台地址 ID，可从 list-location-area-definitions 取得 AddrId 或 resolve_address_id；不可用定位区域 AreaId 代替',
        bTime: '开始时间，省略使用上游近 24 小时默认范围', eTime: '结束时间，省略使用上游当前时间',
      },
      input: { unitId: id.optional(), addrId: id, bTime: z.string().optional(), eTime: z.string().optional() },
      caveats: ['历史人数观测点无法还原历史人员去重名单；空结果表示该地址在请求范围内未返回有效记录，无法确认源数据完整性。'],
      validateParams: (p) => {
        const begin = p.bTime == null ? null : toTime(p.bTime);
        const end = p.eTime == null ? null : toTime(p.eTime);
        if (begin !== null && !Number.isFinite(begin)) return 'bTime必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'eTime必须是有效日期';
        if (begin !== null && end !== null && begin > end) return 'bTime必须不晚于eTime；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({ unitId: p.unitId, addrId: p.addrId, bTime: p.bTime, eTime: p.eTime }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));

        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > rows.length || data?.pageCount > 1,
          rows,
        };
      },
    },
    {
      action: 'list-staff-history-track',
      desc: '查询指定员工在指定时间范围内的历史活动轨迹，返回人员经过的定位点、时间和位置等轨迹节点，支持关键轨迹或完整轨迹。',
      url: '/StaffOrient/His/GetOneStaffTrackDetail',
      params: {
        unitId: '煤矿 ID，省略使用上游默认值', staffId: '必填真实员工 ID，先 resolve_staff_id 消歧',
        beginTime: '必填轨迹开始时间', endTime: '轨迹结束时间，省略沿用上游默认范围',
        onlyPiv: '仅查询关键轨迹，默认 true；false 查询完整轨迹',
      },
      input: { unitId: id.optional(), staffId: id, beginTime: z.string(), endTime: z.string().optional(), onlyPiv: z.boolean().optional() },
      caveats: ['轨迹节点条数不等于人数；空占位不计为业务记录，未返回轨迹不证明该人员当时未下井。'],
      validateParams: (p) => {
        const begin = p.beginTime == null ? null : toTime(p.beginTime);
        const end = p.endTime == null ? null : toTime(p.endTime);
        if (begin !== null && !Number.isFinite(begin)) return 'beginTime必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'endTime必须是有效日期';
        if (begin !== null && end !== null && begin > end) return 'beginTime必须不晚于endTime；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({ unitId: p.unitId, staffId: p.staffId, beginTime: p.beginTime, endTime: p.endTime, onlyPiv: p.onlyPiv }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const notes = [p.onlyPiv === false ? '本次查询全部轨迹节点。' : '本次查询关键轨迹节点。'];
        return {
          reportCode: 'StaffOrient_His_FindStaffTrack',
          total: rows.length, returned: rows.length,
          truncated: data?.total > rows.length || data?.pageCount > 1,
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },

    // 区域超员与人员异常
    {
      action: 'list-overcapacity-area-staff',
      desc: '查询超员区域关联了哪些人员及其定位状态，可按区域、部门和人员信息筛选，返回超员区域人员明细。',
      url: '/StaffOrient/Real/GetAreaOverPeopleRealData',
      params: {
        unitId: '煤矿 ID，省略使用上游默认值', areaId: '定位区域 ID，由 list-location-area-definitions 查询',
        isConNear: '是否包含临近区域，默认 false', departId: '部门 ID',
        alarmFlag: '筛选代码：10全部预警、11超时预警、12临近限制区预警、20全部报警、21超时报警、22进入限制区、23求救、24卡欠压',
        areaTypeId: '区域类型 ID：-1全部、1一般、2重点、3其他', keyword: '姓名、卡号或工号模糊词',
      },
      input: {
        unitId: id.optional(), areaId: id.optional(), isConNear: z.boolean().optional(), departId: id.optional(),
        alarmFlag: int32.optional(), areaTypeId: int32.optional(), keyword: z.string().max(200).optional(),
      },
      caveats: [
        '关联人员复合键为 UnitId+StaffId，区域关系额外包含 AreaId；关系数、去重关联人员数与超出核定的实际人数不同。',
        'byAreaEntered/byAreaNearby 仅统计明确进入/临近标记的区域关联人员，unknownAreaRelationRecords 表示标记无法判定的记录数。',
        '筛选代码 alarmFlag 与返回 AlarmFlag 不同。LUTime 是缓存更新时间，不能单独证明人员源实时；空结果不能确认全矿无超员。',
      ],
      mapParams: (p) => ({
        unitId: p.unitId, areaId: p.areaId, isConNear: p.isConNear ?? false, departId: p.departId,
        alarmFlag: p.alarmFlag, areaTypeId: p.areaTypeId, staffLikeStr: p.keyword ?? '',
      }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['PName', 'CardNum', 'WorkNum'].filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          return true;
        });

        const people = new Set();
        const relations = new Set();
        const groups = { byDepart: new Map(), byJob: new Map(), byDuty: new Map(), byClass: new Map(), byAlarmFlag: new Map(), byArea: new Map(), byAreaEntered: new Map(), byAreaNearby: new Map() };
        for (const row of rows) {
          const personValues = [row.UnitId, row.StaffId];
          const relationValues = [row.UnitId, row.StaffId, row.AreaId];
          const validPerson = personValues.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          const validRelation = relationValues.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          if (validRelation) relations.add(JSON.stringify(relationValues.map(Number)));
          if (!validPerson) continue;
          const personKey = JSON.stringify(personValues.map(Number));
          people.add(personKey);
          const areaTargets = row.InFlag === true ? ['byArea', 'byAreaEntered'] : row.InFlag === false ? ['byArea', 'byAreaNearby'] : ['byArea'];
          for (const [stat, idField, nameField] of [['byDepart', 'DepartID', 'DepartName'], ['byJob', 'JobID', 'DutyJobName'], ['byDuty', 'DutyID', 'DutyName'], ['byClass', 'ClassName', 'ClassName'], ['byAlarmFlag', 'AlarmFlag', 'AlarmFlag'], ...areaTargets.map((stat) => [stat, 'AreaId', 'AreaName'])]) {
            const groupId = row[idField] != null && (typeof row[idField] !== 'string' || row[idField].trim() !== '') ? String(row[idField]) : '未提供';
            const label = row[nameField] != null && (typeof row[nameField] !== 'string' || row[nameField].trim() !== '') ? String(row[nameField]) + '（' + groupId + '）' : groupId;
            const members = groups[stat].get(label) ?? new Set();
            members.add(personKey);
            groups[stat].set(label, members);
          }
        }
        const groupStats = Object.fromEntries(Object.entries(groups).map(([stat, values]) => [stat, Object.fromEntries([...values].map(([name, members]) => [name, members.size]).sort((a, b) => b[1] - a[1]))]));
        const notes = [];
        let latest = null;
        let latestMs = -Infinity;
        let timedRows = 0;
        for (const row of rows) {
          const ms = toTime(row.LUTime);
          if (!Number.isFinite(ms)) continue;
          timedRows++;
          if (ms > latestMs) { latestMs = ms; latest = String(row.LUTime); }
        }
        const ageHours = latest ? (Date.now() - latestMs) / 3600000 : null;
        const dataFreshness = {
          fields: ['LUTime'], latest, ageHours: ageHours == null ? null : Math.round(ageHours * 100) / 100,
          thresholdHours: 24, timedRows, missingRows: rows.length - timedRows,
          status: !latest ? 'unknown' : ageHours < -1 ? 'future' : ageHours > 24 ? 'stale' : 'recent',
        };
        if (dataFreshness.status === 'stale') notes.push(`定位缓存更新时间最新为 ${latest}，距查询约 ${dataFreshness.ageHours} 小时，超过 24 小时；不能据此断言当前实时状态。`);
        if (dataFreshness.status === 'unknown') notes.push('本接口未提供可用的定位缓存更新时间，无法确认当前实时状态。');
        if (dataFreshness.status === 'future') notes.push('定位缓存更新时间晚于查询时间，请核对源时钟。');
        if (dataFreshness.missingRows && dataFreshness.timedRows) notes.push(`${dataFreshness.missingRows} 条记录缺少可用的定位缓存更新时间。`);
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            staffCount: people.size, ...groupStats, relationCount: relations.size, dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-staff-exception-records',
      desc: '查询人员实时或历史异常记录，包括入井超时、区域超员、临近或进入限制区域、标识卡欠压及未知卡等，可按类型、等级和处理状态筛选。',
      url: '/StaffOrient/Real/FindOvertimeExceptionDetailPro',
      params: {
        unitId: '必填煤矿 ID', isReal: 'true 实时（默认）；false 历史，必须明确起止时间',
        beginTime: '历史开始时间，实时模式不传', endTime: '历史结束时间，实时模式不传',
        objecttypeId: '-1全部、0矿井、1区域',
        exTypes: '异常类型逗号分隔：1入井超时、10区域矿井超员、21临近限制区、22进入限制区、31卡欠压、32未知卡；空串全部',
        exLevel: '异常等级：1预警、2报警', isOnlyNoPro: 'true 仅显示未处理异常，默认 false',
        departId: '部门 ID', dutyId: '职务 ID', jobId: '工种 ID', keyword: '人员位置、姓名、区域名称模糊筛选',
      },
      input: {
        unitId: id, isReal: z.boolean().optional(), beginTime: z.string().optional(), endTime: z.string().optional(), objecttypeId: int32.optional(),
        exTypes: z.string().max(200).optional(), exLevel: int32.optional(), isOnlyNoPro: z.boolean().optional(), departId: id.optional(), dutyId: id.optional(), jobId: id.optional(), keyword: z.string().max(200).optional(),
      },
      caveats: ['记录数与异常人数、超员人数不同；实时结果未提供可靠人员源时间时无法确认当前状态。本接口仅执行只读查询。'],
      validateParams: (p) => {
        if (p.isReal === false && (!p.beginTime || !p.endTime)) return '历史异常查询必须明确beginTime和endTime';
        if (p.isReal !== false && (p.beginTime || p.endTime)) return '历史异常请指定isReal=false；实时模式不传历史起止时间';
        const begin = p.beginTime == null ? null : toTime(p.beginTime);
        const end = p.endTime == null ? null : toTime(p.endTime);
        if (begin !== null && !Number.isFinite(begin)) return 'beginTime必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'endTime必须是有效日期';
        if (begin !== null && end !== null && begin > end) return 'beginTime必须不晚于endTime；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({
        unitId: p.unitId, isReal: p.isReal ?? true, beginTime: p.beginTime, endTime: p.endTime,
        objecttypeId: p.objecttypeId, exTypes: p.exTypes ?? '', exLevel: p.exLevel,
        isOnlyNoPro: p.isOnlyNoPro ?? false, departId: p.departId, dutyId: p.dutyId, jobId: p.jobId, filterTxt: p.keyword ?? '',
      }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const notes = ['空记录只说明本次查询未返回有效异常记录。'];
        // 实时异常没有可靠人员源时间；历史异常不套用实时时效判断。
        const dataFreshness = p.isReal === false ? null : { fields: [], latest: null, ageHours: null, thresholdHours: 24, timedRows: 0, missingRows: rows.length, status: 'unknown' };
        if (dataFreshness) notes.push('本接口未提供可用的人员源时间，无法确认当前实时状态。');
        return {
          ...(dataFreshness ? { stats: { dataFreshness } } : {}),
          total: rows.length, returned: rows.length,
          truncated: data?.total > rows.length || data?.pageCount > 1,
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-overcapacity-areas',
      desc: '查询当前有哪些超员区域，查看哪些地点超员，返回区域清单及提供方的区域超员信息。',
      url: '/StaffOrient/Real/FindAreaOverReal',
      params: { unitId: '必填煤矿 ID，先 resolve_unit_id' },
      input: { unitId: id },
      caveats: ['区域清单条数不能作为超员人数；未返回可靠人员源时间，空结果无法确认当前没有超员。'],
      mapParams: (p) => ({ unitId: p.unitId }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const notes = [];
        const dataFreshness = { fields: [], latest: null, ageHours: null, thresholdHours: 24, timedRows: 0, missingRows: rows.length, status: 'unknown' };
        notes.push('本接口未提供可用的人员源时间，无法确认当前实时状态。');
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > rows.length || data?.pageCount > 1,
          stats: {
            dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
  ],
};
