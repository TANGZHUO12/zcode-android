// DOCX 审阅解析与完整性规则：批注、回复（w15:paraId / paraIdParent，均对应批注最后一段 paraId）、done、
// 文本与移动修订（ins / del / moveFrom / moveTo + range markers）、original/final/markup 三视图、复杂修订预检。
// 供 document_review 只读输出、document_diff 语义抽取、document_edit 预检与写后回读校验共用。

import { posix } from "node:path";
import { NS, RT, relsPathForSource } from "./opc.mjs";
import { parseXmlSafe } from "./xml-safe.mjs";
import { isOnOffValue, parseDoneValue, parseIntStrict } from "./review-common.mjs";

export const W_STORY_REL_TYPES = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes",
]);

const RUN_TRACK_LOCALS = new Set(["ins", "del", "moveFrom", "moveTo"]);
const PR_CHANGE_LOCALS = new Set(["pPrChange", "rPrChange", "tblPrChange", "trPrChange", "tcPrChange", "sectPrChange", "numberingChange"]);
const TABLE_COMPLEX_LOCALS = new Set(["cellIns", "cellDel", "cellMerge"]);
const PROPERTY_CHANGE_LOCALS = new Set([...PR_CHANGE_LOCALS]);

export function isWns(uri) {
  return uri === NS.w || (typeof uri === "string" && uri.startsWith("http://purl.oclc.org/ooxml/wordprocessingml/"));
}

export function isWn(node, local) {
  return Boolean(node) && node.localName === local && isWns(node.namespaceURI);
}

export function wAttr(doc, node, local) {
  if (!node) return undefined;
  return doc.attrNs(node, NS.w, local)?.value
    ?? doc.attrNs(node, "http://purl.oclc.org/ooxml/wordprocessingml/main", local)?.value
    ?? node.attrs.find((a) => a.qname === `w:${local}`)?.value
    ?? node.attrs.find((a) => a.localName === local && a.namespaceURI !== NS.officeRel && !a.qname.startsWith("r:"))?.value;
}

export function w14Attr(doc, node, local) {
  if (!node) return undefined;
  return doc.attrNs(node, NS.w14, local)?.value ?? node.attrs.find((a) => a.localName === local && a.qname.startsWith("w14:"))?.value;
}

export function w15Attr(doc, node, local) {
  if (!node) return undefined;
  return doc.attrNs(node, NS.w15, local)?.value ?? node.attrs.find((a) => a.localName === local && a.qname.startsWith("w15:"))?.value;
}

function isParaMarkRevision(doc, node) {
  if (!RUN_TRACK_LOCALS.has(node.localName) || !isWns(node.namespaceURI)) return false;
  return doc.ancestors(node).some((a) => isWn(a, "pPr"));
}

function isInsidePrChange(doc, node) {
  return doc.ancestors(node).some((a) => a.namespaceURI === node.namespaceURI && PR_CHANGE_LOCALS.has(a.localName));
}

function textInsideTag(item) {
  if (item.type !== "element") return "";
  const n = item.node;
  let out = "";
  for (const c of n.content) if (c.type === "text") out += c.value;
  return out;
}

/** 内联文字渲染（不读 XML 标签间缩进文本）：view ∈ original | final | markup。 */
export function renderDocxInline(doc, node, view = "final", inDel = false) {
  if (!node) return "";
  const v = view === "original" || view === "markup" ? view : "final";
  let out = "";
  for (const item of node.content) {
    if (item.type === "text") {
      if (node.localName === "t" && isWns(node.namespaceURI)) out += item.value;
      else if ((node.localName === "delText" || node.localName === "delInstrText") && isWns(node.namespaceURI) && inDel) {
        if (node.localName === "delText") out += item.value; // 域代码指令本身不进可读正文
      }
      continue;
    }
    const ch = item.node;
    if (!isWns(ch.namespaceURI)) {
      out += renderDocxInline(doc, ch, v, inDel);
      continue;
    }
    const ln = ch.localName;
    if (ln === "p" || ln === "pPr" || ln === "rPr" || ln === "commentRangeStart" || ln === "commentRangeEnd" || ln === "commentReference") continue;
    if (ln === "ins" || ln === "del" || ln === "moveFrom" || ln === "moveTo") {
      if (isParaMarkRevision(doc, ch)) continue; // 段落标记修订的段落合并见 complex/unsupported 提示
      if (ln === "ins") {
        const inner = renderDocxInline(doc, ch, v, false);
        if (v === "final") out += inner;
        else if (v === "markup" && inner !== "") out += `⟦+${inner}+⟧`;
      } else if (ln === "del") {
        const inner = renderDocxInline(doc, ch, v, true);
        if (v !== "final" && inner !== "") out += v === "markup" ? `⟦-${inner}-⟧` : inner;
      } else if (ln === "moveFrom") {
        const inner = renderDocxInline(doc, ch, v, false);
        if (v === "original") out += inner;
        else if (v === "markup" && inner !== "") out += `⟦move-from:${inner}⟧`;
      } else {
        const inner = renderDocxInline(doc, ch, v, false);
        if (v !== "original") out += v === "markup" ? `⟦move-to:${inner}⟧` : inner;
      }
      continue;
    }
    if (ln === "tab") { out += "\t"; continue; }
    if (ln === "br" || ln === "cr") { out += "\n"; continue; }
    if (ln === "noBreakHyphen") { out += "‑"; continue; }
    out += renderDocxInline(doc, ch, v, inDel);
  }
  return out.toWellFormed();
}

