// 安全 XML 解析与「带偏移局部拼接」（纯 Node，不引外部解析器，不解析 DTD/外部实体）。
//
// 硬约束：
// - 禁 DTD / ENTITY / 外部实体 / 条件段；只认 XML 1.0 + UTF-8（可无 BOM），严格 UTF-8 解码与 XML Char 范围；
// - 单根元素、配对闭合、无未绑定命名空间前缀、无重复属性（qname 与展开后的 {namespaceURI, localName} 两重检查）；
// - 深度 / 节点 / 属性 / 属性值长度 / 名字长度 / 单文件字节预算；
// - 所有节点与属性都记录字符偏移 [start, end)，未改 span 通过切片原样拼回（规范 UTF-8 下逐字节不变）；
// - 输出字符串先查 XML Char（拒绝孤立代理），replaceXmlInner / applyXmlEdits 对重叠编辑抛错，绝不半拼接。

export const XML_NS = "http://www.w3.org/XML/1998/namespace";
export const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

export const DEFAULT_XML_LIMITS = Object.freeze({
  maxBytes: 32 * 1024 * 1024,
  maxDepth: 256,
  maxNodes: 500000,
  maxAttributes: 1000000,
  maxAttrsPerElement: 256,
  maxAttributeLength: 262144,
  maxNameLength: 256,
  maxTextLength: 32 * 1024 * 1024,
});

export class XmlSafeError extends Error {
  constructor(message, code = "xml_unsafe", offset = null) {
    super(message);
    this.name = "XmlSafeError";
    this.code = code;
    this.offset = offset;
  }
}

const fail = (message, code = "xml_unsafe", offset = null) => {
  throw new XmlSafeError(message, code, offset);
};

/** XML 1.0 第五版 Char 合法码点（同时挡住孤立代理，因为 D800-DFFF 不在范围内）。 */
export function isXmlCharCode(code) {
  return code === 0x9 || code === 0xa || code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff);
}

export function assertValidXmlChars(text, what = "XML 文本") {
  if (typeof text !== "string") fail(`${what}必须是字符串`, "bad_xml_type");
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (!isXmlCharCode(cp)) {
      fail(`${what}含非法 XML 字符或孤立代理（U+${cp.toString(16).toUpperCase()}）`, "invalid_xml_char");
    }
  }
  return text;
}

export function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) i++;
      else return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/** 不丢孤立代理地截到 max 个 UTF-16 码元（结果仍以完整码点结尾）。 */
export function sliceWellFormed(text, max) {
  const s = String(text ?? "").toWellFormed();
  if (max <= 0) return "";
  if (s.length <= max) return s;
  let end = max;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return s.slice(0, end);
}

function isNameStartCode(cp) {
  return cp === 0x3a || cp === 0x5f || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) ||
    (cp >= 0xc0 && cp <= 0xd6) || (cp >= 0xd8 && cp <= 0xf6) || (cp >= 0xf8 && cp <= 0x2ff) ||
    (cp >= 0x370 && cp <= 0x37d) || (cp >= 0x37f && cp <= 0x1fff) || (cp >= 0x200c && cp <= 0x200d) ||
    (cp >= 0x2070 && cp <= 0x218f) || (cp >= 0x2c00 && cp <= 0x2fef) || (cp >= 0x3001 && cp <= 0xd7ff) ||
    (cp >= 0xf900 && cp <= 0xfdcf) || (cp >= 0xfdf0 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0xeffff);
}

function isNameCode(cp) {
  return isNameStartCode(cp) || cp === 0x2d || cp === 0x2e || (cp >= 0x30 && cp <= 0x39) ||
    cp === 0xb7 || (cp >= 0x300 && cp <= 0x36f) || (cp >= 0x203f && cp <= 0x2040);
}

const isSpaceCode = (code) => code === 0x20 || code === 0x9 || code === 0xa || code === 0xd;

export function isValidNcName(name) {
  if (typeof name !== "string" || name.length === 0 || name.includes(":")) return false;
  let first = true;
  for (const ch of name) {
    const cp = ch.codePointAt(0);
    if (first ? !isNameStartCode(cp) || cp === 0x3a : !isNameCode(cp)) return false;
    first = false;
  }
  return true;
}

export function isValidQName(name) {
  if (typeof name !== "string" || name.length === 0) return false;
  const parts = name.split(":");
  if (parts.length === 1) return isValidNcName(parts[0]);
  if (parts.length === 2) return isValidNcName(parts[0]) && isValidNcName(parts[1]);
  return false;
}

