---
name: cli-python
description: "在手机上使用外置 Python 3.13（CLI 版 python / pip）以及和内置 python_run 冲突时怎么选：讲清两档切换规则、pip --user 项目级装包、HTTPS 证书校验、窄权限边界、内存注意、哪些包跑不了、开关关着或失败怎么回话。这份技能随外置 Python 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 Python，且任务涉及 Python 脚本、pip 装第三方包、requirements.txt 项目、或者拿不准该用内置 python_run 还是外置 Python 时使用。"
---

# 外置 Python（和内置 `python_run` 怎么分工）

手机上现在有**两套 Python 3.13**。你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了外置 Python（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 CPython 3.13.18（不升版，新能力另立新工具）。

**子项**：OCR（外置）和 LaTeX（外置）挂在「Python（外置）」卡片下，借本工具的 `bin/python3.13` 运行；必须先在「设置 → CLI」里装好并打开本工具，它们才能装、能跑。用法分别见 `cli-ocr` / `cli-latex`。

---

## 一、两套 Python 的区别

- **启动与库**：内置 `python_run` 用到才拉起、短脚本极快，自带 numpy / pandas / openpyxl / Pillow / requests / PyYAML / black / isort / sqlite3 和 4 个免 pip 项目包组（`py-data` / `py-pdf` / `py-db` / `py-office`），**没有 pip**；外置是官方 Linux 完整 CPython 3.13.18，**自带 pip**，能装清单外纯 Python 包与兼容 `aarch64` `glibc <= 2.31` 的预编译 wheel。
- **禁用与限制**：内置不能起子进程、不能用 `ctypes` / `multiprocessing` / `gc`，单次上限 **300 秒 / 约 1 GB**；外置可起子进程、可用 `ctypes`，`cli_run` 最长 **600 秒**，启动前过 45% 后台内存预算（预估 256 MB），`cli_run` 有 **1 GB** `VmRSS` 看门狗（终端直跑无运行期看门狗）。
- **文件权限**：内置是工作区 + Download（跟随权限设置）；外置**更窄**：仅当前工作区、工具自己的家、本项目依赖目录专属块（`py-ext`）、只读程序目录与 CA 证书目录，**绝不碰下载文件夹（Download）**。

内置能力与路由的权威说明在 `python-run`；日常小活先用内置。

---

## 二、冲突时怎么选：两档决策规则

动手前先看当前是哪一档（写在 `cli_list` / `cli_run` 的说明里；拿不准就调一次免确认的 `cli_list`）。**不要自己改开关或档位**。

1. **用户点名听用户的**：用户明确说用外置还是内置，照办；外置开关在会话中途被关掉，按第七节如实告知去「设置 → CLI」打开，**不要擅自换路子**。
2. **只跑一遍看输出的小活走内置 `python_run`**：算数、读中小 CSV / JSON / Excel、改少量图片、查 SQLite、格式化代码，直接用内置，不付外置冷启动开销。**要下断点、单步或看局部变量时走内置 MCP `zcode_pdb`**，按依赖选 runtime，不当作“反复跑小脚本”。
3. **内置明确做不到的，两档都用外置**：要装内置清单和 4 个项目包组里没有的第三方库（例如 `scipy`、`sympy`、领域专用 wheel）；按 `requirements.txt` 跑项目或包自带的命令行入口；需要在 shell 管道 / 批处理脚本里串 `python`；需要内置禁掉的能力（子进程、ctypes 等）。
4. **不只两套**：R / `.rds` 走 `cli-r`；`.m` / MATLAB / Octave 走 `cli-octave`；`.php` / `composer.json` 走 `cli-php`；`.csproj` / `.sln` / C# 走 `cli-dotnet`；图片格式与批量处理（内置图像工具和 Pillow 做不到的）走 `cli-imagemagick`。技能没出现就是没装，如实说，不要拿 Python 硬凑，也不要主动劝装。

- **省着用（默认）**：默认一律走内置 `python_run`；只有遇到上面第 3 条，或内置实际撞到 300 秒 / 1 GB 上限，才改用外置。
- **大活优先**：装包项目、预计要跑几分钟的数据处理或批处理、几百 MB 级大文件运算、一次性长脚本直接走外置；反复跑的小脚本和常规小活仍走内置。

