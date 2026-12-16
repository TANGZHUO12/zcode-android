/*
 * Excel 查看：SheetJS（xlsx）0.18.5（Apache-2.0）解析，网格是自己画的。
 *
 * 普通模式：底部下拉框切换工作表；列宽按内容估算，数字右对齐、日期右对齐，
 * 合并单元格用 rowspan/colspan 还原；第一行钉在顶上。
 * 截图模式：只画第一张工作表，白底、无工具条、无滚动条，表格按视口宽度压缩显示。
 * 纸张模式（mode=paper，document_pdf 用）：只画 page 指定的那张工作表，列宽按内容自然算（不压缩、不吸顶），
 * 表格标成内容元素；界面侧按纸张窗口把它切成一块一块（见 DocumentPdfPlan.sheetLayout）。
 *
 * 为了避免手机内存被超大表拖死，每张表最多渲染 2000 行、64 列，超出部分只显示一行提示。
 */

import * as XLSX from "./vendor/xlsx.js";

const MAX_ROWS = 2000;
const MAX_COLS = 64;
const DEFAULT_ROW_HEIGHT = 24;
const MIN_COL_WIDTH = 44;
const MAX_COL_WIDTH = 360;

/** 估算一段文字占几个字符宽（中日韩文字按两个算）。 */
function displayWidth(text) {
  let width = 0;
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0x303e) ||
      (code >= 0x3041 && code <= 0x33ff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0xa000 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff)
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

