// xlsx：读工作表名、单元格和日期，输出 markdown 表格。
// 只读值，不计算公式：xlsx 里公式的结果一般带着缓存值（<v>），读到什么给什么。
import { attr, decodeEntities, localName, tokens } from "./xml.mjs";
import { LIMITS } from "./limits.mjs";

const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const DATE_TOKENS = /[ymdhs]/i;

/** 读 xlsx。options：{ sheet（名字或序号，从 1 起）, range（"A1:H50"）, maxRows } */
export function readXlsx(zip, options = {}) {
  const workbook = zip.readText("xl/workbook.xml");
  if (workbook === null) throw new Error("这个 xlsx 里没有 xl/workbook.xml，可能不是 Excel 文件或已损坏");
  const rels = relationships(zip.readText("xl/_rels/workbook.xml.rels") ?? "");
  const sheets = listSheets(workbook, rels);
  if (sheets.length === 0) throw new Error("这个 xlsx 里没有工作表");

  const shared = sharedStrings(zip.readText("xl/sharedStrings.xml") ?? "");
  const dateStyleIds = dateStyleSet(zip.readText("xl/styles.xml") ?? "");

  // 只看结构（mode=outline）：每张表只给名字和行列数，不给单元格；而且看全部工作表，不受 sheet 参数限制。
  const outline = options.mode === "outline";
  const wanted = outline ? sheets : pickSheets(sheets, options.sheet);
  const maxRows = Number.isFinite(options.maxRows) && options.maxRows > 0 ? options.maxRows : LIMITS.defaultRows;
  const chunks = [];
  let rowsRead = 0;

  for (const sheet of wanted) {
    const xml = zip.readText(sheet.path);
    if (xml === null) {
      chunks.push(outline ? `## ${sheet.name}（读不到工作表内容）` : `## ${sheet.name}\n（读不到工作表内容：${sheet.path} 不在包里）`);
      continue;
    }
    const parsed = parseSheet(xml, shared, dateStyleIds);
    if (outline) {
      const merges = parsed.merges.length > 0 ? `；合并单元格 ${parsed.merges.length} 处` : "";
      chunks.push(`## ${sheet.name}（${parsed.rows.length} 行 × ${parsed.width} 列${merges}）`);
      continue;
    }
    const range = options.range ? parseCellRange(options.range) : null;
    const rows = range ? sliceRange(parsed.rows, range, maxRows) : parsed.rows.slice(0, maxRows);
    rowsRead += rows.length;
    const more = parsed.rows.length > rows.length ? `；还有 ${parsed.rows.length - rows.length} 行没读（给 range 继续）` : "";
    const merges = parsed.merges.length > 0 ? `；合并单元格 ${parsed.merges.length} 处（值放在左上角）` : "";
    chunks.push(`## ${sheet.name}（${parsed.rows.length} 行 × ${parsed.width} 列${merges}${more}）\n\n${toMarkdown(rows, parsed.width)}`);
  }

  if (outline) {
    return {
      outline: true,
      summary: `[xlsx] ${sheets.length} 张工作表：${sheets.map((sheet) => sheet.name).join("、")}`,
      markdown: chunks.join("\n"),
    };
  }
  const only = wanted.length === 1 ? wanted[0].name : `${wanted.length} 张表`;
  const list = sheets.length > wanted.length ? `；全部工作表：${sheets.map((sheet) => sheet.name).join("、")}（用 sheet 参数读别的）` : "";
  return {
    summary: `[xlsx] ${sheets.length} 张工作表，本次读「${only}」，共 ${rowsRead} 行${list}`,
    markdown: chunks.join("\n\n"),
  };
}

/** 选工作表：不给就第一张；给数字按序号（从 1 起）；给名字按名字（也接受包含匹配）。 */
function pickSheets(sheets, spec) {
  const text = String(spec ?? "").trim();
  if (text === "") return [sheets[0]];
  const index = Number(text);
  if (Number.isInteger(index) && index >= 1 && index <= sheets.length) return [sheets[index - 1]];
  const exact = sheets.find((sheet) => sheet.name === text);
  if (exact) return [exact];
  const loose = sheets.find((sheet) => sheet.name.includes(text));
  if (loose) return [loose];
  throw new Error(`没有叫「${text}」的工作表。有的是：${sheets.map((sheet) => sheet.name).join("、")}`);
}

