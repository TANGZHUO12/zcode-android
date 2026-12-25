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
  **注意「按项目安装」不等于普通 `python_run` 的可见范围按项目隔离**：安装目录确实在各项目自己的桶（`~/.zcode/projects/<项目哈希>/deps/...`），
  但普通常驻 worker 的项目包扫描、`sys.modules` 缓存与共享库预加载边界见下面专门一条，不要把普通 `python_run` 当成项目间隔离的解释器。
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
  **和内置 Poppler（`pdftotext` / `pdftoppm` / `pdfinfo`）协作只走工作区普通文件**：`python_run` 里起不了 Poppler 进程，`PythonHost` 也**没有**注入 `ZCODE_POPPLER_DATA`、`FONTCONFIG_*` 或 `XDG_CACHE_HOME`。正确做法：模型先在自己的 shell 命令里运行 Poppler 把工作区 PDF 变成 `.txt` / `.png`（或把 Python 写进工作区的 PDF 交给 Poppler），`python_run` 调用时显式传 `cwd=<工作区绝对路径>` 让 Python 读写工作区这些普通产物（`open` / `Pillow` / `csv` 都可以）。
  **PDF 统一路由（由模型选路，内置媒体工具也不会自动调它们）**：直接看 PDF 某页用 `document_screenshot`（`path` + `page`）；需要工作区 PNG/JPEG/PPM 文件优先用内置 `pdftoppm`（`-png` 出 PNG、`-jpeg` 出 JPEG、默认出 PPM，先 `mkdir -p` 工作区输出目录）；文字 / 页数用 `read_document`（默认模式读文字层，`mode="outline"` 报页数）、`pdftotext`（`-layout` 版面抽取）和 `pdfinfo`（页数 / 尺寸 / 元信息）。**PS / EPS** 或已转出页面图的**复杂后处理**（拼图、精细滤镜、多图合成、特殊格式输出）才走外置 ImageMagick（已装并开启时按 `cli-imagemagick`）。`pypdf` 只合并 / 拆分 / 旋转 / 水印 / 提图等处理已有 PDF，不把扫描页变成可选文字。要可选文字的中文 PDF，`document_pdf` 和 ImageMagick 出的都是图片型 PDF；用户已装并开启 `Pandoc（外置）`（独立工具）和 `LaTeX（外置）`（Python 卡片子项，先装开 Python（外置））时按 `cli-pandoc` 用 Pandoc `--template=zcode -V CJKmainfont=FandolSong-Regular.otf` 在工作区出 `.tex`、再 `latex build` 编译（重排版面；没装不主动劝装）。Poppler 的 fontconfig 元数据缓存在 App 专用缓存 `cache/poppler-fontconfig`，属于字体元数据派生缓存而非项目依赖，不归 `py-*` 包组管理；`files/poppler` 是受保护资源根（shell/文件工具层只读非秘密，Python 护栏对这类 App 受保护目录记为 `deny`、读写都拒），Python 不要去碰。
- **不能用 ctypes、gc、Java 互调**（`import ctypes`、`import gc`、`import java` 都会被拒）。numpy、pandas 不受影响，照常导入；只是依赖 ctypes 的那几个功能用不了（`ndarray.ctypes`、`pd.read_clipboard` 这类）。要调系统的东西走 Node 那边。**外置 Python 可以用 ctypes**：给它编纯 C 库用 `zc-tool cc python ext.c -o ext.so`（自动带 `include/python3.13` 和 glibc 头，产物零依赖），再 `ctypes.CDLL("…/ext.so")` 加载；不能当工具内部编译器（`pip` 里带 C 扩展的包装不了），细节见 `cli-python` 和 `cli` 技能。
- **multiprocessing 用不了**：`import multiprocessing` 能过，但起不了进程（这个 Python 没带 `_multiprocessing`）。要并行就分成几次跑，或者交给 Node 那边（装了外置 Python 的话按 `cli-python` 开几个独立进程）。
- **文件只能在 App 自己的目录和 Download 里读写**，和别的工具一样：受保护 / 秘密目录读写都不行（Python 护栏对它们一律拒绝）——`files/engine`、`files/bin`、`files/run`、`files/run/private`（秘密目录：访问令牌和引擎状态）、`files/build-tools`、
  `files/go`、`files/gcc`、`files/cmake`、`files/share`、`files/protoc`、`files/poppler`、`files/gdb`、`files/certs`、`files/adbw`、`files/logs`、`files/signing`、`files/cli`、`files/cli-home`（外置命令行工具的程序目录和它们的家）、`files/vault`（密码箱，秘密目录）、`~/.zcode/v2`、`shared_prefs`、`databases`、`lib`
  这几处读写都不行；`files/chaquopy`、`files/chaquopy-ext`（Python 自己的运行时和包）只许读。
  **系统目录是只读的**（`/system`、`/vendor`、`/product`、`/odm`、`/oem`、`/apex`、`/data/app`、`/proc`）：
  读允许、写会被拒——读 `/system/fonts` 里的中文字体就是这么用的。
  **和外置工具交接只走工作区文件**：内置 Python 不会自动调外置工具（没有做桥），外置工具也不会调内置 Python；需要外置能力时由模型单独跑外置工具，把输入 / 产物都放当前工作区（如 `.zcode/artifacts/`）。模型 shell 的 `$TMPDIR` 是 App 缓存、外置工具没权限，**不能**用它交接。
