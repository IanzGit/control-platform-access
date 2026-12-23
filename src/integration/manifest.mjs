// ============================================================================
// 上游 WebAPI 清单引擎（host 层）——清单动态化与用户权限的唯一实现位置。
//
// 契约（见 docs/业务系统与星曜九宫对接总体规划.md）：
//   · 清单接口 {upstreamBase}/Core/Common/GetRegisterWebApis：传 userId + isByPower=false，
//     拿全量条目与该用户 HasPower 标记；IsShow=false 为内部接口不允许外部调用；
//     DataChange≠0（1加/2改/4删/8核心 按位复合）为写接口；IsAllowSpChar=false 不允许 SQL 特殊字符。
//   · 上游接口权限暂全开放：HasPower 预筛是体验层，上游拦截是安全边界；清单不可得时不拦截、只告警。
//
// 职责分工（三级兜底，顺序即优先级）：
//   ① 按当前用户实时拉取清单（内存 TTL 5 分钟，key=userId 整份存；每小时定时清内存缓存）；
//   ② 拉取失败 → 沿用该用户的磁盘缓存 manifests/<userId>.json 并告警；
//   ③ 该用户既拉不到也没有历史缓存 → 故意不生成 live 文件，MCP 子进程据此回落包内 assets/api-catalog.json。
//   · 前两级可用时都把结果写成该用户专属的动态清单 api-catalog.<userId>.live.json：剔除 IsShow=false 与
//     DataChange≠0，合并 api-overrides.yaml（按 Url 匹配，只覆盖描述字段），投影为与 assets 同构的
//     camelCase 结构；MCP 子进程只读该文件构建只读视图，不感知权限。
//   · HasPower 判定与 IsAllowSpChar 清洗在 host 层 execute 前完成（子进程无感）。
// ============================================================================
import {access, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseDocument} from 'yaml';

export const MANIFEST_TTL = 5 * 60_000;     // 按用户缓存 5 分钟（权限变更快速生效）
export const MANIFEST_REFRESH = 3600_000;   // 定时刷新：每小时清一次内存缓存（磁盘兜底不变）
export const LEGACY_LIVE_CATALOG = 'api-catalog.live.json'; // 改造前的全局单份清单，启动时清理
export const OVERRIDES_FILE = 'api-overrides.yaml';
const SQL_SPECIALS = /['"`;\\]/g;           // IsAllowSpChar=false 时剔除的 SQL 特殊字符
const FETCH_TIMEOUT = 15000;                // 清单接口超时（与上游调用同量级）
/** userId 拼文件名前先编码：防路径穿越（`../` 编码成 %2F），且两侧包固定前后缀，`..` 无法单独成段。 */
const safeId = (userId) => encodeURIComponent(String(userId ?? '').slice(0, 128)) || 'anonymous';

/** 用户传入参数里的 SQL 特殊字符剔除：接口声明 IsAllowSpChar=false 时，host 层 execute 前预筛；
 *  上游对同样内容也会直接删除，两侧口径一致。 */
export function stripSqlSpecials(value) {
  if (typeof value === 'string') return value.replace(SQL_SPECIALS, '');
  if (Array.isArray(value)) return value.map(stripSqlSpecials);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = stripSqlSpecials(v);
    return out;
  }
  return value;
}

/** 方法库 → 工具调用 → 上游 URL：execute 前权限判定与参数清洗需要定位目标接口。
 *  tool 为域工具名（如 gas/location）时按 {action} 查；_resolve 热工具名直接按 toolName 查；
 *  call_api 直接取 arguments.url；查不到（未知动作/检索类工具）返回 undefined，不拦截。 */
export function createToolGate(methods) {
  const list = methods.flatMap((g) => g.methods.map((m) => ({...m, domains: Array.isArray(g.domain) ? g.domain : [g.domain]})));
  return {
    urlFor(tool, args) {
      if (tool === 'call_api') return typeof args?.url === 'string' ? args.url : undefined;
      const action = typeof args?.action === 'string' ? args.action : undefined;
      if (action) { const spec = list.find((m) => m.domains.includes(tool) && m.action === action); if (spec) return spec.url; }
      return list.find((m) => m.toolName === tool)?.url;
    },
    actionUrl(domain, action) { return list.find((m) => m.domains.includes(domain) && m.action === action)?.url; },
  };
}

