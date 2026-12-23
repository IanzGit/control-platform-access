import {z} from 'zod';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseDocument} from 'yaml';
import {createRegistry} from './registry.mjs';
import {createQueryCatalog} from '../integration/webapi/catalog.mjs';
import {METHOD_LIBRARY} from '../integration/webapi/methods/index.mjs';
import {interfaceCaveatsFor} from '../integration/webapi/methods/caveats.mjs';
import {createPassthroughChannel} from './passthrough.mjs';
import {loadDomainsConfig} from '../integration/config/domains.mjs';
const REPORT_VIEW='report-table';
// 数据源标识：声明在插件根 sources.yaml（sourceId/title/kind），由装配层经 SOURCES_FILE 注入；
// 构建与测试未注入时按插件根默认路径读取，保持单一事实来源（不再硬编码回落值）。
function readSourceId(){
 const file=process.env.SOURCES_FILE??fileURLToPath(new URL('../../sources.yaml',import.meta.url));
 try{
  const doc=parseDocument(readFileSync(file,'utf8').replace(/^\uFEFF/,''),{uniqueKeys:true});
  if(doc.errors.length||doc.warnings.length)throw new Error('数据源声明 YAML 无效：'+file);
  const s=doc.toJS({maxAliasCount:20})??{};
  if(typeof s.sourceId!=='string'||!/^[a-z][a-z0-9_-]{1,63}$/.test(s.sourceId))throw new Error('数据源声明缺少合法 sourceId：'+file);
  return s.sourceId;
 }catch(e){if(e.code==='ENOENT')throw new Error('数据源声明不存在：'+file);throw e;}
}
export const SOURCE_ID=readSourceId();
// 主数据 ID 解析是内置技术分组：不在权威花名册里，只供 resolve_* 热层工具内部分派，不注册域入口工具。
const RESOLVE_GROUP={id:'_resolve',title:'主数据ID解析',desc:'名称→内部ID：煤矿/人员/部门/地址/监测点/监测点类型/业务系统七类字典',keywords:['ID','解析','煤矿Id','人员Id','部门Id','地址Id','监测点Id','测点Id','业务系统Id'],exposed:false};
/**
 * 域清单来源：权威花名册 query/answers/domains.yaml。
 * 运行期由装配层经 QUERY_DOMAINS_FILE 环境变量注入绝对路径；构建与测试环境显式传 file。未配置即报错。
 * 同时校验方法库的业务域分组必须存在于花名册（_resolve 豁免）：新域先加花名册再写 methods。
 */
export function dataDescription(file){
 file=file??process.env.QUERY_DOMAINS_FILE;
 if(!file)throw new Error('未配置 QUERY_DOMAINS_FILE：数据源需要权威域清单路径（query/answers/domains.yaml）');
 const domains=[...loadDomainsConfig(file),RESOLVE_GROUP];
 const known=new Set(domains.map(d=>d.id));
 const unknown=[...new Set(METHOD_LIBRARY.flatMap(g=>Array.isArray(g.domain)?g.domain:[g.domain]).filter(d=>!known.has(d)))];
 if(unknown.length)throw new Error(`方法库引用了花名册之外的域：${unknown.join('、')}（新域先加 query/answers/domains.yaml）`);
 const methods=METHOD_LIBRARY.flatMap(g=>g.methods.map(m=>({action:m.action,url:m.url,toolName:m.toolName,domains:Array.isArray(g.domain)?g.domain:[g.domain],...(m.fieldUnits?{fieldUnits:m.fieldUnits}:{})})));
 return {domains,methods};}
