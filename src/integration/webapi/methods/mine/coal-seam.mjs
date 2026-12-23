// ============================================================================
// 二次处理方法库 · 煤矿主数据（mine）· Mine_CoalSeam 子系统（煤层台账）
// ----------------------------------------------------------------------------
// 本文件只挂一个上游接口：/Base/Mine_CoalSeam/Query
//（group=Base.基础信息.Mine_CoalSeam，controller=煤矿相关的WebAPI，post=true，returnDes="返回所有的信息"）。
// 按"煤层台账"拆成三个动作：seam-list（列表）/ seam-detail（单层详情）/ seam-stats（数量与分组）。
// 同一控制器（Mine_CoalSeam）下的 Combobox / QueryById 暂不挂：列表已全量返回（实测 20 行），
// 详情靠本地定位即可，多放一个 url 只是多开一道视图闸门。
//
// 实测要点（2026-11-06 直连 UPSTREAM_BASE 验证，别再凭参数名猜）：
//   · 回包是 { total, nowPageTotal, pageIndex, pageCount, pageSize, rows, columns } 信封，
//     pageSize=10000，实测 20 行一次全给；rows 共 62 列（宽表，故一律白名单投影）；
//   · 真实 SQL 只有一条 where 条件：`where a.UnitId = 10002`——**不传 unitId 时上游把矿号写死成本部署
//     唯一的 10002**；传 unitId=99999 → 0 行（过滤有效）。relaUnitId 在 unitId 缺省时才有意义；
//   · **filterTxt 是死参数**：传 '10' / '麦垛山' 都照样返回 20 条，SQL 里根本没这个条件
//     （文档写的"筛选，针对煤层代码、煤层名称等"未实现）→ 关键词过滤只能在加工层本地做；
//   · minedStatusId 有效（=20 开采中 → 3 条），但 20 条里只有 3 条填了开采状态（2煤 / 6煤 / 8煤层），
//     其余 17 条 MinedStatusId=0 且 MinedStatusName=null＝未填报，**不等于"未开采"（10）**；
//   · minRecReserve / maxRecReserve 有效但对本部署无意义：GrossReserves / RecoverableReserves
//     20 条全为 0（未填报），传任何下限都直接 0 行；
//   · coalTypeId / roofTypeId / stabilityTypeId / fireTrendTypeId 传 0＝不过滤（=0 才有"未评定"这类真实项，
//     但参数层面被当缺省）；这四类都没有 resolve_* 字典工具，故在加工层按"中文名或字典 Id"本地匹配；
//   · UpCode / DownCode + UpDistance / DownDistance 是**上下相邻煤层与层间距(米)，且成对镜像**
//     （10煤 Up=9煤 13.76 ⇄ 9煤 Down=10煤 13.76）；1煤、2煤、8煤层 三条没配相邻层，
//     且台账顺序不是层位顺序，不能凭行序排"由浅到深"；
//   · 台账里 8 号煤层有两条记录：Code="8煤"（Id 33556209，Name 麦垛山煤矿_煤层_8煤）与
//     Code="8"（Id 5，Name 8煤层，LUTime 2026-04-02）—— 统计条数 ≠ 煤层个数，报数时要说明；
//   · 62 列里 16 列全空/全 0（GrossReserves、RecoverableReserves、GasReserves、RoofLith、FloorLith、
//     GasPressure、GasInitialVelocity、Sturdiness、Burst、Deep、Anglemin、Permeability、Outburst、
//     Truedensity、Surrockcoef、Decaycof），这些不投影；其余多为 1~3 条有值（见 stats 的填充说明）。
//   · 呈现走通用报表视图：seam-list 只声明 reportCode=MasterData_UnitInfo_CoalSeamInfoManager，view 由
//     core 的 publish 自动置 report-table。模板（POST /Core/Report/GetReportConfig，form/query 传 reportCode）
//     实测 57 列里只有 7 列 IsShow=true：名称 / 编码 / 平均厚度 / 倾角 / 主要煤种 / 可采储量(万吨) / 可采，
//     其余 50 列是隐藏位——含 6 个接口根本没有的旧字段名（MinThick、DipAngleMax、DiaAngleMin、CoalQuality、
//     GasSorptiona、GasSorptionb，IsShow=false 不渲染，故不必补别名）。因此列表行必须保持上游字段名原样、
//     不投影不截断：改名或裁剪会让模板列取不到值。
//
// 冷层（call_api）按 url 索引只取第一条 transform，故 seam-list 排在文件首位；
// 冷层不过 mapParams、第二参是上游声明参数名，所以 keyword / coalType 这类本地过滤参数在冷层不生效
// （scene-info 同一约定），desc/caveats 已写明，避免两通道口径被误读。
// ============================================================================
import { rowsOf, groupCount } from '../../../../domain/primitives.mjs';

