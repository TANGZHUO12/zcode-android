// 文档自检（1.5.9，用户 2026-12-08 定）：docx_lint / xlsx_lint / pptx_lint。模型写完一份文档、交给用户之前跑一遍，拿回一张问题清单。
//
// 上游桌面端的文档插件也有一套自检脚本（postcheck.py、xlsx.py），但那些是 Python 写的，靠 python-docx、LibreOffice，
// 这个 App 里都没有。这里用 Node 自己查：引擎已有的最小 zip 读取器把文档拆开，直接看里面的 XML。
// 不引第三方库，也不做公式重算和版面渲染（没有渲染器）——要算公式用 xlsx_calc，要「看一眼效果」用 document_screenshot。
//
// 查什么：结构能不能打开（部件齐不齐、关系对不对、XML 合不合法），以及几类最常见的排版坑：
// 中文字体、行距、表格和图片超宽、目录、占位符文字；Excel 的错误值、合并单元格重叠、列宽、冻结表头；PPT 的比例、溢出、占位符。
// 结论分两级：「必须改」（打不开、内容明显坏）和「建议改」（能打开，但版面或规范上欠妥）。
// 查的都是能从文件里确定的事实，不猜内容写得好不好。
import { statSync } from "node:fs";
import { extname } from "node:path";
import { LIMITS } from "./limits.mjs";
import { openZip } from "./zip.mjs";
import { hasCachedValue, scanSheet } from "./xlsx.mjs";

const TWIPS_PER_CM = 567;
const EMU_PER_TWIP = 635;

/** Word / WPS / PowerPoint 里一般都有的字体。用了表外的字体，打开时会被换成别的，版面跟着变。 */
const SAFE_FONT = /^(宋体|黑体|仿宋|楷体|微软雅黑|等线|新宋体|幼圆|华文[\u4e00-\u9fff]+|方正[\u4e00-\u9fff]+|思源[\u4e00-\u9fff]+|Noto [\w ]+|Source Han \w+|Calibri|Cambria|Cambria Math|Arial|Arial Black|Times New Roman|Georgia|Verdana|Tahoma|Trebuchet MS|Courier New|Segoe UI|Consolas|Impact|Helvetica|sans-serif|serif|monospace|system-ui)$/i;

const PLACEHOLDERS = [
  [/TODO|TBD|FIXME/i, "TODO / TBD / FIXME"],
  [/X{3,}/, "XXX"],
  [/\{\{[^}]{1,40}\}\}/, "{{ … }}"],
  [/\[(?:待填|待补|待定|占位)[^\]]*\]|【(?:待填|待补|待定|占位)[^】]*】/, "「待填 / 占位」标记"],
  [/Lorem ipsum/i, "Lorem ipsum"],
];

/** 每种格式：必需的部件、主文档关系的类型、正文怎么查。 */
const KINDS = {
  docx: {
    label: "Word",
    required: ["word/document.xml"],
    officeDocumentType: "officeDocument/2006/relationships/officeDocument",
    body: lintDocx,
  },
  xlsx: {
    label: "Excel",
    required: ["xl/workbook.xml"],
    officeDocumentType: "officeDocument/2006/relationships/officeDocument",
    body: lintXlsx,
  },
  pptx: {
    label: "PPT",
    required: ["ppt/presentation.xml"],
    officeDocumentType: "officeDocument/2006/relationships/officeDocument",
    body: lintPptx,
  },
};

/**
 * 自检一份文档。返回 { kind, must, should, checked, text }：must / should 是问题清单，text 是给模型看的那段话。
 * 文件打不开不算抛错——算一条「必须改」。
 */