两档只决定平时跑脚本先用哪套 Python；`zcode_pdb` 的 `runtime` 在 `pdb_start` 显式传入并整个会话固定，不随档位切换、不自动回退。

**两条防踩坑铁律**：不要重复装内置已有的大包（numpy / pandas / openpyxl / Pillow 和 `py-data` / `py-pdf` / `py-db` / `py-office` 内置都有）；同一条流水线别来回切（两套第三方包互相隔离，前一步在外置装包跑起来的后续继续用外置）。

---

## 外置 Python 的受控断点调试（zcode_pdb，runtime="external"）

外置 Python 已装且开着时，可用内置 MCP `zcode_pdb` 的 16 个 `pdb_*` 工具（全名前缀 `mcp__zcode_pdb__`），不进免确认清单、默认需要审批（选「始终允许」后由 App 权限设置决定，非每次强制弹窗）。它不是 `cli_run`、`zc-tool run` 或 `python -m pdb`；也不要直接手跑 `files/cli/python/zcode-debug/driver.py`（受管 helper 随 `python-support` 安装并由引擎启动补齐，只读）。

- `runtime` 必填 `builtin`（内置）或 `external`（外置），显式选择、不自动切换：外置未装、停用或关闭开关时 `external` 直接报错（请用户去「设置 → CLI」打开），不擅自退回内置；想用内置先征得同意。`cli-python` 随行技能消失不影响完整规则（常驻在 `python-run`）。
- 需要外置 pip `--user` 装进项目依赖区 `py-ext` 的第三方包、子进程或 `ctypes` 时用 `external`；只用内置清单包的纯 Python 脚本可用 `builtin`。两套第三方包隔离，不混 import（外置目标 cwd 是工作区，user site 由启动器按本项目 `py-ext` 配好）。
- 目标 `.py` 必须在当前工作区（无 `..`、不经软链，工作区由 `:engine` broker 按代理 `/proc` cwd 强核验，不回退 default）。目标守外置 Python 的窄权限规则（工作区、`py-ext`、自己家可写，工具目录只读，碰不到 Download、别的项目和别的工具家；输入文件先由模型拷进工作区）。
- 不经 `cli_run`：没有 `cli_run` 的 600 秒总超时和运行期 VmRSS 看门狗；有 broker 的进程组回收、全局并发与 RSS 预算、单次恢复 `timeoutMs`（默认 60 秒、1000–120000 毫秒整数，超时不杀目标）和 MCP 180 秒超时。代理退出/被杀或引擎退出时 broker 会杀调试进程组；外置 driver 的控制 stdin 管道断开（引擎死亡）或 `stop` 后也会停会话并立即结束自身进程组。目标 cwd 是工作区，`sys.stdin` 和真实 fd0 都是 `/dev/null`（`input()` EOF）。
- 控制与输出通道分离：命令走 fd0 复制出的非继承专用 fd，结果/事件走 fd3，目标 stdout/stderr 走 fd1/fd2 并由 `pdb_output` 增量拉取（每流约 64 KiB 有界缓冲，溢出计入 `dropped*Bytes`/`truncated`）。`pdb_start` 后是 `ready`；首次 `pdb_continue` 停首个可执行行。`pdb_print` 只支持变量名、已有数据字段和常量下标（整数含负数或字符串键；不支持切片/算术/调用/赋值/`_` 开头名称），numpy/pandas 对象只回类型和 id 摘要（`type` 加 `<object id=...>`，不能下标或调 `.tolist()`）。完整状态机、栈/源码/重启见 `python-run`。

---

## 三、怎么调用和装包

### 1. 两种跑法 + 脚本写法

```bash
python --version
python script.py
python -m pip --version
```

- `python`（以及 `zc_cli`）是交互 shell 里的函数，只在直接敲的命令里有。写进独立 `.sh` 脚本、构建系统，或在另一个工具里调用时，用统一入口 `zc-tool run`（模型 shell、`cli_run` 和工具进程的 `PATH` 都是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，脚本 / 构建系统仍写完整路径 `"$ZCODE_NATIVE_DIR/libzctool.so"`）：

  ```bash
  "$ZCODE_NATIVE_DIR/libzctool.so" run python script.py
  ```

  退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 Python 自己的退出码。`cli_run` 仍可用来指定 `timeoutMs`（默认 120 秒、上限 600 秒）：

  ```json
  { "name": "python", "args": ["-m", "pip", "--version"], "timeoutMs": 300000 }
  ```

  `cli_run` 不经 shell、不接 stdin、stdout / stderr 各截断 200 KB；路径尽量用绝对路径或工作区相对路径。
