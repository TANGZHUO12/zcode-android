---
name: documents
description: 读和写文档。读：docx、xlsx、pptx、pdf、rtf、odt、epub，以及 GBK/GB18030 的 txt、csv 等纯文本（用户发来文件、或 Read 读出来是乱码时用）。写：Word/docx（报告、合同、公文、简历、论文）、Excel/xlsx（表格、预算、数据分析、汇总）、PPT/pptx（演示文稿、汇报、路演、培训课件）；也用来修改和自检这些文件。
---

# 读和写文档

两条路，先分清用户要哪条：

- **读**：用户发来一个文件，或让你看里面写了什么 → 用 `read_document`，见下面第一节。
- **写**：用户要一份 Word / Excel / PPT → 写脚本调库，跑通后自检，见第二节。

写出来的产物一律放**当前工作区**，用相对路径；只有用户明确说「放到我能找到的地方」才放 `Download`。

## 一、读文档

除了纯文本，别的文档都用 `read_document` 读（工具全名 `mcp__zcode_documents__read_document`）。
`Read` 只认文本、图片、视频和 PDF（PDF 在手机上不一定有渲染器），Office 文件用 Read 会读成乱码。图片两种都能读：小的用哪个都行。

    read_document(path="报告.docx")                 # 工作区里的文件用相对路径
    read_document(path="/storage/emulated/0/Download/报告.docx")   # 用户放在下载文件夹里的
    read_document(path="…/预算.xlsx", sheet="汇总")
    read_document(path="…/手册.pdf", pages="1-10")
    read_document(path="…/长文档.txt", range="1-400")
    read_document(path="…/截图.png")               # 图片：小的直接把图发给你；太大的会提示改用 document_screenshot

### 支持的格式

| 格式 | 能读到 |
|---|---|
| docx | 标题层级、段落、列表、表格（markdown）、图片占位符 |
| xlsx | 工作表名、单元格（共享字符串/数字/布尔/公式缓存值）、日期、合并单元格 |
| pptx | 每页标题 + 正文要点，按幻灯片顺序 |
| pdf | 文本层（按页）；**没有文字层的页（扫描页、纯图片）会在第一行列出页码**——那些页用 `document_screenshot` 的 `page` 当图看 |
| png / jpg / webp / gif | 小图（150KB 以内）直接把图发给你，第一行有尺寸；太大的提示改用 `document_screenshot` |
| rtf / odt / epub | 正文；epub 按章节分页，rtf 按行分页 |
| txt / csv / tsv / md / json / jsonl / log / ini / srt / vtt / yaml / html / xml | 自动识别 UTF-8、UTF-16、GB18030（中文老文件常见）；按行分页 |

旧格式 `doc` / `xls` / `ppt` 不支持，会提示另存为新格式。

### 怎么读大文档

- 先看结构：`mode="outline"`（PDF 给页数、xlsx 给表名和行数、pptx 给页数）。
- 再分页读：`pages`（PDF/pptx）、`sheet` + `range`（xlsx）、`range`（txt/csv/rtf 这些按行的）。
- 返回的第一行是元信息（共多少页/行、本次读了多少、怎么继续）；结尾若被截断会说明。

### 注意

- 表格优先整表读，不要一列一列反复读。
- `xlsx` 里公式给的是上一次算出来的值，不会重新计算。
- `pdf` 里没有文字层的页（扫描件、纯图片页）读不出字，这里**没有 OCR**：能看图的模型用 `mcp__zcode_browser__document_screenshot`
  （`path` 指向这个 PDF，`page` 填页码）一页一页看；页数多的先看 `mode="outline"` 的页数，挑关键的页看。不能看图的，如实告诉用户
  读不出图片里的字，请他提供文字版。别对同一页反复试。
- 不要用 Bash 里的 `unzip` 去拆 docx/xlsx——直接 `read_document`。

## 二、写文档

### 先选路

| 用户要的 | 用什么 | 先读哪份资料 |
|---|---|---|
| Word、docx、报告、合同、公文、简历、论文、试卷、文案 | 写 `.cjs` 脚本，`require("docx")` | 本技能目录下 `references/docx-js-core.md` |
| Excel、xlsx、表格、台账、预算、汇总、数据分析 | `python_run`，用 openpyxl / pandas | 本技能目录下 `references/xlsx-design.md` |
| PPT、pptx、演示文稿、汇报、路演、培训课件 | 写 `.cjs` 脚本，`require("pptxgenjs")` | 本技能目录下 `references/pptx-pptxgenjs.md` |

