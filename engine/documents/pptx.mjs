// pptx：按页读出标题和正文要点。幻灯片顺序以 presentation.xml 的 sldIdLst 为准（不是文件名顺序）。
import { attr, decodeEntities, localName, tokens } from "./xml.mjs";
import { parseRange } from "./xml.mjs";
import { LIMITS, outlineTail } from "./limits.mjs";

/** 读 pptx。options：{ slide（"1-10"）, maxSlides } */
export function readPptx(zip, options = {}) {
  const presentation = zip.readText("ppt/presentation.xml");
  if (presentation === null) throw new Error("这个 pptx 里没有 ppt/presentation.xml，可能不是 PowerPoint 文件或已损坏");
  const rels = relationships(zip.readText("ppt/_rels/presentation.xml.rels") ?? "");
  const slides = listSlides(presentation, rels, zip);
  if (slides.length === 0) throw new Error("这个 pptx 里没有幻灯片");

  // 只看结构（mode=outline）：每页只给标题，而且看全部页，不受 slide 参数限制。
  const outline = options.mode === "outline";
  const wanted = outline
    ? Array.from({ length: Math.min(slides.length, LIMITS.outlineItems) }, (_, index) => index + 1)
    : pickSlides(slides.length, options);
  const chunks = [];
  for (const index of wanted) {
    const slide = slides[index - 1];
    const xml = zip.readText(slide.path);
    if (xml === null) {
      chunks.push(outline ? `第 ${index} 页（读不到这一页）` : `## 第 ${index} 页\n（读不到这一页：${slide.path} 不在包里）`);
      continue;
    }
    const page = parseSlide(xml);
    const title = page.title.trim();
    if (outline) {
      chunks.push(`第 ${index} 页：${title || "（没有标题）"}`);
      continue;
    }
    const body = page.body.filter((line) => line.trim() !== "");
    const head = `## 第 ${index} 页${title ? `：${title}` : ""}`;
    chunks.push(body.length > 0 ? `${head}\n\n${body.map((line) => `- ${line}`).join("\n")}` : `${head}\n\n（没有文字内容）`);
  }
  if (outline) {
    return { outline: true, summary: `[pptx] 共 ${slides.length} 页`, markdown: chunks.join("\n") + outlineTail(slides.length) };
  }
  const more = wanted.at(-1) < slides.length ? `；还有 ${slides.length - wanted.at(-1)} 页，用 slide="${wanted.at(-1) + 1}-${Math.min(slides.length, wanted.at(-1) + LIMITS.defaultPages)}" 继续` : "";
  return {
    summary: `[pptx] 共 ${slides.length} 页，本次读第 ${wanted[0]}-${wanted.at(-1)} 页${more}`,
    markdown: chunks.join("\n\n---\n\n"),
  };
}

function relationships(xml) {
  const map = new Map();
  for (const token of tokens(xml)) {
    if (token.type !== "self" && token.type !== "open") continue;
    if (localName(token.name) !== "Relationship") continue;
    const id = attr(token.attrs, "Id");
    const target = attr(token.attrs, "Target");
    if (id && target) map.set(id, normalizeTarget(target));
  }
  return map;
}

function normalizeTarget(target) {
  let path = String(target);
  if (path.startsWith("/")) path = path.slice(1);
  if (path.startsWith("ppt/")) return path;
  return `ppt/${path}`;
}

/** 幻灯片顺序：sldIdLst 里 r:id 的顺序；拿不到 rel 就按 slideN.xml 的数字排。 */
function listSlides(presentation, rels, zip) {
  const order = [];
  for (const token of tokens(presentation)) {
    if (token.type !== "self" && token.type !== "open") continue;
    if (localName(token.name) !== "sldId") continue;
    const rid = attr(token.attrs, "id") ?? "";
    const target = rels.get(rid);
    if (target) order.push({ path: target });
  }
  if (order.length > 0) return order;
  return zip.names
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b))
    .map((path) => ({ path }));
}

function slideNumber(path) {
  const match = /slide(\d+)\.xml$/.exec(path);
  return match ? Number(match[1]) : 0;
}

/** 1 起的页码列表：不给就是前 maxSlides 页。 */
function pickSlides(total, options) {
  const spec = options.slide ?? options.pages;
  const range = parseRange(spec, total);
  if (range) return range.length > 0 ? range : [1];
  const count = Math.min(total, LIMITS.defaultPages);
  return Array.from({ length: count }, (_, index) => index + 1);
}

/** 一页：标题（title/ctrTitle 占位符）和正文段落。 */
function parseSlide(xml) {
  let title = "";
  const body = [];
  let shapeKind = "";
  let paragraph = null;
  let target = null; // "title" | "body"

  const flush = () => {
    if (paragraph === null) return;
    const text = paragraph.trim();
    paragraph = null;
    if (text === "") return;
    if (target === "title" && title === "") title = text;
    else body.push(text);
  };

  for (const token of tokens(xml)) {
    const name = localName(token.name ?? "");
    switch (token.type) {
      case "open":
        if (name === "sp") {
          shapeKind = "";
          target = null;
        } else if (name === "ph") {
          const type = attr(token.attrs, "type") ?? "body";
          shapeKind = type;
          target = type === "title" || type === "ctrTitle" ? "title" : "body";
        } else if (name === "p") {
          paragraph = "";
          if (target === null) target = shapeKind === "title" || shapeKind === "ctrTitle" ? "title" : "body";
        } else if (name === "tbl") {
          // 表格：按行把单元格文字拼成一行，放到正文里。
          target = "body";
        }
        break;
      case "close":
        if (name === "p") flush();
        else if (name === "sp") {
          shapeKind = "";
          target = null;
        }
        break;
      case "self":
        // <p:ph type="title"/> 这种自闭合的占位符也要认，不然标题会被当成正文。
        if (name === "ph") {
          const type = attr(token.attrs, "type") ?? "body";
          shapeKind = type;
          target = type === "title" || type === "ctrTitle" ? "title" : "body";
        }
        break;
      case "text":
        if (paragraph !== null) paragraph += decodeEntities(token.text);
        break;
    }
  }
  return { title, body };
}
