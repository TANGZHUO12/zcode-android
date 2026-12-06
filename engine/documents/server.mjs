#!/usr/bin/env node
// 文档读取服务：一个 stdio 的 MCP 服务器，只暴露一个工具 read_document。
//
// 为什么要单独一个服务、而不是改上游的 Read 工具：上游是另一个仓库，改它每次升级都要重放补丁；
// 走 MCP 只加一个工具，升级上游不受影响。工具只有这一个——模型只需要「读」这一个动作，
// 工具越少，工具前缀越稳（对缓存命中率友好），也不用教模型「什么时候用哪个」。
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 2.0 消息。只实现 initialize / ping / tools/list / tools/call。
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { readDocument, SUPPORTED } from "./index.mjs";

const TOOL = {
  name: "read_document",
  description:
    "读文档正文并转成文字：docx / xlsx / pptx / pdf / rtf / odt / epub，以及 GBK/GB18030 编码的 txt、csv 等纯文本（md、json、jsonl、ini、srt、vtt 也行）。" +
    "读普通文本用 Read；要读这些格式、或 Read 读出来是乱码时用这个。" +
    "大文档先 mode=outline 看结构，再用 pages / sheet / slide / range 分页读。",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "文件的绝对路径（工作区或 Download 里）" },
      pages: { type: "string", description: "PDF 页码范围，如 \"1-10\"；默认前 10 页" },
      sheet: { type: "string", description: "xlsx：工作表名或序号（从 1 起）。不给就读第一张，并列出所有表名" },
      slide: { type: "string", description: "pptx：幻灯片范围，如 \"1-10\"；默认前 10 页" },
      range: { type: "string", description: "txt/csv/rtf 行范围（\"100-200\"）；xlsx 单元格范围（\"A1:H50\"）" },
      maxChars: { type: "number", description: "最多返回多少字，默认 204800" },
      mode: { type: "string", enum: ["auto", "info", "outline"], description: "auto 读正文；info 只看文件信息；outline 只给结构/页数/表名" },
    },
    required: ["path"],
  },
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
  return result.text;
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
    reply(id, { tools: [TOOL] });
    return;
  }
  if (method === "tools/call") {
    const name = params?.name;
    if (name !== TOOL.name) {
      replyError(id, -32602, `unknown tool: ${name}（只有 ${TOOL.name}）`);
      return;
    }
    try {
      const text = await call(params?.arguments ?? {});
      reply(id, { content: [{ type: "text", text }], isError: false });
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      reply(id, { content: [{ type: "text", text: `读不了这个文档：${message}` }], isError: true });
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
process.stderr.write(`documents-mcp: ready (${SUPPORTED.length} formats)\n`);
