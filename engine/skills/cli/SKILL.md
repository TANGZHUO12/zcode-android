---
name: cli
description: 在这台手机上使用官方 Linux（glibc）命令行扩展工具（清单有 libtv、Python 外置、ffmpeg、curl、Rust 外置、JDK 外置、Dart 外置、R工程、科学计算 Octave、PHP 外置、ImageMagick（外置）、C#（外置） 十二个）。讲清模型只有 cli_list 和 cli_run（管理动作全在「设置 → CLI」由用户做）、两种跑法、窄权限边界（绝不碰 Download）、以及没装或开关停用时怎么回话。要查或跑外置命令行工具时先看这一份。
---

# CLI 扩展工具（通用规矩）

这台手机可以按需安装**官方 Linux 版（glibc）**命令行工具，经启动器（`libzccli.so`）带着护栏运行。

**控制权全在用户手里**：安装、更新、删除、开关以及使用方式（档位）**都在「设置 → CLI」里由用户自己管**。你**没有**安装、删除、开关或换档的工具——你手里只有两个 MCP 工具：

- `cli_list`：查看已装工具（含开关和档位）以及清单里还能装的工具（只读，免确认）。
- `cli_run`：运行一次已装且开着的工具（需用户确认）。

**不主动劝装**：手头的活如果内置 Python（`python_run` + 四个项目包组）或内置 15 个媒体工具本来就能办好，直接用内置工具办完，**不要**主动劝用户去装外置工具。

## 清单里有什么（以及随行技能）

清单是精选目录，目前有十二个官方 Linux（glibc，arm64）工具：

