// ============================================================================
// 二次处理方法库 · 煤矿主数据（mine）· FaceInfo 子系统（采煤 + 掘进工作面台账）
// ----------------------------------------------------------------------------
// 本文件挂同一控制器（FaceInfo）下的两个上游接口：
//   · /MasterData/FaceInfo/GetWorkingFaceInfo（采煤工作面，post=true，returnDes=null）
//     → face-list / face-detail / face-stats
//   · /MasterData/FaceInfo/GetDrivageFaceInfo（掘进工作面，post=true，returnDes=null）
//     → drivage-face-list / drivage-face-detail / drivage-face-stats
// 两套都按"台账"拆成 列表 / 详情 / 统计，action 名在 mine 域内唯一。
//
// 实测要点（2026-11-05 直连 UPSTREAM_BASE 验证，别再凭字段名猜）：
//   · 上游 6 参里 conTxt（工作面名称模糊查）与 status（状态代码串，逗号分隔）标成必填且无默认值，
//     少传即缺参；空串 '' 是合法的"不过滤"值，故 mapParams 恒定兜底成 ''；
//   · status 只认数字代码：实测 10＝未开采、20＝开采中、30＝已采完，可逗号组合（"20,30"→16 条）。
//     传中文或乱码不报错、直接退化成"不过滤"（status=开采中 / abc 都返回全部 20 条），
//     所以中文状态名必须在加工层换代码，不能让模型直接透传；
//   · returnDes 为 null，真实回包是 { total, nowPageTotal, pageIndex, pageCount, pageSize, rows, columns }
//     信封，pageSize 实测 10000——一次返回整份台账，total 可直接当"工作面总数"用；
//   · rows 实测 92 列，故一律白名单投影。其中 AvgWaterInFlow / MinFireDay1 / CoalDustLevel 对全部行
//     是同一个值（mcm 矿级联表字段），不代表单个工作面属性，不暴露；MaxBedrockThick / MinBedrockThick /
//     MaxMineDepth / MinMineDepth / BracketModel / BracketDia / CuttingDepth 实测全空，也不暴露；
//   · unitId / addrId / miningTechTypeId / supportModeId 过滤实测有效（unitId=99999→0 行），但本部署
//     只有 unitId=10002 一个矿；miningTechTypeId / supportModeId 要字典 Id，暂不进参数面；
//   · 有两列的名字与业务含义对不上，按业务口径强制约定，不得按英文直译：
//     DipAngle ＝ 煤层倾角；DigFaceType ＝ 工作面倾角（简称倾角）。
//     DigFaceType 里的 Dig/DigFace 指回采工作面（digging face），不是"掘进面类型"或"工作面分类"；
//     回答一律写成"工作面倾角（简称倾角）"，不要译成"挖掘面类型/采掘类型"；
//   · 名称存在近似重名（"130608工作面"与"130608综采工作面"并存），按名称定位必须精确匹配优先；
//   · 若干字段空值占比高（MineAreaName 9/20、CoalCode 10/20），空 ≠ 无，不得反推。
//
// 掘进工作面（GetDrivageFaceInfo）实测要点（2026-11-06 直连 UPSTREAM_BASE 验证）：
//   · 参数 conTxt（名称模糊）/ addrId / supportModeId / unitId 实测全部有效（conTxt=11N → 5 条、
//     边界巷 → 1 条、ZZZ不存在 → 0；addrId=200177 → 1；supportModeId=50 → 2；unitId=99999 → 0）。
//     **上游没有状态参数**，状态筛选只能在加工层本地做；conTxt 必填无默认，空串＝不过滤；
//   · 回包是 Data 信封（total/nowPageTotal/pageIndex/pageCount/pageSize=10000/rows/columns），
//     实测 15 行 41 列，一次全给；**SQL 里 WHERE dt.UnitId = 10002 是写死的默认矿号**（不传 unitId 时）；
//   · 41 列里有三对重复列（Id/DriFaceId、Code/DriCode、Name/DriName），只用前者；
//   · **DrivageLength 是 SQL 计算列**：IIF(DesignLength>=RemainLength, DesignLength-RemainLength,
//     台账 dt.DrivageLength)——有实时剩余长度就按差值算，否则回退台账原值；台账原值被挤到
//     DrivageLength1（重复列改名），两者可能不一致，不能把 DrivageLength 当纯填报值；
//   · RemainLength 是实时量：PT_Actual 里 AddrId=本面、TypeId=35 的最近一条 PValue（米），
//     实测 15 条只有 11 条有值，空 ≠ 剩余 0；
//   · StatusId 实测 1未掘进 / 2掘进中 / 3已完工（7/7/1），StatusName 来自字典 3023；
//     工艺 3013（10炮掘 / 30综掘 / 40智能综掘，3 条未填）、支护 3016（13 条未填）、
//     巷道类型 3022（煤巷/岩巷/半煤岩巷，5 条未填）、断面形状 7001（12 条未填）、
//     基础类型 7003（304掘进工作面 / 306其它，7 条未填）；
//   · 无区分度字段：IsWaterInfusion / HasAutoSpray 15 条全 false、HasDrawingSpray / HasDustCollector
//     15 条全 true、AbsoluteGas 14 条空、RelativeGas 全空、DrillTypeId 全 102——不用于筛选；
//   · 岩性列出现 "''粉砂岩''"（带两层单引号的脏值）与 "-"，一律归一成 null；
//   · 台账存在结束日期早于开始日期的记录（1 条 2024-07-18 < 2024-08-16），不能直接算工期；
//   · **没有报表模板**：MasterData_UnitInfo_* 系列候选（DrivageFaceInfoManager / DrivageFaceManager /
//     DriFaceInfoManager / FaceInfoManager 等）实测全部回 "没有查询到定义数据"，采煤工作面台账同样没有，
//     故两个列表都不声明 reportCode，走投影列表呈现（模板在 C# 端补建后才谈 reportCode）。
//
// 冷层（call_api）按 url 索引只取第一条 transform，故 face-list 必须排在本文件首位（drivage 系列在另一 url 下，
// 互不影响）；冷层不过 mapParams、第二参是上游声明参数名（conTxt / addrId / supportModeId / unitId），
// 所以 status / tech / siteType / supportMode 这类本地过滤参数在冷层不生效。
// ============================================================================
import { rowsOf, groupCount } from '../../../../domain/primitives.mjs';

