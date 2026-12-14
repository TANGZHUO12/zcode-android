# 写 PPT：pptxgenjs 速查

`pptxgenjs` 是随 App 带的 npm 库（4.0.1），生成 `.pptx` 用它。**不用安装任何东西。** 坐标单位是**英寸**。

## 一、怎么引用

```js
const pptxgen = require("pptxgenjs");
```

`require` 拿到的**就是构造函数本身**，直接 `new pptxgen()`，不要再取 `.default`（那是 ESM 的写法）。

脚本用 `.cjs` 后缀，写在工作区，然后 `node 生成幻灯片.cjs`。

## 二、最小可运行例子

```js
const pptxgen = require("pptxgenjs");

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";          // 13.33 × 7.5 英寸，必须显式设置
pres.author = "汇报人";
pres.title = "2026 年一季度经营分析";

const W = 13.33, H = 7.5, M = 0.5;    // 画布宽、高、页边距；所有坐标从这三个数推

const s = pres.addSlide();
s.background = { color: "0B1C2C" };
s.addText("一季度经营分析", {
  x: M, y: 2.4, w: W - 2 * M, h: 1.4,
  fontSize: 54, bold: true, color: "FFFFFF", fontFace: "微软雅黑", align: "left",
});
s.addText("2026 年 4 月 · 经营分析部", {
  x: M, y: 3.9, w: W - 2 * M, h: 0.5,
  fontSize: 18, color: "B0B8C0", fontFace: "微软雅黑",
});

async function main() {
  await pres.writeFile({ fileName: "一季度经营分析.pptx" });
  console.log("已写出 一季度经营分析.pptx");
}
main().catch((error) => { console.error(error); process.exit(1); });
```

**`LAYOUT_WIDE` 一定要写。** pptxgenjs 默认是 `LAYOUT_16x9`（10 × 5.625），比这里所有字号假定的画布小 25%，照默认走会整页溢出。

画布常量 `W / H / M` 写在脚本顶部，所有坐标用它们算，不要到处写 `13.33`。

## 三、文字

```js
// 单段
s.addText("标题", {
  x: 0.5, y: 0.4, w: 8, h: 0.8,
  fontSize: 36, bold: true, color: "1A1A1A", fontFace: "微软雅黑",
  align: "left",        // left / center / right
  valign: "middle",     // top / middle / bottom
  margin: 0,            // 想和形状/线对齐时设 0
});

// 多段富文本：每一项都加 breakLine，最后一项可以不加
s.addText([
  { text: "营收 ", options: { bold: true } },
  { text: "1,234 万元", options: { color: "C0392B" } },
], { x: 0.5, y: 1.2, w: 8, h: 0.6, fontSize: 24, fontFace: "微软雅黑" });

// 字间距用 charSpacing（letterSpacing 会被忽略）
s.addText("ANNUAL REPORT", { x: 0.5, y: 0.3, w: 6, h: 0.4, charSpacing: 6, fontSize: 12 });

// 文本框内边距
s.addText("标签", { x: 0.5, y: 0.3, w: 2, h: 0.4, margin: 0, fontSize: 12 });
```

> 富文本数组里，**连续两个没有 `breakLine` 的项会被塞进同一个段落**，PowerPoint 打开时会重新排版、出现乱行。要么每项都 `breakLine: true`，要么这一行只用一种格式。这是 pptxgenjs 的老毛病，不要踩。

## 四、列表和项目符号

```js
// 默认的 bullet: true 是一个大圆点 + 巨大的悬挂缩进，很像 AI 写的，必须调
const bu = () => ({ code: "2022", indent: 14 });   // 每次返回新对象，库会原地改它

s.addText([
  { text: "营收同比增长 18%", options: { bullet: bu(), breakLine: true } },
  { text: "毛利率提升 2.1 个百分点", options: { bullet: bu(), breakLine: true } },
  { text: "新签客户 42 家", options: { bullet: bu() } },
], {
  x: 0.8, y: 1.6, w: 6.2, h: 3,
  fontSize: 20, color: "334155", fontFace: "微软雅黑",
  paraSpaceAfter: 12,     // 条目间距用它，不要用 lineSpacing
  margin: 0,
});
```