const URL_SEAM = '/Base/Mine_CoalSeam/Query';
// 煤层台账报表模板（C# 端维护，TempletID 5333）：只决定呈现列，方法侧不写死组件名。
const REPORT_CODE = 'MasterData_UnitInfo_CoalSeamInfoManager';

// 详情投影 33 列（从 62 列裁剪）：身份 / 状态 / 煤质与自燃 / 厚度与倾角 / 储量 / 顶底板 / 相邻层 / 修改时间
const DETAIL_KEEP = [
  'Id', 'UnitId', 'UnitName', 'Code', 'Name',
  'CoalTypeName', 'MinedStatusName', 'RoofTypeName', 'StabilityTypeName', 'FireTrendTypeName', 'MinFireDay', 'Explosion',
  'AvgThick', 'MaxThick', 'Thickmin', 'Thick', 'DipAngle', 'CoaldustRate',
  'GrossReserves', 'RecoverableReserves',
  'RoofLith', 'FloorLith',
  'UpCode', 'UpDistance', 'DownCode', 'DownDistance',
  'Minable', 'GasContent', 'GasReserves', 'Porosity', 'Deep', 'Outburst', 'LUTime',
];

// 这几列在本台账里 0 与"没填"无法区分（储量/埋深/瓦斯 20 条全 0，厚度出现过 0），统一把 0 收成 null，
// 否则模型会把"未填报"当成"储量 0 万吨 / 厚度 0 米 / 可采"。倾角同理（20 条只有 1 条有值）。
const ZERO_AS_NULL = new Set([
  'GrossReserves', 'RecoverableReserves', 'GasReserves', 'GasContent', 'GasPressure', 'Porosity', 'Deep',
  'AvgThick', 'MaxThick', 'Thickmin', 'Thick', 'DipAngle', 'CoaldustRate', 'MinFireDay', 'Outburst',
]);