export function lintDocument(file) {
  const kind = extname(file).slice(1).toLowerCase();
  const spec = KINDS[kind];
  if (!spec) throw new Error(`自检只支持 docx / xlsx / pptx（这个是 .${kind || "没有扩展名"}）`);
  // 文件本身找不到、不是普通文件：这是调用方给错了路径，不是文档有问题，直接报错。
  const info = runCatching(() => statSync(file));
  if (!info || !info.isFile()) throw new Error(`找不到这个文件：${file}`);
  if (info.size === 0) throw new Error(`这个文件是空的：${file}`);
  const report = { must: [], should: [], checked: [] };
  try {
    const zip = openZip(file, LIMITS);
    try {
      lintStructure(zip, spec, report);
      spec.body(zip, report);
    } finally {
      zip.close();
    }
  } catch (error) {
    report.must.push(`打不开：${error.message}`);
  }
  return { kind, must: report.must, should: report.should, checked: report.checked, text: format(spec.label, report) };
}

/** 不管抛什么错都只要一句原因（statSync 的错是英文的）。 */
function runCatching(body) {
  try {
    return body();
  } catch {
    return null;
  }
}

function format(label, report) {
  const list = (title, items) => (items.length === 0 ? "" : `${title}：\n${items.map((item, index) => `${index + 1}. ${item}`).join("\n")}\n`);
  const head = report.must.length === 0 && report.should.length === 0
    ? `${label} 文档自检：没有发现问题。`
    : `${label} 文档自检：${report.must.length} 处必须改，${report.should.length} 处建议改。`;
  return `${head}\n${list("必须改", report.must)}${list("建议改", report.should)}查了：${report.checked.join("、")}。`;
}

// ── 三种格式共有的：结构 ──────────────────────────────────────────────────────

function lintStructure(zip, spec, report) {
  const must = report.must;
  report.checked.push("结构完整性");
  if (!zip.has("[Content_Types].xml")) must.push("缺少 [Content_Types].xml：Word / Excel / WPS 会把它当成损坏的文件");
  for (const part of spec.required) if (!zip.has(part)) must.push(`缺少必需的部分 ${part}：这不是一份完整的 ${spec.label} 文件`);

  report.checked.push("部件关系");
  const root = zip.readText("_rels/.rels") ?? "";
  if (root === "") must.push("缺少 _rels/.rels（这份文件的入口），打开会提示需要修复");
  else if (!root.includes(spec.officeDocumentType)) must.push("_rels/.rels 里没有指向主文档的那条关系，打开会提示需要修复");
  let broken = 0;
  const examples = [];
  for (const name of zip.names) {
    if (!name.endsWith(".rels")) continue;
    // word/_rels/document.xml.rels 是 word/document.xml 的关系表：相对目标从 word/ 往下算。
    const source = name.replace(/(^|\/)_rels\//, "$1").replace(/\.rels$/, "");
    const base = source.includes("/") ? source.slice(0, source.lastIndexOf("/") + 1) : "";
    for (const match of (zip.readText(name) ?? "").matchAll(/<Relationship\b([^>]*)>/g)) {
      if (/TargetMode="External"/.test(match[1])) continue;
      const target = /Target="([^"]*)"/.exec(match[1])?.[1];
      if (!target) continue;
      if (!zip.has(joinPart(base, target))) {
        broken++;
        if (examples.length < 3) examples.push(`${name} → ${target}`);
      }
    }
  }
  if (broken > 0) must.push(`有 ${broken} 处关系指向不存在的部件（${examples.join("；")}），打开会提示需要修复`);

  report.checked.push("XML 格式");
  let bad = 0;
  const badExamples = [];
  for (const name of zip.names) {
    if (!/\.(xml|rels)$/.test(name)) continue;
    const problem = xmlProblem(zip.readText(name) ?? "");
    if (problem) {
      bad++;
      if (badExamples.length < 3) badExamples.push(`${name}（${problem}）`);
    }
  }
  if (bad > 0) must.push(`有 ${bad} 个部件的 XML 格式不对：${badExamples.join("；")}`);
}

/**
 * 关系表里的目标 → zip 里的名字。两种写法：
 *  - 以 / 开头的**从包根算**（不接所在目录），比如 xlsx 的工作表常写成 /xl/worksheets/sheet1.xml；
 *  - 其余从关系表所在的目录往下算，可以用 ../ 往上退。
 */
