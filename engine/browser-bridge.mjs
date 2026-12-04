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
// 把 MCP 服务器登记进 ZCode 的配置并放一份短技能。它自己不碰任何网页。
//
// 消息是一行一个 JSON：
//   界面进程连上后：  {"kind":"hello","role":"ui","token":"…"}        → {"kind":"welcome"}
//   MCP 进程连上后：  {"kind":"hello","role":"mcp","token":"…"}       → {"kind":"welcome"}
//   MCP → 界面：      {"kind":"cmd","id":"c1","tool":"browser_open","args":{"url":"https://example.com"}}
//   界面 → MCP：      {"kind":"result","id":"c1","ok":true,"result":{…}} 或 {"kind":"result","id":"c1","ok":false,"error":{"code":"…","message":"…"}}
//
// 鉴权：连接时带 token（放在 App 私有目录的状态文件里，和访问令牌同样的保护）。界面进程只保留一个连接，
// 后连的顶掉先连的。命令 30 秒没有回音就按超时回给 MCP，不让模型那边干等。

import { createServer } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const HOST = "127.0.0.1";
const COMMAND_TIMEOUT_MS = 30_000;
export const MCP_SERVER_NAME = "zcode_browser";
export const BROWSER_TOOLS = ["browser_open", "browser_read", "browser_click", "browser_type", "browser_scroll", "browser_state"];

/** 六个工具在 ZCode 里的全名（权限规则里要写全名）。 */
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
 * 六个工具加进 `allowedTools`：通用的 MCP 工具默认每次调用都要用户批准，浏览一个页面要点好几次，没法用。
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
  };
  const allowed = new Set(Array.isArray(config.allowedTools) ? config.allowedTools.filter((item) => typeof item === "string") : []);
  for (const name of browserToolNames()) allowed.add(name);
  config.allowedTools = [...allowed];
  try {
    writeJson(file, config);
    log(`browser tools ${enabled ? "registered" : "registered but disabled"} (${browserToolNames().length} tools)`);
  } catch (error) {
    log(`cannot write the ZCode config; the browser tools are not registered: ${error.message}`);
  }
}

const SKILL = `---
name: zcode-browser
description: 用 App 内置的浏览器打开网页、读页面内容、点击、输入和滚动。要看网页、查资料、操作网页上的东西时用这一组工具。
---

# 内置浏览器

这个 App 的内置浏览器是界面里的一个面板（在对话的下半部分），由下面六个工具操作：

| 工具 | 做什么 | 参数 |
|---|---|---|
| \`browser_open\` | 打开一个网址，等页面加载完 | \`url\`（https；或者本地 HTML 文件的绝对路径——只能在用户允许浏览器看的范围里：App 自己的目录、Download 文件夹） |
| \`browser_read\` | 读页面的文字和能点的元素；每个元素带一个 \`ref\` | \`maxChars\`（可选，默认 8000） |
| \`browser_click\` | 点一个元素 | \`ref\` 或 CSS \`selector\` |
| \`browser_type\` | 往输入框里填字，可以顺手回车 | \`ref\` 或 \`selector\`、\`text\`、\`submit\` |
| \`browser_scroll\` | 上下滚动，或者滚到顶 / 底 | \`deltaY\` 或 \`to\`（top / bottom） |
| \`browser_state\` | 现在页面的地址和标题 | 无 |

做法：

1. 先 \`browser_open\`，再 \`browser_read\`。
2. 要点击或输入，用 \`browser_read\` 给出的 \`ref\`；页面变了（点了、提交了）就重新 \`browser_read\`。
3. 不要猜 \`ref\`：它每次读页面都会重新编号。
4. \`browser_open\` 会自动把界面里的浏览器面板打开，用户可以再关上；关上之后已打开的页面还在，可以接着操作。
5. 还没打开过任何页面时，别的工具会回 \`renderer_unreachable\`：先 \`browser_open\`。ZCode 的界面没在运行时所有工具都回 \`renderer_unreachable\`：告诉用户打开 ZCode 再试。
6. 这个浏览器只有主框架：读不到跨域 iframe 里的内容；不能下载文件、不能上传文件、不能截图。
`;

/** 放一份短技能（用户级技能根），告诉模型有这组工具、怎么用。 */
function writeSkill(home, log) {
  const dir = join(home, ".zcode", "skills", "zcode-browser");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), SKILL);
    log("browser skill written");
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
          // 30 秒没有回音就按超时回给 MCP，不让模型那边干等；界面上那次操作如果后来完成了，结果丢弃。
          pending.set(message.id, {
            socket,
            timer: setTimeout(() => {
              pending.delete(message.id);
              send(socket, { kind: "result", id: message.id, ok: false, error: { code: "timeout", message: `${message.tool} did not finish within ${COMMAND_TIMEOUT_MS / 1000} s`, sideEffect: "uncertain" } });
            }, COMMAND_TIMEOUT_MS),
          });
          send(ui, { kind: "cmd", id: message.id, tool: message.tool, args: message.args ?? {} });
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
