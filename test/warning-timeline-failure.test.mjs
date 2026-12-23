import test from 'node:test';import assert from 'node:assert/strict';
import {METHOD_LIBRARY} from '../src/integration/webapi/methods/index.mjs';

// 预警等级时间线的失败处理：把"查询失败"与"确实没有记录"分开。
// 这两者的 rows 都可能是空数组，但结论相反——不区分就会把缺数当成当天零预警。
const def=METHOD_LIBRARY.flatMap(g=>g.methods).find(m=>m.action==='derive-warning-level-timeline');
const isDay=q=>Boolean(q.beginDate&&q.endDate)&&(new Date(q.endDate)-new Date(q.beginDate))===86400000;

// 用固定时间代替真实"今天"，让断言不受执行日期影响。
test.beforeEach(t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-18T10:00:00')});
});
// 上游返回：每天/每月的计数行。用一张表描述"哪段时间有记录、等级是多少"。
const makeFetch=(rows,{failMonth=(m)=>false,failDay=(d)=>false,nameFail=false}={})=>(url,q)=>{
  if(String(url).includes('GetDWarnHisWarnRecordV1'))return nameFail?{error:'upstream_500',message:'名称映射失败'}:{data:{rows:[{WLevel:4,WLevelName:'红色预警（Ⅰ级）'},{WLevel:0,WLevelName:'正常（无预警）'}]}};
  const begin=q.beginDate,end=q.endDate;
  if(isDay(q)){
    if(failDay(begin))return{error:'upstream_timeout',message:'模拟超时'};
    const hit=rows.filter(r=>r.date===begin);
    if(!hit.length)return{data:{rows:[{WLevel0Count:0,WLevel1Count:0,WLevel2Count:0,WLevel3Count:0,WLevel4Count:0,MaxWLevel:null}]}};
    const r=hit[0],counts={};for(const l of [0,1,2,3,4])counts[`WLevel${l}Count`]=r.level===l?1:0;
    return{data:{rows:[{...counts,MaxWLevel:r.level}]}};
  }
  if(failMonth(begin))return{error:'upstream_unreachable',message:'模拟网关不可达'};
  const inMonth=rows.filter(r=>r.date>=begin&&r.date<end);
  return{data:{rows:[{WLevel0Count:0,WLevel1Count:0,WLevel2Count:0,WLevel3Count:inMonth.length,WLevel4Count:0,MaxWLevel:inMonth.length?inMonth[0].level:null}]}};
};
async function run({addrId=200288,rows=[],options={},months=2,windowDays=7}={}){
  const p=def.mapParams({unitId:10002,addrId,disasterFlag:2,months,windowDays});
  const raw=await def.fetch(makeFetch(rows,options),p);
  return def.transform(raw.data,p);
}

test('全部查询成功：窗口覆盖完整，无缺失日期',async()=>{
  // 窗口 11-12~11-18，11-14 起红色预警
  const out=await run({rows:[{date:'2026-11-14',level:4}],months:1});
  assert.equal(out.stats.coverage,'complete');
  assert.equal(out.stats.windowCoverage,'complete');
  assert.deepEqual(out.stats.failedDates,[]);
  assert.equal(out.stats.failedDays,0);
  assert.equal(out.notes,undefined);
  // 窗口内只有 11-14 一天有记录，条宽按"延续至今"推断
  assert.equal(out.total,1);
  assert.equal(out.rows[0].incomplete,false);
});

