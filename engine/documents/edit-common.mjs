// 内存编辑状态（ZIP 条目只通过 setXml/setBuffer 改，自动精确追踪 touched）+ overlay ZIP（给当前状态实时跑 openOpc/analyze*）+ XML 局部拼接助手。

import { parseXmlSafe, applyXmlEdits, xmlEscape, ensureNamespacePrefix, insertIntoRoot } from "./xml-safe.mjs";
import { CT, NS, RT, addInternalRelationship, ensureContentTypeOverride, ensureDefaultContentType, newRelationshipsXml, relsPathForSource } from "./opc.mjs";

export const MAX_OPERATIONS_PER_CALL = 50;
export const MAX_EDIT_TEXT_CHARS = 32768;

export function validateEditText(value, label = "text", { allowEmpty = false } = {}) {
  if (typeof value !== "string") throw new Error(`${label} 必须是字符串`);
  const clean = value.toWellFormed().replace(/\r\n?/g, "\n");
  if (!allowEmpty && clean.length === 0) throw new Error(`${label} 不能为空`);
  if (clean.length > MAX_EDIT_TEXT_CHARS) throw new Error(`${label} 超长（上限 ${MAX_EDIT_TEXT_CHARS} 字符）`);
  xmlEscape(clean); // 同时做 XML Char / 控制字符检查（抛 XmlSafeError）
  return clean;
}

export function validateAuthor(value, fallback = "Reviewer") {
  const v = value === undefined || value === null ? fallback : String(value);
  return validateEditText(v, "author");
}

export function validateIsoDate(value, fallbackNow = true) {
  if (value === undefined || value === null || value === "") {
    if (!fallbackNow) return null;
    return new Date().toISOString();
  }
  const s = String(value);
  if (s.length > 80 || /[\0-\x1f<>]/.test(s)) throw new Error("date 格式过长或含非法字符");
  // 允许 ISO 日期/时间或简单日期串，不做时区猜测改写。
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) {
    throw new Error(`date 不是可识别的 ISO 日期/时间：${s}`);
  }
  return s;
}

export function defaultInitials(name) {
  const parts = String(name || "Reviewer").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).slice(0, 4).toUpperCase();
  const s = (parts[0] || "R").replace(/[^\p{L}\p{N}]/gu, "");
  return (s.slice(0, 3) || "Rev").toUpperCase();
}

/** 当前内存编辑状态覆盖在 baseZip 上的只读 ZIP 视图（供 openOpc / analyze* 随时取最新字节）。 */
export function createOverlayZip(baseZip, working) {
  const allNames = () => {
    const set = new Set(baseZip.names);
    for (const k of working.keys()) set.add(k);
    return [...set].filter((n) => !working.has(n) || working.get(n) !== null);
  };
  const namesList = allNames();
  const getBuf = (name) => {
    if (working.has(name)) {
      const v = working.get(name);
      if (v === null || v === undefined) return null;
      return Buffer.isBuffer(v) ? v : Buffer.from(v, "utf8");
    }
    return baseZip.read(name);
  };
  return {
    get names() { return allNames(); },
    get sorted() {
      // mimetype 永远不会被 working 改动，原物理顺序前加即可（新增条目排在末尾）
      const baseNames = new Set(baseZip.sorted.map((r) => r.name));
      return [
        ...baseZip.sorted.filter((r) => !working.has(r.name) || working.get(r.name) !== null).map((r) => ({ ...r, name: r.name })),
        ...[...working.keys()].filter((k) => !baseNames.has(k) && working.get(k) !== null).map((k) => ({ name: k, method: 8, size: getBuf(k).length, isDirectory: false })),
      ];
    },
    hasFile(name) { return namesList.includes(name); },
    has(name) { return namesList.includes(name); },
    get(name) {
      if (!namesList.includes(name)) return null;
      const b = getBuf(name);
      return { name, method: name === "mimetype" ? 0 : 8, size: b ? b.length : 0, data: b || Buffer.alloc(0) };
    },
    read(name) { return getBuf(name); },
    readText(name) {
      if (!namesList.includes(name)) return null;
      if (working.has(name)) {
        const v = working.get(name);
        return typeof v === "string" ? v : v.toString("utf8");
      }
      return baseZip.readText(name);
    },
  };
}

