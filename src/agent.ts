import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gasServiceEnvironment} from './integration/config/gas.mjs';
import {authorizeTool} from '../../../shared/runtime/authorization.ts';
import {declareMcpTools,attachMcpTools,lazyMcp} from '../../../shared/runtime/mcp.ts';
export const name='coal-control-platform-access-agent';
export const inject=['coalDataAccess','analysis','tools','systemPrompt','shellRuntime'];
/** 模型直调 MCP 工具的瘦身信封：全量行不进上下文；完整数据须走综合查数编排或导出能力。 */
function previewEnvelope(envelope:any){
  if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)||envelope.error||(!envelope.view&&!envelope.source))return envelope;
  const {rows,...rest}=envelope;
  const preview=Array.isArray(rows)?rows.slice(0,10):undefined;
  let out={...rest,...(preview?{rows:preview,returned:preview.length}:{}),
    note:((typeof rest.note==='string'&&rest.note.trim()?rest.note.trim()+' ':'')+'本结果不含完整数据引用；需要完整明细请使用综合查数编排（answer 工具），固定编排场景由界面自动读取。')};
  if(JSON.stringify(out).length>15900){
    out=Object.fromEntries(['view','total','title','scenario','source','dataRules','note'].filter((k:any)=>Object.hasOwn(out,k)).map((k:any)=>[k,out[k]]));
    out.returned=0;
  }
  return out;
}
export function apply(ctx:any,config:any) {
  config={...config,sourceRoot:config.pluginRoot};
  const mcpTools=config.definition.tools.filter((t:any)=>t.mcp);
  declareMcpTools(ctx,mcpTools);
  ctx.effect(()=>ctx.shellRuntime.onPrepareAgent(async(agent:any,binding:any,signal:any)=>{
    if(agent.session.header.agentPreset!==config.presetId)return;
    if(!binding.tools.some((n:string)=>config.definition.tools.some((t:any)=>t.name===n)&&agent.ctx.tools.get(n,agent)))return [];
    const selected=mcpTools.filter((t:any)=>binding.tools.includes(t.name)&&agent.ctx.tools.get(t.name,agent));
    const connection=lazyMcp(selected,async()=>{
      const grant=ctx.coalDataAccess.grant(agent);agent.ctx.effect(()=>grant.dispose);
      // 权威域花名册由 query 维护；按同级目录形态注入绝对路径（未配置即报错，见 QUERY_DOMAINS_FILE 消费方）。
      const domainsFile=join(config.sourceRoot,'..','query','answers','domains.yaml');
      // spawn 前预热该用户的清单（实时拉取 → 该用户缓存 → 都没有则不生成 live，子进程回落包内 assets 兜底）；
      // 不预热的话子进程会在 live 尚未落盘时就建好视图，把离线兜底当权威用。catalogFor 内部已吞错，不阻断装配。
      await ctx.coalDataAccess.manifest.catalogFor(binding.userId,signal).catch(()=>{});
      return {transport:'stdio',command:process.execPath,args:[join(config.sourceRoot,'src/integration/mcp/server.mjs')],cwd:config.sourceRoot,
        env:{UPSTREAM_BASE:config.upstreamBase,QUERY_DOMAINS_FILE:domainsFile,SOURCES_FILE:join(config.sourceRoot,'sources.yaml'),
          // 该用户专属的动态清单（host 层清单引擎生成，剔除 IsShow=false/DataChange≠0 + api-overrides 描述覆盖）；
          // 文件不存在 = 该用户既拉不到清单也没有历史缓存，子进程回落包内 assets/api-catalog.json。
          API_CATALOG_FILE:ctx.coalDataAccess.liveCatalogFileFor(binding.userId),
          // 鉴权注入点预留：上游接口权限暂全开放时恒为空；后续星曜登录缓存用户 token 后经此注入子进程请求头。
          UPSTREAM_AUTH_TOKEN:ctx.coalDataAccess.userTokenFor(binding.userId)??'',
          ...gasServiceEnvironment(config),
          MINE_RUNTIME_ADAPTER:fileURLToPath(new URL('./mcp-adapter.mjs',import.meta.url)),COAL_AUTH_URL:grant.url,COAL_AUTH_TOKEN:grant.token}};
    },signal);
    agent.ctx.effect(()=>connection.dispose);
    async function rawQuery(rawName:string,args:any,exec:any){
      const tool=selected.find((t:any)=>t.mcp.rawName===rawName);if(!tool)throw new Error('目标查询工具未获准');
      await authorizeTool(ctx.shellRuntime,exec,tool.name);
      return connection.call(rawName,args,exec.signal);
    }
    // 服务路径（query 等编排插件）经 queryFull 拿全量，宿主收编超大临时文件；
    // 模型直调走 query 就地瘦身——快照与 dataRef 由 query 存储服务生成，本插件不落任何结果文件。
    ctx.coalDataAccess.functions.set(agent,{queryFull:rawQuery,query:async(rawName:string,args:any,exec:any)=>{
      const result=await rawQuery(rawName,args,exec);
      if(!result.isError){
        const envelope=result.structuredContent??JSON.parse((result.content as any[]).filter(b=>b.type==='text').map(b=>b.text).join('\n'));
        const preview=previewEnvelope(envelope);
        if(preview?.view){const task=ctx.analysis.taskIdentity(exec.agent);
          await ctx.analysis.taskResults.save({session:task.session,run:task.run,task:task.task,call:String(exec.callId),seq:exec.agent.session.seq,
            tool:selected.find((t:any)=>t.mcp?.rawName===rawName)?.name??rawName,value:preview,
            meta:{coalQuery:{...preview,session:task.session,callId:String(exec.callId)}}},exec.signal);}
        result.content=[{type:'text',text:JSON.stringify(preview)}];
      }
      return result;
    }});
    agent.ctx.effect(()=>()=>ctx.coalDataAccess.functions.delete(agent));
    return attachMcpTools(ctx,agent,binding,selected,(tool,args,exec)=>ctx.coalDataAccess.functions.get(agent)?.query(tool.mcp!.rawName,args,exec));
  }));
}
