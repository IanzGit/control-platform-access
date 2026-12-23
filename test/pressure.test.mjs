import test from 'node:test';import assert from 'node:assert/strict';
import {createQueryCatalog} from '../src/integration/webapi/catalog.mjs';
import {pressureGroups,PRESSURE_API_URLS,pressureTable,supportHistoryTable} from '../src/integration/webapi/methods/geology/pressure.mjs';
test('矿压读接口逐条开放，工单写入不进入任何数据目录',()=>{const catalog=createQueryCatalog();for(const url of PRESSURE_API_URLS)assert.ok(!catalog.describeApi(url).error,url);assert.ok(catalog.describeApi('/Synth/WorkFlow/CreateWorkTaskByRobot').error);assert.ok(catalog.describeApi('/PresMonitor/Bracket/SetWorkFaceSet').error);});
test('矿压动作字段映射覆盖必填参数、日期与地点校验',()=>{const catalog=createQueryCatalog();for(const group of pressureGroups)for(const m of group.methods){const p=m.mapParams({addrId:1,unitId:2,areaModelId:3,indexId:4,workflowId:5,mTypeId:'12012',subSysId:1020,startDate:'2026-01-01',endDate:'2026-01-04'});for(const field of catalog.describeApi(m.url).params)if(field.required&&!field.def)assert.notEqual(p[field.name],undefined,m.action+':'+field.name);}
 const m=pressureGroups[0].methods.find(m=>m.action==='pressure-support-cycles');assert.throws(()=>m.mapParams({addrId:1,startDate:'2026-01-01',endDate:'2026-03-01'}));assert.throws(()=>m.mapParams({addrId:'abc'}));
});
test('保留截断、缺失来源、空值及设备嵌套历史的真实行数',()=>{
 assert.equal(pressureTable({total:20,rows:[{Value:null}]}).truncated,true);assert.equal(pressureTable({total:0,rows:[]},{},{missingSourceTable:true}).truncated,true);
 const t=supportHistoryTable({total:1,rows:[{PointId:1,Data:[{StaTime:'2026-01-01',MaxValue:12},{StaTime:'2026-01-02',MaxValue:null}]}]});assert.equal(t.parentTotal,1);assert.equal(t.total,2);assert.equal(t.rows[1].MaxValue,null);assert.equal(t.rows[0].PointId,1);
});
import workingFace from '../src/integration/webapi/methods/mine/working-face.mjs';

test('循环数据的加工层和目录入口保留原查询条件，累计末页仅登记一次',async t=>{
  const rows=Array.from({length:5},(_,i)=>({Sys_RowIndex_Number:i+1,HCode:1,MaxValueP:7}));
  const scope={unitId:'1',addrId:'2',bTime:'2026-11-01 00:00:00',eTime:'2026-12-01 23:59:59'};
  const calls=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const query=Object.fromEntries(new URL(input,'http://localhost').searchParams);
    const {_pageNum,_pageSize,...conditions}=query;
    assert.deepEqual(conditions,scope);
    const page=Number(_pageNum??1);calls.push(page);
    if(page>1)assert.equal(_pageSize,'2');
    return Response.json({IsSuccess:true,Data:{total:5,pageIndex:page,pageCount:3,pageSize:2,rows:page===3?rows:rows.slice(2*(page-1),2*page)}});
  });
  const catalog=createQueryCatalog();
  const cycleDataUrl=pressureGroups[0].methods.find(m=>m.action==='pressure-support-cycles').url;
  const response=await catalog.fetchData(cycleDataUrl,{...scope,_pageNum:99});
  assert.deepEqual(response.data.rows,rows);
  const processed=await catalog.callApi(cycleDataUrl,scope,'pressure-support-cycles',value=>value);
  assert.deepEqual(processed.data.rows,rows);
  assert.equal(processed.data.truncated,false);
  assert.deepEqual(calls,[1,2,3,1,2,3]);
});


test('矿压按需导出工作面基础字段，默认列表和上游参数保持兼容',()=>{
 const list=workingFace.methods.find(m=>m.action==='face-list');
 const rows=[{Name:'面A',AddrId:17,WorkingLength:200,RoofLith:'砂岩',FloorLith:'-',VentilateTypeName:'U型',RoofTypeName:'直接顶'}];
 const plain=list.transform(rows,{}),pressure=list.transform(rows,{includePressureDetails:true});
 assert.equal(Object.hasOwn(plain.rows[0],'AddrId'),false);assert.equal(Object.hasOwn(plain.rows[0],'RoofLith'),false);
 assert.equal(pressure.rows[0].AddrId,17);assert.equal(pressure.rows[0].RoofLith,'砂岩');assert.equal(pressure.rows[0].FloorLith,null);assert.equal(pressure.rows[0].VentilateTypeName,'U型');
 assert.deepEqual(list.mapParams({addrId:17,unitId:2,includePressureDetails:true}),list.mapParams({addrId:17,unitId:2}));
});

test('采煤工作面台账按需返回身份字段并识别上游截断',()=>{
 const list=workingFace.methods.find(method=>method.action==='face-list');
 const row={Name:'面A',AddrId:17,Code:'A-01',RoofLith:'砂岩'};
 const projection={includeIdentity:true};
 const table={total:1,pageCount:1,rows:[row]};
 const plain=list.transform(table,{}).rows[0];
 const identity=list.transform(table,projection).rows[0];
 assert.deepEqual(identity,{...plain,AddrId:17,Code:'A-01'});
 const pressure=list.transform(table,{includePressureDetails:true}).rows[0];
 assert.deepEqual(list.transform(table,{...projection,includePressureDetails:true}).rows[0],{...pressure,Code:'A-01'});
 assert.deepEqual(list.mapParams({addrId:17,...projection}),{conTxt:'',status:'',addrId:17});
 assert.equal(list.transform({...table,total:2},projection).truncated,true);
 assert.equal(list.transform({...table,pageCount:2},projection).truncated,true);
 assert.equal(list.transform(table,projection,{missingSourceTable:true}).truncated,true);
 assert.equal(list.transform({total:0},projection).error,'invalid_upstream_response');
});