function paragraphTextOf(doc, pNode, view = "final") {
  return renderDocxInline(doc, pNode, view).replace(/[ \t]+\n/g, "\n").trim();
}

function descendantsParaText(doc, container, view = "final") {
  // 用于 move range 内部裸片段：忽略 XML 缩进文本，仅读 w:t / delText 与 tab/br。
  return renderDocxInline(doc, container, view).trim();
}

function parseFragmentText(xmlText, fragment) {
  if (!fragment || !fragment.trim()) return "";
  const wrapped = `<w:p xmlns:w="${NS.w}" xmlns:w14="${NS.w14}">${fragment}</w:p>`;
  try {
    const d = parseXmlSafe(wrapped);
    return descendantsParaText(d, d.root, "final").trim();
  } catch {
    void xmlText;
    return "";
  }
}

function findDirectOrLastParaIds(commentDoc, commentEl) {
  const paras = commentDoc.descendants(commentEl, "p").filter((n) => isWns(n.namespaceURI));
  const paraIds = paras.map((p) => w14Attr(commentDoc, p, "paraId")).filter((x) => typeof x === "string" && x !== "");
  return { paras, paraIds, lastParaId: paraIds.length ? paraIds[paraIds.length - 1] : null, firstParaId: paraIds.length ? paraIds[0] : null };
}

function attrFromRelOrQname(doc, el, ns, local) {
  return doc.attrNs(el, ns, local)?.value ?? el.attrs.find((a) => a.localName === local && !a.qname.startsWith("xml"))?.value;
}

