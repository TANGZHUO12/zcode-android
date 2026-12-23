#!/usr/bin/env node
// 文档服务：一个 stdio 的 MCP 服务器。六个工具：读文档（read_document），写完之后的三种自检（docx_lint / xlsx_lint / pptx_lint），
// 和算 Excel 公式的两个（xlsx_calc 只算不写；xlsx_calc_write 算完把结果写回文件）。
//
// 为什么要单独一个服务、而不是改上游的 Read 工具：上游是另一个仓库，改它每次升级都要重放补丁；
// 走 MCP 只加几个工具，升级上游不受影响。工具少而稳：工具前缀越稳，越不容易打掉模型的缓存。
// 自检那三个是 1.5.9 加的（用户 2026-12-08 定：写完 Word / Excel / PPT 要能自己查一遍），实现在 lint.mjs。
// 算公式那两个是 1.6.8 加的（用户 2026-12-15 定）：拆成两个，是因为 xlsx_calc_write 会就地改用户的文件，每次都要用户确认；
// 实现在 calc.mjs，计算放在 worker 线程里（calc-worker.cjs）。
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 2.0 消息。只实现 initialize / ping / tools/list / tools/call。
// 这个文件里不许有 console.log，也不许在 reply() 之外往 process.stdout 写东西：stdout 是协议通道，混进一行不是 JSON-RPC 的
// 内容，ZCode 那边就断了。诊断信息一律走 stderr。
import { randomBytes } from "node:crypto";
import { chmodSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Worker } from "node:worker_threads";
import { readDocument, SUPPORTED } from "./index.mjs";
import { readErrorText } from "./errors.mjs";
import { lintDocument } from "./lint.mjs";
import { LIMITS } from "./limits.mjs";
import { formatCalcReport } from "./calc.mjs";

const READ_TOOL = {
  name: "read_document",
  description:
    "读文档正文并转成文字：docx / xlsx / pptx / pdf / rtf / odt / epub，以及 GBK/GB18030 编码的 txt、csv 等纯文本（md / markdown、json、jsonl、ini / conf、htm、srt、vtt 也行）。" +
    "读普通文本用 Read；要读这些格式、或 Read 读出来是乱码时用这个。" +
    "大文档先 mode=outline 看结构，再用 pages / sheet / slide / range 分页读。" +
    "图片文件（png / jpg / jpeg / webp / gif / bmp）：小的把图随结果一起发给你；太大的会提示改用 document_screenshot。" +
    "其它图片格式（HEIC / AVIF / TIFF / PSD / SVG / 相机 RAW / PS / EPS 等）：HEIC / AVIF 先用 media 的 image_convert 转成 JPEG / PNG；TIFF / PSD / SVG / 相机 RAW / PS / EPS 等内置做不到的，用户装了外置 ImageMagick 时按 cli-imagemagick 技能转换后再读，没装就如实说明。统一 PDF 路由：直接看 PDF 页用 document_screenshot；要工作区 PNG/JPEG/PPM 文件优先在模型 shell 里用内置 bionic pdftoppm（随 App 自带、不占 17 个外置工具名额、不在 zc-tool builtin：在工作区 mkdir -p .zcode/artifacts/poppler 后运行 pdftoppm -png -r 150 -f 页码 -l 页码 输入.pdf .zcode/artifacts/poppler/page，JPEG 用 -jpeg、PPM 不加格式开关，产物再交给本工具；单次最多 50 页，stdout 一次一页）；文字/页数用本工具（默认模式读正文、mode=outline 看页数）或 pdftotext / pdfinfo。外置 ImageMagick 只接 PS / EPS（PS / EPS 按 cli-imagemagick + Ghostscript）或已转出 PDF 页面图的复杂后处理。" +
    "文档工具不会自动调内置命令行或外置工具（没有做桥）：跨工具交接推荐把产物落成当前工作区普通文件再交给本工具。" +
    "本工具与 docx_lint / xlsx_lint / pptx_lint（以及 xlsx_calc）都没有固定四根限制，path 按进程继承的 file-guard 文件访问范围与秘密/受保护目录规则判定（如 files/cli-home 等秘密根由秘密规则拒读）；" +
    "固定四个可读根（当前工作区、Download、Android/data/<包名>/files、Android/obb/<包名>，不随整个存储放宽）只属于 document_screenshot / document_pdf，$TMPDIR、工具家、App 主目录不在那四根之内。" +
    "PDF 里没有文字层的页（扫描页、纯图片）会在第一行列出页码：那些页读不出字（这里没有 OCR），能看图的模型用 document_screenshot 的 page 参数逐页看。",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "文件的路径：工作区里的文件可以写相对路径（按当前项目目录解析），也可以写绝对路径（不设固定四根白名单；可读范围按继承的 file-guard 文件访问范围与秘密/受保护目录规则判定）" },
      pages: { type: "string", description: "页码范围，如 \"1-10\"：PDF、epub 的页/章都认；默认前 10 页" },
      sheet: { type: "string", description: "xlsx：工作表名或序号（从 1 起）。不给就读第一张，并列出所有表名" },
      slide: { type: "string", description: "pptx：幻灯片范围，如 \"1-10\"；默认前 10 页" },
      range: { type: "string", description: "txt/csv/rtf 行范围（\"100-200\"）；xlsx 单元格范围（\"A1:H50\"）" },
      maxChars: { type: "number", description: "最多返回多少字，默认 204800" },
      mode: { type: "string", enum: ["auto", "info", "outline"], description: "auto 读正文；info 只看文件信息；outline 只给结构/页数/表名" },
    },
    required: ["path"],
  },
};

