#!/usr/bin/env node
// 内置浏览器的工具服务：一个 stdio 的 MCP 服务器，十三个工具。
//   browser_open / browser_read / browser_click / browser_type / browser_scroll / browser_state：从 1.0 起就有
//   browser_pdf：1.4.2 加的，把当前页面转成 PDF 文件。参数照 Chrome 的打印框（format / landscape / scale / pages / margins）。
//   browser_screenshot：竖屏版（1.5.3）加的，把当前页面画成一张图给模型看（面板没显示时走离屏渲染，见下面）。
//   browser_navigate / browser_wait / browser_tabs：1.5.8 加的——后退前进刷新、等页面里的元素、标签页。
//   document_screenshot：1.5.9 加的、1.6.0 扩到任意页和图片——把文档的一页画成图给模型看。
//   document_pdf：1.6.1 加的——把一份文档（PDF / Word / Excel / PPT）或一张图片转成 PDF 文件。
//
// 标签页（1.5.8，用户 2026-12-08 提的「总是重复加载、会被占用」）：浏览器里最多同时开两个标签，用户开的是用户的，
// 模型开的是模型的。这个进程启动时生成一个 clientId（任务里每个 MCP 进程各一个），随每条命令带给界面：
// 界面靠它记住「这个任务当前在用哪个标签」，并且不让模型关掉、切走用户的页面。
//
// 面板工具条上的「截图」「录屏」按钮还是只给用户用，这里没有；模型要看画面用自己的 browser_screenshot
// （用户 2026-12-07 要求：模型要能自己看到页面的画面）。
//
// browser_screenshot 的结果里带 `images`：界面进程把压好的 JPEG（base64）放在结果里，这里把它拆成 MCP 的图片内容，
// **排在文字前面**——上游会直接把图片给模型看（200KB 以内的），而且图片必须在最前面，后面跟一个文字说明
// （文字领先后面的图会被有的网关丢掉）。文字里只留 JSON 的其余部分，不把一大串 base64 打给模型看。
// 其余的部分原样带过去，其中 `mode`（visible / offscreen）说的是截的哪一个页面，`captureMethod`（pixelCopy / capturePicture / offscreen）
// 说是图怎么取到的（1.6.8 加的，值和界面里 BrowserCapturePlan 的 CAPTURE_* 三个常量一致）。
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
import { isAbsolute, resolve } from "node:path";

/** 每个工具最多等多久：桥那边有自己的超时（比这里短），这里再留出回传的余量。转 PDF、整页截图要先把整页滚一遍截下来，转文档要一页一页画，单独放宽。 */
const TOOL_TIMEOUT_MS = { browser_pdf: 90_000, browser_screenshot: 65_000, browser_wait: 75_000, document_pdf: 185_000 };
const DEFAULT_TOOL_TIMEOUT_MS = 40_000;