// 上游把"没填"写成 null / '' / '-'；字符串零碎空白一律 trim 掉
const cell = (k, v) => {
  if (typeof v === 'string') {
    const s = v.trim();
    return s === '' || s === '-' ? null : s;
  }
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' && v === 0 && ZERO_AS_NULL.has(k)) return null;
  return v;
};
const pickVal = (row, cols) => {
  const o = {};
  for (const c of cols) o[c] = cell(c, row?.[c]);
  return o;
};
const num = (v) => {
  // 注意：Number(null)=0、Number('')=0，不先挡住会把"未填报"读成 0（储量为 0 / 厚度 0 的假值就是这么来的）
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const norm = (v) => String(v ?? '').replace(/\s+/g, '').toLowerCase();
// 煤层代码归一：去掉"号 / 煤 / 煤层"后缀，让 "8煤""8煤层""8号煤" 都归到 8（用于发现同层重名记录）
const seamKey = (v) => norm(v).replace(/号/g, '').replace(/煤层$/, '').replace(/煤$/, '');

// 文本维度：空条件=不过滤；包含匹配（"粘煤"也能命中"不粘煤"，由调用方注意粒度）
const matchText = (want, ...vals) => {
  const w = norm(want);
  if (!w) return true;
  return vals.some((v) => norm(v).includes(w));
};
// 维度字段（煤种/稳定性/顶板/自燃倾向）：纯数字按字典 Id 精确匹配，其余按名称包含匹配
const matchDim = (want, name, id) => {
  const w = String(want ?? '').trim();
  if (!w) return true;
  if (/^\d+$/.test(w)) return String(id ?? '') === w;
  return norm(name).includes(norm(w));
};
// 开采状态中文 → 代码（与采煤工作面台账同一套：10 未开采 / 20 开采中 / 30 已采完）
const STATUS_CODE = { 未开采: '10', 待开采: '10', 开采中: '20', 在采: '20', 生产中: '20', 已采完: '30', 采完: '30' };
const statusCodes = (v) => {
  const codes = [];
  const bad = [];
  for (const t of String(v ?? '').split(/[,，、\s]+/).filter(Boolean)) {
    const c = STATUS_CODE[t] ?? (/^\d+$/.test(t) ? t : '');
    if (c) codes.push(c); else bad.push(t);
  }
  return { codes: [...new Set(codes)].join(','), bad };
};

// 全部筛选都在本地做：filterTxt 上游无效，煤种/顶板/稳定性/自燃没有字典解析工具，储量与厚度上游只有
// 储量区间参数且实测全 0。这样一处条件对 list / detail / stats 三个动作口径一致。
const applyFilters = (rows, p = {}) => {
  const kw = String(p.keyword ?? '').trim();
  // 冷层（callApi）传的是上游参数名 minedStatusId，热层是用户侧 minedStatus，两边都兜住
  const stRaw = String(p.minedStatus ?? p.minedStatusId ?? '').trim();
  // statusCodes 只认中文状态名与数字代码；认不出来的词不参与过滤（否则会被当成"查无此项"清空结果，
  // 而 notes 里又说"已忽略该过滤"，两边自相矛盾）
  const st = statusCodes(stRaw).codes ? stRaw : '';
  const minTh = num(p.minThickness);
  const maxTh = num(p.maxThickness);
  const minRs = num(p.minReserve);
  const maxRs = num(p.maxReserve);
  return rows.filter((r) => {
    if (kw && !matchText(kw, r?.Code, r?.Name)) return false;
    if (st && !matchDim(st, r?.MinedStatusName, r?.MinedStatusId)) return false;
    if (!matchDim(p.coalType, r?.CoalTypeName, r?.CoalTypeId)) return false;
    if (!matchDim(p.stability, r?.StabilityTypeName, r?.StabilityTypeId)) return false;
    if (!matchDim(p.roofType, r?.RoofTypeName, r?.RoofTypeId)) return false;
    if (!matchDim(p.fireTrend, r?.FireTrendTypeName, r?.FireTrendTypeId)) return false;
    const th = num(r?.AvgThick);
    if (minTh !== null && (th === null || th < minTh)) return false;
    if (maxTh !== null && (th === null || th > maxTh)) return false;
    const rs = num(r?.RecoverableReserves) ?? 0;
    if (minRs !== null && rs < minRs) return false;
    if (maxRs !== null && rs > maxRs) return false;
    return true;
  });
};

// 数据质量提醒（三个动作共用）：这些是实测结论，不写进 notes 就会被当成业务事实回答
const dataNotes = (rows) => {
  const notes = [];
  if (!rows.length) {
    notes.push('本次条件没有任何煤层记录：本部署台账实测共 20 条，先放宽条件（如去掉 keyword / 厚度区间）再试，不得据此说"该矿没有煤层"。');
    return notes;
  }
  const noStatus = rows.filter((r) => !cell('MinedStatusName', r?.MinedStatusName) && !num(r?.MinedStatusId)).length;
  if (noStatus) notes.push(`${noStatus}/${rows.length} 条没有开采状态（MinedStatusId=0、名称为空＝未填报），不是"未开采"（代码 10）；问到"开采中的煤层"以外的状态口径时要说明这一点。`);
  const notTested = rows.filter((r) => norm(r?.FireTrendTypeName) === '未检测').length;
  if (notTested) notes.push(`有 ${notTested} 条自燃倾向性为"未检测"（不是"不易自燃"）。`);
  const zeroReserve = rows.filter((r) => !num(r?.RecoverableReserves)).length;
  if (zeroReserve === rows.length) notes.push('可采储量 / 地质储量在本次结果里全部为 0（台账未填报），不能报成"储量为 0 万吨"；问储量需求另找储量台账类接口。');
  else if (zeroReserve) notes.push(`有 ${zeroReserve} 条可采储量为 0（未填报），做储量汇总时不要把 0 计入平均。`);
  const groups = new Map();
  for (const r of rows) {
    const k = seamKey(r?.Code);
    if (!k) continue;
    groups.set(k, [...(groups.get(k) || []), String(r?.Code)]);
  }
  const dup = [...groups.entries()].filter(([, codes]) => codes.length > 1);
  if (dup.length) {
    notes.push(`台账里同一煤层存在多条记录：${dup.map(([k, codes]) => `${k} → ${codes.join(' / ')}`).join('；')}；统计条数不等于煤层个数，报数时按记录数说明。`);
  }
  return notes;
};

export default {
  domain: 'mine',
  methods: [
    {
      action: 'seam-list',
      desc: '煤层台账列表，按报表模板 MasterData_UnitInfo_CoalSeamInfoManager 整表呈现（模板只显示 7 列：名称 / 编码 / 平均厚度 / 倾角 / 主要煤种 / 可采储量(万吨) / 可采）。'
        + '行是上游原始字段（实测 61 列，不改名、不裁剪、不截断），全量保存到 dataRef 引用的完整查询结果；回给模型的 rows 只是 ≤10 行预览，禁止按预览推算全量。'
        + '上游一次返回整份台账（本部署实测 20 条），筛选全部在加工层本地完成，total 是过滤后的记录数：keyword 匹配代码或名称，'
        + 'minedStatus（10未开采 / 20开采中 / 30已采完，也接受中文）、coalType / stability / roofType / fireTrend（中文名或字典 Id）、'
        + 'minThickness / maxThickness（按平均厚度，米）、minReserve / maxReserve（按可采储量，万吨）。'
        + '问"有哪些煤层/煤层怎么划分"用它；只问数量或分组用 seam-stats，单层详察看 seam-detail。',
      url: URL_SEAM,
      params: {
        keyword: '煤层代码或名称关键词，如"10煤""3-1"；加工层本地匹配（上游 filterTxt 实测无效）',
        minedStatus: '开采状态：10未开采 / 20开采中 / 30已采完，多个逗号分隔，也可直接写中文；注意多数记录未填报状态',
        coalType: '煤种：中文名（如"不粘煤"）或字典 Id（3014）；本部署实测只有 6煤 填了"不粘煤"',
        stability: '煤层稳定性：中文名（如"较稳定煤层"）或字典 Id（3107）；实测只有 6煤 有值',
        roofType: '顶板岩性类型：中文名（如"未评定""中等稳定"）或字典 Id（3110）',
        fireTrend: '自燃倾向性：中文名（如"容易自燃""未检测"）或字典 Id',
        minThickness: '最小平均厚度（米），按 AvgThick 过滤；AvgThick 未填报的记录会被排除',
        maxThickness: '最大平均厚度（米），按 AvgThick 过滤',
        minReserve: '最小可采储量（万吨），按 RecoverableReserves 过滤；实测 20 条全为 0，传 >0 会 0 行',
        maxReserve: '最大可采储量（万吨），按 RecoverableReserves 过滤',
        unitId: '煤矿 Id（来自 resolve_unit_id）；省略时上游把矿号写死成本部署唯一矿 10002',
      },
      caveats: [
        '上游 filterTxt 是死参数（传了不生效、SQL 里也没有该条件），本动作的 keyword 等筛选全部由加工层本地过滤，因此 total 是过滤后的条数，不是上游总数。',
        '统计条数 ≠ 煤层个数：台账里 8 号煤层有两条记录（Code 8煤 与 Code 8），本部署 20 条记录实际对应 19 个煤层编号，notes 会点名。',
        '开采状态多数未填报（仅 2煤 / 6煤 / 8煤层 为"开采中"），空值不是"未开采"；按状态过滤会把未填报的排除掉，报"未开采煤层 N 个"前必须先看 notes。',
        '储量类字段 20 条全为 0（未填报）：seam-detail / seam-stats 把 0 收成 null，seam-list 的行保留原值（报表要看台账原始数）；两种表现都不能说成"储量 0 万吨 / 厚度 0 / 不可采"。',
        'UpCode / DownCode 是上/下相邻煤层代码（UpDistance / DownDistance 为层间距，米），成对镜像；1煤、2煤、8煤层 没配相邻层，且返回顺序不是层位顺序，不能按行序排"由浅到深"。',
        '呈现走通用报表视图：只声明 reportCode，view 由 core 自动置 report-table；模板 57 列里只有 7 列 IsShow=true，其余 50 列（含 6 个接口根本没有的旧字段名 MinThick / DipAngleMax / DiaAngleMin / CoalQuality / GasSorptiona / GasSorptionb）是隐藏位，不渲染也不需要补别名。',
        '模板按原始值显示：可采储量 / 地质储量 20 条全 0，表里看到的 0 是台账未填报，不是"储量 0 万吨"。',
        '界面上的查询/刷新按钮按上游参数（filterTxt / minedStatusId / unitId）重查，keyword、厚度区间这类本地过滤不会被带回，重查结果可能比本次多；口径以本次回包的 total 为准。',
      ],
      mapParams: ({ minedStatus, unitId } = {}) => {
        const { codes } = statusCodes(minedStatus);
        return {
          filterTxt: '',
          minedStatusId: codes,
          ...(unitId ? { unitId } : {}),
        };
      },
      transform: (data, p) => {
        const rows = applyFilters(rowsOf(data), p);
        const notes = dataNotes(rows);
        const kw = String(p?.keyword ?? '').trim();
        const stText = String(p?.minedStatus ?? '').trim();
        const { bad } = statusCodes(stText);
        if (bad.length) notes.push(`minedStatus 中的 ${bad.join(' / ')} 不是已知状态名或数字代码，已忽略该项过滤；可用 10未开采 / 20开采中 / 30已采完。`);
        const mine = cell('UnitName', rows[0]?.UnitName);
        const scope = [mine, kw && `关键词：${kw}`, stText && `开采状态：${stText}`].filter(Boolean).join(' · ');
        return {
          total: rows.length,
          // 只声明模板代码，view 由 core 的 publish 统一挂 report-table（方法侧不写死组件名）
          reportCode: REPORT_CODE,
          title: `煤层台账${scope ? ` · ${scope}` : ''}`,
          ...(notes.length ? { notes } : {}),
          // 行原样透传：模板列由后端模板决定，改名/裁剪会让模板列取不到值（也不再调 0→null）
          rows: rows.map((r) => ({ ...(r || {}) })),
        };
      },
      returns: {
        total: '命中记录数（上游全量经本地过滤后的条数）',
        reportCode: '报表模板代码 MasterData_UnitInfo_CoalSeamInfoManager（决定呈现列，方法侧不写死组件名）',
        title: '随信封下发的标题（含矿名 / 关键词 / 开采状态）',
        rows: '上游原始行（61 列，字段名未改、值未改写），回给模型的只是 ≤10 行预览，完整数据可通过 dataRef 读取',
        notes: '可选，说明未填报字段、同层重名记录或空结果原因',
      },
    },
    {
      action: 'seam-detail',
      desc: '单个煤层详情（33 个关键字段，已从 62 列裁剪：Id / 所属矿 / 代码与名称 / 煤种 / 开采状态 / 顶板类型与岩性 / 稳定性 / 自燃倾向与发火期 / 煤尘爆炸性 / 厚度四件套 / 倾角 / 储量 / 上下相邻煤层与层间距 / 可采 / 瓦斯与埋深 / 修改时间）。'
        + 'seam 传煤层代码（如"10煤"）或名称（如"麦垛山煤矿_煤层_10煤"），也接受 Id；代码会去掉"号/煤/煤层"后缀再匹配，精确命中优先，只有包含匹配时 matchedBy="contains"，命中多条只回 candidates 与 note，不猜其中一条。',
      url: URL_SEAM,
      params: {
        seam: '煤层代码（"10煤"）、名称（"麦垛山煤矿_煤层_10煤"）或 Id（33556172），来自 seam-list 的 Code / Name / Id',
        unitId: '可选，煤矿 Id；同名煤层跨矿时用它消歧',
      },
      caveats: [
        '上游只有整表查询（filterTxt 无效），本动作取回全表（20 条）后本地定位，不要用它批量列煤层——批量用 seam-list。',
        '想查"8 号煤层"（seam=8）会命中 Code 8 那条记录，同时在 notes 里点名同层的另一条（Code 8煤 / 另一 Id）；两条记录字段不一致（Code 8 那条只有厚度与开采状态），要指定另一条请把 seam 换成 Id。',
        '空值一律 null 表示台账未填报：储量全矿未填、RoofLith / FloorLith / Outburst 等 20 条全空，null 不等于"无顶板/无突出危险"。',
        'Minable=0 与未填报无法区分（实测 13 条为 1、7 条为 0），不要用 Minable 判定"不可采"；可否开采需按厚度、倾角、储量另行判断。',
        'UpDistance / DownDistance 是到上/下相邻煤层的层间距（米），与相邻记录反向镜像；另一侧为 null 表示没配相邻层，不是"距离 0"。',
      ],
      // 只传 unitId，让上游回整表，再本地按代码/名称/Id 定位
      mapParams: ({ unitId } = {}) => ({ filterTxt: '', ...(unitId ? { unitId } : {}) }),
      transform: (data, p) => {
        const want = String(p?.seam ?? p?.id ?? '').trim();
        const rows = rowsOf(data);
        if (!want) {
          return { found: false, available: rows.length, note: '需要 seam（煤层代码 / 名称 / Id）；先用 seam-list 查到准确 Code 再查详情。' };
        }
        const byId = /^\d+$/.test(want) ? rows.filter((r) => String(r?.Id) === want) : [];
        const exact = rows.filter((r) => norm(r?.Code) === norm(want) || norm(r?.Name) === norm(want));
        const keyHits = exact.length ? exact : rows.filter((r) => seamKey(r?.Code) === seamKey(want));
        const hits = byId.length ? byId : keyHits.length ? keyHits : rows.filter((r) => norm(r?.Name).includes(norm(want)) || norm(r?.Code).includes(norm(want)));
        if (!hits.length) {
          return {
            found: false,
            available: rows.length,
            note: `"${want}" 在煤层台账里没有匹配（本矿共 ${rows.length} 条记录）；先用 seam-list 核对 Code，不得臆造煤层。`,
          };
        }
        if (hits.length > 1) {
          return {
            found: false,
            matched: hits.length,
            matchedBy: byId.length || exact.length ? 'exact' : 'contains',
            candidates: hits.slice(0, 5).map((r) => ({
              Id: r?.Id, Code: cell('Code', r?.Code), Name: cell('Name', r?.Name),
              MinedStatusName: cell('MinedStatusName', r?.MinedStatusName), AvgThick: cell('AvgThick', r?.AvgThick), LUTime: cell('LUTime', r?.LUTime),
            })),
            note: '命中多条（同一煤层在台账里重复建档），未取其中一条作答；请用 candidates 里的 Id 指定，或按 LUTime 选最新那条前先与用户确认。',
          };
        }
        const row = hits[0];
        const notes = dataNotes([row]);
        // 同一编号在台账里可能建了多条（实测 8煤 / 8）：精确命中就拿这一条作答，但必须把兄弟记录点名，
        // 否则会被当成该煤层的唯一台账（两条的厚度、状态、修改时间并不一致）。
        const key = seamKey(row?.Code);
        const siblings = key
          ? rows.filter((r) => String(r?.Id) !== String(row?.Id) && seamKey(r?.Code) === key)
          : [];
        if (siblings.length) {
          notes.push(`同一煤层在台账里还有 ${siblings.length} 条记录（${siblings.map((s) => `Code ${cell('Code', s?.Code)} / Id ${s?.Id} / LUTime ${cell('LUTime', s?.LUTime)}`).join('；')}），字段可能与此条不一致；要指定那一条请把 seam 换成对应 Id。`);
        }
        return {
          found: true,
          matchedBy: byId.length || exact.length ? 'exact' : 'contains',
          ...(notes.length ? { notes } : {}),
          detail: pickVal(row, DETAIL_KEEP),
        };
      },
      returns: {
        found: '是否唯一命中',
        matchedBy: 'exact 代码/名称/Id 精确命中 | contains 仅包含匹配（须在正文说明是模糊匹配到的）',
        detail: `{ ${DETAIL_KEEP.join(', ')} }`,
        candidates: '仅 found=false 且命中多条时给出，最多 5 条 { Id, Code, Name, MinedStatusName, AvgThick, LUTime }',
        notes: '可选，说明该记录未填报字段或同层重名情况',
        note: '未命中或命中多条时的原因与下一步建议',
      },
    },
    {
      action: 'seam-stats',
      desc: '煤层台账统计（不返回行数据）：total 为记录数，distinctSeam 为按代码归一去后缀后的煤层编号数（能识别同层重名），byStatus 按开采状态、byCoalType 按煤种、byStability 按稳定性、byFireTrend 按自燃倾向、byRoofType 按顶板类型、byMinable 按可采标记分组计数，另给 thickness（平均厚度 count/min/max/avg）与 filled（储量、状态等关键字段的填报条数）。'
        + '问"有几个煤层""各开采状态几个""哪种自燃倾向多"用它，不要拿 seam-list 数行数。',
      url: URL_SEAM,
      params: {
        keyword: '可选，限定统计范围的本地关键词（代码/名称）',
        minedStatus: '可选，限定开采状态（10/20/30 或中文）',
        coalType: '可选，限定煤种（中文名或字典 Id）',
        fireTrend: '可选，限定自燃倾向性（中文名或字典 Id）',
        unitId: '可选，煤矿 Id；省略时上游写死 10002',
      },
      caveats: [
        'total 是台账记录数，distinctSeam 才是煤层编号数——本部署 20 条记录对应 19 个编号（8 号煤层建了两条），报"共有几个煤层"必须用 distinctSeam 并说明同层重名。',
        'byStatus 的 "(空)" 是未填报开采状态的记录（本部署 17 条），不是"未开采"；byRoofType 的"未评定"是字典里的真实取值，不是空值。',
        'filled 给出储量为 0（未填报）的条数，用于判断"能不能报储量"：本部署地质储量 / 可采储量 20 条全为 0，不要据此回答储量。',
        '本统计只覆盖煤层台账（基础信息），不含采区、工作面、储量核算等业务数据。',
      ],
      mapParams: ({ minedStatus, unitId } = {}) => {
        const { codes } = statusCodes(minedStatus);
        return {
          filterTxt: '',
          minedStatusId: codes,
          ...(unitId ? { unitId } : {}),
        };
      },
      transform: (data, p) => {
        const rows = applyFilters(rowsOf(data), p);
        const named = rows.map((r) => ({
          ...r,
          _status: cell('MinedStatusName', r?.MinedStatusName) ?? '(空)',
          _coalType: cell('CoalTypeName', r?.CoalTypeName) ?? '(空)',
          _stability: cell('StabilityTypeName', r?.StabilityTypeName) ?? '(空)',
          _fireTrend: cell('FireTrendTypeName', r?.FireTrendTypeName) ?? '(空)',
          _roofType: cell('RoofTypeName', r?.RoofTypeName) ?? '(空)',
          _minable: num(r?.Minable) === 1 ? '可采' : num(r?.Minable) === 0 ? '0/未填' : '(空)',
        }));
        const thick = rows.map((r) => num(cell('AvgThick', r?.AvgThick))).filter((n) => n !== null);
        const sum = thick.reduce((a, b) => a + b, 0);
        const notes = dataNotes(rows);
        const { bad } = statusCodes(p?.minedStatus);
        if (bad.length) notes.push(`minedStatus 中的 ${bad.join(' / ')} 不是已知状态名或数字代码，已忽略该项过滤。`);
        return {
          total: rows.length,
          distinctSeam: new Set(rows.map((r) => seamKey(r?.Code)).filter(Boolean)).size,
          byStatus: groupCount(named, '_status'),
          byCoalType: groupCount(named, '_coalType'),
          byStability: groupCount(named, '_stability'),
          byFireTrend: groupCount(named, '_fireTrend'),
          byRoofType: groupCount(named, '_roofType'),
          byMinable: groupCount(named, '_minable'),
          thickness: thick.length
            ? { count: thick.length, min: Math.min(...thick), max: Math.max(...thick), avg: Math.round((sum / thick.length) * 100) / 100 }
            : null,
          filled: {
            minedStatus: rows.filter((r) => cell('MinedStatusName', r?.MinedStatusName)).length,
            coalType: rows.filter((r) => cell('CoalTypeName', r?.CoalTypeName)).length,
            stability: rows.filter((r) => cell('StabilityTypeName', r?.StabilityTypeName)).length,
            avgThick: thick.length,
            recoverableReserve: rows.filter((r) => num(r?.RecoverableReserves)).length,
            neighbor: rows.filter((r) => cell('UpCode', r?.UpCode) || cell('DownCode', r?.DownCode)).length,
          },
          ...(notes.length ? { notes } : {}),
        };
      },
      returns: {
        total: '台账记录数',
        distinctSeam: '煤层编号数（代码去"煤/煤层/号"后缀后去重）',
        byStatus: '{ 状态名或"(空)": 条数 }',
        byCoalType: '{ 煤种或"(空)": 条数 }',
        byStability: '{ 稳定性或"(空)": 条数 }',
        byFireTrend: '{ 自燃倾向或"(空)": 条数 }',
        byRoofType: '{ 顶板类型或"(空)": 条数 }',
        byMinable: '{ 可采 / 0未填: 条数 }',
        thickness: '{ count, min, max, avg }（平均厚度，米；仅统计已填报的）',
        filled: '{ minedStatus, coalType, stability, avgThick, recoverableReserve, neighbor } 各关键字段的填报条数',
        notes: '可选，说明未填报字段或同层重名记录',
      },
    },
  ],
};
