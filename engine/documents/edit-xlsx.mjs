// XLSX 传统批注编辑（纯内存）：只改目标批注所在的 comments XML（必要时新建 comments / VML / 关系 / Content Types），
// 传统与线程批注严格分开：线程批注、persons、sharedStrings、样式与公式一律不碰；未改条目本地记录原字节不动。

import { posix } from "node:path";
import { CT, NS, RT, openOpc, parseRelationships, ensureDefaultContentType } from "./opc.mjs";
import { parseXmlSafe, applyXmlEdits, xmlEscape, insertIntoRoot } from "./xml-safe.mjs";
import { analyzeXlsx, normalizeCellRef, cellRefToPosition } from "./xlsx-review.mjs";
import { withPrefixes, validateEditText, validateAuthor } from "./edit-common.mjs";
import { normalizeOperationKind } from "./edit-docx.mjs";

const RT_VML = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing";
const CT_VML = "application/vnd.openxmlformats-officedocument.vmlDrawing";
const VML_NS = "urn:schemas-microsoft-com:vml";
const OFFICE_VML_NS = "urn:schemas-microsoft-com:office:office";
const EXCEL_VML_NS = "urn:schemas-microsoft-com:office:excel";
const S_NS = NS.s;
const R_NS = NS.officeRel;

const q = (p, local) => (p ? `${p}:${local}` : local);

/**
 * 传统批注与 VML 批注框覆盖检查（保守防“旧批注无框”）：
 * - 对有传统批注的工作表，要求存在 legacyDrawing、精确 RT_VML 内部关系、VML 部件可读且每个批注单元格都有对应 Note shape；
 * - 对 0 条传统批注的工作表不做 shape 覆盖要求（其 legacyDrawing 关系合法性由写后 assertLegacyDrawingRefs 统一回读核验）。
 */
export function assertXlsxTraditionalVmlCoverage(model, zip) {
  const recsBySheet = new Map();
  for (const r of model.traditionalRecords) {
    if (!r.sheet) continue;
    if (!recsBySheet.has(r.sheet.path)) recsBySheet.set(r.sheet.path, []);
    recsBySheet.get(r.sheet.path).push(r);
  }
  for (const sheet of model.sheets) {
    const recs = recsBySheet.get(sheet.path) || [];
    if (recs.length === 0) continue;
    const wsDoc = zip.hasFile(sheet.path) ? parseXmlSafe(zip.read(sheet.path)) : null;
    if (!wsDoc) throw new Error(`工作表 ${sheet.name} XML 不可读，无法核对批注 VML 批注框`);
    const ld = wsDoc.root.children.find((c) => c.localName === "legacyDrawing");
    if (!ld) {
      throw new Error(`工作表 ${sheet.name} 有 ${recs.length} 条传统批注但缺少 legacyDrawing/VML 批注框，保守拒绝编辑（请先由 Excel/WPS 补齐批注框）`);
    }
    const rid = wsDoc.attrNs(ld, R_NS, "id")?.value || ld.attrs.find((a) => a.qname === "r:id")?.value;
    const dir = posix.dirname(sheet.path);
    const relsPath = `${dir && dir !== "." ? `${dir}/` : ""}_rels/${posix.basename(sheet.path)}.rels`;
    if (!rid || !zip.hasFile(relsPath)) {
      throw new Error(`工作表 ${sheet.name} 传统批注的 legacyDrawing r:id=${rid} 缺少关系部件，拒绝编辑`);
    }
    const rels = parseRelationships(zip.readText(relsPath), relsPath);
    const rel = rels.byId.get(rid);
    if (!rel || rel.targetMode !== "Internal" || rel.type !== RT_VML || !zip.hasFile(rel.resolved)) {
      throw new Error(`工作表 ${sheet.name} 传统批注的 legacyDrawing 关系不是精确内部 VML drawing（Type=${rel ? rel.type : "缺失"}），拒绝编辑`);
    }
    const vmlDoc = parseXmlSafe(zip.read(rel.resolved));
    const noteKeys = new Set();
    for (const shape of vmlDoc.elements) {
      if (shape.localName !== "shape" || shape.namespaceURI !== VML_NS) continue;
      const cd = shape.children.find((c) => c.localName === "ClientData");
      if (!cd) continue;
      const objType = cd.attrs.find((a) => a.localName === "ObjectType")?.value;
      if (objType && objType !== "Note") continue;
      const rowEl = cd.children.find((c) => c.localName === "Row");
      const colEl = cd.children.find((c) => c.localName === "Column");
      const rowText = rowEl ? vmlDoc.textContent(rowEl).trim() : "";
      const colText = colEl ? vmlDoc.textContent(colEl).trim() : "";
      if (/^\d+$/.test(rowText) && /^\d+$/.test(colText)) noteKeys.add(`${Number(rowText)}:${Number(colText)}`);
    }
    const missing = [];
    for (const r of recs) {
      const pos = cellRefToPosition(r.ref);
      if (!pos) throw new Error(`传统批注 ref=${r.ref} 无法解析单元格位置`);
      if (!noteKeys.has(`${pos.row - 1}:${pos.col - 1}`)) missing.push(r.ref);
    }
    if (missing.length > 0) {
      throw new Error(`工作表 ${sheet.name} 有 ${missing.length} 条已有传统批注（如 ${missing.slice(0, 5).join(",")}）在 VML 中缺少对应批注框 shape（已有批注缺 VML shape），保守拒绝编辑以免只给新批注建框而让旧批注无框`);
    }
  }
}

