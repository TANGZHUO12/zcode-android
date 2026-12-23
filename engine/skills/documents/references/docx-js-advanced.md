# 写 Word：进阶（封面、分节、目录、公式、改旧文件）

基础 API 先看 `docx-js-core.md`。这一份讲容易翻车的地方。

## 一、封面：必须用一个「整页表格」包起来

不管封面长什么样，外面的骨架都一样：一个只有一行、一列、高度正好一页、没有边框的表格，封面的所有内容放进这个单元格。这样背景色能铺满整页，内容也不会溢到第二页。

```js
const allNoBorders = {
  top: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  bottom: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  left: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  insideHorizontal: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
  insideVertical: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
};

new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  layout: TableLayoutType.FIXED,
  borders: allNoBorders,
  rows: [new TableRow({
    height: { value: 16838, rule: HeightRule.EXACT },   // 正好一页高
    children: [new TableCell({
      shading: { type: ShadingType.CLEAR, fill: "0B1C2C" },  // 封面底色
      borders: allNoBorders,
      children: [/* 封面的段落 */],
    })],
  })],
})
```

封面那一节的页边距必须是 0：

```js
properties: { page: { size: { width: 11906, height: 16838 },
  margin: { top: 0, bottom: 0, left: 0, right: 0 } } }
```

三条不能省：**页边距 0**、**行高 `EXACT` 16838**、**六条边都 NONE**。少了任何一条，MS Word 里会出现第二页空白页（WPS 有时候看不出来）。

封面的具体版式（左对齐深色、居中双线框）见 `docx-design-system.md`，照抄配方，不要自己发挥。

## 二、三节页码：封面、目录、正文

一份带封面和目录的报告，分三节：

| 节 | 内容 | 页码 | 页脚 |
|---|---|---|---|
| 1 | 封面 | 不设 | 不放页脚 |
| 2 | 目录（和摘要） | 罗马数字，从 i 开始 | `NumberFormat.UPPER_ROMAN` |
| 3 | 正文 | 阿拉伯数字，从 1 开始 | `NumberFormat.DECIMAL` |

```js
sections: [
  { properties: { page: { size: pageSize, margin: zeroMargin } }, children: cover },
  {
    properties: { type: SectionType.NEXT_PAGE,
      page: { size: pageSize, margin: normalMargin,
        pageNumbers: { start: 1, formatType: NumberFormat.UPPER_ROMAN } } },
    footers: { default: pageFooter() },
    children: tocChildren,
  },
  {
    properties: { type: SectionType.NEXT_PAGE,
      page: { size: pageSize, margin: normalMargin,
        pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL } } },
    footers: { default: pageFooter() },
    children: bodyChildren,
  },
]
```

`pageNumbers` 一定写在 `page` 里面；写在 `properties` 顶层会被忽略。正文那节一定要 `start: 1`，否则页码会接着目录往下数，目录里的页码全错。

## 三、目录

目录的完整做法（标题不能用 Heading、插 `TableOfContents`、后面必须断页、怎么让 Word 更新页码）在 `docx-toc.md`。这里只记一句：**没有脚本能帮你填目录页码**，目录初始是空的，靠用户在 Word 里右键「更新域」。

## 四、脚注

```js
const doc = new Document({
  footnotes: {
    1: { children: [new Paragraph({ children: [
      new TextRun({ text: "张三. 数据分析方法研究[J]. 科学通报, 2023, 68(12): 1234-1250.", size: 18 }),
    ] })] },
  },
  sections: [{
    children: [new Paragraph({ children: [
      new TextRun({ text: "已有研究表明" }),
      new FootnoteReferenceRun(1),
      new TextRun({ text: "，这个方法有效。" }),
    ] })],
  }],
});
```

正文里按出现顺序编号，`FootnoteReferenceRun(n)` 和 `footnotes` 的键一一对应。论文类文档更常用「文末参考文献 + 上标 [1]」，两种不要混用。

## 五、公式

docx 9 支持 Word 原生公式，写出来在 Word 里还能继续编辑：

```js
const { Math: OoxmlMath, MathRun, MathFraction, MathSuperScript, MathSubScript, MathRadical } = require("docx");

new Paragraph({
  alignment: AlignmentType.CENTER,
  children: [new OoxmlMath({ children: [
    new MathRun("x = "),
    new MathFraction({
      numerator: [new MathRun("−b ± "), new MathRadical({ children: [new MathRun("b² − 4ac")] })],
      denominator: [new MathRun("2a")],
    }),
  ] })],
})
```

- 简单公式（分式、上下标、根号、求和）用上面的写法。
- 希腊字母、±、≤、≠ 这些直接用 Unicode 字符（`α β γ Δ ± ≤ ≠ × ÷`）。
- **复杂公式（多层分式、矩阵、分段函数）不要硬拼**：可以用 matplotlib（`py-data`）把公式渲染成 PNG 再插入（图里有中文的话，先照 python-run 技能里的办法注册中文字体，不然存出来是方框）；拼不出来就改成一行纯文字公式（比如 `f(x) = (x²+1)/(x−1)`），或者留一行 `【公式：请在此处插入】` 交给用户。不要为了公式把脚本写崩。

