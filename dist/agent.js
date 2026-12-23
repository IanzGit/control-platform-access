// src/agent.ts
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// src/integration/config/gas.mjs
var text = (value) => String(value ?? "").trim();
function gasServiceEnvironment(config = {}) {
  const external = text(config.gasExternalQueryUrl);
  const prediction = text(config.gasPredictionServiceUrl);
  const genericPrediction = text(config.predictionServiceUrl);
  return {
    ...external ? { GAS_EXTERNAL_QUERY_URL: external } : {},
    ...prediction ? { GAS_PREDICTION_SERVICE_URL: prediction } : {},
    ...genericPrediction ? { PREDICTION_SERVICE_URL: genericPrediction } : {}
  };
}

// ../../shared/runtime/authorization.ts
async function authorizeTool(runtime, exec, name2) {
  exec.signal.throwIfAborted();
  const binding = runtime.rootOf(exec.agent);
  if (!binding.tools.includes(name2) || !exec.agent.ctx.tools.get(name2, exec.agent)) throw new Error("\u5DE5\u5177\u672A\u83B7\u51C6\uFF1A" + name2);
  await runtime.authorize(binding.sessionId, "tool", name2);
  return binding;
}

// ../../shared/runtime/mcp.ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpToolDefinition } from "@deepseek-ai/dsh-mcp-client";
import { isDeepStrictEqual } from "node:util";
function lazyMcp(definitions, configure, lifetime = new AbortController().signal) {
  let active, pending, closed = false;
  const dispose = async () => {
    closed = true;
    await active?.close();
    active = void 0;
  };
  lifetime.addEventListener("abort", () => void dispose(), { once: true });
  async function connect(signal) {
    lifetime.throwIfAborted();
    if (closed) throw new Error("MCP \u8FDE\u63A5\u5DF2\u91CA\u653E");
    if (pending) return pending;
    pending = (async () => {
      const config = await configure();
      lifetime.throwIfAborted();
      if (closed) throw new Error("MCP \u8FDE\u63A5\u5DF2\u91CA\u653E");
      const client = new Client({ name: "coal-application", version: "1" });
      active = client;
      client.onclose = () => {
        if (active === client) {
          active = void 0;
          pending = void 0;
        }
      };
      try {
        const transport = config.transport === "stdio" ? new StdioClientTransport({ ...config, stderr: "inherit" }) : new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } });
        const combined = AbortSignal.any([signal, lifetime]);
        await client.connect(transport, { signal: combined, timeout: 6e4 });
        const discovered = (await client.listTools(void 0, { signal: combined, timeout: 6e4 })).tools;
        for (const d of definitions) {
          const tool = discovered.find((t) => t.name === d.mcp.rawName);
          if (!tool || !isDeepStrictEqual(tool.inputSchema, d.inputSchema) || d.outputSchema && !isDeepStrictEqual(tool.outputSchema, d.outputSchema)) throw new Error("MCP \u5DE5\u5177\u5951\u7EA6\u53D8\u5316\uFF1A" + d.name);
        }
        if (closed) throw new Error("MCP \u8FDE\u63A5\u5DF2\u91CA\u653E");
        return client;
      } catch (e) {
        await client.close().catch(() => {
        });
        if (active === client) active = void 0;
        pending = void 0;
        throw e;
      }
    })();
    return pending;
  }
  return { dispose, async call(name2, args, signal) {
    if (!definitions.some((t) => t.mcp?.rawName === name2)) throw new Error("MCP \u5DE5\u5177\u672A\u58F0\u660E");
    signal.throwIfAborted();
    const client = await connect(signal);
    signal.throwIfAborted();
    const cancel = () => {
      void client.close();
      if (active === client) {
        active = void 0;
        pending = void 0;
      }
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await client.callTool({ name: name2, arguments: args }, void 0, { signal, timeout: 9e4 });
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  } };
}
function declareMcpTools(ctx, tools) {
  for (const tool of tools) ctx.tools.register(createMcpToolDefinition(ctx, {
    ...tool,
    rawName: tool.mcp.rawName,
    inputSchema: tool.inputSchema,
    call: async () => {
      throw new Error("\u5F53\u524D Agent \u7684 MCP \u6267\u884C\u5668\u5C1A\u672A\u5C31\u7EEA");
    }
  }));
}
function attachMcpTools(ctx, agent, binding, tools, call) {
  const selected = tools.filter((t) => binding.tools.includes(t.name) && agent.ctx.tools.get(t.name, agent));
  for (const tool of selected) agent.ctx.tools.register(createMcpToolDefinition(agent.ctx, {
    ...tool,
    rawName: tool.mcp.rawName,
    inputSchema: tool.inputSchema,
    call: async (args, exec) => {
      await authorizeTool(ctx.shellRuntime, exec, tool.name);
      return call(tool, args, exec);
    }
  }));
  return selected.map((t) => t.name);
}

