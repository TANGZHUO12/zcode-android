// PPTX 审阅解析：经典批注（p:cmLst / p:cm + p:cmAuthor lastIdx/clrIdx）与备注（notesSlide body placeholder）严格分开；
// 现代 2018 批注单独列入 unsupportedFeatures，绝不混进经典批注计数。PPT 正文块供语义 diff 使用。

import { posix } from "node:path";
import { NS, RT, CT } from "./opc.mjs";

const P_NS = NS.p;
const A_NS = NS.a;

function pAttr(el, local) {
  return el.attrs.find((a) => a.localName === local && a.namespaceURI === "")?.value
    ?? el.attrs.find((a) => a.qname === local)?.value;
}

export function aParagraphText(doc, pEl) {
  let out = "";
  const walk = (node) => {
    for (const item of node.content) {
      if (item.type !== "element") continue;
      const ch = item.node;
      if (ch.localName === "t" && (ch.namespaceURI === A_NS || ch.namespaceURI === P_NS)) out += doc.textContent(ch);
      else if (ch.localName === "br") out += "\n";
      else walk(ch);
    }
  };
  walk(pEl);
  return out.toWellFormed();
}

function childByLocal(node, local, ns = undefined) {
  return node.children.find((c) => c.localName === local && (ns === undefined || c.namespaceURI === ns)) || null;
}

export function slideParagraphs(doc) {
  return doc.elements.filter((n) => n.localName === "p" && n.namespaceURI === A_NS);
}

function extractNoteBodyText(doc) {
  const sps = doc.elements.filter((n) => n.localName === "sp" && n.namespaceURI === P_NS);
  const bodyTexts = [];
  const fallbackTexts = [];
  const skipTypes = new Set(["sldImg", "sldNum", "dt", "ftr", "hdr"]);
  for (const sp of sps) {
    const nvSpPr = childByLocal(sp, "nvSpPr", P_NS);
    const nvPr = nvSpPr ? childByLocal(nvSpPr, "nvPr", P_NS) : null;
    const ph = nvPr ? childByLocal(nvPr, "ph", P_NS) : null;
    const phType = ph ? (pAttr(ph, "type") || "body") : null;
    if (phType && skipTypes.has(phType)) continue;
    const txBody = childByLocal(sp, "txBody", P_NS);
    if (!txBody) continue;
    const paras = slideParagraphs(doc).filter((p) => doc.ancestors(p).includes(txBody));
    const text = paras.map((p) => aParagraphText(doc, p).trim()).filter(Boolean).join("\n").trim();
    if (!text) continue;
    if (phType === "body") bodyTexts.push(text);
    else fallbackTexts.push(text);
  }
  const chosen = bodyTexts.length ? bodyTexts : fallbackTexts;
  return { text: chosen.join("\n\n"), bodyPlaceholderCount: bodyTexts.length };
}

