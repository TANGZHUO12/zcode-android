#!/usr/bin/env node
// CLI 工具服务：一个 stdio 的 MCP 服务器（1.6.7）。跑在智能体进程里（和浏览器、Python、媒体那几个一样）。
//
//   智能体 → 这里 → 安装库目录里的 libzccli.so（启动器）→ 对应版本的 glibc 加载器（默认 2.31；PHP / ImageMagick / C# 用 2.41）→ 工具
//
// 只有两个工具：cli_list、cli_run。装、删、开关、换档不在这里——那些只有「设置 → CLI」经引擎里的管理接口能做。
//
// 当前工作区：上游给 stdio MCP 起的进程，cwd 就是会话的工作目录，环境里还有 ZCODE_PROJECT_DIR（上游设的）。
// 这个进程自己受模型的 Node 文件护栏约束（读不了秘密目录、不能往受保护目录写）；它只把跑工具的请求交给启动器，
// 启动器不受这一层约束，由它给工具换上 glibc 版护栏（窄权限：当前工作区 + 工具自己的家 + 本项目依赖目录）。
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 消息。
import { createInterface } from "node:readline";
import { callTool, CLI_TOOLS, toolDefinitions } from "./server.mjs";
import { workspaceOrDefault } from "./workspace.mjs";

const appDir = process.env.ZCODE_P26_APP_DIR || "";
const engineDir = process.env.ZCODE_ENGINE_DIR || "";
const nativeDir = process.env.ZCODE_NATIVE_DIR || "";
const ready = Boolean(appDir && engineDir && nativeDir);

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
      serverInfo: { name: "zcode_cli", version: "1.6.7" },
    });
    return;
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    reply(id, { tools: ready ? toolDefinitions(appDir) : [] });
    return;
  }
  if (method !== "tools/call") {
    replyError(id, -32601, `method not found: ${method}`);
    return;
  }
  const name = params && params.name;
  if (!CLI_TOOLS.includes(name)) {
    replyError(id, -32602, `没有这个工具：${name}`);
    return;
  }
  if (!ready) {
    reply(id, { content: [{ type: "text", text: "命令行工具服务没就绪（环境里缺 App 目录、引擎目录或启动器目录）。" }], isError: true });
    return;
  }
  const workspace = workspaceOrDefault(appDir, process.env.ZCODE_PROJECT_DIR || process.cwd());
  const result = await callTool(name, (params && params.arguments) || {}, {
    appDir,
    engineDir,
    nativeDir,
    workspace,
    log: (line) => process.stderr.write(`cli-mcp: ${line}\n`),
  });
  reply(id, result);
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
      process.stderr.write(`cli-mcp: ${error && error.stack ? error.stack : error}\n`);
    })
    .finally(() => {
      running -= 1;
    });
});
lines.on("close", () => {
  // stdin 关了说明智能体那边不要这个服务了；还有工具在跑（cli_run 最长 10 分钟）就等它跑完再退。
  const done = setInterval(() => {
    if (running === 0) {
      clearInterval(done);
      process.exit(0);
    }
  }, 100);
  setTimeout(() => process.exit(0), 11 * 60_000).unref();
});
process.stderr.write(`cli-mcp: ready${ready ? "" : "（环境不全，工具表为空）"}\n`);