function joinPart(base, target) {
  const parts = (target.startsWith("/") ? target : base + target).split("/");
  const out = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** XML 哪里不合法；合法返回 null。只看结构：标签配不配对、实体有没有声明。 */
function xmlProblem(xml) {
  const body = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(\[[^\]]*\])?>/g, "");
  if (body.includes("<!--") || body.includes("]]>") || body.includes("<?")) return "注释、CDATA 或处理指令没有闭合";
  const stack = [];
  let last = 0;
  const tag = /<(\/)?([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/)?\s*>/g;
  for (let match = tag.exec(body); match; match = tag.exec(body)) {
    if (body.slice(last, match.index).includes("<")) return "有一个标签没写完整";
    last = tag.lastIndex;
    if (match[1]) {
      const open = stack.pop();
      if (open !== match[2]) return `</${match[2]}> 和 <${open ?? "（前面没有开标签）"}> 对不上`;
    } else if (!match[4]) {
      stack.push(match[2]);
    }
  }
  if (stack.length > 0) return `<${stack[stack.length - 1]}> 没有闭合`;
  for (const entity of body.matchAll(/&([^;&\s<]+);/g)) {
    if (!/^(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+)$/.test(entity[1])) return `用了没声明的实体 &${entity[1]};`;
  }
  return null;
}

/** 去掉标签后的文字（只用来数字数、找占位符）。 */
function textOf(xml) {
  return xml.replace(/<[^>]+>/g, "");
}

function hasCjk(text) {
  return /[\u3400-\u9fff]/.test(text);
}

function placeholderFindings(text) {
  const found = [];
  for (const [pattern, label] of PLACEHOLDERS) {
    const match = pattern.exec(text);
    if (match) found.push(`${label}（「${match[0].slice(0, 30)}」）`);
  }
  return found;
}

function unsafeFonts(names) {
  return [...new Set(names)].filter((name) => name && !SAFE_FONT.test(name));
}

function cm(twips) {
  return `${(twips / TWIPS_PER_CM).toFixed(1)} cm`;
}

// ── Word ─────────────────────────────────────────────────────────────────────

