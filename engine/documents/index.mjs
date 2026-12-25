// 文档解析的入口：按扩展名分派到各个读取器，统一加「元信息头 + 截断 + 分页提示」。
// 给模型看到的主要是一段文本：第一行说明是什么文件、读了多少、怎么继续读，后面是正文。
// 1.6.0 起多一样：图片文件（png / jpg / webp / gif）小的话把图本身随结果一起发给模型（能看图的模型直接看）。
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
// 图片是 1.6.0 加的：能看图的模型直接收到图，看不了图的模型由上游换成占位文字。
export const IMAGES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["bmp", "image/bmp"],
]);
export const SUPPORTED = ["docx", "xlsx", "pptx", "pdf", "rtf", "odt", "epub", "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "log", "xml", "html", "htm", "yaml", "yml", "ini", "conf", "srt", "vtt", ...IMAGES.keys()];
export const LEGACY = ["doc", "xls", "ppt"];

const TEXTUAL = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "log", "xml", "html", "htm", "yaml", "yml", "ini", "conf", "srt", "vtt"]);

/**
 * 读一个文档。
 * [options]：{ pages, sheet, slide, range, maxChars, mode }
 * 返回 { text, image? }：text 的第一行是元信息，后面是正文；图片文件能直接发时多一个 image（{ data: base64, mimeType }），
 * 由服务放在文字前面随结果发给模型。出错抛 Error（消息会原样给模型）。
 */
export async function readDocument(file, options = {}) {
  // 仅供内部全文 diff：绕过面向模型展示的默认分页，但仍受调用方显式 maxChars 预算限制。
  // 工具 schema 不开放这个选项；旧 read_document 的默认输出与分页完全不变。
  if (options.fullText) {
    const all = "1-9007199254740991";
    options = { ...options, range: options.range ?? all, pages: options.pages ?? all };
  }
  const info = statSync(file);
  if (!info.isFile()) throw new Error(`不是一个文件：${file}`);
  if (info.size > LIMITS.maxFileBytes) {
    throw new Error(`文件有 ${(info.size / 1048576).toFixed(0)} MB，超过能读的上限（${LIMITS.maxFileBytes / 1048576} MB）`);
  }
  const ext = extname(file).slice(1).toLowerCase();
  const name = basename(file);
  const requestedMaxChars = Number.isFinite(options.maxChars) && options.maxChars > 0 ? Math.floor(options.maxChars) : LIMITS.maxChars;
  const maxChars = options.fullText ? requestedMaxChars : Math.min(requestedMaxChars, LIMITS.maxChars);

  if (LEGACY.includes(ext)) {
    throw new Error(`这是旧版 Office 格式（.${ext}），读不了。请用 Office / WPS 另存为 .${ext}x 再试。`);
  }
  if (!SUPPORTED.includes(ext)) {
    throw new Error(`不认识的文件类型 \u201c.${ext}\u201d。能读：${SUPPORTED.join(" / ")}。其他格式请先转换成这些。`);
  }

  if (IMAGES.has(ext)) return readImage(file, ext, name, info, options);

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
  if (options.rawText) {
    // 内部 diff 只要纯正文，不带文件名/大小/“如何继续读”等展示元信息；截断状态单独回传。
    const clipped = clip(String(body), maxChars);
    return { text: clipped.text, truncated: clipped.truncated, totalChars: clipped.total };
  }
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

/**
 * 图片文件：够小的把图本身随结果发给模型（能看图的模型直接看）。太大的不发——上游只放行 base64 不超过 200KiB 的，
 * 超过就换成一句占位文字，模型什么都看不到；这时让它用 document_screenshot（界面那边画一张压缩过的小图）。
 */
function readImage(file, ext, name, info, options) {
  const bytes = readFileSync(file);
  const size = imageSize(bytes, ext);
  const summary = `[${ext}] ${name}，${info.size < 10240 ? `${info.size} 字节` : `${(info.size / 1024).toFixed(0)} KB`}${size ? `，${size.width}×${size.height}` : ""}`;
  if (options.mode === "info") return { text: `${summary}\n（只看了文件信息；要读正文请去掉 mode=info）` };
  if (options.mode === "outline") return { text: summary };
  if (bytes.length > LIMITS.inlineImageBytes) {
    return {
      text: `${summary}\n\n这张图太大，没法直接发给你（会被换成一句占位文字，你什么都看不到）。用 document_screenshot（path 指向这个文件）看：它画一张压缩过的小图随结果发给你。`,
    };
  }
  return { text: `${summary}\n\n（图随这条结果一起发给你了。）`, image: { data: bytes.toString("base64"), mimeType: IMAGES.get(ext) } };
}

/** 图片的像素尺寸：只读文件头（PNG / GIF / JPEG / WebP / BMP）。认不出来返回 null。 */
export function imageSize(bytes, ext) {
  try {
    if (ext === "png" && bytes.length >= 24) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (ext === "gif" && bytes.length >= 10) return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
    if (ext === "webp" && bytes.length >= 30) {
      const chunk = bytes.toString("latin1", 12, 16);
      if (chunk === "VP8X") return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
      if (chunk === "VP8L") {
        const bits = bytes.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
      if (chunk === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
      return null;
    }
    if (ext === "bmp" && bytes.length >= 26) {
      const header = bytes.readUInt32LE(14);
      if (header === 12) return { width: bytes.readUInt16LE(18), height: bytes.readUInt16LE(20) };
      return { width: Math.abs(bytes.readInt32LE(18)), height: Math.abs(bytes.readInt32LE(22)) };
    }
    if ((ext === "jpg" || ext === "jpeg") && bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      // 一段一段跳过去，找到「帧头」（SOF0–SOF15，C4 / C8 / CC 除外，那三个不是帧头）。
      let at = 2;
      while (at + 9 < bytes.length) {
        if (bytes[at] !== 0xff) return null;
        const marker = bytes[at + 1];
        if (marker === 0xff) { at++; continue; }
        if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
        const length = bytes.readUInt16BE(at + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
        }
        at += 2 + length;
      }
    }
  } catch {
    return null;
  }
  return null;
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
