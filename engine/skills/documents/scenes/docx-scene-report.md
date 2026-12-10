# 场景：报告 / 方案

用户说「写一份报告 / 分析报告 / 调研报告 / 可行性报告 / 项目方案 / 总结」时看这一份。

## 一、先定报告类型

| 类型 | 关键词 | 结构重点 |
|---|---|---|
| 分析报告 | 行业、竞品、经营、数据分析 | 背景 → 维度 → 发现 → 诊断 → 建议 |
| 实验报告 | 实验、算法、工程验证 | 目的 → 环境 → 方法 → 结果 → 误差 → 结论 |
| 测试报告 | 测试、性能、安全、兼容性 | 概述 → 范围 → 用例 → 结果 → 缺陷 → 风险 → 结论 |
| 调研报告 | 问卷、访谈、用户研究、市场调研 | 背景 → 对象与方法 → 样本 → 发现 → 归纳 → 建议 |
| 复盘 / 总结 | 复盘、总结、结项、事故回顾 | 目标 → 过程 → 结果 → 问题 → 经验 → 行动计划 |
| 方案 / 可行性 | 方案、可行性、优化、实施方案 | 现状 → 目标 → 方案 → 路线图 → 资源 → 风险 → 收益 |

用户给了公司/学校模板或固定章节，**先按用户的**。

## 二、结构模板

以分析报告为例：

1. **封面**（单独一节）：标题、副标题、单位/部门、作者、日期。用 `docx-design-system.md` 的 R1 或 R2。
2. **目录**（单独一节）：一级标题 3 个以上才做。做法见 `docx-toc.md`。
3. **摘要**：200–400 字，说清背景、目的、方法、主要发现、主要建议。不要写成目录的复述。
4. **背景与目标**：为什么写这份报告、给谁看、不包含什么。
5. **范围、依据与方法**：数据来源、时间范围、分析维度、口径定义。
6. **核心内容**：按逻辑或维度组织，每节先给结论，再给证据。
7. **分析与诊断**：结果意味着什么、暴露了什么问题、原因是什么。
8. **结论与建议**：建议要能执行——谁做、做什么、什么时候、预期改善多少。
9. **附录**（可选）：原始数据、明细表、参数。

## 三、内容上的硬要求

1. **结论先行**：每章开头一句是本意的结论，不要让人读到章末才知道在说什么。
2. **能量化就量化**：「平均响应时间 180 ms」而不是「响应较快」；「毛利率提升 2.1 个百分点」而不是「明显改善」。
3. **不编数据**：没有真实数据就写「现状描述 → 分析框架 → 问题归纳 → 建议」，不要造增长率、客户数、测试结果。
4. **前后一致**：摘要、正文、结论里的数字和判断不能打架。
5. **术语统一**：同一个东西从头到尾一个叫法；第一次出现写全称，括号里给简称。
6. **不要信息堆砌**：每一节都要有判断，不是把资料抄一遍。
7. **建议要落地**：至少写清责任方和时间点；做不到就写「待确认」。

## 四、排版

- 字体：正文宋体小四（`SimSun` / `size: 24`），标题黑体（`SimHei`），英文 Times New Roman。
- 行距 1.3 倍（`line: 312`）；正文两端对齐、首行缩进 480。
- 标题：H1 三号（32）、H2 四号（28）、H3 小四加粗（24）。
- 表格：横线表或斑马纹；表题在上方「表 1 ×××」，`keepNext: true`。
- 页眉：报告简称，小五灰色；页脚：居中页码。
- 图表：数据用表格 + 一句结论；确实要图，就用 matplotlib（`py-data`）出 PNG 插入（格式见 `common-rules.md` 第十一节），来不及再留占位。

## 五、代码骨架

```js
const fs = require("node:fs");
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType,
        Table, TableRow, TableCell, WidthType, BorderStyle } = require("docx");

const P = { primary: "101820", body: "182030", accent: "8090A0", surface: "F2F4F6" };
const c = (hex) => hex.replace("#", "");

const h1 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_1, keepNext: true,
  spacing: { before: 360, after: 160, line: 312 },
  children: [new TextRun({ text: t, bold: true, size: 32, color: c(P.primary),
    font: { ascii: "Times New Roman", eastAsia: "SimHei" } })] });

const p = (t) => new Paragraph({ alignment: AlignmentType.JUSTIFIED,
  indent: { firstLine: 480 }, spacing: { line: 312 },
  children: [new TextRun({ text: t, size: 24, color: c(P.body),
    font: { ascii: "Times New Roman", eastAsia: "SimSun" } })] });

const doc = new Document({ styles: { default: { document: {
  run: { font: { ascii: "Times New Roman", eastAsia: "SimSun" }, size: 24, color: "000000" },
  paragraph: { spacing: { line: 312 } } } } },
  sections: [
    { properties: { page: { size: { width: 11906, height: 16838 },
        margin: { top: 0, bottom: 0, left: 0, right: 0 } } },
      children: [/* 封面：用 R1/R2 */] },
    { properties: { type: "nextPage", page: { size: { width: 11906, height: 16838 },
        margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 } } },
      children: [h1("一、背景与目标"), p("……")] },
  ] });

async function main() {
  fs.writeFileSync("分析报告.docx", await Packer.toBuffer(doc));
}
main().catch((error) => { console.error(error); process.exit(1); });
```

`type: "nextPage"` 如果报错，换成 `SectionType.NEXT_PAGE`（从 `require("docx")` 里取）。

## 六、交付前自检

- [ ] 有摘要，且不超过一页
- [ ] 目录是域，不是手打页码
- [ ] 每章开头有结论句
- [ ] 数据都有来源或标明「测算」
- [ ] 结论和建议对得上正文
- [ ] 表格有表题、有单位、数字右对齐
- [ ] 没有「待定」「略」「此处省略」
- [ ] 占位符统一 `【】`，并在交付时说明
