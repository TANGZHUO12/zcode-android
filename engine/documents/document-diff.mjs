// document_diff：只读、免确认。同格式结构化语义 diff（正文与批注分开，XLSX 公式/缓存值分开，PDF 正文与批注分开）；
// 跨格式退化为真实抽取文本的 diff 并标 modeUsed="text"、exactStructure:false。
// maxEditLength / maxHunks / maxChars / cursor 全程硬预算；超限确定性降级 degraded:true，绝不输出 undefined 或孤立代理。

import { diffArrays } from "./vendor/jsdiff/libesm/index.js";
import { readDocument } from "./index.mjs";
import { extractPdfBodyText } from "./pdf-review.mjs";
import { buildReviewBundle } from "./document-review.mjs";
import { getBorrowedRules, judgeAndReadDocument, resolveWorkspace, workspaceHintFromMeta } from "./review-paths.mjs";
import { MAX_MCP_TEXT_JSON_BYTES, assertNoLoneSurrogatesInJsonValue, bindingHash, clampInt, decodeCursor, encodeCursor, jsonSafe, utf8ByteLength } from "./review-common.mjs";
import { sliceWellFormed } from "./xml-safe.mjs";

const DIFF_VERSION = 1;
const MAX_INPUT_TEXT_CHARS = 4 * 1024 * 1024;
const MAX_SEQUENCE_UNITS = 60000;
const ALLOWED_KEYS = new Set(["basePath", "targetPath", "maxEditLength", "maxHunks", "maxChars", "cursor", "mode"]);
const STRUCTURED_FORMATS = new Set(["docx", "xlsx", "pptx", "odt", "pdf"]);

function countHunkOps(hunks) {
  let added = 0, removed = 0, changed = 0;
  for (const h of hunks) {
    if (h.op === "insert" || h.op === "add") added++;
    else if (h.op === "delete" || h.op === "remove") removed++;
    else changed++;
  }
  return { hunks: hunks.length, added, removed, changed };
}

function pushReason(list, reason) {
  if (!list.includes(reason)) list.push(reason);
}

/** 从真实解析器输出构建结构化语义模型（bodyUnits 与 commentUnits 分开）。 */
async function extractStructuredModel(bytes, format, budgetFlags) {
  const bundle = await buildReviewBundle(bytes, format, { forEdit: false });
  const model = bundle.model;
  let bodyUnits = [];
  const maxText = MAX_INPUT_TEXT_CHARS;

  if (format === "docx" || format === "odt") {
    for (const b of model.bodyBlocks) {
      bodyUnits.push({ key: b.paraId ? `para:${b.paraId}` : `block:${b.index}`, text: sliceWellFormed(String(b.text || ""), maxText), locator: jsonSafe(b.locator) });
    }
  } else if (format === "pptx") {
    for (const b of model.bodyBlocks) {
      bodyUnits.push({ key: `s${b.slide}:p${b.paraIndex}`, text: sliceWellFormed(String(b.text || ""), maxText), locator: jsonSafe(b.locator) });
    }
  } else if (format === "pdf") {
    const pages = await extractPdfBodyText(bytes, { maxPages: 2000 });
    for (const p of pages) {
      const lines = String(p.text || "").split("\n");
      lines.forEach((line, idx) => {
        if (line.trim() === "") return;
        bodyUnits.push({ key: `p${p.page}:l${idx}`, text: sliceWellFormed(line, maxText), locator: { part: "pdf", page: p.page, lineIndex: idx } });
      });
    }
  } else if (format === "xlsx") {
    // 工作表本身 + 每个非空/公式单元格作为按稳定 key 对齐的语义单元（公式与缓存值分别比较）。
    const sheetUnits = model.sheets.map((s) => ({ key: `sheet:${s.name}`, kind: "sheet", sheet: s.name, workbookOrder: s.workbookOrder, locator: { part: s.path, sheet: s.name, sheetIndex: s.index } }));
    for (const u of sheetUnits) bodyUnits.push(u);
    for (const c of model.allCells) {
      if (!c.hasFormula && !c.hasValue && (c.value === null || c.value === "")) continue;
      bodyUnits.push({
        key: `cell:${c.sheet}\u0000${c.ref}`,
        kind: "cell",
        sheet: c.sheet,
        ref: c.ref,
        formula: c.formula,
        formulaWithEquals: c.formulaWithEquals,
        formulaAttrs: c.formulaAttrs,
        cachedValue: c.cachedValue,
        value: c.value,
        type: c.type,
        locator: jsonSafe(c.locator),
      });
    }
  }

  let unitsClipped = false;
  if (bodyUnits.length > MAX_SEQUENCE_UNITS) {
    bodyUnits = bodyUnits.slice(0, MAX_SEQUENCE_UNITS);
    unitsClipped = true;
  }

  // 批注/备注/批注条目（category comment 或 note；PDF 全部批注也归 comments 区，与 PDF 正文分开）
  const rawComments = bundle.items.filter((it) => it.category === "comment" || it.category === "note" || it.channel === "pdf-annot");
  let commentsClipped = false;
  let limitedRawComments = rawComments;
  if (limitedRawComments.length > MAX_SEQUENCE_UNITS) {
    limitedRawComments = limitedRawComments.slice(0, MAX_SEQUENCE_UNITS);
    commentsClipped = true;
  }
  const commentUnits = limitedRawComments.map((it) => ({
    key: commentIdentityKey(it),
    data: commentSemanticData(it),
    locator: jsonSafe(it.locator || { part: it.part }),
  }));

  if (unitsClipped) budgetFlags.unitsClipped = true;
  if (commentsClipped) budgetFlags.commentsClipped = true;
  return { bodyUnits, commentUnits, summarySource: bundle.summary };
}

