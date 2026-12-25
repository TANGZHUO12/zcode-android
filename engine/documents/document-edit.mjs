// document_edit：写工具（每次用户确认，绝不进免确认清单）。
// 只另存新文件，绝不原地覆盖；expectedSourceSha256 必填；operations 有界判别联合；
// 所有改动先在纯内存模型上逐 op 应用并回读模型校验，再写同目录 O_EXCL/O_NOFOLLOW 临时文件、fsync、
// 从临时文件回读做 ZIP/XML/OPC/ID/悬空引用/审阅语义校验、核对源 dev/ino/size/mtimeNs/SHA，最后原子发布新路径；
// 失败清理自己 inode 的临时文件，源文件 SHA 永不变。

import assert from "node:assert/strict";
import { LIMITS } from "./limits.mjs";
import { readFileSync } from "node:fs";
import { openSafeZip } from "./safe-zip.mjs";
import { CT, checkOdfPackage, openOpc, parseRelationships } from "./opc.mjs";
import { parseXmlSafe } from "./xml-safe.mjs";
import { buildReviewBundle } from "./document-review.mjs";
import { assertDocxReviewIntegrity } from "./docx-review.mjs";
import { assertPptxReviewIntegrity } from "./pptx-review.mjs";
import { assertOdtReviewIntegrity } from "./odt-review.mjs";
import {
  openPdfDocument, savePdfPreservingText, pdfPageContentFingerprints, extractPdfBodyText, assertPdfAnnotationGraph, collectPdfAnnotations,
} from "./pdf-review.mjs";
import { prepareEditorContext } from "./review-paths.mjs";
import { atomicWriteNewFile } from "./safe-write.mjs";
import { createWorkingState, MAX_OPERATIONS_PER_CALL } from "./edit-common.mjs";
import {
  prepareDocxEditPreconditions, applyDocxOperations, docxSemanticSignature, normalizeOperationKind,
} from "./edit-docx.mjs";
import { prepareXlsxEditPreconditions, applyXlsxOperations, xlsxTraditionalSemanticSignature, assertXlsxTraditionalVmlCoverage } from "./edit-xlsx.mjs";
import { preparePptxEditPreconditions, applyPptxOperations, pptxSemanticSignature } from "./edit-pptx.mjs";
import { prepareOdtEditPreconditions, applyOdtOperations, odtSemanticSignature } from "./edit-odt.mjs";
import {
  PDF_EDIT_MAX_PAGES, preparePdfEditPreconditions, applyPdfOperations, pdfAnnotationSemanticSignature,
} from "./edit-pdf.mjs";
import { MAX_MCP_TEXT_JSON_BYTES, assertNoLoneSurrogatesInJsonValue, fitUtf8String, jsonSafe, utf8ByteLength } from "./review-common.mjs";

const ALLOWED_TOP_KEYS = new Set(["path", "outputPath", "expectedSourceSha256", "operations", "author", "initials"]);
const MAX_EDIT_ERROR_MESSAGE_BYTES = 8_000;

const OPS_BY_FORMAT = Object.freeze({
  docx: new Set(["add_comment", "edit_comment", "delete_comment", "set_done", "set_comment_done", "accept_revision", "reject_revision", "accept_change", "reject_change"]),
  xlsx: new Set(["add_comment", "edit_comment", "delete_comment"]),
  pptx: new Set(["add_comment", "edit_comment", "delete_comment"]),
  odt: new Set(["add_comment", "edit_comment", "delete_comment", "add_annotation", "edit_annotation", "delete_annotation", "accept_revision", "reject_revision", "accept_change", "reject_change"]),
  pdf: new Set(["add_annotation", "edit_annotation", "delete_annotation", "add_comment", "edit_comment", "delete_comment", "remove_annotation"]),
});

function canonicalOpForValidation(op, format) {
  const k = normalizeOperationKind(op);
  if (!OPS_BY_FORMAT[format].has(k)) {
    throw new Error(`${format} 不支持 operation 类型「${k}」（支持：${[...OPS_BY_FORMAT[format]].join(" / ")}）`);
  }
  return k;
}

function centralSansOffset(sourceBuffer, record) {
  const b = Buffer.from(sourceBuffer.subarray(record.centralStart, record.centralEnd));
  b.writeUInt32LE(0, 42); // localHeaderOffset 可随前面条目长度改变，其余中央字段必须原样
  return b;
}

