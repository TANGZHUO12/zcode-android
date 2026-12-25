// PDF 批注与文字层辅助（纯 Node）：pdf-lib 低层对象读写 Annots + vendored pdfjs 抽取原页文字层。
// 注意：绝不调用 page.node.addAnnot / normalizedEntries / getContentStream（它们会 normalize 并重包页面 Contents），
// 只直接读写 PDFPageLeaf 的 Annots 键，保证页面内容流与原文字层不变。

import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { installDomMatrix } from "./dommatrix.mjs";
import { joinItems } from "./pdf.mjs";
import { sliceWellFormed } from "./xml-safe.mjs";

const require = createRequire(import.meta.url);
const VENDOR = join(import.meta.dirname, "vendor", "pdfjs");
const MAX_PDF_STRING_CHARS = 32768;

export const SUPPORTED_PDF_SUBTYPES = Object.freeze(["Text", "Highlight", "StrikeOut", "Underline", "Squiggly", "FreeText"]);
const SUPPORTED_SET = new Set(SUPPORTED_PDF_SUBTYPES);
const MARKUP_SUBTYPES = new Set(["Highlight", "StrikeOut", "Underline", "Squiggly"]);

const SILENT_LOGGER = { log() {}, info() {}, debug() {}, warn() {}, error() {} };

let pdfLibCache = null;
let pdfjsPromise = null;
let silenceDepth = 0;
let savedConsole = null;

export function loadPdfLib() {
  if (!pdfLibCache) pdfLibCache = require("./vendor/pdf-lib/cjs/index.js");
  return pdfLibCache;
}

function enterSilence() {
  if (silenceDepth++ === 0) {
    savedConsole = { warn: console.warn, log: console.log, info: console.info, debug: console.debug };
    console.warn = () => {};
    console.log = () => {};
    console.info = () => {};
    console.debug = () => {};
  }
}

function exitSilence() {
  if (--silenceDepth === 0 && savedConsole) {
    console.warn = savedConsole.warn;
    console.log = savedConsole.log;
    console.info = savedConsole.info;
    console.debug = savedConsole.debug;
    savedConsole = null;
  }
}

async function silenced(fn) {
  enterSilence();
  try {
    return await fn();
  } finally {
    exitSilence();
  }
}

export function loadPdfjsSafe() {
  if (!pdfjsPromise) {
    installDomMatrix();
    pdfjsPromise = silenced(() => import(new URL("./vendor/pdfjs/legacy/build/pdf.mjs", import.meta.url).href));
  }
  return pdfjsPromise;
}

export class PdfReviewError extends Error {
  constructor(message, code = "pdf_error") {
    super(message);
    this.name = "PdfReviewError";
    this.code = code;
  }
}

export function cleanPdfString(value) {
  if (value === null || value === undefined) return null;
  return String(value).toWellFormed();
}

function lookupMaybe(context, obj) {
  if (obj === undefined || obj === null) return undefined;
  return context.lookup(obj);
}

export function pdfNameValue(context, dict, key) {
  const lib = loadPdfLib();
  const raw = dict.get(lib.PDFName.of(key));
  const val = lookupMaybe(context, raw);
  if (val instanceof lib.PDFName) {
    const s = val.decodeText();
    return s.startsWith("/") ? s.slice(1) : s;
  }
  return null;
}

export function pdfStringValue(context, dict, key) {
  const lib = loadPdfLib();
  const val = lookupMaybe(context, dict.get(lib.PDFName.of(key)));
  if (val === undefined || val === null) return null;
  try {
    if (typeof val.decodeText === "function" && (val instanceof lib.PDFString || val instanceof lib.PDFHexString)) {
      return cleanPdfString(val.decodeText());
    }
  } catch {
    return null;
  }
  return null;
}

export function pdfNumberValue(context, value) {
  const lib = loadPdfLib();
  const obj = lookupMaybe(context, value);
  if (obj instanceof lib.PDFNumber) return obj.asNumber();
  return null;
}

