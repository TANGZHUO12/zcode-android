#!/usr/bin/env node
// zcode_js 每会话 stdio MCP 进程：自含控制器（无独立 HTTP broker、无新增 TCP LISTEN、无 config.json broker token）。
// 直接在本进程内持有 createJsServer 与目标进程组；stdin/stdout 只跑 MCP JSON-RPC，诊断日志只写 stderr。
import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveWorkspace } from "../cli/workspace.mjs";
import { createJsServer } from "./server.mjs";
import { JS_SERVER_NAME, JS_SERVER_VERSION, JS_TOOLS, JS_TOOL_DEFINITIONS, JS_FORBIDDEN_TOOL_NAMES } from "./protocol.mjs";

const THIS_FILE = fileURLToPath(import.meta.url);
const DEFAULT_ENGINE_DIR = dirname(dirname(THIS_FILE));

export async function serveJsAgentStdio({ workspace: explicitWorkspace, env = process.env } = {}) {
  const log = (message) => {
    try { process.stderr.write(`${JS_SERVER_NAME}: ${String(message).slice(0, 400)}\n`); } catch { /* 忽略 */ }
  };

  let workspace = null;
  let notReadyReason = "";
  try {
    if (explicitWorkspace !== undefined) {
      const real = realpathSync(explicitWorkspace);
      if (!statSync(real).isDirectory() || real === "/") throw new Error("指定工作区不是合法目录");
      workspace = real;
    } else {
      const appDir = env.ZCODE_P26_APP_DIR || "";
      if (appDir) {
        // 与 cli/workspace.mjs 同一形状：<appDir>/files/home/.zcode/workspace/<一层目录>。
        const found = resolveWorkspace(appDir, process.cwd());
        if (found) workspace = found.dir;
        else notReadyReason = `当前 cwd 不在 ${appDir}/files/home/.zcode/workspace 的一层工作区目录内（收到 ${process.cwd()}）`;
      } else {
        const real = realpathSync(process.cwd());
        if (!statSync(real).isDirectory() || real === "/") throw new Error("cwd 根目录不可作为工作区");
        workspace = real;
      }
    }
  } catch (error) {
    notReadyReason = error && error.message ? String(error.message) : String(error);
  }
  const workspaceOk = Boolean(workspace);

  const engineDir = (typeof env.ZCODE_ENGINE_DIR === "string" && env.ZCODE_ENGINE_DIR)
    ? realpathSync(env.ZCODE_ENGINE_DIR)
    : DEFAULT_ENGINE_DIR;
  const nativeDir = env.ZCODE_NATIVE_DIR || undefined;

  // 目标启动器：优先 <nativeDir>/libdshnode.so，其次 ZCODE_NODE_BIN（须存在），再退回当前 node（Mac/单测宿主）。
  let targetNodeBin = process.execPath;
  if (nativeDir) {
    const soNode = join(nativeDir, "libdshnode.so");
    if (existsSync(soNode)) targetNodeBin = soNode;
  }
  if (targetNodeBin === process.execPath && typeof env.ZCODE_NODE_BIN === "string" && existsSync(env.ZCODE_NODE_BIN)) {
    targetNodeBin = env.ZCODE_NODE_BIN;
  }

  const core = createJsServer({
    workspace: workspace || realpathSync(process.cwd()),
    engineDir,
    nativeDir,
    nodeBin: targetNodeBin,
    verifyNodeBin: targetNodeBin,
    baseEnv: env,
    log: (m) => log(m),
  });

  const toolNames = workspaceOk ? JS_TOOLS : [];
  const tools = workspaceOk ? JS_TOOL_DEFINITIONS : [];

  async function handleMessage(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
    if (message.id === undefined || message.id === null) return undefined;
    const { id, method, params } = message;
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params && typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: JS_SERVER_NAME, version: JS_SERVER_VERSION },
        },
      };
    }
    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools } };
    if (method === "tools/call") {
      const name = params && params.name;
      if (typeof name !== "string" || JS_FORBIDDEN_TOOL_NAMES.includes(name) || !toolNames.includes(name)) {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown or disabled tool: ${String(name).slice(0, 64)}` } };
      }
      const rawArgs = params.arguments;
      if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== "object" || Array.isArray(rawArgs))) {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: "工具 arguments 必须是 JSON 对象" } };
      }
      const outcome = await core.callTool(name, rawArgs || {});
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: typeof outcome?.text === "string" ? outcome.text : String(outcome?.text ?? "") }],
          isError: Boolean(outcome?.isError),
        },
      };
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${String(method).slice(0, 64)}` } };
  }

  let stopping = false;
  let shutdownPromise = null;
  async function shutdown(reason, exitCode = 0) {
    if (shutdownPromise) return shutdownPromise;
    stopping = true;
    shutdownPromise = (async () => {
      // 先同步杀全部目标 pgid（连在途半成品也立即 closeSync），再做异步收尾。
      try { core.closeSync(reason); } catch { /* 忽略 */ }
      try { await Promise.race([core.close(reason), new Promise((r) => setTimeout(r, 1500))]); } catch { /* 忽略 */ }
      process.exit(exitCode);
    })();
    return shutdownPromise;
  }

  function send(message) {
    if (message === undefined || stopping) return;
    try { process.stdout.write(`${JSON.stringify(message)}\n`); } catch { /* stdout 已关闭 */ }
  }

  // 有界行缓冲读 stdin（不用 readline，避免未换行数据无限拼字符串撑爆内存）。
  const MAX_STDIN_LINE_BYTES = 1024 * 1024;
  let chunks = [];
  let bytes = 0;
  let discarding = false;
  process.stdin.on("data", (chunk) => {
    if (stopping) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let pos = 0;
    while (pos < buf.length) {
      const nl = buf.indexOf(0x0a, pos);
      const end = nl === -1 ? buf.length : nl;
      const len = end - pos;
      if (!discarding) {
        if (bytes + len > MAX_STDIN_LINE_BYTES) {
          discarding = true;
          chunks = [];
          bytes = 0;
          log("stdin line exceeded 1 MiB; discarded");
        } else if (len > 0) {
          chunks.push(buf.subarray(pos, end));
          bytes += len;
        }
      }
      if (nl === -1) return;
      if (!discarding) {
        const line = bytes === 0 ? "" : Buffer.concat(chunks, bytes).toString("utf8");
        chunks = [];
        bytes = 0;
        const trimmed = line.trim();
        if (trimmed) {
          let parsed = null;
          try { parsed = JSON.parse(trimmed); } catch { log("invalid JSON line on stdin"); }
          if (parsed) {
            handleMessage(parsed).then(send).catch((error) => {
              log(`message failed: ${error && error.message ? error.message : error}`);
              if (parsed && parsed.id !== undefined && parsed.id !== null) {
                send({ jsonrpc: "2.0", id: parsed.id, error: { code: -32603, message: "internal error" } });
              }
            });
          }
        }
      }
      discarding = false;
      chunks = [];
      bytes = 0;
      pos = nl + 1;
    }
  });

  process.stdin.on("end", () => { shutdown("stdin end"); });
  process.stdin.on("close", () => { shutdown("stdin close"); });
  process.stdin.on("error", () => { shutdown("stdin error", 1); });
  process.on("SIGTERM", () => { shutdown("SIGTERM"); });
  process.on("SIGINT", () => { shutdown("SIGINT"); });
  process.on("SIGHUP", () => { shutdown("SIGHUP"); });
  process.on("uncaughtException", (error) => {
    log(`uncaught exception: ${error && error.stack ? error.stack : error}`);
    shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (error) => {
    log(`unhandled rejection: ${error && error.stack ? error.stack : error}`);
    shutdown("unhandledRejection", 1);
  });
  process.once("exit", () => {
    try { core.closeSync("process exit"); } catch { /* 退出路径 */ }
  });

  log(workspaceOk ? `ready (self-contained stdio MCP pid ${process.pid}, workspace ${workspace})` : `not ready: ${notReadyReason}`);
  return { shutdown, server: core };
}

if (process.argv[1] && realpathOrNull(process.argv[1]) === realpathOrNull(fileURLToPath(import.meta.url))) {
  serveJsAgentStdio().catch((error) => {
    try { process.stderr.write(`zcode_js fatal: ${error && error.stack ? error.stack : error}\n`); } catch { /* 忽略 */ }
    process.exit(1);
  });
}

function realpathOrNull(p) {
  try { return realpathSync(p); } catch { return p; }
}