- **绝不要直接执行 `bin/pip` / `bin/pip3`**：安卓有 `/bin/sh`（`cli-r` / `cli-php` 真机都用），不是缺 shell；但 `bin/pip` 这种包装脚本不经统一入口、解释器路径和环境都对不上，一律写成 **`python -m pip …`**。

### 2. 装依赖：`--user` 自动落进项目依赖目录

shell 函数、`cli_run` 和 `zc-tool run` 都已经自动把 `PYTHONUSERBASE` 指到**本项目依赖目录**（`~/.zcode/projects/<哈希>/py-ext`，即 `$(zc_project_cache)/py-ext`），并默认设了 `PIP_NO_CACHE_DIR=1`。因此装包统一用 **`--user`**，装完直接 `import`，**不需要自己配 `PYTHONPATH`**：

```bash
python -m pip install --user --only-binary=:all: <包名>
python script.py
```

- **必须带 `--user`**：装进当前项目的 `py-ext`，和 `node_modules`、`py-*` 包组等一起在「设置 → 项目管理 → 项目依赖」里统一看占用、一键清理（不带 `--user` 会试图写只读程序目录而被拒）。
- **必须加 `--only-binary=:all:`**：手机上装不了需要现场编译的源码包；没有合适预编译 wheel 时立刻失败说清原因，而不是傻等编译报错。
- **不要往工作区里建 `venv` / 塞上千个依赖文件**，也不要往 `files/cli-home/python` 里囤项目包。
- **临时文件放当前工作区**（建议 `.zcode/artifacts/`），用完立刻删；不要用模型 shell 的 `$TMPDIR` 交接（那是 App 缓存，外置工具没权限）。Python 进程内部的 `tempfile` 会落在工具自己的家。

### 3. HTTPS 与公共 CA 证书

- 启动器已自动设置 `SSL_CERT_FILE` 和 `REQUESTS_CA_BUNDLE`，指向引擎内置的公共 CA 根证书包（`cli-certs/cacert.pem`）。
- 标准库 `urllib`、`ssl` 以及 `requests`、`pip` 发起 HTTPS 请求都能正常完成证书校验。
- **严禁关闭 TLS 证书校验**（不设 `verify=False`、不改用 `ssl._create_unverified_context`）：遇到证书错误如实告诉用户。

---

## 四、子进程、内置命令与转递

