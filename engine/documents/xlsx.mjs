// xlsx：读工作表名、单元格和日期，输出 markdown 表格。
// 只读值，不计算公式：公式格有缓存值（<v>，上一次算出来的结果）就给缓存值，没有缓存值就给公式文本。
// 要算公式走 calc.mjs（xlsx_calc / xlsx_calc_write 工具），它和这里共用 scanSheet——两边对「什么是缓存值」才是同一个判断。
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
  let uncached = 0; // 读到的表里，有公式、但没有缓存值的格子数

  for (const sheet of wanted) {
    const xml = zip.readText(sheet.path);
    if (xml === null) {
      chunks.push(outline ? `## ${sheet.name}（读不到工作表内容）` : `## ${sheet.name}\n（读不到工作表内容：${sheet.path} 不在包里）`);
      continue;
    }
    const parsed = scanSheet(xml);
    if (outline) {
      const merges = parsed.merges.length > 0 ? `；合并单元格 ${parsed.merges.length} 处` : "";
      chunks.push(`## ${sheet.name}（${parsed.rows.length} 行 × ${parsed.width} 列${merges}）`);
      continue;
    }
    const all = parsed.rows.map((line) => Array.from({ length: parsed.width }, (_, index) => {
      const cell = line[index];
      return cell ? resolveCell(cell, shared, dateStyleIds) : "";
    }));
    uncached += parsed.cells.filter((cell) => cell.formula !== null && !hasCachedValue(cell)).length;
    const range = options.range ? parseCellRange(options.range) : null;
    const rows = range ? sliceRange(all, range, maxRows) : all.slice(0, maxRows);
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
  // 没有缓存值的公式格读到的是公式文本，在第一行说明并指一下路（openpyxl 这类库写出来的公式格都是这样）。
  const hint = uncached > 0 ? `；${uncached} 个公式还没有算好的结果（读到的是公式文本）：要结果就调 xlsx_calc，要把结果补进文件用 xlsx_calc_write` : "";
  return {
    summary: `[xlsx] ${sheets.length} 张工作表，本次读「${only}」，共 ${rowsRead} 行${list}${hint}`,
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

/** xl/_rels/workbook.xml.rels：关系 Id → 目标路径。 */
export function relationships(xml) {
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

export function listSheets(workbook, rels) {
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
export function sharedStrings(xml) {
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

/** 工作簿里的定义名称：<definedName name="税率">汇总!$B$6</definedName>。带 localSheetId 的只属于那一张表，没带的是全局的。 */
export function definedNames(xml) {
  const names = [];
  let current = null;
  let text = "";
  for (const token of tokens(xml)) {
    const name = localName(token.name ?? "");
    if ((token.type === "open" || token.type === "self") && name === "definedName") {
      const item = { name: attr(token.attrs, "name") ?? "", ref: "", localSheetId: attr(token.attrs, "localSheetId") };
      if (token.type === "self") names.push(item);
      else {
        current = item;
        text = "";
      }
    } else if (token.type === "text" && current) text += token.text;
    else if (token.type === "close" && name === "definedName" && current) {
      current.ref = decodeEntities(text);
      names.push(current);
      current = null;
    }
  }
  return names;
}

/**
 * 扫一张工作表：每个单元格在 XML 里的位置、类型、公式和值，外加合并单元格。
 * readXlsx（读给人看）和 calc.mjs（算公式、把结果写回）共用这一份。
 * 返回 { cells, rows, width, merges, dimension }：
 *   cells  按出现顺序的单元格；rows[i][列号] 是同一个对象（列号从 0 起，中间有空列就是空位）；width 是最大的列数。
 * 每个单元格：{ ref, row, column, type, style, valueText, formula, formulaAttrs, inline, …位置 }。
 *   valueText  <v> 里的文字（已反转义）；没有 <v> 是 null，有但是空的是 ""。
 *   formula    <f> 里的文字；没有 <f> 是 null，自闭合的 <f/>（共享公式的从属格）是 ""。
 */
export function scanSheet(xml) {
  const cells = [];
  const rows = [];
  const merges = [];
  let dimension = null;
  let rowNumber = 0; // 当前行号（从 1 起）
  let line = null; // 当前行的单元格
  let lastColumn = -1; // 当前行上一个单元格的列号：没写 r 的单元格跟着它排
  let cell = null;
  let part = null; // 正在读 <c> 里的哪一段：f / v / is
  let texts = [];

  const closePart = (name, end) => {
    const text = decodeEntities(texts.join(""));
    if (name === "f") {
      cell.formula = text;
      cell.fEnd = end;
    } else if (name === "v") {
      cell.valueText = text;
      cell.vEnd = end;
    } else cell.inline = text;
  };
  const finishCell = (end) => {
    cell.end = end;
    cells.push(cell);
    line[cell.column] = cell;
    lastColumn = cell.column;
    cell = null;
  };

  for (const token of tokens(xml)) {
    if (token.type === "text") {
      // 只记 <f> / <v> / <is> 里面的文字；标签之间的换行和缩进不算。
      if (cell && part) texts.push(token.text);
      continue;
    }
    const name = localName(token.name ?? "");
    if (token.type === "close") {
      if (cell && name === "c") {
        if (part) closePart(part, token.end);
        part = null;
        finishCell(token.end);
      } else if (cell && part && name === part) {
        closePart(name, token.end);
        part = null;
      } else if (name === "row") line = null;
      continue;
    }
    // 下面是 open / self。
    if (name === "dimension") dimension = attr(token.attrs, "ref") ?? dimension;
    else if (name === "mergeCell") {
      const ref = attr(token.attrs, "ref");
      if (ref) merges.push(ref);
    } else if (name === "row" && token.type === "open") {
      rowNumber = Number(attr(token.attrs, "r")) || 0;
      line = [];
      rows.push(line);
      lastColumn = -1;
      cell = null;
      part = null;
    } else if (name === "c" && line) {
      const ref = attr(token.attrs, "r") ?? "";
      let column = ref ? columnIndex(ref) : lastColumn + 1;
      if (column < 0) column = lastColumn + 1;
      cell = {
        ref: ref || (rowNumber > 0 ? `${colName(column + 1)}${rowNumber}` : ""),
        row: rowNumber,
        column,
        type: attr(token.attrs, "t") ?? "n",
        style: Number(attr(token.attrs, "s") ?? -1),
        valueText: null,
        formula: null,
        formulaAttrs: null,
        inline: null,
        // 改写时要用的位置（都是 xml 的字符串下标）：整个 <c>…</c> 的 [start, end)，开头标签的原文，
        // 以及 <f>、<v> 两段的范围。没有的就是 -1。
        start: token.start,
        end: token.end,
        openTag: token.raw,
        openTagEnd: token.end,
        selfClosing: token.type === "self",
        fStart: -1,
        fEnd: -1,
        vStart: -1,
        vEnd: -1,
      };
      part = null;
      texts = [];
      if (token.type === "self") finishCell(token.end);
    } else if (cell) {
      if (name === "f") {
        cell.formulaAttrs = token.attrs;
        cell.formula = "";
        cell.fStart = token.start;
        if (token.type === "self") cell.fEnd = token.end;
        else {
          part = "f";
          texts = [];
        }
      } else if (name === "v") {
        cell.valueText = "";
        cell.vStart = token.start;
        if (token.type === "self") cell.vEnd = token.end;
        else {
          part = "v";
          texts = [];
        }
      } else if (name === "is") {
        cell.inline = "";
        if (token.type === "open") {
          part = "is";
          texts = [];
        }
      }
    }
  }
  const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
  return { cells, rows, width, merges, dimension };
}

/** 公式格有没有缓存值：<v> 里有东西才算（openpyxl 写出来的公式格带着一个空的 <v/>，那是「没算过」）。 */
export function hasCachedValue(cell) {
  return cell.valueText !== null && cell.valueText.trim() !== "";
}

/** 一个格子读成文字。公式格：有缓存值给缓存值，没有缓存值给公式文本（不带 =）。 */
function resolveCell(cell, shared, dateStyleIds) {
  // 这一条必须排在下面所有类型分支的前面：t="b" / t="e" 的公式格带着空的 <v></v> 时，排到后面会先被类型分支吃掉。
  // （2026-12-15 修；在那之前 <f> 和 <v> 里的文字还会被拼在一起，Excel / WPS 存过的公式格读出来是「公式文本 + 数值」。）
  if (cell.formula !== null && !hasCachedValue(cell)) return cell.formula.trim();
  const text = String(cell.inline ?? cell.valueText ?? "").trim();
  if (cell.type === "s") {
    const index = Number(text);
    return Number.isFinite(index) ? shared[index] ?? "" : "";
  }
  if (text === "") return "";
  if (cell.type === "b") return text === "1" ? "TRUE" : "FALSE";
  // 文件里存的错误值本来就带 #（#DIV/0!）；以前无条件再加一个，读出来是 ##DIV/0!（2026-12-15 修）。
  if (cell.type === "e") return text.startsWith("#") ? text : `#${text}`;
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

/** 1 → "A"，27 → "AA"（columnIndex 的反函数，列号从 1 起）。 */
export function colName(column) {
  let name = "";
  for (let value = column; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  return name;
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
