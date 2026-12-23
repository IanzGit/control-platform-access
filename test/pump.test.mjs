import test from 'node:test';
import assert from 'node:assert/strict';
import {createQueryCatalog} from '../src/integration/webapi/catalog.mjs';
import pump,{PUMP_API_URLS,pumpEnvelope,fetchAllPumpPoints} from '../src/integration/webapi/methods/equipment/pump.mjs';
test('23 个水泵接口精确进入只读目录，不放行同前缀邻居',()=>{
  const c=createQueryCatalog();assert.equal(PUMP_API_URLS.length,23);for(const url of PUMP_API_URLS)assert.equal(c.describeApi(url).error,undefined,url);
  const reports=pump.methods.filter(method=>!PUMP_API_URLS.includes(method.url));
  assert.equal(reports.length,5);
  for(const report of reports)assert.equal(c.describeApi(report.url).error,'url_not_in_catalog',report.url);
  assert.equal(c.describeApi('/Customize/AISupport/WaterPumpRealDataOther').error,'url_not_in_catalog');assert.equal(c.describeApi('/Customize/AISupport/SaveWaterPump').error,'url_not_in_catalog');
});
test('映射只使用真实参数并补齐目录要求的空筛选',()=>{
  const c=createQueryCatalog();for(const m of pump.methods.filter(method=>PUMP_API_URLS.includes(method.url))){const p=m.mapParams({addrId:1,addrIds:1,subSysIds:1009});const allowed=new Set(c.describeApi(m.url).params.map(p=>p.name));for(const key of Object.keys(p))assert.ok(allowed.has(key),m.action+':'+key);}
  assert.equal(pump.methods.find(m=>m.action==='pump-point-real-datas').mapParams({addrIds:1}).filterTxt,'');
  assert.match(pump.methods.find(m=>m.action==='pump-point-real-datas').validateParams({addrIds:-1}),/正整数/);
});
test('嵌套对象和分组保留，部分页面与缺表不能宣称完整',()=>{
  const result=pumpEnvelope({rows:[{Id:1,nested:[{n:2}]}],total:10});assert.equal(result.truncated,true);assert.equal(result.rows[0].nested[0].n,2);
  assert.equal(pumpEnvelope([],{}, {missingSourceTable:true}).truncated,true);assert.equal(pumpEnvelope([]).total,0);
});
test('分页完整合并；重复页、变更总数、失败页拒绝发布',async()=>{
  const fetch=async(_u,p)=>({data:{rows:[{Id:p.pageIndex}],total:2,pageCount:2}});
  assert.equal((await fetchAllPumpPoints(fetch,{})).data.rows.length,2);
  assert.equal((await fetchAllPumpPoints(async()=>({data:{rows:[],total:0,pageCount:0}}),{})).data.rows.length,0);
  assert.equal((await fetchAllPumpPoints(async()=>({data:{rows:[{Id:1}],total:2,pageCount:2}}),{})).error,'pump_paging_repeated');
  assert.equal((await fetchAllPumpPoints(async(_u,p)=>p.pageIndex===2?{error:'fail'}:fetch(_u,p),{})).error,'fail');
  assert.equal((await fetchAllPumpPoints(async(_u,p)=>({data:{rows:[{Id:p.pageIndex}],total:p.pageIndex===1?2:3,pageCount:2}}),{})).error,'pump_paging_changed');
});
test('共用 URL 选择冷层默认加工并保留专项动作',async t=>{
  const catalog=createQueryCatalog();
  const overlapping=[
    ['/Monitor/MReal/GetPointRealDatas',['pump-point-real-datas','pressure-realtime']],
    ['/Synth/Disaster/GetDWarnRStatus',['list-realtime-warning-areas','pump-disaster-warning-status','pressure-warnings','water-realtime-warnings']],
    ['/StaffOrient/Real/StaAreaRealStaffCount',['list-realtime-area-staff-counts','pump-area-real-staff-count']],
  ];
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({IsSuccess:true,Data:[]})));
  for(const [url,actions] of overlapping){
    const doc=catalog.describeApi(url);
    assert.deepEqual(doc.processed_actions,actions);
    const params=Object.fromEntries(doc.params.filter(p=>p.required).map(p=>[p.name,'1']));
    params.addrIds=1;
    assert.equal((await catalog.callApi(url,params)).action,actions[0]);
  }
  const warningUrl='/Synth/Disaster/GetDWarnRStatus';
  const warningParams={filter:'',valueTypeIds:'',addrId:1,disasterFlag:1,warnRiskFlag:0};
  const general=await catalog.callApi(warningUrl,warningParams);
  const pumpWarning=await catalog.callApi(warningUrl,warningParams,'pump-disaster-warning-status');
  assert.equal(general.data.view,undefined);
  assert.equal(pumpWarning.data.view,'pump-data');
  assert.equal(pumpWarning.data.stats.warningRecords,0);
  for(const action of ['pressure-warnings','water-realtime-warnings']){
    const result=await catalog.callApi(warningUrl,warningParams,action);
    assert.equal(result.action,action);
    assert.equal(result.data.total,0);
    assert.equal(result.data.truncated,false);
  }
  globalThis.fetch.mock.mockImplementation(async()=>Response.json({IsSuccess:true,Data:{total:0}}));
  for(const action of overlapping[1][1]){
    const result=await catalog.callApi(warningUrl,warningParams,action);
    assert.equal(result.data.truncated,true,action);
  }
});
