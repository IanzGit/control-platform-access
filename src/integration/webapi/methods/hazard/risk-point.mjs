// ============================================================================
// 二次处理方法库 · 隐患域（hazard）· 风险分级管控
// ----------------------------------------------------------------------------
// 对应“风险点相关接口”的 5 条只读查询。字段与筛选值已按真实回包核实：
// 列表/详情/统计/趋势的 Data 为 { total, pageCount, rows, columns, ... }。
// 列表按 EvaluateDate 筛日期；Status=-1 为全部，统计的 statusIds=-1 则是删除。
// 明细完整保留业务文本交给快照通道，不套用隐患整改状态或隐患专用视图。
// ============================================================================
import { groupCount, pick, toIdName } from '../../../../domain/primitives.mjs';

export default {
  domain: 'hazard',
  methods: [
    /* 1. 风险类型查询 */
    {
      action: 'list-risk-type',
      desc: '查询风险类型字典，返回命中的风险类型数量及类型 ID、名称，供风险点类型查询、风险点明细查询类型筛选、风险点数量统计的类型筛选使用。',
      url: '/Base/SafeM_RiskType/Query',
      params: {
        ids: '风险类型 ID，可选；多个以英文逗号分隔，省略查询全部类型定义',
        keyword: '风险类型名称关键词，可选；加工层本地按名称包含匹配，也支持完整 ID 匹配，省略不过滤',
      },
      returns: {
        total: '本次查询命中的风险类型数量',
        dict: '风险类型清单，格式为“ID=名称, ...”；无匹配时为空字符串',
      },
      caveats: [
        '风险类型与隐患专业是不同字典，不能用 list-type 返回的隐患专业 ID 代替。',
        'total=0 表示当前条件未匹配到风险类型，不得臆造 ID。',
      ],
      mapParams: (p) => ({ ids: p.ids || '' }),
      transform: (data, params = {}) => {
        const r = toIdName(data, { keyword: params.keyword || '', cap: Infinity });
        const rows = r.rows.slice().sort((a, b) => Number(a.id) - Number(b.id));
        return {
          total: r.total,
          dict: rows.map((x) => `${x.id}=${x.name}`).join(', '),
        };
      },
    },

    /* 2. 风险点明细 */
    {
      action: 'list-risk-point',
      desc: '按评估日期、类型、风险等级和状态查询风险点明细，适用于风险点台账查询和分布分析。',
      url: '/SafetyManagement/RiskPoint/GetRiskPointList',
      params: {
        startDate: '评估开始日期（EvaluateDate），必填，如 2024-01-01；映射为 beginDate，原值传递',
        endDate: '评估结束日期（EvaluateDate），必填；原值传递，不自动补到次日，上游未声明时分秒边界',
        typeId: '风险类型 ID（Int32），可选，仅支持单值；从 list-risk-type 获取，省略传 -1 查询全部类型',
        riskLevelId: '风险等级，可选，仅支持单值：10轻微风险 / 20一般风险 / 30较大风险 / 40重大风险；省略传 -1 查询全部等级',
        status: '风险点状态，可选：0正常（默认）/ 1解除 / -1全部；映射为上游 Status',
      },
      returns: {
        reportCode: '报表模板代码 SafeM_RiskPointInfo_Report',
        title: '风险点明细报表标题',
        total: '当前条件命中的风险点记录数；取上游 total，未提供时为本次上游返回行数',
        returned: '当前 rows 的风险点记录数；模型侧为预览行数',
        truncated: '上游结果是否不完整；命中数量大于返回行数或存在多页时为 true，模型预览裁剪不改变此标记',
        stats: '基于上游本次返回的全部记录分组计数：byType 按类型名称、byLevel 按等级名称、byStatus 按状态代码，格式均为 {分组值: 风险点记录数}，null 或缺失值的分组键为“(空)”；无记录时各分组为 {}，truncated=true 时仅代表已返回部分',
        rows: '风险点记录数组，含 Id、Name、地点、类型、等级、完整风险描述、管控措施、责任及解除信息；EvaluateDate 为评估日期，StartDate/EndDate 为风险起止日期，业务字段可为 null；无记录时为 []，工具回包可能仅含预览，完整数据可通过 dataRef 读取',
      },
      caveats: [
        '风险状态与隐患整改状态属于不同业务，不能混用。',
        '本接口不支持煤矿 ID、地址或关键词筛选，只能在上游当前用户范围内按声明条件查询；不能把 total 当作指定煤矿或地点的数量。',
        '按评估日期命中不代表该期间存续；count-risk-point 按风险开始时间筛选，同日期条件下两者的数量不可直接比较。',
        '多组分布用 ```echarts 柱图（bar，JSON 含 series），数值取完整 stats。',
      ],
      mapParams: (p) => ({
        beginDate: p.startDate,
        endDate: p.endDate,
        typeId: p.typeId ?? -1,
        RiskLevelId: p.riskLevelId ?? -1,
        Status: p.status ?? 0,
      }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const KEEP = ['Id', 'UnitId', 'Name', 'Code', 'AddrId', 'AddressText', 'DescribeText', 'TypeId', 'TypeName', 'RiskSourceType', 'RiskSourceName', 'RiskLevelId', 'RiskLevelName', 'RiskValue', 'HazardSerious', 'ControlText', 'StartDate', 'EndDate', 'EvaluateDate', 'ResponsibleLeader', 'ChargeDepart', 'ChargePeople', 'MaintainDeparts', 'MaintainPeople', 'Status', 'RelieveDate', 'RelieveReason', 'LUTime'];
        return {
          reportCode: 'SafeM_RiskPointInfo_Report',
          title: '风险点明细',
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            byType: groupCount(raw, 'TypeName'),
            byLevel: groupCount(raw, 'RiskLevelName'),
            byStatus: groupCount(raw, 'Status'),
          },
          rows: raw.map((r) => pick(r, KEEP)),
        };
      },
    },

    /* 3. 风险点详情 */
    {
      action: 'detail-risk-point',
      desc: '按风险点 ID 查询详情，提供风险描述、评估参数、管控措施、责任及解除信息。',
      url: '/SafetyManagement/RiskPoint/GetRiskPointById',
      params: { id: '风险点 ID（Int32），必填；取自 list-risk-point 返回记录的 Id，不是行号' },
      returns: {
        detail: '风险点完整业务字段对象，保留上游字段名和完整文本，排除 Sys_RowIndex_Number；业务字段可为 null，上游未返回记录时为 null',
      },
      caveats: ['风险点与隐患是不同业务记录和 ID 序列，不能用一般隐患或重大隐患的 ID 查询风险点。'],
      mapParams: (p) => ({ id: p.id }),
      transform: (data) => {
        const row = Array.isArray(data) ? data[0] : Array.isArray(data?.rows) ? data.rows[0] : data;
        if (!row || typeof row !== 'object') return { detail: null };
        return { detail: Object.fromEntries(Object.entries(row).filter(([k]) => k !== 'Sys_RowIndex_Number')) };
      },
    },

    /* 4. 风险点数量汇总 */
    {
      action: 'count-risk-point',
      desc: '按时间、组织、煤矿、类型、风险等级和状态统计风险点总量，适用于风险点数量查询。',
      url: '/Base/SafeM_RiskPointInfo/StaRiskPointNumber',
      params: {
        startDate: '风险开始时间的查询开始时间（含），可选；映射为 bTime，省略不限制起始时间',
        endDate: '风险开始时间的查询结束日期或时间，可选；YYYY-MM-DD 日期包含当天并补到次日零点，带时分秒则原值传递；映射为右开边界 eTime，省略不限制结束时间',
        relaUnitId: '组织机构 ID（Int32），可选；省略使用当前用户范围',
        unitIds: '煤矿 ID，可选；多个以英文逗号分隔，省略不按煤矿筛选；只知道名称时先 resolve_unit_id',
        levelIds: '风险等级，可选；多个以英文逗号分隔：10轻微风险 / 20一般风险 / 30较大风险 / 40重大风险；省略查询全部等级',
        statusIds: '风险点状态，可选；多个以英文逗号分隔：-1删除 / 0正常 / 1解除；省略查询全部状态',
        typeIds: '风险类型 ID，可选；多个以英文逗号分隔，从 list-risk-type 获取；省略查询全部类型',
      },
      returns: {
        stats: '风险点数量汇总对象，计数取自汇总字段而非表行数；Num 为当前筛选条件命中的风险点总数，Level10Num/Level20Num/Level30Num/Level40Num 分别为轻微/一般/较大/重大风险点数量，DeleteNum/NormalNum/RelieveNum 分别为删除/正常/解除风险点数量，单位为条；无匹配时 Num 为 0，其他计数可能为 null，无汇总记录时为 null',
      },
      caveats: [
        '本动作按风险开始时间筛日期，list-risk-point 按评估日期筛选，同日期条件下两者的数量不可直接比较。',
        '等级、状态对比分别用 ```echarts 柱图（bar，JSON 含 series），仅取 stats 完整分项，null 不作 0。',
      ],
      mapParams: (p) => {
        let eTime = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eTime)) {
          const d = new Date(`${eTime}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bTime: p.startDate || undefined,
          eTime: eTime || undefined,
          relaUnitId: p.relaUnitId ?? undefined,
          unitIds: p.unitIds || '',
          levelIds: p.levelIds || '',
          statusIds: p.statusIds ?? '',
          typeIds: p.typeIds || '',
        };
      },
      transform: (data) => {
        const row = Array.isArray(data) ? data[0] : Array.isArray(data?.rows) ? data.rows[0] : data;
        if (!row || typeof row !== 'object') return { stats: null };
        return { stats: pick(row, ['Num', 'Level10Num', 'Level20Num', 'Level30Num', 'Level40Num', 'DeleteNum', 'NormalNum', 'RelieveNum']) };
      },
    },

    /* 5. 风险点月度数量趋势 */
    {
      action: 'count-risk-point-by-month',
      desc: '按煤矿、区域和时间范围查询风险点的月度数量，适用于月度趋势和数量对比。',
      url: '/Synth/V1/SafeMonthSta',
      params: {
        unitId: '煤矿 ID（Int32），可选，仅支持单值；可先 resolve_unit_id，省略使用上游默认煤矿',
        startDate: '统计开始时间，可选；映射为 bTime，原值传递，省略默认当年年初',
        endDate: '统计结束时间，可选；映射为 eTime，原值传递，不自动补到次日，上游未声明结束时间边界；省略默认当年年末',
        addrId: '区域 ID（Int32），可选，仅支持单值；可先 resolve_address_id，省略查询全部区域',
      },
      returns: {
        total: '当前条件命中的月份行数；取上游 total，未提供时为本次上游返回行数',
        returned: '当前 rows 的月份行数；模型侧为预览行数',
        truncated: '上游结果是否不完整；命中数量大于返回行数或存在多页时为 true，模型预览裁剪不改变此标记',
        rows: '月度数量记录数组，StaDate 为月份（YYYY-MM），HazardGeneralCount 为一般隐患数量，RiskPointCount 为风险点数量，数量单位为条；无记录时为 []，工具回包可能仅含预览，完整数据可通过 dataRef 读取',
      },
      caveats: [
        '上游未说明月度数量是新增量还是存续量，只能按月度数量表述，不推断为新增、解除或当前存续。',
        '跨月趋势用 ```echarts 折线图（line，JSON 含 series），按 StaDate 展示所问指标，仅用完整序列，不补缺失值。',
      ],
      mapParams: (p) => ({
        unitId: p.unitId ?? undefined,
        bTime: p.startDate || undefined,
        eTime: p.endDate || undefined,
        addrId: p.addrId ?? undefined,
      }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        return {
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          rows: raw.map((r) => pick(r, ['StaDate', 'HazardGeneralCount', 'RiskPointCount'])),
        };
      },
    },
  ],
};