export function prepareXlsxEditPreconditions(model) {
  if (model.commentIssues.length > 0) throw new Error(`XLSX 传统批注源数据异常，拒绝编辑：${model.commentIssues[0]}`);
  if (model.sheetIssues.length > 0) throw new Error(`XLSX 工作表关系异常，拒绝编辑：${model.sheetIssues[0]}`);
  if (model.sheets.length === 0) throw new Error("XLSX 没有任何可识别的工作表");
  assertXlsxTraditionalVmlCoverage(model, model.opc.zip);
}

function freshXlsxModel(state) {
  const overlay = state.createOverlay();
  const opc = openOpc(overlay, { format: "xlsx", forEdit: false });
  const model = analyzeXlsx(opc, { forEdit: false });
  if (model.commentIssues.length > 0) throw new Error(`编辑后 XLSX 批注结构异常：${model.commentIssues[0]}`);
  if (model.sheetIssues.length > 0) throw new Error(`编辑后 XLSX 工作表关系异常：${model.sheetIssues[0]}`);
  assertXlsxTraditionalVmlCoverage(model, overlay);
  return model;
}

function findSheetOrThrow(model, op, { required = true } = {}) {
  let spec = op.sheet ?? op.sheetName ?? op.locator?.sheetName ?? (typeof op.locator?.sheet === "string" || typeof op.locator?.sheet === "number" ? op.locator.sheet : undefined);
  const explicitIdx = op.sheetIndex ?? op.locator?.sheetIndex;
  if ((spec === undefined || spec === null || spec === "") && explicitIdx !== undefined) spec = explicitIdx;

  // commentId 形如 Sheet!A1 时也可提取工作表名
  let cid = op.commentId ?? (typeof op.id === "string" ? op.id : undefined);
  if ((spec === undefined || spec === null || spec === "") && typeof cid === "string" && cid.includes("!")) {
    const bang = cid.lastIndexOf("!");
    const left = cid.slice(0, bang);
    spec = left;
  }

  let found = null;
  if (spec !== undefined && spec !== null && spec !== "") {
    found = model.sheets.find((s) => s.name === String(spec)) || null;
    if (!found) {
      const n = Number(spec);
      if (Number.isInteger(n) && n >= 1 && n <= model.sheets.length && String(spec).trim() !== "") {
        // 纯数字字符串优先按 1 起序号解释（和 read_document 一致），名称恰好为数字时上面 exact name 已优先
        found = model.sheets[n - 1];
      }
    }
  } else {
    // 编辑/删除已有批注时可通过 part 或 commentId 定位到传统批注所属 sheet
    const part = op.part || op.locator?.part;
    if (part) {
      const rec = model.traditionalRecords.find((r) => r.part === part);
      if (rec && rec.sheet) found = rec.sheet;
    }
  }
  if (!found && required) throw new Error(`找不到目标工作表（sheet=${spec ?? "未给"}；可用 sheet 名称或从 1 起的序号）`);
  return found;
}