const URL_FACE = '/MasterData/FaceInfo/GetWorkingFaceInfo';
const LIST_CAP = 50;

// 列表投影 12 列：身份 / 状态 / 采区煤层 / 几何尺寸 / 工艺 / 开采起止
const LIST_KEEP = [
  'Name', 'StatusName', 'MineAreaName', 'CoalCode',
  'WorkingLength', 'StrikeLength', 'MineHeight', 'MiningProgress',
  'MineTechTypeName', 'SupportModeName', 'BeginTime', 'EndTime',
];

// 详情投影 44 列（从 92 列裁剪）：平台内部 ID / 状态采区 / 煤层与煤质 / 倾角 / 尺寸 / 工艺支护 / 顶底板 /
// 瓦斯与突出危险性 / 开采起止。ID 两列留着是为了后续按地址或面 Id 追查其他域的数据。
// 倾角两列并列放置，含义固定：DipAngle＝煤层倾角，DigFaceType＝工作面倾角（简称倾角）。
const DETAIL_KEEP = [
  'WorkingFaceId', 'AddrId', 'Name', 'Code', 'StatusName', 'MineAreaName',
  'CoalCode', 'CoalTypeName', 'AvgThick', 'DipAngle', 'DigFaceType', 'Minable', 'MinedStatusName',
  'StabilityTypeName', 'FireTrendTypeName',
  'WorkingLength', 'StrikeLength', 'MineHeight', 'MiningProgress', 'WorkWind', 'RemainLength', 'RecoveryRate',
  'MineTechTypeName', 'SupportModeName', 'MineMethodName', 'VentilateTypeName', 'GoafManageName',
  'MiningCycleMode', 'IsRegular',
  'RoofLith', 'FloorLith', 'RoofTypeName',
  'AbsoluteGas', 'RelativeGas', 'OriGasContent',
  'HasOutburstRisk', 'HasRockBurstRisk', 'HasWaterGushingoutRisk', 'IsWaterInfusion', 'SprayPressure',
  'HydrogeologicalName',
  'BeginTime', 'PlanEndTime', 'EndTime',
];

// 上游把"没填"写成 null / '' / '-' 三种，岩性列还出现过字符串 '0'，统一成 null，
// 免得模型把占位符读成岩性或数值；数值型 0 是真实值，保留。
const val = (v) => {
  if (typeof v !== 'string') return v ?? null;
  const s = v.trim();
  return s === '' || s === '-' || s === '0' ? null : s;
};

const pickVal = (row, cols) => {
  const o = {};
  for (const k of cols) o[k] = val(row?.[k]);
  return o;
};

// 投影 + 行数上限（不用 primitives.project：这里要连带 val 归一，否则 "已 采完" 这类前后空格会原样漏出去）
const capRows = (rows, cols, cap = LIST_CAP) => {
  const out = rows.slice(0, cap).map((r) => pickVal(r, cols));
  return { total: rows.length, returned: out.length, truncated: rows.length > cap, rows: out };
};

// 分组计数前先规整：上游个别列值带前后空格（实测出现过 "综采" / " 综采" 这类差异），不 trim 会把同一状态
// 拆成两组；空串则置成 undefined，让 groupCount 归到 "(空)"，否则会出现一个名为 "" 的分组。
const statRows = (rows, keys) => rows.map((r) => {
  const o = { ...r };
  for (const k of keys) {
    if (typeof o[k] !== 'string') continue;
    const s = o[k].trim();
    o[k] = s === '' ? undefined : s;
  }
  return o;
});

// status 中文名 → 代码（实测字典：10 未开采 / 20 开采中 / 30 已采完）。未识别的词单独回传，
// 由 transform 写进 notes，避免"传了筛选条件却静默返回全量"。
const STATUS_CODE = {
  未开采: '10', 待开采: '10',
  开采中: '20', 在采: '20', 生产中: '20',
  已采完: '30', 采完: '30',
};
const statusCodes = (v) => {
  const codes = [];
  const bad = [];
  for (const t of String(v ?? '').split(/[,，、\s]+/).filter(Boolean)) {
    const c = STATUS_CODE[t] ?? (/^\d+$/.test(t) ? t : '');
    if (c) codes.push(c); else bad.push(t);
  }
  return { codes: [...new Set(codes)].join(','), bad };
};

// 名称归一：去空白、忽略大小写，让"130608 工作面"也能对上"130608工作面"
const norm = (v) => String(v ?? '').replace(/\s+/g, '').toLowerCase();

