# 场景：简历

用户说「写简历 / 修改简历 / 求职简历 / CV」时看这一份。目标是**一页纸、对着岗位、能过筛选**。

## 一、模块顺序

| 类型 | 顺序 |
|---|---|
| 通用（默认） | 姓名与联系方式 → 求职意向 → 个人简介（可选）→ 核心技能 → 工作经历 → 项目经历 → 教育背景 → 证书/奖项 |
| 应届生 | 姓名 → 求职意向 → 教育背景 → 实习经历 → 项目/竞赛 → 校园经历 → 技能证书 |
| 技术岗 | 姓名 → 求职方向 → 个人简介（可选）→ 技术栈 → 工作经历 → 项目经历 → 教育背景 → 开源/论文/专利/竞赛 |
| 学术 CV | 姓名 → 研究方向 → 教育 → 科研经历 → 论文/专利/项目/基金 → 教学与服务 → 奖项/技能/语言 |

只用招聘方熟悉的模块名：个人信息、求职意向、个人简介、核心技能、工作经历、项目经历、教育背景、证书、获奖、语言。不要「我的成长历程」「闪光时刻」这种。

## 二、内容怎么写

1. **一条经历 = 动作 + 对象/场景 + 方法 + 结果。**
   - 动词开头：主导、搭建、推动、优化、重构、设计、交付、协调、提升、降低。
   - 例：「重构订单导出流程，把 30 分钟批处理拆成分片并行，导出耗时降到 4 分钟。」
2. 每条只讲一个贡献，控制在一行半以内。
3. 最近、最相关的经历放最前，展开写；5 年前的、无关的压缩或删掉。
4. 能量化就量化；没有真实数字就用「缩短了处理周期」「支撑了核心业务上线」这种克制表达，**不要编数字**。
5. 个人简介 3–4 行，写年限、方向、核心能力、代表成果、和岗位的匹配点。不要「吃苦耐劳」「责任心强」「性格开朗」。
6. 用户给了 JD：先提取关键词（技能、年限、行业），把匹配的经历提到最前，自然融入关键词，不要硬塞。

## 三、真实性和长度

- 不编公司、职位、学历、项目、证书、奖项、论文、专利、数据。
- 不把「参与」写成「主导」，除非用户材料支持。
- 不把团队成果全算成个人。
- 长度：应届/3 年以内 1 页；3–10 年 1–2 页；高管/研究者可以 2 页以上，但信息密度要够。
- 单页底部留白不超过 15%（约 2500 twips）。内容不够就补项目细节、技能关键词、成果数据，不要硬拉行距。

## 四、版式

字体（视觉档）：

| 元素 | 字体 | 字号 |
|---|---|---|
| 姓名 | `SimHei` | 24–32pt，加粗 |
| 模块标题 | `SimHei` | 11pt，加粗，可中英双行（「工作经历 WORK EXPERIENCE」） |
| 公司/学校 | `Microsoft YaHei` | 11pt，加粗 |
| 职位 | `Microsoft YaHei` | 10pt，主色 |
| 时间 | `Microsoft YaHei` | 8.5pt，灰色 |
| 描述 | `Microsoft YaHei` | 9.5pt，正文色 |

- 行距 1.15 倍（`line: 276`），比正文紧。
- 正文颜色暖黑 `37352F`，不要纯黑压得过重。
- 项目符号统一：`▸` 或 `•`，不要混用。
- 不要封面、不要目录、不要页眉页脚（多页时第二页可以加一行「姓名 | 求职方向」）。
- 联系方式用纯文字，不要放进页眉、文本框、图片里（很多筛选系统读不到）。

## 五、单栏版式骨架（最稳，推荐）

```js
const P = { title: "2C2C2C", sec: "6B6B6B", accent: "B89870", body: "37352F", line: "D9D9D9" };
const NB = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const noBorders = { top: NB, bottom: NB, left: NB, right: NB };

const name = new Paragraph({ spacing: { after: 60 },
  children: [new TextRun({ text: "张三", bold: true, size: 48, color: P.title,
    font: { ascii: "Calibri", eastAsia: "SimHei" } })] });

const contact = new Paragraph({ spacing: { after: 160 },
  children: [new TextRun({ text: "138-0000-0000 ｜ 上海 ｜ zhangsan@example.com ｜ 求职：产品经理",
    size: 19, color: P.sec, font: { ascii: "Calibri", eastAsia: "Microsoft YaHei" } })] });

function section(title) {
  return new Paragraph({
    spacing: { before: 200, after: 80 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: P.accent, space: 4 } },
    children: [new TextRun({ text: title, bold: true, size: 22, color: P.title,
      font: { ascii: "Calibri", eastAsia: "SimHei" } })],
  });
}

function job(company, role, period, bullets) {
  const out = [new Paragraph({ spacing: { before: 100, after: 20 }, children: [
    new TextRun({ text: company, bold: true, size: 22, color: P.title,
      font: { eastAsia: "Microsoft YaHei" } }),
    new TextRun({ text: `　${period}`, size: 17, color: P.sec,
      font: { eastAsia: "Microsoft YaHei" } }),
  ] })];
  out.push(new Paragraph({ spacing: { after: 60 }, children: [
    new TextRun({ text: role, size: 20, color: P.accent, font: { eastAsia: "Microsoft YaHei" } }),
  ] }));
  for (const b of bullets) {
    out.push(new Paragraph({ spacing: { after: 20, line: 276 }, indent: { left: 240, hanging: 140 },
      children: [new TextRun({ text: `▸ ${b}`, size: 19, color: P.body,
        font: { eastAsia: "Microsoft YaHei" } })] }));
  }
  return out;
}
```

左侧色块 + 右侧正文的版式也能做（用两列无框表格，左列宽 30%），但手机上排版更容易翻车。**优先单栏**，内容真的多再考虑侧栏。

## 六、多页

- 第一页和后续页用不同的节（`SectionType.NEXT_PAGE`），后续页上边距至少 800 twips。
- 第二页顶部加一行 `姓名 | 求职方向`，不要让人忘了这是谁的简历。
- 不要出现只有两三行的「孤页」——把内容压缩回一页，或者把后面的内容补足。

## 七、交付前自检

- [ ] 一页装得下（或按年限合理分页），底部没有大片空白
- [ ] 围绕一个求职方向，不是什么都写
- [ ] 每条经历有动作、有结果
- [ ] 没有「吃苦耐劳」「责任心强」这类空话
- [ ] 没有编造的数字、学历、证书
- [ ] 模块名是招聘方熟悉的
- [ ] 联系方式是纯文字
- [ ] 时间倒序，最近的在前
- [ ] 没有封面、目录
- [ ] 项目符号统一，字号一致
