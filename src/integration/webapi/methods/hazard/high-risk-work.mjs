// ============================================================================
// 二次处理方法库 · 隐患域（hazard）· 高风险作业
// ----------------------------------------------------------------------------
// 覆盖类型、明细、基本信息、按矿与类型统计、按周期统计 5 个接口。
// 普通查询的 Data 为 { total, pageCount, rows, columns, ... }；按矿与类型统计为两张此类表的数组。
// GetHighRiskWorkInfo 的 Statusflag/StatusName/LUTIme 大小写与 Query 不同，不能混用。
// 明细保留业务字段，全量交给快照通道；不套用一般隐患的列名、状态或专用视图。
// ============================================================================
import { groupCount, pick, toIdName } from '../../../../domain/primitives.mjs';

export default {
  domain: 'hazard',
  methods: [
    {
      action: 'list-high-risk-work',
      desc: '按煤矿、日期、状态、风险类型和关键词查询高风险作业明细。beginDate/endDate 筛选查询期间存在的作业，不是按新增时间统计；不传日期则不限制日期，statusFlag 省略查询全部状态。keyword 模糊匹配名称、作业描述、地点及风险描述。total 保留上游命中总数，stats 按本次返回的全部明细统计 byType/byStatus/byUnit；truncated=true 时明细不完整，stats 仅代表已返回部分。rows 保存完整业务文本，模型侧仅提供预览。',
      url: '/Base/SafeM_HighRiskWork/Query',
      params: {
        realUnitId: '组织机构 ID（Int32），指定时查询下属煤矿；省略使用当前登录用户的范围',
        unitTypeFlag: '单位类型（Int32）：1煤矿 / 2煤矿上级公司 / 20非煤矿山 / 30尾矿库 / 40煤化工企业；省略不过滤',
        unitIds: '煤矿 ID 集，多个以英文逗号分隔；只知道名称时先用 resolve_unit_id 获取真实 ID，省略按组织机构范围查询',
        beginDate: '查询开始日期，如 2026-11-01；可省略，按上游原值传递',
        endDate: '查询结束日期，如 2026-11-05；可省略，上游未说明结束边界是否包含，当日边界不作自动补齐',
        statusFlag: '作业状态（Int32）：1进行中 / 2已完成 / 3已暂停；省略查询所有状态',
        typeIds: '高风险作业类型 ID，多个以英文逗号分隔；从 list-high-risk-work-type 获取，不得使用隐患专业 ID；省略不过滤',
        keyword: '名称、作业描述、地点、风险描述的模糊关键词（上游 filterTxt）；省略不过滤',
      },
      caveats: [
        '高风险作业与安全隐患是不同业务记录；状态 1/2/3 是进行中/已完成/已暂停，不能套用隐患整改状态，也不能把全部状态的总数当作当前进行中数量。',
        '日期按期间存续口径筛选，beginDate/endDate 原值透传，结束边界是否包含尚未明确；不能将命中数量当作期间新增或完成数量。',
        'total 是上游本次条件命中的总数；truncated=true 表示上游分页未返回全部明细，stats 仅覆盖已返回部分，须收窄范围或改用对应统计接口。',
      ],
      mapParams: (p) => ({
        realUnitId: p.realUnitId ?? undefined,
        unitTypeFlag: p.unitTypeFlag ?? undefined,
        unitIds: p.unitIds || '',
        beginDate: p.beginDate || undefined,
        endDate: p.endDate || undefined,
        statusFlag: p.statusFlag ?? undefined,
        typeIds: p.typeIds || '',
        filterTxt: p.keyword || '',
      }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const KEEP = ['Id', 'UnitId', 'UnitName', 'UnitTypeFlag', 'BeginDate', 'EndDate', 'TypeId', 'TypeName', 'DesTxt', 'Location', 'RiskDes', 'TodayDes', 'ProblemDes', 'FBTime', 'SuperviseDes', 'StatusFlag', 'StatusFlagTxt'];
        return {
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            byType: groupCount(raw, 'TypeName'),
            byStatus: groupCount(raw, 'StatusFlagTxt'),
            byUnit: groupCount(raw, 'UnitName'),
          },
          rows: raw.map((r) => pick(r, KEEP)),
        };
      },
    },

    // ── QueryType · 高风险作业类型字典 ───────────────────────────────
    {
      action: 'list-high-risk-work-type',
      desc: '高风险作业类型字典（字典 4706），供明细的 typeIds 与基本信息、统计的 typeId 使用。unitId 省略查通用定义，指定则查该煤矿定义；keyword 在加工层按名称本地匹配。dict 按 ID 升序输出“id=名称”的完整候选清单，total 是类型数，不是作业数量；truncated=true 时须收窄关键词。',
      url: '/Base/SafeM_HighRiskWork/QueryType',
      params: {
        unitId: '单个煤矿 ID（Int32）；省略查询通用定义，指定查询该煤矿定义',
        keyword: '类型名称关键词，加工层本地匹配；省略不过滤',
      },
      caveats: ['高风险作业类型与隐患专业、风险点类型是不同字典，不能混用 ID；total=0 时不得臆造类型 ID。'],
      mapParams: (p) => ({ unitId: p.unitId ?? undefined }),
      transform: (data, params = {}) => {
        const r = toIdName(data, { keyword: params.keyword || '', cap: 30 });
        const rows = r.rows.slice().sort((a, b) => Number(a.id) - Number(b.id));
        return { total: r.total, truncated: r.truncated, ...(r.ambiguous ? { ambiguous: true, hint: r.hint } : {}), dict: rows.map((x) => `${x.id}=${x.name}`).join(', ') };
      },
    },

    // ── GetHighRiskWorkInfo · 指定期间基本信息 ───────────────────────
    {
      action: 'list-high-risk-work-info',
      desc: '查询指定期间存在的高风险作业基本信息，含进度、监督、问题和状态。日期必填，endDate 为纯日期时含当天并转为次日零点的右开 eTime。可按单个煤矿、单个类型和作业描述关键词筛选。total 为上游命中数，stats 按全部返回行统计 byTypeId/byStatus/byUnit，truncated=true 时仅覆盖已返回部分。TypeName 实测与类型字典不一致，明细仅保留 TypeId，须用 list-high-risk-work-type 核对类型名。rows 保留完整业务文本。',
      url: '/SafetyManagement/HighRiskWork/GetHighRiskWorkInfo',
      params: {
        unitRelaId: '组织机构 ID（Int32），省略使用当前默认机构；注意不是明细接口的 realUnitId',
        unitId: '单个煤矿 ID（Int32），可先 resolve_unit_id；省略使用上游默认煤矿',
        startDate: '查询开始日期（含），必填，映射为 bTime',
        endDate: '查询结束日期（含当天），必填；纯日期补到次日零点，带时分秒则按原值传为右开边界',
        typeId: '单个高风险作业类型 ID，从 list-high-risk-work-type 获取；省略全部',
        keyword: '作业描述 DesTxt 的模糊关键词（上游 filterTxt）；省略不过滤',
      },
      caveats: [
        '按期间存续筛选，不是按新增日期筛选，不能把 total 当作期间新增量；查询新增和完成数量用 count-high-risk-work-by-duration。',
        'TypeName 实测关联了不同名称，不能直接作为高风险作业类型；使用 TypeId 与类型字典核对。状态列为 Statusflag/StatusName，区别于明细接口的 StatusFlag/StatusFlagTxt。',
        '本接口仅支持单个煤矿和单个类型，关键词只匹配作业描述；需要多矿、多类型或地点、风险描述关键词时用 list-high-risk-work。',
      ],
      mapParams: (p) => {
        let eTime = p.endDate;
        if (/^\d{4}-\d{2}-\d{2}$/.test(eTime)) {
          const d = new Date(`${eTime}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          unitRelaId: p.unitRelaId ?? undefined,
          unitId: p.unitId ?? undefined,
          bTime: p.startDate,
          eTime,
          typeId: p.typeId ?? undefined,
          filterTxt: p.keyword || '',
        };
      },
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const KEEP = ['Id', 'UnitId', 'UnitName', 'BeginDate', 'EndDate', 'TypeId', 'DesTxt', 'LUTIme', 'Location', 'RiskDes', 'TodayDes', 'ProgressDes', 'SuperviseDes', 'ProblemDes', 'Statusflag', 'StatusName'];
        return {
          reportCode: 'SafetyManagement_HighRiskWork_GetHighRiskWorkInfo',
          title: '高风险作业基本信息',
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            byTypeId: groupCount(raw, 'TypeId'),
            byStatus: groupCount(raw, 'StatusName'),
            byUnit: groupCount(raw, 'UnitName'),
          },
          rows: raw.map((r) => pick(r, KEEP)),
        };
      },
    },

    // ── StaNumByUnitAndType · 按矿与类型统计（两张表） ───────────────
    {
      action: 'count-high-risk-work-by-unit-type',
      desc: '按煤矿与高风险作业类型统计指定期间的作业数量。日期必填，endDate 纯日期含当天并转为次日零点的右开 eTime。上游两张表分别为统计行和类型定义，rows 保留统计行，typeDict 给出类型候选。total/returned 是分组行数，stats.totalWork 才是作业数量合计，byType/byUnit 按 TotalNum 加总，不能按行数计数。truncated=true 时 stats 只覆盖返回的分组；typesTruncated 单独标记类型定义是否完整。',
      url: '/Base/SafeM_HighRiskWork/StaNumByUnitAndType',
      params: {
        unitRelaId: '组织机构 ID（Int32），指定查询下属煤矿，省略使用当前登录用户范围',
        unitIds: '煤矿 ID 集，多个逗号分隔；可先 resolve_unit_id，省略按组织机构范围查询',
        startDate: '查询开始日期（含），必填，映射为 bTime',
        endDate: '查询结束日期（含当天），必填；纯日期补到次日零点，带时分秒则按原值传为右开边界',
        typeId: '单个高风险作业类型 ID（字典 4706），从 list-high-risk-work-type 获取；省略全部',
      },
      caveats: [
        '统计行数不等于作业数量，每行 TotalNum 才是该矿该类型的数量；类型定义表只提供候选，不是另一组统计行。',
        '本动作没有状态或关键词参数；需相应筛选时使用 list-high-risk-work，不能把本动作结果当作仅进行中的数量。',
      ],
      mapParams: (p) => {
        let eTime = p.endDate;
        if (/^\d{4}-\d{2}-\d{2}$/.test(eTime)) {
          const d = new Date(`${eTime}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return { unitRelaId: p.unitRelaId ?? undefined, unitIds: p.unitIds || '', bTime: p.startDate, eTime, typeId: p.typeId ?? undefined };
      },
      transform: (data) => {
        const table = Array.isArray(data) ? data[0] : data?.Table0 ?? data?.table0;
        const typeTable = Array.isArray(data) ? data[1] : data?.Table1 ?? data?.table1;
        const raw = Array.isArray(table) ? table : Array.isArray(table?.rows) ? table.rows : [];
        const typeRows = Array.isArray(typeTable) ? typeTable : Array.isArray(typeTable?.rows) ? typeTable.rows : [];
        const types = toIdName(typeRows, { cap: 30 });
        const stats = { totalWork: 0, byType: {}, byUnit: {} };
        for (const r of raw) {
          const num = Number(r?.TotalNum ?? 0);
          const type = r?.TypeName ?? '(空)';
          const unit = r?.SName ?? '(空)';
          stats.totalWork += num;
          stats.byType[type] = (stats.byType[type] || 0) + num;
          stats.byUnit[unit] = (stats.byUnit[unit] || 0) + num;
        }
        return {
          total: table?.total ?? raw.length,
          returned: raw.length,
          truncated: table?.total > raw.length || table?.pageCount > 1,
          stats,
          typeTotal: types.total,
          typesTruncated: types.truncated || typeTable?.total > typeRows.length || typeTable?.pageCount > 1,
          typeDict: types.rows.slice().sort((a, b) => Number(a.id) - Number(b.id)).map((x) => `${x.id}=${x.name}`).join(', '),
          rows: raw.map((r) => pick(r, ['UnitId', 'SName', 'TypeId', 'TypeName', 'TotalNum'])),
        };
      },
    },

    // ── StaNumByTimeSpan · 按周期统计总数、新增和完成数量 ────────────
    {
      action: 'count-high-risk-work-by-duration',
      desc: '按天、周、旬、月、季、半年或年查询高风险作业总数、新增与完成数量。日期必填，cycleFlag 默认 4（月），上游按周期归整起止时间；日期原值传递，以返回 BTime/ETime 和 DateDes 为准。每周期一行，TotalNum 为该周期作业总数，NewNum/CompleteNum 为新增/完成数，total/returned 仅为周期行数。rows 保留全部返回周期，truncated=true 表示上游未返回完整周期数据。',
      url: '/Base/SafeM_HighRiskWork/StaNumByTimeSpan',
      params: {
        unitRelaId: '组织机构 ID（Int32）；默认传 0，兼容上游省略此值时的空引用错误；限定组织时传真实 ID',
        unitIds: '煤矿 ID 集，多个逗号分隔；可先 resolve_unit_id，省略按组织机构范围查询',
        startDate: '开始时间（含），必填；上游按统计周期归整，映射为 bTime',
        endDate: '结束时间，必填；上游声明含边界并按周期归整，原值传给 eTime，不额外补日，以返回周期边界为准',
        cycleFlag: '统计周期：1天 / 2周 / 3旬 / 4月（默认）/ 5季 / 6半年 / 7年',
        typeId: '单个高风险作业类型 ID（字典 4706），从 list-high-risk-work-type 获取；省略全部',
      },
      caveats: [
        '本接口周期枚举为 1～7，月份为 4，不能使用重大隐患周期接口的 3～9 枚举。',
        '同一作业可跨多个周期存在，不能把各周期 TotalNum 相加作为去重作业总量；也不能把周期行数当作业数。',
        '上游按周期归整时间，实际覆盖范围以 BTime/ETime 为准；不支持状态或关键词筛选。',
      ],
      mapParams: (p) => ({
        unitRelaId: p.unitRelaId ?? 0,
        unitIds: p.unitIds || '',
        cycleFlag: Number(p.cycleFlag ?? 4),
        bTime: p.startDate,
        eTime: p.endDate,
        typeId: p.typeId ?? undefined,
      }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        return {
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          rows: raw.map((r) => pick(r, ['BTime', 'ETime', 'DateDes', 'TotalNum', 'NewNum', 'CompleteNum'])),
        };
      },
    },
  ],
};
