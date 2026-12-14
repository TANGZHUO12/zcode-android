# 场景：新建表格

用户要「做一张表 / 排班表 / 清单 / 台账 / 汇总表 / 模板」时看这一份。样式规范在 `xlsx-design.md`。

## 一、先规划再写代码

动手前先想清楚：

1. **要几张工作表**，各叫什么名字（中文名可以，别超过 31 个字）。
2. **每张表的列**：列名、类型（文本/数字/日期/百分比）、单位。
3. **哪些是输入、哪些是汇总**，汇总从哪张表来。
4. **要不要合计行、备注行、来源行**。
5. **用户会不会自己往下填**：要留空行、要加数据验证、要冻结表头。

规划写在脚本开头的注释里，别一边想一边写。

## 二、表的结构

```
行 1：留白
行 2：标题（B2，合并到最后一列）
行 3：留白（可选：口径、日期）
行 4：列标题
行 5+：数据
最后一行：合计（如有）
空一行：注释 / 来源
```

列宽、行高、配色、边框全部按 `xlsx-design.md` 的函数来，不要临时调。

## 三、常见表型

### 数据表

列：序号 | 名称 | 类别 | 数量 | 单价 | 金额 | 备注。
金额 = 数量 × 单价，用 Python 算好写值；合计也写值。

### 排班 / 日历

- 第一行合并单元格写星期，第二行写日期。
- 周末整列浅灰底（`F7F7F5`）。
- 冻结窗格：`ws.freeze_panes = "C5"`（冻结表头和左侧姓名列）。

### 清单 / 台账

- 状态列加下拉：`DataValidation(type="list", formula1='"未开始,进行中,已完成"')`。
- 状态用条件格式上色：完成绿、进行中橙、逾期红。
- 进度列可以用数据条。

### 多表工作簿

| 模式 | 工作表 |
|---|---|
| 明细 + 汇总 | `明细`（原始数据）、`汇总`（分组统计） |
| 按月 | `1月`、`2月`……`年度汇总` |
| 输入 + 计算 + 看板 | `假设`、`计算`、`看板` |

跨表引用：`=明细!C5`；表名带空格要写 `='销售 数据'!C5`。

## 四、冻结和打印

```python
ws.freeze_panes = "C5"                 # 冻结前 4 行和 A、B 两列
ws.page_setup.orientation = "landscape"
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 0
ws.print_area = "B2:H50"
ws.print_title_rows = "4:4"            # 每页重复表头
```

## 五、代码骨架

`python_run` 带 `cwd="<工作区绝对路径>"`，下面的相对路径才落在工作区里（不带的话当前目录是 App 的主目录）。

```python
from openpyxl import Workbook
from openpyxl.worksheet.datavalidation import DataValidation
# 把 xlsx-design.md 里的 setup_sheet / style_header_row / style_data_row /
# style_total_row / auto_fit_columns / auto_fit_row_heights 和 FORMAT_CNY 等常量一起粘进来

wb = Workbook()
ws = wb.active
ws.title = "台账"

headers = ["序号", "名称", "类别", "数量", "单价", "金额", "状态"]
last_col = len(headers) + 1

setup_sheet(ws, "2026 年采购台账", last_col)
for i, h in enumerate(headers, start=2):
    ws.cell(row=4, column=i, value=h)
style_header_row(ws, 4, 2, last_col)

rows = [
    (1, "A4 纸", "办公用品", 20, 25.0, "已完成"),
    (2, "硒鼓", "耗材", 5, 320.0, "进行中"),
]
for idx, (no, name, cat, qty, price, status) in enumerate(rows):
    r = 5 + idx
    ws.cell(row=r, column=2, value=no)
    ws.cell(row=r, column=3, value=name)
    ws.cell(row=r, column=4, value=cat)
    ws.cell(row=r, column=5, value=qty)
    ws.cell(row=r, column=6, value=price).number_format = FORMAT_CNY
    ws.cell(row=r, column=7, value=round(qty * price, 2)).number_format = FORMAT_CNY
    ws.cell(row=r, column=8, value=status)
    style_data_row(ws, r, 2, last_col, idx)

total = 5 + len(rows)
ws.cell(row=total, column=3, value="合计")
ws.cell(row=total, column=7, value=sum(q * p for _, _, _, q, p, _ in rows)).number_format = FORMAT_CNY
style_total_row(ws, total, 2, last_col)

dv = DataValidation(type="list", formula1='"未开始,进行中,已完成"', allow_blank=True)
ws.add_data_validation(dv)
dv.add(f"H5:H200")

auto_fit_columns(ws, 4, 5)
auto_fit_row_heights(ws, 4, 5)
ws.freeze_panes = "C5"
wb.save("采购台账.xlsx")
```

## 六、交付前自检

- [ ] 表名、列名是用户能看懂的
- [ ] 每张表都有标题、表头、单位
- [ ] 合计是算好的值，不是公式
- [ ] 金额、百分比、日期设了数字格式
- [ ] 数据区外没有格式
- [ ] 没有满格边框
- [ ] 冻结表头（数据超过 10 行时就冻结；`xlsx_lint` 也按 10 行提醒）
- [ ] 打印区域和重复表头设了（用户可能打印）
- [ ] 占位或留空的单元格有说明
