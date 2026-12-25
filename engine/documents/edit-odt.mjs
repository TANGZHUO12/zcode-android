// ODT 批注与 tracked changes 编辑（纯内存）：
// - 批注只局部替换/删除 office:annotation 的指定 span，紧跟闭合标签之后的 tail 原字节不动；
// - dc:creator / dc:date 独立成元素更新或保留，绝不拼进正文 <text:p>；
// - tracked changes 按 ODF 结构联动正文 change-start/change-end/change 标记与 tracked-changes 内 changed-region，
//   office:change-info 与正文分开；复杂格式修订/跨段插入/交叉标记等预检即整次拒绝。

import { NS } from "./opc.mjs";
import { parseXmlSafe, applyXmlEdits, xmlEscape, insertIntoRoot } from "./xml-safe.mjs";
import { analyzeOdt, assertOdtReviewIntegrity, isOdfNs, plainOdfText } from "./odt-review.mjs";
import { withPrefixes, validateEditText, validateAuthor, validateIsoDate } from "./edit-common.mjs";
import { normalizeOperationKind } from "./edit-docx.mjs";

const q = (p, local) => (p ? `${p}:${local}` : local);

export function prepareOdtEditPreconditions(model) {
  assertOdtReviewIntegrity(model);
  // xml:id 在 ODF 文档内全局唯一（changed-region 与锚点都依赖它）
  const seenXmlIds = new Set();
  for (const el of model.contentDoc.elements) {
    const id = model.contentDoc.attrNs(el, NS.xml, "id")?.value;
    if (id) {
      if (seenXmlIds.has(id)) throw new Error(`ODT content.xml 存在重复 xml:id=${id}，拒绝编辑`);
      seenXmlIds.add(id);
    }
  }
}

function freshOdtModel(state) {
  const model = analyzeOdt(state.createOverlay(), {});
  assertOdtReviewIntegrity(model);
  return model;
}

const ODT_PREFIX_SPECS = Object.freeze([
  { uri: NS.office, prefix: "office" },
  { uri: NS.text, prefix: "text" },
  { uri: NS.dc, prefix: "dc" },
]);

/** 把一段单行文本编码为 ODF inline 元素（多空格用 text:s，tab 用 text:tab，保留真实空格不被 ODF 折叠）。 */
export function odfInlineTextXml(line, textPrefix) {
  const tp = textPrefix;
  const parts = String(line).match(/ +|\t|[^ \t]+/g) || [];
  let out = "";
  let offset = 0;
  for (const token of parts) {
    if (token === "\t") {
      out += `<${q(tp, "tab")}/>`;
    } else if (token[0] === " ") {
      const k = token.length;
      const isBoundary = offset === 0 || offset + k === String(line).length;
      if (isBoundary) {
        out += `<${q(tp, "s")} ${q(tp, "c")}="${k}"/>`;
      } else {
        out += " ";
        if (k > 1) out += `<${q(tp, "s")} ${q(tp, "c")}="${k - 1}"/>`;
      }
    } else {
      out += xmlEscape(token);
    }
    offset += token.length;
  }
  return out;
}

function odfParagraphsXml(text, textPrefix) {
  const lines = String(text).split("\n");
  return lines.map((line) => `<${q(textPrefix, "p")}>${odfInlineTextXml(line, textPrefix)}</${q(textPrefix, "p")}>`).join("");
}