- 外置 Python 可以正常起子进程（`subprocess`），但**安卓系统的程序**（`/system/bin/` 下的 `sh`、`cat`、`ls`、`touch` 等 bionic 程序）跑的是**整机护栏**，不是这个工具的窄权限——它们能读写 App 目录和下载文件夹等更宽的范围（不是「没有护栏」）。所以**永远不要**用它们去读工具的家、引擎目录、下载文件夹、别的项目或 App 凭据；读文件用 Python 自己的 `open()`（受窄护栏保护）。
- **工具里要用内置命令**：`builtin` 只放行第一批十个 `make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`。工具进程 `PATH` 里虽能看到 `files/bin` 的命令，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，`builtin` 也不是自动拦截器；不要用 `builtin` 调白名单之外的，要调内置命令必须显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`。内置子进程跑的是整机护栏；白名单不是隔离。
- **其余一律走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）在工具里**不要直接调名字**（会失败），也不要用 `builtin`（不提供）。走转递：输入、中间产物、输出一律放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的会失败（如源码包构建时 `pip` 自己调编译器、脚本里起 `bash` / `cc`），如实说「改成模型分步做」。

### 与 Pandoc 的工作区文件交接：Python 清洗 → Pandoc / 反向 `gfm`

外置 `python` 和 Pandoc（外置）都已装并开启时，数据清洗与文档互转由**模型分步调用**、只交接**当前工作区普通文件**，**没有自动桥**（Pandoc 参数见 `cli-pandoc`；内置 `python_run` 的分工与用法以 `python-run` 技能为准）：

- **Python 清洗 → Pandoc**：先用 `cli_run` 调 `{"name":"python","args":["clean.py"],"timeoutMs":300000}`，让工作区里的 `clean.py` 把 CSV / JSON 等清洗汇总成 `.zcode/artifacts/handoff/summary.md`（只用标准库或本项目 `py-ext` 里已有的库，**不自动 `pip install` 新包、不假设未装的库存在**）；再由模型单独 `cli_run` 调 `{"name":"pandoc","args":[".zcode/artifacts/handoff/summary.md","-o",".zcode/artifacts/handoff/summary.docx"],"timeoutMs":300000}` 转出 docx（或改 `-t html` / `-o summary.html`）。
- **反向 `gfm` → Python 后处理**：先由模型单独 `cli_run` 调 `{"name":"pandoc","args":["输入.docx","-t","gfm","-o",".zcode/artifacts/handoff/from-docx.md"],"timeoutMs":300000}`（Pandoc 读 docx / epub / odt 等，读不了 doc / ppt / pptx），再用 `cli_run` 调 `{"name":"python","args":["post.py"],"timeoutMs":300000}` 让脚本读 `from-docx.md` 做文本统计或批量改写、写回工作区结果文件（需要时再单独交 Pandoc 转出）。

交接路径都放在当前工作区显式目录（先 `mkdir -p .zcode/artifacts/handoff`），两边共用工作区读写权限，**不要**用各自的 `$TMPDIR`、工具家或 `Download` 交接。`python` 与 `pandoc` 由模型分步调用，**禁止**让 Pandoc 用外部 `--filter` 或 Lua `os.execute` / `io.popen` / `pandoc.pipe` 去调 Python（模型规则：这些接口在 Pandoc 工具链全部禁用，代码未硬阻断）。Pandoc 未装或未开启时如实说明，**不自动安装、不主动劝装**。

---

## 五、用 `cc python` 给 Python 编 C 库

外置 Python **调不了编译器**，但可以用统一入口 `cc` 编一个**纯 C** 共享库再交给 `ctypes` 加载（产物零依赖、无解释器，glibc 符号由 Python 宿主提供）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" cc python add.c -o lib/add.so
```

```python
import ctypes
lib = ctypes.CDLL("lib/add.so")   # 工作区里的相对/绝对路径
print(lib.add(2, 3))
```

- `cc python` 自动带上 Python 3.13 的头目录（需要 `Python.h` 时可用）和 glibc 头；只收 `.c` / `.i` / `.o` / `.a`，拒绝 C++ 后缀和 `-l` / `-Wl,` / `@file` / `-B` / `-shared`；`-o` 必须是工作区里的相对 `.so` 路径。
- **不能拿 `cc` 当工具内部的编译器**：`pip` 装源码包、`R CMD SHLIB` 之类都不行（工具的窄权限读不到引擎工具链），只能装预编译 wheel 或用 `cc python` 手工编好再 `ctypes` 加载。

---

## 六、常驻本地服务用 `cli_serve`

`python -m http.server`、Flask 开发服务器这类常驻服务**不要拿 `cli_run` 跑**（它等进程退出，会撞 600 秒上限），也不要用 `nohup … &`（对 shell 函数不成立）。用模型工具 `cli_serve` / `cli_stop` / `cli_services`（前两个需要用户确认）：

- 只支持 `php` / `python`；必须显式给端口（1024–65535）并绑 `127.0.0.1`（垫片不解析 `localhost`，`0.0.0.0` 会被拒）；例如 `args: ["-m", "http.server", "8000", "--bind", "127.0.0.1"]`。
- 拒绝 `--reload` / `watch` / `--debug` 这类会自己起子进程的开关；不套 600 秒超时，启动后看门狗和 45% 内存预算照旧。日志在 `<工作区>/.zcode/artifacts/cli-serve/<id>.log`，停止要用 `cli_services` 给的 id 调 `cli_stop`。

---

## 七、权限边界、下载文件夹与内存