- **`libtv`**：LibTV 命令行（画布、节点、生成图片 / 视频、下载产物；需要登录；只配开关，无档位）。
- **`python`**（界面名「Python（外置）」）：官方 Linux 版 CPython 3.13，自带 `pip`，按项目把第三方包装进本项目依赖目录；不用登录；带两档（默认「省着用」/「大活优先」）。
- **`ffmpeg`**：官方 Linux GPL 版 FFmpeg 9.1（只装 `ffmpeg` 单程序，不含 `ffprobe` / `ffplay`）；不用登录；带两档（默认「省着用」/「大活优先」）。
- **`curl`**：Debian 11 官方包重打包的完整 curl 7.74.0（HTTP / HTTPS 客户端：上传、断点续传、带 cookie、看响应头）；不用登录；只配开关，无档位；没装或停用时，命令行里的 `curl` 回落到系统自带的那个（有的手机没有）。
- **`rust`**（界面名「Rust（外置）」）：官方 Rust 1.100.1 工具链（`rustc` / `cargo` / 标准库），装好约 500 MB、建议 12 GB 内存及以上的手机；不用登录；只配开关，无档位；它编出来的程序可以在当前工作区里直接运行（`cargo run` / `cargo test`）。
- **`jdk`**（界面名「JDK（外置）」）：完整版 OpenJDK 21.0.13.1 LTS（Temurin / Adoptium，`javac` / `jar` / `javap` / `javadoc` / `jlink` / `jmod` / `jshell` 全套都在），下载约 196 MB、装好约 346 MB，建议 12 GB 内存及以上的手机；不用登录；带两档（默认「省着用」/「大活优先」，两档只是给你选 JDK 的建议，不改权限也不改参数）。主入口 `jdk` 就是 `bin/java`（`jdk -version`、`jdk Hello`、`jdk -jar app.jar`），其余工具各有一个带前缀的入口：`jdk-javac`、`jdk-jar`、`jdk-javap`、`jdk-javadoc`、`jdk-jmod`、`jdk-jlink`、`jdk-keytool`、`jdk-jshell`。
- **`dart`**（界面名「Dart（外置）」）：官方 Dart SDK 3.13.7（版本钉死：Dart 3.14 起要 glibc 2.32–2.34，在这台手机上加载不了），`run` / `compile` / `pub` / `analyze` / `test` 这些子命令都在 `dart` 这一个入口里（写成 `dart <子命令>`）；下载约 226 MB、装好约 644 MB，建议 12 GB 内存及以上的手机；不用登录；只配开关，无档位；pub 源由启动器设成国内镜像（模型改不了），工具的 PATH 里没有 `git`；它编出来的程序（`dart compile exe`）要在当前工作区里、经启动器运行。
- **`r`**（界面名「R工程」）：CRAN 给 Debian 11 编的 R 4.5.1（统计计算、数据处理、建模、出图），预装 base 和 15 个推荐包，**装不了新的 CRAN 包**（没有编译器）；下载约 86 MB、装好约 146 MB；建议 8 GB 内存及以上的手机；不用登录；只配开关，无档位；没有显示服务器开不了窗口，图用 `png()` / `svg()` / `pdf()`（要中文的 PDF 用 `cairo_pdf()`）存到当前工作区，图里的中文直接能显示；`system()` 能起外部命令，但子进程只有整机护栏、没有这个工具的窄权限。两个入口：`r`（就是 R 本体，后面全是 R 自己的参数）和 `r-script`（`R --slave --no-echo -f`，脚本后面要带参数得写 `--args`）。
- **`octave`**（界面名「科学计算」）：GNU Octave 6.2.0（**不是 MATLAB，是开源的那个**，语法和 MATLAB 高度兼容；Debian 11 官方包），只做数值计算（矩阵、线性方程、FFT、拟合、常微分方程、线性规划、凸包 / 三角化）；**不能画图**，要图把结果用 `csvwrite` 存成 CSV，交给内置 Python 的 matplotlib；装不了 Octave 的扩展包（没有 `linprog`，线性规划用 `glpk`）；`system()` / `unix()` / `popen()` 能用，但子进程只有整机护栏、没有这个工具的窄权限；下载约 40 MB、装好约 112 MB；建议 8 GB 内存及以上的手机；不用登录；只配开关，无档位；没有项目依赖目录；一个入口 `octave`（就是 `octave-cli`，写成 `octave 脚本.m` 或 `octave --eval "…"`）。
- **`php`**（界面名「PHP（外置）」）：PHP 8.4.29（Debian 13 官方包，命令行 `php`；用第二套 glibc 2.41），带 29 个扩展（含 curl / sqlite3 / gd / intl / zip 等）；没有 fpm / apache / pear / pecl / mysqli，不能用 `mail()` / System V IPC / FFI；没有编译器、不会编译、没有项目依赖目录；下载约 35 MB、装好约 111 MB；建议 8 GB 内存及以上的手机；不用登录；只配开关，无档位；一个入口 `php`（写成 `php 脚本.php` 或 `php -r "…"`）。
- **`imagemagick`**（界面名「ImageMagick（外置）」）：ImageMagick 7.1.1（Debian 13 官方包，Linux arm64；用第二套 glibc 2.41），全部都装：133 个格式模块 + HEIC / AVIF 读写 + Ghostscript 10.05（读 PDF / PS / EPS）+ 文泉驿微米黑、正黑两个中文字体；安全加固在它自己的配置里（外部代理只放行 Ghostscript、关网络取图 / 管道 / MSL、资源上限收到手机档、线程限 4）；下载约 52 MB、装好约 147 MB；建议 8 GB 内存及以上的手机；不用登录；**带两档**（默认「省着用」/「大活优先」；档位只管平时先用内置还是先用外置，不影响装多少）：单张转格式 / 压缩 / 裁剪 / 加水印内置更快，内置做不到的格式 / 能力（TIFF / PSD / ICO / 相机 RAW / SVG 转 PNG、透明通道 / 蒙版 / 多图合成、动图逐帧、一次改一整个目录、`montage` 拼图、文字排版、精细滤镜、ICC、AVIF 输出、读 PDF / PS / EPS）才用它；没有项目依赖目录、不会编译；主入口 `magick`（子命令跟在后面）+ 8 个映射入口 `convert` / `identify` / `mogrify` / `composite` / `montage` / `compare` / `conjure` / `stream`（等价于 `magick` 后跟同名子命令；`conjure` 的 MSL 被策略关了）。
- **`dotnet`**（界面名「C#（外置）」）：微软官方 .NET 10 SDK 10.0.405（运行时 10.0.16，长期支持到 2028 年 11 月，Linux arm64；用第二套 glibc 2.41）；**下载源只有微软官方服务器**（国内没有镜像）；安装时已配好 NuGet 源（官方 + 华为云），不要改 `NuGet.Config`；能新建 / 编译 / 运行 / 测试 / 发布控制台程序、类库、ASP.NET Core（Web API / MVC / 最小 API，本机监听）、xUnit / NUnit / MSTest 和第三方 NuGet 包；不能 WinForms / WPF / MAUI / Blazor 混合 / NativeAOT / Blazor WASM AOT、不建议装工作负载；`dotnet watch` 这类常驻进程不要拿 `cli_run` 跑；`dotnet build` 编出来的程序可以在当前工作区里直接跑；下载约 237 MB、装好约 689 MB（以设置页介绍为准）；建议 12 GB 内存及以上的手机；不用登录；只配开关，无档位；没有项目依赖目录；一个入口 `dotnet`（写成 `dotnet <子命令>`）；带完整语言和时区数据（ICU），本地时区跟设备走。