- `bullet` 是**段落属性**，要写在每一项的 `options` 里，写在最外层只对第一段生效。
- 圆点字符可选 `2022`（•）、`25AA`（▪）、`2013`（–）、`25B8`（▸）；颜色调灰一点更耐看。
- 不要用 Unicode 的 `•` 手动打点，会变成双重点。
- 编号列表：`bullet: { type: "number" }`。

## 五、形状

```js
s.addShape(pres.ShapeType.rect, {
  x: 0.5, y: 1.2, w: 3, h: 2,
  fill: { color: "1B2A4A" }, line: { color: "1B2A4A", width: 1 },
});
s.addShape(pres.ShapeType.roundRect, {
  x: 4, y: 1.2, w: 3, h: 2, rectRadius: 0.08,
  fill: { color: "FFFFFF" },
  shadow: { type: "outer", color: "000000", blur: 6, offset: 2, angle: 45, opacity: 0.15 },
});
s.addShape(pres.ShapeType.ellipse, { x: 8, y: 1.2, w: 1.6, h: 1.6, fill: { color: "C0392B" } });
s.addShape(pres.ShapeType.line, {
  x: 1, y: 3, w: 5, h: 0, line: { color: "C0392B", width: 2, dashType: "dash" },
});
// 半透明
s.addShape(pres.ShapeType.rect, { x: 1, y: 1, w: 3, h: 2, fill: { color: "000000", transparency: 40 } });
```

不同版本的枚举名可能不一样：4.x 用 `pres.ShapeType.rect / roundRect / ellipse / line`；如果 `ShapeType` 是 `undefined`，改用 `pres.shapes.RECTANGLE / ROUNDED_RECTANGLE / OVAL / LINE`。写之前先 `console.log(Object.keys(pres.ShapeType || pres.shapes))` 看一眼，别猜。

阴影注意：`offset` 必须 ≥ 0（负数会让文件损坏），要往上打光就用 `angle: 270` + 正 offset；颜色写 6 位十六进制，透明度用 `opacity`，不要塞进颜色值里。

## 六、图片

```js
s.addImage({ path: "配图.png", x: 0.5, y: 1.2, w: 4, h: 3, sizing: { type: "contain", w: 4, h: 3 } });
```

- `sizing.type` 三选一：`contain`（按比例装进去）、`cover`（按比例铺满，可能裁掉边）、`crop`（指定裁切区域）。
- **不要同时硬写不匹配的 `w` 和 `h`**，会把图拉变形。要么用 `sizing`，要么按原图比例算 `h = w * 原高 / 原宽`。
- 支持 PNG / JPG / GIF / SVG。用户工作区里的图用相对路径。
- 全屏背景图上面必须压一层半透明深色矩形，再放文字。

## 七、表格

```js
s.addTable([
  ["指标", "一季度", "二季度"],
  ["营收（万元）", "1,200", "1,350"],
  ["毛利率", "32.1%", "34.2%"],
], {
  x: 0.5, y: 1.2, w: 8,
  colW: [3.2, 2.4, 2.4],
  border: { pt: 0.5, color: "E2E8F0" },
  fill: { color: "FFFFFF" },
  fontFace: "微软雅黑", fontSize: 14, color: "1A1A1A",
  valign: "middle",
});

// 合并单元格 + 单独样式
s.addTable([
  [{ text: "合并表头", options: { colspan: 2, fill: { color: "1B2A4A" }, color: "FFFFFF", bold: true } }],
  ["A", "B"],
], { x: 0.5, y: 4, w: 8, colW: [4, 4] });
```

表格数字右对齐；表头加粗、底色用主色、文字白色；不要满框黑线。

## 八、图表（优先用原生图表）

```js
s.addChart(pres.ChartType.bar, [{
  name: "营收",
  labels: ["Q1", "Q2", "Q3", "Q4"],
  values: [1200, 1350, 1420, 1600],
}], {
  x: 0.5, y: 1.2, w: 6.5, h: 4,
  barDir: "col",
  chartColors: ["1B2A4A"],
  showValue: true,
  dataLabelPosition: "outEnd",
  dataLabelColor: "1A1A1A",
  catAxisLabelColor: "64748B",
  valAxisLabelColor: "64748B",
  valGridLine: { color: "E2E8F0", size: 0.5 },
  catGridLine: { style: "none" },
  showLegend: false,
  chartArea: { fill: { color: "FFFFFF" } },
});

// 折线 / 饼图同理
s.addChart(pres.ChartType.line, [{ name: "趋势", labels: ["1月", "2月", "3月"], values: [32, 35, 42] }],
  { x: 0.5, y: 1.2, w: 6, h: 3, lineSize: 3, lineSmooth: true });
s.addChart(pres.ChartType.pie, [{ name: "占比", labels: ["A", "B", "其他"], values: [35, 45, 20] }],
  { x: 7, y: 1.2, w: 4, h: 4, showPercent: true });
```

