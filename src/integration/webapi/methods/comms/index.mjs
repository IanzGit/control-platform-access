// ============================================================================
// 通讯联络域（comms）· 子系统汇总
// ----------------------------------------------------------------------------
// 本文件只做汇总：把 comms/ 目录下各业务系统的 methods 拼成一个 { domain, methods } 组，
// 供 methods/index.mjs 挂进 METHOD_LIBRARY。同域动作名（action）须保持唯一，重名会被 registry 后写入者覆盖。
//
// 【划分口径】"子系统"=业务系统，不是上游控制器（GetDeviceGroupInfo 与 GetTelPhonebookInfo
// 都挂在 controller「应急广播」下，但一个是广播设备、一个是电话簿，故分两个文件）。
//   当前已接入：应急广播（broadcast.mjs：设备分组 / 实时数据）、无线通信（phone.mjs：电话簿 / 通话记录）。
// 后续若接入调度通信、LED 引导发布等其它通讯业务系统，在本目录下另建 <业务系统>.mjs 并在此 import + 展开。
//
// ⚠ comms 域同时挂着 shared/point.mjs 的跨域通用动作（points / stats，默认 subSysTypeFlag=4 通讯联络类），
//   那些是"通讯类监测点"的通用视图，与本目录的广播/电话专用动作不冲突，动作名也不同（勿改成同名）。
// ============================================================================
import broadcast from './broadcast.mjs';
import phone from './phone.mjs';

export default {
  domain: 'comms',
  methods: [...broadcast.methods, ...phone.methods],
};
