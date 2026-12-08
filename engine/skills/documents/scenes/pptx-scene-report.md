# 场景：工作汇报 / 方案 / 路演

用户说「做个汇报 PPT / 方案演示 / 路演材料 / 季度总结 / 项目复盘」时看这一份。设计规范在 `pptx-design.md`，API 在 `pptx-pptxgenjs.md`。

## 一、先定四件事

写第一行代码之前，先在脑子里（或对话里）定下来：

1. **听众是谁**：老板、客户、投资人、同事。决定讲结论还是讲过程。
2. **要他们做什么**：批预算、签单、投资、知情。决定最后一页放什么。
3. **时长**：10 分钟 ≈ 10–12 页；20 分钟 ≈ 15–18 页。不要 30 页讲 10 分钟。
4. **一句话主张**：整套 deck 只想让人记住的那句话。它应该出现在封面或第二页。

## 二、页面顺序

| 页 | 内容 | 版式要点 |
|---|---|---|
| 1 | 封面：主标题、副标题、汇报人/单位、日期 | 深色底，标题 44–54pt，最多 3 行 |
| 2 | 结论先行：3 条核心结论，或「我们建议……」 | 编号列表，字号大，留白多 |
| 3 | 背景与问题：为什么现在讲这个 | 一句重话 + 2–3 个事实，或左文右图 |
| 4–5 | 现状/数据：关键指标 | 大数字 + 原生图表，每页一个焦点 |
| 6–8 | 分析/方案：怎么解决 | 对比、流程、矩阵、案例 |
| 9 | 计划：里程碑、责任人、时间 | 横向时间轴或编号步骤 |
| 10 | 风险与应对 | 两列表格 |
| 11 | 结论与请求：要批什么、要谁做什么 | 3 条以内，每条一句 |
| 12 | 结尾：谢谢 / 联系方式 | 与封面同一套深色 |

不是每份都要 12 页，按上面的角色删减；但「封面 → 结论 → 依据 → 方案 → 请求 → 结尾」这条线不能断。

## 三、每页怎么组织

- 标题写**结论**，不写「现状分析」。例：「Q4 营收 1600 万，全年目标完成 108%」，而不是「营收情况」。
- 标题下面一行小字写范围/口径（如「单位：万元，未经审计」）。
- 一页一个视觉焦点：一个超大数字、一张图、一个流程。
- 数据页：左边 2–4 个大数字（KPI），右边一张趋势图；或者上面一张图，下面三条解读。
- 方案页：用编号步骤或左右对比，不要三段文字。
- 每页底部放来源行（10–12pt 灰色）。

## 四、配色和字体

- 一套 deck 只用一组常量：`BG / PRIMARY / ACCENT / TEXT / MUTED`，写死在脚本顶部。
- 封面和结尾深色，内容页浅色（三明治结构）；或整套深色。
- 主色按主题选：金融深蓝金、科技深青、ESG 墨绿、咨询暖棕、政务红。
- 中文字体：`微软雅黑`（商务/科技）、`苹方`（苹果设备）、`宋体`/`思源宋体`（文化/学术标题）。
- 标题 ≥ 36pt，正文 ~24pt，最小 12pt。

## 五、代码骨架

```js
const pptxgen = require("pptxgenjs");

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = "2026 年一季度经营分析";

const W = 13.33, H = 7.5, M = 0.5;
const BG = "F7F7F5", DARK = "0B1C2C", PRIMARY = "1B2A4A", ACCENT = "C0392B";
const TEXT = "1A1A1A", MUTED = "6B7280", WHITE = "FFFFFF";
const FONT = "微软雅黑";

// 封面
const cover = pres.addSlide();
cover.background = { color: DARK };
cover.addText("一季度经营分析", { x: M, y: 2.3, w: W - 2 * M, h: 1.3,
  fontSize: 52, bold: true, color: WHITE, fontFace: FONT });
cover.addText("2026 年 4 月 · 经营分析部", { x: M, y: 3.7, w: W - 2 * M, h: 0.5,
  fontSize: 18, color: "B0B8C0", fontFace: FONT });
cover.addNotes("开场先给结论：Q4 营收 1600 万，全年完成 108%。");

// 结论页
const s2 = pres.addSlide();
s2.background = { color: BG };
s2.addText("三句话结论", { x: M, y: 0.45, w: 8, h: 0.8,
  fontSize: 36, bold: true, color: TEXT, fontFace: FONT });
const bu = () => ({ code: "2022", indent: 14 });
s2.addText([
  { text: "营收同比增长 18%，主要由华东新客户拉动", options: { bullet: bu(), breakLine: true } },
  { text: "毛利率提升 2.1 个百分点，采购成本下降", options: { bullet: bu(), breakLine: true } },
  { text: "Q4 应收账款周转天数上升 6 天，需要跟进", options: { bullet: bu() } },
], { x: M, y: 1.6, w: 9, h: 3.4, fontSize: 24, color: "334155", fontFace: FONT,
  paraSpaceAfter: 18, margin: 0 });

// 数据页：KPI + 图表
const s3 = pres.addSlide();
s3.background = { color: BG };
s3.addText("Q4 营收 1600 万，全年完成 108%", { x: M, y: 0.45, w: W - 2 * M, h: 0.8,
  fontSize: 32, bold: true, color: TEXT, fontFace: FONT });
s3.addText("1,600", { x: M, y: 1.4, w: 3, h: 1.1, fontSize: 60, bold: true,
  color: PRIMARY, fontFace: FONT, margin: 0 });
s3.addText("Q4 营收（万元）", { x: M, y: 2.5, w: 3, h: 0.4, fontSize: 14,
  color: MUTED, fontFace: FONT, margin: 0 });
s3.addChart(pres.ChartType.bar, [{ name: "营收", labels: ["Q1", "Q2", "Q3", "Q4"],
  values: [1200, 1350, 1420, 1600] }], {
  x: 4.2, y: 1.3, w: 8.4, h: 4.4, barDir: "col",
  chartColors: [PRIMARY], showValue: true, dataLabelPosition: "outEnd",
  showLegend: false, catAxisLabelColor: MUTED, valAxisLabelColor: MUTED,
  valGridLine: { color: "E2E8F0", size: 0.5 }, catGridLine: { style: "none" },
});
s3.addText("来源：公司 2026 年一季度经营报表", { x: M, y: 6.8, w: 8, h: 0.3,
  fontSize: 11, color: MUTED, fontFace: FONT, margin: 0 });

async function main() {
  await pres.writeFile({ fileName: "一季度经营分析.pptx" });
}
main().catch((error) => { console.error(error); process.exit(1); });
```

## 六、内容质量

1. 每个数字都要有来源；没有就标「测算」。
2. 不编客户名、合同额、增长率、市场份额。
3. 一页只讲一件事；讲不完就拆页。
4. 结论页和最后一页的请求要对应：前面说问题，后面说怎么办。
5. 每页写 `addNotes`，把要讲的话放备注里，不要堆在幻灯片上。
6. 不要用「赋能」「抓手」「闭环」这种词堆场面；用具体动作和数字。

## 七、交付前自检

- [ ] 有封面、结论先行页、结尾页
- [ ] 每页标题是结论，不是栏目名
- [ ] 每页一个焦点，没有文字溢出
- [ ] 配色只有一组常量，没有临时加色
- [ ] 图表有单位、数值标签、来源
- [ ] 每页有备注
- [ ] 页数和时长匹配
- [ ] 没有编造的数据和客户
