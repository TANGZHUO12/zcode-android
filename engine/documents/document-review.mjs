// document_review：只读、免确认的结构化审阅读取（批注/回复/done/移动与文本修订/传统与线程分开/经典批注与备注分开/PDF Annots/ODT 批注与修订）。
// 不改 read_document；所有输出经 jsonSafe 清洁并按 maxChars 硬预算截页，未知/未支持特性进 unsupportedFeatures。

import { openSafeZip } from "./safe-zip.mjs";
import { checkOdfPackage, openOpc } from "./opc.mjs";
import { analyzeDocx } from "./docx-review.mjs";
import { analyzeXlsx } from "./xlsx-review.mjs";
import { analyzePptx } from "./pptx-review.mjs";
import { analyzeOdt } from "./odt-review.mjs";
import { collectPdfAnnotations, inspectPdfSecurity, openPdfDocument } from "./pdf-review.mjs";
import {
  getBorrowedRules, judgeAndReadDocument, resolveWorkspace, workspaceHintFromMeta,
} from "./review-paths.mjs";
import {
  MAX_MCP_TEXT_JSON_BYTES, REVIEW_LIMITS, REVIEW_VERSION, assertNoLoneSurrogatesInJsonValue, bindingHash,
  clampInt, decodeCursor, encodeCursor, jsonSafe, mergeUnsupported, utf8ByteLength,
} from "./review-common.mjs";
import { sliceWellFormed } from "./xml-safe.mjs";

const ALLOWED_ARG_KEYS = new Set(["path", "cursor", "limit", "maxItems", "maxChars", "kind", "section"]);

/** 从已核验字节建立内部审阅模型（ZIP 全量严格预检；XML 全量安全解析由 openOpc(forEdit)/读取时保证）。 */
export async function buildReviewBundle(bytes, format, { forEdit = false } = {}) {
  if (format === "pdf") {
    const doc = await openPdfDocument(bytes, { maxPages: 2000 });
    const security = inspectPdfSecurity(doc);
    const collected = collectPdfAnnotations(doc, { strictRefs: false });
    const unsupportedFeatures = [];
    mergeUnsupported(unsupportedFeatures, collected.unsupportedFeatures);
    if (security.signed) {
      unsupportedFeatures.push({ feature: "pdf-digital-signature", part: "pdf", reason: `PDF 含数字签名（${security.signatureReasons[0] || "ByteRange"}）；审阅只读可读，编辑整次拒绝` });
    }
    const bySubtype = {};
    for (const item of collected.items) {
      const k = item.subtype || "Unknown";
      bySubtype[k] = (bySubtype[k] || 0) + 1;
    }
    const summary = {
      pages: doc.getPageCount(),
      annotations: collected.items.length,
      comments: collected.items.length,
      replies: collected.items.filter((i) => i.irt !== null).length,
      withContents: collected.items.filter((i) => i.contents !== null && i.contents !== "").length,
      bySubtype,
      unsupportedCount: unsupportedFeatures.length,
    };
    return {
      format: "pdf",
      summary,
      items: collected.items,
      views: null,
      unsupportedFeatures,
      model: { format: "pdf", pdfDoc: doc, security, ...collected, summary, unsupportedFeatures, items: collected.items, views: null },
    };
  }

  const zip = openSafeZip(bytes);
  if (format === "odt") {
    const odf = checkOdfPackage(zip, { forEdit });
    const model = analyzeOdt(zip, { manifestDoc: odf.manifestDoc, extraUnsupported: odf.unsupported });
    return {
      format,
      summary: model.summary,
      items: model.items,
      views: model.views,
      unsupportedFeatures: model.unsupportedFeatures,
      model,
      zip,
    };
  }

  const opc = openOpc(zip, { format, forEdit });
  const model = format === "docx"
    ? analyzeDocx(opc, { forEdit })
    : format === "xlsx"
      ? analyzeXlsx(opc, { forEdit })
      : analyzePptx(opc, { forEdit });
  const unsupportedFeatures = model.unsupportedFeatures || [];
  // 解析器已经发现的问题不能因为只记录在内部 blockers/issues 就从只读结果里消失。
  mergeUnsupported(unsupportedFeatures, model.blockers);
  mergeUnsupported(unsupportedFeatures, model.sheetIssues);
  mergeUnsupported(unsupportedFeatures, model.commentIssues);
  for (const part of opc.ct?.missingOverrides || []) {
    unsupportedFeatures.push({ feature: "missing-content-type-target", part, reason: `ContentType Override 指向不存在的部件 ${part}` });
  }
  model.summary = { ...model.summary, unsupportedCount: unsupportedFeatures.length };
  return {
    format,
    summary: model.summary,
    items: model.items,
    views: model.views || null,
    unsupportedFeatures,
    model,
    zip,
    opc,
  };
}