/** 单元格显示文字：优先用 SheetJS 按数字格式算好的 .w。 */
function cellText(cell) {
  if (!cell) return "";
  if (cell.w != null && cell.w !== "") return String(cell.w);
  if (cell.v == null) return "";
  if (cell.t === "d" && cell.v instanceof Date) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${cell.v.getFullYear()}-${pad(cell.v.getMonth() + 1)}-${pad(cell.v.getDate())}`;
  }
  if (cell.t === "b") return cell.v ? "TRUE" : "FALSE";
  return String(cell.v);
}

function cellKind(cell) {
  if (!cell) return "text";
  if (cell.t === "n" || cell.t === "d") return "num";
  if (cell.t === "b" || cell.t === "e") return "center";
  return "text";
}

/** 把一张工作表画成 <table>。[paper] 是纸张模式：列宽按内容自然算，整张表交给外层滚动区（分块截图用）。 */
function buildSheetTable(worksheet, shot, paper) {
  const range = XLSX.utils.decode_range(worksheet["!ref"] || "A1");
  const rowCount = Math.min(range.e.r - range.s.r + 1, MAX_ROWS);
  const colCount = Math.min(range.e.c - range.s.c + 1, MAX_COLS);
  const endRow = range.s.r + rowCount - 1;
  const endCol = range.s.c + colCount - 1;

  const key = (row, col) => `${row}:${col}`;
  const covered = new Set();
  const anchors = new Map();
  for (const merge of worksheet["!merges"] || []) {
    const startRow = Math.max(merge.s.r, range.s.r);
    const startCol = Math.max(merge.s.c, range.s.c);
    const stopRow = Math.min(merge.e.r, endRow);
    const stopCol = Math.min(merge.e.c, endCol);
    if (startRow > stopRow || startCol > stopCol) continue;
    // 合并区域从可见范围外开始时，可见部分没有内容可显示，跳过。
    if (merge.s.r < range.s.r || merge.s.c < range.s.c) continue;
    anchors.set(key(startRow, startCol), {
      rowspan: stopRow - startRow + 1,
      colspan: stopCol - startCol + 1,
    });
    for (let row = startRow; row <= stopRow; row += 1) {
      for (let col = startCol; col <= stopCol; col += 1) {
        if (row !== startRow || col !== startCol) covered.add(key(row, col));
      }
    }
  }

  // 列宽：先按内容最长的显示宽度估，再参考文件里的 !cols，最后夹在可读范围内。
  const widths = new Array(colCount).fill(0);
  for (let row = range.s.r; row <= endRow; row += 1) {
    for (let col = range.s.c; col <= endCol; col += 1) {
      if (covered.has(key(row, col))) continue;
      const cell = worksheet[XLSX.utils.encode_cell({ r: row, c: col })];
      const text = cellText(cell);
      const firstLine = text.split(/\r?\n/).reduce((longest, line) => (line.length > longest.length ? line : longest), "");
      widths[col - range.s.c] = Math.max(widths[col - range.s.c], displayWidth(firstLine));
    }
  }
  const colWidths = widths.map((chars, index) => {
    const declared = worksheet["!cols"]?.[range.s.c + index]?.w;
    // 截图模式要把整张表压进一屏，长文本列不能把数字列挤没，按 16 个字符封顶；
    // 纸张模式要的是「表格原本的宽度」（一页装不下就切到下一块），所以按自然列宽算。
    const characterWidth = Math.max(chars + 2, Number.isFinite(declared) ? declared : 0, 6);
    const capped = shot && !paper ? Math.min(characterWidth, 16) : characterWidth;
    return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(capped * 7.2 + 10)));
  });
  const totalWidth = colWidths.reduce((sum, width) => sum + width, 0);

  const table = document.createElement("table");
  table.className = paper ? "sheet paper" : shot ? "sheet shot" : "sheet";
  // 纸张模式要按自然宽度排版：表格自己定死宽度（列宽是像素），否则固定表格布局会按容器宽度把列挤回来。
  if (paper) table.style.width = `${totalWidth}px`;

  const colgroup = document.createElement("colgroup");
  for (const width of colWidths) {
    const col = document.createElement("col");
    if (shot && !paper && totalWidth > 0) col.style.width = `${((width / totalWidth) * 100).toFixed(3)}%`;
    else col.style.width = `${width}px`;
    colgroup.append(col);
  }
  table.append(colgroup);

  const tbody = document.createElement("tbody");
  for (let row = range.s.r; row <= endRow; row += 1) {
    const tr = document.createElement("tr");
    const rowHeight = Number(worksheet["!rows"]?.[row]?.hpt);
    if (Number.isFinite(rowHeight) && rowHeight > 0) {
      tr.style.height = `${Math.max(20, Math.min(160, Math.round(rowHeight * (96 / 72))))}px`;
    } else {
      tr.style.height = `${DEFAULT_ROW_HEIGHT}px`;
    }

    for (let col = range.s.c; col <= endCol; col += 1) {
      if (covered.has(key(row, col))) continue;
      const td = document.createElement("td");
      const cell = worksheet[XLSX.utils.encode_cell({ r: row, c: col })];
      const text = cellText(cell);
      td.textContent = text.replace(/\r?\n/g, " ");
      if (text.includes("\n")) td.title = text;
      const kind = cellKind(cell);
      if (kind !== "text") td.classList.add(kind);
      const merge = anchors.get(key(row, col));
      if (merge) {
        td.rowSpan = merge.rowspan;
        td.colSpan = merge.colspan;
        td.classList.add("merged");
        // 合并单元格的内容通常居中显示。
        td.classList.remove("num");
        td.classList.add("center");
      }
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);

  return { table, truncated: rowCount < range.e.r - range.s.r + 1 || colCount < range.e.c - range.s.c + 1 };
}

export async function render({ data, page, shot, paper, ui }) {
  const stage = ui.stage;

  // .xlsx 是 zip 包。SheetJS 会把任意文本当成 CSV 读进来，所以先按文件头挡掉不是 xlsx 的文件，
  // 否则一个损坏的 .xlsx 会显示成一张莫名其妙的文本表。
  const bytes = new Uint8Array(data);
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error("This is the old .xls format, which isn't supported yet. Save it as .xlsx first.");
    throw new Error("The Excel file is damaged or not in .xlsx format, so it can't be opened.");
  }

  let workbook;
  try {
    workbook = XLSX.read(bytes, {
      type: "array",
      cellDates: true,
      cellNF: true,
      cellText: true,
      dense: false,
    });
  } catch (error) {
    console.error(error);
    throw new Error("The Excel file is damaged or in an unsupported format, so it can't be opened.");
  }

  const names = workbook.SheetNames || [];
  if (names.length === 0) throw new Error("The Excel file has no sheets.");
  ui.setPages(names.length);

  const host = document.createElement("div");
  host.className = "sheet-scroll";
  stage.append(host);

  const target = Math.max(1, Math.min(Number.isFinite(page) ? page : 1, names.length));
  if (!shot && target > 1) ui.setNotice(`Jumping to sheet ${target}.`);

  // 截图模式也画 page 指定的那张工作表（不给就是第一张）。
  let current = target;
  let showToolbar = null;

  const draw = (index) => {
    current = index;
    const worksheet = workbook.Sheets[names[index - 1]];
    host.replaceChildren();
    if (!worksheet || !worksheet["!ref"]) {
      const empty = document.createElement("p");
      empty.textContent = "This sheet is empty.";
      empty.style.cssText = "margin:24px 4px;color:#57606a;font-size:14px;";
      host.append(empty);
      if (showToolbar) showToolbar();
      return;
    }
    const { table, truncated } = buildSheetTable(worksheet, shot, paper);
    if (paper) table.setAttribute("data-zcode-content", "");
    host.append(table);
    if (truncated) {
      ui.setNotice(`This sheet is large; only the first ${MAX_ROWS} rows and ${MAX_COLS} columns are shown.`);
    } else {
      ui.clearNotice();
    }
    if (showToolbar) showToolbar();
  };

  if (!shot && names.length > 1) {
    showToolbar = () => {
      ui.setToolbar([
        { status: `Sheet ${current} / ${names.length}` },
        { spacer: true },
        {
          select: true,
          ariaLabel: "Select sheet",
          options: names.map((name, index) => {
            const hidden = workbook.Workbook?.Sheets?.[index]?.Hidden ? " (hidden)" : "";
            return { value: String(index + 1), label: `${index + 1}. ${name}${hidden}` };
          }),
          value: String(current),
          onChange: (value) => {
            stage.scrollTop = 0;
            stage.scrollLeft = 0;
            draw(Number.parseInt(value, 10));
          },
        },
      ]);
    };
  }

  draw(current);
  stage.scrollTop = 0;
  stage.scrollLeft = 0;

  return names.length;
}
