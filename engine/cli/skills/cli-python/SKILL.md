---
name: cli-python
description: "在手机上使用外置 Python 3.13（CLI 版 python / pip）以及和内置 python_run 冲突时怎么选：讲清两档切换规则、pip --user 项目级装包、HTTPS 证书校验、窄权限边界、内存注意、哪些包跑不了、开关关着或失败怎么回话。这份技能随外置 Python 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 Python，且任务涉及 Python 脚本、pip 装第三方包、requirements.txt 项目、或者拿不准该用内置 python_run 还是外置 Python 时使用。"
---

# 外置 Python（和内置 `python_run` 怎么分工）

手机上现在有**两套 Python 3.13**。你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了外置 Python（没装这个工具时不存在；**开关关掉时也不出现**；卸载工具后消失）。

**权限边界先记住**：外置 Python 的安装、卸载、开关和换档**全由用户在「设置 → CLI」里做**，你没有安装、卸载或改设置的工具。开关关掉以后，模型和用户终端都不能用它。

---

## 一、两套 Python 的区别

| 维度 | 内置 Python（`python_run`） | 外置 Python（CLI `python`） |
|---|---|---|
| 启动方式 | 用到时才拉起（平时不保活），起来以后短脚本极快 | 每次调用经启动器冷启动，反复跑小脚本明显更慢 |
| 自带库与装包 | 自带 numpy / pandas / openpyxl / Pillow / requests / PyYAML / black / isort / sqlite3，外加 4 个免 pip 项目包组（`py-data`/`py-pdf`/`py-db`/`py-office`）；**没有 pip** | 官方 Linux 完整 CPython 3.13.18，**自带 pip**，可装清单外纯 Python 包与兼容 `aarch64` `glibc <= 2.31` 的预编译 wheel |
| 禁用与限制 | 不能起子进程；不能用 `ctypes`、`multiprocessing`、`gc`；单次上限 **300 秒 / 约 1 GB** 内存（有进程保险丝） | 可在命令行/管道/脚本里组合；可起子进程；`cli_run` 最长 **600 秒**；启动前过 45% 后台内存预算检查（预估 256 MB），`cli_run` 有 **1 GB** `VmRSS` 看门狗（终端直跑无运行期看门狗） |
| 文件权限 | 工作区 + Download（跟随权限设置） | **更窄**：仅当前工作区、自己家、本项目依赖目录专属块（`py-ext`）、自己程序目录（只读）、CA 证书目录与系统只读；**绝不碰下载文件夹（Download）** |

---

## 二、冲突时怎么选：两档决策规则

动手前先看当前是哪一档（写在工具表里 `cli_list` / `cli_run` 的说明里；拿不准就调一次免确认的 `cli_list` 确认）。**不要自己改开关或档位**，也不要跳过检查去猜。

### 三条不变的底线（两档都遵守）

1. **用户点名听用户的**：用户明确说「用外置 Python」或「用内置 Python」，照办；若外置开关在会话中途被用户关掉了，按第六节如实告知去「设置 → CLI」打开开关，**不要擅自换路子**。
2. **小活永远走内置 `python_run`**：算个数、读中小 CSV / JSON / Excel、改少量图片、查 SQLite、格式化代码、反复调试的短脚本（预计 1 分钟内跑完且内置库够用），两档都用内置 `python_run`，不要白白付冷启动开销。
3. **内置明确做不到的，两档都用外置**：
   - 需要 `pip` 装内置清单和 4 个项目包组里没有的第三方库（例如 `scipy`、`sympy`、特定领域的纯 Python 或兼容 wheel 库）；
   - 按 `requirements.txt` 装依赖、跑完整 Python 项目或第三方包自带的命令行入口；
   - 需要在 shell 管道、批处理脚本里直接串 `python`；
   - 需要内置禁掉的能力（子进程调用等）。
4. **不只两套**：用户点名 R、给的是 R 脚本或 `.rds` / `.RData` 走 `cli-r`；`.m` 脚本、点名 MATLAB / Octave 走 `cli-octave`（只算不画，图回到 matplotlib）；用户点名 PHP、给的是 `.php` 脚本或 `composer.json` 项目走 `cli-php`；`.csproj` / `.sln` / 点名 C# 走 `cli-dotnet`；图片的格式 / 批量处理（内置图像工具和 Pillow 做不到的）走 `cli-imagemagick`。这些技能没出现就是没装，如实说，不要拿 Python 硬凑，也不要主动劝装。

### 两档的区别（只在「内置勉强能做但偏重的活」上分叉）