function filterReviewItems(items, { kind, section } = {}) {
  let out = items;
  if (kind !== undefined && kind !== null && kind !== "") {
    const k = String(kind);
    out = out.filter((it) => it.kind === k || it.type === k || it.commentType === k || it.revisionType === k || it.category === k || it.channel === k);
  }
  if (section !== undefined && section !== null && section !== "") {
    const s = String(section);
    out = out.filter((it) => {
      if (s === "comments" || s === "comment") return it.category === "comment" || it.channel === "pdf-annot";
      if (s === "revisions" || s === "revision") return it.category === "revision";
      if (s === "annotations") return it.channel === "annotations" || it.channel === "pdf-annot";
      if (s === "notes") return it.channel === "notes";
      return it.channel === s;
    });
  }
  return out;
}

const ITEM_PREVIEW_TEXT_KEYS = ["text", "contents", "tail"];

/** 只缩短批注正文类长文本字段；uid/id/commentId/kind 与基础 locator 保持不动，避免缩小后丢稳定身份。 */
function shrinkItemTextFields(item, maxTextLen) {
  const out = { ...item };
  for (const k of ITEM_PREVIEW_TEXT_KEYS) {
    if (typeof out[k] === "string" && out[k].length > maxTextLen) out[k] = sliceWellFormed(out[k], maxTextLen);
  }
  if (out.anchor && typeof out.anchor === "object" && typeof out.anchor.text === "string" && out.anchor.text.length > maxTextLen) {
    out.anchor = { ...out.anchor, text: sliceWellFormed(out.anchor.text, maxTextLen) };
  }
  if (out.changeInfo && typeof out.changeInfo === "object" && typeof out.changeInfo.comment === "string" && out.changeInfo.comment.length > maxTextLen) {
    out.changeInfo = { ...out.changeInfo, comment: sliceWellFormed(out.changeInfo.comment, maxTextLen) };
  }
  return out;
}

function maxItemPreviewLen(item) {
  let m = 0;
  for (const k of ITEM_PREVIEW_TEXT_KEYS) if (typeof item[k] === "string") m = Math.max(m, item[k].length);
  if (item.anchor && typeof item.anchor.text === "string") m = Math.max(m, item.anchor.text.length);
  if (item.changeInfo && typeof item.changeInfo.comment === "string") m = Math.max(m, item.changeInfo.comment.length);
  return m;
}

/** 极小预算兜底项：去重保留 uid/id/commentId/kind 与精简 locator，绝不换成所有条目相同的占位 id。 */
function minimalReviewItem(item) {
  const loc = item.locator && typeof item.locator === "object" ? item.locator : {};
  const mLoc = { part: sliceWellFormed(String(loc.part || item.part || ""), 48) };
  if (Number.isInteger(loc.xmlOffset)) mLoc.xmlOffset = loc.xmlOffset;
  const out = {};
  if (item.uid !== undefined) out.uid = sliceWellFormed(String(item.uid), 96);
  if (item.id !== undefined) out.id = sliceWellFormed(String(item.id), 64);
  if (item.commentId !== undefined) out.commentId = sliceWellFormed(String(item.commentId), 64);
  out.kind = sliceWellFormed(String(item.kind ?? item.type ?? "item"), 32);
  out.locator = mLoc;
  out.clipped = true;
  return out;
}