/** 把段落纯文字中的字符下标（UTF-16 码元）映射回原文 raw XML 位置（不劈开实体或代理对）。 */
export function rawOffsetForCharOffset(doc, pEl, charOffset) {
  const segments = [];
  const collect = (node) => {
    for (const item of node.content) {
      if (item.type === "text") {
        segments.push({ rawStart: item.start, rawEnd: item.end, text: item.value, virtual: false });
      } else {
        const ch = item.node;
        if (ch.namespaceURI === NS.office && ch.localName === "annotation") continue; // 批注文字不算段落纯文字流
        if (ch.namespaceURI === NS.text) {
          if (ch.localName === "s") {
            const count = Number(ch.attrs.find((a) => a.localName === "c")?.value || 1);
            const k = Number.isInteger(count) && count > 0 && count <= 10000 ? count : 1;
            segments.push({ rawStart: ch.start, rawEnd: ch.end, text: " ".repeat(k), virtual: true });
            continue;
          }
          if (ch.localName === "tab") { segments.push({ rawStart: ch.start, rawEnd: ch.end, text: "\t", virtual: true }); continue; }
          if (ch.localName === "line-break") { segments.push({ rawStart: ch.start, rawEnd: ch.end, text: "\n", virtual: true }); continue; }
        }
        collect(ch);
      }
    }
  };
  collect(pEl);
  let total = 0;
  for (const s of segments) { s.cumStart = total; total += s.text.length; s.cumEnd = total; }
  if (!Number.isInteger(charOffset) || charOffset < 0 || charOffset > total) {
    throw new Error(`charOffset=${charOffset} 超出段落文字长度 0..${total}`);
  }
  for (const s of segments) {
    if (charOffset >= s.cumStart && charOffset <= s.cumEnd) {
      const delta = charOffset - s.cumStart;
      if (s.virtual) return delta === 0 ? s.rawStart : s.rawEnd;
      if (delta === 0) return s.rawStart;
      const raw = doc.xml.slice(s.rawStart, s.rawEnd);
      let i = 0, dcount = 0;
      while (i < raw.length && dcount < delta) {
        if (raw[i] === "&") {
          const semi = raw.indexOf(";", i + 1);
          if (semi === -1) return s.rawEnd;
          i = semi + 1;
          dcount += 1;
        } else {
          const cp = raw.codePointAt(i);
          const ch = String.fromCodePoint(cp);
          i += ch.length;
          dcount += ch.length;
        }
      }
      return s.rawStart + i;
    }
  }
  return pEl.selfClosing ? pEl.openEnd - 2 : pEl.innerEnd;
}

function bodyParagraphsOf(doc, officeText) {
  return doc.elements.filter((el) => isOdfNs(el, NS.text, "p") || isOdfNs(el, NS.text, "h"))
    .filter((el) => {
      const anc = doc.ancestors(el);
      return !anc.some((a) => isOdfNs(a, NS.office, "annotation") || isOdfNs(a, NS.text, "tracked-changes") || isOdfNs(a, NS.text, "p") || isOdfNs(a, NS.text, "h"));
    });
}

/**
 * 最小安全定位（不写临时 XML 标记、不猜当前数组下标）：
 * - 纯顶层 name：直接按当前 office:name 唯一匹配；
 * - 带 locator 或顶层 annotationId/id 时：先在不可变源快照 state.baseZip 模型上按给定字段精确 AND 找到唯一源批注，
 *   再用该源批注的原始 XML 元素切片在当前存活批注中做逐字节内容匹配（源 ann-N/index/xmlOffset 只在源快照坐标系解释一次）。
 *   当前只剩 1 条匹配即返回（批次内前序插删其它批注不影响它）；0 条（已删/本体被改）或 >1 条（有完全相同副本）一律 fail-closed。
 */