function relationships(xml) {
  const map = new Map();
  for (const token of tokens(xml)) {
    if (token.type !== "self" && token.type !== "open") continue;
    if (localName(token.name) !== "Relationship") continue;
    const id = attr(token.attrs, "Id");
    const target = attr(token.attrs, "Target");
    if (id && target) map.set(id, target);
  }
  return map;
}

function listSheets(workbook, rels) {
  const sheets = [];
  for (const token of tokens(workbook)) {
    if (token.type !== "self" && token.type !== "open") continue;
    if (localName(token.name) !== "sheet") continue;
    const name = attr(token.attrs, "name") ?? `sheet${sheets.length + 1}`;
    const rid = attr(token.attrs, "id") ?? attr(token.attrs, "r:id") ?? "";
    const target = rels.get(rid) ?? `worksheets/sheet${sheets.length + 1}.xml`;
    sheets.push({ name, path: normalizeTarget(target) });
  }
  return sheets;
}

function normalizeTarget(target) {
  let path = String(target);
  if (path.startsWith("/")) path = path.slice(1);
  if (path.startsWith("xl/")) return path;
  return `xl/${path}`;
}

/** 共享字符串：每个 <si> 里的 <t> 拼起来；跳过音标（rPh）。 */
function sharedStrings(xml) {
  const list = [];
  let current = null;
  let phonetic = 0;
  for (const token of tokens(xml)) {
    const name = localName(token.name ?? "");
    switch (token.type) {
      case "open":
        if (name === "si") current = "";
        else if (name === "rPh") phonetic += 1;
        break;
      case "close":
        if (name === "si") {
          list.push(current ?? "");
          current = null;
        } else if (name === "rPh" && phonetic > 0) phonetic -= 1;
        break;
      case "text":
        if (current !== null && phonetic === 0) current += decodeEntities(token.text);
        break;
    }
  }
  return list;
}

