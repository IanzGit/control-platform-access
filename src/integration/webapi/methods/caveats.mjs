// ============================================================================
// 接口级规则（自 assets/data-rules.json 迁移）：按 url（+可选 action）匹配，
// 由 data.mjs 在 publish / describeAction / describeApi 时随查询结果以 caveats
// 同位置下发，与 method 声明内已有的 spec.caveats 合并；无 action 的规则对该
// url 的全部动作生效。条目里的 method 只是接口方式标注，不参与匹配：
// 已登记方法里 url 与请求方式一一对应，多加这个条件只会让写错时静默失效。
// ============================================================================
export const INTERFACE_RULES = [
  {method:'POST',url:'/Base/SafeM_Hazard/QueryNowGeneral',caveats:[
    "此接口只返回当前存续（未闭环）的一般隐患，不含已销号记录，也不含重大隐患；不能用它计算包含已闭环记录的今日排查总量。",
  ]},
  {method:'POST',url:'/Base/SafeM_Hazard/QueryNowSerious',caveats:[
    "此接口只返回当前存续（未闭环）的重大隐患，与一般隐患是两套独立记录；不得把它的条数当作全部存续隐患，也不得与一般隐患混报不注明口径。",
  ]},
  {method:'POST',url:'/Base/SafeM_Hazard/QueryNowSerious',action:'list-now-serious',caveats:[
    "total 为接口返回的全部行数；rows 在模型侧只是预览（完整行由 dataRef 引用，并由报表模板 SafeM_HazardSerious_Report 渲染），报数用 total，不得拿 rows 长度当总数。",
    "列名尚未经真实回包核实，行内容原样透传；只能引用 rows 里实际出现的字段名，不得套用一般隐患的字段名或臆造分类统计。",
  ]},
  {method:'POST',url:'/Base/SafeM_Hazard/QueryNowGeneral',action:'list-now',caveats:[
    "total、stats.byType、stats.bySource 来自全量行聚合；stats.overdue 仅为 IsOverDue 等于 1 的数量。这些统计均只覆盖一般隐患，不含重大隐患。",
    "byCheckStaff（排查人）、byReformUnit（整改责任部门）、byReformStatus（整改状态）、byAgeDays（“N天”→条数）与 ageStats 也是全量聚合；人数/部门数超 40 项时只列数量前 40，被省略的项已计入 total，不得说成 0 条或拿已列项当全部名单。",
    "byReformStatus 不构成整改进度结论：存续行实测全为“未整改”而同批行多数已填 ReformedDate，两列口径不一致时只陈述字段现状；空值已在“未提供整改状态”/“未提供责任部门”成桶，不得归入“未整改”。",
    "存续时长按 CheckDate 到查询当日的自然日差算，只列最长 40 个天数；说“平均存续多久”用 ageStats.avgDays/medianDays，不得拿 byAgeDays 里可见的天数当全距。",
    "判数据是否停更直接看 stats.dataFreshness：latestCheckDate 是全量最晚的排查日期、daysSince 是它距查询当日（source.queriedAt）的天数；若 daysSince 明显偏大（如逾 90 天），须直接点明“最新隐患数据只到 latestCheckDate、距今已 daysSince 天，疑似数据源已停止更新”，并说明这是陈旧数据、不得当作实时现状作答（加工层已同步附一条同口径的 note，可直接引用）。",
    "上述停更判断仅限存续口径：它只能说明近期未再产生新的未闭环隐患，不等于整个数据源停更；要坐实全库是否停更，须再用 list-by-date 查含已闭环的近期区间佐证，不得仅凭本口径断言数据源已停止更新。",
  ]},
  {method:'POST',url:'/StaffOrient/Real/StaAreaRealStaffCount',caveats:[
    "StaffNum 为上游区域人数统计，区域之间可能重叠，不能加总替代全矿去重人数；DefTime/DFTime 为区域定义相关时间，不是人员定位源时间。",
  ]},
  {method:'POST',url:'/StaffOrient/Check/GetCheckRecordDetail',caveats:[
    "2026-11-06 实测上游 minWorkLong/maxWorkLong 使用秒（目录仍标分钟），call_api 传上游原始秒值；定位动作 list-attendance-records 保留公开分钟入参并乘60。当前部署版本待复核。",
    "实测缺省 unitId 会跨矿，查询必须明确煤矿；上游报表明细时长 StopLong 为秒。",
  ]},
  {method:'POST',url:'/EquipMonitor/WaterPump/GetWaterPumpRoom_Combox',action:'pump-water-pump-room-combox',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'POST',url:'/Monitor/MReal/GetPointRealDatas',action:'pump-point-real-datas',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'POST',url:'/AI/Api/GetWaterPumpSum',action:'pump-water-pump-sum',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Synth/Disaster/GetDWarnRStatus',action:'pump-disaster-warning-status',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'POST',url:'/StaffOrient/Real/StaAreaRealStaffCount',action:'pump-area-real-staff-count',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/WaterPumpRealData',action:'pump-water-pump-real-data',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/WaterPumpGateValveStatus',action:'pump-water-pump-gate-valve-status',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/PointTrendWarningData',action:'pump-point-trend-warning-data',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/QueryChartData',action:'pump-query-chart-data',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/StaExceptByDuration',action:'pump-exception-duration-stats',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/StaHisExceptByType',action:'pump-exception-type-stats',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/HisExceptDetail',action:'pump-exception-detail',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/HisRunRecord',action:'pump-his-run-record',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/WaterPumpRunSummary',action:'pump-water-pump-run-summary',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/WaterPumpPeakCutAnalysis',action:'pump-water-pump-peak-cut-analysis',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/GetPumpRoomDrainageChartAnaData',action:'pump-pump-room-drainage-chart-analysis',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/WaterDumpAnalysis',action:'pump-water-dump-analysis',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/WaterPumpInspectionInfo',action:'pump-water-pump-inspection-info',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/MaintenanceMonthlyStats',action:'pump-maintenance-monthly-stats',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/FaultCategoryStats',action:'pump-fault-category-stats',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/MaintenanceRecordDetail',action:'pump-maintenance-record-detail',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/SparePartsInventory',action:'pump-spare-parts-inventory',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'GET',url:'/Customize/AISupport/WaterPumpRealTimeMonitor',action:'pump-water-pump-realtime-monitor',caveats:[
    "泵房编码来自泵房字典，不硬编码样本矿井或区域。",
    "空值不等于0，空结果不证明整体正常；查询时间不等于源数据更新时间。",
    "统计周期以实际返回的时间与统计定义为准，请求带日期不能单独证明上游已按日期过滤。",
  ]},
  {method:'POST',url:'/Monitor/MHis/GetPointHisExRecord',action:'pressure-exceptions',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "开始、结束日期均包含当天，1至31个自然日；不会静默截短。",
  ]},
  {method:'POST',url:'/PresMonitor/PMReal/SummaryPointsStatus',action:'pressure-point-status',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
  ]},
  {method:'POST',url:'/AI/API/GetZJAVGData',action:'pressure-average-resistance',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "开始、结束日期均包含当天，1至31个自然日；不会静默截短。",
  ]},
  {method:'POST',url:'/PresMonitor/His/GetHCycleChart_Data',action:'pressure-support-cycles',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "开始、结束日期均包含当天，1至31个自然日；不会静默截短。",
  ]},
  {method:'POST',url:'/PresMonitor/Bracket/GetWorkFaceSet',action:'pressure-support-settings',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
  ]},
  {method:'POST',url:'/PresMonitor/His/GetHisAComming_Data',action:'pressure-face-events',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "开始、结束日期均包含当天，1至31个自然日；不会静默截短。",
  ]},
  {method:'POST',url:'/PresMonitor/His/GetHisHComming',action:'pressure-support-events',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "开始、结束日期均包含当天，1至31个自然日；不会静默截短。",
  ]},
  {method:'POST',url:'/PresMonitor/His/GetSupportStressByAddrId',action:'pressure-support-history',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "开始、结束日期均包含当天，1至31个自然日；不会静默截短。",
    "按设备嵌套时展开为设备×时间记录；parentTotal 是设备数，total 是展开采样数；大 pageSize 不是全量保证。",
  ]},
  {method:'POST',url:'/Monitor/MReal/GetPointRealDatas',action:'pressure-realtime',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "范围为综采1020和矿压1022子系统；sLevel=240沿用故障筛选，非故障不等于数据有效或在线。",
  ]},
  {method:'POST',url:'/Monitor/MHis/GetStaRecord2',action:'pressure-roadway-history',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "开始、结束日期均包含当天，1至31个自然日；不会静默截短。",
  ]},
  {method:'POST',url:'/Synth/Disaster/GetDWarnRStatus',action:'pressure-warnings',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
  ]},
  {method:'POST',url:'/Synth/Disaster/GetDWarnRStatusByAddrId',action:'pressure-indicators',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
  ]},
  {method:'POST',url:'/Synth/Disaster/FindDWarnMiddleDataDetail_Data',action:'pressure-warning-detail',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
  ]},
  {method:'POST',url:'/PMDispatch/PIndex/GetPT_Actual',action:'pressure-advance',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "开始、结束日期均包含当天，1至31个自然日；不会静默截短。",
  ]},
  {method:'POST',url:'/Base/OM_Workflow/Query',action:'workflow-templates',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
  ]},
  {method:'POST',url:'/Synth/WorkFlow/GetOneWorkflowDetail',action:'workflow-template-detail',caveats:[
    "本动作保留上游字段及单位。AddrId 为主数据地点编码，不能用台账 WorkingFaceId、预警区域或模型 ID 替代。",
    "total 是本次来源记录数；rows 可能仅为模型预览。truncated=true 时不能全量分析；跨插件须导出完整标准制品。",
    "源观测/事件时间与查询时间不同；定义和维护时间不代表监测刷新时间。空结果不等于零或安全正常。",
    "实测 stepId=1 仍可能返回全部步骤；使用返回的 WorkflowId、StepIndex、UnitId 和 StaffId1 核对第一步处理人。",
  ]},
];
export function interfaceCaveatsFor(url, action) {
  return INTERFACE_RULES.filter((r) => r.url === url && (!r.action || r.action === action)).flatMap((r) => r.caveats);
}