三个库都是随 App 带的（`docx`、`pptxgenjs` 由引擎设好 `NODE_PATH`，直接按包名 `require`），**不用安装任何东西**。

### 通用流程（三种格式一样）

1. **定文件**：要几个文件、叫什么名字、放工作区哪里。默认不动用户给的原文件；要改就另存 `原名_updated.xxx`。
2. **读规范**：先读 `references/common-rules.md`（字体、字号、行距、页边距、占位符、通用禁令），再读对应格式的参考资料；有匹配的场景就读 `scenes/` 里那一份。
3. **写**：Word / PPT 用 Write 工具写 `.cjs` 脚本；Excel 直接用 `python_run` 写 Python。
4. **跑**：Word / PPT 用 Bash 执行 `node 脚本.cjs`；Excel 用 `python_run`。看输出和退出码，报错就改脚本重跑，不要手改产物。
5. **自检**：`mcp__zcode_documents__docx_lint` / `xlsx_lint` / `pptx_lint`，参数 `path`（工作区相对路径或绝对路径）。结果分「必须改」和「建议改」，带数量；**先把「必须改」清零**，再挑「建议改」。
6. **看版面**：`mcp__zcode_browser__document_screenshot`，参数 `path`（可选 `page`：PDF 的页码、PPT 的幻灯片号、Excel 的工作表序号、Word 的第几屏，不给就是第一页）。一次画一页，图直接给你看，存下来的 PNG 在 `.zcode/artifacts/<本次会话ID>/` 里；篇幅长的挑关键页多点几次。
7. **回读核对**：`read_document` 再读一遍产物，核对标题层级、章节顺序、表格行数、关键数字、占位符有没有漏。lint 查结构，回读查内容，截图查观感，三样都要。
8. **交付**：一句话说清文件名、几页/几张表/几张幻灯片、哪些是占位符要用户填、有没有需要用户手动做的（比如更新目录页码）。

不要派子智能体做文档质检；这条链路就是 lint + 截图 + 回读，自己做完。

### 三条硬规矩

1. **不装东西**：不能装任何包（也没有 `bun`），也不能联网下字体。库就上面那几个。
2. **字体只用系统自带的**：宋体、黑体、仿宋、楷体、微软雅黑、等线（代码里写 `SimSun` / `SimHei` / `FangSong` / `KaiTi` / `Microsoft YaHei` / `DengXian`）。不要让模型去找字体文件或字体路径。
3. **产物放工作区**，不要放 `Download`，除非用户明确要求。

### 这台手机上做不到的事

- **转 PDF 只能出「图片型」**：用 `document_pdf` 转（Word / Excel / PPT / PDF / 图片都行，纸型 A4 / Letter、横竖、缩放、页码范围、清晰度都能指定），每一页是一张图，文字不能选中。看版面用 `document_screenshot`（`page` 可以看任意一页）。要文字能选中的 PDF，只能由库直接生成（比如 pypdf 拼页、matplotlib 存 PDF），不能从 Word / Excel / PPT 转。
- **Excel 公式不会有人重算**：openpyxl 只写公式文本。能写值就写值；要公式的，说明「打开后由 Excel/WPS 计算」。
- **`document_screenshot` 一次只画一页**：默认第一页，可以用 `page` 指定。页数多的别一页一页全看：挑关键的页（封面、有表格或图表的页），其余用 `read_document` 回读核对。
- **没有修订痕迹、批注、动画**：做不了。需要评审意见就写一张「修改对照表」，需要动画就请用户在 PowerPoint 里加。

用户要修订痕迹、批注、动画，或者要能从 Office 文档转出文字可选中的 PDF 时，**直接说明做不到，并给替代方案**，不要换个说法假装能做。

### 改已有的 Word / PPT（比重新生成好）

用户给的是现成的 `.docx` / `.pptx`，要改里面的文字、换图、调页序、拿一页当模板：用 `python_run` 里的
`python-docx` / `python-pptx`，不要重新生成一份（版式、样式会丢），也不要用「解压替换文字」（Word 会把一个词拆到几个文字块里）。

    zc_dep_ensure py-office      # 第一次用：装 lxml + python-docx + python-pptx（约 3 MB，一个项目装一次）

    from docx import Document
    doc = Document("原文档.docx")
    for p in doc.paragraphs:
        if "旧文字" in p.text:
            p.text = p.text.replace("旧文字", "新文字")   # 段落里的 run 样式会保留一部分；要精细改按 run 改
    doc.save("原文档_updated.docx")

