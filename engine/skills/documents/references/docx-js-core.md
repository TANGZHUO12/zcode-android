# 写 Word：docx 库速查

`docx` 是随 App 带的 npm 库（9.16.2），写 `.docx` 用它。**不用安装任何东西。**

## 一、怎么引用

引擎给 Node 设了 `NODE_PATH`（指向 App 自带的库），脚本里**直接按包名 require**，不要写文件的路径：

```js
const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell } = require("docx");
```

其余要用的东西也从同一个包取：`WidthType`、`BorderStyle`、`ShadingType`、`AlignmentType`、`SectionType`、`Header`、`Footer`、`PageNumber`、`NumberFormat`、`TableOfContents`、`PageBreak`、`ImageRun`、`LevelFormat`、`TableLayoutType`、`HeightRule`、`UnderlineType`、`VerticalAlign`、`FootnoteReferenceRun`、`ExternalHyperlink`、`Bookmark`、`InternalHyperlink`、`TabStopType`、`TabStopPosition`；批注和修订用 `CommentRangeStart`、`CommentRangeEnd`、`CommentReference`、`Comment`、`InsertedTextRun`、`DeletedTextRun`（写法见 `docx-js-advanced.md`）。

**脚本后缀用 `.cjs`**（CommonJS；项目里没有 `"type": "module"` 时 `.js` 也行），用 Write 工具写在当前工作区，然后：

```bash
node 生成报告.cjs
```

用 `.cjs` 是因为 `require` 是 CommonJS 语法；写成 `.mjs` 或者项目声明了 `"type": "module"` 的 `.js`，会报 `require is not defined`。

## 二、最小可运行例子

```js
const fs = require("node:fs");
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } = require("docx");

const doc = new Document({
  styles: {
    default: {
      document: {
        run: { font: { ascii: "Times New Roman", eastAsia: "宋体" }, size: 24, color: "000000" },
        paragraph: { spacing: { line: 312 } },
      },
    },
  },
  sections: [{
    properties: {
      page: {
        size: { width: 11906, height: 16838 },
        margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
      },
    },
    children: [
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        alignment: AlignmentType.CENTER,
        spacing: { before: 240, after: 240 },
        children: [new TextRun({ text: "第一章 项目背景", bold: true, size: 32,
          font: { ascii: "Times New Roman", eastAsia: "黑体" } })],
      }),
      new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { firstLine: 480 },
        spacing: { line: 312 },
        children: [new TextRun({ text: "这里是正文。中文引号可以直接写，见第十节。" })],
      }),
    ],
  }],
});

async function main() {
  const buf = await Packer.toBuffer(doc);
  fs.writeFileSync("报告.docx", buf);
  console.log("已写出 报告.docx");
}
main().catch((error) => { console.error(error); process.exit(1); });
```

`Packer.toBuffer` 是异步的，别忘了 `await`（CommonJS 里没有顶层 `await`，所以放进 `async` 函数）；`fs.writeFileSync` 用相对路径就落在当前工作区。

`new Document({ title: "报告标题", creator: "作者" })` 会写进 `docProps/core.xml`；不写 `title`，`docx_lint` 会提一条「没有写文档标题」。

## 三、段落与文字

```js
new Paragraph({
  heading: HeadingLevel.HEADING_1,          // H1/H2/H3
  alignment: AlignmentType.JUSTIFIED,       // LEFT / CENTER / RIGHT / JUSTIFIED
  spacing: { before: 240, after: 120, line: 312 },   // line: 312 = 1.3 倍
  indent: { firstLine: 480 },               // 首行缩进两个字符
  keepNext: true,                           // 和下一段同页（标题、表题、图题必加）
  border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "CCCCCC", space: 8 } },
  shading: { type: ShadingType.CLEAR, fill: "F5F7FA" },
  children: [
    new TextRun({
      text: "加粗的文字",
      bold: true,
      size: 24,                             // 12pt
      color: "000000",
      font: { ascii: "Times New Roman", eastAsia: "宋体" },  // 英文 / 中文分开指定
    }),
    new TextRun({ text: "斜体", italics: true }),
    new TextRun({ text: "下划线", underline: { type: UnderlineType.SINGLE } }),
    new TextRun({ text: "上标", superScript: true }),
    new TextRun({ text: "下标", subScript: true }),
  ],
})
```

- `size` 是**半磅**：小四 12pt → 24，三号 16pt → 32。
- 一个 `TextRun` 可以混排中英文；`ascii` 管英文和数字，`eastAsia` 管中文。
- 段落之间用 `spacing`，不要插入空段落。
- 换行用 `new TextRun({ text: "", break: 1 })`；断页用 `new Paragraph({ children: [new PageBreak()] })`。