test('覆盖窗口的整月失败：标为窗口级 failed，且锚点标记不可靠',async()=>{
  // 窗口前的 9 月有记录 → 会生成锚点铺满窗口；但 11 月整月查询失败是"未知"。
  const out=await run({rows:[{date:'2026-09-23',level:4}],months:3,options:{failMonth:(m)=>m.startsWith('2026-11')}});
  assert.equal(out.stats.windowCoverage,'failed');
  assert.equal(out.stats.coverage,'partial');
  // 窗口 7 天全部算未知，不能因为"没有记录"就当成零预警
  assert.equal(out.stats.failedDays,7);
  assert.deepEqual(out.stats.failedDates,['2026-11-12','2026-11-13','2026-11-14','2026-11-15','2026-11-16','2026-11-17','2026-11-18']);
  assert.deepEqual(out.stats.failedMonths.map(m=>m.from),['2026-11-01']);
  // 锚点是推断：窗口内未知时必须标 anchorUncertain，不能当作"一直持续"
  assert.equal(out.rows[0].anchor,true);
  assert.equal(out.rows[0].incomplete,true);
  assert.equal(out.rows[0].anchorUncertain,true);
  assert.match(out.notes[0],/查询失败/);
  assert.match(out.notes[0],/不代表窗口内实际记录到该等级/);
});

test('全部失败：coverage 为 failed，rows 为空不等于没有记录',async()=>{
  const out=await run({months:2,options:{failMonth:()=>true,nameFail:true}});
  assert.equal(out.stats.coverage,'failed');
  assert.equal(out.stats.windowCoverage,'failed');
  assert.equal(out.stats.monthOk,0);
  assert.equal(out.total,0);
  assert.equal(out.stats.failedDays,7);
  assert.match(out.notes[0],/rows 为空不代表没有记录/);
  // 名称映射失败要单独标出，但不影响"这是查询失败"的结论
  assert.equal(out.stats.nameMapFailed,true);
  assert.ok(out.notes.some(n=>/等级名/.test(n)));
});

test('窗口外失败：窗口内仍判为完整，但统计天数不能当作全区间',async()=>{
  const out=await run({rows:[{date:'2026-11-14',level:4}],months:3,options:{failMonth:(m)=>m.startsWith('2026-09')}});
  assert.equal(out.stats.coverage,'partial');
  assert.equal(out.stats.windowCoverage,'complete');
  assert.deepEqual(out.stats.failedDates,[]);
  assert.match(out.notes[0],/窗口之外有查询失败/);
  assert.match(out.notes[0],/daysWithRecord 只覆盖已取到的部分/);
});

test('有记录月份内单日失败：窗口外也计入 coverage，但不污染窗口日期',async()=>{
  // 9 月必须有记录，否则该月不会被逐日细化、单日失败无从触发。
  const out=await run({rows:[{date:'2026-09-20',level:3},{date:'2026-11-14',level:4}],months:3,options:{failDay:(d)=>d==='2026-09-15'}});
  assert.equal(out.stats.coverage,'partial');
  assert.equal(out.stats.windowCoverage,'complete');
  assert.deepEqual(out.stats.failedDates,[]);
  assert.equal(out.stats.failedRanges,1);
});

test('等级名映射失败：等级退化为"等级 N"，但不过度否定等级本身',async()=>{
  const out=await run({rows:[{date:'2026-11-14',level:4}],months:1,options:{nameFail:true}});
  assert.equal(out.stats.nameMapFailed,true);
  assert.equal(out.stats.coverage,'complete');
  assert.equal(out.notes.length,1);
  assert.match(out.notes[0],/等级代码本身有效/);
});

test('提示同时给出 notes 与 note：固定编排只读 data.note，缺了会丢失缺失提示',async()=>{
  const out=await run({rows:[{date:'2026-09-23',level:4}],months:3,options:{failMonth:(m)=>m.startsWith('2026-11')}});
  // 编排层读的是单个字符串 note；只有 notes 数组时这段提示会被丢掉。
  assert.equal(typeof out.note,'string');
  assert.ok(out.note.length>0);
  assert.equal(out.note,out.notes.join(' '));
  assert.match(out.note,/查询失败/);
  // 全部成功的场景不应凭空产生提示
  const ok=await run({rows:[{date:'2026-11-14',level:4}],months:1});
  assert.equal(ok.note,undefined);
  assert.equal(ok.notes,undefined);
});