PPT 同理：`Presentation("模板.pptx")`、按 `slide.shapes` / `placeholders` 改文字、`slides.add_slide(...)` 复制版式，保存。
做不到的：修订痕迹、批注、动画（和新建一样）。旧格式 `.doc` / `.ppt` 先让用户另存为新格式。

### 写 Word（docx）

库是随 App 带的 `docx` 9.16.2。脚本用 CommonJS 写，后缀 `.cjs`（项目里没有 `"type": "module"` 时 `.js` 也行）。
引擎给 Node 设了 `NODE_PATH`，**直接按包名 require**，不要写文件的路径，也不要 `pnpm add`：

```js
const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell } = require("docx");
```

其余要用的东西也从 `require("docx")` 里取：`WidthType`、`BorderStyle`、`ShadingType`、`AlignmentType`、`SectionType`、`Header`、`Footer`、`PageNumber`、`NumberFormat`、`TableOfContents`、`PageBreak`、`ImageRun`、`LevelFormat`、`TableLayoutType`、`HeightRule`、`UnderlineType`、`VerticalAlign`、`FootnoteReferenceRun`、`ExternalHyperlink`、`Bookmark`、`InternalHyperlink`、`TabStopType`、`TabStopPosition`。

最小例子：

```js
const fs = require("node:fs");
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } = require("docx");

const doc = new Document({ sections: [{
  properties: { page: { size: { width: 11906, height: 16838 },
    margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 } } },
  children: [
    new Paragraph({ heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: "第一章 背景", bold: true, size: 32,
        font: { ascii: "Times New Roman", eastAsia: "SimHei" } })] }),
    new Paragraph({ alignment: AlignmentType.JUSTIFIED, indent: { firstLine: 480 },
      spacing: { line: 312 },
      children: [new TextRun({ text: "正文。", size: 24,
        font: { ascii: "Times New Roman", eastAsia: "SimSun" } })] }),
  ],
}] });

async function main() {
  fs.writeFileSync("文档.docx", await Packer.toBuffer(doc));
  console.log("已写出 文档.docx");
}
main().catch((error) => { console.error(error); process.exit(1); });
```

`fs.writeFileSync` 用相对路径就落在当前工作区。要 `await` 的地方（`Packer.toBuffer`）都放进 `async` 函数里，CommonJS 不支持顶层 `await`。

接着读：

- API 细节（段落、表格、图片、分节、页眉页脚、列表）→ `references/docx-js-core.md`
- 封面、目录、多节页码、脚注、公式、改旧文件 → `references/docx-js-advanced.md`、`references/docx-toc.md`
- 配色、封面配方、表格样式 → `references/docx-design-system.md`
- 按场景写的结构和内容要求 → `scenes/docx-scene-report.md`、`docx-scene-official.md`（公文，GB/T 9704）、`docx-scene-contract.md`、`docx-scene-resume.md`、`docx-scene-academic.md`、`docx-scene-exam.md`、`docx-scene-copywriting.md`

Word 这条路上**做不到**：修订痕迹和批注。图表可以先用 matplotlib（项目级包 `py-data`）画成 PNG / SVG 再插入，数据简单的仍优先用表格。要**转 PDF** 用 `document_pdf`（每一页是一张图，文字不能选中；纸型 A4 / Letter、横竖、缩放、页码范围都能指定）；要文字能选中的 PDF，只能由库直接生成（比如 pypdf 拼页、matplotlib 存 PDF）；`docx` 库只能生成 `.docx`，产不出 PDF，也不是从 Word 转。

### 写 Excel（xlsx）

用 `python_run`（全名 `mcp__zcode_python__python_run`）跑 Python 3.12，有 `openpyxl 3.1.5`、`numpy 1.26.2`、`pandas 2.1.3`。一次最多 300 秒、512MB，不能起子进程。产物写相对路径（落在当前工作区），要用别的目录就传 `cwd`。

```python
import openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws["B2"] = "2026 年销售汇总"
ws["B4"] = "产品"; ws["C4"] = "金额"
ws["B5"] = "A 产品"; ws["C5"] = 1200
wb.save("汇总.xlsx")
print("已写出 汇总.xlsx")
```

接着读：

- 配色、版式、边框、标题/表头/合计、条件格式、原生图表 → `references/xlsx-design.md`
- 公式策略、读写、pandas、CSV 转换、大文件、核对 → `references/xlsx-data.md`
- 按场景 → `scenes/xlsx-scene-create.md`、`xlsx-scene-edit.md`、`xlsx-scene-analyze.md`、`xlsx-scene-finance.md`