/** 解析 DOCX 审阅模型（opc 已由 openOpc 打开，zip 已做严格预检）。 */
export function analyzeDocx(opc, { forEdit = false } = {}) {
  const zip = opc.zip;
  const mainPart = opc.mainPart;
  const mainDoc = opc.getXml(mainPart);
  if (!mainDoc) throw new Error("DOCX 缺少主文档 XML");

  const unsupportedFeatures = [...(opc.unsupported || [])];
  const blockers = [];
  const commentIssues = [];
  const propertyChanges = [];
  const revisionRecords = [];
  const moveGroupsByKey = new Map();
  const paraMarkNodeSet = new Set();

  // 故事部件：主文档 + 精确关系类型的页眉/页脚/脚注/尾注（非 internal 跳过）。
  const storyPartSet = new Set([mainPart]);
  for (const rel of opc.relsForPart(mainPart).rels) {
    if (rel.targetMode === "Internal" && W_STORY_REL_TYPES.has(rel.type) && zip.hasFile(rel.resolved)) storyPartSet.add(rel.resolved);
  }
  const storyParts = [...storyPartSet].map((part) => ({ part, doc: part === mainPart ? mainDoc : opc.getXml(part) })).filter((x) => x.doc);

  // ── 批注部件：优先精确 Relationship Type，兜底同目录标准文件名并记录未挂关系 ──
  const mainDir = posix.dirname(mainPart);
  const mainRels = opc.relsForPart(mainPart).rels;
  const relTargets = (type) => mainRels.filter((r) => r.type === type && r.targetMode === "Internal").map((r) => r.resolved).filter((p) => zip.hasFile(p));

  const commentTargets = relTargets(RT.comments);
  if (commentTargets.length > 1) {
    commentIssues.push(`主文档有 ${commentTargets.length} 条精确 comments 关系（不确定唯一批注部件）`);
  }
  const conventionalComments = `${mainDir}/comments.xml`;
  const commentsPart = commentTargets[0] || (zip.hasFile(conventionalComments) ? conventionalComments : null);
  if (commentsPart && commentTargets.length === 0) {
    unsupportedFeatures.push({ feature: "unlinked-comments-part", part: commentsPart, reason: "comments.xml 存在但未通过精确 comments 关系挂到主文档" });
    if (forEdit) commentIssues.push(`批注部件 ${commentsPart} 缺少精确 comments 关系`);
  }
  const commentsDoc = commentsPart ? opc.getXml(commentsPart) : null;
  if (commentsPart && !commentsDoc) throw new Error(`批注部件无法解析：${commentsPart}`);

  const extendedTargets = relTargets(RT.commentsExtended);
  const conventionalEx = `${mainDir}/commentsExtended.xml`;
  const commentsExPart = extendedTargets[0] || (zip.hasFile(conventionalEx) ? conventionalEx : null);
  if (commentsExPart && extendedTargets.length === 0) {
    unsupportedFeatures.push({ feature: "unlinked-comments-extended", part: commentsExPart, reason: "commentsExtended 存在但未通过精确关系挂载" });
  }
  const commentsExDoc = commentsExPart ? opc.getXml(commentsExPart) : null;

  const idsTargets = relTargets(RT.commentsIds);
  const conventionalIds = `${mainDir}/commentsIds.xml`;
  const commentsIdsPart = idsTargets[0] || (zip.hasFile(conventionalIds) ? conventionalIds : null);
  const commentsIdsDoc = commentsIdsPart ? opc.getXml(commentsIdsPart) : null;

  const extensibleTargets = relTargets(RT.commentsExtensible);
  const conventionalCex = `${mainDir}/commentsExtensible.xml`;
  const commentsExtensiblePart = extensibleTargets[0] || (zip.hasFile(conventionalCex) ? conventionalCex : null);
  const commentsExtensibleDoc = commentsExtensiblePart ? opc.getXml(commentsExtensiblePart) : null;

  // commentsEx 索引
  const exEntries = [];
  const exByParaId = new Map();
  if (commentsExDoc) {
    for (const el of commentsExDoc.elements) {
      if (el.localName !== "commentEx" || !(el.namespaceURI === NS.w15 || el.parent === commentsExDoc.root)) continue;
      const paraId = w15Attr(commentsExDoc, el, "paraId") ?? docAnyAttr(commentsExDoc, el, "paraId");
      const paraIdParent = w15Attr(commentsExDoc, el, "paraIdParent") ?? docAnyAttr(commentsExDoc, el, "paraIdParent");
      const doneRaw = w15Attr(commentsExDoc, el, "done") ?? docAnyAttr(commentsExDoc, el, "done");
      const entry = { el, index: exEntries.length, paraId, paraIdParent: paraIdParent || null, done: parseDoneValue(doneRaw), doneRaw };
      exEntries.push(entry);
      if (paraId) {
        if (exByParaId.has(paraId)) commentIssues.push(`commentsExtended 重复 paraId=${paraId}`);
        else exByParaId.set(paraId, entry);
      } else {
        commentIssues.push("commentsExtended 中存在缺少 paraId 的 commentEx");
      }
    }
  }

  // 批注记录
  const commentRecords = [];
  const allCommentParaIds = new Set();
  const lastParaIdOwners = new Map();
  const paraIdToRecord = new Map(); // 优先 lastParaId，再回退任意段落 paraId
  const commentIdsByPart = new Map(); // commentPart -> Set(w:id)
  const commentIdSets = new Set();

  if (commentsDoc) {
    for (const el of commentsDoc.elements) {
      if (!isWn(el, "comment")) continue;
      const wId = wAttr(commentsDoc, el, "id");
      const { paraIds, lastParaId, firstParaId } = findDirectOrLastParaIds(commentsDoc, el);
      const rec = {
        el,
        index: commentRecords.length,
        commentPart: commentsPart,
        wId: wId ?? null,
        wIdNum: wId !== undefined && /^\d+$/.test(wId) ? Number(wId) : null,
        author: wAttr(commentsDoc, el, "author") ?? null,
        initials: wAttr(commentsDoc, el, "initials") ?? null,
        date: wAttr(commentsDoc, el, "date") ?? null,
        paraIds,
        lastParaId,
        firstParaId,
        ex: null,
        done: false,
        doneKnown: commentsExDoc === null || lastParaId !== null,
        parentRecord: null,
        parentParaIdRaw: null,
      };
      if (wId === undefined || !/^\d+$/.test(wId)) commentIssues.push(`w:comment 的 w:id 不是非负整数：${wId}`);
      if (!commentsDoc.childElements(el, "p").length && paraIds.length === 0) {
        commentIssues.push(`批注 ${wId} 没有段落`);
      }
      for (const pid of paraIds) {
        allCommentParaIds.add(pid);
        if (paraIdToRecord.has(pid) && paraIdToRecord.get(pid) !== rec) {
          // 延迟到全部建好再判重（下方统一查 lastParaId 唯一）
        } else {
          paraIdToRecord.set(pid, rec);
        }
      }
      if (lastParaId) {
        if (lastParaIdOwners.has(lastParaId)) commentIssues.push(`批注最后一段 paraId 重复：${lastParaId}`);
        lastParaIdOwners.set(lastParaId, rec);
        paraIdToRecord.set(lastParaId, rec);
      }
      if (!commentIdsByPart.has(commentsPart)) commentIdsByPart.set(commentsPart, new Set());
      const set = commentIdsByPart.get(commentsPart);
      if (wId !== undefined) {
        if (set.has(wId)) commentIssues.push(`批注部件 ${commentsPart} 中 w:id=${wId} 重复`);
        set.add(wId);
        commentIdSets.add(wId);
      }
      const pText = commentParagraphText(commentsDoc, el);
      rec.text = pText;
      commentRecords.push(rec);
    }
  } else {
    // 没有 comments 部件却有锚点会在下方 commentIssues 里报出来
  }

  // 把 commentEx 关联到批注，建立回复关系。
  for (const rec of commentRecords) {
    const ex = rec.lastParaId ? exByParaId.get(rec.lastParaId) : (rec.paraIds.map((p) => exByParaId.get(p)).find(Boolean) || null);
    rec.ex = ex || null;
    if (ex) {
      rec.done = ex.done === null ? false : ex.done;
      if (ex.doneRaw !== undefined && !isOnOffValue(ex.doneRaw)) commentIssues.push(`commentEx paraId=${ex.paraId} 的 done 值非法：${ex.doneRaw}`);
      if (ex.paraId && !rec.paraIds.includes(ex.paraId)) commentIssues.push(`commentEx paraId=${ex.paraId} 不对应批注段落`);
      rec.parentParaIdRaw = ex.paraIdParent;
      if (ex.paraIdParent) {
        const parent = paraIdToRecord.get(ex.paraIdParent) || null;
        if (!parent) commentIssues.push(`悬空 paraIdParent：${ex.paraIdParent}（不属于任何现存批注段落）`);
        else if (parent === rec) commentIssues.push(`批注 paraId=${rec.lastParaId} 的 paraIdParent 指向自身`);
        else rec.parentRecord = parent;
      }
    }
    if (!rec.lastParaId && commentsExDoc && exEntries.length > 0) {
      commentIssues.push(`批注 w:id=${rec.wId} 缺少 w14:paraId，无法与 commentsExtended 对齐 done/回复`);
    }
  }
  // 回复环检测
  for (const rec of commentRecords) {
    const seen = new Set([rec]);
    let cur = rec.parentRecord;
    while (cur) {
      if (seen.has(cur)) {
        commentIssues.push(`批注回复关系存在环（涉及 w:id=${rec.wId}）`);
        rec.threadCycle = true;
        break;
      }
      seen.add(cur);
      cur = cur.parentRecord;
    }
  }
  // commentsExtended 中指向不存在批注的孤立 commentEx（ex.paraId 不属于任何批注段落）
  for (const ex of exEntries) {
    if (ex.paraId && !allCommentParaIds.has(ex.paraId)) commentIssues.push(`悬空 commentEx paraId：${ex.paraId} 不属于任何批注段落`);
  }

  // commentsIds / commentsExtensible 关联与悬空检查
  const durableIdSet = new Set();
  const commentsIdsEntries = [];
  if (commentsIdsDoc) {
    for (const el of commentsIdsDoc.elements) {
      if (el.localName !== "commentId" || el === commentsIdsDoc.root) continue;
      const paraId = attrFromRelOrQname(commentsIdsDoc, el, NS.w16cid, "paraId");
      const durableId = attrFromRelOrQname(commentsIdsDoc, el, NS.w16cid, "durableId");
      commentsIdsEntries.push({ el, paraId, durableId });
      if (!paraId || !allCommentParaIds.has(paraId)) commentIssues.push(`commentsIds paraId=${paraId} 悬空`);
      if (!durableId) commentIssues.push("commentsIds 缺少 durableId");
      else if (durableIdSet.has(durableId)) commentIssues.push(`commentsIds durableId=${durableId} 重复`);
      durableIdSet.add(durableId);
    }
  }
  if (commentsExtensibleDoc) {
    const seenDurable = new Set();
    for (const el of commentsExtensibleDoc.elements) {
      if (el.localName !== "commentExtensible" || el === commentsExtensibleDoc.root) continue;
      const durableId = el.attrs.find((a) => a.localName === "durableId")?.value;
      if (!durableId) commentIssues.push("commentsExtensible 缺少 durableId");
      else {
        if (seenDurable.has(durableId)) commentIssues.push(`commentsExtensible durableId=${durableId} 重复`);
        seenDurable.add(durableId);
        if (commentsIdsDoc && !durableIdSet.has(durableId)) commentIssues.push(`commentsExtensible durableId=${durableId} 在 commentsIds 中不存在`);
      }
    }
  }

  // 锚点扫描与 commentReference / range 检查
  const anchorByIdPart = new Map(); // `${part}\0${id}` -> info
  for (const { part, doc } of storyParts) {
    const rangeStarts = new Map();
    const rangeEnds = new Map();
    for (const el of doc.elements) {
      if (!isWns(el.namespaceURI)) continue;
      const id = wAttr(doc, el, "id");
      if (el.localName === "commentRangeStart") {
        if (id === undefined) commentIssues.push(`${part} commentRangeStart 缺少 w:id`);
        else {
          rangeStarts.set(id, (rangeStarts.get(id) || 0) + 1);
          const p = doc.ancestors(el).find((a) => isWn(a, "p"));
          const info = {
            part,
            id,
            xmlOffset: el.start,
            paraId: p ? w14Attr(doc, p, "paraId") ?? null : null,
            text: p ? paragraphTextOf(doc, p, "final").slice(0, 240) : "",
          };
          const key = `${part}\u0000${id}`;
          if (!anchorByIdPart.has(key)) anchorByIdPart.set(key, info);
        }
      } else if (el.localName === "commentRangeEnd") {
        if (id === undefined) commentIssues.push(`${part} commentRangeEnd 缺少 w:id`);
        else rangeEnds.set(id, (rangeEnds.get(id) || 0) + 1);
      } else if (el.localName === "commentReference") {
        if (id === undefined) commentIssues.push(`${part} commentReference 缺少 w:id`);
        else {
          if (commentsPart === null || !commentIdSets.has(id)) commentIssues.push(`${part} commentReference w:id=${id} 在批注部件中不存在`);
          const key = `${part}\u0000${id}`;
          if (!anchorByIdPart.has(key)) {
            const p = doc.ancestors(el).find((a) => isWn(a, "p"));
            anchorByIdPart.set(key, {
              part,
              id,
              xmlOffset: el.start,
              paraId: p ? w14Attr(doc, p, "paraId") ?? null : null,
              text: p ? paragraphTextOf(doc, p, "final").slice(0, 240) : "",
            });
          }
        }
      }
    }
    for (const [id, n] of rangeStarts) {
      if (!rangeEnds.has(id) || rangeEnds.get(id) !== n) commentIssues.push(`${part} commentRangeStart/End 不配对（id=${id}）`);
      if (commentsPart === null || !commentIdSets.has(id)) commentIssues.push(`${part} commentRangeStart id=${id} 没有对应 w:comment`);
    }
    for (const [id] of rangeEnds) if (!rangeStarts.has(id)) commentIssues.push(`${part} commentRangeEnd id=${id} 没有开始标记`);
  }

  // 评论 commentId 对应的锚点（主文档优先，O(1) 查表）
  const firstAnchorById = new Map();
  for (const { part } of storyParts.slice().reverse()) {
    for (const [key, info] of anchorByIdPart) {
      if (key.startsWith(`${part}\u0000`)) firstAnchorById.set(info.id, info);
    }
  }
  for (const rec of commentRecords) {
    rec.anchor = (rec.wId !== null ? firstAnchorById.get(String(rec.wId)) : null) || null;
  }

  // ── 修订与复杂结构扫描 ─────────────────────────────────────────────────────
  const propertyChangesById = [];
  const complexMoveReasons = new Set();
  const allMoveRanges = []; // { part, side, id, name, startNode, endNode, start, end, nameVal }

  for (const { part, doc } of storyParts) {
    const moveStarts = { from: new Map(), to: new Map() };
    const moveEnds = { from: new Map(), to: new Map() };
    const partMoveNodes = [];

    for (const el of doc.elements) {
      if (!isWns(el.namespaceURI)) continue;
      const ln = el.localName;
      if (ln === "moveFromRangeStart" || ln === "moveFromRangeEnd" || ln === "moveToRangeStart" || ln === "moveToRangeEnd") {
        const side = ln.startsWith("moveFrom") ? "from" : "to";
        const which = ln.endsWith("Start") ? moveStarts[side] : moveEnds[side];
        const id = wAttr(doc, el, "id");
        if (!id) {
          complexMoveReasons.add(`${part} 移动范围标记缺少 w:id`);
          continue;
        }
        if (which.has(id)) complexMoveReasons.add(`${part} 移动范围 ${side} id=${id} 重复`);
        which.set(id, el);
      }
    }

    // 配对 move range
    const rangesInPart = [];
    for (const side of ["from", "to"]) {
      for (const [id, sNode] of moveStarts[side]) {
        const eNode = moveEnds[side].get(id);
        if (!eNode) {
          complexMoveReasons.add(`${part} ${side} move range id=${id} 只有 start 没有 end`);
          continue;
        }
        if (sNode.start >= eNode.start) {
          complexMoveReasons.add(`${part} ${side} move range id=${id} end 在 start 前`);
          continue;
        }
        const name = wAttr(doc, sNode, "name") || null;
        const r = { part, doc, side, id, name, startNode: sNode, endNode: eNode, start: sNode.start, end: eNode.end, innerStart: sNode.end, innerEnd: eNode.start };
        rangesInPart.push(r);
        allMoveRanges.push(r);
      }
      for (const [id] of moveEnds[side]) {
        if (!moveStarts[side].has(id)) complexMoveReasons.add(`${part} ${side} move range end id=${id} 没有 start`);
      }
    }
    // 同侧 range 重叠/交叉检查（Word 规范不允许同一文本被多个 move range 包围）
    for (let i = 0; i < rangesInPart.length; i++) {
      for (let j = i + 1; j < rangesInPart.length; j++) {
        const a = rangesInPart[i], b = rangesInPart[j];
        if (a.side !== b.side) continue;
        if (a.start < b.end && b.start < a.end) complexMoveReasons.add(`${part} 同一侧移动范围重叠或交叉（${a.id}/${b.id}）`);
      }
    }

    // 收集 move range 进 group（key 用 name：moveFromRange 与 moveToRange 的 w:name 相同，链接源与目标）
    const rangeGroupKey = (r) => (r.name ? `move:${r.name}` : `range:${part}:${r.id}`);
    for (const r of rangesInPart) {
      const key = rangeGroupKey(r);
      let g = moveGroupsByKey.get(key);
      if (!g) {
        g = { key, name: r.name, fromRanges: [], toRanges: [], fromElements: [], toElements: [], part, doc };
        moveGroupsByKey.set(key, g);
      }
      if (r.side === "from") g.fromRanges.push(r);
      else g.toRanges.push(r);
    }

    // 遍历 run 级修订元素
    for (const el of doc.elements) {
      if (!isWns(el.namespaceURI)) continue;
      const ln = el.localName;
      if (RUN_TRACK_LOCALS.has(ln)) {
        if (isParaMarkRevision(doc, el)) {
          paraMarkNodeSet.add(el);
          blockers.push({ feature: "paragraph-mark-revision", part, reason: `段落标记修订 w:${ln}（位于 w:pPr 下），不支持显式接受/拒绝`, xmlOffset: el.start });
          continue;
        }
        if (isInsidePrChange(doc, el)) continue; // 历史属性快照内部，不是当前正文 run 修订
        // 嵌套 run 修订检测（祖先里有非段落标记的 ins/del/moveFrom/moveTo）
        const nestedUnder = doc.ancestors(el).find((a) => isWns(a.namespaceURI) && RUN_TRACK_LOCALS.has(a.localName) && !isParaMarkRevision(doc, a) && !isInsidePrChange(doc, a));
        if (nestedUnder) {
          blockers.push({ feature: "nested-revision", part, reason: `w:${ln} 嵌套在另一个 w:${nestedUnder.localName} 内，属于复杂修订`, xmlOffset: el.start });
          continue; // 只把外层作为独立修订项
        }
        const blockChild = el.children.find((c) => isWns(c.namespaceURI) && ["p", "tbl", "tr", "tc"].includes(c.localName));
        if (blockChild) {
          blockers.push({ feature: "block-level-revision", part, reason: `w:${ln} 直接包裹块级 w:${blockChild.localName}，属于复杂跨段修订`, xmlOffset: el.start });
        }

        const wId = wAttr(doc, el, "id") ?? null;
        const author = wAttr(doc, el, "author") ?? null;
        const date = wAttr(doc, el, "date") ?? null;
        const rec = {
          el,
          doc,
          part,
          kind: ln === "ins" ? "insert" : ln === "del" ? "delete" : ln, // insert | delete | moveFrom | moveTo
          revisionType: ln,
          wId,
          author,
          date,
          text: "",
          group: null,
        };
        if (ln === "moveFrom" || ln === "moveTo") {
          partMoveNodes.push(rec);
          const side = ln === "moveFrom" ? "from" : "to";
          // 找包含它的同侧 range（最内层）
          const enclosing = rangesInPart
            .filter((r) => r.side === side && r.start < el.start && el.end < r.end)
            .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
          const elName = wAttr(doc, el, "name") || null;
          const key = enclosing ? rangeGroupKey(enclosing) : (elName ? `move:${elName}` : `solo-move:${part}:${wId || el.index}`);
          let g = moveGroupsByKey.get(key);
          if (!g) {
            g = { key, name: (enclosing && enclosing.name) || elName, fromRanges: [], toRanges: [], fromElements: [], toElements: [], part, doc };
            moveGroupsByKey.set(key, g);
          }
          if (side === "from") g.fromElements.push(rec);
          else g.toElements.push(rec);
          rec.group = g;
          rec.text = renderDocxInline(doc, el, ln === "moveFrom" ? "original" : "final", false).trim();
        } else {
          rec.text = renderDocxInline(doc, el, ln === "del" ? "original" : "final", true).trim();
        }
        revisionRecords.push(rec);
      } else if (TABLE_COMPLEX_LOCALS.has(ln)) {
        blockers.push({ feature: "table-revision", part, reason: `表格复杂修订 w:${ln}，不支持半处理`, xmlOffset: el.start });
      } else if (PROPERTY_CHANGE_LOCALS.has(ln)) {
        const wId = wAttr(doc, el, "id") ?? null;
        propertyChanges.push({ el, doc, part, localName: ln, wId, author: wAttr(doc, el, "author") ?? null, date: wAttr(doc, el, "date") ?? null, index: propertyChanges.length });
      }
      if ((ln === "ins" || ln === "del") && (doc.ancestors(el).some((a) => isWn(a, "tblPr") || isWn(a, "trPr") || isWn(a, "tcPr")))) {
        blockers.push({ feature: "table-revision", part, reason: `表格属性内的行/单元格修订 w:${ln}（tblPr/trPr/tcPr），属于复杂表格修订`, xmlOffset: el.start });
      }
    }

    // range 没有包裹任何 moveFrom/moveTo 元素但内部有文字 -> 复杂裸 range move（不擅自猜）
    for (const r of rangesInPart) {
      const innerNodes = partMoveNodes.filter((rec) => rec.el.start >= r.innerStart && rec.el.end <= r.innerEnd && (r.side === "from" ? rec.kind === "moveFrom" : rec.kind === "moveTo"));
      if (innerNodes.length === 0) {
        const innerXml = doc.xml.slice(r.innerStart, r.innerEnd);
        const plain = parseFragmentText(doc.xml, innerXml).trim();
        if (plain !== "") {
          complexMoveReasons.add(`${part} move range ${r.id} 内没有 w:move${r.side === "from" ? "From" : "To"} 运行容器却含文字`);
          blockers.push({ feature: "range-only-move-text", part, reason: `移动范围 ${r.id} 没有对应运行级 w:moveFrom/moveTo 容器`, xmlOffset: r.start });
        }
      }
    }
  }

  // move group 完整性：源与目标两侧都要有内容容器或 range；range 数最多各 1（简单编辑范围）。
  const moveGroups = [];
  for (const g of moveGroupsByKey.values()) {
    const fromCount = g.fromElements.length + g.fromRanges.length;
    const toCount = g.toElements.length + g.toRanges.length;
    g.complete = fromCount > 0 && toCount > 0 && g.fromRanges.length <= 1 && g.toRanges.length <= 1;
    if (fromCount === 0 || toCount === 0) {
      g.reason = "移动修订缺少源（moveFrom）或目标（moveTo）一侧，配对不完整";
      blockers.push({ feature: "incomplete-move", part: g.part, reason: g.reason, groupId: g.key });
    } else if (g.fromRanges.length > 1 || g.toRanges.length > 1) {
      g.reason = "同名移动包含多个 range 容器，属于复杂多段移动";
      blockers.push({ feature: "multi-range-move", part: g.part, reason: g.reason, groupId: g.key });
    } else {
      g.author = g.fromElements[0]?.author || g.toElements[0]?.author || g.fromRanges[0] && wAttr(g.doc, g.fromRanges[0].startNode, "author") || null;
      g.date = g.fromElements[0]?.date || g.toElements[0]?.date || g.fromRanges[0] && wAttr(g.doc, g.fromRanges[0].startNode, "date") || null;
      g.fromText = g.fromElements.length
        ? g.fromElements.map((r) => r.text).filter(Boolean).join("").trim()
        : parseFragmentText(g.doc.xml, g.doc.xml.slice(g.fromRanges[0].innerStart, g.fromRanges[0].innerEnd)).trim();
      g.toText = g.toElements.length
        ? g.toElements.map((r) => r.text).filter(Boolean).join("").trim()
        : parseFragmentText(g.doc.xml, g.doc.xml.slice(g.toRanges[0].innerStart, g.toRanges[0].innerEnd)).trim();
      g.ids = [...new Set([
        ...g.fromElements.map((r) => r.wId),
        ...g.toElements.map((r) => r.wId),
        ...g.fromRanges.map((r) => r.id),
        ...g.toRanges.map((r) => r.id),
      ].filter((x) => x !== null && x !== undefined))];
    }
    moveGroups.push(g);
  }

  // 把 delText / delInstrText 位置不合法列入硬错误（edit 预检与写后校验都用）
  for (const { part, doc } of storyParts) {
    for (const el of doc.elements) {
      if (isWn(el, "delText") || isWn(el, "delInstrText")) {
        const insideDel = doc.ancestors(el).some((a) => isWn(a, "del"));
        if (!insideDel) blockers.push({ feature: "delText-outside-del", part, reason: `${el.localName} 出现在 w:del 之外`, xmlOffset: el.start });
      }
    }
  }

  // ── 组装审阅 items ─────────────────────────────────────────────────────────
  const items = [];
  for (const rec of commentRecords) {
    const isReply = rec.parentRecord !== null || Boolean(rec.parentParaIdRaw);
    const parentId = rec.parentRecord ? String(rec.parentRecord.wId) : (rec.parentParaIdRaw || null);
    items.push({
      id: String(rec.wId ?? rec.index),
      uid: `${rec.commentPart}:${rec.wId}:${rec.index}`,
      kind: isReply ? "reply" : "comment",
      type: isReply ? "reply" : "comment",
      category: "comment",
      channel: "comments",
      part: rec.commentPart,
      commentId: String(rec.wId),
      wId: rec.wIdNum !== null ? rec.wIdNum : rec.wId,
      text: rec.text || "",
      author: rec.author,
      initials: rec.initials,
      date: rec.date,
      done: rec.done,
      doneKnown: rec.doneKnown,
      paraId: rec.lastParaId,
      parentId,
      replyTo: parentId,
      isReply,
      anchor: rec.anchor ? { part: rec.anchor.part, paraId: rec.anchor.paraId, text: rec.anchor.text, xmlOffset: rec.anchor.xmlOffset } : null,
      locator: {
        part: rec.commentPart,
        commentId: String(rec.wId),
        id: String(rec.wId),
        uid: `${rec.commentPart}:${rec.wId}:${rec.index}`,
        paraId: rec.lastParaId,
        anchorPart: rec.anchor ? rec.anchor.part : null,
        anchorParaId: rec.anchor ? rec.anchor.paraId : null,
        xmlOffset: rec.el.start,
      },
    });
  }

  const usedRevIds = new Set();
  for (const r of revisionRecords) {
    let id = r.wId !== null ? String(r.wId) : `${r.kind}-${r.el.index}`;
    if (usedRevIds.has(id)) id = `${id}@${r.part}#${r.el.index}`;
    usedRevIds.add(id);
    const item = {
      id,
      kind: r.kind,
      type: r.kind,
      revisionType: r.revisionType,
      category: "revision",
      channel: "revisions",
      part: r.part,
      revisionId: r.wId,
      wId: r.wId !== null && /^\d+$/.test(r.wId) ? Number(r.wId) : r.wId,
      text: r.text || "",
      author: r.author,
      date: r.date,
      supportedEdit: r.kind === "insert" || r.kind === "delete" || ((r.kind === "moveFrom" || r.kind === "moveTo") && r.group && r.group.complete),
      locator: {
        part: r.part,
        revisionId: r.wId,
        kind: r.kind,
        id: r.wId,
        groupId: r.group ? r.group.key : null,
        moveName: r.group ? r.group.name : null,
        xmlOffset: r.el.start,
      },
    };
    if (r.group) {
      item.groupId = r.group.key;
      item.moveName = r.group.name;
      if (r.kind === "moveFrom") item.moveToText = r.group.toText || "";
      if (r.kind === "moveTo") item.moveFromText = r.group.fromText || "";
    }
    items.push(item);
  }
  for (const pc of propertyChanges) {
    items.push({
      id: `prop-${pc.index}`,
      kind: "propertyChange",
      type: "propertyChange",
      revisionType: pc.localName,
      category: "revision",
      channel: "revisions",
      part: pc.part,
      revisionId: pc.wId,
      text: "",
      author: pc.author,
      date: pc.date,
      supportedEdit: false,
      locator: { part: pc.part, revisionId: pc.wId, kind: "propertyChange", changeElement: pc.localName, xmlOffset: pc.el.start },
    });
    unsupportedFeatures.push({ feature: "revision-property-change", part: pc.part, reason: `属性/格式修订 w:${pc.localName} 仅审阅展示，document_edit 的显式接受/拒绝只处理文本与移动修订` });
  }
  if (paraMarkNodeSet.size > 0) {
    unsupportedFeatures.push({ feature: "paragraph-mark-revisions", part: mainPart, reason: `存在 ${paraMarkNodeSet.size} 处段落标记修订（影响段落合并，三视图按段落文本尽力呈现，编辑整次拒绝）` });
  }
  for (const reason of complexMoveReasons) unsupportedFeatures.push({ feature: "complex-move-range", part: mainPart, reason });

  // 给批注的 done 在 items 与 rec 保持一致（上面已同步）；统计 summary。
  const topLevel = commentRecords.filter((r) => !r.parentRecord && !r.parentParaIdRaw).length;
  const replies = commentRecords.length - topLevel;
  const doneCount = commentRecords.filter((r) => r.done === true).length;
  const insertions = revisionRecords.filter((r) => r.kind === "insert").length;
  const deletions = revisionRecords.filter((r) => r.kind === "delete").length;
  const moveFromCount = revisionRecords.filter((r) => r.kind === "moveFrom").length;
  const moveToCount = revisionRecords.filter((r) => r.kind === "moveTo").length;

  const summary = {
    comments: commentRecords.length,
    topLevelComments: topLevel,
    replies,
    done: doneCount,
    doneComments: doneCount,
    undecidedOrOpen: commentRecords.length - doneCount,
    insertions,
    deletions,
    moves: moveGroups.filter((g) => g.complete).length,
    moveFrom: moveFromCount,
    moveTo: moveToCount,
    propertyChanges: propertyChanges.length,
    revisions: revisionRecords.length,
    itemsTotal: items.length,
    unsupportedCount: unsupportedFeatures.length,
  };

  // 三视图与正文块（主文档）
  const paraNodes = mainDoc.elements.filter((el) => isWn(el, "p") && !mainDoc.ancestors(el).some((a) => isWn(a, "p")));
  const bodyBlocks = [];
  let paraIndex = 0;
  for (const p of paraNodes) {
    const original = paragraphTextOf(mainDoc, p, "original");
    const finalText = paragraphTextOf(mainDoc, p, "final");
    const markup = paragraphTextOf(mainDoc, p, "markup");
    const info = {
      index: paraIndex++,
      paraId: w14Attr(mainDoc, p, "paraId") ?? null,
      text: finalText,
      original,
      final: finalText,
      markup,
      locator: { part: mainPart, paraIndex: bodyBlocks.length, paraId: w14Attr(mainDoc, p, "paraId") ?? null, xmlOffset: p.start },
      node: p,
    };
    if (original !== "" || finalText !== "" || markup !== "") bodyBlocks.push(info);
  }
  const joinView = (key) => bodyBlocks.map((b) => b[key]).filter((s) => s !== "").join("\n\n");
  const views = { original: joinView("original"), final: joinView("final"), markup: joinView("markup") };

  // commentIdSets 供全局核对：不同 part 可能各自 comments 部件（此处仅主 commentsPart），统一合并所有批注 id。
  void commentIdsByPart;
  void propertyChangesById;
  void relsPathForSource;
  void parseIntStrict;

  return {
    opc,
    format: "docx",
    mainPart,
    mainDoc,
    storyParts,
    commentsPart,
    commentsDoc,
    commentsExPart,
    commentsExDoc,
    commentsIdsPart,
    commentsIdsDoc,
    commentsExtensiblePart,
    commentsExtensibleDoc,
    commentRecords,
    exEntries,
    commentsIdsEntries,
    durableIdSet,
    allCommentParaIds,
    commentIdSets,
    anchorByIdPart,
    revisionRecords,
    propertyChanges,
    moveGroups,
    moveGroupsByKey,
    blockers,
    commentIssues,
    unsupportedFeatures,
    summary,
    views,
    items,
    bodyBlocks,
  };
}

