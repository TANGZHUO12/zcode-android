# Word 的配色、封面和表格样式

先看 `common-rules.md` 里的字体、字号、页边距。这一份管「好不好看」：配色、封面、表格样式。所有示例都假设已经导入了 `Paragraph / TextRun / Table / TableRow / TableCell / WidthType / BorderStyle / ShadingType / AlignmentType / TableLayoutType / HeightRule`。

## 一、配色：五个颜色就够

每份文档只用五个角色，不要临时挑颜色：

| 角色 | 用在哪 |
|---|---|
| `primary` | 标题、封面主标题、表头底线 |
| `body` | 正文（正式文档用纯黑 `000000`） |
| `secondary` | 图注、脚注、辅助文字 |
| `accent` | 表格表头底色、强调线、关键数字 |
| `surface` | 表格斑马纹、浅色块 |

按文档气质选一套（代码里直接写这个对象）：

| 气质 / 场景 | primary | body | secondary | accent | surface |
|---|---|---|---|---|---|
| 学术（论文、研究报告） | `162032` | `000000` | `5B6B7D` | `8B7E5A` | `F5F7FA` |
| 商务中性（默认报告） | `101820` | `182030` | `506070` | `8090A0` | `F2F4F6` |
| 科技（互联网、AI） | `0A1628` | `1A2B40` | `6878A0` | `5B8DB8` | `F4F8FC` |
| 咨询 / 建筑（暖） | `241E1A` | `3A3430` | `68605A` | `B08050` | `FDFBF9` |
| 金融 / 投资（深蓝金） | `0F2027` | `000000` | `4A6575` | `D4AF37` | `F5F7FA` |
| 法律 / 合规（木色） | `28201C` | `36302C` | `6E6560` | `7A5C3A` | `FBF9F7` |
| 医疗（冷蓝） | `0E2030` | `1E2E40` | `4A6580` | `3888A8` | `F0F6FA` |
| 极简 / 产品说明 | `303030` | `484848` | `808080` | `B89870` | `FAFAF8` |
| 教育 / 培训（暖阳） | `2A3518` | `384228` | `6B8040` | `D4A030` | `F8FAF4` |
| 公文 / 试卷 / 合同 / 纯文字 | `000000` | `000000` | `333333` | `000000` | `FFFFFF` |

规矩：

1. 正文颜色：报告、论文、合同、公文一律纯黑 `000000`；简历、文案可以用暖黑 `37352F`。
2. 深色封面上的文字必须**显式写颜色**（`color: "FFFFFF"`），否则默认黑色，看不见。
3. 一份文档最多三个色相（primary、accent、灰），不要彩虹。
4. 强调色只用在「最想让人看的那一个东西」上。

## 二、封面：只用两种配方

封面只在**报告、方案、论文、白皮书**这类文档里做；合同、公文、试卷、简历、文案不做封面。

| 文档 | 用哪个配方 | 默认配色 |
|---|---|---|
| 一般报告、年度报告 | R1 左对齐深色 | 商务中性 / 深蓝 |
| 白皮书、咨询报告、金融报告 | R2 居中双线框 | 深蓝金 / 暖木色 |
| 论文、开题报告 | 不用这里的配方，看 `scenes/docx-scene-academic.md` | 纯白 + 黑 |
| 合同、公文、试卷、简历 | 不做封面 | — |

封面不要自己发明版式。两个配方都遵守同一套骨架（整页表格、页边距 0、精确高度、无边框，见 `docx-js-advanced.md`）。

### 两个工具函数（每个封面都要用）

