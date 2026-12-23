import {z} from 'zod';
import {zodToJsonSchema} from 'zod-to-json-schema';
import {visibleDomains} from '../integration/config/domains.mjs';
import {METHOD_LIBRARY} from '../integration/webapi/methods/index.mjs';
import {registerCatalogTools,text} from '../integration/mcp/kit.mjs';
const domainDescription = (d) => `【${d.title}】${d.desc}。关键词：${d.keywords.join('、')}。用 action 指定动作、params 传参；不确定有哪些动作时 action 传 "__list__" 列本域动作，或先用 search_actions 跨域检索、describe_action 看参数。`;
// answer 工具描述里带可见域数（"返回 N 个可见域清单"），域增删时要跟着 update。
/** 定义与运行共用；未提供运行服务时仅可读取 schema，不能执行工具。answers 可为函数（热刷：每次调用取最新运行实例）。 */
export function createDataTools({domains,answers,catalog={},readUserPreferences}) {
 const A=()=>typeof answers==='function'?answers():answers;
 const tools=[];const visible=visibleDomains(domains);
 const idMethods=METHOD_LIBRARY.find(g=>g.domain==='_resolve').methods;
 const idToolNames=new Map(idMethods.map(s=>[s.action,s.toolName]));
 const toolForAction=(domain,action)=>domain==='_resolve'?idToolNames.get(action):domain;
 const add=(name,definition,execute)=>{tools.push({name,...definition,execute});};
 const reply=text;
for (const spec of idMethods) {
  add(
    spec.toolName,
    { title: spec.title, description: spec.desc, inputSchema: spec.input },
    async (params) => {  return reply(await A().queryDomain('_resolve', spec.action, params)); },
  );
}

// ---- 冷层：两域并集目录四工具（由 core 统一注册）----
registerCatalogTools({registerTool:add}, catalog, {
  domainHint: '本视图含主数据管理、安全管理 / 风险点与通讯联络（应急广播 / 电话）的只读接口。',
  describeApi: (url) => {  return A().describeApi(url); },
  callApi: async (url, params, action) => {  return (await A().queryApi(url, params, action)); },
});

// ---- 加工层：可见业务域入口工具；_resolve 技术分组仍在 registry 中供热层派发 ----
// 当前工具数 = 10 热 + 4 冷 + 12 域 + 2 元 = 28。


add(
  'describe_action',
  {
    title: '查动作参数',
    description: '按域 + 动作名返回入参说明、返回形状和实际 tool 名。_resolve 仅供内部分派，其动作通过返回的 resolve_*_id 工具直接传参调用，不存在 _resolve 入口工具。',
    inputSchema: { domain: z.enum(domains.map(d=>d.id)).describe('业务域 id'), action: z.string().describe('动作名') },
  },
  async ({ domain, action }) => {  return reply({ ...A().describeAction(domain, action), tool: toolForAction(domain, action) }); },
);

add('search_actions',{title:'检索数据动作',description:'仅检索可查询的数据动作与参数入口；不返回回答场景、Skill 或个人偏好。',inputSchema:{query:z.string(),top:z.number().int().min(1).max(1000).optional()}},async({query,top})=>reply(A().searchActions(query,top)));



 for(const d of visible)add(d.id,{title:d.title,description:domainDescription(d),inputSchema:{
  action:z.string().describe('本域动作名；"__list__" 列出可用动作'),
  params:z.record(z.any()).optional().describe('动作参数，键名见 describe_action')
 }},async({action,params})=>reply(await A().queryDomain(d.id,action,params)));
 return tools;
}
export function dataToolCatalog(domains){
 return createDataTools({domains}).map(({execute,inputSchema,...definition})=>{
  const schema=inputSchema&&Object.keys(inputSchema).length?zodToJsonSchema(z.object(inputSchema),{strictUnions:true,pipeStrategy:'input'}):{type:'object',properties:{},...(inputSchema?{$schema:'http://json-schema.org/draft-07/schema#'}:{})};
  return {...definition,inputSchema:schema};
 });
}

/** 保留原 MCP 握手中的业务范围、ID 使用和完整性说明。 */
export function dataInstructions(domains,catalog){const visible=visibleDomains(domains),idMethods=METHOD_LIBRARY.find(g=>g.domain==='_resolve').methods;return [
    `本服务器是矿山数据查询助手，含 ${idMethods.length} 个 ID 解析热层工具 + ${visible.length} 个业务域：${visible.map((d) => d.title).join(' / ')}。`,
    `1. 需要传 ID 时优先用对应热层工具：${idMethods.map((m) => `${m.toolName} ${m.label}`).join('、')}。直接传 keyword 和该工具的可选过滤项，不传 kind/action。监测点 unitId 可省略，由 WebAPI 使用默认范围；total=0 禁止臆造 ID。`,
    `2. 业务域问题用对应域工具（id：${visible.map((d) => d.id).join('/')}）：传 action + params 执行；不知道某域有哪些动作时该 action 传 "__list__"，或先 search_actions 跨域检索、describe_action 查参数。各域动作正在逐条接入，返回空清单表示尚未接入。`,
    '3. 域工具未覆盖的只读长尾走冷层：list_api_groups → search_apis → describe_api → call_api。冷层回包已统一加工（优先套用已登记的加工动作，未登记则自动去空列/折叠长文本/限行 50）；确实需要原始数据时 call_api 传 action:"raw"。',
    '4. 只读：写类（增删改）、隐藏、跨视图接口已从目录排除，无法调用，请勿尝试。',
    '5. total 为当前查询命中数；模型侧仅展示有限预览，完整结果由综合查数编排或导出能力提供。source.complete:false 或 truncated:true 表示查询不完整，不得把部分记录当全量。summaryTruncated:true 时分项摘要也不完整。禁止换关键词反复重试来"分页"。',
    `6. 冷层本视图当前收录 ${catalog.stats.in_view} 个只读接口（主数据管理 + 安全管理 / 风险点 + 通讯联络的应急广播与电话 4 个接口 + 已接入的人员定位核心接口；接入其它域时按需扩充视图）。`,
  ].join('\n');}
