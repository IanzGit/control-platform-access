// ============================================================================
// WebAPI 适配器·塌缩引擎（共享内核 core，全局仅此一份）——
// 把 allWebapi.json（矿山系统导出的接口清单）变成"可检索、可调用的数据"，
// 各能力包（data-query / 将来 rag）按需投影出自己的域视图，零复制。
//
// 清单来源：最终由上游 WebAPI 运行时获取（UPSTREAM_BASE 定位，见 cordis.patch.yml 单一来源）；
//   当前读同目录 allWebapi.json 快照作为数据源——它是"被机制消费的抓取产物"，非手搓领域内容。
//
// 用法（每个专项 MCP server 启动时各建一个视图）：
//   const catalog = createCatalog({ allowedGroups: ['主数据管理', '/MasterData/'] });
//   const catalog = createCatalog({ allowUrls: coalInfoEndpoints });  // 精选模式，优先
//   // 精确放行单个 url（不按前缀，避免 GetPointInfo 连带放行 GetPointInfoList 这类同前缀接口）
//   const catalog = createCatalog({ allowedGroups: [...], exactUrls: ['/Monitor/MPoint/GetPointInfo'] });
//   // 文档清单漏登记、但实测存在的只读接口（追加进 raw，重新抓取清单也不会丢）
//   const catalog = createCatalog({ allowedGroups: [...], extraEntries: [{ url, name, group, action, post, params }] });
//
// 视图裁剪的三粒度（对应"以后逐条确认"的工作流）：
//   · allowedGroups —— 粗筛：按 GroupNames 前缀或 URL 前缀放行整个域；
//   · exactUrls     —— 精筛：按 url 全等放行（可与粗筛共存，先于粗筛/精选命中）——用在"同前缀还有同名兄弟
//                     接口（如 GetPointInfo / GetPointInfoList）只想放行其中一条"的场景，前缀放行会把兄弟
//                     一起灌进来；早期调用方用的 allowExactUrls 是同一机制，两个键合并成同一集合。
//   · allowUrls     —— 精选：显式白名单，给了就只认这些 url（忽略粗筛与精筛）。
//   · extraEntries  —— 补充：文档清单里漏登记、但实测存在的只读接口，追加进 raw 后与清单同等待遇，
//                     仍受三道只读闸门约束（不绕过纵深防御）。
//
// 数据源已预归一为 camelCase 平行结构（url/name/group/controller/action/post/returnDes/params），
//   并在生成时物理删除 IsShow=false（隐藏）与 Write 型接口。引擎仍保留的准入闸（纵深防御）：
//   ① 只读白名单：Action 前缀命中 READ_RE 才进视图；write 兜底再剔一次、动词不可判别者（other）默认排除；
//   ② call_api / fetchData 三道闸：URL 必须在视图内 → 参数按清单白名单过滤 → 必填校验；方法按 post 决定。
//   ③ 冷层回包统一加工（仅 call_api 出口）：该 url 若在 methods（二次处理方法库）里登记过 transform，直接套用
//      （同 url 多动作时默认取第一条声明，可用 action 指定，action:'raw' 强制不套用）；未登记则走通用安全网
//      compact（去全空列 → 单格长文本折叠 → 行数上限），保证任何接口都返回"可读的紧凑表"而非截断残片。
//      fetchData 不受影响，始终返回原始未加工 data（加工层要拿全量自己投影）。
// ============================================================================
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rowsOf } from '../../domain/primitives.mjs';
import { readNumberedPages } from './numbered-pages.mjs';
import { bundledCatalogFile } from './catalog-source.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 清单来源：host 层按当前用户生成的动态清单（API_CATALOG_FILE）为权威；该文件不存在 = 该用户既拉不到清单
// 也没有历史缓存（host 层三级兜底的第三级），此时才回落包内 assets/api-catalog.json（构建时预归一的只读快照）。
// 兜底路径按运行形态定位（源码 / 单文件 bundle 都能找到插件根）；定位不到时保留源码形态路径，让读取以 ENOENT 显式失败。
const FALLBACK_SOURCE = bundledCatalogFile() ?? path.resolve(__dirname, '../../../assets/api-catalog.json');
const DEFAULT_SOURCE = process.env.API_CATALOG_FILE || FALLBACK_SOURCE;
const BASE = (process.env.UPSTREAM_BASE || process.env.UPSTREAM_MASTERDATA || '').replace(/\/+$/, '');
const TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 15000);
// 鉴权注入点预留：星曜登录后 host 层按用户缓存上游 token，经 UPSTREAM_AUTH_TOKEN 注入子进程；
// 上游接口权限暂全开放，此值恒为空，注入后无需改动其余链路。
const AUTH_TOKEN = (process.env.UPSTREAM_AUTH_TOKEN || '').trim();