## 四、文档默认样式

把正文、标题的默认值一次性写进 `styles.default`，后面每个段落就不用重复写字体：

```js
styles: {
  default: {
    document: {
      run: { font: { ascii: "Times New Roman", eastAsia: "宋体" }, size: 24, color: "000000" },
      paragraph: { spacing: { line: 312 } },
    },
    heading1: {
      run: { font: { ascii: "Times New Roman", eastAsia: "黑体" }, size: 32, bold: true, color: "000000" },
      paragraph: { spacing: { before: 360, after: 160, line: 312 }, keepNext: true },
    },
    heading2: {
      run: { font: { ascii: "Times New Roman", eastAsia: "黑体" }, size: 28, bold: true, color: "000000" },
      paragraph: { spacing: { before: 240, after: 120, line: 312 }, keepNext: true },
    },
    heading3: {
      run: { font: { ascii: "Times New Roman", eastAsia: "黑体" }, size: 24, bold: true, color: "000000" },
      paragraph: { spacing: { before: 200, after: 100, line: 312 }, keepNext: true },
    },
  },
}
```

即使写了默认样式，`TextRun` 上也建议显式带 `font`——lint 会检查「东亚字体是否声明」。只写 `font: { ascii: … }` 不写 `eastAsia` 的 run 会被提一条；要么整套继承默认样式（不写 `font`），要么两个都写。

## 五、表格

```js
const NB = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const noBorders = { top: NB, bottom: NB, left: NB, right: NB, insideHorizontal: NB, insideVertical: NB };

new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },   // 整表占满版心
  layout: TableLayoutType.FIXED,
  borders: {
    top: { style: BorderStyle.SINGLE, size: 2, color: "9AA6B2" },
    bottom: { style: BorderStyle.SINGLE, size: 2, color: "9AA6B2" },
    left: NB, right: NB,
    insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: "D0D0D0" },
    insideVertical: NB,
  },
  rows: [
    new TableRow({
      tableHeader: true,      // 跨页时重复表头
      cantSplit: true,        // 一行不被拆到两页
      children: ["项目", "一季度", "二季度"].map((text) =>
        new TableCell({
          width: { size: 33, type: WidthType.PERCENTAGE },
          shading: { type: ShadingType.CLEAR, fill: "F1F5F9" },   // 只能用 CLEAR
          margins: { top: 60, bottom: 60, left: 120, right: 120 }, // 一定要有
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text, bold: true, size: 21, font: { eastAsia: "黑体" } })],
          })],
        })
      ),
    }),
    new TableRow({
      cantSplit: true,
      children: ["营收", "1,200", "1,350"].map((text, i) =>
        new TableCell({
          width: { size: 33, type: WidthType.PERCENTAGE },
          margins: { top: 60, bottom: 60, left: 120, right: 120 },
          children: [new Paragraph({
            alignment: i === 0 ? AlignmentType.LEFT : AlignmentType.RIGHT,
            children: [new TextRun({ text, size: 21 })],
          })],
        })
      ),
    }),
  ],
})
```

三条必做：表头 `tableHeader: true`、每行 `cantSplit: true`、表题段 `keepNext: true`。列宽一律用百分比，避免超出页宽。

## 六、图片（可跳过）

工作区里有图时，`ImageRun` 必须同时给宽高，而且**要按原图比例算**，否则图会变形。下面这个函数不依赖任何包，直接读 PNG / JPEG 文件头拿尺寸：

```js
const fs = require("node:fs");

function imageSize(file) {
  const b = fs.readFileSync(file);
  if (b[0] === 0x89 && b[1] === 0x50) {                 // PNG
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), type: "png" };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {                 // JPEG
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7), type: "jpg" };
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  throw new Error("只认 PNG / JPEG：" + file);
}

const dim = imageSize("配图.png");
const W = 500;                                  // 显示宽度（像素）
new Paragraph({
  alignment: AlignmentType.CENTER,
  children: [new ImageRun({
    data: fs.readFileSync("配图.png"),
    transformation: { width: W, height: Math.round(W * dim.height / dim.width) },
    type: dim.type,
  })],
})
```

图题用 `keepNext: true` 贴在图上，图题格式「图 1 ×××」。

- **插 SVG 时必须同时给 `fallback`**（一张位图，PNG / JPEG / GIF / BMP 都行，给不支持 SVG 的软件用）：`docx` 的 `ImageRun` 没有 `fallback` 会直接抛错。
  写法：`new ImageRun({ data: svg, type: "svg", fallback: { data: png, type: "png" }, transformation: {...} })`。
  一般还是先用 matplotlib 出 PNG 更省事。
