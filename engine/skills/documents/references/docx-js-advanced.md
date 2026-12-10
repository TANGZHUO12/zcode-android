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
- **复杂公式（多层分式、矩阵、分段函数）不要硬拼**：可以用 matplotlib（`py-data`）把公式渲染成 PNG 再插入；拼不出来就改成一行纯文字公式（比如 `f(x) = (x²+1)/(x−1)`），或者留一行 `【公式：请在此处插入】` 交给用户。不要为了公式把脚本写崩。

## 六、改一份已有的 docx

没有能按节点改 docx 的 Python 库，所以不能像电脑上那样按节点改。两条路：

### 路线 A：内容改动大 → 重新生成

先用 `read_document` 把原文读出来（标题、段落、表格都能拿到），按新要求重写一份 `原名_updated.docx`。原文件不动。这条路最稳，推荐。

### 路线 B：只改几个词 → 解开 zip 改 XML 再打包

```bash
mkdir -p 拆开的
cd 拆开的 && unzip ../原文.docx
# 用 node 脚本在 word/document.xml 里做字符串替换，别用 sed 直接上（中文和转义容易出事）
```

```js
const fs = require("node:fs");
const file = "拆开的/word/document.xml";
let xml = fs.readFileSync(file, "utf8");
xml = xml.split("旧的文字").join("新的文字");   // 只替换纯文本节点里的内容
fs.writeFileSync(file, xml);
```

```bash
cd 拆开的 && zip -r ../原文_updated.docx . -x ".*"
```

注意：

1. 文字可能被拆在多个 `<w:t>` 里，替换不到就说明被拆开了——这种情况走路线 A。
2. 不要动 `[Content_Types].xml`、`word/_rels/*.rels` 这些关系文件，除非你很清楚在干什么。
3. 打完包一定跑 `docx_lint`，它会检查 zip 结构、必需部件、XML 是否合法、关系对不对。
4. 只改文字，不要试图加批注或修订痕迹（`w:ins` / `w:del` / `comment`）——手写这些 XML 很容易让 Word 报「文件已损坏」。用户要修订，就给他一张「修改对照表」。

## 七、做不到的（直接说，不要绕）

- 转 PDF、转图片：用 `document_pdf`（图片型 PDF，每页一张图、文字不能选中）；看版面用 `document_screenshot`，`page` 可以看任意一页（Word 的第几屏）。要文字能选中的 PDF，只能由库直接生成（比如 pypdf、matplotlib 存 PDF）。
- 打开 `.doc` 旧格式：读不了，也让用户另存为 `.docx`。
- 自动更新目录页码、自动重算字段：做不到，靠 Word/WPS。
- 批注、修订、比较两份文档：做不到。
- 用代码画图表插进 Word：可以用 matplotlib（`py-data`）出 PNG / SVG 再插入；数据简单的仍优先用表格。
