#!/usr/bin/env node
// git 的 MCP 服务：一个 stdio 的服务器，九个工具（定义和实现在 index.mjs）。
//
// 为什么做成 MCP 服务：这台手机上没有 git 程序，也不打算带一个（原生 git 要进安装包的库目录，还要打一堆补丁）。
// isomorphic-git 是纯 JS 的 git 子集，在 App 自己的进程里就能跑；做成工具，模型不用学命令行以外的任何东西。
// 智能体按 ~/.zcode/cli/config.json 里登记的命令把它起来。
//
// 协议是 MCP 的 stdio 传输：一行一个 JSON-RPC 2.0 消息。只实现了智能体会用到的四个方法。
import { createInterface } from "node:readline";
import { AUTO_APPROVED, TOOLS, run } from "./index.mjs";

export { AUTO_APPROVED, TOOLS };

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

async function onMessage(message) {
  if (message.id === undefined || message.id === null) return; // 通知：不用回
  const { id, method, params } = message;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "zcode-git", version: "1.0.0" },
    });
    return;
  }
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    reply(id, { tools: TOOLS });
    return;
  }
  if (method === "tools/call") {
    const name = params && params.name;
    if (!TOOLS.some((tool) => tool.name === name)) {
      replyError(id, -32602, `unknown tool: ${name}`);
      return;
    }
    try {
      const text = await run(name, (params && params.arguments) || {});
      reply(id, { content: [{ type: "text", text }], isError: false });
    } catch (error) {
      reply(id, { content: [{ type: "text", text: `git 操作失败：${error && error.message ? error.message : error}` }], isError: true });
    }
    return;
  }
  replyError(id, -32601, `method not found: ${method}`);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const text = line.trim();
  if (text === "") return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  onMessage(message).catch((error) => {
    process.stderr.write(`git-mcp: ${error && error.stack ? error.stack : error}\n`);
  });
});
process.stderr.write(`git-mcp: ready (${TOOLS.length} tools)\n`);
