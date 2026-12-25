// OPC（docx / xlsx / pptx）与 ODF 包的精确关系、Content Types、主 part 与防逃逸校验（纯 Node）。
// 只按精确 Relationship Type URI 与精确 ContentType 认部件，不用「名字里含 comment」之类的模糊匹配决定改写目标。

import { posix } from "node:path";
import { parseXmlSafe, xmlEscape, isValidNcName, applyXmlEdits } from "./xml-safe.mjs";
import { isSafeEntryName } from "./safe-zip.mjs";

export const NS = Object.freeze({
  rel: "http://schemas.openxmlformats.org/package/2006/relationships",
  contentTypes: "http://schemas.openxmlformats.org/package/2006/content-types",
  officeRel: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  strictRelPrefix: "http://purl.oclc.org/ooxml/",
  strictNsPrefix: "http://purl.oclc.org/ooxml/",
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  w14: "http://schemas.microsoft.com/office/word/2010/wordml",
  w15: "http://schemas.microsoft.com/office/word/2012/wordml",
  w16cid: "http://schemas.microsoft.com/office/word/2016/wordml/cid",
  s: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  ctThreaded: "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments",
  ctPerson: "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments",
  w16cex: "http://schemas.microsoft.com/office/word/2018/wordml/cex",
  office: "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
  text: "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
  dc: "http://purl.org/dc/elements/1.1/",
  xml: "http://www.w3.org/XML/1998/namespace",
  manifest: "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0",
});

export const RT = Object.freeze({
  officeDocument: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
  worksheet: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet",
  sharedStrings: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings",
  styles: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
  comments: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
  commentAuthors: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors",
  slide: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
  slideLayout: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout",
  notesSlide: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide",
  vbaProject: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vbaProject",
  signatureOrigin: "http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/origin",
  commentsExtended: "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
  commentsIds: "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
  commentsExtensible: "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible",
  threadedComment: "http://schemas.microsoft.com/office/2017/10/relationships/threadedComment",
  person: "http://schemas.microsoft.com/office/2017/10/relationships/person",
});

export const CT = Object.freeze({
  rels: "application/vnd.openxmlformats-package.relationships+xml",
  docxMain: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  xlsxMain: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  pptxMain: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  docxComments: "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
  docxCommentsExtended: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml",
  docxCommentsIds: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml",
  docxCommentsExtensible: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml",
  xlsxComments: "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml",
  xlsxThreadedComments: "application/vnd.ms-excel.threadedcomments+xml",
  xlsxPersons: "application/vnd.ms-excel.person+xml",
  pptxComments: "application/vnd.openxmlformats-officedocument.presentationml.comments+xml",
  pptxCommentAuthors: "application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml",
  pptxNotesSlide: "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml",
});

export const MAIN_CT_BY_FORMAT = Object.freeze({ docx: CT.docxMain, xlsx: CT.xlsxMain, pptx: CT.pptxMain });

export class OpcError extends Error {
  constructor(message, code = "opc_error") {
    super(message);
    this.name = "OpcError";
    this.code = code;
  }
}

const fail = (message, code = "opc_error") => {
  throw new OpcError(message, code);
};

export function isStrictUri(value) {
  return typeof value === "string" && value.startsWith(NS.strictRelPrefix);
}

export function relsPathForSource(sourcePart) {
  if (sourcePart === "" || sourcePart === null || sourcePart === undefined) return "_rels/.rels";
  const dir = posix.dirname(sourcePart);
  const base = posix.basename(sourcePart);
  return `${dir && dir !== "." ? `${dir}/` : ""}_rels/${base}.rels`;
}

export function sourcePartFromRels(relsPath) {
  if (relsPath === "_rels/.rels") return "";
  const m = /^(.*\/)?_rels\/([^/]+)\.rels$/.exec(relsPath);
  if (!m) return null;
  const prefix = m[1] || "";
  return `${prefix}${m[2]}`;
}