const PREDEFINED = Object.freeze({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" });

export function decodeXmlEntities(text, offset = 0) {
  if (!text.includes("&")) return text;
  let out = "";
  let at = 0;
  while (at < text.length) {
    const amp = text.indexOf("&", at);
    if (amp === -1) {
      out += text.slice(at);
      break;
    }
    out += text.slice(at, amp);
    const semi = text.indexOf(";", amp + 1);
    if (semi === -1 || semi - amp > 32) fail(`实体引用缺少分号或过长（偏移 ${offset + amp}）`, "bad_entity", offset + amp);
    const body = text.slice(amp + 1, semi);
    if (/[\s<&]/.test(body)) fail(`非法实体引用 &${body};（偏移 ${offset + amp}）`, "bad_entity", offset + amp);
    if (body[0] === "#") {
      const hex = body[1] === "x";
      const digits = hex ? body.slice(2) : body.slice(1);
      if (hex ? !/^[0-9a-fA-F]{1,6}$/.test(digits) : !/^[0-9]{1,7}$/.test(digits)) {
        fail(`非法数字字符引用 &${body};（偏移 ${offset + amp}）`, "bad_char_ref", offset + amp);
      }
      const code = parseInt(digits, hex ? 16 : 10);
      if (!isXmlCharCode(code)) fail(`数字引用指向非法 XML 字符 U+${code.toString(16)}（偏移 ${offset + amp}）`, "bad_char_ref", offset + amp);
      out += String.fromCodePoint(code);
    } else {
      if (!Object.hasOwn(PREDEFINED, body)) {
        fail(`未知或 DTD 自定义实体 &${body};（禁止 DTD，偏移 ${offset + amp}）`, "unknown_entity", offset + amp);
      }
      out += PREDEFINED[body];
    }
    at = semi + 1;
  }
  return out;
}

export function xmlEscape(text, { attribute = false } = {}) {
  const s = String(text ?? "");
  assertValidXmlChars(s, "待写入 XML 的值");
  let out = s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/\r/g, "&#13;");
  if (attribute) {
    out = out.replaceAll('"', "&quot;").replace(/\n/g, "&#10;").replace(/\t/g, "&#9;");
  }
  return out;
}

function limitsWith(overrides) {
  const out = { ...DEFAULT_XML_LIMITS };
  for (const key of Object.keys(DEFAULT_XML_LIMITS)) {
    if (overrides && overrides[key] !== undefined) {
      const value = Number(overrides[key]);
      if (!Number.isFinite(value) || value <= 0) fail(`非法 XML 预算 ${key}`, "bad_limit");
      out[key] = value;
    }
  }
  return out;
}

function parseXmlDecl(declRaw, start) {
  // declRaw 是 <?xml ... ?> 整段
  const inner = declRaw.slice(5, -2);
  let at = 0;
  const attrs = [];
  while (at < inner.length) {
    const spaceStart = at;
    while (at < inner.length && isSpaceCode(inner.charCodeAt(at))) at++;
    if (at >= inner.length) break;
    if (at === spaceStart) fail("XML 声明属性之间必须有空白", "bad_xml_decl", start + 5 + at);
    const nameStart = at;
    while (at < inner.length && isNameCode(inner.charCodeAt(at))) at++;
    const name = inner.slice(nameStart, at);
    while (at < inner.length && isSpaceCode(inner.charCodeAt(at))) at++;
    if (inner[at] !== "=") fail("XML 声明属性缺少 =", "bad_xml_decl", start + 5 + at);
    at++;
    while (at < inner.length && isSpaceCode(inner.charCodeAt(at))) at++;
    const q = inner[at];
    if (q !== '"' && q !== "'") fail("XML 声明属性值未加引号", "bad_xml_decl", start + 5 + at);
    const endQ = inner.indexOf(q, at + 1);
    if (endQ === -1) fail("XML 声明属性值未闭合", "bad_xml_decl", start + 5 + at);
    attrs.push([name, inner.slice(at + 1, endQ)]);
    at = endQ + 1;
  }
  const expectedOrder = ["version", "encoding", "standalone"];
  let lastOrder = -1;
  const values = {};
  for (const [k, v] of attrs) {
    const idx = expectedOrder.indexOf(k);
    if (idx === -1 || idx <= lastOrder) fail(`XML 声明属性顺序或名称非法：${k}`, "bad_xml_decl", start);
    lastOrder = idx;
    values[k] = v;
  }
  if (values.version !== "1.0") fail(`只支持 XML 1.0，不支持版本 ${values.version ?? "缺失"}`, "unsupported_xml_version", start);
  if (values.encoding !== undefined && values.encoding.toLowerCase() !== "utf-8") {
    fail(`XML 编码只接受 UTF-8（收到 ${values.encoding}）`, "unsupported_xml_encoding", start);
  }
  if (values.standalone !== undefined && values.standalone !== "yes" && values.standalone !== "no") {
    fail("XML standalone 只能是 yes 或 no", "bad_xml_decl", start);
  }
}

function lookupNs(frame, prefix) {
  let cur = frame;
  while (cur) {
    if (cur.decls.has(prefix)) return cur.decls.get(prefix);
    cur = cur.parent;
  }
  return undefined;
}

/** 解析 XML 为带精确偏移的树（name 字段为 qname，另含 localName / namespaceURI / attrs / content）。 */
export function parseXmlSafe(input, limitOverrides = {}) {
  const limits = limitsWith(limitOverrides);
  let bom = false;
  let xml;
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    if (buf.length > limits.maxBytes) fail(`XML 超过字节预算（${buf.length} > ${limits.maxBytes}）`, "xml_too_large");
    if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
      fail("不接受 UTF-16 XML（只接受 UTF-8）", "unsupported_xml_encoding");
    }
    let slice = buf;
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      bom = true;
      slice = buf.subarray(3);
    }
    try {
      xml = new TextDecoder("utf-8", { fatal: true }).decode(slice);
    } catch {
      fail("XML 不是合法 UTF-8 字节流", "bad_xml_encoding");
    }
  } else if (typeof input === "string") {
    xml = input;
    if (xml.charCodeAt(0) === 0xfeff) {
      bom = true;
      xml = xml.slice(1);
    }
  } else {
    fail("parseXmlSafe 只接受字符串或 Buffer", "bad_xml_input");
  }

  assertValidXmlChars(xml, "XML");
  if (Buffer.byteLength(xml, "utf8") > limits.maxBytes) fail("XML 字符串超过字节预算", "xml_too_large");
  // DOCTYPE / ENTITY 快速显式诊断（真正拒绝在扫描器 < ! 分支里，CDATA 内的字面字符串不误伤）。

  const len = xml.length;
  const stack = [];
  const elements = [];
  let root = null;
  let rootCount = 0;
  let attrTotal = 0;
  let nodeCount = 0;
  let pos = 0;
  const initialFrame = { decls: new Map([["xml", XML_NS]]), parent: null };

  const makeNode = (qname, localPrefix, localName, namespaceURI, attrs, start, openEnd, selfClosing, frame) => {
    if (++nodeCount > limits.maxNodes) fail(`XML 节点数超过预算 ${limits.maxNodes}`, "too_many_nodes", start);
    const parent = stack.length ? stack[stack.length - 1].node : null;
    const node = {
      index: elements.length,
      qname,
      name: qname,
      prefix: localPrefix,
      localName,
      namespaceURI,
      uri: namespaceURI,
      attrs,
      attrMap: Object.create(null),
      parent,
      children: [],
      content: [],
      start,
      openEnd,
      closeStart: selfClosing ? openEnd : null,
      innerStart: openEnd,
      innerEnd: selfClosing ? openEnd : null,
      end: selfClosing ? openEnd : null,
      selfClosing,
      frame,
    };
    for (const a of attrs) node.attrMap[a.qname] = a.value;
    elements.push(node);
    if (parent) {
      parent.children.push(node);
      parent.content.push({ type: "element", node });
    }
    return node;
  };

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) {
      handleText(pos, len, false);
      pos = len;
      break;
    }
    if (lt > pos) handleText(pos, lt, false);
    pos = lt;

    if (xml.startsWith("<!--", pos)) {
      const stop = xml.indexOf("-->", pos + 4);
      if (stop === -1) fail("XML 注释未闭合", "unclosed_comment", pos);
      const body = xml.slice(pos + 4, stop);
      if (body.includes("--") || body.endsWith("-")) fail("XML 注释内含非法连续连字符 --", "bad_comment", pos);
      pos = stop + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", pos)) {
      if (stack.length === 0) fail("根元素外不允许 CDATA", "cdata_outside_root", pos);
      const stop = xml.indexOf("]]>", pos + 9);
      if (stop === -1) fail("CDATA 段未闭合", "unclosed_cdata", pos);
      const innerRaw = xml.slice(pos + 9, stop);
      if (innerRaw.length > limits.maxTextLength) fail("CDATA 文本超过长度预算", "text_too_long", pos);
      const value = innerRaw.replace(/\r\n?/g, "\n");
      stack[stack.length - 1].node.content.push({ type: "text", value, raw: innerRaw, start: pos + 9, end: stop, cdata: true });
      pos = stop + 3;
      continue;
    }
    if (xml.startsWith("<!", pos)) {
      fail("禁止 DTD / DOCTYPE / ENTITY / 条件段等 <! 声明（防 XXE）", "dtd_forbidden", pos);
    }
    if (xml.startsWith("<?", pos)) {
      const stop = xml.indexOf("?>", pos + 2);
      if (stop === -1) fail("处理指令未闭合", "unclosed_pi", pos);
      const piRaw = xml.slice(pos, stop + 2);
      let targetEnd = pos + 2;
      while (targetEnd < stop && isNameCode(xml.charCodeAt(targetEnd))) targetEnd++;
      const target = xml.slice(pos + 2, targetEnd);
      if (!isValidNcName(target)) fail(`处理指令 target 非法：${target}`, "bad_pi", pos);
      if (target.toLowerCase() === "xml") {
        if (target !== "xml" || pos !== 0 || targetEnd >= stop && !isSpaceCode(xml.charCodeAt(targetEnd))) {
          fail("非法的 xml 处理指令或声明位置不对", "bad_xml_decl", pos);
        }
        if (pos !== 0 || stack.length !== 0 || root !== null) fail("XML 声明只能出现在文件最开头", "bad_xml_decl", pos);
        if (!isSpaceCode(xml.charCodeAt(targetEnd))) fail("XML 声明格式错误", "bad_xml_decl", pos);
        parseXmlDecl(piRaw, pos);
      } else if (targetEnd < stop && !isSpaceCode(xml.charCodeAt(targetEnd))) {
        fail("处理指令 target 后必须是空白", "bad_pi", pos);
      }
      pos = stop + 2;
      continue;
    }
    if (xml.startsWith("</", pos)) {
      let nameEnd = pos + 2;
      while (nameEnd < len && isNameCode(xml.charCodeAt(nameEnd))) nameEnd++;
      const qname = xml.slice(pos + 2, nameEnd);
      if (!isValidQName(qname)) fail(`闭合标签名非法：${qname}`, "bad_tag_name", pos);
      let cursor = nameEnd;
      while (cursor < len && isSpaceCode(xml.charCodeAt(cursor))) cursor++;
      if (xml[cursor] !== ">") fail(`闭合标签 </${qname}> 格式非法`, "bad_close_tag", pos);
      if (stack.length === 0) fail(`没有对应开始标签的闭合标签 </${qname}>`, "mismatched_close", pos);
      const top = stack[stack.length - 1];
      if (top.node.qname !== qname) {
        fail(`闭合标签不匹配：期望 </${top.node.qname}>，实际 </${qname}>`, "mismatched_close", pos);
      }
      stack.pop();
      top.node.closeStart = pos;
      top.node.innerEnd = pos;
      top.node.end = cursor + 1;
      pos = cursor + 1;
      continue;
    }

    // 开始标签
    let nameEnd = pos + 1;
    if (nameEnd >= len || !isNameStartCode(xml.charCodeAt(nameEnd))) fail("标签名起始字符非法", "bad_tag_name", pos);
    while (nameEnd < len && isNameCode(xml.charCodeAt(nameEnd))) nameEnd++;
    const qname = xml.slice(pos + 1, nameEnd);
    if (nameEnd - pos - 1 > limits.maxNameLength || !isValidQName(qname)) fail(`标签名非法或超长：${qname}`, "bad_tag_name", pos);
    const split = qname.indexOf(":");
    const localPrefix = split === -1 ? "" : qname.slice(0, split);
    const localName = split === -1 ? qname : qname.slice(split + 1);
    if (localPrefix === "xmlns") fail("元素不能使用 xmlns 前缀", "reserved_prefix", pos);

    const rawAttrs = [];
    const qnameSeen = new Set();
    let cursor = nameEnd;
    let selfClosing = false;
    let openEnd = -1;
    while (cursor < len) {
      const spaceStart = cursor;
      while (cursor < len && isSpaceCode(xml.charCodeAt(cursor))) cursor++;
      if (cursor >= len) fail(`标签 <${qname}> 未闭合`, "unclosed_tag", pos);
      if (xml[cursor] === ">") {
        openEnd = cursor + 1;
        selfClosing = false;
        break;
      }
      if (xml[cursor] === "/") {
        if (xml[cursor + 1] !== ">") fail(`标签 <${qname}> 的 /> 中含空格或非法字符`, "bad_tag_end", cursor);
        openEnd = cursor + 2;
        selfClosing = true;
        break;
      }
      const aStart = cursor;
      if (cursor === spaceStart) fail(`标签 <${qname}> 的属性之间必须有空白`, "attr_requires_space", cursor);
      if (!isNameStartCode(xml.charCodeAt(cursor))) fail(`标签 <${qname}> 属性名非法`, "bad_attr_name", cursor);
      while (cursor < len && isNameCode(xml.charCodeAt(cursor))) cursor++;
      const aQName = xml.slice(aStart, cursor);
      if (cursor - aStart > limits.maxNameLength || !isValidQName(aQName)) fail(`属性名非法或超长：${aQName}`, "bad_attr_name", aStart);
      if (qnameSeen.has(aQName)) fail(`重复属性 ${aQName}`, "duplicate_attribute", aStart);
      qnameSeen.add(aQName);
      if (rawAttrs.length >= limits.maxAttrsPerElement) fail(`单元素属性数超过预算 ${limits.maxAttrsPerElement}`, "too_many_attrs", pos);
      if (++attrTotal > limits.maxAttributes) fail(`XML 属性总数超过预算 ${limits.maxAttributes}`, "too_many_attributes", pos);
      while (cursor < len && isSpaceCode(xml.charCodeAt(cursor))) cursor++;
      if (xml[cursor] !== "=") fail(`属性 ${aQName} 缺少 =`, "bad_attr_syntax", aStart);
      cursor++;
      while (cursor < len && isSpaceCode(xml.charCodeAt(cursor))) cursor++;
      const quote = xml[cursor];
      if (quote !== '"' && quote !== "'") fail(`属性 ${aQName} 的值未加引号`, "unquoted_attr", aStart);
      const valueStart = cursor + 1;
      let valueEnd = valueStart;
      while (valueEnd < len && xml[valueEnd] !== quote) {
        if (xml[valueEnd] === "<") fail(`属性 ${aQName} 值中含未转义的 <`, "lt_in_attr", valueEnd);
        valueEnd++;
      }
      if (valueEnd >= len) fail(`属性 ${aQName} 值未闭合`, "unclosed_attr", aStart);
      if (valueEnd - valueStart > limits.maxAttributeLength) fail(`属性 ${aQName} 值超过长度预算`, "attr_too_long", aStart);
      const rawValue = xml.slice(valueStart, valueEnd);
      const normalized = rawValue.replace(/\r\n?/g, "\n").replace(/[\n\t]/g, " ");
      const value = decodeXmlEntities(normalized, valueStart);
      const attrEnd = valueEnd + 1;
      rawAttrs.push({ qname: aQName, name: aQName, value, rawValue, quote, start: aStart, end: attrEnd, valueStart, valueEnd });
      cursor = attrEnd;
    }
    if (openEnd === -1) fail(`标签 <${qname}> 无法解析`, "unclosed_tag", pos);

    const parentFrame = stack.length ? stack[stack.length - 1].frame : initialFrame;
    const decls = new Map();
    for (const a of rawAttrs) {
      if (a.qname === "xmlns") {
        const uri = a.value;
        if (uri === XMLNS_NS || uri === XML_NS) fail("默认命名空间不能绑定到保留的 XML/XMLNS 命名空间", "reserved_namespace", a.start);
        decls.set("", uri);
      } else if (a.qname.startsWith("xmlns:")) {
        const p = a.qname.slice(6);
        const uri = a.value;
        if (!isValidNcName(p) || p === "xmlns") fail(`非法命名空间前缀声明 ${a.qname}`, "reserved_prefix", a.start);
        if (uri === "" || uri === XMLNS_NS) fail(`前缀 xmlns:${p} 绑定了非法命名空间 URI`, "reserved_namespace", a.start);
        if (p === "xml" && uri !== XML_NS) fail("xml 前缀只能绑定 XML 标准命名空间", "reserved_namespace", a.start);
        if (uri === XML_NS && p !== "xml") fail("XML 标准命名空间只能绑定 xml 前缀", "reserved_namespace", a.start);
        decls.set(p, uri);
      }
    }
    const frame = decls.size ? { decls, parent: parentFrame } : parentFrame;

    let namespaceURI = "";
    if (localPrefix) {
      namespaceURI = lookupNs(frame, localPrefix);
      if (!namespaceURI) fail(`元素前缀未声明：${localPrefix}（<${qname}>）`, "unbound_prefix", pos);
    } else {
      namespaceURI = lookupNs(frame, "") ?? "";
    }

    const expandedSeen = new Set();
    const attrs = [];
    for (const a of rawAttrs) {
      let aNs = "";
      let aPrefix = "";
      let aLocal = a.qname;
      const c = a.qname.indexOf(":");
      if (a.qname === "xmlns" || c !== -1 && a.qname.slice(0, c) === "xmlns") {
        aNs = XMLNS_NS;
        aPrefix = c === -1 ? "" : "xmlns";
        aLocal = c === -1 ? "xmlns" : a.qname.slice(c + 1);
      } else if (c !== -1) {
        aPrefix = a.qname.slice(0, c);
        aLocal = a.qname.slice(c + 1);
        aNs = lookupNs(frame, aPrefix);
        if (!aNs) fail(`属性前缀未声明：${aPrefix}（${a.qname}）`, "unbound_prefix", a.start);
      }
      const expanded = `${aNs}\u0000${aLocal}`;
      if (expandedSeen.has(expanded)) fail(`展开命名空间后属性重复：${a.qname}`, "duplicate_expanded_attribute", a.start);
      expandedSeen.add(expanded);
      attrs.push({ ...a, localName: aLocal, prefix: aPrefix, namespaceURI: aNs });
    }

    if (stack.length === 0) {
      rootCount++;
      if (rootCount > 1 || root !== null) fail("XML 只能有一个根元素", "multiple_roots", pos);
      root = makeNode(qname, localPrefix, localName, namespaceURI, attrs, pos, openEnd, selfClosing, frame);
    } else {
      makeNode(qname, localPrefix, localName, namespaceURI, attrs, pos, openEnd, selfClosing, frame);
    }

    if (!selfClosing) {
      if (stack.length + 1 > limits.maxDepth) fail(`XML 嵌套深度超过预算 ${limits.maxDepth}`, "xml_too_deep", pos);
      stack.push({ node: elements[elements.length - 1], frame });
    }
    pos = openEnd;
  }

  if (stack.length !== 0) fail(`XML 存在未闭合标签 <${stack[stack.length - 1].node.qname}>`, "unclosed_root", stack[stack.length - 1].node.start);
  if (!root || rootCount !== 1) fail("XML 缺少唯一根元素", "missing_root");

  function handleText(start, end, cdata) {
    if (start >= end) return;
    const rawSlice = xml.slice(start, end);
    if (stack.length === 0) {
      if (!/^[ \t\r\n]*$/.test(rawSlice)) fail("根元素之外含非空白文本", "text_outside_root", start);
      return;
    }
    if (!cdata && rawSlice.includes("]]>")) fail("普通字符数据中出现非法 ]]>，应拆为 CDATA 边界", "bad_cdata_end", start);
    if (rawSlice.length > limits.maxTextLength) fail("单个文本段超过长度预算", "text_too_long", start);
    const value = decodeXmlEntities(rawSlice.replace(/\r\n?/g, "\n"), start);
    stack[stack.length - 1].node.content.push({ type: "text", value, raw: rawSlice, start, end, cdata: false });
  }

  function attrNs(node, namespaceURI, local) {
    if (!node) return undefined;
    return node.attrs.find((a) => a.namespaceURI === namespaceURI && a.localName === local);
  }

  function attrAny(node, name) {
    if (!node) return undefined;
    return node.attrs.find((a) => a.qname === name) ?? node.attrs.find((a) => a.localName === name);
  }

  function attrValueNs(node, namespaceURI, local, fallback = undefined) {
    const a = attrNs(node, namespaceURI, local);
    return a ? a.value : fallback;
  }

  function attrValueAny(node, name, fallback = undefined) {
    const a = attrAny(node, name);
    return a ? a.value : fallback;
  }

  function descendants(nodeOrLocal = undefined, localOrNs = undefined, maybeNs = undefined) {
    let startNode, local, ns;
    if (nodeOrLocal && typeof nodeOrLocal === "object" && Array.isArray(nodeOrLocal.content)) {
      startNode = nodeOrLocal;
      local = localOrNs;
      ns = maybeNs;
    } else {
      // 便捷重载：descendants() 遍历根的所有后代；descendants(local, ns?) 按 localName 过滤后代。
      startNode = root;
      local = typeof nodeOrLocal === "string" ? nodeOrLocal : undefined;
      ns = typeof localOrNs === "string" ? localOrNs : undefined;
    }
    const out = [];
    const stackLocal = [];
    for (let i = startNode.content.length - 1; i >= 0; i--) if (startNode.content[i].type === "element") stackLocal.push(startNode.content[i].node);
    while (stackLocal.length) {
      const cur = stackLocal.pop();
      if ((local === undefined || cur.localName === local) && (ns === undefined || cur.namespaceURI === ns)) out.push(cur);
      for (let i = cur.content.length - 1; i >= 0; i--) if (cur.content[i].type === "element") stackLocal.push(cur.content[i].node);
    }
    return out;
  }

  function childElements(node, local = undefined, ns = undefined) {
    return node.children.filter((n) => (local === undefined || n.localName === local) && (ns === undefined || n.namespaceURI === ns));
  }

  function ancestors(node) {
    const out = [];
    let cur = node.parent;
    while (cur) {
      out.push(cur);
      cur = cur.parent;
    }
    return out;
  }

  function textContent(node, options = {}) {
    if (!node) return "";
    const exclude = options.exclude;
    const onlyLocal = options.onlyLocal;
    const skipLocals = options.skipLocals ? new Set(options.skipLocals) : null;
    const isExcluded = (el) => {
      if (exclude) {
        if (typeof exclude === "function" && exclude(el)) return true;
        if (Array.isArray(exclude) && exclude.includes(el)) return true;
        if (exclude instanceof Set && exclude.has(el)) return true;
      }
      if (skipLocals && skipLocals.has(el.localName)) return true;
      return false;
    };
    const parts = [];
    const walk = (el, insideOnly) => {
      if (isExcluded(el)) return;
      const activeOnly = insideOnly || (onlyLocal && onlyLocal.includes(el.localName));
      for (const item of el.content) {
        if (item.type === "text") {
          if (!onlyLocal || activeOnly) parts.push(item.value);
        } else {
          walk(item.node, activeOnly);
        }
      }
    };
    walk(node, false);
    return parts.join("");
  }

  function resolvePrefix(node, prefix) {
    return lookupNs(node.frame, prefix);
  }

  function replaceXmlInner(node, innerXml) {
    assertValidXmlChars(innerXml, "内嵌 XML");
    if (node.selfClosing) {
      const head = xml.slice(node.start, node.openEnd - 2);
      return [{ start: node.start, end: node.end, text: `${head}>${innerXml}</${node.qname}>` }];
    }
    return [{ start: node.innerStart, end: node.innerEnd, text: innerXml }];
  }

  function setXmlAttrs(node, updates) {
    // updates: [{ qname, namespaceURI?, localName?, value }]；一个节点合并成一个不相交编辑列表。
    const edits = [];
    const insertions = [];
    for (const u of updates) {
      const valueText = xmlEscape(u.value, { attribute: true });
      const existing = node.attrs.find((a) =>
        u.namespaceURI !== undefined
          ? a.namespaceURI === u.namespaceURI && a.localName === (u.localName ?? u.qname)
          : a.qname === u.qname);
      if (existing) {
        edits.push({ start: existing.start, end: existing.end, text: `${u.qname}="${valueText}"` });
      } else {
        insertions.push(`${u.qname}="${valueText}"`);
      }
    }
    if (insertions.length) {
      const at = node.selfClosing ? node.openEnd - 2 : node.openEnd - 1;
      edits.push({ start: at, end: at, text: ` ${insertions.join(" ")}` });
    }
    return edits;
  }

  return {
    xml,
    raw: xml,
    bom,
    root,
    elements,
    limits,
    attrNs,
    attrAny,
    attrValueNs,
    attrValueAny,
    descendants,
    childElements,
    ancestors,
    textContent,
    resolvePrefix,
    replaceXmlInner,
    setXmlAttrs,
    findAll(local, ns) {
      return elements.filter((el) => (local === undefined || el.localName === local) && (ns === undefined || el.namespaceURI === ns));
    },
  };
}

