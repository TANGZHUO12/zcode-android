#!/usr/bin/env node
// 文档服务：一个 stdio 的 MCP 服务器。四个工具：读文档（read_document），和写完之后的三种自检（docx_lint / xlsx_lint / pptx_lint）。
//
// 为什么要单独一个服务、而不是改上游的 Read 工具：上游是另一个仓库，改它每次升级都要重放补丁；
// 走 MCP 只加几个工具，升级上游不受影响。工具少而稳：工具前缀越稳，越不容易打掉模型的缓存。
// 自检那三个是 1.5.9 加的（用户 2026-12-08 定：写完 Word / Excel / PPT 要能自己查一遍），实现在 lint.mjs。
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 2.0 消息。只实现 initialize / ping / tools/list / tools/call。
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { readDocument, SUPPORTED } from "./index.mjs";
import { readErrorText } from "./errors.mjs";
import { lintDocument } from "./lint.mjs";

const READ_TOOL = {
  name: "read_document",
  description:
    "读文档正文并转成文字：docx / xlsx / pptx / pdf / rtf / odt / epub，以及 GBK/GB18030 编码的 txt、csv 等纯文本（md / markdown、json、jsonl、ini / conf、htm、srt、vtt 也行）。" +
    "读普通文本用 Read；要读这些格式、或 Read 读出来是乱码时用这个。" +
    "大文档先 mode=outline 看结构，再用 pages / sheet / slide / range 分页读。" +
    "图片文件（png / jpg / jpeg / webp / gif / bmp）：小的把图随结果一起发给你；太大的会提示改用 document_screenshot。" +
    "PDF 里没有文字层的页（扫描页、纯图片）会在第一行列出页码：那些页读不出字（这里没有 OCR），能看图的模型用 document_screenshot 的 page 参数逐页看。",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "文件的绝对路径（工作区或 Download 里）" },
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
      properties: { path: { type: "string", description: `文档的绝对路径（工作区或下载文件夹里的 .${kind}）` } },
      required: ["path"],
    },
  };
}

const TOOLS = [
  READ_TOOL,
  lintTool("docx", "Word", "（表格和图片超出页宽、空段落、目录、中文字体、占位符）"),
  lintTool("xlsx", "Excel", "（错误值、合并单元格重叠、列宽、冻结表头、字体、占位符、公式）"),
  lintTool("pptx", "PPT", "（占位符没替换、文字溢出文本框、页面比例、中文字体、空页）"),
];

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
      } else {
        const target = String(params?.arguments?.path ?? "").trim();
        if (target === "") throw new Error("缺少 path 参数");
        const report = lintDocument(resolve(target));
        reply(id, { content: [{ type: "text", text: report.text }], isError: false });
      }
    } catch (error) {
      const action = name === "read_document" ? "读不了这个文档" : "没法自检这个文档";
      reply(id, { content: [{ type: "text", text: `${action}：${readErrorText(error)}` }], isError: true });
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
