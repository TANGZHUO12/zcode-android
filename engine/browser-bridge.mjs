#!/usr/bin/env node
// zcode-P26 内置浏览器的桥（最简可用的一档）。调研见 docs/design/内置浏览器-安卓实现调研.md 第 5.2 节。
//
// 桌面版的浏览器控制是一条五跳的链路（智能体 → node_repl → 本地 socket → Host → Electron main → <webview> 的 CDP），
// 在「独立服务器」模式下天生断在第三跳之后（执行器只有桌面 Host 注入）。这里绕开整条链路：
//
//   模型 → mcp__zcode_browser__*（browser-mcp.mjs，一个很小的 stdio MCP 服务器）
//        → 本模块监听的回环 socket（只转发，不做业务）
//        → App 的界面进程（Kotlin 这边真的拿着一个系统 WebView）
//
// 这个模块在引擎进程里（由 main.mjs 启动）做三件事：监听并转发、把连接信息写进状态文件给界面进程、
// 把 MCP 服务器登记进 ZCode 的配置并装一份技能说明。它自己不碰任何网页。
//
// 消息是一行一个 JSON：
//   界面进程连上后：  {"kind":"hello","role":"ui","token":"…"}        → {"kind":"welcome"}
//   MCP 进程连上后：  {"kind":"hello","role":"mcp","token":"…"}       → {"kind":"welcome"}
//   MCP → 界面：      {"kind":"cmd","id":"c1","tool":"browser_open","args":{"url":"https://example.com"}}
//   界面 → MCP：      {"kind":"result","id":"c1","ok":true,"result":{…}} 或 {"kind":"result","id":"c1","ok":false,"error":{"code":"…","message":"…"}}
//
// 鉴权：连接时带 token（放在 App 私有目录的状态文件里，和访问令牌同样的保护）。界面进程只保留一个连接，
// 后连的顶掉先连的。命令一般 30 秒没有回音就按超时回给 MCP（转 PDF、截图比较慢，单独放宽），不让模型那边干等。

import { createServer } from "node:net";
import { allowTools } from "./allowlist.mjs";
import { installBuiltinSkills } from "./builtin-skills.mjs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const HOST = "127.0.0.1";
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
/** 比较慢的工具等多久：整页转 PDF 要先把整页滚一遍截下来；转文档要一页一页地开离屏 WebView。要比 browser-mcp.mjs 那边的超时短一点。 */
const COMMAND_TIMEOUT_MS = { browser_pdf: 85_000, browser_screenshot: 60_000, browser_wait: 70_000, document_pdf: 180_000 };
export const MCP_SERVER_NAME = "zcode_browser";
export const BROWSER_TOOLS = [
  "browser_open", "browser_read", "browser_click", "browser_type", "browser_scroll", "browser_state",
  // 1.4.2：转 PDF（实现在 App 界面进程的 BrowserCapture.kt）。
  "browser_pdf",
  // 竖屏版（1.5.3）：给模型的截图。面板显示着就取现在的画面，没显示（App 在后台、面板关着）走离屏渲染。
  "browser_screenshot",
  // 1.5.8：后退前进刷新、等页面里的元素、标签页（用户 2026-12-08 提的「总是重复加载、会被占用」）。
  "browser_navigate", "browser_wait", "browser_tabs",
  // 1.5.9：把一份文档（PDF、Word、Excel、PPT）的第一页画成图给模型看。借这条桥，但不碰网页和标签页。
  "document_screenshot",
  // 1.6.1：把一份文档（PDF / Word / Excel / PPT）或图片转成 PDF 文件（实现在 DocumentPdfExport.kt）。同样不碰网页和标签页。
  "document_pdf",
];
/** ZCode 调这个 MCP 服务器的工具时最多等多久：要大于上面最慢的那个，否则 ZCode 那边先放弃，白等一场。 */
export const MCP_SERVER_TIMEOUT_MS = 190_000;

/** 每个工具在 ZCode 里的超时（转文档是 180 秒：一页一页地画，文档大的时候慢）。 */
export function commandTimeoutMs(tool) {
  return COMMAND_TIMEOUT_MS[tool] ?? DEFAULT_COMMAND_TIMEOUT_MS;
}

/** 这些工具在 ZCode 里的全名（权限规则里要写全名）。 */
export function browserToolNames(prefix = "mcp__zcode_browser__") {
  return BROWSER_TOOLS.map((tool) => `${prefix}${tool}`);
}