/** 把一组互不重叠的 [start, end) 编辑应用到原文，未覆盖区间原字节不动（字符串切片级）。 */
export function applyXmlEdits(xml, edits) {
  assertValidXmlChars(xml, "原 XML");
  if (!Array.isArray(edits) || edits.length === 0) return xml;
  const tagged = edits.map((e, i) => {
    if (!e || !Number.isInteger(e.start) || !Number.isInteger(e.end) || e.start < 0 || e.end < e.start || e.end > xml.length) {
      fail(`非法 XML 编辑范围：${JSON.stringify(e)}`, "bad_edit_range");
    }
    if (typeof e.text !== "string") fail("XML 编辑替换内容必须是字符串", "bad_edit_text");
    assertValidXmlChars(e.text, "XML 替换片段");
    return { ...e, _order: i };
  });
  tagged.sort((a, b) => (a.start - b.start) || (a.end - b.end) || (a._order - b._order));
  let cursor = 0;
  const parts = [];
  for (const e of tagged) {
    if (e.start < cursor) fail("XML 编辑区间重叠（拒绝交叉或嵌套的部分替换）", "overlapping_edits", e.start);
    parts.push(xml.slice(cursor, e.start), e.text);
    cursor = e.end;
  }
  parts.push(xml.slice(cursor));
  const out = parts.join("");
  assertValidXmlChars(out, "拼接后的 XML");
  return out;
}

