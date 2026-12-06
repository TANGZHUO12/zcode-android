#!/usr/bin/env node
// zcode-P26 内置浏览器的工具服务：一个 stdio 的 MCP 服务器，七个工具。
//   browser_open / browser_read / browser_click / browser_type / browser_scroll / browser_state：从 1.0 起就有
//   browser_pdf：1.4.2 加的，把当前页面转成 PDF 文件。参数照 Chrome 的打印框（format / landscape / scale / pages / margins）。
//
// 截图、录屏不在这里：它们是浏览器面板工具条上的两个按钮，只给用户用（用户 2026-12-06 定的）。
// 安卓的网页控件只有 App 在前台、面板显示着时才出画面，模型没法保证这一点；技能说明里告诉模型可以请用户按按钮，
// 再去读存下来的文件。
//
// 智能体按 ~/.zcode/cli/config.json 里登记的命令把它起来；它把每个工具调用经引擎里的桥（browser-bridge.mjs）
// 交给 App 的界面进程，那里才是真的 WebView。说明见 browser-bridge.mjs 的文件头。
//
//   环境变量（登记配置时由 browser-bridge.mjs 写进去）：
//     ZCODE_BROWSER_BRIDGE_PORT    桥监听的回环端口
//     ZCODE_BROWSER_BRIDGE_TOKEN   连接桥用的令牌
//
// 协议是 MCP 的 stdio 传输：一行一个 JSON-RPC 2.0 消息。只实现了智能体会用到的四个方法。

import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

/** 每个工具最多等多久：桥那边有自己的超时（比这里短），这里再留出回传的余量。转 PDF 要先把整页滚一遍截下来，单独放宽。 */
const TOOL_TIMEOUT_MS = { browser_pdf: 90_000 };
const DEFAULT_TOOL_TIMEOUT_MS = 40_000;

const TOOLS = [
  {
    name: "browser_open",
    description: "在 App 的内置浏览器里打开一个网址，等页面加载完。",
    inputSchema: { type: "object", properties: { url: { type: "string", description: "要打开的网址（https）；或者本地开发服务器的地址（http://127.0.0.1:<端口>、http://localhost）；或者工作区里 HTML 文件的绝对路径" } }, required: ["url"] },
  },
  {
    name: "browser_read",
    description: "读当前页面的文字和能操作的元素（链接、按钮、输入框），每个元素带一个 ref，给 browser_click / browser_type 用。",
    inputSchema: { type: "object", properties: { maxChars: { type: "number", description: "最多返回多少字的页面文字，默认 8000" } } },
  },
  {
    name: "browser_click",
    description: "点击页面上的一个元素。",
    inputSchema: { type: "object", properties: { ref: { type: "string", description: "browser_read 给出的元素编号" }, selector: { type: "string", description: "CSS 选择器" } } },
  },
  {
    name: "browser_type",
    description: "往一个输入框里填字，可以选择按回车提交。",
    inputSchema: {
      type: "object",
      properties: { ref: { type: "string" }, selector: { type: "string" }, text: { type: "string" }, submit: { type: "boolean", description: "填完按回车" } },
      required: ["text"],
    },
  },
  {
    name: "browser_scroll",
    description: "上下滚动页面，或者滚到最顶 / 最底。",
    inputSchema: { type: "object", properties: { deltaY: { type: "number", description: "正数往下、负数往上，单位像素" }, to: { type: "string", enum: ["top", "bottom"] } } },
  },
  {
    name: "browser_state",
    description: "当前页面的地址、标题，能不能后退 / 前进。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_pdf",
    description:
      "把当前页面转成 PDF 文件存下来（整页，按纸张分页），回文件路径和页数。网页太长、要保存或分享、要打印时用。" +
      "PDF 的每一页是一张画面：版面和屏幕上一样，但文字不能选中。涂鸦zcode 要在前台（浏览器面板关着时会自动展开）。",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["a4", "a5", "a3", "letter", "legal"], description: "纸张，默认 a4" },
        landscape: { type: "boolean", description: "横版，默认竖版" },
        scale: { type: "number", description: "缩放，默认 1（0.5–2）：小于 1 一页装更多内容，大于 1 放大、页数变多" },
        pages: { type: "string", description: "只要哪几页，写法和 Chrome 一样：「1-3」「2」「1,3,5-7」；不给是全部" },
        margins: { type: "boolean", description: "留 0.4 英寸的页边距（要拿去打印就开），默认不留" },
      },
    },
  },
];

