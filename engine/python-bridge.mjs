#!/usr/bin/env node
// 内置 Python 的桥（只转发，不执行代码）。
//
// 角色与凭证严格隔离（五个互不相等的随机令牌）：
//   ui          → uiToken（即返回句柄 token / engine-status.json 里的 pythonBridge.token，只在秘密目录）
//   mcp         → mcpToken（普通 python_run MCP 配置与 ~/.zcode/python-bridge.json；只准发 python_run，禁 pdb_debug）
//   debug-mcp   → debugMcpToken（只在内存交给引擎 broker；只准发 pdb_debug，禁 python_run）
//   python      → pythonWorkerToken（普通 worker；经 ui 通道在 start 消息里下发给 PythonHost）
//   python-debug→ debugWorkerToken（调试 worker；只经 ui 通道下发，并且 hello 必须带桥当前未消费的 requestKey）
//
// 因此：普通 python_run 的 MCP / 用户脚本即使知道 mcpToken 或自己的 worker token，也无法冒充调试 MCP（pdb_debug）、
// 无法冒充调试 worker 抢槽位、也无法请 UI 拉调试 worker。调试 requestKey 被首次成功 hello 消费后即作废。
import { createServer } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { installBuiltinSkills } from "./builtin-skills.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "./zcode-config.mjs";

const HOST = "127.0.0.1";
export const MCP_SERVER_NAME = "zcode_python";
export const PYTHON_TOOLS = ["python_run"];
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 300_000;
const TIMEOUT_MARGIN_MS = 30_000;
export const START_TIMEOUT_MS = 10_000;
export const MCP_SERVER_TIMEOUT_MS = 360_000;
const DEBUG_COMMAND_TIMEOUT_MS = 150_000;
const MAX_SOCKET_LINE_BUFFER = 4 * 1024 * 1024;