/** 给一棵已解析树上批量应用编辑的便捷封装（用 doc.xml 原文）。 */
export function applyEditsToDoc(doc, edits) {
  return applyXmlEdits(doc.xml, edits);
}

/** 在根元素内部末尾插入片段（若根是自闭合则展开成开闭标签，其余字节不动）。 */
export function insertIntoRoot(doc, fragmentXml, position = "end") {
  assertValidXmlChars(fragmentXml, "插入片段");
  const root = doc.root;
  if (position === "end") {
    if (root.selfClosing) {
      const head = doc.xml.slice(root.start, root.openEnd - 2);
      return `${doc.xml.slice(0, root.start)}${head}>${fragmentXml}</${root.qname}>${doc.xml.slice(root.end)}`;
    }
    return applyXmlEdits(doc.xml, [{ start: root.innerEnd, end: root.innerEnd, text: fragmentXml }]);
  }
  if (position === "start") {
    if (root.selfClosing) {
      const head = doc.xml.slice(root.start, root.openEnd - 2);
      return `${doc.xml.slice(0, root.start)}${head}>${fragmentXml}</${root.qname}>${doc.xml.slice(root.end)}`;
    }
    return applyXmlEdits(doc.xml, [{ start: root.innerStart, end: root.innerStart, text: fragmentXml }]);
  }
  throw new XmlSafeError(`未知插入位置：${position}`, "bad_insert_position");
}

