#!/usr/bin/env node
// 内置 Python 的桥（和 browser-bridge.mjs 同一套思路，专门给 Python 用）。
//
//   python-mcp.mjs（stdio 的 MCP 服务器，一个工具 python_run）
//        → 本模块监听的回环 socket（只转发）
//        → App 的界面进程里绑着的 :python 服务（PythonHost 连上来，role = "python"）
//
// 为什么 Python 要有单独的桥：Python 跑在独立的 :python 进程里（卡死能杀、崩溃不连累界面），它和引擎之间需要一条
// 通道；浏览器那条桥只认 UI 和 MCP 两种角色，混在一起会让协议变复杂。
//
// 消息一行一个 JSON：
//   python 进程连上： {"kind":"hello","role":"python","token":"…"} → {"kind":"welcome"}
//   MCP 连上：       {"kind":"hello","role":"mcp","token":"…"}    → {"kind":"welcome"}
//   界面连上：       {"kind":"hello","role":"ui","token":"…"}     → {"kind":"welcome"}
//   MCP → python：   {"kind":"cmd","id":"…","tool":"python_run","args":{…}}
//   python → MCP：   {"kind":"result","id":"…","ok":true,"result":{…}}
//   桥 → 界面：      {"kind":"start"}   请界面把 :python 服务拉起来
//
// Python 不在了怎么办（用户 2026-12-11 定：平时不管，用到时才拉）：:python 进程被系统清内存清掉之后不自己保活。
// 模型要用 Python、而 Python 没连着的时候，桥经界面连接发一个 start，这条（以及跟着来的几条）命令先记着，
// 最多等 START_TIMEOUT_MS；Python 连上来就把它们发过去。等不到才回 python_unreachable。
// 界面也没连着（App 的界面进程不在）就只能照旧说「Python 进程没有在运行」。
//
// 超时：MCP 那边有自己的超时（比这里长一点）；这里到点先给 MCP 回一个超时结果。
import { createServer } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { installBuiltinSkills } from "./builtin-skills.mjs";
import { readZcodeConfig, writeZcodeConfig, zcodeConfigPath } from "./zcode-config.mjs";

const HOST = "127.0.0.1";
export const MCP_SERVER_NAME = "zcode_python";
export const PYTHON_TOOLS = ["python_run"];
/** python_run 默认等多久：模型可以传 timeoutMs（上限 300 秒），这里在它的基础上再多留 30 秒。 */
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 300_000;
const TIMEOUT_MARGIN_MS = 30_000;
/** 请界面拉起 Python 之后最多等它多久（进程起来、连上桥，一般一两秒）。 */
export const START_TIMEOUT_MS = 10_000;
/** ZCode 调 MCP 工具默认 30 秒就放弃：要盖过最长的那个（300 秒 + 余量）。 */
export const MCP_SERVER_TIMEOUT_MS = 360_000;

