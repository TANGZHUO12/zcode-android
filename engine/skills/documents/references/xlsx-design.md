# Excel 的样式规范（openpyxl）

Excel 用 `python_run` 跑 Python（openpyxl 3.1.5、pandas 2.1.3、numpy 1.26.2 都有）。这一份管样式和版式；公式、数据处理的规矩在 `xlsx-data.md`。

## 一、先记住三条

1. **无框优先**：只在表头下面和合计上面画一条线，其余靠留白和斑马纹分区。
2. **三色纪律**：整张表最多三个颜色角色——主色、辅助色、强调色（红/绿/橙只表示状态），其他都是黑白灰。
3. **字重和字号建立层级**，不要靠加框、加底色堆出来。

## 二、颜色

```python
# === 主色（深蓝）===
PRIMARY = "1B2A4A"          # 表头底色、标题文字
PRIMARY_LIGHT = "D6E4F0"    # 主色的浅版 → 合计行底色
SECONDARY = PRIMARY_LIGHT

# === 强调色（只表示状态）===
ACCENT_POSITIVE = "1B7D46"  # 增长、完成、达标
ACCENT_NEGATIVE = "C0392B"  # 下降、逾期、超支
ACCENT_WARNING = "D4820A"   # 接近上限、需要关注

# === 中性（暖灰）===
NEUTRAL_900 = "37352F"      # 正文
NEUTRAL_600 = "8C8A84"      # 注释、来源
NEUTRAL_200 = "E9E9E8"      # 分隔线
NEUTRAL_100 = "F7F7F5"      # 斑马纹
NEUTRAL_0 = "FFFFFF"
```

按用户说的气质选主色（关键词 → 主色）：

| 风格 | 关键词 | PRIMARY |
|---|---|---|
| 商务默认 | 正式、汇报、默认 | `1B2A4A` 深蓝 |
| 温暖 | 温暖、活力、热情 | `B85C1E` 暖橙 |
| 极简 | 极简、简约、黑白 | `2C2C2C` 炭黑 |
| 文艺 | 文艺、莫兰迪、设计感 | `6C5B7B` 紫灰 |
| 无印 | 无印、素净、呼吸感 | `2C2C2C` 暖黑 |
| 大地 | 沙岩、大地色、护肤 | `3D3229` 土褐 |
| 刊物 | 奶油、杂志、拿铁 | `5C524C` 可可 |
| 时装 | 黑白、冷冽、时装 | `000000` 纯黑 |
| 墨绿 | 墨绿、森林、贵气 | `2D4A3E` 深绿 |
| 米金 | 米金、奶茶、高级 | `1C1917` 墨 |
| 金融终端 | 终端、深蓝、工业 | `0D1B2A` 深空蓝 |
| 传统蓝 | 经典蓝、传统 | `1B2A4A` 蓝黑 |

没有明确关键词就用「商务默认」。**不要在同一张表里出现两种主色。**

财务场景额外用文字颜色区分数据来源（投行习惯）：手工输入 `0000FF` 蓝、公式结果 `000000` 黑、跨表引用 `008000` 绿、外部文件 `FF0000` 红。

## 三、字体

openpyxl 的 `Font(name=...)` 只能写一个字体名，不会像浏览器那样逐级回退。**写白名单里的中文名**，由 Excel/WPS 自己解析：

| 场景 | 字体名 |
|---|---|
| 正式报表（默认） | `微软雅黑` |
| 更传统的报表 | `宋体` |
| 追求现代感 | `等线` |

英文和数字跟着中文字体走就行（中文字体都带拉丁字形）。不要把 `苹方` 写进去（不在 lint 白名单里）；`Noto Sans SC`、`Source Han Sans` 虽然在白名单里，用户的手机/电脑上不一定有，能不用就不用。最稳的是 `微软雅黑`、`宋体`、`等线`。

层级：

