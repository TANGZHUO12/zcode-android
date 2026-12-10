---
name: python-run
description: 在手机上跑 Python 3.12 脚本（读 CSV/JSON、用 numpy / pandas 算数据、处理 Excel、处理图片、格式化代码）时用。能用的库、不能做的事、超时和内存的上限都写在这里；要跑脚本、算一下、批量处理文件、做数据分析时看这一份。
---

# 跑 Python

用 `python_run` 工具（全名 `mcp__zcode_python__python_run`）。它跑的是**真的 CPython 3.12**，在 App 的 `:python` 进程里；不是模拟、也不是只做格式化。

```python
# 参数：code 或 path 二选一
python_run(code="print(sum(range(10)))")
python_run(path="/…/工作区/脚本.py", args=["--in", "a.csv"])
python_run(code="…", cwd="/…/工作区", stdin="喂进去的内容", timeoutMs=120000)
```

## 有什么

- 标准库基本齐全：`json`、`csv`、`re`、`datetime`、`sqlite3`、`zipfile`、`gzip`、`lzma`、`bz2`、`xml`、`urllib`、`ssl`、`hashlib`、`base64`、`pathlib`、`collections`、`itertools`、`functools`、`decimal`、`fractions`、`statistics`、`random`、`struct`、`textwrap`、`tomllib`、`uuid`、`zoneinfo`、`logging`、`unittest`、`subprocess`（只能 import，起不了进程）。
- 第三方：`requests`（联网）、`yaml`（PyYAML）、`openpyxl`（Excel）、`numpy 1.26.2`、`pandas 2.1.3`（数据分析、读写 CSV / Excel）、`dateutil`（各种日期写法）、`PIL`（Pillow 11.0.0，处理图片：打开、缩放、旋转、裁剪、滤镜，按质量存 JPEG、存 PNG）、`black`（格式化）、`isort`（整理 import）、`pyflakes` + `pycodestyle` + `mccabe`（检查；**flake8 本身没有**，用这三个）。
- 按项目装的：`matplotlib`（画图，`zc_dep_ensure py-data`）、`pypdf`（处理 PDF：合并、拆分、旋转、加密去密、水印、提图、改元数据，`zc_dep_ensure py-pdf`）。
  pypdf 的加密只支持 RC4（AES 要 `cryptography`，这个环境里没有）；它的「压缩」只是去重复对象、不能重压图片。
- `tzdata` 已内置，`zoneinfo.ZoneInfo("Asia/Shanghai")` 可用。

## 不能做的

- **asyncio 不可用**（Chaquopy 没带 `_contextvars`）。
- **没有 lxml**：所以 `python-docx`、`python-pptx` 这类依赖 lxml 的包用不了（它们读写文件时连护栏都看不见，是有意不加的）。写 Word / PPT 用 documents 技能里的 `docx` / `pptxgenjs`，不用走 Python。
- **没有 `pip`**：手机上不跑 pip、也不做依赖解析。能加的包只有 App 清单里钉死的那一组——matplotlib 用 `zc_dep_ensure py-data` 装（项目级，约 9 MB，第一次有进度）；`scipy` 这类不在清单里的仍然没有。
- **Pillow 这个编译没带 WebP**：`.webp` 的图打不开，也存不成 WebP。要小体积就用 JPEG 调质量，或者 PNG。
- **不能起子进程**：`subprocess.run/Popen`、`os.system`、`os.fork`、`os.posix_spawn` 都会被拒（`subprocess` 模块本身能 import，只是起不了进程）。
- **不能用 ctypes、gc、multiprocessing、Java 互调**（`import ctypes`、`import gc`、`import java` 都会被拒）。numpy、pandas 不受影响，照常导入；只是依赖 ctypes 的那几个功能用不了（`ndarray.ctypes`、`pd.read_clipboard` 这类）。要调系统的东西走 Node 那边。
- **文件只能在 App 自己的目录和 Download 里读写**，和别的工具一样：`files/engine`、`files/bin`、`files/go`、`files/logs`、`files/signing`、`files/chaquopy`、`files/chaquopy-ext`（Python 自己的运行时和包，只许读）、`~/.zcode/v2` 这些不能碰。
- 一次最多 300 秒、512 MB 内存：超了会结束 Python 进程（下次调用自动重启）。pandas 读大表很吃内存，大任务拆成几段、只读需要的列。