const port = Number(process.env.ZCODE_BROWSER_BRIDGE_PORT || 0);
const token = process.env.ZCODE_BROWSER_BRIDGE_TOKEN || "";
if (!port || !token) {
  process.stderr.write("browser-mcp: the bridge is not configured\n");
  process.exit(2);
}

let socket;
/** 桥回了 welcome 时要调的那个函数（connect 里设）。 */
let announceWelcome = null;
/** 在途的调用：命令 ID → { resolve, timer }。 */
const waiting = new Map();

function send(message) {
  if (socket && !socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
}

function failWaiting(reason) {
  for (const [id, entry] of waiting) {
    clearTimeout(entry.timer);
    waiting.delete(id);
    entry.resolve({ ok: false, error: { code: "renderer_unreachable", message: reason } });
  }
}

function connect() {
  socket = createConnection({ host: "127.0.0.1", port });
  socket.setEncoding("utf8");
  socket.setNoDelay(true);
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the bridge did not answer")), 10_000);
    announceWelcome = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.once("connect", () => send({ kind: "hello", role: "mcp", token }));
    socket.once("close", () => reject(new Error("the bridge closed the connection")));
    socket.once("error", (error) => reject(error));
  });
  let buffer = "";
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
      if (message.kind === "welcome" && announceWelcome) {
        const announce = announceWelcome;
        announceWelcome = null;
        announce();
      } else if (message.kind === "result" && waiting.has(message.id)) {
        const entry = waiting.get(message.id);
        clearTimeout(entry.timer);
        waiting.delete(message.id);
        entry.resolve({ ok: message.ok === true, ...(message.ok === true ? { result: message.result ?? {} } : { error: message.error ?? { code: "execution_error", message: "unknown error" } }) });
      }
    }
  });
  socket.on("error", () => failWaiting("the bridge is unreachable"));
  socket.on("close", () => failWaiting("the bridge is unreachable"));
  return ready;
}

/** 把一个工具调用交给桥，等界面进程的结果。 */
async function call(tool, args) {
  if (!socket || socket.destroyed) await connect();
  const id = randomUUID();
  const timeoutMs = TOOL_TIMEOUT_MS[tool] ?? DEFAULT_TOOL_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve({ ok: false, error: { code: "timeout", message: `${tool} did not finish within ${timeoutMs / 1000} s`, sideEffect: "uncertain" } });
    }, timeoutMs);
    waiting.set(id, { resolve, timer });
    send({ kind: "cmd", id, tool, args });
  });
}

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

async function onMessage(message) {
  if (message.id === undefined || message.id === null) return; // 通知（比如 notifications/initialized）：不用回。
  const { id, method, params } = message;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "zcode-browser", version: "1.1.0" },
    });
    return;
  }
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    reply(id, { tools: TOOLS });
    return;
  }
  if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    if (!TOOLS.some((tool) => tool.name === name)) {
      replyError(id, -32602, `unknown tool: ${name}`);
      return;
    }
    let outcome;
    try {
      outcome = await call(name, args);
    } catch (error) {
      outcome = { ok: false, error: { code: "renderer_unreachable", message: (error && error.message) || String(error) } };
    }
    const text = outcome.ok
      ? JSON.stringify(outcome.result)
      : `内置浏览器没法完成这个操作（${outcome.error.code}）：${outcome.error.message}`;
    reply(id, { content: [{ type: "text", text }], isError: !outcome.ok });
    return;
  }
  replyError(id, -32601, `method not found: ${method}`);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const text = line.trim();
  if (text === "") return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  onMessage(message).catch((error) => {
    process.stderr.write(`browser-mcp: ${error && error.stack ? error.stack : error}\n`);
  });
});
// 输入流关了（智能体不要它了）就退出；还有在途的调用的话最多再等 5 秒，让它们的回复写出去。
lines.on("close", () => {
  if (waiting.size === 0) process.exit(0);
  setTimeout(() => process.exit(0), 5000).unref();
  const done = setInterval(() => {
    if (waiting.size === 0) {
      clearInterval(done);
      process.exit(0);
    }
  }, 50);
});
process.stderr.write("browser-mcp: ready\n");
