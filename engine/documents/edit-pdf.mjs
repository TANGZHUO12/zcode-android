// PDF 批注编辑（内存操作 pdf-lib 低层 Annots；只写新文件，原页面 Contents 与原文字层不变）。
// 支持 Text / Highlight / StrikeOut / Underline / Squiggly / FreeText；FreeText 仅纯 ASCII 外观。

import {
  SUPPORTED_PDF_SUBTYPES, buildPdfAnnotation, updatePdfAnnotationFromSpec, collectPdfAnnotations,
  getPageAnnotsArray, ensureAnnotationIndirect, inspectPdfSecurity, assertPdfAnnotationGraph, loadPdfLib,
} from "./pdf-review.mjs";
import { normalizeOperationKind } from "./edit-docx.mjs";

export const PDF_EDIT_MAX_PAGES = 500;

export function preparePdfEditPreconditions(doc) {
  if (doc.getPageCount() > PDF_EDIT_MAX_PAGES) throw new Error(`PDF 编辑预算最多 ${PDF_EDIT_MAX_PAGES} 页（当前 ${doc.getPageCount()} 页）`);
  const security = inspectPdfSecurity(doc);
  if (security.signed) throw new Error(`PDF 含数字签名（${security.signatureReasons[0]}），签名文档拒绝编辑`);
  assertPdfAnnotationGraph(doc); // 源若有悬空 IRT 也直接拒改
}

function asPlainObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * 从多个定位来源（例如 [op.locator, op] 或 [inReplyTo, inReplyTo.locator]）构造精确 AND 谓词。
 * 每个来源里非空的 nm / ref / id(annotationId,commentId,id) / page / annotIndex 都是独立约束，取交集：
 * - locator 自带重复 nm 时，可用同 locator 的 ref、annotationId、page+annotIndex（或调用方补的顶层 ref）消歧；
 * - 字段之间互相矛盾时交集为空而拒绝，绝不静默挑一个字段覆盖其它字段；
 * - id 字段只精确匹配 item.id（review 的 annotationId/locator.annotationId），不 OR 展开成 nm/ref 防扩大命中集。
 */
function buildPdfMatchPredicates(sources, label) {
  const preds = [];
  for (const src of sources) {
    if (!asPlainObj(src)) continue;

    if (src.nm !== undefined && src.nm !== null) {
      const nmVal = String(src.nm);
      preds.push((it) => it.nm !== null && it.nm !== undefined && String(it.nm) === nmVal);
    }
    if (src.ref !== undefined && src.ref !== null) {
      const refVal = String(src.ref);
      preds.push((it) => it.locator && it.locator.ref !== undefined && it.locator.ref !== null && String(it.locator.ref) === refVal);
    }
    for (const key of ["annotationId", "commentId", "id"]) {
      if (src[key] !== undefined && src[key] !== null) {
        const idVal = String(src[key]);
        preds.push((it) => String(it.id) === idVal);
      }
    }
    if (src.page !== undefined && src.page !== null) {
      const p = Number(src.page);
      if (!Number.isInteger(p)) throw new Error(`${label} 的 page 必须是整数（收到 ${src.page}）`);
      preds.push((it) => it.locator && Number(it.locator.page) === p);
    }
    if (src.annotIndex !== undefined && src.annotIndex !== null) {
      const a = Number(src.annotIndex);
      if (!Number.isInteger(a)) throw new Error(`${label} 的 annotIndex 必须是整数（收到 ${src.annotIndex}）`);
      preds.push((it) => it.locator && Number(it.locator.annotIndex) === a);
    }
  }
  return preds;
}

function matchPdfIndices(items, preds) {
  const indices = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (preds.every((fn) => fn(it))) indices.push(i);
  }
  return indices;
}