function commentIdentityKey(it) {
  if (it.kind === "classicComment") return `cm:${it.authorId}:${it.idx}`;
  if (it.kind === "note") return `note:${it.part}`;
  if (it.channel === "traditionalComments") return `trad:${it.locator?.sheetPart || it.part}:${it.ref}`;
  if (it.channel === "threadedComments") return `thread:${it.commentId || it.id}`;
  if (it.channel === "pdf-annot") return `pdf:${it.nm ? `nm:${it.nm}` : (it.locator?.ref || `p${it.locator?.page}:a${it.locator?.annotIndex}`)}`;
  if (it.part === "content.xml" && it.kind === "annotation") return `odt-ann:${it.name ? `name:${it.name}` : `idx:${it.locator?.annotationIndex}`}`;
  // DOCX 批注与回复每条都是独立 w:comment（唯一 w:id）；用部件 + commentId（不带易随删除漂移的数组下标）
  if (it.commentId !== undefined && it.commentId !== null) return `docx:${it.part}:${it.commentId}`;
  return `item:${it.id}`;
}

function commentSemanticData(it) {
  if (it.channel === "pdf-annot") {
    return jsonSafe({
      text: it.text || "",
      author: it.author ?? null,
      subtype: it.subtype || "",
      rect: it.rect || [],
      color: it.color ?? null,
      inReplyTo: it.replyTo || it.irt || null,
    });
  }
  if (it.kind === "note") {
    return jsonSafe({ kind: "note", channel: "notes", text: it.text || "" });
  }
  if (it.kind === "classicComment") {
    return jsonSafe({ channel: "classicComments", text: it.text || "", author: it.author ?? null, pos: it.pos || null });
  }
  if (it.channel === "traditionalComments") {
    return jsonSafe({ channel: "traditionalComments", text: it.text || "", author: it.author ?? null });
  }
  if (it.channel === "threadedComments") {
    return jsonSafe({ channel: "threadedComments", text: it.text || "", author: it.author ?? null, done: it.done ?? null, parentId: it.parentId || null });
  }
  if (it.channel === "annotations") {
    return jsonSafe({ channel: "annotations", text: it.text || "", author: it.author ?? null, date: it.date ?? null });
  }
  return jsonSafe({ text: it.text || "", author: it.author ?? null, done: typeof it.done === "boolean" ? it.done : null, parentId: it.parentId || null });
}

/** 单元格/通用对象字段级变化列表（XLSX 把 formula 与 cachedValue 明确拆开）。 */
function computeFieldChanges(before, after, fields) {
  const out = [];
  for (const field of fields) {
    const a = before && before[field] !== undefined ? jsonSafe(before[field]) : null;
    const b = after && after[field] !== undefined ? jsonSafe(after[field]) : null;
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ field, from: a, to: b });
  }
  return out;
}

function sequenceHunks(baseUnits, targetUnits, maxEditLength, { section, kind = "block", fields = ["text"] }) {
  const baseCanonical = baseUnits.map((u) => JSON.stringify(canonicalForUnit(u, kind)));
  const targetCanonical = targetUnits.map((u) => JSON.stringify(canonicalForUnit(u, kind)));
  const degradeReasons = [];
  let diffResult = diffArrays(baseCanonical, targetCanonical, { maxEditLength, timeout: 3000 });
  if (diffResult === undefined) {
    // Myers 超 maxEditLength：确定性粗粒度回退（公共前后缀线性扫描 + 单个大替换块），不抛错、不无限算。
    degradeReasons.push("maxEditLength");
    let p = 0;
    while (p < baseCanonical.length && p < targetCanonical.length && baseCanonical[p] === targetCanonical[p]) p++;
    let s = 0;
    while (s < baseCanonical.length - p && s < targetCanonical.length - p && baseCanonical[baseCanonical.length - 1 - s] === targetCanonical[targetCanonical.length - 1 - s]) s++;
    const removed = baseUnits.slice(p, Math.max(p, baseUnits.length - s));
    const added = targetUnits.slice(p, Math.max(p, targetUnits.length - s));
    const hunks = (removed.length || added.length)
      ? [{ op: removed.length && added.length ? "update" : removed.length ? "delete" : "insert", kind, section, degraded: true, baseIndex: p, targetIndex: p, removedCount: removed.length, addedCount: added.length, before: removed.slice(0, 50), after: added.slice(0, 50), locator: added[0]?.locator || removed[0]?.locator || null }]
      : [];
    return { hunks, degradeReasons, degraded: true };
  }

  const hunks = [];
  let oldPos = 0;
  let newPos = 0;
  let pending = null;
  const flush = () => {
    if (!pending) return;
    const { removedUnits, addedUnits, baseStart, targetStart } = pending;
    if (removedUnits.length || addedUnits.length) {
      const op = removedUnits.length && addedUnits.length ? "update" : removedUnits.length ? "delete" : "insert";
      const h = {
        op,
        kind,
        section,
        baseIndex: baseStart,
        targetIndex: targetStart,
        removedCount: removedUnits.length,
        addedCount: addedUnits.length,
        before: removedUnits.slice(0, 200),
        after: addedUnits.slice(0, 200),
        beforeOmitted: Math.max(0, removedUnits.length - 200),
        afterOmitted: Math.max(0, addedUnits.length - 200),
        locator: jsonSafe(addedUnits[0]?.locator || removedUnits[0]?.locator || null),
      };
      if (beforeAfterFieldChanges(removedUnits, addedUnits, fields).length) h.fieldChanges = beforeAfterFieldChanges(removedUnits, addedUnits, fields).slice(0, 200);
      hunks.push(h);
    }
    pending = null;
  };
  for (const part of diffResult) {
    const values = Array.isArray(part.value) ? part.value : [];
    if (!part.added && !part.removed) {
      flush();
      oldPos += values.length;
      newPos += values.length;
      continue;
    }
    if (!pending) pending = { removedUnits: [], addedUnits: [], baseStart: oldPos, targetStart: newPos };
    for (const v of values) {
      const idx = part.removed ? oldPos++ : newPos++;
      const unit = part.removed ? baseUnits[idx] : targetUnits[idx];
      if (!unit) continue;
      if (part.removed) pending.removedUnits.push(cleanUnitForOutput(unit));
      else pending.addedUnits.push(cleanUnitForOutput(unit));
    }
  }
  flush();
  return { hunks, degradeReasons, degraded: false };
}