export function relativePartTarget(sourcePart, targetPart) {
  if (!isSafeEntryName(targetPart) || targetPart.endsWith("/")) fail(`非法目标部件名：${targetPart}`, "bad_part_name");
  const fromDir = sourcePart ? posix.dirname(sourcePart) : "";
  const rel = posix.relative(fromDir || ".", targetPart);
  if (!rel || rel.startsWith("../") && fromDir === "") fail(`无法计算相对目标：${sourcePart} -> ${targetPart}`, "bad_part_name");
  return rel.split(posix.sep).join("/");
}

/** 解析内部 Target（相对 sourcePart 或包根 / 开头），拒绝任何逃出包根、指向 .rels/CT 或百分号编码绕过的路径。 */
export function resolveInternalTarget(sourcePart, target) {
  if (typeof target !== "string" || target === "") fail("内部关系 Target 为空", "bad_target");
  if (/[\\?#]/.test(target) || /[\0-\x1f\x7f]/.test(target)) fail(`内部关系 Target 含非法字符：${target}`, "bad_target");
  if (/%(?![0-9a-fA-F]{2})/.test(target)) fail(`内部关系 Target 百分号编码不完整：${target}`, "bad_target");
  if (/%(?:2e|2f|5c)/i.test(target)) fail(`内部关系 Target 含可疑百分号编码（防 %2e%2e/%2f 逃逸）：${target}`, "target_escape", target);
  const segments = (target.startsWith("/") ? target.slice(1) : target).split("/");
  if (segments[segments.length - 1] === "") fail(`内部关系 Target 指向目录而非部件：${target}`, "bad_target");
  const out = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) fail(`内部关系 Target 逃出包根：${target}`, "target_escape");
      out.pop();
      continue;
    }
    let decoded = seg;
    try { decoded = decodeURIComponent(seg); } catch { fail(`Target 百分号编码非法：${target}`, "bad_target"); }
    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
      fail(`Target 段经解码后不安全：${target}`, "target_escape");
    }
    out.push(seg); // 保留原 percent 编码字面（与 ZIP 内名字一致比对）
  }
  const resolved = out.join("/");
  if (!isSafeEntryName(resolved)) fail(`解析后的内部目标不是合法部件名：${resolved}`, "bad_target");
  if (resolved === "[Content_Types].xml" || resolved.endsWith(".rels") || resolved.split("/").includes("_rels")) {
    fail(`内部关系不能指向关系部件或 Content_Types：${target}`, "bad_target");
  }
  void sourcePart;
  return resolved;
}

export function resolveRelationshipTarget(sourcePart, target) {
  const base = target.startsWith("/")
    ? resolveInternalTarget("", target.slice(1))
    : null;
  if (base !== null) {
    // 以包根解析时也要检查原串里的 .. 是否越过根（resolveInternalTarget 从根算会拦越界）。
    return base;
  }
  const dir = sourcePart ? posix.dirname(sourcePart) : "";
  // 相对目录合成后再走同一防逃逸检查（把 base 放进虚拟前缀里计数越界）。
  const virtualSource = dir ? `${dir}/__source__.xml` : "__source__.xml";
  const virtualRels = relsPathForSource(virtualSource);
  const virtualTargetSource = sourcePartFromRels(virtualRels);
  void virtualTargetSource;
  // sourcePart 的相对基准是「源 part 所在目录」，不是 _rels 目录：用 posix.join(dir, target) 拼回根路径再验。
  const combined = dir ? `${dir}/${target}` : target;
  // 检查越界：从 dir 深度往下逐段算，不允许栈变负。
  let depth = dir ? dir.split("/").length : 0;
  for (const seg of combined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      depth--;
      if (depth < 0) fail(`内部关系 Target 逃出包根：${target}`, "target_escape");
    } else {
      depth++;
    }
  }
  return resolveInternalTarget("", combined);
}