/** 解析 PPTX（opc 已由 openOpc 打开）。 */
export function analyzePptx(opc, { forEdit = false } = {}) {
  const zip = opc.zip;
  const presentationPart = opc.mainPart;
  const presDoc = opc.getXml(presentationPart);
  if (!presDoc) throw new Error("PPTX 缺少 presentation.xml");
  const presRels = opc.relsForPart(presentationPart).rels;
  const unsupportedFeatures = [...(opc.unsupported || [])];
  const commentIssues = [];

  // 幻灯片顺序按 presentation.xml sldIdLst 与精确 RT.slide
  const sldIdNodes = presDoc.descendants().filter((n) => n.localName === "sldId" && n.namespaceURI === P_NS);
  const slides = [];
  for (let i = 0; i < sldIdNodes.length; i++) {
    const rid = presDoc.attrNs(sldIdNodes[i], NS.officeRel, "id")?.value ?? sldIdNodes[i].attrs.find((a) => a.qname === "r:id")?.value;
    const rel = rid ? presRels.find((r) => r.id === rid) : null;
    if (!rel || rel.targetMode !== "Internal" || rel.type !== RT.slide || !zip.hasFile(rel.resolved)) {
      commentIssues.push(`第 ${i + 1} 个 sldId 的关系无效或不是精确 RT.slide（rid=${rid}）`);
      continue;
    }
    const doc = opc.getXml(rel.resolved);
    const number = slides.length + 1;
    const paras = [];
    slideParagraphs(doc).forEach((pEl, idx) => {
      const text = aParagraphText(doc, pEl).trim();
      if (text) paras.push({ index: idx, text, xmlOffset: pEl.start, node: pEl });
    });
    slides.push({ number, slideIndex: number, path: rel.resolved, relId: rid, doc, paragraphs: paras });
  }

  const linkedSlidePaths = new Set(slides.map((s) => s.path));
  for (const name of zip.names) {
    if (/^ppt\/slides\/slide\d+\.xml$/i.test(name) && zip.hasFile(name) && !linkedSlidePaths.has(name)) {
      unsupportedFeatures.push({ feature: "unlisted-slide-part", part: name, reason: "幻灯片部件存在但未在 sldIdLst 中列出" });
    }
  }

  // commentAuthors（精确 RT.commentAuthors）
  const presDir = posix.dirname(presentationPart);
  const authorRel = presRels.find((r) => r.type === RT.commentAuthors && r.targetMode === "Internal" && zip.hasFile(r.resolved));
  const conventionalAuthors = `${presDir}/commentAuthors.xml`;
  const authorsPart = (authorRel ? authorRel.resolved : null) || (zip.hasFile(conventionalAuthors) ? conventionalAuthors : null);
  if (authorsPart && !authorRel) unsupportedFeatures.push({ feature: "unlinked-comment-authors", part: authorsPart, reason: "commentAuthors.xml 未通过精确 RT.commentAuthors 挂到 presentation" });

  const authors = [];
  const authorById = new Map();
  if (authorsPart) {
    const aDoc = opc.getXml(authorsPart);
    if (opc.contentTypeFor(authorsPart) !== CT.pptxCommentAuthors) {
      commentIssues.push(`commentAuthors 部件 ContentType 不正确：${opc.contentTypeFor(authorsPart)}`);
    }
    const nodes = aDoc.elements.filter((n) => n.localName === "cmAuthor" && n.namespaceURI === P_NS);
    for (const node of nodes) {
      const id = pAttr(node, "id");
      const name = pAttr(node, "name");
      const initials = pAttr(node, "initials");
      const lastIdxRaw = pAttr(node, "lastIdx");
      const clrIdxRaw = pAttr(node, "clrIdx");
      const validUint = (v) => typeof v === "string" && /^\d+$/.test(v) && Number(v) <= 4294967295;
      if (!validUint(id)) commentIssues.push(`p:cmAuthor id 非法：${id}`);
      if (name === undefined || initials === undefined || !validUint(lastIdxRaw) || !validUint(clrIdxRaw)) {
        commentIssues.push(`p:cmAuthor 缺少必需的 name/initials/lastIdx/clrIdx 或值非 unsignedInt（id=${id}）`);
      }
      const key = String(id);
      if (authorById.has(key)) commentIssues.push(`p:cmAuthor id 重复：${key}`);
      const rec = {
        id: key,
        idNum: validUint(id) ? Number(id) : null,
        name: name ?? "",
        initials: initials ?? "",
        lastIdxRaw: lastIdxRaw ?? "0",
        lastIdx: validUint(lastIdxRaw) ? Number(lastIdxRaw) : 0,
        clrIdxRaw: clrIdxRaw ?? "0",
        clrIdx: validUint(clrIdxRaw) ? Number(clrIdxRaw) : 0,
        node,
        doc: aDoc,
      };
      authorById.set(key, rec);
      authors.push(rec);
    }
  }

  // 经典批注部件：来自幻灯片精确 RT.comments 且根为 NS.p 的 p:cmLst
  const commentPartToSlides = new Map();
  for (const slide of slides) {
    const sRels = opc.relsForPart(slide.path).rels;
    const paths = [...new Set(sRels.filter((r) => r.type === RT.comments && r.targetMode === "Internal" && zip.hasFile(r.resolved)).map((r) => r.resolved))];
    for (const p of paths) {
      if (!commentPartToSlides.has(p)) commentPartToSlides.set(p, []);
      commentPartToSlides.get(p).push(slide);
    }
  }

  const candidateParts = new Set([...commentPartToSlides.keys()]);
  for (const name of zip.names) {
    if (name.startsWith("ppt/comments/") && name.endsWith(".xml") && zip.hasFile(name)) candidateParts.add(name);
    if (name === "ppt/authors.xml" || /^ppt\/comments\/modernComment/i.test(name)) {
      unsupportedFeatures.push({ feature: "pptx-modern-comments", part: name, reason: "PPT 2018 现代批注独立于经典 p:cmLst；document_review/edit 不把它们混入经典批注" });
    }
  }

  const classicRecords = [];
  const seenPair = new Set();
  for (const part of [...candidateParts].sort()) {
    const doc = opc.getXml(part);
    if (!doc || doc.root.localName !== "cmLst" || doc.root.namespaceURI !== P_NS) {
      if (part !== "ppt/authors.xml" && !part.endsWith("modernComment_1.xml") && !/modernComment/i.test(part)) {
        // 非经典根（例如现代批注）不作为经典批注读
      }
      continue;
    }
    if (opc.contentTypeFor(part) !== CT.pptxComments) commentIssues.push(`经典批注部件 ${part} ContentType 不是 ${CT.pptxComments}`);
    const slideList = commentPartToSlides.get(part) || [];
    const slide = slideList.length === 1 ? slideList[0] : null;
    if (!commentPartToSlides.has(part)) unsupportedFeatures.push({ feature: "orphan-classic-comments", part, reason: "经典批注部件存在但未通过精确 RT.comments 挂到幻灯片" });
    if (slideList.length > 1) unsupportedFeatures.push({ feature: "shared-classic-comments-part", part, reason: `批注部件被 ${slideList.length} 张幻灯片同时引用` });

    const cmNodes = doc.root.children.filter((n) => n.localName === "cm" && n.namespaceURI === P_NS);
    cmNodes.forEach((node, index) => {
      const authorId = pAttr(node, "authorId");
      const idxRaw = pAttr(node, "idx");
      const dt = pAttr(node, "dt") ?? null;
      const posNode = childByLocal(node, "pos", P_NS);
      const pos = posNode ? { x: Number(pAttr(posNode, "x") ?? 0), y: Number(pAttr(posNode, "y") ?? 0) } : null;
      const textNode = childByLocal(node, "text", P_NS);
      const text = textNode ? doc.textContent(textNode) : "";
      const author = authorById.get(String(authorId)) || null;
      const idxNum = idxRaw !== undefined && /^\d+$/.test(idxRaw) ? Number(idxRaw) : -1;
      if (authorId === undefined || !author) commentIssues.push(`p:cm 引用了不存在的 authorId=${authorId}（部件 ${part}）`);
      if (idxNum < 1 || !Number.isSafeInteger(idxNum) || idxNum > 4294967295) commentIssues.push(`p:cm idx 必须是正整数（收到 ${idxRaw}）`);
      const pairKey = `${authorId}:${idxRaw}`;
      if (seenPair.has(pairKey)) commentIssues.push(`同一作者的批注 (authorId, idx)=(${pairKey}) 在文档中重复（跨页也须唯一）`);
      seenPair.add(pairKey);
      const id = `${authorId}:${idxRaw}`;
      classicRecords.push({
        id,
        part,
        doc,
        node,
        textNode,
        authorId: Number(authorId),
        authorIdRaw: authorId ?? null,
        idx: idxNum >= 1 ? idxNum : null,
        idxRaw: idxRaw ?? null,
        dt,
        pos,
        text,
        author,
        slide,
        slides: slideList,
        index,
      });
    });
  }

  const items = [];
  const classicIds = new Set();
  for (const r of classicRecords) {
    let id = r.id;
    let n = 1;
    while (classicIds.has(id)) id = `${r.id}#${n++}`;
    classicIds.add(id);
    r.itemId = id;
    items.push({
      id,
      commentId: id,
      kind: "classicComment",
      type: "classicComment",
      commentType: "classic",
      category: "comment",
      channel: "classicComments",
      part: r.part,
      text: r.text,
      author: r.author ? r.author.name : null,
      authorId: Number.isFinite(r.authorId) ? r.authorId : null,
      initials: r.author ? r.author.initials : null,
      authorLastIdx: r.author ? r.author.lastIdx : null,
      authorClrIdx: r.author ? r.author.clrIdx : null,
      idx: r.idx,
      date: r.dt,
      pos: r.pos,
      slide: r.slide ? r.slide.number : (r.slides[0] ? r.slides[0].number : null),
      locator: {
        part: r.part,
        commentId: id,
        authorId: Number.isFinite(r.authorId) ? r.authorId : null,
        idx: r.idx,
        idxRaw: r.idxRaw,
        slide: r.slide ? r.slide.number : (r.slides[0] ? r.slides[0].number : null),
        slidePart: r.slide ? r.slide.path : (r.slides[0] ? r.slides[0].path : null),
        xmlOffset: r.node.start,
      },
    });
  }

  // 备注：每张幻灯片的精确 RT.notesSlide（与经典批注完全分开）
  const noteRecords = [];
  const linkedNotesParts = new Set();
  for (const slide of slides) {
    const sRels = opc.relsForPart(slide.path).rels;
    const paths = [...new Set(sRels.filter((r) => r.type === RT.notesSlide && r.targetMode === "Internal" && zip.hasFile(r.resolved)).map((r) => r.resolved))];
    for (const p of paths) {
      linkedNotesParts.add(p);
      const doc = opc.getXml(p);
      if (!doc) continue;
      const { text, bodyPlaceholderCount } = extractNoteBodyText(doc);
      noteRecords.push({ part: p, doc, slide, text, bodyPlaceholderCount, orphan: false });
    }
  }
  for (const name of zip.names) {
    if (/^ppt\/notesSlides\/notesSlide[^/]*\.xml$/i.test(name) && zip.hasFile(name) && !linkedNotesParts.has(name)) {
      const doc = opc.getXml(name);
      if (!doc) continue;
      const { text, bodyPlaceholderCount } = extractNoteBodyText(doc);
      unsupportedFeatures.push({ feature: "orphan-notes-slide", part: name, reason: "备注部件存在但未通过精确 RT.notesSlide 挂到幻灯片" });
      noteRecords.push({ part: name, doc, slide: null, text, bodyPlaceholderCount, orphan: true });
    }
  }
  noteRecords.forEach((r, i) => {
    r.id = `note:${r.slide ? r.slide.number : `part:${r.part}`}:${i}`;
    items.push({
      id: r.id,
      kind: "note",
      type: "note",
      category: "note",
      channel: "notes",
      part: r.part,
      text: r.text,
      hasText: r.text.trim() !== "",
      slide: r.slide ? r.slide.number : null,
      locator: {
        part: r.part,
        notesId: r.id,
        slide: r.slide ? r.slide.number : null,
        slidePart: r.slide ? r.slide.path : null,
        xmlOffset: r.doc.root.start,
      },
    });
  });

  // PPT 正文块（按幻灯片顺序、段落在页内顺序）
  const bodyBlocks = [];
  for (const slide of slides) {
    slide.paragraphs.forEach((p, idx) => {
      bodyBlocks.push({
        index: bodyBlocks.length,
        slide: slide.number,
        paraIndex: idx,
        text: p.text,
        locator: { part: slide.path, slide: slide.number, slidePart: slide.path, paraIndex: idx, xmlOffset: p.xmlOffset },
      });
    });
  }

  const summary = {
    slides: slides.length,
    classicComments: classicRecords.length,
    comments: classicRecords.length,
    notes: noteRecords.length,
    nonEmptyNotes: noteRecords.filter((r) => r.text.trim() !== "").length,
    commentAuthors: authors.length,
    bodyBlocks: bodyBlocks.length,
    unsupportedCount: unsupportedFeatures.length,
  };

  void forEdit;
  return {
    opc,
    format: "pptx",
    presentationPart,
    presDoc,
    slides,
    authorsPart,
    authors,
    authorById,
    authorsDoc: authorsPart ? opc.getXml(authorsPart) : null,
    commentPartToSlides,
    classicRecords,
    classicParts: [...new Set(classicRecords.map((r) => r.part))],
    noteRecords,
    bodyBlocks,
    items,
    summary,
    unsupportedFeatures,
    commentIssues,
    views: null,
  };
}

