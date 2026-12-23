import {mkdir,writeFile,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {parseDocument} from 'yaml';
import {buildServer} from '../../../shared/build/index.mjs';
import {dataDescription} from '../src/services/data.mjs';
import {dataToolCatalog} from '../src/tools/definitions.mjs';
export async function buildPlugin(root){
 // 域清单读 query 维护的权威花名册（同级目录）；构建期显式传路径，运行期由 QUERY_DOMAINS_FILE 注入。
 const description=dataDescription(join(root,'..','query','answers','domains.yaml')),tools=dataToolCatalog(description.domains);
 if(tools.length!==28)throw Error('数据 MCP 工具数量变化');
 // 数据源声明（sourceId/title/kind）随 description 一起进 manifest，供 query 多源装配识别本源。
 const sourceDoc=parseDocument(readFileSync(join(root,'sources.yaml'),'utf8').replace(/^\uFEFF/,''),{uniqueKeys:true});
 if(sourceDoc.errors.length||sourceDoc.warnings.length)throw new Error('sources.yaml 无效：'+[...sourceDoc.errors,...sourceDoc.warnings].map(e=>e.message).join('; '));
 const source=sourceDoc.toJS({maxAliasCount:20})??{};
 if(typeof source.sourceId!=='string'||!/^[a-z][a-z0-9_-]{1,63}$/.test(source.sourceId))throw new Error('sources.yaml 缺少合法 sourceId');
 await mkdir(join(root,'dist'),{recursive:true});
 await buildServer(root,{index:'src/index.ts',host:'src/integration/host.ts',agent:'src/agent.ts'});
 await copyFile(join(root,'src/integration/mcp-adapter.mjs'),join(root,'dist/mcp-adapter.mjs'));
 await writeFile(join(root,'dist/manifest.json'),JSON.stringify({tools,description:{...description,...source}},null,2));
 console.log(JSON.stringify({plugin:'control-platform-access',mcpTools:tools.length,methods:description.methods.length}));
}