/** 域级规则目录：query/answers/domains/<域>.yaml（与域清单同仓）。单个文件无效只跳过不影响其他域。 */
function readDomainRules(file){
 const rules=[];
 if(!file)return rules;
 try{
  for(const name of readdirSync(join(dirname(file),'domains')).filter(n=>n.endsWith('.yaml'))){
   try{
    const doc=parseDocument(readFileSync(join(dirname(file),'domains',name),'utf8').replace(/^\uFEFF/,''),{uniqueKeys:true});
    if(doc.errors.length)continue;
    const r=doc.toJS({maxAliasCount:20});
    if(r&&typeof r.domain==='string'&&Array.isArray(r.constraints))rules.push(r);
   }catch{/* 单文件无效不阻断其他域规则 */}
  }
 }catch{/* 无域规则目录视为空 */}
 return rules;
}
/** 数据执行只加载方法、只读目录和事实规则，不读取回答场景、Skill 或偏好。 */
export function createDataRuntime({domains=dataDescription().domains,authorize=async()=>{},now=Date.now,catalog=createQueryCatalog(),channel=createPassthroughChannel(),methods=METHOD_LIBRARY,domainRules=readDomainRules(process.env.QUERY_DOMAINS_FILE),registry:providedRegistry}={}){
 const registry=providedRegistry??createRegistry({fetchData:(url,params,action)=>catalog.fetchData(url,params,action),domains,methods});
 const methodList=methods.flatMap(g=>g.methods.map(m=>({...m,domains:Array.isArray(g.domain)?g.domain:[g.domain]})));
 const nameFor=(domain,action)=>domain==='_resolve'?methodList.find(m=>m.domains.includes('_resolve')&&m.action===action)?.toolName:domain;
 // 域级规则：query/answers/domains/<域>.yaml（与域清单同仓，自 assets/data-rules.json 迁移而来）；
 // 接口级规则已进 methods/caveats.mjs，随查询结果以 caveats 同位置下发。未配置清单路径时域规则为空。
 function rulesFor({domain,url,method,action}){
  const layers=domainRules.filter(r=>r.domain===domain).map(r=>({...r,level:'domain',key:r.domain}));
  return {scope:{domain,url,action},layers,constraints:layers.flatMap(r=>r.constraints??[]),defaults:{}};
 }
  function sourceFor(url, action, domain, params, complete) {
    const doc = catalog.describeApi(url);
    const spec = methodList.find((item) => item.url === url && item.action === action && item.domains.includes(domain));
    // 自定义外部只读动作不在 WebAPI 目录中，由可信方法声明实际请求方式。
    // 字段单位随快照 source 存下，导出历史快照时无需再找方法声明。
    return { tool: domain ? nameFor(domain, action) : 'call_api', url, action, domain, sourceId: SOURCE_ID, method: spec?.method ?? (doc.method?.startsWith('POST') ? 'POST' : 'GET'), params, complete, queriedAt: new Date(now()).toISOString(), ...(spec?.fieldUnits ? { fieldUnits: spec.fieldUnits } : {}) };
  }

  function publish(value, source, spec) {
    const normalized = Array.isArray(value) ? { rows: value, total: value.length } : value && typeof value === 'object' ? value : { value };
    // 本地 transform 声明 reportCode 而未指定专属 view 时，统一用快照报表。
    // 原始上游同名字段不获得选择视图的权限；显式 view 优先。
    const data = spec?.transform && !normalized.view && typeof normalized.reportCode === 'string'
      && /^[A-Za-z0-9_-]{1,120}$/.test(normalized.reportCode)
      ? { ...normalized, view: 'report-table' } : normalized;
    const dataRules = rulesFor(source);
    if (data.error) {const {answerRules,dataRef,source,datasets,...failure}=data;return {...failure,dataRules};}
    // 不相信外部响应自带的规则或引用；只有本地配置和运行时生成的元信息可控制展示。
    const { answerRules: ignoredAnswerRules, dataRules: ignoredRules, dataRef: ignoredRef, source: ignoredSource, datasets: ignoredSets, note, notes, caveats: ignoredCaveats, ...safe } = data;
    // 只把本地登记的提醒提升为回包指引；raw/安全网结果中的同名字段不具备指令效力。
    // 接口级规则（methods/caveats.mjs）与 method 声明的 spec.caveats 合并后同位置下发；
    // 未命中加工方法的通道（raw/安全网/加工失败）不提升动作提醒，与静态 caveats 同口径。
    const caveats = spec ? [...(spec.caveats ?? []), ...interfaceCaveatsFor(source.url, source.action)] : [];
    const guidance = { ...(caveats.length ? { caveats } : {}), ...(spec?.transform ? { note, notes } : {}) };
    // reportCode 只做“用哪个通用视图”的声明：显式 view 与域/接口展示默认值均优先，不覆盖它们。
    const reportView = !safe.view && !dataRules.defaults.view && typeof safe.reportCode === 'string' && safe.reportCode.trim()
      ? { view: REPORT_VIEW }
      : {};
    // 直传通道不做瘦身；模型投影声明随 source 携带（供 query 存储服务收编时应用），
    // 同时作为本通道 project 的裁剪选项：落盘通道按 snapshotOnly/dropOnOverflow 控制信封预算。
    return channel.project({ ...safe, ...guidance, ...reportView, ...(dataRules.defaults.view ? { view: dataRules.defaults.view } : {}), dataRules }, spec?.modelProjection ? { ...source, modelProjection: spec.modelProjection } : source, spec?.modelProjection);
  }

  async function queryDomain(domain, action, params = {}) {
    // 宿主可注入执行授权；独立运行默认不改变原行为。编排内部查询也经过此处。
    await authorize({ domain, action, params, tool: nameFor(domain, action) });
    if (!action || action === '__list__') return { ...registry.listActions(domain), dataRules: rulesFor({ domain }) };
    const spec = methodList.find((m) => m.domains.includes(domain) && m.action === action);
    if (!spec) return registry.dispatch(domain, action, params);
    if (spec.input) {
      const parsed = z.object(spec.input).strict().safeParse(params);
      if (!parsed.success) return { error: 'invalid_action_params', message: parsed.error.message };
      params = parsed.data;
    }
    const effective = { ...spec.domainDefaults?.[domain], ...params };
    const actual = spec.mapParams ? spec.mapParams(effective) : effective;
    const out = await registry.dispatch(domain, action, params);
    return publish(out, sourceFor(spec.url, action, domain, actual, !out?.truncated && !out?.error), spec);
  }

  async function queryApi(url, params = {}, action) {
    await authorize({ url, action, params, tool: 'call_api' });
    const result = await catalog.callApi(url, params, action, (data, meta) => {
      const matched = methodList.filter((m) => m.url === url && m.action === meta.action);
      const ids = [...new Set(matched.flatMap((m) => m.domains))];
      const doc = catalog.describeApi(url);
      const declared = new Set(doc.params?.map((p) => p.name) || []);
      const clean = Object.fromEntries(Object.entries(params).filter(([k]) => declared.has(k)));
      const spec = !meta.transform_error && !meta.safety_net ? matched.find((m) => m.transform) : undefined;
      return publish(data, {...sourceFor(url, meta.action, ids.length === 1 ? ids[0] : undefined, clean, !data?.truncated && !meta.transform_error),tool:'call_api'}, spec);
    });
    if (result.error) return { ...result, dataRules: rulesFor({ url, action }) };
    return { ...result.data, url: result.url, ok: result.ok, action: result.action, ...(result.transform_error ? { transform_error: result.transform_error } : {}) };
  }

  function describeAction(domain, action) {
    const result = registry.describeAction(domain, action);
    const spec = methodList.find((m) => m.domains.includes(domain) && m.action === action);
    return { ...result, caveats: spec ? [...(spec.caveats ?? []), ...interfaceCaveatsFor(spec.url, action)] : undefined, dataRules: rulesFor(spec ? sourceFor(spec.url, action, domain, {}, true) : { domain }) };
  }
  function describeApi(url) {
    const result = catalog.describeApi(url);
    if (result.error) return result;
    return { ...result, dataRules: rulesFor({ url }), actionRules: (result.processed_actions || []).map((action) => ({ action, caveats: interfaceCaveatsFor(url, action) })) };
  }


 function searchActions(query,top=15){const result=registry.search(query,top);return {...result,hits:result.hits.map(h=>({...h,tool:nameFor(h.domain,h.action)}))};}
 return {catalog,channel,registry,rulesFor,publish,queryDomain,queryApi,describeAction,describeApi,searchActions};
}
