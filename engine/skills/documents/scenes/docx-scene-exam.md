# 场景：试卷

用户说「出一份试卷 / 单元测试 / 期中卷 / 答题卡 / 参考答案」时看这一份。核心是**印刷清楚、题目和答题区不跨页、答案不泄题**。

## 一、页面

| 类型 | 纸张 | 版式 |
|---|---|---|
| 练习/单元测 | A4 竖版 | 单栏 |
| 正式考试 | A3 横版 | 双栏（要用分节 + 栏目设置） |
| 答题卡 | A4 竖版 | 单独文件 |

A4 竖版页边距：上/下 850，左/右 1200。要装订线就把左边加到 2200。

```js
page: { size: { width: 11906, height: 16838 },
  margin: { top: 850, bottom: 850, left: 1200, right: 1200 } }
```

先定框架再填题：纸张、有没有装订线、要不要分栏、题型和分值、要不要作文格/答题卡。

## 二、卷头

顺序：学校名（黑体 16pt 居中）→ 考试名称（黑体 14pt 居中）→ 科目（黑体 14pt 居中）→ 学生信息行 → 考试说明（宋体 10pt 灰色居中）→ 得分表。

学生信息行用三列无框表格，不要用空格对齐：

```
姓名：__________    班级：__________    学号：__________
```

下划线长度 10–14 个字符。卷头（标题 + 信息 + 说明 + 得分表）不要超过页面的三分之一。

得分表：表头浅灰 `F0F0F0`，列是「题号 | 一 | 二 | 三 | 总分」，行是「分值 | | |」「得分 | | |」，宽度约页面 80%，居中。

## 三、题目编号

- 大题：一、二、三、四……
- 小题：1. 2. 3.……
- 小问：（1）（2）（3）……

规矩：

1. 题号前不加任何符号（不要 `•`、`▸`、`-`）。
2. **不要用 docx 的自动编号/项目符号**，题号就是普通文字。自动编号在 Word 里会自己变。
3. 同一大题内题号连续，不跳号。

```js
new Paragraph({ spacing: { before: 120, after: 60, line: 360 }, keepNext: true,
  children: [new TextRun({ text: "1. 下列说法正确的是（　　）", size: 21,
    font: { ascii: "Times New Roman", eastAsia: "SimSun" } })] })
```

分值写在题干后面：`（本题 8 分）`。

## 四、选择题选项

不要用空格对齐，用无框表格：

```js
const NB = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const NBs = { top: NB, bottom: NB, left: NB, right: NB };

// 短选项：一行四列
new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  borders: { ...NBs, insideHorizontal: NB, insideVertical: NB },
  rows: [new TableRow({ children: ["A", "B", "C", "D"].map((label, i) =>
    new TableCell({ width: { size: 25, type: WidthType.PERCENTAGE }, borders: NBs,
      margins: { top: 0, bottom: 0, left: 60, right: 60 },
      children: [new Paragraph({ spacing: { before: 0, after: 0 },
        children: [new TextRun({ text: `${label}. ${options[i]}`, size: 21 })] })] })
  )})],
})
```

选项长度决定版式：≤6 字一行四列；≤15 字两列两行；再长就一列四行。四个选项长度差太多时，用一列。

## 五、填空和简答

- 填空线长度跟着答案走：数字/词 8 个下划线，短语 14 个，句子 20 个。填空题的下划线尽量不要跨行；太长就把空挪到下一行。
- 简答题的答题线用浅灰 `CCCCCC` 的段落下边框，**不是黑色**：

```js
function answerLines(n) {
  return Array.from({ length: n }, () => new Paragraph({
    spacing: { before: 0, after: 0, line: 500 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 1, color: "CCCCCC" } },
    children: [new TextRun({ text: " ", size: 21 })],
  }));
}
```

- 答题行数按分值：2–4 分给 3–4 行；5–8 分给 6–8 行；10–12 分给 8–10 行；14–20 分给 10–14 行。
- 题与题之间只用段前距分开，不要画灰色分隔线、不要符号分隔线。

## 六、不跨页

题干、选项、答题区要当成一个整体：

- 题干和选项加 `keepNext: true`。
- 题干 + 图 + 前 3 行答题线用 `keepNext` 串起来。
- 如果当前页剩下的空间放不下「题干 + 图 + 3 行答题线」，整道题推到下一页。
- 阅读材料和相关题目放在同一页。

## 七、参考答案

1. **默认单独一个文件**：`试卷.docx` + `试卷_参考答案.docx`，避免学生看到。
2. 用户要求放同一份时，答案必须用 `SectionType.NEXT_PAGE` 另起一页，绝不能紧跟最后一道题。
3. 答案只写要点，不要答题线、不要作文格；计算/证明题给关键步骤。
4. 答案里的题号和试卷一致。

## 八、字体（全黑白，方便复印）

| 元素 | 字体 | 字号 |
|---|---|---|
| 大题标题 | `SimHei` 加粗 | 11pt（22） |
| 题干 | `SimSun` | 10.5pt（21） |
| 阅读材料 | `KaiTi` 或 `SimSun` | 10.5pt（21） |
| 分值 | `SimSun` | 10pt（20） |
| 注释/出处 | `SimSun` 灰色 | 9pt（18） |
| 页码 | `SimSun` | 9pt（18），居中 |

行距 1.5 倍（`line: 360`），答题线行距 500。不要用彩色。

## 九、交付前自检

- [ ] 卷头不超过页面三分之一
- [ ] 学生信息是表格对齐，不是空格
- [ ] 题号是纯文字，没用自动编号
- [ ] 选择题选项用无框表格，没溢出
- [ ] 题干和答题区没有跨页拆开
- [ ] 答题线是浅灰，题间没有装饰分隔线
- [ ] 答案单独文件，或另起一页
- [ ] 全文黑白，没有彩色
- [ ] 分值加总等于卷头写的总分