function findPdfTargetIndex(collected, op, label) {
  if (op.locator !== undefined && op.locator !== null && !asPlainObj(op.locator)) {
    throw new Error(`${label} 的 locator 必须是对象`);
  }
  const loc = asPlainObj(op.locator) ? op.locator : {};
  const preds = buildPdfMatchPredicates([loc, op], label);
  if (preds.length === 0) {
    throw new Error(`${label} 必须显式指定 nm / ref / annotationId 或 locator（含 ref/annotationId/page+annotIndex）`);
  }

  const indices = matchPdfIndices(collected.items, preds);
  if (indices.length === 0) {
    throw new Error(`${label} 找不到同时满足全部给定定位条件（nm/ref/id/page/annotIndex 取交集）的 PDF 批注：条件冲突、目标已删除或引用错误`);
  }
  if (indices.length > 1) {
    throw new Error(`${label} 匹配到 ${indices.length} 个批注（条件不唯一，存在重复 NM 时不可只给 nm）：请补唯一 ref、annotationId 或 page+annotIndex 消歧；已拒绝按第一条处理`);
  }
  return indices[0];
}

function resolveIrtTarget(doc, collected, inReplyTo) {
  if (inReplyTo === undefined || inReplyTo === null || inReplyTo === "") return null;

  let indices = [];
  if (typeof inReplyTo === "string" || typeof inReplyTo === "number") {
    const s = String(inReplyTo);
    // 标量允许按 nm / ref / item.id 任一匹配，但最终必须唯一：重复 NM 绝不 .find 第一条。
    indices = matchPdfIndices(collected.items, [(it) =>
      (it.nm !== null && it.nm !== undefined && String(it.nm) === s) ||
      (it.locator && it.locator.ref !== undefined && it.locator.ref !== null && String(it.locator.ref) === s) ||
      String(it.id) === s
    ]);
    if (indices.length === 0) throw new Error(`inReplyTo 找不到已有 PDF 批注：${s.slice(0, 64)}`);
    if (indices.length > 1) {
      throw new Error(`inReplyTo 定位值（${s.slice(0, 64)}）匹配到 ${indices.length} 个批注（存在重复 NM 或引用歧义），拒绝静默选第一条；请改用唯一 ref 或精确 locator 消歧`);
    }
  } else if (asPlainObj(inReplyTo)) {
    const sources = [inReplyTo];
    if (inReplyTo.locator !== undefined && inReplyTo.locator !== null) {
      if (!asPlainObj(inReplyTo.locator)) throw new Error("inReplyTo.locator 必须是对象");
      sources.push(inReplyTo.locator);
    }
    const preds = buildPdfMatchPredicates(sources, "inReplyTo");
    if (preds.length === 0) {
      throw new Error("inReplyTo 的对象/locator 缺少定位字段（需要 nm、ref、annotationId、id 或 page+annotIndex）");
    }
    indices = matchPdfIndices(collected.items, preds);
    if (indices.length === 0) {
      throw new Error("inReplyTo 找不到满足全部给定条件（含嵌套 locator 交集）的已有 PDF 批注：定位条件冲突或目标不存在");
    }
    if (indices.length > 1) {
      throw new Error(`inReplyTo 匹配到 ${indices.length} 个已有 PDF 批注（条件不唯一/重复 NM），拒绝歧义回复目标；请补唯一 ref 或 page+annotIndex 消歧`);
    }
  } else {
    throw new Error("inReplyTo 必须是批注 ref/NM/id 字符串、数字，或 locator 对象 / { locator } 包装");
  }

  // collectPdfAnnotations 中 items[r.index] 与 rawRecords 同序一一对应（r.index 即 rawRecords 下标）。
  const target = collected.rawRecords[indices[0]];
  const context = doc.context;
  const pageNode = doc.getPage(target.page - 1).node;
  const annots = getPageAnnotsArray(context, pageNode, false);
  return ensureAnnotationIndirect(context, target, pageNode, annots);
}

