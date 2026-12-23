// ============================================================================
// 二次处理方法库 · 监测点通用能力（跨域共用）
// ----------------------------------------------------------------------------
// /Base/Dev_PointInfo/QueryBaseInfo 是"监测点基本信息"字典，被一通三防 / 地测防治水 /
// 机电设备 / AI视频 / 人员车辆定位 / 灾害预警 / 通讯联络 / 数据质量运维 八个域共用。
// 一份实现绑进 8 个同名插槽：registry 侧按 (domain, action) 派发、transform/mapParams 函数引用共享。
//
// 各域差异走 spec.domainDefaults —— registry.dispatch 在调 mapParams 前按当前 domainId
// 取该表合并进 params，用户显式传入的字段优先覆盖默认。表里填的是【用户侧参数名】（与 params 一致），
// 不是上游声明名（那是 mapParams 的活）。冷层 callApi 不经此合并、按 url 索引直接吃 transform。
//
// subSysTypeFlag 对应数据字典 1101（1 安全监测 / 2 设备监控 / 3 定位 / 4 通讯联络 /
// 5 安全管理 / 6 生产调度 / 99 其他），下表按语义就近归类；实际矿山部署若某域挂在别的子系统
// 编码下，直接改本表即可，热层工具描述、transform 都不用动。
//
// ⚠ 与 id 域的关系：同 url 上还挂着 id/point（resolve_point_id 名称→ID 字典），
//   METHOD_LIBRARY 顺序里 id 在前、point 在后，冷层 callApi 不传 action 时默认命中的是 id 的
//   toIdName 加工；要走本文件的通用加工须显式传 action: 'points' 或 'stats'。热层按域派发不受影响。
//
// 本文件另挂一套「测点定义台账」——/Monitor/MPoint/GetPointInfo + /Monitor/MPoint/GetPointModifyRecord，
// 同样跨 8 个域共用（point-def-list / point-def-detail / point-def-history）。
// 实测（2026-11-06 直连 UPSTREAM_BASE）：
//   · GetPointInfo 与上面的 QueryBaseInfo 是同一张测点表，不传条件都是 total 18716、subSys=1001 都是 1852、
//     subSys=1001&filterTxt=甲烷 都是 51；差别只在列（61 列 vs 30 列：多出 U/D 限值、GIS、设备归属、ModifyIndex、
//     DefTime/DelTime）与参数名（subSysId vs subSysIds、mValueTypeId vs mValueTypeIds，且本接口只吃单值）；
//   · 两表列名有真实差异，不能混用：定义表的 DelTime 是 Int32 标记（空/0 = 未删除），历史表才是 DateTime；
//     历史表多 UWarnRer / DWarnRer / UnitScale / MeasurePrincipleText / IsLogicText，少 GisCoord/X/Y/Z；
//   · **上游硬上限 10000 行**：total 18716、pageCount=2，但 pageIndex/pageSize 传了不生效（始终 pageIndex=1、
//     pageSize=10000），翻不到第 2 页，且返回顺序不按 PointId 排序——不传条件只能拿到 1 万条样本；
//   · filterTxt（点号/位置描述/类型名/位置标记，支持拼码）、subSysId、mValueTypeId、unitId、areaId、devId、
//     propId、bTime/eTime（测点有效期）实测全部生效；pointIds（逗号分隔 Id）是精确定位手段，必传但可传空串；
//   · **filterTxt 的耗时极不均匀**：中文关键词（“甲烷”）0.87s；点号/拉丁串/不存在的串（“018A07”“201P01”）
//     匀速 25.8s —— 超过 webapi 默认 15s 超时，会被 abort 成 upstream_unreachable。
//     而同一接口不带 filterTxt 取全量 1 万行只需 1.32s，所以本文件对“非中文关键词”一律改为
//     【不发 filterTxt、取回全量样本、在 transform 里本地比对】（快 20 倍），并在 notes 里声明覆盖范围受限；
//   · 限值列大多未配置：1 万行里 UAlarm 1353、DAlarm 519、UCut 21、UWarn 4、DCut 0——空 ≠ 无限值；
//     AddrTypeName 只有 4186/10000（58% 空）、AddrId 7065，位置口径与 QueryBaseInfo 一样粗；
//     DelTime 1 万行全空（本部署没有软删除点）；DefTime 有 162 条是 1970-01-01（占位脏值）；
//   · GetPointModifyRecord 在 allWebapi.json 里**没有登记**（靠 server.mjs 的 extraEntries 补进视图），
//     它只认数字 pointId（传空直接报「必须指定参数pointId」），pointId=0 是真实存在的点、不是「查全部」；
//     每行一个版本（52 列），版本间差异主要在 STime/ETIme/DelTime（有效期）与 Name 等属性；
//     上游把 ETime 拼成 ETIme、ComponentId 拼成 ComponenTId，投影时必须照抄；
//   · **ModifyIndex 不是时间序号**：实测 pointId=35323965 的 5 条版本，ModifyIndex=1 那条 STime 是 2024-07-07，
//     比 2~5 条（2023 年）都晚——编号会被重排复用。版本先后一律按 STime 排，不能按 ModifyIndex 排/取最新；
//   · GetPointInfo 的 ModifyIndex 与历史版本数不是一回事（实测某点接口值 2、历史 5 条），
//     「改过几次」以 point-def-history 的版本条数为准。
// ============================================================================
import { rowsOf, project, groupCount } from '../../../../domain/primitives.mjs';
import { completeTable } from '../disaster/safety-situation.mjs';
import { compact } from '../../client.mjs';

