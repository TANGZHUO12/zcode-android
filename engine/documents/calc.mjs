// 算 Excel 公式的适配层（1.6.8）：把 xlsx 读成公式引擎（xlsx-calc）认的工作簿对象，算一遍，把结果写回缓存值。
// 给 xlsx_calc / xlsx_calc_write 两个工具用。计算在 worker 线程里跑（calc-worker.cjs）；这个文件本身不起线程、不输出任何东西、
// 不 import 引擎本体（引擎由调用方传进来），所以能拿一个假的引擎单独测。
//
// 为什么要有这一层：xlsx-calc 只认一种「SheetJS 形状」的内存对象，自己不读写文件。我们不引 SheetJS（包体积是公式引擎的 8 倍，
// 写回时会重造整个文件，图表、批注这些它不认识的东西会丢），读和写都用文档服务自己的 xml.mjs / zip.mjs / xlsx.mjs：
// 单元格的解析（scanSheet）和 read_document 是同一份，所以两边对「什么是缓存值」是同一个判断。
//
// 口径（用户 2026-12-15 定，docs/01 的 A126）：
//   - 只算「还没有缓存值」的公式格。Excel / WPS 存过的文件里原有的缓存值不重算、不覆盖：我们算得和它不一样时，永远以文件里的为准。
//   - 写回只补这些格子的 <v>；文件里别的字节一个都不动。算不出来、或者结果写不进文件的格子原样留着，Excel / WPS 打开照常能算。
//
// 交给引擎之前的几条保护（每一条都对应调研里实测踩到的坑）：
//   1. 工作簿、每张表都用无原型的对象。公式里只认这里知道的记号（数字、单元格引用、函数调用、表名、TRUE / FALSE、逐字对得上的
//      全局定义名称）：光秃秃的 constructor、没定义的名字、空格交集这些，引擎不报错而是悄悄给一个错值（见 formulaProblem）。
//   2. 函数名和单元格引用改成大写（引擎区分大小写，openpyxl 存的是作者写的那一份）；去掉 _xlfn. / _xlws. 前缀。字符串、
//      带引号的表名、定义名称不动。
//   3. 带数组常量 {…} 的不算：解析器不认，SUM({1,2,3}) 会悄悄算成 5（Excel 是 6）。
//   4. 半截范围（A2:A、A1:B）的不算：引擎认不成引用，SUM(A2:A) 会悄悄算成 0（Excel 是 9）。整列 A:A 可以。
//   5. 单个工作簿最多交给引擎 LIMITS.maxFormulaCells 个公式；单个引用范围最多 LIMITS.maxRangeCells 格（整列的按已用区域封顶）。
//   6. 多格数组公式（t="array" 且 ref 跨多格）、数据表（t="dataTable"）不算：引擎没有数组公式的概念。
//   7. 共享公式：从属格只有 si，按主格的行列偏移平移出来。
//   8. Date 结果按本地时间的年月日换算成序列号（直接减 UTC 的 1899-12-30，东八区的日期会倒退一天）。
import { LIMITS } from "./limits.mjs";
import { rewriteZip } from "./zip.mjs";
import { colName, columnIndex, definedNames, hasCachedValue, listSheets, relationships, scanSheet, sharedStrings } from "./xlsx.mjs";

/** 引擎认的错误码。能写进文件的只有 Excel 自己的那 7 个（WRITABLE_ERRORS）。 */
const ERROR_CODES = { "#NULL!": 0x00, "#DIV/0!": 0x07, "#VALUE!": 0x0f, "#REF!": 0x17, "#NAME?": 0x1d, "#NUM!": 0x24, "#N/A": 0x2a };
/**
 * 能写进 <v t="e"> 的错误名只有这几个。引擎的错误表里还有 #GETTING_DATA、#CALC!、#ERROR!：不是 Excel 文件格式里的标准错误值，
 * 写进去 WPS / Excel 可能提示要修复——这些格子不写，只在报告里列出来。
 */
const WRITABLE_ERRORS = new Set(Object.keys(ERROR_CODES));
/** Excel 一个格子最多放 32767 个字符。 */
const MAX_CELL_TEXT = 32767;
const EPOCH_UTC = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86400000;

// ───────────────────────── 读：xlsx → 模型 ─────────────────────────

