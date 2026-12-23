// ============================================================================
// MCP server 脚手架（共享）——把每个专项都要重复的样板收拢到一处：
//   · text/errText：MCP 文本内容构造；
//   · makeServer：带 instructions 的 McpServer 构造；
//   · registerCatalogTools：把 core catalog 的 4 个冷层工具一次性挂上
//     （list_api_groups / search_apis / describe_api / call_api）——
//     "拆暴露不拆引擎"：工具定义写一遍，各专项用自己的 catalog 视图注册。
// ============================================================================
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

export const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] });
export const errText = (e) => ({ content: [{ type: 'text', text: `查询失败：${e.message}` }], isError: true });

export function makeServer(name, version, instructions) {
  return new McpServer({ name, version }, { instructions });
}

export async function serveStdio(server, label) {
  await server.connect(new StdioServerTransport());
  // stdio 下 stdout 被 JSON-RPC 独占，日志一律走 stderr
  console.error(`[mcp:${label}] 已启动，直连上游 ${process.env.UPSTREAM_BASE || process.env.UPSTREAM_MASTERDATA || '(未配置 UPSTREAM_BASE！请在 cordis.patch.yml 设置)'}`);
}

// 把 core catalog 的冷层四工具挂到某专项 server 上；domainHint 用于在说明里点明本专项可见域
// 注：catalog 建时已注入 methods（二次处理方法库），所以冷层 call_api 回包会直接复用同一份 transform。
export function registerCatalogTools(server, catalog, { domainHint = '', describeApi = catalog.describeApi, callApi = catalog.callApi } = {}) {
  server.registerTool(
    'list_api_groups',
    { title: '本域接口地图', description: `列出本专项可见的接口分组及只读接口数。${domainHint}` },
    async () => text({ in_view: catalog.stats.in_view, groups: catalog.listGroups() }),
  );

  server.registerTool(
    'search_apis',
    {
      title: '检索本域接口',
      description:
        '用中文关键词检索本专项可见的只读接口（多词空格分隔，任一命中即返回、命中越多排越前，建议每次一个核心词）。'
        + '返回精简行含 url/method/参数名（星号必填）；调用前先 describe_api 看完整参数。',
      inputSchema: {
        query: z.string().describe('中文关键词，如"隐患""煤矿 煤层"'),
        group: z.string().optional().describe('限定分组前缀，省略则本域全域'),
        top: z.number().int().min(1).max(30).optional().describe('返回条数，默认10'),
      },
    },
    async ({ query, group, top }) => text(catalog.searchApis(query, group, top)),
  );

  server.registerTool(
    'describe_api',
    {
      title: '接口参数文档',
      description: '按 url 返回单个接口的完整参数文档（名称/类型/必填/默认值/中文说明）及请求方法。call_api 前必看。',
      inputSchema: { url: z.string().describe('接口路径，必须来自 search_apis 结果') },
    },
    async ({ url }) => text(describeApi(url)),
  );

  server.registerTool(
    'call_api',
    {
      title: '调用接口（仅只读）',
      description:
        '调用本专项视图内的只读 WebAPI。url 必须在视图内（写类/隐藏/跨域接口已排除）；'
        + 'params 按 describe_api 文档填写（上游声明参数名），未声明参数被丢弃；必填缺失会报错列缺项，不发上游。'
        + '回包已统一加工：该接口在方法库里登记过加工动作则自动套用（多条时默认取第一条，见 processed_actions），'
        + '未登记则自动去全空列/折叠长文本/限行 50；需要原始数据时把 action 传 "raw"。',
      inputSchema: {
        url: z.string().describe('接口路径，必须来自 search_apis'),
        params: z.record(z.union([z.string(), z.number(), z.boolean()])).optional().describe('参数键值对，键名见 describe_api'),
        action: z.string().optional().describe('可选：指定套用哪个已登记加工动作（见 describe_api 的 processed_actions）；传 "raw" 不套用加工、只走通用安全网'),
      },
    },
    async ({ url, params, action }) => text(await callApi(url, params || {}, action)),
  );
}