// 通用列投影白名单（各域实测都用得上；某域要额外列时先扩这里，不建议拆每域 transform）
const LIST_KEEP = ['PointId', 'Code', 'Name', 'ValueTypeName', 'Unit', 'AddrName', 'SubSysName'];
const LIST_CAP = 50;
const RELA_ROW_CAP = 30;
const CELL_MAX = 120;
const clip = (v) => (typeof v === 'string' && v.length > CELL_MAX ? `${v.slice(0, CELL_MAX)}…` : v);

// 单点关系接口只收单个正整数 Id，避免把逗号串或下拉伪选项发给上游
const oneId = (value, name) => {
  const text = String(value ?? '').trim();
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`${name} 必填且须为单个正整数 Id（先用 points / resolve_point_id / resolve_unit_id 解析）`);
  return Number(text);
};

// Date.parse 会把 2026-02-31 顺延到 3 月；构造后逐项回读，拒绝假日期和越界时刻
const validTimeline = (value) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  if (!m) return false;
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
  const date = new Date(y, mo - 1, d, h, mi, s);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d
    && date.getHours() === h && date.getMinutes() === mi && date.getSeconds() === s;
};

// ---- 测点定义台账：两个 url 与列清单（列名照抄上游实测，61 列 / 52 列里的选中子集）----
const URL_POINT_DEF = '/Monitor/MPoint/GetPointInfo';
const URL_POINT_HISTORY = '/Monitor/MPoint/GetPointModifyRecord';

// 列表投影：只留回答「有哪些点 / 限值多少 / 是不是开关量 / 归属哪台设备」用得上的列。
// 注意 DeviceName 实测几乎全空（点位层级未挂设备名），故留数字 DeviceId 不留 DeviceName。
const DEF_LIST_KEEP = [
  'PointId', 'Code', 'Name', 'SubSysName', 'ValueTypeName', 'Range', 'Unit', 'Precision',
  'IsLogic', 'UAlarm', 'UAlarmRer', 'DAlarm', 'DAlarmRer', 'AddrTypeName', 'ModifyIndex', 'LIOTime',
];

// 详情投影：比列表多出全部限值（含断电/预警/回差）、设备、GIS、位置标记、有效期。
// ⚠ 本表（GetPointInfo）的 DelTime 是 Int32 标记（空/0 = 未删除），不是日期；历史表里才是 DateTime。
const DEF_DETAIL_KEEP = [
  'PointId', 'Code', 'Name', 'SName', 'UnitId', 'UnitName', 'SubSysId', 'SubSysName', 'ModifyIndex',
  'ValueTypeId', 'ValueTypeName', 'ValueTypeFlag', 'MeasurePrincipleText', 'Range', 'Unit', 'Precision', 'IsLogic', 'IsSum',
  'UWarn', 'UAlarm', 'UAlarmRer', 'UCut', 'UCutRer', 'DWarn', 'DAlarm', 'DAlarmRer', 'DCut', 'DCutRer',
  'DeviceId', 'ComponentName', 'GisCoord', 'X', 'Y', 'Z', 'AddrTypeName', 'AddrTagName',
  'DefTime', 'DelTime', 'LUTime',
];

// 版本 diff 追踪的属性列（只取历史表 GetPointModifyRecord 真有的列：它比定义表多
// UWarnRer / DWarnRer / UnitScale / MeasurePrincipleText，没有 GisCoord —— 照抄差异，别两张表混用列名）。
// 时间列（STime/ETime/DelTime）由版本条目单独输出，不参与 diff，免得每次变更都报一串时间。
const DEF_TRACKED = [
  'Name', 'Code', 'ValueTypeName', 'MeasurePrincipleText', 'Range', 'Unit', 'UnitScale', 'Precision',
  'IsLogic', 'IsSum', 'AddrTypeName', 'AddrTagName', 'DeviceId',
  'UWarn', 'UWarnRer', 'UAlarm', 'UAlarmRer', 'UCut', 'UCutRer',
  'DWarn', 'DWarnRer', 'DAlarm', 'DAlarmRer', 'DCut', 'DCutRer',
];
const DEF_LABEL = {
  Name: '名称', Code: '点号', ValueTypeName: '监测值类型', ValueTypeFlag: '值类型分类', MeasurePrincipleText: '测量原理',
  Range: '量程', Unit: '单位', UnitScale: '单位倍率', Precision: '精度',
  IsLogic: '开关量', IsSum: '累计量', AddrTypeName: '位置类型', AddrTagName: '特殊位置标记', DeviceId: '设备Id',
  UWarn: '上上限预警', UWarnRer: '上上限预警回差', UAlarm: '上限报警', UAlarmRer: '上限报警回差',
  UCut: '上限断电', UCutRer: '上限断电回差', DWarn: '下下限预警', DWarnRer: '下下限预警回差',
  DAlarm: '下限报警', DAlarmRer: '下限报警回差', DCut: '下限断电', DCutRer: '下限断电回差',
};

// 单元格归一：字符串 trim 后空串转 null（上游空列多数回的是 '' 而不是 null），
// 数字 0 / 布尔 false 是真实值，一律保留（否则「报警限值=0」「开关量=否」会被吞掉）。
const blankCell = (v) => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') { const s = v.trim(); return s === '' ? null : s; }
  return v;
};

// 历史最新版本的摘要（回答「这个点现在是什么配置」用，不重列 35 列）
const pickDefLatest = (r) => (r ? {
  ModifyIndex: r.ModifyIndex ?? null,
  Name: blankCell(r.Name),
  Code: blankCell(r.Code),
  ValueTypeName: blankCell(r.ValueTypeName),
  Range: blankCell(r.Range),
  Unit: blankCell(r.Unit),
  AddrTypeName: blankCell(r.AddrTypeName),
  STime: blankCell(r.STime),
  ETime: blankCell(r.ETIme ?? r.ETime),
  DelTime: blankCell(r.DelTime),
} : null);