- **数据库驱动只有纯 Python 的**（下面「数据库和 SQL」）：MySQL / MariaDB、PostgreSQL、Redis 能连；SQL Server、Oracle、MongoDB 的连不了。
- 一次最多 300 秒、约 1 GB（1048576 KB）内存：超了会结束 Python 进程（下次调用自动重启）。pandas 读大表很吃内存，大任务拆成几段、只读需要的列。这是普通 `python_run` 的限制；受控调试会话见下一节。
- **普通 `python_run` 常驻 worker 的真实边界（没有做按项目隔离）**：普通 `python_run` 跑在一个跨多次调用复用的常驻子进程里（超时/内存超限才会换新进程），
  `sys.modules` 里已导入的模块跨调用保留——上次调用改过模块全局变量或同名模块已被导入，下次调用可能接着看到。项目包方面：
  worker 启动时把 `~/.zcode/projects` 下**所有项目桶** `deps/*/site-packages/chaquopy/lib` 的共享库预加载并软链到全局 `~/.zcode/python-libs`；
  每次执行前也重新扫描**所有项目桶**的 `py-data`/`py-pdf`/`py-db`/`py-office` 的 `site-packages` 插到随包 `site` 后面。结果是 A 项目装的包可能被另一项目的普通 `python_run` 直接 import 到；
  同名包按 `sys.path` 顺序和先导入缓存解析，不能假定「只装在一个项目就只有这个项目能 import」。需要在干净项目桶环境里调试/验证包隔离时，用下面的内置 `zcode_pdb`（`runtime="builtin"`），或换外置 Python。

## 受控断点调试（zcode_pdb，16 个 `pdb_*` 工具）

要下断点、单步或看局部变量/调用栈时用内置 MCP `zcode_pdb`（16 个工具：`pdb_start`、`pdb_stop`、`pdb_restart`、`pdb_break`、`pdb_breakpoint_list`、`pdb_breakpoint_delete`、`pdb_continue`、`pdb_step`、`pdb_next`、`pdb_finish`、`pdb_backtrace`、`pdb_locals`、`pdb_print`、`pdb_source`、`pdb_output`、`pdb_state`），**不是**外置 CLI，不在「设置 → CLI」，不占 17 个外置工具名额，也没有命令行 `pdb` / `python -m pdb` / `cli_run` 调试入口。它们都不进免确认清单，**默认需要审批**（用户在确认框选「始终允许」后是否再逐次询问由 App 权限设置决定，不是每次都强制弹窗）。