function beforeAfterFieldChanges(removed, added, fields) {
  if (!removed.length || !added.length) return [];
  // 配对相同位置附近的 cell 或段落：按 key 优先配对，剩余按顺序配对。
  const changes = [];
  const usedAdded = new Set();
  for (let i = 0; i < removed.length; i++) {
    let j = added.findIndex((u, idx) => !usedAdded.has(idx) && u.key && u.key === removed[i].key);
    if (j === -1 && i < added.length && !usedAdded.has(i)) j = i;
    if (j === -1) continue;
    usedAdded.add(j);
    const fc = computeFieldChanges(removed[i], added[j], fields);
    for (const f of fc) changes.push({ ...f, key: removed[i].key ?? added[j].key ?? null });
  }
  return changes;
}

function canonicalForUnit(u, kind) {
  if (kind === "cell") return { sheet: u.sheet, ref: u.ref, formula: u.formula ?? null, formulaAttrs: u.formulaAttrs ?? null, cachedValue: u.cachedValue ?? null, value: u.value ?? null, type: u.type ?? null };
  if (kind === "sheet") return { sheet: u.sheet, workbookOrder: u.workbookOrder ?? null };
  return { text: u.text || "" };
}

function cleanUnitForOutput(u) {
  if (u.kind === "cell") {
    return jsonSafe({ kind: "cell", sheet: u.sheet, ref: u.ref, formula: u.formula ?? null, formulaWithEquals: u.formulaWithEquals ?? null, cachedValue: u.cachedValue ?? null, value: u.value ?? null, type: u.type ?? null, locator: u.locator || null });
  }
  if (u.kind === "sheet") return jsonSafe({ kind: "sheet", sheet: u.sheet, workbookOrder: u.workbookOrder ?? null, locator: u.locator || null });
  return jsonSafe({ text: u.text || "", locator: u.locator || null });
}

/** 用 key 对齐单元格（顺序无关），明确区分公式与缓存值变化。 */
function cellDiffHunks(baseUnits, targetUnits) {
  const baseMap = new Map();
  const targetMap = new Map();
  for (const u of baseUnits) baseMap.set(u.key, u);
  for (const u of targetUnits) targetMap.set(u.key, u);
  const orderedKeys = [];
  const keySeen = new Set();
  for (const u of baseUnits) if (!keySeen.has(u.key)) { keySeen.add(u.key); orderedKeys.push(u.key); }
  for (const u of targetUnits) if (!keySeen.has(u.key)) { keySeen.add(u.key); orderedKeys.push(u.key); }

  const hunks = [];
  for (const key of orderedKeys) {
    const b = baseMap.get(key) || null;
    const a = targetMap.get(key) || null;
    if (b && a) {
      const fields = b.kind === "cell" ? ["formula", "formulaAttrs", "cachedValue", "value", "type"] : ["sheet", "workbookOrder"];
      const fc = computeFieldChanges(b, a, fields);
      if (!fc.length) continue;
      const formulaChanged = fc.some((f) => f.field === "formula" || f.field === "formulaAttrs");
      const cachedChanged = fc.some((f) => f.field === "cachedValue");
      hunks.push(jsonSafe({
        op: "update",
        kind: b.kind || "block",
        section: "body",
        key,
        fieldChanges: fc,
        formulaChanged,
        cachedValueChanged: cachedChanged,
        locator: a.locator || b.locator || null,
        before: cleanUnitForOutput(b),
        after: cleanUnitForOutput(a),
      }));
    } else if (a) {
      hunks.push(jsonSafe({
        op: "insert",
        kind: a.kind || "block",
        section: "body",
        key,
        formulaChanged: Boolean(a.formula ?? a.formulaWithEquals),
        cachedValueChanged: a.cachedValue !== null && a.cachedValue !== undefined,
        locator: a.locator || null,
        before: null,
        after: cleanUnitForOutput(a),
      }));
    } else if (b) {
      hunks.push(jsonSafe({
        op: "delete",
        kind: b.kind || "block",
        section: "body",
        key,
        formulaChanged: Boolean(b.formula ?? b.formulaWithEquals),
        cachedValueChanged: b.cachedValue !== null && b.cachedValue !== undefined,
        locator: b.locator || null,
        before: cleanUnitForOutput(b),
        after: null,
      }));
    }
  }
  return hunks;
}