## 六、改一份已有的 docx

用 `python_run` 里的 python-docx（先 `zc_dep_ensure py-office`；`python_run` 带 `cwd` 指到工作区，下面的相对路径才落在工作区里）：按段落 / run / 表格单元格改，样式和版式保留，
比重新生成一份好。**不要解压改 XML**（`word/document.xml` 里的文字常被拆在好几个 `<w:t>` 里，`[Content_Types].xml`
和 `_rels` 也很容易被弄坏）。

```python
from docx import Document
doc = Document("原文.docx")
for p in doc.paragraphs:
    if "旧文字" in p.text:
        p.text = p.text.replace("旧文字", "新文字")   # 段落里的 run 级样式会保留一部分
# python-docx 1.2 起也能加批注：锚在 run 上
doc.add_comment(doc.paragraphs[0].runs[0], text="这里建议补充数据来源", author="审阅人")
doc.save("原文_updated.docx")
```

- 只改加粗、变色那几段：遍历 `paragraph.runs`，改 `run.text`（run 的格式不动）。
- 表格：`doc.tables[0].rows[3].cells[2].text = "新值"`。
- 改完跑 `docx_lint`，再用 `read_document` 回读核对。
- 批注能加（python-docx 1.2 的 `Document.add_comment`，见上面的例子）；修订（`w:ins` / `w:del`）python-docx 没有接口——要修订就用 `docx` 库新建一份，或让用户在 Word 里开「修订」。
- 内容改动大、原文的结构已经不合适时，宁可先 `read_document` 读出来再重写一份 `原名_updated.docx`（原文件不动）。
- 旧格式 `.doc` 读不了，让用户另存为 `.docx`。

## 七、做不到的（直接说，不要绕）

- 转 PDF：内置 `document_pdf` 是图片型 PDF（每页一张图、文字不能选中；一次最多 200 页、单次 150 秒，超了用 `pages` 分段）；转成图片看版面用 `document_screenshot`，`page` 可以看任意一页（Word 的第几页——按分页标记切，可能和 Word 里显示的页码不同；没有分页标记的长文可能整篇算一页）。`document_pdf` 只出 PDF，不出图片。要**文字能选中**的 PDF：保留原 Word 版式直转做不到；可由库直接生成（比如 pypdf、matplotlib 存 PDF，本身也是另排）；或在用户**已安装并开启**「Pandoc（外置）」和「LaTeX（外置）」时把 `docx`（或 Markdown / HTML）按 `cli-pandoc` 两段式重排（`--template=zcode` 出 `.tex` 再 `latex build`），版面会变、不保留原 Word 版式（pptx / xlsx / doc / ppt 不支持这条读取路径；没装或没开不要主动劝装，如实说明即可）。
- 打开 `.doc` 旧格式：读不了，也让用户另存为 `.docx`。
- 自动更新目录页码、自动重算字段：做不到，靠 Word/WPS。
- 比较两份文档：逐字比对文字可以（两份都用 `read_document` 读出来，或用 python-docx 读段落再 diff）；版式和修订痕迹的差异看不出来（批注能列出来，锚点位置不好比）。
- 用代码画图表插进 Word：可以用 matplotlib（`py-data`）出 PNG / SVG 再插入；数据简单的仍优先用表格。

## 八、批注和修订（新建 docx）

`docx` 库能写 Word 的批注和修订。修订的 `id` / `author` / `date` 三个属性都要给；批注在 `comments.children` 里放**普通对象**（不是 `new Comment(...)`），`CommentRangeStart` / `CommentReference` 直接接 `id` 数字：

```js
const { Document, Packer, Paragraph, TextRun, CommentRangeStart, CommentRangeEnd,
        CommentReference, InsertedTextRun, DeletedTextRun } = require("docx");

const doc = new Document({
  comments: { children: [
    { id: 0, author: "审阅人", initials: "审", date: new Date(),
      children: [new Paragraph({ children: [new TextRun("这里建议补充数据来源")] })] },
  ] },
  sections: [{ children: [new Paragraph({ children: [
    new TextRun("原文"),
    new CommentRangeStart(0), new TextRun("被批注的文字"), new CommentRangeEnd(0), new CommentReference(0),
    new InsertedTextRun({ text: "新增的内容", id: 1, author: "审阅人", date: new Date() }),
    new DeletedTextRun({ text: "删掉的内容", id: 2, author: "审阅人", date: new Date() }),
  ] })] }],
});

Packer.toBuffer(doc).then((buffer) => require("node:fs").writeFileSync("批注示例.docx", buffer));
```

- 显示效果（批注气泡、修订颜色）以 Word / WPS 打开为准；写完在电脑或真机上看一眼。
- 改已有的 `.docx` 加批注用上一节 python-docx 1.2 的 `Document.add_comment`；修订没有 python-docx 接口。
- PPT 的批注、动画、切换都做不到，别答应。