export function pdfNumberArray(context, dict, key, expectedLength = null, maxLength = 1024) {
  const lib = loadPdfLib();
  const arr = lookupMaybe(context, dict.get(lib.PDFName.of(key)));
  if (!(arr instanceof lib.PDFArray)) return null;
  const size = arr.size();
  if (size > maxLength || (expectedLength !== null && size !== expectedLength)) return null;
  const out = [];
  for (let i = 0; i < size; i++) {
    const n = pdfNumberValue(context, arr.get(i));
    if (n === null || !Number.isFinite(n)) return null;
    out.push(n);
  }
  return out;
}

export function pdfDateNow() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

export async function openPdfDocument(bytes, { maxPages = 5000 } = {}) {
  const lib = loadPdfLib();
  let doc;
  try {
    doc = await lib.PDFDocument.load(bytes, {
      updateMetadata: false,
      ignoreEncryption: false,
      capNumbers: false,
      throwOnInvalidObject: false,
      logging: false,
      logger: SILENT_LOGGER,
    });
  } catch (error) {
    const msg = String(error && error.message ? error.message : error);
    if (/encrypt|password/i.test(msg)) throw new PdfReviewError("PDF 已加密或有密码保护，拒绝处理", "pdf_encrypted");
    throw new PdfReviewError(`PDF 无法解析或已损坏：${msg}`, "pdf_invalid");
  }
  if (doc.isEncrypted || doc.context.trailerInfo.Encrypt !== undefined) {
    throw new PdfReviewError("PDF 已加密（含 Encrypt 字典），拒绝处理", "pdf_encrypted");
  }
  const pages = doc.getPageCount();
  if (pages < 1) throw new PdfReviewError("PDF 没有任何页面", "pdf_no_pages");
  if (pages > maxPages) throw new PdfReviewError(`PDF 页数 ${pages} 超过预算 ${maxPages}`, "pdf_pages_over_budget");
  return doc;
}

export function inspectPdfSecurity(doc) {
  const lib = loadPdfLib();
  const context = doc.context;
  const reasons = [];
  let objectCount = 0;
  for (const [, obj] of context.indirectObjects) {
    if (++objectCount > 200000) throw new PdfReviewError("PDF 间接对象数超过安全预算", "pdf_too_many_objects");
    const d = obj instanceof lib.PDFDict ? obj : obj instanceof lib.PDFStream ? obj.dict : null;
    if (!d) continue;
    if (d.has(lib.PDFName.of("ByteRange"))) {
      reasons.push("含 ByteRange 签名摘要字典");
      break;
    }
    if (pdfNameValue(context, d, "Type") === "Sig" || pdfNameValue(context, d, "FT") === "Sig") {
      reasons.push("含数字签名字典或签名表单域");
    }
  }
  const root = context.lookup(context.trailerInfo.Root);
  if (root instanceof lib.PDFDict) {
    const perms = root.lookupMaybe(lib.PDFName.of("Perms"), lib.PDFDict);
    if (perms && (perms.has(lib.PDFName.of("DocMDP")) || perms.has(lib.PDFName.of("UR3")))) reasons.push("文档权限字典含 DocMDP/UR3 签名");
  }
  return { signed: reasons.length > 0, signatureReasons: [...new Set(reasons)], objectCount };
}

/** 直接取 Annots PDFArray（不触发 normalize，不改 Contents）；没有时可新建间接 PDFArray。 */
export function getPageAnnotsArray(context, pageNode, create = false) {
  const lib = loadPdfLib();
  const key = lib.PDFName.of("Annots");
  const existing = context.lookup(pageNode.get(key));
  if (existing !== undefined && existing !== null) {
    if (!(existing instanceof lib.PDFArray)) throw new PdfReviewError("页面 Annots 不是 PDF 数组", "bad_pdf_annots");
    return existing;
  }
  if (!create) return null;
  const arr = context.obj([]);
  const ref = context.register(arr);
  pageNode.set(key, ref);
  return arr;
}

export function pageMediaBox(context, pageNode) {
  const lib = loadPdfLib();
  const arr = context.lookupMaybe(pageNode.get(lib.PDFName.of("MediaBox")), lib.PDFArray);
  if (arr && arr.size() === 4) {
    const nums = [0, 1, 2, 3].map((i) => pdfNumberValue(context, arr.get(i)));
    if (nums.every((n) => n !== null && Number.isFinite(n))) return nums;
  }
  return [0, 0, 612, 792];
}

