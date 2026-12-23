import type {PluginDefinition,ToolCapability} from '../../../shared/plugin-contract.ts';
/** 同一份定义用于预设工具契约、运行授权和管理目录；资源 ID 保持不变，MCP 名与 group 随 sourceId（sources.yaml）。
 *  查询结果存储与导出能力已迁入 query（query_export_data 由其注册），本插件只保留纯数据执行工具。
 *  资源 ID 沿用历史 `coal.query.<tool>`：跨插件 requires 依赖它，且文档约定历史资源 ID 不因搬迁改名。 */
export function dataCapabilities(manifest:any):Pick<PluginDefinition,'tools'|'skills'|'mcpGroups'> {
  const sourceId=String(manifest.description?.sourceId??'');
  if(!/^[a-z][a-z0-9_-]{1,63}$/.test(sourceId))throw new Error('清单缺少合法 sourceId（sources.yaml 未生效）：'+JSON.stringify(manifest.description?.sourceId));
  const tools:ToolCapability[]=manifest.tools.map((t:any)=>({id:'coal.query.'+t.name,name:'mcp__'+sourceId+'__'+t.name,title:t.title??t.name,description:t.description??t.name,
    inputSchema:t.inputSchema,outputSchema:t.outputSchema,mcp:{group:sourceId,rawName:t.name}}));
  return {tools,skills:[],
    mcpGroups:[{id:sourceId,name:sourceId,transport:'stdio'}]};
}