// 文本维度：空条件＝不过滤；包含匹配（"综掘"也会命中"智能综掘"，由调用方注意粒度）
const matchText = (want, ...vals) => {
  const w = norm(want);
  if (!w) return true;
  return vals.some((v) => norm(v).includes(w));
};
// 维度字段（工艺 / 巷道类型 / 支护）：纯数字按字典 Id 精确匹配，其余按名称包含匹配
const matchDim = (want, name, id) => {
  const w = String(want ?? '').trim();
  if (!w) return true;
  if (/^\d+$/.test(w)) return String(id ?? '') === w;
  return norm(name).includes(norm(w));
};

// ===== 掘进工作面台账（同控制器另一接口，独立 url）=====
const URL_DRIVAGE = '/MasterData/FaceInfo/GetDrivageFaceInfo';

// 列表投影 12 列：名称 / 状态 / 工艺与支护 / 巷道类型 / 设计·已掘·剩余 / 风量 / 起止
const DRIVAGE_LIST_KEEP = [
  'Name', 'StatusName', 'DrivageTechTypeName', 'SupportModeName', 'SiteTypeName', 'BasicTypeName',
  'DesignLength', 'DrivageLength', 'RemainLength', 'WorkWind', 'BeginDate', 'EndDate',
];
// 详情投影 26 列（从 41 列裁剪）：Id/Code/Name 只留一套（上游另有 DriFaceId/DriCode/DriName 三列同值）；
// 掘进长度保留计算列 DrivageLength 与台账原值 DrivageLength1 两列，两者可能不一致。
const DRIVAGE_DETAIL_KEEP = [
  'Id', 'AddrId', 'Code', 'Name', 'UnitId', 'StatusName',
  'DrivageTechTypeName', 'SupportModeName', 'SiteTypeName', 'RoadwaySectionName', 'BasicTypeName',
  'DesignLength', 'DrivageLength', 'DrivageLength1', 'RemainLength', 'WorkWind',
  'RoofLith', 'FloorLith', 'SprayPressureName',
  'IsWaterInfusion', 'HasAutoSpray', 'HasDrawingSpray', 'HasDustCollector',
  'CoalSeamId', 'BeginDate', 'EndDate',
];

// 掘进状态中文名 → StatusId（实测 1 未掘进 / 2 掘进中 / 3 已完工）；上游没有状态参数，只能本地过滤
const DRIVAGE_STATUS_CODE = {
  未掘进: '1', 待掘进: '1', 未开工: '1',
  掘进中: '2', 在掘: '2', 施工中: '2',
  已完工: '3', 完工: '3', 已完成: '3',
};
const codesOf = (dict, v) => {
  const codes = [];
  const bad = [];
  for (const t of String(v ?? '').split(/[,，、\s]+/).filter(Boolean)) {
    const c = dict[t] ?? (/^\d+$/.test(t) ? t : '');
    if (c) codes.push(c); else bad.push(t);
  }
  return { codes: [...new Set(codes)], bad };
};

// 掘进台账脏值：'' / '-' / "''粉砂岩''"（两层单引号）都算未填；DrivageLength1 的 0 是台账未填
const drivageCell = (k, v) => {
  const s = val(v);
  if (typeof s !== 'string') return s;
  const t = s.startsWith("''") && s.endsWith("''") && s.length > 4 ? s.slice(2, -2).trim() : s;
  return t === '' ? null : t;
};
const drivagePick = (row, cols) => {
  const o = {};
  for (const k of cols) {
    const v = drivageCell(k, row?.[k]);
    o[k] = k === 'DrivageLength1' && v === 0 ? null : v;
  }
  return o;
};

// 本地筛选：上游只有 conTxt / addrId / supportModeId / unitId 四个参数，其余维度都在这里过滤
const drivageFilter = (rows, p = {}) => {
  const kw = String(p.keyword ?? p.conTxt ?? '').trim();
  const { codes } = codesOf(DRIVAGE_STATUS_CODE, p.status ?? p.statusId);
  return rows.filter((r) => {
    if (kw && !matchText(kw, r?.Name, r?.Code)) return false; // 上游 conTxt 已筛一层，这里只兼容名称/编号两种叫法
    if (codes.length && !codes.includes(String(r?.StatusId ?? ''))) return false;
    if (!matchDim(p.tech, r?.DrivageTechTypeName, r?.DrivageTechTypeId)) return false;
    if (!matchDim(p.siteType, r?.SiteTypeName, r?.SiteTypeId)) return false;
    if (!matchDim(p.supportMode, r?.SupportModeName, r?.SupportModeId)) return false;
    return true;
  });
};

const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const sumOf = (rows, k) => {
  let count = 0;
  let sum = 0;
  for (const r of rows) {
    const n = numOrNull(r?.[k]);
    if (n !== null) { count += 1; sum += n; }
  }
  return { count, sum: Math.round(sum * 100) / 100 };
};

// 维度过滤是包含匹配（"综掘"会命中也"智能综掘"），结果里混进了同类别的其他取值时必须点名
const drivageDimNotes = (rows, p) => {
  const notes = [];
  const one = (label, want, vals) => {
    const w = String(want ?? '').trim();
    if (!w || /^\d+$/.test(w)) return; // 字典 Id 是精确匹配，不会串类
    const names = [...new Set(vals.filter(Boolean))];
    const extra = names.filter((n) => norm(n) !== norm(w));
    if (extra.length) notes.push(`${label}=${w} 是包含匹配，结果里还含 ${extra.join(' / ')}（共 ${names.length} 种取值）；只要精确的那一类请改用字典 Id。`);
  };
  one('tech', p?.tech, rows.map((r) => r?.DrivageTechTypeName));
  one('siteType', p?.siteType, rows.map((r) => r?.SiteTypeName));
  one('supportMode', p?.supportMode, rows.map((r) => r?.SupportModeName));
  return notes;
};