function commentDiffHunks(baseComments, targetComments) {
  const baseMap = new Map();
  const targetMap = new Map();
  for (const c of baseComments) if (!baseMap.has(c.key)) baseMap.set(c.key, c);
  for (const c of targetComments) if (!targetMap.has(c.key)) targetMap.set(c.key, c);
  const keys = [];
  const keySet = new Set();
  for (const c of baseComments) if (!keySet.has(c.key)) { keySet.add(c.key); keys.push(c.key); }
  for (const c of targetComments) if (!keySet.has(c.key)) { keySet.add(c.key); keys.push(c.key); }

  const hunks = [];
  for (const key of keys) {
    const b = baseMap.get(key) || null;
    const a = targetMap.get(key) || null;
    if (b && a) {
      const fields = Object.keys({ ...b.data, ...a.data });
      const fc = computeFieldChanges(b.data, a.data, fields);
      if (!fc.length) continue;
      hunks.push(jsonSafe({ op: "update", section: "comments", key, locator: a.locator || b.locator || null, fieldChanges: fc, before: b.data, after: a.data }));
    } else if (a) {
      hunks.push(jsonSafe({ op: "insert", section: "comments", key, locator: a.locator || null, before: null, after: a.data }));
    } else if (b) {
      hunks.push(jsonSafe({ op: "delete", section: "comments", key, locator: b.locator || null, before: b.data, after: null }));
    }
  }
  return hunks;
}

/** 纯文本（行级）diff，带上下文 hunks；超 maxEditLength 时确定性粗块降级。 */
function buildLineTextHunks(baseText, targetText, maxEditLength) {
  let baseLines = String(baseText).split("\n");
  let targetLines = String(targetText).split("\n");
  const reasons = [];
  if (baseLines.length > MAX_SEQUENCE_UNITS || targetLines.length > MAX_SEQUENCE_UNITS) {
    baseLines = baseLines.slice(0, MAX_SEQUENCE_UNITS);
    targetLines = targetLines.slice(0, MAX_SEQUENCE_UNITS);
    reasons.push("maxInputLines");
  }
  const diffResult = diffArrays(baseLines, targetLines, { maxEditLength, timeout: 3000 });
  if (diffResult === undefined) {
    // 确定性前缀/后缀公共块降级
    let p = 0;
    while (p < baseLines.length && p < targetLines.length && baseLines[p] === targetLines[p]) p++;
    let s = 0;
    while (s < baseLines.length - p && s < targetLines.length - p && baseLines[baseLines.length - 1 - s] === targetLines[targetLines.length - 1 - s]) s++;
    const removed = baseLines.slice(p, baseLines.length - s);
    const added = targetLines.slice(p, targetLines.length - s);
    const hunk = {
      op: "change",
      section: "body",
      degraded: true,
      oldStart: p + 1,
      oldLines: removed.length,
      newStart: p + 1,
      newLines: added.length,
      removed: removed.slice(0, 200),
      added: added.slice(0, 200),
      removedLinesOmitted: Math.max(0, removed.length - 200),
      addedLinesOmitted: Math.max(0, added.length - 200),
      patch: sliceWellFormed([...removed.slice(0, 200).map((l) => `-${l}`), ...added.slice(0, 200).map((l) => `+${l}`)].join("\n"), 20000),
    };
    return { hunks: [hunk], degradeReasons: ["maxEditLength"], degraded: true };
  }

  // 展开 token 流以合并 context=2 的相邻变更块
  const tokens = [];
  let oldLine = 1, newLine = 1;
  for (const part of diffResult) {
    const arr = Array.isArray(part.value) ? part.value : [];
    for (const line of arr) {
      const kind = part.added ? 2 : part.removed ? 1 : 0;
      tokens.push({ kind, line: String(line), oldLine, newLine });
      if (kind !== 2) oldLine++;
      if (kind !== 1) newLine++;
    }
  }
  const context = 2;
  const changeIndices = [];
  tokens.forEach((t, i) => { if (t.kind !== 0) changeIndices.push(i); });
  if (changeIndices.length === 0) return { hunks: [], degradeReasons: reasons, degraded: false };

  const groups = [];
  let gStart = changeIndices[0], gEnd = changeIndices[0];
  for (let i = 1; i < changeIndices.length; i++) {
    const idx = changeIndices[i];
    if (idx - gEnd - 1 <= context * 2) gEnd = idx;
    else { groups.push([gStart, gEnd]); gStart = gEnd = idx; }
  }
  groups.push([gStart, gEnd]);

  const hunks = [];
  let prevEnd = -1;
  for (const [a, b] of groups) {
    const s = Math.max(prevEnd + 1, a - context);
    const e = Math.min(tokens.length - 1, b + context);
    prevEnd = e;
    const slice = tokens.slice(s, e + 1);
    const removed = slice.filter((t) => t.kind === 1).map((t) => t.line);
    const added = slice.filter((t) => t.kind === 2).map((t) => t.line);
    const patch = slice.map((t) => `${t.kind === 1 ? "-" : t.kind === 2 ? "+" : " "}${t.line}`).join("\n");
    hunks.push(jsonSafe({
      op: removed.length && added.length ? "update" : removed.length ? "delete" : "insert",
      section: "body",
      oldStart: slice[0] ? slice[0].oldLine : 1,
      oldLines: removed.length + slice.filter((t) => t.kind === 0).length,
      newStart: slice[0] ? slice[0].newLine : 1,
      newLines: added.length + slice.filter((t) => t.kind === 0).length,
      removedCount: removed.length,
      addedCount: added.length,
      removed,
      added,
      patch: sliceWellFormed(patch, 24000),
      locator: null,
    }));
  }
  return { hunks, degradeReasons: reasons, degraded: false };
}

