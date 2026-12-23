// ============================================================================
// 二次处理方法库 · 设备域 / 数据对象模型属性统计（StaDevicePropCount）
// ----------------------------------------------------------------------------
// 业务含义：统计"数据对象模型（DevClass）下各属性（CProp）已定义的数量"，
//   是设备/测点建模台账口径，不是通用测点数量统计（后者在 shared/point-stats.mjs）。
//
// 已直连上游实证（2026-11-06）：
//   · 回包是分页信封 { total, rows, columns }，行字段含 DevClassId/DevClassName/CPropId/CPropName/
//     CPropEngName/ValueTypeName/ValueTypeStdUnit/Num（另有 TypeFlag/IsVir/IsComponent/CPropDisplay 等不投影）。
//   · devClassIds=768,769,770 → 39 行，属性名齐全（如 供电全局对象/高压综保数量 Num=8）；
//     devClassIds=1904 → 仅 1 行且描述字段全空、只有 Num（含义未实证，原样保留并明示）。
//   · devClassIds 为必填：传空上游报 ErrorCode 999（至少指定 1 个数据对象模型 ID），故在此强制要求。
//   · unitIds/subSysIds/sceneIds 虽标 required，但空串 = 不限定（invoke 保留空串、必填校验不拦）。
//
// 展示由设备域 device-prop-stats 场景编排：指标卡、饼图、柱状图和表格直接消费本结果字段，
//   方法只提供真实统计数据，不要求模型生成图表代码。
// ============================================================================
import { project, rowsOf } from '../../../../domain/primitives.mjs';

const CAP = 60;  // 属性行上限（实测单域全量约 39 行，量级可控）
const KEEP = [
  'DevClassId', 'DevClassName', 'CPropId', 'CPropName', 'CPropEngName',
  'ValueTypeName', 'ValueTypeStdUnit', 'Num', 'NumRatio',
];

// 逗号 Id 串归一：只收正整数；required=true 时不允许为空（上游 devClassIds 空会报 999）
const ids = (value, name, required) => {
  const text = (Array.isArray(value) ? value.join(',') : String(value ?? '')).trim();
  if (!text) {
    if (required) throw new Error(`${name} 为必填：至少 1 个正整数数据对象模型 Id，多个以英文逗号分隔（不知道 Id 时不要编造，先说明需要模型 Id 清单）`);
    return '';
  }
  const list = text.split(',').map((x) => x.trim()).filter(Boolean);
  if (list.some((x) => !/^[1-9]\d*$/.test(x))) {
    throw new Error(`${name} 须为正整数 Id，多个以英文逗号分隔；0、-1、"全部"是下拉伪选项，不能当 Id`);
  }
  return [...new Set(list)].join(',');
};

const round2 = (n) => Math.round(n * 100) / 100;

