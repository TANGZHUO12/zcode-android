# 场景：论文 / 学术文档

用户说「写论文 / 毕业论文 / 课程论文 / 开题报告 / 文献综述 / 学术报告」时看这一份。学校有模板的，**一律先按学校模板**。

## 一、结构

```
封面（单独一节，无页码）
中文摘要（罗马页码 i 起）
英文摘要（罗马页码续）
目录（罗马页码续）
正文（阿拉伯页码从 1 起）
参考文献（续正文页码）
附录（如有）
致谢（如有）
```

六章标准结构：

1. 绪论：背景、目的与意义、国内外研究现状、研究内容与方法、论文结构
2. 理论基础与文献综述：概念界定、理论基础、文献综述、研究缺口
3. 研究设计/方法/模型：框架、方法、变量/数据/实验环境
4. 实证分析/案例/结果：过程、结果、结果解读
5. 讨论：主要发现、与已有研究对比、局限
6. 结论与展望：结论、贡献、局限、未来方向

## 二、字体和版式

| 元素 | 中文 | 英文 | 字号 |
|---|---|---|---|
| 论文标题 | `SimHei` | Times New Roman | 小二 18pt（36），加粗居中 |
| 一级标题 | `SimHei` | Times New Roman | 三号 16pt（32），加粗居中 |
| 二级标题 | `SimHei` | Times New Roman | 小三 15pt（30），加粗左对齐 |
| 三级标题 | `SimHei` | Times New Roman | 四号 14pt（28），加粗左对齐 |
| 正文 | `SimSun` | Times New Roman | 小四 12pt（24），两端对齐 |
| 摘要标题 | `SimHei` | Times New Roman | 三号 16pt，加粗居中 |
| 图表题注 | `SimSun` | Times New Roman | 五号 10.5pt（21），居中 |

- 正文首行缩进 480，行距 1.5 倍（`line: 360`）。学校要求固定 22pt 的，用 `line: 440, lineRule: "exact"`。
- 页边距：上/下 1440，左 1701，右 1417；装订线把左边加到 1985–2268。
- 正文颜色纯黑 `000000`，不要深蓝灰。

## 三、标题编号（强制）

- 一级：`第一章 绪论`（不是「一、」，不是「第1章」）
- 二级：`1.1 研究背景`
- 三级：`1.1.1 国内研究现状`
- 摘要、目录、参考文献、附录、致谢用一级标题样式，但**不编号**（「摘　要」「参考文献」）。

所有正文标题必须用 `heading: HeadingLevel.HEADING_X`，目录才认。

## 四、摘要

中文摘要 300–500 字，五句话：

1. 研究背景（1–2 句）
2. 研究问题/目的（1 句）
3. 研究方法（1–2 句）
4. 主要结果/发现（2–3 句）
5. 研究意义/价值（1 句）

关键词 3–8 个，分号隔开。英文摘要和中文摘要内容一致，不要缩水。

**摘要不是目录的复述**，不要写「第一章介绍了……第二章分析了……」。

## 五、目录和页码

目录用域，做法和坑见 `docx-toc.md`。三节结构：

- 封面：不设页码
- 摘要 + 目录：`NumberFormat.UPPER_ROMAN`，`start: 1`
- 正文：`NumberFormat.DECIMAL`，`start: 1`

正文里每一章建议 `PageBreak` 另起一页（用 `new Paragraph({ children: [new PageBreak()] })` 或分节）。

## 六、三线表（学术必须）

```js
const NB = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const threeLine = new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  borders: {
    top: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
    left: NB, right: NB, insideHorizontal: NB, insideVertical: NB,
  },
  rows: [
    new TableRow({ tableHeader: true, cantSplit: true, children: headers.map((h) =>
      new TableCell({
        borders: { top: NB, left: NB, right: NB,
          bottom: { style: BorderStyle.SINGLE, size: 2, color: "000000" } },
        margins: { top: 60, bottom: 60, left: 120, right: 120 },
        children: [new Paragraph({ alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: h, bold: true, size: 21,
            font: { ascii: "Times New Roman", eastAsia: "SimSun" } })] })],
      })) }),
    ...dataRows,   // 所有单元格 borders 全 NONE
  ],
});
```

表题在表上方：「表 1-1 ×××」；图题在图下方：「图 1-1 ×××」。按章编号。

## 七、引用和参考文献（GB/T 7714）

- 正文用上标序号：`[1]`，按出现顺序编号。
- 同一文献重复引用，编号不变。
- 文末参考文献与正文序号一一对应。
- 格式：

```
[1] 作者. 题名[J]. 刊名, 年, 卷(期): 起止页.
[2] 作者. 书名[M]. 出版地: 出版社, 年: 页码.
[3] 作者. 题名[D]. 城市: 学校, 年.
[4] 作者. 题名[EB/OL]. (发布日期)[引用日期]. 网址.
```

参考文献条目悬挂缩进：

```js
new Paragraph({ indent: { left: 420, hanging: 420 }, spacing: { line: 360 },
  children: [new TextRun({ text: "[1] 张三. 数据分析方法研究[J]. 科学通报, 2023, 68(12): 1234-1250.",
    size: 21, font: { ascii: "Times New Roman", eastAsia: "SimSun" } })] })
```

**不许编文献。** 没有真实文献时，写「【待补充文献】」或让用户提供，不要造作者、期刊、卷期、页码。用户给了文献列表就照抄，不要改。

## 八、内容底线

1. 不编统计数据、问卷份数、显著性水平、访谈对象、实验精度。
2. 不编不存在的理论、学者观点、法规名称。
3. 文献综述按主题/方法/阶段组织，不要按时间流水账。
4. 结论必须回应研究问题；局限要如实写。
5. 术语全文统一。

## 九、交付前自检

- [ ] 封面、摘要、目录、正文、参考文献各自分节
- [ ] 一级标题「第X章」，二三级阿拉伯数字，没跳级
- [ ] 目录用域 + 断页 + 更新提示
- [ ] 正文页码从 1 开始，摘要目录是罗马数字
- [ ] 表格全是三线表，表题在上、图题在下
- [ ] 参考文献格式统一，正文序号对得上
- [ ] 没有编造的文献和数据
- [ ] 摘要不是目录复述
