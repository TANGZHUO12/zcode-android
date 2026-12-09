// PDF：用 pdfjs 只做文本抽取（不渲染页面）。扫描件（没有文本层）的页码会在第一行列出来，
// 模型用 document_screenshot（界面那边画）把这些页当图看；这里没有 OCR。
//
// 为什么是 pdfjs 而不是 DSH 用的 pdfbox：pdfbox 是 Java 库，跑在 App 的进程里；
// 我们的读文件工具跑在引擎的 Node 进程里，跨进程要另搭一条桥，不划算。pdfjs 是纯 JS，随引擎包走。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installDomMatrix } from "./dommatrix.mjs";
import { LIMITS } from "./limits.mjs";

const VENDOR = join(import.meta.dirname, "vendor", "pdfjs");
let pdfjsPromise = null;

/** 懒加载 pdfjs（第一次读 PDF 才付这 0.3 秒左右）。 */
function loadPdfjs() {
  if (pdfjsPromise) return pdfjsPromise;
  installDomMatrix();
  // pdfjs 的日志会往 console 打；只留错误，警告（缺 Path2D/ImageData 之类）对文本抽取没影响。
  const warn = console.warn;
  const log = console.log;
  console.warn = () => {};
  console.log = () => {};
  pdfjsPromise = import(new URL("./vendor/pdfjs/legacy/build/pdf.mjs", import.meta.url).href)
    .finally(() => {
      console.warn = warn;
      console.log = log;
    });
  return pdfjsPromise;
}

/**
 * 读 PDF 文本。options：{ pages（"1-10"）, maxPages }
 * 返回 { summary, markdown, emptyHint }。
 */
export async function readPdf(file, options = {}) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(readFileSync(file));
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data,
      cMapUrl: join(VENDOR, "cmaps") + "/",
      cMapPacked: true,
      standardFontDataUrl: join(VENDOR, "standard_fonts") + "/",
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
    }).promise;
  } catch (error) {
    throw new Error(pdfError(error));
  }
  try {
    const total = doc.numPages;
    // 只看结构（mode=outline）：只报页数，不抽文字。
    if (options.mode === "outline") return { outline: true, summary: `[pdf] 共 ${total} 页`, markdown: "" };
    const { from, to } = pageRange(options.pages, total, options.maxPages);
    const parts = [];
    // 哪几页一个字都没有（扫描页、纯图片）。多模态模型可以用 document_screenshot 的 page 参数把这些页当图看，所以要列出页码。
    const blankPages = [];
    for (let number = from; number <= to; number++) {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      const text = joinItems(content.items);
      if (text.trim() === "") blankPages.push(number);
      else parts.push(text.trim());
      page.cleanup();
    }
    const more = to < total ? `；还有更多：pages="${to + 1}-${Math.min(total, to + (to - from + 1))}"` : "";
    const everyPage = blankPages.length === to - from + 1;
    const blankNote =
      blankPages.length === 0
        ? ""
        : everyPage
          ? "；没有文本层（是扫描件或纯图片）"
          : `；没有文字层的页：${blankPages.join("、")}（那几页是图，要用 document_screenshot 的 page 参数逐页看）`;
    return {
      summary: `[pdf] 共 ${total} 页，本次读第 ${from}-${to} 页${more}${blankNote}`,
      markdown: parts.join("\n\n---\n\n"),
      emptyHint: everyPage
        ? "这几页没有文字层：是扫描件或纯图片，这里没有 OCR，读不出图片里的字。能看图的模型用 document_screenshot（path 指向这个 PDF，page 填页码）一页一页看；不能看图的，请如实告诉用户。"
        : undefined,
    };
  } finally {
    await doc.destroy().catch(() => {});
  }
}

/** pdfjs 的异常翻成人话。 */
function pdfError(error) {
  const name = error?.name ?? "";
  const message = String(error?.message ?? error);
  if (name === "PasswordException" || /password/i.test(message)) return "这个 PDF 有密码保护（或加密了），读不了。请让用户去掉密码后再试。";
  if (name === "InvalidPDFException" || /invalid pdf/i.test(message)) return "这不是有效的 PDF，或者文件损坏了。";
  return `PDF 打不开：${message}`;
}

/** 页码范围：没给就前 maxPages 页；越界的夹回来。 */
function pageRange(spec, total, maxPages) {
  const text = String(spec ?? "").trim();
  if (text === "") {
    const count = Math.min(total, Number.isFinite(maxPages) && maxPages > 0 ? maxPages : LIMITS.defaultPages);
    return { from: 1, to: Math.max(1, count) };
  }
  const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(text);
  if (!match) throw new Error(`pages 写得不对：${text}（要像 "1-10" 或 "3"）`);
  const from = Math.min(Math.max(1, Number(match[1])), Math.max(1, total));
  const to = Math.min(Math.max(from, match[2] ? Number(match[2]) : from), Math.max(1, total));
  return { from, to };
}

/**
 * 把 pdfjs 的文字片段拼起来：
 * - 有 hasEOL 的换行；
 * - 两个片段之间，只有落在 ASCII 字母/数字上才补空格（中文之间不补，否则「中 文」很难看）；
 * - 行首行尾多余的空白压掉。
 */
export function joinItems(items) {
  let out = "";
  for (const item of items) {
    const text = typeof item.str === "string" ? item.str : "";
    if (text === "") {
      if (item.hasEOL) out += "\n";
      continue;
    }
    if (out !== "" && !out.endsWith("\n") && !out.endsWith(" ")) {
      const before = out[out.length - 1];
      const after = text[0];
      if (/[A-Za-z0-9]/.test(before) && /[A-Za-z0-9]/.test(after)) out += " ";
    }
    out += text;
    if (item.hasEOL) out += "\n";
  }
  return out
    // 有些 PDF 的 ToUnicode 把汉字映射成「康熙部首 / 兼容汉字」（⽂ U+2F02、⾏ U+2F8F），
    // 模型读起来别扭；只对这一小段做 NFKC，不动全角标点。
    .replace(/[\u2E80-\u2FDF\uF900-\uFAFF]/g, (ch) => ch.normalize("NFKC"))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