function sameToken(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

// 桥自己的状态文件（不是 ZCode 的配置）：调试用的脚本从 HOME 下读端口和令牌。
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

/**
 * 把 Python 的 MCP 服务器登记进 ZCode 的配置。python_run 不进 allowedTools：它执行的是任意代码，
 * 交给 ZCode 自己的审批（用户点一次「始终允许」之后就不弹了）。
 */
function registerMcpServer({ home, nodeBin, engineDir, port, token, log }) {
  const { config, state, reason } = readZcodeConfig(home);
  if (state === "broken") {
    // 读不懂就当成空配置写回去，会把用户别的 MCP、免确认清单、登录令牌一起冲掉；原文件一个字节都不动。
    log(`cannot read the ZCode config (${zcodeConfigPath(home)}): ${reason}; the python tool is not registered and the file was left untouched`);
    return;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  servers[MCP_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "python-mcp.mjs")],
    env: { ZCODE_PYTHON_BRIDGE_PORT: String(port), ZCODE_PYTHON_BRIDGE_TOKEN: token },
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

/** 技能说明是 engine/skills/python-run/SKILL.md，装进用户的技能目录（做法见 builtin-skills.mjs）。 */
function writeSkill(home, log) {
  try {
    installBuiltinSkills({ home, names: ["python-run"] });
  } catch (error) {
    log(`cannot write the python skill: ${error.message}`);
  }
}

/** 一次命令等多久：看模型给的 timeoutMs（上限 300 秒），再留一点余量。 */
function commandTimeoutMs(tool, args) {
  if (tool !== "python_run") return TIMEOUT_MARGIN_MS + DEFAULT_TIMEOUT_MS;
  const wanted = Number(args && args.timeoutMs);
  const base = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  return base + TIMEOUT_MARGIN_MS;
}

/**
 * 起桥。返回 `{ port, token, close }`：连接信息写进状态文件给界面进程，close 只给验证脚本用。
 */
export function startPythonBridge({ home, nodeBin, engineDir, log, startTimeoutMs = START_TIMEOUT_MS }) {
  const token = randomBytes(32).toString("hex");
  /** python 进程的连接；同一时刻只留一个。 */
  let python = null;
  /** 界面进程的连接（通常一个；AppModel 起来时连上）。发 start 用。 */
  const uis = new Set();
  /** 在途的命令：id → { socket, timer, tool, args, sent }。sent 为 false 的是在等 Python 连上来。 */
  const pending = new Map();

  const send = (socket, message) => {
    if (socket.destroyed) return;
    socket.write(`${JSON.stringify(message)}\n`);
  };

  /** 一次命令的时限从「发给 Python」那一刻起算。 */
  function armCommandTimeout(id, entry, tool, args) {
    entry.sent = true;
    const timeoutMs = commandTimeoutMs(tool, args);
    entry.timer = setTimeout(() => {
      pending.delete(id);
      send(entry.socket, { kind: "result", id, ok: false, error: { code: "timeout", message: `${tool} 超过 ${Math.round(timeoutMs / 1000)} 秒没有结果`, sideEffect: "uncertain" } });
    }, timeoutMs);
  }

  /** Python 没连着：能请界面拉就等着；界面也不在就只能说没在运行。 */
  function holdUntilPythonStarts(message, socket) {
    if (uis.size === 0) {
      send(socket, { kind: "result", id: message.id, ok: false, error: { code: "python_unreachable", message: "Python 进程没有在运行（App 要开着）" } });
      return;
    }
    const alreadyWaiting = [...pending.values()].some((entry) => !entry.sent);
    const entry = { socket, timer: null, tool: message.tool, args: message.args ?? {}, sent: false };
    pending.set(message.id, entry);
    entry.timer = setTimeout(() => {
      pending.delete(message.id);
      send(socket, { kind: "result", id: message.id, ok: false, error: { code: "python_unreachable", message: `Python 没能启动（等了 ${Math.round(startTimeoutMs / 1000)} 秒没连上）。把 App 关掉重新打开一次；还不行就重启引擎。` } });
    }, startTimeoutMs);
    // 一串命令只用请一次：前一条还在等就不再催界面。
    if (!alreadyWaiting) for (const ui of uis) send(ui, { kind: "start" });
  }

  function reply(socket, id, message) {
    const entry = pending.get(id);
    if (entry) clearTimeout(entry.timer);
    pending.delete(id);
    send(socket, { kind: "result", id, ...message });
  }

  function failAll(reason) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      send(entry.socket, { kind: "result", id, ok: false, error: { code: "python_unreachable", message: reason } });
    }
  }

  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.setNoDelay(true);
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
        if (role === null) {
          if (message.kind !== "hello" || !sameToken(message.token, token) || !["python", "mcp", "ui"].includes(message.role)) {
            log(`python bridge: rejected a connection (${message.kind}/${message.role})`);
            socket.destroy();
            return;
          }
          role = message.role;
          if (role === "python") {
            if (python && python !== socket) python.destroy();
            python = socket;
          } else if (role === "ui") {
            uis.add(socket);
          }
          send(socket, { kind: "welcome" });
          // 先欢迎、再发命令：一直在等 Python 的那些命令现在发过去。
          if (role === "python") {
            for (const [id, entry] of pending) {
              if (entry.sent) continue;
              clearTimeout(entry.timer);
              armCommandTimeout(id, entry, entry.tool, entry.args);
              send(socket, { kind: "cmd", id, tool: entry.tool, args: entry.args });
            }
          }
          // 这里和下面都用 continue、不用 return：一段数据里可能有好几条消息，return 会把剩下的留到下一次
          // 有数据进来才处理（两条命令一起发，第二条就一直没回）。
          continue;
        }
        if (role === "mcp" && message.kind === "cmd" && typeof message.id === "string") {
          if (pending.has(message.id)) continue;
          if (!python || python.destroyed) {
            holdUntilPythonStarts(message, socket);
            continue;
          }
          const entry = { socket, timer: null, tool: message.tool, args: message.args ?? {}, sent: false };
          pending.set(message.id, entry);
          armCommandTimeout(message.id, entry, message.tool, entry.args);
          send(python, { kind: "cmd", id: message.id, tool: message.tool, args: entry.args });
          continue;
        }
        if (role === "python" && message.kind === "result" && typeof message.id === "string") {
          const entry = pending.get(message.id);
          if (!entry) continue;
          reply(entry.socket, message.id, {
            ok: message.ok === true,
            ...(message.ok === true ? { result: message.result ?? {} } : { error: message.error ?? { code: "execution_error", message: "unknown error" } }),
          });
        }
      }
    });
    socket.on("close", () => {
      if (role === "python") {
        if (python === socket) python = null;
        failAll("Python 进程断开了（可能被杀掉或者 App 关了）");
      } else if (role === "ui") {
        uis.delete(socket);
      } else if (role === "mcp") {
        for (const [id, entry] of pending) {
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
      log(`python bridge listening on ${HOST}:${port}`);
      // 再写一份到 HOME 下：files/run/private/engine-status.json 在护栏的秘密目录里（模型读不到），调试用的脚本另读这份。
      try {
        writeJson(join(home, ".zcode", "python-bridge.json"), { port, token });
      } catch (error) {
        log(`cannot write ~/.zcode/python-bridge.json: ${error.message}`);
      }
      registerMcpServer({ home, nodeBin, engineDir, port, token, log });
      writeSkill(home, log);
      resolve({
        port,
        token,
        close: () => {
          if (python) python.destroy();
          for (const ui of uis) ui.destroy();
          for (const entry of pending.values()) clearTimeout(entry.timer);
          pending.clear();
          server.close();
        },
      });
    });
  });
}