/** 收集所有页 Annots，保留低层 ref/dict 供编辑定位；返回纯数据 items + unsupportedFeatures。 */
export function collectPdfAnnotations(doc, { strictRefs = false } = {}) {
  const lib = loadPdfLib();
  const context = doc.context;
  const items = [];
  const unsupportedFeatures = [];
  const rawRecords = [];
  const seenRefs = new Set();

  const pageCount = doc.getPageCount();
  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    const pageNode = doc.getPage(pageNum - 1).node;
    const annots = getPageAnnotsArray(context, pageNode, false);
    if (!annots) continue;
    const size = annots.size();
    if (size > 20000 || rawRecords.length + size > 50000) throw new PdfReviewError("PDF 批注数量超过安全预算", "too_many_annotations");
    for (let i = 0; i < size; i++) {
      const rawItem = annots.get(i);
      const refString = rawItem instanceof lib.PDFRef ? rawItem.toString() : null;
      const dict = context.lookup(rawItem);
      if (!(dict instanceof lib.PDFDict) || dict instanceof lib.PDFStream) {
        if (strictRefs) throw new PdfReviewError(`第 ${pageNum} 页第 ${i} 个批注不是有效字典引用`, "invalid_pdf_annot");
        unsupportedFeatures.push({ feature: "invalid-annotation-entry", part: `page:${pageNum}`, reason: `Annots[${i}] 不是 PDFDict` });
        continue;
      }
      if (refString) seenRefs.add(refString);
      const subtype = pdfNameValue(context, dict, "Subtype") || "";
      const rect = pdfNumberArray(context, dict, "Rect", 4, 16);
      const quadPoints = pdfNumberArray(context, dict, "QuadPoints", null, 256) || [];
      const contentsRaw = pdfStringValue(context, dict, "Contents");
      const author = pdfStringValue(context, dict, "T");
      const nm = pdfStringValue(context, dict, "NM");
      const rawIrt = dict.get(lib.PDFName.of("IRT"));
      let irt = rawIrt instanceof lib.PDFRef ? rawIrt.toString() : null;
      if (!irt && rawIrt !== undefined && rawIrt !== null) {
        const refOfDict = context.getObjectRef(lookupMaybe(context, rawIrt));
        if (refOfDict) irt = refOfDict.toString();
      }
      const date = pdfStringValue(context, dict, "M");
      const creationDate = pdfStringValue(context, dict, "CreationDate");
      const flags = pdfNumberValue(context, dict.get(lib.PDFName.of("F")));
      const color = pdfNumberArray(context, dict, "C", null, 8);
      const title = author;
      if (!rect) {
        unsupportedFeatures.push({ feature: "invalid-annotation-rect", part: `page:${pageNum}`, reason: `批注 ${nm || i} 的 Rect 缺失或不是 4 个数字` });
      }
      if (!SUPPORTED_SET.has(subtype)) {
        unsupportedFeatures.push({ feature: "pdf-subtype-readonly", part: `page:${pageNum}`, reason: `批注子类型 ${subtype || "未知"} 可在审阅中读取，但 document_edit 不修改该子类型` });
      }
      if (dict.get(lib.PDFName.of("RC")) !== undefined) {
        unsupportedFeatures.push({ feature: "pdf-rich-contents", part: `page:${pageNum}`, reason: "批注含 /RC 富文本；只回传纯文本 /Contents，未展开富文本" });
      }
      const baseKey = nm || refString || `p${pageNum}-a${i}`;
      const record = {
        index: items.length,
        baseKey,
        page: pageNum,
        annotIndex: i,
        refString,
        ref: rawItem instanceof lib.PDFRef ? rawItem : null,
        dict,
        subtype,
        rect: rect || [],
        quadPoints,
        contents: contentsRaw,
        text: contentsRaw ?? "",
        author,
        title,
        nm,
        irt,
        date,
        creationDate,
        flags,
        color,
      };
      rawRecords.push(record);
      items.push(null); // 占位，第二遍生成唯一 id 与 replyTo
    }
  }

  // 两遍：生成文档内唯一 id，再用 refString 把 IRT 映射到目标批注 id（而不是只留一个难关联的裸 ref）。
  const nmCounts = new Map();
  for (const r of rawRecords) if (r.nm) nmCounts.set(r.nm, (nmCounts.get(r.nm) || 0) + 1);
  const byRef = new Map();
  for (const r of rawRecords) if (r.refString) byRef.set(r.refString, r);
  const usedIds = new Set();
  for (const r of rawRecords) {
    let id = r.baseKey;
    if (usedIds.has(id) || (r.nm && (nmCounts.get(r.nm) || 0) > 1)) id = `${r.baseKey}@${r.refString || `p${r.page}-${r.annotIndex}`}`;
    let suffix = 1;
    const firstId = id;
    while (usedIds.has(id)) id = `${firstId}#${suffix++}`;
    usedIds.add(id);
    r.id = id;
    if (r.refString) byRef.set(r.refString, r);
    if (r.nm && !byRef.has(`nm:${r.nm}`)) byRef.set(`nm:${r.nm}`, r);
  }
  for (const r of rawRecords) {
    const target = r.irt ? byRef.get(r.irt) || null : null;
    const item = {
      id: r.id,
      kind: "annotation",
      type: "annotation",
      category: "annotation",
      channel: "pdf-annot",
      part: "pdf",
      subtype: r.subtype,
      rect: r.rect,
      quadPoints: r.quadPoints,
      contents: r.contents,
      text: r.text,
      author: r.author,
      title: r.title,
      nm: r.nm,
      irt: r.irt,
      replyTo: target ? target.id : (r.irt || null),
      date: r.date,
      creationDate: r.creationDate,
      flags: r.flags,
      color: r.color,
      loc: undefined, // 不使用 undefined 字段；下面统一不放 loc
      locator: {
        part: "pdf",
        page: r.page,
        annotIndex: r.annotIndex,
        nm: r.nm,
        ref: r.refString,
        rect: r.rect,
        annotationId: r.id,
      },
    };
    delete item.loc;
    items[r.index] = item;
  }
  if (nmCounts.size) {
    for (const [nm, count] of nmCounts) {
      if (count > 1) unsupportedFeatures.push({ feature: "duplicate-pdf-nm", part: "pdf", reason: `批注 /NM=${nm} 出现 ${count} 次（已用 ref 消歧）` });
    }
  }
  return { items, unsupportedFeatures, rawRecords };
}