- **引擎侧 broker 托管，可信工作区**：模型侧只有每会话一个 stdio 代理；真正的调试会话与目标由引擎（`:engine`）的回环 broker 启动和回收。broker 按代理进程的真实 `/proc` cwd、pid+starttime、cmdline 核对身份与工作区（必须在 `files/home/.zcode/workspace/` 下面正好一层，**绝不回退 default**，请求里的路径不能覆盖工作区）。代理退出/被杀、broker 死代理收割或引擎退出都会回收调试进程组；broker 另有全局总并发上限（默认最多 4 个调试会话，由引擎 broker 管理的 PDB/JDB 会话共享这个槽位预算）和按进程组 VmRSS 汇总的 RSS 预算看门狗（外置 PDB 按 pgid 汇总组内非僵尸进程 VmRSS，不只算组长；超单会话或全局进程组 RSS 预算会结束超限会话；内置 worker 因 rssKb 返回 null 由自身进程内 RSS 看门狗兜底）。**注意两层并发上限不同**：broker 总并发默认最多 4 个 ≠ 内置 Python PDB 可以同时开 4 个——内置 Python 调试桥全局只有 **1 个调试槽（单个 owner）**，全局同一时间只能有 1 个活跃的内置 PDB 会话；第二个内置 PDB 会话（哪怕在另一个工作区、另一个代理会话里）发起 `pdb_start` 会直接明确返回 `debug_busy`（内置 Python 已有另一个调试会话）并失败，不会拉起新 worker，必须先对前一个内置会话 `pdb_stop`（或等它结束/关闭）才能再开。普通 `python_run` 不占这个内置调试槽、不受影响；`runtime="external"` 外置 PDB 不走内置调试桥这 1 个槽，只受 broker 总并发与资源预算约束。
- **运行时必须显式选、不自动切换**：`runtime="builtin"` 用独立 Chaquopy 调试 worker，与普通 `python_run` 是不同子进程、可并存；仍走同一套 `zcode_runner.boot` 审计钩子和文件护栏，子进程、`ctypes`、Java 互调等内置限制不因调试放宽。`runtime="external"` 用外置 Python 3.13（须已装且开启，走 `libzctool` 启动并受外置 Python 的窄权限规则约束：只能读写当前工作区、工具自己的家和本项目 `py-ext`，碰不到 Download 和其它项目）。某运行时未装、停用、缺 helper 或版本变化都会明确失败，换 runtime 先征得用户同意。
- **内置调试 worker（`runtime="builtin"`）每次会话都是干净解释器，且包搜索只限当前项目桶**：可信 `workspace` 由 broker 验证后随启动命令经已认证 ui 通道下发，模型工具参数里没有也不能覆盖 `workspace`。每次新会话 `pdb_start` / `pdb_restart` 都由桥分配全新一次性 `requestKey` 并拉起全新子进程重新 `boot`：桥不会把新会话发给已连入或已执行过会话的调试 worker，worker 进程内一旦 `start` 过（哪怕后来 `stop` 或目标已自然退出）也会拒绝再次 `start` 并结束进程。因此修改过的 `helper.py`、改过的项目包、以及上一次会话结束后新装进本项目的包组，在 `pdb_restart` 后都能被重新扫到。
  - **项目级包与原生库边界**：这个调试 worker 的 `siteRoots`/`nativeLoadRoots` 只包含当前项目桶目录（`~/.zcode/projects/<当前项目哈希>`），不会自动扫描其它项目桶的 `site-packages`，也不会通过审计钩子放行其它桶里的 `.so` 扩展模块；其它桶里的纯 Python 包不在自动路径中。项目共享库只预加载/软链当前项目桶，软链写进当前项目桶内本次启动专属的 `~/.zcode/projects/<桶哈希>/python-debug-libs/<启动 id>` 目录（在 ProjectCaches 可见的项目桶里），既不写也不读全局 `python-libs` 或公共 `python-libs-debug`（`LD_LIBRARY_PATH` 里也不含它们），同名 `lib*.so` 不会串到别的项目或上一会话。
  - **内置调试临时目录独立在本桶内**：内置调试 worker 的 `TMPDIR`（也就是 `tempfile.gettempdir()` 的默认目录）指向当前项目桶内的 `~/.zcode/projects/<桶哈希>/python-debug-tmp/<启动 id>`，不用 App 公共临时目录，脚本临时文件默认落在本桶本次启动目录下、不跨项目目录；普通 `python_run` 的 `TMPDIR` 仍是 App 原公共临时目录不变。worker 退出（含 `pdb_stop`、并发重复 `pdb_stop`、调试 MCP 连接离开）或启动失败时，宿主只清理该次启动自己的 `python-debug-libs/<启动 id>`、`python-debug-tmp/<启动 id>` 与独立配置（逐项 NOFOLLOW 删除、遇软链只删链接本身，不伤项目 `.so`/源码或别的会话目录）；清理后仍缺什么临时文件就按路径规则重新生成，不要把临时目录当持久产物或跨项目交接目录。
  - **边界不夸大**：上述隔离的是包搜索路径、原生模块加载名单、项目共享库软链目录、默认临时目录与解释器进程；Python 文件审计规则没有额外改成「禁止读本机其它项目目录」，不要手动往 `sys.path` 里塞别的项目路径去跨桶引包。worker 仍走同一套 `zcode_runner.boot` 审计钩子，禁 `ctypes`、子进程、Java 互调等规则与普通 `python_run` 一样不放宽；worker 自身有约 1 GiB（1048576 KB）RSS 看门狗和 30 分钟无操作空闲退出，异常退出只结束会话、不自动伪造恢复，下次 `start` 拉新 worker。同一时间内置 Python 调试桥只允许一个活跃调试 owner（别的调试 MCP 抢占会明确收到 `debug_busy`），但普通 `python_run` 不受影响。
