// ============================================================================
// 二次处理方法库 · 煤矿主数据（mine）· 场景信息（BasicData/SceneManage）
// ----------------------------------------------------------------------------
// 只挂一个上游接口：/MasterData/BasicData/SceneManage_Data
//（group=主数据管理.场景.管理.场景管理，post=true，returnDes=null，名称"获取场景数据"）。
// 只保留一个只读动作：scene-list（扁平列表）。
// 默认口径：只查 Category=30（实际地址场景）且 Visible=1（可见）的场景，
//   上游对应参数由 mapFilters 自动带上；用户显式传 category / visible 时以传入值为准。
//   另默认只回没有子节点的场景（leafOnly，显式传 false 才含中间层）。
//
// ⚠ 准入前提：动作名 SceneManage_Data 不带 Get/Query 前缀，按核心的读写判别会被归成 other 而整体排除，
//   所以本文件能取到数靠的是 collapse.mjs 的 READ_RE 已放行 Scene*（见那里的注释）。
//
// 实测要点（2026-11-05 直连 UPSTREAM_BASE 验证，别再凭字段名猜）：
//   · 回包是 { total, nowPageTotal, pageIndex, pageCount, pageSize, rows, columns } 信封，实测 48 行一次全给；
//   · 真实 SQL：Mine_SceneInfo a LEFT JOIN Mine_Address(→AddrName)、Dev_ObjectRelaTree + Dev_DeviceInfo_View
//     (→DeviceName/DeviceId/DeviceSName)、Frame_DataDicItem(→SubCategoryName)，where a.UnitId=?，
//     ORDER BY a.Category, a.OrderNum DESC；不传 unitId 时 SQL 里写死 unitId=10002（本部署唯一矿）；
//   · 父子关系用 PId 表示：PId 为空 = 一级场景；回包里 _parentId 与 PId 同值、iconCls/Icon 是前端样式，不回传；
//   · Category 实测只有三类：10 全矿总览（7 个一级场景）、20 灾害预警（6 个）、30 实际地址场景（35 个，最深三层）；
//     上游还有 onlyRoot（只回根节点，实测 21 个），本文件不暴露该参数；
//     category / pId / id / visible / addrId / unitId 过滤实测全部有效；
//   · SubCategoryName 按分类取不同字典：20 → DTypeId 3201（水/火/瓦斯/顶板/煤尘/融合），30 → 子系统表
//     （主运输/主排水/压风/主通风/瓦斯抽放/综采/液氮…）；10 → DTypeId 3210，但本部署 3210 里没有对应
//     ItemId，实测全为 null，故分类 10 的场景只有名称没有子类名；
//     场景行同时带子类代码 SubCategory（字典 ItemId，如主排水=1009）与名称 SubCategoryName；
//     对外只暴露名称，按 Id 过滤读原始代码列（回包若没有该列，transform 会写 notes 提示改传名称）；
//   · AddrId 有三种"非地址"取值：-1＝没有地址、0＝全矿，其余才是 Mine_Address.Id；实测 AddrId=200237 的
//     AddrName 是"井下"，粒度很粗，不能当具体地点回答；
//   · Visible=0 的 3 条（平台运维、智能通风、融合预警）上游默认照样返回；本文件默认按 Visible=1 收窄，
//     只有显式传 visible=0 才查得到隐藏项；
//   · ObjTreeId=-1 表示没绑设备树；绑了的才有 DeviceName/DeviceId/DeviceSName；所有行 DeviceSName 都可能为空。
//
// 冷层（call_api）按 url 索引只取第一条 transform，本文件现只有 scene-list 一条，冷层也套用它；
// 但冷层没有 keyword 这个用户侧参数，keyword 过滤与叶子收窄只在热层（registry 派发）生效，desc/caveat 已写明。
// 冷层同样不经 mapParams，默认的 Category=30 / Visible=1 只作用于热层；绕开它要用 call_api 时须自行传参。
// ============================================================================
import { rowsOf, groupCount } from '../../../../domain/primitives.mjs';

const URL_SCENE = '/MasterData/BasicData/SceneManage_Data';
// 场景台账量小（本部署实测 48 行，单行字段也少），scene-list 不设行数上限、不截断。

// 分类字典（实测只有这三种；上游参数 desc 写的是"可扩展"，遇到未知值回退成"分类<代码>"，不吞掉）
const CATEGORY_NAME = { 10: '全矿总览', 20: '灾害预警', 30: '实际地址场景' };
// 中文分类名 → 代码，允许模型直接说"灾害预警"而不必查字典；未识别的词回传 bad，由 transform 写进 notes
const CATEGORY_CODE = { 全矿总览: '10', 预警分类: '20', 灾害预警: '20', 实际地址场景: '30', 地址场景: '30' };
// visible 中文 → 代码（1 可见 / 0 隐藏）
const VISIBLE_CODE = { 可见: '1', 显示: '1', 隐藏: '0', 不可见: '0', 不显示: '0' };

