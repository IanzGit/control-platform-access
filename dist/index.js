// src/index.ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// src/capabilities.ts
function dataCapabilities(manifest) {
  const sourceId = String(manifest.description?.sourceId ?? "");
  if (!/^[a-z][a-z0-9_-]{1,63}$/.test(sourceId)) throw new Error("\u6E05\u5355\u7F3A\u5C11\u5408\u6CD5 sourceId\uFF08sources.yaml \u672A\u751F\u6548\uFF09\uFF1A" + JSON.stringify(manifest.description?.sourceId));
  const tools = manifest.tools.map((t) => ({
    id: "coal.query." + t.name,
    name: "mcp__" + sourceId + "__" + t.name,
    title: t.title ?? t.name,
    description: t.description ?? t.name,
    inputSchema: t.inputSchema,
    outputSchema: t.outputSchema,
    mcp: { group: sourceId, rawName: t.name }
  }));
  return {
    tools,
    skills: [],
    mcpGroups: [{ id: sourceId, name: sourceId, transport: "stdio" }]
  };
}

// src/index.ts
async function controlPlatformAccessPlugin(root) {
  const manifest = JSON.parse(await readFile(join(root, "plugins/control-platform-access/dist/manifest.json"), "utf8"));
  return {
    contractVersion: 1,
    id: "control-platform-access",
    name: "\u7BA1\u63A7\u5E73\u53F0\u6570\u636E\u63A5\u5165",
    version: "0.2.0",
    resourceId: "coal.plugin.control-platform-access",
    directory: "plugins/control-platform-access",
    description: "\u53EA\u8BFB\u53D6\u6570\u3001\u6570\u636E\u52A8\u4F5C\u68C0\u7D22\u3001\u4E8B\u5B9E\u53E3\u5F84\uFF1B\u4E0D\u5305\u542B\u67E5\u8BE2\u7ED3\u679C\u5B58\u50A8\u4E0E\u67E5\u6570\u56DE\u7B54\u7B56\u7565\u3002",
    ...dataCapabilities(manifest),
    host: "dist/host.js",
    agent: "dist/agent.js",
    services: [{ id: "control-platform-access.v1", version: 1, methods: ["execute", "description", "searchActions", "describeAction", "describeApi"] }],
    runtimeConfig: { description: manifest.description }
  };
}
export {
  controlPlatformAccessPlugin
};
