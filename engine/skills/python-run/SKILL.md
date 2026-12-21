---
name: python-run
description: 手机跑 Python 3.13 脚本（CSV/Excel/图片）用，含库与限制。R工程（外置）走 cli-r，科学计算（外置）走 cli-octave，PHP（外置）走 cli-php，ImageMagick（外置）走 cli-imagemagick，C#（外置）走 cli-dotnet，SQLite 走 cli-sqlline，SSH（外置）走 cli-ssh；OCR（外置）/LaTeX（外置）是 Python 子项（先开外置 Python），见 cli-ocr / cli-latex。
---

# 跑 Python

用 `python_run` 工具（全名 `mcp__zcode_python__python_run`）。它跑的是**真的 CPython 3.13**，由 `:python` 服务起的子进程
（`libzcpython.so` + `engine/python-worker.py`，启动时就预加载了原生护栏）里跑；脚本跑飞了影响的只是这个子进程，
`:python` 服务本身不受影响。不是模拟、也不是只做格式化。

它执行的是任意代码，**不在免确认清单里**：默认每次调用都要用户在 App 里点一次「允许」（点过「始终允许」之后就不弹了）。

```python
# 参数：code 或 path 二选一
python_run(code="print(sum(range(10)))")
python_run(path="/…/工作区/脚本.py", args=["--in", "a.csv"])
python_run(code="…", cwd="/…/工作区", stdin="喂进去的内容", timeoutMs=120000)
```

## 有什么

- 标准库基本齐全：`json`、`csv`、`re`、`datetime`、`sqlite3`、`zipfile`、`gzip`、`lzma`、`bz2`、`xml`、`urllib`、`ssl`、`hashlib`、`base64`、`pathlib`、`collections`、`itertools`、`functools`、`decimal`、`fractions`、`statistics`、`random`、`struct`、`textwrap`、`tomllib`、`uuid`、`zoneinfo`、`logging`、`unittest`、`subprocess`（只能 import，起不了进程）。
- 第三方：`requests`（联网）、`yaml`（PyYAML）、`openpyxl`（Excel）、`numpy 1.26.2`、`pandas 2.1.3`（数据分析、读写 CSV / Excel）、`dateutil`（各种日期写法）、`PIL`（Pillow 11.0.0，处理图片：打开、缩放、旋转、裁剪、滤镜，按质量存 JPEG、存 PNG）、`black`（格式化）、`isort`（整理 import）、`pyflakes` + `pycodestyle` + `mccabe`（检查；**flake8 本身没有**，用这三个）。
- 按项目装的：`matplotlib` 3.8.4（画图，`zc_dep_ensure py-data`）、`pypdf` 7.3.1（处理 PDF：合并、拆分、旋转、加密去密、水印、提图、改元数据，`zc_dep_ensure py-pdf`）。
  pypdf 的加密只支持 RC4（AES 要 `cryptography`，这个环境里没有）；它的「压缩」只是去重复对象、不能重压图片。
- `tzdata` 已内置，`zoneinfo.ZoneInfo("Asia/Shanghai")` 可用。

## 不能做的

- **asyncio 可以用**：`import asyncio`、`asyncio.run(...)` 都行（运行时有 `_contextvars`、`_asyncio`，护栏也没禁它）；
  但用 `asyncio.create_subprocess_*` 起子进程的照样被拒（见下面「不能起子进程」）。
- **改已有的 Word / PPT 用 Python**：`zc_dep_ensure py-office` 装一组包（7 个 wheel：lxml（带 libxml2 / libxslt 两个原生库 wheel）、python-docx、python-pptx、typing_extensions、XlsxWriter，约 3 MB），
  之后 `from docx import Document`、`from pptx import Presentation` 改文字、换图、调页序、复制模板页都行，版式保留得比重新生成好。
  **前提是原生护栏开着**（设置 → 权限 → 命令行增强保护，默认开）：lxml 里有 C 代码，护栏关着时 `import lxml` 会被拒——
  这是有意的（「文件访问范围」选「整个存储」时这一层也不装，lxml 同样用不了）。lxml 的依赖库（libxml2 / libxslt）已在 1.6.5
  换成 16 KB 对齐的版本；16 KB 内存页的手机上如果仍失败，如实说，不要硬试。
