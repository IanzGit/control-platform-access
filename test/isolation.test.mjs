import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync,readdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createViewChannel} from '../../query/src/integration/storage/view-channel.mjs';
import {createDataRuntime,dataDescription} from '../src/services/data.mjs';
import {createDataTools,dataInstructions} from '../src/tools/definitions.mjs';
import {fileURLToPath} from 'node:url';
process.env.QUERY_DOMAINS_FILE = fileURLToPath(new URL('../../query/answers/domains.yaml', import.meta.url));
test('数据执行不装载回答资产，目录登记 28 个数据工具和 230 个方法',async()=>{
 const {domains,methods}=dataDescription(),runtime=createDataRuntime(),tools=createDataTools({domains,answers:runtime,catalog:runtime.catalog});
 const pressure=methods.filter(m=>m.action.startsWith('pressure-')||m.action.startsWith('workflow-')),pump=methods.filter(m=>m.action.startsWith('pump-'));
 const fire=methods.filter(m=>m.action.startsWith('fire-'));
 assert.equal(fire.length,2);assert.ok(fire.every(m=>m.domains.includes('disaster')));
 assert.equal(pressure.length,18);assert.equal(pump.length,28);assert.equal(methods.length-pressure.length-pump.length-fire.length,182);assert.equal(methods.length,230);assert.equal(tools.length,28);
 for(const name of ['answer','search_capabilities','get_user_persona','get_user_domain_weights'])assert.ok(!tools.some(t=>t.name===name));
 const results=runtime.searchActions('隐患');assert.ok(results.hits.length);assert.ok(results.hits.every(h=>h.action&&h.tool));
 assert.equal(results.skills,undefined);assert.equal(results.userPreferences,undefined);
 assert.doesNotMatch(dataInstructions(domains,runtime.catalog),/search_capabilities|answer operation|人设/);
 const files=readdirSync(new URL('../src',import.meta.url),{recursive:true}).filter(f=>/\.(mjs|ts)$/.test(f));
 for(const file of files){const text=readFileSync(new URL('../src/'+file.replaceAll('\\','/'),import.meta.url),'utf8');
  assert.doesNotMatch(text,/from ['"][^'"]*plugins\/query|MINE_ANSWER_HOME|createAnswerRuntime|loadDefinitions/,file);}
});

test('数据返回仅带事实规则，保持原参数转换与统计口径',async()=>{
 const requests=[],{domains}=dataDescription();
 const registry={listActions:()=>({actions:[]}),dispatch:async(domain,action,params)=>{requests.push({domain,action,params});return {rows:[{id:1}],total:1,stats:{byType:{检查:1}},answerRules:{malicious:true}};}};
 const runtime=createDataRuntime({domains,registry,catalog:{describeApi:()=>({method:'POST'})},channel:{project:(v,source)=>({...v,source})}});
 const result=await runtime.queryDomain('hazard','list-now',{keyword:'测试'});
 assert.equal(result.total,1);assert.deepEqual(result.stats.byType,{检查:1});assert.equal(result.source.params.likeStr,'测试');
 assert.equal(result.answerRules,undefined);assert.ok(result.caveats.some(c=>c.includes('一般隐患')));assert.ok(result.dataRules.constraints.some(c=>c.includes('不同口径')));
 assert.doesNotMatch(JSON.stringify(result.dataRules),/echarts|正文用|Skill|人设/);
 assert.equal(result.source.tool,'hazard');assert.equal(requests.length,1);
});

test('查询快照保留相同输入的完整行、统计和来源，即使预览被裁剪',async t=>{
 const home=mkdtempSync(join(tmpdir(),'coal-query-'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const channel=createViewChannel({home,previewRows:1});
 const rows=[{id:1},{id:2}],stats={count:2};
 const registry={dispatch:async()=>({rows,total:2,stats,truncated:false})};
 const runtime=createDataRuntime({registry,channel,catalog:{describeApi:()=>({method:'POST'})}});
 for(const [domain,action] of [['mine','list'],['mine','face-list'],['hazard','list-now']]){
  const result=await runtime.queryDomain(domain,action,{});
  const snapshot=channel.read(result.dataRef);
  assert.equal(result.returned,1);
  assert.deepEqual(snapshot.rows,rows);
  assert.deepEqual(snapshot.stats,stats);
  assert.equal(snapshot.total,2);
  assert.equal(snapshot.truncated,false);
  assert.deepEqual(snapshot.source,result.source);
  assert.equal(snapshot.source.domain,domain);
  assert.equal(snapshot.source.action,action);
  assert.equal(snapshot.source.complete,true);
 }
});