const TOOLS = [
  {
    name: "browser_open",
    description:
      "在 App 的内置浏览器里打开一个网址，等页面加载完。打开的是你自己那个标签里的页面：用户正在看自己的页面时不会被切走，" +
      "浏览器面板没开时会自动展开。同一个网站要开好几个页面时，先用 browser_tabs 看一眼，已有的就接着用，不要每次都新开。" +
      "本地开发服务器（http://127.0.0.1:<端口>）也可以打开；Python / PHP / ASP.NET Core 起的本地服务按各自随行技能（cli-python / cli-php / cli-dotnet）。",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "要打开的网址（http / https 都可以，公网网站优先用 https；本地开发服务器 http://127.0.0.1:<端口> 也行）；或者工作区里 HTML 文件的绝对路径" },
        newTab: { type: "boolean", description: "新开一个你自己的标签页来打开（默认在当前标签里打开）。标签页总数有上限，开不了会回 too_many_tabs" },
      },
      required: ["url"],
    },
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
    description: "当前页面的地址、标题，能不能后退 / 前进；页面打不开时这里写着原因（lastError，比如 HTTP 404）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_pdf",
    description:
      "把当前页面转成 PDF 文件存下来（整页，按纸张分页），回文件路径和页数。网页太长、要保存或分享、要打印时用。" +
      "PDF 的每一页是一张画面：版面和屏幕上一样，但文字不能选中。涂鸦zcode 要在前台（浏览器面板关着时会自动展开）。" +
      "用户正在看自己的页面时转不了（会报错），这时改用 browser_screenshot，或请用户打开浏览器面板。" +
      "页面特别长（超过 30 屏）时只截前一段，结果里 truncated 是 true。",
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
  {
    name: "browser_screenshot",
    description:
      "把内置浏览器里当前页面画成一张图：图直接随结果给你看，同时存成 PNG（回文件路径）。" +
      "要检查版面、图片、图表、样式，或者确认自己做的网页长什么样时用——browser_read 只能读文字，看不到样子。" +
      "你这个标签正显示在面板上时，截的就是你现在操作的这个页面（点过、填过的状态都在）；" +
      "没有显示出来时（用户在看自己的页面、面板关着、App 在后台），不会去抢屏幕，而是在后台把这个地址重新加载画一遍" +
      "（结果里 mode 是 offscreen：页面里操作过的状态不会保留，视口宽度可以用 width 定）。" +
      // 1.6.8：结果里的 captureMethod。面板显示着也可能拷不到窗口（退到软件绘制，WebGL 是空的），以前这一步是悄悄发生的；
      // 3D 页面、要带着操作过的状态看的页面，得在面板显示着时截。
      "结果里的 captureMethod 写明这张图是怎么取到的：pixelCopy 是面板上现在的画面（WebGL、视频都在）；" +
      "capturePicture 是面板显示着但拷不出来、退到了软件绘制，WebGL 和视频的区域会是空白；offscreen 是后台重新加载画的。" +
      "3D（WebGL）页面、要带着操作过的状态看的页面，请用户把浏览器面板打开、显示着你的标签，再截。",
    inputSchema: {
      type: "object",
      properties: {
        fullPage: { type: "boolean", description: "截整页（从上到下的长图），默认只截看得见的一屏。长图会切成几片发给你，只发前 3 片，整张在文件里；页面特别长（超过 30 屏）时只截前一段，结果里 truncated 是 true" },
        width: { type: "number", description: "只在后台重新加载画的时候有用：视口多宽（CSS 像素），默认 393，范围 320–960" },
      },
    },
  },
  {
    name: "browser_navigate",
    description: "在当前的标签页里后退、前进、刷新。",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["back", "forward", "reload"] } }, required: ["action"] },
  },
  {
    name: "browser_wait",
    description:
      "等页面上出现某个元素或者某段文字，等到了再回页面现在的样子。点了按钮以后页面是异步更新的，这时候用它，不要死等固定的时间。" +
      "到时间还没等到也不报错，回 ok: false。",
    inputSchema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "等哪个元素（CSS 选择器）" },
        text: { type: "string", description: "等页面文字里出现哪一段" },
        timeoutMs: { type: "number", description: "最多等多久（毫秒），默认 10000，最长 60000" },
      },
    },
  },
  {
    name: "browser_tabs",
    description:
      "管理浏览器标签页：列出现在开着哪些（包括用户的）、新开一个自己的、关掉自己的一个、切换自己当前用的那个。" +
      "你只能动自己开的标签：关不掉、也切不了用户的页面（会回 not_owned）。其它工具都落在「你当前用的那个标签」上。只剩一个标签时关不掉（会报错）。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "new", "close", "activate"] },
        tabId: { type: "string", description: "close / activate 要动的标签（browser_tabs list 给出的 tabId）；不给就是当前用的那个" },
      },
      required: ["action"],
    },
  },
  // 1.5.9：把一份文档画成图（它不碰网页、也不碰标签页，借这条桥只是因为只有界面进程才有 WebView）。
  // 1.6.0：可以指定页，也能看图片文件。
  {
    name: "document_screenshot",
    description:
      "把一份文档的一页画成图，直接发给你看：PDF、Word（.docx）、Excel（.xlsx）、PPT（.pptx），也能看图片文件（png / jpg / jpeg / webp / gif / bmp）。" +
      "写完文档、想确认版面对不对时用；read_document 说哪几页「没有文字层」时，用 page 逐页看那些页；read_document 说图片太大时，也用它看。" +
      "page：PDF 是页码、PPT 是第几张幻灯片、Excel 是第几张工作表、Word 是第几页（按文档里的分页标记切，和 Word 里显示的页码可能不同）；不给就是第一页。一次只画一页，要看几页就多调几次。" +
      "旧版 Office 格式（.doc / .xls / .ppt）画不出来，先让用户另存为新格式。" +
      "其它图片格式（HEIC / AVIF / TIFF / PSD / SVG / PS / EPS 等）先按 media / cli-imagemagick 的指路转成 png / jpg 再读；需要把 PDF 页面或 PS / EPS 转成图片时，装了外置 ImageMagick 就按 cli-imagemagick（它带的 Ghostscript）转成 PNG / JPEG。" +
      "图存成 PNG（path），同一张图随结果给你看。只读工作区和下载文件夹里的文件。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "文档或图片的路径：工作区里的文件可以用相对路径（和 read_document 一样），下载文件夹里的写绝对路径" },
        page: { type: "integer", description: "看第几页（从 1 起）：PDF 的页码、PPT 的幻灯片号、Excel 的工作表序号、Word 的第几页（按分页标记切）；不给就是第一页" },
        width: { type: "number", description: "画面宽度（CSS 像素），默认 960，范围 240–960；窄屏文档用 393 更像手机上看到的" },
      },
      required: ["path"],
    },
  },
  // 1.6.1：把一份文档（或一张图片）转成 PDF 文件。和 document_screenshot 一样借这条桥，但不碰网页和标签页。
  {
    name: "document_pdf",
    description:
      "把一份文档转成 PDF 文件存下来：PDF、Word（.docx）、Excel（.xlsx）、PPT（.pptx），也能把图片（png / jpg / jpeg / webp / gif / bmp）转成一页 PDF。" +
      "整份文档按纸张一页一页排好，回文件路径、页数、总页数。写完文档要交付 PDF、把扫描件或图片打包、要打印时用它。" +
      "PDF 的每一页是一张画面：版面和「查看」面板里看到的一样，但文字不能选中、也不能搜索（要文字用 read_document）。" +
      "一次最多转 200 页，超过就用 pages 分几段转。Excel 每张表只转前 2000 行 × 64 列（再多会截断），Word 按文档里的分页标记分页（没有分页标记的长文可能整篇算一页）。" +
      "旧版 Office 格式（.doc / .xls / .ppt）转不了，先让用户另存为新格式。" +
      "其它图片格式（HEIC / AVIF / TIFF / PSD / SVG / PS / EPS 等）先按 media / cli-imagemagick 的指路转成 png / jpg 再转；需要把 PDF 页面或 PS / EPS 转成图片时，装了外置 ImageMagick 就按 cli-imagemagick（它带的 Ghostscript）转成 PNG / JPEG。" +
      "产物存在当前会话的 .zcode/artifacts/<会话ID>/ 里（没有会话时在 App 专属的下载目录）。只读工作区和下载文件夹里的文件。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "文档或图片的路径：工作区里的文件可以用相对路径（和 read_document 一样），下载文件夹里的写绝对路径" },
        paper: { type: "string", enum: ["a4", "letter"], description: "纸张，默认 a4（不认识的当 a4）" },
        landscape: { type: "boolean", description: "横版，默认竖版" },
        scale: { type: "number", description: "缩放，默认 1（0.5–2）：小于 1 一页装更多内容（Excel 列多时有用），大于 1 放大、页数变多" },
        pages: { type: "string", description: "只转哪几页，写法和 Chrome 一样：「1-3」「2」「1,3,5-7」；不给是全部" },
        quality: { type: "number", description: "画面清晰度 1–3，默认 2：越大越清楚、也越慢" },
      },
      required: ["path"],
    },
  },
];

