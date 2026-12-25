// ODT（OpenDocument Text）审阅解析：office:annotation（保留 tail，不把 dc:creator/dc:date 拼进正文）与
// text:tracked-changes（changed-region + office:change-info 与正文分开，change-start/end/change 标记与正文联动）。

import { NS } from "./opc.mjs";
import { parseXmlSafe, decodeXmlEntities } from "./xml-safe.mjs";

export const ODF_NS = Object.freeze({
  office: NS.office,
  text: NS.text,
  dc: NS.dc,
  xml: NS.xml,
});

const META_CHANGE_LOCALS = new Set(["insertion", "deletion", "format-change"]);

export function isOdfNs(node, ns, local = undefined) {
  return Boolean(node) && node.namespaceURI === ns && (local === undefined || node.localName === local);
}

export function odfAttr(doc, node, ns, local) {
  if (!node) return undefined;
  return doc.attrNs(node, ns, local)?.value
    ?? node.attrs.find((a) => a.localName === local && a.namespaceURI !== XMLNS_NS && (ns === NS.xml ? a.qname === "xml:id" : true))?.value;
}

const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

function localAttr(node, local) {
  return node.attrs.find((a) => a.localName === local)?.value;
}

function directTextOfElement(doc, el) {
  if (!el) return "";
  let out = "";
  for (const item of el.content) if (item.type === "text") out += item.value;
  return out;
}

function findChildInNs(node, ns, local) {
  return node.children.find((c) => c.namespaceURI === ns && c.localName === local) || null;
}

function wrapWithRootNamespaces(doc, innerXml) {
  const nsAttrs = doc.root.attrs
    .filter((a) => a.qname === "xmlns" || a.qname.startsWith("xmlns:"))
    .map((a) => doc.xml.slice(a.start, a.end))
    .join(" ");
  return `<zod-wrap ${nsAttrs}>${innerXml}</zod-wrap>`;
}

function mergeIntervals(intervals) {
  if (!intervals.length) return [];
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [sorted[0].slice()];
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1];
    if (sorted[i][0] <= last[1]) last[1] = Math.max(last[1], sorted[i][1]);
    else out.push(sorted[i].slice());
  }
  return out;
}

function posInIntervals(pos, intervals) {
  for (const [s, e] of intervals) {
    if (pos < s) break;
    if (pos >= s && pos < e) return true;
  }
  return false;
}

/** 提取 ODF 纯文本（text:p/text:h 分段，text:s 空格，text:tab tab，text:line-break 换行；忽略 XML 标签缩进空白）。 */
export function plainOdfText(doc, node) {
  if (!node) return "";
  const events = [];
  const push = (pos, seq, str) => { if (str) events.push({ pos, seq, str }); };
  let seq = 0;
  const walk = (el, inParagraph) => {
    if (el.namespaceURI === NS.office && (el.localName === "change-info" || el.localName === "annotation" || el.localName === "annotation-end")) return;
    if (el.namespaceURI === NS.text && el.localName === "tracked-changes") return;
    for (const item of el.content) {
      if (item.type === "text") {
        // 收正文文本 token，跳过标签间含换行的纯 XML 缩进空白；词间纯空格保留。
        if (!(item.value.includes("\n") && item.value.trim() === "")) push(item.start, seq++, item.value);
      } else {
        const ch = item.node;
        if (ch.namespaceURI === NS.text) {
          if (ch.localName === "p" || ch.localName === "h") {
            push(ch.start, seq++, "\n");
            walk(ch, true);
            push(ch.end, seq++, "\n");
            continue;
          }
          if (ch.localName === "s") {
            const count = Number(odfAttr(doc, ch, NS.text, "c") || 1);
            push(ch.start, seq++, " ".repeat(Number.isInteger(count) && count > 0 && count <= 10000 ? count : 1));
            continue;
          }
          if (ch.localName === "tab") { push(ch.start, seq++, "\t"); continue; }
          if (ch.localName === "line-break") { push(ch.start, seq++, "\n"); continue; }
          if (ch.localName === "change" || ch.localName === "change-start" || ch.localName === "change-end") continue;
        }
        if (ch.namespaceURI === NS.dc && (ch.localName === "creator" || ch.localName === "date")) continue;
        walk(ch, inParagraph);
      }
    }
  };
  walk(node, node.localName === "p" || node.localName === "h");
  events.sort((a, b) => a.pos - b.pos || a.seq - b.seq);
  return events.map((e) => e.str).join("").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n");
}