/** 内存工作区：touched 精确等于解压后字节与源不同的条目集合。 */
export function createWorkingState(baseZip) {
  const working = new Map(); // name -> string|Buffer（与 base 解压字节不同）
  const touched = new Set();
  const touchedXml = new Set(); // 需要按 XML 安全复核的条目

  const getBuf = (name) => {
    if (working.has(name)) {
      const v = working.get(name);
      return Buffer.isBuffer(v) ? Buffer.from(v) : Buffer.from(v, "utf8");
    }
    return baseZip.read(name);
  };

  const refreshTouched = (name) => {
    const cur = getBuf(name);
    const orig = baseZip.read(name);
    if (orig !== null && cur !== null && orig.equals(cur)) {
      working.delete(name);
      touched.delete(name);
    } else {
      touched.add(name);
    }
  };

  return {
    baseZip,
    working,
    touched,
    createOverlay() { return createOverlayZip(baseZip, working); },
    touchedXml,
    getBuf,
    readText(name) {
      if (working.has(name)) {
        const v = working.get(name);
        return typeof v === "string" ? v : v.toString("utf8");
      }
      return baseZip.readText(name);
    },
    hasFile(name) {
      return working.has(name) ? working.get(name) !== null : baseZip.hasFile(name);
    },
    setXml(part, xmlText) {
      if (typeof xmlText !== "string") throw new Error(`内部错误：${part} XML 不是字符串`);
      parseXmlSafe(xmlText); // 每次写入立即验证良构（禁 DTD/单根/前缀/Char）
      working.set(part, xmlText);
      touchedXml.add(part);
      refreshTouched(part);
    },
    setRaw(part, buf) {
      working.set(part, Buffer.from(buf));
      refreshTouched(part);
    },
    getXmlDoc(part) {
      const text = this.readText(part);
      if (text === null || text === undefined) throw new Error(`部件不存在：${part}`);
      return parseXmlSafe(text);
    },
    ensureCtOverride(part, contentType) {
      const ctPath = "[Content_Types].xml";
      const cur = this.readText(ctPath);
      const next = ensureContentTypeOverride(cur, part, contentType);
      if (next !== cur) this.setXml(ctPath, next);
    },
    ensureRelsDefaultCt() {
      const ctPath = "[Content_Types].xml";
      const cur = this.readText(ctPath);
      const next = ensureDefaultContentType(cur, "rels", CT.rels);
      if (next !== cur) this.setXml(ctPath, next);
    },
    ensureRel(sourcePart, type, targetPart, opts = {}) {
      const relsPath = opts.relsPath || relsPathForSource(sourcePart);
      const existed = this.hasFile(relsPath);
      const cur = existed ? this.readText(relsPath) : newRelationshipsXml([]);
      const res = addInternalRelationship(cur, relsPath, { type, targetPart, id: opts.id || null });
      if (!existed || res.xml !== cur) {
        if (!existed) this.ensureRelsDefaultCt();
        this.setXml(relsPath, res.xml);
      }
      return { relsPath, id: res.id, target: res.target, existed: res.existed };
    },
    buildZipBuffer(storeNames = ["mimetype"]) {
      const map = new Map();
      for (const [name, value] of working) map.set(name, typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value));
      return baseZip.rewrite(map, { storeNames });
    },
  };
}