// 掘进台账数据质量提醒（列表/详情/统计共用）：不写出来就会被当成业务事实
const drivageNotes = (rows) => {
  const notes = [];
  if (!rows.length) {
    notes.push('本次条件没有掘进工作面：本部署台账实测共 15 条，先放宽条件（去掉 status / 工艺 / 支护过滤）再试，不得据此说"该矿没有掘进工作面"。');
    return notes;
  }
  const noRemain = rows.filter((r) => numOrNull(r?.RemainLength) === null).length;
  if (noRemain) notes.push(`${noRemain}/${rows.length} 条没有剩余长度（PT_Actual 里 TypeId=35 无实测值）：空不等于剩余 0，也不能用"设计长-已掘长"反推。`);
  const badDate = rows.filter((r) => r?.BeginDate && r?.EndDate && String(r.EndDate) < String(r.BeginDate)).length;
  if (badDate) notes.push(`有 ${badDate} 条结束日期早于开始日期（台账录错，实测 2024-07-18 < 2024-08-16 这类），不要用这两个日期算工期。`);
  const noTech = rows.filter((r) => !drivageCell('DrivageTechTypeName', r?.DrivageTechTypeName)).length;
  if (noTech) notes.push(`${noTech}/${rows.length} 条没有掘进工艺（DrivageTechTypeId 未填），按工艺分组/报数时这些面归不进任何工艺。`);
  return notes;
};

