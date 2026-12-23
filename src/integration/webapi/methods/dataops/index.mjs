// ============================================================================
// 二次处理方法库 · 数据质量运维（dataops）· 域汇总入口
// ----------------------------------------------------------------------------
// 本文件是 dataops 域的挂载点：只做"导入本域各子系统文件 + 拼成 { domain, methods }"。
// 本域还有一份跨域共用能力（监测点 points / stats / point-def-*），按约定写在
// shared/point.mjs 里、用域名数组铭牌挂进来，不在这里重复实现。
//
// 新增运维子系统（库表同步 / 采集节点 / 中断记录 等）时，请在本目录下建独立 mjs 文件，
// 然后在此 import 一行并展开它的 methods；当前两个文件：
//   · collect-ops.mjs（采集状态：collect-status / network-status）
//   · calibration.mjs（设备标校记录）
// 动作名（action）须与已挂入本域的动作不重名（重名会被 registry 后写入者覆盖）。
//
// 通用约定：取数走注入的 fetchData；mapParams 须把用户参数翻译成 allWebapi.json 声明的
//   上游参数名并给必填项兜底；transform 只依赖第一参 data（第二参在冷层是上游参数名，
//   若用到必须给兜底）。通用处理来自 @local/mine-core/primitives。
// ============================================================================
import collectOps from './collect-ops.mjs';

export default {
    domain: 'dataops',
    methods: [...collectOps.methods],
};