## 常见用法

```python
# 读写 CSV
import csv
rows = list(csv.DictReader(open('data.csv', encoding='utf-8')))
print(len(rows), rows[0])

# 处理 Excel
import openpyxl
wb = openpyxl.load_workbook('报表.xlsx')
print(wb.sheetnames)

# 数据分析（numpy / pandas；大表要分批，内存只有 512MB）
import pandas as pd
df = pd.read_csv('明细.csv')
print(df.groupby('部门')['金额'].sum().sort_values(ascending=False).head(10))
df.to_excel('汇总.xlsx', index=False)

# 抓网页（要联网）
import requests
print(requests.get('https://example.com', timeout=20).status_code)

# 处理图片（Pillow；不支持 .webp）
# 产物放在**当前工作区**（你干活的那个目录，相对路径就行）；不要写进 Download——那是用户的文件区，
# 除非用户明确说「放到我能找到的地方」。用户给的图片如果本来就在 Download 里，读它当然可以。
from PIL import Image
img = Image.open('photo.jpg')                    # 工作区里的文件用相对路径
print(img.size, img.mode)
img.thumbnail((800, 800))                         # 等比缩到最长边不超过 800
img.save('photo-small.jpg', 'JPEG', quality=40)   # 和原图放一起；quality 越小文件越小

# 格式化 / 整理 import / 检查（把代码当字符串传进去）
import black, isort
src = open('x.py').read()
open('x.py','w').write(black.format_str(src, mode=black.Mode()))
print(isort.code(src))

# 调试：让输出别被截断
print(len(long_text))  # 只打印长度，不要 print 整个大对象
```

### 画图（matplotlib）

第一次用先装这个项目的包（一个项目装一次，之后直接 import）：

    zc_dep_ensure py-data         # 没装才下载（约 9 MB，有进度）；装完不用重启引擎

```python
import matplotlib
matplotlib.use("Agg")            # 只能 Agg：手机上没有交互窗口，不要用 plt.show()
import matplotlib.pyplot as plt

fig, ax = plt.subplots(figsize=(8, 5), dpi=120)   # 内存只有 512 MB，别开太大的图
ax.plot([1, 2, 3], [2, 4, 3])
ax.set_title("示例")
fig.savefig(".zcode/artifacts/<会话ID>/chart.png", bbox_inches="tight")
plt.close(fig)                   # 每张图用完就关，连续画多张时尤其要
```

- **产物放工作区**：`.zcode/artifacts/<会话ID>/`（会话 ID 从上下文里拿；没有就放工作区下的普通文件），不要写下载目录。
- **后端只能用 Agg，只能 `savefig`**：交互窗口、`plt.show()` 都没有；PNG / SVG / PDF 都能存，最常用的是 PNG。
- **中文**：默认字体里没有汉字，直接画会是一串方框。要先从 `/system/fonts` 里找字体文件登记（机型不同、文件名不同，
  先 `os.listdir("/system/fonts")` 找 `NotoSansCJK*` / `NotoSerifCJK*` / `DroidSansFallback*`），再按字体名设：

```python
import os
from matplotlib import font_manager
names = [n for n in os.listdir("/system/fonts") if "CJK" in n or "DroidSansFallback" in n]
if names:
    font_file = os.path.join("/system/fonts", names[0])
    font_manager.fontManager.addfont(font_file)
    plt.rcParams["font.sans-serif"] = [font_manager.FontProperties(fname=font_file).get_name()]
    plt.rcParams["axes.unicode_minus"] = False
```

- **内存**：导入 pyplot 加一张普通图约几十 MB；20×15 英寸、100 dpi 的大图峰值能到 160 MB 以上，接近 512 MB 的上限。
  大图先缩小尺寸 / dpi，画完 `plt.close(fig)`。

## 出错了怎么办

- **超时**：把 `timeoutMs` 调大（最多 300000），或者拆段。读到 `timedOut: true` 说明进程被结束了，下次调用会自动重启。
- **内存超限**：读到 `memoryLimit: true`，别一次把大文件读进内存，分批处理。
- **`[文件访问范围]`**：真的越界了。告诉用户你想碰哪里、为什么，由用户决定要不要放宽（设置 → 权限 → 文件访问范围）。
- **`ModuleNotFoundError`**：那个包不在随 App 带的清单里；用标准库或者上面列出的库替代。