- **省着用（默认）**：默认一律走内置 `python_run`。只有遇到上面第 3 条（内置明确做不到），或者内置实际撞到 300 秒超时 / 1 GB 内存上限，才改用外置。
- **大活优先**：装包项目、预计要跑**几分钟**的数据处理或批处理、几百 MB 级大文件运算、一次性长脚本，**直接走外置**，不必先在内置里试错；反复跑的小脚本和常规小活仍走内置 `python_run`。

### 两条防踩坑铁律

- **不要重复装内置已经有的大包**：内置已经带着 numpy / pandas / openpyxl / Pillow 和 `py-data`（matplotlib）/ `py-pdf` / `py-db` / `py-office`，小活别去外置 `pip install` 占磁盘；只有任务确定走外置且确实需要时再装。
- **同一条流水线别来回切**：两套环境的第三方包互相隔离；前一步已经在外置装包跑起来的流程，后续依赖这些包的步骤继续用外置，不要中途切回内置。

### 常见场景对照表

| 场景 | 省着用（默认） | 大活优先 |
|---|---|---|
| 简单计算、正则、中小 CSV / JSON / Excel、SQLite、少量改图、代码格式化 | 内置 `python_run` | 内置 `python_run` |
| 画常规图表（matplotlib）、处理 PDF、改 Word / PPT、连 MySQL / PG / Redis | 内置 `python_run` + `zc_dep_ensure` | 内置 `python_run` + `zc_dep_ensure` |
| 需要 `scipy` 等清单外库、按 `requirements.txt` 跑项目、shell 管道串联 | **外置 Python** | **外置 Python** |
| 内置库也能做，但预计要跑几分钟、大表批处理或接近 1 GB 内存的长脚本 | 先用内置 `python_run`，真撞上限再切外置 | **外置 Python** |
| 用户自己在内置终端里交互跑 Python / 跑项目命令 | **外置 Python**（开关开着时） | **外置 Python**（开关开着时） |
| 需要操作下载文件夹（`Download`）里的文件 | 内置 `python_run`；若必须外置，由你先把文件搬进工作区再跑 | 同左（外置绝不直接碰下载文件夹） |

---

## 三、怎么调用和装包

### 1. 两种跑法

- **命令行直接写**（推荐，支持当前目录、相对路径、管道与项目依赖环境）：
  ```bash
  python --version
  python script.py
  python -m pip --version
  ```
  - `python`（以及 `zc_cli`）是交互 shell 里的函数，只在直接敲的命令里有；写进独立 `.sh` 脚本文件再用 `bash` 执行时不可用，改用 `cli_run`。
  - **绝不要直接执行 `bin/pip` / `bin/pip3`**：包里的 `pip` 包装脚本首行是 `#!/bin/sh`（安卓上没有 `/bin/sh`），必须一律写成 **`python -m pip …`**。
- **用 `cli_run` 调**（需要指定 `timeoutMs`，默认 120 秒、上限 600 秒）：
  ```json
  { "name": "python", "args": ["-m", "pip", "--version"], "timeoutMs": 300000 }
  ```
  注意：`cli_run` 不经 shell、不接 stdin、stdout/stderr 各截断 200 KB；路径尽量用绝对路径。

### 2. 装依赖的规矩（`--user` 自动落进项目依赖目录）

shell 函数和 `cli_run` 已经自动把 `PYTHONUSERBASE` 指到**本项目依赖目录**（`~/.zcode/projects/<哈希>/py-ext`，即 `$(zc_project_cache)/py-ext`），并默认设了 `PIP_NO_CACHE_DIR=1`（不留 pip 下载缓存）。因此装包统一用 **`--user`**，装完直接 `import`，**不需要自己配 `PYTHONPATH`**：

```bash
python -m pip install --user --only-binary=:all: <包名>
python script.py
```

- **必须带 `--user`**：装进当前项目的 `py-ext` 目录，和 `node_modules`、`py-*` 包组、JDK、Go 缓存一起在「设置 → 项目管理 → 项目依赖」里统一看占用、一键清理（不带 `--user` 会试图写只读程序目录而被拒）。
- **必须加 `--only-binary=:all:`**：手机上装不了需要现场编译的源码包，加上它能在没有合适预编译轮子时立刻失败说清原因，而不是傻等编译报错。
- **绝不要直接执行 `bin/pip` / `bin/pip3`**（安卓没有 `/bin/sh`），始终用 `python -m pip …`；`PIP_NO_CACHE_DIR=1` 已默认生效，不囤 `.whl` 缓存。
- **不要往工作区里建 `venv` / 塞上千个依赖文件**（会刷屏项目搜索），也不要往 `files/cli-home/python` 里囤项目包。
- **中间临时文件用 `$TMPDIR`**（启动器已指到该工具专属临时目录），用完顺手删，不要堆积。

### 3. HTTPS 与公共 CA 证书

