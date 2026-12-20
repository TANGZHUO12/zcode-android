#!/usr/bin/env node
// GDB 工具服务的 stdio MCP 入口（每个会话一个进程；和 engine/vault/agent-server.mjs 同一种做法）。
//
//   模型 → 这里（智能体进程起的 stdio 子进程，只做转发）→ 引擎进程里的 broker（回环 HTTP + 随机令牌）
//        → 引擎进程里的 createGdbServer / GdbSession → 独立 GDB 子进程
//
// 这里不再直接 spawn GDB、不再写 files/run、也不再自己创建会话：当前工作区由 broker 从 /proc/<pid>/cwd
// 计算并强校验，GDB 会话和沙箱规则都在引擎进程那一侧（不受模型侧文件护栏 / 原生护栏影响）。
// 代理请求只带自己的 pid 和启动时间（/proc/<pid>/stat 第 22 项），broker 再用 /proc/<pid>/cmdline 核对
// 确实是本引擎的 gdb/agent-server.mjs，并防 PID 复用；本进程不把环境里的 ZCODE_PROJECT_DIR 或任何请求路径当事实。
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 消息。stdin 关闭 / SIGTERM / SIGINT / SIGHUP 时通知 broker
// 回收本代理对应的会话（GDB 与从 =thread-group-started 记下的目标进程），然后退出。
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { handleMessage, TOOLS } from "./server.mjs";
import { resolveTrustedWorkspace } from "./target.mjs";
import {
  GDB_BROKER_PORT_ENV,
  GDB_BROKER_TOKEN_ENV,
  GDB_PROC_ROOT_ENV,
} from "./protocol.mjs";

const log = (message) => process.stderr.write(`gdb-mcp: ${message}\n`);

function parseProcStat(text) {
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

function readSelfStartTime() {
  const procRoot = process.env[GDB_PROC_ROOT_ENV] || "/proc";
  const info = parseProcStat(readFileSync(join(procRoot, String(process.pid), "stat"), "utf8"));
  if (!info || info.pid !== process.pid) throw new Error("读不到当前代理进程的启动时间");
  return info.startTime;
}

const brokerPort = Number(process.env[GDB_BROKER_PORT_ENV] || 0);
const brokerToken = process.env[GDB_BROKER_TOKEN_ENV] || "";
const brokerConfigured = Number.isInteger(brokerPort) && brokerPort > 0 && brokerPort <= 65535 && brokerToken.length > 0;
const appDir = process.env.ZCODE_P26_APP_DIR || "";
const nativeDir = process.env.ZCODE_NATIVE_DIR || "";

let identity = null;
let workspace = null;
let notReadyReason = "";
try {
  if (!brokerConfigured) throw new Error("缺少 GDB 引擎服务连接信息");
  if (!appDir) throw new Error("缺少 ZCODE_P26_APP_DIR");
  if (!nativeDir) throw new Error("缺少 ZCODE_NATIVE_DIR");
  // 本地只按真实 cwd 预检（和 broker 的 /proc/<pid>/cwd 同源）；最终权威始终是 broker，不信任 ZCODE_PROJECT_DIR。
  workspace = resolveTrustedWorkspace({ appDir, raw: process.cwd(), env: process.env });
} catch (error) {
  notReadyReason = error && error.message ? error.message : String(error);
}
const ready = Boolean(workspace && brokerConfigured);

function getIdentity() {
  if (!identity) {
    identity = { pid: process.pid, startTime: readSelfStartTime() };
  }
  return identity;
}

const CALL_TIMEOUT_MS = 150_000;
const CLOSE_TIMEOUT_MS = 2500;
const MAX_REPLY_BYTES = 2 * 1024 * 1024;

function brokerErrorText(status, reply) {
  const reason = reply && typeof reply.reason === "string" ? reply.reason : "";
  if (status === 401) return "GDB 引擎服务拒绝了这个请求（令牌不对）";
  if (status === 403) return `GDB 引擎服务拒绝了这个请求${reason ? `：${reason}` : "（代理身份校验失败）"}`;
  if (status === 400) return `GDB 引擎服务认为请求不合法${reason ? `：${reason}` : ""}`;
  if (status === 503) return "GDB 引擎服务正在关闭";
  return `GDB 引擎服务出错（HTTP ${status}）${reason ? `：${reason}` : ""}`;
}

function requestBroker(pathname, body, timeoutMs = CALL_TIMEOUT_MS) {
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
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_REPLY_BYTES) {
          req.destroy(new Error("GDB 引擎服务的回复太大"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        let parsed = {};
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        } catch {
          reject(new Error(`GDB 引擎服务的回复读不懂（HTTP ${res.statusCode}）`));
          return;
        }
        if (res.statusCode === 200) {
          resolve(parsed);
          return;
        }
        reject(new Error(brokerErrorText(res.statusCode, parsed)));
      });
      res.on("error", reject);
    });
    req.on("error", (error) => {
      reject(new Error(`连不上 GDB 引擎服务（引擎里的 GDB broker 可能没起来）：${error && error.message ? error.message : error}`));
    });
    if (timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`GDB 引擎服务超过 ${Math.round(timeoutMs / 1000)} 秒没有回应`));
      });
    }
    req.write(payload);
    req.end();
  });
}