- 枚举名：4.x 用 `pres.ChartType.bar / line / pie / doughnut / area / scatter / radar`。如果 `ChartType` 不存在，用 `pres.charts.BAR / LINE / PIE`。
- **堆叠柱状图的数据标签不能放 `outEnd`**：堆叠/百分比堆叠只允许 `ctr`、`inBase`、`inEnd`；`outEnd` 只给簇状柱状图。写错 PowerPoint 会提示「修复」并丢掉图表。
- 单序列不要图例；多序列图例放图外或底部。
- 每个图表下面写来源行。

## 九、背景、母版、备注

```js
s.background = { color: "F7F7F5" };                       // 纯色
s.background = { path: "背景.jpg" };                       // 图片
s.addNotes("开场先讲结论：Q4 营收 1600 万，全年目标完成 108%。");  // 演讲者备注
```

母版能省重复代码，但容易把简单事情搞复杂。除非 deck 超过 15 页且版式高度统一，否则直接写每页更可控。

## 十、常见坑（会坏文件或很难看）

1. 颜色**不要带 `#`**：`"FF0000"` 对，`"#FF0000"` 会让文件损坏。
2. 颜色**不要写 8 位**（如 `"00000020"`），透明度用 `opacity` / `transparency`。
3. 每个演示文稿**新建一个 `pptxgen()` 实例**，不要复用。
4. **不要复用同一个 options 对象**：库会原地改它（比如把阴影换算成内部单位），第二次用就坏了。用工厂函数每次返回新对象。
5. 列表项之间用 `breakLine: true`。
6. 项目符号不要用 `lineSpacing` 拉间距，用 `paraSpaceAfter`。
7. 不要给卡片加边条，用浅底色或阴影区分。
8. 文字放不下就减字 / 拆页 / 放大框，不要让它溢出。

## 十一、改一份已有的 pptx

pptxgenjs **只能新建，不能打开旧文件**。要改用户给的 `.pptx`（换文字、换图、调页序、按 layout 增页、拿一页当模板），
用 `python_run` 里的 python-pptx（先 `zc_dep_ensure py-office`，版式保留；`python_run` 带 `cwd` 指到工作区）：

```python
from pptx import Presentation
prs = Presentation("原演示.pptx")
for slide in prs.slides:
    for shape in slide.shapes:
        if shape.has_text_frame and "旧文字" in shape.text_frame.text:
            shape.text_frame.text = shape.text_frame.text.replace("旧文字", "新文字")
prs.save("原演示_updated.pptx")
```

- 增页：`prs.slides.add_slide(prs.slide_layouts[N])`，再往占位符里写文字。
- 整段替换 `shape.text_frame.text` 会丢掉段内的逐 run 格式；要保留格式就遍历 `paragraph.runs` / `run.text` 改。
- 整页克隆（把已有的一页原样复制一份）没有现成接口：要复制那一页的 XML（`copy.deepcopy(slide.element)` 连同它引用的关系），
  嫌麻烦就用 layout 重做一页。
- 只换几个词也走这条路，**不要解压改 XML**：文字会被拆在好几个 `<a:t>` 里，`[Content_Types].xml` 和 `_rels` 很容易被弄坏。
- 动画、切换、SmartArt、批注照旧做不到（python-pptx 没有这些接口）。

## 十二、做不到的

- 转 PDF：用 `document_pdf`（图片型 PDF，每页一张图、文字不能选中；一次最多 200 页、单次 150 秒，超了用 `pages` 分段）。要「转成图片」看版面用 `document_screenshot`，`page` 填幻灯片号，任意一页都能看；`document_pdf` 只出 PDF，不出图片。要文字能选中的 PDF，只能由库直接生成，不能从 PPT 转。
- 动画、切换效果、SmartArt、批注：pptxgenjs 和 python-pptx 都不支持，别答应。
- 用代码生成插画：可以用 matplotlib（`py-data`）出 PNG 再插入；简单的装饰用形状、图标字符、用户给的图片。