/** 用 pdfjs 从真实字节抽取每页文字层（不读 annotations，不改文件）。 */
export async function extractPdfBodyText(bytes, { maxPages = 2000 } = {}) {
  const pdfjs = await loadPdfjsSafe();
  const pages = [];
  await silenced(async () => {
    let doc;
    try {
      doc = await pdfjs.getDocument({
        data: new Uint8Array(bytes),
        cMapUrl: join(VENDOR, "cmaps") + "/",
        cMapPacked: true,
        standardFontDataUrl: join(VENDOR, "standard_fonts") + "/",
        isEvalSupported: false,
        disableFontFace: true,
        useSystemFonts: false,
      }).promise;
    } catch (error) {
      throw new PdfReviewError(`PDF 文字层解析失败：${error && error.message ? error.message : error}`, "pdf_text_error");
    }
    try {
      const total = doc.numPages;
      if (total > maxPages) throw new PdfReviewError(`PDF 页数 ${total} 超过正文抽取预算 ${maxPages}`, "pdf_pages_over_budget");
      for (let n = 1; n <= total; n++) {
        const page = await doc.getPage(n);
        try {
          const content = await page.getTextContent();
          pages.push({ page: n, text: sliceWellFormed(joinItems(content.items), 2 * 1024 * 1024) });
        } finally {
          page.cleanup();
        }
      }
    } finally {
      await doc.destroy().catch(() => {});
    }
  });
  return pages;
}