// 上游 filterTxt 只对「含汉字」的关键词快（0.87s）；点号/拉丁串/无匹配串要 25.8s，会撞 15s 请求超时。
// 因此是否把关键词发上游，以这张正则为准：含汉字发上游，否则取全量样本本地比。
const HAS_HAN = /[\u4e00-\u9fa5]/;
// 与上游 filterTxt 口径对齐的本地模糊匹配字段（点编号 / 名称 / 位置描述 / 类型名 / 特殊位置标记）
const DEF_FILTER_FIELDS = ['Code', 'Name', 'AddrTypeName', 'AddrTagName', 'ValueTypeName', 'SName'];
const hitKeyword = (row, kw) => {
  const w = String(kw).replace(/\s+/g, '').toLowerCase();
  return DEF_FILTER_FIELDS.some((k) => String(row?.[k] ?? '').replace(/\s+/g, '').toLowerCase().includes(w));
};

// 数组铭牌：一键挂 8 个业务域；某域不再共用就从数组里摘掉，其他代码不动
const CROSS_DOMAINS = ['gas', 'geology', 'equipment', 'video', 'location', 'disaster', 'comms', 'dataops'];

// 每域默认过滤（用户侧参数名；dataops 是"跨系统看数据质量"不设默认，让模型自己收窄）
export const POINT_DEFAULTS = {
  gas: { subSysTypeFlag: 1 },          // 一通三防 → 安全监测类
  geology: { subSysTypeFlag: 1 },      // 地测防治水（水文/矿压传感器）→ 安全监测类
  equipment: { subSysTypeFlag: 2 },    // 机电设备 → 设备监控类
  video: { subSysTypeFlag: 99 },       // AI视频：dict 1101 无独立项，暂归"其他"，实际应按 subSysIds 精确定
  location: { subSysTypeFlag: 3 },     // 人员车辆定位 → 定位类
  disaster: { subSysTypeFlag: 1 },     // 灾害预警数据源即安全监测
  comms: { subSysTypeFlag: 4 },        // 通讯联络 → 通讯联络类
  dataops: {},                          // 数据质量运维跨系统排查，不给默认
};