// 上游是 ASP.NET WebAPI 老式动作参数绑定：参数一律只从 query/form 绑定，JSON body 会被整体忽略
// （现象：POST 传了过滤条件仍返回全量）。因此 GET 走 query string、POST 走 form-urlencoded，全量接口无一例外。
const encParams = (clean) => new URLSearchParams(Object.entries(clean).map(([k, v]) => [k, typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)]));

// “视为缺失”的参数值：undefined、null、NaN、±Infinity、空数组 []、空对象 {}，以及它们的字符串形式
// （"undefined"/"null"/"NaN"/"Infinity"/"-Infinity"/"[]"/"{}"）。
// 这些都不是业务有效值，若透传（form-urlencoded 走 encParams 的 String(v) 或 JSON.stringify）会变成字面量发上游、触发 201，
// 故 invoke 白名单阶段统一剔除、当作没传该参数。
// 注意边界：空串 '' 与 false / 0，以及非空数组/对象（如 [1,2]、{a:1}）都携带真实值，一律保留不剔。
const ABSENT_STRINGS = new Set(['undefined', 'null', 'NaN', 'Infinity', '-Infinity', '[]', '{}']);
const isAbsent = (v) =>
  v === undefined || v === null ||
  (typeof v === 'number' && !Number.isFinite(v)) ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) ||
  (typeof v === 'string' && ABSENT_STRINGS.has(v.trim()));

// 清单只加载一次，多个视图共享同一份解析结果（避免每个专项各读整份大文件）
let _rawCache = null;
function loadRaw(source) {
  const key = source || DEFAULT_SOURCE;
  if (!_rawCache || _rawCache.key !== key) {
    try {
      const arr = JSON.parse(readFileSync(key, 'utf8'));
      // 空清单等同读不到，继续回落包内兜底。
      // 已到兜底源则不再递归，避免空清单源之间互相回落成死循环。
      if (Array.isArray(arr) && arr.length === 0 && key !== FALLBACK_SOURCE) return loadRaw(FALLBACK_SOURCE);
      _rawCache = { key, arr };
    }
    catch (e) {
      if (e.code === 'ENOENT' && key !== FALLBACK_SOURCE) return loadRaw(FALLBACK_SOURCE);
      throw e;
    }
  }
  return _rawCache.arr;
}

// ---- 读写判别：写类黑名单优先，读类白名单准入，其余默认排除 ----
const WRITE_RE = /^(Add|Save|Update|Modify|Del|Delete|Remove|Insert|Create|Set|Cancel|Submit|Audit|Enable|Disable|Clear|Reset|Bind|Unbind|Import|Upload|Edit|Send|Exec|Login|Logout|Do|Handle|Start|Stop|Close|Reopen)/;
// Sta 覆盖上游两种统计前缀写法（Sta* 与 Stat*），只放读语义：全库 159 条 Sta* 经下方 SUSPECT 双闸实测 0 命中。
// 注：本白名单只决定「有没有读类资格」，真正进不进视图仍由 allowedGroups 收窄；other 的剔除早于域过滤，
//     所以往 allowedGroups 补完整 url 救不了动词不在表里的接口——要放开一类只读动词只能改这里。
// Scene 只放行上游的 SceneManage_Data / SceneFunManage_Data（获取场景 / 场景菜单数据，全库 ^Scene 仅此 2 条，
//     语义均为读，前者由 methods/mine/scene-info.mjs 加工）：这类「名词短语_Data」命名不带 Get/Query 前缀，
//     不加这一项会被判成 other 而整体排除；同名的写类动作（SceneManage_Add/Del 等）仍被下方 SUSPECT 双闸挡住。
const READ_RE = /^(Get|Query|List|Find|Search|Export|Download|Is|Check|Count|View|Detail|Load|Select|Sta|Combobox|Combotree|Combo|Tree|Verify|Has|Cal|Scene|SafeMonthSta$)/;
// ---- 纵深防御（宁可错删、物理隔绝改数据可能）：动词出现在 action 任意位置、或中文名含写/控制语义 ----
//   即便清单从上游重取导致写类回潮（如 Query*控制/编辑、GroupManager_Add、Xxx_Del），运行时也一律拒绝入目录。
const SUSPECT_ACTION = /(Add|Save|Update|Modify|Del|Delete|Remove|Insert|Create|Set|Cancel|Submit|Audit|Enable|Disable|Clear|Reset|Bind|Unbind|Import|Upload|Edit|Send|Exec|Login|Logout|Do|Handle|Start|Stop|Close|Reopen)/;
const SUSPECT_NAME = /(添加|新增|增加|修改|更改|变更|删除|移除|控制|设置|设定|保存|提交|审核|审批|启用|禁用|清除|清空|重置|绑定|解绑|导入|上传|编辑|发送|执行|登录|登出|创建|取消|撤销|更新|发布|推送|写入|停止|关闭)/;