/** 引用 "AB12" / "$B$2" → { col（1 基）, row }；不是引用返回 null。 */
export function parseRef(text) {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(String(text ?? ""));
  if (!match) return null;
  let col = 0;
  for (const ch of match[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col, row: Number(match[2]) };
}

/**
 * 打开的工作簿 → 模型：每张表的 XML、单元格、共享公式展开后的公式文本，外加共享字符串和定义名称。
 * zip 是 openZip() 打开的那个（limits 已经查过）。
 */
export function loadModel(zip) {
  const workbook = zip.readText("xl/workbook.xml");
  if (workbook === null) throw new Error("这个文件里没有 xl/workbook.xml，不是 xlsx 工作簿（.xls 请另存为 .xlsx）");
  const sheets = listSheets(workbook, relationships(zip.readText("xl/_rels/workbook.xml.rels") ?? ""));
  if (sheets.length === 0) throw new Error("这个 xlsx 里没有工作表");
  const model = { zip, sheets, shared: sharedStrings(zip.readText("xl/sharedStrings.xml") ?? ""), names: definedNames(workbook) };
  for (const sheet of sheets) {
    const xml = zip.readText(sheet.path);
    sheet.xml = xml;
    const parsed = xml === null ? { cells: [], dimension: null } : scanSheet(xml);
    sheet.cells = parsed.cells;
    sheet.index = new Map(parsed.cells.filter((cell) => cell.ref).map((cell) => [cell.ref, cell]));
    sheet.dimension = parsed.dimension;
  }
  expandSharedFormulas(model);
  return model;
}

/** 共享公式：主格有公式文本和 ref，从属格只有 si。把从属格的公式按行列偏移算出来（只算在内存里，文件里的 <f/> 原样不动）。 */
function expandSharedFormulas(model) {
  for (const sheet of model.sheets) {
    const masters = new Map();
    for (const cell of sheet.cells) {
      if (cell.formulaAttrs?.t === "shared" && cell.formula) masters.set(cell.formulaAttrs.si, cell);
    }
    if (masters.size === 0) continue;
    for (const cell of sheet.cells) {
      if (cell.formulaAttrs?.t !== "shared" || cell.formula) continue;
      const master = masters.get(cell.formulaAttrs.si);
      const from = master ? parseRef(master.ref) : null;
      const to = parseRef(cell.ref);
      if (!from || !to) continue;
      cell.formula = shiftFormula(master.formula, to.row - from.row, to.col - from.col);
    }
  }
}

/** 把主公式按行列偏移平移相对引用（带 $ 的不动；字符串和带引号的表名里的不动）。 */
export function shiftFormula(formula, rowDelta, colDelta) {
  const outside = outsideQuotes(formula);
  return formula.replace(/(\$?)([A-Za-z]{1,3})(\$?)(\d+)/g, (whole, colDollar, colLetters, rowDollar, rowDigits, at) => {
    // 前面紧挨着字母 / 数字 / 下划线 / 点 / $ 的不是引用（函数名 LOG10、名字 abc12）；后面紧跟 ( 或字母数字的也不是。
    if (!outside.has(at) || /[\w.$]/.test(formula[at - 1] ?? "") || /[\w(]/.test(formula[at + whole.length] ?? "")) return whole;
    const start = parseRef(`${colLetters}${rowDigits}`);
    if (!start) return whole;
    const col = colDollar ? colLetters.toUpperCase() : colName(Math.max(1, start.col + colDelta));
    const row = rowDollar ? rowDigits : String(Math.max(1, start.row + rowDelta));
    return `${colDollar}${col}${rowDollar}${row}`;
  });
}

/** 公式里「字符串和带引号的表名之外」的位置（字符串下标的集合）。 */
function outsideQuotes(formula) {
  const outside = new Set();
  let state = "";
  for (let at = 0; at < formula.length; at++) {
    const ch = formula[at];
    if (state === "string") {
      if (ch === '"') state = "";
    } else if (state === "quote") {
      if (ch === "'") state = "";
    } else if (ch === '"') state = "string";
    else if (ch === "'") state = "quote";
    else outside.add(at);
  }
  return outside;
}

/** 一个单元格的值，按引擎认的形状（t：n 数字 / s 文字 / b 布尔 / e 错误）。没有值返回 null；有 <v> 但是空的给一个空格子。 */
function cellValue(cell, shared) {
  if (cell.type === "inlineStr") return cell.inline === null ? null : { t: "s", v: cell.inline };
  if (!hasCachedValue(cell)) return cell.valueText === null ? null : { t: "z", v: undefined };
  const text = cell.valueText;
  if (cell.type === "s") {
    const index = Number(text);
    return { t: "s", v: Number.isFinite(index) ? shared[index] ?? "" : "" };
  }
  if (cell.type === "str") return { t: "s", v: text };
  if (cell.type === "b") return { t: "b", v: text.trim() === "1" };
  if (cell.type === "e") {
    const name = text.trim();
    return { t: "e", v: ERROR_CODES[name] ?? 0, w: WRITABLE_ERRORS.has(name) ? name : "#N/A" };
  }
  const number = Number(text);
  return Number.isFinite(number) ? { t: "n", v: number } : { t: "s", v: text };
}

/** 一张表的已用区域：{ ref: "A1:E45", maxRow, maxCol }。<dimension> 是 A1:B2 这种完整写法就用它，没写按出现过的格子算。 */
function boundsOf(sheet) {
  const dimension = sheet.dimension && /^[A-Za-z]+\d+:[A-Za-z]+\d+$/.test(sheet.dimension) ? sheet.dimension : null;
  let minCol = Infinity;
  let minRow = Infinity;
  let maxCol = 0;
  let maxRow = 0;
  for (const ref of sheet.index.keys()) {
    const parsed = parseRef(ref);
    if (!parsed) continue;
    minCol = Math.min(minCol, parsed.col);
    minRow = Math.min(minRow, parsed.row);
    maxCol = Math.max(maxCol, parsed.col);
    maxRow = Math.max(maxRow, parsed.row);
  }
  const from = dimension ? dimension.split(":")[0] : maxCol ? `${colName(minCol)}${minRow}` : "A1";
  const to = dimension ? dimension.split(":")[1] : maxCol ? `${colName(maxCol)}${maxRow}` : "A1";
  return { ref: `${from}:${to}`, maxRow: Math.max(maxRow, parseRef(to).row), maxCol: Math.max(maxCol, parseRef(to).col) };
}

// ───────────────────────── 模型 → 引擎认的工作簿 ─────────────────────────

/**
 * 模型 → 引擎认的工作簿。只把「有公式、没有缓存值」的格子交给引擎；有缓存值的公式格当成普通值（不重算）。
 * 返回 { workbook, targets, skipped, cachedFormulas }：targets 是交给引擎的格子（写回时用），
 * skipped 是没交给引擎的及原因，cachedFormulas 是原来就有缓存值、这次没碰的公式格数。
 */
function toCalcWorkbook(model) {
  const workbook = { Sheets: Object.create(null), SheetNames: model.sheets.map((sheet) => sheet.name), Workbook: { Names: [] } };
  const targets = [];
  const skipped = [];
  let cachedFormulas = 0;
  const names = nameTables(model);
  for (const name of model.names) {
    // 只把全局的、名字里没有点 / 空格 / 感叹号的交给引擎（它按名字逐字匹配，带点的会被它当成别的东西）。
    if (name.localSheetId !== undefined || !name.name || /[.\s!]/.test(name.name)) continue;
    workbook.Workbook.Names.push({ Name: name.name, Ref: name.ref });
  }
  for (const sheet of model.sheets) {
    if (sheet.xml === null) continue;
    const view = Object.create(null);
    workbook.Sheets[sheet.name] = view;
    const bounds = boundsOf(sheet);
    view["!ref"] = bounds.ref;
    for (const cell of sheet.cells) {
      if (!cell.ref) continue;
      if (cell.formula === null) {
        const value = cellValue(cell, model.shared);
        if (value) view[cell.ref] = value.t === "z" ? { t: "z", v: undefined } : value;
        continue;
      }
      if (hasCachedValue(cell)) {
        // 有缓存值：当成普通值交给引擎，依赖它的公式读的就是文件里的那个数。
        cachedFormulas += 1;
        view[cell.ref] = cellValue(cell, model.shared);
        continue;
      }
      const reason = skipReason(cell, bounds, targets.length, names);
      if (reason) {
        skipped.push({ sheet: sheet.name, ref: cell.ref, reason, formula: cell.formula });
        continue;
      }
      const entry = { t: undefined, v: undefined, f: normalizeFormula(cell.formula) };
      view[cell.ref] = entry;
      targets.push({ sheet: sheet.name, ref: cell.ref, cell, entry });
    }
  }
  return { workbook, targets, skipped, cachedFormulas };
}

/** 这个公式格不交给引擎的原因；可以交给引擎返回 null。 */
function skipReason(cell, bounds, count, names) {
  if (cell.formulaAttrs.t === "dataTable") return "数据表（what-if）公式，这里算不了";
  if (cell.formulaAttrs.t === "array" && rangeCells(cell.formulaAttrs.ref ?? cell.ref) > 1) return "多格数组公式，这里算不了";
  const tooBig = rangeTooBig(cell.formula, bounds);
  if (tooBig) return `引用范围太大（${tooBig}），不交给引擎`;
  if (count >= LIMITS.maxFormulaCells) return `公式超过 ${LIMITS.maxFormulaCells} 个，后面的没算`;
  if (cell.formula.length > LIMITS.maxFormulaLength) return "公式文本太长";
  if (cell.formula.trim() === "") return "公式文本是空的";
  const normalized = normalizeFormula(cell.formula);
  if (isHalfOpenRange(normalized)) return "半截范围（像 A2:A），这里算不了";
  return formulaProblem(normalized, names);
}

/** "A1:A4" 覆盖多少格；不是范围返回 0。 */
function rangeCells(ref) {
  const [from, to] = String(ref ?? "").split(":");
  const start = parseRef(from);
  const end = parseRef(to ?? from);
  if (!start || !end) return 0;
  return (Math.abs(end.col - start.col) + 1) * (Math.abs(end.row - start.row) + 1);
}

/**
 * 交给引擎之前的公式规范化（只改内存里的这一份，文件里的 <f> 原样写回）：
 *   1. 去掉 _xlfn. / _xlws. 前缀：Excel 存文件时给 2007 年以后新增的函数加（_xlfn.SUMIFS、_xlfn.IFERROR），隐式交集的 @ 存成
 *      _xlfn.SINGLE.；引擎按不带前缀的名字找函数。
 *   2. 函数名和单元格引用改成大写：引擎区分大小写（sum(a1:a2) 找不到函数）。Excel 自己存的文件都是大写，openpyxl 存的是作者写的那一份。
 * 只动这两类记号：字符串里、带引号的表名、定义名称都不动。
 */
export function normalizeFormula(formula) {
  const text = String(formula).replace(/(^|[^\w.])(?:_xlfn\.|_xlws\.)(?:SINGLE\.)?(?=[A-Za-z])/g, "$1");
  const outside = outsideQuotes(text);
  return text.replace(/\$?[A-Za-z][A-Za-z0-9._]*\$?\d*(?![A-Za-z0-9_])/g, (token, at) => {
    if (!outside.has(at)) return token;
    // 函数名：后面（隔着空格）跟着左括号。
    let cursor = at + token.length;
    while (cursor < text.length && text[cursor] === " ") cursor++;
    if (text[cursor] === "(") return token.toUpperCase();
    // 单元格引用：A1 / $B$2 / AA12（最多三个字母）。前面紧挨着字母或点的不是（定义名称 myName1）。
    if (/[\w.$]/.test(text[at - 1] ?? "")) return token;
    if (/^\$?[A-Za-z]{1,3}\$?\d+$/.test(token)) return token.toUpperCase();
    return token;
  });
}

/** 把公式里的字符串字面量换成空串（"…" 里的内容不参与记号检查）。 */
export function maskStrings(formula) {
  return formula.replace(/"[^"]*"/g, '""');
}

/**
 * 半截范围：A2:A、A1:B（一头带行号、一头不带）。整列 A:A 不算（要的是规范化之后、大写的公式）。
 * 引擎认不成这种引用：SUM(A2:A) 会悄悄算成 0（Excel 是 9），所以宁可不算。
 */
const HALF_OPEN_RANGE = /(?:^|[^\w$])\$?[A-Z]{1,3}\$?\d+\s*:\s*\$?[A-Z]{1,3}(?![\d$])|(?:^|[^\w$])\$?[A-Z]{1,3}(?![\d!])\s*:\s*\$?[A-Z]{1,3}\$?\d+/;

export function isHalfOpenRange(formula) {
  return HALF_OPEN_RANGE.test(maskStrings(formula));
}

/** 定义名称查起来要的三张表：全局的（原样 / 小写）、只属于某张表的（小写）。 */
function nameTables(model) {
  const names = { exact: new Set(), lower: new Map(), local: new Set() };
  for (const name of model.names) {
    if (!name.name) continue;
    if (name.localSheetId !== undefined) names.local.add(name.name.toLowerCase());
    else {
      names.exact.add(name.name);
      names.lower.set(name.name.toLowerCase(), name.name);
    }
  }
  return names;
}

/**
 * 记号校验：公式（规范化之后的）里，字符串和引号之外的每个记号都得是这里认得的东西。返回第一条有问题的原因；没问题返回 null。
 *
 * 为什么要这道校验：引擎认不出一个记号的时候不报错。整条公式是它不认的东西时，它把公式本身当文字返回——
 * =FOO → "FOO"、=总计 → "总计"、=A1 B1 → "A1B1"、=#REF! → 文字 "#REF!"；记号出现在函数参数里时被当成空格——SUM(FOO) → 0。
 * Excel 里这些是 #NAME? / #VALUE! / #REF!。只算不写时这只是报告里一个错值；写回时就是往用户文件里写错值，所以宁可不算。
 * 顺带把原型成员名（constructor、__proto__）也拦了：引擎查函数表用的是普通对象，不先规范化会顺着原型链摸到东西。
 *
 * 认得的记号：数字、单元格引用（A1 / $B$2）、函数调用（后面跟着左括号；函数不存在时引擎会明确报「Function X not found」）、
 * 表名（后面跟着 !；表不存在时引擎算不出来，但不会悄悄给错值）、TRUE / FALSE、和定义名称逐字一样的全局名称。
 */
export function formulaProblem(normalized, names = { exact: new Set(), lower: new Map(), local: new Set() }) {
  const masked = maskStrings(normalized);
  // 整类不支持的东西。
  if (/[{}]/.test(masked)) return "带数组常量 {…}，这里算不了";
  if (/[[\]]/.test(masked)) return "表的结构化引用（Table1[列]）或者别的工作簿的引用，这里算不了";
  if (masked.includes("@")) return "有隐式交集运算符 @，这里算不了";
  if (masked.includes("..")) return "范围写法不对（像 A1..A2），这里算不了";
  if (/#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)/i.test(masked)) return "公式里直接写着 #REF! 这类错误值（引用已经坏了），这里不算";
  if (masked.includes("#")) return "有 # 号的引用（A1# 这种动态数组的引用），这里算不了";
  // 空格交集和没有逗号的并集：=A1 B1、SUM(A1:A2 B1:B2)。引擎会把前者当文字、后者算成 0。
  if (/(?:^|[^\w$.!])\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?\s+(?=\$?[A-Z])/i.test(masked)) return "用空格表示交集（像 A1 B1），这里算不了";
  // 字符串和引号之外，只该有公式里合法的字符。全角的逗号 / 括号、弯引号这些，引擎不报错：SUM(A1，A2) 会悄悄算成 0。
  // 字符串的字面量已经换成了 ""，这里把两种定界引号（" 和表名的 '）也算合法的。
  const odd = /[^\p{L}\p{N}_$:,+\-*/^%&=<>!.()'" \s]/u.exec(masked);
  if (odd) return `公式里有这里认不了的字符「${odd[0]}」（多半是全角的逗号、括号，或者弯引号），这里算不了`;

  const outside = outsideQuotes(normalized);
  const pattern = /\d*\.?\d+(?:[eE][+-]?\d+)?|[\p{L}_$][\p{L}\p{N}_$.]*/gu;
  const skipSpaces = (from, step) => {
    let at = from;
    while (at >= 0 && at < normalized.length && /\s/.test(normalized[at])) at += step;
    return at >= 0 && at < normalized.length && outside.has(at) ? normalized[at] : "";
  };
  let match;
  while ((match = pattern.exec(normalized)) !== null) {
    const token = match[0];
    if (!outside.has(match.index)) continue; // 带引号的表名里面的
    if (/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) continue; // 数字
    const after = skipSpaces(match.index + token.length, 1);
    if (after === "(" || after === "!") continue; // 函数名、表名
    if (/^\$?[A-Z]{1,3}\$?\d+$/i.test(token) || /^(?:TRUE|FALSE)$/i.test(token)) continue;
    // 整列 / 多列的范围（A:A、$A:$C）：单独一个列号挨着冒号。
    if (/^\$?[A-Z]{1,3}$/i.test(token) && (after === ":" || skipSpaces(match.index - 1, -1) === ":")) continue;
    // 剩下的只能是定义名称。引擎按名字逐字匹配：大小写不一样的、只属于某张表的，它都认不出来。
    const lower = token.toLowerCase();
    if (names.exact.has(token)) {
      // 带点或空格的名称不交给引擎（见 toCalcWorkbook），所以这里也不放行。
      if (/[.\s!]/.test(token)) return `名字「${token}」里带点或空格，这里算不了`;
      continue;
    }
    if (names.lower.has(lower)) return `名字「${token}」和定义的「${names.lower.get(lower)}」大小写不一样（这里区分大小写），这里算不了`;
    if (names.local.has(lower)) return `名字「${token}」只属于某一张表（局部名称），这里算不了`;
    return `名字「${token}」没有定义（Excel 里是 #NAME?），这里不算`;
  }
  return null;
}

/** 「结果是文字，而且就是公式本身」：引擎把这条公式当成文字返回了（记号校验漏过去的情形），不算算出来。 */
function isFormulaEcho(entry) {
  return typeof entry.v === "string" && !/"|&/.test(entry.f) && entry.v.replace(/\s+/g, "") === entry.f.replace(/\s+/g, "");
}

/** 引擎自己的错误（#ERROR!、#CALC!、#GETTING_DATA 这些 Excel 文件格式里没有的错误名）：不是算出来的错误值，是它没算成。 */
export function isEngineError(entry) {
  return entry.t === "e" && !WRITABLE_ERRORS.has(entry.w);
}

function engineErrorReason(name) {
  if (name === "#ERROR!" || !name) {
    return "引擎算这条公式时出了内部错误：多半是公式引用了自己所在的整行或整列（比如在 A 列里写 SUM(A:A)，Excel 也把它当循环引用），或者嵌套太深";
  }
  return `引擎给了它自己的错误「${name}」（不是 Excel 的错误值），这里算不了`;
}

/**
 * 公式里有没有超过 LIMITS.maxRangeCells 格的引用范围，有就返回第一处，没有返回 null。
 * 不单看「单个范围多大」，要看会不会把整张表的 1048576 行都走一遍：开放式的范围（A:A、B2:B）按这张表的已用区域封顶，
 * 写死的范围按写的算。xlsx-calc 会把范围里每一格都走一遍。
 */
export function rangeTooBig(formula, bounds = null) {
  const maxRow = bounds?.maxRow ?? 1048576;
  const maxCol = bounds?.maxCol ?? 16384;
  const pattern = /(?:'[^']*'|[\w.\u4e00-\u9fff]+!)?\$?[A-Za-z]{0,3}\$?\d*\s*:\s*(?:'[^']*'|[\w.\u4e00-\u9fff]+!)?\$?[A-Za-z]{0,3}\$?\d*/g;
  let match;
  while ((match = pattern.exec(formula)) !== null) {
    const text = match[0].replace(/^[\w.\u4e00-\u9fff]+!|^'[^']*'!/, "").replace(/\s+/g, "");
    const [fromRaw, toRaw] = text.split(":");
    const from = /^\$?([A-Za-z]{0,3})\$?(\d*)$/.exec(fromRaw ?? "");
    const to = /^\$?([A-Za-z]{0,3})\$?(\d*)$/.exec(toRaw ?? "");
    if (!from || !to) continue;
    if (from[1] === "" && to[1] === "" && from[2] === "" && to[2] === "") continue;
    const start = { col: from[1] ? columnIndex(from[1]) + 1 : 1, row: from[2] ? Number(from[2]) : 1 };
    const end = { col: to[1] ? columnIndex(to[1]) + 1 : from[1] ? columnIndex(from[1]) + 1 : maxCol, row: to[2] ? Number(to[2]) : maxRow };
    const rows = Math.abs(end.row - start.row) + 1;
    const cols = Math.abs(end.col - start.col) + 1;
    if (rows * cols > LIMITS.maxRangeCells) return match[0];
  }
  return null;
}

// ───────────────────────── 算 ─────────────────────────

/**
 * 算一遍。engine 是公式引擎（xlsx-calc 包导出的那个函数）。
 * 返回 { targets, skipped, cachedFormulas, unsupported, logs, buildMs, calcMs, diagnoseMs, counted }：
 *   targets       交给引擎的格子，算完之后 entry.v 是结果（写回时用）
 *   unsupported   这里没有的函数：{ sheet, ref, formula, functions }
 *   logs          引擎想打到 console.log 的内容（算的那一段把它换走了）
 *   counted       { computed 算出来的, errors 算成错误值的, untouched 没算出结果的 }
 * 引擎遇到算不了的公式会把那一格原样丢下（continue_after_error），不报错也不留原因——所以算完以后，对没动的格子再单独试一遍
 * 把原因拿出来（「Function XLOOKUP not found」这类）。同一条公式文本只试一次，最多试 LIMITS.calcMaxDiagnose 条。
 */
export function calculate(model, engine) {
  const started = performance.now();
  const { workbook, targets, skipped, cachedFormulas } = toCalcWorkbook(model);
  const buildMs = performance.now() - started;
  const result = { targets, skipped, cachedFormulas, unsupported: [], logs: [], buildMs, calcMs: 0, diagnoseMs: 0 };
  const calcAt = performance.now();
  if (targets.length > 0) {
    // xlsx-calc 引用到错误格时会 console.log。worker 的 stdout 已经不接到协议通道上（stdout: true），这里还是把它换走：收进报告。
    const original = console.log;
    console.log = (...args) => {
      result.logs.push(args.map((item) => (item instanceof Error ? item.message : String(item))).join(" "));
    };
    try {
      engine(workbook, { continue_after_error: true });
    } finally {
      console.log = original;
    }
  }
  result.calcMs = performance.now() - calcAt;

  const untouched = [];
  let computed = 0;
  let errors = 0;
  for (const target of targets) {
    const entry = target.entry;
    if (isEngineError(entry)) {
      // 引擎自己的错误（#ERROR!、#CALC!、#GETTING_DATA）：算这条公式时它内部出了错，最常见的是公式引用了自己所在的整行或整列
      // （在 A 列里写 SUM(A:A)，Excel 也当循环引用），递归到栈溢出。这不是 Excel 的错误值，不写进文件，只在报告里说明。
      entry.v = undefined;
      target.engineError = true;
      target.reason = engineErrorReason(entry.w);
      untouched.push(target);
    } else if (entry.t === "e") errors += 1;
    else if (entry.v === undefined) untouched.push(target);
    else if (isFormulaEcho(entry)) {
      // 引擎把这条公式当成文字返回了（记号校验没拦住的不常见写法）：不算算出来，写回时也就不动它。
      entry.v = undefined;
      target.reason = "引擎把这条公式当成了文字返回（认不了它的写法），这里不算";
      untouched.push(target);
    } else computed += 1;
  }
  const reasons = new Map();
  const diagnoseAt = performance.now();
  for (const target of untouched) {
    if (target.reason) continue;
    const formula = target.entry.f;
    let reason = reasons.get(formula);
    if (reason === undefined) {
      reason = reasons.size < LIMITS.calcMaxDiagnose ? diagnose(engine, formula, result.logs) : "没算出结果（同类的公式太多，没有逐条找原因；多半是循环引用，或者引用了不存在的表）";
      reasons.set(formula, reason);
    }
    target.reason = reason;
    const missing = /^这里没有函数 (\S+)$/.exec(reason);
    if (missing) {
      target.unsupported = missing[1];
      result.unsupported.push({ sheet: target.sheet, ref: target.ref, formula: target.cell.formula, functions: [missing[1]] });
    }
  }
  result.diagnoseMs = performance.now() - diagnoseAt;
  result.counted = { computed, errors, untouched: untouched.length };
  return result;
}

/**
 * 查一条公式为什么没算出来：把它单独放进一张空表跑一遍（不带 continue_after_error），让它把原因抛出来。
 * 解析阶段的错（「Function XLOOKUP not found」）是可靠的；求值阶段的错在这张空表里可能和原文件里不一样（引用都成了空格），
 * 所以只有「没有这个函数」当成结论，别的只当线索。
 */
export function diagnose(engine, formula, logs = []) {
  const sheet = Object.create(null);
  sheet.X1 = { f: formula };
  sheet["!ref"] = "A1:X1";
  const workbook = { Sheets: Object.assign(Object.create(null), { Sheet1: sheet }), SheetNames: ["Sheet1"], Workbook: { Names: [] } };
  const original = console.log;
  console.log = (...args) => {
    logs.push(args.map((item) => (item instanceof Error ? item.message : String(item))).join(" "));
  };
  try {
    engine(workbook, { continue_after_error: false });
    return sheet.X1.t === "e" ? `算成错误值 ${sheet.X1.w}` : "解析通过，但没算出结果（多半是循环引用、引用了不存在的表，或运行时类型不对）";
  } catch (error) {
    const message = error && error.message ? String(error.message) : String(error);
    // 引擎的原话是「"Sheet1"!X1: Function XLOOKUP not found」，函数名没去两头的空白。
    const missing = /Function\s+(\S+?)\s+not found$/.exec(message);
    if (missing) return `这里没有函数 ${missing[1]}`;
    return `引擎报：${message}`;
  } finally {
    console.log = original;
  }
}

// ───────────────────────── 写回：结果 → <v> ─────────────────────────

/**
 * 把算出来的结果写进 <v>，写出一个新的 xlsx（outFile）。只动「算出了结果、而且结果写得进文件」的公式格；
 * 每个格子只换开头标签里的 t 和 <v> 那一段，<f>（包括自闭合的 <f/>）、别的属性、别的内容都是原来的字节；
 * 工作表之外的 zip 条目整段照搬（rewriteZip）。
 * 返回 { bytes, written, replaced, skippedValues, writeMs }：written 是「表名!A1=值」的列表，replaced 是改了几个 zip 条目。
 */
export function writeBack(model, result, outFile) {
  const started = performance.now();
  const bySheet = new Map();
  for (const target of result.targets) {
    if (!bySheet.has(target.sheet)) bySheet.set(target.sheet, []);
    bySheet.get(target.sheet).push(target);
  }
  const replacements = new Map();
  const written = [];
  let skippedValues = 0;
  for (const sheet of model.sheets) {
    const targets = bySheet.get(sheet.name);
    if (!targets || sheet.xml === null) continue;
    // 按在 XML 里的位置从左到右排好，一段一段地拼（只拼一遍）。
    targets.sort((left, right) => left.cell.start - right.cell.start);
    const pieces = [];
    let cursor = 0;
    let touched = 0;
    for (const target of targets) {
      const cell = target.cell;
      // 自闭合的格子、位置和前一个重叠的格子不动（不该出现，防一手）。
      if (cell.selfClosing || cell.start < cursor || cell.end <= cursor) continue;
      const value = target.entry.v;
      if (value === undefined) continue; // 没算出来：一个字节不动
      const serialized = serializeValue(target.entry, value);
      if (!serialized) {
        skippedValues += 1;
        continue;
      }
      pieces.push(sheet.xml.slice(cursor, cell.start), rebuildCell(cell, sheet.xml, serialized));
      cursor = cell.end;
      touched += 1;
      written.push(`${sheet.name}!${cell.ref}=${serialized.text}`);
    }
    if (touched === 0) continue;
    pieces.push(sheet.xml.slice(cursor));
    replacements.set(sheet.path, Buffer.from(pieces.join(""), "utf8"));
  }
  const bytes = replacements.size > 0 ? rewriteZip(model.zip, replacements, outFile) : 0;
  return { bytes, written, replaced: replacements.size, skippedValues, writeMs: performance.now() - started };
}

/**
 * 重新拼一个 <c>：开头标签（换掉 t）+ <v> 之前的原样字节 + 新的 <v> + <v> 之后的原样字节。
 * 原来就有 <v>（空的也算）就只换那一段；原来没有 <v> 就按格式的顺序插在 <f> 后面。
 */
function rebuildCell(cell, xml, serialized) {
  // 数字不带 t；别的结果按类型写 t="str" / "b" / "e"。
  let open = cell.openTag.replace(/\s+t="[^"]*"/, "");
  if (serialized.type !== "n") open = open.replace(/>$/, ` t="${serialized.type}">`);
  const value = `<v>${serialized.text}</v>`;
  if (cell.vStart !== -1) return open + xml.slice(cell.openTagEnd, cell.vStart) + value + xml.slice(cell.vEnd, cell.end);
  const at = cell.fEnd !== -1 ? cell.fEnd : cell.openTagEnd;
  return open + xml.slice(cell.openTagEnd, at) + value + xml.slice(at, cell.end);
}

/** 一个结果能不能写进 <v>：能就返回 { type, text }，不能返回 null（这个格子就不动）。 */
export function serializeValue(entry, value) {
  if (Array.isArray(value) && value.length === 1 && !Array.isArray(value[0])) value = value[0]; // INDEX(一维区域, n) 给的是 [值]
  if (entry.t === "e" || value instanceof Error) {
    const name = entry.w || (value instanceof Error ? value.message : "#VALUE!");
    return WRITABLE_ERRORS.has(name) ? { type: "e", text: name } : null;
  }
  if (typeof value === "boolean") return { type: "b", text: value ? "1" : "0" };
  if (value instanceof Date) {
    const serial = serialOf(value);
    return Number.isFinite(serial) ? { type: "n", text: formatNumber(serial) } : null;
  }
  if (typeof value === "string") {
    // Excel 一个格子最多放 32767 个字符，超长的不写（写进去可能提示要修复）。
    if (value.length > MAX_CELL_TEXT) return null;
    return { type: "str", text: encodeXml(value) };
  }
  if (typeof value === "number" && Number.isFinite(value)) return { type: "n", text: formatNumber(value) };
  return null; // null、非有限数、矩阵：Excel 的格子里没有对应的值
}

/**
 * Date → Excel 序列号。按本地时间的年月日时分秒算：公式函数（DATE / EOMONTH / TODAY…）给的是本地零点的 Date，
 * 直接用 getTime() 减 UTC 的 1899-12-30 会差一个时区（东八区写回 -8 小时，日期倒退一天——实测踩到）。
 * 带时间的部分保留到秒；和整日差不到 1 秒的就当整日（免得出现 46369.99999）。
 */
export function serialOf(date) {
  const day = (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - EPOCH_UTC) / MS_PER_DAY;
  const seconds = date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds() + date.getMilliseconds() / 1000;
  const serial = day + seconds / 86400;
  return Math.abs(serial - Math.round(serial)) < 1e-5 ? Math.round(serial) : Math.round(serial * 86400) / 86400;
}

/**
 * 数字按 Excel 的规矩写：最多 15 位有效数字（Excel 自己存的时候也只留 15 位，照 JS 的原文写会出现 0.30000000000000004），
 * 也不用 1e+21 这种科学计数法（<v> 里只认普通小数）。结果不是有限数返回 null。
 */
export function formatNumber(value) {
  const number = Number(value.toPrecision(15));
  if (!Number.isFinite(number)) return null;
  const text = String(number);
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/i.exec(text);
  if (!match) return text;
  const digits = (match[2] + (match[3] ?? "")).replace(/0+$/, "");
  const point = 1 + Number(match[4]);
  const sign = number < 0 ? "-" : "";
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** 写进 XML 的文字：转义 & < >，去掉 XML 不许的控制字符。 */
function encodeXml(text) {
  return String(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// ───────────────────────── 报告 ─────────────────────────

/** 给模型看的一个结果（和写进文件的是同一个写法）。 */
export function showValue(entry) {
  if (entry.t === "e") return entry.w || "#ERROR!";
  const value = entry.v;
  if (value === undefined) return "（没算出来）";
  if (value instanceof Date) return showDate(value);
  if (Array.isArray(value)) return `[${value.flat().join(",")}]`;
  if (typeof value === "string") return value.length > 80 ? `${value.slice(0, 80)}…` : value;
  if (typeof value === "number") return formatNumber(value) ?? String(value);
  return String(value);
}

function showDate(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const midnight = date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0;
  return midnight ? day : `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * worker 的报告 → 给模型看的一段文字。report 是 calc-worker.cjs postMessage 回来的那一份。
 * 第一行是总数和耗时，然后依次是：错误值、这里没有的函数、没算出结果的、没交给引擎的、结果（前若干格）。
 */
export function formatCalcReport(report, { write = false } = {}) {
  const t = report.totals;
  const time = report.timing;
  const lines = [];
  lines.push(
    `[${write ? "xlsx_calc_write" : "xlsx_calc"}] ${report.name}：公式 ${t.formulas} 个，其中 ${t.cached} 个原来就有缓存值（没有重算，以文件里的为准）；` +
      `交给引擎 ${t.targets} 个：算出 ${t.computed} 个，错误值 ${t.errors} 个，没算出结果 ${t.untouched} 个（其中 ${t.unsupported} 个是因为这里没有那个函数），` +
      `另有 ${t.skipped} 个没交给引擎。读 ${time.loadMs} ms，算 ${time.calcMs} ms，总 ${Math.round(report.wallMs)} ms`,
  );
  if (write) {
    lines.push(report.note ? `没有写回：${report.note}` : report.wrote ? `已写回 ${report.name}：补了 ${report.writtenCells} 个格子的缓存值。` : "没有需要补的格（文件没变）。");
  } else {
    lines.push("（只算不写，文件没动。要把结果补进文件，调 xlsx_calc_write。）");
  }
  if (report.errors.length > 0) {
    lines.push(`错误值 ${t.errors} 个（交付前要改）：`);
    for (const item of report.errors) lines.push(`  ${item.cell}  =${item.formula}  →  ${item.value}`);
    if (t.errors > report.errors.length) lines.push(`  …还有 ${t.errors - report.errors.length} 个`);
  }
  if (report.unsupported.length > 0) {
    const functions = [...new Set(report.unsupported.flatMap((item) => item.functions))].sort();
    lines.push(`这里没有的函数：${functions.join("、")}（Excel / WPS 打开后能算；这里不算，写回时这些格子也不动）`);
    for (const item of report.unsupported.slice(0, 20)) lines.push(`  ${item.cell}  =${item.formula}`);
    if (report.unsupported.length > 20) lines.push(`  …还有 ${report.unsupported.length - 20} 个`);
  }
  if (report.untouched.length > 0) {
    lines.push(`另有 ${t.untouchedOther} 个公式没算出结果：`);
    const reasons = new Map();
    for (const item of report.untouched) reasons.set(item.reason, (reasons.get(item.reason) || 0) + 1);
    for (const [reason, count] of reasons) lines.push(`  ×${count}  ${reason}`);
    for (const item of report.untouched.slice(0, 10)) lines.push(`  ${item.cell}  =${item.formula}`);
  }
  if (report.skipped.length > 0) {
    const reasons = new Map();
    for (const item of report.skipped) reasons.set(item.reason, (reasons.get(item.reason) || 0) + 1);
    lines.push(`没交给引擎的 ${t.skipped} 个：${[...reasons].map(([reason, count]) => `${reason} ×${count}`).join("；")}`);
    for (const item of report.skipped.slice(0, 10)) lines.push(`  ${item.cell}  =${item.formula}`);
  }
  if (report.unwritable > 0) lines.push(`有 ${report.unwritable} 个算出来了但结果写不进文件（矩阵、非有限数、Excel 不认的错误名、超过 32767 字的文字），这些格子没动。`);
  if (report.rows.length > 0) {
    lines.push(`结果（前 ${report.rows.length} 个${t.computed > report.rows.length ? `，共 ${t.computed} 个` : ""}）：`);
    for (const item of report.rows) lines.push(`  ${item.cell.padEnd(14)} ${item.value}    =${item.formula}`);
  }
  if (report.sheetFilter && report.rows.length === 0) lines.push(`「${report.sheetFilter}」这张表里没有交给引擎的公式。`);
  return lines.join("\n");
}
