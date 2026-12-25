#!/usr/bin/env node
// 验证内置浏览器的桥（engine/browser-bridge.mjs）和工具服务（engine/browser-mcp.mjs）。
//
//   node tools/test-browser-bridge.mjs
//
// 在开发机上起一个真的桥，再起一个真的工具服务进程，自己扮演界面进程和智能体：
//   智能体（stdin/stdout 的 JSON-RPC）→ browser-mcp.mjs → 桥 → 界面进程（这里的假 WebView）→ 原路回来
// 顺带检查登记进 ZCode 配置的内容、令牌不对的连接被拒、界面没连上时的回音、超时。不碰任何真实的 ZCode 数据（home 是临时目录）。
// 界面进程里和截图有关的几段代码（WebGL 截图，1.6.8）这里也钉着：离屏截图等第一帧用的两段页面脚本在一套假的页面环境里原样跑，
// 另有几条对着源码的核对（开发机上没有 WebView，这些只能在真机上看）。
// 调试三件套（1.7.4）的注入脚本也从 Kotlin 里原样取出来，在 Node 的 vm + 假页面里跑（脱敏 / 去重 / 上限 / DOM / eval 序列化）。

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { startBrowserBridge, browserToolNames, browserAllToolNames, browserApprovalFreeToolNames, commandTimeoutMs, MCP_SERVER_TIMEOUT_MS } from "../engine/browser-bridge.mjs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
/** P0-1：browser-mcp 转发时在 args 里附带的内部桥上下文（界面执行前剥离）；比较业务 args 前先去掉它。 */
function cleanToolArgs(args) {
  if (!args || typeof args !== "object") return args;
  const { __zcodeBrowserHostContext, ...rest } = args;
  return rest;
}
/** 界面进程里内置浏览器的那几个文件（android/…/ui/panel）。 */
const panelDir = resolve(engineDir, "..", "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "panel");
const home = mkdtempSync(join(tmpdir(), "zcode-p26-bridge-"));
// 旧配置里如果有人把 browser_eval 写进了免确认清单：注册时要显式拿掉，别的 MCP 的免确认项要原样保留。
mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
writeFileSync(join(home, ".zcode", "cli", "config.json"), JSON.stringify({
  permission: { allowedTools: ["mcp__zcode_browser__browser_eval", "mcp__other__keep_me"] },
  keep: true,
}));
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
  // 清单在 permission.allowedTools 里（上游只读这一层）；顶层不再留 allowedTools。要确认的 browser_eval 不能在里面。
  assert.equal(config.allowedTools, undefined, "清单不能写在顶层：上游不读那一层");
  assert.equal(config.keep, true, "配置里别的字段要原样保留");
  const allowed = new Set(config.permission.allowedTools);
  for (const name of browserApprovalFreeToolNames()) assert.ok(allowed.has(name), `免确认清单里缺少 ${name}`);
  for (const name of browserAllToolNames()) {
    if (!browserApprovalFreeToolNames().includes(name)) {
      assert.ok(!allowed.has(name), `${name} 每次都要用户确认，不能进免确认清单`);
    }
  }
  assert.ok(allowed.has("mcp__other__keep_me"), "别的 MCP 的免确认项要原样保留");
  // 1.7.4：调试三件套（只读）会自动进清单；browser_eval 单独拆出去，每次确认。
  assert.equal(config.permission.allowedTools.length, browserApprovalFreeToolNames().length + 1);
  assert.deepEqual(browserAllToolNames(), [
    "mcp__zcode_browser__browser_open", "mcp__zcode_browser__browser_read", "mcp__zcode_browser__browser_click",
    "mcp__zcode_browser__browser_type", "mcp__zcode_browser__browser_scroll", "mcp__zcode_browser__browser_state",
    "mcp__zcode_browser__browser_pdf", "mcp__zcode_browser__browser_screenshot",
    // 1.5.8：后退前进刷新、等页面里的元素、标签页。
    "mcp__zcode_browser__browser_navigate", "mcp__zcode_browser__browser_wait", "mcp__zcode_browser__browser_tabs",
    // 1.7.4：调试三件套（只读）+ 执行页面 JS（每次确认）。
    "mcp__zcode_browser__browser_console", "mcp__zcode_browser__browser_network",
    "mcp__zcode_browser__browser_dom", "mcp__zcode_browser__browser_eval",
    // 1.5.9：文档第一页的截图（借这条桥，但不碰网页和标签页）。
    "mcp__zcode_browser__document_screenshot",
    // 1.6.1：文档（或图片）转 PDF（同样借这条桥，不碰网页和标签页）。
    "mcp__zcode_browser__document_pdf",
  ]);
  assert.deepEqual(
    browserApprovalFreeToolNames(),
    browserAllToolNames().filter((name) => name !== "mcp__zcode_browser__browser_eval"),
    "只有 browser_eval 每次要确认，其余浏览器工具照旧免确认",
  );
  assert.equal(browserAllToolNames().length, 17);
  assert.equal(browserApprovalFreeToolNames().length, 16);
  assert.deepEqual(browserToolNames(), browserApprovalFreeToolNames(), "旧名字（免确认清单）不能把 browser_eval 带进去");
  // ZCode 调 MCP 工具默认 30 秒就放弃；录屏、整页转 PDF、转文档赶不上，所以服务器级超时要放宽。
  assert.equal(server.timeoutMs, MCP_SERVER_TIMEOUT_MS);
  assert.equal(MCP_SERVER_TIMEOUT_MS, 190_000, "服务器超时要放得下最慢的 document_pdf（桥 180 秒）");
  // 转文档在桥那边的超时是 180 秒（界面侧 175 秒先动手）；别的工具照旧。
  assert.equal(commandTimeoutMs("document_pdf"), 180_000);
  assert.equal(commandTimeoutMs("browser_open"), 30_000);
  const browserSkill = readFileSync(join(home, ".zcode", "skills", "zcode-browser", "SKILL.md"), "utf8");
  assert.match(browserSkill, /browser_open/);
  // 1.7.6：文档工具只读固定的四处（工作区、Download、Android/data/<包名>/files、Android/obb/<包名>），不跟整个存储档放宽。
  assert.match(browserSkill, /Android\/data\/<包名>\/files/);
  assert.match(browserSkill, /Android\/obb\/<包名>/);
  assert.match(browserSkill, /固定的 roots/);
  assert.match(browserSkill, /不会无限放宽/);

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
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), browserAllToolNames().map((name) => name.replace("mcp__zcode_browser__", "")));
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
  // 1.7.8：browser_open 本地 HTML 的范围是「界面当前打开的任务的工作区 + 授权 Download + Storage 档按目录扩共享存储（受保护排除）」，
  // 相对路径按会话工作目录解析；文档工具仍读固定四处。旧说法「当前会话经桥核验绑定的工作区」不得再出现（2026-12-25 用户定，见 A202）。
  for (const text of [tools.browser_open.description, properties("browser_open").url.description]) {
    for (const needed of ["当前工作区", "所有文件访问", "Download", "整个存储", "受保护", "相对路径", "界面当前打开的任务"]) assert.ok(text.includes(needed), `browser_open 的说明缺「${needed}」`);
    assert.ok(!text.includes("App 自己的目录"), "browser_open 说明不得再宣称放行整个 App 自己的目录");
    assert.ok(!text.includes("核验绑定") && !text.includes("核验工作区"), "browser_open 说明不得再写「会话经桥核验绑定的工作区」");
  }
  for (const name of ["document_screenshot", "document_pdf"]) {
    for (const text of [tools[name].description, properties(name).path.description]) {
      for (const needed of ["Android/data/<包名>/files", "Android/obb/<包名>", "Download"]) assert.ok(text.includes(needed), `${name} 的说明缺「${needed}」`);
    }
    assert.match(tools[name].description, /不会因为设置里选「整个存储」放宽/);
  }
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
  // 1.7.4：调试三件套（只读）+ browser_eval（每次确认）。参数照 docs/01 第六节；说明要写清上限 / 脱敏 / 不可信内容 / 网络限制。
  assert.deepEqual(Object.keys(properties("browser_console")).sort(), ["clear", "level", "limit"]);
  assert.deepEqual(properties("browser_console").level.enum, ["all", "error", "warn", "log"]);
  for (const needle of ["控制台", "100 条", "脱敏", "不可信数据", "cleared", "主框架"]) {
    assert.match(tools.browser_console.description, new RegExp(needle));
  }
  assert.deepEqual(Object.keys(properties("browser_network")).sort(), ["clear", "filter", "limit"]);
  assert.deepEqual(properties("browser_network").filter.enum, ["all", "fetch", "xhr", "resource", "failed"]);
  for (const needle of ["拿不到响应体", "也拿不到请求体", "shouldInterceptRequest 没有响应回调", "不要为了拿响应体去重发请求", "不可信数据", "跨域 iframe"]) {
    assert.match(tools.browser_network.description, new RegExp(needle));
  }
  assert.deepEqual(Object.keys(properties("browser_dom")).sort(), ["highlight", "maxChars", "selector"]);
  for (const needle of ["highlight", "离屏", "16000", "不可信数据", "browser_read 给出的 ref", "跨域 iframe"]) {
    assert.match(tools.browser_dom.description, new RegExp(needle));
  }
  assert.deepEqual(Object.keys(properties("browser_eval")).sort(), ["code", "maxChars"]);
  assert.deepEqual(tools.browser_eval.inputSchema.required, ["code"]);
  for (const needle of ["cookie", "localStorage", "每次调用都要用户确认", "同源请求", "改页面状态", "不可信数据", "8000", "20 秒", "主框架", "文件护栏"]) {
    assert.match(tools.browser_eval.description, new RegExp(needle));
  }
  assert.match(tools.browser_eval.description, /不在免确认清单里/);
  assert.equal(commandTimeoutMs("browser_console"), 30_000);
  assert.equal(commandTimeoutMs("browser_network"), 30_000);
  assert.equal(commandTimeoutMs("browser_dom"), 30_000);
  assert.equal(commandTimeoutMs("browser_eval"), 30_000);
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

  // 3d. 调试三件套注入脚本（1.7.4）：BrowserDebugScripts.capture() 从 Kotlin 里原样取出来，在假页面里跑
  //     （和探针 probe.mjs 同一个思路：验证脱敏 / 去重 / 上限 / DOM / 高亮 / eval 序列化这些纯逻辑；
  //     真实 WebView 行为要真机验）。evaluateJavascript 不回传脚本语法错误，脚本里错一个字母只会表现为「没装上」。
  {
    const debugKt = readFileSync(join(panelDir, "BrowserDebugScripts.kt"), "utf8");
    const captureHead = debugKt.indexOf("fun capture(");
    assert.ok(captureHead >= 0, "BrowserDebugScripts.kt 里找不到 fun capture()");
    const captureOpen = debugKt.indexOf('"""', captureHead);
    const captureClose = debugKt.indexOf('"""', captureOpen + 3);
    const captureJs = debugKt.slice(captureOpen + 3, captureClose);
    assert.ok(!captureJs.includes("${"), "捕获脚本里不能有 Kotlin 模板（测试要原样拿去 vm 里跑）");
    assert.ok(!captureJs.includes("module.exports"), "捕获脚本不能有 CommonJS 分支（页面自己的 module 会干扰）");

    const clock = { t: 1_000_000 };
    const listeners = Object.create(null);
    const originalConsole = [];
    const fetchCalls = [];
    const perfEntries = [];
    const observerInstances = [];
    const appended = [];
    const removed = [];
    let overlay = null;
    const style = {
      display: "inline-block", position: "relative", visibility: "visible", opacity: "1", color: "rgb(0, 0, 0)",
      backgroundColor: "rgb(255, 255, 255)", fontSize: "14px", fontFamily: "Arial", overflow: "visible", zIndex: "auto",
      boxSizing: "border-box", margin: "0px", padding: "4px 8px",
    };
    const element = {
      nodeType: 1, tagName: "BUTTON", id: "login", className: "btn primary", type: "submit",
      attributes: [
        { name: "type", value: "submit" },
        { name: "data-url", value: "https://app.example.test/go?token=SECRET123&x=1" },
        { name: "style", value: "color: red" },
      ],
      innerText: "Log in now",
      outerHTML: '<button id="login" class="btn primary" data-url="https://app.example.test/go?token=SECRET123&x=1">Log in now</button>',
      scrollIntoView: () => {},
      getBoundingClientRect: () => ({ left: 10.5, top: 20, width: 120, height: 40, right: 130.5, bottom: 60 }),
    };
    const documentElement = { outerHTML: "<html><head><title>Test Page</title></head><body>" + "x".repeat(12000) + "</body></html>" };
    const document = {
      title: "Test Page",
      location: { href: "https://app.example.test/dashboard?token=SECRET123&tab=home#access_token=HASHTOKEN" },
      documentElement,
      body: { innerText: "Welcome user@example.test, phone 13800138000. " + "lorem ipsum ".repeat(300) },
      styleSheets: { length: 3 },
      getElementById: (id) => (overlay && overlay.id === id ? overlay : null),
      createElement: (tag) => ({ tagName: String(tag).toUpperCase(), id: "", style: {}, attrs: {}, parentNode: null, setAttribute(name, value) { this.attrs[name] = value; } }),
      querySelector(selector) {
        if (selector === "#login") return element;
        if (selector === "#zcode-debug-highlight") return overlay;
        if (selector === "[bad") throw new Error("bad selector");
        return null;
      },
      querySelectorAll(selector) {
        if (selector === "#zcode-debug-highlight") return overlay ? [overlay] : [];
        const counts = { "*": 321, script: 7, style: 2, 'link[rel="stylesheet"]': 3, img: 11, iframe: 1 };
        return { length: counts[selector] ?? 0 };
      },
      getElementsByTagName(tag) {
        const counts = { "*": 321, script: 7, style: 2, link: 3, img: 11, iframe: 1 };
        return { length: counts[tag] ?? 0 };
      },
    };
    documentElement.appendChild = (el) => {
      el.parentNode = { removeChild: (child) => { if (child === overlay) overlay = null; removed.push(child); } };
      overlay = el;
      appended.push(el);
    };
    class FakeXHR {
      constructor() {
        this.listeners = Object.create(null);
        this.status = 0;
        this.statusText = "";
        this.responseText = "";
        this.responseURL = "";
        this._headers = [];
        this._status = 200;
      }
      open(method, url) { this._method = method; this._url = url; }
      setRequestHeader(k, v) { this._headers.push([k, v]); }
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
      getResponseHeader(name) {
        const map = { "content-type": "application/json; charset=utf-8", "content-length": "64" };
        return map[String(name).toLowerCase()] || null;
      }
      send(body) {
        this._body = body;
        clock.t += 12;
        this.status = this._status;
        this.statusText = this.status === 200 ? "OK" : "ERR";
        this.responseURL = this._responseURL || this._url;
        this.responseText = "r".repeat(64);
        for (const fn of this.listeners.loadend || []) fn.call(this, { type: "loadend", target: this });
      }
    }
    function FakePerformanceObserver(cb) { this.cb = cb; this.observed = null; observerInstances.push(this); }
    FakePerformanceObserver.prototype.observe = function (opts) { this.observed = opts; };
    FakePerformanceObserver.prototype.disconnect = function () {};
    FakePerformanceObserver.prototype.emit = function (entries) { this.cb({ getEntries: () => entries }); };

    const pageWindow = {
      document,
      location: document.location,
      innerWidth: 393,
      innerHeight: 825,
      devicePixelRatio: 2.75,
      console: {
        log: (...args) => originalConsole.push({ level: "log", args }),
        info: (...args) => originalConsole.push({ level: "info", args }),
        warn: (...args) => originalConsole.push({ level: "warn", args }),
        error: (...args) => originalConsole.push({ level: "error", args }),
        debug: (...args) => originalConsole.push({ level: "debug", args }),
      },
      getComputedStyle: () => style,
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      dispatchEvent(type, event) { for (const fn of listeners[type] || []) fn(event); },
      XMLHttpRequest: FakeXHR,
      Promise,
      performance: { getEntriesByType: (type) => (type === "resource" ? perfEntries.slice() : []) },
      PerformanceObserver: FakePerformanceObserver,
    };
    pageWindow.fetch = function (input, init) {
      fetchCalls.push({ input, init });
      clock.t += 37;
      if (pageWindow._fetchMode === "reject") return Promise.reject(new Error("net down"));
      if (pageWindow._fetchMode === "throw") throw new Error("sync fetch boom");
      const status = pageWindow._fetchStatus || 200;
      const headerValues = { "content-type": "application/json", "content-length": "128" };
      return Promise.resolve({
        ok: status >= 200 && status < 300,
        status,
        statusText: "OK",
        type: "basic",
        redirected: false,
        url: "",
        headers: {
          get: (name) => headerValues[String(name).toLowerCase()] ?? null,
          forEach: (cb) => { for (const [k, v] of Object.entries(headerValues)) cb(v, k); },
        },
      });
    };
    const sandbox = {
      innerWidth: pageWindow.innerWidth,
      innerHeight: pageWindow.innerHeight,
      devicePixelRatio: pageWindow.devicePixelRatio,
      location: pageWindow.location,
      document,
      console: pageWindow.console,
      addEventListener: pageWindow.addEventListener,
      getComputedStyle: pageWindow.getComputedStyle,
      XMLHttpRequest: FakeXHR,
      Promise,
      performance: pageWindow.performance,
      PerformanceObserver: FakePerformanceObserver,
      fetch: pageWindow.fetch,
      // 注入脚本里 clock 默认用 Date.now()：这里换成假时钟，断言耗时（XHR 12ms / fetch 37ms）和去重窗口。
      Date: { now: () => clock.t },
    };
    sandbox.window = sandbox;

    vm.runInNewContext(captureJs, sandbox, { filename: "BrowserDebugScripts.capture()" });
    const capture = sandbox.__zcodeDebugCapture;
    assert.ok(capture && capture.ready === true, "注入后要挂上 window.__zcodeDebugCapture 并 ready");
    vm.runInNewContext(captureJs, sandbox, { filename: "BrowserDebugScripts.capture() again" });
    assert.equal(sandbox.__zcodeDebugCapture, capture, "重复注入不能重置已有缓冲");

    // 控制台：原 console 仍调用、对象/敏感值脱敏、相同日志合并、单条 1000 字截断。
    sandbox.console.log("hello", { password: "hunter2", nested: { token: "abc" } });
    assert.equal(originalConsole.length, 1, "原 console.log 仍要被调用");
    let data = JSON.parse(capture.consoleData());
    let last = data.console[data.console.length - 1];
    assert.ok(!last.message.includes("hunter2") && !last.message.includes("abc"), last.message);
    assert.ok(last.message.includes('"password":***'), last.message);
    assert.ok(last.message.includes('"token":***'), last.message);
    sandbox.console.log('{"token":"JSONSECRET","ok":true}');
    data = JSON.parse(capture.consoleData());
    last = data.console[data.console.length - 1];
    assert.ok(last.message.includes('"token":"***"') && !last.message.includes("JSONSECRET"), last.message);
    sandbox.console.warn("Authorization: Bearer abc.def.ghi");
    data = JSON.parse(capture.consoleData());
    last = data.console[data.console.length - 1];
    assert.ok(!last.message.includes("abc.def.ghi") && last.message.includes("***"), last.message);
    const beforeDedupe = data.console.length;
    sandbox.console.error("same boom");
    sandbox.console.error("same boom");
    sandbox.console.error("same boom");
    data = JSON.parse(capture.consoleData());
    assert.equal(data.console.length, beforeDedupe + 1, "相同 console 合并成一条");
    last = data.console[data.console.length - 1];
    assert.equal(last.count, 3);
    sandbox.console.log("y".repeat(5000));
    data = JSON.parse(capture.consoleData());
    last = data.console[data.console.length - 1];
    assert.ok(last.message.length <= 1000, `message length=${last.message.length}`);
    assert.ok(last.message.includes("…(+"), last.message);

    // JS 错误：error + unhandledrejection、来源/行号/stack 脱敏。
    pageWindow.dispatchEvent("error", {
      message: "Uncaught TypeError: boom",
      filename: "https://app.example.test/app.js?token=SECRET123",
      lineno: 42,
      colno: 7,
      error: { message: "Uncaught TypeError: boom", stack: "TypeError: boom\n at foo (app.js:42:7)\n token=SECRET123" },
    });
    pageWindow.dispatchEvent("unhandledrejection", { reason: { message: "promise failed", stack: "Error: promise failed\n at bar\n password=hunter2" } });
    data = JSON.parse(capture.consoleData());
    assert.equal(data.errors.length, 2);
    assert.equal(data.errors[0].kind, "error");
    assert.equal(data.errors[0].line, 42);
    assert.ok(!data.errors[0].source.includes("SECRET123"), data.errors[0].source);
    assert.ok(!data.errors[0].stack.includes("SECRET123"), data.errors[0].stack);
    assert.equal(data.errors[1].kind, "unhandledrejection");
    assert.ok(!data.errors[1].stack.includes("hunter2"), data.errors[1].stack);

    // XHR：方法/URL(脱敏)/status/耗时/请求头(脱敏)/大小；不碰响应体；status 0 标错误。
    const xhr = new FakeXHR();
    xhr.open("GET", "https://api.example.test/xhr?token=SECRETX&q=1");
    xhr.setRequestHeader("Cookie", "sid=abcd");
    xhr.setRequestHeader("Accept", "application/json");
    xhr.send(null);
    let netData = JSON.parse(capture.networkData());
    let netEntry = netData.network[netData.network.length - 1];
    assert.equal(netEntry.source, "xhr");
    assert.equal(netEntry.method, "GET");
    assert.ok(netEntry.url.includes("token=***") && !netEntry.url.includes("SECRETX"), netEntry.url);
    assert.equal(netEntry.status, 200);
    assert.equal(netEntry.ok, true);
    assert.equal(netEntry.durationMs, 12);
    assert.equal(netEntry.reqHeaders.Cookie, "***");
    assert.equal(netEntry.reqHeaders.Accept, "application/json");
    assert.equal(netEntry.size, 64);
    assert.equal(netEntry.error, null);
    assert.ok(!("body" in netEntry), "不采请求体 / 响应体");
    const xhr2 = new FakeXHR();
    xhr2._status = 0;
    xhr2.open("POST", "https://api.example.test/blocked?x=1");
    xhr2.send("body");
    netData = JSON.parse(capture.networkData());
    netEntry = netData.network[netData.network.length - 1];
    assert.equal(netEntry.status, 0);
    assert.equal(netEntry.ok, false);
    assert.equal(netEntry.error, "network_error_or_cors_or_aborted");

    // fetch：成功 / 拒绝 / 同步抛错；Authorization/Cookie/X-Api-Key 脱敏；不读 body；返回新 Promise 保留拒绝语义。
    const res = await sandbox.fetch("https://api.example.test/v1/items?access_token=SECRETQ&page=2#frag", {
      method: "POST",
      headers: { Authorization: "Bearer TOPBEARER", "Content-Type": "application/json", Cookie: "sid=abcd", "X-Api-Key": "KEY123", "X-Trace": "t-1" },
    });
    assert.equal(res.status, 200);
    netData = JSON.parse(capture.networkData());
    netEntry = netData.network[netData.network.length - 1];
    assert.equal(netEntry.source, "fetch");
    assert.equal(netEntry.method, "POST");
    assert.ok(netEntry.url.includes("access_token=***") && !netEntry.url.includes("SECRETQ"), netEntry.url);
    assert.equal(netEntry.status, 200);
    assert.equal(netEntry.ok, true);
    assert.equal(netEntry.durationMs, 37);
    assert.equal(netEntry.reqHeaders.Authorization, "***");
    assert.equal(netEntry.reqHeaders.Cookie, "***");
    assert.equal(netEntry.reqHeaders["X-Api-Key"], "***");
    assert.equal(netEntry.reqHeaders["Content-Type"], "application/json");
    assert.equal(netEntry.reqHeaders["X-Trace"], "t-1");
    assert.equal(netEntry.resHeaders["content-type"], "application/json");
    assert.equal(netEntry.size, 128);
    assert.ok(!("body" in netEntry) && !("responseBody" in netEntry), "fetch 不读请求体/响应体");
    pageWindow._fetchMode = "reject";
    await assert.rejects(() => sandbox.fetch("https://api.example.test/fail?token=SECRETQ2"), /net down/);
    netData = JSON.parse(capture.networkData());
    netEntry = netData.network[netData.network.length - 1];
    assert.equal(netEntry.status, 0);
    assert.equal(netEntry.error, "net down");
    assert.ok(!netEntry.url.includes("SECRETQ2"));
    pageWindow._fetchMode = "throw";
    assert.throws(() => sandbox.fetch("https://api.example.test/sync-throw"), /sync fetch boom/);
    netData = JSON.parse(capture.networkData());
    netEntry = netData.network[netData.network.length - 1];
    assert.equal(netEntry.error, "sync fetch boom");
    pageWindow._fetchMode = "";

    // Resource Timing：observer 回调 + 兜底拉取 + 同 key 去重 + URL 脱敏。
    assert.equal(observerInstances.length, 1, "装了一个 PerformanceObserver");
    assert.ok(observerInstances[0].observed, "调用了 observe");
    const dupEntry = { name: "https://cdn.example.test/app.js?token=SECRETR", initiatorType: "script", startTime: 100, duration: 25, transferSize: 1234, encodedBodySize: 1000, decodedBodySize: 3000 };
    observerInstances[0].emit([dupEntry, { ...dupEntry }, { name: "https://cdn.example.test/style.css", initiatorType: "link", startTime: 120, duration: 10, transferSize: 0 }]);
    netData = JSON.parse(capture.networkData());
    let resources = netData.resources;
    assert.equal(resources.length, 2, "同一条 resource 去重成 count=2");
    assert.equal(resources[0].count, 2);
    assert.ok(resources[0].name.includes("token=***") && !resources[0].name.includes("SECRETR"), resources[0].name);
    assert.equal(resources[0].transferSize, 1234);
    perfEntries.push({ name: "https://cdn.example.test/img.png?access_token=SECRETR2", initiatorType: "img", startTime: 130, duration: 5, transferSize: 0 });
    netData = JSON.parse(capture.networkData());
    assert.equal(netData.resources.length, 3, "兜底拉取与 observer 结果按 key 去重");

    // DOM 摘要 / 元素信息 / 高亮：只读、脱敏、截断；无效选择器和找不到区分开。
    const dom = JSON.parse(JSON.stringify(capture.snapshotDom({ maxChars: 300, maxText: 100 })));
    assert.equal(dom.ok, true);
    assert.equal(dom.title, "Test Page");
    assert.ok(dom.url.includes("token=***") && !dom.url.includes("SECRET123") && !dom.url.includes("HASHTOKEN"), dom.url);
    assert.equal(dom.viewport.width, 393);
    assert.equal(dom.viewport.height, 825);
    assert.equal(dom.viewport.dpr, 2.75);
    assert.equal(dom.counts.elements, 321);
    assert.equal(dom.counts.scripts, 7);
    assert.equal(dom.counts.stylesheets, 3);
    assert.equal(dom.counts.images, 11);
    assert.equal(dom.counts.iframes, 1);
    assert.ok(dom.html.length <= 300, `html length=${dom.html.length}`);
    assert.equal(dom.htmlTruncated, true);
    assert.ok(dom.htmlLength > 10000);
    assert.ok(dom.text.length <= 100, `text length=${dom.text.length}`);
    assert.equal(dom.textTruncated, true);
    const el = JSON.parse(JSON.stringify(capture.describeElement("#login", { maxChars: 100 })));
    assert.equal(el.ok, true);
    assert.equal(el.tag, "button");
    assert.equal(el.id, "login");
    assert.deepEqual(el.classes, ["btn", "primary"]);
    assert.deepEqual(el.rect, { x: 10.5, y: 20, width: 120, height: 40 });
    assert.equal(el.computed.display, "inline-block");
    assert.equal(el.computed.backgroundColor, "rgb(255, 255, 255)");
    const dataUrlAttr = el.attributes.find((a) => a.name === "data-url");
    assert.ok(dataUrlAttr && dataUrlAttr.value.includes("token=***") && !dataUrlAttr.value.includes("SECRET123"), JSON.stringify(dataUrlAttr));
    assert.ok(!el.outerHTML.includes("SECRET123"), el.outerHTML);
    assert.ok(el.outerHTML.length <= 100, `outerHTML length=${el.outerHTML.length}`);
    assert.equal(el.outerHTMLTruncated, true);
    assert.equal(el.highlighted, false);
    assert.equal(capture.describeElement("#nope").reason, "not_found");
    assert.equal(capture.describeElement("[bad").reason, "invalid_selector");
    const hl = capture.describeElement("#login", { maxChars: 100, highlight: true });
    assert.equal(hl.highlighted, true);
    assert.ok(appended.length >= 1 && overlay && overlay.id === "zcode-debug-highlight", "高亮层要画出来");
    assert.equal(overlay.style.pointerEvents, "none");
    assert.equal(overlay.style.position, "fixed");
    assert.equal(overlay.attrs["data-zcode-debug-highlight"], "1");
    capture.snapshotDom({ maxChars: 100 });
    assert.equal(overlay, null, "下次 DOM 调用要清掉高亮");
    assert.ok(removed.length >= 1);

    // 分节清空：清控制台不能把网络也清掉。
    capture.clearSection("console");
    data = JSON.parse(capture.consoleData());
    assert.equal(data.console.length, 0);
    assert.equal(data.errors.length, 0);
    netData = JSON.parse(capture.networkData());
    assert.ok(netData.network.length > 0, "清控制台不能把网络缓冲也清了");
    capture.clearSection("network");
    netData = JSON.parse(capture.networkData());
    assert.equal(netData.network.length, 0);
    assert.equal(netData.resources.length, 0);

    // eval 的返回值序列化：正常值 / 截断 / undefined / 循环引用。
    const ev1 = JSON.parse(capture.serializeEval({ a: 1, b: "x" }, 8000));
    assert.equal(ev1.ok, true);
    assert.deepEqual(ev1.value, { a: 1, b: "x" });
    assert.equal(ev1.truncated, false);
    const ev2 = JSON.parse(capture.serializeEval({ big: "z".repeat(200) }, 50));
    assert.equal(ev2.ok, true);
    assert.equal(ev2.truncated, true);
    assert.equal(typeof ev2.value, "string");
    assert.ok(ev2.value.length <= 50, `eval value length=${ev2.value.length}`);
    const ev3 = JSON.parse(capture.serializeEval(undefined, 8000));
    assert.equal(ev3.ok, true);
    assert.equal(ev3.value, null);
    const circular = {};
    circular.self = circular;
    assert.equal(JSON.parse(capture.serializeEval(circular, 8000)).ok, false);

    // evalCall 的包装（函数体 + return；同步返回 Promise 要明确报不支持；异常变成 ok:false）。
    const evalHead = debugKt.indexOf("fun evalCall(");
    assert.ok(evalHead >= 0, "BrowserDebugScripts.kt 里找不到 fun evalCall()");
    const evalOpen = debugKt.indexOf('"""', evalHead);
    const evalClose = debugKt.indexOf('"""', evalOpen + 3);
    const evalTemplate = debugKt.slice(evalOpen + 3, evalClose);
    const fillEval = (code) => evalTemplate
      .replace("${code}", code)
      .replace("${maxChars.coerceIn(1, DiagnosticLimits.MAX_EVAL_CHARS)}", "8000");
    assert.ok(!fillEval("return 1;").includes("${"), "evalCall 的 Kotlin 模板没替换干净");
    assert.equal(JSON.parse(vm.runInNewContext(fillEval("return 41 + 1;"), sandbox)).value, 42);
    const evalThrow = JSON.parse(vm.runInNewContext(fillEval('throw new Error("boom");'), sandbox));
    assert.equal(evalThrow.ok, false);
    assert.match(evalThrow.error, /boom/);
    const evalPromise = JSON.parse(vm.runInNewContext(fillEval("return Promise.resolve(1);"), sandbox));
    assert.equal(evalPromise.ok, false);
    assert.match(evalPromise.error, /Promise|asynchronous/i);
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
  assert.deepEqual({ ...commandRest, args: cleanToolArgs(commandRest.args) }, { kind: "cmd", id: command.id, tool: "browser_open", args: { url: "https://example.com/" } });
  ui.socket.write(`${JSON.stringify({ kind: "result", id: command.id, ok: true, result: { url: "https://example.com/", title: "Example Domain" } })}\n`);
  const opened = await callOpen;
  assert.equal(opened.result.isError, false);
  assert.deepEqual(JSON.parse(opened.result.content[0].text), { url: "https://example.com/", title: "Example Domain" });
  // 1.7.8 第 2 轮验收：browser_open 的工作区相对路径按会话工作目录（本进程 cwd）解析成绝对路径再交给界面，
  // 与 read_document / document_screenshot 同一口径；带协议的地址、// 开头、绝对路径、file:// 原样转发，由界面按放行规则判定。
  for (const [index, [given, expected]] of [
    ["accept-test/web/ws-a.html", resolve(process.cwd(), "accept-test/web/ws-a.html")],
    ["./accept-test/web/ws-a.html", resolve(process.cwd(), "accept-test/web/ws-a.html")],
    ["  ./index.html  ", resolve(process.cwd(), "index.html")],
    ["https://example.com/a?b=1", "https://example.com/a?b=1"],
    ["http://127.0.0.1:5173/", "http://127.0.0.1:5173/"],
    ["about:blank", "about:blank"],
    ["//example.com/x", "//example.com/x"],
    ["/data/local/tmp/ws/index.html", "/data/local/tmp/ws/index.html"],
    ["file:///data/local/tmp/ws/index.html", "file:///data/local/tmp/ws/index.html"],
  ].entries()) {
    const call = request({ id: 150 + index, method: "tools/call", params: { name: "browser_open", arguments: { url: given } } });
    const cmd = await ui.next();
    assert.equal(cleanToolArgs(cmd.args).url, expected, `browser_open(${JSON.stringify(given)}) 应转成 ${expected}`);
    ui.socket.write(`${JSON.stringify({ kind: "result", id: cmd.id, ok: true, result: { url: expected, title: "x" } })}\n`);
    const reply = await call;
    assert.equal(reply.result.isError, false);
  }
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
  assert.deepEqual({ ...shotRest, args: cleanToolArgs(shotRest.args) }, { kind: "cmd", id: shot.id, tool: "browser_screenshot", args: {} });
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
  assert.deepEqual({ ...badShotRest, args: cleanToolArgs(badShotRest.args) }, { kind: "cmd", id: badShot.id, tool: "browser_screenshot", args: { fullPage: true } });
  ui.socket.write(`${JSON.stringify({ kind: "result", id: badShot.id, ok: false, error: { code: "renderer_unreachable", message: "the offscreen display did not come up" } })}\n`);
  const badShotReply = (await callBadShot).result;
  assert.equal(badShotReply.isError, true);
  assert.match(badShotReply.content[0].text, /renderer_unreachable.*offscreen display did not come up/);
  // 后台重新加载画的那一路：mode 和 captureMethod 都是 offscreen。一片图都压不到 150 KB 以内时 images 是空的，只有一段文字。
  const callOffscreenShot = request({ id: 33, method: "tools/call", params: { name: "browser_screenshot", arguments: { width: 768 } } });
  const offscreenShot = await ui.next();
  const { clientId: offscreenShotClientId, ...offscreenShotRest } = offscreenShot;
  assert.deepEqual({ ...offscreenShotRest, args: cleanToolArgs(offscreenShotRest.args) }, { kind: "cmd", id: offscreenShot.id, tool: "browser_screenshot", args: { width: 768 } });
  ui.socket.write(`${JSON.stringify({ kind: "result", id: offscreenShot.id, ok: true, result: { path: "/x/预览-20261215.png", width: 1536, height: 3225, mode: "offscreen", captureMethod: "offscreen", slices: 2, images: [] } })}\n`);
  const offscreenShotReply = (await callOffscreenShot).result;
  assert.equal(offscreenShotReply.isError, false);
  assert.deepEqual(offscreenShotReply.content, [{ type: "text", text: '{"path":"/x/预览-20261215.png","width":1536,"height":3225,"mode":"offscreen","captureMethod":"offscreen","slices":2}' }]);
  passed++;

  // 4d. 转文档（1.6.1）：参数原样送到界面进程，结果（文件路径、页数）原路回去；失败也说中文原因。
  const callDocPdf = request({ id: 41, method: "tools/call", params: { name: "document_pdf", arguments: { path: "/w/report.docx", pages: "1-2", paper: "letter" } } });
  const docPdf = await ui.next();
  const { clientId: docPdfClientId, ...docPdfRest } = docPdf;
  assert.deepEqual({ ...docPdfRest, args: cleanToolArgs(docPdfRest.args) }, { kind: "cmd", id: docPdf.id, tool: "document_pdf", args: { path: "/w/report.docx", pages: "1-2", paper: "letter" } });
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

  // 4e. 调试三件套 + browser_eval（1.7.4）：参数原样送到界面进程，结果原路回去。
  {
    const calls = [
      {
        id: 51, tool: "browser_console", args: { limit: 20, level: "error", clear: true },
        result: { url: "https://example.com/?token=***", entries: [{ seq: 1, time: 1, level: "error", kind: "exception", message: "boom", source: "https://example.com/app.js", line: 3, count: 1, origin: "script" }], errors: 1, dropped: 0, truncated: false, cleared: true },
      },
      {
        id: 52, tool: "browser_network", args: { limit: 10, filter: "failed" },
        result: { url: "https://example.com/", entries: [{ seq: 1, time: 2, kind: "fetch", method: "GET", url: "https://api.example.test/x", status: 500, ok: false, durationMs: 12, size: 0, error: null, requestHeaders: {}, responseHeaders: {} }], note: "响应体/请求体不采集；跨域 iframe/Worker 看不到", dropped: 0, truncated: false },
      },
      {
        id: 53, tool: "browser_dom", args: { selector: "#login", maxChars: 2000, highlight: true },
        result: { url: "https://example.com/", selector: "#login", ok: true, tag: "button", id: "login", classes: ["btn"], rect: { x: 1, y: 2, width: 3, height: 4 }, computed: { display: "inline-block" }, attributes: [{ name: "type", value: "submit" }], text: "Log in now", outerHTML: "<button>Log in now</button>", outerHTMLTruncated: false, highlighted: true },
      },
      {
        id: 54, tool: "browser_eval", args: { code: "return 1+1;", maxChars: 1000 },
        result: { url: "https://example.com/", ok: true, value: 2, truncated: false, error: null },
      },
    ];
    for (const item of calls) {
      const pending = request({ id: item.id, method: "tools/call", params: { name: item.tool, arguments: item.args } });
      const command = await ui.next();
      const { clientId: commandClientId2, ...rest } = command;
      assert.equal(commandClientId2, commandClientId, "同一个进程的命令 clientId 要一样");
      // P0-1：args 里额外带 browser-mcp 写入的内部桥上下文 __zcodeBrowserHostContext，工具自身参数原样不动。
      const { __zcodeBrowserHostContext, ...forwardedArgs } = command.args ?? {};
      assert.deepEqual({ ...rest, args: forwardedArgs }, { kind: "cmd", id: command.id, tool: item.tool, args: forwardedArgs });
      assert.ok(__zcodeBrowserHostContext && __zcodeBrowserHostContext.pid === mcp.pid, "内部桥上下文带 browser-mcp 自身 pid，供界面核对 /proc/<pid>/cwd");
      ui.socket.write(`${JSON.stringify({ kind: "result", id: command.id, ok: true, result: item.result })}\n`);
      const reply = (await pending).result;
      assert.equal(reply.isError, false);
      assert.deepEqual(JSON.parse(reply.content[0].text), item.result);
    }
    passed++;
  }

  // 4f. P0-1 可信工作区上下文传递：上游 _meta 透传；工具 arguments 里伪造同名上下文键必须被覆盖；两份 _meta 不一致标 metaConsistent=false。
  {
    const wsHint = process.cwd();
    const spoofed = { pid: 999999, workspacePath: "/forged", sessionId: "forged", metaConsistent: true };
    const pending = request({
      id: 61,
      method: "tools/call",
      params: {
        name: "browser_open",
        arguments: { url: "https://example.com/", __zcodeBrowserHostContext: spoofed },
        _meta: { workspace_path: wsHint, session_id: "sess-real-1", "com.zcode/request-context": { workspace_path: wsHint, session_id: "sess-real-1" } },
      },
    });
    const command = await ui.next();
    const ctx = command.args?.__zcodeBrowserHostContext;
    assert.ok(ctx, "桥命令 args 带 __zcodeBrowserHostContext");
    assert.equal(ctx.pid, mcp.pid, "模型在 arguments 里伪造 pid 被 browser-mcp 覆盖为真 pid");
    assert.equal(ctx.workspacePath, wsHint, "workspacePath 取自上游 _meta 而非工具 arguments");
    assert.equal(ctx.sessionId, "sess-real-1", "sessionId 取自上游 _meta");
    assert.equal(ctx.metaConsistent, true);
    assert.equal(command.args.url, "https://example.com/", "业务参数 url 不变");
    ui.socket.write(`${JSON.stringify({ kind: "result", id: command.id, ok: true, result: { url: "https://example.com/", title: "Example" } })}\n`);
    await pending;

    const badMetaPending = request({
      id: 62,
      method: "tools/call",
      params: {
        name: "browser_state",
        arguments: {},
        _meta: { workspace_path: "/a", session_id: "s1", "com.zcode/request-context": { workspace_path: "/b", session_id: "s1" } },
      },
    });
    const badCmd = await ui.next();
    assert.equal(badCmd.args.__zcodeBrowserHostContext.metaConsistent, false, "顶层与 request-context 的 workspace_path 不一致时 metaConsistent=false，界面失败关闭");
    ui.socket.write(`${JSON.stringify({ kind: "result", id: badCmd.id, ok: true, result: { url: "about:blank" } })}\n`);
    await badMetaPending;
    passed++;
  }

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