/** 跨格式/非五格式文本抽取：五个受支持格式用纯 Node 已核验字节解析；其它 read_document 支持格式用现有只读 reader。 */
async function extractPlainTextForDiff(source, structuredModelHint = null) {
  const { bytes, real, format } = source;
  if (!STRUCTURED_FORMATS.has(format)) {
    const r = await readDocument(real, { maxChars: MAX_INPUT_TEXT_CHARS, fullText: true, rawText: true });
    return { text: String(r.text || ""), truncated: r.truncated === true };
  }
  const bundle = structuredModelHint || await buildReviewBundle(bytes, format, { forEdit: false });
  if (format === "docx" || format === "odt") return { text: String(bundle.views?.final || ""), truncated: false };
  if (format === "pptx") return { text: bundle.model.slides.map((s) => `## Slide ${s.number}\n${s.paragraphs.map((p) => p.text).join("\n")}`).join("\n\n"), truncated: false };
  if (format === "pdf") {
    const pages = await extractPdfBodyText(bytes, { maxPages: 2000 });
    return { text: pages.map((p) => p.text).join("\n\n---\n\n"), truncated: false };
  }
  if (format === "xlsx") {
    return { text: bundle.model.sheets.map((sheet) => {
      const byRow = new Map();
      for (const c of sheet.cells) {
        if (!byRow.has(c.row)) byRow.set(c.row, []);
        byRow.get(c.row).push(c.value !== null && c.value !== undefined ? String(c.value) : (c.formulaWithEquals || ""));
      }
      return `## ${sheet.name}\n${[...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([, vals]) => vals.join(" | ")).join("\n")}`;
    }).join("\n\n"), truncated: false };
  }
  return { text: "", truncated: false };
}

function shrinkStringsInValue(value, maxStrLen, depth = 0) {
  if (depth > 12) return null;
  if (typeof value === "string") return value.length > maxStrLen ? sliceWellFormed(value, maxStrLen) : value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => shrinkStringsInValue(v, maxStrLen, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = shrinkStringsInValue(v, maxStrLen, depth + 1);
    return out;
  }
  return jsonSafe(value);
}

const HUNK_BULKY_KEYS = ["before", "after", "patch", "removed", "added", "fieldChanges"];

/** 只压 hunk 里的长内容数组/文本，不改 op/section/key/索引/计数等身份字段，确保分页游标按 hunk 序号对齐且不丢项。 */
function shrinkHunkBulkyFields(clean, maxStrLen, maxArrayLen) {
  const out = { ...clean, budgetDegraded: true };
  for (const k of HUNK_BULKY_KEYS) {
    if (!(k in out) || out[k] === undefined || out[k] === null) continue;
    const baseVal = Array.isArray(clean[k]) ? clean[k].slice(0, maxArrayLen) : clean[k];
    out[k] = shrinkStringsInValue(baseVal, maxStrLen, 0);
  }
  return out;
}

function maxHunkBulkyStringLen(clean) {
  let m = 0;
  const walk = (v, depth) => {
    if (depth > 8 || v === null || v === undefined) return;
    if (typeof v === "string") { if (v.length > m) m = v.length; return; }
    if (Array.isArray(v)) { for (const x of v.slice(0, 220)) walk(x, depth + 1); return; }
    if (typeof v === "object") { for (const k of Object.keys(v)) walk(v[k], depth + 1); }
  };
  for (const k of HUNK_BULKY_KEYS) walk(clean[k], 0);
  return m;
}

function minimalDiffHunk(clean) {
  const h = { op: clean.op || "change", section: clean.section || "body", budgetDegraded: true };
  for (const k of ["kind", "key"]) if (typeof clean[k] === "string") h[k] = clean[k];
  for (const k of ["baseIndex", "targetIndex", "oldStart", "newStart", "removedCount", "addedCount", "oldLines", "newLines"]) {
    if (Number.isInteger(clean[k])) h[k] = clean[k];
  }
  return h;
}

