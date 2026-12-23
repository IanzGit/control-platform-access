// ============================================================================
// 二次处理方法库 · 一通三防（gas）· 域汇总入口
// ----------------------------------------------------------------------------
// 本文件是 gas 域的方法挂载点：只做“导入本域各子系统文件 + 拼成 { domain, methods }”这一件事。
// 新增 gas 子系统（瓦斯实时值 / DTS 测温 / 抽采流量 / 局扇主扇状态 / 注氮 / CO 传感器报警历史 等）
// 时，请在本目录下建独立 mjs 文件，然后在此 import 一行并展开它的 methods。
//
// ⚠ 不要往这里放“监测点/测点/字典”这类跨域共用能力——那属于通用数据访问，
//   请写进 packages/core/adapters/webapi/methods/shared/point.mjs，用数组铭牌一次挂多个域，
//   并（如确有差异）通过 spec.domainDefaults 声明每域默认过滤，避免各域各写一份造成漂移。
//
// 通用约定：取数走注入的 fetchData；mapParams 须把用户参数翻译成 allWebapi.json 声明的
//   上游参数名并给必填项兜底；transform 只依赖第一参 data（第二参在冷层是上游参数名，
//   若用到必须给兜底）。通用处理来自 @local/mine-core/primitives。
// ============================================================================

import safeMonitor from './safe-monitor.mjs';
import calibration from './calibration.mjs';
import extraction from './extraction.mjs';
import prediction from './prediction.mjs';
import workfaceRisk from './workface-risk.mjs';
import monitoringSummary from './monitoring-summary.mjs';

export default {
  domain: 'gas',
  methods: [
    // 安全监控系统（/SafeMonitor/）：馈电异常、控馈关系与传感器/设备调校
    ...safeMonitor.methods,
    ...calibration.methods,
    ...extraction.methods,
    ...prediction.methods,
    ...workfaceRisk.methods,
    ...monitoringSummary.methods,
  ],
};
