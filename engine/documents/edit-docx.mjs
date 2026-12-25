// DOCX 审阅编辑（纯内存，全改完且全部校验通过才交给原子发布器；只写新文件，不原地覆盖）。
// 支持：add_comment（含 parentId 回复）、edit_comment、delete_comment（有回复默认拒删，cascade:true 可显式级联）、
// set_done、显式 accept_revision / reject_revision（文本与移动修订；移动自动联动源与目标两侧及 range markers）。

import { posix } from "node:path";
import { CT, NS, RT, openOpc } from "./opc.mjs";
import { parseXmlSafe, applyXmlEdits, xmlEscape, insertIntoRoot } from "./xml-safe.mjs";
import { analyzeDocx, assertDocxReviewIntegrity, isWn, isWns, wAttr, w14Attr, renderDocxInline } from "./docx-review.mjs";
import { nextParaIdGenerator } from "./review-common.mjs";
import { withPrefixes, validateEditText, validateAuthor, validateIsoDate, defaultInitials } from "./edit-common.mjs";

export function normalizeOperationKind(op) {
  if (!op || typeof op !== "object" || Array.isArray(op)) throw new Error("每个 operation 必须是对象");
  const a = op.op, b = op.type;
  if (a !== undefined && b !== undefined && a !== b) throw new Error(`operation 的 op 与 type 冲突：${a} vs ${b}`);
  const k = a ?? b;
  if (typeof k !== "string" || !k) throw new Error("operation 必须有字符串判别字段 op（或 type）");
  return k;
}

export function prepareDocxEditPreconditions(model) {
  assertDocxReviewIntegrity(model, { checkComplex: true });
  // 修订定位需要明确的数值 w:id（避免误伤同 id 不同类元素）。
  for (const r of model.revisionRecords) {
    if (r.wId === null || r.wId === undefined || !/^\d+$/.test(String(r.wId))) {
      throw new Error(`存在缺少数值 w:id 的修订元素（${r.kind}），为避免误改整次拒绝`);
    }
  }
  // w14:paraId 在同一 XML 部件内不得重复（移动/回复锚点稳定）。
  for (const s of model.storyParts) {
    const seen = new Set();
    for (const el of s.doc.elements) {
      const pid = w14Attr(s.doc, el, "paraId");
      if (pid) {
        if (seen.has(pid)) throw new Error(`${s.part} 存在重复 w14:paraId=${pid}，拒绝复杂歧义编辑`);
        seen.add(pid);
      }
    }
  }
}

function freshDocxModel(state, baseZip) {
  const overlay = createOverlay(state, baseZip);
  const opc = openOpc(overlay, { format: "docx", forEdit: false });
  const model = analyzeDocx(opc, { forEdit: false });
  assertDocxReviewIntegrity(model, { checkComplex: true });
  return model;
}

function createOverlay(state, baseZip) {
  // 延迟 require 循环避免：edit-common 已导出 createOverlayZip，这里直接走 state 上的方法（state.createOverlay 注入）。
  return state.createOverlay();
}

function allParaIdsSet(state, model) {
  const used = new Set();
  for (const s of model.storyParts) {
    for (const el of s.doc.elements) {
      const pid = w14Attr(s.doc, el, "paraId");
      if (pid) used.add(pid);
    }
  }
  if (model.commentsDoc) {
    for (const el of model.commentsDoc.elements) {
      const pid = w14Attr(model.commentsDoc, el, "paraId");
      if (pid) used.add(pid);
    }
  }
  // working 中刚写入的其它 XML 也可能带 paraId
  for (const part of state.touched) {
    if (!/\.xml$/.test(part) || part === "word/document.xml") continue;
    if (model.storyParts.some((s) => s.part === part) || part === model.commentsPart) continue;
    try {
      const d = parseXmlSafe(state.readText(part));
      for (const el of d.elements) { const p = w14Attr(d, el, "paraId"); if (p) used.add(p); }
    } catch {}
  }
  return used;
}