export async function applyPdfOperations(doc, operations) {
  const lib = loadPdfLib();
  const context = doc.context;
  const results = [];

  for (let index = 0; index < operations.length; index++) {
    const op = operations[index];
    const rawKind = normalizeOperationKind(op);
    let kind = rawKind;
    if (kind === "edit_comment") kind = "edit_annotation";
    if (kind === "delete_comment" || kind === "remove_annotation") kind = "delete_annotation";
    if (kind === "add_comment") kind = "add_annotation";

    let collected = collectPdfAnnotations(doc, { strictRefs: false });

    if (kind === "add_annotation") {
      const pageNum = Number(op.page ?? op.locator?.page);
      if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > doc.getPageCount()) throw new Error(`add_annotation 需要有效 page（1..${doc.getPageCount()}）`);
      const existingNms = new Set(collected.items.map((it) => it.nm).filter(Boolean));
      const inReplyTo = op.inReplyTo ?? op.parentId ?? (op.replyTo !== undefined && op.replyTo !== null ? op.replyTo : null);
      const irtRef = resolveIrtTarget(doc, collected, inReplyTo);
      const built = await buildPdfAnnotation(doc, { ...op, page: pageNum, inReplyTo, _resolvedIrtRef: irtRef }, { existingNms });
      const pageNode = doc.getPage(pageNum - 1).node;
      const annots = getPageAnnotsArray(context, pageNode, true); // 只建/写 Annots，绝不 normalize Contents
      annots.push(built.ref);
      results.push({ index, op: kind, nm: built.nm, subtype: built.subtype, page: pageNum, rect: built.rect, contents: built.contents });
      continue;
    }

    if (kind === "edit_annotation") {
      const i = findPdfTargetIndex(collected, op, "edit_annotation");
      const record = collected.rawRecords[i];
      if (!SUPPORTED_PDF_SUBTYPES.includes(record.subtype)) throw new Error(`不支持编辑 PDF 批注子类型 ${record.subtype}`);
      await updatePdfAnnotationFromSpec(doc, record, {
        contents: op.contents,
        text: op.text,
        author: op.author,
        title: op.title,
        rect: op.rect,
        quadPoints: op.quadPoints,
        color: op.color,
        opacity: op.opacity,
      });
      results.push({ index, op: kind, nm: op.nm ?? collected.items[i].nm ?? null, ref: record.refString, page: record.page, subtype: record.subtype });
      continue;
    }

    if (kind === "delete_annotation") {
      const i = findPdfTargetIndex(collected, op, "delete_annotation");
      const first = collected.rawRecords[i];
      const toDelete = new Map(); // key refString or dict index -> record
      const keyOf = (r) => r.refString || `direct:${r.index}`;
      toDelete.set(keyOf(first), first);

      // 检查 IRT 回复引用（默认拒绝删除被回复批注，cascade:true 显式连同回复删除）；配套 /Popup 随主批注一并清理。
      const queue = [first];
      const directIrtDependents = [];
      for (const r of collected.rawRecords) {
        if (r.irt && r.irt === first.refString) directIrtDependents.push(r);
      }
      if (directIrtDependents.length > 0 && op.cascade !== true) {
        throw new Error(`PDF 批注有 ${directIrtDependents.length} 条 IRT 回复引用，默认拒绝删除（如确认一起删除请传 cascade:true）`);
      }
      while (queue.length) {
        const cur = queue.shift();
        // Popup 附属批注随主批注一起从 Annots 移除
        const popupObj = cur.dict.get(lib.PDFName.of("Popup"));
        if (popupObj !== undefined && popupObj !== null) {
          const popupRef = popupObj instanceof lib.PDFRef ? popupObj : null;
          const popupRec = collected.rawRecords.find((r) => (popupRef && r.refString === popupRef.toString()) || (!popupRef && r.dict === popupObj));
          if (popupRec && !toDelete.has(keyOf(popupRec))) { toDelete.set(keyOf(popupRec), popupRec); queue.push(popupRec); }
        }
        if (op.cascade === true) {
          for (const r of collected.rawRecords) {
            if (cur.refString && r.irt === cur.refString && !toDelete.has(keyOf(r))) {
              toDelete.set(keyOf(r), r);
              queue.push(r);
            }
          }
        }
      }

      // 若仍有未纳入删除的 IRT 指向待删集合，拒绝留下悬空 IRT（assertPdfAnnotationGraph 也会兜底）
      for (const r of collected.rawRecords) {
        if (!r.refString || !r.irt) continue;
        if (toDelete.has(keyOf(r))) continue;
        for (const d of toDelete.values()) {
          if (d.refString && r.irt === d.refString) throw new Error(`删除会留下悬空 IRT（批注 ${r.id} 引用待删批注），整次拒绝`);
        }
      }

      // 窄 /Popup 守卫（有测试证明的断链才拦）：只拦本次删除造成的断链——仍幸存的 Annots 批注的 /Popup 指向本次被移出 Annots 的项。
      // 源 PDF 里原本就不在 Annots 的 /Popup 不受影响；主批注连同自己 Popup 一起删除时两者都在 toDelete 中，不会被误伤。
      for (const r of collected.rawRecords) {
        if (toDelete.has(keyOf(r))) continue;
        const popupEntry = r.dict.get(lib.PDFName.of("Popup"));
        if (popupEntry === undefined || popupEntry === null) continue;
        const popupResolved = context.lookup(popupEntry);
        for (const d of toDelete.values()) {
          const pointsAtDeleted =
            (popupEntry instanceof lib.PDFRef && d.refString && popupEntry.toString() === d.refString) ||
            popupResolved === d.dict ||
            popupEntry === d.dict;
          if (pointsAtDeleted) {
            throw new Error(`删除会留下悬空 /Popup 引用（幸存批注 ${r.nm || r.refString || r.id} 的 /Popup 指向待删批注 ${d.nm || d.refString || d.id}），整次拒绝`);
          }
        }
      }

      // 含 /AP 外观流的批注可能在外观里再次包含正文；没有证明外观流可安全级联删除前，宁可拒绝也不留下可恢复残留。
      for (const r of toDelete.values()) {
        if (r.dict.get(lib.PDFName.of("AP")) !== undefined) {
          throw new Error(`批注 ${r.nm || r.refString || r.id} 含 /AP 外观流：为避免外观文本残留，本版拒绝删除该批注`);
        }
      }

      // 按页分组并从高索引往低删除，避免同页删除多项导致下标位移。
      const byPage = new Map();
      for (const r of toDelete.values()) {
        if (!byPage.has(r.page)) byPage.set(r.page, []);
        byPage.get(r.page).push(r);
      }
      for (const [pageNum, list] of byPage) {
        const pageNode = doc.getPage(pageNum - 1).node;
        const annots = getPageAnnotsArray(context, pageNode, false);
        if (!annots) throw new Error("删除 PDF 批注时页面 Annots 不存在");
        list.sort((a, b) => b.annotIndex - a.annotIndex);
        for (const r of list) {
          let foundIdx = -1;
          for (let k = 0; k < annots.size(); k++) {
            if (context.lookup(annots.get(k)) === r.dict) { foundIdx = k; break; }
          }
          if (foundIdx === -1) throw new Error("内部错误：在 Annots 中未找到待删批注引用");
          annots.remove(foundIdx); // 直接改现有 PDFArray，不动 Contents
        }
      }
      // 页面 Annots 与间接对象必须一起删除；只移除数组项会让被删批注字典/Contents 继续随 doc.save 写出。
      for (const r of toDelete.values()) {
        if (r.ref instanceof lib.PDFRef) context.delete(r.ref);
      }
      // 复验写后 IRT 图（在内存模型上）
      assertPdfAnnotationGraph(doc);
      results.push({ index, op: kind, deletedCount: toDelete.size, deletedNms: [...toDelete.values()].map((r) => r.nm).filter(Boolean) });
      continue;
    }

    throw new Error(`PDF 不支持 operation 类型：${rawKind}（支持 add_annotation / edit_annotation / delete_annotation）`);
  }
  return results;
}

/** PDF 批注语义指纹（不含 /M 自动修改时间，包含正文 Contents/作者/矩形/回复关系），用于临时文件回读比对。 */
export function pdfAnnotationSemanticSignature(docOrCollected) {
  const collected = docOrCollected.items ? docOrCollected : collectPdfAnnotations(docOrCollected, { strictRefs: false });
  return collected.items.map((it) => ({
    nm: it.nm,
    page: it.locator.page,
    subtype: it.subtype,
    rect: it.rect,
    contents: it.contents,
    author: it.author,
  })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}