/** 自检的三个工具：查的东西一样，只是格式不同。 */
function lintTool(kind, label, checks) {
  return {
    name: `${kind}_lint`,
    description:
      `自检一份 ${label} 文档：写完、交给用户之前跑一遍，拿回「必须改」和「建议改」的清单。` +
      "查结构完整性（能不能正常打开、部件和关系对不对、XML 合不合法）和几类最常见的排版问题" + checks +
      "。查的是能从文件里确定的东西，不评价内容写得好不好；不做渲染（要看效果用 document_screenshot）。",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: `文档的路径：工作区里的文件可以写相对路径（按当前项目目录解析），也可以写绝对路径（不设固定四根白名单；可读范围按继承的 file-guard 与秘密/受保护目录规则判定，只认 .${kind}）` } },
      required: ["path"],
    },
  };
}

/** 算 Excel 公式的两个工具：参数一样，区别只在写不写文件。 */
function calcTool({ name, description }) {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "xlsx 文件的路径：工作区里的文件可以写相对路径（按当前项目目录解析），也可以写绝对路径（不设固定四根白名单；可读范围按继承的 file-guard 与秘密/受保护目录规则判定；写回时还需满足写规则）。只认 .xlsx" },
        sheet: { type: "string", description: "只列这张工作表的结果（表名或从 1 起的序号）。别的表照算，因为可能被引用到" },
        maxRows: { type: "number", description: `最多列多少格的结果，默认 ${LIMITS.calcDefaultRows}，上限 ${LIMITS.calcMaxRows}` },
        timeoutMs: { type: "number", description: `最多算多久（毫秒），默认 ${LIMITS.calcTimeoutMs}，上限 ${LIMITS.calcMaxTimeoutMs}` },
      },
      required: ["path"],
    },
  };
}

const CALC_TOOL = calcTool({
  name: "xlsx_calc",
  description:
    "把一份 Excel（.xlsx）里的公式算一遍，只算、不写文件：回每格的结果、错误值（#DIV/0!、#REF!、#VALUE! 这些）、" +
    "这里没有的函数（XLOOKUP、INDIRECT、LET 等）、没算出结果的（循环引用这些）。写完带公式的 Excel 之后调它核对数字；排查 #REF! 时也用它。" +
    "只算还没有缓存值的公式：Excel / WPS 存过的文件里已有的缓存值不重算，以文件里的为准（read_document 读到的就是那些数）。" +
    "支持跨表引用、定义名称、共享公式和 450 多个函数；不支持数组常量 {…}、多格数组公式、动态数组（结果只落在第一格）、宏。" +
    "算不了的格子原样留着，Excel / WPS 打开照常能算。要让这些结果出现在文件里（read_document、截图、Python 的 data_only=True 都能看到数），用 xlsx_calc_write。",
});

