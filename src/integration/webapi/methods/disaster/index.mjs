// ============================================================================
// 灾害预警域（disaster）· 业务系统汇总
// ----------------------------------------------------------------------------
// 本文件只做汇总：把 disaster/ 目录下各业务系统的 methods 拼成一个 { domain, methods } 组，
// 供 methods/index.mjs 挂进 METHOD_LIBRARY。同域动作名（action）须保持唯一。
// ============================================================================
import disasterWarning from './disaster-warning.mjs';
import fireMethods from './fire.mjs';
export { mineSafetyGroups, MINE_SAFETY_EXACT_URLS, MINE_SAFETY_REVIEWED_READ_URLS, MINE_SAFETY_EXTRA_ENTRIES } from './safety-situation.mjs';

export default {
  domain: 'disaster',
  methods: [...disasterWarning.methods, ...fireMethods],
};