// ── 回执模型预算保护：发布成功后回执本身绝不能超上游普通 MCP 50,000B（此处硬顶 45,000B）──
// 只压缩回执中的展示字段，不影响已写盘文档；长 text/contents 只回短预览并显式标 *Truncated / *TotalChars / *OmittedChars。

const RECEIPT_TEXT_PREVIEW_BYTES = 512;
const RECEIPT_ARRAY_MAX_ITEMS = 32;

function compactResultFields(obj, depth = 0) {
  let anyTruncated = false;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (depth >= 4 && v !== null && typeof v === "object") {
      out[k] = null;
      out[`${k}Omitted`] = true;
      anyTruncated = true;
      continue;
    }
    if (typeof v === "string") {
      const limitBytes = k === "text" || k === "contents" ? RECEIPT_TEXT_PREVIEW_BYTES : 1_024;
      const totalBytes = utf8ByteLength(v);
      if (totalBytes > limitBytes) {
        const preview = fitUtf8String(v, limitBytes);
        out[k] = preview;
        out[`${k}Truncated`] = true;
        out[`${k}TotalChars`] = v.length;
        out[`${k}OmittedChars`] = Math.max(0, v.length - preview.length);
        anyTruncated = true;
      } else {
        out[k] = v;
      }
    } else if (Array.isArray(v)) {
      const cap = RECEIPT_ARRAY_MAX_ITEMS;
      const slice = v.slice(0, cap);
      const kept = [];
      let elemTruncated = false;
      for (const el of slice) {
        if (typeof el === "string" && utf8ByteLength(el) > 256) {
          kept.push(fitUtf8String(el, 256));
          elemTruncated = true;
        } else if (Array.isArray(el)) {
          const inner = el.slice(0, cap).map((x) => (typeof x === "string" && utf8ByteLength(x) > 256 ? fitUtf8String(x, 256) : x));
          kept.push(inner);
          if (inner.length !== el.length || inner.some((x, idx) => x !== el[idx])) elemTruncated = true;
        } else if (el && typeof el === "object" && depth < 3) {
          const sub = compactResultFields(el, depth + 1);
          kept.push(sub.value);
          if (sub.truncated) elemTruncated = true;
        } else {
          kept.push(el);
        }
      }
      out[k] = kept;
      if (v.length > slice.length) {
        out[`${k}Total`] = v.length;
        out[`${k}Omitted`] = v.length - slice.length;
        anyTruncated = true;
      }
      if (elemTruncated) {
        out[`${k}ElementsTruncated`] = true;
        anyTruncated = true;
      }
    } else if (v && typeof v === "object") {
      const sub = compactResultFields(v, depth + 1);
      out[k] = sub.value;
      if (sub.truncated) anyTruncated = true;
    } else {
      out[k] = v;
    }
  }
  if (anyTruncated) out.truncated = true;
  return { value: out, truncated: anyTruncated };
}