- **内置环境没有 `pip`**：内置 `python_run` 不跑 pip、也不做依赖解析，能加的包只有 App 清单里钉死的那四个项目级包组——matplotlib 用 `zc_dep_ensure py-data` 装（项目级，约 9 MB，第一次有进度），`scipy` 这类不在清单里的内置没有。如果用户已经在「设置 → CLI」里装了并打开「Python（外置）」，会出现 `cli-python` 随行技能，需要 pip 装清单外库或起子进程时按 `cli-python` 里的分工规则改用外置 Python；如果没装，在确实遇到内置做不到的需求时提示用户去「设置 → CLI」点开「Python（外置）」看介绍（你没有安装工具），内置够用时不要主动劝装。**另有几条路**：用户点名 R、给的是 R 脚本或 `.rds` / `.RData`、要只在 R 里才有的模型 → 随行技能 `cli-r`（「R工程（外置）」，只有 base 和 15 个推荐包）；MATLAB 风格的 `.m` 脚本、点名 MATLAB / Octave，或以矩阵 / 线性方程 / FFT / 数值积分为主的计算 → 随行技能 `cli-octave`（「科学计算（外置）」，GNU Octave，不是 MATLAB；只算不画：结果存成 CSV，回到本技能用 matplotlib 画图）；用户点名 PHP、给的是 `.php` 脚本、`composer.json` 项目，或要跑 PHP 写的网页 / 接口 → 随行技能 `cli-php`（「PHP（外置）」，PHP 8，带 curl / sqlite3 / gd 等常用扩展；没有 fpm / apache / mysqli，不能用 `mail()`、System V IPC 和 FFI）；用户给的是 `.csproj` / `.sln` 工程、点名 C# / .NET，或要 ASP.NET Core / 单元测试 → 随行技能 `cli-dotnet`（「C#（外置）」，微软官方 .NET 10 SDK，下载源只有微软官方服务器，会编译）；图片格式 / 批量处理（内置图像工具和 Pillow 做不到的）→ 随行技能 `cli-imagemagick`（「ImageMagick（外置）」，补 TIFF / PSD / 相机 RAW / SVG / 动图逐帧 / 透明通道 / 批量等；单张常规操作仍先用 `media` 的 `image_convert` / `image_edit`）；要 SQLite 的表结构、成批 SQL、csv / json 输出或跑 `.sql` 脚本 → 随行技能 `cli-sqlline`（「SQLLine（外置）」，借外置 JDK 运行，自带 SQLite / MySQL / PostgreSQL 驱动；平时查一条仍用本技能，CSV 导入仍用本技能）；连远程主机执行命令、`scp` / `sftp` 传文件、端口转发或让 git 走 SSH → 随行技能 `cli-ssh`（「SSH（外置）」，只能密钥认证、没有交互终端、只能连 IPv4；密钥在工具自己的家）；要识别图片 / 扫描件里的文字 → 随行技能 `cli-ocr`（「OCR（外置）」，PP-OCRv6 small 本地模型、不联网；它是「Python（外置）」卡片子项，先装并开 Python）；要把 `.tex` 编成中文 PDF → 随行技能 `cli-latex`（「LaTeX（外置）」，也是「Python（外置）」卡片子项，先装并开 Python；能力和缺宏包限制以正文为准）。这几份随行技能没出现就是没装，如实说、不要主动劝装。脚本 / 构建系统里调外置工具走统一入口 `zc-tool run`（见 `cli` 技能）；跨侧交接只用工作区文件。
- **Pillow 这个编译没带 WebP**：`.webp` 的图打不开，也存不成 WebP；HEIC / AVIF / TIFF / SVG 也打不开。WebP / HEIC / AVIF 先用 `media` 技能里的 `image_convert`（系统解码）转成 JPEG / PNG 再交给 Python；TIFF / SVG / PSD / ICO / 相机 RAW 这些内置 `image_convert` 也解不了：用户装了并打开「ImageMagick（外置）」时按 `cli-imagemagick` 技能先转成 JPEG / PNG 再交给 Python，没装就如实告诉用户。要小体积就用 JPEG 调质量，或者 PNG；要 WebP 就先存 PNG，再用 `image_convert` 转。动图（GIF）要逐帧也从这里走：`media` 那边只能取到第一帧，这里用 Pillow 一帧一帧读出来存成 PNG（别都留在内存里）；用户装了 ImageMagick 也可以按 `cli-imagemagick` 拆帧。
- **不能起子进程**：`subprocess.run/Popen`、`os.system`、`os.fork`、`os.posix_spawn` 都会被拒（`subprocess` 模块本身能 import，只是起不了进程）。
- **不能用 ctypes、gc、Java 互调**（`import ctypes`、`import gc`、`import java` 都会被拒）。numpy、pandas 不受影响，照常导入；只是依赖 ctypes 的那几个功能用不了（`ndarray.ctypes`、`pd.read_clipboard` 这类）。要调系统的东西走 Node 那边。**外置 Python 可以用 ctypes**：给它编纯 C 库用 `zc-tool cc python ext.c -o ext.so`（自动带 `include/python3.13` 和 glibc 头，产物零依赖），再 `ctypes.CDLL("…/ext.so")` 加载；不能当工具内部编译器（`pip` 里带 C 扩展的包装不了），细节见 `cli-python` 和 `cli` 技能。
- **multiprocessing 用不了**：`import multiprocessing` 能过，但起不了进程（这个 Python 没带 `_multiprocessing`）。要并行就分成几次跑，或者交给 Node 那边（装了外置 Python 的话按 `cli-python` 开几个独立进程）。
- **文件只能在 App 自己的目录和 Download 里读写**，和别的工具一样：受保护 / 秘密目录读写都不行（Python 护栏对它们一律拒绝）——`files/engine`、`files/bin`、`files/run`、`files/run/private`（秘密目录：访问令牌和引擎状态）、`files/build-tools`、
  `files/go`、`files/gcc`、`files/cmake`、`files/share`、`files/protoc`、`files/gdb`、`files/certs`、`files/adbw`、`files/logs`、`files/signing`、`files/cli`、`files/cli-home`（外置命令行工具的程序目录和它们的家）、`files/vault`（密码箱，秘密目录）、`~/.zcode/v2`、`shared_prefs`、`databases`、`lib`
  这几处读写都不行；`files/chaquopy`、`files/chaquopy-ext`（Python 自己的运行时和包）只许读。
  **系统目录是只读的**（`/system`、`/vendor`、`/product`、`/odm`、`/oem`、`/apex`、`/data/app`、`/proc`）：
  读允许、写会被拒——读 `/system/fonts` 里的中文字体就是这么用的。
  **和外置工具交接只走工作区文件**：内置 Python 不会自动调外置工具（没有做桥），外置工具也不会调内置 Python；需要外置能力时由模型单独跑外置工具，把输入 / 产物都放当前工作区（如 `.zcode/artifacts/`）。模型 shell 的 `$TMPDIR` 是 App 缓存、外置工具没权限，**不能**用它交接。