/** 删除节点的指定内部子节点 span（例如 change-info），连同紧邻的 XML 格式化空白一起去掉，保留正文 span 之间的真实空格。 */
export function innerXmlExcludingChild(rawInner, innerBaseOffset, childNode) {
  let start = childNode.start - innerBaseOffset;
  let end = childNode.end - innerBaseOffset;
  while (start > 0 && (rawInner[start - 1] === " " || rawInner[start - 1] === "\n" || rawInner[start - 1] === "\r" || rawInner[start - 1] === "\t")) start--;
  while (end < rawInner.length && (rawInner[end] === " " || rawInner[end] === "\n" || rawInner[end] === "\r" || rawInner[end] === "\t")) end++;
  return rawInner.slice(0, start) + rawInner.slice(end);
}

export function analyzeOdt(zip, { manifestDoc = null, extraUnsupported = [] } = {}) {
  if (!zip.hasFile("content.xml")) throw new Error("ODT 缺少 content.xml");
  const contentXml = zip.read("content.xml");
  const contentDoc = parseXmlSafe(contentXml);
  const unsupportedFeatures = [...extraUnsupported];
  const blockers = [];
  const integrityIssues = [];

  // 如果 styles.xml 里也有批注或 tracked-changes，显式报告（本模块的编辑只改 content.xml，styles.xml 保持原字节）。
  if (zip.hasFile("styles.xml")) {
    const stylesDoc = parseXmlSafe(zip.read("styles.xml"));
    const hasAnn = stylesDoc.elements.some((e) => isOdfNs(e, NS.office, "annotation"));
    const hasTc = stylesDoc.elements.some((e) => isOdfNs(e, NS.text, "tracked-changes"));
    if (hasAnn || hasTc) unsupportedFeatures.push({ feature: "odt-styles-annotations-or-changes", part: "styles.xml", reason: "styles.xml 中也含批注或修订；审阅与编辑针对 content.xml 正文，styles.xml 原样保留" });
  }
  if (manifestDoc) {
    // manifest 中其他奇怪加密/签名已在 checkOdfPackage 处理
  }

  const officeText = contentDoc.elements.find((el) => isOdfNs(el, NS.office, "text")) || contentDoc.root;

  // ── 批注 office:annotation 与 annotation-end 配对 ──
  const endsByName = new Map();
  const allAnnotationEnds = [];
  for (const el of contentDoc.elements) {
    if (isOdfNs(el, NS.office, "annotation-end")) {
      const name = odfAttr(contentDoc, el, NS.office, "name") ?? localAttr(el, "name") ?? null;
      allAnnotationEnds.push({ el, name });
      if (name) {
        if (!endsByName.has(name)) endsByName.set(name, []);
        endsByName.get(name).push(el);
      }
    }
  }

  const annotationNodes = contentDoc.elements.filter((el) => isOdfNs(el, NS.office, "annotation"));
  const annotationRecords = [];
  const usedAnnIds = new Set();
  for (let index = 0; index < annotationNodes.length; index++) {
    const el = annotationNodes[index];
    const name = odfAttr(contentDoc, el, NS.office, "name") ?? localAttr(el, "name") ?? null;
    const creatorEl = el.children.find((c) => c.namespaceURI === NS.dc && c.localName === "creator") || null;
    const dateEl = el.children.find((c) => c.namespaceURI === NS.dc && c.localName === "date") || null;
    const author = creatorEl ? directTextOfElement(contentDoc, creatorEl).trim() : null;
    const date = dateEl ? directTextOfElement(contentDoc, dateEl).trim() : null;
    // 正文只取 text:p / text:h（排除 dc:* 元数据）；若无段落则收 annotation 直属文本 token，绝不含 author/date。
    const bodyParas = el.children.filter((c) => c.namespaceURI === NS.text && (c.localName === "p" || c.localName === "h"));
    let text;
    if (bodyParas.length > 0) {
      text = bodyParas.map((p) => plainOdfText(contentDoc, p)).join("\n");
    } else {
      const direct = [];
      for (const item of el.content) if (item.type === "text") direct.push(item.value);
      text = direct.join("").trim();
    }

    let endNode = null;
    if (name && endsByName.has(name) && endsByName.get(name).length > 0) {
      const candidates = endsByName.get(name).filter((n) => n.start >= el.end);
      if (candidates.length === 1) endNode = candidates[0];
      else integrityIssues.push(`office:annotation name=${name} 的 annotation-end 配对不唯一或位置异常`);
    }

    // ElementTree 风格 tail：紧跟 </office:annotation> 之后到下一个 '<' 前的字符文本。
    const nextLt = contentDoc.xml.indexOf("<", el.end);
    const tailEnd = nextLt === -1 ? contentDoc.xml.length : nextLt;
    const tailRaw = contentDoc.xml.slice(el.end, tailEnd);
    let tail = "";
    try { tail = decodeXmlEntities(tailRaw.replace(/\r\n?/g, "\n")); } catch { tail = tailRaw; }

    const baseId = name || `ann-${index}`;
    let id = baseId;
    let n = 1;
    while (usedAnnIds.has(id)) id = `${baseId}#${n++}`;
    usedAnnIds.add(id);
    annotationRecords.push({
      id,
      index,
      node: el,
      name,
      author,
      date,
      text,
      tail,
      tailRaw,
      endNode,
      creatorEl,
      dateEl,
      insideTrackedChange: contentDoc.ancestors(el).some((a) => isOdfNs(a, NS.text, "tracked-changes")),
    });
  }

  // 没有被匹配到 start 的 annotation-end（或一个 end 被多个 name 匹配的情况上面已报）
  for (const end of allAnnotationEnds) {
    const matched = annotationRecords.some((r) => r.endNode === end.el);
    if (!matched && end.name) {
      // 若 name 指向的 annotation 在它后面（顺序反了）也要报
      integrityIssues.push(`存在未与前置 annotation 正确配对的 office:annotation-end（name=${end.name}）`);
      blockers.push({ feature: "odf-annotation-end-orphan", reason: `annotation-end name=${end.name} 配对异常` });
    }
  }

  // ── tracked-changes：changed-region 与正文标记分离 ──
  const trackedContainers = contentDoc.elements.filter((el) => isOdfNs(el, NS.text, "tracked-changes"));
  const changedRegions = [];
  const regionById = new Map();
  for (const tc of trackedContainers) {
    for (const region of tc.children) {
      if (!isOdfNs(region, NS.text, "changed-region")) {
        // 标签间空白不是 element；其他元素不是合法 changed-region
        integrityIssues.push(`text:tracked-changes 含非 changed-region 子元素 ${region.qname}`);
        blockers.push({ feature: "odt-unknown-tracked-child", reason: `text:tracked-changes 下未知元素 ${region.qname}` });
        continue;
      }
      const id = odfAttr(contentDoc, region, NS.xml, "id")
        ?? contentDoc.attrNs(region, NS.text, "id")?.value
        ?? localAttr(region, "id");
      const kinds = region.children.filter((c) => c.namespaceURI === NS.text && META_CHANGE_LOCALS.has(c.localName));
      const changeInfoEl = kinds[0] ? kinds[0].children.find((c) => c.localName === "change-info") || null : null;
      let author = null, date = null, comment = null;
      if (changeInfoEl) {
        const cEl = changeInfoEl.children.find((c) => c.namespaceURI === NS.dc && c.localName === "creator") || changeInfoEl.children.find((c) => c.localName === "creator");
        const dEl = changeInfoEl.children.find((c) => c.namespaceURI === NS.dc && c.localName === "date") || changeInfoEl.children.find((c) => c.localName === "date");
        const pEls = changeInfoEl.children.filter((c) => c.localName === "p");
        author = cEl ? directTextOfElement(contentDoc, cEl).trim() : null;
        date = dEl ? directTextOfElement(contentDoc, dEl).trim() : null;
        comment = pEls.map((p) => plainOdfText(contentDoc, p)).join("\n").trim();
      }
      const kindEl = kinds[0] || null;
      const kind = kindEl ? kindEl.localName.replace("format-change", "formatChange") : "unknown";
      let payloadXml = "";
      let deletedText = "";
      if (kindEl && kind === "deletion" && !kindEl.selfClosing) {
        const rawInner = contentDoc.xml.slice(kindEl.innerStart, kindEl.innerEnd);
        payloadXml = changeInfoEl
          ? innerXmlExcludingChild(rawInner, kindEl.innerStart, changeInfoEl)
          : rawInner;
        try {
          const wrapDoc = parseXmlSafe(wrapWithRootNamespaces(contentDoc, payloadXml));
          deletedText = plainOdfText(contentDoc, wrapDoc.root).trim();
        } catch (e) {
          blockers.push({ feature: "odt-deletion-payload-invalid", reason: `删除修订 ${id} 的载荷片段解析失败：${e.message}` });
          deletedText = "";
        }
      }
      const rec = {
        index: changedRegions.length,
        id: id ?? `missing-id-${changedRegions.length}`,
        rawId: id ?? null,
        region,
        kind,
        kindEl,
        changeInfoEl,
        author,
        date,
        comment,
        payloadXml,
        deletedText,
        changeInfo: { author, date, comment: comment ?? "" },
      };
      if (!id) {
        integrityIssues.push("changed-region 缺少 xml:id/text:id");
        blockers.push({ feature: "odt-changed-region-no-id", reason: "changed-region 缺少 xml:id" });
      } else if (regionById.has(id)) {
        integrityIssues.push(`changed-region id=${id} 重复`);
        blockers.push({ feature: "odt-duplicate-change-id", reason: `changed-region id=${id} 重复` });
      }
      if (kinds.length !== 1) {
        integrityIssues.push(`changed-region id=${id} 必须恰有一个 insertion/deletion/format-change（实际 ${kinds.length}）`);
        blockers.push({ feature: "odt-changed-region-children", reason: `changed-region id=${id} 子修订元素数量异常` });
      }
      if (!changeInfoEl) {
        unsupportedFeatures.push({ feature: "odt-change-missing-change-info", part: "content.xml", reason: `changed-region ${id} 没有 change-info（作者/日期未知）` });
      }
      if (kind === "formatChange") {
        unsupportedFeatures.push({ feature: "odt-format-change", part: "content.xml", reason: `text:format-change 格式修订 ${id} 不支持显式接受/拒绝，编辑将整次拒绝` });
        blockers.push({ feature: "odt-format-change", reason: `格式修订 ${id} 不支持安全接受/拒绝（复杂修订整次拒绝）` });
      }
      regionById.set(id, rec);
      changedRegions.push(rec);
    }
  }

  // 正文里的 change-start / change-end / change（排除 tracked-changes 内部嵌套，正常 ODF 里它们不在 tracked-changes 里）
  const bodyMarkers = [];
  for (const el of contentDoc.elements) {
    if (!isOdfNs(el, NS.text)) continue;
    if (!["change-start", "change-end", "change"].includes(el.localName)) continue;
    if (contentDoc.ancestors(el).some((a) => isOdfNs(a, NS.text, "tracked-changes"))) continue;
    const changeId = contentDoc.attrNs(el, NS.text, "change-id")?.value ?? localAttr(el, "change-id") ?? localAttr(el, "id");
    bodyMarkers.push({ el, kind: el.localName, changeId: changeId || null });
    if (!changeId || !regionById.has(changeId)) {
      integrityIssues.push(`正文 ${el.qname} 的 text:change-id=${changeId} 在 tracked-changes 中不存在`);
      blockers.push({ feature: "odt-dangling-change-marker", reason: `正文标记 change-id=${changeId} 无对应 changed-region` });
    }
  }

  // 插入范围配对（栈检查交叉/未闭合；跨父段落范围编辑整次拒绝）
  const insertionRanges = [];
  const stack = [];
  for (const m of bodyMarkers) {
    if (m.kind === "change-start") stack.push(m);
    else if (m.kind === "change-end") {
      const top = stack[stack.length - 1];
      if (!top) {
        blockers.push({ feature: "odt-unmatched-change-end", reason: `change-end id=${m.changeId} 没有前置 change-start` });
        integrityIssues.push(`孤立 change-end change-id=${m.changeId}`);
      } else if (top.changeId !== m.changeId) {
        blockers.push({ feature: "odt-crossing-change-markers", reason: `change-start/end 交叉嵌套（${top.changeId} vs ${m.changeId}）` });
        integrityIssues.push("change-start/end 交叉配对");
      } else {
        stack.pop();
        const sameParent = top.el.parent === m.el.parent;
        const range = { id: top.changeId, startNode: top.el, endNode: m.el, sameParent, region: regionById.get(top.changeId) || null };
        insertionRanges.push(range);
        if (!sameParent) {
          blockers.push({ feature: "odt-cross-paragraph-insertion", reason: `插入修订 ${top.changeId} 的起止标记跨父元素，属于复杂跨段修订` });
        }
      }
    }
  }
  while (stack.length) {
    const unclosed = stack.pop();
    integrityIssues.push(`change-start change-id=${unclosed.changeId} 未闭合`);
    blockers.push({ feature: "odt-unclosed-change-start", reason: `change-start ${unclosed.changeId} 没有对应 change-end` });
  }

  // 检查每个 changed-region 是否被正文引用且引用类型匹配
  for (const r of changedRegions) {
    const refs = bodyMarkers.filter((m) => m.changeId === r.rawId);
    if (r.rawId && refs.length === 0) {
      integrityIssues.push(`changed-region ${r.rawId} 在正文中没有任何 change/change-start 引用`);
      blockers.push({ feature: "odt-unreferenced-change-region", reason: `changed-region ${r.rawId} 未被正文引用` });
    }
    if (r.kind === "insertion") {
      const starts = insertionRanges.filter((x) => x.id === r.rawId).length;
      const markerStarts = bodyMarkers.filter((m) => m.changeId === r.rawId && m.kind === "change-start").length;
      if (r.rawId && (starts === 0 || starts !== markerStarts)) {
        integrityIssues.push(`插入修订 ${r.rawId} 的 change-start/end 数量不匹配`);
        blockers.push({ feature: "odt-insertion-marker-mismatch", reason: `插入修订 ${r.rawId} 起止标记不完整` });
      }
    } else if (r.kind === "deletion") {
      const changeTags = bodyMarkers.filter((m) => m.changeId === r.rawId && m.kind === "change").length;
      if (r.rawId && changeTags === 0) {
        integrityIssues.push(`删除修订 ${r.rawId} 缺少正文 <text:change> 占位标记`);
        blockers.push({ feature: "odt-deletion-missing-change-tag", reason: `删除修订 ${r.rawId} 缺少正文占位标记` });
      }
    }
  }

  // ── 三视图（基于正文文本 token 与区间排除，不受标签缩进/change-info 影响）──
  // 预收集永久排除区间：tracked-changes、annotation、annotation-end（批注与元数据不进正文视图）。
  const permanentIntervals = [];
  for (const el of contentDoc.elements) {
    if ((isOdfNs(el, NS.text, "tracked-changes") || isOdfNs(el, NS.office, "annotation") || isOdfNs(el, NS.office, "annotation-end")) && el.parent) {
      permanentIntervals.push([el.start, el.end]);
    }
  }
  const permMerged = mergeIntervals(permanentIntervals);

  const deletionByChangeId = new Map();
  for (const r of changedRegions) if (r.kind === "deletion" && r.rawId) deletionByChangeId.set(r.rawId, r);

  const renderView = (scopeEl, view) => {
    const intervals = permMerged.map((x) => x.slice());
    const replacements = [];
    if (view === "original") {
      for (const r of insertionRanges) intervals.push([r.startNode.start, r.endNode.end]);
    } else {
      for (const r of insertionRanges) {
        intervals.push([r.startNode.start, r.startNode.end]);
        intervals.push([r.endNode.start, r.endNode.end]);
      }
    }
    for (const m of bodyMarkers) {
      if (m.kind === "change") {
        intervals.push([m.el.start, m.el.end]);
        const del = deletionByChangeId.get(m.changeId);
        const delText = del ? del.deletedText : "";
        if (view === "original" && delText) replacements.push({ pos: m.el.start, seq: -100000 + replacements.length, str: delText });
        else if (view === "markup" && delText) replacements.push({ pos: m.el.start, seq: -100000 + replacements.length, str: `⟦-${delText}-⟧` });
      } else if (view === "markup" && m.kind === "change-start") {
        replacements.push({ pos: m.el.end, seq: -200000, str: "⟦+" });
      } else if (view === "markup" && m.kind === "change-end") {
        replacements.push({ pos: m.el.start, seq: 200000, str: "+⟧" });
      }
    }
    const merged = mergeIntervals(intervals);
    const events = [];
    let seq = 0;
    const inScope = (pos, end = pos) => pos >= scopeEl.start && end <= scopeEl.end;
    // 遍历 scopeEl 内所有元素的内容 token 与空格/tab/br 元素
    const walk = (el) => {
      if (!inScope(el.start, el.end)) return;
      // 若整个元素都在排除区间里跳过（避免无意义遍历）
      for (const item of el.content) {
        if (item.type === "text") {
          if (inScope(item.start, item.end) && !posInIntervals(item.start, merged)) {
            // 含换行的纯空白 token 是 XML 标签缩进，不当正文空白塞进去；纯空格 token 保留（词间空格）。
            if (item.value.includes("\n") && item.value.trim() === "") continue;
            events.push({ pos: item.start, seq: seq++, str: item.value, text: true });
          }
        } else {
          const ch = item.node;
          if (inScope(ch.start, ch.end) && !posInIntervals(ch.start, merged)) {
            if (ch.namespaceURI === NS.text && ch.localName === "s") {
              const count = Number(odfAttr(contentDoc, ch, NS.text, "c") || 1);
              events.push({ pos: ch.start, seq: seq++, str: " ".repeat(Number.isInteger(count) && count > 0 && count <= 10000 ? count : 1), text: true });
            } else if (ch.namespaceURI === NS.text && ch.localName === "tab") {
              events.push({ pos: ch.start, seq: seq++, str: "\t", text: true });
            } else if (ch.namespaceURI === NS.text && ch.localName === "line-break") {
              events.push({ pos: ch.start, seq: seq++, str: "\n", text: true });
            } else if (ch.namespaceURI === NS.text && (ch.localName === "p" || ch.localName === "h")) {
              events.push({ pos: ch.start, seq: seq++, str: "\n\n", text: false });
              walk(ch);
              events.push({ pos: ch.end, seq: seq++, str: "\n\n", text: false });
            } else {
              walk(ch);
            }
          }
        }
      }
    };
    walk(scopeEl);
    for (const r of replacements) {
      if (inScope(r.pos, r.pos)) events.push({ pos: r.pos, seq: r.seq, str: r.str, text: true });
    }
    events.sort((a, b) => a.pos - b.pos || a.seq - b.seq);
    const raw = events.map((e) => e.str).join("");
    // 去掉标签间纯格式化空白：XML 标签缩进都在换行后，正文真实换行用 text:line-break/段落分隔体现。
    return raw
      .replace(/[ \t]*\r?\n[ \t]*/g, "\n")
      .replace(/\n{2,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  };

  const views = {
    original: renderView(officeText, "original"),
    final: renderView(officeText, "final"),
    markup: renderView(officeText, "markup"),
  };

  // 正文段落块（供 diff）：只取不在 annotation / tracked-changes 里的 text:p / text:h，顶层块。
  const bodyBlocks = [];
  for (const el of contentDoc.elements) {
    if (!isOdfNs(el, NS.text) || (el.localName !== "p" && el.localName !== "h")) continue;
    const ancestors = contentDoc.ancestors(el);
    if (ancestors.some((a) => isOdfNs(a, NS.office, "annotation") || isOdfNs(a, NS.text, "tracked-changes"))) continue;
    // 只取顶层段落（段落里一般不会嵌套段落；表格单元格里的 p 也独立成块）
    if (ancestors.some((a) => isOdfNs(a, NS.text) && (a.localName === "p" || a.localName === "h"))) continue;
    const original = renderView(el, "original");
    const finalText = renderView(el, "final");
    const markup = renderView(el, "markup");
    if (!original && !finalText && !markup) continue;
    bodyBlocks.push({
      index: bodyBlocks.length,
      text: finalText,
      original,
      final: finalText,
      markup,
      locator: { part: "content.xml", blockIndex: bodyBlocks.length, xmlOffset: el.start },
      node: el,
    });
  }

  // items：批注/回复在前（文档顺序），tracked changes 按 changed-region 顺序
  const items = [];
  for (const r of annotationRecords) {
    items.push({
      id: r.id,
      annotationId: r.id,
      kind: "annotation",
      type: "annotation",
      category: "comment",
      channel: "annotations",
      part: "content.xml",
      name: r.name,
      text: r.text,
      author: r.author,
      date: r.date,
      tail: r.tail,
      rangeEnd: r.endNode ? { xmlOffset: r.endNode.start, name: r.name } : null,
      locator: {
        part: "content.xml",
        annotationId: r.id,
        id: r.id,
        name: r.name,
        annotationIndex: r.index,
        xmlOffset: r.node.start,
        tailOffset: r.node.end,
      },
    });
  }
  for (const r of changedRegions) {
    const id = `change:${r.rawId ?? r.index}`;
    items.push({
      id,
      changeId: r.rawId,
      revisionId: r.rawId,
      kind: r.kind === "insertion" ? "insert" : r.kind === "deletion" ? "delete" : "formatChange",
      type: r.kind === "insertion" ? "insert" : r.kind === "deletion" ? "delete" : "formatChange",
      changeType: r.kind, // insertion | deletion | formatChange（保留 ODF 原名）
      category: "revision",
      channel: "revisions",
      part: "content.xml",
      text: r.kind === "deletion" ? r.deletedText : (r.kind === "insertion" ? renderInsertionBodyText(r) : ""),
      author: r.author,
      date: r.date,
      changeInfo: r.changeInfo,
      comment: r.comment,
      payloadXmlLength: r.kind === "deletion" ? r.payloadXml.length : 0,
      supportedEdit: r.kind === "insertion" || r.kind === "deletion",
      locator: {
        part: "content.xml",
        changeId: r.rawId,
        revisionId: r.rawId,
        id: r.rawId,
        changeElement: r.kindEl ? r.kindEl.localName : null,
        xmlOffset: r.region.start,
        changeInfoXmlOffset: r.changeInfoEl ? r.changeInfoEl.start : null,
      },
    });
  }

  function renderInsertionBodyText(r) {
    // 插入内容在正文 change-start/end 之间；用三视图中间片段拼出该插入的可见文字。
    const ranges = insertionRanges.filter((x) => x.id === r.rawId);
    return ranges.map((x) => {
      const sliceXml = contentDoc.xml.slice(x.startNode.end, x.endNode.start);
      try {
        const d = parseXmlSafe(wrapWithRootNamespaces(contentDoc, sliceXml));
        return plainOdfText(contentDoc, d.root).trim();
      } catch {
        return "";
      }
    }).join("").trim();
  }
  // 填充插入项的 text（上面函数声明提升，但 items 内已调用了函数声明，没问题；为保证一致再赋值一次）
  for (const item of items) {
    if (item.kind === "insert" && item.changeId) {
      const r = regionById.get(item.changeId);
      if (r) item.text = renderInsertionBodyText(r);
    }
  }

  {
    // 复杂交叉批注区间：若 office:annotation（range 型）之间范围交叉重叠，编辑整次拒绝。
    const ranged = annotationRecords.filter((r) => r.endNode).sort((a, b) => a.node.start - b.node.start);
    for (let i = 0; i < ranged.length; i++) {
      for (let j = i + 1; j < ranged.length; j++) {
        const a = ranged[i], b = ranged[j];
        const aEnd = a.endNode.end, bEnd = b.endNode.end;
        if (a.node.start < b.node.start && b.node.start < aEnd && aEnd < bEnd) {
          blockers.push({ feature: "odt-crossing-annotation-ranges", reason: "office:annotation 范围交叉重叠，拒绝复杂范围编辑" });
        }
      }
    }
    // 批注嵌套在修订区间内可能导致局部编辑重叠：检查所有 annotation 整体不在 insertion/deletion 元素内部。
    for (const r of annotationRecords) {
      if (r.insideTrackedChange) blockers.push({ feature: "odt-annotation-inside-tracked", reason: "批注位于 tracked-changes 元数据内部，拒绝修改" });
    }
  }

  const summary = {
    annotations: annotationRecords.length,
    comments: annotationRecords.length,
    insertions: changedRegions.filter((r) => r.kind === "insertion").length,
    deletions: changedRegions.filter((r) => r.kind === "deletion").length,
    formatChanges: changedRegions.filter((r) => r.kind === "formatChange").length,
    trackedChanges: changedRegions.length,
    revisions: changedRegions.length,
    bodyBlocks: bodyBlocks.length,
    unsupportedCount: unsupportedFeatures.length,
  };

  return {
    zip,
    format: "odt",
    contentDoc,
    officeText,
    annotationRecords,
    changedRegions,
    regionById,
    bodyMarkers,
    insertionRanges,
    deletionByChangeId,
    trackedContainers,
    bodyBlocks,
    items,
    views,
    summary,
    blockers,
    integrityIssues,
    unsupportedFeatures,
  };
}

/** ODT 写后审阅完整性：change-id 双向无悬空、change-start/end 配对、annotation-end 配对、元数据不进正文视图。 */
export function assertOdtReviewIntegrity(model) {
  if (model.blockers.length > 0) throw new Error(`ODT 含复杂或不完整修订/批注结构：${model.blockers[0].reason}`);
  if (model.integrityIssues.length > 0) throw new Error(`ODT 批注/修订引用完整性失败：${model.integrityIssues[0]}`);
  // 重新解析一遍正文确认标记在 XML 树中仍然合法嵌套（不是仅字符串配对）。
  const d = parseXmlSafe(model.zip.read("content.xml"));
  const stack = [];
  for (const el of d.elements) {
    if (el.namespaceURI === NS.text && el.localName === "change-start") {
      if (d.ancestors(el).some((a) => isOdfNs(a, NS.text, "tracked-changes"))) continue;
      stack.push(odfAttr(d, el, NS.text, "change-id") ?? localAttr(el, "change-id"));
    } else if (el.namespaceURI === NS.text && el.localName === "change-end") {
      if (d.ancestors(el).some((a) => isOdfNs(a, NS.text, "tracked-changes"))) continue;
      const id = odfAttr(d, el, NS.text, "change-id") ?? localAttr(el, "change-id");
      const top = stack.pop();
      if (top !== id) throw new Error(`ODT 写后 change-start/end 交叉（期望 ${top}，实际 ${id}）`);
    }
  }
  if (stack.length) throw new Error("ODT 写后仍有未闭合的 change-start");
  return true;
}