**平台差异**：PHP、ImageMagick、C# 用第二套 glibc（2.41），其余工具照旧用 2.31，各走各的、互不影响。时区：1.7.2 起全部老工具（libtv / Python / ffmpeg / curl / Rust / JDK / Dart / R / Octave）和 C# 都跟设备时区走（启动器设 `TZ`，并把引擎目录里共用的时区库通过 `TZDIR` / `PYTHONTZPATH` 交给工具），本地时间和时区换算正确；PHP 不读 `TZ`、默认 UTC（自带时区数据库，需要本地时间用 `date_default_timezone_set`），ImageMagick 不涉及本地时间。`/proc/self/exe` 只有 C# 这个工具让垫片如实回答，别的工具不变。

**JDK 有两套，别混着用**：外置 JDK **不接管** `java` / `javac` / `jar` / `keytool` / `jshell` / `gradle` / `zc build`——这些照旧是**项目级 JDK 17**（裁剪版，每个项目一份，第一次用自动下载，约 148 MB）的入口，写安卓工程、跑 Gradle 照旧走老入口；要用 JDK 21 或完整版工具，只走 `jdk` / `jdk-*` 入口（`jdk javac …` 这种写法不可用，首参会被 java 当成类名；`zc_cli` 也只认主程序 `jdk`）。入口用法见随行技能 `cli-jdk`。

动手前先看工具表里 `cli_list` / `cli_run` 的说明（里面会动态带上已装工具的开关和档位），拿不准就调一次免确认的 `cli_list` 确认。

**随行技能**：每个工具**已装且开关开着**时，会自动出现一份专属使用技能（`cli-libtv`、`cli-python`、`cli-ffmpeg`、`cli-curl`、`cli-rust`、`cli-jdk`、`cli-dart`、`cli-r`、`cli-octave`、`cli-php`、`cli-imagemagick`、`cli-dotnet`），具体命令、登录流程、装包或与内置工具的分工规则都在各自随行技能里；**未装、开关关掉或卸载时，对应随行技能不会出现**。

## 没装或开关关着时怎么回话

- **没装**：你没有安装工具。只在确实需要该工具（如操作 LibTV 或遇到内置工具明确做不到的需求）时，用人话说明原因，请用户去「设置 → CLI」里点开对应条目看介绍并安装（装好不用重启引擎，好了告诉你一声就能继续）。
- **已装但开关关着**（例如用户在设置里关了，或会话中途拨关）：模型和用户终端都不能运行它（程序、登录态和已装数据保留）。如实告诉用户它当前在「设置 → CLI」里处于关闭状态，请用户打开开关后再试，**不要自行绕过或擅自换路子**（若内置工具能先替着做，先征求用户同意再改用内置）。

## 怎么用（两种跑法）

已装且开关开着的工具，有两种写法，跑的是同一份程序、都经启动器带着窄护栏跑：

1. **命令里直接写**（推荐，工作目录就是当前项目目录，支持相对路径、管道、重定向）：

       libtv --version
       python --version
       ffmpeg -version
       curl --version
       cargo --version
       r --version
       octave --version
       php --version
       magick -version
       dotnet --version

   写 `zc_cli <工具名> …` 也一样。这些都是交互 shell 里的函数，只在你直接敲的命令里有；写进独立 `.sh` 脚本文件再用 `bash` 执行时不可用，改用 `cli_run`。

2. **用 `cli_run` 调**（需要指定超时、或单独拿输出时）：

       cli_run  { "name": "python", "args": ["--version"], "timeoutMs": 300000 }
       cli_run  { "name": "rust", "program": "cargo", "args": ["build"], "timeoutMs": 600000 }
       cli_run  { "name": "r", "program": "r-script", "args": ["分析.R"], "timeoutMs": 300000 }

   参数是字符串数组，不经 shell（不用额外加壳引号，管道、重定向、通配符都不认；最多 64 个，每个不超过 4096 个字符）。

