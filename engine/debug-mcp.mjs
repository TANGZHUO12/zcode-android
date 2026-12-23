import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { resolveTrustedWorkspace } from "./gdb/target.mjs";

export const DEBUG_BROKER_PORT_ENV = "ZCODE_DEBUG_BROKER_PORT";
export const DEBUG_BROKER_TOKEN_ENV = "ZCODE_DEBUG_BROKER_TOKEN";
export const DEBUG_PROC_ROOT_ENV = "ZCODE_DEBUG_PROC_ROOT";

/** MCP stdio 的 JSON-RPC 外形：通知不回应；参数形状不合法返回 -32602。 */
export async function handleDebugMessage(server, message) {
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
        serverInfo: { name: server.name, version: server.version || "1.0.0" },
      },
    };
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: server.tools || [] } };
  if (method === "tools/call") {
    const name = params && params.name;
    if (typeof name !== "string" || !Array.isArray(server.toolNames) || !server.toolNames.includes(name)) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${String(name).slice(0, 64)}` } };
    }
    const rawArgs = params.arguments;
    if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== "object" || Array.isArray(rawArgs))) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: "工具 arguments 必须是一个 JSON 对象" } };
    }
    const outcome = await server.callTool(name, rawArgs || {});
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

export function parseProcStatStartTime(text) {
  const raw = String(text || "");
  const end = raw.lastIndexOf(")");
  if (end === -1) return null;
  const head = raw.slice(0, end);
  const open = head.indexOf("(");
  if (open === -1) return null;
  const pidText = head.slice(0, open).trim();
  if (!/^\d+$/.test(pidText)) return null;
  const fields = raw.slice(end + 1).trim().split(/\s+/);
  if (fields.length < 20 || !/^\d+$/.test(fields[19])) return null;
  return { pid: Number(pidText), startTime: fields[19] };
}

/**
 * 每会话 stdio 代理：只做 MCP <-> 引擎 broker 的转发，不在模型侧 spawn 调试器、不信请求里的 workspace。
 * broker 地址与令牌由引擎登记时写入 env；代理只报自己的 pid 和 /proc 启动时间。
 */
export function serveDebugProxy({
  kind,
  name,
  tools = [],
  version = "1.0.0",
  env = process.env,
  argv = process.argv,
} = {}) {
  const log = (message) => process.stderr.write(`${name}: ${message}\n`);
  const brokerPort = Number(env[DEBUG_BROKER_PORT_ENV] || 0);
  const brokerToken = typeof env[DEBUG_BROKER_TOKEN_ENV] === "string" ? env[DEBUG_BROKER_TOKEN_ENV] : "";
  const brokerConfigured = Number.isInteger(brokerPort) && brokerPort > 0 && brokerPort <= 65535 && brokerToken.length > 0;
  const appDir = env.ZCODE_P26_APP_DIR || "";

  // 仅作本地预检（和 GDB 代理一致）；最终权威始终是 broker 从 /proc/<pid>/... 核对出来的身份与工作区。
  let workspaceOk = false;
  let notReadyReason = "";
  try {
    if (!brokerConfigured) throw new Error("缺少调试引擎 broker 连接信息");
    if (!appDir) throw new Error("缺少 ZCODE_P26_APP_DIR");
    resolveTrustedWorkspace({ appDir, raw: process.cwd(), env });
    workspaceOk = true;
  } catch (error) {
    notReadyReason = error && error.message ? String(error.message) : String(error);
  }

  const CALL_TIMEOUT_MS = 160_000;
  const CLOSE_TIMEOUT_MS = 2500;
  const MAX_REPLY_BYTES = 2 * 1024 * 1024;

  function getIdentity() {
    const procRoot = env[DEBUG_PROC_ROOT_ENV] || "/proc";
    const info = parseProcStatStartTime(readFileSync(join(procRoot, String(process.pid), "stat"), "utf8"));
    if (!info || info.pid !== process.pid) throw new Error("读不到当前代理进程的启动时间");
    return { pid: process.pid, startTime: info.startTime };
  }

  function requestBroker(pathname, body, timeoutMs) {
    return new Promise((resolve, reject) => {
      const payload = Buffer.from(JSON.stringify(body ?? {}), "utf8");
      const req = httpRequest({
        host: "127.0.0.1",
        port: brokerPort,
        path: pathname,
        method: "POST",
        headers: {
          authorization: `Bearer ${brokerToken}`,
          "content-type": "application/json",
          "content-length": payload.length,
        },
      }, (res) => {
        const chunks = [];
        let size = 0;
        let overflow = false;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_REPLY_BYTES) {
            overflow = true;
            req.destroy(new Error("调试引擎 broker 的回复过大"));
            return;
          }
          if (!overflow) chunks.push(chunk);
        });
        res.on("end", () => {
          if (overflow) return;
          let parsed = {};
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch {
            reject(new Error(`调试引擎 broker 回复格式不对（HTTP ${res.statusCode}）`));
            return;
          }
          if (res.statusCode === 200) {
            resolve(parsed);
            return;
          }
          const reason = parsed && typeof parsed.reason === "string" ? parsed.reason : "";
          reject(new Error(`调试引擎 broker 拒绝了请求（HTTP ${res.statusCode}${reason ? `：${reason}` : ""}）`));
        });
        res.on("error", reject);
      });
      req.on("error", (error) => {
        reject(new Error(`连不上调试引擎 broker（可能引擎正在重启）：${error && error.message ? error.message : error}`));
      });
      if (timeoutMs > 0) {
        req.setTimeout(timeoutMs, () => {
          req.destroy(new Error(`调试引擎 broker 超过 ${Math.round(timeoutMs / 1000)} 秒没有回应`));
        });
      }
      req.write(payload);
      req.end();
    });
  }

  let identity = null;
  const stoppingState = { stopping: false };
  async function callBroker(toolName, args) {
    if (!workspaceOk) return { text: `${name} 工具服务没就绪：${notReadyReason || "当前工作区不可信"}`, isError: true };
    try {
      if (!identity) identity = getIdentity();
      const reply = await requestBroker("/v1/call", {
        kind,
        pid: identity.pid,
        startTime: identity.startTime,
        name: toolName,
        args: args && typeof args === "object" && !Array.isArray(args) ? args : {},
      }, CALL_TIMEOUT_MS);
      if (!reply || typeof reply !== "object" || !reply.result || typeof reply.result !== "object") {
        return { text: "调试引擎 broker 的回复格式不对。", isError: true };
      }
      return {
        text: typeof reply.result.text === "string" ? reply.result.text : "",
        isError: Boolean(reply.result.isError),
      };
    } catch (error) {
      return { text: error && error.message ? String(error.message) : "调试引擎 broker 调用失败", isError: true };
    }
  }

  const protocolServer = {
    name,
    version,
    tools: workspaceOk ? tools : [],
    toolNames: workspaceOk ? tools.map((tool) => tool.name) : [],
    async callTool(toolName, args) {
      return callBroker(toolName, args);
    },
  };

  async function shutdown(reason) {
    if (stoppingState.stopping) return;
    stoppingState.stopping = true;
    log(`shutting down (${reason})`);
    const force = setTimeout(() => process.exit(0), 5000);
    if (typeof force.unref === "function") force.unref();
    try {
      if (identity && brokerConfigured) {
        await requestBroker("/v1/close", { kind, pid: identity.pid, startTime: identity.startTime }, CLOSE_TIMEOUT_MS);
      }
    } catch {
      // broker 不在也照常退出；broker 的死代理收割兜底。
    }
    process.exit(0);
  }

  process.on("SIGTERM", () => { shutdown("SIGTERM"); });
  process.on("SIGINT", () => { shutdown("SIGINT"); });
  process.on("SIGHUP", () => { shutdown("SIGHUP"); });
  process.on("uncaughtException", (error) => {
    log(`uncaught exception: ${error && error.stack ? error.stack : error}`);
    shutdown("uncaughtException");
  });
  process.on("unhandledRejection", (error) => {
    log(`unhandled rejection: ${error && error.stack ? error.stack : error}`);
    shutdown("unhandledRejection");
  });

  function send(message) {
    if (message === undefined || stoppingState.stopping) return;
    try {
      process.stdout.write(`${JSON.stringify(message)}\n`);
    } catch {
      // stdout 关闭后由 stdin close 或信号收尾
    }
  }

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return;
    }
    handleDebugMessage(protocolServer, message).then(send).catch((error) => {
      log(`message failed: ${error && error.stack ? error.stack : error}`);
      if (message.id !== undefined && message.id !== null) {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "内部错误" } });
      }
    });
  });
  lines.on("close", () => { shutdown("stdin closed"); });
  process.stdin.on("error", () => { shutdown("stdin error"); });

  log(workspaceOk ? `ready (stdio proxy pid ${process.pid}; engine broker only)` : `not ready: ${notReadyReason}`);
  return { shutdown };
}
