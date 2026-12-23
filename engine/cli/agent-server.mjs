#!/usr/bin/env node
// CLI 工具服务：一个 stdio 的 MCP 服务器（1.6.7；1.7.4 加常驻服务三个工具）。跑在智能体进程里（和浏览器、Python、媒体那几个一样）。
//
//   智能体 → 这里 → 安装库目录里的 libzccli.so / 统一入口 libzctool.so → 对应版本的 glibc 加载器（默认 2.31；PHP / ImageMagick / C# / SSH / Pandoc 用 2.41）→ 工具
//
// 五个工具：cli_list、cli_run、cli_serve、cli_stop、cli_services。装、删、开关、换档不在这里——那些只有「设置 → CLI」经引擎里的管理接口能做。
// 三个常驻工具不在这个进程里执行：引擎进程里有一个管理器（engine/cli/serve.mjs），端口和令牌经 MCP 服务器配置的 env
// （ZCODE_CLI_SERVE_PORT / ZCODE_CLI_SERVE_TOKEN）传进来，这里只做转发（只有引擎进程能写 files/run 的登记文件）。
//
// 当前工作区：上游给 stdio MCP 起的进程，cwd 就是会话的工作目录，环境里还有 ZCODE_PROJECT_DIR（上游设的）。
// 模型看不到的环境变量（工具家、规则位置、桥令牌）不从这里传；它自己也没装、删、开关、换档的实现。
// 这个进程自己受模型的 Node 文件护栏约束（读不了秘密目录、不能往受保护目录写）；它只把跑工具的请求交给启动器 / 引擎管理器，
// 启动器不受这一层约束，由它给工具换上 glibc 版护栏（窄权限：当前工作区 + 工具自己的家 + 本项目依赖目录）。
// 工具版本钉死、不升版；run / cc / builtin 由安装库目录里的统一入口 libzctool.so 执行，serve 由引擎进程的 serve.mjs 管理器执行。
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 消息。
import { createInterface } from "node:readline";
import { callTool, CLI_TOOLS, toolDefinitions } from "./server.mjs";
import { createServeClient } from "./serve.mjs";
import { workspaceOrDefault } from "./workspace.mjs";

const appDir = process.env.ZCODE_P26_APP_DIR || "";
const engineDir = process.env.ZCODE_ENGINE_DIR || "";
const nativeDir = process.env.ZCODE_NATIVE_DIR || "";
const ready = Boolean(appDir && engineDir && nativeDir);
// 引擎进程里的常驻服务管理器：登记 MCP 时把端口和令牌写进了 env；没有就 null（只有三个常驻工具会报没就绪）。
const servePort = Number(process.env.ZCODE_CLI_SERVE_PORT || 0);
const serveToken = process.env.ZCODE_CLI_SERVE_TOKEN || "";
const serve = Number.isInteger(servePort) && servePort > 0 && serveToken
  ? createServeClient({ port: servePort, token: serveToken })
  : null;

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
      serverInfo: { name: "zcode_cli", version: "1.7.4" },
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
    serve,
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
  // stdin 关了说明智能体那边不要这个服务了；还有工具在跑（cli_run 最长 10 分钟、cli_serve 最多等 2 分钟）就等它跑完再退。
  const done = setInterval(() => {
    if (running === 0) {
      clearInterval(done);
      process.exit(0);
    }
  }, 100);
  setTimeout(() => process.exit(0), 11 * 60_000).unref();
});
process.stderr.write(`cli-mcp: ready${ready ? "" : "（环境不全，工具表为空）"}\n`);