export function parseContentTypes(xmlText, { zipHas = null } = {}) {
  const doc = parseXmlSafe(xmlText);
  const root = doc.root;
  if (root.localName !== "Types" || root.namespaceURI !== NS.contentTypes) {
    fail(`[Content_Types].xml 根元素或命名空间不对：${root.qname} (${root.namespaceURI})`, "bad_content_types");
  }
  const defaults = new Map();
  const overrides = new Map();
  for (const child of root.children) {
    if (child.namespaceURI !== NS.contentTypes || (child.localName !== "Default" && child.localName !== "Override")) {
      fail(`[Content_Types].xml 含未知子元素 ${child.qname}`, "bad_content_types");
    }
    if (child.localName === "Default") {
      const ext = doc.attrValueNs(child, "", "Extension") ?? doc.attrValueAny(child, "Extension");
      const contentType = doc.attrValueAny(child, "ContentType");
      if (!ext || ext.startsWith(".") || !/^[A-Za-z0-9]+$/.test(ext) || !contentType) fail("Default 的 Extension/ContentType 非法", "bad_content_types");
      const key = ext.toLowerCase();
      if (defaults.has(key)) fail(`重复 Default Extension="${ext}"`, "duplicate_default_ct");
      defaults.set(key, contentType);
    } else {
      const partName = doc.attrValueAny(child, "PartName");
      const contentType = doc.attrValueAny(child, "ContentType");
      if (!partName || !partName.startsWith("/") || !contentType || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(contentType)) {
        fail(`Override 的 PartName/ContentType 非法：${partName}`, "bad_content_types");
      }
      const part = partName.slice(1);
      if (!isSafeEntryName(part) || part.endsWith("/")) fail(`Override PartName 含不安全部件名：${partName}`, "bad_content_types");
      if (overrides.has(part)) fail(`重复 Override PartName="${partName}"`, "duplicate_override_ct");
      overrides.set(part, contentType);
    }
  }
  const missingOverrides = zipHas ? [...overrides.keys()].filter((part) => !zipHas(part)) : [];
  return { doc, xml: doc.xml, root, defaults, overrides, missingOverrides };
}

export function contentTypeFor(ct, part) {
  if (ct.overrides.has(part)) return ct.overrides.get(part);
  const dot = part.lastIndexOf(".");
  const ext = dot === -1 ? "" : part.slice(dot + 1).toLowerCase();
  return ct.defaults.get(ext) ?? null;
}

export function ensureContentTypeOverride(xmlText, part, contentType) {
  const parsed = parseContentTypes(xmlText);
  const current = contentTypeFor(parsed, part);
  if (parsed.overrides.has(part)) {
    if (current !== contentType) fail(`部件 ${part} 已有不同 ContentType（${current}），拒绝覆盖`, "content_type_conflict");
    return xmlText;
  }
  if (current === contentType) return xmlText;
  const fragment = `<Override PartName="/${xmlEscape(part, { attribute: true })}" ContentType="${xmlEscape(contentType, { attribute: true })}"/>`;
  return insertBeforeRootEnd(parsed.doc, fragment);
}

export function ensureDefaultContentType(xmlText, extension, contentType) {
  const parsed = parseContentTypes(xmlText);
  const ext = extension.toLowerCase();
  const existing = parsed.defaults.get(ext);
  if (existing) {
    if (existing !== contentType) fail(`默认扩展名 .${ext} 已绑定不同 ContentType（${existing}），拒绝改`, "content_type_conflict");
    return xmlText;
  }
  const fragment = `<Default Extension="${xmlEscape(ext, { attribute: true })}" ContentType="${xmlEscape(contentType, { attribute: true })}"/>`;
  // Default 按 CT schema 应排在 Override 前：插到第一个 Override 之前；没有 Override 就插根尾。
  const firstOverride = parsed.root.children.find((c) => c.localName === "Override");
  if (firstOverride) return applyXmlEdits(parsed.doc.xml, [{ start: firstOverride.start, end: firstOverride.start, text: fragment }]);
  return insertBeforeRootEnd(parsed.doc, fragment);
}

function insertBeforeRootEnd(doc, fragment) {
  const root = doc.root;
  if (root.selfClosing) {
    const head = doc.xml.slice(root.start, root.openEnd - 2);
    return `${doc.xml.slice(0, root.start)}${head}>${fragment}</${root.qname}>${doc.xml.slice(root.end)}`;
  }
  return applyXmlEdits(doc.xml, [{ start: root.closeStart, end: root.closeStart, text: fragment }]);
}

const NCNAME_ID = /^[A-Za-z_][A-Za-z0-9._-]*$/;