/** 所有显式 sheet/sheetName/sheetIndex 与 locator 内同名字段都必须各自可解析且指向同一张表，否则拒绝（不允许静默忽略错误的 sheetName）。 */
function resolveExplicitSheetHints(model, op, loc) {
  const hints = [];
  const addSpec = (v) => { if (v !== undefined && v !== null && v !== "") hints.push({ type: "spec", value: v }); };
  const addIdx = (v) => { if (v !== undefined && v !== null && v !== "") hints.push({ type: "index", value: v }); };
  addSpec(op.sheet);
  addSpec(op.sheetName);
  addIdx(op.sheetIndex);
  if (typeof loc.sheet === "string" || typeof loc.sheet === "number") addSpec(loc.sheet);
  addSpec(loc.sheetName);
  addIdx(loc.sheetIndex);
  if (hints.length === 0) return null;

  const resolved = hints.map((h) => {
    if (h.type === "index") {
      const n = Number(h.value);
      if (!Number.isInteger(n) || n < 1 || n > model.sheets.length) {
        throw new Error(`找不到目标工作表（sheetIndex=${h.value} 超出 1..${model.sheets.length}），拒绝按 ref 全表猜第一张`);
      }
      return model.sheets[n - 1];
    }
    const s = findSheetOrThrow(model, { sheet: h.value }, { required: true });
    if (!s) throw new Error(`找不到目标工作表（sheet=${h.value}），拒绝按 ref 全表猜第一张`);
    return s;
  });
  const firstPath = resolved[0].path;
  if (resolved.some((s) => s.path !== firstPath)) {
    throw new Error("工作表定位条件冲突（sheet / sheetName / sheetIndex / locator 内提示指向不同工作表），拒绝编辑");
  }
  return resolved[0];
}

function resolveCellTarget(model, op, { forAdd = false } = {}) {
  if (op.locator !== undefined && op.locator !== null && (typeof op.locator !== "object" || Array.isArray(op.locator))) {
    throw new Error("XLSX locator 必须是对象");
  }
  const loc = op.locator && typeof op.locator === "object" ? op.locator : {};
  const directRawRef = op.cell ?? op.ref ?? loc.ref ?? loc.cell;
  let rawRef = directRawRef;
  const cid = op.commentId ?? (typeof op.id === "string" || typeof op.id === "number" ? op.id : undefined) ?? loc.commentId;
  const cidProvided = cid !== undefined && cid !== null && cid !== "";
  if ((rawRef === undefined || rawRef === null || rawRef === "") && typeof cid === "string" && cid.includes("!")) {
    rawRef = cid.slice(cid.lastIndexOf("!") + 1);
  }
  if (forAdd && (rawRef === undefined || rawRef === null || rawRef === "")) throw new Error("XLSX add_comment 必须给 cell（或 ref，如 \"B2\"）");
  const ref = rawRef !== undefined && rawRef !== null && rawRef !== "" ? normalizeCellRef(String(rawRef)) : null;
  if (rawRef !== undefined && rawRef !== null && rawRef !== "" && !ref) {
    throw new Error(`非法单元格引用（传统批注只支持单个单元格如 A1，不支持范围）：${rawRef}`);
  }

  let sheet = resolveExplicitSheetHints(model, op, loc);

  if (forAdd) {
    if (!sheet) sheet = findSheetOrThrow(model, op, { required: true });
    if (!sheet) throw new Error("add_comment 缺少目标工作表，拒绝按 ref 猜测");
    if (!ref) throw new Error("add_comment 缺少合法单元格引用 ref/cell");
    const existing = model.traditionalRecords.find((r) => r.sheet && r.sheet.path === sheet.path && r.ref === ref) || null;
    return { sheet, ref, existing };
  }

  // edit/delete：所有给定字段取精确交集，要求至少有 ref 或 commentId 标识，绝不只凭 sheet/part 或空条件选第一条。
  const preds = [];
  if (sheet) preds.push((r) => r.sheet && r.sheet.path === sheet.path);

  // commentId 里的 "Sheet!A1" 若给定了工作表名前缀，该前缀也必须能解析且与结果同表。
  if (!sheet && ref && typeof cid === "string" && cid.includes("!")) {
    const left = cid.slice(0, cid.lastIndexOf("!"));
    if (left) {
      const cidSheet = findSheetOrThrow(model, { sheet: left }, { required: true });
      preds.push((r) => r.sheet && r.sheet.path === cidSheet.path);
      sheet = cidSheet;
    }
  }

  for (const pv of [op.part, loc.part]) {
    if (pv !== undefined && pv !== null && pv !== "") {
      const partStr = String(pv);
      preds.push((r) => r.part === partStr);
    }
  }
  const directRefGiven = directRawRef !== undefined && directRawRef !== null && directRawRef !== "";
  if (ref && (directRefGiven || (typeof cid === "string" && cid.includes("!")))) {
    preds.push((r) => r.ref === ref);
  } else if (cidProvided) {
    const cidStr = String(cid);
    preds.push((r) => r.id === cidStr || r.baseId === cidStr);
  } else {
    throw new Error("传统批注编辑/删除必须显式给出 cell/ref（或 commentId / 含 ref 的 locator），拒绝仅凭 sheet/part 或空条件改删");
  }

  const matches = model.traditionalRecords.filter((r) => preds.every((fn) => fn(r)));
  if (matches.length > 1) {
    throw new Error(`传统批注定位条件匹配到 ${matches.length} 条批注（条件不唯一），拒绝选第一条修改/删除`);
  }
  const existing = matches[0] || null;
  if (existing) {
    if (!sheet) sheet = existing.sheet || null;
    if (!ref) ref = existing.ref;
  }
  return { sheet, ref, existing };
}