/** 上游清单条目 → 规范化结构（保留全部权限字段，供 HasPower/DataChange/IsShow/IsAllowSpChar 判定）。 */
function normalizeEntry(e) {
  return {
    url: String(e?.Url ?? ''),
    action: String(e?.Action ?? ''),
    name: String(e?.Name ?? ''),
    actionName: String(e?.ActionName ?? ''),
    group: String(e?.GroupNames ?? ''),
    controller: String(e?.ControllerName ?? ''),
    isOnlyPost: e?.IsOnlyPost === true,
    returnDes: e?.ReturnDes ?? null,
    params: (Array.isArray(e?.Params) ? e.Params : []).map((p) => ({
      name: String(p?.Name ?? ''), type: String(p?.TypeName ?? 'String'),
      required: p?.IsAllowNull === false, def: String(p?.DefValue ?? ''), desc: String(p?.Describe ?? ''),
    })),
    hasPower: e?.HasPower !== false,
    isShow: e?.IsShow !== false,
    dataChange: Number(e?.DataChange ?? 0),
    isAllowSpChar: e?.IsAllowSpChar !== false,
  };
}

/** 规范化条目 + overrides → 动态清单文件条目（与 assets/api-catalog.json 同构的 camelCase 投影）。 */
function projectEntry(e, override) {
  const params = (e.params ?? []).map((p) => ({...p}));
  if (Array.isArray(override?.params)) {
    for (const op of override.params) {
      const target = params.find((p) => p.name === String(op?.name ?? ''));
      if (target && typeof op.describe === 'string') target.desc = op.describe;
    }
  }
  return {
    url: e.url,
    name: typeof override?.name === 'string' ? override.name : e.name,
    group: typeof override?.groupNames === 'string' ? override.groupNames : e.group,
    controller: e.controller,
    action: e.action,
    post: e.isOnlyPost,
    returnDes: typeof override?.returnDes === 'string' ? override.returnDes : e.returnDes,
    actionName: typeof override?.actionName === 'string' ? override.actionName : e.actionName,
    params,
  };
}

