// PPTX 经典批注编辑（纯内存）：只改 ppt/comments/ 与 ppt/commentAuthors.xml（必要时新建部件、精确关系与 Content Types）。
// 不碰幻灯片 XML、不改备注；author.lastIdx 只增不减（新批注 idx = max(lastIdx, maxExistingIdx) + 1，删批注绝不减 lastIdx），
// 既有作者 clrIdx 原样保留，新作者 clrIdx 取未用的合法颜色表下标（unsignedInt）。

import { posix } from "node:path";
import { CT, NS, RT, openOpc, parseRelationships } from "./opc.mjs";
import { applyXmlEdits, insertIntoRoot, parseXmlSafe } from "./xml-safe.mjs";
import { analyzePptx, assertPptxReviewIntegrity } from "./pptx-review.mjs";
import { withPrefixes, validateEditText, validateAuthor, validateIsoDate, defaultInitials } from "./edit-common.mjs";
import { normalizeOperationKind } from "./edit-docx.mjs";

const q = (p, local) => (p ? `${p}:${local}` : local);

export function preparePptxEditPreconditions(model) {
  if (model.commentIssues.length > 0) throw new Error(`PPTX 经典批注源结构异常，拒绝编辑：${model.commentIssues[0]}`);
  if (model.slides.length === 0) throw new Error("PPTX 没有任何通过精确 RT.slide 关系列出的幻灯片");
}

function freshPptxModel(state) {
  const opc = openOpc(state.createOverlay(), { format: "pptx", forEdit: false });
  const model = analyzePptx(opc, { forEdit: false });
  assertPptxReviewIntegrity(model, { sourceModel: null });
  return model;
}

/** 若源文件里存在 idx > lastIdx 的手工不一致，把 lastIdx 向上抬到最大 idx（只增不减），让不变量闭合。 */
function normalizeLastIdxUpward(state, model) {
  if (!model.authorsPart || model.authors.length === 0) return;
  const xml = state.readText(model.authorsPart);
  const doc = parseXmlSafe(xml);
  const edits = [];
  for (const a of model.authors) {
    const maxIdx = model.classicRecords.reduce((m, r) => (r.authorIdRaw === a.id && Number.isInteger(r.idx) ? Math.max(m, r.idx) : m), 0);
    if (a.lastIdx < maxIdx) {
      edits.push(...doc.setXmlAttrs(a.node, [{ qname: "lastIdx", value: String(maxIdx) }]));
    }
  }
  if (edits.length) state.setXml(model.authorsPart, applyXmlEdits(xml, edits));
}

function findSlideOrThrow(model, op) {
  const loc = op.locator && typeof op.locator === "object" ? op.locator : {};
  const slidePart = op.slidePart || loc.slidePart || null;
  if (slidePart) {
    const s = model.slides.find((x) => x.path === slidePart);
    if (!s) throw new Error(`找不到 slidePart=${slidePart} 对应的幻灯片`);
    return s;
  }
  const raw = op.slide ?? op.page ?? loc.slide;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > model.slides.length) {
    throw new Error(`PPT add_comment 需要有效 slide（1..${model.slides.length} 的页序号），收到 ${raw}`);
  }
  return model.slides[n - 1];
}

