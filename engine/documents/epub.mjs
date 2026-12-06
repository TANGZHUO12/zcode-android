// epub：按书脊（spine）顺序把每一章抽成文字。章节当成「页」来分页。
import { attr, decodeEntities, localName, stripTags, tokens } from "./xml.mjs";
import { LIMITS, outlineTail } from "./limits.mjs";

const BLOCK = ["p", "div", "br", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "section", "article", "blockquote"];

/** 读 epub。options：{ pages（章节范围）, maxPages } */
export function readEpub(zip, options = {}) {
  const container = zip.readText("META-INF/container.xml");
  if (container === null) throw new Error("这个 epub 里没有 META-INF/container.xml，可能已损坏");
  const opfPath = rootfile(container);
  const opf = zip.readText(opfPath);
  if (opf === null) throw new Error(`epub 的书目文件（${opfPath}）不在包里`);

  const base = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const manifest = new Map();
  const spine = [];
  let title = "";
  for (const token of tokens(opf)) {
    if (token.type !== "self" && token.type !== "open") continue;
    const name = localName(token.name);
    if (name === "item") {
      const id = attr(token.attrs, "id");
      const href = attr(token.attrs, "href");
      if (id && href) manifest.set(id, resolve(base, href));
    } else if (name === "itemref") {
      const idref = attr(token.attrs, "idref");
      if (idref) spine.push(idref);
    } else if (name === "title" && title === "") {
      title = attr(token.attrs, "value") ?? "";
    }
  }
  const chapters = spine.map((id) => manifest.get(id)).filter(Boolean);
  if (chapters.length === 0) throw new Error("这个 epub 的书脊是空的（没有章节可读）");

  const total = chapters.length;
  // 只看结构（mode=outline）：书名、章数和每章的标题，不给正文。
  if (options.mode === "outline") {
    const lines = [];
    for (const [index, path] of chapters.slice(0, LIMITS.outlineItems).entries()) {
      const html = zip.readText(path);
      lines.push(`第 ${index + 1} 章：${html === null ? "（读不到这一章）" : chapterTitle(html)}`);
    }
    return {
      outline: true,
      summary: `[epub] ${title ? `《${title}》` : ""}共 ${total} 章`,
      markdown: lines.join("\n") + outlineTail(total),
    };
  }
  const range = chapterRange(options.pages, total, options.maxPages);
  const parts = [];
  for (let index = range.from; index <= range.to; index++) {
    const path = chapters[index - 1];
    const html = zip.readText(path);
    if (html === null) continue;
    const text = stripTags(body(html), BLOCK);
    if (text.trim() !== "") parts.push(`## 第 ${index} 章\n\n${text.trim()}`);
  }
  const more = range.to < total ? `；还有 ${total - range.to} 章，用 pages="${range.to + 1}-${Math.min(total, range.to + 10)}" 继续` : "";
  return {
    summary: `[epub] ${title ? `《${title}》` : ""}共 ${total} 章，本次读第 ${range.from}-${range.to} 章${more}`,
    markdown: parts.join("\n\n---\n\n"),
  };
}

function rootfile(container) {
  for (const token of tokens(container)) {
    if (token.type !== "self" && token.type !== "open") continue;
    if (localName(token.name) === "rootfile") return attr(token.attrs, "full-path") ?? "content.opf";
  }
  return "content.opf";
}

/** 一章的标题：<title>，没有就取第一个标题元素，都没有就说明没有。 */
function chapterTitle(html) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const heading = title ?? /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(html);
  const text = heading ? decodeEntities(heading[1].replace(/<[^>]*>/g, "")).trim() : "";
  return text || "（没有标题）";
}

/** 只取 <body> 的内容（跳过 <head> 里的 CSS/元信息）。 */
function body(html) {
  const match = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  return match ? match[1] : html;
}

function resolve(base, href) {
  const clean = href.split("#")[0];
  if (base === "" || clean.startsWith("/")) return clean.replace(/^\/+/, "");
  return base + clean;
}

function chapterRange(spec, total, maxPages) {
  const text = String(spec ?? "").trim();
  if (text === "") return { from: 1, to: Math.min(total, Number.isFinite(maxPages) && maxPages > 0 ? maxPages : 10) };
  const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(text);
  if (!match) throw new Error(`pages 写得不对：${text}（要像 "1-10" 或 "3"）`);
  const from = Math.max(1, Math.min(Number(match[1]), total));
  const to = Math.min(total, Math.max(from, match[2] ? Number(match[2]) : from));
  return { from, to };
}
