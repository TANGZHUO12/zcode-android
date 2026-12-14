// 极简 XML 工具：只做「把标签扫出来、取文字」这一类事。不加载 DTD、不解析实体声明——
// 文档是用户给的，不能让它把外部实体带进来（XXE）。
//
// 为什么不用现成的 XML 库：docx/xlsx/pptx/odt 的结构都很规整，我们要的东西（段落、单元格、幻灯片）
// 用一个小扫描器就够；少一个依赖，引擎包小一点，开发机上也不必装 node_modules。

/** 反转义：命名实体 + 数字实体（&#x4e2d; / &#20013;）。 */
export function decodeEntities(text) {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
    return named[body] ?? whole;
  });
}

/** 取一个属性：先按全名找，再按「去掉命名空间前缀」的名字找（w:val 和 val 都能取到）。 */
export function attr(attrs, name) {
  if (!attrs) return undefined;
  if (name in attrs) return attrs[name];
  const index = name.indexOf(":");
  const local = index === -1 ? name : name.slice(index + 1);
  for (const [key, value] of Object.entries(attrs)) {
    const cut = key.indexOf(":");
    if ((cut === -1 ? key : key.slice(cut + 1)) === local) return value;
  }
  return undefined;
}

/** 把一段 `<tag .../>` 的属性取成对象（值已反转义）。 */
export function attributes(tag) {
  const attrs = {};
  const inner = tag.replace(/^<\s*\/?\s*[^\s/>]+/, "").replace(/\/?>$/, "");
  const pattern = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = pattern.exec(inner)) !== null) {
    attrs[match[1]] = decodeEntities(match[3] ?? match[4] ?? "");
  }
  return attrs;
}

/**
 * 扫一段 XML，依次吐出 open / close / self / text。
 * 只认普通标签；注释、处理指令、CDATA 跳过（CDATA 当文本）。
 * 每个记号都带它在原文里的范围 [start, end)（字符串下标）；标签还带原文 raw。只读内容的调用方不用管这几样，
 * 要按位置改写 XML 的调用方（calc.mjs 把算出来的值写回 <v>）靠它们做到「没动的地方一个字节不变」。
 */
export function* tokens(xml) {
  let at = 0;
  const length = xml.length;
  while (at < length) {
    const next = xml.indexOf("<", at);
    if (next === -1) {
      if (at < length) yield { type: "text", text: xml.slice(at), start: at, end: length };
      return;
    }
    if (next > at) yield { type: "text", text: xml.slice(at, next), start: at, end: next };
    if (xml.startsWith("<!--", next)) {
      const end = xml.indexOf("-->", next + 4);
      at = end === -1 ? length : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", next)) {
      const end = xml.indexOf("]]>", next + 9);
      const stop = end === -1 ? length : end;
      yield { type: "text", text: xml.slice(next + 9, stop), start: next + 9, end: stop };
      at = end === -1 ? length : end + 3;
      continue;
    }
    if (xml.startsWith("<?", next) || xml.startsWith("<!", next)) {
      const end = xml.indexOf(">", next);
      at = end === -1 ? length : end + 1;
      continue;
    }
    const end = findTagEnd(xml, next);
    if (end === -1) return;
    const raw = xml.slice(next, end + 1);
    at = end + 1;
    if (raw.startsWith("</")) {
      yield { type: "close", name: tagName(raw), start: next, end: at };
    } else if (raw.endsWith("/>")) {
      yield { type: "self", name: tagName(raw), attrs: attributes(raw), raw, start: next, end: at };
    } else {
      yield { type: "open", name: tagName(raw), attrs: attributes(raw), raw, start: next, end: at };
    }
  }
}

/** 标签名（不带命名空间前缀外的修饰）。 */
export function tagName(raw) {
  const match = /^<\s*\/?\s*([^\s/>]+)/.exec(raw);
  return match ? match[1] : "";
}

/** 本地名：`w:p` → `p`，`a:t` → `t`。 */
export function localName(name) {
  const index = name.indexOf(":");
  return index === -1 ? name : name.slice(index + 1);
}

function findTagEnd(xml, from) {
  // 属性值里可能有 ">"，所以找 ">" 时要跳过引号里的内容。
  let quote = "";
  for (let at = from + 1; at < xml.length; at++) {
    const ch = xml[at];
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") return at;
  }
  return -1;
}

/** 取一段 XML 里某个标签的全部内容（不嵌套时够用；嵌套场景用 tokens）。 */
export function blocks(xml, tag) {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  const found = [];
  let match;
  while ((match = pattern.exec(xml)) !== null) found.push(match[1]);
  return found;
}

/** 去掉所有标签，保留文字（块级标签换成换行）。 */
export function stripTags(xml, blockTags = []) {
  const blockPattern = blockTags.length
    ? new RegExp(`</?(?:${blockTags.join("|")})(?:\\s[^>]*)?/?>`, "gi")
    : null;
  const withBreaks = blockPattern ? xml.replace(blockPattern, "\n") : xml;
  const text = withBreaks.replace(/<[^>]*>/g, "");
  return decodeEntities(text).replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 把一段文字按 [[marker]] 里的页码范围取（"1-10"、"3"、"2,5-7"）；不合法返回 null。 */
export function parseRange(spec, total) {
  const text = String(spec ?? "").trim();
  if (text === "") return null;
  const pages = new Set();
  for (const part of text.split(",")) {
    const piece = part.trim();
    if (piece === "") continue;
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(piece);
    if (!match) return null;
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (to < from) return null;
    for (let page = from; page <= Math.min(to, total); page++) if (page >= 1) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}