export function createManifestEngine({upstreamBase, instanceDir, fetchImpl = fetch, now = Date.now, ttlMs = MANIFEST_TTL, logger = console}) {
  const base = String(upstreamBase).replace(/\/$/, '');
  const manifestDir = join(instanceDir, 'manifests');
  const overridesFile = join(instanceDir, OVERRIDES_FILE);
  /** 该用户专属的动态清单文件；不存在即"既拉不到也没有缓存"，子进程据此回落包内 assets 兜底。 */
  const liveFileFor = (userId) => join(instanceDir, `api-catalog.${safeId(userId)}.live.json`);
  const memory = new Map(); // userId -> {at, entries, byUrl}
  const warn = (msg) => logger?.warn?.(msg);

  async function readOverrides() {
    try {
      const doc = parseDocument((await readFile(overridesFile, 'utf8')).replace(/^\uFEFF/, ''), {uniqueKeys: true});
      if (doc.errors.length) { warn('api-overrides.yaml 解析无效，忽略覆盖：' + doc.errors[0].message); return new Map(); }
      const conf = doc.toJS({maxAliasCount: 20}) ?? {};
      const list = Array.isArray(conf) ? conf : (Array.isArray(conf?.overrides) ? conf.overrides : []);
      const map = new Map();
      for (const o of list) if (o && typeof o.url === 'string') map.set(o.url, o);
      return map;
    } catch (e) {
      if (e?.code !== 'ENOENT') warn('api-overrides.yaml 读取失败：' + String(e?.message ?? e));
      return new Map();
    }
  }

  async function writeLive(entries, userId) {
    try {
      const overrides = await readOverrides();
      const live = [];
      for (const e of entries) {
        if (!e.url) continue;
        if (!e.isShow) continue;      // 内部接口不允许外部调用
        if (e.dataChange !== 0) continue; // 写接口（1加/2改/4删/8核心，按位复合）不注册
        live.push(projectEntry(e, overrides.get(e.url)));
      }
      await mkdir(instanceDir, {recursive: true});
      await writeFile(liveFileFor(userId), JSON.stringify(live), 'utf8');
    } catch (e) { warn('动态清单文件写入失败：' + String(e?.message ?? e)); }
  }

  /** 内存命中时也要保证 live 在位：文件可能被外部清理，缺了就补写（幂等，不重复写已有文件）。 */
  async function ensureLive(entries, userId) {
    try { await access(liveFileFor(userId)); return; } catch {}
    await writeLive(entries, userId);
  }

  async function readDisk(userId) {
    try {
      const data = JSON.parse(await readFile(join(manifestDir, safeId(userId) + '.json'), 'utf8'));
      if (!Array.isArray(data?.entries)) throw new Error('结构无效');
      return {entries: data.entries, byUrl: new Map(data.entries.map((e) => [e.url, e]))};
    } catch (e) {
      if (e?.code !== 'ENOENT') warn('磁盘清单缓存不可用：' + String(e?.message ?? e));
      return null;
    }
  }

  async function writeDisk(userId, entries) {
    try {
      await mkdir(manifestDir, {recursive: true});
      await writeFile(join(manifestDir, safeId(userId) + '.json'), JSON.stringify({fetchedAt: new Date(now()).toISOString(), entries}), 'utf8');
    } catch (e) { warn('磁盘清单缓存写入失败：' + String(e?.message ?? e)); }
  }

  async function fetchUpstream(userId, signal) {
    const res = await fetchImpl(base + '/Core/Common/GetRegisterWebApis', {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({userId: String(userId), isByPower: 'false'}),
      signal: signal ?? AbortSignal.timeout(FETCH_TIMEOUT),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    let data;
    try { data = JSON.parse(await res.text()); } catch { throw new Error('清单接口返回非 JSON'); }
    if (data && typeof data === 'object' && 'IsSuccess' in data) {
      if (data.IsSuccess !== true) throw new Error(String(data.Message ?? data.ErrorCode ?? '清单业务失败'));
      data = data.Data;
    }
    const arr = Array.isArray(data) ? data : Array.isArray(data?.Data) ? data.Data : null;
    if (!arr) throw new Error('清单接口未返回 Data 数组');
    return arr.map(normalizeEntry);
  }

  /** 按用户取清单（①②③ 三级兜底）：
   *   ① 内存 TTL 内直返（顺带保证 live 在位）；过期向上游拉取并写磁盘与该用户的 live；
   *   ② 失败沿用磁盘上一份，并把缓存同样落成 live——子进程视图必须跟着缓存走；
   *   ③ 全无则返回空清单（权限预筛不生效、只告警），且故意不写 live，子进程回落包内 assets。
   *  三级都不阻断查数。 */
  async function catalogFor(userId, signal) {
    const id = String(userId);
    const mem = memory.get(id);
    if (mem && now() - mem.at < ttlMs) {
      await ensureLive(mem.entries, id);
      return {entries: mem.entries, byUrl: mem.byUrl, source: 'memory', warnings: []};
    }
    try {
      const entries = await fetchUpstream(id, signal);
      const byUrl = new Map(entries.map((e) => [e.url, e]));
      memory.set(id, {at: now(), entries, byUrl});
      await writeDisk(id, entries);
      await writeLive(entries, id);
      return {entries, byUrl, source: 'live', warnings: []};
    } catch (e) {
      const disk = await readDisk(id);
      if (disk) {
        const warnings = ['清单刷新失败，沿用最近一次成功清单：' + String(e?.message ?? e)];
        memory.set(id, {at: now(), entries: disk.entries, byUrl: disk.byUrl});
        await writeLive(disk.entries, id);
        return {entries: disk.entries, byUrl: disk.byUrl, source: 'disk', warnings};
      }
      const warnings = ['清单获取失败且无历史清单：' + String(e?.message ?? e) + '；权限预筛暂不生效（上游接口权限暂全开放），子进程回落包内离线清单'];
      memory.set(id, {at: now(), entries: [], byUrl: new Map()});
      return {entries: [], byUrl: new Map(), source: 'none', warnings};
    }
  }

  /** execute 前的权限预筛：known=false 表示清单里没有该 url（或清单不可得），放行不拦截。 */
  async function permissionFor(userId, url, signal) {
    const {byUrl, source, warnings} = await catalogFor(userId, signal);
    for (const w of warnings) warn(w);
    const e = byUrl.get(url);
    if (!e) return {known: false, hasPower: true, isAllowSpChar: true, source};
    return {known: true, hasPower: e.hasPower, isAllowSpChar: e.isAllowSpChar, name: e.name, source};
  }

  const timer = setInterval(() => memory.clear(), MANIFEST_REFRESH);
  if (typeof timer.unref === 'function') timer.unref();
  return {liveCatalogFileFor: liveFileFor, overridesFile, permissionFor, catalogFor, dispose: () => clearInterval(timer)};
}
