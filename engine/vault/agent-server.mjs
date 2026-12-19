#!/usr/bin/env node
// 密码箱工具服务：一个 stdio 的 MCP 服务器（1.7.4）。跑在智能体进程里（和浏览器、Python、媒体、CLI 那几个一样）。
//
//   模型 → 这里 → 引擎进程里的网关（vault/gateway.mjs，回环 HTTP + 令牌）→ 界面进程的抽象套接字 zcode_vault
//
// 三个工具：vault_save（存）、vault_list（列）、vault_delete（删）。**没有读密码的工具**，这里没有，网关也没有；
// 界面进程的回应里也永远不带密码或任何解密材料。每次调用界面都会自己弹窗让用户输密码箱密码。
//
// 环境变量（登记配置时由 vault/register.mjs 写进去）：
//   ZCODE_VAULT_GATEWAY_PORT    引擎里密码箱网关的回环端口
//   ZCODE_VAULT_GATEWAY_TOKEN   网关令牌（随机 256 位）
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 消息。
import { createInterface } from "node:readline";
import { callTool, TOOL_NAMES, toolDefinitions } from "./server.mjs";

const port = Number(process.env.ZCODE_VAULT_GATEWAY_PORT || 0);
const token = process.env.ZCODE_VAULT_GATEWAY_TOKEN || "";
const ready = Number.isInteger(port) && port > 0 && token.length > 0;

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

async function onMessage(message) {
  if (!message || typeof message !== "object") return;
  const { id, method, params } = message;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "zcode_vault", version: "1.7.4" },
    });
    return;
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    // 网关连接信息不全时不列工具（模型不会看到一个必然失败的入口）；引擎正常启动时一直有。
    reply(id, { tools: ready ? toolDefinitions() : [] });
    return;
  }
  if (method !== "tools/call") {
    replyError(id, -32601, `method not found: ${method}`);
    return;
  }
  const name = params && params.name;
  if (!TOOL_NAMES.includes(name)) {
    replyError(id, -32602, `没有这个工具：${name}`);
    return;
  }
  if (!ready) {
    reply(id, { content: [{ type: "text", text: "密码箱服务没就绪（引擎没有给出密码箱网关的连接信息）。" }], isError: true });
    return;
  }
  const result = await callTool(name, (params && params.arguments) || {}, { port, token });
  reply(id, result ?? { content: [{ type: "text", text: `密码箱没有这个工具：${name}` }], isError: true });
}

let running = 0;
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed === "") return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  running += 1;
  onMessage(message)
    .catch((error) => {
      process.stderr.write(`vault-mcp: ${error && error.stack ? error.stack : error}\n`);
    })
    .finally(() => {
      running -= 1;
    });
});
lines.on("close", () => {
  // stdin 关了说明智能体那边不要这个服务了；还有工具在跑（最多等网关 150 秒）就等它跑完再退。
  const done = setInterval(() => {
    if (running === 0) {
      clearInterval(done);
      process.exit(0);
    }
  }, 100);
  setTimeout(() => process.exit(0), 170_000).unref();
});
process.stderr.write(`vault-mcp: ready${ready ? "" : "（环境不全，工具表为空）"}\n`);