function ensureDocxXmlPart(state, model, kind) {
  const mainDir = posix.dirname(model.mainPart);
  if (kind === "comments") {
    const part = model.commentsPart || `${mainDir}/comments.xml`;
    if (!state.hasFile(part)) {
      state.setXml(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${NS.w}" xmlns:w14="${NS.w14}"></w:comments>`);
    }
    state.ensureCtOverride(part, CT.docxComments);
    state.ensureRel(model.mainPart, RT.comments, part);
    return part;
  }
  if (kind === "commentsExtended") {
    const part = model.commentsExPart || `${mainDir}/commentsExtended.xml`;
    if (!state.hasFile(part)) {
      state.setXml(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:commentsEx xmlns:w15="${NS.w15}"></w15:commentsEx>`);
    }
    state.ensureCtOverride(part, CT.docxCommentsExtended);
    state.ensureRel(model.mainPart, RT.commentsExtended, part);
    return part;
  }
  throw new Error(`未知 DOCX 辅助部件类型：${kind}`);
}

function lastParaNodeOfComment(doc, cEl) {
  const paras = doc.descendants(cEl, "p").filter((n) => isWns(n.namespaceURI));
  return paras.length ? paras[paras.length - 1] : null;
}

/** 确保目标批注最后一段有 w14:paraId（供 commentEx 使用），返回该 paraId。 */
function ensureCommentLastParaId(state, commentPart, commentWId) {
  let xml = state.readText(commentPart);
  let doc = parseXmlSafe(xml);
  const cEl = doc.elements.find((el) => isWn(el, "comment") && wAttr(doc, el, "id") === String(commentWId));
  if (!cEl) throw new Error(`找不到批注元素 w:id=${commentWId}`);
  let lastP = lastParaNodeOfComment(doc, cEl);
  if (!lastP) throw new Error(`批注 w:id=${commentWId} 没有段落，无法建立 commentEx`);
  const existing = w14Attr(doc, lastP, "paraId");
  if (existing) return existing;

  // 收集已有 paraId 防重
  const used = new Set();
  for (const el of doc.elements) { const p = w14Attr(doc, el, "paraId"); if (p) used.add(p); }
  const nextId = nextParaIdGenerator(used);
  const pid = nextId();
  const wrapped = withPrefixes(xml, [{ uri: NS.w14, prefix: "w14" }], (d, pfx) => {
    const freshComment = d.elements.find((el) => isWn(el, "comment") && wAttr(d, el, "id") === String(commentWId));
    const freshLast = lastParaNodeOfComment(d, freshComment);
    const w14p = pfx.w14;
    const edits = d.setXmlAttrs(freshLast, [{ qname: `${w14p}:paraId`, namespaceURI: NS.w14, localName: "paraId", value: pid }]);
    return applyXmlEdits(d.xml, edits);
  });
  state.setXml(commentPart, wrapped.xml);
  return pid;
}

function findCommentRecordOrThrow(model, op, label = "批注操作") {
  const loc = op.locator && typeof op.locator === "object" ? op.locator : {};
  const rawId = op.commentId ?? (typeof op.id === "string" || typeof op.id === "number" ? op.id : undefined) ?? loc.commentId ?? (loc.id !== undefined && op.revisionId === undefined && op.changeId === undefined ? loc.id : undefined);
  const partFilter = op.part || loc.part || null;
  let matches = [];
  if (rawId !== undefined && rawId !== null) {
    const key = String(rawId);
    matches = model.commentRecords.filter((r) => String(r.wId) === key && (!partFilter || r.commentPart === partFilter));
  } else if (op.paraId || loc.paraId) {
    const pid = op.paraId || loc.paraId;
    matches = model.commentRecords.filter((r) => r.paraIds.includes(pid) || r.lastParaId === pid);
  } else if (Number.isInteger(loc.xmlOffset) && (loc.part || loc.anchorPart)) {
    matches = model.commentRecords.filter((r) => r.el.start === loc.xmlOffset && (!partFilter || r.commentPart === partFilter));
  } else {
    throw new Error(`${label} 必须显式提供 commentId（或 locator.commentId / paraId）`);
  }
  if (matches.length === 0) throw new Error(`${label} 找不到目标批注（commentId=${rawId ?? loc.commentId ?? "未给"}）`);
  if (matches.length > 1) throw new Error(`${label} 匹配到多个批注（${matches.length} 个），请用 locator.part 进一步指定`);
  return matches[0];
}

function buildCommentParasXml(text, { firstParaId, lastParaId, nextPid, wp, w14p }) {
  const lines = text.split("\n");
  const ids = [];
  if (lines.length === 1) {
    ids.push(lastParaId || firstParaId || nextPid());
  } else {
    const first = firstParaId && firstParaId !== lastParaId ? firstParaId : nextPid();
    const last = lastParaId || nextPid();
    ids.push(first);
    for (let i = 1; i < lines.length - 1; i++) ids.push(nextPid());
    ids.push(last);
  }
  return lines.map((line, i) => `<${wp}:p ${w14p}:paraId="${ids[i]}"><${wp}:r><${wp}:t xml:space="preserve">${xmlEscape(line)}</${wp}:t></${wp}:r></${wp}:p>`).join("");
}

function makeNewCommentXml({ wId, text, author, initials, date, paraId, wp, w14p }) {
  const initAttr = initials ? ` ${wp}:initials="${xmlEscape(initials, { attribute: true })}"` : "";
  const dateAttr = date ? ` ${wp}:date="${xmlEscape(date, { attribute: true })}"` : "";
  return `<${wp}:comment ${wp}:id="${wId}" ${wp}:author="${xmlEscape(author, { attribute: true })}"${initAttr}${dateAttr}>`
    + `<${wp}:p ${w14p}:paraId="${paraId}"><${wp}:r><${wp}:t xml:space="preserve">${xmlEscape(text)}</${wp}:t></${wp}:r></${wp}:p>`
    + `</${wp}:comment>`;
}

/** 在 commentsExtended 里 upsert 一条 commentEx（paraId, paraIdParent, done）。 */
function upsertCommentEx(state, exPart, { paraId, paraIdParent = null, done = false, onlyDone = false }) {
  let xml = state.readText(exPart);
  const wrapped = withPrefixes(xml, [{ uri: NS.w15, prefix: "w15" }], (doc, pfx) => {
    const p15 = pfx.w15;
    const existing = doc.elements.find((el) => el.localName === "commentEx" && el !== doc.root &&
      (w15Val(doc, el, "paraId") === paraId || el.attrs.find((a) => a.localName === "paraId")?.value === paraId));
    const doneVal = done ? "1" : "0";
    if (existing) {
      const attrs = [];
      if (onlyDone) {
        const hasDone = existing.attrs.some((a) => a.localName === "done");
        attrs.push({ qname: hasDone ? existing.attrs.find((a) => a.localName === "done").qname : `${p15}:done`, namespaceURI: NS.w15, localName: "done", value: doneVal });
      } else {
        attrs.push({ qname: `${p15}:done`, namespaceURI: NS.w15, localName: "done", value: doneVal });
      }
      return applyXmlEdits(doc.xml, doc.setXmlAttrs(existing, attrs));
    }
    const parentAttr = paraIdParent ? ` ${p15}:paraIdParent="${xmlEscape(paraIdParent, { attribute: true })}"` : "";
    const fragment = `<${p15}:commentEx ${p15}:paraId="${xmlEscape(paraId, { attribute: true })}"${parentAttr} ${p15}:done="${doneVal}"/>`;
    return insertIntoRoot(doc, fragment, "end");
  });
  state.setXml(exPart, wrapped.xml);
}

function w15Val(doc, el, local) {
  return doc.attrNs(el, NS.w15, local)?.value ?? el.attrs.find((a) => a.localName === local)?.value;
}

function addAnchorToStoryXml(xmlText, storyPart, { paraId, anchorText, occurrence = 1, commentIdStr }) {
  const wrapped = withPrefixes(xmlText, [{ uri: NS.w, prefix: "w" }], (doc, pfx) => {
    const wp = pfx.w;
    const rs = `<${wp}:commentRangeStart ${wp}:id="${commentIdStr}"/>`;
    const re = `<${wp}:commentRangeEnd ${wp}:id="${commentIdStr}"/><${wp}:r><${wp}:commentReference ${wp}:id="${commentIdStr}"/></${wp}:r>`;

    const paras = doc.elements.filter((el) => isWn(el, "p") && !doc.ancestors(el).some((a) => isWn(a, "p")));
    let target = null;
    if (paraId) {
      target = paras.find((p) => {
        const p14 = doc.attrNs(p, NS.w14, "paraId")?.value ?? p.attrs.find((a) => a.localName === "paraId")?.value;
        return p14 === paraId;
      });
      if (!target) throw new Error(`${storyPart} 找不到 paraId=${paraId} 的段落作为批注锚点`);
    } else if (anchorText) {
      const matching = paras.filter((p) => renderDocxInline(doc, p, "final").includes(anchorText));
      if (occurrence < 1 || occurrence > matching.length) {
        throw new Error(`${storyPart} 找不到第 ${occurrence} 个含「${anchorText.slice(0, 40)}」的段落（共 ${matching.length} 个）`);
      }
      target = matching[occurrence - 1];
    } else {
      target = paras[paras.length - 1] || null;
    }

    if (!target) {
      // 空文档：在 w:body 里（sectPr 之前）插一个带锚点的新段落
      const body = doc.elements.find((el) => isWn(el, "body"));
      if (!body) throw new Error(`${storyPart} 没有 w:body，无法放置批注锚点`);
      const sectPr = body.children.find((c) => isWn(c, "sectPr"));
      const at = sectPr ? sectPr.start : (body.selfClosing ? body.openEnd : body.innerEnd);
      const pFrag = `<${wp}:p>${rs}${re}</${wp}:p>`;
      if (body.selfClosing) {
        return applyXmlEdits(doc.xml, [{ start: body.start, end: body.end, text: doc.xml.slice(body.start, body.openEnd - 2) + `>${pFrag}</${wp}:body>` }]);
      }
      return applyXmlEdits(doc.xml, [{ start: at, end: at, text: pFrag }]);
    }

    let startAt = target.innerStart;
    const pPr = target.children.find((c) => isWn(c, "pPr"));
    if (pPr) startAt = pPr.end;
    const endAt = target.innerEnd;
    if (target.selfClosing) {
      return applyXmlEdits(doc.xml, [{ start: target.start, end: target.end, text: doc.xml.slice(target.start, target.openEnd - 2) + `>${rs}${re}</${target.qname}>` }]);
    }
    if (startAt === endAt) {
      return applyXmlEdits(doc.xml, [{ start: startAt, end: startAt, text: rs + re }]);
    }
    return applyXmlEdits(doc.xml, [{ start: startAt, end: startAt, text: rs }, { start: endAt, end: endAt, text: re }]);
  });
  return wrapped.xml;
}

function convertDelTextInInner(doc, delNode) {
  const inner = doc.xml.slice(delNode.innerStart, delNode.innerEnd);
  const innerEdits = [];
  for (const el of doc.descendants(delNode)) {
    if (el.namespaceURI !== NS.w && !isWns(el.namespaceURI)) continue;
    if (el.localName !== "delText" && el.localName !== "delInstrText") continue;
    const targetLocal = el.localName === "delText" ? "t" : "instrText";
    const newQName = el.prefix ? `${el.prefix}:${targetLocal}` : targetLocal;
    // open 标签 qname 位于 < 之后
    const openNameStart = el.start + 1 - delNode.innerStart;
    innerEdits.push({ start: openNameStart, end: openNameStart + el.qname.length, text: newQName });
    if (!el.selfClosing && el.closeStart !== null) {
      const closeNameStart = el.closeStart + 2 - delNode.innerStart;
      innerEdits.push({ start: closeNameStart, end: closeNameStart + el.qname.length, text: newQName });
    }
  }
  return applyXmlEdits(inner, innerEdits);
}

function applyDocxRevisionOps(state, op, accept) {
  const model = freshDocxModel(state, state.baseZip);
  const label = accept ? "accept_revision" : "reject_revision";

  if (op.locator !== undefined && op.locator !== null && (typeof op.locator !== "object" || Array.isArray(op.locator))) {
    throw new Error(`${label} 的 locator 必须是对象`);
  }
  const loc = op.locator && typeof op.locator === "object" ? op.locator : {};
  const shortId = (v) => String(v).toWellFormed().slice(0, 64);

  // 1. 显式 op 级 ID 请求（revisionIds / changeIds / ids 数组 + revisionId / changeId 标量）。
  const rawArrayIds = [];
  for (const k of ["revisionIds", "changeIds", "ids"]) {
    if (op[k] !== undefined && op[k] !== null) {
      if (!Array.isArray(op[k])) throw new Error(`${label} 的 ${k} 必须是数组`);
      rawArrayIds.push(...op[k]);
    }
  }
  const rawScalarIds = [];
  for (const k of ["revisionId", "changeId"]) {
    if (op[k] !== undefined && op[k] !== null) rawScalarIds.push(op[k]);
  }
  if (rawArrayIds.length === 0 && rawScalarIds.length === 0 && (typeof op.id === "string" || typeof op.id === "number")) {
    rawScalarIds.push(op.id); // 兼容内部旧调用方；schema 公开字段是上面的 revisionId/changeId/revisionIds/changeIds
  }
  const requestedIds = [...new Set([...rawArrayIds, ...rawScalarIds].map((v) => String(v)))];
  if (requestedIds.length > 100) throw new Error("单次修订操作最多指定 100 个 revisionId/changeId");

  // 2. locator 自身的 ID 等值约束与其余字段约束分开保存，便于和 op 的 ID 集合做精确 AND。
  const P_locId = [];
  for (const k of ["revisionId", "changeId"]) {
    if (loc[k] !== undefined && loc[k] !== null) {
      const v = String(loc[k]);
      P_locId.push((rec) => rec.wId !== null && rec.wId !== undefined && String(rec.wId) === v);
    }
  }
  if (P_locId.length === 0 && loc.id !== undefined && loc.id !== null) {
    const v = String(loc.id);
    P_locId.push((rec) => rec.wId !== null && rec.wId !== undefined && String(rec.wId) === v);
  }

  const P_other = [];
  let hasSpecificAnchor = P_locId.length > 0;
  if (loc.part !== undefined && loc.part !== null && loc.part !== "") {
    const pv = String(loc.part);
    P_other.push((rec) => rec.part === pv);
  }
  if (op.part !== undefined && op.part !== null && op.part !== "") {
    const pv = String(op.part);
    P_other.push((rec) => rec.part === pv);
  }
  if (loc.kind !== undefined && loc.kind !== null && loc.kind !== "") {
    const kv = String(loc.kind);
    P_other.push((rec) => rec.kind === kv);
  }
  if (loc.xmlOffset !== undefined && loc.xmlOffset !== null) {
    if (!Number.isInteger(loc.xmlOffset)) throw new Error(`${label} 的 locator.xmlOffset 必须是整数`);
    const xv = loc.xmlOffset;
    P_other.push((rec) => rec.el.start === xv);
    hasSpecificAnchor = true;
  }
  for (const rawG of [op.groupId, loc.groupId]) {
    if (rawG !== undefined && rawG !== null && rawG !== "") {
      const gv = String(rawG);
      P_other.push((rec) => Boolean(rec.group) && (rec.group.key === gv || rec.group.name === gv));
      hasSpecificAnchor = true;
    }
  }
  for (const rawM of [op.moveName, loc.moveName]) {
    if (rawM !== undefined && rawM !== null && rawM !== "") {
      const mv = String(rawM);
      P_other.push((rec) => Boolean(rec.group) && rec.group.name === mv);
      hasSpecificAnchor = true;
    }
  }

  // 将匹配的元素集合折叠成“逻辑目标”：文本 ins/del 每条是独立目标；同一移动组的多个成员折叠为同一个移动组目标（整组联动）。
  const targetsOfRecords = (recs) => {
    const map = new Map();
    for (const rec of recs) {
      if (rec.kind === "insert" || rec.kind === "delete") {
        const key = `text:${rec.part}:${rec.el.start}`;
        if (!map.has(key)) map.set(key, { type: "text", rec, key });
      } else if (rec.kind === "moveFrom" || rec.kind === "moveTo") {
        const g = rec.group;
        if (!g) throw new Error(`移动修订 ${rec.wId} 未关联移动组，拒绝半处理`);
        if (!g.complete) throw new Error(`移动修订组 ${g.key} 不完整，拒绝接受/拒绝`);
        const key = `move:${g.key}`;
        if (!map.has(key)) map.set(key, { type: "move", g, part: g.part, doc: g.doc, key });
      }
    }
    return map;
  };

  const selectedTargets = new Map();
  const missingIds = [];
  const ambiguousIds = [];

  if (requestedIds.length > 0) {
    // 精确 AND：候选修订必须 wId===sel，同时满足 locator 的全部 ID 与非 ID 条件（loc.part/kind/xmlOffset/groupId 等）。
    const andFilters = [...P_locId, ...P_other];
    for (const sel of requestedIds) {
      const mSel = model.revisionRecords.filter((rec) => rec.wId !== null && String(rec.wId) === sel && andFilters.every((fn) => fn(rec)));
      if (mSel.length === 0) {
        missingIds.push(sel);
        continue;
      }
      const tSel = targetsOfRecords(mSel);
      if (tSel.size !== 1) {
        ambiguousIds.push(sel);
        continue;
      }
      for (const [k, t] of tSel) selectedTargets.set(k, t);
    }
    if (missingIds.length > 0) {
      const missingSet = new Set(missingIds);
      const touchesProp = model.propertyChanges.some((pc) => pc.wId !== null && missingSet.has(String(pc.wId)));
      const shown = missingIds.slice(0, 10).map(shortId).join(", ");
      throw new Error(`${label} 有 ${missingIds.length} 个请求的 revisionId/changeId 未命中匹配修订（${shown}${missingIds.length > 10 ? " 等" : ""}）${touchesProp ? "（部分未命中 ID 属于不支持的属性/格式修订）" : ""}；批量 ID 必须全部命中，整次拒绝不发布`);
    }
    if (ambiguousIds.length > 0) {
      const a0 = shortId(ambiguousIds[0]);
      throw new Error(`${label} 的 revisionId/changeId=${a0} 在指定条件下仍对应多个不同修订（跨正文/页眉、ins/del 类型或多个移动组同 id，歧义），拒绝按 id 全选；请用 locator.part / kind / xmlOffset 消歧`);
    }
  } else {
    // 未给显式 op ID：仅允许带明确锚点的 locator / groupId 定位，绝不按半截条件批量处理。
    if (!hasSpecificAnchor) {
      throw new Error(`${label} 必须显式给出 revisionId（或 revisionIds / changeIds / groupId）或含 revisionId/xmlOffset/groupId 的 locator`);
    }
    const allPreds = [...P_locId, ...P_other];
    const mAll = model.revisionRecords.filter((rec) => allPreds.every((fn) => fn(rec)));
    if (mAll.length === 0) {
      throw new Error(`没有找到匹配指定 locator/groupId 的可处理文本或移动修订（目标不存在、已处理或 locator 各字段不匹配）`);
    }
    const tAll = targetsOfRecords(mAll);
    if (tAll.size > 1) {
      throw new Error(`${label} 的 locator/groupId 匹配到 ${tAll.size} 个不同修订（歧义/多个目标），拒绝按宽泛条件全选；请用精确 locator 或显式 revisionIds 指定`);
    }
    for (const [k, t] of tAll) selectedTargets.set(k, t);
  }

  const selectedRunRecs = [];
  const selectedMoveGroups = new Map();
  for (const t of selectedTargets.values()) {
    if (t.type === "text") selectedRunRecs.push(t.rec);
    else selectedMoveGroups.set(t.g.key, { g: t.g, part: t.g.part, doc: t.g.doc });
  }
  if (selectedRunRecs.length === 0 && selectedMoveGroups.size === 0) {
    throw new Error(`${label} 没有选中任何可处理修订，整次拒绝`);
  }

  // 按部件收集编辑区间，一次性应用（先检查无嵌套/交叉重叠）
  const byPart = new Map(); // part -> { doc, xml, edits, handledSet }
  const bucketFor = (part, xml, doc) => {
    if (!byPart.has(part)) byPart.set(part, { part, xml, doc, edits: [] });
    return byPart.get(part);
  };

  const handledMoveRecSpans = new Set();
  for (const { g, part, doc } of selectedMoveGroups.values()) {
    const bucket = bucketFor(part, state.readText(part), doc);
    const text = bucket.xml;
    // 再次确认 doc 与 state.readText(part) 一致（fresh model 刚生成，一致）
    if (text !== doc.xml) throw new Error("内部状态不一致：移动修订模型文本已过期");
    if (accept) {
      // 源 moveFrom 删除；目标 moveTo 解包保留；range markers 移除。
      for (const rec of g.fromElements) bucket.edits.push({ start: rec.el.start, end: rec.el.end, text: "", _k: `${rec.el.start}:${rec.el.end}` });
      for (const r of g.fromRanges) {
        bucket.edits.push({ start: r.startNode.start, end: r.startNode.end, text: "", _k: `${r.startNode.start}:${r.startNode.end}` });
        bucket.edits.push({ start: r.endNode.start, end: r.endNode.end, text: "", _k: `${r.endNode.start}:${r.endNode.end}` });
      }
      for (const rec of g.toElements) bucket.edits.push({ start: rec.el.start, end: rec.el.end, text: text.slice(rec.el.innerStart, rec.el.innerEnd), _k: `${rec.el.start}:${rec.el.end}` });
      for (const r of g.toRanges) {
        bucket.edits.push({ start: r.startNode.start, end: r.startNode.end, text: "", _k: `${r.startNode.start}:${r.startNode.end}` });
        bucket.edits.push({ start: r.endNode.start, end: r.endNode.end, text: "", _k: `${r.endNode.start}:${r.endNode.end}` });
      }
    } else {
      // reject：源 moveFrom 解包恢复；目标 moveTo 删除；markers 移除。
      for (const rec of g.fromElements) bucket.edits.push({ start: rec.el.start, end: rec.el.end, text: text.slice(rec.el.innerStart, rec.el.innerEnd), _k: `${rec.el.start}:${rec.el.end}` });
      for (const r of g.fromRanges) {
        bucket.edits.push({ start: r.startNode.start, end: r.startNode.end, text: "", _k: `${r.startNode.start}:${r.startNode.end}` });
        bucket.edits.push({ start: r.endNode.start, end: r.endNode.end, text: "", _k: `${r.endNode.start}:${r.endNode.end}` });
      }
      for (const rec of g.toElements) bucket.edits.push({ start: rec.el.start, end: rec.el.end, text: "", _k: `${rec.el.start}:${rec.el.end}` });
      for (const r of g.toRanges) {
        bucket.edits.push({ start: r.startNode.start, end: r.startNode.end, text: "", _k: `${r.startNode.start}:${r.startNode.end}` });
        bucket.edits.push({ start: r.endNode.start, end: r.endNode.end, text: "", _k: `${r.endNode.start}:${r.endNode.end}` });
      }
    }
    for (const r of g.fromElements) handledMoveRecSpans.add(r.el.start);
    for (const r of g.toElements) handledMoveRecSpans.add(r.el.start);
  }

  for (const rec of selectedRunRecs) {
    const bucket = bucketFor(rec.part, state.readText(rec.part), rec.doc);
    const { el, doc } = rec;
    if (rec.kind === "insert") {
      bucket.edits.push({
        start: el.start,
        end: el.end,
        text: accept ? doc.xml.slice(el.innerStart, el.innerEnd) : "",
      });
    } else if (rec.kind === "delete") {
      bucket.edits.push({
        start: el.start,
        end: el.end,
        text: accept ? "" : convertDelTextInInner(doc, el),
      });
    }
  }

  const appliedParts = [];
  for (const { part, doc, edits } of byPart.values()) {
    // 去重完全相同区间（同一 move 的多个成员 id 重复选中）
    const uniq = [];
    const seen = new Set();
    for (const e of edits) {
      const key = `${e.start}:${e.end}:${e.text.length}:${e.text.slice(0, 32)}`;
      if (seen.has(`${e.start}:${e.end}`)) continue;
      seen.add(`${e.start}:${e.end}`);
      uniq.push(e);
    }
    void uniq;
    void seen;
    const cleanEdits = [];
    const rangeSeen = new Set();
    for (const e of edits) {
      const rk = `${e.start}:${e.end}`;
      if (rangeSeen.has(rk)) continue;
      rangeSeen.add(rk);
      cleanEdits.push({ start: e.start, end: e.end, text: e.text });
    }
    const nextXml = applyXmlEdits(doc.xml, cleanEdits);
    state.setXml(part, nextXml);
    appliedParts.push(part);
  }
  void handledMoveRecSpans;

  // 立即回读模型确认所选修订已处理干净（delText 转换、移动两侧与 markers 清理、ID 无悬空）。
  const after = freshDocxModel(state, state.baseZip);
  // 回执只报实际处理的修订元素 ID（未命中的 ID 早在上面整批拒绝，不会走到这里）。
  const handledIds = new Set();
  for (const rec of selectedRunRecs) if (rec.wId !== null && rec.wId !== undefined) handledIds.add(String(rec.wId));
  for (const { g } of selectedMoveGroups.values()) {
    for (const rec of [...g.fromElements, ...g.toElements]) if (rec.wId !== null && rec.wId !== undefined) handledIds.add(String(rec.wId));
  }
  return {
    targetRevisionIds: [...handledIds].sort(),
    moveGroupsHandled: selectedMoveGroups.size,
    partsChanged: appliedParts,
    afterSummary: after.summary,
  };
}

export async function applyDocxOperations(state, operations) {
  const results = [];
  for (let index = 0; index < operations.length; index++) {
    const op = operations[index];
    const rawKind = normalizeOperationKind(op);
    let kind = rawKind;
    if (kind === "set_comment_done") kind = "set_done";
    if (kind === "accept_change") kind = "accept_revision";
    if (kind === "reject_change") kind = "reject_revision";

    const model = freshDocxModel(state, state.baseZip);

    if (kind === "add_comment") {
      const text = validateEditText(op.text ?? op.contents, "comment.text");
      const author = validateAuthor(op.author);
      const initials = op.initials !== undefined ? validateEditText(String(op.initials), "initials") : defaultInitials(author);
      const date = validateIsoDate(op.date);
      const parentId = op.parentId ?? op.replyTo ?? (op.locator && op.locator.parentId) ?? null;

      // 计算新 w:id（所有故事批注锚点 id + 批注 id 的最大整数 + 1）
      let maxId = -1;
      for (const r of model.commentRecords) if (r.wIdNum !== null) maxId = Math.max(maxId, r.wIdNum);
      for (const s of model.storyParts) {
        for (const el of s.doc.elements) {
          if ((isWn(el, "commentRangeStart") || isWn(el, "commentRangeEnd") || isWn(el, "commentReference"))) {
            const idv = Number(wAttr(s.doc, el, "id"));
            if (Number.isInteger(idv)) maxId = Math.max(maxId, idv);
          }
        }
      }
      const wId = String(maxId + 1);
      const paraId = nextParaIdGenerator(allParaIdsSet(state, model))();
      const commentsPart = ensureDocxXmlPart(state, model, "comments");
      // 取最新 comments xml 与 w/w14 前缀
      const cWrap = withPrefixes(state.readText(commentsPart), [{ uri: NS.w, prefix: "w" }, { uri: NS.w14, prefix: "w14" }], (doc, pfx) => {
        const wp = pfx.w, w14p = pfx.w14;
        return insertIntoRoot(doc, makeNewCommentXml({ wId, text, author, initials, date, paraId, wp, w14p }), "end");
      });
      state.setXml(commentsPart, cWrap.xml);

      const exPart = ensureDocxXmlPart(state, model, "commentsExtended");
      if (parentId !== null && parentId !== undefined) {
        const parent = model.commentRecords.find((r) => String(r.wId) === String(parentId)) || model.commentRecords.find((r) => r.lastParaId === String(parentId));
        if (!parent) throw new Error(`add_comment 的 parentId=${parentId} 找不到父批注`);
        const parentParaId = ensureCommentLastParaId(state, commentsPart, parent.wId);
        upsertCommentEx(state, exPart, { paraId, paraIdParent: parentParaId, done: false });
        results.push({ index, op: kind, commentId: wId, paraId, parentId: String(parent.wId), isReply: true, commentPart: commentsPart, done: false });
        continue;
      }

      upsertCommentEx(state, exPart, { paraId, paraIdParent: null, done: false });

      const storyPart = (op.anchorPart || op.part || (op.locator && op.locator.anchorPart) || model.mainPart);
      if (!model.storyParts.some((s) => s.part === storyPart)) throw new Error(`批注锚点部件 ${storyPart} 不在主文档/页眉/页脚/脚注故事中`);
      const paraIdAnchor = op.paraId || (op.anchor && typeof op.anchor === "object" ? op.anchor.paraId : undefined);
      const anchorText = op.anchorText || (typeof op.anchor === "string" ? op.anchor : (op.anchor && typeof op.anchor === "object" ? op.anchor.text : undefined));
      const occurrence = Number.isInteger(op.occurrence) && op.occurrence > 0 ? op.occurrence : (Number.isInteger(op.anchor?.occurrence) && op.anchor.occurrence > 0 ? op.anchor.occurrence : 1);
      const newStoryXml = addAnchorToStoryXml(state.readText(storyPart), storyPart, {
        paraId: paraIdAnchor, anchorText, occurrence, commentIdStr: wId,
      });
      state.setXml(storyPart, newStoryXml);

      if (state.hasFile(model.commentsIdsPart || `${posix.dirname(model.mainPart)}/commentsIds.xml`)) {
        const cidPart = model.commentsIdsPart || `${posix.dirname(model.mainPart)}/commentsIds.xml`;
        addCommentIdEntryIfPresent(state, cidPart, paraId);
      }

      results.push({ index, op: kind, commentId: wId, paraId, parentId: null, isReply: false, commentPart: commentsPart, storyPart, done: false });
      continue;
    }

    if (kind === "edit_comment") {
      const target = findCommentRecordOrThrow(model, op, "edit_comment");
      if (target.commentPart !== model.commentsPart && model.commentsPart !== null) {
        // 多批注部件场景按 target.commentPart 处理（下方直接用 target.commentPart）
      }
      const text = validateEditText(op.text ?? op.contents, "comment.text", { allowEmpty: true });
      const cPart = target.commentPart;
      const wpWrap = withPrefixes(state.readText(cPart), [{ uri: NS.w, prefix: "w" }, { uri: NS.w14, prefix: "w14" }], (doc, pfx) => {
        const freshComment = doc.elements.find((el) => isWn(el, "comment") && wAttr(doc, el, "id") === String(target.wId));
        if (!freshComment) throw new Error("编辑过程中找不到目标批注");
        const nonParaChildren = freshComment.children.filter((c) => !isWn(c, "p"));
        if (nonParaChildren.length > 0) throw new Error("批注正文含表格等非段落结构，属于复杂批注正文，整次拒绝改写");
        const paras = freshComment.children.filter((c) => isWn(c, "p"));
        if (paras.length === 0) throw new Error("目标批注没有 w:p 段落");
        const firstParaId = w14Attr(doc, paras[0], "paraId") || null;
        const lastParaId = w14Attr(doc, paras[paras.length - 1], "paraId") || null;
        const used = allParaIdsSet(state, model);
        const nextPid = nextParaIdGenerator(used);
        const wp = pfx.w, w14p = pfx.w14;
        const parasXml = buildCommentParasXml(text, { firstParaId, lastParaId, nextPid, wp, w14p });
        const edits = doc.replaceXmlInner(freshComment, parasXml);
        if (op.author !== undefined) {
          const q = doc.attrNs(freshComment, NS.w, "author")?.qname || `${wp}:author`;
          edits.push(...doc.setXmlAttrs(freshComment, [{ qname: q, namespaceURI: NS.w, localName: "author", value: validateAuthor(op.author) }]));
        }
        if (op.date !== undefined) {
          const q = doc.attrNs(freshComment, NS.w, "date")?.qname || `${wp}:date`;
          edits.push(...doc.setXmlAttrs(freshComment, [{ qname: q, namespaceURI: NS.w, localName: "date", value: validateIsoDate(op.date) }]));
        }
        return applyXmlEdits(doc.xml, edits);
      });
      state.setXml(cPart, wpWrap.xml);
      results.push({ index, op: kind, commentId: String(target.wId), commentPart: cPart, text });
      continue;
    }

    if (kind === "set_done") {
      const target = findCommentRecordOrThrow(model, op, "set_done");
      if (typeof op.done !== "boolean") throw new Error("set_done 必须给布尔值 done");
      ensureDocxXmlPart(state, model, "comments");
      const exPart = ensureDocxXmlPart(state, model, "commentsExtended");
      const pid = ensureCommentLastParaId(state, target.commentPart, target.wId);
      upsertCommentEx(state, exPart, { paraId: pid, done: op.done, onlyDone: true });
      results.push({ index, op: kind, commentId: String(target.wId), paraId: pid, done: op.done });
      continue;
    }

    if (kind === "delete_comment") {
      const target = findCommentRecordOrThrow(model, op, "delete_comment");
      const cascade = op.cascade === true || op.deleteReplies === true;
      const toDelete = new Set([target]);
      const queue = [target];
      const directReplies = model.commentRecords.filter((r) => (r.parentRecord && r.parentRecord === target) || (!r.parentRecord && r.parentParaIdRaw && r.parentParaIdRaw === target.lastParaId));
      if (directReplies.length > 0 && !cascade) {
        throw new Error(`批注 ${target.wId} 有 ${directReplies.length} 条回复，默认拒绝删除（如确认连同回复一起删除，请显式传 cascade:true）`);
      }
      while (queue.length) {
        const cur = queue.shift();
        for (const child of model.commentRecords) {
          if (!toDelete.has(child) && ((child.parentRecord === cur) || (child.parentParaIdRaw && child.parentParaIdRaw === cur.lastParaId))) {
            toDelete.add(child);
            queue.push(child);
          }
        }
      }
      const wIdsToDelete = new Set([...toDelete].map((r) => String(r.wId)));
      const paraIdsToDelete = new Set();
      for (const r of toDelete) for (const p of r.paraIds) paraIdsToDelete.add(p);
      if (target.lastParaId) paraIdsToDelete.add(target.lastParaId);

      // 1. comments.xml 删除 w:comment
      const cXml = state.readText(target.commentPart);
      const cDoc = parseXmlSafe(cXml);
      const cNodes = cDoc.elements.filter((el) => isWn(el, "comment") && wIdsToDelete.has(String(wAttr(cDoc, el, "id"))));
      if (cNodes.length !== toDelete.size) throw new Error("删除批注时部分目标在批注部件中未匹配到");
      state.setXml(target.commentPart, applyXmlEdits(cXml, cNodes.map((n) => ({ start: n.start, end: n.end, text: "" }))));

      // 2. commentsExtended 清理对应 paraId 的 commentEx
      if (model.commentsExPart && state.hasFile(model.commentsExPart)) {
        const exXml = state.readText(model.commentsExPart);
        const exDoc = parseXmlSafe(exXml);
        const exNodes = exDoc.elements.filter((el) => el.localName === "commentEx" && el !== exDoc.root && paraIdsToDelete.has(w15Val(exDoc, el, "paraId")));
        if (exNodes.length) state.setXml(model.commentsExPart, applyXmlEdits(exXml, exNodes.map((n) => ({ start: n.start, end: n.end, text: "" }))));
      }

      // 3. commentsIds / commentsExtensible 清理 durableId 链
      const removedDurable = new Set();
      const idsPart = model.commentsIdsPart;
      if (idsPart && state.hasFile(idsPart)) {
        const idsXml = state.readText(idsPart);
        const idsDoc = parseXmlSafe(idsXml);
        const nodesToRemove = [];
        for (const el of idsDoc.elements) {
          if (el.localName !== "commentId" || el === idsDoc.root) continue;
          const pid = el.attrs.find((a) => a.localName === "paraId")?.value;
          if (pid && paraIdsToDelete.has(pid)) {
            nodesToRemove.push(el);
            const dur = el.attrs.find((a) => a.localName === "durableId")?.value;
            if (dur) removedDurable.add(dur);
          }
        }
        if (nodesToRemove.length) state.setXml(idsPart, applyXmlEdits(idsXml, nodesToRemove.map((n) => ({ start: n.start, end: n.end, text: "" }))));
      }
      if (removedDurable.size && model.commentsExtensiblePart && state.hasFile(model.commentsExtensiblePart)) {
        const exXml = state.readText(model.commentsExtensiblePart);
        const exDoc = parseXmlSafe(exXml);
        const nodesToRemove = exDoc.elements.filter((el) => el.localName === "commentExtensible" && el !== exDoc.root && removedDurable.has(el.attrs.find((a) => a.localName === "durableId")?.value));
        if (nodesToRemove.length) state.setXml(model.commentsExtensiblePart, applyXmlEdits(exXml, nodesToRemove.map((n) => ({ start: n.start, end: n.end, text: "" }))));
      }

      // 4. 各故事部件清理 commentRangeStart / End / Reference（只删标记本身或纯引用 run，绝不碰正文文字 run）。
      for (const s of model.storyParts) {
        const storyXml = state.readText(s.part);
        const doc = parseXmlSafe(storyXml);
        const spans = new Map();
        for (const el of doc.elements) {
          if (!isWns(el.namespaceURI)) continue;
          const id = wAttr(doc, el, "id");
          if (id === undefined || !wIdsToDelete.has(String(id))) continue;
          if (el.localName === "commentRangeStart" || el.localName === "commentRangeEnd") {
            spans.set(`${el.start}:${el.end}`, { start: el.start, end: el.end, text: "" });
          } else if (el.localName === "commentReference") {
            const run = el.parent;
            if (run && isWn(run, "r") && run.children.every((c) => isWn(c, "rPr") || isWn(c, "commentReference"))) {
              spans.set(`${run.start}:${run.end}`, { start: run.start, end: run.end, text: "" });
            } else {
              spans.set(`${el.start}:${el.end}`, { start: el.start, end: el.end, text: "" });
            }
          }
        }
        if (spans.size) {
          state.setXml(s.part, applyXmlEdits(storyXml, [...spans.values()]));
        }
      }

      results.push({ index, op: kind, deletedCommentIds: [...wIdsToDelete], cascade });
      continue;
    }

    if (kind === "accept_revision" || kind === "reject_revision") {
      const r = applyDocxRevisionOps(state, op, kind === "accept_revision");
      results.push({ index, op: kind, targetRevisionIds: r.targetRevisionIds, moveGroupsHandled: r.moveGroupsHandled, partsChanged: r.partsChanged });
      continue;
    }

    throw new Error(`DOCX 不支持 operation 类型：${rawKind}`);
  }
  return results;
}

function addCommentIdEntryIfPresent(state, idsPart, paraId) {
  const xml = state.readText(idsPart);
  const doc = parseXmlSafe(xml);
  if (doc.elements.some((el) => el.localName === "commentId" && el !== doc.root && el.attrs.some((a) => a.localName === "paraId" && a.value === paraId))) return;
  const usedDur = new Set(doc.elements.map((el) => el.attrs.find((a) => a.localName === "durableId")?.value).filter(Boolean));
  let counter = 1;
  while (counter < 0x7ffffffe) {
    const hex = counter.toString(16).toUpperCase().padStart(8, "0");
    const num = Number.parseInt(hex, 16);
    if (num > 0 && num < 0x7fffffff && !usedDur.has(hex)) {
      const CID_NS = "http://schemas.microsoft.com/office/word/2016/wordml/cid";
      const wrapped = withPrefixes(xml, [{ uri: CID_NS, prefix: "w16cid" }], (d, pfx) => {
        const p = pfx.w16cid;
        return insertIntoRoot(d, `<${p}:commentId ${p}:paraId="${xmlEscape(paraId, { attribute: true })}" ${p}:durableId="${hex}"/>`, "end");
      });
      state.setXml(idsPart, wrapped.xml);
      return;
    }
    counter++;
  }
  throw new Error("无法分配 commentsIds durableId");
}

/** 从真实解析模型生成纯语义指纹（忽略易随局部拼接变化的 xmlOffset），供临时文件回读后比对。 */
export function docxSemanticSignature(model) {
  const comments = model.commentRecords.map((r) => ({
    part: r.commentPart,
    wId: String(r.wId),
    text: r.text || "",
    author: r.author ?? null,
    initials: r.initials ?? null,
    date: r.date ?? null,
    done: r.done === true,
    parentWId: r.parentRecord ? String(r.parentRecord.wId) : null,
  })).sort((a, b) => (a.part + a.wId).localeCompare(b.part + b.wId));

  const revisions = model.revisionRecords.filter((r) => r.kind === "insert" || r.kind === "delete")
    .map((r) => ({ kind: r.kind, wId: String(r.wId), text: r.text || "" }))
    .sort((a, b) => (a.kind + a.wId).localeCompare(b.kind + b.wId));

  const moves = model.moveGroups.map((g) => ({ key: g.key, fromText: g.fromText || "", toText: g.toText || "" }))
    .sort((a, b) => a.key.localeCompare(b.key));

  return { comments, revisions, moves, views: { ...model.views } };
}
