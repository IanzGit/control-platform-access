import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {PluginDefinition} from '../../../shared/plugin-contract.ts';
import {dataCapabilities} from './capabilities.ts';
export async function controlPlatformAccessPlugin(root:string):Promise<PluginDefinition>{
 const manifest=JSON.parse(await readFile(join(root,'plugins/control-platform-access/dist/manifest.json'),'utf8'));
 return {contractVersion:1,id:'control-platform-access',name:'管控平台数据接入',version:'0.2.0',resourceId:'coal.plugin.control-platform-access',directory:'plugins/control-platform-access',
  description:'只读取数、数据动作检索、事实口径；不包含查询结果存储与查数回答策略。',
  ...dataCapabilities(manifest),host:'dist/host.js',agent:'dist/agent.js',
  services:[{id:'control-platform-access.v1',version:1,methods:['execute','description','searchActions','describeAction','describeApi']}],
  runtimeConfig:{description:manifest.description}};
}
export interface DataRequest {tool:string;arguments:Record<string,unknown>}
