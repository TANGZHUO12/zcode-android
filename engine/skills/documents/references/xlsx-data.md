# Excel 的数据、公式和读写

样式看 `xlsx-design.md`。这一份管「数据对不对、公式怎么写、文件怎么读写」。全部代码用 `python_run` 跑。

## 一、最重要的一条：能写值就写值

这台手机上**没有人会重算公式**：openpyxl 只把公式文本写进文件，不算结果；`xlsx_lint` 也不重算。

所以：

1. **合计、小计、占比、同比、环比这些能算的，用 Python 算好，写数字进去。**
2. 用户明确要「活的模型 / 改一个数全表跟着变」时，才写公式。写完在交付话里说明：「公式会在你用 Excel/WPS 打开时计算」。
3. 不要用公式去验证公式。`load_workbook(data_only=True)` 读新写的公式会得到 `None`——不是文件坏了，是还没算过。
4. 打开过 `data_only=True` 的工作簿**不要再保存**，否则公式会被缓存值永久替换掉。

落实到写法上就一句：**先算后写**。用户给了公式和输入，就按公式用 Python 把每一格算出来，写数值进去，让它打开就有数；在旁边的备注列或交付说明里注明这一格怎么算的（比如「B2 × C2，改数后让 AI 重算」；写进单元格的说明**不要以等号开头**，否则它自己就成了一条公式）。只有用户新给公式、明确要「活表」时才写公式；写公式的格子，交付时说明「打开后由 Excel / WPS 计算」。两种不要混着用而不说明。

```python
# 推荐：Python 算好，写值
rows = [("A 产品", 1200, 1350), ("B 产品", 980, 1100)]
total_q1 = sum(r[1] for r in rows)
total_q2 = sum(r[2] for r in rows)
ws.cell(row=7, column=3, value=total_q1)   # 写数字
ws.cell(row=7, column=4, value=total_q2)

# 也可以顺手把公式写在旁边的备注列，方便用户以后改成活表
```

## 二、确实要写公式时

```python
# 只有用户明确要「活表」时才写公式；合计这类能先算的仍然写数字
ws["E5"] = "=C5*D5"
# 防除零
ws["F5"] = "=IFERROR((C5-B5)/B5,0)"
# 条件状态
ws["G5"] = '=IF(F5>1,"超支",IF(F5>0.9,"预警","正常"))'
# 跨表引用（表名有空格要加单引号）
ws["C5"] = "=数据!B10"
ws["C6"] = "='销售 数据'!B10"
```

规矩：

1. 所有除法都包 `IFERROR(...,0)` 或 `IF(分母=0,...)`。
2. 不用动态数组函数：`FILTER`、`UNIQUE`、`XLOOKUP`、`SORT`、`SEQUENCE`、`LET`、`LAMBDA`、`RANDARRAY` 都不要——老版本 Excel 和 WPS 会报错。
3. 不用隐式数组公式；需要条件求和就用 `SUMPRODUCT`。
4. 文本以 `=` 开头会被当成公式，前面加一个单引号：`ws["A1"] = "'=待确认"`。
5. 引用范围用 `get_column_letter()` 生成列号，不要手算 `chr(64+n)`。
6. 公式里的中文引号用半角双引号；字符串里的引号要转义。

## 三、读写工作簿

```python
from openpyxl import load_workbook, Workbook

# 读（保留公式）
wb = load_workbook("原始.xlsx")
print(wb.sheetnames)
ws = wb["汇总"]
print(ws.max_row, ws.max_column, ws.dimensions)

# 只读大文件（内存友好，不能随机改）
wb = load_workbook("大文件.xlsx", read_only=True)
for row in wb["数据"].iter_rows(values_only=True):
    pass

# 只写大文件（顺序写，不能回头改单元格）
wb = Workbook(write_only=True)
ws = wb.create_sheet("数据")
ws.append(["列1", "列2"])
ws.append([1, 2])

# .xlsm 要保留宏
wb = load_workbook("带宏.xlsm", keep_vba=True)
wb.save("带宏_updated.xlsm")     # 不要存成 .xlsx，会把宏弄丢
```

`read_document` / `xlsx_lint` 不认 `.xlsm`：要回读或自检就复制一份另存 `.xlsx`（副本用，原文件不动；另存会丢宏），或者用 openpyxl 自己读回来核对。

改已有文件的原则：**先看清原文件的格式再动手**。原来的字体、表头位置、列宽、数字格式优先，不要拿默认样式全覆盖。新加的行要复制相邻行的样式：

```python
from copy import copy

def copy_style(src, dst):
    dst.font = copy(src.font)
    dst.fill = copy(src.fill)
    dst.border = copy(src.border)
    dst.alignment = copy(src.alignment)
    dst.number_format = src.number_format
```

合并单元格、数据验证、条件格式、冻结窗格、打印区域这些，读进来再改时都要留意别弄丢。

## 四、pandas：读、洗、算

```python
import pandas as pd

df = pd.read_excel("明细.xlsx")                 # 单表
sheets = pd.read_excel("明细.xlsx", sheet_name=None)   # 全部表 → dict
df = pd.read_csv("明细.csv", encoding="utf-8")

print(df.shape, list(df.columns))
print(df.dtypes)
print(df.isnull().sum())
print(df.duplicated().sum())

# 清洗
df = df.drop_duplicates()
df["金额"] = pd.to_numeric(df["金额"], errors="coerce").fillna(0)
df["日期"] = pd.to_datetime(df["日期"], errors="coerce")
df["名称"] = df["名称"].fillna("未填")

# 分组汇总
summary = df.groupby("类别").agg(
    合计=("金额", "sum"),
    平均=("金额", "mean"),
    笔数=("金额", "count"),
).round(2)

# 透视
pivot = df.pivot_table(values="金额", index="类别", columns="季度",
                       aggfunc="sum", margins=True)

# 时间序列
monthly = df.resample("M", on="日期").agg({"金额": "sum"})
monthly["环比"] = monthly["金额"].pct_change()
```

