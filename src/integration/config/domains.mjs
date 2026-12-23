// ============================================================================
// 域配置读取与校验（机制）——"有哪些业务域"从权威花名册读入，每次读取都过一遍严格 Schema。
// ----------------------------------------------------------------------------
// 权威花名册是 query/answers/domains.yaml（单一事实来源），路径由装配层经
// QUERY_DOMAINS_FILE 环境变量注入（构建/测试环境可显式传参），未配置即报错。
// 技术分组 _resolve（主数据 ID 解析）不在花名册里，由 services/data.mjs 附加。
// 与 answers/definitions.mjs 同一套纪律：只读受控配置、YAML + 严格 Schema、不解释脚本内容。
// 字段语义（id/title/desc/keywords 各自送到哪儿）写在花名册头部注释里，本模块不认识矿山业务。
// ============================================================================
import { readFileSync, statSync } from 'node:fs';
import { parseDocument } from 'yaml';
import { z } from 'zod';

// 中文报错口径：zod 默认英文消息对排查"配置为什么没生效"不友好，统一在这里换掉。
const errorMap = (issue, ctx) => {
  const at = issue.path.join('.') || '(顶层)';
  if (issue.code === 'unrecognized_keys') return { message: `出现未定义的字段：${issue.keys.join(', ')}（${at}）` };
  if (issue.code === 'invalid_type') return { message: `${at} 应为 ${issue.expected}，实际是 ${issue.received}` };
  if (issue.code === 'too_small') return { message: `${at} 不能为空` };
  if (issue.code === 'too_big') return { message: `${at} 超出长度上限` };
  return { message: ctx.defaultError };
};

// 一条域：id 同时是数据源域工具 mcp__<sourceId>__<id>、派发插槽键与 answers/scenarios/skills 的域引用，故从严。
const entrySchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/, '域 id 须以小写字母开头、仅含小写字母/数字/下划线/连字符，长度 2-64'),
  title: z.string().min(1).max(100),
  desc: z.string().min(1).max(1500),
  keywords: z.array(z.string().min(1).max(100)).min(1).max(40),
}).strict();

/**
 * 读取并校验权威域花名册，返回净化后的域数组。
 * 任何一项不合法都抛中文错误并带文件路径与条目序号，绝不"跳过坏条目继续跑"。
 */
export function loadDomainsConfig(file) {
  if (!file) throw new Error('未提供域配置文件路径');
  let raw;
  try {
    if (statSync(file).size > 128 * 1024) throw new Error(`域配置过大（>128KB）：${file}`);
    const doc = parseDocument(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''), { uniqueKeys: true });
    if (doc.errors.length || doc.warnings.length) throw new Error(`域配置 YAML 无效：${file}：${[...doc.errors, ...doc.warnings].map((e) => e.message).join('; ')}`);
    raw = doc.toJS({ maxAliasCount: 20 });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`域配置文件不存在：${file}`);
    throw e;
  }
  const parsed = z.array(entrySchema).min(1).safeParse(raw, { errorMap });
  if (!parsed.success) throw new Error(`域配置无效：${file}——${parsed.error.issues.map((i) => `第${i.path[0] ?? '?'}项 ${errorMap(i, { defaultError: i.message }).message}`).join('；')}`);
  const list = parsed.data;
  const seen = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const id = list[i].id;
    if (seen.has(id)) throw new Error(`域标识重复：${id} 出现在 ${file} 第${i + 1}项 与 第${seen.get(id) + 1}项`);
    seen.set(id, i);
  }
  return list;
}

/** 可见域 = 未被 exposed:false 隐藏的条目；隐藏域只供内部分发，不注册工具、不进域清单。 */
export const visibleDomains = (domains) => domains.filter((d) => d.exposed !== false);