export default {
  domain: 'equipment',
  methods: [
    {
      action: 'device-prop-stats',
      desc: '统计数据对象模型（DevClass）下各属性（CProp）已定义的数量：一行一个"模型×属性"，含 DevClassName/CPropName/ValueTypeName/Num，并附 NumRatio（该属性数量占总数百分比）、totalNum（总数）、stats.byDevClass（各模型数量合计）与 stats.topProps（属性数量前 10 项，供柱状图）。devClassIds 必填（至少 1 个模型 Id，不知道 Id 不要编造）。unitIds/subSysIds/sceneIds 可选，省略=不限定。适合"某类设备模型有哪些属性、各属性定义了多少个、占比如何"；适用于任意数据对象模型，不限定某一类装置。不知道模型 Id 时先调 devclass-search 解析，不得编造 Id。',
      url: '/Base/Dev_PointInfo/StaDevicePropCount',
      params: {
        devClassIds: '必填，数据对象模型 Id，至少 1 个，多个以英文逗号分隔；上游传空会报错，不知道 Id 时不要编造',
        unitIds: '可选，煤矿 Id，多个逗号分隔（来自 resolve_unit_id）；省略=不限定煤矿',
        subSysIds: '可选，业务系统 Id，多个逗号分隔（来自 resolve_subsystem_id）；省略=不限定',
        sceneIds: '可选，场景 Id，多个逗号分隔；省略=不限定场景',
      },
      caveats: [
        '这是"模型属性定义数量"的台账口径：Num 是该属性已定义的数量，不是测点实时值、不是报警条数，也不等于设备台数。',
        'totalNum 是本次命中所有行的 Num 合计；不同模型/不同子系统的口径不要跨查询相加或相减。',
        '属性描述字段全为空的行来自上游（含义未实证），原样保留，不代表某个具体属性；其 Num 仍计入 totalNum。',
      ],
      mapParams: (p = {}) => ({
        devClassIds: ids(p.devClassIds ?? p.devClassId, 'devClassIds', true),
        unitIds: ids(p.unitIds ?? p.unitId, 'unitIds', false),
        subSysIds: ids(p.subSysIds ?? p.subSysId, 'subSysIds', false),
        sceneIds: ids(p.sceneIds ?? p.sceneId, 'sceneIds', false),
      }),
      transform: (data) => {
        const rows = rowsOf(data);
        const totalNum = rows.reduce((acc, r) => acc + (Number(r?.Num) || 0), 0);
        // 占比在全量行上算，再投影截断：避免"只看前 N 行"导致占比分母变小
        const enriched = rows.map((r) => ({
          ...r,
          NumRatio: totalNum > 0 ? round2(((Number(r?.Num) || 0) / totalNum) * 100) : null,
        }));
        const byDevClass = {};
        for (const r of rows) {
          const name = r?.DevClassName ?? (r?.DevClassId != null ? `模型${r.DevClassId}` : '(未知模型)');
          byDevClass[name] = (byDevClass[name] || 0) + (Number(r?.Num) || 0);
        }
        const topProps = enriched
          .filter((r) => r?.CPropName)
          .map((r) => ({ CPropName: r.CPropName, DevClassName: r.DevClassName ?? '', Num: Number(r.Num) || 0 }))
          .sort((a, b) => b.Num - a.Num)
          .slice(0, 10);
        // 排行文本兜底：答案信封的 summaries 不含数组字段，故用一段标量文本把
        // topProps 的名称/数量/合计占比带给模型，避免模型为拿排行再冷查一次接口。
        const topSum = topProps.reduce((acc, p) => acc + p.Num, 0);
        const topPropsBrief = topProps.length
          ? `${topProps.map((p) => `${p.CPropName} ${p.Num}`).join('、')}（前 ${topProps.length} 项合计 ${topSum}，占 ${totalNum > 0 ? round2((topSum / totalNum) * 100) : 0}%）`
          : '';
        // 饼图对象：属性名 → 数量（前 10 项），比重由前端按本对象合计计算；
        // 同名属性跨模型出现时用“模型/属性”区分，避免对象键被覆盖。
        const topPropsShare = {};
        for (const p of topProps) {
          let label = p.CPropName;
          if (Object.hasOwn(topPropsShare, label)) label = `${p.DevClassName || '未知模型'}/${p.CPropName}`;
          topPropsShare[label] = p.Num;
        }
        return {
          ...project(enriched, KEEP, CAP),
          totalNum,
          topPropsBrief,
          stats: { byDevClass, topProps, topPropsShare },
          notes: [
            'NumRatio = 该行 Num ÷ totalNum × 100（百分比，全量计算，不受 rows 截断影响）；stats.byDevClass 为各数据对象模型的 Num 合计。',
            '属性字段全为空的行来自上游（含义未实证），原样保留，不代表某个具体属性。',
          ],
        };
      },
      returns: {
        total: '模型×属性行数',
        returned: '已返回行数（≤60）',
        truncated: '是否超行数上限',
        totalNum: '属性定义数量总数（全量求和）',
        topPropsBrief: '属性数量前 10 项的标量摘要（名称 数量、合计与占比，占比分母为 totalNum），供正文直接引用',
        stats: '{ byDevClass: {模型名: 数量合计}, topProps: [{CPropName,DevClassName,Num}] 属性数量前 10 项, topPropsShare: {属性名: 数量} 前 10 项饼图对象（比重由前端按前 10 项合计计算） }',
        rows: '[{DevClassId,DevClassName,CPropId,CPropName,CPropEngName,ValueTypeName,ValueTypeStdUnit,Num,NumRatio}]',
        notes: '占比计算与空属性行口径提醒',
      },
    },
    {
      action: 'devclass-search',
      desc: '按名称检索数据对象模型（DevClass，设备部件模型），返回 Id/Name/GroupName/PropCount：用于把用户说的模型名称解析成 device-prop-stats 需要的 devClassIds。适用于任意数据对象模型，不限定某一类装置（如"配电装置对象""供电全局对象"等只是示例）。filterTxt 必填；命中多行时按 Name/GroupName 消歧，Id 不得编造。PropCount 是模型属性定义个数，不是 StaDevicePropCount 的已定义计数行数。',
      url: '/MasterData/MDevClass/GetMDevClassInfo',
      params: {
        filterTxt: '必填，数据对象模型名称关键词（如用户说的模型名）；空串会返回全部，本动作至少要求 1 个字符',
      },
      caveats: [
        'PropCount 是模型层定义的属性个数；StaDevicePropCount 只返回有计数记录的属性行，两者数量不同（实测 770：PropCount 87、计数行 37），不要互相替代或相减。',
        'PropCount 可能为空（实测虚拟模型 768 即为 null），空不等于 0 个属性，须如实说明。',
        '名称相近的模型可能命中多行，须结合 Name/GroupName 消歧；不确定时不要把某一行的 Id 当唯一结果。',
      ],
      mapParams: (p = {}) => {
        const filterTxt = String(p.filterTxt ?? p.keyword ?? '').trim();
        if (!filterTxt) throw new Error('filterTxt 为必填：请提供数据对象模型名称关键词；不知道名称时不要编造');
        return { filterTxt };
      },
      transform: (data) => project(rowsOf(data), ['Id', 'Name', 'GroupName', 'PropCount', 'IsVir', 'IsComponent', 'TypeFlag'], 30),
      returns: {
        total: '命中模型数',
        returned: '已返回行数（≤30）',
        truncated: '是否超行数上限',
        rows: '[{Id,Name,GroupName,PropCount,IsVir,IsComponent,TypeFlag}]',
      },
    },
  ],
};