| 用途 | 字号 | 粗细 | 颜色 |
|---|---|---|---|
| 表标题（B2） | 16pt | bold | PRIMARY |
| 列标题 | 11pt | bold | 白色 |
| 分节 / 合计 | 11–12pt | bold | PRIMARY |
| 正文 | 11pt | normal | NEUTRAL_900 |
| 注释 / 来源 | 9pt | normal | NEUTRAL_600 |
| KPI 大数字 | 22pt | bold | PRIMARY |

## 四、版式：从 B2 开始

```
     A        B        C        D        E
1  留白
2  留白     标题（合并到最后一列）
3  留白（可选：副标题/日期）
4  留白     列标题   列标题   列标题
5  留白     数据     数据     数据
...
末行        合计
末+2        注释 / 来源
```

- A 列宽度固定 3（左边距），第 1 行高度 15（上边距）。
- 标题在 B2，横向合并到最后一列，左对齐（**不要居中**），无底色。
- 第 3 行高度 8，做标题和表头之间的呼吸。
- 表头在第 4 行，高 28。
- 数据行高 22 起，换行的行自动加高。
- 列宽参考：序号 8、中文名 16、英文名 22、说明 32、金额 14、百分比 12、日期 14、状态 12；最小 8。`auto_fit_columns` 默认上限 28，要更宽就传 `max_width=32` 这类值。

## 五、可以直接粘的样式函数

```python
import math
import unicodedata
from datetime import date, datetime
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

FONT = "微软雅黑"
PRIMARY = "1B2A4A"; PRIMARY_LIGHT = "D6E4F0"; SECONDARY = PRIMARY_LIGHT
ACCENT_POSITIVE = "1B7D46"; ACCENT_NEGATIVE = "C0392B"; ACCENT_WARNING = "D4820A"
NEUTRAL_900 = "37352F"; NEUTRAL_600 = "8C8A84"; NEUTRAL_200 = "E9E9E8"
NEUTRAL_100 = "F7F7F5"; NEUTRAL_0 = "FFFFFF"

def setup_sheet(ws, title, last_col):
    ws.sheet_view.showGridLines = False
    ws.column_dimensions["A"].width = 3
    ws.row_dimensions[1].height = 15
    ws.merge_cells(start_row=2, start_column=2, end_row=2, end_column=last_col)
    c = ws.cell(row=2, column=2, value=title)
    c.font = Font(name=FONT, size=16, bold=True, color=PRIMARY)
    c.alignment = Alignment(horizontal="left", vertical="center")
    ws.row_dimensions[2].height = 32
    ws.row_dimensions[3].height = 8
    ws.row_dimensions[4].height = 28

def style_header_row(ws, row, c1, c2):
    fill = PatternFill("solid", fgColor=PRIMARY)
    bottom = Border(bottom=Side(style="thin", color=NEUTRAL_200))
    for col in range(c1, c2 + 1):
        c = ws.cell(row=row, column=col)
        c.fill = fill
        c.font = Font(name=FONT, size=11, bold=True, color="FFFFFF")
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = bottom

def style_data_row(ws, row, c1, c2, row_index=0):
    """row_index 从 0 开始，用来算斑马纹。"""
    fill = PatternFill("solid", fgColor=NEUTRAL_0 if row_index % 2 == 0 else NEUTRAL_100)
    for col in range(c1, c2 + 1):
        c = ws.cell(row=row, column=col)
        c.fill = fill
        c.font = Font(name=FONT, size=11, color=NEUTRAL_900)
        is_num = (isinstance(c.value, (int, float)) and not isinstance(c.value, bool)) \
                 or (isinstance(c.value, str) and c.value.startswith("="))
        is_date = isinstance(c.value, (date, datetime))
        c.alignment = Alignment(horizontal="center" if is_date else "right" if is_num else "left",
                                vertical="center", wrap_text=True)
        # 不画边框

def style_total_row(ws, row, c1, c2):
    fill = PatternFill("solid", fgColor=SECONDARY)
    top = Border(top=Side(style="medium", color=NEUTRAL_200))
    for col in range(c1, c2 + 1):
        c = ws.cell(row=row, column=col)
        c.fill = fill
        c.font = Font(name=FONT, size=11, bold=True, color=PRIMARY)
        c.border = top
        c.alignment = Alignment(horizontal="right" if col > c1 else "left", vertical="center")

def display_width(value):
    """估算显示宽度：中文/全角算 2，其他算 1。"""
    if value is None:
        return 0
    s = str(value)
    return sum(2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1 for ch in s)

def auto_fit_columns(ws, header_row=4, data_start=5, min_width=8, max_width=28):
    for col in range(2, ws.max_column + 1):
        best = 0
        for row in range(data_start, ws.max_row + 1):
            best = max(best, display_width(ws.cell(row=row, column=col).value))
        width = max(min_width, min(max_width, best * 1.1 + 4))
        ws.column_dimensions[get_column_letter(col)].width = width
        # 表头比列宽还长就换行，不要撑宽列
        head = ws.cell(row=header_row, column=col)
        if display_width(head.value) > width:
            head.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

def auto_fit_row_heights(ws, header_row=4, data_start=5):
    for row in range(data_start, ws.max_row + 1):
        lines = 1
        for col in range(2, ws.max_column + 1):
            c = ws.cell(row=row, column=col)
            width = ws.column_dimensions[get_column_letter(col)].width or 10
            if c.value is not None:
                lines = max(lines, math.ceil(display_width(c.value) / max(width - 1, 4)))
        ws.row_dimensions[row].height = max(22, 22 + 16 * (lines - 1))
```