/** 确保根元素上存在一个绑定到 nsUri 的前缀；返回 { prefix, edits, prefixAttrQname(prefix, local) }。 */
export function ensureNamespacePrefix(doc, nsUri, preferredPrefix) {
  // 若 preferredPrefix 在根作用域已绑定到目标 URI，直接使用；否则找根作用域中已有的目标前缀；再没有就加声明。
  const existingPreferred = doc.resolvePrefix(doc.root, preferredPrefix);
  if (existingPreferred === nsUri) {
    return { prefix: preferredPrefix, edits: [] };
  }
  for (const el of [doc.root]) {
    for (const [p, uri] of el.frame.decls.entries()) {
      if (uri === nsUri && p && isValidNcName(p)) return { prefix: p, edits: [] };
    }
  }
  // 查整个根声明作用域是否有其它前缀已绑定到 nsUri（含默认命名空间：元素可用默认前缀为空，但属性必须带前缀，所以默认 ns 不够）
  const probe = `${preferredPrefix}Probe`;
  void probe;
  for (let p = preferredPrefix; true; ) {
    // 直接试 preferredPrefix 或加数字后缀（若该前缀未在根绑定其它 URI 就能声明）
    const bound = doc.resolvePrefix(doc.root, p);
    if (bound === undefined || bound === nsUri) {
      if (bound === nsUri) return { prefix: p, edits: [] };
      const candidate = p;
      // 同时确保不会与文档中其它地方不同声明冲突：在根声明后子元素若重绑定该前缀会覆盖局部元素，因此选一个全文未用过的前缀最稳。
      let usedElsewhere = false;
      for (const el of doc.elements) {
        if (el.prefix === candidate) { usedElsewhere = true; break; }
        if (el.attrs.some((a) => a.prefix === candidate)) { usedElsewhere = true; break; }
      }
      if (!usedElsewhere || candidate === preferredPrefix) {
        if (!usedElsewhere) {
          const decl = ` xmlns:${candidate}="${xmlEscape(nsUri, { attribute: true })}"`;
          const at = doc.root.selfClosing ? doc.root.openEnd - 2 : doc.root.openEnd - 1;
          return { prefix: candidate, edits: [{ start: at, end: at, text: decl }] };
        }
      }
      // 换个后缀
    }
    break;
  }
  let n = 1;
  while (true) {
    const candidate = `${preferredPrefix}${n++}`;
    if (doc.resolvePrefix(doc.root, candidate) !== undefined) continue;
    let usedElsewhere = false;
    for (const el of doc.elements) {
      if (el.prefix === candidate || el.attrs.some((a) => a.prefix === candidate)) { usedElsewhere = true; break; }
    }
    if (usedElsewhere) continue;
    const decl = ` xmlns:${candidate}="${xmlEscape(nsUri, { attribute: true })}"`;
    const at = doc.root.selfClosing ? doc.root.openEnd - 2 : doc.root.openEnd - 1;
    return { prefix: candidate, edits: [{ start: at, end: at, text: decl }] };
  }
}
