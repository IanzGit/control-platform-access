/** 矿压只读接口。保留上游字段、单位与缺失值，不在数据层判定风险或生成处置措施。 */
import { warningStatus } from '../disaster/disaster-warning.mjs';

const id = (v) => Number.isSafeInteger(Number(v)) && Number(v) > 0;
const date = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v+'T00:00:00Z').toISOString().slice(0,10) === v;
const common = {unitId:'煤矿 ID；省略使用可信连接的默认范围',addrId:'地点地址 ID（不是 WorkingFaceId）'};
const time = {startDate:'开始日期 YYYY-MM-DD，含当天',endDate:'结束日期 YYYY-MM-DD，含当天，最多31天'};
const range = p => ({bTime:p.startDate+' 00:00:00',eTime:p.endDate+' 23:59:59'});
const scope = p => Object.fromEntries(['unitId','addrId'].filter(k=>p[k]!==undefined).map(k=>[k,p[k]]));
const validate = (p,required=[],historical=false) => {
  for(const k of [...required,...['unitId','addrId','areaModelId','indexId','workflowId'].filter(k=>p[k]!==undefined)])if(!id(p[k]))return `${k} 必须是来自目录的正整数 ID`;
  if(historical){if(!date(p.startDate)||!date(p.endDate))return '必须提供有效 startDate/endDate';const days=(Date.parse(p.endDate)-Date.parse(p.startDate))/86400000+1;if(days<1||days>31)return '日期范围须为1至31个自然日，不会静默截短';}
};
/** 单页必须保留总数；没有可靠的分页证据时不能把大 pageSize 当成全量保证。 */
export function pressureTable(data,_params={},meta={}){
  const rows=Array.isArray(data)?data:Array.isArray(data?.rows)?data.rows:data&&typeof data==='object'?[data]:[];
  const total=Number.isFinite(Number(data?.total))?Number(data.total):rows.length;
  const truncated=data?.truncated===true||total>rows.length||Number(data?.pageCount)>1||meta.missingSourceTable===true;
  // LUTime/DefTime 是定义或配置维护时间，不能冒充观测刷新时间。
  const times=rows.flatMap(r=>['ValueTime','StaTime','StaBeginTime','ATime','HBTime','BTime','ETime'].map(k=>r[k]).filter(v=>typeof v==='string')).sort();
  return {total,returned:rows.length,truncated,rows,columns:data?.columns?.map(c=>typeof c==='string'?c:c.ColumnName??c.field).filter(Boolean),stats:{rowCount:rows.length,latestSourceTime:times.at(-1)??null},
    notes:[...(truncated?['上游结果不完整或来源表缺失，当前范围无法计算全量指标。保留请求条件并说明缺口。']:[]),...(meta.sourcePageCount?[`已按原查询条件核对 ${meta.sourcePageCount} 页，共 ${total} 条。`]:[]),...(!rows.length?['本次无记录，不等于监测值为零或安全正常。']:[]),'保留上游单位与状态码；没有单位时不能擅自把压力换算成支撑力。']};
}
export function supportHistoryTable(data,p,meta){
  const table=pressureTable(data,p,meta),flat=[];
  for(const row of table.rows){
    if(row.Data===undefined){flat.push(row);continue;}
    let nested=row.Data;if(typeof nested==='string'){try{nested=JSON.parse(nested);}catch{throw new Error('支架历史嵌套 Data 无法解析');}}
    const child=pressureTable(nested,p,meta);table.truncated ||= child.truncated;
    const {Data,...identity}=row;for(const sample of child.rows)flat.push({...identity,...sample});
  }
  return {...table,total:flat.length,parentTotal:table.total,returned:flat.length,rows:flat,columns:undefined,stats:pressureTable(flat).stats,notes:[...table.notes,'上游按设备嵌套返回时展开为设备×时间记录，parentTotal 是设备数，不是采样数。']};
}
const method=(action,desc,url,params,mapParams,required=[],historical=false,transform=pressureTable)=>({action,desc,url,params,
  mapParams:p=>{const invalid=validate(p,required,historical);if(invalid)throw new Error(invalid);return mapParams(p);},transform,returns:{rows:'完整已返回行，模型仅预览；分析使用导出的制品',truncated:'true 时禁止全量分析'},
  caveats:['AddrId 是主数据地址编码；不使用预警区域或模型 ID 代替。来源时间可能滞后于查询时间。']});
