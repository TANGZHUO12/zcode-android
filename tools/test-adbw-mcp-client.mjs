#!/usr/bin/env node
// 用上游 ZCode 真正用的那套 MCP 客户端库（upstream/ZCode/node_modules/@modelcontextprotocol/client，
// Streamable HTTP 传输）去连引擎里的无线调试接口：证明智能体那一侧连得上、列得出工具、调得动、认证不对连不上。
// 电脑上自己写的调用方（test-adbw.mjs）只能证明「按我以为的协议能通」，这一份才是对着真客户端验。
//
//   node tools/test-adbw-mcp-client.mjs
//
// 上游源码没装在本机时（没跑过 pnpm install）明确打印「跳过」，不算通过也不算失败。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engineDir = join(import.meta.dirname, "..", "engine");
const upstream = join(engineDir, "..", "upstream", "ZCode");
const sdkEntry = join(upstream, "node_modules", "@modelcontextprotocol", "client", "package.json");
if (!existsSync(sdkEntry)) {
  console.log("跳过：本机没有上游源码的依赖（upstream/ZCode/node_modules），没法用真的 MCP 客户端验。");
  process.exit(0);
}

const require = createRequire(join(upstream, "package.json"));
const { Client, StreamableHTTPClientTransport } = require("@modelcontextprotocol/client");
const { createAdbwServer, TOOL_NAMES } = await import("../engine/adbwifi/server.mjs");
const { startAdbwHttp } = await import("../engine/adbwifi/http.mjs");

const home = mkdtempSync(join(tmpdir(), "zcode-adbw-sdk-"));
const server = createAdbwServer({ home, log: () => {}, scanOptions: { from: 30000, to: 30010, concurrency: 4, probeTimeoutMs: 50 } });
const token = "s".repeat(64);
const http = await startAdbwHttp({ server, token, log: () => {} });
const sdkVersion = JSON.parse(readFileSync(sdkEntry, "utf8")).version;

/** 照上游 adapters/src/mcp/index.ts 的 createTransport：地址 + 请求头里带令牌。 */
async function connect(bearer) {
  const transport = new StreamableHTTPClientTransport(new URL(http.url), {
    requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
  });
  const client = new Client({ name: "zcode-adbw-test", version: "0.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

let passed = 0;
try {
  const client = await connect(token);
  passed++;
  assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name), TOOL_NAMES);
  passed++;
  // 没配对设备：工具在，但每次调用都回「先到设置里配对」（isError）。
  for (const name of TOOL_NAMES) {
    const result = await client.callTool({ name, arguments: { command: "echo hi", localPath: "x", remotePath: "y", apkPath: "z" } });
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /还没有配对设备/, name);
  }
  passed++;
  // 配对信息的格式不对：走的是设置页那条路由，不是 MCP；这里核的是 MCP 那头认不认旧工具名。
  await assert.rejects(client.callTool({ name: "adbw_pair", arguments: {} }), (error) => /unknown tool|adbw_pair/.test(String(error && error.message)));
  passed++;
  await client.close();
  passed++;
  // 再连一次（智能体重连）：照常。
  const again = await connect(token);
  assert.equal((await again.listTools()).tools.length, TOOL_NAMES.length);
  await again.close();
  passed++;
  // 令牌不对：连不上。
  await assert.rejects(connect("wrong"), (error) => /401|Unauthorized|unauthorized/i.test(String(error && error.message)));
  passed++;
  console.log(`全部通过（${passed} 项；用的是上游的 MCP 客户端 ${sdkVersion}）`);
} catch (error) {
  console.error(`失败：${error && error.stack ? error.stack : error}`);
  process.exitCode = 1;
} finally {
  await http.close();
  server.close();
  rmSync(home, { recursive: true, force: true });
}
process.exit(process.exitCode || 0);
