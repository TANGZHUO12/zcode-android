// 受控 PDB / JDB 引擎侧 broker（与 GDB broker 同一强度）：
// - 真正的 createPdbServer / createJdbServer 在引擎进程（:engine）里跑；
// - 模型侧 stdio MCP（pdb/agent-server.mjs、jdb/agent-server.mjs）只是每会话一个转发代理；
// - broker 不信请求里的 workspace：每次都从 /proc/<pid>/stat 核 starttime，从 cmdline 核代理脚本路径（区分 pdb/jdb），
//   从 /proc/<pid>/cwd 算可信工作区（必须是 <appDir>/files/home/.zcode/workspace 下正好一层）；
// - 只听 127.0.0.1 随机端口 + 256 位随机 Bearer 令牌；代理退出 / 死代理收割 / broker.close / closeSync 都回收会话；
// - 另有全局并发会话槽位预算与按会话进程组 VmRSS 统计的 RSS 预算看门狗（超单会话或进程组 RSS 汇总上限时关闭对应会话并给出明确原因，不靠提示词）。

import { createServer as createHttpServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { resolveAppDir, resolveTrustedWorkspace } from "./gdb/target.mjs";
import { createPdbServer } from "./pdb/server.mjs";
import { createJdbServer } from "./jdb/server.mjs";
import { createPdbAdapters, pdbAvailability } from "./pdb/runtimes.mjs";
import { createJdbAdapters, jdbAvailability, jdbDependencyRoots } from "./jdb/runtimes.mjs";

const HOST = "127.0.0.1";
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_CALL_NAME_LENGTH = 64;
const MAX_REPLY_TEXT_BYTES = 1024 * 1024;
const DEFAULT_HTTP_TIMEOUT_MS = 170_000;
const DEFAULT_REAP_INTERVAL_MS = 1000;
const DEFAULT_RSS_INTERVAL_MS = 2000;
export const DEFAULT_MAX_ACTIVE_DEBUG_SESSIONS = 4;

export class DebugBrokerError extends Error {
  constructor(message) {
    super(message);
    this.name = "DebugBrokerError";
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
  if (fields.length < 20) return null;
  const startTime = fields[19];
  if (!/^\d+$/.test(startTime)) return null;
  return { pid: Number(pidText), comm, startTime };
}

function readStat(procRoot, pid) {
  return parseProcStat(readFileSync(join(procRoot, String(pid), "stat"), "utf8"));
}

function readArgv(procRoot, pid) {
  const text = readFileSync(join(procRoot, String(pid), "cmdline")).toString("utf8");
  const args = text.split("\u0000");
  while (args.length > 0 && args[args.length - 1] === "") args.pop();
  return args;
}

function readLinkTarget(procRoot, pid, name) {
  const link = readlinkSync(join(procRoot, String(pid), name));
  return isAbsolute(link) ? link : resolve(join(procRoot, String(pid)), link);
}

/** 校验代理进程身份（纯函数，测试可直接传假 procRoot）。kind 与 cmdline 里的代理脚本路径严格绑定。 */
export function verifyDebugProxyIdentity({
  procRoot = "/proc",
  pid,
  startTime,
  kind,
  appDir,
  env = process.env,
  expectedExe,
  expectedScripts,
} = {}) {
  if (kind !== "pdb" && kind !== "jdb") return { ok: false, reason: "调试类型不合法" };
  if (!Number.isSafeInteger(pid) || pid <= 1) return { ok: false, reason: "代理进程号不合法" };
  if (typeof startTime !== "string" || !/^\d+$/.test(startTime)) return { ok: false, reason: "代理启动时间不合法" };
  const script = expectedScripts && typeof expectedScripts[kind] === "string" ? expectedScripts[kind] : "";
  if (!script) return { ok: false, reason: "broker 未配置该类型的代理脚本" };
  const expectedScript = canonicalPath(script);

  let stat;
  try {
    stat = readStat(procRoot, pid);
  } catch {
    return { ok: false, reason: "找不到代理进程" };
  }
  if (!stat || stat.pid !== pid) return { ok: false, reason: "代理进程状态不可读" };
  if (stat.startTime !== startTime) return { ok: false, reason: "代理进程身份不匹配（PID 可能已复用）" };

  let exeLink = null;
  try {
    exeLink = readLinkTarget(procRoot, pid, "exe");
  } catch {
    exeLink = null;
  }
  if (expectedExe && exeLink !== null && canonicalPath(exeLink) !== canonicalPath(expectedExe)) {
    return { ok: false, reason: "代理进程不是本引擎登记的 Node 启动器" };
  }

  let argv;
  try {
    argv = readArgv(procRoot, pid);
  } catch {
    return { ok: false, reason: "读不到代理进程命令行" };
  }
  if (argv.length !== 2 || canonicalPath(argv[1]) !== expectedScript) {
    return { ok: false, reason: "代理进程命令行不是对应的受控调试代理" };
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

  let statAfter;
  try {
    statAfter = readStat(procRoot, pid);
  } catch {
    return { ok: false, reason: "代理进程已退出" };
  }
  if (!statAfter || statAfter.pid !== pid || statAfter.startTime !== startTime) {
    return { ok: false, reason: "代理进程身份在校验途中变化" };
  }
  return {
    ok: true,
    kind,
    key: `${kind}:${pid}:${startTime}`,
    pid,
    startTime,
    workspace,
  };
}

export function readTotalMemKb(procRoot = "/proc") {
  try {
    const match = /^MemTotal:\s+(\d+)\s+kB$/m.exec(readFileSync(join(procRoot, "meminfo"), "utf8"));
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** 各调试会话上报的进程组 VmRSS 合计再求和的全局预算（外置 PDB 按 pgid 汇总组内非僵尸进程 VmRSS，JDB 把 helper 组与目标 JVM 组分别汇总后相加；不是 broker 进程自身 RSS，也不是 PSS；返回 null 的内置 PDB worker 不计入此汇总）：默认取 min(2 GiB, 设备内存 25%)，下限 512 MiB；不改动原生启动器的内存预算规则。 */
export function defaultDebugRssBudgetKb(procRoot = "/proc") {
  const total = readTotalMemKb(procRoot);
  if (!total) return 2 * 1024 * 1024;
  const quarter = Math.floor(total / 4);
  return Math.max(512 * 1024, Math.min(2 * 1024 * 1024, quarter));
}

function readBody(req, limit) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        if (!tooLarge) {
          tooLarge = true;
          chunks.length = 0;
        }
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) reject(new DebugBrokerError("请求体过大"));
      else resolveBody(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (error) => reject(error));
    req.on("aborted", () => reject(new DebugBrokerError("请求已中断")));
  });
}

export async function startDebugBroker({
  appDir,
  nativeDir,
  engineDir,
  nodeBin,
  pythonBridge,
  env = process.env,
  log = () => {},
  procRoot = "/proc",
  token: providedToken,
  httpTimeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  reapIntervalMs = DEFAULT_REAP_INTERVAL_MS,
  rssWatchIntervalMs = DEFAULT_RSS_INTERVAL_MS,
  exitHook = true,
  maxActiveSessions = DEFAULT_MAX_ACTIVE_DEBUG_SESSIONS,
  maxDebugRssKb = defaultDebugRssBudgetKb(procRoot),
  sessionRssLimitKb,
  pdbRssLimitKb,
  jdbRssLimitKb,
  guardRulesPath,
  serverOptions = {},
} = {}) {
  // 单会话进程组 RSS（VmRSS）上限：外置 PDB 按目标/driver 的 pgid 汇总整个进程组内非僵尸进程的 VmRSS（不只算组长一个进程），默认对齐内置调试 worker 的 1 GiB（1048576 KiB）；JDB 汇总 helper 进程组 VmRSS + 目标 JVM 所在独立进程组（detached，pgid=target.pid）VmRSS，默认 2 GiB。
  // 显式传 sessionRssLimitKb 时两类统一按该值（测试用小预算场景）；pdbRssLimitKb / jdbRssLimitKb 可分别覆盖。
  const resolvedPdbRssLimitKb = Number.isSafeInteger(pdbRssLimitKb) && pdbRssLimitKb >= 0
    ? pdbRssLimitKb
    : Number.isSafeInteger(sessionRssLimitKb) && sessionRssLimitKb >= 0 ? sessionRssLimitKb : 1_048_576;
  const resolvedJdbRssLimitKb = Number.isSafeInteger(jdbRssLimitKb) && jdbRssLimitKb >= 0
    ? jdbRssLimitKb
    : Number.isSafeInteger(sessionRssLimitKb) && sessionRssLimitKb >= 0 ? sessionRssLimitKb : 2 * 1024 * 1024;
  const brokerEnv = env && typeof env === "object" ? { ...env } : {};
  const engineRoot = engineDir || brokerEnv.ZCODE_ENGINE_DIR || "";
  const nodeLauncher = nodeBin || brokerEnv.ZCODE_NODE_BIN || "";
  if (!engineRoot || !nodeLauncher) throw new DebugBrokerError("调试 broker 缺少引擎目录或 Node 启动器");
  const expectedScripts = {
    pdb: canonicalPath(join(engineRoot, "pdb", "agent-server.mjs")),
    jdb: canonicalPath(join(engineRoot, "jdb", "agent-server.mjs")),
  };
  if (!existsSync(expectedScripts.pdb) || !existsSync(expectedScripts.jdb)) {
    throw new DebugBrokerError("调试 broker 找不到 pdb/jdb 的 agent-server.mjs");
  }
  const expectedExe = canonicalPath(nodeLauncher);
  const appDirInput = appDir || brokerEnv.ZCODE_P26_APP_DIR || "";
  const nativeDirInput = nativeDir || brokerEnv.ZCODE_NATIVE_DIR || "";
  try {
    resolveAppDir({ appDir: appDirInput, env: brokerEnv });
  } catch (error) {
    throw new DebugBrokerError(`调试 broker 的 App 目录不可用：${errorText(error)}`);
  }
  const token = typeof providedToken === "string" && providedToken.length > 0
    ? providedToken
    : randomBytes(32).toString("hex");
  const sessionLimit = Number.isSafeInteger(maxActiveSessions) && maxActiveSessions > 0 ? maxActiveSessions : DEFAULT_MAX_ACTIVE_DEBUG_SESSIONS;

  let activeSlots = 0;
  function acquireSessionSlot() {
    if (closed) throw new DebugBrokerError("调试 broker 正在关闭");
    if (activeSlots >= sessionLimit) {
      throw new DebugBrokerError(`同时进行的调试会话已达到引擎上限（${sessionLimit} 个）；请先 stop 不再使用的调试会话`);
    }
    activeSlots += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeSlots = Math.max(0, activeSlots - 1);
    };
  }

  const sessions = new Map();
  const closing = new Set();
  const activeReap = { promise: null };
  const activeMemory = { promise: null };
  let closed = false;
  let closePromise = null;
  let reapTimer = null;
  let rssTimer = null;

  async function closeState(state, reason = "") {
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
          if (typeof server.close === "function") await server.close(reason);
          else if (typeof server.closeSync === "function") server.closeSync(reason);
        } catch (error) {
          log(`debug broker: close session ${state.key} failed: ${errorText(error)}`);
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

  function makeServer(state) {
    const common = {
      workspace: state.workspace,
      appDir: appDirInput,
      nativeDir: nativeDirInput,
      engineDir: engineRoot,
      env: brokerEnv,
      log: (message) => log(`${state.kind}[${state.pid}]: ${message}`),
      acquireSessionSlot,
      ...(plainObject(serverOptions) ? serverOptions : {}),
    };
    if (state.kind === "pdb") {
      return createPdbServer({
        ...common,
        pythonBridge: pythonBridge || serverOptions.pythonBridge || null,
        availability: common.availability || (() => pdbAvailability({ appDir: appDirInput, workspace: state.workspace, env: brokerEnv })),
        adapters: common.adapters || createPdbAdapters({
          appDir: appDirInput,
          nativeDir: nativeDirInput,
          pythonBridge: pythonBridge || serverOptions.pythonBridge || null,
          env: brokerEnv,
        }),
      });
    }
    return createJdbServer({
      ...common,
      availability: common.availability || (() => jdbAvailability({ appDir: appDirInput, workspace: state.workspace, env: brokerEnv })),
      dependencyRoots: common.dependencyRoots || ((runtime) => jdbDependencyRoots({ appDir: appDirInput, workspace: state.workspace, runtime })),
      adapters: common.adapters || createJdbAdapters({
        appDir: appDirInput,
        nativeDir: nativeDirInput,
        engineDir: engineRoot,
        env: brokerEnv,
        guardRulesPath: guardRulesPath || brokerEnv.ZCODE_GUARD_RULES || join(appDirInput, "files", "run", "guard-rules.json"),
      }),
    });
  }

  function ensureSession(identity) {
    const existing = sessions.get(identity.key);
    if (existing) {
      if (existing.closed) sessions.delete(identity.key);
      else {
        if (existing.workspace !== identity.workspace) {
          throw new DebugBrokerError("代理进程的工作区发生了变化");
        }
        return existing;
      }
    }
    const state = {
      key: identity.key,
      kind: identity.kind,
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
        if (closed || state.closed) throw new DebugBrokerError("调试 broker 已关闭");
        return makeServer(state);
      })
      .then((server) => {
        state.server = server;
        if (state.closed || closed) {
          if (typeof server.closeSync === "function") server.closeSync();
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
      log(`debug broker: reap failed: ${errorText(error)}`);
    } finally {
      activeReap.promise = null;
    }
  }

  function checkMemoryBudget() {
    if (closed) return;
    if (activeMemory.promise) return activeMemory.promise;
    activeMemory.promise = (async () => {
      const usage = [];
      for (const state of sessions.values()) {
        if (state.closed || !state.server || typeof state.server.rssKb !== "function") continue;
        let rss = null;
        try {
          rss = state.server.rssKb(procRoot);
        } catch {
          rss = null;
        }
        // 读不到（null）不当作超限：宁可漏拦也不能误杀（与原生预算「读不到不拦」一致）。
        if (Number.isSafeInteger(rss) && rss >= 0) {
          const limitKb = state.kind === "pdb" ? resolvedPdbRssLimitKb : resolvedJdbRssLimitKb;
          usage.push({ state, rss, limitKb });
        }
      }
      const overOne = usage.filter((item) => item.limitKb > 0 && item.rss > item.limitKb);
      for (const item of overOne) {
        await closeState(item.state, `调试进程组内存约 ${Math.round(item.rss / 1024)} MiB，超过单会话调试预算上限 ${Math.round(item.limitKb / 1024)} MiB，会话已结束`);
      }
      const closedKeys = new Set(overOne.map((item) => item.state.key));
      let rest = usage.filter((item) => !closedKeys.has(item.state.key));
      if (!(maxDebugRssKb > 0)) return;
      let total = rest.reduce((sum, item) => sum + item.rss, 0);
      if (total <= maxDebugRssKb) return;
      // 全局超进程 RSS 汇总预算：按各会话进程 RSS 占用从大到小结束会话，直到已统计 RSS 之和回到预算内（下次看门狗再按真实值复核；返回 null 的会话不在此汇总内，各自走自身看门狗）。
      rest = [...rest].sort((a, b) => b.rss - a.rss);
      for (const item of rest) {
        if (total <= maxDebugRssKb) break;
        await closeState(item.state, `引擎调试会话内存总占用超过预算上限 ${Math.round(maxDebugRssKb / 1024)} MiB，本会话已结束以释放内存；其它调试会话不受影响`);
        total -= item.rss;
      }
    })();
    activeMemory.promise.catch(() => {}).finally(() => {
      activeMemory.promise = null;
    });
    return activeMemory.promise;
  }

  function respondJson(res, status, body) {
    try {
      if (res.writableEnded) return;
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    } catch {
      // 连接已断开
    }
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
      const text = await readBody(req, maxBodyBytes);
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
      const keys = Object.keys(body);
      if (keys.some((key) => !["args", "kind", "name", "pid", "startTime"].includes(key))) {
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
      if (closed) {
        respondJson(res, 503, { error: "broker closed" });
        return;
      }
      const identity = verifyDebugProxyIdentity({
        procRoot,
        pid: body.pid,
        startTime: body.startTime,
        kind: body.kind,
        appDir: appDirInput,
        env: brokerEnv,
        expectedExe,
        expectedScripts,
      });
      if (!identity.ok) {
        log(`debug broker: rejected call from pid ${body.pid}: ${identity.reason}`);
        respondJson(res, 403, { error: "forbidden", reason: identity.reason });
        return;
      }
      try {
        await closeReusedPid(identity.pid, identity.startTime);
        const state = ensureSession(identity);
        const server = await state.serverPromise;
        if (state.closed || closed) {
          respondJson(res, 503, { error: "session closed" });
          return;
        }
        const outcome = await server.callTool(body.name, args);
        let text = typeof outcome?.text === "string" ? outcome.text : "";
        if (Buffer.byteLength(text, "utf8") > MAX_REPLY_TEXT_BYTES) {
          text = `${Buffer.from(text, "utf8").subarray(0, MAX_REPLY_TEXT_BYTES).toString("utf8")}\n…（返回超过协议上限，已截断）`;
        }
        respondJson(res, 200, { result: { text, isError: Boolean(outcome?.isError) } });
      } catch (error) {
        log(`debug broker: call failed: ${errorText(error)}`);
        respondJson(res, 500, { error: "internal error", reason: errorText(error).slice(0, 200) });
      }
      return;
    }

    if (pathname === "/v1/close") {
      if (Object.keys(body).some((key) => !["kind", "pid", "startTime"].includes(key))) {
        respondJson(res, 400, { error: "bad request", reason: "不认识的请求字段" });
        return;
      }
      const identity = verifyDebugProxyIdentity({
        procRoot,
        pid: body.pid,
        startTime: body.startTime,
        kind: body.kind,
        appDir: appDirInput,
        env: brokerEnv,
        expectedExe,
        expectedScripts,
      });
      if (!identity.ok) {
        log(`debug broker: rejected close from pid ${body.pid}: ${identity.reason}`);
        respondJson(res, 403, { error: "forbidden", reason: identity.reason });
        return;
      }
      const matches = [...sessions.values()].filter((state) =>
        state.kind === identity.kind && state.pid === identity.pid && state.startTime === identity.startTime);
      if (matches.length > 0) await Promise.allSettled(matches.map((state) => closeState(state)));
      respondJson(res, 200, { ok: true });
      return;
    }

    respondJson(res, 404, { error: "not found" });
  }

  const http = createHttpServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      log(`debug broker: request failed: ${errorText(error)}`);
      respondJson(res, 500, { error: "internal error" });
    });
  });
  http.on("clientError", (_error, socket) => {
    try {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    } catch {
      // 忽略
    }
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
    try { http.close(); } catch { /* 忽略 */ }
    throw new DebugBrokerError("调试 broker 没能绑定回环端口");
  }

  if (reapIntervalMs > 0) {
    reapTimer = setInterval(() => {
      if (!closed) reapDeadProxies().catch(() => {});
    }, reapIntervalMs);
    if (typeof reapTimer.unref === "function") reapTimer.unref();
  }
  if (rssWatchIntervalMs > 0) {
    rssTimer = setInterval(() => {
      if (!closed) checkMemoryBudget().catch(() => {});
    }, rssWatchIntervalMs);
    if (typeof rssTimer.unref === "function") rssTimer.unref();
  }

  function closeSync() {
    closed = true;
    if (reapTimer) { clearInterval(reapTimer); reapTimer = null; }
    if (rssTimer) { clearInterval(rssTimer); rssTimer = null; }
    for (const state of sessions.values()) {
      state.closed = true;
      if (state.server) {
        try {
          if (typeof state.server.closeSync === "function") state.server.closeSync("引擎调试 broker 已退出");
          else Promise.resolve(state.server.close()).catch(() => {});
        } catch {
          // 退出路径尽力而为
        }
      } else if (state.serverPromise) {
        state.serverPromise.then((server) => {
          try { server.closeSync?.(); } catch { /* 忽略 */ }
        }).catch(() => {});
      }
    }
    sessions.clear();
    if (typeof http.closeAllConnections === "function") {
      try { http.closeAllConnections(); } catch { /* 忽略 */ }
    }
    try { http.close(); } catch { /* 忽略 */ }
    if (exitHook) process.removeListener("exit", onExit);
  }

  async function close() {
    if (closePromise) return closePromise;
    closed = true;
    if (reapTimer) { clearInterval(reapTimer); reapTimer = null; }
    if (rssTimer) { clearInterval(rssTimer); rssTimer = null; }
    if (exitHook) process.removeListener("exit", onExit);
    closePromise = (async () => {
      const httpClosed = new Promise((resolveClose) => {
        try { http.close(() => resolveClose()); } catch { resolveClose(); }
      });
      if (typeof http.closeIdleConnections === "function") {
        try { http.closeIdleConnections(); } catch { /* 忽略 */ }
      }
      const states = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(states.map((state) => closeState(state)));
      await Promise.allSettled([...closing]);
      if (typeof http.closeAllConnections === "function") {
        try { http.closeAllConnections(); } catch { /* 忽略 */ }
      }
      await httpClosed;
    })();
    return closePromise;
  }

  function onExit() {
    try { closeSync(); } catch { /* 退出路径 */ }
  }
  if (exitHook) process.once("exit", onExit);

  log(`debug broker listening on ${HOST}:${port} (maxActiveSessions=${sessionLimit})`);

  return {
    port,
    url: `http://${HOST}:${port}`,
    token,
    close,
    closeSync,
    reapDeadProxies,
    checkMemoryBudget,
    get activeSessionCount() {
      return activeSlots;
    },
  };
}
