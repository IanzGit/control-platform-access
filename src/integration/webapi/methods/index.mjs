// ============================================================================
// 二次处理方法库汇总 —— 导出 METHOD_LIBRARY，由调用方（data-query 的 server.mjs）注入 core registry。
// ----------------------------------------------------------------------------
// 每项 = { domain, methods:[spec] }，domain 与调用方 DOMAINS 的 id 对齐，可为字符串或数组（挂多个域，
// 实现仍只写一份）；registry 只把方法绑进调用方已声明的域插槽（未声明的域自动跳过），故此处只收录"已有加工方法"的域，空域无需占位。
// 组织方式：每个域一个目录（methods/<域>/），目录内按子系统拆分具体 mjs，由该域的 index.mjs 汇总；
// 跨域共用能力放 methods/shared/，仍由本文件挂入 METHOD_LIBRARY。
// 加一个加工方法 = 在对应 subsystem 文件加一条 spec；新增子系统 = 在域目录里加文件并在该域 index.mjs 展开；
// 新增域 = 建 <域>/index.mjs 并在此 import 一行。
// 不变量：方法增减不改工具面——暴露的工具数由调用方注入的域数决定，与方法条数无关。
//
// 本方法库同时被两个消费方复用（一份 transform，两处生效）：
//   · registry（热层/加工层）：按 (domain, action) 派发，先过 mapParams，transform 第二参拿到的是用户侧参数名；
//   · catalog.callApi（冷层）：按 url 索引直接套用 transform，此时不过 mapParams，第二参是【上游声明参数名】。
// 故写 transform 的约定：主体逻辑只依赖第一参 data；若确实用到第二参，必须给兜底（如 top || 100），
// 不得假设用户侧参数名一定存在，否则同一方法在两条通道上行为不一致。
//
// ⚠ METHOD_LIBRARY 顺序对冷层 callApi 有意义：同 url 上多条 transform 时，callApi 不传 action
//   默认命中数组第一条（见 collapse.mjs 的 indexTransforms）。目前 /Base/Dev_PointInfo/QueryBaseInfo
//   同时被 id（名称→ID 字典）与 shared/point（跨域通用列表/统计）挂入，须保持 id 在 point 之前。
//   location 的出入井记录是另一个 url，插在数组任何位置都不影响冷层默认命中。
//   /Monitor/MHis/GetStaRecord 同时被 monitor-his 的单测点统计和 gas 的相关性/涌出量复用；
//   monitor-his 必须排在 gas 前，保证冷层不传 action 时仍使用原有单测点统计。
//   dataops（采集状态）、point（测点定义台账）、alarm（历史报警明细/异常统计）、synth-analysis（开机率/排水能耗）与 mreal（测点实时数据）各占独立 url，顺序不影响默认命中。
// ============================================================================
import mine from './mine/index.mjs';
import hazard from './hazard/index.mjs';
import disaster, {mineSafetyGroups} from './disaster/index.mjs';
import {minePressureOverviewGroups} from './disaster/pressure-overview.mjs';
import id from './id/index.mjs';
import gas from './gas/index.mjs';
import comms from './comms/index.mjs';
import equipment, {pumpGroup} from './equipment/index.mjs';
import dataops from './dataops/index.mjs';
import location from './location/index.mjs';
import point from './shared/point.mjs';
import pointStats from './shared/point-stats.mjs';
import alarm from './shared/alarm.mjs';
import monitorHis from './shared/monitor-his.mjs';
import synthAnalysis from './shared/synth-analysis.mjs';
import mreal from './shared/mreal.mjs';
import {pressureGroups,waterHazardGroup} from './geology/index.mjs';
export {PUMP_API_URLS,PUMP_EXTRA_ENTRIES} from './equipment/index.mjs';
export {MINE_SAFETY_EXACT_URLS,MINE_SAFETY_REVIEWED_READ_URLS,MINE_SAFETY_EXTRA_ENTRIES} from './disaster/index.mjs';
export {
  PRESSURE_API_URLS, PRESSURE_REVIEWED_READ_URLS, PRESSURE_EXTRA_ENTRIES,
  WATER_HAZARD_EXACT_URLS, WATER_HAZARD_REVIEWED_READ_URLS,
} from './geology/index.mjs';

export { LOCATION_API_URLS, LOCATION_REVIEWED_READ_URLS } from './location/index.mjs';
export const METHOD_LIBRARY = [mine, hazard, disaster, id, comms, equipment, dataops, point, pointStats, alarm, monitorHis, gas, synthAnalysis, mreal, location, pumpGroup,...pressureGroups,...minePressureOverviewGroups,...mineSafetyGroups,waterHazardGroup];