function findAnnotationOrThrow(model, op, getBaseModel) {
  if (op.locator !== undefined && op.locator !== null && (typeof op.locator !== "object" || Array.isArray(op.locator))) {
    throw new Error("ODT 批注定位的 locator 必须是对象");
  }
  const loc = op.locator && typeof op.locator === "object" ? op.locator : {};
  const topName = op.name !== undefined && op.name !== null && op.name !== "" ? String(op.name) : null;
  const topIds = [];
  for (const k of ["annotationId", "commentId", "id"]) {
    if (op[k] !== undefined && op[k] !== null) topIds.push(String(op[k]));
  }

  // 纯顶层 name 定位：office:name 在批次内稳定（未被改 name），直接按当前 name 唯一匹配。
  if (topName !== null && !Object.keys(loc).length && topIds.length === 0) {
    const matches = model.annotationRecords.filter((r) => r.name !== null && r.name === topName);
    if (matches.length !== 1) throw new Error(`ODT 批注目标匹配数为 ${matches.length}（需要唯一 name=${topName}）`);
    return matches[0];
  }

  const basePreds = [];
  if (loc.xmlOffset !== undefined && loc.xmlOffset !== null) {
    if (!Number.isInteger(loc.xmlOffset)) throw new Error("ODT locator.xmlOffset 必须是整数");
    const x = loc.xmlOffset;
    basePreds.push((r) => r.node.start === x);
  }
  if (loc.tailOffset !== undefined && loc.tailOffset !== null) {
    if (!Number.isInteger(loc.tailOffset)) throw new Error("ODT locator.tailOffset 必须是整数");
    const t = loc.tailOffset;
    basePreds.push((r) => r.node.end === t);
  }
  if (loc.annotationIndex !== undefined && loc.annotationIndex !== null) {
    if (!Number.isInteger(loc.annotationIndex)) throw new Error("ODT locator.annotationIndex 必须是整数");
    const idx = loc.annotationIndex;
    basePreds.push((r) => r.index === idx);
  }
  for (const k of ["annotationId", "id"]) {
    if (loc[k] !== undefined && loc[k] !== null) {
      const v = String(loc[k]);
      basePreds.push((r) => r.id === v);
    }
  }
  if (loc.name !== undefined && loc.name !== null && loc.name !== "") {
    const nm = String(loc.name);
    basePreds.push((r) => r.name === nm);
  }
  for (const v of topIds) {
    // 顶层 annotationId 历史上也允许传 office:name，但在源快照模型上仍要求合计后唯一命中。
    basePreds.push((r) => r.id === v || r.name === v);
  }
  if (topName !== null) basePreds.push((r) => r.name === topName);

  if (basePreds.length === 0) {
    throw new Error("ODT 批注操作必须显式指定 name / annotationId / locator（含有效定位字段）");
  }

  const baseModel = getBaseModel();
  const bCands = baseModel.annotationRecords.filter((r) => basePreds.every((fn) => fn(r)));
  if (bCands.length === 0) {
    throw new Error("ODT 旧 locator/ID 在源文档快照中找不到对应批注（不属于当前源快照或定位字段互相冲突），拒绝按当前数组下标猜测目标");
  }
  if (bCands.length > 1) {
    throw new Error(`ODT 定位条件在源快照中匹配到 ${bCands.length} 条批注（不唯一），拒绝歧义定位`);
  }

  const bRec = bCands[0];
  const rawSourceXml = baseModel.contentDoc.xml.slice(bRec.node.start, bRec.node.end);
  const curXml = model.contentDoc.xml;
  const curMatches = model.annotationRecords.filter((cur) => curXml.slice(cur.node.start, cur.node.end) === rawSourceXml);
  if (curMatches.length === 0) {
    throw new Error(`ODT 目标批注（源无名序号 ann-${bRec.index}）在本批次前序操作中已被删除或其内容已被改写，旧 locator 不再指向现存批注，拒绝猜测下标或改其它批注`);
  }
  if (curMatches.length > 1) {
    throw new Error(`ODT 当前存在 ${curMatches.length} 条与源目标 XML 完全相同的批注，无法唯一定位到旧 locator 对应哪一条，拒绝猜测（请给批注设置唯一 office:name）`);
  }
  return curMatches[0];
}