const port = Number(process.env.ZCODE_BROWSER_BRIDGE_PORT || 0);
const token = process.env.ZCODE_BROWSER_BRIDGE_TOKEN || "";
/** 这个进程的身份：界面靠它记住「这个任务当前在用哪个标签」，也靠它不让模型动用户的标签。 */
const clientId = randomUUID();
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
    socket.once("connect", () => send({ kind: "hello", role: "mcp", token, clientId }));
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
  // 文档工具的相对路径按当前项目目录解析——和 read_document 一样（它用 resolve()，相对当前工作目录）。
  // 以前这两个工具只认绝对路径：同一个文件 read_document 能读、document_screenshot 却说找不到（2026-12-11 用户实测）。
  if ((tool === "document_screenshot" || tool === "document_pdf") && typeof args.path === "string" && args.path.trim() && !isAbsolute(args.path.trim())) {
    args.path = resolve(process.cwd(), args.path.trim());
  }
  const id = randomUUID();
  const timeoutMs = TOOL_TIMEOUT_MS[tool] ?? DEFAULT_TOOL_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve({ ok: false, error: { code: "timeout", message: `${tool} did not finish within ${timeoutMs / 1000} s`, sideEffect: "uncertain" } });
    }, timeoutMs);
    waiting.set(id, { resolve, timer });
    send({ kind: "cmd", id, tool, args, clientId });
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
      serverInfo: { name: "zcode-browser", version: "1.3.0" },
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
    if (!outcome.ok) {
      reply(id, { content: [{ type: "text", text: `内置浏览器没法完成这个操作（${outcome.error.code}）：${outcome.error.message}` }], isError: true });
      return;
    }
    // 结果里带的图（browser_screenshot）：拆成 MCP 的图片内容排在前面，文字放最后；文字里不再重复那一大串 base64。
    const { images, ...rest } = outcome.result;
    const pictures = Array.isArray(images)
      ? images.filter((image) => image && typeof image.data === "string" && typeof image.mime === "string").map((image) => ({ type: "image", data: image.data, mimeType: image.mime }))
      : [];
    reply(id, { content: [...pictures, { type: "text", text: JSON.stringify(rest) }], isError: false });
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