export default {
  domain: CROSS_DOMAINS,
  methods: [
    {
      action: 'points',
      desc: '本域相关监测点列表（点号 / 名称 / 类型 / 单位 / 所属地址 / 所属子系统）。keyword 模糊匹配点号或名称，省略返回全部。truncated:true 须收窄条件。unitId / subSysId / valueTypeId / subSysTypeFlag 可选进一步限定；本域默认过滤已内置，如需换过滤条件请显式传入覆盖。\n⚠ 位置口径：AddrName / addrId 是平台统一地址，实测约 37% 测点未对齐（该字段为空），且已对齐值粒度粗（多个工作面常共用“采煤工作面”等），不可用于回答“测点实际分布在哪些地方”；真实位置信息写在 Name 里。问“分布在哪”须先用 subSysId / valueTypeId / unitId 收窄范围，再读 Name 按语义归类（巷道 / 采掘工作面 / 变电所等位置词），并标注为“基于测点名称语义的估计、非平台地址台账”；本列表上限 50 行属样本，要全量分布改用 stats。',
      url: '/Base/Dev_PointInfo/QueryBaseInfo',
      params: {
        keyword: '点号 / 名称模糊关键词，如"甲烷""CO""风速""皮带"；省略返回全部',
        unitId: '可选，限定煤矿 Id；省略走默认范围（0）',
        subSysId: '可选，限定业务系统 Id（来自 resolve_subsystem_id），指定后 subSysTypeFlag 失效',
        valueTypeId: '可选，限定监测点类型 Id（来自 resolve_value_type_id）',
        subSysTypeFlag: '可选，业务系统类型大类；本域已给默认，如需覆盖请显式传（1安全/2设备/3定位/4通讯/5安全管/6生产/99其他）',
      },
      // 上游四个必填：unitId / subSysIds / mValueTypeIds / filterTxt，全部兜底，避免 missing_required_params
      mapParams: ({ keyword, unitId, subSysId, valueTypeId, subSysTypeFlag }) => ({
        unitId: unitId ?? 0,
        subSysIds: subSysId ? String(subSysId) : '',
        mValueTypeIds: valueTypeId ? String(valueTypeId) : '',
        filterTxt: keyword || '',
        ...(subSysTypeFlag !== undefined ? { subSysTypeFlag } : {}),
      }),
      transform: (data) => project(rowsOf(data), LIST_KEEP, LIST_CAP),
      domainDefaults: POINT_DEFAULTS,
    },
    {
      action: 'stats',
      desc: '统计平台接入的环境监测、设备监测等业务的监测点数量。上游 /Base/Dev_PointInfo/QueryBaseInfo 全量数据极大，必须指定 subSysIds 或 mValueTypeIds 至少一项，否则拒绝调用。不传 bTime/eTime 查询当前生效的测点；同时传入则查询该时间段内生效过的测点（不是监测值历史）。分组计数在加工层对全量命中行聚合，不受明细行数上限限制。\n⚠ byAddr 按平台统一地址分组：实测约 37% 测点地址字段为空、且非空值粒度粗（多个面共用“采煤工作面”等），只反映已对齐地址的台账，不等于测点实际分布；问“主要分布在哪些地方”别拿 byAddr 当结论，应按 points 说明读取 Name 语义归类。',
      url: '/Base/Dev_PointInfo/QueryBaseInfo',
      params: {
        unitId: '可选，煤矿 Id；省略走默认范围（0）',
        subSysIds: '业务系统 Id，多个以英文逗号分隔；与 mValueTypeIds 至少提供一项。通过 resolve_subsystem_id 取真实 Id',
        mValueTypeIds: '监测点类型 Id，多个以英文逗号分隔；与 subSysIds 至少提供一项。通过 resolve_value_type_id 取真实 Id',
        addrId: '可选，平台统一地址 Id，来自 resolve_address_id。约 37% 测点未对齐地址（此字段为空）且已对齐值粒度粗，一般不用它回答“分布”，分布看 Name 语义',
        filterTxt: '可选，点号 / 名称等模糊过滤关键词，进一步收窄统计范围',
        bTime: '可选，测点有效期开始时间（YYYY-MM-DD HH:mm:ss）；查历史时间段时与 eTime 同时传，查当前测点则省略',
        eTime: '可选，测点有效期结束时间（YYYY-MM-DD HH:mm:ss）；查历史时间段时与 bTime 同时传，查当前测点则省略',
      },
      // 数据量收敛硬闸：subSysIds / mValueTypeIds 至少要有一项有效 Id（正整数），否则拒绝全量统计；
      // 单值旧名 subSysId / valueTypeId 仍兼容（内部归一到复数 Id）。bTime/eTime 必须成对出现。
      mapParams: (p = {}) => {
        const normalizeIds = (value, name) => {
          const text = (Array.isArray(value) ? value.join(',') : String(value ?? '')).trim();
          if (!text) return '';
          const ids = text.split(',').map((id) => id.trim());
          if (ids.some((id) => !/^[1-9]\d*$/.test(id))) {
            throw new Error(`${name} 须为正整数 Id，多个以英文逗号分隔，不能用 0 表示不限定范围`);
          }
          return [...new Set(ids)].join(',');
        };

        const subSysIds = normalizeIds(p.subSysIds ?? p.subSysId, 'subSysIds');
        const mValueTypeIds = normalizeIds(p.mValueTypeIds ?? p.valueTypeId, 'mValueTypeIds');
        if (!subSysIds && !mValueTypeIds) {
          throw new Error('监测点数据量极大，统计须至少指定业务系统 subSysIds 或监测点类型 mValueTypeIds 之一');
        }

        const bTime = String(p.bTime ?? '').trim();
        const eTime = String(p.eTime ?? '').trim();
        if (Boolean(bTime) !== Boolean(eTime)) {
          throw new Error('查当前生效测点请同时省略 bTime/eTime；查历史时间段请同时提供两者');
        }
        if (bTime) {
          const begin = Date.parse(bTime.replace(' ', 'T'));
          const end = Date.parse(eTime.replace(' ', 'T'));
          if (!Number.isFinite(begin) || !Number.isFinite(end) || begin >= end) {
            throw new Error('bTime/eTime 须为有效时间，且开始时间早于结束时间');
          }
        }

        const addrId = String(p.addrId ?? '').trim();
        return {
          unitId: p.unitId ?? 0,
          subSysIds,
          mValueTypeIds,
          filterTxt: String(p.filterTxt ?? p.keyword ?? '').trim(),
          ...(addrId ? { addrId } : {}),
          ...(bTime ? { bTime, eTime } : {}),
        };
      },
      // 上游对 subSysTypeFlag 无默认兜底：走显式 Id，不再依赖每域大类默认，故本动作去掉 domainDefaults。
      transform: (data) => {
        const rows = rowsOf(data);
        return {
          total: rows.length,
          byType: groupCount(rows, 'ValueTypeName'),
          byAddr: groupCount(rows, 'AddrName'),
          bySubSys: groupCount(rows, 'SubSysName'),
        };
      },
      returns: { total: '总数', byType: '{ 类型: 条数 }', byAddr: '{ 平台地址: 条数 }（约37%为空、粒度粗，非实际分布）', bySubSys: '{ 子系统: 条数 }' },
    },

    // ---- 测点定义台账（/Monitor/MPoint）3 个动作：定义列表 / 单点详情 / 版本历史 ----
    {
      action: 'point-def-list',
      desc: '平台测点定义台账（含报警上下限、开关量标记、设备归属、版本号）。与 points 是同一张测点表、总数一致，'
        + '但本动作多出限值/设备/版本列：问「有哪些测点」用 points 更轻，要限值、设备归属、是否开关量用本动作。'
        + '⚠ 上游硬上限 10000 行：实测 total 18716，pageIndex/pageSize 传了不生效（pageCount=2 也翻不到第 2 页），'
        + '所以不加条件只拿得到 1 万条样本——任何按子系统/类型的计数都只是这 1 万条的，要全量必须用 keyword / subSysId / valueTypeId 收窄。'
        + '位置口径：AddrTypeName 58% 为空、粒度粗（“其他位置类型”占多数），不得拿它回答“测点在哪”，位置线索在 Name 里。'
        + '取数策略（实测）：关键词含汉字才发上游；点号/拉丁串上游 filterTxt 要约 25.8s（超 15s 超时），故本动作改为取全量样本本地比对（localFilter:true），可能漏掉样本外的点——要精确查某个点号请用 point-def-detail。',
      url: URL_POINT_DEF,
      params: {
        keyword: '点号 / 名称 / 类型名 / 位置描述模糊关键词（上游 filterTxt，支持拼码），如“甲烷”“201P”“变电所”；省略返回全量（受 1 万行上限）',
        subSysId: '可选，业务系统 Id（来自 resolve_subsystem_id）',
        valueTypeId: '可选，测点类型 Id（来自 resolve_value_type_id）',
        unitId: '可选，煤矿 Id；省略走上游默认范围',
        areaId: '可选，所属区域 Id；实测 1 → 4 条，含义未在文档说明，一般不用',
      },
      // filterTxt / pointIds 都是上游必填（pointIds 可传空串），一律兜底，避免 missing_required_params。
      // 关键词含汉字才发上游 filterTxt（快）；点号/拉丁串发上游要 25.8s、会被 15s 超时打断，故改取全量本地比。
      mapParams: ({ keyword, subSysId, valueTypeId, unitId, areaId } = {}) => {
        const kw = String(keyword ?? '').trim();
        return {
          filterTxt: HAS_HAN.test(kw) ? kw : '',
          pointIds: '',
          ...(subSysId ? { subSysId } : {}),
          ...(valueTypeId ? { mValueTypeId: valueTypeId } : {}),
          ...(unitId ? { unitId } : {}),
          ...(areaId ? { areaId } : {}),
        };
      },
      transform: (data, params) => {
        const all = rowsOf(data);
        const upstreamTotal = Number(data?.total ?? all.length) || all.length;
        const sampled = upstreamTotal > all.length;
        // 非汉字关键词（点号/拉丁串）走本地比对：上游 filterTxt 对这类词要 25.8s，已改成不发上游。
        const kw = String(params?.keyword ?? params?.filterTxt ?? '').trim();
        const localFilter = Boolean(kw) && !HAS_HAN.test(kw);
        const rows = localFilter ? all.filter((r) => hitKeyword(r, kw)) : all;
        const out = rows.slice(0, LIST_CAP).map((r) => {
          const o = {};
          for (const k of DEF_LIST_KEEP) o[k] = blankCell(r?.[k]);
          return o;
        });
        const notes = [];
        if (localFilter) {
          notes.push(`关键词「${kw}」不含汉字：上游 filterTxt 对点号/拉丁串实测要约 25.8s（超过 15s 请求超时），故改为取回 ${all.length} 行后本地比对点号/名称/类型/位置。上游共 ${upstreamTotal} 条，落在这 ${all.length} 行样本之外的测点查不到——优先用含汉字的关键词（如“甲烷”“变电所”），或改用 point-def-detail 按 PointId 精确定位。`);
        }
        if (sampled) notes.push(`上游只回前 ${all.length} 条（total ${upstreamTotal}，pageIndex/pageSize 不生效、无法翻页）：下面看到的和任何据此做的计数都只是这 ${all.length} 条的样本，不是全站测点数；要全量请加 keyword / subSysId / valueTypeId 收窄。`);
        if (!rows.length) notes.push('本次条件没有测点：点号/名称可能不完全一致，先去掉条件用短关键词再试；不得据此说“没有这个测点”。');
        return {
          total: rows.length,
          upstreamTotal,
          returned: out.length,
          truncated: out.length < rows.length || sampled,
          sampled,
          ...(localFilter ? { localFilter: true } : {}),
          rows: out,
          ...(notes.length ? { notes } : {}),
        };
      },
      returns: {
        total: '本次上游返回的测点行数（受 1 万行上限）',
        upstreamTotal: '上游命中的真实条数（可能大于 total）',
        sampled: 'true = 上游截了 1 万行，聚合结果只代表样本',
        rows: '[{ PointId, Code, Name, SubSysName, ValueTypeName, Range, Unit, Precision, IsLogic, UAlarm, UAlarmRer, DAlarm, DAlarmRer, AddrTypeName, ModifyIndex, LIOTime }]',
        localFilter: '仅当关键词不含汉字时出现：true = 这次是取全量样本后本地比，可能漏掉样本外的测点（上游 filterTxt 对非中文词要 25.8s）',
        notes: '可选，样本/空结果说明',
      },
    },
    {
      action: 'point-def-scope',
      desc: '完整保留本次条件命中的测点定义，并返回 pointIds 逗号串供实时、周期和报警步骤复用。与 point-def-list 的50行展示样本不同，本动作不按50行截断；上游1万行硬上限或缺页仍会标记不完整。',
      url: URL_POINT_DEF,
      params: {
        keyword: '可选，点号 / 名称 / 类型 / 位置描述；非汉字关键词在完整上游返回集内本地匹配',
        subSysId: '可选，业务系统 Id，建议工作面监测显式传1001',
        valueTypeId: '可选，测点类型 Id，例如甲烷10101',
        unitId: '可选，煤矿 Id',
        areaId: '可选，所属区域 Id',
      },
      mapParams: ({ keyword, subSysId, valueTypeId, unitId, areaId } = {}) => {
        const kw = String(keyword ?? '').trim();
        return {
          filterTxt: HAS_HAN.test(kw) ? kw : '', pointIds: '', keyword: kw,
          ...(subSysId ? { subSysId } : {}), ...(valueTypeId ? { mValueTypeId: valueTypeId } : {}),
          ...(unitId ? { unitId } : {}), ...(areaId ? { areaId } : {}),
        };
      },
      transform: (data, params = {}) => {
        const all = rowsOf(data), upstreamTotal = Number(data?.total ?? all.length) || all.length;
        const kw = String(params?.keyword ?? params?.filterTxt ?? '').trim();
        const rows = kw && !HAS_HAN.test(kw) ? all.filter((row) => hitKeyword(row, kw)) : all;
        const projected = rows.map((row) => {
          const out = {};
          for (const key of ['PointId', 'Code', 'Name', 'SubSysName', 'ValueTypeId', 'ValueTypeName', 'Range', 'Unit', 'Precision', 'IsLogic', 'AddrTypeName', 'AddrTagName', 'GisCoord', 'X', 'Y', 'Z']) out[key] = blankCell(row?.[key]);
          out.PointIdText = out.PointId === null ? null : String(out.PointId);
          return out;
        });
        const counts = new Map();
        for (const row of projected) {
          const name = String(row.ValueTypeName ?? '未知类型');
          counts.set(name, (counts.get(name) ?? 0) + 1);
        }
        const sampled = upstreamTotal > all.length;
        return {
          total: rows.length, upstreamTotal, returned: rows.length, truncated: sampled, sampled,
          pointIds: [...new Set(projected.map((row) => row.PointId).filter((id) => id !== null))].join(','),
          byType: [...counts].map(([name, count]) => ({ name, count })),
          stats: { pointCount: rows.length }, rows: projected,
          ...(sampled ? { notes: [`上游共${upstreamTotal}条，本次仅取得${all.length}条，当前命中结果不能视为完整范围。`] } : {}),
        };
      },
    },
    {
      action: 'point-def-detail',
      desc: '单个测点的定义详情（限值/量程/开关量/设备/GIS/位置类型/有效期）。'
        + 'point 可传 PointId（数字，最准）、点号（Code）或测点名称；同名/同前缀多点时只回候选清单，不会乱选一个。'
        + '要和既有的 points 区分：本动作给的是“定义口径”（限值、设备、版本号），不是实时值；要实时值走 gas / equipment 等域的测点值动作。'
        + '传 PointId（纯数字）最快；传汉字名称走上游模糊；传点号时在限定范围内本地定位，建议用 subSysId 和 valueTypeId 收窄以免上游截断。',
      url: URL_POINT_DEF,
      params: {
        point: '必填：PointId（数字）/ 点号 Code / 测点名称 三者之一',
        unitId: '可选，煤矿 Id；名称重名时用它再收窄一层',
        subSysId: '可选，限定业务系统 Id',
        valueTypeId: '可选，限定测值类型 Id',
      },
      mapParams: (p = {}) => {
        const raw = String(p.point ?? p.pointId ?? p.code ?? p.name ?? '').trim();
        if (!raw) throw new Error('需要指定测点：point 可传 PointId（数字）、点号（Code）或测点名称');
        const scope = {
          ...(p.unitId ? { unitId: p.unitId } : {}),
          ...(p.subSysId ? { subSysId: p.subSysId } : {}),
          ...(p.valueTypeId ? { mValueTypeId: p.valueTypeId } : {}),
        };
        // 三类取数策略（对准上游实测耗时）：
        //   纯数字 → pointIds（精确定位，毫秒级）；
        //   含汉字 → filterTxt（上游 0.87s）；
        //   点号/拉丁串 → 两者都不发、取全量样本回本地比对（发 filterTxt 要 25.8s，会撞 15s 超时）。
        if (/^\d+$/.test(raw)) return { filterTxt: '', pointIds: raw, ...scope };
        if (HAS_HAN.test(raw)) return { filterTxt: raw, pointIds: '', ...scope };
        return { filterTxt: '', pointIds: '', ...scope };
      },
      transform: (data, params, meta) => {
        const p = params || {};
        const filters = { UnitId: p.unitId, SubSysId: p.subSysId, ValueTypeId: p.valueTypeId ?? p.mValueTypeId };
        const table = filters.SubSysId || filters.ValueTypeId ? completeTable(data?.PointId ? [data] : data, p, meta) : null;
        const rows = table ? table.rows.filter(row => Object.entries(filters).every(([field, value]) =>
          !value || row[field] == null || String(row[field]) === String(value))) : rowsOf(data);
        const coverage = table && (table.truncated || rows.length !== table.rows.length)
          ? { truncated: true, upstreamTotal: table.total } : {};
        const want = String(p.point ?? p.pointId ?? p.pointIds ?? p.filterTxt ?? '').trim();
        const byId = /^\d+$/.test(want);
        // 本次是否“没发 filterTxt、拿全量样本本地定位”：命中结果要考虑 1 万行截断的覆盖面
        const localMatching = Boolean(want) && !byId && !HAS_HAN.test(want);
        const eq = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
        const pick1 = (list) => list.map((r) => {
          const o = {};
          for (const k of DEF_DETAIL_KEEP) o[k] = blankCell(r?.[k]);
          o.PointIdText = o.PointId === null || o.PointId === undefined ? null : String(o.PointId);
          return o;
        });

        let hit = byId ? rows.filter((r) => String(r?.PointId ?? '') === want) : [];
        let matchedBy = hit.length ? 'id' : null;
        if (!hit.length && want) { hit = rows.filter((r) => eq(r?.Code, want)); matchedBy = hit.length ? 'code' : null; }
        if (!hit.length && want) { hit = rows.filter((r) => eq(r?.Name, want)); matchedBy = hit.length ? 'name' : null; }
        if (!hit.length && want) {
          const w = want.replace(/\s+/g, '').toLowerCase();
          hit = rows.filter((r) => String(r?.Name ?? '').replace(/\s+/g, '').toLowerCase().includes(w)
            || String(r?.Code ?? '').toLowerCase().includes(w));
          matchedBy = hit.length ? 'contains' : null;
        }

        if (hit.length === 1) {
          return {
            found: true,
            ...coverage,
            matchedBy,
            detail: pick1(hit)[0],
            ...(coverage.truncated ? { note: '测点定义来源不完整，已返回匹配点无法用于确认唯一性。' }
              : !table && localMatching ? { note: `本次是取回 ${rows.length} 行后本地定位（未发 filterTxt：上游对点号要 25.8s）：结果可信，但同点号在样本外的重复点看不到。` } : {}),
          };
        }
        if (hit.length > 1) {
          return {
            found: false,
            ...coverage,
            matchedBy,
            candidates: hit.slice(0, 5).map((r) => ({
              PointId: r?.PointId, Code: blankCell(r?.Code), Name: blankCell(r?.Name),
              SubSysName: blankCell(r?.SubSysName), ValueTypeName: blankCell(r?.ValueTypeName),
            })),
            candidateTotal: hit.length,
            note: `命中 ${hit.length} 条（同一点号在不同子系统可能重复）：请用候选里的 PointId 再查一次，不要凭名称猜。`,
          };
        }
        const baseNote = rows.length >= 9999
          ? '未命中且上游已截断到 1 万行：目标测点可能就在被截掉的那部分，请加 subSysId / valueTypeId 或更精确的点号（point-def-list 带条件）再定位。'
          : '未命中：先确认点号/名称写法（点号如 201P03，名称可只给片段）；仍无结果不要臆造 PointId。';
        return {
          found: false,
          ...coverage,
          matchedBy: null,
          note: localMatching ? `本次按全量 ${rows.length} 行本地定位（未发 filterTxt，因为上游对点号/拉丁串要 25.8s）：${baseNote}` : baseNote,
        };
      },
      returns: {
        found: '是否唯一定位到 1 个测点',
        matchedBy: 'id / code / name / contains（命中方式）',
        detail: '[{ PointId, Code, Name, SName, UnitId, UnitName, SubSysId, SubSysName, ModifyIndex, ValueTypeId, ValueTypeName, ValueTypeFlag, MeasurePrincipleText, IsLogic, IsSum, Precision, Range, Unit, UWarn..DCutRer, DeviceId, ComponentName, GisCoord, X, Y, Z, AddrTypeName, AddrTagName, DefTime, DelTime, LUTime }]；空值已归一为 null（空≠没有限值，只是未配置）；DelTime 是 Int32 标记（空/0 = 未删除），不是日期',
        candidates: '仅 found=false 且命中多条时给出，最多 5 条 { PointId, Code, Name, SubSysName, ValueTypeName }',
        note: '未命中/命中多条时的原因与下一步；命中 1 条时也会在“未发 filterTxt 本地定位”的情形下给出覆盖面提醒',
      },
    },
    {
      action: 'point-def-history',
      desc: '测点定义的版本历史：这个点改过几次、每次改了什么（只认数字 PointId）。'
        + '版本数 = 历史记录条数，别用 point-def-detail 里的 ModifyIndex 当次数（实测接口值 2、历史 5 条，两者口径不同）。'
        + '多数版本之间只有有效期（STime/ETime/DelTime）变化，那是停用/重新启用的痕迹、不是改配置；'
        + '本动作会把属性（名称/点号/类型/量程/单位/限值/位置/设备）的真实变化列出来，没变就不列。',
      url: URL_POINT_HISTORY,
      params: {
        pointId: '必填，测点数字 Id（如 33620227）；上游只认数字，传点号/名称会直接报错——先用 point-def-detail 拿到 PointId',
      },
      mapParams: (p = {}) => {
        const raw = String(p.pointId ?? p.point ?? '').trim();
        if (!/^\d+$/.test(raw)) {
          throw new Error('pointId 必须是数字 Id：只知道点号/名称时，先用 point-def-detail 定位出 PointId 再查历史');
        }
        return { pointId: raw };
      },
      transform: (data, params) => {
        const p = params || {};
        const rows = rowsOf(data);
        if (!rows.length) {
          return {
            pointId: blankCell(p.pointId) ?? null,
            totalVersions: 0,
            versions: [],
            note: '上游没有该 PointId 的历史记录：先确认 PointId 是否真实存在（point-def-detail 核对），不要把它当成“没改过”。',
          };
        }
        const pid = blankCell(p.pointId) ?? blankCell(rows[0]?.PointId);
        // 版本先后按 STime 排（上游 ModifyIndex 会被重排复用，不是时间序号）：实测同一测点
        // ModifyIndex=1 的那条 STime 晚于 2~5 条，按编号排会把「最新」排错。
        const ts = (r) => String(blankCell(r?.STime) ?? '');
        const ver = [...rows].sort((a, b) => (ts(a) === ts(b)
          ? Number(a?.ModifyIndex || 0) - Number(b?.ModifyIndex || 0)
          : ts(a) < ts(b) ? -1 : 1));
        const byIndex = [...rows].sort((a, b) => Number(a?.ModifyIndex || 0) - Number(b?.ModifyIndex || 0));
        const indexOutOfOrder = byIndex.some((r, i) => i > 0 && ts(r) < ts(byIndex[i - 1]));
        // 布尔列要单独归一：false 是真实值（「开关量=否」），null 是未配置，两者不能混成空串。
        const cmp = (k, a, b) => {
          const x = blankCell(a?.[k]);
          const y = blankCell(b?.[k]);
          return String(x ?? '') !== String(y ?? '') ? `${DEF_LABEL[k] || k}: ${x === null ? '(空)' : x} → ${y === null ? '(空)' : y}` : null;
        };
        const versions = ver.map((r, i) => {
          const prev = i ? ver[i - 1] : null;
          const changes = [];
          if (prev) {
            for (const k of DEF_TRACKED) {
              const c = cmp(k, prev, r);
              if (c) changes.push(c);
            }
          }
          return {
            ModifyIndex: r?.ModifyIndex ?? null,
            STime: blankCell(r?.STime),
            ETime: blankCell(r?.ETIme ?? r?.ETime), // 上游列名拼成 ETIme，两种都认
            DelTime: blankCell(r?.DelTime),
            ...(changes.length ? { changes } : {}),
          };
        });
        const changed = versions.filter((v) => v.changes?.length).length;
        const last = ver[ver.length - 1];
        const notes = [];
        if (versions.length === 1) {
          notes.push('只有 1 个历史版本：上游只存了 1 条记录（通常建立后未再修改）；不代表这个点现在有实时数据。');
        } else if (!changed) {
          notes.push(`${versions.length} 个版本之间只有有效期（STime/ETime/DelTime）变化、属性未变——这是停用/重新启用的痕迹，不要说成“改了配置”。`);
        }
        if (indexOutOfOrder) {
          notes.push('上游 ModifyIndex 不是时间序号（实测存在编号小的版本 STime 反而更晚，编号被重排复用）：本结果已按 STime 排版本，不要按 ModifyIndex 推断先后。');
        }
        if (blankCell(last?.DelTime)) {
          notes.push(`最新版本（STime=${blankCell(last.STime)}）的 DelTime=${blankCell(last.DelTime)} 非空：该版本已结束，这个定义现在可能已删除/停用，别当成在建测点。`);
        }
        notes.push('时间列口径是「该版本的有效期区间」不是操作时间；最早的 STime 是首次建立的近似时间。');
        return {
          pointId: pid,
          totalVersions: versions.length,
          attributeChanges: changed,
          latest: pickDefLatest(last),
          versions,
          notes,
        };
      },
      returns: {
        pointId: '测点数字 Id',
        totalVersions: '历史版本条数（= 改过几次 + 1）',
        attributeChanges: '其中含属性变更的版本数',
        latest: '{ ModifyIndex, Name, Code, ValueTypeName, Range, Unit, AddrTypeName, DelTime }',
        versions: '[{ ModifyIndex, STime, ETime, DelTime, changes? }]（changes 仅属性有变时出现）',
        notes: '版本口径与停用/删除说明',
      },
    },
    {
      action: 'point-link-rela',
      desc: '查询测点供电/通讯连接关系（链路关联设备及测点）及其实时数据，用于链路拓扑分析和故障关联排查。unitId、pointId 必填（pointId 先用 points 或 resolve_point_id 解析）；timeline 可选，表示按该时刻的定义关系查询，不是实时值历史曲线。返回 total 和 rows（原样透传前 30 行）；total=0 表示该条件下没有链路关系数据，不等于链路正常或测点实时状态正常。',
      keywords: ['测点连接关系', '供电连接', '通讯连接', '连接关系', '链路关联点', '关联设备', '关联测点', '供电通讯', '链路拓扑'],
      url: '/Monitor/MReal/GetOnePointLinkRelaData',
      params: {
        unitId: '必填，单个煤矿 Id（来自 resolve_unit_id）',
        pointId: '必填，单个监测点 Id（先用 points 按名称/点号查，或 resolve_point_id 解析）',
        timeline: '可选，关系定义时刻 YYYY-MM-DD[ HH:mm[:ss]]；省略=当前定义关系，不是实时值历史时间',
      },
      caveats: [
        '本接口查的是与该点有供电/通讯连接关系的其它点及其实时数据，不是该点本身的实时值，也不是控馈（断电控制）关系；控馈关系用 gas 域 point-control-rela。',
        '列结构未完全实证时只做原样透传，不臆造源点、目标点、链路方向或实时字段；total=0 只表示未返回链路关系数据，不能据此断言链路正常/故障或测点在线/离线。',
      ],
      mapParams: (p = {}) => {
        const out = { unitId: oneId(p.unitId, 'unitId'), pointId: oneId(p.pointId, 'pointId') };
        const timeline = String(p.timeline ?? '').trim();
        if (timeline) {
          if (!validTimeline(timeline)) throw new Error('timeline 格式须为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss，且须为有效时间');
          out.timeline = timeline;
        }
        return out;
      },
      transform: (data, p = {}) => {
        const echo = { unitId: p.unitId ?? null, pointId: p.pointId ?? null, timeline: p.timeline ?? null };
        if (data === '' || data === null || data === undefined) {
          return {
            ...echo, total: 0, returned: 0, truncated: false, rows: [],
            notes: ['上游未返回链路关系数据：该测点在当前条件下可能未配置供电/通讯连接关系。这不代表链路正常，也不代表该点实时状态正常。'],
          };
        }
        const result = compact(rowsOf(data), { rowCap: RELA_ROW_CAP });
        const notes = ['列名以真实回包为准（上游仅声明 DataTable）：本处使用通用紧凑加工，不做字段臆造或链路方向推断。'];
        if (result.truncated) notes.push(`命中 ${result.total} 行，rows 只透传前 ${RELA_ROW_CAP} 行；不能把已透传行数当总数。`);
        if (!result.total) notes.push('上游返回空集合：该条件下无链路关系数据，不代表链路正常。');
        return { ...echo, ...result, notes };
      },
      returns: {
        unitId: '查询煤矿 Id（回显）', pointId: '查询测点 Id（回显）', timeline: '关系定义时刻（回显）',
        total: '关联点行数；0 表示未返回链路关系数据', returned: '已透传行数（≤30）', truncated: '是否超 30 行',
        rows: '关联点原始行（列名以真实回包为准）', notes: '空结果与未实证结构提醒',
      },
    },
  ],
};