- **数据库驱动只有纯 Python 的**（下面「数据库和 SQL」）：MySQL / MariaDB、PostgreSQL、Redis 能连；SQL Server、Oracle、MongoDB 的连不了。
- 一次最多 300 秒、约 1 GB（1048576 KB）内存：超了会结束 Python 进程（下次调用自动重启）。pandas 读大表很吃内存，大任务拆成几段、只读需要的列。

## 常见用法

**读写的路径先看 `cwd`**：不写 `cwd` 时当前目录是 App 的主目录 `~`，**不是工作区**。下面用到工作区文件（或相对路径产物）
的例子都要带 `cwd`（`python_run(code=…, cwd="/…/工作区")`），否则文件会落在家目录里、不在项目里。路径不确定就把绝对路径写上。
**和外部（外置工具、你手里的命令）交接文件一律用工作区里的路径**：模型 shell 的 `$TMPDIR` 是 App 缓存、外置工具没权限；内置 Python 的 `$TMPDIR` 只在脚本内部用，别拿它当交接区。

```python
# 读写 CSV
import csv
rows = list(csv.DictReader(open('data.csv', encoding='utf-8')))
print(len(rows), rows[0])

# 处理 Excel
import openpyxl
wb = openpyxl.load_workbook('报表.xlsx')
print(wb.sheetnames)

# 数据分析（numpy / pandas；大表要分批，内存上限约 1 GB）
import pandas as pd
df = pd.read_csv('明细.csv')
print(df.groupby('部门')['金额'].sum().sort_values(ascending=False).head(10))
df.to_excel('汇总.xlsx', index=False)

# 抓网页（要联网）
import requests
print(requests.get('https://example.com', timeout=20).status_code)

# 处理图片（Pillow；不支持 .webp）
# 产物放在**当前工作区**（调 python_run 时把 cwd 指到工作区，下面用相对路径就行）；不要写进 Download——那是用户的文件区，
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

## 数据库和 SQL

### 本地 SQLite：命令行和 Python 两种写法

- **命令行**：`sqlite3 库.db "SELECT …"`、`sqlite3 库.db < 建表.sql`（和电脑上一样；多条语句用分号隔开；默认显示列名，
  最多显示 1000 行）。选项：`--json` 输出 JSON，`--no-headers` 不显示列名，`--limit N` 调行数，`--readonly` 只读打开，
  `--help` 看用法。**不支持点命令**（`.tables`、`.schema` 这些），
  看有哪些表写 `SELECT name FROM sqlite_master WHERE type='table';`，看表结构写 `PRAGMA table_info(表名);`。
  写进脚本文件时这个命令就没了，要用 `node "$ZCODE_ENGINE_DIR/sql-cli.mjs" 库.db "…"`。
- **Python**：`import sqlite3`（标准库）。要参数化查询、事务、或者把查询结果直接拿去算，用它：

    import sqlite3
    con = sqlite3.connect("shop.db")                 # 库文件放当前工作区（相对路径；cwd 要指到工作区）
    con.execute("CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY, name TEXT, price REAL)")
    con.executemany("INSERT INTO items(name, price) VALUES(?, ?)", [("苹果", 3.5), ("梨", 2.0)])
    con.commit()
    print(con.execute("SELECT name, price FROM items WHERE price > ?", (2.5,)).fetchall())

- **文件和表互相倒**用 pandas 最省事：`pd.read_csv("a.csv").to_sql("t", con, if_exists="replace", index=False)`，
  查询结果回表格用 `pd.read_sql_query("SELECT …", con)`；Excel 先 `pd.read_excel` 再同样处理。
- **要表结构、成批 SQL、输出格式或 `.sql` 脚本**：用户装了并打开「SQLLine（外置）」（它是「JDK（外置）」的可选子项，必须先装并打开 JDK）时，按随行技能 `cli-sqlline` 用 SQLLine：`!tables` / `!columns` 看结构、`--outputformat=csv|json` 换输出、`-f 脚本.sql` 成批跑。**内置 `sqlite3` 仍是单条查询的首选，CSV 导入仍靠本技能**（`pd.read_csv().to_sql()` 或自己拼 INSERT；SQLLine 没有 CSV 导入）。没装 SQLLine 就如实说，不要主动劝装。
- 大表加 `LIMIT`、只取要的列，别把一张几十万行的表整个 `fetchall()` 进来（内存上限约 1 GB）。

### 远程数据库（MySQL / MariaDB、PostgreSQL、Redis）

驱动是纯 Python 的，先给这个项目装一次（约 1 MB）：

    zc_dep_ensure py-db

    import pymysql                                   # MySQL / MariaDB
    con = pymysql.connect(host="数据库的地址", port=3306, user="root", password=密码, database="shop", connect_timeout=10)
    with con.cursor() as cur:
        cur.execute("SELECT id, name FROM items LIMIT %s", (20,))
        print(cur.fetchall())

    import pg8000                                    # PostgreSQL
    con = pg8000.dbapi.connect(host="数据库的地址", port=5432, user="postgres", password=密码, database="shop", timeout=10)

    import redis                                     # Redis
    r = redis.Redis(host="数据库的地址", port=6379, decode_responses=True)
    print(r.get("key"))

连的是别人家的服务器，规矩比本地库多：

- **默认只查不改**。`SELECT` 直接做；`INSERT` / `UPDATE` / `DELETE` / `DROP`、建表改表这些，先把要执行的 SQL 和会影响多少行说给用户，
  得到同意再执行。一次改很多数据的，提醒用户先备份。
- **密码不落盘**：地址、账号、密码只在当次运行的代码里用，不要写进工作区的任何文件、日志或配置。要知道一点：
  跑过的代码会留在这个任务的对话记录里，密码也算——交付时提醒用户一句；不想留记录的，让用户自己在数据库那边用临时账号。
- **没有的**：SQL Server、Oracle、MongoDB 的驱动。用户要连这些，如实说这个环境里连不了，不要拿别的库硬凑。

### 画图（matplotlib）

第一次用先装这个项目的包（一个项目装一次，之后直接 import）：

    zc_dep_ensure py-data         # 没装才下载（约 9 MB，有进度）；装完不用重启引擎

```python
import matplotlib
matplotlib.use("Agg")            # 只能 Agg：手机上没有交互窗口，不要用 plt.show()
import matplotlib.pyplot as plt

