# Word 的目录和页码

目录在 docx 里是一个「域」（field），不是一段文字。这里说的做法是这台手机上唯一能走通的：**写对结构 → 让用户在 Word/WPS 里点一次「更新域」**。没有脚本能替你填页码。

## 一、什么时候加目录

- 该加：报告、白皮书、论文、方案、手册，一级标题在 3 个以上，篇幅超过 4 页。
- 不该加：简历、合同、公文、试卷、文案、3 页以内的小文档。

## 二、目录要放四样东西（顺序不能乱）

```js
// 1. 目录标题：普通段落，绝对不能用 HeadingLevel（否则目录会把自己列进去）
new Paragraph({
  alignment: AlignmentType.CENTER,
  spacing: { before: 480, after: 360 },
  children: [new TextRun({ text: "目　录", bold: true, size: 32,
    font: { ascii: "Times New Roman", eastAsia: "黑体" } })],
}),

// 2. 目录域
new TableOfContents("Table of Contents", {
  hyperlink: true,
  headingStyleRange: "1-3",     // 和正文用到的 HeadingLevel 范围一致
}),

// 3. 一句提示（告诉用户页码要手动更新），灰色斜体小字
new Paragraph({
  spacing: { before: 200 },
  children: [new TextRun({
    text: "提示：目录页码由域生成。在 Word 里右键目录选「更新域」；WPS 里右键选「更新域」→「更新整个目录」，页码才会准确。",
    italics: true, size: 18, color: "888888",
  })],
}),

// 4. 断页（必须有，否则目录和正文挤在同一页）
new Paragraph({ children: [new PageBreak()] }),
```

同时给文档加一个开关，让 Word 打开时主动问要不要更新：

```js
const doc = new Document({
  features: { updateFields: true },
  sections: [/* ... */],
});
```

WPS 不一定弹这个提示，所以第 3 步的提示文字不能省。

## 三、正文标题必须是真标题

目录只认 `heading: HeadingLevel.HEADING_X` 的段落。用「加粗 + 大字号」模拟的标题，目录里一个都不会出现。

```js
// 对：进目录
new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: "第一章 项目背景", size: 32, bold: true })] })

// 错：不进目录
new Paragraph({ children: [new TextRun({ text: "第一章 项目背景", size: 32, bold: true })] })
```

例外：封面标题、目录标题本身，都不要用 Heading。

## 四、页码：三节结构

带目录的文档按三节排：

| 节 | 放什么 | 页码格式 | 从几开始 | 页脚 |
|---|---|---|---|---|
| 1 | 封面 | 不设 | — | 不放 |
| 2 | 目录（可含摘要） | 罗马数字 i, ii, iii | 1 | 有 |
| 3 | 正文 | 阿拉伯数字 1, 2, 3 | 1 | 有 |

关键三点：

1. `pageNumbers` 写在 `page` 里面，不是 `properties` 顶层。
2. 正文那节必须写 `start: 1`，否则页码接着目录数，目录里显示的页码全对不上。
3. 封面那节不要写 `pageNumbers`，也不要用页眉页脚。

```js
properties: {
  type: SectionType.NEXT_PAGE,
  page: {
    size: { width: 11906, height: 16838 },
    margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
    pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL },
  },
}
```

页脚只放当前页码，不要「第 X 页 / 共 Y 页」：

```js
new Footer({ children: [new Paragraph({
  alignment: AlignmentType.CENTER,
  children: [new TextRun({ children: [PageNumber.CURRENT], size: 18 })],
})] })
```

WPS 对罗马数字格式的支持不如 Word 稳。如果用户主要在 WPS 里看，直接用全文阿拉伯页码（不分罗马数字），省得显示成「1decimal」之类的怪东西。

## 五、五个最常见的错

| 现象 | 原因 | 怎么改 |
|---|---|---|
| 目录里出现「目录」自己 | 目录标题用了 Heading | 标题改成普通段落 |
| 目录和正文在同一页 | 少了 `PageBreak` | 在 `TableOfContents` 后面补一个断页段落 |
| 目录是空的 | 正文标题没用 `HeadingLevel`，或者没放 `TableOfContents` | 两处都改 |
| 正文页码从 7 开始 | 正文节没写 `pageNumbers.start: 1` | 补上 |
| 页码显示成「1decimal」 | 用了 `NumberFormat.DECIMAL` 的字符串当域开关 | 只让 docx 写 `pageNumbers`，不要手写 `instrText` |

## 六、这台手机上的限制

- 目录**初始是空的**：docx 库只能写域结构，不能算页码。用户在 Word 里更新一次域才有内容。
- `document_screenshot` 可以给 `page` 参数看后面的分节（Word 的「页」是渲染器按分页标记切的，不一定等于 Word 里的真实页码）。核对目录还是优先用 `read_document` 回读标题层级，截图只用来确认版面。
- `docx_lint` 会检查「有 3 个以上标题却没有目录域」「有目录域但 settings.xml 里没写 `w:updateFields`（打开时目录是空的）」；它**不查**目录域后面有没有断页（那条要自己看）。它不改文件，只报问题。

## 七、自检清单

- [ ] 有一级标题 3 个以上才加目录
- [ ] 目录标题没用 Heading
- [ ] 有 `TableOfContents` 元素，`headingStyleRange` 覆盖所有标题级别
- [ ] 目录后面有 `PageBreak`
- [ ] 有那句「右键更新域」的提示
- [ ] 封面、目录、正文是三节，正文 `pageNumbers.start` 是 1
- [ ] 页脚只有当前页码
- [ ] 正文所有标题都是 `HeadingLevel`
