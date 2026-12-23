// ============================================================================
// 二次处理方法库 · 主数据 ID 字典（id）· 字典接口子系统
// ----------------------------------------------------------------------------
// 全系统大量接口的必填参数是各种内部 ID（unitId / staffId / departId / addrId /
// pointId / mValueTypeIds / subSysIds），而用户只会说中文名。名称换不到 ID，整条长尾
// 链路就卡死在 missing_required_params——所以"名称→ID 解析"是本 Demo 唯一值得占热层的能力。
//
// 本域把这些下拉/树形字典接口归一成 {id, name, note}，一份 transform 两处生效：
//   · 十个独立热层工具 resolve_*_id（registry 按 (id, kind) 派发，id 域不另暴露入口）；
//   · 冷层 call_api（catalog 按 url 索引自动套用）。
//
// 实测要点（直连上游验证过，别再凭字段名猜）：
//   · 两套字段方言：EasyUI 下拉 = {value, text}；业务查询/树 = {Id, Name, Children}；
//   · 各接口的过滤参数语义与默认范围不同，不能假设一致；
//     transform 统一做本地候选匹配与限行，避免把大量原始记录直接返回给模型；
//   · 下拉里混有 {value:-1, text:"全部"} 之类伪选项，必须剔除，否则模型会拿 -1 当 ID 用；
//   · mapParams 的键名必须逐字对齐 allWebapi.json 声明的参数名，未声明的会被白名单静默丢弃。
// ============================================================================
import { z } from 'zod';
import { toIdName } from '../../../../domain/primitives.mjs';

// 一条 kind = 一个字典接口。extra 为该 kind 额外的可选收窄参数。
const KINDS = [
  {
    kind: 'unit', label: '煤矿（单位）',
    url: '/MasterData/UnitInfo/Combobox_UnitInfo',
    mapParams: ({ keyword }) => ({ prompt: keyword || '' }),
    idKeys: ['value'], nameKeys: ['text'],
    downstream: 'unitId / unitIds',
  },
  {
    kind: 'staff', label: '人员（员工）',
    url: '/MasterData/StaffInfo/Combobox_GetStaffBaseInfo',
    mapParams: ({ keyword }) => ({ prompt: keyword || '' }),
    idKeys: ['value'], nameKeys: ['text'],
    downstream: 'staffIds / staffId',
  },
  {
    kind: 'depart', label: '部门（组织机构）',
    url: '/Base/Staff_DepartList/QueryComboData',
    mapParams: ({ keyword, unitId }) => ({ unitIds: unitId ?? '', ids: '', firstItem: '' }),
    idKeys: ['value'], nameKeys: ['text'],
    extra: { unitId: '可选，限定煤矿 Id，可先用 resolve_unit_id 查到' },
    downstream: 'departIds',
  },
  {
    kind: 'address', label: '地址（地点/巷道等场所）',
    url: '/Base/Mine_Address/QueryList',
    // 按名称查询地址列表；其余必填字符串传空值，可选项保留上游默认行为。
    mapParams: ({ keyword }) => ({ categorys: '', filterTxt: keyword || '', typeIds: '', addrId: '' }),
    noteKeys: ['CategoryName'],
    extra: {},
    downstream: 'addrId / addrIds / addrTypeIds',
  },
  {
    kind: 'point', label: '监测点（测点）',
    url: '/Base/Dev_PointInfo/QueryBaseInfo',
    mapParams: ({ keyword, unitId, subSysId, valueTypeId }) => ({
      unitId: unitId ?? 0, subSysIds: subSysId ? String(subSysId) : '', mValueTypeIds: valueTypeId ? String(valueTypeId) : '', filterTxt: keyword || '',
    }),
    idKeys: ['PointId'],
    noteKeys: ['ValueTypeName', 'AddrName'],
    extra: { unitId: '可选，限定煤矿 Id；省略时传 0，由 QueryBaseInfo 使用默认范围，无需先查煤矿', subSysId: '可选，限定业务系统 Id，来自 resolve_subsystem_id', valueTypeId: '可选，限定监测点类型 Id，来自 resolve_value_type_id' },
    downstream: 'pointIds',
  },
  {
    kind: 'mValueType', label: '监测点类型',
    url: '/Base/Base_MValueType/Query',
    // 查询平行结构的监测量类型；必填字符串传空值表示不限定，可选项沿用上游默认值。
    mapParams: ({ keyword }) => ({ pIds: '', ids: '', filterTxt: keyword || '' }),
    noteKeys: ['TypeFlagName'],
    downstream: 'mValueTypeIds / valueTypeIds',
  },
  {
    kind: 'subsystem', label: '业务系统（子系统）',
    url: '/Base/Base_SubSystemInfo/Query',
    mapParams: ({ keyword }) => ({ filterTxt: keyword || '' }),
    noteKeys: ['FullName'],
    downstream: 'subSysIds / subSysId',
  },
  {
    kind: 'devClass', label: '设备部件数据模型（对象模型）',
    toolName: 'resolve_dev_class_id', example: '液泵对象',
    url: '/MasterData/MDevClass/GetMDevClassInfo',
    // 平行结构设备/部件模型；三个 Int32 收窄项不指定即全部，filterTxt 必填无默认，空串＝不过滤。
    mapParams: ({ keyword }) => ({ filterTxt: keyword || '' }),
    noteKeys: ['GroupName'],
    extra: {},
    // 实测要点（2026-11-07 直连 UPSTREAM_BASE）：不传条件 total=154 行，15 列（Id/Name/GroupId/
    // GroupName/IsVir/IsComponent/PropCount/...）；filterTxt 按模型名称模糊生效（"泵"→7 条）；
    // 下游要的是 devClassId / devClassIds（对象模型 ID，逗号多值）。
    downstream: 'devClassId / devClassIds',
  },
  {
    kind: 'devClassProp', label: '设备部件数据模型属性',
    toolName: 'resolve_dev_class_prop_id', example: '额定功率',
    // 与 devClass 同控制器但另一个 url（同 url 多动作时冷层只认第一条声明，必须分开）。
    url: '/MasterData/MDevClass/GetMDevClassPropInfo',
    mapParams: ({ keyword, devClassId }) => ({
      filterTxt: keyword || '', ...(devClassId ? { modelId: devClassId } : {}),
    }),
    idKeys: ['PropId'], nameKeys: ['PropName'], noteKeys: ['ObjectName', 'EngName'],
    // PropId 不全局唯一：同一 PropId 在不同模型下可对应不同属性名（实测 filterTxt=功率 的 43 行里，
    // PropId=5 同时是“额定功率”和“功率”），只按 id 去重会先折叠到 28 条、把同号码的另一个名字弄丢；
    // 改成 PropId+PropName 复合键去重（得 32 条）才能保证关键词都能命中。
    dedupeKeys: ['PropId', 'PropName'],
    extra: { devClassId: '可选，限定设备部件模型 Id，可先用 resolve_dev_class_id 查到（上游参数名 modelId）' },
    // 实测要点：不传条件 total=2253 行、50 列宽表；filterTxt 同时命中属性名与英文名（PropName/EngName），
    // 单模型属性上限实测 26 条（modelId=177 液泵对象）；2253 行远超 30 条行上限，所以关键词必须发上游，
    // 只靠本地裁样会大面积漏词。
    downstream: 'propId / propIds / cPropIds',
  },
  {
    kind: 'exceptReason', label: '监测异常原因类别',
    toolName: 'resolve_except_reason_id',
    url: '/Base/Base_MExceptReason/Query',
    // subSysIds 标必填且无默认值（缺它即 missing_required_params），空串是合法的"不限定"；
    // isOPlan 实测传任何值（true/false/0/1）上游都回「执行SQL语句出错」，故一律不发。
    mapParams: ({ keyword, subSysId }) => ({
      subSysIds: subSysId ? String(subSysId) : '',
    }),
    extra: { subSysId: '可选，限定业务系统 Id，来自 resolve_subsystem_id' },
    // 实测要点（2026-11-07 直连 UPSTREAM_BASE）：本部署该字典表为空——subSysIds 传空/0/-1/1001/1002/
    // 1003/99/2001 与 "1001,1002" 全部 total=0、rows=[]（连 columns 都没有，字段名未实测出过，
    // 故不写 idKeys/noteKeys，留待有数据后按回包确认）；不要据此回答"没有异常原因"。
    downstream: '异常原因类别 Id（本部署字典为空，暂未见下游入参）',
  },
];

