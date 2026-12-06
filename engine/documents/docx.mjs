// docx：把 word/document.xml 读成 markdown。保留标题层级、段落、列表、表格和图片占位符；
// 修订里的删除内容（w:del）跳过；域代码（w:instrText）跳过，只留显示文字。
import { attr, decodeEntities, localName, tokens } from "./xml.mjs";
import { LIMITS, outlineTail } from "./limits.mjs";

const HEADING = /(?:heading|标题)\s*([1-6])/i;

/** 读 docx。options：{ mode: "outline" } 时只给结构（段落数、表格数、标题目录）。返回 { title, author, markdown, counts }。 */
export function readDocx(zip, options = {}) {
  const xml = zip.readText("word/document.xml");
  if (xml === null) throw new Error("这个 docx 里没有 word/document.xml，可能不是 Word 文档或已损坏");
  const core = zip.readText("docProps/core.xml") ?? "";
  const blocks = extractBlocks(xml);
  const tables = blocks.filter((block) => block.startsWith("|")).length;
  const paragraphs = blocks.length - tables;
  const title = field(core, "dc:title");
  const where = title ? `；标题：${title}` : "";
  if (options.mode === "outline") {
    const headings = blocks.filter((block) => /^#{1,6} /.test(block));
    return {
      outline: true,
      summary: `[docx] 共 ${paragraphs} 段、${tables} 个表格${where}`,
      markdown: headings.slice(0, LIMITS.outlineItems).join("\n") + outlineTail(headings.length),
    };
  }
  return {
    title,
    author: field(core, "dc:creator"),
    markdown: blocks.join("\n\n"),
    summary: `[docx] 共 ${paragraphs} 段、${tables} 个表格${where}`,
    counts: { paragraphs, tables },
  };
}

function field(xml, tag) {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? decodeEntities(match[1]).trim() : "";
}

function extractBlocks(xml) {
  const out = [];
  const stack = [];
  let paragraph = null; // { text, style, list, images }
  let table = null; // { rows: [[paragraphText]] }
  let row = null;
  let cell = null;

  const inside = (name) => stack.includes(name);
  const push = (block) => {
    if (block.trim() === "") return;
    const previous = out[out.length - 1];
    // 相邻的列表项之间只空一个换行，不然读起来每一条都隔一大段。
    if (previous !== undefined && previous.startsWith("- ") && block.startsWith("- ")) {
      out[out.length - 1] = `${previous}\n${block}`;
    } else {
      out.push(block);
    }
  };
  const flushParagraph = () => {
    if (!paragraph) return;
    const text = paragraph.text.trim();
    if (paragraph.images > 0) paragraph.text = `${paragraph.text}${paragraph.text ? " " : ""}${"[图片]".repeat(1)}`;
    if (text === "" && paragraph.images === 0) {
      paragraph = null;
      return;
    }
    if (cell) {
      cell.push(paragraph.text.trim());
    } else if (text !== "") {
      push(formatParagraph(paragraph));
    } else if (paragraph.images > 0) {
      push("[图片]");
    }
    paragraph = null;
  };

  for (const token of tokens(xml)) {
    const name = localName(token.name ?? "");
    switch (token.type) {
      case "open":
        stack.push(name);
        if (name === "p" && !inside("tc-x")) {
          if (!paragraph) paragraph = { text: "", style: "", list: false, images: 0 };
        } else if (name === "tbl") {
          table = { rows: [] };
        } else if (name === "tr" && table) {
          row = [];
        } else if (name === "tc" && table) {
          cell = [];
        } else if (name === "pStyle" && paragraph) {
          const value = attr(token.attrs, "val") ?? "";
          paragraph.style = value;
        } else if (name === "numPr" && paragraph) {
          paragraph.list = true;
        }
        break;
      case "self":
        if (name === "pStyle" && paragraph) paragraph.style = attr(token.attrs, "val") ?? "";
        if ((name === "drawing" || name === "pict") && paragraph) paragraph.images += 1;
        if (name === "tab" && paragraph) paragraph.text += "\t";
        if (name === "br" && paragraph) paragraph.text += "\n";
        break;
      case "close":
        if (name === "p") {
          // 表格里的段落：内容归到单元格，不单独成段。
          if (cell) {
            if (paragraph) {
              const text = paragraph.text.trim();
              if (text !== "") cell.push(text);
              paragraph = null;
            }
          } else {
            flushParagraph();
          }
        } else if (name === "tc" && cell) {
          if (paragraph) {
            const text = paragraph.text.trim();
            if (text !== "") cell.push(text);
            paragraph = null;
          }
          if (row) row.push(cell.join(" "));
          cell = null;
        } else if (name === "tr" && row) {
          if (table) table.rows.push(row);
          row = null;
        } else if (name === "tbl" && table) {
          push(formatTable(table.rows));
          table = null;
        }
        {
          const index = stack.lastIndexOf(name);
          if (index !== -1) stack.length = index;
        }
        break;
      case "text":
        if (!paragraph) break;
        if (inside("del") || inside("instrText") || inside("commentReference")) break;
        paragraph.text += decodeEntities(token.text);
        break;
    }
  }
  return out.filter((block) => block.trim() !== "");
}

function formatParagraph(paragraph) {
  const text = paragraph.text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text === "") return "";
  const heading = HEADING.exec(paragraph.style);
  // 文档标题用一级；Heading1 从二级开始，整体往下挪一层（和大多数 docx→markdown 转换一致）。
  if (heading) return `${"#".repeat(Math.min(6, Number(heading[1]) + 1))} ${text}`;
  if (/^title$/i.test(paragraph.style) || paragraph.style === "标题") return `# ${text}`;
  if (paragraph.list) return text.split("\n").map((line) => `- ${line}`).join("\n");
  return text;
}

function formatTable(rows) {
  const clean = rows.filter((cells) => cells.some((text) => text.trim() !== ""));
  if (clean.length === 0) return "";
  const width = Math.max(...clean.map((cells) => cells.length));
  const line = (cells) => `| ${Array.from({ length: width }, (_, index) => (cells[index] ?? "").replaceAll("|", "\\|")).join(" | ")} |`;
  const head = clean[0];
  const body = clean.slice(1);
  const separator = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  return [line(head), separator, ...body.map(line)].join("\n");
}