function docAnyAttr(doc, el, local) {
  return el.attrs.find((a) => a.localName === local)?.value;
}

function commentParagraphText(doc, commentEl) {
  const paras = doc.descendants(commentEl, "p").filter((p) => isWns(p.namespaceURI));
  if (paras.length === 0) {
    return renderDocxInline(doc, commentEl, "final").trim();
  }
  return paras.map((p) => paragraphTextOf(doc, p, "final")).join("\n").trim();
}

/** 写后 / 写前审阅完整性硬校验：抛出第一条原因（调用方保证此时还未发布）。 */
export function assertDocxReviewIntegrity(model, { checkComplex = true } = {}) {
  if (checkComplex && model.blockers.length > 0) {
    const b = model.blockers[0];
    throw new Error(`DOCX 含不支持半处理的复杂修订结构（${b.feature}：${b.reason}）`);
  }
  if (model.commentIssues.length > 0) throw new Error(`DOCX 批注/回复引用校验失败：${model.commentIssues[0]}`);
  if (model.commentsPart === null) {
    // 允许文档完全无批注且无锚点；有锚点时 commentIssues 已报。
    if (model.anchorByIdPart.size > 0) throw new Error("DOCX 有批注锚点但缺少批注部件");
  }
  // 所有故事部件里再次核对 w:delText 只能在 w:del 内、移动 range start/end 配对、move group 完整。
  for (const { part, doc } of model.storyParts) {
    for (const el of doc.elements) {
      if (isWn(el, "delText") || isWn(el, "delInstrText")) {
        if (!doc.ancestors(el).some((a) => isWn(a, "del"))) throw new Error(`${part} 存在 w:del 之外的 ${el.localName}（偏移 ${el.start}）`);
      }
    }
    for (const [startName, endName] of [["moveFromRangeStart", "moveFromRangeEnd"], ["moveToRangeStart", "moveToRangeEnd"]]) {
      const ids = { s: new Map(), e: new Map() };
      for (const el of doc.elements) {
        if (isWn(el, startName)) { const id = wAttr(doc, el, "id"); ids.s.set(id, (ids.s.get(id) || 0) + 1); }
        if (isWn(el, endName)) { const id = wAttr(doc, el, "id"); ids.e.set(id, (ids.e.get(id) || 0) + 1); }
      }
      for (const [id, n] of ids.s) if (ids.e.get(id) !== n || n !== 1) throw new Error(`${part} 移动范围标记 ${startName}/${endName} 配对异常（id=${id}）`);
      for (const id of ids.e.keys()) if (!ids.s.has(id)) throw new Error(`${part} 存在孤立移动结束标记 id=${id}`);
    }
  }
  for (const g of model.moveGroups) {
    if (!g.complete) throw new Error(`DOCX 存在不完整移动修订组：${g.key}`);
  }
  return true;
}