- 启动器已自动设置 `SSL_CERT_FILE` 和 `REQUESTS_CA_BUNDLE`，指向引擎内置的公共 CA 根证书包（`cli-certs/cacert.pem`）。
- 标准库 `urllib`、`ssl` 以及 `requests`、`pip` 发起 HTTPS 请求都能正常完成证书校验。
- **严禁关闭 TLS 证书校验**（不设 `verify=False`、不改用 `ssl._create_unverified_context`）：如果遇到证书错误，如实告诉用户。

---

### 0. 子进程里的系统命令（先看这一条）

外置 Python 可以正常起子进程（`subprocess`），但**安卓系统的程序**（`/system/bin/` 下的 `sh`、`cat`、`ls`、`touch` 等 bionic 程序）里加载不了外置工具那一层护栏：

- 它们**写 `$TMPDIR` 会被文件权限拒掉**（更严，不是放开）——临时文件请用 `tempfile`，不要用 `sh -c "echo … > $TMPDIR/…"`。
- 它们**读文件不受那一层管**——所以**永远不要**用它们去读工具家、引擎目录、下载文件夹或别的项目；要读文件用 Python 自己的 `open()`，护栏会拦住并给出原因。
- 它们跑 `ls`、`cat` 读**当前工作区**里的文件是可以的（正常用法）。

## 四、权限边界、下载文件夹与内存规划

### 1. 文件边界与下载文件夹

- 外置 Python 只能读写：**当前工作区**、**工具自己的家**、**本项目依赖目录中属于它的 `py-ext`**；只能只读：自己的程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录（`/system`、`/proc` 等）。即使「文件访问范围」开了「整个存储」，外置工具仍走窄规则。
- **严禁让外置 Python 直接读写下载文件夹（`Download`）**，也看不到其他项目、App 配置与凭据、引擎、日志、其他工具的家。
- **需要用下载文件夹里的输入，或把产物放到下载文件夹时**：
  1. 读输入：你先用正常文件操作把输入拷进当前工作区，再交给外置 Python 处理；
  2. 交产物：外置 Python 先把产物写进当前工作区（如 `.zcode/artifacts/<会话ID>/` 或项目目录），你把路径写进回话做成产物卡片（用户可以直接点「存到下载文件夹」）；只有用户明确要求你放进下载文件夹时，再由你单独把成品搬过去。

### 2. 时区

- **时区**：1.7.2 起跟设备时区走（启动器设了 `TZ`、`TZDIR`、`PYTHONTZPATH`）；`time.tzname`、`time.localtime()`、`datetime.now()` 是本地时间，`zoneinfo.ZoneInfo("Asia/Shanghai")` 可用（已真机验证）。不再需要按 UTC 处理或自己加偏移。

### 3. 内存保护与注意

- **设备建议**：适合 **12 GB 内存及以上的手机**；内存小的手机跑大表或重科学计算容易吃紧。
- **已有保护**：启动前会过 **45% 后台内存预算检查**（按 256 MB 预估留量，不够会拒启，退出码 126）；通过 `cli_run` 执行时有每秒看 `VmRSS` 的看门狗，超过 **1 GB** 硬上限会自动停止进程组并返回中文提示。注意：直接在终端/命令行里跑没有 `cli_run` 看门狗，一次把超大表全载入内存仍可能被安卓系统直接杀掉甚至连累引擎进程。
- **真机实测常驻内存参考**：空载约 **12.5 MB**、`import numpy` 约 **30.6 MB**、`import pandas` 约 **69.6 MB**、`import matplotlib` 并出图约 **70.2 MB**、`import scipy` 约 **92.1 MB**。
- **规矩**：大文件分块读（`chunksize`）、大图画完立刻 `plt.close(fig)`；**一次只跑一个大活**：外置 Python 的大计算，不要和内置 `python_run` / `:media` 的重活、外置 `ffmpeg` 软编、外置 Rust / JDK / Dart / C# 的大编译、外置 Python / R / Octave 的大计算、外置 ImageMagick 的批量大图处理同时跑——它们共用 45% 的后台内存预算，撞上了是被拒启（126）或被看门狗停掉（125）。

---

## 五、哪些装不了 / 跑不了（如实说，不要硬试）