/** 在 comments XML 的 authors 列表中找 author 或追加新 author（绝不删已有 author，避免其它批注 authorId 错位）。 */
function ensureAuthorInCommentsXml(xmlText, authorName) {
  const wrapped = withPrefixes(xmlText, [{ uri: S_NS, prefix: "s" }], (doc, pfx) => {
    const s = pfx.s;
    const root = doc.root;
    let authorsEl = root.children.find((c) => c.localName === "authors" && c.namespaceURI === S_NS) || root.children.find((c) => c.localName === "authors");
    const commentListEl = root.children.find((c) => c.localName === "commentList") || null;
    if (!authorsEl) {
      const frag = `<${s}:authors><${s}:author>${xmlEscape(authorName)}</${s}:author></${s}:authors>`;
      if (commentListEl) return applyXmlEdits(doc.xml, [{ start: commentListEl.start, end: commentListEl.start, text: frag }]);
      return applyXmlEdits(doc.xml, [{ start: root.innerStart, end: root.innerStart, text: frag }]);
    }
    const authors = authorsEl.children.filter((c) => c.localName === "author").map((a) => doc.textContent(a));
    const idx = authors.indexOf(authorName);
    if (idx !== -1) return doc.xml; // 不变
    const frag = `<${s}:author>${xmlEscape(authorName)}</${s}:author>`;
    if (authorsEl.selfClosing) {
      // 自闭合 <authors/> 的 innerEnd 在 /> 之后，必须展开为 <authors>…</authors>，否则 author 落到 authors 外。
      const head = doc.xml.slice(authorsEl.start, authorsEl.openEnd - 2);
      return applyXmlEdits(doc.xml, [{ start: authorsEl.start, end: authorsEl.end, text: `${head}>${frag}</${authorsEl.qname}>` }]);
    }
    return applyXmlEdits(doc.xml, [{ start: authorsEl.innerEnd, end: authorsEl.innerEnd, text: frag }]);
  });
  // 重解析计算 authorId
  const d2 = parseXmlSafe(wrapped.xml);
  const authorsEl2 = d2.root.children.find((c) => c.localName === "authors") || d2.descendants().find((n) => n.localName === "author" && n.parent)?.parent;
  const list = authorsEl2 ? authorsEl2.children.filter((c) => c.localName === "author").map((a) => d2.textContent(a)) : [];
  const id = list.indexOf(authorName);
  if (id < 0) throw new Error("内部错误：写入 author 后未找到对应索引");
  return { xml: wrapped.xml, authorId: id, authorsCount: list.length };
}

function makeCommentXml({ ref, authorId, text, prefix = "s" }) {
  const p = (l) => q(prefix, l);
  return `<${p("comment")} ref="${xmlEscape(ref, { attribute: true })}" authorId="${authorId}"><${p("text")}><${p("t")} xml:space="preserve">${xmlEscape(text)}</${p("t")}></${p("text")}></${p("comment")}>`;
}

function newCommentsXml({ ref, authorId, text, author }) {
  // 默认 s 命名空间，干净通用
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><comments xmlns="${S_NS}"><authors><author>${xmlEscape(author)}</author></authors><commentList><comment ref="${xmlEscape(ref, { attribute: true })}" authorId="${authorId}"><text><t xml:space="preserve">${xmlEscape(text)}</t></text></comment></commentList></comments>`;
}

function buildVmlDocument(shapesXml) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xml xmlns:v="${VML_NS}" xmlns:o="${OFFICE_VML_NS}" xmlns:x="${EXCEL_VML_NS}"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>${shapesXml}</xml>`;
}