const val = (v) => {
  if (typeof v !== 'string') return v ?? null;
  const s = v.trim();
  return s === '' ? null : s;
};
const norm = (v) => String(v ?? '').replace(/\s+/g, '').toLowerCase();
const catName = (c) => CATEGORY_NAME[c] ?? (c == null ? null : `分类${c}`);
const visibleName = (v) => (v === 1 || v === '1' ? '可见' : v === 0 || v === '0' ? '隐藏' : null);

// 布尔参数归一：true/'true'/1/'1' → true；false/'false'/0/'0' → false；未传 → undefined（与"传 false"区分）
const boolOf = (v) => (v === undefined || v === null || v === ''
  ? undefined
  : v === true || v === 'true' || v === 1 || v === '1');

// 默认口径的上游取值：Category=30（实际地址场景）+ Visible=1（可见）。上游本身不传即不过滤，
// 但本文件不希望默认把全矿总览、灾害预警和隐藏项混进"有哪些场景"，故在加工层兜底这两个值。
const DEFAULT_CATEGORY = '30';
const DEFAULT_VISIBLE = '1';

// 用户侧参数 → 上游声明参数名（category/pId/visible/addrId/unitId），中文一律换算成代码；
// 上游这 7 个参数实测全部可选；category / visible 不传时落上面的默认口径，其余不传即不过滤。
const toCodes = (category, visible) => {
  const catRaw = String(category ?? '').trim();
  const cat = catRaw ? (CATEGORY_CODE[catRaw] ?? (/^\d+$/.test(catRaw) ? catRaw : '')) : '';
  const visRaw = String(visible ?? '').trim();
  const vis = visRaw ? (VISIBLE_CODE[visRaw] ?? (/^\d+$/.test(visRaw) ? visRaw : '')) : '';
  return { cat, catBad: catRaw && !cat ? catRaw : '', vis, visBad: visRaw && !vis ? visRaw : '' };
};

const mapFilters = (p = {}) => {
  const { cat, vis } = toCodes(p.category, p.visible);
  return {
    category: cat || DEFAULT_CATEGORY,
    ...(p.parentId !== undefined && p.parentId !== null && p.parentId !== '' ? { pId: p.parentId } : {}),
    visible: vis || DEFAULT_VISIBLE,
    ...(p.addrId ? { addrId: p.addrId } : {}),
    ...(p.unitId ? { unitId: p.unitId } : {}),
  };
};

// keyword 是加工层本地过滤（上游没有名称参数）：Name / AddrName / DeviceName / SubCategoryName 任一包含即命中
const matchKeyword = (rows, keyword) => {
  const kw = norm(keyword);
  if (!kw) return rows;
  return rows.filter((r) => [r?.Name, r?.AddrName, r?.DeviceName, r?.SubCategoryName].some((v) => norm(v).includes(kw)));
};

// 子系统过滤也是本地筛（上游没有 SubCategory 参数），对应"先用 resolve_subsystem_id 把名称换成 Id"的流程：
//   · 传纯数字 = 子系统 Id，按原始列 SubCategory 精确匹配（最准，"主排水"不会带上"主排水泵房"这类同前缀项）；
//   · 传名称 = 按 SubCategoryName 匹配，先精确、没有再退到包含。
const matchSubCategory = (rows, value) => {
  const raw = String(value ?? '').trim();
  if (!raw) return { rows, note: '' };
  if (/^\d+$/.test(raw)) {
    const hit = rows.filter((r) => String(r?.SubCategory ?? '') === raw);
    const hasCode = rows.some((r) => r?.SubCategory !== undefined && r?.SubCategory !== null && String(r.SubCategory) !== '');
    if (hit.length || hasCode || !rows.length) return { rows: hit, note: '' };
    return { rows: hit, note: `上游回包没有 SubCategory 代码列，无法按子系统 Id ${raw} 过滤；改用子系统名称（如"主排水"）再试。` };
  }
  const kw = norm(raw);
  const exact = rows.filter((r) => norm(r?.SubCategoryName) === kw);
  if (exact.length) return { rows: exact, note: '' };
  return { rows: rows.filter((r) => norm(r?.SubCategoryName).includes(kw)), note: '' };
};

