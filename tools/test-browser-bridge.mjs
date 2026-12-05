#!/usr/bin/env node
// 验证内置浏览器的桥（engine/browser-bridge.mjs）和工具服务（engine/browser-mcp.mjs）。
//
//   node tools/test-browser-bridge.mjs
//
// 在开发机上起一个真的桥，再起一个真的工具服务进程，自己扮演界面进程和智能体：
//   智能体（stdin/stdout 的 JSON-RPC）→ browser-mcp.mjs → 桥 → 界面进程（这里的假 WebView）→ 原路回来
// 顺带检查登记进 ZCode 配置的内容、令牌不对的连接被拒、界面没连上时的回音、超时。不碰任何真实的 ZCode 数据（home 是临时目录）。

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startBrowserBridge, browserToolNames, MCP_SERVER_TIMEOUT_MS } from "../engine/browser-bridge.mjs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
const home = mkdtempSync(join(tmpdir(), "zcode-p26-bridge-"));
const logs = [];
const log = (line) => logs.push(String(line));
let passed = 0;
let bridge = null;
let mcp = null;

async function connect(port, token, role) {
  const socket = createConnection({ host: "127.0.0.1", port });
  socket.setEncoding("utf8");
  const messages = [];
  const waiters = [];
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line === "") continue;
      const message = JSON.parse(line);
      if (waiters.length) waiters.shift()(message);
      else messages.push(message);
    }
  });
  const next = () => (messages.length ? Promise.resolve(messages.shift()) : new Promise((resolveNext, reject) => {
    const timer = setTimeout(() => reject(new Error(`the ${role} side got no message in time`)), 5000);
    waiters.push((message) => { clearTimeout(timer); resolveNext(message); });
  }));
  const closed = new Promise((resolveClosed) => socket.on("close", resolveClosed));
  socket.write(`${JSON.stringify({ kind: "hello", role, token })}\n`);
  return { socket, next, closed };
}