// ---- 只读例外（按 action 精确放行）----
// 少数接口的 action 文本里带 Modify/变更 这类被上面双闸命中的字样，或动词前缀不在 READ_RE 里，
// 但实测是纯读（只查台账/只查历史），无法靠改动词表放行——改动词表会连带放行一整类接口。
// 每条都必须实测确认「只读、不改数据」后再登记；命中例外时跳过下方三道闸门，直接进视图。
//   · GetPointModifyRecord                    —— 测点定义的历史版本记录（POST 但只读，必带 pointId）
//   · RealDataTransmitSubSysStatus_Data_FromRedis —— 数据采集总体状态（动词前缀 RealData 不在表里）
//   · SafeHome_StaticData_runRate             —— 安全态势最近24小时开机率（名词短语前缀 SafeHome 不在表里，
//     语义为读；本部署实测固定回业务错误，由 methods/shared/synth-analysis 加工，见其 caveats）
const READ_ONLY_EXCEPTIONS = new Set([
  'GetPointModifyRecord',
  'RealDataTransmitSubSysStatus_Data_FromRedis',
  'SafeHome_StaticData_runRate',
]);

// ---- 冷层通用安全网：没登记 transform 的接口也要给出可读紧凑表，而不是 12k 字符 JSON 残片 ----
const CELL_MAX = 120;      // 单格文本上限（大字段/嵌入 JSON 串/base64 一律折叠）
const ROW_CAP = 50;        // 行数上限，超出标 truncated:true 引导模型收窄条件
const CHAR_LIMIT = 12000;  // 加工后仍超此长度则按行数折半继续压

const clipCell = (v) => (typeof v === 'string' && v.length > CELL_MAX ? `${v.slice(0, CELL_MAX)}…` : v);

// 行数组→{total,returned,truncated,rows}（去全空列 + 折长文本 + 限行）；单对象只折长文本不丢字段
export function compact(data, { rowCap = ROW_CAP } = {}) {
  if (!Array.isArray(data) && !Array.isArray(data?.rows)) {
    if (!data || typeof data !== 'object') return data;
    const o = {};
    for (const [k, v] of Object.entries(data)) o[k] = clipCell(v);
    return o;
  }
  const rows = rowsOf(data);
  if (!rows.length) return { total: 0, returned: 0, truncated: false, rows: [] };
  const cols = [];
  for (const r of rows) for (const k of Object.keys(r || {})) if (!cols.includes(k)) cols.push(k);
  const kept = cols.filter((k) => rows.some((r) => r?.[k] !== undefined && r?.[k] !== null && r?.[k] !== ''));
  const out = rows.slice(0, rowCap).map((r) => {
    const o = {};
    for (const k of kept) o[k] = clipCell(r?.[k]);
    return o;
  });
  return { total: rows.length, returned: out.length, truncated: rows.length > rowCap, rows: out };
}

function fitLimit(value) {
  const s = JSON.stringify(value);
  if (!s || s.length <= CHAR_LIMIT) return value;
  if (!Array.isArray(value?.rows)) return { truncated: true, preview: s.slice(0, CHAR_LIMIT) };
  let n = Math.max(1, Math.floor(value.rows.length / 2));
  while (n > 5 && JSON.stringify({ ...value, rows: value.rows.slice(0, n) }).length > CHAR_LIMIT) n = Math.floor(n / 2);
  return { ...value, rows: value.rows.slice(0, n), returned: n, truncated: true };
}

