# 场景：数据分析 → Excel

用户给数据（CSV / Excel / JSON），要统计、对比、找趋势、做透视，最后要一个 Excel 文件。用 pandas 分析，openpyxl 输出。样式函数和颜色常量从 `xlsx-design.md` 粘过来。

## 一、先问清楚

1. 要回答什么问题？（不是「分析一下」，而是「哪个渠道的转化最高」）
2. 给谁看？老板要结论，业务要明细。
3. 输出要几张表：结论、明细、图表、原始数据。
4. 数据从哪来，口径是什么，时间范围是什么。

问不清就先按「结论 + 明细 + 来源」三张表做。

## 二、五步

```
读 → 查质量 → 算 → 写 → 核
```

### 1. 读

`python_run` 带 `cwd="<工作区绝对路径>"`，下面的相对路径才落在工作区里（不带的话当前目录是 App 的主目录）。

```python
import pandas as pd

df = pd.read_excel("明细.xlsx")
# 多表：pd.read_excel("明细.xlsx", sheet_name=None) → dict
# CSV：pd.read_csv("明细.csv", encoding="utf-8")，中文老文件试 gbk
print(df.shape, list(df.columns))
print(df.head())
```

### 2. 查质量

- 缺失：`df.isnull().sum()`，看是随机缺还是整列缺。
- 重复：`df.duplicated().sum()`。
- 类型：数字列是不是被读成字符串；日期是不是文本。
- 异常：`df.describe()` 看最大最小；IQR 或 z-score 找离群值。

### 3. 算

```python
# 分组
summary = df.groupby("渠道").agg(
    订单数=("订单号", "count"),
    销售额=("金额", "sum"),
    客单价=("金额", "mean"),
).round(2).sort_values("销售额", ascending=False)

# 透视
pivot = df.pivot_table(values="金额", index="渠道", columns="月份",
                       aggfunc="sum", margins=True)

# 趋势
df["日期"] = pd.to_datetime(df["日期"], errors="coerce")
monthly = df.resample("M", on="日期").agg({"金额": "sum"})   # 先 agg 出 DataFrame，再给它加列
monthly["环比"] = monthly["金额"].pct_change()

# 对比
merged = this_month.merge(last_month, on="渠道", suffixes=("_新", "_旧"))
merged["变化"] = merged["销售额_新"] - merged["销售额_旧"]
merged["变化率"] = (merged["变化"] / merged["销售额_旧"]).round(3)
```

**结论要能落地**：每条发现后面加一句「所以怎么办」。排序按业务影响，不按统计显著性。

### 4. 写

工作表布局：

| 表 | 内容 |
|---|---|
| `结论` | 3–5 条发现 + 关键数字，一页看完 |
| `明细` | 完整统计表，带表头、合计、单位 |
| `图表`（可选） | 1–3 张原生图表 |
| `来源` | 数据说明、来源、口径、日期（用了外部数据时） |

KPI 卡片：一行 4–6 个，每个占 2–3 列，上面小标签、下面大数字。

```python
kpis = [("销售额", total, FORMAT_CNY), ("订单数", orders, FORMAT_INT),
        ("客单价", aov, FORMAT_CNY), ("环比", growth, FORMAT_PCT)]
col = 2
for label, value, fmt in kpis:
    ws.cell(row=3, column=col, value=label).font = Font(name=FONT, size=9, color=NEUTRAL_600)
    c = ws.cell(row=4, column=col, value=value)
    c.font = Font(name=FONT, size=22, bold=True, color=PRIMARY)
    c.number_format = fmt
    col += 3
```

### 5. 核

- 分组后的总和 = 原表总和（允许 0.01 误差）。
- 行数：去重前后差多少，为什么。
- 抽查 2–3 行，把源数据和结果并排打印。
- 百分比的分母写清楚。

## 三、透视表

没有能一键生成透视表的命令。要透视表，两条路：

1. **静态汇总**（推荐）：`pivot_table` 算好，写成普通单元格。用户看到的是结果，不是可交互的透视表。
2. 用户明确要「能在 Excel 里拖的透视表」：做不到自动生成（openpyxl 不支持创建透视表）。如实说明，给静态汇总，或者让用户在 Excel 里自己插。

## 四、图表

- 用 openpyxl 原生图表，代码见 `xlsx-design.md` 第九节。
- 趋势用折线，类别对比用柱状，占比用饼图（≤5 类），分布用柱状。
- 单序列用主色；多序列不超过 5 种颜色。
- 图表引用公式单元格时，打开 Excel 后才算数；这台手机的查看页和截图里不画图表，别用截图判断图表对不对。

## 五、数据来源

用了外部数据（网页、别人给的表、数据库导出），加一张 `来源` 表：数据说明 | 来源 | 链接 | 获取日期。用户自己给的数据可以不加。

## 六、写结论的规矩

1. **结论先行**：`结论` 表第一行就是最重要的一句话。
2. **数字具体**：「华东贡献 42% 的销售额」，不要「华东表现突出」。
3. **不编数据**：没有的维度就说没有，不要造。
4. **区分事实和推测**：「数据显示 X」和「可能因为 Y」分开写。
5. **口径写清楚**：含税/不含税、去重规则、时间范围。

## 七、交付前自检

- [ ] 结论表能一页看完，3–5 条
- [ ] 每个结论有数字支撑
- [ ] 明细表有表头、单位、合计
- [ ] 合计是算好的值
- [ ] 数字格式对（金额、百分比、日期）
- [ ] 图表有轴标题、单位、来源
- [ ] 行数、合计、抽查都过了
- [ ] 用了外部数据就有来源表
- [ ] 没有编造的数据和结论