```js
// 按可用宽度算标题字号和断行，保证不超过 3 行、不出现单字孤行
function calcTitleLayout(title, maxWidthTwips, preferredPt = 40, minPt = 24) {
  const charsPerLine = (pt) => Math.floor(maxWidthTwips / (pt * 20)); // 一个汉字约占 pt×20 twips
  let pt = preferredPt;
  let lines = [];
  while (pt >= minPt) {
    const cpl = charsPerLine(pt);
    if (cpl < 2) { pt -= 2; continue; }
    lines = splitTitleLines(title, cpl);
    if (lines.length <= 3) break;
    pt -= 2;
  }
  if (!lines.length || lines.length > 3) {
    pt = minPt;
    lines = splitTitleLines(title, charsPerLine(minPt));
  }
  return { titlePt: pt, titleLines: lines };
}

// 在「的、与、和、及、之、于、为」和标点、连接符处断行，不拆词
function splitTitleLines(title, cpl) {
  if (title.length <= cpl) return [title];
  const breakAfter = new Set([..."，。、；：！？", ..."的与和及之在于为", ..."-_—–·/", " "]);
  const lines = [];
  let rest = title;
  while (rest.length > cpl) {
    let at = -1;
    for (let i = cpl; i >= Math.floor(cpl * 0.6); i--) {
      if (breakAfter.has(rest[i - 1])) { at = i; break; }
    }
    if (at === -1) at = cpl;
    lines.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) lines.push(rest);
  if (lines.length > 1 && lines[lines.length - 1].length <= 2) {
    lines[lines.length - 2] += lines.pop();
  }
  return lines;
}

// 按标题行数算上下留白，保证不溢出（安全余量 1200 twips）
function calcCoverSpacing({ titleLineCount = 1, titlePt = 36, hasSubtitle = false,
  metaLineCount = 0, fixedHeight = 800 }) {
  const usable = 16838 - 1200;
  const height = titleLineCount * (titlePt * 23 + 200)
    + (hasSubtitle ? 12 * 23 + 600 : 0)
    + metaLineCount * (10 * 23 + 100) + fixedHeight + 3 * 300;
  const rest = Math.max(usable - height, 400);
  const top = Math.max(Math.floor(rest * 0.45), 400);
  const bottom = Math.max(Math.floor(rest * 0.45), 800);
  return { topSpacing: top, bottomSpacing: bottom };
}
```

大字号的标题段落**必须**写行距，否则字顶会被裁：

```js
spacing: { line: Math.ceil(titlePt * 23), lineRule: "atLeast" }
```

### 配方 R1：左对齐深色（最稳、最通用）

上：英文小标 + 强调色底线；中：主标题（最多 3 行）+ 副标题 + 左侧竖线的信息行；下：页脚 + 顶部细强调线。

```js
function buildCoverR1(config, P) {
  const padL = 1200, padR = 800;
  const { titlePt, titleLines } = calcTitleLayout(config.title, 11906 - padL - padR - 300);
  const sp = calcCoverSpacing({
    titleLineCount: titleLines.length, titlePt,
    hasSubtitle: !!config.subtitle, metaLineCount: (config.metaLines || []).length,
    fixedHeight: 400,
  });
  const children = [];

  children.push(new Paragraph({ spacing: { before: sp.topSpacing } }));

  if (config.englishLabel) {
    children.push(new Paragraph({
      indent: { left: padL, right: padR }, spacing: { after: 500 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: P.accent, space: 8 } },
      children: [new TextRun({ text: config.englishLabel.split("").join(" "),
        size: 18, color: P.accent, font: { ascii: "Arial", eastAsia: "SimHei" }, characterSpacing: 40 })],
    }));
  }

  titleLines.forEach((line, i) => children.push(new Paragraph({
    indent: { left: padL },
    spacing: { after: i < titleLines.length - 1 ? 100 : 300,
      line: Math.ceil(titlePt * 23), lineRule: "atLeast" },
    children: [new TextRun({ text: line, size: titlePt * 2, bold: true,
      color: P.titleColor, font: { ascii: "Arial", eastAsia: "SimHei" } })],
  })));

  if (config.subtitle) {
    children.push(new Paragraph({
      indent: { left: padL }, spacing: { after: 800 },
      children: [new TextRun({ text: config.subtitle, size: 24, color: P.subtitleColor,
        font: { ascii: "Arial", eastAsia: "Microsoft YaHei" } })],
    }));
  }

  for (const line of (config.metaLines || [])) {
    children.push(new Paragraph({
      indent: { left: padL + 200 }, spacing: { after: 80 },
      border: { left: { style: BorderStyle.SINGLE, size: 8, color: P.accent, space: 12 } },
      children: [new TextRun({ text: line, size: 24, color: P.metaColor,
        font: { ascii: "Arial", eastAsia: "Microsoft YaHei" } })],
    }));
  }

  children.push(new Paragraph({ spacing: { before: sp.bottomSpacing } }));
  children.push(new Paragraph({
    indent: { left: padL, right: padR },
    border: { top: { style: BorderStyle.SINGLE, size: 2, color: P.accent, space: 8 } },
    spacing: { before: 200 },
    children: [new TextRun({ text: config.footer || "", size: 16, color: P.footerColor,
      font: { ascii: "Arial" } })],
  }));

  return [coverWrapper(children, P.bg)];
}
```