function ensurePptAuthorsPart(state, model) {
  const presDir = posix.dirname(model.presentationPart);
  const part = model.authorsPart || `${presDir}/commentAuthors.xml`;
  if (!state.hasFile(part)) {
    state.setXml(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmAuthorLst xmlns:p="${NS.p}"></p:cmAuthorLst>`);
  }
  state.ensureCtOverride(part, CT.pptxCommentAuthors);
  state.ensureRel(model.presentationPart, RT.commentAuthors, part);
  return part;
}

function ensureSlideClassicCommentPart(state, model, slide) {
  const relsPath = `${posix.dirname(slide.path)}/_rels/${posix.basename(slide.path)}.rels`;
  const existing = state.hasFile(relsPath)
    ? [...new Set(parseRelationships(state.readText(relsPath), relsPath).rels.filter((r) => r.type === RT.comments && r.targetMode === "Internal" && state.hasFile(r.resolved)).map((r) => r.resolved))]
    : [];
  if (existing.length > 1) throw new Error(`幻灯片 ${slide.number} 关联了多个经典批注部件（${existing.join(", ")}），为避免误写整次拒绝`);
  if (existing.length === 1) {
    state.ensureCtOverride(existing[0], CT.pptxComments);
    return existing[0];
  }
  const dir = `${posix.dirname(model.presentationPart)}/comments`;
  let n = slide.number;
  let part = `${dir}/comment${n}.xml`;
  while (state.hasFile(part)) { n++; part = `${dir}/comment${n}.xml`; }
  state.setXml(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmLst xmlns:p="${NS.p}"></p:cmLst>`);
  state.ensureCtOverride(part, CT.pptxComments);
  state.ensureRel(slide.path, RT.comments, part);
  return part;
}

function nextClrIdx(model) {
  const used = new Set(model.authors.map((a) => a.clrIdx));
  for (let i = 0; i < 10; i++) if (!used.has(i)) return i;
  return model.authors.length % 10; // ECMA：颜色表长度由应用定，更多作者时循环取模
}

function ensureAuthorRecord(state, model, { explicitAuthorId = null, name, initials, allowReuseByName = true }) {
  const authorsPart = ensurePptAuthorsPart(state, model);
  let authorIdStr = null;
  if (explicitAuthorId !== undefined && explicitAuthorId !== null && explicitAuthorId !== "") {
    const s = String(explicitAuthorId);
    if (!/^\d+$/.test(s) || Number(s) > 4294967295) throw new Error(`authorId 必须是 unsignedInt：${s}`);
    authorIdStr = String(Number(s));
  } else if (allowReuseByName && name !== undefined && name !== null) {
    const hit = model.authors.find((a) => a.name === String(name));
    if (hit) authorIdStr = hit.id;
  } else if (allowReuseByName && (name === undefined || name === null) && model.authors.length > 0 && explicitAuthorId === null) {
    // 未指定作者时默认复用第一个既有作者（保持 clrIdx 与 lastIdx 归属一致）
    return { authorId: model.authors[0].id, authorsPart };
  }

  if (authorIdStr !== null && model.authorById.has(authorIdStr)) return { authorId: authorIdStr, authorsPart };

  if (authorIdStr === null) {
    let maxId = -1;
    for (const a of model.authors) if (a.idNum !== null) maxId = Math.max(maxId, a.idNum);
    authorIdStr = String(maxId + 1);
  }
  const cleanName = validateAuthor(name, "Reviewer");
  const cleanInitials = initials !== undefined && initials !== null
    ? validateEditText(String(initials), "initials")
    : defaultInitials(cleanName);
  const clrIdx = nextClrIdx(model);

  const xml = state.readText(authorsPart);
  const wrapped = withPrefixes(xml, [{ uri: NS.p, prefix: "p" }], (doc, pfx) => {
    const p = pfx.p;
    const frag = `<${q(p, "cmAuthor")} id="${authorIdStr}" name="${xmlEscapeAttr(cleanName)}" initials="${xmlEscapeAttr(cleanInitials)}" lastIdx="0" clrIdx="${clrIdx}"/>`;
    return insertIntoRoot(doc, frag, "end");
  });
  state.setXml(authorsPart, wrapped.xml);
  return { authorId: authorIdStr, authorsPart };
}

function xmlEscapeAttr(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replace(/\r/g, "&#13;").replace(/\n/g, "&#10;").replace(/\t/g, "&#9;");
}

function pAttrValue(el, local) {
  return el.attrs.find((a) => a.localName === local && a.namespaceURI === "")?.value
    ?? el.attrs.find((a) => a.qname === local)?.value;
}

/**
 * edit/delete 专用精确匹配：
 * - 必须给出完整 authorId+idx 或合法 commentId（"authorId:idx"）；只给 part / slide / 半个 authorId 一律拒绝，不因恰好一条就改删；
 * - commentId 给定了就必须符合格式并参与过滤，绝不因格式不含 ":" 被忽略；
 * - authorId / idx / commentId / part / slide 之间取精确 AND 交集，由调用方要求唯一命中。
 */
function findClassicTargets(model, op) {
  if (op.locator !== undefined && op.locator !== null && (typeof op.locator !== "object" || Array.isArray(op.locator))) {
    throw new Error("PPT 批注操作的 locator 必须是对象");
  }
  const loc = op.locator && typeof op.locator === "object" ? op.locator : {};
  const preds = [];

  const authorVals = [];
  for (const v of [op.authorId, loc.authorId]) {
    if (v !== undefined && v !== null) {
      if (!/^\d+$/.test(String(v)) || Number(v) > 4294967295) throw new Error(`PPT authorId 非法（须为 unsignedInt）：${v}`);
      authorVals.push(String(Number(v)));
    }
  }
  const idxVals = [];
  const pushIdx = (v) => {
    if (v !== undefined && v !== null) {
      if (!/^\d+$/.test(String(v)) || Number(v) < 1 || Number(v) > 4294967295) throw new Error(`PPT idx 非法（须为正整数）：${v}`);
      idxVals.push(String(Number(v)));
    }
  };
  pushIdx(op.idx);
  if (op.idx === undefined || op.idx === null) pushIdx(op.idxRaw);
  pushIdx(loc.idx);
  if (loc.idx === undefined || loc.idx === null) pushIdx(loc.idxRaw);

  // 显式 commentId（含 locator.commentId / op.id）必须格式合法且进入交集。
  const cidVals = [];
  if (op.commentId !== undefined && op.commentId !== null) cidVals.push(op.commentId);
  if (op.commentId === undefined && (typeof op.id === "string" || typeof op.id === "number")) cidVals.push(op.id);
  if (loc.commentId !== undefined && loc.commentId !== null) cidVals.push(loc.commentId);
  for (const rawCid of cidVals) {
    const c = String(rawCid);
    if (!/^\d+:\d+$/.test(c)) {
      throw new Error(`PPT commentId 非法（必须为 "authorId:idx" 格式，收到 ${c.slice(0, 64)}）`);
    }
    const [ca, cb] = c.split(":");
    const an = Number(ca), cn = Number(cb);
    if (!Number.isSafeInteger(an) || an > 4294967295 || !Number.isSafeInteger(cn) || cn < 1 || cn > 4294967295) {
      throw new Error(`PPT commentId 数值越界（${c.slice(0, 64)}）`);
    }
    authorVals.push(String(an));
    idxVals.push(String(cn));
  }

  // 完整身份下限：authorId 与 idx 两组都必须非空（合法 commentId 已分别补入）。
  if (authorVals.length === 0 || idxVals.length === 0) {
    throw new Error("PPT edit_comment/delete_comment 必须显式给出 commentId 或完整 authorId+idx（可来自 locator）；只给 part/slide 或单一字段不能定位批注，拒绝改删");
  }
  for (const av of authorVals) preds.push((r) => String(r.authorIdRaw) === av || Number(r.authorIdRaw) === Number(av));
  for (const iv of idxVals) preds.push((r) => Number(r.idxRaw) === Number(iv));

  for (const pv of [op.part, loc.part]) {
    if (pv !== undefined && pv !== null && pv !== "") {
      const partStr = String(pv);
      preds.push((r) => r.part === partStr);
    }
  }
  for (const sv of [op.slide, loc.slide]) {
    if (sv !== undefined && sv !== null && sv !== "") {
      const n = Number(sv);
      if (!Number.isInteger(n)) throw new Error(`PPT slide 页序号必须是整数（收到 ${sv}）`);
      preds.push((r) => r.slides.some((s) => s.number === n) || Boolean(r.slide && r.slide.number === n));
    }
  }

  return model.classicRecords.filter((r) => preds.every((fn) => fn(r)));
}

export async function applyPptxOperations(state, operations, initialModel) {
  // 源若存在 lastIdx 小于已有 idx 的手工不一致，先向上归一（单调不减），保证后续不变量成立。
  normalizeLastIdxUpward(state, initialModel);
  const results = [];

  for (let index = 0; index < operations.length; index++) {
    const op = operations[index];
    const rawKind = normalizeOperationKind(op);
    let kind = rawKind;
    if (kind === "add_annotation") kind = "add_comment";
    if (kind === "edit_annotation") kind = "edit_comment";
    if (kind === "delete_annotation") kind = "delete_comment";
    const model = freshPptxModel(state);

    if (kind === "add_comment") {
      const slide = findSlideOrThrow(model, op);
      const text = validateEditText(op.text ?? op.contents, "comment.text", { allowEmpty: true });
      const commentsPart = ensureSlideClassicCommentPart(state, model, slide);

      const explicitAuthorId = op.authorId ?? null;
      const authorName = op.author !== undefined ? String(op.author) : undefined;
      const { authorId } = ensureAuthorRecord(state, model, {
        explicitAuthorId,
        name: authorName,
        initials: op.initials,
      });

      // 刷新作者列表以拿准确 oldLastIdx（保证单调）
      const authorsPart = ensurePptAuthorsPart(state, model);
      const aXml = state.readText(authorsPart);
      const aDoc = parseXmlSafe(aXml);
      const authorNode = aDoc.elements.find((el) => el.localName === "cmAuthor" && String(el.attrs.find((a) => a.localName === "id")?.value) === String(authorId));
      if (!authorNode) throw new Error(`内部错误：找不到刚确定的 authorId=${authorId} 作者节点`);
      const oldLastRaw = authorNode.attrs.find((a) => a.localName === "lastIdx")?.value ?? "0";
      const oldLast = Number(oldLastRaw);
      if (!Number.isInteger(oldLast) || oldLast < 0) throw new Error(`作者 lastIdx 非负整数校验失败：${oldLastRaw}`);
      const maxExistingIdx = model.classicRecords.reduce((m, r) => (String(r.authorIdRaw) === String(Number(authorId)) ? Math.max(m, Number(r.idxRaw) || 0) : m), 0);
      const newIdx = Math.max(oldLast, maxExistingIdx) + 1;
      const newLast = newIdx;

      if (newLast !== oldLast) {
        const updated = aDoc.setXmlAttrs(authorNode, [{ qname: "lastIdx", value: String(newLast) }]);
        state.setXml(authorsPart, applyXmlEdits(aXml, updated));
      }

      // 再解析一次最新 authors，确保 clrIdx 未变、lastIdx 已更新
      const checkAuthors = freshPptxModel(state);
      const authorAfter = checkAuthors.authorById.get(String(authorId));
      if (!authorAfter || authorAfter.lastIdx < oldLast) throw new Error("内部错误：作者 lastIdx 未保持单调递增");

      // 写批注条目
      const px = Math.trunc(Number(op.pos?.x ?? op.x ?? 0));
      const py = Math.trunc(Number(op.pos?.y ?? op.y ?? 0));
      if (!Number.isFinite(px) || !Number.isFinite(py) || Math.abs(px) > 1e9 || Math.abs(py) > 1e9) throw new Error("批注 pos.x / pos.y 超出范围");
      const dt = validateIsoDate(op.date);
      const cXml = state.readText(commentsPart);
      const wrapped = withPrefixes(cXml, [{ uri: NS.p, prefix: "p" }], (doc, pfx) => {
        const p = pfx.p;
        const frag = `<${q(p, "cm")} authorId="${Number(authorId)}" idx="${newIdx}" dt="${xmlEscapeAttr(dt)}"><${q(p, "pos")} x="${px}" y="${py}"/><${q(p, "text")}>${xmlEscapeText(text)}</${q(p, "text")}></${q(p, "cm")}>`;
        return insertIntoRoot(doc, frag, "end");
      });
      state.setXml(commentsPart, wrapped.xml);

      results.push({
        index, op: kind, authorId: Number(authorId), idx: newIdx, commentId: `${Number(authorId)}:${newIdx}`,
        part: commentsPart, slide: slide.number, lastIdx: newLast, text,
      });
      continue;
    }

    if (kind === "edit_comment") {
      const matches = findClassicTargets(model, op);
      if (matches.length !== 1) throw new Error(`PPT edit_comment 目标匹配数为 ${matches.length}（需要唯一 authorId+idx 或 locator）`);
      const target = matches[0];
      const text = validateEditText(op.text ?? op.contents, "comment.text", { allowEmpty: true });
      const dt = op.date !== undefined ? validateIsoDate(op.date) : null;
      let xml = state.readText(target.part);
      const wrapped = withPrefixes(xml, [{ uri: NS.p, prefix: "p" }], (doc, pfx) => {
        // withPrefixes 可能在根上新增 xmlns:p 声明导致子元素字符偏移整体平移；不能拿旧 node.start 去新 doc 找节点。
        // (authorId, idx) 在预检已保证全文档唯一，按精确命名空间 + (authorId, idx) 在新 doc 里定位，兼容默认 ns / 其它前缀。
        const node = doc.elements.find((el) =>
          el.localName === "cm" && el.namespaceURI === NS.p &&
          String(Number(pAttrValue(el, "authorId"))) === String(Number(target.authorIdRaw)) &&
          Number(pAttrValue(el, "idx")) === Number(target.idxRaw)
        );
        if (!node) throw new Error("内部错误：经典批注按 (authorId, idx) 在新文档中未找到");
        const edits = [];
        const textEl = node.children.find((c) => c.localName === "text" && c.namespaceURI === NS.p);
        if (textEl) {
          edits.push(...doc.replaceXmlInner(textEl, xmlEscapeText(text)));
        } else {
          // 源缺 p:text 时只插入 p:text（放在 extLst 前或末尾），绝不替换整个 cm 内部从而抹掉 p:pos。
          const frag = `<${q(pfx.p, "text")}>${xmlEscapeText(text)}</${q(pfx.p, "text")}>`;
          if (node.selfClosing) {
            edits.push(...doc.replaceXmlInner(node, frag));
          } else {
            const extLst = node.children.find((c) => c.localName === "extLst" && c.namespaceURI === NS.p);
            const at = extLst ? extLst.start : node.innerEnd;
            edits.push({ start: at, end: at, text: frag });
          }
        }
        if (dt) {
          edits.push(...doc.setXmlAttrs(node, [{ qname: "dt", value: dt }]));
        }
        return applyXmlEdits(doc.xml, edits);
      });
      xml = wrapped.xml;
      state.setXml(target.part, xml);
      results.push({ index, op: kind, authorId: target.authorId, idx: target.idx, commentId: target.id, part: target.part, text });
      continue;
    }

    if (kind === "delete_comment") {
      const matches = findClassicTargets(model, op);
      if (matches.length !== 1) throw new Error(`PPT delete_comment 目标匹配数为 ${matches.length}（需要唯一 authorId+idx 或 locator）`);
      const target = matches[0];
      // 只删 p:cm 元素本身：commentAuthors 的 lastIdx / clrIdx 一字不动，slide XML / 备注不动。
      const xml = state.readText(target.part);
      state.setXml(target.part, applyXmlEdits(xml, [{ start: target.node.start, end: target.node.end, text: "" }]));
      results.push({ index, op: kind, deletedCommentId: target.id, authorId: target.authorId, idx: target.idx, part: target.part });
      continue;
    }

    throw new Error(`PPTX 不支持 operation 类型：${rawKind}（经典批注支持 add_comment / edit_comment / delete_comment）`);
  }
  return results;
}


function xmlEscapeText(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/\r/g, "&#13;");
}

export function pptxSemanticSignature(model) {
  const comments = model.classicRecords.map((r) => ({
    part: r.part,
    authorId: String(r.authorIdRaw),
    idx: String(r.idxRaw),
    text: r.text,
    author: r.author ? r.author.name : null,
    pos: r.pos ? { x: r.pos.x, y: r.pos.y } : null,
    dt: r.dt ?? null,
  })).sort((a, b) => (`${a.part}|${a.authorId}|${a.idx}`).localeCompare(`${b.part}|${b.authorId}|${b.idx}`));
  const authors = model.authors.map((a) => ({ id: a.id, lastIdx: a.lastIdx, clrIdx: a.clrIdx }))
    .sort((a, b) => Number(a.id) - Number(b.id));
  return { comments, authors };
}