const toSpec = (k) => {
  const params = { keyword: `${k.label}名称关键词，如"${k.example || (k.kind === 'point' ? '甲烷' : k.kind === 'staff' ? '张三' : '名称片段')}"；省略则返回前 30 条`, ...(k.extra || {}) };
  return {
    action: k.kind,
    // 工具名优先取显式声明：kind 里的驼峰直接拼会得出 resolve_devClass_id，与既有全小写蛇形名不一致。
    // mValueType 的映射是历史约定（对外工具叫 value_type），没有显式声明的老 kind 仍按 kind 拼。
    toolName: k.toolName || `resolve_${k.kind === 'mValueType' ? 'value_type' : k.kind}_id`,
    title: `${k.label}名称转ID`,
    // 每类只声明自己的参数；当前关键词及额外 ID 过滤项均可省略。
    input: Object.fromEntries(Object.entries(params).map(([name, desc]) => [
      name, (name === 'keyword' ? z.string() : z.union([z.string(), z.number()])).optional().describe(desc),
    ])),
    desc: `名称→ID：查【${k.label}】的内部 Id，供其它接口的 ${k.downstream} 参数使用。keyword 本地模糊匹配。返回 rows:[{id,name,note}]、最多 30 条；total 为命中数，truncated:true 须收窄条件；total=0 不得臆造 Id；ambiguous:true 须结合名称和 note 消歧。`,
    url: k.url,
    params,
    mapParams: k.mapParams,
    transform: (data, { keyword } = {}) => toIdName(data, {
      keyword, cap: 30,
      ...(k.idKeys ? { idKeys: k.idKeys } : {}),
      ...(k.nameKeys ? { nameKeys: k.nameKeys } : {}),
      ...(k.noteKeys ? { noteKeys: k.noteKeys } : {}),
      ...(k.dedupeKeys ? { dedupeKeys: k.dedupeKeys } : {}),
    }),
    returns: { total: '命中条数', truncated: '是否超 30 条', ambiguous: '命中多条时为 true', rows: '[{id, name, note}]' },
  };
};

export default {
  domain: '_resolve',
  methods: KINDS.map(toSpec),
};