1. **需要现场编译 C / C++ / Rust / Fortran 源码的包**（PyPI 没有 `aarch64` Linux 预编译 wheel、只有 `.tar.gz` 源码包）：外置 Python 环境不带面向 glibc 2.31 的编译器链，且未预装 `setuptools`/`wheel`，**装不了**。
2. **要求高于 `GLIBC_2.31` 的轮子**（例如 `manylinux_2_34+`）或 `x86_64` / Windows / macOS 专用轮子：**装不了 / 跑不了**。
3. **依赖桌面图形库和窗口的包**：`tkinter`（无 X11）、PyQt / PySide / wxPython / GTK、`opencv-python` 非 headless 版、OpenGL/GLX（宿主刻意不带 X11/OpenGL/GLib 桌面库）。画图用 `matplotlib` 时只能用无头后端 `matplotlib.use("Agg")` + `savefig()`，不能 `plt.show()`。
4. **依赖 GPU / CUDA / NPU 加速的包**（如 PyTorch CUDA 版、TensorRT）：手机无对应环境，跑不了。
5. **依赖 `/dev/shm` 的共享内存和信号量**：安卓没有 `/dev/shm`，glibc 的命名信号量建不出来（2026-12-16 真机实测）。不可用的有 `multiprocessing.shared_memory` / `_posixshmem`，以及**所有带锁的 `multiprocessing` 部件**——`Lock`、`RLock`、`Semaphore`、`Event`、`Value`、`Array`、`Queue`、`Pool`（报 `PermissionError: [Errno 13]` 或 `FileNotFoundError: '/dev/shm'`）。要并行就开几个独立进程各跑各的（`subprocess`，或脚本里用 `multiprocessing.Process` + `Pipe`，这一种实测可用）。

更多报错细节与常见包兼容性核查，见 `references/errors-and-packages.md`。

### 能起监听服务（1.6.9 起）

`python -m http.server`、Flask 开发服务器绑 `127.0.0.1` 能起来（1.6.9 修了垫片的 `getaddrinfo`，`bind(("", 端口))` / `bind(("127.0.0.1", 端口))` 都行；这是配合内置浏览器看本地页面用的）。**不要拿 `cli_run` 跑常驻服务**：它等进程退出，会撞 600 秒上限。要起就 `nohup … > 日志 2>&1 &` 放后台，从日志读端口；要停：按端口或命令行找进程杀（`kill $!` 杀的是子 shell，会留孤儿）。

---

## 六、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 开关已关 / 返回提示「已停用」（退出码 126） | 用户在「设置 → CLI」里把外置 Python 关掉了（例如会话中途被关） | 如实告诉用户外置 Python 当前是关闭状态（模型和终端都不能用），请去「设置 → CLI」打开开关后再试，**不要自行绕过或擅自换路子**（若内置 `python_run` 能先替着做，先征求用户同意再改用） |
| `No matching distribution found` / 需要源码编译 / 缺 `gcc`、`rust` | 该包没有适配 `aarch64` Linux `glibc <= 2.31` 的预编译 wheel | 如实说明这个包需要现场编译源码、手机上的外置 Python 装不了；不要反复换命令硬编，给出纯 Python 替代库或建议在电脑/NAS 上跑 |
| `ImportError: libX11.so.6` / `libGL.so.1` / `libglib-2.0.so.0` 等 | 包依赖手机上没有的桌面图形库 | 如实说明缺少桌面图形库（例如 `opencv-python` 可改试 `opencv-python-headless`，其余如实告知不支持） |
| `version 'GLIBC_2.3x' not found` | 轮子要求的 glibc 高于本环境的 2.31 | 如实说明该版本轮子系统库版本太新；可试装一个支持 `manylinux_2_28` 的旧版本，没有就如实说跑不了 |
| `CERTIFICATE_VERIFY_FAILED` / TLS 证书报错 | 目标站点证书过期、自签名，或网络代理/系统时间异常（公共 CA 根证书已通过 `SSL_CERT_FILE` / `REQUESTS_CA_BUNDLE` 提供） | **严禁关闭证书校验**（不设 `verify=False` 或跳过校验）；把报错原文如实告诉用户确认站点或网络环境 |
| `PermissionError` / `FileNotFoundError`（碰了 Download、其他项目或引擎目录） | 被外置工具窄护栏拦下，或 `pip install` 漏加 `--user` 试图写只读程序目录 | 绝不绕过；装包漏 `--user` 就补上 `--user`；下载文件夹文件按第四节先搬进工作区；受保护/秘密目录照实告知不允许访问 |
| 退出码 126 且 stderr 有启动器提示，或返回被信号终止（如看门狗超 1 GB） | 后台内存超 45% 预算被启动器拒启，或运行期超 1 GB 硬上限被看门狗/系统杀掉 | 把退出码/信号和报错原文如实告诉用户；若是预算不足或内存超限，建议等其他重任务结束、拆小批次、减少单次内存占用 |
| 未装外置 Python（理论上没装或开关关着时不会看到本技能） | 工具已被删或损坏 | 告知用户到「设置 → CLI」里点开「Python（外置）」查看介绍并安装（装好不用重启；你没有安装工具） |
