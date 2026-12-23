// ============================================================================
// 配置变更探测（机制）——只 stat 不读内容，用"文件名 + 字节数 + 修改时间"摘要判断是否要重建。
// ----------------------------------------------------------------------------
// 为什么不用 fs.watch：stdio 子进程里 watcher 句柄的生命周期不好管（编辑器一次保存常发多个事件、
// Windows 上重命名与新建目录的事件顺序不稳），漏一个事件就永远等不到；改成"每次工具调用前问一句
// 摘要变没变"，最坏情况只是晚一次调用生效，不会静默漏。代价是每次调用多几次 stat，靠 throttle 压住。
// 目录递归只收配置加载面真正会读的扩展名（.yaml/.yml/.md），杂文件与编辑器备份（foo.yaml~）不算变更。
// ============================================================================
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const CONFIG_FILE = /\.(yaml|yml|md)$/i;

function signature(file, rel) {
  try {
    const s = statSync(file);
    return `${rel}:${s.size}:${Math.round(s.mtimeMs)}`;
  } catch (e) {
    if (e.code === 'ENOENT') return `${rel}:absent`;
    throw e;
  }
}

/** 一个 root（文件或目录）的摘要；目录不存在视为空集合，将来被创建也算变更。 */
function rootSignature(root) {
  let s;
  try { s = statSync(root); } catch (e) { if (e.code === 'ENOENT') return `${root}:absent`; throw e; }
  if (!s.isDirectory()) return signature(root, root);
  const out = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && CONFIG_FILE.test(ent.name)) out.push(signature(p, p.slice(root.length + 1)));
    }
  };
  walk(root);
  return `${root}[${out.sort().join('|')}]`;
}

/**
 * 创建变更探测器。roots 为文件或目录混合数组，空/未提供的项由调用方过滤掉。
 * changed() 返回 true 表示"自上次检查以来摘要变过"，并顺带把内部摘要更新到新值。
 */
export function createWatcher(roots, { throttleMs = 1000, now = Date.now } = {}) {
  const list = (Array.isArray(roots) ? roots : [roots]).filter(Boolean);
  let digest = list.map(rootSignature).join('#');
  let lastCheck = 0;
  return {
    /** 距上次检查不足 throttleMs 直接返回 false（不重算摘要）；now 注入便于离线测试节流。 */
    changed() {
      const t = now();
      if (lastCheck !== 0 && t - lastCheck < throttleMs) return false;
      lastCheck = t;
      const next = list.map(rootSignature).join('#');
      if (next === digest) return false;
      digest = next;
      return true;
    },
    /** 当前摘要，只用于日志与测试定位，不参与判定。 */
    digest: () => digest,
    roots: () => [...list],
  };
}
