// ============================================================================
// 隐患域（hazard）· 业务系统汇总
// ----------------------------------------------------------------------------
// 本文件只做汇总：把 hazard/ 目录下各业务系统的 methods 拼成一个 { domain, methods } 组，
// 供 methods/index.mjs 挂进 METHOD_LIBRARY。
// 同域动作名（action）须保持唯一，重名会被 registry 按后写入者覆盖。
//
// 【划分口径】"子系统"=业务系统（不是上游控制器）。
// 当前包含"隐患闭环管理"（hazard-management.mjs）、"高风险作业"（high-risk-work.mjs）
// 与"风险分级管控"（risk-point.mjs）；若之后接入"应急预案"等其他业务系统，
// 在此目录下另建 <业务系统>.mjs 并在此 import + 展开，不要往已有文件里堆。
// ============================================================================
import hazardManagement from './hazard-management.mjs';
import highRiskWork from './high-risk-work.mjs';
import riskPoint from './risk-point.mjs';

export default {
  domain: 'hazard',
  methods: [...hazardManagement.methods, ...highRiskWork.methods, ...riskPoint.methods],
};
