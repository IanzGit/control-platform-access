import { z } from 'zod';
import { groupCount } from '../../../../domain/primitives.mjs';

const int32Number = z.number().int().min(-2147483648).max(2147483647);
const int32 = z.union([int32Number, z.string().regex(/^-?\d+$/).transform(Number).pipe(int32Number)]);
const id = int32.pipe(z.number().positive());
const mineIds = z.string().regex(/^[1-9]\d*(,[1-9]\d*)*$/)
  .refine((value) => value.split(',').every((part) => id.safeParse(part).success));
const calendarDate = z.string().date();
const calendarDateTime = z.string().datetime({ local: true, offset: true });

// 校验日历日期后再转换时间戳，平台未声明时区的时间按中国时区解释。
function toTime(value) {
  if (typeof value !== 'string') return NaN;
  const s = value.replace(' ', 'T');
  if (s.length === 10) return calendarDate.safeParse(s).success ? Date.parse(s + 'T00:00:00+08:00') : NaN;
  if (!calendarDateTime.safeParse(s).success) return NaN;
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(s) ? s : s + '+08:00');
}

// 2026-11-06 直连实测 SQL 使用 DATEDIFF(SECOND, BeginTime, EndTime) 过滤；
// 目录仍标为分钟。热层保留原来的分钟入参，明确转换为上游秒；冷层接收原始上游参数。
// 同次实测缺省 unitId 会跨矿，filterTxt 未进入 SQL，StopLong 为秒，WorkTime 为未填报的 0。
// 模板 StaffOrient_Check_FindOneStaffCheckDetail（TempletID 3171）已见实测，按原始字段取数和显示时长。
const minutes = int32.pipe(z.number().nonnegative().max(Math.floor(2147483647 / 60))).optional();
const historyCaveats = [
  '历史分月表可能缺失或未同步，空结果只表示该范围未返回有效记录，不能据此确认无人出勤。',
  '出勤人次、去重出勤人数和日人数是不同口径；跨日人数之和不能作为期间去重人数。',
];

