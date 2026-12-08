# 场景：合同 / 协议

用户说「写合同 / 协议 / 保密协议 / 框架协议 / 服务条款」时看这一份。内容要完整、条款要闭合、语言要精确。

## 一、类型和结构

| 类型 | 章节顺序 |
|---|---|
| 双方商务合同 | 标题 → 合同编号 → 双方信息 → 鉴于条款 → 定义 → 标的与范围 → 价款与支付 → 双方权利义务 → 交付与验收 → 发票税务 → 知识产权与保密 → 陈述与保证 → 违约责任 → 不可抗力 → 解除与终止 → 通知与送达 → 争议解决 → 其他 → 签署页 |
| 权利转让协议 | 标题 → 双方 → 鉴于 → 定义 → 转让标的 → 对价与支付 → 交割与登记 → 陈述保证 → 税费 → 违约 → 争议 → 其他 → 签署 |
| 保密协议（NDA） | 标题 → 双方 → 鉴于 → 保密信息定义 → 保密义务 → 使用限制 → 返还/删除/销毁 → 例外 → 保密期限 → 违约 → 争议 → 其他 → 签署 |
| 框架/合作协议 | 标题 → 双方 → 鉴于 → 目的与原则 → 合作范围 → 分工与责任 → 推进机制 → 商务安排 → 保密与知识产权 → 期限变更终止 → 违约 → 争议 → 其他 → 签署 |
| 单方条款/平台规则 | 标题 → 定义与范围 → 服务/规则内容 → 用户与平台权利义务 → 责任限制与免责 → 费用 → 知识产权 → 终止暂停变更 → 通知 → 争议 → 其他 |

用户给了模板、历史合同、公司标准，**先按用户的**。

## 二、法律写作

1. **主体明确**：每一句都要能看出「谁做什么」。不要「双方应积极配合」这种没有主语的句子。
2. **精确**：时间写「交付后 10 个工作日内」，不写「尽快」；金额写大小写；比例写清楚基数。
3. **闭合**：每个义务都要有对应的违约后果；每个付款节点都要有条件和发票要求；交付要有验收标准和异议期；解除要有条件和善后。
4. **不编法条**：不要写具体法条编号，除非用户给了；不要下「本合同绝对有效」这种结论。
5. **风险提示**：明显一边倒、责任无限、管辖不明的条款，在交付时提醒用户找律师看。

## 三、条款编号

```
第一条 标的与范围
  1.1 ……
  1.2 ……
    （1）……
    （2）……
      ① ……
第二条 价款与支付
  2.1 ……
```

1. 不许跳级，不许断号。
2. 不许用 `-`、`*`、自动编号混进来。
3. 全文只用这一套编号，中途不换。

## 四、双方信息：必须用无框表格对齐

不要用缩进排「甲方：」「地址：」，两边会错位。

```js
const NB = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const noBorders = { top: NB, bottom: NB, left: NB, right: NB };

function partyBlock(label, name, fields) {
  const head = new Paragraph({ spacing: { before: 200, after: 120 },
    children: [new TextRun({ text: `${label}：${safeText(name, "【单位全称】")}`, size: 24,
      font: { ascii: "Times New Roman", eastAsia: "SimSun" } })] });
  const table = new Table({
    width: { size: 90, type: WidthType.PERCENTAGE },
    borders: { ...noBorders, insideHorizontal: NB, insideVertical: NB },
    rows: fields.map(([k, v]) => new TableRow({ children: [
      new TableCell({ width: { size: 35, type: WidthType.PERCENTAGE }, borders: noBorders,
        margins: { top: 40, bottom: 40, left: 420, right: 60 },
        children: [new Paragraph({ children: [new TextRun({ text: `${k}：`, size: 24,
          font: { eastAsia: "SimSun" } })] })] }),
      new TableCell({ borders: noBorders, margins: { top: 40, bottom: 40, left: 60, right: 120 },
        children: [new Paragraph({ children: [new TextRun({
          text: safeText(v, `【请填写：${k}】`), size: 24, font: { eastAsia: "SimSun" } })] })] }),
    ]})),
  });
  return [head, table];
}
```

甲乙双方的表格列宽要一致，标签才对得齐。

## 五、签署页

用两列无框表格，左右对称：

```js
const fields = ["单位（盖章）", "法定代表人或授权代表（签字）", "联系人", "联系电话", "签署地点", "签署日期"];
new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  borders: { ...noBorders, insideHorizontal: NB, insideVertical: NB },
  rows: fields.map((label, i) => new TableRow({ children: [
    new TableCell({ width: { size: 50, type: WidthType.PERCENTAGE }, borders: noBorders,
      margins: { top: 80, bottom: 80, left: 120, right: 60 },
      children: [new Paragraph({ children: [new TextRun({
        text: i === 0 ? `甲方：${safeText(partyA?.name, "【甲方】")}` : `${label}：${safeText(partyA?.[i], "【待填】")}`,
        size: 24 })] })] }),
    new TableCell({ width: { size: 50, type: WidthType.PERCENTAGE }, borders: noBorders,
      margins: { top: 80, bottom: 80, left: 60, right: 120 },
      children: [new Paragraph({ children: [new TextRun({
        text: i === 0 ? `乙方：${safeText(partyB?.name, "【乙方】")}` : `${label}：${safeText(partyB?.[i], "【待填】")}`,
        size: 24 })] })] }),
  ]})),
})
```

日期统一用 `【____年__月__日】`。

## 六、金额

同时写大写和小写：

`合同总价：人民币壹佰贰拾叁万肆仟伍佰陆拾柒元整（¥1,234,567.00）`

含税/不含税、税率、发票类型要写清；付款节点写「合同签订后 5 个工作日内支付 30%」。

## 七、排版

- 标题：黑体二号（`SimHei` / `size: 44`），居中加粗。
- 合同编号：宋体五号（`size: 21`），右对齐。
- 条款标题：黑体小四（`size: 24`），加粗。
- 正文：宋体小四（`size: 24`），两端对齐，首行缩进 480，行距 1.5 倍（`line: 360`）。
- 全文纯黑，不要彩色标题、不要装饰。
- **不做封面**，第一页就是标题页。
- 条款超过 20 条才考虑目录，一般不加。
- 页脚居中页码。

## 八、交付前自检

- [ ] 双方信息齐全（全称、地址、法定代表人、联系人）
- [ ] 签署页对称，字段齐全
- [ ] 金额有大写和小写
- [ ] 条款编号连续、不跳级、不混用
- [ ] 交易闭环：标的 → 价款 → 履行 → 验收 → 违约 → 争议
- [ ] 违约责任对应主要义务
- [ ] 争议解决方式写明（或明确占位）
- [ ] 所有未定事项用 `【】`
- [ ] 没有编造法条、资质、授权
- [ ] 没有封面、没有花哨装饰
