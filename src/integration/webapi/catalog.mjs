import {createCatalog} from './client.mjs';
import {METHOD_LIBRARY,LOCATION_API_URLS, LOCATION_REVIEWED_READ_URLS,PUMP_API_URLS, PUMP_EXTRA_ENTRIES,PRESSURE_API_URLS, PRESSURE_REVIEWED_READ_URLS, PRESSURE_EXTRA_ENTRIES,MINE_SAFETY_EXACT_URLS, MINE_SAFETY_REVIEWED_READ_URLS, MINE_SAFETY_EXTRA_ENTRIES,WATER_HAZARD_EXACT_URLS, WATER_HAZARD_REVIEWED_READ_URLS,} from './methods/index.mjs';
/** 固定只读目录与已核验接口；域查询和冷层共用同一方法库。 */
export function createQueryCatalog(){
return createCatalog({
  additionalUrls: [...LOCATION_API_URLS,...PUMP_API_URLS,...PRESSURE_API_URLS],
  reviewedReadUrls: [...LOCATION_REVIEWED_READ_URLS,...PUMP_API_URLS,...PRESSURE_REVIEWED_READ_URLS,...MINE_SAFETY_REVIEWED_READ_URLS,...WATER_HAZARD_REVIEWED_READ_URLS,'/OM/LObject/ObjectList'],
  reviewedNameUrls: PRESSURE_REVIEWED_READ_URLS,
  allowedGroups: [
    '精准定位.人员定位.人员实时.明细',
    '主数据管理', '/MasterData/',
    'Base.安全管理', '项目定制.风险点', '/Base/SafeM_', '/SafetyManagement/',
    // 灾害预警的接口
    '/Synth/Disaster/Get',
    // ↓ ID 解析热层用到的 7 个字典接口（/MasterData/ 已覆unit/staff两个 combobox）
    // 风险点只读，
    '/Synth/V1/SafeMonthSta',
    // 灾害预警只读
    '/Synth/Disaster/GetOneDWarnAreaRStatusDetail',
    '/Synth/DLP/GetDWarnRStatusOfKeyAreas', '/Synth/Disaster/FaceHome_WorkFaceThreeViolationStaRPT',
    '/Synth/Disaster/GetDWarnHisWarnRecord', '/Synth/Disaster/SummaryDWarnRealData',
    // ↓ ID 解析热层用到的字典接口（/MasterData/ 前缀已覆盖 unit/staff 两个 combobox 与 MDevClass 两个查询）
    '/Base/Staff_DepartList/QueryComboData', '/Base/Mine_Address/QueryList',
    '/Base/Dev_PointInfo/QueryBaseInfo', '/Base/Base_SubSystemInfo/Query',
    '/Base/Base_MValueType/Query', '/Base/Base_MExceptReason/Query',
    '/Base/Dev_PointInfo/Sta1001InfoByUnit',
    '/Base/Dev_PointInfo/StaNowNumByUnitMValueType',
    '/Base/Dev_PointInfo/StaDevicePropCount',
    '/Monitor/MPoint/GetPointNumByMValueType',
    '/SafeMonitor/SafeMHis/GetFeedbackExRecord',
    '/SafeMonitor/SafeMPoint/GetOnePointControlRelaData',
    '/Monitor/MReal/GetOnePointLinkRelaData',
    '/SafeMonitor/SafeMReal/GetDeviceCalibrationReal',
    '/SafeMonitor/SafeMHis/GetFindDeviceCalibrationHis',
    '/Base/Dev_HisPointExcept/Query1001LastDebugTime',
    '/Base/Mine_CoalSeam/Query',
    '/StaffOrient/Check/GetCheckRecordDetail',

  ],
  // 通讯联络域（comms）按《广播.xlsx》逐条确认纳入查数的 4 个只读接口：走 allowExactUrls 逐字放行。
  // 不能用 allowedGroups 的完整 url —— 那是前缀匹配，'/…/GetDeviceGroupInfo' 会连未确认的
  // '/…/GetDeviceGroupInfoApp' 一起带进视图；也不能写 '监测监控.应急广播' 分组前缀，
  // 否则手动分组、DeviceDetail、DeviceGroupSync 等未确认接口会一并灌进冷层。
  allowExactUrls: [
    '/BroadcastMonitor/BroadcastMDevice/GetDeviceGroupInfo',
    '/BroadcastMonitor/BroadcastMReal/GetPointRealDataBroadcast',
    '/BroadcastMonitor/BroadcastMDevice/GetTelPhonebookInfo',
    '/BroadcastMonitor/BroadcastMDevice/GetTelCallRecordInfo',
  ],
  // ↓ 加工层新增的采集运维 / 测点定义 / 历史报警 / 历史数据 / 综合决策接口（dataops 的 collect-status / network-status、
  //   shared/point 的 point-def-*、shared/alarm 的 alarm-detail / exception-sta、
  //   shared/monitor-his 的 analog-sta / run-record / rate-chart、
  //   shared/synth-analysis 的 run-rate-24h / water-dump-analysis）。这些 url 前缀没在
  //   allowedGroups 里，且兄弟目录还有同前缀接口（GetPointInfoList、GetPointHisExRecordMut、
  //   GetStaRecord2、GetWaterDumpAnalysis 同组其它分析接口等，前缀放行会连带灌进来），故用 exactUrls 按全等放行。
  exactUrls: [
    // 风险点统计与预警区域定义接口
    '/Synth/V1/SafeMonthSta',
    '/Base/DWarn_AreaInfo/Query',

    '/Monitor/MPoint/GetPointInfo',
    '/Monitor/MPoint/GetPointModifyRecord',
    '/OM/OM/RealDataTransmitSubSysStatus_Data_FromRedis',
    '/OM/OM/GetNetworkRealStatus',
    '/Monitor/MHis/GetPointHisExRecord',
    '/Monitor/MHis/GetMValueTypeAlarmSta',
    '/Monitor/MHis/GetStaRecord',
    '/Monitor/MHis/GetRunRecord',
    '/Monitor/MChart/GetRateChartData',
    '/Monitor/MReal/GetPointTrendWarningData',
    '/Base/Dev_HisRecord/QueryChartData',
    '/Base/GasInspect_DeviceAdjustInfo/Query',
    '/Base/GasExtract_EvHisResult/Query',
    '/Base/GasExtract_EvResult/Query',
    '/Base/GasExtract_EvResult/QueryEvAreaSummary',
    '/Base/GasExtract_EvCriteria/Query',
    '/Base/GasExtract_EvCriteriaDetail/Query',
    '/Base/GasExtract_EvArea/Query',
    '/Base/GasExtract_EvUnit/Query',
    '/Base/GasExtract_EvUnit/QueryEvUnitRealRecord',
    '/Base/GasExtract_BaseConJudge/Query',
    '/Base/GasExtract_BaseConJudge/QueryByUnit',
    '/Base/GasExtract_DrillDesInfo/Query',
    '/Base/GasExtract_DrillProcessRecord/Query',
    '/Base/GasExtract_FaultDiagRecord/Query',
    '/Base/GasExtract_MeasureGasRecord/Query',
    '/Base/GasExtract_Monitor/Query',
    '/Base/GasExtract_HisStaRecord/Query',
    '/OM/LObject/ObjectList',
    '/OM/LObject/QueryLinkPointData_Tree',
    '/Base/Mine_Address/QueryTree',
    '/Base/Mine_CoalSeam/Query',
    '/MasterData/FaceInfo/GetWorkingFaceInfo',
    // 测点全期最值/均值（shared/monitor-his 的 point-max-avg）：同前缀还有 QueryChartData 等兄弟接口，
    //   逐字放行这一条，避免把未核验的 /Base/Dev_HisStaRecord/ 整组灌进视图。
    '/Base/Dev_HisStaRecord/QueryPointMaxAvgValue',
    '/Synth/V1/SafeHome_StaticData_runRate',
    '/Synth/Decision/GetWaterDumpAnalysis',
    // 实时数据列表监视（shared/mreal 的 point-realtime）：同前缀有兄弟 GetPointRealData2_MultiSubsysId，
    //   放 allowedGroups 会前缀连带灌入，故用 exactUrls 按全等只放行本条。
    '/Monitor/MReal/GetPointRealData2',
    ...MINE_SAFETY_EXACT_URLS,
    ...WATER_HAZARD_EXACT_URLS,
  ],
  // ↓ 上游接口清单（allWebapi.json）里漏登记、但实测存在的接口。清单是抓取产物，重新抓取会丢，
  //   所以补充声明放代码里：GetPointModifyRecord 实测可用（POST，必带 pointId，回版本历史），
  //   清单里搜不到 → 靠 extraEntries 进视图；action 名带 Modify，由 collapse 的 READ_ONLY_EXCEPTIONS 放行。
  extraEntries: [
    ...PUMP_EXTRA_ENTRIES,
    ...MINE_SAFETY_EXTRA_ENTRIES,
    {
      url: '/external/gas-warning-qa', name: '旧外部瓦斯问答', group: '外部服务.瓦斯', controller: '受信外部问答', action: 'Query', post: true,
      returnDes: '由受信外部服务返回原始回答', params: [{ name: 'question', type: 'String', required: true, def: '', desc: '用户真实问题' }],
    },
    ...PRESSURE_EXTRA_ENTRIES,
    // allWebapi.json 只有旧版 GetDWarnHisWarnRecord，没有 GetDWarnHisWarnRecordV1，添加接口
    {
      url: '/Synth/Disaster/GetDWarnHisWarnRecordV1',
      name: '历史预警记录查询',
      group: '数据分析.灾害与风险评估.灾害预警.历史预警记录',
      controller: '灾害预警相关',
      action: 'GetDWarnHisWarnRecordV1',
      post: false,
      returnDes: '返回历史预警记录分页表，对应 Synth_Disaster_FindDWarnHisWarnRecord 报表模板',
      params: [
        { name: 'bTime', type: 'DateTime', required: true, def: '', desc: '开始时间（含）' },
        { name: 'eTime', type: 'DateTime', required: true, def: '', desc: '结束时间（不含）' },
        { name: 'unitId', type: 'Int32', required: false, def: '', desc: '煤矿 ID，不指定为当前默认煤矿' },
        { name: 'areaId', type: 'Int32', required: false, def: '', desc: '区域 ID，不指定为全部' },
        { name: 'disasterFlag', type: 'Int32', required: false, def: '', desc: '灾害类型：1水、2火、4瓦斯、8煤尘、16顶板、32复合，不指定为全部' },
        { name: 'wLevel', type: 'Int32', required: false, def: '', desc: '预警/风险等级代码，以返回的 WLevelName 为准，不指定为全部' },
        { name: 'isThanwLevel', type: 'Boolean', required: false, def: '', desc: '是否查询指定 wLevel 及以上的等级，默认 false' },
        { name: 'wTypeId', type: 'Int32', required: false, def: '', desc: '地点类型：1区域、2监测点，不指定为全部' },
        { name: 'ctrlFlag', type: 'Int32', required: false, def: '', desc: '控制标志：0未控制、1发起控制、2用户干预取消，不指定不过滤' },
      ],
    },
    {
      url: '/Monitor/MPoint/GetPointModifyRecord',
      name: '查询测点定义历史版本记录',
      group: '监测监控.各系统通用.测点定义',
      controller: '测点定义相关，包括类型、定义信息等',
      action: 'GetPointModifyRecord',
      post: true,
      returnDes: '返回DataTable，每行一个历史版本，列包含 PointId、ModifyIndex、STime、ETime 与各属性',
      params: [
        { name: 'pointId', type: 'Int32', required: true, def: '', desc: '测点Id（只能是数字，不能传点号/名称）' },
      ],
    },
    // SafeHome_StaticData_runRate：清单未收录但实测存在（POST 可达，本部署固定回业务错误）。
    //   action 名不带 Get/Query 前缀，由 collapse 的 READ_ONLY_EXCEPTIONS 按 action 全等放行（实测为只读语义）。
    {
      url: '/Synth/V1/SafeHome_StaticData_runRate',
      name: '安全态势最近24小时设备开机率',
      group: '综合页面.GIS场景.数据面板支撑',
      controller: '综合页',
      action: 'SafeHome_StaticData_runRate',
      post: true,
      returnDes: '返回最近24小时各设备开机率统计；本部署实测固定返回业务错误（开机率数据源缺失）',
      params: [
        { name: 'unitId', type: 'Int32', required: false, def: '', desc: '煤矿id' },
        { name: 'subSysId', type: 'Int32', required: false, def: '', desc: '子系统id' },
      ],
    },
  ],
  // 把同一份二次处理方法库交给冷层：call_api 命中已登记 url 时直接套用其 transform，未登记则走通用安全网
  methods: METHOD_LIBRARY,
});

}