用 `cli_run` 之前记住几处差别：

- **工作目录与路径**：`cli_run` 已把工作目录设在当前工作区，但它不经 shell，`$PWD`、`$TMPDIR` 不会展开；路径不确定时写成绝对路径。
- **有超时**：默认 120 秒，最多 **600 秒**（给 `timeoutMs`，给得再大也按 600 秒算）。到点会把工具和它起的子进程整组结束，返回带「超时」。需要交互或可能超过 600 秒的改用命令行方式。
- **环境是封闭的**：不接标准输入；stdout、stderr 各截断 200 KB；只传白名单环境变量。
- **内存与证书**：
  - 两条路启动前都过 **45% 后台内存预算检查**（不够退出码 126）；`cli_run` 对 `python`（1 GB）、`ffmpeg`（1.5 GB）、`rust`（3 GB）、`jdk`（3 GB）、`dart`（1.5 GB）、`r`（1.5 GB）、`octave`（1.5 GB）、`php`（1 GB）、`imagemagick`（1.5 GB）和 `dotnet`（2 GB）还有运行期 `VmRSS` 看门狗（命令行直跑无运行期看门狗）。
  - 启动器已通过 `SSL_CERT_FILE` 和 `REQUESTS_CA_BUNDLE` 提供引擎内置公共 CA 根证书包，HTTPS 正常校验证书；**严禁关闭 TLS 证书校验**。

**先看随行技能和帮助，不猜参数**：具体子命令与参数看对应的随行技能（`cli-libtv` / `cli-python` / `cli-ffmpeg` / `cli-curl` / `cli-rust` / `cli-jdk` / `cli-dart` / `cli-r` / `cli-octave` / `cli-php` / `cli-imagemagick` / `cli-dotnet`）及 `<工具> --help`。

## 窄权限边界与红线

外置工具的权限**比模型自己的命令更窄**，而且**即使「文件访问范围」选了「整个存储」，外置工具依然走窄规则**：

- **可读写**：① 当前工作区；② 工具自己的家（`files/cli-home/<名字>`，只有该工具自身进程能读写，模型连读都不许）；③ 本项目依赖目录里属于它的子目录（如 `python` 的 `py-ext`、`ffmpeg` 的 `ffmpeg-cache`、`rust` 的 `rust-cache`、`jdk` 的 `jdk-cache`；`libtv`、`curl`、`dart`、`r`、`octave`、`php`、`imagemagick`、`dotnet` 没有，Dart 的 pub 缓存在它自己的家里，R 的 `R_LIBS_USER` 在它家里）；④ `/dev`。
- **只读**：自己的程序目录（`files/cli/<名字>`）、对应 glibc 运行库（2.31；PHP / ImageMagick / C# 用 2.41）、CA 证书目录、系统只读目录（`/system`、`/vendor`、`/proc` 等）。
- **当前工作区里编出来的 glibc 程序**（只有清单里标了「会编译」的工具能运行它们——`rust`、`jdk`、`dart` 和 `dotnet`：`cargo run` / `cargo test` / build script、`jlink` 做出来的镜像里的 `java`、`dart compile exe` 编出来的程序、`dotnet build` / `publish` 编出来的 apphost 走的就是这条路）：只在启动器核对过的当前工作区里，权限比装好的工具更窄——拿不到工具自己的家。
- **一律拒绝**：**下载文件夹（`Download`）**、外部存储、其他项目和其他项目的依赖目录、App 配置与凭据、引擎其余目录、日志、其他工具的家、App 公共缓存。

必须遵守的红线：

1. **没有管理类工具**：你不能装、更新、删、开关或换档；不要假装能装，也不要去别处下载二进制来跑。
2. **绝不让外置工具直接碰下载文件夹（`Download`）**：输入在 `Download` 里时，先由你拷进当前工作区再交给工具；工具的产物先落当前工作区，在回话里写出路径出产物卡片（用户可点「存到下载文件夹」），用户明确要求存进 `Download` 时再由你单独搬运。
3. **不要碰工具的两个私有目录**：程序目录 `files/cli/<名字>/` 模型只读；工具家目录 `files/cli-home/<名字>/` 模型**连读都不许，更不许写或塞文件**。
4. **临时文件放 `$TMPDIR`**（启动器已指到工具家目录下的 `tmp/`），工作区里的临时文件用完立刻删。
   临时文件要用工具自己的接口建（Python 的 `tempfile`）；**不要**用系统命令（`sh -c "echo … > $TMPDIR/…"`、`mktemp` 这类）去建——系统命令是安卓的 bionic 程序，外置工具那一层护栏加载不进它们，写自己的 `tmp` 反而会被文件权限拒掉。
