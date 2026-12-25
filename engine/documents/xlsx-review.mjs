// XLSX 审阅解析：传统批注（xl/comments*.xml）与线程批注（threadedComment + persons）严格分开；
// 单元格公式 <f> 与缓存值 <v> 分开；sharedStrings 只按 <si>/<t> 读一次且绝不修改。

import { posix } from "node:path";
import { NS, RT } from "./opc.mjs";
import { parseDoneValue } from "./review-common.mjs";

export const S_NS = NS.s;

export function colLettersToIndex(letters) {
  let n = 0;
  for (const ch of String(letters).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function indexToColLetters(index1) {
  let n = index1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || "A";
}

export function normalizeCellRef(ref) {
  if (typeof ref !== "string") return null;
  const m = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/.exec(ref);
  if (!m) return null;
  const col = m[1].toUpperCase();
  const row = Number(m[2]);
  if (colLettersToIndex(col) > 16384 || row > 1048576) return null;
  return `${col}${row}`;
}

export function cellRefToPosition(ref) {
  const norm = normalizeCellRef(ref);
  if (!norm) return null;
  const m = /^([A-Z]+)(\d+)$/.exec(norm);
  return { col: colLettersToIndex(m[1]), row: Number(m[2]) }; // 1 起
}

export function positionToCellRef(col1, row1) {
  return `${indexToColLetters(col1)}${row1}`;
}

function unqualifiedAttrs(el) {
  const out = {};
  for (const a of el.attrs) if (a.namespaceURI === "" && a.qname !== "xmlns") out[a.qname] = a.value;
  return out;
}

export function plainTextOfRichText(doc, textEl) {
  if (!textEl) return "";
  const tNodes = doc.descendants(textEl).filter((n) => n.localName === "t" && n.namespaceURI === NS.s);
  if (tNodes.length > 0) {
    return tNodes
      .filter((t) => !doc.ancestors(t).some((a) => a.localName === "rPh" && a.namespaceURI === NS.s))
      .map((t) => doc.textContent(t))
      .join("");
  }
  return doc.textContent(textEl);
}

/** 读取 XLSX 工作簿、共享字符串、单元格（公式/缓存值）与传统/线程批注。 */
export function analyzeXlsx(opc, { forEdit = false } = {}) {
  const zip = opc.zip;
  const workbookPart = opc.mainPart;
  const workbookDoc = opc.getXml(workbookPart);
  if (!workbookDoc) throw new Error("XLSX 缺少工作簿 XML");
  const wbRels = opc.relsForPart(workbookPart).rels;
  const unsupportedFeatures = [...(opc.unsupported || [])];
  const commentIssues = [];
  const sheetIssues = [];
  const items = [];

  // 工作表顺序与精确 worksheet 关系
  const sheetNodes = workbookDoc.descendants().filter((n) => n.localName === "sheet" && n.namespaceURI === NS.s);
  const sheets = [];
  const seenSheetNames = new Set();
  for (let i = 0; i < sheetNodes.length; i++) {
    const el = sheetNodes[i];
    const name = el.attrs.find((a) => a.localName === "name")?.value ?? `sheet${i + 1}`;
    const rid = workbookDoc.attrNs(el, NS.officeRel, "id")?.value ?? el.attrs.find((a) => a.qname === "r:id")?.value;
    const rel = rid ? wbRels.find((r) => r.id === rid) : null;
    if (!rel) {
      sheetIssues.push(`工作表 ${name} 的 r:id=${rid} 在 workbook 关系中不存在`);
      continue;
    }
    if (rel.targetMode !== "Internal" || rel.type !== RT.worksheet) {
      sheetIssues.push(`工作表 ${name} 的关系 Type 不是精确 worksheet（实际 ${rel.type}，TargetMode=${rel.targetMode}）`);
      continue;
    }
    if (!zip.hasFile(rel.resolved)) {
      sheetIssues.push(`工作表 ${name} 的目标部件不存在：${rel.resolved}`);
      continue;
    }
    if (seenSheetNames.has(name)) sheetIssues.push(`工作表名重复：${name}`);
    seenSheetNames.add(name);
    const doc = opc.getXml(rel.resolved);
    sheets.push({ name, index: sheets.length + 1, workbookOrder: i, path: rel.resolved, relId: rid, doc });
  }

  // sharedStrings（精确 RT.sharedStrings）
  const wbDir = posix.dirname(workbookPart);
  const sstRel = wbRels.find((r) => r.type === RT.sharedStrings && r.targetMode === "Internal");
  const conventionalSst = `${wbDir}/sharedStrings.xml`;
  const sstPart = (sstRel && zip.hasFile(sstRel.resolved) ? sstRel.resolved : null) || (zip.hasFile(conventionalSst) ? conventionalSst : null);
  const sharedStrings = [];
  if (sstPart) {
    const sstDoc = opc.getXml(sstPart);
    for (const si of sstDoc.elements.filter((n) => n.localName === "si" && n.namespaceURI === NS.s)) {
      const ts = sstDoc.descendants(si).filter((n) => n.localName === "t" && n.namespaceURI === NS.s);
      let text = "";
      for (const t of ts) if (!sstDoc.ancestors(t).some((a) => a.localName === "rPh")) text += sstDoc.textContent(t);
      if (ts.length === 0) text = sstDoc.textContent(si);
      sharedStrings.push(text);
    }
  }

  // 单元格（公式与缓存值分开）
  const allCells = [];
  for (const sheet of sheets) {
    const cells = [];
    let autoRow = 0;
    for (const rowEl of sheet.doc.descendants().filter((n) => n.localName === "row" && n.namespaceURI === NS.s)) {
      const rowNumAttr = Number(rowEl.attrs.find((a) => a.localName === "r")?.value);
      const rowNum = Number.isInteger(rowNumAttr) && rowNumAttr > 0 ? rowNumAttr : (autoRow + 1);
      autoRow = rowNum;
      let colCursor = 0;
      for (const cEl of rowEl.children.filter((n) => n.localName === "c" && n.namespaceURI === NS.s)) {
        const rAttr = cEl.attrs.find((a) => a.localName === "r")?.value;
        const ref = (rAttr ? normalizeCellRef(rAttr) : null) || positionToCellRef(colCursor + 1, rowNum);
        const pos = cellRefToPosition(ref);
        if (pos) colCursor = pos.col;
        else colCursor++;
        const t = cEl.attrs.find((a) => a.localName === "t")?.value ?? null;
        const style = cEl.attrs.find((a) => a.localName === "s")?.value ?? null;
        const fEl = cEl.children.find((n) => n.localName === "f" && n.namespaceURI === NS.s) || cEl.children.find((n) => n.localName === "f");
        const vEl = cEl.children.find((n) => n.localName === "v" && n.namespaceURI === NS.s) || cEl.children.find((n) => n.localName === "v");
        const isEl = cEl.children.find((n) => n.localName === "is" && n.namespaceURI === NS.s);
        const formula = fEl ? sheet.doc.textContent(fEl) : null;
        const formulaAttrs = fEl ? unqualifiedAttrs(fEl) : null;
        const hasValue = Boolean(vEl) || Boolean(isEl);
        const cachedValue = vEl ? sheet.doc.textContent(vEl) : (isEl ? plainTextOfRichText(sheet.doc, isEl) : null);
        let value = cachedValue;
        if (t === "s" && cachedValue !== null && cachedValue !== "") {
          const idx = Number(cachedValue);
          value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : null;
        } else if (t === "inlineStr" && isEl) {
          value = plainTextOfRichText(sheet.doc, isEl);
        }
        const info = {
          sheet: sheet.name,
          sheetIndex: sheet.index,
          sheetPart: sheet.path,
          ref,
          row: pos ? pos.row : rowNum,
          col: pos ? pos.col : colCursor,
          type: t,
          style,
          hasFormula: formula !== null,
          formula,
          formulaWithEquals: formula !== null ? `=${formula}` : null,
          formulaAttrs,
          hasValue,
          cachedValue,
          value,
          locator: { part: sheet.path, sheet: sheet.name, sheetIndex: sheet.index, ref, xmlOffset: cEl.start },
          node: cEl,
        };
        cells.push(info);
        allCells.push(info);
      }
    }
    sheet.cells = cells;
    sheet.formulaCount = cells.filter((c) => c.hasFormula).length;
  }

  // ── 传统批注：逐张工作表的精确 comments 关系 + 孤儿 comments 部件单列 ──
  const linkedCommentParts = new Set();
  const traditionalRecords = [];
  const commentPartsToSheet = new Map();

  for (const sheet of sheets) {
    const sRels = opc.relsForPart(sheet.path).rels;
    const commentRels = sRels.filter((r) => r.type === RT.comments && r.targetMode === "Internal");
    const paths = [...new Set(commentRels.map((r) => r.resolved).filter((p) => zip.hasFile(p)))];
    if (paths.length > 1) commentIssues.push(`工作表 ${sheet.name} 关联了多个传统批注部件（${paths.join(", ")}）`);
    for (const p of paths) {
      if (commentPartsToSheet.has(p) && commentPartsToSheet.get(p) !== sheet) commentIssues.push(`批注部件 ${p} 同时挂到多张工作表`);
      commentPartsToSheet.set(p, sheet);
    }
  }

  const allTraditionalParts = [...new Set([...commentPartsToSheet.keys(), ...zip.names.filter((n) => /^xl\/comments[^/]*\.xml$/i.test(n) && zip.hasFile(n))])];
  for (const part of allTraditionalParts) {
    linkedCommentParts.add(part);
    const sheet = commentPartsToSheet.get(part) || null;
    if (!sheet) unsupportedFeatures.push({ feature: "orphan-traditional-comments", part, reason: "传统批注部件存在但没有工作表通过精确 comments 关系引用它" });
    const doc = opc.getXml(part);
    if (!doc) continue;
    const authors = doc.descendants().filter((n) => n.localName === "author" && n.parent && n.parent.localName === "authors")
      .map((a) => doc.textContent(a));
    const commentNodes = doc.descendants().filter((n) => n.localName === "comment" && (n.namespaceURI === NS.s || n.parent?.localName === "commentList"));
    const refsSeen = new Set();
    commentNodes.forEach((cEl, index) => {
      const rawRef = cEl.attrs.find((a) => a.localName === "ref")?.value ?? "";
      const ref = normalizeCellRef(rawRef) || rawRef;
      const authorIdRaw = cEl.attrs.find((a) => a.localName === "authorId")?.value;
      const authorId = authorIdRaw !== undefined && /^\d+$/.test(authorIdRaw) ? Number(authorIdRaw) : -1;
      if (authorId < 0 || authorId >= authors.length) commentIssues.push(`传统批注 ${sheet ? sheet.name : part}!${ref} 的 authorId=${authorIdRaw} 越界（authors 共 ${authors.length} 个）`);
      if (!normalizeCellRef(rawRef)) commentIssues.push(`传统批注 ref 不是合法单元格引用：${rawRef}`);
      if (refsSeen.has(ref)) commentIssues.push(`同一批注部件内单元格 ${ref} 批注重复（${part}）`);
      refsSeen.add(ref);
      const textEl = cEl.children.find((n) => n.localName === "text") || cEl.children.find((n) => n.localName === "text");
      const text = textEl ? plainTextOfRichText(doc, textEl) : "";
      const baseId = `${sheet ? sheet.name : part}!${ref}`;
      const author = authorId >= 0 && authorId < authors.length ? authors[authorId] : null;
      const rec = {
        part,
        index,
        node: cEl,
        textEl,
        text,
        author,
        authorId,
        ref,
        rawRef,
        sheet,
        doc,
        baseId,
      };
      traditionalRecords.push(rec);
    });
  }

  const seenTradIds = new Set();
  for (const rec of traditionalRecords) {
    let id = rec.baseId;
    let n = 1;
    while (seenTradIds.has(id)) id = `${rec.baseId}#${n++}`;
    seenTradIds.add(id);
    rec.id = id;
    const sheetName = rec.sheet ? rec.sheet.name : null;
    items.push({
      id,
      commentId: id,
      kind: "traditionalComment",
      type: "traditionalComment",
      commentType: "traditional",
      category: "comment",
      channel: "traditionalComments",
      part: rec.part,
      text: rec.text,
      author: rec.author,
      authorId: rec.authorId >= 0 ? rec.authorId : null,
      ref: rec.ref,
      cell: rec.ref,
      sheet: sheetName,
      sheetName,
      sheetIndex: rec.sheet ? rec.sheet.index : null,
      locator: {
        part: rec.part,
        commentId: id,
        ref: rec.ref,
        sheet: sheetName,
        sheetName,
        sheetIndex: rec.sheet ? rec.sheet.index : null,
        sheetPart: rec.sheet ? rec.sheet.path : null,
        authorId: rec.authorId >= 0 ? rec.authorId : null,
        commentIndex: rec.index,
        xmlOffset: rec.node.start,
      },
    });
  }

  // ── 线程批注与 Persons（精确 RT.threadedComment 来自工作表；RT.person 来自 workbook）──
  const personRel = wbRels.find((r) => r.type === RT.person && r.targetMode === "Internal" && zip.hasFile(r.resolved));
  const conventionalPersons = `${wbDir}/persons/persons.xml`;
  const personsPart = (personRel ? personRel.resolved : null) || (zip.hasFile(conventionalPersons) ? conventionalPersons : null);
  const persons = [];
  const personById = new Map();
  if (personsPart) {
    const pDoc = opc.getXml(personsPart);
    for (const el of pDoc.descendants().filter((n) => n.localName === "person" && n !== pDoc.root && (n.namespaceURI === NS.ctPerson || n.parent?.localName === "personList"))) {
      const get = (k) => el.attrs.find((a) => a.localName === k)?.value;
      const id = get("id") ?? null;
      const info = { id, displayName: get("displayName") ?? null, userId: get("userId") ?? null, providerId: get("providerId") ?? null };
      if (id) {
        if (personById.has(id)) unsupportedFeatures.push({ feature: "duplicate-person-id", part: personsPart, reason: `person id=${id} 重复` });
        personById.set(id, info);
      }
      persons.push(info);
    }
  }

  const threadPartToSheets = new Map(); // part -> Set(sheet)
  for (const sheet of sheets) {
    const sRels = opc.relsForPart(sheet.path).rels;
    for (const r of sRels) {
      if (r.type === RT.threadedComment && r.targetMode === "Internal" && zip.hasFile(r.resolved)) {
        if (!threadPartToSheets.has(r.resolved)) threadPartToSheets.set(r.resolved, new Set());
        threadPartToSheets.get(r.resolved).add(sheet);
      }
    }
  }
  const threadParts = [...new Set([
    ...threadPartToSheets.keys(),
    ...zip.names.filter((n) => /^xl\/threadedComments\/threadedComment[^/]*\.xml$/i.test(n) && zip.hasFile(n)),
  ])];

  const threadedRecords = [];
  const threadedIds = new Set();
  for (const part of threadParts) {
    const sheetSet = threadPartToSheets.get(part) || new Set();
    const sheet = sheetSet.size === 1 ? [...sheetSet][0] : null;
    if (sheetSet.size === 0) unsupportedFeatures.push({ feature: "orphan-threaded-comments", part, reason: "线程批注部件未通过精确 RT.threadedComment 挂到工作表" });
    if (sheetSet.size > 1) unsupportedFeatures.push({ feature: "shared-threaded-comments-part", part, reason: "同一线程批注部件被多张工作表引用" });
    const doc = opc.getXml(part);
    if (!doc) continue;
    const nodes = doc.descendants().filter((n) => n.localName === "threadedComment" && (n.namespaceURI === NS.ctThreaded || n.parent === doc.root));
    for (const cEl of nodes) {
      const get = (k) => cEl.attrs.find((a) => a.localName === k)?.value;
      const id = get("id") || `${part}#${threadedRecords.length}`;
      const personId = get("personId") || null;
      const parentId = get("parentId") || null;
      const rawRef = get("ref") || "";
      const ref = normalizeCellRef(rawRef) || rawRef || null;
      const person = personId ? personById.get(personId) || null : null;
      const textEl = cEl.children.find((n) => n.localName === "text");
      const text = textEl ? doc.textContent(textEl) : "";
      const mentionsEl = cEl.children.find((n) => n.localName === "mentions");
      const mentions = mentionsEl
        ? mentionsEl.children.filter((n) => n.localName === "mention").map((m) => ({
          personId: m.attrs.find((a) => a.localName === "mentionpersonId")?.value ?? null,
          id: m.attrs.find((a) => a.localName === "id")?.value ?? null,
          startIndex: Number(m.attrs.find((a) => a.localName === "startIndex")?.value ?? 0),
          length: Number(m.attrs.find((a) => a.localName === "length")?.value ?? 0),
        }))
        : [];
      const doneRaw = get("done");
      const rec = {
        id,
        part,
        node: cEl,
        personId,
        parentId,
        ref,
        rawRef,
        dT: get("dT") || null,
        done: doneRaw === undefined ? null : parseDoneValue(doneRaw),
        person,
        author: person ? person.displayName : null,
        text,
        mentions,
        sheet,
      };
      if (personsPart && personId && !person) unsupportedFeatures.push({ feature: "threaded-missing-person", part, reason: `线程批注 ${id} 的 personId=${personId} 在 Persons 部件中不存在` });
      threadedRecords.push(rec);
    }
  }
  const uniqueThreadIds = new Set();
  for (const r of threadedRecords) {
    if (uniqueThreadIds.has(r.id)) unsupportedFeatures.push({ feature: "duplicate-threaded-id", part: r.part, reason: `线程批注 id=${r.id} 重复` });
    uniqueThreadIds.add(r.id);
  }
  for (const r of threadedRecords) {
    if (r.parentId && !uniqueThreadIds.has(r.parentId)) {
      unsupportedFeatures.push({ feature: "threaded-dangling-parent", part: r.part, reason: `线程批注 ${r.id} 的 parentId=${r.parentId} 不存在` });
    }
    if (cElHasExtList(r.node)) unsupportedFeatures.push({ feature: "threaded-extLst", part: r.part, reason: "线程批注含 extLst 扩展列表，未展开未知扩展内容" });
    const sheetName = r.sheet ? r.sheet.name : null;
    items.push({
      id: r.id,
      commentId: r.id,
      kind: "threadedComment",
      type: "threadedComment",
      commentType: "threaded",
      category: "comment",
      channel: "threadedComments",
      part: r.part,
      text: r.text,
      author: r.author,
      personId: r.personId,
      parentId: r.parentId,
      replyTo: r.parentId,
      isReply: Boolean(r.parentId),
      done: r.done,
      date: r.dT,
      ref: r.ref,
      cell: r.ref,
      sheet: sheetName,
      sheetName,
      sheetIndex: r.sheet ? r.sheet.index : null,
      mentions: r.mentions,
      locator: {
        part: r.part,
        commentId: r.id,
        threadedId: r.id,
        parentId: r.parentId,
        ref: r.ref,
        sheet: sheetName,
        sheetName,
        sheetIndex: r.sheet ? r.sheet.index : null,
        sheetPart: r.sheet ? r.sheet.path : null,
        xmlOffset: r.node.start,
      },
    });
  }

  void linkedCommentParts;
  void forEdit;

  const formulaCount = allCells.filter((c) => c.hasFormula).length;
  const summary = {
    sheets: sheets.length,
    cells: allCells.length,
    formulas: formulaCount,
    sharedStrings: sharedStrings.length,
    traditionalComments: traditionalRecords.length,
    threadedComments: threadedRecords.length,
    threadedReplies: threadedRecords.filter((r) => r.parentId).length,
    comments: traditionalRecords.length + threadedRecords.length,
    persons: persons.length,
    unsupportedCount: unsupportedFeatures.length,
  };

  return {
    opc,
    format: "xlsx",
    workbookPart,
    workbookDoc,
    sheets,
    sharedStrings,
    sstPart,
    personsPart,
    persons,
    items,
    traditionalRecords,
    threadedRecords,
    allCells,
    commentIssues,
    sheetIssues,
    unsupportedFeatures,
    summary,
    views: null,
  };
}

function cElHasExtList(cEl) {
  return cEl.children.some((n) => n.localName === "extLst");
}