Excel 这条路上**做不到**：重算公式（**能写值就写值**，合计、占比、同比都用 Python 算好写数字；确实要公式的，打开后由 Excel/WPS 计算）；生成 VBA 宏；解析 PDF 表格。图表用 openpyxl 原生图表。

### 写 PPT（pptx）

库是随 App 带的 `pptxgenjs` 4.0.1。同样是 CommonJS、`.cjs` 脚本。**`require("pptxgenjs")` 拿到的就是构造函数本身**，不要再取 `.default`：

```js
const pptxgen = require("pptxgenjs");
```

最小例子：

```js
const pptxgen = require("pptxgenjs");

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";                 // 13.33 × 7.5 英寸，必须写
const s = pres.addSlide();
s.background = { color: "0B1C2C" };
s.addText("一季度经营分析", { x: 0.5, y: 2.4, w: 12.3, h: 1.3,
  fontSize: 52, bold: true, color: "FFFFFF", fontFace: "微软雅黑" });
s.addNotes("开场先讲结论。");

async function main() {
  await pres.writeFile({ fileName: "汇报.pptx" });
  console.log("已写出 汇报.pptx");
}
main().catch((error) => { console.error(error); process.exit(1); });
```

接着读：

- API（文字、列表、形状、图片、表格、图表、备注、坑）→ `references/pptx-pptxgenjs.md`
- 配色、版面、字体、AI 味避雷 → `references/pptx-design.md`
- 按场景 → `scenes/pptx-scene-report.md`、`pptx-scene-teaching.md`

PPT 这条路上**做不到**：套用用户给的模板（没有能打开旧 PPT 的库，只能读结构后重做）；动画、切换、SmartArt。要**转 PDF** 用 `document_pdf`（图片型，每页一张图）。

### 三种格式共同的禁令

- 不编数据、不编文献、不编法条、不编客户和案例。缺信息用 `【】` 占位，交付时说明。
- 不把 Markdown 残留写进成品（`#`、`**`、`- `、`| a | b |`）。
- 不要让 `undefined` / `null` / `NaN` 出现在文字里。
- 不要整篇项目符号、不要连续空行撑版面、不要满格黑框。
- 中文弯引号 `“ ” ‘ ’` 在 JS 字符串里必须转义成 `\u201c \u201d \u2018 \u2019`，否则脚本直接语法错误。

### 出错了怎么办

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `Cannot find module 'docx'` / `'pptxgenjs'` | 包名写错，或者引擎没装好 | 直接写 `require("docx")` / `require("pptxgenjs")`；先用 `node -e "console.log(require.resolve('docx'))"` 确认能找到 |
| `require is not defined` | 脚本被当成 ESM（后缀 `.mjs`，或项目 `package.json` 里有 `"type": "module"`） | 脚本改成 `.cjs` |
| `pptxgen is not a constructor` | 用了 `.default` 或者 ESM 的导入写法 | `const pptxgen = require("pptxgenjs")`，直接 `new pptxgen()` |
| `SyntaxError: Invalid or unexpected token`，指向中文句子 | 中文弯引号没转义 | 换成 `\u201c \u201d` |
| 脚本跑完但没生成文件 | 路径写到了别处，或 `await` 漏了 | 用相对路径，检查 `writeFileSync` / `writeFile` 前有没有 `await`，异步都放进 `async` 函数里 |
| lint 报 zip / 部件 / XML 关系不对 | 文件没写完、被覆盖，或手工改过 XML | 重新跑脚本；改旧 docx/pptx 时别动 `_rels` 和 `[Content_Types].xml` |
| lint 报「必须改」一堆 | 结构问题 | 逐条改脚本，重新生成，再跑 lint；最多修 2–3 轮，剩下的如实告诉用户 |
| `document_screenshot` 打不开 | 文件不存在、路径不对、格式不支持（旧版 Office、别的类型） | 先 `ls` 看文件在不在；`page` 超过总页数会画最后一页，不会因此打不开 |
| `ModuleNotFoundError` | Python 里没有这个包 | 只有 openpyxl / pandas / numpy / Pillow / requests / PyYAML 等随 App 带的库 |
| Python 超时 / 内存超限 | 一次处理太多 | 拆段、分批、只读需要的列；单次最多 300 秒、512MB |
| `[文件访问范围]` | 越界了 | 如实告诉用户想碰哪个路径、为什么，不要绕 |

## 三、一句话总结

读用 `read_document`；写就「写脚本 → 跑 → lint → 截图看版面 → 回读 → 交付」，Word / Excel / PPT 都走这一套。规范先看 `references/common-rules.md`，剩下的按格式和场景各取一份。