// 上游没有"只看叶子/只看中间层"的参数，按本次结果集里的 PId 关系本地判定：
// 某行 Id 出现在别人 PId 里 = 有子节点（中间层），否则 = 叶子。
const parentIdsOf = (rows) => new Set(rows
  .filter((r) => r?.PId !== undefined && r?.PId !== null)
  .map((r) => String(r.PId)));
const leavesOf = (rows, parentIds) => rows.filter((r) => r?.Id === undefined || r?.Id === null || !parentIds.has(String(r.Id)));

// scene-list 的汇总：按分类、按可见性；只有查询口径就是 Category=30（实际地址场景）时才按子类（子系统）分组。
// 传入的行就是最终返回口径（已按 category / visible 收窄、keyword 过滤，默认已剔掉中间层），不是全库台账统计。
const sceneStats = (rows, withSubCategory) => {
  const named = rows.map((r) => ({
    cat: catName(r?.Category),
    vis: visibleName(r?.Visible) ?? '(未知)',
    sub: val(r?.SubCategoryName),
  }));
  return {
    total: rows.length,
    byCategory: groupCount(named, 'cat'),
    byVisible: groupCount(named, 'vis'),
    ...(withSubCategory ? { bySubCategory: groupCount(named, 'sub') } : {}),
  };
};

// 扁平行 → 模型可读行（内部列 _parentId/iconCls/Icon/SubCategory 代码不再直接暴露，只留可读名）
const toListRow = (r) => ({
  Id: r?.Id,
  PId: r?.PId ?? null,
  Name: val(r?.Name),
  CategoryName: catName(r?.Category),
  SubCategoryName: val(r?.SubCategoryName),
  AddrId: r?.AddrId ?? null,
  AddrName: val(r?.AddrName),
  DeviceName: val(r?.DeviceName),
  Visible: visibleName(r?.Visible),
  OrderNum: r?.OrderNum ?? null,
});

// 过滤词无法识别时的统一提示：已回落到默认口径，避免"传了条件却拿到默认结果"被当成筛选结果
const badFilters = (p, bad) => {
  const notes = [];
  if (bad.catBad) notes.push(`category 的"${bad.catBad}"不是已知分类名或代码，已按默认 ${DEFAULT_CATEGORY}（实际地址场景）查询；可用 10全矿总览 / 20灾害预警 / 30实际地址场景。`);
  if (bad.visBad) notes.push(`visible 的"${bad.visBad}"不是已知可见性，已按默认 ${DEFAULT_VISIBLE}（可见）查询；可用 1可见 / 0隐藏。`);
  if (p?.keyword && !String(p.keyword).trim()) notes.push('keyword 为空串，未做本地名称过滤。');
  return notes;
};

