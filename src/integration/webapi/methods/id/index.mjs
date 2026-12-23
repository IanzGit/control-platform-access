// ============================================================================
// 主数据 ID 解析技术分组（_resolve）· 子系统汇总
// ----------------------------------------------------------------------------
// 本文件只做汇总：把 id/ 目录下各子系统的 methods 拼成一个 { domain, methods } 组，
// 供 methods/index.mjs 挂进 METHOD_LIBRARY。domain 用内置技术分组名 _resolve：
// 不在权威域花名册里，也不注册域入口工具，只供热层 resolve_* 工具内部分派。
// 新增字典接口侧（如新的_combobox 家族）时，请在此目录下建独立文件并在此 import + 展开。
// 同域 action 保持唯一，重名会被 registry 后写入者覆盖。
// ============================================================================
import dictionaries from './dictionaries.mjs';

export default {
  domain: '_resolve',
  methods: [...dictionaries.methods],
};