export const pressureGroups=[{domain:'geology',methods:[
 method('pressure-exceptions','地点矿压历史无监测值记录，保留原始状态及时长，分子系统读取','/Monitor/MHis/GetPointHisExRecord',{...common,...time,subSysId:'矿压子系统 ID'},p=>({...scope(p),...range(p),subSysId:p.subSysId,statusIds:'0',addrTypeIds:'',pointId:'',statusLevels:'',filterTxt:''}),['addrId'],true),
 method('pressure-point-status','矿压测点状态统计，按地点和设备模型分组','/PresMonitor/PMReal/SummaryPointsStatus',common,p=>({...scope(p),groupBy:3}),['addrId']),
 method('pressure-average-resistance','支架平均阻力原始数据','/AI/API/GetZJAVGData',{...common,...time},p=>({AddrId:p.addrId,UnitId:p.unitId,BTime:range(p).bTime,ETime:range(p).eTime}),['addrId'],true),
 {...method('pressure-support-cycles','液压支架初撑力、末阻力、最大及平均阻力记录','/PresMonitor/His/GetHCycleChart_Data',{...common,...time},p=>({...scope(p),...range(p)}),['addrId'],true),
  pagination:{pageParam:'_pageNum',sizeParam:'_pageSize',rowNumberField:'Sys_RowIndex_Number'}},
 method('pressure-support-settings','工作面支架阻力上限 UAlarm 与下限 DAlarm；只读取配置','/PresMonitor/Bracket/GetWorkFaceSet',common,p=>({AddrId:p.addrId,UnitId:p.unitId}),['addrId']),
 method('pressure-face-events','工作面周期来压事件与步距','/PresMonitor/His/GetHisAComming_Data',{...common,...time},p=>({...scope(p),...range(p)}),['addrId'],true),
 method('pressure-support-events','支架周期来压与动载系数','/PresMonitor/His/GetHisHComming',{...common,...time},p=>({...scope(p),...range(p)}),['addrId'],true),
 method('pressure-support-history','支架阻力时间序列；设备嵌套数据展开供云图分析','/PresMonitor/His/GetSupportStressByAddrId',{...common,...time},p=>({addrId:p.addrId,UnitId:p.unitId,bDate:range(p).bTime,eDate:range(p).eTime,mtypeId:10331,prop:14,_pageSize:100000,_pageNum:1}),['addrId'],true,supportHistoryTable),
 method('pressure-realtime','矿压实时监测点，保留状态、测值类型、地点和源时间','/Monitor/MReal/GetPointRealDatas',{...common,mValueTypeIds:'可选测值类型 ID 逗号串',sLevel:'可选上游状态等级，240 是旧接口故障筛选码'},p=>({unitId:p.unitId,addrIds:p.addrId,subSysIds:'1020,1022',mValueTypeIds:p.mValueTypeIds??'',sLevel:p.sLevel,addrTypeIds:'',filterTxt:'',pointIds:'',cpropIds:'',devClassIds:'',bDevClassIds:'',similarTxt:'',sLevels:'',pointRWs:''}),['addrId']),
 method('pressure-roadway-history','巷道按天统计值，保留 PointId、StaTime、最大最小值及单位','/Monitor/MHis/GetStaRecord2',{...common,...time,mTypeId:'测值类型 ID 逗号串，必须来自类型目录'},p=>({...scope(p),...range(p),mTypeId:p.mTypeId,pointIds:'',statusIds:'',cycle:1440}),['addrId'],true),
]},{domain:'disaster',methods:[
 method('pressure-warnings','顶板矿压预警总览，保留上游预警等级及原因',warningStatus.url,common,
  p=>warningStatus.mapParams({...scope(p),disasterFlag:16}),[],false,(data,p,meta)=>{
    const table=warningStatus.transform(data,p,meta);
    return pressureTable({...table,columns:data?.columns},p,meta);
  }),
 method('pressure-indicators','地点顶板矿压预警指标及上游模型标识','/Synth/Disaster/GetDWarnRStatusByAddrId',common,p=>({AddrId:p.addrId,UnitId:p.unitId,DisasterFlag:16}),['addrId']),
 method('pressure-warning-detail','预警指标中间数据明细，仅使用指标结果返回的标识','/Synth/Disaster/FindDWarnMiddleDataDetail_Data',{unitId:'煤矿 ID',areaModelId:'指标返回的 AreaModelId',indexId:'指标返回的 Id'},p=>({UnitId:p.unitId,AreaModelId:p.areaModelId,IndexId:p.indexId}),['unitId','areaModelId','indexId']),
]},{domain:'production',methods:[
 method('pressure-advance','采煤工作面日进尺原始记录，cycles=3/typeLists=21','/PMDispatch/PIndex/GetPT_Actual',{...common,...time},p=>({...scope(p),...range(p),cycles:3,typeLists:21}),['addrId'],true),
]},{domain:'emergency',methods:[
 method('workflow-templates','工单模板只读目录，可用关键词过滤','/Base/OM_Workflow/Query',{unitId:common.unitId,keyword:'模板名称关键词，空串为全部'},p=>({unitId:p.unitId,filterTxt:p.keyword??''})),
 method('workflow-template-detail','工单模板步骤与处理人，实际下发由矿压插件执行并由框架确认','/Synth/WorkFlow/GetOneWorkflowDetail',{workflowId:'模板 ID',stepId:'步骤 ID，默认1'},p=>({workFlowId:p.workflowId,stepId:p.stepId??1}),['workflowId']),
]}];
export const PRESSURE_API_URLS=pressureGroups.flatMap(g=>g.methods.map(m=>m.url));
// GetWorkFaceSet 含 Set 但只读取配置；Summary 动词未命中通用只读表。逐 URL 核验，不扩大整个 PresMonitor。
export const PRESSURE_REVIEWED_READ_URLS=['/PresMonitor/Bracket/GetWorkFaceSet','/PresMonitor/PMReal/SummaryPointsStatus','/PresMonitor/His/GetSupportStressByAddrId','/Synth/Disaster/GetDWarnRStatusByAddrId'];
const entry=(url,name,fields)=>({url,name,group:'矿压迁移.只读接口',action:url.split('/').at(-1),post:true,params:fields.map(name=>({name,required:false,type:'String',desc:'见对应数据动作参数映射'}))});
export const PRESSURE_EXTRA_ENTRIES=[
 entry('/AI/API/GetZJAVGData','获取支架平均阻力',['AddrId','UnitId','BTime','ETime']),
 entry('/PresMonitor/Bracket/GetWorkFaceSet','读取支架阻力阈值',['AddrId','UnitId']),
 entry('/PresMonitor/His/GetSupportStressByAddrId','读取支架阻力历史',['addrId','UnitId','bDate','eDate','mtypeId','prop','_pageSize','_pageNum']),
 entry('/Synth/Disaster/GetDWarnRStatusByAddrId','读取地点矿压指标',['AddrId','UnitId','DisasterFlag']),
 entry('/Synth/Disaster/FindDWarnMiddleDataDetail_Data','读取预警指标明细',['UnitId','AreaModelId','IndexId']),
 entry('/Synth/WorkFlow/GetOneWorkflowDetail','读取工单模板步骤',['workFlowId','stepId']),
];
