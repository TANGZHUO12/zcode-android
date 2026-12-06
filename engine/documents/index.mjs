// 文档解析的入口：按扩展名分派到各个读取器，统一加「元信息头 + 截断 + 分页提示」。
// 给模型看到的只有一段文本：第一行说明是什么文件、读了多少、怎么继续读，后面是正文。
import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { decodeText, openZip, ZipError } from "./zip.mjs";
import { readDocx } from "./docx.mjs";
import { readXlsx } from "./xlsx.mjs";
import { readPptx } from "./pptx.mjs";
import { readPdf } from "./pdf.mjs";
import { readRtf } from "./rtf.mjs";
import { readOdt } from "./odt.mjs";
import { readEpub } from "./epub.mjs";
import { clip, LIMITS, outlineTail, parseLineRange, withTimeout } from "./limits.mjs";

/** 能读的格式（给工具描述和报错提示用）。 */
// 后面那几个纯文本的扩展名以前只在下面 TEXTUAL 里有、这里漏了，结果「不认识的文件类型」直接拒掉（2026-12-07 补）。
export const SUPPORTED = ["docx", "xlsx", "pptx", "pdf", "rtf", "odt", "epub", "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "log", "xml", "html", "htm", "yaml", "yml", "ini", "conf", "srt", "vtt"];
export const LEGACY = ["doc", "xls", "ppt"];

const TEXTUAL = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "log", "xml", "html", "htm", "yaml", "yml", "ini", "conf", "srt", "vtt"]);

/**
 * 读一个文档。
 * [options]：{ pages, sheet, slide, range, maxChars, mode }
 * 返回 { text }：第一行是元信息，后面是正文。出错抛 Error（消息会原样给模型）。
 */
export async function readDocument(file, options = {}) {
  const info = statSync(file);
  if (!info.isFile()) throw new Error(`不是一个文件：${file}`);
  if (info.size > LIMITS.maxFileBytes) {
    throw new Error(`文件有 ${(info.size / 1048576).toFixed(0)} MB，超过能读的上限（${LIMITS.maxFileBytes / 1048576} MB）`);
  }
  const ext = extname(file).slice(1).toLowerCase();
  const name = basename(file);
  const maxChars = Number.isFinite(options.maxChars) && options.maxChars > 0 ? Math.min(options.maxChars, LIMITS.maxChars) : LIMITS.maxChars;

  if (LEGACY.includes(ext)) {
    throw new Error(`这是旧版 Office 格式（.${ext}），读不了。请用 Office / WPS 另存为 .${ext}x 再试。`);
  }
  if (!SUPPORTED.includes(ext)) {
    throw new Error(`不认识的文件类型 \u201c.${ext}\u201d。能读：${SUPPORTED.join(" / ")}。其他格式请先转换成这些。`);
  }

  if (options.mode === "info") {
    return { text: `${summaryLine(ext, name, info.size)}\n（只看了文件信息；要读正文请去掉 mode=info）` };
  }

  const parse = () => {
    if (TEXTUAL.has(ext)) return readPlain(file, ext, options);
    if (ext === "pdf") return readPdf(file, options);
    if (ext === "rtf") return readRtf(file, options);
    const zip = openZip(file, LIMITS);
    try {
      if (ext === "docx") return readDocx(zip, options);
      if (ext === "xlsx") return readXlsx(zip, options);
      if (ext === "pptx") return readPptx(zip, options);
      if (ext === "odt") return readOdt(zip, options);
      if (ext === "epub") return readEpub(zip, options);
      throw new Error(`暂时读不了 .${ext}`);
    } finally {
      zip.close();
    }
  };

  let result;
  try {
    result = await withTimeout(Promise.resolve().then(parse), LIMITS.parseTimeoutMs, `读「${name}」`);
  } catch (error) {
    if (error instanceof ZipError) throw new Error(`「${name}」打不开：${error.message}`);
    throw error;
  }

  const header = `${result.summary ?? summaryLine(ext, name, info.size)}`;
  const body = result.markdown ?? result.text ?? "";
  // 只看结构（mode=outline）：第一行的元信息就是结果，有目录再接在后面；没有结构可列时不接别的提示。
  if (result.outline) return { text: String(body).trim() === "" ? header : `${header}\n\n${body}` };
  if (String(body).trim() === "") {
    const hint = result.emptyHint ?? "没读到文字。如果是扫描件或纯图片，需要 OCR，这里做不到。";
    return { text: `${header}\n\n${hint}` };
  }
  const clipped = clip(String(body), maxChars);
  const tail = clipped.truncated ? `\n\n（已截断：总共 ${clipped.total} 字，先给前 ${clipped.text.length} 字。要接着读，给 range/pages 指定范围，或调大 maxChars）` : "";
  return { text: `${header}\n\n${clipped.text}${tail}` };
}

function readPlain(file, ext, options) {
  const { text, encoding } = decodeText(readFileSync(file));
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const note = encoding === "utf-8" ? "" : `；按 ${encoding} 解码`;
  if (options.mode === "outline") {
    return { outline: true, summary: `[${ext}] 共 ${lines.length} 行${note}`, markdown: plainOutline(ext, lines) };
  }
  const wanted = parseLineRange(options.range, lines.length, LIMITS.defaultLines);
  const picked = lines.slice(wanted.from - 1, wanted.to);
  const more = wanted.to < lines.length ? `；还有 ${lines.length - wanted.to} 行，用 range="${wanted.to + 1}-${Math.min(lines.length, wanted.to + LIMITS.defaultLines)}" 继续` : "";
  return {
    summary: `[${ext}] ${lines.length} 行${note}；本次 ${wanted.from}-${wanted.to} 行${more}`,
    markdown: picked.join("\n"),
  };
}

/** 纯文本的结构：Markdown 列标题目录，CSV/TSV 给表头，别的只有行数（行数在元信息里）。 */
function plainOutline(ext, lines) {
  if (ext === "md" || ext === "markdown") {
    const headings = lines.filter((line) => /^#{1,6} /.test(line));
    return headings.slice(0, LIMITS.outlineItems).join("\n") + outlineTail(headings.length);
  }
  if (ext === "csv" || ext === "tsv") {
    const header = lines.find((line) => line.trim() !== "");
    if (header === undefined) return "";
    const columns = header.split(ext === "tsv" ? "\t" : ",").length;
    return `表头（${columns} 列）：${header}`;
  }
  return "";
}

// 行范围的解析在 limits.mjs 里（rtf 也用它）；这里转出来，原来的引用方式不变。
export { parseLineRange } from "./limits.mjs";

function summaryLine(ext, name, bytes) {
  return `[${ext}] ${name}，${(bytes / 1024).toFixed(0)} KB`;
}
