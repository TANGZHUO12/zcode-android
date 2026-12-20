// GDB 引擎侧 broker（1.7.5）：真正的 createGdbServer / GdbSession 在引擎进程（:engine）里跑。
//
// 模型侧的 stdio MCP（agent-server.mjs）只做转发：每个会话一个代理进程，把自己的 pid / 启动时间交给 broker。
// broker 不信代理请求里的 workspace 或其它路径：每次都从 /proc/<pid>/stat 核对启动时间（防 PID 复用），从
// /proc/<pid>/cmdline 核对它确实是本引擎的 gdb/agent-server.mjs，从 /proc/<pid>/cwd 算出并强校验当前工作区
// （必须是 <appDir>/files/home/.zcode/workspace 下面正好一层）。校验通过后，按 pid+启动时间 找/建一个
// createGdbServer 会话，并只转发结构化工具调用。
//
// 这样 GDB 子进程、沙箱规则写入 files/run 都在引擎进程这一侧完成，不受模型侧 Node / 原生护栏影响。
// broker 只听 127.0.0.1 的随机端口，每个请求都要带随机 256 位令牌（Authorization: Bearer）。
// 代理退出时调 POST /v1/close 回收对应会话；broker 也会定期清理已死亡/PID 被复用的代理，close()/closeSync()
// 清理全部 GDB 和目标进程组。
import { createServer as createHttpServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { GDB_TOOLS } from "./protocol.mjs";
import { resolveAppDir, resolveTrustedWorkspace } from "./target.mjs";
import { createGdbServer } from "./server.mjs";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_CALL_NAME_LENGTH = 64;
const DEFAULT_HTTP_TIMEOUT_MS = 160_000;
const DEFAULT_REAP_INTERVAL_MS = 1000;

export class GdbBrokerError extends Error {
  constructor(message) {
    super(message);
    this.name = "GdbBrokerError";
  }
}

function sameToken(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function bearerOf(header) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(header || ""));
  return match ? match[1] : "";
}