function vmlShapeXml({ prefixes, shapeId, zIndex, row0, col0 }) {
  const v = prefixes.v, o = prefixes.o, x = prefixes.x;
  const qv = (l) => q(v, l), qo = (l) => q(o, l), qx = (l) => q(x, l);
  return `<${qv("shape")} id="_x0000_s${shapeId}" type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt;z-index:${zIndex};visibility:hidden" fillcolor="#ffffe1" ${qo("insetmode")}="auto">`
    + `<${qv("fill")} color2="#ffffe1"/><${qv("shadow")} on="t" color="black" obscured="t"/><${qv("path")} ${qo("connecttype")}="none"/>`
    + `<${qv("textbox")} style="mso-direction-alt:auto"><div style="text-align:left"></div></${qv("textbox")}>`
    + `<${qx("ClientData")} ObjectType="Note"><${qx("MoveWithCells")}/><${qx("SizeWithCells")}/><${qx("Anchor")}>1, 15, 0, 2, 3, 15, 4, 16</${qx("Anchor")}><${qx("AutoFill")}>False</${qx("AutoFill")}><${qx("Row")}>${row0}</${qx("Row")}><${qx("Column")}>${col0}</${qx("Column")}></${qx("ClientData")}>`
    + `</${qv("shape")}>`;
}

function appendShapeToVmlXml(vmlXml, { row0, col0, extraIndex = 0 }) {
  const wrapped = withPrefixes(vmlXml, [{ uri: VML_NS, prefix: "v" }, { uri: OFFICE_VML_NS, prefix: "o" }, { uri: EXCEL_VML_NS, prefix: "x" }], (doc, pfx) => {
    let maxShape = 1025;
    for (const el of doc.elements) {
      const id = el.attrs.find((a) => a.localName === "id")?.value || "";
      const m = /_x0000_s(\d+)$/.exec(id);
      if (m) maxShape = Math.max(maxShape, Number(m[1]) + 1);
    }
    const existingShapes = doc.elements.filter((e) => e.localName === "shape" && e.parent === doc.root).length;
    const frag = vmlShapeXml({ prefixes: pfx, shapeId: maxShape + extraIndex, zIndex: existingShapes + 1 + extraIndex, row0, col0 });
    return insertIntoRoot(doc, frag, "end");
  });
  return wrapped.xml;
}

function removeVmlShapeForCell(vmlXml, ref) {
  const pos = cellRefToPosition(ref);
  if (!pos) throw new Error(`删除批注时无法解析单元格位置 ${ref}`);
  // VML 是 XML，先严格解析；若含非 XML 条件段无法安全解析则整次拒绝，绝不跳过留孤儿批注框。
  const wrapped = withPrefixes(vmlXml, [{ uri: VML_NS, prefix: "v" }, { uri: EXCEL_VML_NS, prefix: "x" }], (doc) => {
    const shapesToRemove = [];
    for (const shape of doc.elements) {
      if (shape.localName !== "shape" || shape.parent !== doc.root) continue;
      const cd = shape.children.find((c) => c.localName === "ClientData");
      if (!cd) continue;
      const objType = cd.attrs.find((a) => a.localName === "ObjectType")?.value;
      if (objType && objType !== "Note") continue;
      const rowText = cd.children.find((c) => c.localName === "Row")?.content.find((i) => i.type === "text")?.value;
      const colText = cd.children.find((c) => c.localName === "Column")?.content.find((i) => i.type === "text")?.value;
      if (Number(String(rowText).trim()) === pos.row - 1 && Number(String(colText).trim()) === pos.col - 1) shapesToRemove.push(shape);
    }
    if (shapesToRemove.length === 0) return doc.xml;
    return applyXmlEdits(doc.xml, shapesToRemove.map((n) => ({ start: n.start, end: n.end, text: "" })));
  });
  return wrapped.xml;
}

function nextFreePartName(state, preferredName) {
  if (!state.hasFile(preferredName) && !state.baseZip.hasFile(preferredName)) return preferredName;
  const dir = posix.dirname(preferredName);
  const base = posix.basename(preferredName).replace(/\.xml$/, "");
  let n = 2;
  while (state.hasFile(`${dir}/${base}_${n}.xml`)) n++;
  return `${dir}/${base}_${n}.xml`;
}