export function normalizePdfRect(value, label = "rect") {
  let nums = null;
  if (Array.isArray(value) && value.length === 4) nums = value.map(Number);
  else if (value && typeof value === "object" && !Array.isArray(value)) {
    const x = Number(value.x), y = Number(value.y), w = Number(value.width), h = Number(value.height);
    if ([x, y, w, h].every(Number.isFinite)) nums = [x, y, x + w, y + h];
  }
  if (!nums || !nums.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e7)) throw new PdfReviewError(`${label} 必须是 4 个有限坐标数字或 {x,y,width,height}`, "bad_pdf_rect");
  const [a, b, c, d] = nums;
  const x0 = Math.min(a, c), x1 = Math.max(a, c), y0 = Math.min(b, d), y1 = Math.max(b, d);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) throw new PdfReviewError(`${label} 宽高必须大于 0`, "bad_pdf_rect");
  return [x0, y0, x1, y1];
}

function quadPointsForRect(rect) {
  const [x0, y0, x1, y1] = rect;
  // PDF 8.4.5 / pdf.js：TL, TR, BL, BR
  return [x0, y1, x1, y1, x0, y0, x1, y0];
}

function pdfStringOrHex(lib, text) {
  return lib.PDFHexString.fromText(String(text).toWellFormed());
}

function validatePdfTextContent(text, label, { allowEmpty = false } = {}) {
  const clean = String(text).toWellFormed().replace(/\r\n?/g, "\n");
  if ((!allowEmpty && clean.length === 0) || clean.length > MAX_PDF_STRING_CHARS || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean)) {
    throw new PdfReviewError(`${label} 为空、超长或含 PDF 文本不允许的控制字符`, "bad_pdf_text");
  }
  return clean;
}

function asciiAppearanceText(text) {
  const clean = validatePdfTextContent(text, "FreeText 可见文本");
  if (!/^[\x20-\x7e\n\t]*$/.test(clean)) {
    throw new PdfReviewError("FreeText 只支持纯 ASCII 外观（不做 CJK FreeText）；中文说明请改用 Text/Highlight 等批注的 Contents", "freetext_non_ascii");
  }
  return clean.replace(/\t/g, "    ");
}

function escapePdfLiteralAscii(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = ch.charCodeAt(0);
    if (ch === "(" || ch === ")" || ch === "\\") out += `\\${ch}`;
    else if (code < 0x20 || code > 0x7e) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += ch;
  }
  return out;
}

async function makeFreeTextAppearance(doc, dict, width, height, text) {
  const lib = loadPdfLib();
  const context = doc.context;
  const font = await doc.embedFont(lib.StandardFonts.Helvetica, { subset: false });
  const clean = asciiAppearanceText(text);
  const lines = clean.split("\n").slice(0, 200);
  const fontSize = 12;
  const leading = 14;
  let body = `BT\n/Helv ${fontSize} Tf\n0 g\n${leading} TL\n`;
  let firstY = height - 14;
  if (firstY < 2) firstY = 2;
  body += `2 ${firstY.toFixed(2)} Td\n`;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) body += "T*\n";
    body += `(${escapePdfLiteralAscii(lines[i])}) Tj\n`;
  }
  body += "ET\n";
  const stream = context.stream(Buffer.from(body, "latin1"), {
    Type: "XObject",
    Subtype: "Form",
    BBox: [0, 0, width, height],
    Resources: { Font: { Helv: font.ref } },
  });
  const streamRef = context.register(stream);
  const ap = context.obj({ N: streamRef });
  dict.set(lib.PDFName.of("AP"), ap);
  dict.set(lib.PDFName.of("DA"), lib.PDFString.of("/Helv 12 Tf 0 g"));
}

function normalizeColor(color) {
  if (color === undefined || color === null) return null;
  if (!Array.isArray(color) || (color.length !== 3 && color.length !== 4)) throw new PdfReviewError("color 要是 3 个（RGB）或 4 个（CMYK）0..1 的数", "bad_pdf_color");
  const nums = color.map(Number);
  if (!nums.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) throw new PdfReviewError("color 分量必须在 0..1 之间", "bad_pdf_color");
  return nums;
}