export function parseRelationships(xmlText, relsPath) {
  const doc = parseXmlSafe(xmlText);
  const root = doc.root;
  if (root.localName !== "Relationships" || root.namespaceURI !== NS.rel) {
    fail(`关系部件 ${relsPath} 根元素或命名空间不对（期望 Relationships / package relationships）`, "bad_relationships");
  }
  const byId = new Map();
  const rels = [];
  for (const item of root.content) {
    if (item.type === "text") {
      if (!/^[ \t\r\n]*$/.test(item.raw)) fail(`关系部件 ${relsPath} 根下含非空白文本`, "bad_relationships");
      continue;
    }
    const el = item.node;
    if (el.localName !== "Relationship" || el.namespaceURI !== NS.rel) fail(`关系部件 ${relsPath} 含未知元素 ${el.qname}`, "bad_relationships");
    const get = (k) => doc.attrValueAny(el, k);
    const id = get("Id");
    const type = get("Type");
    const target = get("Target");
    const targetModeRaw = get("TargetMode");
    if (!id || !NCNAME_ID.test(id)) fail(`关系 Id 非法或为空：${id}`, "bad_relationship_id");
    if (byId.has(id)) fail(`关系部件 ${relsPath} 含重复 Id="${id}"`, "duplicate_relationship_id");
    if (!type || !/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s<>#]+$/.test(type)) fail(`关系 Type 不是合法绝对 URI：${type}`, "bad_relationship_type");
    if (!target || /[\0-\x1f\x7f]/.test(target)) fail(`关系 Target 非法（Id=${id}）`, "bad_target");
    const targetMode = targetModeRaw === undefined ? "Internal" : targetModeRaw;
    if (targetMode !== "Internal" && targetMode !== "External") fail(`关系 TargetMode 非法：${targetMode}`, "bad_target_mode");
    const sourcePart = sourcePartFromRels(relsPath);
    if (sourcePart === null) fail(`关系部件路径不在 _rels 结构中：${relsPath}`, "bad_rels_path");
    const resolved = targetMode === "Internal" ? resolveRelationshipTarget(sourcePart, target) : null;
    const entry = { id, type, target, targetMode, resolved, node: el, relsPath, sourcePart, index: rels.length };
    byId.set(id, entry);
    rels.push(entry);
  }
  return { doc, xml: doc.xml, root, rels, byId, path: relsPath };
}

/** 在 .rels 中新增内部关系；已有同 Type 同 resolved Target 的内部关系时复用（不改字节）。 */
export function addInternalRelationship(xmlText, relsPath, { type, targetPart, id: wantedId = null }) {
  if (!type || !targetPart || targetPart.endsWith(".rels")) fail("新增内部关系缺少合法 type/targetPart", "bad_relationship");
  const parsed = parseRelationships(xmlText, relsPath);
  const sourcePart = parsed.rels[0]?.sourcePart ?? sourcePartFromRels(relsPath);
  for (const r of parsed.rels) {
    if (r.targetMode === "Internal" && r.type === type && r.resolved === targetPart) {
      return { xml: xmlText, id: r.id, existed: true, target: r.target };
    }
  }
  let id = wantedId;
  if (id !== null && (!NCNAME_ID.test(id) || parsed.byId.has(id))) fail(`指定关系 Id 不合法或已占用：${id}`, "bad_relationship_id");
  if (!id) {
    let n = 1;
    while (parsed.byId.has(`rId${n}`)) n++;
    id = `rId${n}`;
  }
  const target = relativePartTarget(sourcePart ?? "", targetPart);
  const fragment = `<Relationship Id="${xmlEscape(id, { attribute: true })}" Type="${xmlEscape(type, { attribute: true })}" Target="${xmlEscape(target, { attribute: true })}"/>`;
  return { xml: insertBeforeRootEnd(parsed.doc, fragment), id, existed: false, target };
}

export function newRelationshipsXml(rels = []) {
  const body = rels.map((r) => `<Relationship Id="${xmlEscape(r.id, { attribute: true })}" Type="${xmlEscape(r.type, { attribute: true })}" Target="${xmlEscape(r.target, { attribute: true })}"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}">${body}</Relationships>`;
}

/**
 * 打开并预检一个 OPC 包（zip 为 openSafeZip 的返回）。返回主 part、CT、.rels 映射与问题列表。
 * forEdit=true 时：宏、签名、Strict OOXML、悬空内部关系、缺失 Override 目标一律整次拒绝。
 */
export function openOpc(zip, { format, forEdit = false } = {}) {
  if (!["docx", "xlsx", "pptx"].includes(format)) fail(`OPC 格式只能是 docx/xlsx/pptx（收到 ${format}）`, "bad_opc_format");
  if (!zip.hasFile("[Content_Types].xml")) fail("包内缺少 [Content_Types].xml", "missing_content_types");
  if (!zip.hasFile("_rels/.rels")) fail("包内缺少 _rels/.rels 入口关系", "missing_root_rels");
  if (format === "odt" || !MAIN_CT_BY_FORMAT[format]) fail("不是可处理的 OPC 格式", "bad_opc_format");

  const ctXml = zip.readText("[Content_Types].xml");
  const ct = parseContentTypes(ctXml, { zipHas: (part) => zip.hasFile(part) });
  const unsupported = [];
  const problems = [];
  const macro = { present: false, reasons: [] };
  const signature = { present: false, reasons: [] };
  const strict = { present: false, reasons: [] };

  for (const [part, contentType] of ct.overrides) {
    if (/macroEnabled/i.test(contentType)) {
      macro.present = true;
      macro.reasons.push(`ContentType ${contentType} (${part})`);
    }
  }
  for (const name of zip.names) {
    if (/(?:^|\/)vbaProject\.bin$/i.test(name) || /\.(?:docm|xlsm|pptm|dotm|xltm|potm)$/i.test(name)) {
      macro.present = true;
      macro.reasons.push(`条目 ${name}`);
    }
    if (name.startsWith("_xmlsignatures/") || name.includes("/_xmlsignatures/")) {
      signature.present = true;
      signature.reasons.push(`条目 ${name}`);
    }
  }

  const relsMap = new Map();
  const danglingRelationships = [];
  for (const name of zip.names) {
    if (!name.endsWith(".rels")) continue;
    if (!zip.hasFile(name)) continue;
    const parsed = parseRelationships(zip.readText(name), name);
    relsMap.set(name, parsed);
    for (const r of parsed.rels) {
      if (r.type === RT.vbaProject || r.type.endsWith("/vbaProject")) {
        macro.present = true;
        macro.reasons.push(`关系 ${name} -> ${r.id}`);
      }
      if (r.type === RT.signatureOrigin || r.type.includes("/digital-signature/")) {
        signature.present = true;
        signature.reasons.push(`关系 ${name} -> ${r.id}`);
      }
      if (isStrictUri(r.type)) {
        strict.present = true;
        strict.reasons.push(`关系 Type ${r.type}`);
      }
      if (r.targetMode === "Internal" && !zip.hasFile(r.resolved)) {
        danglingRelationships.push({ relsPath: name, id: r.id, target: r.target, resolved: r.resolved });
      }
    }
  }

  const rootRels = relsMap.get("_rels/.rels");
  let officeRels = rootRels.rels.filter((r) => r.type === RT.officeDocument);
  if (officeRels.length === 0) {
    const strictOffice = rootRels.rels.filter((r) => isStrictUri(r.type) && r.type.endsWith("/officeDocument"));
    if (strictOffice.length > 0) {
      strict.present = true;
      officeRels = strictOffice;
    }
  }
  if (officeRels.length !== 1 || officeRels[0].targetMode !== "Internal") {
    fail(`_rels/.rels 必须有且只有一条内部精确 officeDocument 关系（实际 ${officeRels.length} 条）`, "bad_main_relationship");
  }
  const mainPart = officeRels[0].resolved;
  if (!zip.hasFile(mainPart)) fail(`主文档部件不存在：${mainPart}`, "missing_main_part");
  const mainCt = contentTypeFor(ct, mainPart);
  const expectedCt = MAIN_CT_BY_FORMAT[format];
  if (mainCt !== expectedCt) {
    if (/macroEnabled/i.test(String(mainCt))) {
      macro.present = true;
      macro.reasons.push(`主文档 ContentType=${mainCt}`);
      if (forEdit) fail(`带宏的 Office 主文档（${mainCt}）拒绝处理`, "macro_unsupported");
      unsupported.push({ feature: "macro", part: mainPart, reason: `宏主文档 ContentType ${mainCt}` });
    } else {
      fail(`主文档 ContentType 与 .${format} 不符（期望 ${expectedCt}，实际 ${mainCt}）`, "main_content_type_mismatch");
    }
  }

  const xmlCache = new Map();
  const getXml = (part) => {
    if (!zip.hasFile(part)) return null;
    if (!xmlCache.has(part)) xmlCache.set(part, parseXmlSafe(zip.read(part)));
    return xmlCache.get(part);
  };

  // 检查主 XML 与（编辑模式下）全部 XML 的命名空间 Strict 证据及 XML 安全。
  const mainXml = getXml(mainPart);
  if (mainXml.root.namespaceURI && isStrictUri(mainXml.root.namespaceURI)) {
    strict.present = true;
    strict.reasons.push(`主文档命名空间 ${mainXml.root.namespaceURI}`);
  }

  if (forEdit) {
    if (ct.missingOverrides.length > 0) {
      fail(`Content Types 中 Override 指向不存在的部件：${ct.missingOverrides.slice(0, 3).join(", ")}`, "dangling_content_type");
    }
    if (danglingRelationships.length > 0) {
      const d = danglingRelationships[0];
      fail(`关系存在悬空内部目标（${d.relsPath} -> ${d.target}），拒绝半处理损坏包`, "dangling_relationship");
    }
    if (macro.present) fail(`检测到宏内容（${macro.reasons.slice(0, 2).join("；")}），拒绝处理`, "macro_unsupported");
    if (signature.present) fail(`检测到数字签名（${signature.reasons.slice(0, 2).join("；")}），签名包拒绝编辑`, "signature_unsupported");
    if (strict.present) fail(`检测到 Strict OOXML（${strict.reasons[0] || "purl namespace"}），未支持 Strict，拒绝编辑`, "strict_ooxml_unsupported");

    // 全包 XML 硬门：每个 .xml/.rels 都过禁 DTD/单根/预算/命名空间解析，Strict 元素命名空间也拒。
    for (const name of zip.names) {
      if (!/\.(xml|rels)$/i.test(name)) continue;
      if (name.endsWith(".rels")) continue; // 上面已全部 parseRelationships 解析
      const doc = getXml(name);
      for (const el of doc.elements) {
        if (el.namespaceURI && isStrictUri(el.namespaceURI)) {
          strict.present = true;
          strict.reasons.push(`元素命名空间 ${el.namespaceURI} (${name})`);
          break;
        }
      }
    }
    if (strict.present) fail("检测到 Strict OOXML XML 命名空间，拒绝编辑", "strict_ooxml_unsupported");
    for (const name of zip.names) {
      if (name.endsWith(".rels") && contentTypeFor(ct, name) !== CT.rels) {
        fail(`关系部件 ${name} 的 ContentType 不是精确的 relationships+xml`, "missing_rels_ct");
      }
    }
  } else {
    if (macro.present) unsupported.push({ feature: "macro", part: mainPart, reason: macro.reasons.slice(0, 2).join("；") || "宏部件" });
    if (signature.present) unsupported.push({ feature: "signature", part: mainPart, reason: signature.reasons.slice(0, 2).join("；") || "数字签名" });
    if (strict.present) unsupported.push({ feature: "strict-ooxml", part: mainPart, reason: "Strict OOXML 命名空间/关系未完全支持" });
    for (const d of danglingRelationships) {
      unsupported.push({ feature: "dangling-relationship", part: d.relsPath, reason: `关系 ${d.id} 指向不存在的 ${d.resolved}` });
    }
  }

  return {
    zip,
    format,
    ct,
    ctXml,
    mainPart,
    mainXml,
    mainRelsPath: relsPathForSource(mainPart),
    mainRels: relsMap.get(relsPathForSource(mainPart)) ?? { rels: [], byId: new Map(), path: relsPathForSource(mainPart) },
    rootRels,
    relsMap,
    xmlCache,
    getXml,
    unsupported,
    problems,
    macro,
    signature,
    strict,
    danglingRelationships,
    contentTypeFor: (part) => contentTypeFor(ct, part),
    relsForPart: (part) => relsMap.get(relsPathForSource(part)) ?? { rels: [], byId: new Map(), path: relsPathForSource(part) },
  };
}

/**
 * 写后 OPC 回读硬门（对替换后的完整 ZIP 实例调用）：全 XML 解析、CT Override 存在性、.rels ContentType、
 * 零悬空内部关系、精确主 part 关系与主 ContentType、宏/签名/Strict 清零。
 */
export function assertValidOpcOutput(zip, format, expectedMainPart = null) {
  const checked = openOpc(zip, { format, forEdit: true });
  if (expectedMainPart && checked.mainPart !== expectedMainPart) fail("写后主文档部件位置发生变化", "main_part_changed");
  for (const name of zip.names) {
    if (!name.endsWith(".rels")) continue;
    if (contentTypeFor(checked.ct, name) !== CT.rels) {
      fail(`关系部件 ${name} 没有正确声明 relationships ContentType`, "missing_rels_ct");
    }
  }
  return checked;
}

/** ODF 包（.odt）预检：mimetype、manifest、加密、宏、签名。 */
export function checkOdfPackage(zip, { forEdit = false } = {}) {
  const expectedMime = "application/vnd.oasis.opendocument.text";
  if (!zip.hasFile("mimetype")) fail("ODT 包缺少 mimetype 条目", "odf_missing_mimetype");
  if (zip.sorted[0]?.name !== "mimetype" || zip.get("mimetype").method !== 0) {
    fail("ODT 的 mimetype 必须是第一个未压缩（store）条目", "odf_mimetype_rule");
  }
  const mimeText = zip.readText("mimetype");
  if (mimeText !== expectedMime) fail(`不是 ODT 文本包（mimetype=${mimeText}）`, "odf_mimetype_mismatch");
  if (!zip.hasFile("META-INF/manifest.xml")) fail("ODT 缺少 META-INF/manifest.xml", "odf_missing_manifest");
  const manifestDoc = parseXmlSafe(zip.read("META-INF/manifest.xml"));
  if (manifestDoc.root.namespaceURI !== NS.manifest || manifestDoc.root.localName !== "manifest") {
    fail("ODT META-INF/manifest.xml 根元素或命名空间不正确", "odf_bad_manifest");
  }
  for (const el of manifestDoc.elements) {
    if (el.localName === "encryption-data") fail("ODT 含加密数据（manifest encryption-data），不支持加密文档", "odf_encrypted");
  }
  const unsupported = [];
  const macroEvidence = [];
  const signatureEvidence = [];
  for (const name of zip.names) {
    if (/^(?:Basic|Scripts)\//.test(name) || /^META-INF\/(?:document|macro)?signatures\.xml$/i.test(name) || name === "META-INF/macrosignatures.xml") {
      if (name.startsWith("META-INF/") && /signature/i.test(name)) signatureEvidence.push(name);
      else macroEvidence.push(name);
    }
  }
  for (const el of manifestDoc.elements) {
    const fullPath = docAttrByLocal(el, "full-path", NS.manifest);
    const mediaType = docAttrByLocal(el, "media-type", NS.manifest) || "";
    if (fullPath && /^(?:Basic|Scripts)(?:\/|$)/.test(fullPath)) macroEvidence.push(fullPath);
    if (/basic-library|script-module|macro/i.test(mediaType)) macroEvidence.push(`${fullPath || "?"} (${mediaType})`);
  }
  if (macroEvidence.length) {
    if (forEdit) fail(`ODT 含宏/脚本（${macroEvidence.slice(0, 2).join("、")}），拒绝处理`, "macro_unsupported");
    unsupported.push({ feature: "macro", part: "META-INF/manifest.xml", reason: macroEvidence.slice(0, 3).join("；") });
  }
  if (signatureEvidence.length) {
    if (forEdit) fail(`ODT 含数字签名（${signatureEvidence.slice(0, 2).join("、")}），拒绝处理`, "signature_unsupported");
    unsupported.push({ feature: "signature", part: "META-INF", reason: signatureEvidence.slice(0, 3).join("；") });
  }
  return { manifestDoc, unsupported };
}

function docAttrByLocal(el, local, ns = undefined) {
  const a = el.attrs.find((x) => x.localName === local && (ns === undefined || x.namespaceURI === ns));
  return a ? a.value : undefined;
}