const CALC_WRITE_TOOL = calcTool({
  name: "xlsx_calc_write",
  description:
    "把一份 Excel（.xlsx）里还没有缓存值的公式算一遍，把结果作为缓存值写回这个文件（就地改，每次调用都要用户确认）。" +
    "只补没有缓存值的公式格：Excel / WPS 存过的文件里原有的缓存值一律不碰、不重算、不覆盖（这一版不开放全部重算）。" +
    "文件里别的内容一个字节都不变（图表、样式、批注、列宽、条件格式都还在），只改那几个格子的值。" +
    "写回前会核对文件在计算期间没被改过（大小、修改时间），变了就放弃；先写同目录的临时文件、算完再原子替换，写不进去就整件事失败、原文件不动。" +
    "用了这里没有的函数、或者算不出的格子原样留着。只认 .xlsx（带宏的 .xlsm 不改）。" +
    "典型用法：openpyxl 这类库写出来的公式格没有缓存值，补上之后不重算就能看到数。",
});

const TOOLS = [
  READ_TOOL,
  lintTool("docx", "Word", "（表格和图片超出页宽、空段落、目录、中文字体、占位符）"),
  lintTool("xlsx", "Excel", "（错误值、合并单元格重叠、列宽、冻结表头、字体、占位符、公式）"),
  lintTool("pptx", "PPT", "（占位符没替换、文字溢出文本框、页面比例、中文字体、空页）"),
  CALC_TOOL,
  CALC_WRITE_TOOL,
];

/** 出错时回给模型的半句话，按工具分。 */
const ERROR_ACTION = {
  read_document: "读不了这个文档",
  xlsx_calc: "没法计算这份 Excel",
  xlsx_calc_write: "没法计算并写回这份 Excel",
};

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

async function call(args) {
  const target = String(args?.path ?? "").trim();
  if (target === "") throw new Error("缺少 path 参数");
  const file = resolve(target);
  const options = {
    pages: typeof args?.pages === "string" ? args.pages : undefined,
    sheet: args?.sheet === undefined ? undefined : String(args.sheet),
    slide: typeof args?.slide === "string" ? args.slide : undefined,
    range: typeof args?.range === "string" ? args.range : undefined,
    maxChars: typeof args?.maxChars === "number" ? args.maxChars : undefined,
    mode: typeof args?.mode === "string" ? args.mode : "auto",
  };
  const result = await readDocument(file, options);
  return result;
}

// ── 算公式：起 worker、等结果、（要写回的话）rename ───────────────────────────

const WORKER = join(import.meta.dirname, "calc-worker.cjs");

/** 同一时刻只算一个：计算吃内存（几千行的表峰值 300 MB 上下），两个一起算容易把设备顶爆。 */
let calcBusy = false;

/**
 * 在 worker 里算。到点 terminate，worker 的内存当场还回去。
 * stdout: true / stderr: true：worker 的 stdout、stderr 都不自动接到父进程上（不给的话默认 stdout 是接着的）。
 * 协议走父进程的 stdout，worker 里不管是引擎还是别的代码往 stdout 写了什么，都只会出现在 worker.stdout 这条管子里，
 * 到不了协议通道。这里只数它写了几行（记进报告，正常应该一直是 0），stderr 留最后一段，出错时附在报错里。
 */