/** 给某张工作表确保有 VML drawing 与 legacyDrawing（返回 VML 部件路径）。 */
function ensureSheetVml(state, model, sheet) {
  const wsXml = state.readText(sheet.path);
  const wsDoc = parseXmlSafe(wsXml);
  const ld = wsDoc.root.children.find((c) => c.localName === "legacyDrawing");
  const sRelsPath = state.hasFile(`${posix.dirname(sheet.path)}/_rels/${posix.basename(sheet.path)}.rels`)
    ? `${posix.dirname(sheet.path)}/_rels/${posix.basename(sheet.path)}.rels`
    : null;
  let vmlRel = null;
  if (sRelsPath) {
    const rels = parseRelationships(state.readText(sRelsPath), sRelsPath);
    vmlRel = rels.rels.find((r) => r.type === RT_VML && r.targetMode === "Internal" && state.hasFile(r.resolved)) || null;
  }

  if (ld) {
    const rid = wsDoc.attrNs(ld, R_NS, "id")?.value || ld.attrs.find((a) => a.qname === "r:id" || a.localName === "id")?.value;
    if (rid && sRelsPath) {
      const rels = parseRelationships(state.readText(sRelsPath), sRelsPath);
      const target = rels.byId.get(rid);
      if (target && target.targetMode === "Internal" && target.type === RT_VML && state.hasFile(target.resolved)) return target.resolved;
    }
  }

  // 新建 VML 部件与关系
  const wbDir = posix.dirname(model.workbookPart);
  const drawDir = `${wbDir}/drawings`;
  let n = sheet.index;
  let vmlPart = `${drawDir}/vmlDrawing${n}.vml`;
  while (state.hasFile(vmlPart)) { n++; vmlPart = `${drawDir}/vmlDrawing${n}.vml`; }
  state.setXml(vmlPart, buildVmlDocument(""));
  // 确保 vml Default ContentType
  const ctCur = state.readText("[Content_Types].xml");
  const ctNext = ensureDefaultContentType(ctCur, "vml", CT_VML);
  if (ctNext !== ctCur) state.setXml("[Content_Types].xml", ctNext);

  const relRes = state.ensureRel(sheet.path, RT_VML, vmlPart);

  if (ld) {
    // 已有 legacyDrawing 但 rid 指的不是有效 VML：把 r:id 更新为新 rel id（其余 worksheet 字节不动）
    const next = withPrefixes(wsXml, [{ uri: R_NS, prefix: "r" }], (doc, pfx) => {
      const freshLd = doc.root.children.find((c) => c.localName === "legacyDrawing");
      return applyXmlEdits(doc.xml, doc.setXmlAttrs(freshLd, [{ qname: `${pfx.r}:id`, namespaceURI: R_NS, localName: "id", value: relRes.id }]));
    });
    state.setXml(sheet.path, next.xml);
  } else {
    const next = withPrefixes(wsXml, [{ uri: NS.s, prefix: "s" }, { uri: R_NS, prefix: "r" }], (doc, pfx) => {
      const sTag = q(pfx.s, "legacyDrawing");
      const frag = `<${sTag} ${pfx.r}:id="${relRes.id}"/>`;
      const root = doc.root;
      const afterNames = new Set(["legacyDrawingHF", "picture", "oleObjects", "controls", "webPublishItems", "tableParts", "extLst"]);
      const beforeNode = root.children.find((c) => afterNames.has(c.localName));
      if (beforeNode) return applyXmlEdits(doc.xml, [{ start: beforeNode.start, end: beforeNode.start, text: frag }]);
      return insertIntoRoot(doc, frag, "end");
    });
    state.setXml(sheet.path, next.xml);
  }
  return vmlPart;
}