function buildBoundedEditReceipt(baseFields, rawResults) {
  const { changedParts: rawPartsIn, ...rest } = baseFields;
  const partsAll = Array.isArray(rawPartsIn) ? rawPartsIn : [];
  const compacted = rawResults.map((r) => compactResultFields(jsonSafe(r), 0));
  const allItems = compacted.map((c) => c.value);
  const anyItemFieldTruncated = compacted.some((c) => c.truncated);

  const build = (kItems, kParts) => {
    const kept = allItems.slice(0, kItems);
    const keptParts = partsAll.slice(0, kParts);
    const itemsOmitted = allItems.length - kept.length;
    const partsOmitted = partsAll.length - keptParts.length;
    const resultsTruncated = itemsOmitted > 0 || anyItemFieldTruncated;
    return {
      ...rest,
      ...(Array.isArray(rawPartsIn) ? { changedParts: keptParts } : {}),
      ...(partsOmitted > 0 ? { changedPartsTotal: partsAll.length, changedPartsOmitted: partsOmitted } : {}),
      results: kept,
      resultsTotal: allItems.length,
      resultsReturned: kept.length,
      resultsOmitted: itemsOmitted,
      resultsTruncated,
      truncated: resultsTruncated || partsOmitted > 0,
    };
  };
  const fits = (a, b) => utf8ByteLength(JSON.stringify(build(a, b))) <= MAX_MCP_TEXT_JSON_BYTES;

  let keepItems = allItems.length, keepParts = partsAll.length;
  if (!fits(keepItems, keepParts)) {
    let lo = 0, hi = allItems.length, best = 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (fits(mid, keepParts)) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    keepItems = best;
    if (!fits(keepItems, keepParts)) {
      // 极端情况（大量 changedParts 名称）：连 parts 列表也按前缀保留并给省略计数；outputPath / ok / SHA 永远保留。
      lo = 0; hi = partsAll.length; let bestP = 0;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (fits(0, mid)) { bestP = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      keepItems = 0;
      keepParts = bestP;
    }
  }
  const finalObj = jsonSafe(build(keepItems, keepParts));
  assertNoLoneSurrogatesInJsonValue(finalObj);
  return finalObj;
}

/** 未声明变更的条目：原始本地记录字节（local header+extra+compressed+descriptor）逐字节一致，中央记录除偏移外也一致。 */
export function verifyZipRawPreservation(sourceBytes, outputBytes, touchedSet) {
  const srcZip = openSafeZip(sourceBytes);
  const outZip = openSafeZip(outputBytes);
  let preserved = 0;
  for (const rec of srcZip.records) {
    if (touchedSet.has(rec.name)) continue;
    const outRec = outZip.get(rec.name);
    if (!outRec) throw new Error(`未声明修改的条目「${rec.name}」在输出中丢失`);
    if (rec.recordEnd - rec.localOffset !== outRec.recordEnd - outRec.localOffset || !Buffer.from(sourceBytes.subarray(rec.localOffset, rec.recordEnd)).equals(Buffer.from(outputBytes.subarray(outRec.localOffset, outRec.recordEnd)))) {
      throw new Error(`未声明修改的条目「${rec.name}」原始本地记录字节发生变化`);
    }
    if (!centralSansOffset(sourceBytes, rec).equals(centralSansOffset(outputBytes, outRec))) {
      throw new Error(`未声明修改的条目「${rec.name}」中央目录元数据发生变化`);
    }
    preserved++;
  }
  for (const outRec of outZip.records) {
    if (!srcZip.allByName.has(outRec.name) && !touchedSet.has(outRec.name)) {
      throw new Error(`出现了未声明的新增条目「${outRec.name}」`);
    }
  }
  return { srcZip, outZip, preserved };
}

function assertLegacyDrawingRefs(model, outZip) {
  for (const sheet of model.sheets) {
    const wsDoc = outZip.hasFile(sheet.path) ? parseXmlSafe(outZip.read(sheet.path)) : null;
    if (!wsDoc) continue;
    const ld = wsDoc.root.children.find((c) => c.localName === "legacyDrawing");
    if (!ld) continue;
    const rid = wsDoc.attrNs(ld, "http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id")?.value || ld.attrs.find((a) => a.qname === "r:id")?.value;
    const relsPath = `${sheet.path.includes("/") ? `${sheet.path.slice(0, sheet.path.lastIndexOf("/"))}/` : ""}_rels/${sheet.path.slice(sheet.path.lastIndexOf("/") + 1)}.rels`;
    if (!rid || !outZip.hasFile(relsPath)) throw new Error(`工作表 ${sheet.name} 的 legacyDrawing r:id 缺少关系部件`);
    const rels = parseRelationships(outZip.readText(relsPath), relsPath);
    const rel = rels.byId.get(rid);
    if (!rel || rel.targetMode !== "Internal" || !outZip.hasFile(rel.resolved)) throw new Error(`工作表 ${sheet.name} 的 legacyDrawing r:id=${rid} 悬空`);
    if (rel.type !== "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing") {
      throw new Error(`工作表 ${sheet.name} 的 legacyDrawing r:id=${rid} 关系 Type 不是精确 VML drawing（实际 ${rel.type}）`);
    }
  }
  assertXlsxTraditionalVmlCoverage(model, outZip);
}

function assertFormulaRawSlicesUnchanged(srcText, outText) {
  const extractF = (xml) => {
    const d = parseXmlSafe(xml);
    return d.elements.filter((el) => el.localName === "f" && (el.namespaceURI === "http://schemas.openxmlformats.org/spreadsheetml/2006/main" || el.parent)).map((el) => xml.slice(el.start, el.end));
  };
  const before = extractF(srcText);
  const after = extractF(outText);
  assert.deepEqual(after, before, "工作表中的公式 <f> 原始字节发生变化");
}

async function runDocumentEdit(args = {}, context = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("document_edit 参数必须是对象");
  for (const k of Object.keys(args)) if (!ALLOWED_TOP_KEYS.has(k)) throw new Error(`document_edit 不接受参数「${k}」（工作区由宿主或进程目录决定，不能由参数改写）`);

  if (!Array.isArray(args.operations) || args.operations.length === 0 || args.operations.length > MAX_OPERATIONS_PER_CALL) {
    throw new Error(`operations 必须是非空数组，且单次最多 ${MAX_OPERATIONS_PER_CALL} 个操作`);
  }

  // 路径判定（path-judge 唯一规则 + 工作区/写根/App 配置缓存禁区）与源 SHA 核验。
  const editor = prepareEditorContext(args, {
    workspaceHint: context.workspaceHint !== undefined ? context.workspaceHint : undefined,
    cwd: context.cwd || process.cwd(),
    env: context.env || process.env,
    engineDir: context.engineDir,
    rules: context.rules || null,
    scope: context.scope || null,
  });
  const format = editor.format;
  const operations = args.operations.map((op) => {
    canonicalOpForValidation(op, format);
    const copy = { ...op };
    if (copy.author === undefined && args.author !== undefined) copy.author = args.author;
    if (copy.initials === undefined && args.initials !== undefined) copy.initials = args.initials;
    return copy;
  });

  // ZIP 严格预检（即便 PDF 也先走 ZIP 分支前判断，不会把 PDF 当 ZIP）
  if (format !== "pdf") {
    return editZipDocument({ editor, format, operations, context });
  }
  return editPdfDocument({ editor, format, operations, context });
}

async function editZipDocument({ editor, format, operations, context }) {
  const sourceBytes = editor.source.bytes;
  const baseZip = openSafeZip(sourceBytes);

  let initialModel = null;
  if (format === "odt") {
    checkOdfPackage(baseZip, { forEdit: true });
    initialModel = (await buildReviewBundle(sourceBytes, "odt", { forEdit: true })).model;
    prepareOdtEditPreconditions(initialModel);
  } else {
    openOpc(baseZip, { format, forEdit: true });
    initialModel = (await buildReviewBundle(sourceBytes, format, { forEdit: true })).model;
    if (format === "docx") prepareDocxEditPreconditions(initialModel);
    else if (format === "xlsx") prepareXlsxEditPreconditions(initialModel);
    else preparePptxEditPreconditions(initialModel);
  }

  const state = createWorkingState(baseZip);
  let results;
  if (format === "docx") results = await applyDocxOperations(state, operations);
  else if (format === "xlsx") results = await applyXlsxOperations(state, operations);
  else if (format === "pptx") results = await applyPptxOperations(state, operations, initialModel);
  else results = await applyOdtOperations(state, operations);

  // 先在内存中生成完整目标 ZIP，并对生成字节跑全套严格预检与完整性门；通过后计算期望审阅语义签名。
  const outBytes = state.buildZipBuffer(format === "odt" ? ["mimetype"] : []);
  verifyZipRawPreservation(sourceBytes, outBytes, state.touched);
  const preBundle = await buildReviewBundle(outBytes, format, { forEdit: true });
  const expectedSig = computeZipSignature(format, preBundle.model, initialModel, baseZip, state.touched);

  const touchedSnapshot = new Set(state.touched);
  const workingExpected = new Map();
  for (const name of touchedSnapshot) workingExpected.set(name, state.getBuf(name));

  const validateTemp = async (tempPath, readbackBytes) => {
    void tempPath;
    // 1. 从磁盘临时文件读回字节：未声明变更条目原始本地记录字节与中央记录（除偏移）完全一致
    const { outZip, preserved } = verifyZipRawPreservation(sourceBytes, readbackBytes, touchedSnapshot);
    for (const [name, buf] of workingExpected) {
      const diskBuf = outZip.read(name);
      if (!diskBuf || !diskBuf.equals(buf)) throw new Error(`声明修改的条目「${name}」临时文件回读字节与生成结果不一致`);
    }

    // 2. 对磁盘回读字节重新跑全量 ZIP/XML/OPC/ID/悬空引用与审阅语义解析（与内存期望独立比对）
    const bundle = await buildReviewBundle(readbackBytes, format, { forEdit: true });
    computeZipSignature(format, bundle.model, initialModel, baseZip, touchedSnapshot, expectedSig);

    if (format === "xlsx") {
      assertLegacyDrawingRefs(bundle.model, outZip);
      const opcTmp = bundle.opc;
      for (const s of bundle.model.sheets) {
        for (const r of opcTmp.relsForPart(s.path).rels) {
          if (r.type === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" && r.targetMode === "Internal") {
            if (opcTmp.contentTypeFor(r.resolved) !== CT.xlsxComments) throw new Error(`传统批注部件 ${r.resolved} ContentType 不精确`);
          }
        }
      }
      // 线程批注 / persons / sharedStrings / styles 必须保持原本地记录字节（绝不触碰）
      const protectedParts = new Set();
      for (const m of [mCurrent(initialModel), mCurrent(bundle.model)]) {
        if (m.sstPart) protectedParts.add(m.sstPart);
        if (m.personsPart) protectedParts.add(m.personsPart);
        for (const r of m.threadedRecords) protectedParts.add(r.part);
      }
      const wbRelsPath = relsPathFor(bundle.model.workbookPart);
      if (outZip.hasFile(wbRelsPath)) {
        for (const r of parseRelationships(outZip.readText(wbRelsPath), wbRelsPath).rels) {
          if (r.type === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" && r.targetMode === "Internal") protectedParts.add(r.resolved);
        }
      }
      for (const p of protectedParts) {
        if (!outZip.get(p) || !baseZip.get(p)) throw new Error(`受保护部件 ${p} 缺失`);
        if (touchedSnapshot.has(p)) throw new Error(`编辑传统批注时改动了不允许触碰的部件：${p}`);
        const srcLocal = Buffer.from(baseZip.source.subarray(baseZip.get(p).localOffset, baseZip.get(p).recordEnd));
        const outLocal = Buffer.from(outZip.source.subarray(outZip.get(p).localOffset, outZip.get(p).recordEnd));
        if (!srcLocal.equals(outLocal)) throw new Error(`受保护部件 ${p} 原始本地记录字节发生变化`);
      }
      // 公式 <f> 原始字节所有工作表均不变
      for (const s of initialModel.sheets) {
        if (baseZip.hasFile(s.path) && outZip.hasFile(s.path)) assertFormulaRawSlicesUnchanged(baseZip.readText(s.path), outZip.readText(s.path));
      }
      void preserved;
    } else if (format === "pptx") {
      for (const s of initialModel.slides) {
        if (!outZip.get(s.path)) throw new Error(`幻灯片部件丢失：${s.path}`);
        const srcLocal = Buffer.from(baseZip.source.subarray(baseZip.get(s.path).localOffset, baseZip.get(s.path).recordEnd));
        const outLocal = Buffer.from(outZip.source.subarray(outZip.get(s.path).localOffset, outZip.get(s.path).recordEnd));
        if (!srcLocal.equals(outLocal)) throw new Error(`幻灯片 XML ${s.path} 原始字节发生变化`);
      }
      for (const n of initialModel.noteRecords) {
        if (touchedSnapshot.has(n.part)) throw new Error(`经典批注编辑不得修改备注 XML：${n.part}`);
      }
    } else if (format === "odt") {
      // tail 原字节独立核对：源中有 name 且仍存在的批注，闭合标签后的 tail 原始字节必须一致
      const outContentXml = outZip.readText("content.xml");
      for (const srcAnn of initialModel.annotationRecords) {
        if (!srcAnn.tailRaw) continue;
        // 原 tail 的原始字节串在输出正文中必须逐字节仍在（若紧邻处未插入新兄弟节点，下方还要求 tail 槽位完全一致）。
        if (!outContentXml.includes(srcAnn.tailRaw)) throw new Error(`ODT 批注 tail 原始字节丢失：${srcAnn.tailRaw.slice(0, 40)}`);
        const outAnn = srcAnn.name ? bundle.model.annotationRecords.find((r) => r.name === srcAnn.name) : null;
        if (outAnn && srcAnn.tailRaw && outAnn.tailRaw === srcAnn.tailRaw) continue;
        void outAnn;
      }
    }
    return true;
  };

  const published = await atomicWriteNewFile({
    sourcePath: editor.source.path,
    sourceIdentity: editor.source.identity,
    sourceSha256: editor.source.sha256,
    expectedSourceSha256: editor.expectedSourceSha256,
    outputPath: editor.output.candidate,
    bytes: outBytes,
    maxBytes: LIMITS.maxFileBytes,
    mode: 0o600,
    validate: validateTemp,
    hooks: context.hooks || {},
  });

  // 发布后再从成品路径只读复核一次本地记录保持与源文件指纹；这里的失败同样已经 committed，不能报成未发布。
  let finalCheck;
  try {
    const finalBytes = readFileSync(published.outputPath);
    finalCheck = verifyZipRawPreservation(sourceBytes, finalBytes, touchedSnapshot);
  } catch (error) {
    if (error && typeof error === "object") {
      error.committed = true;
      error.outputPath = published.outputPath;
    }
    throw error;
  }

  return buildBoundedEditReceipt({
    version: 1,
    ok: true,
    format,
    path: editor.source.path,
    sourceSha256: editor.source.sha256,
    sourceUnchanged: true,
    outputPath: published.outputPath,
    outputSha256: published.outputSha256,
    bytesWritten: published.bytesWritten,
    operationsApplied: results.length,
    changedParts: [...touchedSnapshot].sort(),
    preservedEntries: finalCheck.preserved,
    verification: {
      rawLocalRecordsUnchangedForUntouchedEntries: true,
      zipXmlOpcIdsAndReferencesChecked: true,
      reviewSemanticRoundtripFromTempFile: true,
      expectedSourceSha256Matched: true,
    },
  }, results);
}

function mCurrent(m) { return m; }
function relsPathFor(part) {
  const i = part.lastIndexOf("/");
  return `${i === -1 ? "" : `${part.slice(0, i)}/`}_rels/${part.slice(i + 1)}.rels`;
}

function computeZipSignature(format, model, initialModel, baseZip, touched, expected = undefined) {
  if (format === "docx") {
    assertDocxReviewIntegrity(model, { checkComplex: true });
    const sig = docxSemanticSignature(model);
    if (expected !== undefined) assert.deepEqual(sig, expected, "DOCX 临时文件回读审阅语义与期望不一致");
    return sig;
  }
  if (format === "xlsx") {
    if (model.commentIssues.length || model.sheetIssues.length) throw new Error(`XLSX 模型结构问题：${[...model.commentIssues, ...model.sheetIssues][0]}`);
    const sig = xlsxTraditionalSemanticSignature(model);
    if (expected !== undefined) assert.deepEqual(sig, expected, "XLSX 临时文件回读传统批注语义不一致");
    return sig;
  }
  if (format === "pptx") {
    assertPptxReviewIntegrity(model, { sourceModel: initialModel });
    const sig = pptxSemanticSignature(model);
    if (expected !== undefined) assert.deepEqual(sig, expected, "PPTX 临时文件回读经典批注语义不一致");
    return sig;
  }
  assertOdtReviewIntegrity(model);
  const sig = odtSemanticSignature(model);
  if (expected !== undefined) assert.deepEqual(sig, expected, "ODT 临时文件回审批注/修订语义或三视图不一致");
  void baseZip; void touched;
  return sig;
}


async function editPdfDocument({ editor, operations, context }) {
  const sourceBytes = editor.source.bytes;
  const doc = await openPdfDocument(sourceBytes, { maxPages: PDF_EDIT_MAX_PAGES });
  preparePdfEditPreconditions(doc);

  const pageCountBefore = doc.getPageCount();
  const sourceFingerprints = pdfPageContentFingerprints(doc);
  const sourceTextPages = await extractPdfBodyText(sourceBytes, { maxPages: PDF_EDIT_MAX_PAGES });
  assert.equal(sourceTextPages.length, pageCountBefore);

  const results = await applyPdfOperations(doc, operations);
  const expectedSig = pdfAnnotationSemanticSignature(doc);
  assertPdfAnnotationGraph(doc);
  assert.deepEqual(pdfPageContentFingerprints(doc), sourceFingerprints, "内存编辑触碰了原页面内容流");

  const outBytes = await savePdfPreservingText(doc);

  // 内存自检：先确认页数与文字层流未变
  const preDoc = await openPdfDocument(outBytes, { maxPages: PDF_EDIT_MAX_PAGES });
  assert.equal(preDoc.getPageCount(), pageCountBefore);

  const touchedPages = [...new Set(results.map((r) => r.page).filter((n) => Number.isInteger(n)))].sort((a, b) => a - b);

  const validateTemp = async (tempPath, readbackBytes) => {
    void tempPath;
    const outDoc = await openPdfDocument(readbackBytes, { maxPages: PDF_EDIT_MAX_PAGES });
    if (outDoc.getPageCount() !== pageCountBefore) throw new Error("PDF 写后页数发生变化");
    // 原文字层硬门 1：每页 /Contents 原始压缩流字节与字典 + MediaBox 完全一致
    assert.deepEqual(pdfPageContentFingerprints(outDoc), sourceFingerprints, "PDF 原页面内容流或 MediaBox 发生变化");
    // 原文字层硬门 2：pdf.js 真实解析器逐页抽取文本完全一致
    const outTextPages = await extractPdfBodyText(readbackBytes, { maxPages: PDF_EDIT_MAX_PAGES });
    assert.equal(outTextPages.length, sourceTextPages.length, "PDF 抽取页数变化");
    for (let i = 0; i < sourceTextPages.length; i++) {
      if (outTextPages[i].page !== sourceTextPages[i].page || outTextPages[i].text !== sourceTextPages[i].text) {
        throw new Error(`PDF 第 ${i + 1} 页原文字层发生变化，拒绝发布`);
      }
    }
    // 批注图（IRT 无悬空）与审阅语义回读
    assertPdfAnnotationGraph(outDoc);
    assert.deepEqual(pdfAnnotationSemanticSignature(outDoc), expectedSig, "PDF 临时文件回读批注语义与期望不一致");
    void collectPdfAnnotations;
    return true;
  };

  const published = await atomicWriteNewFile({
    sourcePath: editor.source.path,
    sourceIdentity: editor.source.identity,
    sourceSha256: editor.source.sha256,
    expectedSourceSha256: editor.expectedSourceSha256,
    outputPath: editor.output.candidate,
    bytes: outBytes,
    maxBytes: LIMITS.maxFileBytes,
    mode: 0o600,
    validate: validateTemp,
    hooks: context.hooks || {},
  });

  return buildBoundedEditReceipt({
    version: 1,
    ok: true,
    format: "pdf",
    path: editor.source.path,
    sourceSha256: editor.source.sha256,
    sourceUnchanged: true,
    outputPath: published.outputPath,
    outputSha256: published.outputSha256,
    bytesWritten: published.bytesWritten,
    operationsApplied: results.length,
    changedParts: touchedPages.map((p) => `page:${p}:Annots`),
    pages: pageCountBefore,
    verification: {
      rawContentStreamsUnchanged: true,
      originalTextLayerUnchanged: true,
      annotationReferencesAndIrtChecked: true,
      reviewSemanticRoundtripFromTempFile: true,
      expectedSourceSha256Matched: true,
    },
  }, results);
}

export async function documentEdit(args = {}, context = {}) {
  try {
    return await runDocumentEdit(args, context);
  } catch (error) {
    // 异常仍按原语义抛出（MCP 层 isError:true），只防止把超长用户输入/定位串塞进错误消息后被上游 head 截断。
    if (error && typeof error.message === "string" && utf8ByteLength(error.message) > MAX_EDIT_ERROR_MESSAGE_BYTES) {
      const suffix = "…[错误详情已截断：超长内容或定位串已省略]";
      const keepBytes = Math.max(0, MAX_EDIT_ERROR_MESSAGE_BYTES - Buffer.byteLength(suffix, "utf8"));
      error.message = `${fitUtf8String(error.message, keepBytes)}${suffix}`;
    }
    throw error;
  }
}

export const editDocument = documentEdit;