export function assertPptxReviewIntegrity(model, { sourceModel = null } = {}) {
  if (model.commentIssues.length > 0) throw new Error(`PPTX 经典批注完整性校验失败：${model.commentIssues[0]}`);
  for (const r of model.classicRecords) {
    if (!r.author) throw new Error(`批注 (authorId=${r.authorIdRaw}, idx=${r.idxRaw}) 的 authorId 在 commentAuthors 中不存在`);
    if (!Number.isInteger(r.idx) || r.idx < 1) throw new Error("批注 idx 必须是正整数");
    if (r.idx > r.author.lastIdx) throw new Error(`批注 idx=${r.idx} 超过作者 lastIdx=${r.author.lastIdx}（违反单调上界）`);
  }
  if (model.authors.length > 0) {
    if (!model.authorsPart || model.opc.contentTypeFor(model.authorsPart) !== CT.pptxCommentAuthors) {
      throw new Error("commentAuthors 部件或其 ContentType 缺失");
    }
  }
  for (const part of model.classicParts) {
    if (model.opc.contentTypeFor(part) !== CT.pptxComments) throw new Error(`经典批注部件 ${part} ContentType 不是精确 comments CT`);
  }
  if (sourceModel) {
    for (const oldAuthor of sourceModel.authors) {
      const now = model.authorById.get(oldAuthor.id);
      if (!now) throw new Error(`编辑后原评论作者 id=${oldAuthor.id} 丢失`);
      if (now.lastIdx < oldAuthor.lastIdx) throw new Error(`作者 ${oldAuthor.id} 的 lastIdx 减少（${oldAuthor.lastIdx} -> ${now.lastIdx}），违反只增不减`);
      if (now.clrIdx !== oldAuthor.clrIdx) throw new Error(`作者 ${oldAuthor.id} 的 clrIdx 被改动（${oldAuthor.clrIdx} -> ${now.clrIdx}）`);
    }
  }
  return true;
}