- 上面这个 `imageSize` 只认 PNG / JPEG；WebP、GIF、BMP、SVG 读不出尺寸，要先转成 PNG，或者自己按已知宽高算。

## 七、分页、分节、页眉页脚、页码

```js
// 分页：PageBreak 必须放在 Paragraph 里，不能单独当元素
new Paragraph({ children: [new PageBreak()] })

// 分节：封面一节、正文一节，各自有页边距和页码
sections: [
  {
    properties: { page: { size: { width: 11906, height: 16838 },
      margin: { top: 0, bottom: 0, left: 0, right: 0 } } },   // 封面
    children: [/* 封面内容 */],
  },
  {
    properties: {
      type: SectionType.NEXT_PAGE,
      page: {
        size: { width: 11906, height: 16838 },
        margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
        pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL },  // 页码设置放在 page 里面
      },
    },
    headers: { default: new Header({ children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: "报告标题", size: 18, color: "808080" })],
    })] }) },
    footers: { default: new Footer({ children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ children: [PageNumber.CURRENT], size: 18 })],
    })] }) },
    children: [/* 正文 */],
  },
]
```

- 页脚只显示当前页码，**不要**写「第 X 页 / 共 Y 页」。
- 封面节不放页眉页脚，也不要 `pageNumbers`。
- 目录页要单独一节，页码用罗马数字；正文重新从 1 开始（见 `docx-toc.md`）。

## 八、列表

```js
// 项目符号
new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: "第一条" })] })

// 编号列表：每一组编号要一个独立的 reference，否则会接着上一组继续数
numbering: { config: [
  { reference: "步骤一", levels: [{
      level: 0, format: LevelFormat.DECIMAL, text: "%1.",
      alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 720, hanging: 360 } } },
  }] },
] },
new Paragraph({ numbering: { reference: "步骤一", level: 0 }, children: [new TextRun({ text: "准备工作" })] })
```

正文里少用列表；报告、合同、公文尽量用「一、（一）1.」这种纯文字层级，不要依赖自动编号。

## 九、链接和书签

```js
new Paragraph({ children: [new ExternalHyperlink({
  link: "https://example.com",
  children: [new TextRun({ text: "参考链接", style: "Hyperlink" })],
})] })

// 书签
new Paragraph({ children: [new Bookmark({ id: "sec1", children: [new TextRun("第一节")] })] })
new Paragraph({ children: [new InternalHyperlink({
  anchor: "sec1", children: [new TextRun({ text: "跳到第一节", style: "Hyperlink" })],
})] })
```

## 十、引号：中文弯引号可以直接写

中文弯引号 `“ ” ‘ ’` 是普通 Unicode 字符，**直接写在 JS 字符串里没问题**，不需要转义。真正会报错的是双引号字符串里又出现没转义的 ASCII 双引号 `"`：

```js
// 对：中文弯引号直接写
new TextRun({ text: "他说“你好”" })

// 错：里面的 ASCII 双引号把字符串提前结束了
new TextRun({ text: "他说"你好"" })

// 对：转义里面的 ASCII 双引号，或外层换单引号 / 反引号
new TextRun({ text: "他说\"你好\"" })
new TextRun({ text: '他说"你好"' })
```

中文标点（`，。、；：！？`）同理，都可以直接写。

## 十一、常量和枚举速记

- 对齐：`AlignmentType.LEFT / CENTER / RIGHT / JUSTIFIED`
- 边框：`BorderStyle.SINGLE / DOUBLE / DASHED / DOTTED / NONE`
- 底纹：`ShadingType.CLEAR`（**不要用 SOLID**）
- 编号：`LevelFormat.DECIMAL / UPPER_ROMAN / LOWER_LETTER`
- 列宽：`WidthType.PERCENTAGE`（推荐）/ `WidthType.DXA`
- 行高规则：`HeightRule.EXACT`（封面、简历这种精确高度用）/ `HeightRule.ATLEAST`
- 分节：`SectionType.NEXT_PAGE / CONTINUOUS`
- 页码格式：`NumberFormat.DECIMAL / UPPER_ROMAN / LOWER_ROMAN`

## 十二、写脚本的顺序（照这个来，少返工）

1. 先把结构列成数组：`const blocks = []`，每章往里 push 段落。
2. 写几个小工厂：`h1(text)`、`h2(text)`、`p(text)`、`table(headers, rows)`，避免几百行重复。
3. 正文里凡是用户给的数据，先过 `safeText()`（见 `common-rules.md`）。
4. 最后一次性 `Packer.toBuffer` 写文件。
5. 跑 `node 脚本.cjs`，看 stdout 有没有「已写出」。
6. 交给 lint 和截图。