/** 新建一个 PDF 批注 dict 并注册到 context，返回 { ref, dict, nm }（尚未挂到页 Annots）。 */
export async function buildPdfAnnotation(doc, spec, { existingNms = new Set() } = {}) {
  const lib = loadPdfLib();
  const context = doc.context;
  // spec.type 可能是判别联合的 "add_annotation"，不能当 subtype；显式给 subtype/annotationType 时必须合法。
  let resolvedSubtype;
  if (spec.subtype !== undefined || spec.annotationType !== undefined) {
    resolvedSubtype = String(spec.subtype ?? spec.annotationType);
  } else {
    resolvedSubtype = [spec.pdfSubtype, spec.kind, spec.type].find((v) => typeof v === "string" && SUPPORTED_SET.has(v)) || "Text";
  }
  if (!SUPPORTED_SET.has(resolvedSubtype)) {
    throw new PdfReviewError(`不支持的 PDF 批注子类型 ${resolvedSubtype}（支持 ${SUPPORTED_PDF_SUBTYPES.join(" / ")}）`, "unsupported_pdf_subtype");
  }
  const pageNum = Number(spec.page);
  if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > doc.getPageCount()) throw new PdfReviewError(`PDF page 页码超出范围：${spec.page}`, "bad_pdf_page");
  const rect = normalizePdfRect(spec.rect, "PDF 批注 rect");
  let nm = spec.nm !== undefined && spec.nm !== null ? String(spec.nm) : `zcode-${randomUUID()}`;
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(nm)) throw new PdfReviewError("NM 只能包含字母数字 . _ : -（1..128 字符）", "bad_pdf_nm");
  while (existingNms.has(nm)) nm = `zcode-${randomUUID()}`;

  const rawText = spec.contents !== undefined ? spec.contents : (spec.text !== undefined ? spec.text : "");
  const contents = rawText === undefined || rawText === null
    ? ""
    : validatePdfTextContent(String(rawText), "PDF Contents", { allowEmpty: resolvedSubtype !== "FreeText" });
  if (resolvedSubtype === "FreeText" && !contents) asciiAppearanceText("");
  const author = spec.author !== undefined && spec.author !== null ? validatePdfTextContent(String(spec.author), "PDF T/author") : "ZCode Reviewer";
  if (resolvedSubtype === "FreeText") asciiAppearanceText(contents);

  const now = pdfDateNow();
  const fields = {
    Type: lib.PDFName.of("Annot"),
    Subtype: lib.PDFName.of(resolvedSubtype),
    Rect: rect,
    Contents: pdfStringOrHex(lib, contents),
    T: pdfStringOrHex(lib, author),
    NM: lib.PDFString.of(nm),
    M: lib.PDFString.of(now),
    CreationDate: lib.PDFString.of(now),
    F: lib.PDFNumber.of(Number.isInteger(spec.flags) ? (spec.flags & 0xffff) : 4),
  };
  const color = normalizeColor(spec.color);
  if (color) fields.C = color;
  else if (MARKUP_SUBTYPES.has(resolvedSubtype)) fields.C = [1, 1, 0];
  if (spec.opacity !== undefined) {
    const opacity = Number(spec.opacity);
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new PdfReviewError("opacity 要在 0..1 之间", "bad_pdf_opacity");
    fields.CA = lib.PDFNumber.of(opacity);
  }
  let quadPoints = null;
  if (MARKUP_SUBTYPES.has(resolvedSubtype)) {
    quadPoints = spec.quadPoints !== undefined ? spec.quadPoints : quadPointsForRect(rect);
    if (!Array.isArray(quadPoints) || quadPoints.length < 8 || quadPoints.length > 256 || quadPoints.length % 8 !== 0 || !quadPoints.every((n) => Number.isFinite(Number(n)))) {
      throw new PdfReviewError("quadPoints 必须是 8 的倍数个有限数字（8..256 个）", "bad_pdf_quads");
    }
    fields.QuadPoints = quadPoints.map(Number);
  }

  const dict = context.obj(fields);
  const ref = context.register(dict);

  if (spec.inReplyTo !== undefined && spec.inReplyTo !== null) {
    const targetRef = spec._resolvedIrtRef;
    if (!(targetRef instanceof lib.PDFRef)) throw new PdfReviewError("inReplyTo 未能解析成已有批注引用", "bad_pdf_irt");
    dict.set(lib.PDFName.of("IRT"), targetRef);
    dict.set(lib.PDFName.of("RT"), lib.PDFName.of("R"));
  }
  if (resolvedSubtype === "FreeText") {
    const w = rect[2] - rect[0], h = rect[3] - rect[1];
    await makeFreeTextAppearance(doc, dict, w, h, contents);
    dict.set(lib.PDFName.of("Q"), lib.PDFNumber.of(0));
  }
  return { ref, dict, nm, subtype: resolvedSubtype, contents, author, rect };
}