/** 哪些样式号是日期格式（内置日期号 + 自定义格式里带 y/m/d/h/s 的）。 */
function dateStyleSet(xml) {
  const custom = new Map();
  for (const token of tokens(xml)) {
    if (token.type !== "self" && token.type !== "open") continue;
    if (localName(token.name) === "numFmt") {
      const id = Number(attr(token.attrs, "numFmtId"));
      const code = attr(token.attrs, "formatCode") ?? "";
      if (Number.isFinite(id)) custom.set(id, DATE_TOKENS.test(code.replace(/"[^"]*"/g, "")));
    }
  }
  const dateStyleIds = new Set();
  let cellIndex = -1;
  let inCellXfs = false;
  for (const token of tokens(xml)) {
    const name = localName(token.name ?? "");
    if (token.type === "open" && name === "cellXfs") inCellXfs = true;
    else if (token.type === "close" && name === "cellXfs") inCellXfs = false;
    else if ((token.type === "self" || token.type === "open") && inCellXfs && name === "xf") {
      cellIndex += 1;
      const numFmt = Number(attr(token.attrs, "numFmtId") ?? 0);
      if (DATE_FORMAT_IDS.has(numFmt) || custom.get(numFmt) === true) dateStyleIds.add(cellIndex);
    }
  }
  return dateStyleIds;
}

/** 一个工作表：行（每行是文字数组）、最大列数、合并单元格列表。 */
function parseSheet(xml, shared, dateStyleIds) {
  const rows = [];
  const merges = [];
  let width = 0;
  let row = null;
  let pending = null; // 正在读的单元格

  for (const token of tokens(xml)) {
    const name = localName(token.name ?? "");
    if (name === "mergeCell" && (token.type === "self" || token.type === "open")) {
      const ref = attr(token.attrs, "ref");
      if (ref) merges.push(ref);
      continue;
    }
    if (token.type === "open" && name === "row") {
      row = [];
      pending = null;
      continue;
    }
    if (token.type === "close" && name === "row") {
      if (row) {
        width = Math.max(width, row.length);
        rows.push(row);
        row = null;
      }
      continue;
    }
    if (!row) continue;
    if ((token.type === "self" || token.type === "open") && name === "c") {
      const cell = {
        column: columnIndex(attr(token.attrs, "r") ?? ""),
        type: attr(token.attrs, "t") ?? "n",
        style: Number(attr(token.attrs, "s") ?? -1),
        value: "",
        inline: null,
      };
      if (token.type === "self") {
        place(row, cell.column, "");
        pending = null;
      } else {
        pending = cell;
      }
      continue;
    }
    if (token.type === "close" && name === "c") {
      if (pending) {
        const raw = pending.inline !== null ? pending.inline : pending.value;
        place(row, pending.column, resolveCell(raw, pending, shared, dateStyleIds));
        pending = null;
      }
      continue;
    }
    if (token.type === "open" && name === "is" && pending) {
      pending.inline = "";
      continue;
    }
    if (token.type === "text" && pending) {
      const text = decodeEntities(token.text);
      if (pending.inline !== null) pending.inline += text;
      else pending.value += text;
    }
  }

  // 中间有空列时补空字符串，保证 markdown 表每行列数一致。
  const normalized = rows.map((line) => Array.from({ length: width }, (_, index) => line[index] ?? ""));
  return { rows: normalized, width, merges };
}

function place(row, column, value) {
  if (column < 0) row.push(value);
  else row[column] = value;
}

function resolveCell(raw, cell, shared, dateStyleIds) {
  const text = String(raw ?? "").trim();
  if (cell.type === "s") {
    const index = Number(text);
    return Number.isFinite(index) ? shared[index] ?? "" : "";
  }
  if (text === "") return "";
  if (cell.type === "b") return text === "1" ? "TRUE" : "FALSE";
  if (cell.type === "e") return `#${text}`;
  if (cell.type === "str" || cell.type === "inlineStr") return text;
  // 数字：样式是日期就转日期，否则去掉无意义的 .0
  if (dateStyleIds.has(cell.style)) {
    const serial = Number(text);
    if (Number.isFinite(serial)) return excelDate(serial);
  }
  return text.replace(/\.0+$/, "");
}

/** Excel 的日期序列号 → YYYY-MM-DD（或带时分）。基准是 1899-12-30（Excel 的闰年 bug 已含在内）。 */
export function excelDate(serial) {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return String(serial);
  const pad = (value) => String(value).padStart(2, "0");
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const hasTime = Math.abs(serial - Math.floor(serial)) > 1e-6;
  return hasTime ? `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}` : day;
}

/** "A1" → 0，"AA3" → 26。 */
export function columnIndex(ref) {
  const letters = /^[A-Za-z]+/.exec(String(ref));
  if (!letters) return -1;
  let value = 0;
  for (const ch of letters[0].toUpperCase()) value = value * 26 + (ch.charCodeAt(0) - 64);
  return value - 1;
}

/** "A1:H50" → { colFrom, rowFrom, colTo, rowTo }（0 基）。 */
export function parseCellRange(spec) {
  const match = /^([A-Za-z]+)?(\d+)?(?::([A-Za-z]+)?(\d+)?)?$/.exec(String(spec).trim());
  if (!match || (match[1] === undefined && match[2] === undefined)) {
    throw new Error(`range 写得不对：${spec}（要像 "A1:H50" 或 "B2:D20"）`);
  }
  const colFrom = match[1] ? columnIndex(match[1]) : 0;
  const rowFrom = match[2] ? Math.max(1, Number(match[2])) : 1;
  const colTo = match[3] ? columnIndex(match[3]) : Number.MAX_SAFE_INTEGER;
  const rowTo = match[4] ? Math.max(rowFrom, Number(match[4])) : Number.MAX_SAFE_INTEGER;
  return { colFrom, rowFrom, colTo, rowTo };
}

function sliceRange(rows, range, maxRows) {
  return rows
    .slice(range.rowFrom - 1, range.rowTo)
    .map((line) => line.slice(range.colFrom, Math.min(range.colTo + 1, line.length)))
    .filter((line) => line.some((cell) => cell !== ""))
    .slice(0, maxRows);
}

function toMarkdown(rows, width) {
  if (rows.length === 0) return "（这张表是空的）";
  const columns = Math.max(width, ...rows.map((line) => line.length));
  const line = (cells) => `| ${Array.from({ length: columns }, (_, index) => escape(cells[index] ?? "")).join(" | ")} |`;
  const head = rows[0];
  const body = rows.slice(1);
  return [line(head), `| ${Array.from({ length: columns }, () => "---").join(" | ")} |`, ...body.map(line)].join("\n");
}

function escape(text) {
  return String(text).replaceAll("|", "\\|").replace(/\n+/g, " ");
}