try {
  bridge = await startBrowserBridge({ home, nodeBin: process.execPath, engineDir, enabled: true, log });
  assert.ok(logs.some((line) => /browser bridge listening/.test(line)), logs.join("\n"));

  // 1. 登记进 ZCode 配置和技能。
  const config = JSON.parse(readFileSync(join(home, ".zcode", "cli", "config.json"), "utf8"));
  const server = config.mcp.servers.zcode_browser;
  assert.equal(server.command, process.execPath);
  assert.equal(server.enabled, true);
  assert.equal(server.env.ZCODE_BROWSER_BRIDGE_PORT, String(bridge.port));
  assert.equal(server.env.ZCODE_BROWSER_BRIDGE_TOKEN, bridge.token);
  assert.deepEqual(config.allowedTools.sort(), browserToolNames().sort());
  assert.deepEqual(browserToolNames(), [
    "mcp__zcode_browser__browser_open", "mcp__zcode_browser__browser_read", "mcp__zcode_browser__browser_click",
    "mcp__zcode_browser__browser_type", "mcp__zcode_browser__browser_scroll", "mcp__zcode_browser__browser_state",
    "mcp__zcode_browser__browser_pdf",
  ]);
  // ZCode 调 MCP 工具默认 30 秒就放弃；录屏、整页转 PDF 赶不上，所以服务器级超时要放宽。
  assert.equal(server.timeoutMs, MCP_SERVER_TIMEOUT_MS);
  assert.ok(MCP_SERVER_TIMEOUT_MS >= 60_000, "服务器超时要放得下最慢的工具");
  assert.match(readFileSync(join(home, ".zcode", "skills", "zcode-browser", "SKILL.md"), "utf8"), /browser_open/);

  // 2. 令牌不对的连接被拒。
  const bad = await connect(bridge.port, "wrong", "ui");
  await bad.closed;
  passed++;

  // 3. 界面没连上：工具回 renderer_unreachable。
  mcp = spawn(process.execPath, [join(engineDir, "browser-mcp.mjs")], {
    env: { ...process.env, ...server.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const replies = [];
  mcp.stderr.on("data", () => {});
  let out = "";
  mcp.stdout.on("data", (chunk) => {
    out += chunk;
    let newline;
    while ((newline = out.indexOf("\n")) !== -1) {
      const line = out.slice(0, newline).trim();
      out = out.slice(newline + 1);
      if (line !== "") replies.push(JSON.parse(line));
    }
  });
  const request = (message) => new Promise((resolveReply, reject) => {
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const deadline = setTimeout(() => reject(new Error(`no reply to ${message.method}`)), 5000);
    const tick = () => {
      const index = replies.findIndex((reply) => reply.id === message.id);
      if (index === -1) return setTimeout(tick, 20);
      clearTimeout(deadline);
      resolveReply(replies.splice(index, 1)[0]);
    };
    tick();
  });
  const init = await request({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.serverInfo, { name: "zcode-browser", version: "1.1.0" });
  const listed = await request({ id: 2, method: "tools/list" });
  const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), browserToolNames().map((name) => name.replace("mcp__zcode_browser__", "")));
  // 1.4.2 加的 browser_pdf：参数照 Chrome 打印框（format / landscape / scale / pages / margins），每个参数都要在 schema 里登记，模型才看得见。
  // 截图、录屏不做成工具（它们是浏览器面板上的两个按钮，只给用户用）：工具清单里不能有它们。
  const properties = (name) => tools[name].inputSchema.properties;
  assert.deepEqual(Object.keys(properties("browser_pdf")).sort(), ["format", "landscape", "margins", "pages", "scale"]);
  assert.deepEqual(properties("browser_pdf").format.enum, ["a4", "a5", "a3", "letter", "legal"]);
  assert.ok(!("browser_screenshot" in tools), "截图是用户用的按钮，不该是模型的工具");
  assert.ok(!("browser_record" in tools), "录屏是用户用的按钮，不该是模型的工具");
  for (const tool of listed.result.tools) {
    assert.equal(tool.inputSchema.type, "object", `${tool.name} 的参数要是对象`);
    assert.ok(typeof tool.description === "string" && tool.description.trim().length > 0, `${tool.name} 要有给模型看的说明`);
  }
  assert.ok(tools.browser_pdf.description.length > 40, "browser_pdf 的说明太短，模型没法判断什么时候该用");
  assert.match(tools.browser_pdf.description, /不能选中/);
  const unknown = await request({ id: 3, method: "no/such" });
  assert.equal(unknown.error.code, -32601);
  const offline = await request({ id: 4, method: "tools/call", params: { name: "browser_state", arguments: {} } });
  assert.equal(offline.result.isError, true);
  assert.match(offline.result.content[0].text, /renderer_unreachable/);
  passed++;

  // 4. 界面连上：命令转过来，结果原路回去。
  const ui = await connect(bridge.port, bridge.token, "ui");
  assert.equal((await ui.next()).kind, "welcome");
  const callOpen = request({ id: 5, method: "tools/call", params: { name: "browser_open", arguments: { url: "https://example.com/" } } });
  const command = await ui.next();
  assert.deepEqual(command, { kind: "cmd", id: command.id, tool: "browser_open", args: { url: "https://example.com/" } });
  ui.socket.write(`${JSON.stringify({ kind: "result", id: command.id, ok: true, result: { url: "https://example.com/", title: "Example Domain" } })}\n`);
  const opened = await callOpen;
  assert.equal(opened.result.isError, false);
  assert.deepEqual(JSON.parse(opened.result.content[0].text), { url: "https://example.com/", title: "Example Domain" });
  // 界面那边报错：原样回去，isError。
  const callClick = request({ id: 6, method: "tools/call", params: { name: "browser_click", arguments: { ref: "e3" } } });
  const click = await ui.next();
  ui.socket.write(`${JSON.stringify({ kind: "result", id: click.id, ok: false, error: { code: "ref_not_found", message: "no element e3" } })}\n`);
  const clicked = await callClick;
  assert.equal(clicked.result.isError, true);
  assert.match(clicked.result.content[0].text, /ref_not_found/);
  passed++;

  // 4b. 转 PDF：只有一段文字。界面那边报的错（比如页码范围写错）原样回去。
  const callPdf = request({ id: 22, method: "tools/call", params: { name: "browser_pdf", arguments: { format: "a4", pages: "1-2" } } });
  const pdf = await ui.next();
  ui.socket.write(`${JSON.stringify({ kind: "result", id: pdf.id, ok: true, result: { path: "/x/页面.pdf", pages: 2, totalPages: 5, kind: "image" } })}\n`);
  const pdfReply = (await callPdf).result;
  assert.deepEqual(pdfReply.content, [{ type: "text", text: '{"path":"/x/页面.pdf","pages":2,"totalPages":5,"kind":"image"}' }]);
  const callBadPdf = request({ id: 23, method: "tools/call", params: { name: "browser_pdf", arguments: { pages: "99" } } });
  const badPdf = await ui.next();
  ui.socket.write(`${JSON.stringify({ kind: "result", id: badPdf.id, ok: false, error: { code: "execution_error", message: "pages: `99` is outside 1..5" } })}\n`);
  const badPdfReply = (await callBadPdf).result;
  assert.equal(badPdfReply.isError, true);
  assert.match(badPdfReply.content[0].text, /outside 1\.\.5/);
  passed++;

  // 5. 界面断开：在途的命令和之后的命令都回 renderer_unreachable。
  const callState = request({ id: 7, method: "tools/call", params: { name: "browser_state", arguments: {} } });
  await ui.next();
  ui.socket.destroy();
  const stated = await callState;
  assert.match(stated.result.content[0].text, /renderer_unreachable/);
  passed++;

  mcp.stdin.end();
  assert.equal(existsSync(join(home, ".zcode", "cli", "config.json")), true);
  console.log(`ok：${passed} 组检查全部通过`);
} finally {
  bridge?.close();
  mcp?.kill();
  rmSync(home, { recursive: true, force: true });
}
process.exit(0);