/** document_diff 主函数（返回 JSON-safe 对象；server 序列化为纯 JSON 文本块）。 */
export async function documentDiff(args = {}, context = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("document_diff 参数必须是对象");
  for (const k of Object.keys(args)) if (!ALLOWED_KEYS.has(k)) throw new Error(`document_diff 不接受参数 ${k}`);
  if (typeof args.basePath !== "string" || args.basePath.trim() === "" || typeof args.targetPath !== "string" || args.targetPath.trim() === "") {
    throw new Error("basePath 和 targetPath 都必填且非空");
  }
  const maxEditLength = clampInt(args.maxEditLength, 2000, 1, 100000, "maxEditLength");
  const maxHunks = clampInt(args.maxHunks, 100, 1, 1000, "maxHunks");
  const maxChars = clampInt(args.maxChars, 120 * 1024, 1024, 200 * 1024, "maxChars");
  const maxBytes = Math.min(MAX_MCP_TEXT_JSON_BYTES, maxChars);
  const requestedMode = args.mode === undefined ? "auto" : String(args.mode);
  if (!["auto", "structured", "text"].includes(requestedMode)) throw new Error("mode 只能是 auto / structured / text");

  const { rules, scope } = getBorrowedRules({ env: context.env || process.env, engineDir: context.engineDir, rules: context.rules || null, scope: context.scope || null });
  const workspaceHint = context.workspaceHint !== undefined ? context.workspaceHint : workspaceHintFromMeta(context.meta);
  const workspace = resolveWorkspace({ workspaceHint, cwd: context.cwd || process.cwd(), rules });

  const baseSource = judgeAndReadDocument(args.basePath, { workspace, rules, scope, where: "basePath", formats: [...STRUCTURED_FORMATS], allowPlain: true });
  const targetSource = judgeAndReadDocument(args.targetPath, { workspace, rules, scope, where: "targetPath", formats: [...STRUCTURED_FORMATS], allowPlain: true });

  const sameFormat = baseSource.format === targetSource.format;
  const modeUsed = requestedMode === "text" ? "text" : (sameFormat && STRUCTURED_FORMATS.has(baseSource.format) ? "structured" : "text");
  if (requestedMode === "structured" && modeUsed !== "structured") {
    throw new Error("mode=structured 要求 basePath 与 targetPath 都是同格式的 docx/xlsx/pptx/odt/pdf");
  }

  let bodyHunks = [];
  let commentHunks = [];
  const degradeReasons = [];
  let degraded = false;
  // structured 表示使用真实解析器比较语义模型，不表示整个包、版式与所有元数据都被精确比较。
  const exactStructure = false;
  const structureScope = modeUsed === "structured" ? "supported-semantic-model" : "plain-text";
  const budgetFlags = { unitsClipped: false, commentsClipped: false };

  if (modeUsed === "structured") {
    const baseModel = await extractStructuredModel(baseSource.bytes, baseSource.format, budgetFlags);
    const targetModel = await extractStructuredModel(targetSource.bytes, targetSource.format, budgetFlags);

    if (baseSource.format === "xlsx") {
      bodyHunks = cellDiffHunks(baseModel.bodyUnits, targetModel.bodyUnits);
    } else {
      const seq = sequenceHunks(baseModel.bodyUnits, targetModel.bodyUnits, maxEditLength, { section: "body", kind: "block", fields: ["text"] });
      bodyHunks = seq.hunks;
      for (const r of seq.degradeReasons) pushReason(degradeReasons, r);
      if (seq.degraded) degraded = true;
    }
    commentHunks = commentDiffHunks(baseModel.commentUnits, targetModel.commentUnits);
    for (const h of commentHunks) h.section = "comments";
    if (budgetFlags.unitsClipped || budgetFlags.commentsClipped) {
      degraded = true;
      pushReason(degradeReasons, "input-unit-budget");
    }
  } else {
    const baseExtract = await extractPlainTextForDiff(baseSource);
    const targetExtract = await extractPlainTextForDiff(targetSource);
    const baseText = sliceWellFormed(baseExtract.text, MAX_INPUT_TEXT_CHARS);
    const targetText = sliceWellFormed(targetExtract.text, MAX_INPUT_TEXT_CHARS);
    if (baseExtract.truncated || targetExtract.truncated || baseText.length >= MAX_INPUT_TEXT_CHARS || targetText.length >= MAX_INPUT_TEXT_CHARS) {
      degraded = true;
      pushReason(degradeReasons, "input-text-budget");
    }
    const txt = buildLineTextHunks(baseText, targetText, maxEditLength);
    bodyHunks = txt.hunks;
    commentHunks = [];
    for (const r of txt.degradeReasons) pushReason(degradeReasons, r);
    if (txt.degraded) degraded = true;
  }

  const bodySummary = countHunkOps(bodyHunks);
  const commentsSummary = countHunkOps(commentHunks);
  let formulaChanges = 0, cachedValueChanges = 0;
  for (const h of bodyHunks) {
    if (h.formulaChanged) formulaChanges++;
    if (h.cachedValueChanged) cachedValueChanges++;
  }

  // 扁平前缀序列：先 body 后 comments，游标统一换算成唯一规范位置，彻底消除跨 section 游标歧义。
  const flatItems = [
    ...bodyHunks.map((h) => ({ section: "body", hunk: h })),
    ...commentHunks.map((h) => ({ section: "comments", hunk: h })),
  ];
  // 游标同时绑定 mode 与 maxEditLength（二者决定 hunk 列表形态），翻页换参数必须拒绝而不是错位续读。
  const conditionKey = bindingHash({ mode: requestedMode, modeUsed, maxEditLength });

  let flatStart = 0;
  if (args.cursor !== undefined && args.cursor !== null && args.cursor !== "") {
    const c = decodeCursor(args.cursor);
    if ((c.v ?? c.version) !== DIFF_VERSION) throw new Error("diff cursor 版本不支持");
    if (c.b !== baseSource.sha256 || c.t !== targetSource.sha256) {
      throw new Error("diff cursor 对应的 base/target sourceSha256 与当前文件不一致，请重新比较");
    }
    if (c.k !== conditionKey) {
      throw new Error("diff cursor 绑定的 mode/maxEditLength 与当前请求不一致（cursor 条件参数已变化），请从第一页重新比较");
    }
    if (c.s === "body") {
      if (!Number.isInteger(c.h) || c.h < 0 || c.h > bodyHunks.length) throw new Error("diff cursor 超出 body hunks 范围");
      flatStart = c.h;
    } else if (c.s === "comments") {
      if (!Number.isInteger(c.h) || c.h < 0 || c.h > commentHunks.length) throw new Error("diff cursor 超出 comments hunks 范围");
      flatStart = bodyHunks.length + c.h;
    } else {
      throw new Error("diff cursor section 非法（只能是 body 或 comments）");
    }
  }

  const canonicalPos = (flatIndex) => {
    if (flatIndex < bodyHunks.length) return { section: "body", h: flatIndex };
    return { section: "comments", h: flatIndex - bodyHunks.length };
  };

  const encodeDiffCursor = (flatIndex) => {
    const p = canonicalPos(flatIndex);
    return encodeCursor({ v: DIFF_VERSION, b: baseSource.sha256, t: targetSource.sha256, k: conditionKey, s: p.section, h: p.h });
  };

  // 纯函数信封：不做原型近似预留，直接对最终要返回的对象量 JSON.stringify 后的 UTF-8 字节。
  const buildPageEnvelope = (entries, budgetFlag) => {
    const emittedCount = entries.length;
    const nextFlat = flatStart + emittedCount;
    const bodyOut = [];
    const commentsOut = [];
    for (const e of entries) {
      if (e.section === "body") bodyOut.push(e.hunk);
      else commentsOut.push(e.hunk);
    }
    const hasMore = nextFlat < flatItems.length;
    const reasons = [...degradeReasons];
    if (hasMore && emittedCount >= maxHunks && !reasons.includes("maxHunks")) reasons.push("maxHunks");
    if (budgetFlag && !reasons.includes("maxChars")) reasons.push("maxChars");
    const isDegraded = degraded || reasons.length > 0 || hasMore;
    return {
      version: DIFF_VERSION,
      ok: true,
      modeUsed,
      mode: modeUsed,
      exactStructure,
      structureScope,
      degraded: isDegraded,
      degradeReasons: reasons,
      base: { path: baseSource.real, sha256: baseSource.sha256, format: baseSource.format },
      target: { path: targetSource.real, sha256: targetSource.sha256, format: targetSource.format },
      sameFormat,
      formats: [baseSource.format, targetSource.format],
      summary: {
        hunks: bodySummary.hunks + commentsSummary.hunks,
        bodyHunks: bodySummary.hunks,
        commentHunks: commentsSummary.hunks,
        bodyChanged: bodySummary.changed,
        commentsChanged: commentsSummary.changed,
      },
      body: {
        hunks: bodyOut,
        totalHunks: bodySummary.hunks,
        summary: {
          ...bodySummary,
          ...(modeUsed === "structured" && baseSource.format === "xlsx" ? { formulaChanges, cachedValueChanges } : {}),
        },
      },
      comments: {
        hunks: commentsOut,
        totalHunks: commentsSummary.hunks,
        summary: commentsSummary,
        note: modeUsed === "text" ? "跨格式/纯文本模式仅比较正文文字 diff，未对批注做结构化对比（exactStructure=false）" : null,
      },
      maxEditLength,
      maxHunks,
      maxChars,
      maxBytes,
      hasMore,
      nextCursor: hasMore ? encodeDiffCursor(nextFlat) : null,
      truncated: hasMore || isDegraded,
    };
  };

  // 预算判定统一按保守的 budgetFlag=true（含 maxChars reason）精确计量；
  // 最终若 budgetStopped=false 则 reasons 是其子集，序列化字节只会更小，不会越界。
  // 紧凑信封只用于极小 maxChars（如 1024B）下完整信封连最小页都放不下的情况：
  // 不省略 hunk 条目本身，不省略 hasMore/nextCursor/SHA/计数，明确标 envelopeCompacted / pathOmitted。
  const buildCompactPageEnvelope = (entries, budgetFlag) => {
    const emittedCount = entries.length;
    const nextFlat = flatStart + emittedCount;
    const bodyOut = [];
    const commentsOut = [];
    for (const e of entries) {
      if (e.section === "body") bodyOut.push(e.hunk);
      else commentsOut.push(e.hunk);
    }
    const hasMore = nextFlat < flatItems.length;
    const reasons = [...degradeReasons];
    if (hasMore && emittedCount >= maxHunks && !reasons.includes("maxHunks")) reasons.push("maxHunks");
    if (budgetFlag && !reasons.includes("maxChars")) reasons.push("maxChars");
    const isDegraded = degraded || reasons.length > 0 || hasMore;
    return {
      version: DIFF_VERSION,
      ok: true,
      modeUsed,
      exactStructure,
      structureScope,
      degraded: isDegraded,
      degradeReasons: reasons,
      envelopeCompacted: true,
      pathOmitted: true,
      base: { sha256: baseSource.sha256, format: baseSource.format },
      target: { sha256: targetSource.sha256, format: targetSource.format },
      sameFormat,
      summary: {
        hunks: bodySummary.hunks + commentsSummary.hunks,
        bodyHunks: bodySummary.hunks,
        commentHunks: commentsSummary.hunks,
      },
      body: { hunks: bodyOut, totalHunks: bodySummary.hunks },
      comments: {
        hunks: commentsOut,
        totalHunks: commentsSummary.hunks,
        note: modeUsed === "text" ? "跨格式/文本模式未比较批注" : null,
      },
      maxBytes,
      hasMore,
      nextCursor: hasMore ? encodeDiffCursor(nextFlat) : null,
      truncated: hasMore || isDegraded,
    };
  };

  const fitsEntries = (entries) => utf8ByteLength(JSON.stringify(buildPageEnvelope(entries, true))) <= maxBytes;

  const fitSingleHunkWith = (entry, fitsEntriesFn) => {
    const clean = entry.hunk;
    const fitsH = (h) => fitsEntriesFn([{ section: entry.section, hunk: h }]);
    const hi0 = maxHunkBulkyStringLen(clean);
    for (const arrayCap of [200, 50, 16, 4, 1, 0]) {
      let lo = 0, hi = hi0, best = null;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const cand = shrinkHunkBulkyFields(clean, mid, arrayCap);
        if (fitsH(cand)) { best = cand; lo = mid + 1; }
        else hi = mid - 1;
      }
      if (best) return best;
    }
    const minimal = minimalDiffHunk(clean);
    if (fitsH(minimal)) return minimal;
    return { op: typeof clean.op === "string" ? clean.op : "change", section: entry.section, budgetDegraded: true };
  };

  const windowEntries = flatItems
    .slice(flatStart, Math.min(flatItems.length, flatStart + maxHunks))
    .map((e) => ({ section: e.section, hunk: jsonSafe(e.hunk) }));

  const selected = [];
  let budgetStopped = false;
  for (const entry of windowEntries) {
    if (fitsEntries([...selected, entry])) {
      selected.push(entry);
      continue;
    }
    if (selected.length === 0 && windowEntries.length > 0) {
      // 非空页至少产出 1 个 hunk（必要时压内容预览），游标仍按原 hunk 序号 +1，绝不跳项或死循环。
      selected.push({ section: entry.section, hunk: fitSingleHunkWith(entry, fitsEntries) });
    }
    budgetStopped = true;
    break;
  }

  let out = jsonSafe(buildPageEnvelope(selected, budgetStopped));
  if (utf8ByteLength(JSON.stringify(out)) > maxBytes) {
    // 极小预算（典型 maxChars=1024）下完整信封放不下最小页：改用紧凑信封重新做同一窗口的真实分页选择。
    const selC = [];
    let stopC = false;
    const fitsC = (entries) => utf8ByteLength(JSON.stringify(buildCompactPageEnvelope(entries, true))) <= maxBytes;
    for (const entry of windowEntries) {
      if (fitsC([...selC, entry])) {
        selC.push(entry);
        continue;
      }
      if (selC.length === 0 && windowEntries.length > 0) {
        selC.push({ section: entry.section, hunk: fitSingleHunkWith(entry, fitsC) });
      }
      stopC = true;
      break;
    }
    out = jsonSafe(buildCompactPageEnvelope(selC, stopC));
    if (utf8ByteLength(JSON.stringify(out)) > maxBytes) {
      while (selC.length > 1 && utf8ByteLength(JSON.stringify(out)) > maxBytes) {
        selC.pop();
        out = jsonSafe(buildCompactPageEnvelope(selC, true));
      }
      if (selC.length === 1 && utf8ByteLength(JSON.stringify(out)) > maxBytes) {
        const e0 = windowEntries[0];
        selC[0] = { section: e0.section, hunk: { op: typeof e0.hunk.op === "string" ? e0.hunk.op : "change", section: e0.section, budgetDegraded: true } };
        out = jsonSafe(buildCompactPageEnvelope(selC, true));
      }
    }
  }
  assertNoLoneSurrogatesInJsonValue(out);
  return out;
}