pandas 的结果写回 Excel：

```python
from openpyxl.utils.dataframe import dataframe_to_rows

for r_idx, row in enumerate(dataframe_to_rows(summary, index=True, header=True), start=4):
    for c_idx, value in enumerate(row, start=2):
        ws.cell(row=r_idx, column=c_idx, value=value)
```

注意：DataFrame 的第 1 行是 Excel 的第 2 行，索引从 0 开始、Excel 从 1 开始，别错位。

## 五、CSV / JSON 转换

```python
# CSV → XLSX：编码先试 utf-8，中文老文件试 gbk / gb18030
df = pd.read_csv("数据.csv", encoding="gbk", sep=",",
                 na_values=["N/A", "-", ""], dtype=str,
                 on_bad_lines="skip")
df["金额"] = pd.to_numeric(df["金额"], errors="coerce")
df["日期"] = pd.to_datetime(df["日期"], errors="coerce")

# JSON → XLSX
df = pd.read_json("数据.json")
# 嵌套结构先展平
# df = pd.json_normalize(data, record_path="items", meta=["orderId"])

# XLSX → CSV：给 Excel 用要带 BOM，否则中文乱码
df.to_csv("导出.csv", index=False, encoding="utf-8-sig")
```

PDF 里的表格**不能自动解析**（没有 PDF 表格解析库）。只能先用 `read_document` 把 PDF 文本读出来，人工判断列结构，再写进表格；扫描件读不出文字，要告诉用户需要 OCR。

## 六、大文件和内存

上限：一次 `python_run` 最多 **300 秒、约 500 MB（512000 KB）**（整个 Python 进程），stdout / stderr 各留 100 KB；超了进程会被结束。
不能起子进程、不能用 `ctypes`；`multiprocessing` 能 import 但起不了进程。

- 超过 10 万行：用 `read_only=True` / `write_only=True`，或者 pandas 分批读 CSV（`chunksize=`）。
- 不要把整个大表 `print` 出来；打印 `shape`、前 5 行、列名就够。
- 分批处理，每批算完就写，别把几百万行都堆在内存里。
- 真的跑不完：告诉用户数据量太大，建议在电脑上处理，或者先抽样。

## 七、算完要核对

`xlsx_lint` 查结构（zip、部件、关系、XML）、错误值、合并单元格重叠、列宽、冻结表头、字体、占位符，还有「有公式」的提醒；它不重算公式，也**不查数对不对**。数字要自己核：

1. **行数**：输出多少行，和输入/预期对不对。
2. **合计**：分组后的总和应该等于原表总和（允许 0.01 的浮点误差）。
3. **抽查**：挑 2–3 行，把源数据和结果并排打印出来对一遍。
4. **空值**：`\xa0`、`\u200b`、全角空格看着像空，`is None` 判不出来，先归一化。

```python
def norm(v):
    if v is None:
        return None
    s = str(v).replace("\xa0", "").replace("\u200b", "").strip()
    return None if s == "" else v

src_total = sum(norm(ws_src.cell(row=r, column=3).value) or 0 for r in range(5, 20))
out_total = sum(norm(ws_out.cell(row=r, column=3).value) or 0 for r in range(5, 9))
assert abs(src_total - out_total) < 0.01, f"合计对不上：{src_total} vs {out_total}"
```

## 八、常见坑

| 坑 | 后果 | 怎么避 |
|---|---|---|
| `data_only=True` 后保存 | 公式全变成死值 | 只在只读核对时用，绝不保存 |
| 列号手算 | 写到错的列（64 不是 BK） | 一律 `get_column_letter()` |
| 行号差 1 | 数据整体错位 | DataFrame 第 0 行 = Excel 第 1 行 |
| NaN 进公式 | 公式字符串坏掉 | 写之前 `pd.notna()` |
| 表名带空格没加引号 | `#REF!` | `='销售 数据'!B10` |
| 除以零 | `#DIV/0!` | `IFERROR` |
| 图表引用的公式没缓存值 | 图是空的 | 打开后由 Excel 算；或用写死的值做图 |
| 汇总表用公式、合计行也用公式 | 打开前全是空 | 合计写 Python 算好的值 |
| 手动排序换值 | 公式引用没跟着变 | 排序在 Python 里做，再整体重写 |

## 九、做不到的

- **不重算公式**：新写的公式没有缓存值，`read_document` 读到的是公式文本（不带 `=`），截图里公式格可能是空的；结果靠用户打开 Excel/WPS 算。
- **不能生成 VBA 宏**：openpyxl 只能保留已有的 `.xlsm` 宏，不能新建宏；用户要宏，如实说做不到。
- **转 PDF 只能是图片型**：用 `document_pdf`（每页一张图，文字不能选中；一次最多 200 页、单次 150 秒，超了用 `pages` 分段；Excel 渲染最多 2000 行 × 64 列）；看版面用 `document_screenshot`，`page` 填工作表序号，任意一张表都能看（只截当前表的第一屏）。
- **不能解析 PDF 表格、不能 OCR**：只能读 PDF 的文字层。
- **不主动上网找数据**：`requests` 能用，但要有明确网址；不要把抓来的数据直接写进交付文件而不核对。
