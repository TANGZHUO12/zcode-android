# 场景：改已有的表格

用户给了一个 `.xlsx` / `.xlsm`，要填数据、改公式、调格式、加表、拆表、合并。原则：**先看清，再动手；原文件不动。**

## 一、五步

```
1. 看结构   → 表名、行列数、表头、样例数据
2. 定方案   → 哪些保留、哪些改、新数据放哪
3. 另存     → 默认存成 原名_updated.xlsx；用户明确要覆盖时先备份
4. 改       → 只改该改的地方，样式跟着原表走
5. 核对     → 行数、合计、抽查；`.xlsx` 再跑 xlsx_lint（`.xlsm` 用 Python 核对，见第六节）
```

## 二、先看结构（不要只看表头）

`python_run` 带 `cwd="<工作区绝对路径>"`（后面几段代码沿用同一次调用的写法）；不带的话相对路径指向的是 App 的主目录。

```python
from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

wb = load_workbook("原始.xlsx")
print(wb.sheetnames)
for name in wb.sheetnames:
    ws = wb[name]
    print(f"=== {name} === {ws.dimensions} rows={ws.max_row} cols={ws.max_column}")
    print("合并单元格:", list(ws.merged_cells.ranges)[:10])
    for r in range(1, min(7, ws.max_row + 1)):
        vals = []
        for c in range(1, min(ws.max_column, 12) + 1):
            v = ws.cell(row=r, column=c).value
            if v is not None:
                vals.append(f"{get_column_letter(c)}={v!r}")
        if vals:
            print(f"  row{r}: " + " | ".join(vals))
```

**必须打印样例数据，不能只打印表头**。两个表都有 A–V 列，不代表同一列是同一个含义。

合并表、多表头、前面几行是标题/说明的，要先把「表头在第几行」找出来，再决定数据从哪行开始。

## 三、合并/复制前先做列映射

不要按列的位置直接搬。先把源表和目标表各打 5 行样例，逐列确认含义和类型，写一个显式映射：

```python
# 源表 I 列是金额，目标表 E 列才是金额——不能按位置搬
COLUMN_MAP = {
    "I": "E",   # 金额 → 金额
    "E": "I",   # 类别 → 类别
    "B": "B",   # 名称 → 名称
}
```

## 四、改的时候保住原样式

新加的行/列，样式从相邻行复制，不要用默认样式：

```python
from copy import copy

def copy_style(src, dst):
    dst.font = copy(src.font)
    dst.fill = copy(src.fill)
    dst.border = copy(src.border)
    dst.alignment = copy(src.alignment)
    dst.number_format = src.number_format

# 新行 = 上一行样式
for c in range(1, ws.max_column + 1):
    copy_style(ws.cell(row=ws.max_row, column=c), ws.cell(row=ws.max_row + 1, column=c))
```

原表的约定优先：原表用 `0` 表示空，就不要改成 `-`；原表标题在 C3，就不要挪到 B2。用户的要求和原表冲突时，先按原表，并在交付时说一句。

## 五、常见改法

| 要做的 | 怎么做 |
|---|---|
| 追加行 | 找到最后一行（注意别把合计行当数据），写下一行，复制样式 |
| 插入列 | `ws.insert_cols(idx)`，再把表头、公式、列宽补上 |
| 改公式 | 用户明确要活表时才写公式，比如 `ws["F5"] = "=C5*D5"`；改完要检查引用范围，再调 `xlsx_calc` 核对错误值。能算的先算好写值 |
| 改格式 | 只改目标区域；不要整表刷默认样式 |
| 拆表 | 按某列的值分组，写进不同的 sheet 或不同的文件 |
| 合并多表 | 统一列名和类型，加一列「来源」，再拼 |
| 加汇总表 | 用 pandas `groupby` 算好，写值；不要依赖公式 |
| 删空行 | 先判断「空」的定义（`None`、`""`、`\xa0`、只有空格） |
| 排序 | 在 Python 里排好再整体重写；不要交换单元格值，公式引用会错 |

## 六、.xlsm 和公式

```python
wb = load_workbook("带宏.xlsm", keep_vba=True)
wb.save("带宏_updated.xlsm")   # 保持 .xlsm，不要另存 .xlsx
```

- `read_document`、`xlsx_lint`、`xlsx_calc`、`document_screenshot`、`document_pdf` 都只认 `.xlsx`，不认 `.xlsm`；核对 `.xlsm` 用 openpyxl 读回来自己比，或者复制一份另存 `.xlsx` 去跑 lint / `xlsx_calc` / 回读（副本不要覆盖原文件，另存 `.xlsx` 会丢宏）。
- `data_only=True` 只在只读核对时用，**不要保存**，否则公式会被缓存值替换。
- 新写的公式没有缓存值，`data_only=True` 读出来是 `None`，这是正常的；调 `xlsx_calc_write` 把结果补进文件之后就不是 `None` 了。
- 合计、占比这些能算的，直接写 Python 算好的数字（见 `xlsx-data.md`）。

## 七、输出和备份

- 默认：`.xlsx` 存成 `原始_updated.xlsx`，`.xlsm` 存成 `原始_updated.xlsm`（保持宏）；原文件一个字节都不动。
- 用户说「就在这个文件上改」：先 `cp 原始.xlsx 原始_backup.xlsx`，再改原文件。
- 不要写到 `Download`，除非用户明确要求。

## 八、核对

1. 行数：改完多少行，和预期差多少，差在哪。
2. 合计：改前改后的总额对不对（允许 0.01 误差）。
3. 抽查：挑 2–3 行，把源和目标并排打印。
4. 结构：`xlsx_lint` 查 zip、部件、关系、XML、错误值、合并重叠、列宽、冻结表头、字体、占位符，并提醒有公式、几个还没算过（跟着调一次 `xlsx_calc`）；它只认 `.xlsx`，`.xlsm` 见第六节。
5. 打开看一眼：`document_screenshot` 的 `page` 填工作表序号，任意一张表都能看；它只截当前表的第一屏，下面的行要用 `read_document` 回读核对。

## 九、交付前自检

- [ ] 原文件没动（或已备份）
- [ ] 新文件的表名、列名、表头位置和原表一致
- [ ] 新加的行列样式跟原表一致
- [ ] 公式引用范围对，没有 `#REF!` 风险（写了公式的已用 `xlsx_calc` 核对）
- [ ] 合计是算好的值
- [ ] 合并单元格没被破坏
- [ ] 数据验证、条件格式、冻结窗格还在
- [ ] `.xlsm` 还是 `.xlsm`
- [ ] 行数、合计、抽查都过了
