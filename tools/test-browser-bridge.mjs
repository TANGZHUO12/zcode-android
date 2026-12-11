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
import { startBrowserBridge, browserToolNames, commandTimeoutMs, MCP_SERVER_TIMEOUT_MS } from "../engine/browser-bridge.mjs";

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
  // 清单在 permission.allowedTools 里（上游只读这一层）；顶层不再留 allowedTools。
  assert.deepEqual(config.permission.allowedTools.sort(), browserToolNames().sort());
  assert.equal(config.allowedTools, undefined, "清单不能写在顶层：上游不读那一层");
  assert.deepEqual(browserToolNames(), [
    "mcp__zcode_browser__browser_open", "mcp__zcode_browser__browser_read", "mcp__zcode_browser__browser_click",
    "mcp__zcode_browser__browser_type", "mcp__zcode_browser__browser_scroll", "mcp__zcode_browser__browser_state",
    "mcp__zcode_browser__browser_pdf", "mcp__zcode_browser__browser_screenshot",
    // 1.5.8：后退前进刷新、等页面里的元素、标签页。
    "mcp__zcode_browser__browser_navigate", "mcp__zcode_browser__browser_wait", "mcp__zcode_browser__browser_tabs",
    // 1.5.9：文档第一页的截图（借这条桥，但不碰网页和标签页）。
    "mcp__zcode_browser__document_screenshot",
    // 1.6.1：文档（或图片）转 PDF（同样借这条桥，不碰网页和标签页）。
    "mcp__zcode_browser__document_pdf",
  ]);
  // ZCode 调 MCP 工具默认 30 秒就放弃；录屏、整页转 PDF、转文档赶不上，所以服务器级超时要放宽。
  assert.equal(server.timeoutMs, MCP_SERVER_TIMEOUT_MS);
  assert.equal(MCP_SERVER_TIMEOUT_MS, 190_000, "服务器超时要放得下最慢的 document_pdf（桥 180 秒）");
  // 转文档在桥那边的超时是 180 秒（界面侧 175 秒先动手）；别的工具照旧。
  assert.equal(commandTimeoutMs("document_pdf"), 180_000);
  assert.equal(commandTimeoutMs("browser_open"), 30_000);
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
  assert.deepEqual(init.result.serverInfo, { name: "zcode-browser", version: "1.3.0" });
  const listed = await request({ id: 2, method: "tools/list" });
  const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), browserToolNames().map((name) => name.replace("mcp__zcode_browser__", "")));
  // 1.4.2 加的 browser_pdf：参数照 Chrome 打印框（format / landscape / scale / pages / margins），每个参数都要在 schema 里登记，模型才看得见。
  // 竖屏版（1.5.3）加的 browser_screenshot：给模型的截图（面板显示着取现在的画面，没显示走离屏渲染）。参数 fullPage / width。
  // 录屏不做成工具（它是浏览器面板上的按钮，只给用户用）：工具清单里不能有它。面板上的截图按钮照旧，不受影响。
  const properties = (name) => tools[name].inputSchema.properties;
  assert.deepEqual(Object.keys(properties("browser_pdf")).sort(), ["format", "landscape", "margins", "pages", "scale"]);
  assert.deepEqual(properties("browser_pdf").format.enum, ["a4", "a5", "a3", "letter", "legal"]);
  // 1.6.5：browser_screenshot 不再有 tabId——实现从来不读它（截图截的是当前用的那个标签），留在说明里只会让模型白传。
  assert.deepEqual(Object.keys(properties("browser_screenshot")).sort(), ["fullPage", "width"]);
  // 1.6.0：document_screenshot 可以指定页（PDF 的页码 / PPT 的幻灯片号 / Excel 的工作表序号 / Word 的第几屏），也能看图片文件。
  assert.deepEqual(Object.keys(properties("document_screenshot")).sort(), ["page", "path", "width"]);
  assert.deepEqual(tools.document_screenshot.inputSchema.required, ["path"]);
  assert.match(tools.document_screenshot.description, /一次只画一页/);
  // 1.6.1：document_pdf 的参数都登记了模型才看得见；说明里要讲清楚能转什么、图片型 PDF 的文字不能选中、
  // 一次 200 页上限、产物写在 .zcode/artifacts/<会话ID>/ 里。
  assert.deepEqual(Object.keys(properties("document_pdf")).sort(), ["landscape", "pages", "paper", "path", "quality", "scale"]);
  assert.deepEqual(tools.document_pdf.inputSchema.required, ["path"]);
  assert.deepEqual(properties("document_pdf").paper.enum, ["a4", "letter"]);
  assert.match(tools.document_pdf.description, /不能选中/);
  assert.match(tools.document_pdf.description, /200 页/);
  assert.match(tools.document_pdf.description, /\.zcode\/artifacts\/<会话ID>\//);
  // 1.5.8 加的三个工具和 browser_open 的 newTab：标签页是「谁的」要在说明里讲清楚（模型关不掉、切不了用户的页面）。
  assert.deepEqual(Object.keys(properties("browser_open")).sort(), ["newTab", "url"]);
  assert.deepEqual(properties("browser_navigate").action.enum, ["back", "forward", "reload"]);
  assert.deepEqual(Object.keys(properties("browser_wait")).sort(), ["selector", "text", "timeoutMs"]);
  assert.deepEqual(properties("browser_tabs").action.enum, ["list", "new", "close", "activate"]);
  assert.match(tools.browser_tabs.description, /只能动自己开的标签/);
  assert.match(tools.browser_tabs.description, /not_owned/);
  assert.match(tools.browser_open.description, /不会被切走/);
  assert.ok(!("browser_record" in tools), "录屏是用户用的按钮，不该是模型的工具");
  for (const tool of listed.result.tools) {
    assert.equal(tool.inputSchema.type, "object", `${tool.name} 的参数要是对象`);
    assert.ok(typeof tool.description === "string" && tool.description.trim().length > 0, `${tool.name} 要有给模型看的说明`);
  }
  assert.ok(tools.browser_pdf.description.length > 40, "browser_pdf 的说明太短，模型没法判断什么时候该用");
  assert.match(tools.browser_pdf.description, /不能选中/);
  // 模型得从说明里知道：这是用来看画面的（browser_read 看不到）；面板开着截的是现在的页面；App 在后台是重新加载画的（状态不保留）。
  assert.match(tools.browser_screenshot.description, /直接随结果给你看/);
  assert.match(tools.browser_screenshot.description, /mode 是 offscreen/);
  assert.match(tools.browser_screenshot.description, /操作过的状态不会保留/);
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
  // 每条命令都带着 clientId（是哪个模型进程发来的）：界面靠它分清「谁的标签」。同一个进程发出来的都一样。
  const commandClientId = command.clientId;
  assert.ok(typeof commandClientId === "string" && commandClientId.length >= 16, "命令要带 clientId");
  const { clientId: droppedClientId, ...commandRest } = command;
  assert.deepEqual(commandRest, { kind: "cmd", id: command.id, tool: "browser_open", args: { url: "https://example.com/" } });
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

  // 4c. 截图（竖屏版）：结果里带的图拆成 MCP 的图片内容、排在文字前面；文字里不再带那一大串 base64。
  const callShot = request({ id: 31, method: "tools/call", params: { name: "browser_screenshot", arguments: {} } });
  const shot = await ui.next();
  assert.equal(shot.clientId, commandClientId, "同一个进程的命令 clientId 要一样");
  const { clientId: shotClientId, ...shotRest } = shot;
  assert.deepEqual(shotRest, { kind: "cmd", id: shot.id, tool: "browser_screenshot", args: {} });
  ui.socket.write(`${JSON.stringify({ kind: "result", id: shot.id, ok: true, result: { path: "/x/预览-20261207.png", width: 786, height: 1652, mode: "visible", images: [{ mime: "image/jpeg", data: "QUJD", quality: 85 }, { mime: "image/jpeg", data: "REVG", quality: 75 }] } })}\n`);
  const shotReply = (await callShot).result;
  assert.deepEqual(shotReply.content, [
    { type: "image", data: "QUJD", mimeType: "image/jpeg" },
    { type: "image", data: "REVG", mimeType: "image/jpeg" },
    { type: "text", text: '{"path":"/x/预览-20261207.png","width":786,"height":1652,"mode":"visible"}' },
  ]);
  // 页面没在显示、后台也画不出来：原样把原因回去，isError。
  const callBadShot = request({ id: 32, method: "tools/call", params: { name: "browser_screenshot", arguments: { fullPage: true } } });
  const badShot = await ui.next();
  const { clientId: badShotClientId, ...badShotRest } = badShot;
  assert.deepEqual(badShotRest, { kind: "cmd", id: badShot.id, tool: "browser_screenshot", args: { fullPage: true } });
  ui.socket.write(`${JSON.stringify({ kind: "result", id: badShot.id, ok: false, error: { code: "renderer_unreachable", message: "the offscreen display did not come up" } })}\n`);
  const badShotReply = (await callBadShot).result;
  assert.equal(badShotReply.isError, true);
  assert.match(badShotReply.content[0].text, /renderer_unreachable.*offscreen display did not come up/);
  passed++;

  // 4d. 转文档（1.6.1）：参数原样送到界面进程，结果（文件路径、页数）原路回去；失败也说中文原因。
  const callDocPdf = request({ id: 41, method: "tools/call", params: { name: "document_pdf", arguments: { path: "/w/report.docx", pages: "1-2", paper: "letter" } } });
  const docPdf = await ui.next();
  const { clientId: docPdfClientId, ...docPdfRest } = docPdf;
  assert.deepEqual(docPdfRest, { kind: "cmd", id: docPdf.id, tool: "document_pdf", args: { path: "/w/report.docx", pages: "1-2", paper: "letter" } });
  ui.socket.write(`${JSON.stringify({ kind: "result", id: docPdf.id, ok: true, result: { path: "/w/.zcode/artifacts/s1/文档-report-20261210.pdf", pages: 2, bytes: 4096, totalPages: 9, kind: "image", mode: "offscreen" } })}\n`);
  const docPdfReply = (await callDocPdf).result;
  assert.equal(docPdfReply.isError, false);
  const savedPdf = JSON.parse(docPdfReply.content[0].text);
  assert.match(savedPdf.path, /\.zcode\/artifacts\/s1\//);
  assert.equal(savedPdf.pages, 2);
  assert.equal(savedPdf.totalPages, 9);
  assert.equal(savedPdf.kind, "image", "每一页是一张画面：文字不能选中");
  const callBadDocPdf = request({ id: 42, method: "tools/call", params: { name: "document_pdf", arguments: { path: "/sdcard/secret.pdf" } } });
  const badDocPdf = await ui.next();
  ui.socket.write(`${JSON.stringify({ kind: "result", id: badDocPdf.id, ok: false, error: { code: "navigation_blocked", message: "只画工作区和下载文件夹里的文档：/sdcard/secret.pdf" } })}\n`);
  const badDocPdfReply = (await callBadDocPdf).result;
  assert.equal(badDocPdfReply.isError, true);
  assert.match(badDocPdfReply.content[0].text, /navigation_blocked.*只画工作区和下载文件夹里的文档/);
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