async function callBroker(name, args) {
  if (!ready) {
    return { text: `GDB 工具服务没就绪：${notReadyReason || "当前会话工作区不可信"}`, isError: true };
  }
  try {
    const who = getIdentity();
    const reply = await requestBroker("/v1/call", {
      pid: who.pid,
      startTime: who.startTime,
      name,
      args: args && typeof args === "object" && !Array.isArray(args) ? args : {},
    });
    if (!reply || typeof reply !== "object" || !reply.result || typeof reply.result !== "object") {
      return { text: "GDB 引擎服务的回复格式不对。", isError: true };
    }
    return {
      text: typeof reply.result.text === "string" ? reply.result.text : "",
      isError: Boolean(reply.result.isError),
    };
  } catch (error) {
    return { text: error && error.message ? String(error.message) : "GDB 引擎服务调用失败", isError: true };
  }
}

async function notifyBrokerClosed() {
  if (!brokerConfigured || !identity) return;
  try {
    await requestBroker("/v1/close", { pid: identity.pid, startTime: identity.startTime }, CLOSE_TIMEOUT_MS);
  } catch {
    // 引擎/ broker 已经没了也不拦代理退出
  }
}

const protocolServer = {
  tools: ready ? TOOLS : [],
  async callTool(name, args) {
    return callBroker(name, args);
  },
};

let stopping = false;
async function shutdown(reason) {
  if (stopping) return;
  stopping = true;
  log(`shutting down (${reason})`);
  const force = setTimeout(() => process.exit(0), 5000);
  if (typeof force.unref === "function") force.unref();
  try {
    await notifyBrokerClosed();
  } catch {
    // 关闭时出错也照常退出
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

let running = 0;
function send(message) {
  if (message === undefined || stopping) return;
  try {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  } catch {
    // stdout 关了：由 stdin close / 信号收尾
  }
}

async function onMessage(message) {
  if (!message || typeof message !== "object") return;
  try {
    const reply = await handleMessage(protocolServer, message);
    send(reply);
  } catch (error) {
    log(`处理消息失败：${error && error.stack ? error.stack : error}`);
    if (message.id !== undefined && message.id !== null) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "内部错误" } });
    }
  }
}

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
    .catch(() => {})
    .finally(() => {
      running -= 1;
    });
});
lines.on("close", () => {
  // 智能体那边不要这个服务了：通知 broker 立刻回收本代理的 GDB 和目标，不等正在跑的 continue。
  shutdown("stdin closed");
});
process.stdin.on("error", () => { shutdown("stdin error"); });

process.stderr.write(`gdb-mcp: ready${ready ? ` (workspace ${workspace.dir}; proxy pid ${process.pid})` : `（${notReadyReason || "环境不全"}，工具表为空）`}\n`);