function sameToken(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

/**
 * 把 MCP 服务器登记进 ZCode 的配置（`~/.zcode/cli/config.json` 的 `mcp.servers`），开关关着就写成停用。
 * node 启动器的路径每次重装 App 都会变，所以每次启动都重写这一条；配置里的其它内容原样保留。
 * 这些工具加进免确认清单（allowlist.mjs）：通用的 MCP 工具默认每次调用都要用户批准，浏览一个页面要点好几次，没法用。
 * 再把服务器级的超时放宽：ZCode 调 MCP 工具默认 30 秒就放弃，整页转 PDF 赶不上。
 */
function registerMcpServer({ home, nodeBin, engineDir, port, token, enabled, log }) {
  const file = join(home, ".zcode", "cli", "config.json");
  const config = readJson(file) ?? {};
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    log("cannot read the ZCode config; the browser tools are not registered");
    return;
  }
  const servers = (config.mcp && typeof config.mcp === "object" && config.mcp.servers) || {};
  config.mcp = { ...(config.mcp || {}), servers };
  servers[MCP_SERVER_NAME] = {
    command: nodeBin,
    args: [join(engineDir, "browser-mcp.mjs")],
    env: { ZCODE_BROWSER_BRIDGE_PORT: String(port), ZCODE_BROWSER_BRIDGE_TOKEN: token },
    enabled,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  };
  allowTools(config, browserToolNames());
  try {
    writeJson(file, config);
    log(`browser tools ${enabled ? "registered" : "registered but disabled"} (${browserToolNames().length} tools)`);
  } catch (error) {
    log(`cannot write the ZCode config; the browser tools are not registered: ${error.message}`);
  }
}

/**
 * 技能说明是项目里的正式文件 engine/skills/zcode-browser/SKILL.md，这里只负责把它装进用户的技能目录（做法见 builtin-skills.mjs）。
 * 开关关着的时候也照装：说明先放着，用户哪天打开开关，模型就知道怎么用。
 */
function writeSkill(home, log) {
  try {
    installBuiltinSkills({ home, names: ["zcode-browser"] });
  } catch (error) {
    log(`cannot write the browser skill: ${error.message}`);
  }
}

/**
 * 启动桥。返回 `{ port, token, close }`：连接信息写进状态文件给界面进程，close 只给验证脚本用。
 * [enabled] 是「设置 → 浏览器控制 → 开启内置浏览器控制」，在引擎启动时由环境变量给出；关着时 MCP 服务器写成停用。
 */
export function startBrowserBridge({ home, nodeBin, engineDir, enabled, log }) {
  const token = randomBytes(32).toString("hex");
  /** 界面进程的连接；同一时刻只留一个。 */
  let ui = null;
  /** 在途的命令：ID → 发起它的 MCP 连接。 */
  const pending = new Map();

  const send = (socket, message) => {
    if (socket.destroyed) return;
    socket.write(`${JSON.stringify(message)}\n`);
  };

  function reply(socket, id, message) {
    const timer = pending.get(id);
    if (timer) clearTimeout(timer);
    pending.delete(id);
    send(socket, { kind: "result", id, ...message });
  }

  function failAll(reason) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      send(entry.socket, { kind: "result", id, ok: false, error: { code: "renderer_unreachable", message: reason } });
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
          if (message.kind !== "hello" || !sameToken(message.token, token) || !["ui", "mcp"].includes(message.role)) {
            log(`browser bridge: rejected a connection (${message.kind}/${message.role})`);
            socket.destroy();
            return;
          }
          role = message.role;
          if (role === "ui") {
            if (ui && ui !== socket) ui.destroy();
            ui = socket;
          }
          send(socket, { kind: "welcome" });
          return;
        }
        if (role === "mcp" && message.kind === "cmd" && typeof message.id === "string") {
          if (!ui || ui.destroyed) {
            send(socket, { kind: "result", id: message.id, ok: false, error: { code: "renderer_unreachable", message: "the ZCode app window is not running" } });
            return;
          }
          if (pending.has(message.id)) continue;
          // 到点没有回音就按超时回给 MCP，不让模型那边干等；界面上那次操作如果后来完成了，结果丢弃。
          const timeoutMs = commandTimeoutMs(message.tool);
          pending.set(message.id, {
            socket,
            timer: setTimeout(() => {
              pending.delete(message.id);
              send(socket, { kind: "result", id: message.id, ok: false, error: { code: "timeout", message: `${message.tool} did not finish within ${timeoutMs / 1000} s`, sideEffect: "uncertain" } });
            }, timeoutMs),
          });
          // clientId：是哪个模型进程发来的（browser-mcp.mjs 启动时生成）。界面靠它分清「谁的标签」，不带到界面就分不开。
          send(ui, { kind: "cmd", id: message.id, tool: message.tool, args: message.args ?? {}, ...(typeof message.clientId === "string" && message.clientId ? { clientId: message.clientId } : {}) });
          return;
        }
        if (role === "ui" && message.kind === "result" && typeof message.id === "string") {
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
      if (role === "ui") {
        if (ui === socket) ui = null;
        failAll("the browser pane was closed");
      } else if (role === "mcp") {
        // 发起它的进程没了：这些命令不用再回。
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
      log(`browser bridge listening on ${HOST}:${port} (built-in browser control ${enabled ? "on" : "off"})`);
      registerMcpServer({ home, nodeBin, engineDir, port, token, enabled, log });
      writeSkill(home, log);
      resolve({
        port,
        token,
        close: () => {
          if (ui) ui.destroy();
          for (const entry of pending.values()) clearTimeout(entry.timer);
          pending.clear();
          server.close();
        },
      });
    });
  });
}
