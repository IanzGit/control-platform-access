// ============================================================================
// 二次处理方法库 · 煤矿主数据（mine）· UnitInfo 子系统
// ----------------------------------------------------------------------------
// 这里放"原始 WebAPI 返回 → 加工成模型可用的紧凑结果"的处理逻辑（core 层，与具体 Agent 无关）。
// 取数走注入的 fetchData（catalog 管线，只读闸门 + 参数白名单过滤），故 mapParams 必须把用户参数
// 翻译成 allWebapi.json 里声明的上游参数名，并给必填项兜底（否则会被丢弃或触发 missing_required_params）。
// 通用处理来自 @local/mine-core/primitives。方法按 domain 归组，由 registry 绑进调用方（data-query）的同名域插槽。
// ============================================================================
import { rowsOf, project, pick, groupCount } from '../../../../domain/primitives.mjs';

// 主数据热层字段投影白名单（实测存在，未验证列一律不暴露）
const LIST_KEEP = ['Name', 'MineTypeName', 'MineSizeName', 'ProductionStatus', 'Address', 'CheckCapacity'];
const LIST_CAP = 50;
const DETAIL_KEEP = [
  'Name', 'MineTypeName', 'MineSizeName', 'ProductionStatus', 'Address',
  'CheckCapacity', 'DesignedCapacity', 'LegalManName', 'MineManager', 'TotalStaff',
  'GasLevelName', 'HasGasExplosion', 'HasWaterDisaster', 'HasSelfIgnite', 'MainDiseaseName',
  'VentilationModeName', 'MiningDepth', 'SupervisionOrg', 'SafetyEvaluationRating', 'StandardLevelName',
  'PermitDepth', 'StartupDate', 'DisasterDes',
];

export default {
  domain: 'mine',
  methods: [
    {
      action: 'list',
      desc: '矿井信息列表（名称/类型/规模/生产状态/地址/核定能力，6 列投影）。keyword 模糊匹配矿井名，省略返回全部。一次返回全部（total 为总条数），truncated:true 须收窄。',
      url: '/MasterData/UnitInfo/GetUnitInfo',
      params: { keyword: '矿井名称关键词，如"露天""采区"；省略返回全部' },
      // 上游声明的模糊查询字段是 filterTxt（必填），把 keyword 映射过去、空串兜底
      mapParams: ({ keyword }) => ({ filterTxt: keyword || '' }),
      transform: (data) => project(rowsOf(data), LIST_KEEP, LIST_CAP),
    },
    {
      action: 'detail',
      desc: '单个矿井详情（类型/规模/生产能力/负责人/瓦斯等级/灾害/开采深度等约 23 个关键字段，已从 165 列裁剪）。unitId 来自 list。',
      url: '/MasterData/UnitInfo/GetOneUnitDetailInfo',
      params: { unitId: '矿井 Id，来自 list' },
      mapParams: ({ unitId }) => ({ inputUnitId: unitId }),
      transform: (data) => {
        const row = rowsOf(data)[0];
        return row ? { found: true, detail: pick(row, DETAIL_KEEP) } : { found: false, note: '该 Id 无详情' };
      },
    },
    {
      action: 'stats',
      desc: '煤矿数量统计：total 为总数，byStatus/byType 按生产状态/类型分组计数。问"有多少煤矿/各类多少"优先用它，不返回行数据。',
      url: '/MasterData/UnitInfo/GetUnitInfo',
      params: { keyword: '可选，按矿井名称关键词限定统计范围；省略统计全部' },
      // 沿用 list 的映射：上游声明的模糊查询字段是 filterTxt（必填），空串兜底
      mapParams: ({ keyword }) => ({ filterTxt: keyword || '' }),
      transform: (data) => {
        const rows = rowsOf(data);
        return {
          total: rows.length,
          byStatus: groupCount(rows, 'ProductionStatus'),
          byType: groupCount(rows, 'MineTypeName'),
        };
      },
      returns: { total: '总数', byStatus: '{ 生产状态: 条数 }', byType: '{ 矿井类型: 条数 }' },
    },
  ],
};
