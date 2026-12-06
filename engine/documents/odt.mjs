// odt：读 content.xml。标题按 outline-level 出 #，段落按空行分开，表格单元格用 " | " 隔开。
import { attr, decodeEntities, localName, tokens } from "./xml.mjs";
import { LIMITS, outlineTail } from "./limits.mjs";

/** 读 odt。返回 { summary, markdown }。 */
export function readOdt(zip, options = {}) {
  const xml = zip.readText("content.xml");
  if (xml === null) throw new Error("这个 odt 里没有 content.xml，可能不是 OpenDocument 文本或已损坏");
  const blocks = [];
  let paragraph = null;
  let headingLevel = 0;
  let inTable = false;

  const flush = () => {
    if (paragraph === null) return;
    const text = paragraph.replace(/[ \t]+\n/g, "\n").trim();
    paragraph = null;
    if (text === "") return;
    blocks.push(headingLevel > 0 ? `${"#".repeat(Math.min(6, headingLevel))} ${text}` : text);
  };

  for (const token of tokens(xml)) {
    const name = localName(token.name ?? "");
    switch (token.type) {
      case "open":
        if (name === "h") {
          headingLevel = Number(attr(token.attrs, "outline-level") ?? 1);
          paragraph = "";
        } else if (name === "p") {
          paragraph = "";
          headingLevel = 0; // 标题之后的正文不能还带着上一段的标题级别
        } else if (name === "table") {
          inTable = true;
          paragraph = "";
        }
        break;
      case "self":
        if (name === "s" && paragraph !== null) paragraph += " ".repeat(Number(attr(token.attrs, "c") ?? 1));
        else if (name === "tab" && paragraph !== null) paragraph += "\t";
        else if (name === "line-break" && paragraph !== null) paragraph += "\n";
        break;
      case "close":
        if (name === "h" || name === "p") {
          flush();
          headingLevel = 0;
        }
        else if (name === "table") {
          flush();
          inTable = false;
        } else if (name === "table-cell" && paragraph !== null) {
          paragraph += " | ";
        }
        break;
      case "text":
        if (paragraph !== null) paragraph += decodeEntities(token.text);
        break;
    }
  }
  const tables = blocks.filter((block) => block.includes(" | ")).length;
  const count = `共 ${blocks.length} 段${tables > 0 ? `、${tables} 段表格内容` : ""}`;
  // 只看结构（mode=outline）：只给标题目录。
  if (options.mode === "outline") {
    const headings = blocks.filter((block) => /^#{1,6} /.test(block));
    return { outline: true, summary: `[odt] ${count}`, markdown: headings.slice(0, LIMITS.outlineItems).join("\n") + outlineTail(headings.length) };
  }
  return {
    summary: `[odt] ${count}`,
    markdown: blocks.join("\n\n"),
  };
}