用法（`python_run` 带 `cwd` 指到工作区，下面的相对路径才落在工作区里）：

```python
from openpyxl import Workbook

wb = Workbook()
ws = wb.active
ws.title = "数据"
headers = ["产品", "一季度", "二季度", "合计"]
last_col = len(headers) + 1

setup_sheet(ws, "2026 年一季度销售汇总", last_col)
for i, h in enumerate(headers, start=2):
    ws.cell(row=4, column=i, value=h)
style_header_row(ws, 4, 2, last_col)

rows = [("A 产品", 1200, 1350), ("B 产品", 980, 1100)]
for idx, row in enumerate(rows):
    r = 5 + idx
    for i, v in enumerate(row, start=2):
        ws.cell(row=r, column=i, value=v)
    # 合计用 Python 算好写数字（默认不写公式，见 xlsx-data.md 的「先算后写」）
    ws.cell(row=r, column=last_col, value=row[1] + row[2])
    style_data_row(ws, r, 2, last_col, idx)

total = 5 + len(rows)
ws.cell(row=total, column=2, value="合计")
# 合计写算好的值（默认不写公式，见 xlsx-data.md）
ws.cell(row=total, column=3, value=2180)
ws.cell(row=total, column=4, value=2450)
ws.cell(row=total, column=5, value=4630)
style_total_row(ws, total, 2, last_col)

auto_fit_columns(ws, 4, 5)
auto_fit_row_heights(ws, 4, 5)
wb.save("销售汇总.xlsx")
```

## 六、边框和底色

| 位置 | 线 | 颜色 |
|---|---|---|
| 表头下边 | thin | `NEUTRAL_200` |
| 合计上边 | medium | `NEUTRAL_200` |
| 其他位置 | 不画 | — |

禁止：满格细框、彩色边框、双线、用粗框做装饰。

斑马纹：偶数行白 `FFFFFF`，奇数行 `F7F7F5`。数据区外**一格都不要动**（不设底色、不设边框、不设字体）。

## 七、条件格式

只在有比较含义时用（分数、KPI、增减、超支），5 行以内的简单表不要用。