### 配方 R2：居中双线框（白皮书、咨询、金融）

上下各一条粗强调线，内容全部居中；信息行用 18pt，留白大。

```js
function buildCoverR2(config, P) {
  const padL = 1400, padR = 1400;
  const { titlePt, titleLines } = calcTitleLayout(config.title, 11906 - padL - padR);
  const sp = calcCoverSpacing({
    titleLineCount: titleLines.length, titlePt,
    hasSubtitle: !!config.subtitle, metaLineCount: (config.metaLines || []).length,
    fixedHeight: 800,
  });
  const thick = { style: BorderStyle.SINGLE, size: 18, color: P.accent, space: 20 };
  const children = [];

  children.push(new Paragraph({
    indent: { left: padL - 400, right: padR - 400 },
    spacing: { before: 1200, after: 200 }, border: { top: thick }, children: [],
  }));
  children.push(new Paragraph({ spacing: { before: Math.max(sp.topSpacing - 400, 600) } }));

  if (config.englishLabel) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER, spacing: { after: 500 },
      children: [new TextRun({ text: config.englishLabel.split("").join("  "), size: 18,
        color: P.accent, font: { ascii: "Calibri" }, characterSpacing: 40 })],
    }));
  }

  titleLines.forEach((line, i) => children.push(new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: i < titleLines.length - 1 ? 80 : 300,
      line: Math.ceil(titlePt * 23), lineRule: "atLeast" },
    children: [new TextRun({ text: line, size: titlePt * 2, bold: true,
      color: P.titleColor, font: { ascii: "Arial", eastAsia: "SimHei" } })],
  })));

  if (config.subtitle) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER, spacing: { after: 400 },
      children: [new TextRun({ text: config.subtitle, size: 24, color: P.subtitleColor,
        font: { ascii: "Arial", eastAsia: "Microsoft YaHei" } })],
    }));
  }

  children.push(new Paragraph({ spacing: { before: Math.max(sp.bottomSpacing, 1000) } }));

  for (const line of (config.metaLines || [])) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER, spacing: { after: 100,
        line: Math.ceil(18 * 23), lineRule: "atLeast" },
      children: [new TextRun({ text: line, size: 36, color: P.metaColor,
        font: { ascii: "Arial", eastAsia: "Microsoft YaHei" } })],
    }));
  }

  children.push(new Paragraph({
    alignment: AlignmentType.CENTER, indent: { left: padL - 400, right: padR - 400 },
    spacing: { before: 600 }, border: { bottom: thick },
    children: [new TextRun({ text: config.footer || "", size: 18, color: P.footerColor,
      font: { ascii: "Arial" } })],
  }));

  return [coverWrapper(children, P.bg)];
}

// 两个配方共用的整页包装
function coverWrapper(children, bg) {
  const NB = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
  const noBorders = { top: NB, bottom: NB, left: NB, right: NB, insideHorizontal: NB, insideVertical: NB };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: noBorders,
    rows: [new TableRow({
      height: { value: 16838, rule: HeightRule.EXACT },
      children: [new TableCell({
        shading: { type: ShadingType.CLEAR, fill: bg }, borders: noBorders, children,
      })],
    })],
  });
}
```