export async function updatePdfAnnotationFromSpec(doc, record, patch) {
  const lib = loadPdfLib();
  const context = doc.context;
  const dict = record.dict;
  if (!SUPPORTED_SET.has(record.subtype)) {
    throw new PdfReviewError(`不支持修改子类型 ${record.subtype} 的 PDF 批注`, "unsupported_pdf_subtype");
  }
  if (patch.contents !== undefined || patch.text !== undefined) {
    const text = patch.contents !== undefined ? patch.contents : patch.text;
    const nextText = text === null
      ? ""
      : validatePdfTextContent(String(text), "PDF Contents", { allowEmpty: record.subtype !== "FreeText" });
    dict.set(lib.PDFName.of("Contents"), pdfStringOrHex(lib, nextText));
    if (record.subtype === "FreeText") {
      const rect = patch.rect !== undefined ? normalizePdfRect(patch.rect) : (pdfNumberArray(context, dict, "Rect", 4, 16) || [0, 0, 100, 40]);
      await makeFreeTextAppearance(doc, dict, rect[2] - rect[0], rect[3] - rect[1], nextText);
    }
  }
  if (patch.author !== undefined) dict.set(lib.PDFName.of("T"), pdfStringOrHex(lib, validatePdfTextContent(String(patch.author), "PDF author")));
  if (patch.title !== undefined) dict.set(lib.PDFName.of("T"), pdfStringOrHex(lib, validatePdfTextContent(String(patch.title), "PDF title")));
  if (patch.rect !== undefined) {
    const rect = normalizePdfRect(patch.rect);
    dict.set(lib.PDFName.of("Rect"), context.obj(rect));
    if (MARKUP_SUBTYPES.has(record.subtype)) {
      const qp = quadPointsForRect(rect);
      dict.set(lib.PDFName.of("QuadPoints"), context.obj(qp));
    }
    if (record.subtype === "FreeText") {
      const contents = pdfStringValue(context, dict, "Contents") || "";
      await makeFreeTextAppearance(doc, dict, rect[2] - rect[0], rect[3] - rect[1], contents);
    }
  }
  if (patch.quadPoints !== undefined) {
    const qp = patch.quadPoints;
    if (!Array.isArray(qp) || qp.length < 8 || qp.length > 256 || qp.length % 8 !== 0 || !qp.every((n) => Number.isFinite(Number(n)))) {
      throw new PdfReviewError("quadPoints 必须是 8 的倍数个有限数字（8..256 个）", "bad_pdf_quads");
    }
    dict.set(lib.PDFName.of("QuadPoints"), context.obj(qp.map(Number)));
  }
  if (patch.color !== undefined) {
    const color = normalizeColor(patch.color);
    if (color) dict.set(lib.PDFName.of("C"), context.obj(color));
  }
  if (patch.opacity !== undefined) {
    const opacity = Number(patch.opacity);
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new PdfReviewError("opacity 要在 0..1 之间", "bad_pdf_opacity");
    dict.set(lib.PDFName.of("CA"), lib.PDFNumber.of(opacity));
  }
  dict.set(lib.PDFName.of("M"), lib.PDFString.of(pdfDateNow()));
}

export function ensureAnnotationIndirect(context, record, pageNode, annots) {
  if (record.ref) return record.ref;
  const ref = context.register(record.dict);
  annots.set(record.annotIndex, ref);
  record.ref = ref;
  record.refString = ref.toString();
  void pageNode;
  return ref;
}

/** 保存 PDF 并保持原页内容流与元数据不动。 */
export async function savePdfPreservingText(doc) {
  const bytes = await doc.save({
    useObjectStreams: false,
    addDefaultPage: false,
    objectsPerTick: 50,
    updateFieldAppearances: false,
  });
  return Buffer.from(bytes);
}