export default {
  domain: 'mine',
  methods: [
    {
      action: 'face-list',
      desc: '采煤工作面台账列表（名称/状态/采区/煤层/面长/走向长/采高/循环进度/采煤工艺/支护方式/开采起止，12 列投影）。'
        + 'keyword 模糊匹配工作面名称，status 按状态过滤（10未开采 / 20开采中 / 30已采完，可逗号组合，也接受中文状态名），省略则全部。'
        + '上游一次返回整份台账，total 即工作面总数；truncated:true 须收窄条件。只问"有多少面/各状态几个"请用 face-stats，不要数列表行数。',
      url: URL_FACE,
      params: {
        keyword: '工作面名称关键词，如"130608""综采"；省略返回全部',
        status: '状态过滤：代码 10未开采 / 20开采中 / 30已采完，多个逗号分隔（如"20,30"）；也可直接写中文状态名，由加工层换算。省略＝全部状态',
        unitId: '煤矿 Id（来自 resolve_unit_id），省略＝上游默认范围；本部署只有 10002 一个矿',
        addrId: '工作面地址 Id（Mine_Address.Id，来自 resolve_address_id）；一般用 keyword 就够，不必传',
        includeIdentity: '可选 true：增加工作面地址 AddrId 和编码 Code，可与 includePressureDetails 同时使用',
        includePressureDetails: '可选 true：供矿压分析导出同一工作面的地址、顶底板岩性、通风方式及顶板类型；不改变默认列表列集',
      },
      caveats: [
        'status 上游只认数字代码，且传中文/乱码不报错而是退化成"不过滤"（实测返回全量）。本动作已在加工层做中文换算，notes 里出现"已忽略"时说明该词没换算成代码，那一次的条数不是按状态筛出的结果。',
        '名称实测存在近似重名（"130608工作面"与"130608综采工作面"并存），按名称报数或定位单面前，先用 total 与返回的 Name 核对，不要按前缀就当同一个面。',
        '采区/煤层/状态细项空值占比高（MineAreaName 9/20、CoalCode 10/20），空表示未填报，既不等于"无"也不等于"其他"；StatusDId 语义未验证，不暴露也不要引用。',
        '本接口不含产量、进尺等实时量：DailyOutput / Distribution / Sectional 仅 5/20 行有值且与实时生产统计不同源，不要当产量口径回答。',
      ],
      // conTxt / status 上游必填无默认值，恒定占位；空串即"不过滤"
      mapParams: ({ keyword, status, unitId, addrId } = {}) => ({
        conTxt: keyword || '',
        status: statusCodes(status).codes,
        ...(unitId ? { unitId } : {}),
        ...(addrId ? { addrId } : {}),
      }),
      transform: (data, p, meta) => {
        const rows = rowsOf(data);
        const identity = p?.includeIdentity === true;
        const pressure = p?.includePressureDetails === true;
        const columns = [...LIST_KEEP];
        if (identity || pressure) columns.push('AddrId');
        if (pressure) columns.push('RoofLith', 'FloorLith', 'VentilateTypeName', 'RoofTypeName');
        if (identity) columns.push('Code');
        const base = capRows(rows, columns);
        if (identity && !Array.isArray(data)) {
          const total = data?.total;
          if (!Array.isArray(data?.rows) || !/^\d+$/.test(String(total)) || !Number.isSafeInteger(Number(total))) {
            return { error: 'invalid_upstream_response', message: '工作面台账的行列表或总数无效' };
          }
          base.total = Number(total);
          base.truncated ||= base.total !== rows.length || Number(data.pageCount) > 1;
        }
        if (identity && meta?.missingSourceTable === true) base.truncated = true;
        const notes = [];
        // 第二参在热层是用户侧参数（registry），在冷层是上游声明参数（callApi）；status 两边同名，
        // keyword / conTxt 不同名，故只在列表这里读 status 即可。
        const { bad } = statusCodes(p?.status);
        if (bad.length) notes.push(`status 中的 ${bad.join(' / ')} 不是已知状态名或数字代码，已忽略该项过滤；可用 10未开采 / 20开采中 / 30已采完。`);
        if (!rows.length) notes.push('上游返回 0 条：本部署台账里没有符合该条件的工作面，换关键词或去掉状态过滤再试，不得据此推断"该矿无工作面"。');
        return notes.length ? { ...base, notes } : base;
      },
      returns: {
        total: '命中工作面总数（上游全量，不受行数上限影响）',
        returned: '本次返回行数（上限 50）',
        truncated: '是否因上限截断',
        rows: `[{ ${LIST_KEEP.join(', ')} }]；includeIdentity:true 时增加 AddrId 和 Code`,
        notes: '可选，说明过滤词被忽略或结果为空的原因',
      },
    },
    {
      action: 'face-detail',
      desc: '单个采煤工作面详情（44 个关键字段，已从 92 列裁剪：平台内部 Id、状态与采区、煤层与煤质、煤层倾角与工作面倾角、几何尺寸、采煤工艺与支护、顶底板岩性、瓦斯与突出危险性、开采起止）。'
        + 'name 取 face-list 返回的准确 Name（也接受工作面编号 Code）；精确匹配优先，只有包含匹配时 matchedBy="contains"，命中多条则只回 candidates 与 note，不猜其中一条，须换更完整的名称或补 unitId。',
      url: URL_FACE,
      params: {
        name: '工作面名称，来自 face-list 的 Name（如"130608工作面"）；也接受工作面编号 Code（如"130608"）',
        unitId: '可选，煤矿 Id；同名工作面跨矿时用它消歧',
      },
      caveats: [
        '上游只提供名称模糊查询（conTxt），没有按面 Id 取单条的参数；本动作用名称收窄后本地精确匹配，命中多条时只回候选，不要拿其中一条当答案。',
        '空值一律回 null 表示未填报，不等于"否"或 0：HasOutburstRisk 等布尔项为 false 才是明确的"否"。',
        'RecoveryRate 实测两种量纲并存（95 表示 95%，0.95 也表示 95%），引用前先看量级，不要混算。',
        '倾角两列含义固定，不许按英文直译：DipAngle＝煤层倾角，DigFaceType＝工作面倾角（简称倾角）。DigFaceType 的 DigFace 指回采工作面，别译成"掘进面类型/挖掘面类型"；若该列回的是字典代码而非名称，按原值报并说明是代码，不要自行翻成"缓倾斜/急倾斜"。',
        '岩性/岩层名称上游会给 "-" 或 "0" 之类占位符，已统一成 null；RoofLith / FloorLith 为 null 时不得写成"无顶板"。',
      ],
      mapParams: ({ name, unitId } = {}) => ({
        conTxt: name || '',
        status: '',
        ...(unitId ? { unitId } : {}),
      }),
      transform: (data, p) => {
        // 热层第二参是用户侧 name，冷层是上游 conTxt，两个名字都要兜住
        const want = norm(p?.name ?? p?.conTxt);
        const rows = rowsOf(data);
        if (!want) {
          return { found: false, note: '需要 name（工作面名称）；先用 face-list 查到准确 Name 再查详情。', available: rows.length };
        }
        const exact = rows.filter((r) => norm(r?.Name) === want || norm(r?.Code) === want);
        const hits = exact.length ? exact : rows.filter((r) => norm(r?.Name).includes(want));
        if (!hits.length) {
          return {
            found: false,
            note: `名称"${p?.name ?? p?.conTxt}"在工作面台账里没有匹配（上游返回 0 条）；先 face-list 用 keyword 确认名称，不得臆造工作面。`,
          };
        }
        if (hits.length > 1) {
          return {
            found: false,
            matched: hits.length,
            matchedBy: exact.length ? 'exact' : 'contains',
            candidates: hits.slice(0, 5).map((r) => ({
              Name: val(r?.Name), Code: val(r?.Code), StatusName: val(r?.StatusName), MineAreaName: val(r?.MineAreaName),
            })),
            note: '命中多条，未取其中一条作答；请用更完整的工作面名称（含"综采"等后缀差异）或补 unitId 再查。',
          };
        }
        return {
          found: true,
          matchedBy: exact.length ? 'exact' : 'contains',
          detail: pickVal(hits[0], DETAIL_KEEP),
        };
      },
      returns: {
        found: '是否唯一命中',
        matchedBy: 'exact 名称/编号精确命中 | contains 仅包含匹配（须在正文说明是模糊匹配到的）',
        detail: `{ ${DETAIL_KEEP.join(', ')} }`,
        candidates: '仅 found=false 且命中多条时给出，最多 5 条 { Name, Code, StatusName, MineAreaName }',
        note: '未命中或命中多条时的原因与下一步建议',
      },
    },
    {
      action: 'face-stats',
      desc: '采煤工作面数量统计：total 为工作面总数，byStatus 按状态、byArea 按采区、byTech 按采煤工艺分组计数（不返回行数据）。'
        + '问"有多少工作面""各状态几个""哪个采区几个面"优先用它，不要拿 face-list 数行数；keyword / unitId 可限定统计范围。',
      url: URL_FACE,
      params: {
        keyword: '可选，按工作面名称关键词限定统计范围；省略统计全部',
        unitId: '可选，煤矿 Id（来自 resolve_unit_id）；省略＝上游默认范围',
      },
      caveats: [
        'byArea / byTech 里的 "(空)" 是台账未填该字段的工作面条数，不是"其他采区/其他工艺"，报分项时要说明这一点。',
        'byStatus 来自 StatusName，与 status 过滤的代码一一对应（10未开采 / 20开采中 / 30已采完）；同一名前缀的近似重名面在计数里各算一条，报"共 N 个面"时不要合并。',
        '本统计只覆盖采煤工作面台账，不含掘进工作面；用户问"掘进面"时如实说明本域未接入该台账。',
      ],
      // 统计不需要状态过滤（byStatus 已按状态分组），keyword 仍映射到必填的 conTxt
      mapParams: ({ keyword, unitId } = {}) => ({
        conTxt: keyword || '',
        status: '',
        ...(unitId ? { unitId } : {}),
      }),
      transform: (data) => {
        const rows = statRows(rowsOf(data), ['StatusName', 'MineAreaName', 'MineTechTypeName']);
        return {
          total: rows.length,
          byStatus: groupCount(rows, 'StatusName'),
          byArea: groupCount(rows, 'MineAreaName'),
          byTech: groupCount(rows, 'MineTechTypeName'),
        };
      },
      returns: {
        total: '工作面总数',
        byStatus: '{ 状态名: 条数 }',
        byArea: '{ 采区名或"(空)": 条数 }',
        byTech: '{ 采煤工艺名或"(空)": 条数 }',
      },
    },
    // ===== 掘进工作面台账（/MasterData/FaceInfo/GetDrivageFaceInfo）=====
    {
      action: 'drivage-face-list',
      desc: '掘进工作面台账列表（名称/状态/掘进工艺/支护方式/巷道类型/基础类型/设计长度/已掘长度/剩余长度/风量/起止日期，12 列投影）。'
        + 'keyword 模糊匹配名称（上游 conTxt，实测有效）；status 按状态过滤（1未掘进 / 2掘进中 / 3已完工，也接受中文，由加工层本地换算——上游没有状态参数）；'
        + 'tech / siteType / supportMode 分别按掘进工艺、巷道类型、支护方式过滤（中文名或字典 Id，本地匹配）。'
        + '上游一次返回整份台账（本部署实测 15 条），total 即过滤后的面数；truncated:true 须收窄条件。只问数量或分组请用 drivage-face-stats，不要数列表行数。',
      url: URL_DRIVAGE,
      params: {
        keyword: '工作面名称关键词，如"11N采区""130605"（上游 conTxt 模糊匹配，实测有效）；省略返回全部',
        status: '状态过滤：1未掘进 / 2掘进中 / 3已完工，多个逗号分隔（如"2,3"）；也可直接写中文；省略＝全部',
        tech: '掘进工艺：中文名（如"综掘""炮掘""智能综掘"）或字典 Id（3013）；未填工艺的记录不命中',
        siteType: '巷道类型：中文名（煤巷 / 岩巷 / 半煤岩巷）或字典 Id（3022）',
        supportMode: '巷道支护方式：中文名（如"锚索网网支护"）或字典 Id（3016）；本部署 15 条里 13 条未填',
        addrId: '工作面地址 Id（Mine_Address.Id）；一般用 keyword 就够，不必传',
        unitId: '煤矿 Id（来自 resolve_unit_id）；省略时上游把矿号写死成本部署唯一矿 10002',
      },
      caveats: [
        'DrivageLength（已掘长度）是上游 SQL 计算列 IIF(DesignLength>=RemainLength, DesignLength-RemainLength, 台账 DrivageLength)：有实时剩余长度就按差值算，否则回退台账填报值；台账原值在详情里叫 DrivageLength1，两者可能不一致，不能当纯填报值引用。',
        'RemainLength（剩余长度）是实时量（PT_Actual 中 AddrId=本面、TypeId=35 的最新 PValue，米），本部署 15 条里 11 条有值；空 ≠ 剩余 0，也不能用"设计-已掘"反推。',
        'status / tech / siteType / supportMode 四个维度都在加工层本地过滤（上游参数只有 conTxt/addrId/supportModeId/unitId），因此 total 是过滤后条数；冷层 call_api 直查该 url 时这几个参数不生效。',
        '工艺 / 支护 / 巷道类型 / 断面形状 / 基础类型大量未填（支护 13/15 空、断面 12/15 空、巷道类型 5/15 空），空＝未填报，不是"其它"；按这些维度报数前先看 notes。',
        '本台账没有报表模板（MasterData_UnitInfo_* 系列候选实测均为"没有查询到定义数据"），界面按投影列表呈现，不是模板渲染表。',
        'IsWaterInfusion / HasAutoSpray 全 false、HasDrawingSpray / HasDustCollector 全 true、AbsoluteGas 14 条空——无区分度，不能拿它们筛"有除尘/无注水"的工作面。',
      ],
      mapParams: ({ keyword, addrId, unitId } = {}) => ({
        conTxt: keyword || '',
        ...(addrId ? { addrId } : {}),
        ...(unitId ? { unitId } : {}),
      }),
      transform: (data, p) => {
        const all = rowsOf(data);
        const rows = drivageFilter(all, p);
        const notes = drivageNotes(rows);
        notes.push(...drivageDimNotes(rows, p));
        const { bad } = codesOf(DRIVAGE_STATUS_CODE, p?.status ?? p?.statusId);
        if (bad.length) notes.unshift(`status 中的 ${bad.join(' / ')} 不是已知状态名或数字代码，已忽略该项过滤；可用 1未掘进 / 2掘进中 / 3已完工。`);
        const out = rows.slice(0, LIST_CAP).map((r) => drivagePick(r, DRIVAGE_LIST_KEEP));
        const base = {
          total: rows.length,
          upstreamTotal: all.length,
          returned: out.length,
          truncated: rows.length > LIST_CAP,
          rows: out,
        };
        return notes.length ? { ...base, notes } : base;
      },
      returns: {
        total: '命中掘进工作面数（上游全量经本地过滤后的条数）',
        upstreamTotal: '上游本次返回的总条数（未过滤；本部署整份台账 15 条）',
        returned: '本次返回行数（上限 50）',
        truncated: '是否因上限截断',
        rows: `[{ ${DRIVAGE_LIST_KEEP.join(', ')} }]`,
        notes: '可选，说明未填报字段、日期录错或空结果原因',
      },
    },
    {
      action: 'drivage-face-detail',
      desc: '单个掘进工作面详情（26 个字段，已从 41 列裁剪：Id / 地址 Id / 编号与名称 / 状态 / 工艺与支护 / 巷道类型与断面 / 设计·已掘·剩余长度 / 风量 / 顶底板岩性 / 降尘与注水 / 所属煤层 Id / 起止日期）。'
        + 'name 取 drivage-face-list 返回的准确 Name（也接受编号 Code 或 Id）；精确匹配优先，只有包含匹配时 matchedBy="contains"，命中多条只回 candidates 与 note，不猜其中一条。',
      url: URL_DRIVAGE,
      params: {
        name: '掘进工作面名称，来自 drivage-face-list 的 Name（如"11N采区边界巷I"）；也接受编号 Code 或 Id',
        unitId: '可选，煤矿 Id；同名工作面跨矿时用它消歧',
      },
      caveats: [
        '上游只有名称模糊查询（conTxt），没有按面 Id 取单条的参数；本动作取回整份台账（15 条）后本地定位，不要用它批量列工作面——批量用 drivage-face-list。',
        '已掘长度有两个口径：DrivageLength 为计算列（设计-实时剩余，无实时剩余时回退台账值），DrivageLength1 为台账填报原值（0 已归为 null＝未填）；报"已掘多少米"前先说明用的是哪个口径。',
        'RemainLength 为 null 表示没有实时剩余长度（PT_Actual TypeId=35 无值），不是剩余 0；EndDate 早于 BeginDate 的记录是台账录错，别拿来算工期。',
        'CoalSeamId 是煤层台账的记录 Id，本接口不返回煤层名称；要煤层名请把它交给煤域 seam-detail 按 Id 查，不要按数字猜煤层。',
        'IsWaterInfusion / HasAutoSpray / HasDrawingSpray / HasDustCollector 实测全矿同值（false/false/true/true），只能当"该面有此配置标记"，不能横向比较。',
      ],
      // 只传 unitId 拿整表，再本地按 名称 / 编号 / Id 定位（上游没有按 Id 取单条的参数）
      mapParams: ({ unitId } = {}) => ({ conTxt: '', ...(unitId ? { unitId } : {}) }),
      transform: (data, p) => {
        const want = String(p?.name ?? p?.code ?? p?.id ?? p?.conTxt ?? '').trim();
        const rows = rowsOf(data);
        if (!want) {
          return { found: false, available: rows.length, note: '需要 name（掘进工作面名称）；先用 drivage-face-list 查到准确 Name 再查详情。' };
        }
        const w = norm(want);
        const byId = /^\d+$/.test(want) ? rows.filter((r) => String(r?.Id) === want) : [];
        const exact = rows.filter((r) => norm(r?.Name) === w || norm(r?.Code) === w);
        const hits = byId.length ? byId : exact.length ? exact : rows.filter((r) => norm(r?.Name).includes(w) || norm(r?.Code).includes(w));
        if (!hits.length) {
          return {
            found: false,
            available: rows.length,
            note: `"${want}" 在掘进工作面台账里没有匹配（本矿共 ${rows.length} 条）；先用 drivage-face-list 的 keyword 确认名称，不得臆造工作面。`,
          };
        }
        if (hits.length > 1) {
          return {
            found: false,
            matched: hits.length,
            matchedBy: byId.length || exact.length ? 'exact' : 'contains',
            candidates: hits.slice(0, 5).map((r) => ({
              Id: r?.Id, Name: drivageCell('Name', r?.Name), Code: drivageCell('Code', r?.Code),
              StatusName: drivageCell('StatusName', r?.StatusName), BeginDate: r?.BeginDate,
            })),
            note: '命中多条，未取其中一条作答；请用更完整的工作面名称或直接用 candidates 里的 Id 指定。',
          };
        }
        const notes = drivageNotes([hits[0]]);
        return {
          found: true,
          matchedBy: byId.length || exact.length ? 'exact' : 'contains',
          ...(notes.length ? { notes } : {}),
          detail: drivagePick(hits[0], DRIVAGE_DETAIL_KEEP),
        };
      },
      returns: {
        found: '是否唯一命中',
        matchedBy: 'exact 名称/编号/Id 精确命中 | contains 仅包含匹配（须在正文说明是模糊匹配到的）',
        detail: `{ ${DRIVAGE_DETAIL_KEEP.join(', ')} }`,
        candidates: '仅 found=false 且命中多条时给出，最多 5 条 { Id, Name, Code, StatusName, BeginDate }',
        notes: '可选，说明未填报字段或日期录错',
        note: '未命中或命中多条时的原因与下一步建议',
      },
    },
    {
      action: 'drivage-face-stats',
      desc: '掘进工作面统计（不返回行数据）：total 为面数，byStatus 按状态、byTech 按掘进工艺、bySiteType 按巷道类型、byBasicType 按基础类型、bySupportMode 按支护方式分组计数，另给 length（设计/已掘/剩余长度的填报条数与合计，米）与 filled（关键字段填报条数）。'
        + '问"有多少掘进工作面""各状态几个""设计总进尺多少"用它，不要拿 drivage-face-list 数行数；keyword / status / tech / siteType 可限定统计范围。',
      url: URL_DRIVAGE,
      params: {
        keyword: '可选，按名称关键词限定统计范围（上游 conTxt）',
        status: '可选，状态限定：1未掘进 / 2掘进中 / 3已完工，也可写中文',
        tech: '可选，掘进工艺（中文名或字典 Id）',
        siteType: '可选，巷道类型（中文名或字典 Id）',
        unitId: '可选，煤矿 Id；省略时上游写死 10002',
      },
      caveats: [
        'length 是台账里"已填报条目的合计"，不是全矿进尺：DesignLength 15 条全有值，RemainLength 只有 11 条有值，缺的条目不参与合计（count 会写明）。',
        'DrivageLength 合计混合了两种口径（计算列 + 台账原值），要报"掘进总进尺"时应先说明它含实时剩余长度的差值；要纯台账口径得用详情里的 DrivageLength1 逐面核对。',
        'byTech / bySiteType / bySupportMode 的 "(空)" 是台账未填该字段的面数，不是"其它"；bySupportMode 本部署 13/15 为空，横向比较前先看空值。',
        '本统计只覆盖掘进工作面台账，不含采煤工作面（用 face-stats）、巷道或进尺日报。',
      ],
      mapParams: ({ keyword, unitId } = {}) => ({ conTxt: keyword || '', ...(unitId ? { unitId } : {}) }),
      transform: (data, p) => {
        const all = rowsOf(data);
        const rows = drivageFilter(all, p);
        const named = rows.map((r) => ({
          ...r,
          _status: drivageCell('StatusName', r?.StatusName) ?? '(空)',
          _tech: drivageCell('DrivageTechTypeName', r?.DrivageTechTypeName) ?? '(空)',
          _site: drivageCell('SiteTypeName', r?.SiteTypeName) ?? '(空)',
          _basic: drivageCell('BasicTypeName', r?.BasicTypeName) ?? '(空)',
          _support: drivageCell('SupportModeName', r?.SupportModeName) ?? '(空)',
        }));
        const notes = drivageNotes(rows);
        notes.push(...drivageDimNotes(rows, p));
        const { bad } = codesOf(DRIVAGE_STATUS_CODE, p?.status);
        if (bad.length) notes.push(`status 中的 ${bad.join(' / ')} 不是已知状态名或数字代码，已忽略该项过滤。`);
        return {
          total: rows.length,
          upstreamTotal: all.length,
          byStatus: groupCount(named, '_status'),
          byTech: groupCount(named, '_tech'),
          bySiteType: groupCount(named, '_site'),
          byBasicType: groupCount(named, '_basic'),
          bySupportMode: groupCount(named, '_support'),
          length: {
            design: sumOf(rows, 'DesignLength'),
            drivage: sumOf(rows, 'DrivageLength'),
            remain: sumOf(rows, 'RemainLength'),
          },
          filled: {
            status: rows.filter((r) => drivageCell('StatusName', r?.StatusName)).length,
            tech: rows.filter((r) => drivageCell('DrivageTechTypeName', r?.DrivageTechTypeName)).length,
            siteType: rows.filter((r) => drivageCell('SiteTypeName', r?.SiteTypeName)).length,
            supportMode: rows.filter((r) => drivageCell('SupportModeName', r?.SupportModeName)).length,
            remainLength: rows.filter((r) => numOrNull(r?.RemainLength) !== null).length,
            endDate: rows.filter((r) => drivageCell('EndDate', r?.EndDate)).length,
          },
          ...(notes.length ? { notes } : {}),
        };
      },
      returns: {
        total: '掘进工作面数（过滤后）',
        upstreamTotal: '上游本次返回总条数（本部署整份台账 15 条）',
        byStatus: '{ 状态名 or "(空)": 条数 }',
        byTech: '{ 掘进工艺 or "(空)": 条数 }',
        bySiteType: '{ 巷道类型 or "(空)": 条数 }',
        byBasicType: '{ 基础类型 or "(空)": 条数 }',
        bySupportMode: '{ 支护方式 or "(空)": 条数 }',
        length: '{ design: { count, sum }, drivage: { count, sum }, remain: { count, sum } }（米，仅统计已填报的）',
        filled: '{ status, tech, siteType, supportMode, remainLength, endDate } 各关键字段的填报条数',
        notes: '可选，说明未填报字段、日期录错或空结果原因',
      },
    },
  ],
};