```python
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule, DataBarRule
from openpyxl.styles import PatternFill, Font

# 负数红、正数绿
ws.conditional_formatting.add("F5:F100", CellIsRule(
    operator="lessThan", formula=["0"],
    fill=PatternFill("solid", bgColor="FDEDEC"),
    font=Font(color=ACCENT_NEGATIVE)))
ws.conditional_formatting.add("F5:F100", CellIsRule(
    operator="greaterThan", formula=["0"],
    fill=PatternFill("solid", bgColor="E8F5E9"),
    font=Font(color=ACCENT_POSITIVE)))

# 色阶（低→中→高）
ws.conditional_formatting.add("D5:D100", ColorScaleRule(
    start_type="min", start_color="F8696B",
    mid_type="percentile", mid_value=50, mid_color="FFEB84",
    end_type="max", end_color="63BE7B"))

# 数据条（用主色）
ws.conditional_formatting.add("E5:E100", DataBarRule(
    start_type="min", end_type="max", color=PRIMARY, showValue=True))
```

图标集也能做（`IconSetRule`），但不同 Excel / WPS 版本的图标样式不完全一致；求稳就用色块。

## 八、数字格式

```python
FORMAT_INT = "#,##0"
FORMAT_DEC1 = "#,##0.0"
FORMAT_DEC2 = "#,##0.00"
FORMAT_PCT = "0.0%"
FORMAT_CNY = "¥#,##0.00"
FORMAT_DATE = "YYYY-MM-DD"

# 预算类：零显示短横、负数带括号
FORMAT_CNY_BUDGET = '¥#,##0.00;(¥#,##0.00);"-"'
FORMAT_VAR = '#,##0.00;(#,##0.00);"-"'
FORMAT_VAR_PCT = '0.0%;(0.0%);"-"'
```

金额列用 `¥`；百分比列存小数（0.123）再设格式，不要存字符串 "12.3%"。

## 九、图表

用 openpyxl 原生图表，可编辑、能跟着数据变：

```python
from openpyxl.chart import BarChart, LineChart, PieChart, Reference

chart = BarChart()
chart.type = "col"
chart.title = "季度营收"
chart.y_axis.title = "万元"
chart.x_axis.title = "季度"
data = Reference(ws, min_col=3, max_col=4, min_row=4, max_row=7)  # 含表头
cats = Reference(ws, min_col=2, min_row=5, max_row=7)
chart.add_data(data, titles_from_data=True)
chart.set_categories(cats)
chart.height = 8
chart.width = 16
ws.add_chart(chart, "B12")
```

- 多张图纵向排：每张约 15 行高 + 2 行间隔，锚点自己算，别叠在一起。
- 单序列用主色；多序列依次用 `PRIMARY / ACCENT_POSITIVE / ACCENT_WARNING / ACCENT_NEGATIVE / NEUTRAL_600`，不超过 5 种。
- 图表引用公式单元格时，Excel / WPS 打开会自己算（要让看表软件不用重算就有图，先调 `xlsx_calc_write` 把结果补进文件，或者让图表引用写算好的值的格子）；这台手机的查看页和截图里不画图表，只画单元格，图表对不对要到 Excel / WPS 里看。
- 图表优先用 openpyxl 的原生图表（Excel 里还能改）；要 PNG 也可以用 matplotlib（`py-data`）。

## 十、自检

- [ ] 颜色 ≤ 3 个角色（不含黑白灰）
- [ ] 数据区外没有任何格式
- [ ] 没有满格边框
- [ ] 斑马纹已加
- [ ] 标题左对齐、无底色
- [ ] 数字右对齐、文字左对齐、日期居中
- [ ] 网格线已关（`showGridLines = False`）
- [ ] 从 B2 开始，A 列留白
- [ ] `auto_fit_columns` 和 `auto_fit_row_heights` 都调了（防文字被裁）
- [ ] 数据单元格 `wrap_text=True`
- [ ] 合计行的值是算好的数字，不是公式（见 `xlsx-data.md`）