- **窄权限**：外置 Python 只能读写当前工作区、工具自己的家、本项目 `py-ext`；只读自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录。即使「文件访问范围」开了「整个存储」，外置工具仍走窄规则。**绝不让它直接读写 Download**；输入先拷进工作区，最终成品用 `present_file` 出卡，白名单外文件直接给路径；用户明确要求时再单独搬运。通用规则见 `cli`。
- **设备建议**：适合 **12 GB 内存及以上的手机**。启动前过 45% 后台内存预算（按 256 MB 预估留量，不够退出码 126）；`cli_run` 有 **1 GB** 运行期看门狗（退出码 125），终端直跑没有看门狗。**一次只跑一个大活**（别和媒体、ffmpeg、大编译、R / Octave 大计算同时跑——共用 45% 预算）。大文件分块读、大图画完立刻 `plt.close(fig)`。
- **时区**：1.7.2 起跟设备时区走（启动器设了 `TZ`、`TZDIR`、`PYTHONTZPATH`）；`time.localtime()`、`datetime.now()` 是本地时间，`zoneinfo.ZoneInfo("Asia/Shanghai")` 可用（真机验证），不需要按 UTC 处理。

---

## 八、哪些装不了 / 跑不了（如实说，不要硬试）

1. **需要现场编译 C / C++ / Rust / Fortran 源码的包**（PyPI 没有 `aarch64` Linux 预编译 wheel）：外置 Python 不带编译器链，且未预装 `setuptools` / `wheel`，**装不了**。
2. **要求高于 `GLIBC_2.31` 的轮子**（如 `manylinux_2_34+`）或 `x86_64` / Windows / macOS 专用轮子：**装不了 / 跑不了**。
3. **依赖桌面图形库和窗口的包**：`tkinter`（无 X11）、PyQt / PySide / wxPython / GTK、`opencv-python` 非 headless 版、OpenGL/GLX。画图只能用无头后端 `matplotlib.use("Agg")` + `savefig()`。
4. **依赖 GPU / CUDA / NPU 加速的包**：手机无对应环境，跑不了。
5. **依赖 `/dev/shm` 的共享内存和信号量**：安卓没有 `/dev/shm`，`multiprocessing.shared_memory` 和带锁的 `multiprocessing` 部件（`Lock` / `Event` / `Value` / `Array` / `Queue` / `Pool`）不可用；要并行就开几个独立进程（`subprocess`，或 `multiprocessing.Process` + `Pipe`，后者实测可用）。

更多包兼容性和报错细节见 `references/errors-and-packages.md`。

---

## 九、遇到失败怎么回话（本工具专属）

通用退出码 125 / 126 / 127 / 124 / 125 和证书、权限、超时、内存预算的通用回话见 `cli`。下面是本工具专属的：

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 提示已停用（退出码 126） | 用户在「设置 → CLI」关了外置 Python | 如实告知当前不可用，请用户去「设置 → CLI」打开开关；**不要换路子绕过**（内置能先替着做时先征求同意） |
| `No matching distribution found` / 缺 `gcc`、`rust` | 该包没有适配 `aarch64` Linux `glibc <= 2.31` 的预编译 wheel | 如实说明需要现场编译源码、装不了；不要硬编，给纯 Python 替代库或建议在电脑 / NAS 上跑 |
| `ImportError: libX11.so.6` / `libGL.so.1` / `libglib-2.0.so.0` | 包依赖手机没有的桌面图形库 | 如实说明（`opencv-python` 可改试 `opencv-python-headless`，其余如实说不支持） |
| `version 'GLIBC_2.3x' not found` | 轮子要求高于本环境的 2.31 | 说明系统库版本太新；可试 `manylinux_2_28` 旧版，没有就如实说跑不了 |
| `CERTIFICATE_VERIFY_FAILED` / TLS 报错 | 站点证书过期、自签名、代理或系统时间异常（根证书已由 `SSL_CERT_FILE` / `REQUESTS_CA_BUNDLE` 提供） | **严禁关闭证书校验**；把原文告诉用户确认站点或网络环境 |
| `PermissionError`（碰了 Download、别的项目或引擎目录） | 被窄护栏拦下，或 `pip install` 漏加 `--user` 写了只读程序目录 | 绝不绕过；漏 `--user` 就补上；下载文件夹文件先搬进工作区；受保护目录照实说不允许访问 |
