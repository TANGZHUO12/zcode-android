import test from "node:test";
import assert from "node:assert/strict";
import { handleDebugMessage } from "../engine/debug-mcp.mjs";

const server = {
  name: "zcode_test",
  version: "1.0.0",
  tools: [{ name: "demo_state", description: "state", inputSchema: { type: "object" } }],
  toolNames: ["demo_state"],
  async callTool(name, args) {
    return { text: `${name}:${args.value}`, isError: false };
  },
};

test("initialize 返回调试器自己的身份，ping 可用", async () => {
  const reply = await handleDebugMessage(server, { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26" } });
  assert.equal(reply.id, 0);
  assert.equal(reply.result.serverInfo.name, "zcode_test");
  assert.equal(reply.result.protocolVersion, "2025-03-26");
  assert.deepEqual(reply.result.capabilities, { tools: {} });
  assert.deepEqual(await handleDebugMessage(server, { id: 9, method: "ping" }), { jsonrpc: "2.0", id: 9, result: {} });
});

test("tools/list 和 tools/call 使用结构化工具表", async () => {
  const listed = await handleDebugMessage(server, { id: 2, method: "tools/list" });
  assert.equal(listed.result.tools[0].name, "demo_state");
  const called = await handleDebugMessage(server, { id: 3, method: "tools/call", params: { name: "demo_state", arguments: { value: 7 } } });
  assert.equal(called.result.content[0].text, "demo_state:7");
  assert.equal(called.result.isError, false);
});

test("未知工具、非对象 arguments、未知方法明确失败", async () => {
  const tool = await handleDebugMessage(server, { id: 4, method: "tools/call", params: { name: "demo_eval" } });
  assert.equal(tool.error.code, -32602);
  const badArgs = await handleDebugMessage(server, { id: 5, method: "tools/call", params: { name: "demo_state", arguments: ["not", "obj"] } });
  assert.equal(badArgs.error.code, -32602);
  const method = await handleDebugMessage(server, { id: 6, method: "unknown" });
  assert.equal(method.error.code, -32601);
});

test("通知和畸形消息不制造响应", async () => {
  assert.equal(await handleDebugMessage(server, { method: "notifications/initialized" }), undefined);
  assert.equal(await handleDebugMessage(server, null), undefined);
  assert.equal(await handleDebugMessage(server, []), undefined);
});