function sameToken(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * worker_replaced 时的纯状态迁移（单独导出便于直接做单测反例）：
 * 只有当确实替换了一个已连接的旧 worker（prevWorker 非 null 且 != newWorker）时：
 * - 换入 newWorker；
 * - **必须清空 debugOwner**（slot.owner = null），旧 owner 之后不能再向新 worker 发会话命令；
 * - 返回 { replaced: true, prevOwner, prevWorker } 让桥给旧 owner 发 exited(worker_replaced) 并断旧 worker。
 * 初次接入 worker（没有 prevWorker）不是替换：保留由 start 建立的 owner，返回 replaced: false。
 */
export function applyWorkerReplacement(slot, newWorker) {
  const prevOwner = slot.owner;
  const prevWorker = slot.worker;
  const replaced = Boolean(prevWorker && prevWorker !== newWorker);
  slot.worker = newWorker;
  if (replaced) slot.owner = null;
  return { replaced, prevOwner, prevWorker };
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

function registerMcpServer({ home, nodeBin, engineDir, port, mcpToken, log }) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; the python tool is not registered and the file was left untouched`);
    return;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  servers[MCP_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "python-mcp.mjs")],
    env: { ZCODE_PYTHON_BRIDGE_PORT: String(port), ZCODE_PYTHON_BRIDGE_TOKEN: mcpToken },
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  try {
    writeZcodeConfig(home, config);
    log(`python tool registered (${PYTHON_TOOLS.length} tool; needs approval)`);
  } catch (error) {
    log(`cannot write the ZCode config; the python tool is not registered: ${error.message}`);
  }
}

function writeSkill(home, log) {
  try {
    installBuiltinSkills({ home, names: ["python-run"] });
  } catch (error) {
    log(`cannot write the python skill: ${error.message}`);
  }
}

/**
 * 桥侧对 broker 经 debug-mcp 通道传来的 workspace 做与 broker resolveTrustedWorkspace 一致的落点复核：
 * 必须是 <home>/.zcode/workspace（即 <appDir>/files/home/.zcode/workspace）下面正好一层真实目录，返回 realpath。
 * 模型自己塞的路径、子目录、workspace 根、软链叶或外部路径一律返回 null。
 */
export function resolveBridgeDebugWorkspace(home, raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 4096 || !raw.startsWith("/")) return null;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  try {
    if (lstatSync(raw).isSymbolicLink()) return null;
    const root = realpathSync(join(home, ".zcode", "workspace")).replace(/\/+$/, "");
    const real = realpathSync(raw).replace(/\/+$/, "");
    if (dirname(real) !== root || !statSync(real).isDirectory()) return null;
    const leaf = real.slice(root.length + 1);
    if (!leaf || leaf === "." || leaf === ".." || leaf.includes("/")) return null;
    return real;
  } catch {
    return null;
  }
}

function commandTimeoutMs(tool, args) {
  if (tool === "pdb_debug") return DEBUG_COMMAND_TIMEOUT_MS;
  if (tool !== "python_run") return TIMEOUT_MARGIN_MS + DEFAULT_TIMEOUT_MS;
  const wanted = Number(args && args.timeoutMs);
  const base = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  return base + TIMEOUT_MARGIN_MS;
}

export function startPythonBridge({ home, nodeBin, engineDir, log, startTimeoutMs = START_TIMEOUT_MS }) {
  const uiToken = randomBytes(32).toString("hex");
  const mcpToken = randomBytes(32).toString("hex");
  const pythonWorkerToken = randomBytes(32).toString("hex");
  const debugWorkerToken = randomBytes(32).toString("hex");
  const debugMcpToken = randomBytes(32).toString("hex");
  const tokensByRole = {
    ui: uiToken,
    mcp: mcpToken,
    "debug-mcp": debugMcpToken,
    python: pythonWorkerToken,
    "python-debug": debugWorkerToken,
  };

  let python = null; // 普通 python_run worker socket
  const debugSlot = { owner: null, worker: null, expectedKey: null, activeKey: null };
  const uis = new Set();
  const sockets = new Set();
  let listenPort = 0;
  const pending = new Map(); // id -> { socket, timer, tool, args, sent, worker, requestKey }

  const send = (socket, message) => {
    if (!socket || socket.destroyed) return;
    try {
      socket.write(`${JSON.stringify(message)}\n`);
    } catch {
      // close 事件统一清理
    }
  };

  const isDebugEntry = (entry) => entry.tool === "pdb_debug";

  function armCommandTimeout(id, entry) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.sent = true;
    const timeoutMs = commandTimeoutMs(entry.tool, entry.args);
    entry.timer = setTimeout(() => {
      if (pending.get(id) !== entry) return;
      pending.delete(id);
      if (isDebugEntry(entry) && entry.args?.action === "start") {
        if (debugSlot.owner === entry.socket) debugSlot.owner = null;
        if (debugSlot.expectedKey === entry.requestKey) debugSlot.expectedKey = null;
      }
      send(entry.socket, { kind: "result", id, ok: false, error: { code: "timeout", message: `${entry.tool} 超过 ${Math.round(timeoutMs / 1000)} 秒没有结果`, sideEffect: "uncertain" } });
      if (isDebugEntry(entry) && entry.args?.action === "start") retireDebugWorker();
    }, timeoutMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();
  }

  function holdUntilPythonStarts(message, socket, debug) {
    if (debug) {
      // 只有 action=start 能请 UI 拉起调试 worker（且必须带 broker 验证的 workspace）。
      // 非 start 命令只在「本 owner 已有一波 start 正等 worker hello」时挂到该波 requestKey 上，绝不自己开波、绝不复用旧 worker。
      const waveKey = debugSlot.expectedKey;
      const hasStartWave = waveKey !== null && [...pending.values()].some((item) => (
        !item.sent && isDebugEntry(item) && item.args?.action === "start" && item.requestKey === waveKey && item.socket === socket
      ));
      if (!hasStartWave) {
        send(socket, { kind: "result", id: message.id, ok: false, error: { code: "python_unreachable", message: "内置 Python 调试 worker 尚未连接（或本会话不属于当前启动波）" } });
        return;
      }
      const entry = { socket, timer: null, tool: message.tool, args: message.args ?? {}, sent: false, worker: null, requestKey: waveKey };
      pending.set(message.id, entry);
      entry.timer = setTimeout(() => {
        if (pending.get(message.id) !== entry) return;
        pending.delete(message.id);
        send(socket, { kind: "result", id: message.id, ok: false, error: { code: "python_unreachable", message: `Python 没能及时接收调试命令（等了 ${Math.round(startTimeoutMs / 1000)} 秒）` } });
      }, startTimeoutMs);
      if (typeof entry.timer.unref === "function") entry.timer.unref();
      return;
    }
    if (uis.size === 0) {
      if (debug && debugSlot.owner === socket) {
        debugSlot.owner = null;
        debugSlot.expectedKey = null;
      }
      send(socket, {
        kind: "result",
        id: message.id,
        ok: false,
        error: {
          code: "python_unreachable",
          message: debug ? "内置 Python 调试进程没有在运行（App 要开着）" : "Python 进程没有在运行（App 要开着）",
        },
      });
      return;
    }
    const existingWave = [...pending.values()].find((entry) => !entry.sent && isDebugEntry(entry) === debug);
    const alreadyWaiting = Boolean(existingWave);
    const requestKey = debug
      ? (existingWave?.requestKey || randomBytes(24).toString("hex"))
      : null;
    if (debug) {
      // 每一波未完成的调试启动绑定一个期望 requestKey（worker hello 必须带它）。
      debugSlot.expectedKey = requestKey;
    }
    const entry = { socket, timer: null, tool: message.tool, args: message.args ?? {}, sent: false, worker: null, requestKey };
    pending.set(message.id, entry);
    entry.timer = setTimeout(() => {
      if (pending.get(message.id) !== entry) return;
      pending.delete(message.id);
      if (debug && debugSlot.owner === socket) debugSlot.owner = null;
      if (debug && debugSlot.expectedKey === entry.requestKey) debugSlot.expectedKey = null;
      send(socket, { kind: "result", id: message.id, ok: false, error: { code: "python_unreachable", message: `Python 没能启动（等了 ${Math.round(startTimeoutMs / 1000)} 秒没连上）。把 App 关掉重新打开一次；还不行就重启引擎。` } });
    }, startTimeoutMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();
    if (!alreadyWaiting) {
      for (const ui of uis) {
        // start 消息只发在已认证 ui 通道：携带对应 worker 自己的 token（绝不带 uiToken），调试另带 requestKey。
        if (debug) {
          send(ui, { kind: "start", role: "python-debug", requestKey, workerToken: debugWorkerToken, workerPort: listenPort });
        } else {
          send(ui, { kind: "start", role: "python", workerToken: pythonWorkerToken, workerPort: listenPort });
        }
      }
    }
  }

  function flushHeldForWorker(workerSocket, debug) {
    for (const [id, entry] of [...pending.entries()]) {
      if (entry.sent || isDebugEntry(entry) !== debug) continue;
      if (debug && debugSlot.owner !== entry.socket) {
        clearTimeout(entry.timer);
        pending.delete(id);
        send(entry.socket, { kind: "result", id, ok: false, error: { code: "debug_not_owner", message: "内置调试会话所有权已变更" } });
        continue;
      }
      // 双向工具范围兜底：普通 worker 永远只收 python_run，调试 worker 永远只收 pdb_debug。
      if (debug && entry.tool !== "pdb_debug") continue;
      if (!debug && entry.tool !== "python_run") continue;
      entry.worker = workerSocket;
      armCommandTimeout(id, entry);
      send(workerSocket, { kind: "cmd", id, tool: entry.tool, args: entry.args });
    }
  }

  function failPendingForWorker(workerSocket, reason, code = "python_unreachable") {
    if (!workerSocket) return;
    for (const [id, entry] of [...pending.entries()]) {
      if (entry.worker !== workerSocket) continue;
      clearTimeout(entry.timer);
      pending.delete(id);
      send(entry.socket, { kind: "result", id, ok: false, error: { code, message: reason } });
    }
  }

  function replyFromWorker(entry, message) {
    if (entry.timer) clearTimeout(entry.timer);
    pending.delete(message.id);
    send(entry.socket, {
      kind: "result",
      id: message.id,
      ok: message.ok === true,
      ...(message.ok === true
        ? { result: message.result ?? {} }
        : { error: message.error ?? { code: "execution_error", message: "unknown error" } }),
    });
  }

  function retireDebugWorker() {
    const worker = debugSlot.worker;
    debugSlot.worker = null;
    debugSlot.expectedKey = null;
    debugSlot.activeKey = null;
    if (worker) {
      failPendingForWorker(worker, "内置 Python 调试会话已结束", "debug_session_closed");
      worker.destroy();
    }
  }

  function rejectCmd(socket, id, code, message) {
    send(socket, { kind: "result", id, ok: false, error: { code, message } });
  }

  function failUnsentEntriesForOwner(ownerSocket, code, reason) {
    for (const [id, entry] of [...pending.entries()]) {
      if (entry.socket !== ownerSocket || entry.sent) continue;
      clearTimeout(entry.timer);
      pending.delete(id);
      send(ownerSocket, { kind: "result", id, ok: false, error: { code, message: reason } });
    }
  }

  /**
   * 每一次调试 start 都开一个全新的 requestKey 波：同 owner 还没发出去的旧命令作废，已连上的旧调试 worker 一律回收，
   * 绝不把新会话的 start 发给已运行过（或曾为上一波启动过）的 worker。只有 broker 的 debug-mcp 角色能走到这里。
   */
  function startFreshDebugSession(message, socket, workspace) {
    failUnsentEntriesForOwner(socket, "debug_start_superseded", "已被新的调试 start 取代，本次旧 start 作废");
    retireDebugWorker();
    debugSlot.owner = socket;
    const requestKey = randomBytes(24).toString("hex");
    debugSlot.expectedKey = requestKey;
    const cleanArgs = { ...(message.args && typeof message.args === "object" && !Array.isArray(message.args) ? message.args : {}), action: "start", workspace };
    const entry = { socket, timer: null, tool: message.tool, args: cleanArgs, sent: false, worker: null, requestKey };
    pending.set(message.id, entry);
    entry.timer = setTimeout(() => {
      if (pending.get(message.id) !== entry) return;
      pending.delete(message.id);
      if (debugSlot.owner === socket) debugSlot.owner = null;
      if (debugSlot.expectedKey === entry.requestKey) debugSlot.expectedKey = null;
      send(socket, { kind: "result", id: message.id, ok: false, error: { code: "python_unreachable", message: `Python 没能启动（等了 ${Math.round(startTimeoutMs / 1000)} 秒没连上）。把 App 关掉重新打开一次；还不行就重启引擎。` } });
    }, startTimeoutMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();
    for (const ui of uis) {
      // start 消息只发在已认证 ui 通道：携带调试 worker 专属 token、一次性 requestKey 和 broker 验证过的 workspace。
      send(ui, { kind: "start", role: "python-debug", requestKey, workspace, workerToken: debugWorkerToken, workerPort: listenPort });
    }
  }

  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.setNoDelay(true);
    sockets.add(socket);
    let buffer = "";
    let role = null;
    socket.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line === "") continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (!message || typeof message !== "object") continue;
        if (role === null) {
          if (message.kind !== "hello" || typeof message.role !== "string" || !Object.hasOwn(tokensByRole, message.role)
            || !sameToken(message.token, tokensByRole[message.role])) {
            log(`python bridge: rejected a connection (${message.kind}/${message.role})`);
            socket.destroy();
            return;
          }
          if (message.role === "python-debug") {
            // 调试 worker 必须带当前桥期望且未消费的 requestKey；先验 key 再碰任何槽位。
            const key = typeof message.requestKey === "string" ? message.requestKey : "";
            if (key.length < 16 || key.length > 128 || debugSlot.expectedKey === null || key !== debugSlot.expectedKey) {
              log("python bridge: rejected python-debug worker (requestKey mismatch or already consumed)");
              socket.destroy();
              return;
            }
            debugSlot.expectedKey = null; // 一次性消费：同 key 的第二个进程无法冒充或触发替换。
            debugSlot.activeKey = key;
            role = "python-debug";
            // 旧 socket 已 destroy（close 事件尚未派发）不算替换活会话：先摘掉死引用，避免误清新一波 start 刚建立的 owner。
            if (debugSlot.worker && debugSlot.worker.destroyed) debugSlot.worker = null;
            const { replaced, prevOwner, prevWorker } = applyWorkerReplacement(debugSlot, socket);
            if (replaced) {
              if (prevOwner) send(prevOwner, { kind: "event", event: "exited", reason: "worker_replaced" });
              if (prevWorker && prevWorker !== socket) {
                failPendingForWorker(prevWorker, "内置 Python 调试 worker 已替换");
                prevWorker.destroy();
              }
            }
          } else {
            role = message.role;
            if (role === "python") {
              if (python && python !== socket) python.destroy();
              python = socket;
            } else if (role === "ui") {
              uis.add(socket);
            }
          }
          send(socket, { kind: "welcome" });
          if (role === "python") flushHeldForWorker(socket, false);
          else if (role === "python-debug") flushHeldForWorker(socket, true);
          continue;
        }
        if ((role === "mcp" || role === "debug-mcp") && message.kind === "cmd" && typeof message.id === "string") {
          if (pending.has(message.id)) continue;
          // 角色级工具范围硬隔离：普通 MCP 永远不许发 pdb_debug，调试 MCP 永远不许发 python_run。
          if (role === "mcp" && message.tool !== "python_run") {
            rejectCmd(socket, message.id, "tool_not_allowed", "普通 python_run MCP 角色不允许调用 pdb_debug 或其它工具");
            continue;
          }
          if (role === "debug-mcp" && message.tool !== "pdb_debug") {
            rejectCmd(socket, message.id, "tool_not_allowed", "调试 MCP 角色不允许调用 python_run 或其它工具");
            continue;
          }
          const debug = role === "debug-mcp";
          const args = message.args && typeof message.args === "object" && !Array.isArray(message.args) ? message.args : {};
          if (debug) {
            const action = args.action;
            if (typeof action !== "string" || action.length === 0) {
              rejectCmd(socket, message.id, "invalid_action", "pdb_debug 需要字符串 action");
              continue;
            }
            // 桥不支持原地 restart：restart 必须由 PDB server 关闭旧会话后起新会话。
            if (action === "restart") {
              rejectCmd(socket, message.id, "unsupported_action", "桥不支持原地 restart；请由调试服务端回收后重新 start");
              continue;
            }
            if (action === "start") {
              if (debugSlot.owner && debugSlot.owner !== socket && !debugSlot.owner.destroyed) {
                rejectCmd(socket, message.id, "debug_busy", "内置 Python 已有另一个调试会话");
                continue;
              }
              if (debugSlot.owner && debugSlot.owner.destroyed) debugSlot.owner = null;
              const trustedWorkspace = resolveBridgeDebugWorkspace(home, args.workspace);
              if (!trustedWorkspace) {
                rejectCmd(socket, message.id, "invalid_workspace", "内置调试 start 缺少 broker 已验证的当前工作区（必须是工作区根下一层真实目录）");
                continue;
              }
              if (uis.size === 0) {
                rejectCmd(socket, message.id, "python_unreachable", "内置 Python 调试进程没有在运行（App 要开着）");
                continue;
              }
              startFreshDebugSession(message, socket, trustedWorkspace);
              continue;
            } else if (debugSlot.owner !== socket) {
              rejectCmd(socket, message.id, "debug_not_owner", "这个内置调试会话不属于当前调试 MCP 或已结束");
              continue;
            } else if (action === "stop" && (!debugSlot.worker || debugSlot.worker.destroyed)) {
              // start 在途、worker 还没连上时就收到 stop：取消所有未发出的在途命令，立即作废 expectedKey，绝不稍后拉起旧会话。
              failUnsentEntriesForOwner(socket, "debug_session_closed", "内置调试会话已在 worker 接入前停止");
              retireDebugWorker();
              debugSlot.owner = null;
              send(socket, { kind: "result", id: message.id, ok: true, result: { state: "exited", stopped: true, alreadyStopped: true } });
              continue;
            }
          }
          const target = debug ? debugSlot.worker : python;
          if (!target || target.destroyed) {
            holdUntilPythonStarts(message, socket, debug);
            continue;
          }
          const entry = { socket, timer: null, tool: message.tool, args, sent: false, worker: target, requestKey: debugSlot.activeKey };
          pending.set(message.id, entry);
          armCommandTimeout(message.id, entry);
          send(target, { kind: "cmd", id: message.id, tool: message.tool, args: entry.args });
          continue;
        }
        if ((role === "python" || role === "python-debug") && message.kind === "result" && typeof message.id === "string") {
          const entry = pending.get(message.id);
          // 只接受实际接收该命令的那个 worker socket 的回包（worker 角色与命令类型也严格匹配）。
          if (!entry || entry.worker !== socket) continue;
          if (role === "python" && entry.tool !== "python_run") continue;
          if (role === "python-debug" && entry.tool !== "pdb_debug") continue;
          const action = entry.args?.action;
          replyFromWorker(entry, message);
          if (role === "python-debug" && debugSlot.owner === entry.socket) {
            if (action === "start" && message.ok !== true) {
              debugSlot.owner = null;
              if (debugSlot.expectedKey === entry.requestKey) debugSlot.expectedKey = null;
              // start 失败的 worker 环境/预加载状态已不可信，直接回收；后续 start 必须走新 requestKey 新 worker。
              if (debugSlot.worker === socket) retireDebugWorker();
            } else if (action === "stop") {
              debugSlot.owner = null;
              if (debugSlot.worker === socket) retireDebugWorker();
            }
          }
          continue;
        }
        if (role === "python-debug" && message.kind === "event" && typeof message.event === "string") {
          if (!debugSlot.owner || debugSlot.owner.destroyed) continue;
          if (message.event === "memoryLimit" || message.event === "idleTimeout") {
            const reason = message.event === "memoryLimit" ? "memory_limit" : "idle_timeout";
            send(debugSlot.owner, { kind: "event", event: "exited", reason, ...(message.rssKb !== undefined ? { rssKb: message.rssKb } : {}) });
            debugSlot.owner = null;
            retireDebugWorker();
          } else {
            send(debugSlot.owner, message);
          }
        }
      }
      if (!socket.destroyed && buffer.length > MAX_SOCKET_LINE_BUFFER) {
        log("python bridge: socket line buffer exceeded limit; closing that connection");
        socket.destroy();
      }
    });
    socket.on("close", () => {
      sockets.delete(socket);
      if (role === "python") {
        if (python === socket) python = null;
        failPendingForWorker(socket, "Python 进程断开了（可能被杀掉或者 App 关了）");
      } else if (role === "python-debug") {
        const isCurrentWorker = debugSlot.worker === socket;
        if (isCurrentWorker) {
          debugSlot.worker = null;
          debugSlot.expectedKey = null;
          debugSlot.activeKey = null;
        }
        failPendingForWorker(socket, "内置 Python 调试 worker 断开了");
        // 只有当前调试 worker 的 close 才清当前 owner；旧 worker 晚到 close 不动新 owner。
        if (isCurrentWorker && debugSlot.owner) {
          const owner = debugSlot.owner;
          debugSlot.owner = null;
          send(owner, { kind: "event", event: "exited", reason: "worker_closed" });
        }
      } else if (role === "ui") {
        uis.delete(socket);
      } else if (role === "debug-mcp") {
        if (debugSlot.owner === socket) {
          debugSlot.owner = null;
          retireDebugWorker();
        }
        for (const [id, entry] of [...pending.entries()]) {
          if (entry.socket !== socket) continue;
          clearTimeout(entry.timer);
          pending.delete(id);
        }
      } else if (role === "mcp") {
        // 普通 python_run MCP 离开绝不影响调试会话/worker。
        for (const [id, entry] of [...pending.entries()]) {
          if (entry.socket !== socket) continue;
          clearTimeout(entry.timer);
          pending.delete(id);
        }
      }
    });
    socket.on("error", () => {});
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const { port } = server.address();
      listenPort = port;
      log(`python bridge listening on ${HOST}:${port}`);
      try {
        // 这份文件给排障脚本 python-bridge-call.mjs 用：只放普通 python_run 的 mcpToken，绝不放调试令牌。
        writeJson(join(home, ".zcode", "python-bridge.json"), { port, token: mcpToken });
      } catch (error) {
        log(`cannot write ~/.zcode/python-bridge.json: ${error.message}`);
      }
      registerMcpServer({ home, nodeBin, engineDir, port, mcpToken, log });
      writeSkill(home, log);
      resolve({
        port,
        // token 保持指向 uiToken：engine-status.json 的 pythonBridge.token 给 UI 桥客户端连 role=ui 用（秘密目录）。
        token: uiToken,
        uiToken,
        mcpToken,
        pythonWorkerToken,
        debugWorkerToken,
        debugMcpToken,
        close: () => {
          for (const entry of pending.values()) clearTimeout(entry.timer);
          pending.clear();
          debugSlot.owner = null;
          debugSlot.worker = null;
          debugSlot.expectedKey = null;
          python = null;
          for (const socket of [...sockets]) {
            try { socket.destroy(); } catch { /* 忽略 */ }
          }
          sockets.clear();
          uis.clear();
          server.close();
          if (typeof server.closeAllConnections === "function") {
            try { server.closeAllConnections(); } catch { /* 忽略 */ }
          }
        },
      });
    });
  });
}