export async function applyOdtOperations(state, operations) {
  const results = [];
  let baseModelCache = null;
  // 惰性只从不可变 baseZip 建一次源快照模型；纯修订批次不触发额外解析。
  const getBaseModel = () => {
    if (!baseModelCache) baseModelCache = analyzeOdt(state.baseZip, {});
    return baseModelCache;
  };
  for (let index = 0; index < operations.length; index++) {
    const op = operations[index];
    const rawKind = normalizeOperationKind(op);
    let kind = rawKind;
    if (kind === "add_annotation") kind = "add_comment";
    if (kind === "edit_annotation") kind = "edit_comment";
    if (kind === "delete_annotation") kind = "delete_comment";
    if (kind === "accept_change") kind = "accept_revision";
    if (kind === "reject_change") kind = "reject_revision";

    const model = freshOdtModel(state);

    if (kind === "add_comment") {
      const text = validateEditText(op.text ?? op.contents, "annotation.text", { allowEmpty: true });
      const author = validateAuthor(op.author);
      const date = validateIsoDate(op.date);
      let name;
      if (op.name !== undefined && op.name !== null) {
        name = String(op.name);
        if (!/^[A-Za-z_][A-Za-z0-9._-]*$/.test(name)) throw new Error("ODT office:name 建议为 NCName 形式（字母/下划线开头，含数字 . - _）");
        if (model.annotationRecords.some((r) => r.name === name)) throw new Error(`ODT 已存在同名 office:name=${name} 的批注`);
      } else {
        let n = model.annotationRecords.length + 1;
        while (model.annotationRecords.some((r) => r.name === `ann_${n}`)) n++;
        name = `ann_${n}`;
      }

      const anchorText = op.anchorText || (typeof op.anchor === "string" ? op.anchor : (op.anchor && typeof op.anchor === "object" ? op.anchor.text : undefined));
      const position = op.position !== undefined ? String(op.position) : "after";
      if (!["before", "after"].includes(position)) throw new Error("position 只能是 before 或 after");
      const occurrence = Number.isInteger(op.occurrence) && op.occurrence > 0 ? op.occurrence : 1;

      const wrapped = withPrefixes(state.readText("content.xml"), ODT_PREFIX_SPECS, (doc, pfx) => {
        const pOffice = pfx.office, pText = pfx.text, pDc = pfx.dc;
        const frag = `<${q(pOffice, "annotation")} ${q(pOffice, "name")}="${xmlEscape(name, { attribute: true })}">`
          + `<${q(pDc, "creator")}>${xmlEscape(author)}</${q(pDc, "creator")}>`
          + `<${q(pDc, "date")}>${xmlEscape(date)}</${q(pDc, "date")}>`
          + `<${q(pText, "p")}>${odfInlineTextXml(text, pText)}</${q(pText, "p")}>`
          + `</${q(pOffice, "annotation")}>`;

        const paras = bodyParagraphsOf(doc, doc.root);
        const officeText = doc.elements.find((el) => isOdfNs(el, NS.office, "text")) || doc.root;
        const targetParas = bodyParagraphsOf(doc, officeText);
        void paras;

        let targetP = null;
        let charOffset = null;
        if (op.xmlId || (op.anchor && typeof op.anchor === "object" && op.anchor.xmlId)) {
          const xid = op.xmlId || op.anchor.xmlId;
          targetP = targetParas.find((p) => doc.attrNs(p, NS.xml, "id")?.value === xid);
          if (!targetP) throw new Error(`找不到 xml:id=${xid} 的目标段落`);
        } else if (anchorText) {
          const hits = [];
          for (const p of targetParas) {
            const t = plainOdfText(doc, p);
            let from = 0;
            while (true) {
              const at = t.indexOf(anchorText, from);
              if (at === -1) break;
              hits.push({ p, at });
              from = at + Math.max(1, anchorText.length);
            }
          }
          if (occurrence > hits.length) throw new Error(`ODT 找不到第 ${occurrence} 处锚点文本「${anchorText.slice(0, 40)}」（共 ${hits.length} 处）`);
          const hit = hits[occurrence - 1];
          targetP = hit.p;
          charOffset = position === "before" ? hit.at : hit.at + anchorText.length;
        } else {
          targetP = targetParas[targetParas.length - 1] || null;
          if (op.charOffset !== undefined) {
            if (!targetP) throw new Error("文档中没有段落可插入 charOffset 批注");
            charOffset = Number(op.charOffset);
          }
        }

        if (!targetP) {
          // 完全没有段落：在 office:text 内追加一个新 <text:p> 并在其中放置 annotation
          if (officeText.selfClosing) {
            const pFrag = `<${q(pText, "p")}>${frag}</${q(pText, "p")}>`;
            return applyXmlEdits(doc.xml, [{ start: officeText.start, end: officeText.end, text: doc.xml.slice(officeText.start, officeText.openEnd - 2) + `>${pFrag}</${officeText.qname}>` }]);
          }
          const pFrag = `<${q(pText, "p")}>${frag}</${q(pText, "p")}>`;
          return applyXmlEdits(doc.xml, [{ start: officeText.innerEnd, end: officeText.innerEnd, text: pFrag }]);
        }

        if (charOffset !== null) {
          const pos = rawOffsetForCharOffset(doc, targetP, charOffset);
          if (targetP.selfClosing) {
            const expanded = doc.xml.slice(targetP.start, targetP.openEnd - 2) + `>${frag}</${targetP.qname}>`;
            return applyXmlEdits(doc.xml, [{ start: targetP.start, end: targetP.end, text: expanded }]);
          }
          return applyXmlEdits(doc.xml, [{ start: pos, end: pos, text: frag }]);
        }

        // 默认插到目标段落末尾（保留段落收尾标签与后续 tail）
        if (targetP.selfClosing) {
          const expanded = doc.xml.slice(targetP.start, targetP.openEnd - 2) + `>${frag}</${targetP.qname}>`;
          return applyXmlEdits(doc.xml, [{ start: targetP.start, end: targetP.end, text: expanded }]);
        }
        return applyXmlEdits(doc.xml, [{ start: targetP.innerEnd, end: targetP.innerEnd, text: frag }]);
      });

      state.setXml("content.xml", wrapped.xml);
      const after = freshOdtModel(state);
      const added = after.annotationRecords.find((r) => r.name === name);
      if (!added || added.text !== text) throw new Error("ODT 新增批注后回读文本不一致，拒绝发布");
      results.push({ index, op: kind, annotationId: name, name, text, author, date });
      continue;
    }

    if (kind === "edit_comment") {
      const target = findAnnotationOrThrow(model, op, getBaseModel);
      const text = validateEditText(op.text ?? op.contents, "annotation.text", { allowEmpty: true });
      const newAuthor = op.author !== undefined ? validateAuthor(op.author) : null;
      const newDate = op.date !== undefined ? validateIsoDate(op.date) : null;

      const wrapped = withPrefixes(state.readText("content.xml"), ODT_PREFIX_SPECS, (doc, pfx) => {
        const pOffice = pfx.office, pText = pfx.text, pDc = pfx.dc;
        const annEls = doc.elements.filter((el) => isOdfNs(el, NS.office, "annotation"));
        const el = annEls[target.index];
        if (!el) throw new Error("ODT 批注定位失败（序号变化）");
        const bodyParas = el.children.filter((c) => isOdfNs(c, NS.text, "p") || isOdfNs(c, NS.text, "h"));
        const otherChildren = el.children.filter((c) => !(
          (c.namespaceURI === NS.dc && (c.localName === "creator" || c.localName === "date")) ||
          (isOdfNs(c, NS.text, "p") || isOdfNs(c, NS.text, "h"))
        ));
        if (otherChildren.length > 0) throw new Error("ODT 批注含非段落富内容，属于复杂批注正文，整次拒绝修改");
        const creatorEl = el.children.find((c) => c.namespaceURI === NS.dc && c.localName === "creator") || null;
        const dateEl = el.children.find((c) => c.namespaceURI === NS.dc && c.localName === "date") || null;
        if (bodyParas.length && ((creatorEl && creatorEl.start > bodyParas[0].start) || (dateEl && dateEl.start > bodyParas[0].start))) {
          throw new Error("ODT 批注元数据与正文段落交错，属于复杂结构，整次拒绝");
        }

        const newParas = odfParagraphsXml(text, pText);
        const edits = [];
        if (bodyParas.length > 0) {
          edits.push({ start: bodyParas[0].start, end: bodyParas[bodyParas.length - 1].end, text: newParas });
        } else {
          if (el.selfClosing) {
            const head = doc.xml.slice(el.start, el.openEnd - 2);
            // 未显式给 author/date 时不捏造 Reviewer/日期，保持原本缺失的元数据仍为 null，与下方 expectedAuthor 回读一致。
            const creatorXml = newAuthor !== null ? `<${q(pDc, "creator")}>${xmlEscape(newAuthor)}</${q(pDc, "creator")}>` : "";
            const dateXml = newDate !== null ? `<${q(pDc, "date")}>${xmlEscape(newDate)}</${q(pDc, "date")}>` : "";
            return applyXmlEdits(doc.xml, [{ start: el.start, end: el.end, text: `${head}>${creatorXml}${dateXml}${newParas}</${el.qname}>` }]);
          }
          edits.push({ start: el.innerEnd, end: el.innerEnd, text: newParas });
        }

        if (newAuthor !== null) {
          if (creatorEl) edits.push(...doc.replaceXmlInner(creatorEl, xmlEscape(newAuthor)));
          else {
            const at = dateEl ? dateEl.start : el.innerStart;
            edits.push({ start: at, end: at, text: `<${q(pDc, "creator")}>${xmlEscape(newAuthor)}</${q(pDc, "creator")}>` });
          }
        }
        if (newDate !== null) {
          if (dateEl) edits.push(...doc.replaceXmlInner(dateEl, xmlEscape(newDate)));
          else {
            const at = creatorEl ? creatorEl.end : el.innerStart;
            edits.push({ start: at, end: at, text: `<${q(pDc, "date")}>${xmlEscape(newDate)}</${q(pDc, "date")}>` });
          }
        }
        void pOffice;
        return applyXmlEdits(doc.xml, edits);
      });
      state.setXml("content.xml", wrapped.xml);
      const after = freshOdtModel(state);
      const updated = after.annotationRecords[target.index];
      const expectedAuthor = newAuthor !== null ? newAuthor : target.author;
      if (!updated || updated.text !== text) throw new Error(`ODT 批注编辑后正文回读不符（期望 ${JSON.stringify(text)}，实际 ${updated && updated.text}）`);
      if ((expectedAuthor ?? null) !== (updated.author ?? null)) throw new Error("ODT 批注 author 回读不符（作者被混进正文或未更新）");
      results.push({ index, op: kind, annotationId: target.id, text });
      continue;
    }

    if (kind === "delete_comment") {
      const target = findAnnotationOrThrow(model, op, getBaseModel);
      const xml = model.contentDoc.xml;
      const edits = [{ start: target.node.start, end: target.node.end, text: "" }];
      if (target.endNode) edits.push({ start: target.endNode.start, end: target.endNode.end, text: "" });
      state.setXml("content.xml", applyXmlEdits(xml, edits));
      freshOdtModel(state); // 立即跑完整性
      results.push({ index, op: kind, deletedAnnotationId: target.id });
      continue;
    }

    if (kind === "accept_revision" || kind === "reject_revision") {
      const accept = kind === "accept_revision";
      const rawIds = Array.isArray(op.changeIds || op.revisionIds)
        ? (op.changeIds || op.revisionIds).map(String)
        : [op.changeId ?? op.revisionId ?? op.id ?? op.locator?.changeId ?? op.locator?.revisionId].filter((x) => x !== undefined && x !== null).map(String);
      if (rawIds.length === 0) throw new Error(`${kind} 必须显式指定 changeId / revisionId`);
      if (rawIds.length > 100) throw new Error("单次 ODT 修订操作最多 100 个 changeId");

      const targetRegions = new Map();
      for (const rawId of rawIds) {
        let r = model.regionById.get(rawId) || model.changedRegions.find((x) => `change:${x.rawId}` === rawId || `change:${x.rawId}` === `change:${rawId}`);
        if (!r && rawId.startsWith("change:")) r = model.regionById.get(rawId.slice(7));
        if (!r) throw new Error(`找不到 ODT changed-region：${rawId}`);
        if (r.kind === "formatChange" || !r.kindEl) throw new Error(`ODT 修订 ${rawId} 是 format-change 或未知类型，不支持安全接受/拒绝（复杂修订整次拒绝）`);
        targetRegions.set(r.rawId, r);
      }

      const xml = model.contentDoc.xml;
      const edits = [];
      for (const r of targetRegions.values()) {
        if (r.kind === "insertion") {
          const pairs = model.insertionRanges.filter((p) => p.id === r.rawId);
          if (pairs.length === 0) throw new Error(`插入修订 ${r.rawId} 没有可配对的正文 change-start/end`);
          for (const p of pairs) {
            edits.push({
              start: p.startNode.start,
              end: p.endNode.end,
              text: accept ? xml.slice(p.startNode.end, p.endNode.start) : "",
            });
          }
        } else if (r.kind === "deletion") {
          const markers = model.bodyMarkers.filter((m) => m.kind === "change" && m.changeId === r.rawId);
          if (markers.length === 0) throw new Error(`删除修订 ${r.rawId} 在正文中没有 <text:change> 占位标记`);
          // 检查恢复载荷是否含块级元素而占位却在 inline 段落内（会导致 <text:p> 嵌套非法结构）
          if (!accept) {
            const wrapDoc = parseXmlSafe(wrapOdfFragment(model.contentDoc, r.payloadXml));
            const hasBlock = wrapDoc.elements.some((el) => el !== wrapDoc.root && ((el.namespaceURI === NS.text && (el.localName === "p" || el.localName === "h")) || el.localName === "table"));
            if (hasBlock) {
              for (const m of markers) {
                const parent = m.el.parent;
                if (parent && parent.namespaceURI === NS.text && ["p", "h", "span", "a"].includes(parent.localName)) {
                  throw new Error(`删除修订 ${r.rawId} 含块级删除内容而占位在段内，属于复杂块级修订，整次拒绝`);
                }
              }
            }
          }
          for (const m of markers) {
            edits.push({ start: m.el.start, end: m.el.end, text: accept ? "" : r.payloadXml });
          }
        }
        // 删除 tracked-changes 中对应的 changed-region 元数据节点（change-info 与正文一起从元数据区移除）
        edits.push({ start: r.region.start, end: r.region.end, text: "" });
      }

      state.setXml("content.xml", applyXmlEdits(xml, edits));
      const after = freshOdtModel(state); // assertOdtReviewIntegrity：无残留 change-id 引用、无 changed-region 孤儿
      results.push({
        index,
        op: kind,
        handledChangeIds: [...targetRegions.keys()],
        remainingTrackedChanges: after.changedRegions.length,
      });
      continue;
    }

    throw new Error(`ODT 不支持 operation 类型：${rawKind}`);
  }
  return results;
}

function plainCreator(doc, el) {
  let s = "";
  for (const i of el.content) if (i.type === "text") s += i.value;
  return s;
}

function wrapOdfFragment(doc, innerXml) {
  const nsAttrs = doc.root.attrs.filter((a) => a.qname === "xmlns" || a.qname.startsWith("xmlns:")).map((a) => doc.xml.slice(a.start, a.end)).join(" ");
  return `<zod-wrap ${nsAttrs}>${innerXml}</zod-wrap>`;
}

export function odtSemanticSignature(model) {
  const annotations = model.annotationRecords.map((r) => ({
    name: r.name,
    text: r.text,
    author: r.author,
    date: r.date,
    tail: r.tail,
    hasRangeEnd: Boolean(r.endNode),
  }));
  const revisions = model.changedRegions.map((r) => ({
    id: r.rawId,
    kind: r.kind,
    author: r.author ?? null,
    date: r.date ?? null,
    comment: r.comment ?? null,
    deletedText: r.kind === "deletion" ? r.deletedText : null,
  })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return { annotations, revisions, views: { ...model.views } };
}