function canonicalFilterPart(v) {
  return v === undefined || v === null || v === "" ? null : String(v);
}

/**
 * document_review 主函数（返回可 JSON.stringify 的对象；MCP server 将其序列化成单个 JSON 文本块）。
 * context: { workspaceHint, cwd, env, engineDir, rules, scope, meta }
 */
export async function documentReview(args = {}, context = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("document_review 参数必须是对象");
  for (const key of Object.keys(args)) if (!ALLOWED_ARG_KEYS.has(key)) throw new Error(`document_review 不接受参数 ${key}`);
  if (typeof args.path !== "string" || args.path.trim() === "") throw new Error("缺少有效的 path 参数");

  const { rules, scope } = getBorrowedRules({
    env: context.env || process.env,
    engineDir: context.engineDir,
    rules: context.rules || null,
    scope: context.scope || null,
  });
  const workspaceHint = context.workspaceHint !== undefined ? context.workspaceHint : workspaceHintFromMeta(context.meta);
  const workspace = resolveWorkspace({ workspaceHint, cwd: context.cwd || process.cwd(), rules });
  const source = judgeAndReadDocument(args.path, {
    workspace, rules, scope, where: "审阅文档路径", formats: ["docx", "xlsx", "pptx", "odt", "pdf"],
  });

  const bundle = await buildReviewBundle(source.bytes, source.format, { forEdit: false });
  const kindFilter = canonicalFilterPart(args.kind);
  const sectionFilter = canonicalFilterPart(args.section);
  const filterKey = bindingHash({ kind: kindFilter, section: sectionFilter });
  const filtered = filterReviewItems(bundle.items, { kind: kindFilter, section: sectionFilter });
  const limit = clampInt(args.limit ?? args.maxItems, REVIEW_LIMITS.defaultLimit, 1, REVIEW_LIMITS.maxLimit, "limit");
  const maxChars = clampInt(args.maxChars, REVIEW_LIMITS.defaultMaxChars, REVIEW_LIMITS.minMaxChars, REVIEW_LIMITS.maxMaxChars, "maxChars");
  // 硬 UTF-8 字节上限：默认 45,000B（上游普通 MCP maxModelBytes=50,000B 之下留 5,000B 余量）；调用方给更小 maxChars 时也一并满足。
  const maxBytes = Math.min(MAX_MCP_TEXT_JSON_BYTES, maxChars);

  let start = 0;
  if (args.cursor !== undefined && args.cursor !== null && args.cursor !== "") {
    const c = decodeCursor(args.cursor);
    const cVersion = c.v ?? c.version;
    if (cVersion !== REVIEW_VERSION) throw new Error("cursor 版本不支持（请从第一页重新读取）");
    if (c.sha256 !== source.sha256) throw new Error("cursor 对应的 sourceSha256 与当前文件不一致（文件已变化），请重新读取第一页");
    if (c.f !== filterKey) throw new Error("cursor 绑定的 kind/section 过滤条件与当前请求不一致（cursor 过滤参数已变化），请从第一页重新读取");
    if (!Number.isInteger(c.offset) || c.offset < 0 || c.offset > filtered.length) throw new Error("cursor 偏移越界");
    start = c.offset;
  }

  const summarySafe = jsonSafe(bundle.summary);
  const unsupportedAll = jsonSafe(bundle.unsupportedFeatures || []);
  const unsupportedCap = Math.min(unsupportedAll.length, 200);
  const rawViews = bundle.views
    ? { original: String(bundle.views.original ?? "").toWellFormed(), final: String(bundle.views.final ?? "").toWellFormed(), markup: String(bundle.views.markup ?? "").toWellFormed() }
    : null;
  const baseViews = rawViews ? { original: "", final: "", markup: "" } : null;
  const rawViewsNonEmpty = Boolean(rawViews && (rawViews.original.length > 0 || rawViews.final.length > 0 || rawViews.markup.length > 0));

  const makeEnvelope = (itemsArr, viewsObj, viewsTr, unsList, unsTr, itemsTr, summaryObj = summarySafe) => {
    const nextOffset = start + itemsArr.length;
    const hasMore = nextOffset < filtered.length;
    return {
      version: REVIEW_VERSION,
      ok: true,
      format: source.format,
      sourceSha256: source.sha256,
      path: source.real,
      summary: summaryObj,
      items: itemsArr,
      views: viewsObj,
      viewsTruncated: viewsTr,
      ...(itemsTr ? { itemsTruncated: true } : {}),
      unsupportedFeatures: unsList,
      unsupportedTotal: unsupportedAll.length,
      unsupportedTruncated: unsTr,
      total: filtered.length,
      offset: start,
      returned: itemsArr.length,
      limit,
      maxBytes,
      hasMore,
      nextCursor: hasMore ? encodeCursor({ v: REVIEW_VERSION, sha256: source.sha256, f: filterKey, offset: nextOffset }) : null,
      truncated: hasMore || viewsTr || unsTr || itemsTr,
    };
  };
  const envBytes = (envObj) => utf8ByteLength(JSON.stringify(envObj));

  const candidates = filtered.slice(start, Math.min(filtered.length, start + limit)).map((it) => jsonSafe(it));
  const selected = [];
  let itemsTr = false;
  let emergencyEnvelope = null;

  // 先按完整条目贪心装入（保持游标严格按源顺序推进，不跳项）。
  for (const cand of candidates) {
    const trial = [...selected, cand];
    if (envBytes(makeEnvelope(trial, baseViews, rawViewsNonEmpty, [], unsupportedAll.length > 0, itemsTr)) <= maxBytes) {
      selected.push(cand);
      continue;
    }
    // 非空页必须至少返回 1 项，否则 hasMore 游标无法推进；仅对页首这一条做正文预览压缩。
    if (selected.length === 0 && candidates.length > 0) {
      const hi0 = maxItemPreviewLen(cand);
      let lo = 0, hi = hi0, bestItem = null;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const item = { ...shrinkItemTextFields(cand, mid), clipped: true };
        if (envBytes(makeEnvelope([item], baseViews, true, [], unsupportedAll.length > 0, true)) <= maxBytes) {
          bestItem = item;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (!bestItem) {
        const minBase = minimalReviewItem(cand);
        const rawText = String(cand.text ?? "");
        lo = 0; hi = rawText.length; bestItem = null;
        while (lo <= hi) {
          const mid = Math.floor((lo + hi) / 2);
          const item = { ...minBase, ...(mid > 0 ? { text: sliceWellFormed(rawText, mid) } : {}) };
          if (envBytes(makeEnvelope([item], baseViews, true, [], unsupportedAll.length > 0, true)) <= maxBytes) {
            bestItem = item;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        if (!bestItem) {
          // 极小预算最后兜底：只缩 summary/views 预览，不丢页首条目，游标照常按 offset+1 推进。
          bestItem = minBase;
          const slimEnv = makeEnvelope([minBase], null, rawViews !== null, [], unsupportedAll.length > 0, true, { itemsTotal: filtered.length });
          if (envBytes(slimEnv) > maxBytes) slimEnv.path = sliceWellFormed(String(slimEnv.path || ""), 64);
          emergencyEnvelope = slimEnv;
        }
      }
      selected.push(bestItem);
      itemsTr = true;
    }
    break;
  }

  if (emergencyEnvelope) {
    const emergencySafe = jsonSafe(emergencyEnvelope);
    assertNoLoneSurrogatesInJsonValue(emergencySafe);
    return emergencySafe;
  }

  // 在已选条目确定后，用剩余字节预算补充 unsupportedFeatures 与三视图预览（不挤掉已选条目）。
  let chosenUns = [];
  let chosenUnsTr = unsupportedAll.length > 0;
  if (envBytes(makeEnvelope(selected, baseViews, rawViewsNonEmpty, chosenUns, chosenUnsTr, itemsTr)) <= maxBytes) {
    let lo = 0, hi = unsupportedCap, bestK = 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const list = unsupportedAll.slice(0, mid);
      const tr = mid < unsupportedAll.length;
      if (envBytes(makeEnvelope(selected, baseViews, rawViewsNonEmpty, list, tr, itemsTr)) <= maxBytes) {
        bestK = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    chosenUns = unsupportedAll.slice(0, bestK);
    chosenUnsTr = bestK < unsupportedAll.length;
  }

  let chosenViews = baseViews;
  let chosenViewsTr = rawViewsNonEmpty;
  if (rawViews) {
    const maxRawLen = Math.max(rawViews.original.length, rawViews.final.length, rawViews.markup.length);
    // 三视图仍只占预算的一部分（≤32% 字节预算），且不得挤掉 items；先按 viewsTruncated=true 保守预算搜最大长度。
    const viewByteCap = Math.floor(maxBytes * 0.32);
    const fitsViews = (m) => {
      const v = { original: sliceWellFormed(rawViews.original, m), final: sliceWellFormed(rawViews.final, m), markup: sliceWellFormed(rawViews.markup, m) };
      return utf8ByteLength(JSON.stringify(v)) <= viewByteCap &&
        envBytes(makeEnvelope(selected, v, true, chosenUns, chosenUnsTr, itemsTr)) <= maxBytes;
    };
    let lo = 0, hi = maxRawLen, bestM = 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (fitsViews(mid)) { bestM = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    const makeViewsAt = (m) => ({ original: sliceWellFormed(rawViews.original, m), final: sliceWellFormed(rawViews.final, m), markup: sliceWellFormed(rawViews.markup, m) });
    const viewsShortened = (m) => m < rawViews.original.length || m < rawViews.final.length || m < rawViews.markup.length;
    chosenViews = makeViewsAt(bestM);
    chosenViewsTr = viewsShortened(bestM);
    // 若真实 viewsTruncated=false 的布尔字面长度差使信封恰好 +1B 超线，降档重试直到精确字节达标。
    let curM = bestM;
    while (envBytes(makeEnvelope(selected, chosenViews, chosenViewsTr, chosenUns, chosenUnsTr, itemsTr)) > maxBytes && curM > 0) {
      curM = Math.floor(curM / 2);
      chosenViews = makeViewsAt(curM);
      chosenViewsTr = viewsShortened(curM);
    }
  }

  let out = makeEnvelope(selected, chosenViews, chosenViewsTr, chosenUns, chosenUnsTr, itemsTr);
  // 防御性兜底（正常路径上面每步已精确测过 UTF-8 字节）：绝不因预算抛错或返回 0 项卡死游标。
  if (envBytes(out) > maxBytes) {
    while (selected.length > 1 && envBytes(out) > maxBytes) {
      selected.pop();
      itemsTr = true;
      out = makeEnvelope(selected, baseViews, rawViewsNonEmpty, [], chosenUnsTr || unsupportedAll.length > 0, true);
    }
    if (selected.length === 1 && envBytes(out) > maxBytes) {
      selected[0] = minimalReviewItem(candidates[0] || selected[0]);
      itemsTr = true;
      out = makeEnvelope(selected, null, rawViews !== null, [], unsupportedAll.length > 0, true);
    }
  }
  const finalSafe = jsonSafe(out);
  assertNoLoneSurrogatesInJsonValue(finalSafe);
  return finalSafe;
}

export const reviewDocument = documentReview;
