import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFile,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createManifestEngine,stripSqlSpecials,createToolGate,LEGACY_LIVE_CATALOG} from './manifest.mjs';
import {METHOD_LIBRARY} from './webapi/methods/index.mjs';

export const name='coal-control-platform-access';
export const inject=['analysis','agentPresets','hostServices','webServer','shellRuntime','sessions','coalApplication'];

/** Host 只提供受控资源和执行授权；原查询引擎仍运行在官方 MCP 子进程中。
 *  快照、导出与 /api/query/ 视图通道已迁入 query（存储归属综合查数），
 *  execute 返回全量结果（超大结果经临时文件回传后立即删除），由 query 收编落快照。 */
export async function apply(ctx:any,config:any) {
  config={...config};
  const upstream=new URL(config.upstreamBase);
  if(!['http:','https:'].includes(upstream.protocol)||upstream.username||upstream.password)throw new Error('需要可信配置中的查数上游地址');
  config.upstreamBase=config.upstreamBase.replace(/\/$/,'');
  // 工具前缀与 MCP 分组随 sources.yaml 的 sourceId（构建期已合入 config.description），不再硬编码。
  const sourceId=String(config.description?.sourceId??'');
  if(!/^[a-z][a-z0-9_-]{1,63}$/.test(sourceId))throw new Error('缺少合法数据源标识 sourceId（sources.yaml 未生效）');
  const wireName=(tool:string)=>'mcp__'+sourceId+'__'+tool;
  // 清单动态化与用户权限（host 层，MCP 子进程无感）：
  //   · 按当前用户拉清单，三级兜底：实时拉取 → 该用户磁盘缓存 → 都没有才让子进程回落包内 assets/api-catalog.json；
  //   · 前两级都生成该用户专属的 api-catalog.<userId>.live.json（剔除 IsShow=false/DataChange≠0 + api-overrides 描述覆盖），
  //     经 API_CATALOG_FILE 注入子进程构建只读视图；第三级故意不生成 live，子进程按 ENOENT 回落离线清单；
  //   · HasPower 预筛与 IsAllowSpChar 清洗在 execute 前完成；search/describe 结果由本层标注权限状态。
  //   · 用户信息缓存（含上游 token）与鉴权注入点：上游接口权限暂全开放，attachUserToken 预留给登录链路，
  //     后续对接 token 鉴权时经 UPSTREAM_AUTH_TOKEN 注入子进程请求头，本层代码无需再改。
  const instanceDir=join(ctx.hostServices.storageRoot,'applications',config.appId,'plugins','control-platform-access');
  const manifest=createManifestEngine({upstreamBase:config.upstreamBase,instanceDir,logger:ctx.logger});
  // 改造前的全局单份清单不再被读取（已改 per-user），启动时清掉，避免有人误读它当权威。
  await unlink(join(instanceDir,LEGACY_LIVE_CATALOG)).catch(()=>{});
  const userInfo=new Map<string,{token?:string}>();
  const gate=createToolGate(METHOD_LIBRARY);
  const functions=new WeakMap<object,any>();
  const grants=new Map<string,{agent:any}>();
  const authority=createServer(async(req,res)=>{
    try {
      if(req.method!=='POST'||req.url!=='/authorize')throw new Error('forbidden');
      const token=String(req.headers.authorization??'').replace(/^Bearer /,'');
      const grant=grants.get(token);if(!grant)throw new Error('forbidden');
      let body='';for await(const chunk of req){body+=chunk;if(body.length>4096)throw new Error('request too large');}
      const {tool}=JSON.parse(body);if(typeof tool!=='string'||!/^[a-z][a-z0-9_]*$/.test(tool))throw new Error('forbidden');
      const wire=wireName(tool),binding=ctx.shellRuntime.rootOf(grant.agent);
      if(!binding.tools.includes(wire)||!grant.agent.ctx.tools.get(wire,grant.agent))throw new Error('forbidden');
      await ctx.shellRuntime.authorize(binding.sessionId,'tool',wire);
      res.writeHead(204);res.end();
    }catch {res.writeHead(403);res.end('query_forbidden');}
  });
  await new Promise<void>((resolve,reject)=>{authority.once('error',reject);authority.listen(0,'127.0.0.1',resolve);});
  const authUrl='http://127.0.0.1:'+(authority.address() as any).port+'/authorize';
  ctx.provide('coalDataAccess',{config,functions,manifest,instanceDir,liveCatalogFileFor:manifest.liveCatalogFileFor,
    grant(agent:any){const token=randomBytes(32).toString('base64url');grants.set(token,{agent});return {url:authUrl,token,dispose:()=>grants.delete(token)};},
    async identity(id:string){const binding=await ctx.shellRuntime.binding(id);if(binding.appId!==config.appId)throw new Error('wrong application');return binding;},
    // 用户信息缓存（含上游 token）：星曜登录后缓存用户 token；上游全开放阶段恒为空。
    attachUserToken(userId:string,token:string){userInfo.set(userId,{token});},
    userTokenFor(userId:string){return userInfo.get(userId)?.token??null;},
  });
  ctx.effect(()=>()=>{grants.clear();authority.closeAllConnections();return new Promise<void>(resolve=>authority.close(()=>resolve()));});
  ctx.effect(()=>manifest.dispose);
  // execute 前的权限预筛：清单不可得或未收录该 url 时不拦截（上游全开放阶段行为与现状一致）。
  const precheck=async(userId:string,url:string|undefined,signal:any)=>{
   if(!url)return null;
   try{return await manifest.permissionFor(userId,url,signal);}catch(e){ctx.logger?.warn?.('权限预筛跳过：'+String(e));return null;}
  };
  // search/describe 结果标注权限状态，供 query 降级与提醒（“您无 XX 权限，从有权限接口只能回答……”）。
  const annotate=async(tool:string,args:any,userId:string,value:any,signal:any)=>{
   try{
    if(tool==='search_actions'&&value&&Array.isArray(value.hits)){
     return {...value,hits:await Promise.all(value.hits.map(async(h:any)=>{
      const g=h?.action?await precheck(userId,gate.actionUrl(h.domain,h.action),signal):null;
      return {...h,permission:g?{hasPower:g.hasPower}:undefined};
     }))};
    }
    if(tool==='describe_action'&&value&&!value.error){
     const g=await precheck(userId,gate.actionUrl(String(args?.domain),String(args?.action)),signal);
     return {...value,...(g?{permission:{hasPower:g.hasPower}}:{})};
    }
    if(tool==='describe_api'&&value&&!value.error){
     const g=await precheck(userId,typeof args?.url==='string'?args.url:undefined,signal);
     return {...value,...(g?{permission:{hasPower:g.hasPower}}:{})};
    }
   }catch(e){ctx.logger?.warn?.('权限标注跳过：'+String(e));}
   return value;
  };
  const call=async(args:any,exec:any)=>{
   const api=functions.get(exec.agent);if(!api)throw new Error('当前 Agent 未启用数据接入');
   const binding=ctx.shellRuntime.rootOf(exec.agent);
   // HasPower=false 拦截：结构化无权限错误，不发起上游调用（上游拦截仍是安全边界）。
   const url=gate.urlFor(String(args.tool),args.arguments??{});
   const gateResult=await precheck(binding.userId,url,exec.signal);
   if(gateResult?.known&&gateResult.hasPower===false)
    return {error:'permission_denied',url,message:`您没有调用接口「${gateResult.name||url}」的权限，上游将拒绝该请求；请更换查询范围或联系管理员开通。`};
   // IsAllowSpChar=false：剔除传入内容中的 SQL 特殊字符（与上游删除口径一致）。
   if(gateResult?.known&&gateResult.isAllowSpChar===false)args={...args,arguments:stripSqlSpecials(args.arguments)};
   const result=await api.queryFull(args.tool,args.arguments,{...exec,callId:String(exec.callId)+':data:'+args.tool});
   if(result.isError)throw new Error('数据 MCP 调用失败');
   let value=result.structuredContent??JSON.parse(result.content.filter((b:any)=>b.type==='text').map((b:any)=>b.text).join('\n'));
   // 超大结果由 MCP 子进程写入系统临时文件回传引用；读取后立即删除，不落本插件存储。
   if(value&&typeof value==='object'&&typeof value.overflowFile==='string'){
    const file=value.overflowFile;
    try{value=JSON.parse(await readFile(file,'utf8'));}finally{await unlink(file).catch(()=>{});}
   }
   return annotate(String(args.tool),args.arguments,binding.userId,value,exec.signal);
  };
  ctx.effect(()=>ctx.coalApplication.services.register('control-platform-access','control-platform-access.v1',{
   execute:{target:(args:any)=>wireName(args.tool),execute:call},
   description:{target:()=>wireName('search_actions'),execute:async()=>structuredClone(config.description)},
   searchActions:{target:()=>wireName('search_actions'),execute:(args:any,exec:any)=>call({tool:'search_actions',arguments:args},exec)},
   describeAction:{target:()=>wireName('describe_action'),execute:(args:any,exec:any)=>call({tool:'describe_action',arguments:args},exec)},
   describeApi:{target:()=>wireName('describe_api'),execute:(args:any,exec:any)=>call({tool:'describe_api',arguments:args},exec)},
  }));
}