封面信息从哪来：标题、副标题、单位/部门、作者、日期。缺的用 `【】` 占位，不要编。

## 三、表格样式

### 1. 三线表（论文、学术）

只有顶线、表头下线、底线，中间无线。

```js
const threeLine = new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  borders: {
    top: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
    left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE },
    insideHorizontal: { style: BorderStyle.NONE }, insideVertical: { style: BorderStyle.NONE },
  },
  rows: [/* 表头行的单元格 border.bottom = SINGLE size 2；数据行全 NONE */],
});
```

### 2. 横线表（商务默认）

表头上下各一条细线，数据行之间用浅灰细线，左右不封口。见 `docx-js-core.md` 的表格例子。

### 3. 斑马纹（数据多时）

偶数行白、奇数行 `surface` 浅色底；不要再加竖线。

```js
shading: { type: ShadingType.CLEAR, fill: rowIndex % 2 === 0 ? "FFFFFF" : "F7F7F5" }
```

### 表格的通用细节

- 表题放在表格上方，格式「表 1 ×××」，`keepNext: true`。
- 数字列右对齐，文字列左对齐，表头居中。
- 单位写在表头里：`营收（万元）`，不要每格都带单位。
- 表格宽度 100%，列宽用百分比；列多的时候减少列，或者把表拆成两张。
- 表格前后各有一句人话说明，不要「表 1 如下」就完事。

## 四、图表

Word 里做不了原生图表（`docx` 库没有这个能力），但可以先用 matplotlib（项目级包 `py-data`，`zc_dep_ensure py-data`）把图画成 PNG，再用 `ImageRun` 插进文档（写法见 `docx-js-core.md`；中文要先按 python-run 技能里的办法登记系统字体，不然是方框）。数据很简单时，下面前两种反而更清楚：

1. **表格化**：把数据写成表，加一列「占比」「同比」「环比」，读者自己能看懂。这是首选。
2. **文字结论**：在正文里用一句话点出趋势（「四季度营收逐季上升，Q4 环比增长 12%」），数字要来自用户给的数据。
3. **图**：用 matplotlib 出 PNG 插入；确实来不及就留一行：

   `【图表占位：柱状图；主题：2025 年季度营收；横轴季度；纵轴营收（万元）；数据见上表】`

不要写「此处插入图表」这种没有信息量的占位。

## 五、排版细则

- 中文正文：两端对齐、首行缩进 480（宋体）/ 420（雅黑）、行距 312。
- 英文正文：左对齐、不缩进、行距 312。
- 标题：不缩进；H1 段前 360、段后 160；H2 段前 240、段后 120；H3 段前 200、段后 100。
- 表格数字用等宽感更强的字体（`Consolas` 或 `Times New Roman`），右对齐。
- 图注、表注 10.5pt（`size: 21`），灰色 `666666`，居中。
- 一页里不要出现三种以上字号；层级靠字号和粗细，不靠颜色堆。
- 长标题要手动断行（用上面的 `splitTitleLines`），不要把一个词拆成两半。

## 六、交付前看一遍

- [ ] 封面是 R1 或 R2，没有自己发明；封面单独一节、页边距 0
- [ ] 深色底上的每个 `TextRun` 都写了 `color`
- [ ] 标题都用了 `HeadingLevel`，不是加粗放大
- [ ] 表格列宽是百分比，整表 100%
- [ ] 没有连续空段落、没有字符画横线
- [ ] 编号列表每组一个 `reference`
- [ ] 占位符统一用 `【】`，没有「待定」「略」
- [ ] 中文引号都转义了