- **目标与状态机**：`path` 只认当前工作区内普通 `.py` 的绝对真实路径（无 `..`、不经软链，Download 或其它项目的脚本先拷进工作区）。`args` 只传给脚本 `sys.argv[1:]`（适配器放在 `--` 之后，参数里的 `--workspace` 等不会改驱动配置）。`pdb_start` 后是 `ready`（尚未执行），先 `pdb_break(path, line)`（可执行行，无条件；注释/空行报错，最多 128 个）再首次 `pdb_continue`：启动并停在首个可执行行，再 `continue` 到断点。`step` 进入工作区内的 Python 函数（不展开库内部行）、`next` 越过、`finish` 到调用者；`step/next/finish` 只在 `stopped` 时可用。
- **只读查看与「执行目标代码」的区别**：「安全查看」指表达式读取本身不调用函数、不赋值、不 eval，也不触发自定义 `__repr__`/`__str__`/`__getattr__`/`__getattribute__`/property 或容器的 `__getitem__`；但 `pdb_continue` / `step` 本来就会运行你的目标程序，调试器不是阻止目标代码执行的保护壳。`pdb_locals` 只列非 `_` 开头的局部变量（最多 64 个）；`pdb_print` 支持变量名（locals→globals→builtins）、数据字段链和常量下标（`list/tuple/str/bytes` 的整数下标含负数、`dict` 的整数/字符串键），**不支持**切片、算术、比较、调用、赋值或 `_` 开头名称/属性。实例字段只读实例 `__dict__` 里已有的键（不读 property/类描述器）；模块可读模块字典已有字段。自定义对象、numpy/pandas 对象只给类型和 `<object id=...>` 摘要（不下标、不调 `.tolist()`）。每个容器最多展开 16 项、深度上限 4、字符串每条最多 2048 字符，并受每次结果总预算约束，超预算处标 `truncated: true`——大变量只截断显示，不会把会话撑死。
- **输出、stdin、超时与收尾**：目标 cwd 是当前工作区，Python `sys.stdin` 与进程真实 fd0 都指向 `/dev/null`（`input()` 直接 EOF）。`pdb_output` 增量读取并清空有界缓冲（stdout/stderr 各约 64 KiB，溢出丢最旧字节并返回 `droppedStdoutBytes`/`droppedStderrBytes`/`truncated`）。外置 driver 经 fd0 的专用复制通道收命令、fd3 回结果/事件，fd1/fd2 始终是目标输出。单次恢复等待默认 60 秒，`timeoutMs` 可调（1000–120000 毫秒，整数）；超时不杀目标，先 `pdb_state`/`pdb_output` 再决定继续或 `pdb_stop`。非 stop 工具执行中会立刻回「上一条操作还在进行」而不是排队；`pdb_stop` 随时可立即回收并杀进程组，`pdb_restart` 重放结构化断点（重放失败的项列在 `breakpointReplayErrors`）。MCP 服务超时 180 秒；外置调试不经 `cli_run`，没有 `cli_run` 的 600 秒总超时和运行期 RSS 看门狗，生命周期由上面的引擎 broker 与进程回收兜底。

## 常见用法

**读写的路径先看 `cwd`**：不写 `cwd` 时当前目录是 App 的主目录 `~`，**不是工作区**。下面用到工作区文件（或相对路径产物）
的例子都要带 `cwd`（`python_run(code=…, cwd="/…/工作区")`），否则文件会落在家目录里、不在项目里。路径不确定就把绝对路径写上。
**和外部（外置工具、你手里的命令）交接文件一律用工作区里的路径**：模型 shell 的 `$TMPDIR` 是 App 缓存、外置工具没权限；内置 Python 的 `$TMPDIR` 只在脚本内部用，别拿它当交接区。
最终成品要出文件卡片时调 `mcp__zcode_documents__present_file`（`paths` 数组）；它只收当前工作区内的文件，App 主目录和 Download 里的文件先按用户意图处理，不能越界交付。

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

# 快速 print 检查（要断点/单步/看栈用 zcode_pdb，不要在 python_run 里 import pdb）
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

- **产物放工作区**（`cwd` 指到工作区）：`.zcode/artifacts/<会话ID>/`（会话 ID 从上下文里拿；没有就放工作区下的普通文件），不要写下载目录。最终图要交给用户时，用 `present_file` 交付 `savefig` 的真实路径；中间预览不交。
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
