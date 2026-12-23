// ============================================================================
// 加工原语库（共享内核 core，零矿山语义）—— 各域 transform 反复用到的通用数据处理，
// 写一次、到处复用。目的：让"手工加工一个接口"多数时候 = 选几列 + 组一个原语，而非从零写循环。
// 方法库文件里：import { project, groupCount, pickLatest, rowsOf } from './primitives.mjs';
// ============================================================================

// 从上游常见信封里取行数组：兼容 data 本身是数组 / data.rows / 单个对象（统一成数组）
export const rowsOf = (data) =>
  Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : data ? [data] : [];

// 取一行里的指定列（未列出的列丢弃；缺列得 undefined）
export const pick = (row, cols) => {
  const o = {};
  for (const k of cols) o[k] = row?.[k];
  return o;
};

// 列表投影 + 行数上限：返回 { total, returned, truncated, rows:[精选列] }（防宽表炸上下文）
export const project = (rows, cols, cap = 50) => {
  const arr = Array.isArray(rows) ? rows : rowsOf(rows);
  const out = arr.slice(0, cap).map((r) => pick(r, cols));
  return { total: arr.length, returned: out.length, truncated: arr.length > cap, rows: out };
};

// 按某列分组计数 → { 值: 条数 }（如按生产状态统计矿井数、按类型统计隐患数）
export const groupCount = (rows, key) => {
  const m = {};
  for (const r of rowsOf(rows)) {
    const k = r?.[key] ?? '(空)';
    m[k] = (m[k] || 0) + 1;
  }
  return m;
};

// 取按时间字段倒序的最新 n 条
export const pickLatest = (rows, tsField, n = 20) =>
  rowsOf(rows)
    .sort((a, b) => new Date(b?.[tsField]) - new Date(a?.[tsField]))
    .slice(0, n);

// 纯截断到前 n 条
export const topN = (rows, n = 50) => rowsOf(rows).slice(0, n);

// 拍平树形字典（上游下拉/树类接口大量返回 Children 嵌套），顺带剔掉 Children 字段免得回包套娃
export const flattenTree = (rows, childKey = 'Children') => {
  const out = [];
  const walk = (arr) => {
    for (const r of rowsOf(arr)) {
      if (!r || typeof r !== 'object') continue;
      const kids = r[childKey];
      const { [childKey]: _drop, ...rest } = r;
      out.push(rest);
      if (Array.isArray(kids)) walk(kids);
    }
  };
  walk(rowsOf(rows));
  return out;
};

// ID 字典归一：上游有两套字段方言——EasyUI 下拉 {value,text} 与业务查询/树 {Id,Name}
// 统一成 {id, name, note}，并做三件防事：树拍平、按 id 去重、剔除"全部/-1/0"等伪选项（否则模型会把 -1 当 ID 用）。
// opts: { keyword 本地模糊词, cap 行数上限, idKeys/nameKeys 字段候选, noteKeys 拼进 note 的列,
//         dedupeKeys 去重键列（默认只按 id）}
// dedupeKeys 给 id 本身不全局唯一的字典用（如设备模型属性：同一 PropId 在不同模型下名称可不同）——
// 只按 id 去重会把同号的其它名称提前折叠掉，keyword 再也匹配不上；按 id+name 复合键去重才不丢词。
export function toIdName(rows, opts = {}) {
  const {
    keyword = '', cap = 30,
    idKeys = ['value', 'Id', 'id'], nameKeys = ['text', 'Name', 'name'], noteKeys = [], dedupeKeys = null,
  } = opts;
  const firstOf = (r, keys) => {
    for (const k of keys) {
      const v = r?.[k];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return undefined;
  };
  const seen = new Map();
  for (const r of flattenTree(rows)) {
    const id = firstOf(r, idKeys);
    const name = firstOf(r, nameKeys);
    if (id === undefined || name === undefined) continue;
    const n = Number(id);
    if (Number.isFinite(n) && n <= 0) continue;
    const nm = String(name).trim();
    if (nm === '全部' || nm === '所有' || nm === '请选择') continue;
    const note = noteKeys.map((k) => r?.[k]).filter((v) => v !== undefined && v !== null && v !== '').join(' / ');
    const key = dedupeKeys ? dedupeKeys.map((dk) => String(r?.[dk] ?? '')).join(' ') : String(id);
    if (!seen.has(key)) seen.set(key, { id, name: nm, ...(note ? { note } : {}) });
  }
  const list = [...seen.values()];
  const kw = String(keyword || '').trim();
  const hit = kw ? list.filter((x) => x.name.includes(kw) || (x.note || '').includes(kw) || String(x.id) === kw) : list;
  return {
    total: hit.length,
    returned: Math.min(hit.length, cap),
    truncated: hit.length > cap,
    ...(kw && hit.length > 1 ? { ambiguous: true, hint: '命中多条，请用更长的名称或靠 note 区分后再选' } : {}),
    rows: hit.slice(0, cap),
  };
}