// src/agent.ts
var name = "coal-control-platform-access-agent";
var inject = ["coalDataAccess", "analysis", "tools", "systemPrompt", "shellRuntime"];
function previewEnvelope(envelope) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) || envelope.error || !envelope.view && !envelope.source) return envelope;
  const { rows, ...rest } = envelope;
  const preview = Array.isArray(rows) ? rows.slice(0, 10) : void 0;
  let out = {
    ...rest,
    ...preview ? { rows: preview, returned: preview.length } : {},
    note: (typeof rest.note === "string" && rest.note.trim() ? rest.note.trim() + " " : "") + "\u672C\u7ED3\u679C\u4E0D\u542B\u5B8C\u6574\u6570\u636E\u5F15\u7528\uFF1B\u9700\u8981\u5B8C\u6574\u660E\u7EC6\u8BF7\u4F7F\u7528\u7EFC\u5408\u67E5\u6570\u7F16\u6392\uFF08answer \u5DE5\u5177\uFF09\uFF0C\u56FA\u5B9A\u7F16\u6392\u573A\u666F\u7531\u754C\u9762\u81EA\u52A8\u8BFB\u53D6\u3002"
  };
  if (JSON.stringify(out).length > 15900) {
    out = Object.fromEntries(["view", "total", "title", "scenario", "source", "dataRules", "note"].filter((k) => Object.hasOwn(out, k)).map((k) => [k, out[k]]));
    out.returned = 0;
  }
  return out;
}
function apply(ctx, config) {
  config = { ...config, sourceRoot: config.pluginRoot };
  const mcpTools = config.definition.tools.filter((t) => t.mcp);
  declareMcpTools(ctx, mcpTools);
  ctx.effect(() => ctx.shellRuntime.onPrepareAgent(async (agent, binding, signal) => {
    if (agent.session.header.agentPreset !== config.presetId) return;
    if (!binding.tools.some((n) => config.definition.tools.some((t) => t.name === n) && agent.ctx.tools.get(n, agent))) return [];
    const selected = mcpTools.filter((t) => binding.tools.includes(t.name) && agent.ctx.tools.get(t.name, agent));
    const connection = lazyMcp(selected, async () => {
      const grant = ctx.coalDataAccess.grant(agent);
      agent.ctx.effect(() => grant.dispose);
      const domainsFile = join(config.sourceRoot, "..", "query", "answers", "domains.yaml");
      await ctx.coalDataAccess.manifest.catalogFor(binding.userId, signal).catch(() => {
      });
      return {
        transport: "stdio",
        command: process.execPath,
        args: [join(config.sourceRoot, "src/integration/mcp/server.mjs")],
        cwd: config.sourceRoot,
        env: {
          UPSTREAM_BASE: config.upstreamBase,
          QUERY_DOMAINS_FILE: domainsFile,
          SOURCES_FILE: join(config.sourceRoot, "sources.yaml"),
          // 该用户专属的动态清单（host 层清单引擎生成，剔除 IsShow=false/DataChange≠0 + api-overrides 描述覆盖）；
          // 文件不存在 = 该用户既拉不到清单也没有历史缓存，子进程回落包内 assets/api-catalog.json。
          API_CATALOG_FILE: ctx.coalDataAccess.liveCatalogFileFor(binding.userId),
          // 鉴权注入点预留：上游接口权限暂全开放时恒为空；后续星曜登录缓存用户 token 后经此注入子进程请求头。
          UPSTREAM_AUTH_TOKEN: ctx.coalDataAccess.userTokenFor(binding.userId) ?? "",
          ...gasServiceEnvironment(config),
          MINE_RUNTIME_ADAPTER: fileURLToPath(new URL("./mcp-adapter.mjs", import.meta.url)),
          COAL_AUTH_URL: grant.url,
          COAL_AUTH_TOKEN: grant.token
        }
      };
    }, signal);
    agent.ctx.effect(() => connection.dispose);
    async function rawQuery(rawName, args, exec) {
      const tool = selected.find((t) => t.mcp.rawName === rawName);
      if (!tool) throw new Error("\u76EE\u6807\u67E5\u8BE2\u5DE5\u5177\u672A\u83B7\u51C6");
      await authorizeTool(ctx.shellRuntime, exec, tool.name);
      return connection.call(rawName, args, exec.signal);
    }
    ctx.coalDataAccess.functions.set(agent, { queryFull: rawQuery, query: async (rawName, args, exec) => {
      const result = await rawQuery(rawName, args, exec);
      if (!result.isError) {
        const envelope = result.structuredContent ?? JSON.parse(result.content.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
        const preview = previewEnvelope(envelope);
        if (preview?.view) {
          const task = ctx.analysis.taskIdentity(exec.agent);
          await ctx.analysis.taskResults.save({
            session: task.session,
            run: task.run,
            task: task.task,
            call: String(exec.callId),
            seq: exec.agent.session.seq,
            tool: selected.find((t) => t.mcp?.rawName === rawName)?.name ?? rawName,
            value: preview,
            meta: { coalQuery: { ...preview, session: task.session, callId: String(exec.callId) } }
          }, exec.signal);
        }
        result.content = [{ type: "text", text: JSON.stringify(preview) }];
      }
      return result;
    } });
    agent.ctx.effect(() => () => ctx.coalDataAccess.functions.delete(agent));
    return attachMcpTools(ctx, agent, binding, selected, (tool, args, exec) => ctx.coalDataAccess.functions.get(agent)?.query(tool.mcp.rawName, args, exec));
  }));
}
export {
  apply,
  inject,
  name
};