function calculateInWorker(input, timeoutMs) {
  return new Promise((resolvePromise, rejectPromise) => {
    const started = performance.now();
    let worker;
    try {
      worker = new Worker(WORKER, {
        workerData: input,
        stdout: true,
        stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: LIMITS.calcMemoryMb, maxYoungGenerationSizeMb: 32, stackSizeMb: LIMITS.calcStackMb },
      });
    } catch (error) {
      rejectPromise(new Error(`起不了计算线程：${error.message}`));
      return;
    }
    let settled = false;
    let noise = 0;
    let stderr = "";
    // 管子里没人读的话 worker 写多了会卡住，所以照常消费，只是不往别处转。
    worker.stdout.on("data", (chunk) => {
      noise += chunk.toString("utf8").split("\n").filter((line) => line.trim() !== "").length;
    });
    worker.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-2000);
    });
    const finish = (action) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().finally(action);
    };
    const timer = setTimeout(() => {
      finish(() => {
        rejectPromise(
          new Error(
            `算到 ${Math.round(timeoutMs / 1000)} 秒还没完，已停止。公式太重（很多格都引用很大的范围，整列的 AVERAGE / MAX / COUNT 尤其慢）或者表太大：` +
              "让用户在 Excel / WPS 里打开让它算，或者把表拆小一点再试",
          ),
        );
      });
    }, timeoutMs);
    worker.on("message", (message) => {
      finish(() => {
        if (!message || typeof message !== "object" || !message.ok) {
          rejectPromise(new Error(message && message.error ? String(message.error) : "计算线程没有给出结果"));
          return;
        }
        resolvePromise({ ...message.report, wallMs: performance.now() - started, workerNoise: noise, workerStderr: stderr });
      });
    });
    worker.on("error", (error) => {
      finish(() => {
        const outOfMemory = error && error.code === "ERR_WORKER_OUT_OF_MEMORY";
        const detail = stderr.trim() ? `\n${stderr.trim().split("\n").slice(-4).join("\n").slice(-600)}` : "";
        rejectPromise(
          new Error(
            outOfMemory
              ? `内存超过上限（${LIMITS.calcMemoryMb} MB）：表太大，这里算不了。让用户在 Excel / WPS 里打开让它算${detail}`
              : `计算线程出错：${error && error.message ? error.message : error}${detail}`,
          ),
        );
      });
    });
    worker.on("exit", (code) => {
      // 正常路径是先收到 message、这里 finish 已经做过；走到下面的只有 worker 自己退了、又没回结果的情形。
      finish(() => rejectPromise(new Error(`计算线程退出了（码 ${code}），没有给出结果${stderr.trim() ? `：${stderr.trim().split("\n").slice(-2).join(" ").slice(-300)}` : ""}`)));
    });
  });
}

function statInfo(file) {
  let info;
  try {
    info = statSync(file);
  } catch {
    throw new Error(`找不到文件：${file}`);
  }
  if (!info.isFile()) throw new Error(`不是一个文件：${file}`);
  return info;
}

