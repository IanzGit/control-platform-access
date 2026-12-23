import { z } from 'zod';

const int32Number = z.number().int().min(-2147483648).max(2147483647);
const int32 = z.union([int32Number, z.string().regex(/^-?\d+$/).transform(Number).pipe(int32Number)]);
const id = int32.pipe(z.number().positive());
const mineIds = z.string().regex(/^[1-9]\d*(,[1-9]\d*)*$/)
  .refine((value) => value.split(',').every((part) => id.safeParse(part).success));
const ledgerCaveat = '台账登记员工数与在井实时人数为不同口径，total 为统计行数。';

export default {
  domain: 'location',
  methods: [
    {
      action: 'list-mine-staff-ledger-stats',
      desc: '查询全矿员工台账总人数及人员构成统计，包括员工年龄、从业时长、特殊工种等总体指标。',
      url: '/Base/Staff_StaffInfo/StaUnitStaffNumber',
      params: { unitId: '单个煤矿 ID', unitIds: '多个煤矿 ID，逗号分隔，与 unitId 二选一', relaUnitId: '组织机构 ID' },
      input: { unitId: id.optional(), unitIds: mineIds.optional(), relaUnitId: id.optional() },
      caveats: [ledgerCaveat, '每矿一行，员工总量按实际提供方指标解释。'],
      validateParams: (p) => {
        if (p.unitId == null && p.unitIds == null) return '请明确unitId或unitIds煤矿范围';
        if (p.unitId != null && p.unitIds != null) return 'unitId与unitIds只能选择一种，避免范围覆盖';
        if ((p.unitId != null && !id.safeParse(p.unitId).success) || (p.unitIds != null && !mineIds.safeParse(p.unitIds).success)) return '煤矿ID范围无效';
        return null;
      },
      mapParams: (p) => ({ unitIds: p.unitIds ?? (p.unitId ? String(p.unitId) : ''), relaUnitId: p.relaUnitId }),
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
      action: 'list-department-staff-ledger-counts',
      desc: '按部门统计员工台账人数，查看各部门登记员工的人数及人员分布，可按部门名称筛选。',
      url: '/Base/Staff_StaffInfo/StaByDepart',
      params: { unitId: '煤矿 ID，省略使用上游默认值', keyword: '部门名称本地模糊筛选' },
      input: { unitId: id.optional(), keyword: z.string().max(200).optional() },
      caveats: [ledgerCaveat, 'Num 为提供方台账人数，部门层级可能重叠。'],
      mapParams: (p) => ({ unitId: p.unitId }),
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
        const usable = rows.filter((row) => row.Num != null && (typeof row.Num !== 'string' || row.Num.trim() !== '') && ['number', 'string'].includes(typeof row.Num) && Number.isFinite(Number(row.Num)) && Number(row.Num) >= 0);
        const ranked = [...usable].sort((a, b) => Number(b.Num) - Number(a.Num));
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            zeroMetricGroups: usable.filter((row) => Number(row.Num) === 0).length,
            maxProvidedValue: ranked.length ? Number(ranked[0].Num) : null,
            topGroups: ranked.slice(0, 10).map((row) => ({ id: row.DepartId ?? null, name: row.DepartName ?? null, value: Number(row.Num) })),
            topGroupsLimited: ranked.length > 10,
          },
          rows,
        };
      },
    },
    {
      action: 'list-job-staff-ledger-counts',
      desc: '按工种统计员工台账人数，查看各工种登记员工的人数及人员分布，可按工种名称筛选。',
      url: '/Base/Staff_StaffInfo/StaByJob',
      params: { unitId: '煤矿 ID，省略使用上游默认值', keyword: '工种名称本地模糊筛选' },
      input: { unitId: id.optional(), keyword: z.string().max(200).optional() },
      caveats: [ledgerCaveat, 'Num 为提供方台账人数。'],
      mapParams: (p) => ({ unitId: p.unitId }),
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
        const usable = rows.filter((row) => row.Num != null && (typeof row.Num !== 'string' || row.Num.trim() !== '') && ['number', 'string'].includes(typeof row.Num) && Number.isFinite(Number(row.Num)) && Number(row.Num) >= 0);
        const ranked = [...usable].sort((a, b) => Number(b.Num) - Number(a.Num));
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            zeroMetricGroups: usable.filter((row) => Number(row.Num) === 0).length,
            maxProvidedValue: ranked.length ? Number(ranked[0].Num) : null,
            topGroups: ranked.slice(0, 10).map((row) => ({ id: row.JobId ?? null, name: row.JobName ?? null, value: Number(row.Num) })),
            topGroupsLimited: ranked.length > 10,
          },
          rows,
        };
      },
    },
    {
      action: 'list-staff-duty-dictionary',
      desc: '查询人员职务字典及职务等级，可按职务名称或等级筛选，返回职务 ID、职务名称、职务级别及对应台账人数。',
      url: '/MasterData/StaffInfo/GetStaffDutyInfo',
      params: {
        unitId: '煤矿 ID', id: '职务 ID；指定后上游忽略 levelId/isUpDutyLevel/filterTxt',
        levelId: '职务等级 ID', isUpDutyLevel: '是否包含该职务级别以上的职务，默认 false', keyword: '职务名称模糊词',
      },
      input: { unitId: id.optional(), id: id.optional(), levelId: id.optional(), isUpDutyLevel: z.boolean().optional(), keyword: z.string().max(200).optional() },
      caveats: ['DutyId 用于对应职务筛选；DutyStaffCount 为字典对应台账人数。GetDutyTypes 的 Id 与此 DutyId 的对应关系待核实。'],
      mapParams: (p) => ({ unitId: p.unitId, id: p.id, levelId: p.levelId, isUpDutyLevel: p.isUpDutyLevel, filterTxt: String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim() }),
      transform: (data, p = {}) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const sourceRows = raw.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
        const keyword = String(p.keyword ?? p.staffLikeStr ?? p.filterTxt ?? '').trim().toLowerCase();
        const rows = sourceRows.filter((row) => {
          // 指定职务 ID 时上游明确忽略 filterTxt，本地也不能再把结果过滤掉。
          if (p.id != null || !keyword) return true;
          if (row.DutyName == null || (typeof row.DutyName === 'string' && row.DutyName.trim() === '')) return false;
          return String(row.DutyName).toLowerCase().includes(keyword);
        });
        const duties = new Set();
        for (const row of rows) {
          const value = row.DutyId;
          const valid = ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
          if (valid) duties.add(JSON.stringify([Number(value)]));
        }
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            dutyCount: duties.size,
          },
          rows,
        };
      },
    },
    {
      action: 'list-staff-department-definitions',
      desc: '查询矿井部门定义及层级关系，可按部门名称或 ID 筛选，返回部门 ID、部门名称、层级编码和部门台账人数。',
      url: '/MasterData/StaffInfo/GetStaffDepartInfoList',
      params: { unitId: '煤矿 ID', id: '部门 ID，指定时包含该部门及其下级', keyword: '部门名称本地模糊筛选' },
      input: { unitId: id.optional(), id: id.optional(), keyword: z.string().max(200).optional() },
      caveats: ['DepartTopoCode 为上游每三位数字一层的层级编码，不补造 ParentId；DepartStaffCount 为台账人数。'],
      mapParams: (p) => ({ unitId: p.unitId, id: p.id }),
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
        const departments = new Set();
        for (const row of rows) {
          const value = row.DepartId;
          const valid = ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
          if (valid) departments.add(JSON.stringify([Number(value)]));
        }
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            departmentCount: departments.size,
          },
          rows,
        };
      },
    },
    {
      action: 'list-staff-duty-type-definitions',
      desc: '查询员工职务类型定义，可按职务名称筛选，返回煤矿 ID、职务定义 ID、职务名称和职务等级。',
      url: '/MasterData/StaffInfo/GetDutyTypes',
      params: { unitId: '煤矿 ID，省略使用上游默认值', keyword: '职务名称本地模糊筛选' },
      input: { unitId: id.optional(), keyword: z.string().max(200).optional() },
      caveats: ['保留 UnitId+Id、DutyName、DutyLevel 原始字段；未经核实不得将此 Id 按 GetStaffDutyInfo 的 DutyId 使用。'],
      mapParams: (p) => ({ unitId: p.unitId }),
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
        return {
          total: rows.length, returned: rows.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          rows,
        };
      },
    },
  ],
};