/**
 * 原文字层硬门：每页 /Contents 的原始流字节与字典签名逐页完全一致，且页数/页面框不变。
 * /Length 一律按实际字节数记：pdf-lib 保存时会把它重写成直写的字节数，而源文件里写成间接引用
 * （/Length 12 0 R，matplotlib 等导出的常见写法）或声明值有误时字节数并没变，只是写法变了；
 * 流字节本身由哈希钉住，声明得对不对不影响这道门。
 */
export function pdfPageContentFingerprints(doc) {
  const lib = loadPdfLib();
  const context = doc.context;
  const out = [];
  for (let i = 0; i < doc.getPageCount(); i++) {
    const pageNode = doc.getPage(i).node;
    const raw = pageNode.get(lib.PDFName.of("Contents"));
    const streamHashes = [];
    const hashStream = (entry) => {
      const obj = context.lookup(entry);
      if (obj instanceof lib.PDFRawStream) {
        const contents = Buffer.from(obj.contents);
        const dictParts = [];
        for (const [k, v] of obj.dict.entries()) {
          if (k.toString() === "/Length") continue;
          dictParts.push(`${k.toString()}=${v.toString()}`);
        }
        dictParts.sort();
        dictParts.push(`/Length=${contents.length}`);
        const cryptoHash = hashBytes(contents);
        streamHashes.push(`${obj.dict.entries().length}:${cryptoHash}:${dictParts.join("|")}`);
      } else {
        streamHashes.push(`nonraw:${String(obj).slice(0, 200)}`);
      }
    };
    const resolved = raw !== undefined ? context.lookup(raw) : null;
    if (resolved instanceof lib.PDFArray) {
      for (let j = 0; j < resolved.size(); j++) hashStream(resolved.get(j));
    } else if (resolved !== undefined && resolved !== null) {
      hashStream(raw);
    } else {
      streamHashes.push("none");
    }
    const media = pageMediaBox(context, pageNode);
    out.push(`${media.join(",")}#${streamHashes.join(";")}`);
  }
  return out;
}

function hashBytes(bytes) {
  // 局部引入 createHash 避免每个流重复计算 import
  return require("node:crypto").createHash("sha256").update(bytes).digest("hex");
}

/** 写后回读 PDF 批注引用完整性：每个 Annots 都解析到 dict，IRT 指向文档内真实存在的批注引用。 */
export function assertPdfAnnotationGraph(doc) {
  const lib = loadPdfLib();
  const context = doc.context;
  const annotRefs = new Set();
  const records = [];
  for (let pageNum = 1; pageNum <= doc.getPageCount(); pageNum++) {
    const annots = getPageAnnotsArray(context, doc.getPage(pageNum - 1).node, false);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const item = annots.get(i);
      const dict = context.lookup(item);
      if (!(dict instanceof lib.PDFDict) || dict instanceof lib.PDFStream) {
        throw new PdfReviewError(`写后第 ${pageNum} 页 Annots[${i}] 不是有效批注字典`, "post_pdf_annot");
      }
      const key = item instanceof lib.PDFRef ? item.toString() : null;
      if (key) annotRefs.add(key);
      records.push({ dict, key, page: pageNum });
    }
  }
  for (const r of records) {
    const irt = context.lookup(r.dict.get(lib.PDFName.of("IRT")));
    if (irt !== undefined && irt !== null) {
      // IRT 原文是 ref 时核对指向真实存在的批注 ref；若不是 ref 直接报错（IRT 按规范应为间接引用）。
      const rawIrt = r.dict.get(lib.PDFName.of("IRT"));
      if (!(rawIrt instanceof lib.PDFRef) || !annotRefs.has(rawIrt.toString())) {
        throw new PdfReviewError(`写后存在悬空或非间接的 IRT（第 ${r.page} 页）`, "dangling_pdf_irt");
      }
    }
    const subtype = pdfNameValue(context, r.dict, "Subtype");
    const rect = pdfNumberArray(context, r.dict, "Rect", 4, 16);
    if (!subtype || !rect) throw new PdfReviewError(`写后批注缺少有效 Subtype 或 Rect（第 ${r.page} 页）`, "post_pdf_annot_fields");
  }
  return records.length;
}