export default {
  domain: 'mine',
  methods: [
    {
      action: 'scene-list',
      desc: '场景扁平列表（每行一个场景节点，带 PId 表明父子关系）：Id / PId / 名称 / 分类 / 子类（子系统或灾害类别）/ 地址 / 绑定设备 / 可见性 / 排序号。'
        + '默认只查「实际地址场景」中的可见项（Category=30 且 Visible=1），且不显示也不统计有子节点的中间层；要看全矿总览、灾害预警、隐藏项或中间层须显式传对应 category / visible / leafOnly。'
        + '按子系统查场景（如"主排水"）：先 resolve_subsystem_id 拿到子系统 Id（示例主排水=1009），再传 subCategory=<Id>；只给名称也能查，但名称走本地包含匹配。'
        + 'stats 与 rows 同口径：按分类、按可见性汇总；仅当本次查询口径为 category=30（含默认口径）时，再按子类（子系统）分组计数。'
          + '用于按条件筛选场景、按名称找场景 Id、或核对某个设备/监测点出现在哪些场景里。',
      url: URL_SCENE,
      params: {
        keyword: '加工层本地过滤：Name / 所属地址名 / 设备名 / 子类名 任一包含即命中；省略＝不过滤',
        category: '分类过滤：10全矿总览 / 20灾害预警 / 30实际地址场景（也认中文名）；省略＝默认 30 实际地址场景',
        subCategory: '子系统过滤（加工层本地筛，上游无此参数）：子系统 Id（来自 resolve_subsystem_id，如主排水=1009）或子系统名称（如"主排水"）；省略＝不限子系统',
        parentId: '父场景 Id，只回该节点的直接子场景',
        leafOnly: '默认 true，只回没有子节点的场景（也不计入 stats）；传 false 才包含中间层并一并统计',
        visible: '1可见 / 0隐藏（也认中文）；省略＝默认 1 可见',
        addrId: '平台地址 Id 过滤',
        unitId: '煤矿 Id；省略时上游默认 10002',
      },
      caveats: [
        'PId 为空（null）才是根节点；行里没有层级缩进，需要层级时按 PId 自行串联，别用 OrderNum 猜父子关系。',
        'AddressName="全矿" 对应 AddrId=0、null 对应 -1，均非真实地址；"井下"之类粗粒度值不能当具体地点。',
        '默认已按 Visible=1 过滤；显式传 visible=0 才回隐藏项（本部署 3 个：平台运维、智能通风、融合预警），"可见/隐藏"两种口径不要混报。',
        '默认只回叶子场景（"有没有子节点"按本次命中行判定）：有子节点的中间层既不进 rows 也不进 stats，所以某行 PId 可能指向未返回的父节点；要逐级补齐就传 leafOnly=false 再按 PId 关联，别据此说父场景不存在。keyword 过滤后父节点若不在命中行里，其子节点会被当成叶子返回。',
        'stats 与 rows 同口径汇总（上游已按 category / visible 收窄，叠加 keyword 过滤，并默认剔掉中间层），不是全库台账统计；要含中间层的口径须显式传 leafOnly=false。bySubCategory 只在本次查询口径为 category=30（含默认 30）时给出，查 10 / 20 类时不给；"(空)" 表示这些场景没配子系统。',
        'subCategory 是加工层本地筛：传 Id 按原始列 SubCategory 代码精确匹配（最准）；传名称按 SubCategoryName 匹配，包含匹配可能连带同前缀子系统，报数前先看命中范围。传了它，total 与 stats 都只统计该子系统。',
      ],
      mapParams: mapFilters,
      transform: (data, p) => {
        const all = rowsOf(data);
        // 过滤顺序：keyword（名称）→ subCategory（子系统）→ 叶子口径；total 与 stats 都用过滤后的同一份行
        const sub = matchSubCategory(matchKeyword(all, p?.keyword), p?.subCategory);
        const rows = sub.rows;
        const notes = badFilters(p, toCodes(p?.category, p?.visible));
        if (sub.note) notes.push(sub.note);
        // 默认不显示也不统计中间层：先按 PId 关系剔掉有子节点的场景，rows 与 stats 用同一份行；
        // 只有显式 leafOnly=false 才把中间层一并返回并计入统计。
        const leafOnly = boolOf(p?.leafOnly) ?? true;
        const parentIds = parentIdsOf(rows);
        const kept = leafOnly ? leavesOf(rows, parentIds) : rows;
        const dropped = rows.length - kept.length;
        // 子系统分组只在"本次查询就是按 30 类查"时才有意义：20 类的子类是灾害类别，10 类本部署全为空
        const effectiveCategory = toCodes(p?.category, p?.visible).cat || DEFAULT_CATEGORY;
        const stats = sceneStats(kept, effectiveCategory === '30');
        const out = kept.map(toListRow);
        if (p?.keyword && !rows.length) notes.push(`本地名称过滤"${p.keyword}"无命中；本动作只按名称/地址名/设备名/子类名匹配，换更短的关键词再试。`);
        if (dropped) notes.push(`默认不显示也不统计有子节点的中间层，已略去 ${dropped} 个（total 与 stats 都不含）；要一并返回并计入统计传 leafOnly=false。`);
        if (p?.subCategory && !rows.length) notes.push(`子系统过滤"${p.subCategory}"在本次结果里没有匹配场景；先确认 Id（resolve_subsystem_id）或换用子系统全名，不得据此说"没有配置场景"。`);
        if (!rows.length && !p?.subCategory) notes.push('本次条件没有任何场景；默认口径为 Category=30 且可见项，条件可能过窄（如 parentId 与 category 不匹配），不得据此说"没有配置场景"。');
        return {
          total: kept.length,
          returned: out.length,
          excludedParents: dropped,
          stats,
          ...(notes.length ? { notes } : {}),
          rows: out,
        };
      },
      returns: {
        total: '本次口径的场景节点数（默认不含被略去的有子节点场景；total + excludedParents = 命中行数）',
        returned: '本次返回行数（不截断，等于 total）',
        excludedParents: '因默认口径被略去的有子节点场景数；leafOnly=false 时为 0',
        stats: {
          total: '参与统计的行数（与 total 一致）',
          byCategory: '{ 分类名: 条数 }，如 { 实际地址场景: 35 }',
          byVisible: '{ 可见 / 隐藏 / (未知): 条数 }',
          bySubCategory: '可选，仅查询口径为 category=30（含默认口径）时给出：{ 子系统名 或 "(空)": 条数 }',
        },
        rows: '[{ Id, PId, Name, CategoryName, SubCategoryName, AddrId, AddrName, DeviceName, Visible, OrderNum }]',
        notes: '可选，说明空结果、叶子过滤或过滤词回落原因',
      },
    },
  ],
};