/** 确保一组命名空间前缀在根上声明；先应用声明再 re-parse，然后用最新 doc 调 fn(doc, prefixes)。 */
export function withPrefixes(xmlText, specs, fn) {
  const doc = parseXmlSafe(xmlText);
  const prefixes = {};
  const edits = [];
  for (const spec of specs) {
    const info = ensureNamespacePrefix(doc, spec.uri, spec.prefix);
    prefixes[spec.prefix] = info.prefix;
    for (const e of info.edits) edits.push(e);
  }
  const nextXml = edits.length ? applyXmlEdits(xmlText, edits) : xmlText;
  const freshDoc = edits.length ? parseXmlSafe(nextXml) : doc;
  if (typeof fn !== "function") return { xml: nextXml, doc: freshDoc, prefixes };
  const produced = fn(freshDoc, prefixes);
  const resultXml = typeof produced === "string" ? produced : produced && typeof produced.xml === "string" ? produced.xml : null;
  if (resultXml === null) throw new Error("withPrefixes 回调必须返回新的 XML 字符串");
  return { xml: resultXml, doc: parseXmlSafe(resultXml), prefixes };
}

/** 对未限定（无命名空间）属性做局部替换/新增：updates 为 { local: value|null }（null 删除属性）。 */
export function setUnqualifiedAttrs(xmlText, node, attrsObj) {
  const doc = parseXmlSafe(xmlText);
  const edits = [];
  const additions = [];
  for (const [local, value] of Object.entries(attrsObj)) {
    const existing = node.attrs.find((a) => a.qname === local && a.namespaceURI === "");
    if (value === null) {
      if (existing) {
        // 连同前导空白一起删，避免留下多余空格；其他字节不动
        let s = existing.start;
        while (s > node.start && /[ \t\r\n]/.test(xmlText[s - 1])) s--;
        edits.push({ start: s, end: existing.end, text: "" });
      }
      continue;
    }
    const qname = existing ? existing.qname : local;
    const one = parseXmlSafe; void one;
    if (existing) {
      edits.push(...doc.setXmlAttrs(node, [{ qname, value: String(value) }]));
    } else {
      additions.push(`${qname}="${xmlEscape(String(value), { attribute: true })}"`);
    }
  }
  if (additions.length) {
    const at = node.selfClosing ? node.openEnd - 2 : node.openEnd - 1;
    edits.push({ start: at, end: at, text: ` ${additions.join(" ")}` });
  }
  return applyXmlEdits(xmlText, edits);
}

export function replaceInner(xmlText, node, innerXml) {
  const doc = parseXmlSafe(xmlText);
  return applyXmlEdits(xmlText, doc.replaceXmlInner(node, innerXml));
}

export function appendRootChild(xmlText, fragmentXml) {
  const doc = parseXmlSafe(xmlText);
  return insertIntoRoot(doc, fragmentXml, "end");
}

export function removeNodes(xmlText, nodes) {
  const edits = nodes.map((n) => ({ start: n.start, end: n.end, text: "" }));
  return applyXmlEdits(xmlText, edits);
}

export function elementTag(doc, nsUri, local, preferredPrefix) {
  // 默认命名空间正好是该 URI 时可写无前缀元素名；否则用已声明前缀，必要时在根上新增前缀（调用方通过 withPrefixes 预绑定更稳）。
  if (doc.resolvePrefix(doc.root, "") === nsUri && !preferredPrefix) return local;
  const info = ensureNamespacePrefix(doc, nsUri, preferredPrefix || "ns0");
  return { local: preferredPrefix ? (info.edits.length === 0 ? `${info.prefix}:${local}` : `${info.prefix}:${local}`) : local, rootEdits: info.edits, prefix: info.prefix };
}

export function qualifyElement(doc, nsUri, local, preferredPrefix) {
  if (!preferredPrefix && doc.resolvePrefix(doc.root, "") === nsUri) return { qname: local, prefix: "", rootEdits: [] };
  const info = ensureNamespacePrefix(doc, nsUri, preferredPrefix || "ns");
  return { qname: `${info.prefix}:${local}`, prefix: info.prefix, rootEdits: info.edits };
}

export const REL_COMMENT_CT = Object.freeze({
  docx: CT.docxComments,
  xlsx: CT.xlsxComments,
  pptx: CT.pptxComments,
});

export { NS, RT, CT, relsPathForSource };