/** xlsx_calc / xlsx_calc_write：校验参数 → 在 worker 里算 →（写回的话）核对文件没被改过再 rename。返回给模型看的那段话。 */
async function runCalc(write, args) {
  if (calcBusy) throw new Error("正在算另一份 Excel，等它算完再调这一个");
  const target = String(args?.path ?? "").trim();
  if (target === "") throw new Error("缺少 path 参数");
  const file = resolve(target);
  if (!/\.xlsx$/i.test(file)) throw new Error("只支持 .xlsx（.xls 请另存为 .xlsx；带宏的 .xlsm 这里不改）");
  const info = statInfo(file);
  if (info.size === 0) throw new Error(`这个文件是空的：${file}`);
  if (info.size > LIMITS.maxFileBytes) {
    throw new Error(`文件有 ${(info.size / 1048576).toFixed(0)} MB，超过能处理的上限（${LIMITS.maxFileBytes / 1048576} MB）`);
  }
  const sheet = ["string", "number"].includes(typeof args?.sheet) ? String(args.sheet) : null;
  const maxRows = Math.min(LIMITS.calcMaxRows, Math.max(1, Math.floor(Number(args?.maxRows)) || LIMITS.calcDefaultRows));
  const timeoutMs = Math.min(LIMITS.calcMaxTimeoutMs, Math.max(1000, Math.floor(Number(args?.timeoutMs)) || LIMITS.calcTimeoutMs));

  calcBusy = true;
  // 写回只认「原文件旁边的临时文件」，算完由这里 rename 过去：不接收调用方给的输出路径，写不到别处。
  // 名字以点开头：放在下载文件夹里时，临时文件不会被相册和文件索引收进去。
  let tempOut = write ? join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`) : null;
  try {
    const report = await calculateInWorker({ file, tempOut, sheet, maxRows }, timeoutMs);
    report.note = "";
    if (write && report.wrote) {
      // 算的这一会儿文件要是被别的程序改过（大小或修改时间变了），就放弃：免得把人家刚存的内容盖掉。
      const now = statInfo(file);
      if (now.size !== info.size || now.mtimeMs !== info.mtimeMs) {
        report.note = "计算期间这个文件被别的程序改过（大小或修改时间变了），这次没有写回，免得盖掉刚存的内容。重新调一次就是按新文件算";
      } else {
        try {
          chmodSync(tempOut, info.mode & 0o777); // 尽量沿用原来的权限；有的存储上改不了，不影响
        } catch {}
        // 同一个目录里的 rename 是原子的：要么整个换上，要么还是原来的文件。
        renameSync(tempOut, file);
        tempOut = null;
      }
    }
    const text = formatCalcReport(report, { write });
    const clipped = clipCalc(text);
    return clipped === text ? text : `${clipped}\n\n（结果太长，已经截断：把 maxRows 调小，或者用 sheet 只看一张表）`;
  } finally {
    calcBusy = false;
    if (tempOut) rmSync(tempOut, { force: true });
  }
}

/** 报告太长时截到上限，尽量切在行尾。 */
function clipCalc(text) {
  if (text.length <= LIMITS.maxChars) return text;
  const cut = text.slice(0, LIMITS.maxChars);
  const lastBreak = cut.lastIndexOf("\n");
  return lastBreak > LIMITS.maxChars * 0.8 ? cut.slice(0, lastBreak) : cut;
}

async function onMessage(message) {
  if (message.id === undefined || message.id === null) return; // 通知：不用回
  const { id, method, params } = message;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "zcode-documents", version: "1.0.0" },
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
    const name = params?.name;
    if (!TOOLS.some((item) => item.name === name)) {
      replyError(id, -32602, `unknown tool: ${name}（只有 ${TOOLS.map((item) => item.name).join(" / ")}）`);
      return;
    }
    try {
      if (name === "read_document") {
        const result = await call(params?.arguments ?? {});
        // 图片排在文字前面（和浏览器截图那条路一样）：有的服务商要求工具结果里的图片不能排在文字后面。
        const content = [];
        if (result.image) content.push({ type: "image", data: result.image.data, mimeType: result.image.mimeType });
        content.push({ type: "text", text: result.text });
        reply(id, { content, isError: false });
      } else if (name === "xlsx_calc" || name === "xlsx_calc_write") {
        reply(id, { content: [{ type: "text", text: await runCalc(name === "xlsx_calc_write", params?.arguments ?? {}) }], isError: false });
      } else {
        const target = String(params?.arguments?.path ?? "").trim();
        if (target === "") throw new Error("缺少 path 参数");
        const report = lintDocument(resolve(target));
        reply(id, { content: [{ type: "text", text: report.text }], isError: false });
      }
    } catch (error) {
      reply(id, { content: [{ type: "text", text: `${ERROR_ACTION[name] ?? "没法自检这个文档"}：${readErrorText(error, name === "xlsx_calc_write" ? "改" : "读")}` }], isError: true });
    }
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
    process.stderr.write(`documents-mcp: ${error && error.stack ? error.stack : error}\n`);
  });
});
process.stderr.write(`documents-mcp: ready (${SUPPORTED.length} formats, ${TOOLS.length} tools)\n`);
