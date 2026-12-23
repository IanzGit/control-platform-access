import test from 'node:test';
import assert from 'node:assert/strict';
import {createCatalog} from '../src/integration/webapi/client.mjs';
import {readNumberedPages} from '../src/integration/webapi/numbered-pages.mjs';
import {createRegistry} from '../src/services/registry.mjs';

test('库存接口按方法声明补页，同地址的单页动作及原始读取各自保留原行为',async t=>{
  const url='/Inventory/GetBalances';
  const base={url,transform:data=>data};
  const methods=[{domain:'inventory',methods:[
    {...base,action:'first-page'},
    {url,action:'all-balances',pagination:{pageParam:'cursorPage',sizeParam:'limit',rowNumberField:'ordinal'}},
  ]}];
  const catalog=createCatalog({methods,exactUrls:[url],extraEntries:[{
    url,action:'GetBalances',name:'库存',params:[{name:'warehouse'}],
  }]});
  const registry=createRegistry({domains:[{id:'inventory',title:'库存'}],methods,fetchData:catalog.fetchData});
  const queries=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const params=Object.fromEntries(new URL(input,'http://localhost').searchParams);
    const number=Number(params.cursorPage??1);
    queries.push(params);
    return Response.json({rows:[{ordinal:number,units:5}],total:2,pageSize:1,pageIndex:number,pageCount:2,unit:'件'});
  });
  const filters={warehouse:'甲库',cursorPage:99,limit:99};
  const all=await registry.dispatch('inventory','all-balances',filters);
  assert.deepEqual(all.rows,[{ordinal:1,units:5},{ordinal:2,units:5}]);
  assert.equal(all.unit,'件');
  assert.deepEqual(queries,[{warehouse:'甲库'},{warehouse:'甲库',cursorPage:'2',limit:'1'}]);
  const cold=await catalog.callApi(url,filters,'all-balances',value=>value);
  assert.deepEqual(cold.data,all);
  queries.length=0;
  const single=await registry.dispatch('inventory','first-page',filters);
  assert.equal(single.rows.length,1);
  await catalog.callApi(url,filters,'raw');
  assert.deepEqual(queries,[{warehouse:'甲库'},{warehouse:'甲库'}]);
});

test('编号表分页错序、重叠内容变化、总数不符或失败时不交付部分记录',async()=>{
  const rows=[1,2,3].map(ordinal=>({ordinal,value:7}));
  const first={data:{total:3,pageIndex:1,pageCount:2,pageSize:2,rows:rows.slice(0,2)}};
  const last={...first.data,pageIndex:2,rows:rows.slice(2)};
  const read=second=>readNumberedPages(first,'ordinal',async()=>second);
  assert.deepEqual((await read({data:last})).data.rows,rows);
  for(const bad of [{data:{...last,pageIndex:1}},{data:{...last,total:4}},{data:{...last,rows:[]}},
    {data:{...last,rows:[rows[1]]}},{data:{...last,rows:[{...rows[0],value:9},...rows.slice(1)]}},
    {data:last,upstreamMeta:{missingSourceTable:true}},{error:'upstream_unreachable'}]){
    const failed=await read(bad);assert.ok(failed.error);assert.equal(failed.data,undefined);
  }
  assert.ok((await readNumberedPages({data:{...first.data,pageCount:1,total:1}},'ordinal')).error);
  assert.deepEqual((await readNumberedPages({data:{rows:[],total:0,pageCount:0}},'ordinal')).data.rows,[]);
});