fig, ax = plt.subplots(figsize=(8, 5), dpi=120)   # 内存上限约 1 GB，别开太大的图
ax.plot([1, 2, 3], [2, 4, 3])
ax.set_title("示例")
fig.savefig(".zcode/artifacts/<会话ID>/chart.png", bbox_inches="tight")
plt.close(fig)                   # 每张图用完就关，连续画多张时尤其要
```

- **产物放工作区**（`cwd` 指到工作区）：`.zcode/artifacts/<会话ID>/`（会话 ID 从上下文里拿；没有就放工作区下的普通文件），不要写下载目录。
- **后端只能用 Agg，只能 `savefig`**：交互窗口、`plt.show()` 都没有；PNG / SVG / PDF 都能存，最常用的是 PNG。
- **Octave 不能画图**：矩阵 / 序列用 `csvwrite` 存到当前工作区（CSV 两列、逗号分隔），这里用 `numpy.loadtxt(..., delimiter=",")` 读进来画、存 PNG（SVG 在「查看」面板和 `document_screenshot` 不认）；R工程（外置）自己能出图（`png()` / `svg()` / `cairo_pdf()`），不用绕到这里。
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

- **内存**：导入 pyplot 加一张普通图约几十 MB；20×15 英寸、100 dpi 的大图峰值能到 160 MB 以上（上限约 1 GB）。
  大图先缩小尺寸 / dpi，画完 `plt.close(fig)`。
- **存 PDF 时中文变方框**：手机上的中文字体常常是 `.ttc`（一个文件里装好几套字），matplotlib 存 PDF 时对它做子集化会失败，
  字形全变方框（存 PNG 不受影响）。先把它拆成 `.ttf` 再登记（`fonttools` 随 `py-data` 一起装了）：

      import os
      import matplotlib.pyplot as plt
      from fontTools.ttLib import TTFont
      font = TTFont("/system/fonts/NotoSansCJK-Regular.ttc", fontNumber=0)   # 第 0 套
      tmp = os.environ["TMPDIR"]                                             # 只是内置 Python 自己的临时目录；Python 不展开 "$TMPDIR"，要从环境变量取（不要用它和外置工具交接）
      font.save(os.path.join(tmp, "cjk.ttf"))
      font_manager.fontManager.addfont(os.path.join(tmp, "cjk.ttf"))
      plt.rcParams["font.sans-serif"] = [font_manager.FontProperties(fname=os.path.join(tmp, "cjk.ttf")).get_name()]
      plt.rcParams["axes.unicode_minus"] = False

  还不行就把中文先画成图片（Pillow 生成 PNG）再放进 PDF，或者只交 PNG。

## 出错了怎么办

- **超时**：把 `timeoutMs` 调大（最多 300000），或者拆段。回话以「超时：」开头说明进程被结束了，下次调用会自动重启。
- **内存超限**：回话以「内存超限：」开头，别一次把大文件读进内存，分批处理。
- **`[文件访问范围]`**：这个前缀三个地方都用，先看括号里说的是什么。说「脚本想在允许范围之外读写 …」才是路径越界：
  告诉用户你想碰哪里、为什么，由用户决定要不要到「设置 → 权限 → 文件访问范围」里放宽。说「这个环境里不能 import …」
  「不能起别的进程」「不能用 ctypes」的，和设置无关，是这个环境真做不了——如实说，换写法。
- **`ModuleNotFoundError`**：那个包不在随 App 带的清单里。先看是不是四个项目级包组没装（`zc_dep_ensure py-data` /
  `py-pdf` / `py-db` / `py-office`，见上面各节）；都不是就先看能否用标准库或已有库替代；确实需要该第三方库时，如果用户已装并开启外置 Python 则按 `cli-python` 技能走外置，没装则提示用户去「设置 → CLI」看「Python（外置）」介绍（内置够用就不要主动劝装）；要的函数在 R 的 base / 推荐包里有的（`mgcv`、`nlme`、`survival`、`MASS`、`lattice`、`cluster`、`nnet`、`rpart`），且用户装了 R工程（外置），按 `cli-r` 走。要的是 PHP 的扩展或 Composer 包、且用户装了 PHP（外置），按 `cli-php` 走。要编译 / 运行 C# / .NET 工程、且用户装了 C#（外置），按 `cli-dotnet` 走；要处理 Pillow / 内置图像工具打不开的图片格式、且用户装了 ImageMagick（外置），按 `cli-imagemagick` 走；要连远程主机、传文件或让 git 走 SSH，且用户装了 SSH（外置），按 `cli-ssh` 走；要提取图片 / 扫描页文字、且用户装了 OCR（外置）（Python 卡片子项，先装开 Python），按 `cli-ocr` 走；要排 `.tex` 成中文 PDF、且用户装了 LaTeX（外置）（Python 卡片子项，先装开 Python），按 `cli-latex` 走（能力和缺宏包以正文为准）。