function stripSlash(value) {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

function canonicalPath(value) {
  let text = String(value || "");
  if (!text) return "";
  if (!isAbsolute(text)) text = resolve(text);
  try {
    return stripSlash(realpathSync(text));
  } catch {
    return stripSlash(resolve(text));
  }
}

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorText(error) {
  return error && error.message ? String(error.message) : String(error);
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new GdbBrokerError("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** 解析 /proc/<pid>/stat；comm 可能带空格/括号，必须从最后一个 `)` 往后切。 */
export function parseProcStat(text) {
  const raw = String(text || "");
  const end = raw.lastIndexOf(")");
  if (end === -1) return null;
  const head = raw.slice(0, end);
  const open = head.indexOf("(");
  if (open === -1) return null;
  const pidText = head.slice(0, open).trim();
  const comm = head.slice(open + 1);
  if (!/^\d+$/.test(pidText)) return null;
  const fields = raw.slice(end + 1).trim().split(/\s+/);
  // fields[0] 是第 3 项 state；第 22 项 starttime 对应 fields[19]。
  if (fields.length < 20) return null;
  const startTime = fields[19];
  if (!/^\d+$/.test(startTime)) return null;
  return { pid: Number(pidText), comm, startTime };
}

function readStat(procRoot, pid) {
  return parseProcStat(readFileSync(join(procRoot, String(pid), "stat"), "utf8"));
}

function readArgv(procRoot, pid) {
  const raw = readFileSync(join(procRoot, String(pid), "cmdline"));
  const text = raw.toString("utf8");
  const args = text.split("\u0000");
  while (args.length > 0 && args[args.length - 1] === "") args.pop();
  return args;
}

function readLinkTarget(procRoot, pid, name) {
  const link = readlinkSync(join(procRoot, String(pid), name));
  if (isAbsolute(link)) return link;
  return resolve(join(procRoot, String(pid)), link);
}

/**
 * 校验代理进程身份（纯函数，测试直接调）。
 * 返回 { ok: true, key, pid, startTime, workspace } 或 { ok: false, reason }。
 */
export function verifyProxyIdentity({
  procRoot = "/proc",
  pid,
  startTime,
  appDir,
  env = process.env,
  expectedExe,
  expectedScript,
} = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return { ok: false, reason: "代理进程号不合法" };
  if (typeof startTime !== "string" || !/^\d+$/.test(startTime)) return { ok: false, reason: "代理启动时间不合法" };
  let stat;
  try {
    stat = readStat(procRoot, pid);
  } catch {
    return { ok: false, reason: "找不到代理进程" };
  }
  if (!stat || stat.pid !== pid) return { ok: false, reason: "代理进程状态不可读" };
  if (stat.startTime !== startTime) return { ok: false, reason: "代理进程身份不匹配（PID 可能已复用）" };

  // /proc/<pid>/exe 在真机上可读；测试用的 /proc 桩可能只提供 stat/cmdline/cwd。有就读，读到不对就拒。
  let exeLink = null;
  try {
    exeLink = readLinkTarget(procRoot, pid, "exe");
  } catch {
    exeLink = null;
  }
  if (expectedExe && exeLink !== null && canonicalPath(exeLink) !== expectedExe) {
    return { ok: false, reason: "代理进程不是本 App 的 Node 启动器" };
  }

  let argv;
  try {
    argv = readArgv(procRoot, pid);
  } catch {
    return { ok: false, reason: "读不到代理进程命令行" };
  }
  // 上游启动 stdio MCP 的命令行固定是 <nodeBin> <engineDir>/gdb/agent-server.mjs；不接受 -e / --require 等多余参数。
  if (argv.length !== 2) return { ok: false, reason: "代理进程命令行不是本引擎的 gdb 代理" };
  if (canonicalPath(argv[1]) !== expectedScript) {
    return { ok: false, reason: "代理进程不是本引擎的 gdb 代理" };
  }

  let cwdLink;
  try {
    cwdLink = readLinkTarget(procRoot, pid, "cwd");
  } catch {
    return { ok: false, reason: "读不到代理进程的当前目录" };
  }
  let workspace;
  try {
    workspace = resolveTrustedWorkspace({ appDir, raw: canonicalPath(cwdLink), env }).dir;
  } catch {
    return { ok: false, reason: "代理进程不在可信的当前工作区里" };
  }

  // 读完 cmdline/cwd 后再核一次 stat，避免校验途中 PID 被复用。
  let statAfter;
  try {
    statAfter = readStat(procRoot, pid);
  } catch {
    return { ok: false, reason: "代理进程已退出" };
  }
  if (!statAfter || statAfter.pid !== pid || statAfter.startTime !== startTime) {
    return { ok: false, reason: "代理进程身份在校验途中变化" };
  }
  return { ok: true, key: `${pid}:${startTime}`, pid, startTime, workspace };
}

/**
 * 起 broker。返回 { port, url, token, close, closeSync, reapDeadProxies }。
 * 主要给 main.mjs 在 guard 规则写好之后调用；测试可以直接传 appDir / nativeDir / dataDirectory / guardRulesPath / procRoot。
 */
export async function startGdbBroker({
  appDir,
  nativeDir,
  dataDirectory,
  guardRulesPath,
  env = process.env,
  engineDir,
  nodeBin,
  log = () => {},
  procRoot = "/proc",
  token: providedToken,
  httpTimeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
  reapIntervalMs = DEFAULT_REAP_INTERVAL_MS,
  exitHook = true,
  serverOptions = {},
} = {}) {
  const brokerEnv = env && typeof env === "object" ? { ...env } : {};
  const engineRoot = engineDir || brokerEnv.ZCODE_ENGINE_DIR || "";
  const nodeLauncher = nodeBin || brokerEnv.ZCODE_NODE_BIN || "";
  if (!engineRoot || !nodeLauncher) throw new GdbBrokerError("GDB broker 缺少引擎目录或 Node 启动器");
  const agentServer = join(engineRoot, "gdb", "agent-server.mjs");
  if (!existsSync(agentServer)) throw new GdbBrokerError("GDB broker 找不到 gdb/agent-server.mjs");
  const expectedScript = canonicalPath(agentServer);
  const expectedExe = canonicalPath(nodeLauncher);
  const appDirInput = appDir || brokerEnv.ZCODE_P26_APP_DIR || "";
  try {
    resolveAppDir({ appDir: appDirInput, env: brokerEnv });
  } catch (error) {
    throw new GdbBrokerError(`GDB broker 的 App 目录不可用：${errorText(error)}`);
  }
  const token = typeof providedToken === "string" && providedToken.length > 0
    ? providedToken
    : randomBytes(32).toString("hex");

  const baseServerOptions = {
    appDir: appDirInput,
    nativeDir,
    dataDirectory,
    guardRulesPath,
    env: brokerEnv,
    log,
    ...(plainObject(serverOptions) ? serverOptions : {}),
  };

  const sessions = new Map();
  const closing = new Set();
  const activeReap = { promise: null };
  let closed = false;
  let closePromise = null;
  let reapTimer = null;

  async function closeState(state) {
    if (!state) return;
    if (state.closing) return state.closing;
    state.closed = true;
    if (sessions.get(state.key) === state) sessions.delete(state.key);
    state.closing = (async () => {
      let server = state.server;
      if (!server && state.serverPromise) {
        try {
          server = await state.serverPromise;
        } catch {
          server = null;
        }
      }
      if (server) {
        try {
          if (typeof server.close === "function") await server.close();
        } catch (error) {
          log(`gdb broker: close session ${state.key} failed: ${errorText(error)}`);
        }
      }
    })();
    closing.add(state.closing);
    try {
      await state.closing;
    } finally {
      closing.delete(state.closing);
    }
  }

  function ensureSession(identity) {
    const existing = sessions.get(identity.key);
    if (existing) {
      if (existing.workspace !== identity.workspace) {
        throw new GdbBrokerError("代理进程的工作区发生了变化");
      }
      return existing;
    }
    const state = {
      key: identity.key,
      pid: identity.pid,
      startTime: identity.startTime,
      workspace: identity.workspace,
      server: null,
      serverPromise: null,
      closing: null,
      closed: false,
    };
    sessions.set(state.key, state);
    state.serverPromise = Promise.resolve()
      .then(() => {
        if (closed || state.closed) throw new GdbBrokerError("GDB broker 已关闭");
        return createGdbServer({
          ...baseServerOptions,
          workspace: state.workspace,
          env: brokerEnv,
          log: (message) => log(`gdb[${state.pid}]: ${message}`),
        });
      })
      .then((server) => {
        state.server = server;
        if (state.closed || closed) {
          Promise.resolve(server.close()).catch(() => {});
        }
        return server;
      })
      .catch((error) => {
        if (sessions.get(state.key) === state) sessions.delete(state.key);
        throw error;
      });
    return state;
  }

  async function closeReusedPid(pid, keepStartTime) {
    const stale = [];
    for (const state of sessions.values()) {
      if (state.pid === pid && state.startTime !== keepStartTime) stale.push(state);
    }
    if (stale.length > 0) await Promise.allSettled(stale.map((state) => closeState(state)));
  }

  async function reapDeadProxies() {
    if (closed) return;
    if (activeReap.promise) return activeReap.promise;
    activeReap.promise = (async () => {
      const dead = [];
      for (const state of sessions.values()) {
        let stat = null;
        try {
          stat = readStat(procRoot, state.pid);
        } catch {
          stat = null;
        }
        if (!stat || stat.pid !== state.pid || stat.startTime !== state.startTime) dead.push(state);
      }
      if (dead.length > 0) await Promise.allSettled(dead.map((state) => closeState(state)));
    })();
    try {
      await activeReap.promise;
    } catch (error) {
      log(`gdb broker: reap failed: ${errorText(error)}`);
    } finally {
      activeReap.promise = null;
    }
  }

  function respondJson(res, status, body) {
    if (res.writableEnded) return;
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  }

  async function handleRequest(req, res) {
    const pathname = String(req.url || "/").split("?")[0];
    if (req.method !== "POST") {
      req.resume();
      respondJson(res, 405, { error: "method not allowed" });
      return;
    }
    if (!sameToken(bearerOf(req.headers.authorization), token)) {
      req.resume();
      respondJson(res, 401, { error: "unauthorized" });
      return;
    }
    let body;
    try {
      const text = await readBody(req);
      body = text === "" ? {} : JSON.parse(text);
    } catch (error) {
      respondJson(res, 400, { error: "bad request", reason: errorText(error).slice(0, 120) });
      return;
    }
    if (!plainObject(body)) {
      respondJson(res, 400, { error: "bad request", reason: "body must be an object" });
      return;
    }

    if (pathname === "/v1/call") {
      const keys = Object.keys(body).sort();
      if (keys.some((key) => !["args", "name", "pid", "startTime"].includes(key))) {
        respondJson(res, 400, { error: "bad request", reason: "不认识的请求字段（broker 不接受请求里的工作区路径）" });
        return;
      }
      if (typeof body.name !== "string" || body.name.length === 0 || body.name.length > MAX_CALL_NAME_LENGTH) {
        respondJson(res, 400, { error: "bad request", reason: "工具名不合法" });
        return;
      }
      const args = body.args === undefined || body.args === null ? {} : body.args;
      if (!plainObject(args)) {
        respondJson(res, 400, { error: "bad request", reason: "工具参数要是一个对象" });
        return;
      }
      const identity = verifyProxyIdentity({
        procRoot,
        pid: body.pid,
        startTime: body.startTime,
        appDir: appDirInput,
        env: brokerEnv,
        expectedExe,
        expectedScript,
      });
      if (!identity.ok) {
        log(`gdb broker: rejected call from pid ${body.pid}: ${identity.reason}`);
        respondJson(res, 403, { error: "forbidden", reason: identity.reason });
        return;
      }
      if (closed) {
        respondJson(res, 503, { error: "broker closed" });
        return;
      }
      try {
        await closeReusedPid(identity.pid, identity.startTime);
        const state = ensureSession(identity);
        const server = await state.serverPromise;
        const outcome = await server.callTool(body.name, args);
        respondJson(res, 200, {
          result: {
            text: typeof outcome && typeof outcome.text === "string" ? outcome.text : "",
            isError: Boolean(outcome && outcome.isError),
          },
        });
      } catch (error) {
        log(`gdb broker: call failed: ${errorText(error)}`);
        respondJson(res, 500, { error: "internal error" });
      }
      return;
    }

    if (pathname === "/v1/close") {
      const keys = Object.keys(body).sort();
      if (keys.some((key) => !["pid", "startTime"].includes(key))) {
        respondJson(res, 400, { error: "bad request", reason: "不认识的请求字段" });
        return;
      }
      const pid = body.pid;
      const startTime = body.startTime;
      if (!Number.isSafeInteger(pid) || pid <= 1 || typeof startTime !== "string" || !/^\d+$/.test(startTime)) {
        respondJson(res, 400, { error: "bad request", reason: "代理身份不合法" });
        return;
      }
      const state = sessions.get(`${pid}:${startTime}`);
      if (state) await closeState(state);
      respondJson(res, 200, { ok: true });
      return;
    }

    respondJson(res, 404, { error: "not found" });
  }

  const http = createHttpServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      log(`gdb broker: request failed: ${errorText(error)}`);
      respondJson(res, 500, { error: "internal error" });
    });
  });
  http.requestTimeout = httpTimeoutMs;
  http.headersTimeout = Math.min(30_000, httpTimeoutMs);
  await new Promise((resolveListen, rejectListen) => {
    http.once("error", rejectListen);
    http.listen(0, HOST, resolveListen);
  });
  const address = http.address();
  const port = typeof address === "object" && address ? address.port : 0;
  if (!Number.isInteger(port) || port <= 0) {
    try {
      http.close();
    } catch {
      // 忽略
    }
    throw new GdbBrokerError("GDB broker 没能绑定回环端口");
  }

  if (reapIntervalMs > 0) {
    reapTimer = setInterval(() => {
      if (!closed) reapDeadProxies().catch(() => {});
    }, reapIntervalMs);
    if (typeof reapTimer.unref === "function") reapTimer.unref();
  }

  function closeSync() {
    if (closed) {
      // 可以重复调用：确保已登记内容全部杀掉。
    }
    closed = true;
    if (reapTimer) {
      clearInterval(reapTimer);
      reapTimer = null;
    }
    for (const state of sessions.values()) {
      state.closed = true;
      const server = state.server;
      if (server && typeof server.closeSync === "function") {
        try {
          server.closeSync();
        } catch {
          // 退出路径尽力而为
        }
      } else if (server && typeof server.close === "function") {
        Promise.resolve(server.close()).catch(() => {});
      }
    }
    sessions.clear();
    if (typeof http.closeAllConnections === "function") {
      try {
        http.closeAllConnections();
      } catch {
        // 忽略
      }
    }
    try {
      http.close();
    } catch {
      // 忽略
    }
    if (exitHook) process.removeListener("exit", onExit);
  }

  async function close() {
    if (closePromise) return closePromise;
    closed = true;
    if (reapTimer) {
      clearInterval(reapTimer);
      reapTimer = null;
    }
    if (exitHook) process.removeListener("exit", onExit);
    closePromise = (async () => {
      const httpClosed = new Promise((resolveClose) => {
        try {
          http.close(() => resolveClose());
        } catch {
          resolveClose();
        }
      });
      if (typeof http.closeIdleConnections === "function") {
        try {
          http.closeIdleConnections();
        } catch {
          // 忽略
        }
      }
      const states = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(states.map((state) => closeState(state)));
      await Promise.allSettled([...closing]);
      if (typeof http.closeAllConnections === "function") {
        try {
          http.closeAllConnections();
        } catch {
          // 忽略
        }
      }
      await httpClosed;
    })();
    return closePromise;
  }

  function onExit() {
    try {
      closeSync();
    } catch {
      // 退出路径
    }
  }
  if (exitHook) process.once("exit", onExit);

  log(`gdb broker listening on ${HOST}:${port}`);

  return {
    port,
    url: `http://${HOST}:${port}`,
    token,
    close,
    closeSync,
    reapDeadProxies,
  };
}