function lintDocx(zip, report) {
  const document = zip.readText("word/document.xml") ?? "";
  const styles = zip.readText("word/styles.xml") ?? "";
  const settings = zip.readText("word/settings.xml") ?? "";
  const core = zip.readText("docProps/core.xml") ?? "";
  const text = textOf(document);

  report.checked.push("正文");
  if (text.trim() === "") report.must.push("正文是空的（word/document.xml 里没有任何文字）");

  // 版心：最后一节给的页宽减左右页边距。没有写就按 Word 的默认值（不查超宽）。
  const section = document.slice(document.lastIndexOf("<w:sectPr"));
  const page = Number(/<w:pgSz\b[^>]*\bw:w="(\d+)"/.exec(section)?.[1]);
  const left = Number(/<w:pgMar\b[^>]*\bw:left="(\d+)"/.exec(section)?.[1] || 0);
  const right = Number(/<w:pgMar\b[^>]*\bw:right="(\d+)"/.exec(section)?.[1] || 0);
  const content = page > 0 ? page - left - right : 0;

  if (content > 0) {
    report.checked.push("表格宽度", "图片宽度");
    blocks(document, "w:tbl").forEach((table, index) => {
      const width = [...table.matchAll(/<w:gridCol\b[^>]*\bw:w="(\d+)"/g)].reduce((sum, match) => sum + Number(match[1]), 0);
      // 留 40 twip（约 0.7 mm）的余量：Word 自己写出来的表格常有这一点点出入。
      if (width > content + 40) report.must.push(`第 ${index + 1} 个表格宽 ${cm(width)}，超过版心 ${cm(content)}，右边会被裁掉`);
    });
    for (const match of document.matchAll(/<wp:extent\b[^>]*\bcx="(\d+)"/g)) {
      const width = Number(match[1]) / EMU_PER_TWIP;
      if (width > content + 40) report.must.push(`有一张图片宽 ${cm(width)}，超过版心 ${cm(content)}，会被裁掉或撑出页面`);
    }
  }

  const cjk = hasCjk(text);
  const where = document + styles;
  const fontTags = [...where.matchAll(/<w:rFonts\b([^>]*)\/?>/g)].map((match) => match[1]);
  // 只从 rFonts 取字体；w:lang 的 eastAsia 是语言代码，不是字体名。
  const fonts = unsafeFonts(fontTags.flatMap((attrs) => [...attrs.matchAll(/\bw:(?:ascii|hAnsi|eastAsia|cs)="([^"]+)"/g)].map((match) => match[1])));
  if (fontTags.length > 0 || cjk) report.checked.push("中文字体");
  if (cjk && fontTags.length > 0 && fontTags.every((attrs) => !/\bw:eastAsia=/.test(attrs))) {
    report.should.push(`有中文，但 ${fontTags.length} 处字体声明都没写东亚字体（w:eastAsia）：中文会回退到默认字体，和英文不是一套`);
  }
  if (fonts.length > 0) report.should.push(`用了多数电脑上没有的字体：${fonts.join("、")}——打开时会被换成别的，版面跟着变。换成宋体、微软雅黑、仿宋、Calibri 这类常见的`);

  // 行距不检查：docx 库里 w:line 不写 w:lineRule 就是「倍数行距」（Word 默认的 auto，240 = 1 倍，312 = 1.3 倍），
  // 这是正常的写法。以前这里会报「没写 lineRule」，照它改反而会把倍数行距改坏成固定磅值（2026-12-12 发现并删掉）。

  let run = 0;
  let longest = 0;
  for (const paragraph of blocks(document, "w:p")) {
    if (/<w:(?:t|drawing|pict|br|tab|fldChar|instrText|sectPr)\b/.test(paragraph)) run = 0;
    else longest = Math.max(longest, ++run);
  }
  const empties = longest;
  if (empties >= 3) {
    report.checked.push("空段落");
    report.should.push(`有连续 ${empties} 个空段落：想留空白用段前段后间距（w:spacing w:before / w:after），空行在不同软件里高度不一样`);
  }

  const headings = [...document.matchAll(/<w:pStyle\b[^>]*\bw:val="Heading[1-6]"/g)].length + [...document.matchAll(/<w:pStyle\b[^>]*\bw:val="[1-6]"/g)].length;
  const hasToc = /<w:instrText\b[^>]*>[^<]*\bTOC\b/.test(document);
  if (headings >= 3) {
    report.checked.push("目录");
    if (!hasToc) report.should.push(`有 ${headings} 个标题但没有目录（TOC 域）：长文档建议加目录`);
    else if (!/<w:updateFields\b[^>]*\bw:val="(?:true|1)"/.test(settings)) {
      report.should.push("有目录域，但 settings.xml 里没写 w:updateFields：Word / WPS 打开时目录是空的，要点一下「更新域」才有内容");
    }
  }

  report.checked.push("占位符");
  const placeholders = placeholderFindings(text);
  if (placeholders.length > 0) report.should.push(`正文里有像占位符的文字：${placeholders.join("、")}`);
  if (/<dc:title[\s>]/.test(core) === false) report.should.push("没有写文档标题（docProps/core.xml 里的 dc:title）：显示在文件属性和窗口标题上");
}

/** XML 里某个标签的整块内容（不含嵌套的同名块）：[xml] 里所有 <tag …>…</tag>，自闭合的算一块空的。 */
function blocks(xml, tag) {
  const out = [];
  const open = new RegExp(`<${tag}\\b[^>]*?(?<!/)>|<${tag}\\b[^>]*/>`, "g");
  const close = `</${tag}>`;
  for (let match = open.exec(xml); match; match = open.exec(xml)) {
    if (match[0].endsWith("/>")) {
      out.push(match[0]);
      continue;
    }
    const end = xml.indexOf(close, open.lastIndex);
    if (end === -1) break;
    out.push(xml.slice(match.index, end + close.length));
    open.lastIndex = end + close.length;
  }
  return out;
}

// ── Excel ────────────────────────────────────────────────────────────────────

function lintXlsx(zip, report) {
  const workbook = zip.readText("xl/workbook.xml") ?? "";
  const styles = zip.readText("xl/styles.xml") ?? "";
  const sheets = zip.names.filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name)).sort();
  if (sheets.length === 0) report.must.push("工作簿里一张工作表都没有");
  if (!/<sheet\b/.test(workbook)) report.must.push("xl/workbook.xml 里没有登记任何工作表：打开后是空的");

  report.checked.push("公式", "错误值", "合并单元格", "列宽", "冻结表头");
  let formulas = 0;
  let uncached = 0;
  let errors = 0;
  let noColumns = 0;
  let noFreeze = 0;
  let overlapping = 0;
  for (const name of sheets) {
    const xml = zip.readText(name) ?? "";
    // 公式和错误值按单元格数（和 read_document、xlsx_calc 共用 scanSheet）。以前用正则数「<c t="e"> 后面紧跟 <v>」，
    // 公式格的 <c> 和 <v> 之间隔着 <f>，全漏了——xlsx_calc_write 把算出来的 #DIV/0! 写进文件之后 lint 反而查不出（1.6.8 修）。
    for (const cell of scanSheet(xml).cells) {
      if (cell.formula !== null) {
        formulas++;
        if (!hasCachedValue(cell)) uncached++;
      }
      if (cell.type === "e" && hasCachedValue(cell)) errors++;
    }
    if (!/<col\b/.test(xml)) noColumns++;
    if (!/<pane\b[^>]*\bstate="frozen"/.test(xml) && [...xml.matchAll(/<row\b/g)].length > 10) noFreeze++;
    const ranges = [...xml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"/g)].map((match) => [...cells(match[1]), ...cells(match[2])]);
    for (let i = 0; i < ranges.length && i < 500; i++) {
      for (let j = i + 1; j < ranges.length && j < 500; j++) if (overlap(ranges[i], ranges[j])) overlapping++;
    }
  }
  if (errors > 0) report.must.push(`有 ${errors} 个错误值（#REF!、#VALUE!、#DIV/0! 这些）：公式引用的位置不对，或者用了这里算不出来的函数。调 xlsx_calc 能看到每一格的公式和结果`);
  if (overlapping > 0) report.must.push(`有 ${overlapping} 对合并单元格互相重叠：打开会提示需要修复`);
  // lint 自己不重算，只查文件里确定的事实；要结果让模型调 xlsx_calc。
  if (uncached > 0) {
    report.should.push(`有 ${formulas} 个公式，其中 ${uncached} 个还没有算好的结果（openpyxl 这类库写出来的公式格就是这样，read_document 读到的是公式文本）：调 xlsx_calc 算一遍，核对错误值和这里没有的函数；要在打开前就有数，用 xlsx_calc_write 把结果补进文件。只有真正需要活表时才用公式，其余直接写算好的值`);
  } else if (formulas > 0) {
    report.should.push(`有 ${formulas} 个公式（都有算好的结果）。只有真正需要活表时才用公式，其余直接写算好的值`);
  }
  if (noColumns > 0) report.should.push(`有 ${noColumns} 张工作表没设列宽：打开时是默认宽度，长内容会被截断或挤在一起`);
  if (noFreeze > 0) report.should.push(`有 ${noFreeze} 张超过 10 行的工作表没冻结表头：往下翻就看不到列名了`);
  const fonts = unsafeFonts([...styles.matchAll(/<name\b[^>]*\bval="([^"]+)"/g)].map((match) => match[1]));
  if (fonts.length > 0) {
    report.checked.push("字体");
    report.should.push(`用了多数电脑上没有的字体：${fonts.join("、")}——打开时会被换成别的`);
  }
  report.checked.push("占位符");
  // 共享字符串之外，openpyxl 写的 inlineStr / str 单元格也在工作表里（以前只看 sharedStrings.xml，那两种会漏）。
  const textParts = [textOf(zip.readText("xl/sharedStrings.xml") ?? "")];
  for (const name of zip.names.filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry))) {
    textParts.push(...[...(zip.readText(name) ?? "").matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((match) => match[1]));
  }
  const placeholders = placeholderFindings(textParts.join("\n"));
  if (placeholders.length > 0) report.should.push(`单元格里有像占位符的文字：${placeholders.join("、")}`);
}

/** "A12" → [列号, 行号]。 */
function cells(reference) {
  const match = /^([A-Z]+)(\d+)$/.exec(reference);
  if (!match) return [0, 0];
  let column = 0;
  for (const letter of match[1]) column = column * 26 + (letter.charCodeAt(0) - 64);
  return [column, Number(match[2])];
}

function overlap(a, b) {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

// ── PPT ──────────────────────────────────────────────────────────────────────

function lintPptx(zip, report) {
  const presentation = zip.readText("ppt/presentation.xml") ?? "";
  const slides = zip.names.filter((name) => /^ppt\/slides\/[^/]+\.xml$/.test(name)).sort(bySlideNumber);
  if (slides.length === 0) report.must.push("一份幻灯片都没有");
  if (!/<p:sldId\b/.test(presentation)) report.must.push("ppt/presentation.xml 里没有登记任何幻灯片：打开后是空的");

  report.checked.push("页面比例", "文字溢出", "占位符", "中文字体");
  const cx = Number(/<p:sldSz\b[^>]*\bcx="(\d+)"/.exec(presentation)?.[1]);
  const cy = Number(/<p:sldSz\b[^>]*\bcy="(\d+)"/.exec(presentation)?.[1]);
  if (cx > 0 && cy > 0) {
    const ratio = cx / cy;
    if (Math.abs(ratio - 16 / 9) > 0.02 && Math.abs(ratio - 4 / 3) > 0.02) {
      report.should.push(`幻灯片比例是 ${(ratio).toFixed(2)}:1，不是常见的 16:9 或 4:3：投影和手机上看会多出黑边`);
    }
  }
  const theme = (zip.readText("ppt/theme/theme1.xml") ?? "") + (zip.readText("ppt/slideMasters/slideMaster1.xml") ?? "");
  let missingEastAsia = false;
  slides.forEach((name, index) => {
    const xml = zip.readText(name) ?? "";
    const text = [...xml.matchAll(/<a:t\b[^>]*>([^<]*)<\/a:t>/g)].map((match) => match[1]).join("");
    if (/Click to add|单击此处添加|点击添加/.test(text)) report.must.push(`第 ${index + 1} 页还有没替换的占位文字（「${/Click to add|单击此处添加|点击添加/.exec(text)[0]}…」）`);
    if (text.trim() === "" && !/<p:pic\b/.test(xml)) report.should.push(`第 ${index + 1} 页是空的（没有文字也没有图片）`);
    // 这一页自己没声明东亚字体、主题里也没有，才算缺。
    if (hasCjk(text) && !/<a:ea\b[^>]*\btypeface="[^"]+"/.test(xml + theme)) missingEastAsia = true;
    for (const shape of blocks(xml, "p:sp")) {
      const length = [...shape.matchAll(/<a:t\b[^>]*>([^<]*)<\/a:t>/g)].reduce((sum, match) => sum + match[1].length, 0);
      if (length > 300 && !/<a:normAutofit\b/.test(shape)) report.should.push(`第 ${index + 1} 页有一个文本框放了 ${length} 个字又没开「自动缩放」：多半会溢出框外，拆成两页或减少文字`);
    }
    const placeholders = placeholderFindings(text);
    if (placeholders.length > 0) report.should.push(`第 ${index + 1} 页有像占位符的文字：${placeholders.join("、")}`);
  });
  if (missingEastAsia) report.should.push("有中文，但没有声明东亚字体（a:ea typeface）：中文会用主题里的默认字体，和英文不是一套");
  // 字体要扫所有页（以前只扫第 1 页，第 2 页以后用了坏字体不报）。
  const slideFonts = [];
  for (const name of zip.names.filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry))) {
    slideFonts.push(...[...(zip.readText(name) ?? "").matchAll(/\btypeface="([^"]+)"/g)].map((match) => match[1]));
  }
  const fonts = unsafeFonts(slideFonts);
  if (fonts.length > 0) report.should.push(`用了多数电脑上没有的字体：${fonts.join("、")}——放映时会被换成别的`);
}

function bySlideNumber(a, b) {
  return Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, ""));
}