5. **不要拿系统命令去读外置工具碰不到的地方**：`python` 里 `subprocess` 起 `/system/bin/cat` 去读工具家、引擎目录、下载文件夹，那一层护栏同样管不到它。要读文件用工具自己的接口（会被护栏拦住并给出原因），规矩照旧：只碰当前工作区和本项目依赖目录。
6. **需要确认的调用走 App 确认流程**，不绕过。

## 出问题怎么判断

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `没有装「…」` / `<工具>：还没有装`（退出码 127） | 工具还没装 | 用人话请用户到「设置 → CLI」里点开对应条目看介绍并安装（你没有安装工具） |
| 开关已停用 / `被停用了` / `已在「设置 → CLI」里停用`（退出码 126） | 用户在「设置 → CLI」里关掉了这个工具的开关 | 如实告诉用户它当前是关闭状态（模型和终端都不能用），请去「设置 → CLI」把开关打开后再试，**不要自行绕过或擅自换路子** |
| `Permission denied` / `No such file or directory`（碰了 `Download`、其他项目或受保护目录） | 触发了外置工具的窄权限护栏（外置工具绝不碰下载文件夹，不受「整个存储」影响） | 绝不绕过；若是下载文件夹里的文件，由你在工作区和下载文件夹之间搬运；若是受保护目录或工具家目录，照实告知不允许访问 |
| `「…」的程序文件不见了` / `「…」的安装记录不完整`（退出码 127） | 程序文件丢失或残留坏记录 | 请用户到「设置 → CLI」里「清除记录」后重新安装 |
| `「…」不是官方 Linux 版（glibc）的程序，跑不了` | 工具不是官方 Linux（glibc）版 | 如实告诉用户这一版不支持，不要换跑法去试 |
| `护栏的规则文件还没写出来` / `读不到护栏的规则文件` | 引擎刚启动，规则文件还没写好 | 等几秒再试；一直如此就把原文告诉用户，别绕 |
| `找不到 CLI 的启动器` / `这一版安装包里缺…` / `启动失败：…` | 安装包里缺少 CLI 启动环境 | 原文告诉用户这个包的 CLI 环境不完整 |
| `没有这个工具：cli_xxx` | 你只有 `cli_list` 和 `cli_run` 两个工具，没有安装、删除或改设置的工具 | 改用 `cli_list` / `cli_run`；安装、删除、开关、换档请用户去「设置 → CLI」 |
| 返回里带 `超时` / `超过 N 秒，已经结束`（退出码 124） | 没在时限内跑完，进程组已被结束 | 调大 `timeoutMs`（上限 600000）或改用命令行方式；带「没能确认它起的子进程都结束了」的照实转告用户 |
| 返回「被信号 … 终止」（退出码 128+信号号），或看门狗提示超内存上限（退出码 125） | 运行期超 `cli_run` 内存硬限被看门狗终止，或被系统杀掉 | 把信号和报错原文如实告诉用户，建议拆小任务、降内存占用或等其他重任务结束 |
| 退出码 126 且 stderr 有启动器 / 内存预算提示 | 后台内存超过 45% 预算被拒启，或启动器拒绝运行 | 把退出码和 stderr 原文告诉用户；若是预算不足，等其他重任务结束后再试 |

## 做不到的（如实说）

- 只支持**官方 Linux 版（glibc，arm64）**的程序；安卓版（如 Termux 软件源里的）、macOS / Windows 版、x86_64、静态链接程序都跑不了。
- 要 Docker、要显卡加速、要图形界面的工具不行。
- 只能用清单里由用户在「设置 → CLI」装好的工具；自己随手下载的二进制不能运行（见「涂鸦zcode使用引导」）。
- 模型没有安装、更新、删除、开关或换档的工具，全由用户在「设置 → CLI」里管理。
