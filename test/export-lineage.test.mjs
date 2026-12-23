import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureOwner} from '../../query/src/integration/storage.mjs';
import {createViewChannel} from '../../query/src/integration/storage/view-channel.mjs';
import {snapshotService} from '../../query/src/services/snapshots.ts';
import {exportQueryData} from '../../query/src/services/export-data.ts';
import {dataDescription} from '../src/services/data.mjs';
import {fileURLToPath} from 'node:url';
process.env.QUERY_DOMAINS_FILE = fileURLToPath(new URL('../../query/answers/domains.yaml', import.meta.url));

test('导出组合的一张表仍登记整棵来源，撤销另一域后同一快照也无法再导出',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'coal-lineage-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const home=await ensureOwner(dir,'user','session'),channel=createViewChannel({home});
  const names=['mcp__control-platform__mine','mcp__control-platform__gas','query_export_data'];
  const binding={userId:'user',sessionId:'session',tools:names};
  const selected=new Set(names);
  const exec={name:'query_export_data',callId:'c',signal:new AbortController().signal,agent:{ctx:{tools:{get:name=>selected.has(name)}},session:{seq:1}}};
  const ctx={shellRuntime:{rootOf:()=>binding,authorize:async()=>{}},
    analysis:{taskIdentity:()=>({session:'session',task:'session',run:'one'}),artifacts:{save:async(_s,_t,_d,source)=>({id:'result',source})},taskResults:{save:async()=>{}}}};
  ctx.coalQuery={snapshots:snapshotService(ctx,dir)};
  const description=dataDescription();
  const alarm=description.methods.find(m=>m.action==='alarm-detail' && m.domains.includes('gas'));
  const datasets=Object.fromEntries(['mine','gas'].map(tool=>{
    const ref=channel.project({title:tool,rows:[{v:1}],total:1},{tool,complete:true,...(tool==='gas'?{url:alarm.url,action:alarm.action,fieldUnits:alarm.fieldUnits}:{})}).dataRef;
    return [tool,{dataRef:ref,description:tool,fields:['total']}];
  }));
  const derived=await ctx.coalQuery.snapshots.save({presentation:{title:'综合'},datasets},exec);
  const args={dataRef:derived.dataRef,dataset:'mine'};
  const artifact=await exportQueryData(ctx,args,exec);
  assert.equal(artifact.source.lineageVersion,1);
  assert.equal(artifact.source.tool,'query_export_data');
  assert.deepEqual(artifact.source.sourceTools,[...names].sort());
  assert.equal(artifact.source.query.tool,'mine');
  assert.equal(artifact.source.fieldUnits,undefined);
  const gas=await exportQueryData(ctx,{...args,dataset:'gas'},exec);
  assert.equal(gas.source.fieldUnits.ExTime,'秒');
  assert.deepEqual(gas.source.fieldUnits.MaxValue,{column:'Unit'});
  selected.delete('mcp__control-platform__gas');
  await assert.rejects(exportQueryData(ctx,args,exec),/未获准/);
});
