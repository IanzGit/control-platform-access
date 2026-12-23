import {pathToFileURL} from 'node:url';
import {makeServer,serveStdio} from './kit.mjs';
import {createDataRuntime,dataDescription,SOURCE_ID} from '../../services/data.mjs';
import {createPassthroughChannel} from '../../services/passthrough.mjs';
import {createDataTools,dataInstructions} from '../../tools/definitions.mjs';
import {createWatcher} from '../config/watcher.mjs';
for(const key of ['MINE_RUNTIME_ADAPTER','UPSTREAM_BASE','COAL_AUTH_URL','COAL_AUTH_TOKEN','QUERY_DOMAINS_FILE','SOURCES_FILE'])
 if(!process.env[key])throw new Error('缺少可信数据运行配置：'+key);
const integration=await import(pathToFileURL(process.env.MINE_RUNTIME_ADAPTER).href);
// 热刷：权威花名册、sources.yaml 与动态清单（host 层生成）摘要变了，就在下一次工具调用前重建运行实例。
// 域清单变化只影响已有工具的派发与描述（工具面/枚举在握手时定死，域增删等下次进程装配生效）。
const watcher=createWatcher([process.env.QUERY_DOMAINS_FILE,process.env.SOURCES_FILE,process.env.API_CATALOG_FILE].filter(Boolean));
let domains,runtime;
const load=()=>{const {domains:d}=dataDescription();domains=d;runtime=createDataRuntime({domains,channel:createPassthroughChannel(),authorize:integration.authorizeQuery});return runtime;};
load();
const answers=()=>{if(watcher.changed())load();return runtime;};
const server=makeServer('mcp-data-query','0.4.0',dataInstructions(domains,runtime.catalog));
for(const {name,execute,...definition} of createDataTools({domains,answers,catalog:runtime.catalog}))server.registerTool(name,definition,execute);
await serveStdio(server,SOURCE_ID);