// 冷层和域动作共用同一份加工及分页声明。
function indexMethods(methods) {
  const m = new Map();
  for (const g of methods || []) {
    for (const s of g?.methods || []) {
      if (!s?.url || (!s.transform && !s.pagination)) continue;
      const arr = m.get(s.url) || [];
      arr.push(g.normalizeColdParams ? { ...s, normalizeColdParams: g.normalizeColdParams } : s);
      m.set(s.url, arr);
    }
  }
  return m;
}

export function createCatalog({ source, allowedGroups = null, allowUrls = null, exactUrls = null, allowExactUrls = null, additionalUrls = [], reviewedReadUrls = [], reviewedNameUrls = [], extraEntries = [], methods = [] } = {}) {
  const raw = extraEntries?.length ? [...loadRaw(source), ...extraEntries] : loadRaw(source);
  const txByUrl = indexMethods(methods);
  const allowSet = allowUrls ? new Set(allowUrls) : null;
  // exactUrls 与 allowExactUrls 是同一机制的两个键名（后者为早期调用方保留的别名），合并成一个集合，避免重复键互相覆盖。
  const exactSet = exactUrls?.length || allowExactUrls?.length
    ? new Set([...(exactUrls || []), ...(allowExactUrls || [])])
    : null;
  // exactSet 单独使用时必须自己构成白名单：否则 allowedGroups 为 null 会落到"无限制 = 全域"，
  // 白名单形同虚设（实测：只传 4 条广播 url 却把全库 1471 条全放进了视图）。给了 exactSet 就当精选模式。
  const exactOnly = exactSet && !allowSet && !allowedGroups ? exactSet : null;
  // 模块可精确补充 URL，不扩大 group/URL 前缀；仍须通过下面的统一只读判别。
  const additionalSet = new Set(additionalUrls);
  const reviewedReadSet = new Set(reviewedReadUrls);
  const reviewedNameSet = new Set(reviewedNameUrls);
  const inDomain = (e) => {
    if (exactSet?.has(e.url)) return true;    // 精确放行优先：逐字命中即放行，不受下面两种口径影响
    if (exactOnly) return false;              // 只给了 exactSet → 未命中即拒，不再退化成全域
    if (allowSet) return allowSet.has(e.url); // 精选模式优先
    if (additionalSet.has(e.url)) return true;
    if (!allowedGroups) return true;          // 无限制 = 全域
    return allowedGroups.some((g) => e.group.startsWith(g) || e.url.startsWith(g));
  };

  const stats = { total: raw.length, in_view: 0, excluded_suspect: 0, excluded_write: 0, excluded_ambiguous: 0, excluded_domain: 0 };
  const catalog = new Map(); // url -> entry（本视图可见的只读接口）
  for (const r of raw) {
    // allWebapi.json 已预归一为 camelCase 平行结构、并已在生成时物理删除隐藏与 Write 型；
    // 此处仍按 Action 前缀二次判读/写/不可判别（write 兜底防漏，other 默认排除，读类准入）。
    const e = {
      url: r.url, name: r.name, group: r.group || '',
      controller: r.controller || '', action: r.action,
      post: !!r.post, returnDes: r.returnDes ?? null,
      params: (r.params || []).map((p) => ({
        name: p.name, type: p.type || 'String', required: !!p.required,
        def: p.def ?? '', desc: p.desc || '',
      })),
    };
    // 例外表按 action 全等放行：仅跳过三道闸门，仍受域过滤约束（避免"例外"变成跨视图后门）。
    // 已逐 URL 核验的读取动作允许名称中含 Set；写动词仍不可被例外开放。
    const excepted = READ_ONLY_EXCEPTIONS.has(e.action) || (reviewedNameSet.has(e.url) && !WRITE_RE.test(e.action));
    const cls = WRITE_RE.test(e.action) ? 'write' : READ_RE.test(e.action) ? 'read' : 'other';
    if (!excepted) {
      if (SUSPECT_ACTION.test(e.action) || SUSPECT_NAME.test(e.name || '')) { stats.excluded_suspect++; continue; }
      if (cls === 'write') { stats.excluded_write++; continue; }
      if (cls === 'other' && !reviewedReadSet.has(e.url)) { stats.excluded_ambiguous++; continue; }
    }
    if (!inDomain(e)) { stats.excluded_domain++; continue; }
    stats.in_view++;
    catalog.set(e.url, e);
  }

  function listGroups() {
    const g = {};
    for (const e of catalog.values()) {
      const top = e.group.split('.')[0] || '未分组';
      (g[top] ??= { group: top, count: 0, sub: new Set() }).count++;
      const sub = e.group.split('.')[1];
      if (sub) g[top].sub.add(sub);
    }
    return Object.values(g).map((x) => ({ group: x.group, readonly_count: x.count, subgroups: [...x.sub].slice(0, 12) }))
      .sort((a, b) => b.readonly_count - a.readonly_count);
  }

  // 检索：中文关键词按字段加权打分（OR 语义，命中越多排越前）
  function searchApis(query, group, top = 10) {
    const tokens = String(query || '').split(/[\s,，、]+/).filter(Boolean);
    const scored = [];
    for (const e of catalog.values()) {
      if (group && !e.group.startsWith(group) && !e.controller.includes(group)) continue;
      let s = 0;
      for (const t of tokens) {
        s += (e.name.includes(t) ? 10 : 0)
          + (e.group.includes(t) || e.controller.includes(t) ? 4 : 0)
          + (e.url.toLowerCase().includes(t.toLowerCase()) || e.action.toLowerCase().includes(t.toLowerCase()) ? 3 : 0)
          + ((e.returnDes || '').includes(t) ? 1 : 0);
      }
      if (s > 0) scored.push([s, e]);
    }
    scored.sort((a, b) => b[0] - a[0] || a[1].params.length - b[1].params.length);
    return {
      query, group: group || null, matched: scored.length, returned: Math.min(scored.length, top),
      hits: scored.slice(0, top).map(([, e]) => ({
        url: e.url, name: e.name, group: e.group, method: e.post ? 'POST' : 'GET',
        params: e.params.map((p) => (p.required ? p.name + '*' : p.name)),
        actions: (txByUrl.get(e.url) || []).map((t) => t.action),
      })),
    };
  }

  function describeApi(url) {
    const e = catalog.get(url);
    if (!e) return { error: 'url_not_in_catalog', message: `${url} 不在本专项只读视图内（写类/隐藏/跨域接口已排除）`, hint: '先用 search_apis 找合法 url' };
    return { url: e.url, name: e.name, group: e.group, method: e.post ? 'POST(form-urlencoded)' : 'GET(query string)', return_des: e.returnDes, params: e.params, processed_actions: (txByUrl.get(e.url) || []).map((t) => t.action) };
  }

  // 统一取数管线：闸门（url 在视图内）→ 参数白名单过滤 → 必填校验 → 按 IsOnlyPost 发请求 → 剥壳。
  // 返回 { ok, url, data } 或 { error, ... }。callApi 与 fetchData 共用，逻辑只写一遍（DRY）。
  async function invoke(url, params = {}, paging) {
    const e = catalog.get(url);
    if (!e) return { error: 'url_not_in_catalog', message: `${url} 不在本专项只读视图内，拒绝调用` };
    const declared = new Map(e.params.map((p) => [p.name, p]));
    const clean = {};
    // 白名单过滤同时剔除“视为缺失”的键（isAbsent）：值为 undefined/null 或字符串 "undefined"/"null" 的，
    // 一律当作没传该参数、不发上游；空串 '' 是合法的“不过滤”值，保留不剔。
    // 必填参数若因此被剔空，仍由下一行 missing 兜住（不进 clean 时 clean[name] 仍是 undefined）。
    for (const [k, v] of Object.entries(params || {})) if (declared.has(k) && !isAbsent(v)) clean[k] = v;
    if (paging) {
      clean[paging.protocol.pageParam] = paging.number;
      clean[paging.protocol.sizeParam] = paging.size;
    }
    const missing = e.params.filter((p) => p.required && clean[p.name] === undefined && !p.def).map((p) => ({ name: p.name, desc: p.desc }));
    if (missing.length) return { error: 'missing_required_params', missing, hint: '参数含义见 describe_api' };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      let res;
      if (e.post) {
        // 上游参数只认 form-urlencoded（老式绑定），JSON body 会被整体忽略导致返回全量。
        res = await fetch(BASE + url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(AUTH_TOKEN ? { authorization: 'Bearer ' + AUTH_TOKEN } : {}) }, body: encParams(clean).toString(), signal: ctrl.signal });
      } else {
        const qs = encParams(clean);
        res = await fetch(`${BASE}${url}${qs ? '?' + qs : ''}`, { signal: ctrl.signal, ...(AUTH_TOKEN ? { headers: { authorization: 'Bearer ' + AUTH_TOKEN } } : {}) });
      }
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { return { error: 'upstream_non_json', status: res.status, preview: text.slice(0, 800) }; }
      let upstreamMeta;
      if (data && typeof data === 'object' && 'IsSuccess' in data) {
        if (data.IsSuccess !== true) return { error: 'upstream_business_error', code: data.ErrorCode, message: data.Message };
        // 不传 SQL 或异常内部细节，只保留可机器识别的数据缺失状态。
        upstreamMeta = { missingSourceTable: /没有相关的表|表不存在|无相关.*表|Invalid object name/i.test(String(data.Message ?? '')) };

        if (data.IsSuccess !== true) return { error: 'upstream_business_error', code: data.ErrorCode, message: data.Message };
        data = data.Data ?? null;
      }
      return { ok: true, url, data, ...(upstreamMeta ? { upstreamMeta } : {}) };
    } catch (err) {
      return { error: 'upstream_unreachable', url: BASE + url, message: String(err?.cause?.message || err.message || err) };
    } finally { clearTimeout(timer); }
  }

  // 冷层模型出口：取数后统一加工——优先套用该 url 登记的 transform（多动作默认取第一条，action 可选），
  // 未登记则走通用安全网 compact；加工后仍超长再折行数。params 始终按 describe_api 的上游声明名传。
  async function callApi(url, params = {}, action, finalize) {
    const list = txByUrl.get(url) || [];
    const selected = action && action !== 'raw' ? list.find((t) => t.action === action) : list[0];
    // 按动作所属域的约定解析业务入参；上游请求仍由目录过滤及表单编码处理原始参数。
    let businessParams = params;
    if (selected?.normalizeColdParams && catalog.has(url)) {
      const supplied = Object.fromEntries(Object.entries(params).filter(([, value]) => !isAbsent(value)));
      const normalized = selected.normalizeColdParams(supplied, catalog.get(url).params);
      if (normalized.error) return { error: 'invalid_action_params', message: normalized.error };
      businessParams = normalized.params;
    }
    if (selected?.validateParams) {
      const invalid = selected.validateParams(businessParams);
      if (invalid) return { error: 'invalid_action_params', message: invalid };
    }
    const r = await fetchData(url, params, action);
    if (r.error) return r;

    if (action && action !== 'raw' && !selected) return { error: 'action_not_found', url, action, available: list.map((t) => t.action), hint: '不传 action 则用默认加工；传 "raw" 拿原始数据' };
    const spec = action === 'raw' ? undefined : selected;

    // 带快照消费者在模型截断前取得加工结果；无回调时保持原出口。
    const finish = (data, meta) => ({ url, ok: true, ...meta, data: finalize ? finalize(data, meta) : fitLimit(data) });
    if (spec && !spec.transform) return finish(r.data, { action: spec.action });
    if (spec) {
      let value;
      try { value = await spec.transform(r.data, businessParams, r.upstreamMeta); }
      catch (e) { return finish(compact(r.data), { action: spec.action, transform_error: String(e?.message || e) }); }
      return finish(value, { action: spec.action });
    }
    return finish(compact(r.data), { action: action === 'raw' ? 'raw' : undefined, safety_net: true });
  }

  // 加工层取数出口：同一条管线，但返回【未截断、未加工】的原始 data，供各域 transform 先投影/聚合再出模型。
  async function fetchData(url, params = {}, action) {
    const entries = txByUrl.get(url);
    const method = action ? entries?.find(entry => entry.action === action) : entries?.[0];
    const first = await invoke(url, params);
    if (action === 'raw' || !method?.pagination) return first;
    const protocol = method.pagination;
    return readNumberedPages(first, protocol.rowNumberField, (number, size) => invoke(url, params, {protocol, number, size}));
  }

  return { stats, listGroups, searchApis, describeApi, callApi, fetchData };
}
