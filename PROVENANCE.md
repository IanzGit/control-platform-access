# 数据接入来源与维护

由 coal-project `a9cd910` 中的 query 数据部分迁移。AI_Query 原始来源、208 文件摘要和此前改动见 [query 来源记录](../query/PROVENANCE.md) 与 Git 历史；原仓库未修改。

| 原 query 路径 | 当前 control-platform-access 路径 |
| --- | --- |
| integration/webapi、config、storage、storage.mjs、mcp | 同名 src/integration 路径 |
| services/registry.mjs、export-data.ts | 同名 src/services 路径 |
| domain/primitives.mjs | 同名 src/domain 路径 |
| domain/answers/table-columns.mjs | src/domain/table-columns.mjs，通过包公开入口复用 |
| assets/api-catalog.json、domains.yaml | api-catalog.json 降级为第三级离线兜底：按用户生成的动态清单 api-catalog.<userId>.live.json（实时拉取 → 该用户磁盘缓存）取代它为权威，只有该用户既拉不到清单也没有历史缓存时才回落它；domains.yaml 已迁入 query/answers |
| services/answers/runtime.mjs 中数据执行 | services/data.mjs |
| assets/answers/domains、interfaces 的事实约束 | 域规则迁入 query/answers/domains/*.yaml；接口规则迁入 src/integration/webapi/methods/caveats.mjs（随查询结果以 caveats 下发） |

116 条方法与只读目录逐文件迁移，未顺带改写算法。规则经过逐条划分：location 域最后一条界面/正文约定、hazard/list-now 最后两条图表约定与 presentation 留在 query；其余事实约束迁入数据插件。运行时不做关键词分类。

`/api/query/`、原数据工具与资源 ID、query_export_data 保持兼容。MCP 仅提供 28 个数据工具；查询回答四个旧名称工具移为 query 普通工具。快照新增真实入口工具来源，服务逐次校验；本轮干净重建，不迁移旧快照。

新导出的制品通过 `source.lineageVersion: 1` 和 `source.sourceTools` 保存导出工具及实际通过授权的全部来源工具。组合快照的来源由服务从已保存的引用递归核验；即使只导出其中一张表，也保留本次读取曾依赖的来源。报告可以据此在每次读取时重新核验。旧制品保留原格式，缺少可信来源的历史制品可用原快照重新导出。

公开服务为 control-platform-access.v1；不向外网部署新 MCP 服务。DSH 固定 rc.2，仍通过可信 Agent 绑定和通用惰性 MCP 连接装配。快照有效期七天，正常退出不删有效成果。

对于返回 `rows/total/pageCount/pageIndex/pageSize`、提供从 1 开始的全局行号的接口，在对应数据动作上声明 `pagination`。其中 `pageParam` 和 `sizeParam` 为上游请求参数名，`rowNumberField` 为记录中的全局行号字段。域查询与加工后的目录查询按此声明逐页核验，并使用原有业务过滤条件。累计页必须与已读前缀逐行相同。游标等其他协议可以继续使用动作的 `fetch` 适配。