export async function applyXlsxOperations(state, operations) {
  const results = [];
  for (let index = 0; index < operations.length; index++) {
    const op = operations[index];
    const rawKind = normalizeOperationKind(op);
    let kind = rawKind;
    if (kind === "add_annotation") kind = "add_comment";
    if (kind === "edit_annotation") kind = "edit_comment";
    if (kind === "delete_annotation") kind = "delete_comment";
    const model = freshXlsxModel(state);

    if (kind === "add_comment") {
      const text = validateEditText(op.text ?? op.contents, "comment.text", { allowEmpty: true });
      const author = validateAuthor(op.author);
      const { sheet, ref } = resolveCellTarget(model, op, { forAdd: true });
      if (!ref) throw new Error("add_comment 缺少合法单元格引用 ref/cell");
      if (model.traditionalRecords.some((r) => r.sheet && r.sheet.path === sheet.path && r.ref === ref)) {
        throw new Error(`${sheet.name}!${ref} 已有传统批注，请用 edit_comment 修改（线程批注与传统批注分开处理）`);
      }

      // 找该工作表已有的精确 comments 部件
      const sRelsPath = `${posix.dirname(sheet.path)}/_rels/${posix.basename(sheet.path)}.rels`;
      const commentParts = state.hasFile(sRelsPath)
        ? parseRelationships(state.readText(sRelsPath), sRelsPath).rels.filter((r) => r.type === RT.comments && r.targetMode === "Internal" && state.hasFile(r.resolved)).map((r) => r.resolved)
        : [];
      let commentsPart = commentParts[0] || model.traditionalRecords.find((r) => r.sheet && r.sheet.path === sheet.path)?.part || null;
      if (!commentsPart) {
        const wbDir = posix.dirname(model.workbookPart);
        const candidate = `${wbDir}/comments${sheet.index}.xml`;
        commentsPart = nextFreePartName(state, candidate);
      }

      if (!state.hasFile(commentsPart)) {
        const freshXml = newCommentsXml({ ref, authorId: 0, text, author });
        // 已经包含本条 comment，避免重复添加！
        state.setXml(commentsPart, freshXml);
        state.ensureCtOverride(commentsPart, CT.xlsxComments);
        state.ensureRel(sheet.path, RT.comments, commentsPart);
        const vmlPart = ensureSheetVml(state, model, sheet);
        // 新建 VML 时为该 comments 中所有 comment 生成 VML shape
        const allRefs = parseXmlSafe(freshXml).elements.filter((n) => n.localName === "comment" && n.parent && n.parent.localName === "commentList").map((n) => n.attrs.find((a) => a.localName === "ref")?.value);
        let vmlXml = state.readText(vmlPart);
        allRefs.forEach((r, i) => {
          const pos = cellRefToPosition(r);
          if (pos) vmlXml = appendShapeToVmlXml(vmlXml, { row0: pos.row - 1, col0: pos.col - 1, extraIndex: i });
        });
        state.setXml(vmlPart, vmlXml);
        results.push({ index, op: kind, commentId: `${sheet.name}!${ref}`, sheet: sheet.name, ref, part: commentsPart, traditional: true });
        continue;
      }

      // 已有 comments 部件：追加 author（必要时）与 comment
      state.ensureCtOverride(commentsPart, CT.xlsxComments);
      state.ensureRel(sheet.path, RT.comments, commentsPart);
      let cXml = state.readText(commentsPart);
      const authorRes = ensureAuthorInCommentsXml(cXml, author);
      cXml = authorRes.xml;
      const fixed = withPrefixes(authorRes.xml, [{ uri: S_NS, prefix: "s" }], (doc, pfx) => {
        const listEl = doc.root.children.find((c) => c.localName === "commentList") || doc.descendants().find((n) => n.localName === "commentList");
        const frag = makeCommentXml({ ref, authorId: authorRes.authorId, text, prefix: pfx.s });
        if (!listEl) return insertIntoRoot(doc, `<${pfx.s}:commentList>${frag}</${pfx.s}:commentList>`, "end");
        if (listEl.selfClosing) return applyXmlEdits(doc.xml, [{ start: listEl.start, end: listEl.end, text: doc.xml.slice(listEl.start, listEl.openEnd - 2) + `>${frag}</${listEl.qname}>` }]);
        return applyXmlEdits(doc.xml, [{ start: listEl.innerEnd, end: listEl.innerEnd, text: frag }]);
      });
      state.setXml(commentsPart, fixed.xml);

      const vmlPart = ensureSheetVml(state, model, sheet);
      const pos = cellRefToPosition(ref);
      const nextVml = appendShapeToVmlXml(state.readText(vmlPart), { row0: pos.row - 1, col0: pos.col - 1, extraIndex: 0 });
      state.setXml(vmlPart, nextVml);

      results.push({ index, op: kind, commentId: `${sheet.name}!${ref}`, sheet: sheet.name, ref, part: commentsPart, traditional: true });
      continue;
    }

    if (kind === "edit_comment") {
      const text = validateEditText(op.text ?? op.contents, "comment.text", { allowEmpty: true });
      const { existing } = resolveCellTarget(model, op, { forAdd: false });
      if (!existing) throw new Error("未找到要修改的传统批注（线程批注不属于传统批注编辑范围）");
      let cXml = state.readText(existing.part);
      let authorId = existing.authorId;
      if (op.author !== undefined) {
        const ar = ensureAuthorInCommentsXml(cXml, validateAuthor(op.author));
        cXml = ar.xml;
        authorId = ar.authorId;
      }
      const wrapped = withPrefixes(cXml, [{ uri: S_NS, prefix: "s" }], (doc, pfx) => {
        const cEl = doc.elements.find((el) => el === existing.node || (el.localName === "comment" && el.start === existing.node.start));
        // existing.node 来自 freshXlsxModel，其 doc.xml 等于 state.readText(part)（author 更新后重解析了 cXml，因此按 ref 匹配最稳）
            const nodes = doc.elements.filter((el) => el.localName === "comment" && el.attrs.some((a) => a.localName === "ref" && normalizeCellRef(a.value) === existing.ref));
        if (nodes.length !== 1) throw new Error(`编辑批注时按 ref=${existing.ref} 匹配到 ${nodes.length} 个节点`);
        const targetNode = nodes[0];
        let textEl = targetNode.children.find((c) => c.localName === "text");
        const edits = [];
        if (op.author !== undefined) {
          edits.push(...doc.setXmlAttrs(targetNode, [{ qname: "authorId", value: String(authorId) }]));
        }
        if (textEl) {
          edits.push(...doc.replaceXmlInner(textEl, `<${pfx.s}:t xml:space="preserve">${xmlEscape(text)}</${pfx.s}:t>`));
        } else {
          const frag = `<${pfx.s}:text><${pfx.s}:t xml:space="preserve">${xmlEscape(text)}</${pfx.s}:t></${pfx.s}:text>`;
          edits.push(...doc.replaceXmlInner(targetNode, frag));
        }
        return applyXmlEdits(doc.xml, edits);
      });
      state.setXml(existing.part, wrapped.xml);
      results.push({ index, op: kind, commentId: existing.id, sheet: existing.sheet ? existing.sheet.name : null, ref: existing.ref, part: existing.part, text });
      continue;
    }

    if (kind === "delete_comment") {
      const { sheet, ref, existing } = resolveCellTarget(model, op, { forAdd: false });
      if (!existing) throw new Error("未找到要删除的传统批注");
      const cXml = state.readText(existing.part);
      const doc = parseXmlSafe(cXml);
      const nodes = doc.elements.filter((el) => el.localName === "comment" && el.attrs.some((a) => a.localName === "ref" && normalizeCellRef(a.value) === existing.ref));
      if (nodes.length !== 1) throw new Error(`删除批注时按 ref 匹配到 ${nodes.length} 个节点`);
      state.setXml(existing.part, applyXmlEdits(cXml, [{ start: nodes[0].start, end: nodes[0].end, text: "" }]));

      // 若该工作表有 VML 批注框，移除对应单元格的 ClientData Note shape（不动 worksheet XML 与 legacyDrawing 关系）
      if (sheet) {
        const sRelsPath = `${posix.dirname(sheet.path)}/_rels/${posix.basename(sheet.path)}.rels`;
        if (state.hasFile(sRelsPath)) {
          const vmlRel = parseRelationships(state.readText(sRelsPath), sRelsPath).rels.find((r) => r.type === RT_VML && r.targetMode === "Internal" && state.hasFile(r.resolved));
          if (vmlRel) {
            const vmlNext = removeVmlShapeForCell(state.readText(vmlRel.resolved), ref || existing.ref);
            state.setXml(vmlRel.resolved, vmlNext);
          }
        }
      }
      results.push({ index, op: kind, deletedCommentId: existing.id, sheet: sheet ? sheet.name : null, ref: existing.ref });
      continue;
    }

    throw new Error(`XLSX 不支持 operation 类型：${rawKind}`);
  }
  return results;
}

export function xlsxTraditionalSemanticSignature(model) {
  return model.traditionalRecords.map((r) => ({
    sheet: r.sheet ? r.sheet.name : null,
    sheetPart: r.sheet ? r.sheet.path : null,
    part: r.part,
    ref: r.ref,
    text: r.text,
    authorId: r.authorId,
    author: r.author,
  })).sort((a, b) => (`${a.sheetPart}!${a.ref}`).localeCompare(`${b.sheetPart}!${b.ref}`));
}
