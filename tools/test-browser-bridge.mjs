#!/usr/bin/env node
// 验证内置浏览器的桥（engine/browser-bridge.mjs）和工具服务（engine/browser-mcp.mjs）。
//
//   node tools/test-browser-bridge.mjs
//
// 在开发机上起一个真的桥，再起一个真的工具服务进程，自己扮演界面进程和智能体：
//   智能体（stdin/stdout 的 JSON-RPC）→ browser-mcp.mjs → 桥 → 界面进程（这里的假 WebView）→ 原路回来
// 顺带检查登记进 ZCode 配置的内容、令牌不对的连接被拒、界面没连上时的回音、超时。不碰任何真实的 ZCode 数据（home 是临时目录）。
// 界面进程里和截图有关的几段代码（WebGL 截图，1.6.8）这里也钉着：离屏截图等第一帧用的两段页面脚本在一套假的页面环境里原样跑，
// 另有几条对着源码的核对（开发机上没有 WebView，这些只能在真机上看行为）。

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { startBrowserBridge, browserToolNames, commandTimeoutMs, MCP_SERVER_TIMEOUT_MS } from "../engine/browser-bridge.mjs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
/** 界面进程里内置浏览器的那几个文件（android/…/ui/panel）。 */
const panelDir = resolve(engineDir, "..", "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "panel");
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
  assert.match(tools.document_screenshot.description, /cli-imagemagick/);
  // 1.6.1：document_pdf 的参数都登记了模型才看得见；说明里要讲清楚能转什么、图片型 PDF 的文字不能选中、
  // 一次 200 页上限、产物写在 .zcode/artifacts/<会话ID>/ 里。
  assert.deepEqual(Object.keys(properties("document_pdf")).sort(), ["landscape", "pages", "paper", "path", "quality", "scale"]);
  assert.deepEqual(tools.document_pdf.inputSchema.required, ["path"]);
  assert.deepEqual(properties("document_pdf").paper.enum, ["a4", "letter"]);
  assert.match(tools.document_pdf.description, /不能选中/);
  assert.match(tools.document_pdf.description, /200 页/);
  assert.match(tools.document_pdf.description, /\.zcode\/artifacts\/<会话ID>\//);
  assert.match(tools.document_pdf.description, /cli-imagemagick/);
  // 1.5.8 加的三个工具和 browser_open 的 newTab：标签页是「谁的」要在说明里讲清楚（模型关不掉、切不了用户的页面）。
  assert.deepEqual(Object.keys(properties("browser_open")).sort(), ["newTab", "url"]);
  assert.deepEqual(properties("browser_navigate").action.enum, ["back", "forward", "reload"]);
  assert.deepEqual(Object.keys(properties("browser_wait")).sort(), ["selector", "text", "timeoutMs"]);
  assert.deepEqual(properties("browser_tabs").action.enum, ["list", "new", "close", "activate"]);
  assert.match(tools.browser_tabs.description, /只能动自己开的标签/);
  assert.match(tools.browser_tabs.description, /not_owned/);
  assert.match(tools.browser_open.description, /不会被切走/);
  assert.match(tools.browser_open.description, /127\.0\.0\.1/);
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

  // 3b. WebGL 截图（1.6.8）。面板显示着的时候，PixelCopy 从 1.5.8 起一次都没跑成过：BrowserCapture.window() 只从
  //     webView.context（Application）里找 Activity，恒为 null，每一次都悄悄退到软件绘制（WebGL 是空的）。
  //     开发机上没有 WebView，这里能钉的是：找窗口的办法没有被改回去、结果里带得出 captureMethod、说明和界面里的值对得上。
  {
    const capture = readFileSync(join(panelDir, "BrowserCapture.kt"), "utf8");
    const pane = readFileSync(join(panelDir, "BrowserPane.kt"), "utf8");
    const capturePlan = readFileSync(join(panelDir, "BrowserCapturePlan.kt"), "utf8");
    // 找窗口要沿着 View 的父链往上找（WebView 自己的 context 是 Application，里面没有 Activity）。只钉这一个动作，不钉别的结构。
    assert.match(capture, /node = node\.parent as\? (android\.view\.)?View/, "BrowserCapture.window() 不沿 View 父链找了：WebView 是用 Application 建的，只看它自己的 context 永远找不到窗口");
    // 退到软件绘制时不许静默：那一步要打日志。
    assert.match(capture, /Log\.w\(TAG,[^\n]*capturePicture/, "退到 capturePicture 时要打日志：以前这一步悄悄退了六个版本");
    // captureMethod 从截图一路带到给模型的结果里。
    assert.match(pane, /"captureMethod" to shot\.method/, "BrowserPane.screenshot 要把 captureMethod 写进结果");
    const methods = [...capturePlan.matchAll(/const val CAPTURE_[A-Z_]+ = "([A-Za-z]+)"/g)].map((match) => match[1]).sort();
    assert.deepEqual(methods, ["capturePicture", "offscreen", "pixelCopy"], "BrowserCapturePlan 里 captureMethod 的三个值变了：browser-mcp.mjs 的说明要跟着改");
    assert.match(tools.browser_screenshot.description, /captureMethod/);
    for (const method of methods) assert.ok(tools.browser_screenshot.description.includes(method), `browser_screenshot 的说明里没有写 ${method}：模型看不出图是怎么取到的`);
    // 给模型的图有上限，不许突破（单张 JPEG 不超过 150 KB、最长边 1568、整页长图最多发 3 片）。
    const limit = (name) => {
      const match = new RegExp(`const val ${name} = ([\\d_]+)`).exec(capturePlan);
      assert.ok(match, `BrowserCapturePlan 里找不到 ${name}：换了写法的话，这里的读法要跟着改`);
      return Number(match[1].replace(/_/g, ""));
    };
    assert.equal(limit("INLINE_MAX_BYTES"), 150_000);
    assert.equal(limit("INLINE_MAX_EDGE"), 1568);
    assert.equal(limit("INLINE_MAX_SLICES"), 3);
    // 不许给离屏 WebView 设软件层：WebGL 会整个消失（全仓只有登录授权页设过）。
    const offscreen = readFileSync(join(panelDir, "OffscreenPageRenderer.kt"), "utf8");
    for (const [name, text] of [["BrowserCapture.kt", capture], ["BrowserPane.kt", pane], ["OffscreenPageRenderer.kt", offscreen]]) {
      assert.ok(!text.includes("setLayerType"), `${name} 里设了软件层：WebView 在软件层下画不出 WebGL`);
    }
    // 等页面第一帧只在没给 waitFor 时做：document_screenshot / document_pdf 走的是同一个 render()，它们给了 waitFor，不能被拖慢。
    assert.match(offscreen, /if \(waitFor == null\)\s*\n?\s*awaitCanvasFrames\(view\)/, "OffscreenPageRenderer 里等第一帧要以 waitFor == null 为条件：文档那两个工具不能被拖慢");
    passed++;

    // 3c. 离屏截图等页面的第一帧：两段页面脚本从 BrowserScripts.kt 里原样取出来，在一套假的页面环境里跑
    //     （和 tools/test-terminal-page.cjs 是同一个办法）。evaluateJavascript 的结果不回传脚本抛的错，脚本里有一个字母写错，
    //     界面上只会表现为「不等了」，没有任何动静——所以在这里跑一遍。
    const scriptsKt = readFileSync(join(panelDir, "BrowserScripts.kt"), "utf8");
    const framesKeyMatch = /const val FRAMES_KEY = "([^"]+)"/.exec(scriptsKt);
    assert.ok(framesKeyMatch, "BrowserScripts.kt 里找不到 FRAMES_KEY：换了写法的话，这里的读法要跟着改");
    const framesKey = framesKeyMatch[1];
    const pageScript = (name) => {
      const head = scriptsKt.indexOf(`fun ${name}(`);
      assert.ok(head >= 0, `BrowserScripts.kt 里找不到 ${name}`);
      const open = scriptsKt.indexOf('"""', head);
      const close = scriptsKt.indexOf('"""', open + 3);
      // Kotlin 的字符串模板在 JS 里没法直接跑：只认那两处，换成它们在界面上实际的值。还有别的就说明脚本变了，这个测试要跟着改。
      const code = scriptsKt.slice(open + 3, close)
        .replace(/\$\{literal\(FRAMES_KEY\)\}/g, JSON.stringify(framesKey))
        .replace(/\$\{total\.coerceAtLeast\(1\)\}/g, "2");
      assert.ok(!code.includes("${"), `${name} 里还有别的 Kotlin 模板：这个测试读不懂，要跟着改`);
      return code;
    };
    /**
     * 一套假的页面环境：一块 393×825 的第一屏和几个 canvas（[左, 上, 宽, 高, visibility]）。
     * canvas 上凡是「写」的方法一被调用就记进 writes：只读的脚本碰不得。
     * run 把脚本的结果（一段 JSON 文字）解析成对象交回来。
     */
    const openPage = (canvases) => {
      const writes = [];
      const elements = canvases.map(([left, top, width, height, visibility]) => ({
        visibility,
        getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
        getContext: (kind) => { writes.push(`getContext(${kind})`); return null; },
        setAttribute: (name) => { writes.push(`setAttribute(${name})`); },
        toDataURL: () => { writes.push("toDataURL()"); return ""; },
      }));
      const window = { innerWidth: 393, innerHeight: 825, getComputedStyle: (element) => ({ visibility: element.visibility || "visible" }) };
      const document = { querySelectorAll: (selector) => { assert.equal(selector, "canvas"); return elements; } };
      const run = (code, globals = {}) => JSON.parse(vm.runInNewContext(code, { window, document, ...globals }));
      return { window, writes, run };
    };
    const probe = pageScript("visibleCanvas");
    const count = pageScript("countFrames");
    // 探测是只读的；藏起来的（display: none 量出来是 0×0；visibility: hidden）、在第一屏外面的、贴着第一屏边线一点没进来的
    // （交集是 0），都算看不见。
    assert.deepEqual(openPage([]).run(probe), { canvases: 0, visible: 0, cover: 0 });
    const hidden = openPage([[10, 10, 0, 0], [10, 10, 300, 150, "hidden"], [0, 900, 300, 150], [0, 825, 300, 150], [-300, 0, 300, 150]]);
    assert.deepEqual(hidden.run(probe), { canvases: 5, visible: 0, cover: 0 });
    assert.deepEqual(hidden.writes, [], "visibleCanvas 是只读的：不许碰画布的上下文和属性");
    // 在第一屏里的算看得见；盖住第一屏的比例按和第一屏的交集算（伸出一屏之外的部分不算）。
    const shown = openPage([[46, 300, 300, 150], [0, 800, 300, 150]]);
    assert.deepEqual(shown.run(probe), { canvases: 2, visible: 2, cover: Math.round((300 * 150) / (393 * 825) * 1000) / 1000 });
    assert.deepEqual(shown.writes, [], "visibleCanvas 是只读的：不许碰画布的上下文和属性");
    // 数两帧动画：第一遍是开始数（登记一个动画回调），之后每问一次读数；数够两帧就停、不再登记，不占页面的帧。
    const page = openPage([]);
    const callbacks = [];
    const globals = { requestAnimationFrame: (callback) => callbacks.push(callback) };
    const ask = () => page.run(count, globals);
    assert.deepEqual(ask(), { done: false, frames: 0 });
    assert.equal(callbacks.length, 1);
    callbacks.shift()();
    assert.deepEqual(ask(), { done: false, frames: 1 });
    assert.equal(callbacks.length, 1, "第二帧还没到：得再登记一个回调");
    callbacks.shift()();
    assert.deepEqual(ask(), { done: true, frames: 2 });
    assert.equal(callbacks.length, 0, "数够了就停：别让页面的动画停不下来");
    assert.deepEqual(ask(), { done: true, frames: 2 }, "数够了再问只是读数，不重新开始数");
    assert.equal(callbacks.length, 0);
    // 除了 window 上那一个属性，页面上没多出任何东西。
    const own = ["innerWidth", "innerHeight", "getComputedStyle"];
    assert.deepEqual(Object.keys(page.window), [...own, framesKey]);
    // 动画不来（页面被系统停了）：一直是没数够。界面上等到上限就往下走。
    const stalled = openPage([]);
    assert.deepEqual(stalled.run(count, { requestAnimationFrame: () => {} }), { done: false, frames: 0 });
    passed++;
  }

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
  ui.socket.write(`${JSON.stringify({ kind: "result", id: shot.id, ok: true, result: { path: "/x/预览-20261207.png", width: 786, height: 1652, mode: "visible", captureMethod: "pixelCopy", images: [{ mime: "image/jpeg", data: "QUJD", quality: 85 }, { mime: "image/jpeg", data: "REVG", quality: 75 }] } })}\n`);
  const shotReply = (await callShot).result;
  assert.deepEqual(shotReply.content, [
    { type: "image", data: "QUJD", mimeType: "image/jpeg" },
    { type: "image", data: "REVG", mimeType: "image/jpeg" },
    // captureMethod（1.6.8：这张图是怎么取到的）和 mode 一样原样带给模型。
    { type: "text", text: '{"path":"/x/预览-20261207.png","width":786,"height":1652,"mode":"visible","captureMethod":"pixelCopy"}' },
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
  // 后台重新加载画的那一路：mode 和 captureMethod 都是 offscreen。一片图都压不到 150 KB 以内时 images 是空的，只有一段文字。
  const callOffscreenShot = request({ id: 33, method: "tools/call", params: { name: "browser_screenshot", arguments: { width: 768 } } });
  const offscreenShot = await ui.next();
  const { clientId: offscreenShotClientId, ...offscreenShotRest } = offscreenShot;
  assert.deepEqual(offscreenShotRest, { kind: "cmd", id: offscreenShot.id, tool: "browser_screenshot", args: { width: 768 } });
  ui.socket.write(`${JSON.stringify({ kind: "result", id: offscreenShot.id, ok: true, result: { path: "/x/预览-20261215.png", width: 1536, height: 3225, mode: "offscreen", captureMethod: "offscreen", slices: 2, images: [] } })}\n`);
  const offscreenShotReply = (await callOffscreenShot).result;
  assert.equal(offscreenShotReply.isError, false);
  assert.deepEqual(offscreenShotReply.content, [{ type: "text", text: '{"path":"/x/预览-20261215.png","width":1536,"height":3225,"mode":"offscreen","captureMethod":"offscreen","slices":2}' }]);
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