export default {
  domain: 'location',
  methods: [
    {
      action: 'list-attendance-records',
      desc: '查询指定时段内某员工或一组人员的考勤明细，可按人员、部门、工种、职务及班次筛选，返回姓名、归属日期、入井时间、出井时间及在井时长。',
      url: '/StaffOrient/Check/GetCheckRecordDetail',
      params: {
        unitId: '必填煤矿 ID，先 resolve_unit_id；缺省可能跨矿查询',
        beginTime: '必填开始时间（含），默认按归属日期', endTime: '必填结束时间（不含），查某天时传次日零点或日期',
        isBeginTime: '默认 false 按归属日期并忽略时分秒；true 按考勤开始时刻查询',
        departId: '部门 ID，上游按部门树展开', dutyId: '职务 ID', dutyLevel: '职务级别',
        isUpDutyLevel: '是否包含更高职务级别，默认 false', jobId: '工种 ID',
        staffId: '真实人员 ID，先 resolve_staff_id；与其他身份条件互斥',
        minWorkLong: '最小在井时长，业务参数单位分钟；历史实测上游按秒处理，本层乘60',
        maxWorkLong: '最大在井时长，业务参数单位分钟；历史实测上游按秒处理，本层乘60',
        className: '班次名，上游 LIKE 模糊匹配，空串不过滤',
        keyword: '本地模糊筛选姓名、卡号、工号、部门、职务/工种、班次或出入井地点',
      },
      input: {
        unitId: id, beginTime: z.string(), endTime: z.string(), isBeginTime: z.boolean().optional(), departId: id.optional(),
        dutyId: id.optional(), dutyLevel: int32.optional(), isUpDutyLevel: z.boolean().optional(), jobId: id.optional(), staffId: id.optional(),
        minWorkLong: minutes, maxWorkLong: minutes, className: z.string().max(200).optional(), keyword: z.string().max(200).optional(),
      },
      fieldUnits: { StopLong: '秒' },
      caveats: [
        ...historyCaveats,
        '考勤明细按记录计数（可能同人多次出勤）；stats.staffCount 按 UnitId+StaffId 去重，班次和部门分组记录数不代表去重人数。',
        '起止时间左闭右开。归属日期模式忽略时分秒；开始时刻模式可能涉及跨零点班次。',
        'StopLong 为秒；模板以 HH:mm:ss 呈现。时长摘要 stats.inWellMinutes 使用已闭合的有效记录，单位分钟；WorkTime 实测为未填报的0。',
        '上游实测单次 TOP 10000，total 为上游命中数；本地过滤后的 total/returned 与 upstreamTotal 可能不同，截断时统计仅覆盖收到的记录。',
        'filterTxt 历史实测未参与上游筛选，关键词在本地执行；出井时间为空的班次不计入时长。',
      ],
      validateParams: (p) => {
        if (!id.safeParse(p.unitId).success) return '必须提供有效 unitId，避免跨矿查询';
        if (!p.beginTime || !p.endTime) return '考勤明细必须明确beginTime和endTime';
        if (p.staffId && ['departId', 'dutyId', 'jobId', 'dutyLevel', 'isUpDutyLevel'].some((key) => p[key] != null)) {
          return '指定staffId后其他身份条件上游会失效，请去掉这些条件或改按群体查询';
        }
        for (const key of ['minWorkLong', 'maxWorkLong']) {
          if (p[key] != null && p[key] < 0) return key + '必须为有效非负整数';
        }
        if (p.minWorkLong != null && p.maxWorkLong != null && p.minWorkLong > p.maxWorkLong) return '最小时长不能大于最大时长';
        const begin = toTime(p.beginTime);
        const end = toTime(p.endTime);
        if (!Number.isFinite(begin)) return 'beginTime必须是有效日期';
        if (!Number.isFinite(end)) return 'endTime必须是有效日期';
        const start = p.isBeginTime === true ? begin : p.beginTime.slice(0, 10);
        const finish = p.isBeginTime === true ? end : p.endTime.slice(0, 10);
        if (start >= finish) return 'beginTime必须早于endTime；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({
        unitId: p.unitId, beginTime: p.beginTime, endTime: p.endTime, isBeginTime: p.isBeginTime ?? false,
        departId: p.departId, dutyId: p.dutyId, dutyLevel: p.dutyLevel, isUpDutyLevel: p.isUpDutyLevel,
        jobId: p.jobId, staffId: p.staffId, className: p.className ?? '', filterTxt: '',
        minWorkLong: p.minWorkLong == null ? undefined : p.minWorkLong * 60,
        maxWorkLong: p.maxWorkLong == null ? undefined : p.maxWorkLong * 60,
      }),
      // 热层单次取数后，将实际发给上游的秒数附在元数据中。冷层直接传入上游秒数。
      fetch: async (fetchData, upstream) => {
        const result = await fetchData('/StaffOrient/Check/GetCheckRecordDetail', upstream, 'list-attendance-records');
        if (result.error) return result;
        return { ...result, upstreamMeta: { ...result.upstreamMeta,
          attendanceDurationSeconds: { min: upstream.minWorkLong, max: upstream.maxWorkLong } } };
      },
      transform: (data, p = {}, meta = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        // StopLong 已核实为秒；闭合记录缺失时由合法起止时刻计算，矛盾或非法时间不参与时长统计。
        const durations = new Map();
        for (const row of sourceRows) {
          let seconds = null;
          if (row.EndTime != null && (typeof row.EndTime !== 'string' || row.EndTime.trim() !== '')) {
            const start = toTime(row.BeginTime);
            const end = toTime(row.EndTime);
            if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
              const elapsed = (end - start) / 1000;
              if (row.StopLong == null || (typeof row.StopLong === 'string' && row.StopLong.trim() === '')) seconds = elapsed;
              else {
                const provided = Number(row.StopLong);
                if (['number', 'string'].includes(typeof row.StopLong) && Number.isFinite(provided) && provided >= 0 && Math.abs(provided - elapsed) <= 1) seconds = provided;
              }
            }
          }
          durations.set(row, seconds);
        }

        const { min, max } = meta.attendanceDurationSeconds ?? { min: p.minWorkLong, max: p.maxWorkLong };
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          if (keyword) {
            const available = ['PName', 'WorkNum', 'CardNum', 'DepartName', 'DutyJobName', 'JobName', 'DutyName', 'ClassName', 'BeginAddrName', 'EndAddrName']
              .filter((field) => row[field] != null && (typeof row[field] !== 'string' || row[field].trim() !== ''));
            if (!available.length || !available.some((field) => String(row[field]).toLowerCase().includes(keyword))) return false;
          }
          if (min != null || max != null) {
            const seconds = durations.get(row);
            if (seconds == null || (min != null && seconds < min) || (max != null && seconds > max)) return false;
          }
          return true;
        });

        // 人数按 UnitId+StaffId、部门按 UnitId+DepartID 去重；部门和班次摘要只是记录数。
        const people = new Set();
        const departments = new Set();
        for (const row of rows) {
          const identity = [row.UnitId, row.StaffId];
          const valid = identity.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0);
          if (valid) people.add(JSON.stringify(identity.map(Number)));
          const department = [row.UnitId, row.DepartID];
          if (department.every((value) => ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0)) departments.add(JSON.stringify(department.map(Number)));
        }
        const byDepart = groupCount(rows, 'DepartName');
        const byClass = groupCount(rows, 'ClassName');
        const byDay = new Map();
        const seconds = [];
        let openShifts = 0;
        for (const row of rows) {
          const day = Number.isFinite(toTime(row.BelongDate)) ? row.BelongDate.slice(0, 10) : null;
          if (day) byDay.set(day, (byDay.get(day) ?? 0) + 1);
          if (row.EndTime == null || (typeof row.EndTime === 'string' && row.EndTime.trim() === '')) { openShifts++; continue; }
          const span = durations.get(row);
          if (span != null) seconds.push(span);
        }
        const days = [...byDay.keys()].sort();
        const latest = days.at(-1) ?? null;
        const tables = [...new Set(rows.map((row) => row.TableName).filter((value) => value != null && (typeof value !== 'string' || value.trim() !== '')))].sort();
        const sourceDays = sourceRows.map((row) => Number.isFinite(toTime(row.BelongDate)) ? row.BelongDate.slice(0, 10) : null).filter(Boolean).sort();
        const sourceTables = [...new Set(sourceRows.map((row) => row.TableName).filter((value) => value != null && (typeof value !== 'string' || value.trim() !== '')))].sort();
        const sum = seconds.reduce((total, value) => total + value, 0);
        const round = (value) => Math.round(value * 10) / 10;
        const classCount = new Set(rows.map((row) => row.ClassName).filter((value) => value != null && (typeof value !== 'string' || value.trim() !== ''))).size;
        const summaryTruncated = Object.keys(byDepart).length > 20 || Object.keys(byClass).length > 20;
        const dataFreshness = {
          latestBelongDate: latest,
          daysSince: latest ? Math.floor((Date.now() - toTime(latest)) / 86400000) : null,
          tables, sourceLatestBelongDate: sourceDays.at(-1) ?? null, sourceTables,
        };
        const notes = [];
        if (openShifts) notes.push(`${openShifts} 条考勤记录未闭合，未计入时长统计。`);
        if (summaryTruncated) notes.push('部门及班次记录数摘要最多各列前 20 组，原始记录仍按本次查询范围返回。');
        if (!rows.length) notes.push('本次没有有效考勤记录；请核对煤矿、人员/部门归属和日期范围，无法据此确认没有出勤。');
        return {
          reportCode: 'StaffOrient_Check_FindOneStaffCheckDetail',
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            staffCount: people.size, departCount: departments.size, classCount, openShifts,
            byDepart: Object.entries(byDepart).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([name, count]) => ({ name, count })),
            byClass: Object.entries(byClass).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([name, count]) => ({ name, count })),
            summaryTruncated, byDay: days.map((name) => ({ name, count: byDay.get(name) })),
            inWellMinutes: seconds.length ? {
              count: seconds.length, min: round(Math.min(...seconds) / 60), max: round(Math.max(...seconds) / 60),
              avg: round(sum / seconds.length / 60), sum: round(sum / 60),
            } : null,
            dataFreshness,
          },
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
      returns: {
        total: '本次命中记录数（本地筛选后）',
        returned: '本次完整结果中的行数；模型侧预览可能另行裁剪',
        stats: '人员去重数、班次/部门/日期记录数、未闭合记录数、在井分钟数及实际归属日期与来源分表',
        rows: '保留全部上游原始行字段；StopLong 为秒',
      },
    },
    {
      action: 'get-monthly-attendance-detail',
      desc: '查询指定月份或时间范围的月考勤明细及工时汇总，可按员工筛选，分别返回考勤记录、出勤天数汇总和工时汇总。',
      url: '/StaffOrient/Check/CheckCountInfo',
      params: { unitId: '必填煤矿 ID', beginTime: '必填开始时间', endTime: '必填结束时间，沿用上游边界', staffId: '员工 ID，可先 resolve_staff_id' },
      input: { unitId: id, beginTime: z.string(), endTime: z.string(), staffId: id.optional() },
      caveats: [...historyCaveats, '三张表独立处理；total 只计第一张考勤明细表有效记录，汇总表行数不属于考勤记录数。'],
      validateParams: (p) => {
        const begin = p.beginTime == null ? null : toTime(p.beginTime);
        const end = p.endTime == null ? null : toTime(p.endTime);
        if (begin !== null && !Number.isFinite(begin)) return 'beginTime必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'endTime必须是有效日期';
        if (begin !== null && end !== null && begin > end) return 'beginTime必须不晚于endTime；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({ unitId: p.unitId, beginTime: p.beginTime, endTime: p.endTime, staffId: p.staffId }),
      transform: (data) => {
        const sourceTables = Array.isArray(data) ? data : [];
        const titles = ['考勤明细', '天数汇总', '工时汇总'];
        const tables = [];
        // 上游一次返回三张 DataTable；每张表分别保留行数和简版截断标记。
        for (let index = 0; index < sourceTables.length; index++) {
          const table = sourceTables[index];
          const raw = Array.isArray(table) ? table : Array.isArray(table?.rows) ? table.rows : [];
          const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
          tables.push({
            id: 'table-' + index, title: titles[index] ?? '上游附表' + (index + 1),
            total: rows.length, returned: rows.length,
            truncated: table?.total > raw.length || table?.pageCount > 1,
            rows,
          });
        }
        const truncated = tables.length !== 3 || tables.some((table) => table.truncated);
        const notes = ['total 仅为第一张考勤明细的记录数，汇总表独立展示。'];
        return {
          view: 'location-attendance-tables', title: '月考勤明细与汇总',
          total: tables[0]?.total ?? 0, returned: tables[0]?.returned ?? 0,
          rows: [], tables, truncated,
          stats: {
            attendanceRecordCount: tables[0]?.total ?? 0, tableCount: tables.length,
            tableSummaries: tables.map((table) => ({ title: table.title, total: table.total })),
          },
          notes, note: notes.join(' '),
        };
      },
    },
    {
      action: 'list-daily-attendance-stats',
      desc: '查询指定日期各部门及班次的日考勤统计，查看当天各部门的出勤情况和日考勤分布。',
      url: '/StaffOrient/Check/StaOneDay_Data',
      params: {
        unitId: '煤矿 ID，省略上游默认值', departId: '部门 ID，0 表示全部（默认）', staDate: '必填统计出勤日期',
        onlyShowHave: '仅显示有出勤的部门，默认 false', isOnly: '同一人同一班次内多次出勤只计一次，默认 true',
      },
      input: { unitId: id.optional(), departId: int32.pipe(z.number().nonnegative()).optional(), staDate: z.string(), onlyShowHave: z.boolean().optional(), isOnly: z.boolean().optional() },
      caveats: [...historyCaveats, '同班次内去重不等于全日去重，部门或班次统计的表行数不等于人数。'],
      validateParams: (p) => p.staDate != null && !Number.isFinite(toTime(p.staDate)) ? 'staDate必须是有效日期' : null,
      mapParams: (p) => ({
        unitId: p.unitId, departId: p.departId ?? 0, staDate: p.staDate,
        onlyShowHave: p.onlyShowHave ?? false, isOnly: p.isOnly ?? true,
      }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const notes = [p.isOnly === false ? '班次内多次出勤按多次统计。' : '同一人同班次内多次出勤只计一次。'];
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > rows.length || data?.pageCount > 1,
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'list-monthly-attendance-stats',
      desc: '查询指定时间范围内各部门月考勤统计，可按部门和职务等级筛选，返回月考勤汇总人数或出勤人次。',
      url: '/StaffOrient/Check/StaOneMonth_Data',
      params: {
        unitId: '煤矿 ID，省略上游默认值', departId: '部门 ID', dutyLevel: '职务级别 ID',
        isContionHighLevel: '包含该级别以上，默认 false', beginDate: '必填开始日期', endDate: '必填结束日期，沿用上游边界',
        isAllTimes: 'true 按人次，false 按提供方人数口径，默认 false',
        isAllDepart: '按目录定义 true 仅显示有出勤部门，默认 false',
      },
      input: {
        unitId: id.optional(), departId: id.optional(), dutyLevel: int32.optional(), isContionHighLevel: z.boolean().optional(),
        beginDate: z.string(), endDate: z.string(), isAllTimes: z.boolean().optional(), isAllDepart: z.boolean().optional(),
      },
      caveats: historyCaveats,
      validateParams: (p) => {
        const begin = p.beginDate == null ? null : toTime(p.beginDate);
        const end = p.endDate == null ? null : toTime(p.endDate);
        if (begin !== null && !Number.isFinite(begin)) return 'beginDate必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'endDate必须是有效日期';
        if (begin !== null && end !== null && begin > end) return 'beginDate必须不晚于endDate；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({
        unitId: p.unitId, departId: p.departId, dutyLevel: p.dutyLevel, isContionHighLevel: p.isContionHighLevel ?? false,
        beginDate: p.beginDate, endDate: p.endDate, isAllTimes: p.isAllTimes ?? false, isAllDepart: p.isAllDepart ?? false,
      }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const notes = [p.isAllTimes === true ? '上游按出勤人次统计。' : '上游按提供方人数统计。'];
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > rows.length || data?.pageCount > 1,
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          rows,
        };
      },
    },
    {
      action: 'get-attendance-visit-count',
      desc: '查询指定煤矿在指定时间范围内累计出勤多少人次，返回上游统计的出勤总量。',
      url: '/Base/Orient_StaffCheckDetail/StaCheckNumber',
      params: {
        unitId: '单个煤矿 ID，与 unitIds 二选一', unitIds: '煤矿 ID 集，逗号分隔，与 unitId 二选一',
        relaUnitId: '组织机构 ID', bDate: '必填统计开始日期（含）', eDate: '必填统计结束日期（不含）',
      },
      input: { unitId: id.optional(), unitIds: mineIds.optional(), relaUnitId: id.optional(), bDate: z.string(), eDate: z.string() },
      fieldUnits: { attendanceVisits: '人次' },
      caveats: [...historyCaveats, '标量出勤总量单位为人次，bDate 含、eDate 不含。缺少源表时上游返回0仍属于不可用数据。'],
      validateParams: (p) => {
        if (p.unitId == null && p.unitIds == null) return '请明确unitId或unitIds煤矿范围';
        if (p.unitId != null && p.unitIds != null) return 'unitId与unitIds只能选择一种，避免范围覆盖';
        if ((p.unitId != null && !id.safeParse(p.unitId).success) || (p.unitIds != null && !mineIds.safeParse(p.unitIds).success)) return '煤矿ID范围无效';
        const begin = p.bDate == null ? null : toTime(p.bDate);
        const end = p.eDate == null ? null : toTime(p.eDate);
        if (begin !== null && !Number.isFinite(begin)) return 'bDate必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'eDate必须是有效日期';
        if (begin !== null && end !== null && begin >= end) return 'bDate必须早于eDate；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({ unitIds: p.unitIds ?? (p.unitId ? String(p.unitId) : ''), relaUnitId: p.relaUnitId, bDate: p.bDate, eDate: p.eDate }),
      transform: (data) => {
        const valid = (typeof data === 'number' || typeof data === 'string' && data.trim() !== '') && Number.isSafeInteger(Number(data)) && Number(data) >= 0;
        if (!valid) return { error: 'unexpected_count_shape', message: '出勤总量不是有效非负整数，无法确认人次' };
        // 本接口返回的是标量人次，不伪装成上游人员记录；仅为现有表格消费协议保留一行指标。
        const attendanceVisits = Number(data);
        const rows = [{ attendanceVisits }];
        const notes = ['上游定义的出勤总量为人次。'];
        return {
          total: 1, returned: 1, truncated: false,
          stats: { attendanceVisits, metricUnit: '人次' },
          notes, note: notes.join(' '), rows,
        };
      },
    },
    {
      action: 'list-daily-attendance-counts',
      desc: '查询指定时间范围内每天出勤多少人，返回每日出勤人数序列。',
      url: '/Base/Orient_StaffCheckDetail/StaCheckNumberByDays',
      params: {
        unitId: '单个煤矿 ID，与 unitIds 二选一', unitIds: '煤矿 ID 集，逗号分隔，与 unitId 二选一',
        relaUnitId: '组织机构 ID', bDate: '必填统计开始日期（含）', eDate: '必填统计结束日期（不含）',
      },
      input: { unitId: id.optional(), unitIds: mineIds.optional(), relaUnitId: id.optional(), bDate: z.string(), eDate: z.string() },
      caveats: [...historyCaveats, 'bDate 含、eDate 不含；缺少日期不自动补零。'],
      validateParams: (p) => {
        if (p.unitId == null && p.unitIds == null) return '请明确unitId或unitIds煤矿范围';
        if (p.unitId != null && p.unitIds != null) return 'unitId与unitIds只能选择一种，避免范围覆盖';
        if ((p.unitId != null && !id.safeParse(p.unitId).success) || (p.unitIds != null && !mineIds.safeParse(p.unitIds).success)) return '煤矿ID范围无效';
        const begin = p.bDate == null ? null : toTime(p.bDate);
        const end = p.eDate == null ? null : toTime(p.eDate);
        if (begin !== null && !Number.isFinite(begin)) return 'bDate必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'eDate必须是有效日期';
        if (begin !== null && end !== null && begin >= end) return 'bDate必须早于eDate；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({ unitIds: p.unitIds ?? (p.unitId ? String(p.unitId) : ''), relaUnitId: p.relaUnitId, bDate: p.bDate, eDate: p.eDate }),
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
      action: 'list-attendance-duration-ranking',
      desc: '查询指定时间范围内人员出勤时长排行榜，可按部门筛选，返回提供方的人员工时排名。',
      url: '/Synth/Staff/StaffCheckRanking',
      params: {
        unitId: '煤矿 ID，省略使用上游默认值', departId: '部门 ID', bTime: '起始时间，省略默认为月初',
        eTime: '截止时间，省略默认为月末，沿用上游边界',
      },
      input: { unitId: id.optional(), departId: id.optional(), bTime: z.string().optional(), eTime: z.string().optional() },
      caveats: [...historyCaveats, '保持上游排序及工时字段，不推断未核实的工时单位。'],
      validateParams: (p) => {
        const begin = p.bTime == null ? null : toTime(p.bTime);
        const end = p.eTime == null ? null : toTime(p.eTime);
        if (begin !== null && !Number.isFinite(begin)) return 'bTime必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'eTime必须是有效日期';
        if (begin !== null && end !== null && begin > end) return 'bTime必须不晚于eTime；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({ unitId: p.unitId, departId: p.departId, bTime: p.bTime, eTime: p.eTime }),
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
      action: 'list-daily-attendance-duration-stats',
      desc: '查询指定时间范围内每天平均在井时长及出勤人次，查看每日井下出勤时长变化，可按人员、部门、工种和职务筛选。',
      url: '/Synth/Staff/StaffOrientStaByDay',
      params: {
        unitId: '煤矿 ID', bDate: '必填开始时间（含）', eDate: '必填结束时间（不含）',
        departId: '部门 ID', dutyLevelId: '职务等级 ID', dutyId: '职务 ID', jobId: '工种 ID', staffId: '人员 ID',
        isFull: '是否由上游补全日期，true 每天返回一行，false 只返回有数据的日期',
      },
      input: {
        unitId: id.optional(), bDate: z.string(), eDate: z.string(), departId: id.optional(), dutyLevelId: id.optional(),
        dutyId: id.optional(), jobId: id.optional(), staffId: id.optional(), isFull: z.boolean().optional(),
      },
      caveats: [...historyCaveats, '日均时长不能直接平均为总体平均；日期缺行不补零，isFull 按上游定义使用。'],
      validateParams: (p) => {
        const begin = p.bDate == null ? null : toTime(p.bDate);
        const end = p.eDate == null ? null : toTime(p.eDate);
        if (begin !== null && !Number.isFinite(begin)) return 'bDate必须是有效日期';
        if (end !== null && !Number.isFinite(end)) return 'eDate必须是有效日期';
        if (begin !== null && end !== null && begin >= end) return 'bDate必须早于eDate；不自动扩展截止日期';
        return null;
      },
      mapParams: (p) => ({
        unitId: p.unitId, bDate: p.bDate, eDate: p.eDate, departId: p.departId, dutyLevelId: p.dutyLevelId,
        dutyId: p.dutyId, jobId: p.jobId, staffId: p.staffId, isFull: p.isFull,
      }),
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
  ],
};
