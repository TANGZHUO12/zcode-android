---
name: cli
description: 在这台手机上使用官方 Linux（glibc）扩展工具（清单 17 个外置工具，含 libtv、Python（外置）、ffmpeg（外置）、curl（外置）、R工程（外置）、科学计算（外置）、OCR（外置）、LaTeX（外置）、Pandoc（外置）等）。讲清统一入口 zc-tool（run / cc / builtin / serve）、转递、窄权限、项目依赖与清理、没装或开关停用时怎么回话。
---

# CLI 扩展工具（通用规矩）

这台手机可以按需安装**官方 Linux 版（glibc）**命令行工具，经启动器（`libzccli.so`）带着护栏运行。

**控制权全在用户手里**：安装、删除、开关以及使用方式（档位）**都在「设置 → CLI」里由用户自己管**。你**没有**安装、删除、开关或换档的工具；你手里有五个 MCP 工具：
- `cli_list`：查看已装工具（含开关和档位）以及清单里还能装的工具（只读，免确认）。
- `cli_run`：运行一次已装且开着的工具（需用户确认）。
- `cli_serve` / `cli_stop` / `cli_services`：受控常驻服务的启动 / 停止 / 列出（前两个需确认，`cli_services` 只读免确认；见下面「统一入口」）。
**工具版本钉死、绝不升版**：装好的工具没有升级这回事；以后要新能力就另立新工具。

**不主动劝装**：手头的活如果内置 Python（`python_run` + 四个项目包组）或内置媒体工具（15 个处理工具，另有 `media_status` / `media_cancel`，共 17 个 MCP 工具）本来就能办好，直接用内置工具办完，**不要**主动劝用户去装外置工具。

## 清单里有什么（以及随行技能）

清单是精选目录，目前有十七个官方 Linux（glibc，arm64）工具：

- **`libtv`**：LibTV 命令行（画布、节点、生成图片 / 视频、下载产物；需要登录；只配开关，无档位）。
- **`python`**（界面名「Python（外置）」）：官方 Linux 版 CPython 3.13，自带 `pip`，按项目把第三方包装进本项目依赖目录；不用登录；带两档（默认「省着用」/「大活优先」）。
- **`ffmpeg`**（界面名「ffmpeg（外置）」）：官方 Linux GPL 版 FFmpeg 9.1（只装 `ffmpeg` 单程序，不含 `ffprobe` / `ffplay`）；不用登录；带两档（默认「省着用」/「大活优先」）。
- **`curl`**（界面名「curl（外置）」）：Debian 11 官方包重打包的完整 curl 7.74.0（HTTP / HTTPS 客户端：上传、断点续传、带 cookie、看响应头）；不用登录；只配开关，无档位；没装或停用时，命令行里的 `curl` 回落到系统自带的那个（有的手机没有）。
- **`rust`**（界面名「Rust（外置）」）：官方 Rust 1.100.1 工具链（`rustc` / `cargo` / 标准库），装好约 500 MB、建议 12 GB 内存及以上的手机；不用登录；只配开关，无档位；它编出来的程序可以在当前工作区里直接运行（`cargo run` / `cargo test`）。
- **`jdk`**（界面名「JDK（外置）」）：完整版 OpenJDK 21.0.13.1 LTS（Temurin / Adoptium，`javac` / `jar` / `javap` / `javadoc` / `jlink` / `jmod` / `jshell` 全套都在），下载约 196 MB、装好约 346 MB，建议 12 GB 内存及以上的手机；不用登录；带两档（默认「省着用」/「大活优先」，两档只是给你选 JDK 的建议，不改权限也不改参数）。主入口 `jdk` 就是 `bin/java`（`jdk -version`、`jdk Hello`、`jdk -jar app.jar`），其余工具各有一个带前缀的入口：`jdk-javac`、`jdk-jar`、`jdk-javap`、`jdk-javadoc`、`jdk-jmod`、`jdk-jlink`、`jdk-keytool`、`jdk-jshell`；Gradle / Maven / Android 用户缓存按项目放在 `jdk-cache` 下（`GRADLE_USER_HOME` / `MAVEN_OPTS` / `ANDROID_USER_HOME`）。
- **`dart`**（界面名「Dart（外置）」）：官方 Dart SDK 3.13.7（版本钉死：Dart 3.14 起要 glibc 2.32–2.34，在这台手机上加载不了），`run` / `compile` / `pub` / `analyze` / `test` 这些子命令都在 `dart` 这一个入口里（写成 `dart <子命令>`）；下载约 226 MB、装好约 644 MB，建议 12 GB 内存及以上的手机；不用登录；只配开关，无档位；pub 源由启动器设成国内镜像（模型改不了）；工具进程的 `PATH` 是 `<App>/files/bin:/system/bin:/system/xbin`（`files/bin` 里有 `git`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；`builtin` 不是自动拦截器，git 依赖仍不能保证可用）；pub 缓存按项目放在 `pub-cache`（`PUB_CACHE`）；它编出来的程序（`dart compile exe`）要在当前工作区里、经启动器运行。
- **`r`**（界面名「R工程（外置）」）：CRAN 给 Debian 11 编的 R 4.5.1（统计计算、数据处理、建模、出图），预装 base 和 15 个推荐包；**没有编译器，需要编译的包仍装不了**（纯 R 包安装未真机验证，不要承诺）——内置 GCC 编出来的是安卓版（bionic）、和外置 R 对不上，而且没带 R 的开发头；要给它编纯 C 扩展用 `zc-tool cc r`（自动带 R 头，产物 `dyn.load`，见下面「统一入口」）。R 库目录 `R_LIBS_USER` 按项目放在 `r-lib`；下载约 86 MB、装好约 146 MB；建议 8 GB 内存及以上的手机；不用登录；只配开关，无档位；没有显示服务器开不了窗口，图用 `png()` / `svg()` / `pdf()`（要中文的 PDF 用 `cairo_pdf()`）存到当前工作区，图里的中文直接能显示；`system()` 能起外部命令，但子进程只有整机护栏、没有这个工具的窄权限。两个入口：`r`（就是 R 本体，后面全是 R 自己的参数）和 `r-script`（`R --slave --no-echo -f`，脚本后面要带参数得写 `--args`）。
- **`octave`**（界面名「科学计算（外置）」）：GNU Octave 6.2.0（**不是 MATLAB，是开源的那个**，语法和 MATLAB 高度兼容；Debian 11 官方包），只做数值计算（矩阵、线性方程、FFT、拟合、常微分方程、线性规划、凸包 / 三角化）；**不能画图**，要图把结果用 `csvwrite` 存成 CSV，交给内置 Python 的 matplotlib；装不了 Octave 的扩展包（没有 `linprog`，线性规划用 `glpk`；也没带 Octave 开发包，`.oct` 是 C++ ABI，`zc-tool cc octave` 直接 127）；`system()` / `unix()` / `popen()` 能用，但子进程只有整机护栏、没有这个工具的窄权限；下载约 40 MB、装好约 112 MB；建议 8 GB 内存及以上的手机；不用登录；只配开关，无档位；没有专属依赖子目录；一个入口 `octave`（就是 `octave-cli`，写成 `octave 脚本.m` 或 `octave --eval "…"`）。
- **`php`**（界面名「PHP（外置）」）：PHP 8.4.29（Debian 13 官方包，命令行 `php`；用第二套 glibc 2.41），带 29 个扩展（含 curl / sqlite3 / gd / intl / zip 等）；没有 fpm / apache / pear / pecl / mysqli，不能用 `mail()` / System V IPC / FFI；不会编译——内置 GCC 编出来是安卓版、和外置 PHP 对不上，且没带 PHP 开发包（`zc-tool cc php` 直接 127）；Composer 下载缓存按项目放在 `composer-cache`（`COMPOSER_CACHE_DIR`），`vendor/` 在当前工作区；下载约 35 MB、装好约 111 MB；建议 8 GB 内存及以上的手机；不用登录；只配开关，无档位；一个入口 `php`（写成 `php 脚本.php` 或 `php -r "…"`）。
- **`imagemagick`**（界面名「ImageMagick（外置）」）：ImageMagick 7.1.1（Debian 13 官方包，Linux arm64；用第二套 glibc 2.41），全部都装：133 个格式模块 + HEIC / AVIF 读写 + Ghostscript 10.05（处理 PS / EPS；普通 PDF 不优先走它）+ 文泉驿微米黑、正黑两个中文字体；安全加固在它自己的配置里（外部代理只放行 Ghostscript、关网络取图 / 管道 / MSL、资源上限收到手机档、线程限 4）；下载约 52 MB、装好约 147 MB；建议 8 GB 内存及以上的手机；不用登录；**带两档**（默认「省着用」/「大活优先」；档位只管平时先用内置还是先用外置，不影响装多少）：单张转格式 / 压缩 / 裁剪 / 加水印内置更快，内置做不到的格式 / 能力（TIFF / PSD / ICO / 相机 RAW / SVG 转 PNG、透明通道 / 蒙版 / 多图合成、动图逐帧、一次改一整个目录、`montage` 拼图、文字排版、精细滤镜、ICC、AVIF 输出，以及 PS / EPS 栅格化和 PDF 页面图的复杂后处理）才用它；PDF 直接看页用 `document_screenshot`，工作区 PNG/JPEG/PPM 优先内置 `pdftoppm`，文字/页数用 `read_document` / `pdftotext` / `pdfinfo`；没有专属依赖子目录、不会编译；主入口 `imagemagick`（子命令跟在后面；程序本体是 `magick`）+ 8 个映射入口 `convert` / `identify` / `mogrify` / `composite` / `montage` / `compare` / `conjure` / `stream`（等价于 `imagemagick` 后跟同名子命令；`conjure` 的 MSL 被策略关了）。
- **`dotnet`**（界面名「C#（外置）」）：微软官方 .NET 10 SDK 10.0.405（运行时 10.0.16，长期支持到 2028 年 11 月，Linux arm64；用第二套 glibc 2.41）；**下载源只有微软官方服务器**（国内没有镜像）；安装时已配好 NuGet 源（官方 + 华为云），不要改 `NuGet.Config`；能新建 / 编译 / 运行 / 测试 / 发布控制台程序、类库、ASP.NET Core（Web API / MVC / 最小 API，本机监听）、xUnit / NUnit / MSTest 和第三方 NuGet 包；不能 WinForms / WPF / MAUI / Blazor 混合 / NativeAOT / Blazor WASM AOT、不建议装工作负载；`dotnet watch` 这类常驻进程不要拿 `cli_run` 跑，也不在 `cli_serve` 范围；`dotnet build` 编出来的程序可以在当前工作区里直接跑；下载约 237 MB、装好约 689 MB（以设置页介绍为准）；建议 12 GB 内存及以上的手机；不用登录；只配开关，无档位；NuGet 包和 HTTP 缓存按项目放在 `nuget`（`NUGET_PACKAGES` / `NUGET_HTTP_CACHE_PATH`），`NuGet.Config` 仍在工具家；一个入口 `dotnet`（写成 `dotnet <子命令>`）；带完整语言和时区数据（ICU），本地时区跟设备走。
- **`sqlline`**（界面名「SQLLine（外置）」）：SQLLine 1.12.0（JDBC 控制台），自带三个纯 Java JDBC 驱动：SQLite 的 sqlite-jdbc 3.55.0.0（内含 SQLite 3.55.0）、MySQL 的 mysql-connector-j 8.4.0、PostgreSQL 的 postgresql 42.7.15；**外置 JDK 的可选子项**：自己只有几个 jar，借外置 JDK 的 `bin/java` 运行——必须先在「设置 → CLI」里装好并打开「JDK（外置）」（JDK 没装或被停用时装不了、也跑不了，`cli_run` 退出码 126，原因写在 stderr）；下载约 19 MB、装好约 20 MB；建议同 JDK（12 GB 内存及以上的手机）；不用登录；带两档（默认「省着用」/「大活优先」；和内置 Python 的 sqlite3 重叠：省着用 = 平时查 SQLite 用内置 `python_run`，要看表结构、换输出格式、跑 `.sql` 脚本才用 SQLLine；大活优先 = 成批 SQL、大库、反复查直接用 SQLLine）；主入口 `sqlline`（只能非交互：`-e` 执行 SQL / 元命令或 `-f` 跑脚本，交互模式用不了；连 SQLite 用 `-d org.sqlite.JDBC`，连 MySQL 用 `-d com.mysql.cj.jdbc.Driver`，连 PostgreSQL 用 `-d org.postgresql.Driver`，账号用 `-n` / `-p`）；启动前预留 256 MB、运行期看门狗 1 GB（pad 实测峰值 63–118 MB）；MySQL / PostgreSQL 驱动没在真机上连过库；没有 CSV 导入。
- **`ssh`**（界面名「SSH（外置）」）：OpenSSH 10.0p2 客户端（Debian 13 官方包，18 个包，用第二套 glibc 2.41）；`ssh` / `scp` / `sftp` / `ssh-keygen` / `ssh-keyscan` / `ssh-add` / `ssh-agent` 7 个入口（`ssh-copy-id` 是 `#!` 脚本、经启动器跑不了，不要调）；**只能密钥认证、没有伪终端**（密码、口令、未知主机确认都做不了，未知主机直接拒、不挂起）；**只能连 IPv4**；密钥和 `known_hosts` 在工具自己的家 `files/cli-home/ssh/.ssh/`（模型用 `ssh-keygen` 生成，公钥打给用户去加，不要导出私钥）；下载约 5 MB、装好约 15 MB；不用登录；只配开关、无档位；启动前预留 64 MB、没有运行期看门狗；能跑远端命令、`scp` / `sftp` 传文件、`-L` / `-R` / `-D` 端口转发；装了并打开时引擎给 git 预置 `GIT_SSH_COMMAND` / `GIT_SSH_VARIANT=ssh`，git 走 `git@…` / `ssh://` 也能用；护栏管文件不管网络、远端权限 = 那把密钥在服务器上的权限，用法和风险见随行技能 `cli-ssh`。
- **`ocr`**（界面名「OCR（外置）」）：PP-OCRv6 small 中文 / 英文 OCR（Apache-2.0，不用 OpenCV），**本地模型、不联网**；**「Python（外置）」卡片下的子项，必须先装好并打开「Python（外置）」**；识别工作区里的图片，输出逐行文本或带坐标 JSON（`--json`），默认最长边 1600，不能直接读 PDF（先转图片）；项目依赖 `ocr-site`（首次离线解压约 167 MB）；下载约 93 MB；建议 8 GB 内存及以上的手机；带两档（默认「省着用」/「大活优先」）；一个入口 `ocr`。
- **`latex`**（界面名「LaTeX（外置）」）：XeLaTeX + ctex + Fandol 中文排版（Debian 11 的 TeX Live 2020）；**「Python（外置）」卡片下的子项，必须先装好并打开「Python（外置）」**；把工作区里的 `.tex` 编成文字可选中的 PDF（默认输出 `.zcode/artifacts/latex/`）；能用的宏包和明确缺的宏包（tikz、tcolorbox、enumitem、biblatex 等没有，不能联网装宏包）以随行技能 `cli-latex` 正文为准；项目依赖 `latex-texmf`（首次离线解压约 87 MB）；下载约 122 MB、装好约 141 MB；建议 8 GB 内存及以上的手机；不用登录；只配开关、无档位；一个入口 `latex`（写成 `latex build 报告.tex`）。
- **`pandoc`**（界面名「Pandoc（外置）」）：Pandoc 3.1.11.1（Debian 13 官方包，通用文档格式转换器；用第二套 glibc 2.41）；**独立工具**，不借 Python / JDK 运行；把工作区里的 Markdown / HTML / docx / epub / odt / rst / org / textile / man / docbook 等整篇转成 docx / pptx / html / epub / odt / LaTeX 等常用格式，补内置文档工具做不到的整篇互转和 rst / org / textile / man / docbook 等文本标记格式读写（读不了 doc / ppt / pptx，pptx 只写不读）；**不能直接出 PDF**（要可选文字的中文 PDF：它用 `--template=zcode -V CJKmainfont=FandolSong-Regular.otf` 生成 `.tex`，再交给 LaTeX（外置）`latex build` 编译）；产物落回工作区后用内置 `read_document` / `docx_lint` / `pptx_lint` / `document_screenshot` 回读自检，HTML 用内置浏览器看；大文档很吃内存（6.6 MB 的 Markdown 转 DOCX 峰值约 1.29 GiB），几十 MB 的先拆；下载约 27 MB、装好约 206 MB；建议 8 GB 内存及以上、长文档建议 12 GB；不用登录；只配开关、无档位；没有专属依赖子目录、不会编译（`zc-tool cc pandoc` 直接 127）；一个入口 `pandoc`（先 `pandoc --version`）；`pandoc server` 不在 `cli_serve` 范围。

**内置 `yq` 不是外置 CLI**：1.7.6 起随安装包带内置 `yq`（官方 v4.55.1 源码按 Android/arm64 重建，见 `yq` 技能），在模型命令里直接写 `yq`，**不占这 17 个外置工具的名额**，不在「设置 → CLI」里，也没有 `cli-yq` 随行技能；它**不在 `zc-tool builtin` 名单里**（`builtin` 仍只放行下面那第一批 10 个，`zc-tool builtin yq` 返回 126）。外置工具和内置 YQ 协作只走工作区模型转递：外置工具读 / 写当前工作区文件 → 模型在自己的命令里运行受限 `yq` → 结果写回工作区 → 再把路径交给外置工具；不要把 `$TMPDIR`、工具家或 Download 当默认交接位置。

**内置 Poppler（`pdftotext` / `pdftoppm` / `pdfinfo`）同样不是外置 CLI**：随 App 自带的 bionic 命令（受控入口在 `files/bin`，真身在安装库目录，资源在受保护只读的 `files/poppler`），**不占这 17 个外置工具的名额**，不在「设置 → CLI」，没有 `cli-poppler` 随行技能，**也不在 `zc-tool builtin` 名单里**（`zc-tool builtin pdftotext` 返回 126）。和外置 OCR / LaTeX / ImageMagick / Python 的协作只走**当前工作区普通文件的模型转递**：模型在自己的 shell 里跑 `pdftoppm`/`pdftotext`/`pdfinfo` → 产物写到工作区 `.zcode/artifacts/...` → 再把工作区路径交给 `ocr` / `latex` / `imagemagick`（`cli_run` 或 `zc-tool run`；PDF 直接看页用 `document_screenshot`，普通 PDF 转图优先 `pdftoppm`，`imagemagick` 只接 PS / EPS 或 PDF 页面图的复杂后处理），或由外置工具先在工作区生成 PDF → 模型再跑 Poppler 检查/预览。不要假设外置工具进程里能 `zc-tool builtin pdftotext`，也不要给外置工具传 `FONTCONFIG_*` 或 `ZCODE_POPPLER_DATA`（外置工具环境走白名单；Poppler wrapper 在子进程里自己设固定资源环境，不依赖父进程传这些变量）。详细限制与参数契约见 `documents` 技能和 `cli-ocr` / `cli-latex` / `cli-imagemagick`。

**平台差异**：PHP、ImageMagick、C#、SSH 和 Pandoc 用第二套 glibc（2.41），其余工具（含借外置 JDK 运行、用 glibc 2.31 的 SQLLine，和借外置 Python 运行的 OCR / LaTeX）照旧用 2.31，各走各的、互不影响。时区：1.7.2 起全部老工具（libtv / Python / ffmpeg / curl / Rust / JDK / Dart / R / Octave）、SQLLine、C#、OCR 和 LaTeX 都跟设备时区走（启动器设 `TZ`，并把引擎目录里共用的时区库通过 `TZDIR` / `PYTHONTZPATH` 交给工具），本地时间和时区换算正确；PHP 不读 `TZ`、默认 UTC（自带时区数据库，需要本地时间用 `date_default_timezone_set`），ImageMagick 不涉及本地时间，SSH 不声明时区（不设 `TZ` / 时区库）；Pandoc 声明了 `systemTimezone: true`（跟设备时区：启动器设 `TZ` 并把 `engine/zoneinfo` 交给 `TZDIR`，Lua `os.date` 与日期排版按本地时间走，不要把它当 UTC 工具，也不要传 `PANDOC_DATA_DIR` 当环境变量）。`/proc/self/exe` 只有 C# 这个工具让垫片如实回答；本地用户信息只有 SSH 让垫片按 `ZC_PASSWD` 如实回答（`getpwuid` / `getpwnam`，安卓没有 `/etc/passwd`），别的工具不变。

**JDK 有两套，别混着用**：外置 JDK **不接管** `java` / `javac` / `jar` / `keytool` / `jshell` / `gradle` / `zc build`——这些照旧是**项目级 JDK 17**（裁剪版，每个项目一份，第一次用自动下载，约 148 MB）的入口，写安卓工程、跑 Gradle 照旧走老入口；要用 JDK 21 或完整版工具，只走 `jdk` / `jdk-*` 入口（`jdk javac …` 这种写法不可用，首参会被 java 当成类名；`zc_cli` 也只认主程序 `jdk`）。入口用法见随行技能 `cli-jdk`；外置 JDK 底下还有可选子项 SQLLine（外置），借它的 `bin/java` 运行，必须先装并打开 JDK，用法见随行技能 `cli-sqlline`。**Python 卡片下也有两个子项**：OCR（外置）/ LaTeX（外置）借外置 Python 3.13 运行，必须先装并打开「Python（外置）」，入口分别是 `ocr` / `latex`，用法见 `cli-ocr` / `cli-latex`。

动手前先看工具表里 `cli_list` / `cli_run` 的说明（里面会动态带上已装工具的开关和档位），拿不准就调一次免确认的 `cli_list` 确认。

**随行技能**：每个工具**已装且开关开着**时，会自动出现一份专属使用技能（`cli-libtv`、`cli-python`、`cli-ffmpeg`、`cli-curl`、`cli-rust`、`cli-jdk`、`cli-dart`、`cli-r`、`cli-octave`、`cli-php`、`cli-imagemagick`、`cli-dotnet`、`cli-sqlline`、`cli-ssh`、`cli-ocr`、`cli-latex`、`cli-pandoc`），具体命令、登录流程、装包或与内置工具的分工规则都在各自随行技能里；**未装、开关关掉或卸载时，对应随行技能不会出现**。OCR（外置）/ LaTeX（外置）是 Python（外置）卡片下的子项，先装并开 Python 才会出现；Pandoc（外置）是独立工具（和内置文档 / 浏览器 / PDF 工具、LaTeX（外置）的工作链见 `cli-pandoc`）；项目依赖与缓存统一在「设置 → 项目管理 → 项目依赖」里看占用、按项目清理。随行技能不重复抄通用规矩（控制权、窄权限、内存、退出码、失败表、转递），只写工具专属内容，通用部分以本技能为准。

**受控调试不是外置 CLI**：GDB（`zcode_gdb`，16 个 `gdb_*`，只调内置 bionic `.so` → `c-go-projects`）、PDB（`zcode_pdb`，16 个 `pdb_*`，`builtin` 内置 Python / `external` 外置 Python → `python-run`）、JDB（`zcode_jdb`，16 个 `jdb_*`，`project` 项目 JDK 17 / `external` 外置 JDK 21 → `java-projects`）都是 App 内置 MCP。它们不占上面 17 个外置工具名额（外置仍恰好 17 个），不在 `zc-tool builtin`（仍只放行 10 个命令），不经 `cli_list` / `cli_run` / `cli_serve`，也没有 `pdb` / `jdb` shell 命令或 `cli-pdb` / `cli-jdb` 随行技能（内置技能仍 15 份）。三者共用「每会话 stdio 代理 + `:engine` 回环 broker」，工作区按 `/proc` 真实 cwd 强校验、不回退 default，代理退出/被杀或引擎退出都回收调试进程组，broker 有全局并发和 RSS 预算看门狗。工具都不进免确认清单、**默认需要审批**（选「始终允许」后由 App 权限设置决定，非每次强制弹窗）；`runtime` 必须显式选且不自动回退、不随 CLI 两档切换。外置 Python/JDK 未装、开关关闭或停用时不允许用 `external` 调试（请用户去「设置 → CLI」打开；想改用内置/项目运行时先征得同意）。外置调试目标不经 `cli_run`，没有它的 600 秒总超时和运行期 RSS 看门狗，但有单次恢复 `timeoutMs`（默认 60 秒、可调上限 120 秒，超时不杀目标）、MCP 180 秒超时和上述 broker 回收兜底。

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
       imagemagick -version
       dotnet --version
       sqlline -d org.sqlite.JDBC -u jdbc:sqlite:data/app.db -e "select 1;"
       ssh -V
       ocr 图片.png --json
       latex build 报告.tex
       pandoc 输入.md -o 输出.docx

   写 `zc_cli <工具名> …` 也一样。这些都是交互 shell 里的函数，只在你直接敲的命令里有；写进独立 `.sh` 脚本文件再用 `bash` 执行时不可用，脚本、构建系统、跨工具互调用统一入口 `zc-tool run`（见下一节）。

2. **用 `cli_run` 调**（需要指定超时、或单独拿输出时）：

       cli_run  { "name": "python", "args": ["--version"], "timeoutMs": 300000 }
       cli_run  { "name": "rust", "program": "cargo", "args": ["build"], "timeoutMs": 600000 }
       cli_run  { "name": "r", "program": "r-script", "args": ["分析.R"], "timeoutMs": 300000 }

   参数是字符串数组，不经 shell（不用额外加壳引号，管道、重定向、通配符都不认；最多 64 个，每个不超过 4096 个字符）。

用 `cli_run` 之前记住几处差别：

- **工作目录与路径**：`cli_run` 已把工作目录设在当前工作区，但它不经 shell，`$PWD`、`$TMPDIR` 不会展开；路径不确定时写成绝对路径（模型 shell 的 `$TMPDIR` 是 App 缓存、外置工具没权限，不能用来交接文件）。
- **有超时**：默认 120 秒，最多 **600 秒**（给 `timeoutMs`，给得再大也按 600 秒算）。到点会把工具和它起的子进程整组结束，返回带「超时」。需要交互或可能超过 600 秒的改用命令行方式（受控常驻走 `cli_serve`，不套 600 秒）。
- **环境是封闭的**：不接标准输入；stdout、stderr 各截断 200 KB；只传白名单环境变量。
- **内存与证书**：
  - 两条路启动前都过 **45% 后台内存预算检查**（不够退出码 126）；`cli_run` 对 `python`（1 GB）、`ffmpeg`（1.5 GB）、`rust`（3 GB）、`jdk`（3 GB）、`dart`（1.5 GB）、`r`（1.5 GB）、`octave`（1.5 GB）、`php`（1 GB）、`imagemagick`（1.5 GB）、`dotnet`（2 GB）、`sqlline`（1 GB）、`ocr`（1.5 GB）、`latex`（1.5 GB）、`pandoc`（3 GB）还有运行期 `VmRSS` 看门狗（命令行直跑无运行期看门狗）；`ssh` / `curl` 按 64 MB 预估、`libtv` 按 128 MB 预估，没有运行期看门狗。
  - 启动器已通过 `SSL_CERT_FILE` 和 `REQUESTS_CA_BUNDLE` 提供引擎内置公共 CA 根证书包，HTTPS 正常校验证书；**严禁关闭 TLS 证书校验**。
- **一次只跑一个大活**：外置工具、内置 Python、媒体重活、Rust / JDK / Dart / C# 的大编译、R / Octave / PHP / ImageMagick / SQLLine / OCR / LaTeX 的大计算、Pandoc 的大文档转换共用同一份 45% 后台内存预算；同时开两个大活会互相挤成 126（被拒启）或 125（被看门狗停掉）。等上一个跑完再起下一个。

**先看随行技能和帮助，不猜参数**：具体子命令与参数看对应的随行技能（`cli-libtv` / `cli-python` / `cli-ffmpeg` / `cli-curl` / `cli-rust` / `cli-jdk` / `cli-dart` / `cli-r` / `cli-octave` / `cli-php` / `cli-imagemagick` / `cli-dotnet` / `cli-sqlline` / `cli-ssh` / `cli-ocr` / `cli-latex` / `cli-pandoc`）及 `<工具> --help`。

## 统一入口 `zc-tool`

`files/bin/zc-tool`（真身是安装库目录里的 `libzctool.so`）是跑外置工具的**唯一入口**：交互命令行函数、`cli_run`、脚本、构建系统、工具之间互调最后都走它。它自己按安装位置推 App 目录、按目标工具重算工具的家、拼好启动器要的环境再交给 `libzccli.so`；启动器的核查（停用标记、规则条目、glibc 套件、45% 内存预算、当前工作区、窄权限）一样不少。**它不信任调用方的环境**（不沿用调用方给的 `ZCODE_CLI_HOME` 等控制量）。

四个动作：

    zc-tool run [--program <相对路径>] <工具名> [参数…]
    zc-tool cc <工具名> [选项…] 源.c -o <工作区里的相对路径>.so
    zc-tool builtin <命令> [参数…]
    serve：不是命令行动作，走 MCP 工具 cli_serve / cli_stop / cli_services

### `run`：脚本 / 构建系统 / 跨工具互调

- **脚本、构建系统（Makefile / package.json scripts）、跨工具互调**一律写 `"$ZCODE_NATIVE_DIR/libzctool.so" run <工具名> …`（模型 shell、`cli_run` 和工具进程的 `PATH` 都是 `<App>/files/bin:/system/bin:/system/xbin`，`files/bin` 里有 `git` / `node` / `protoc` 等；但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，脚本 / 构建系统仍推荐写完整路径；模型 shell 里也可直接写 `zc-tool run …`）。
- 多入口或借运行时工具用 `--program <相对工具目录的路径>`：例如 `zc-tool run --program bin/cargo rust build`、`zc-tool run --program bin/jdk-javac jdk …`、`zc-tool run --program bin/java sqlline …`。
- 自己推环境：入口把启动器要的环境、`PATH`（`<App>/files/bin:/system/bin:/system/xbin`）、规则位置和**按目标工具重算的工具家**拼好；跨工具互调**不再 126**。
- **借别的工具启动的工具，入口会按规则补齐启动参数**（规则文件 `cliPolicy.runtimeLaunch` 是唯一来源）：短写法 `zc-tool run --program bin/java sqlline …` 入口会补 JVM 参数、`-cp`、主类、默认参数和 `LC_ALL=C.UTF-8`；`cli_run` 和 shell 函数已经拼过（参数里带主类）时入口一个字节都不改。
- **它不解决**：直接按绝对路径执行工具程序仍然是 127 / 126（必须走入口）；JVM 自动补参（`-Xmx`、`LC_ALL=C.UTF-8` 等）要自己写全参数——`--program` 选 `jdk-*` 时入口不替你补，SQLLine 这类借工具启动的例外由入口按清单拼好。
- 失败码：125 用法错；126 拒绝（停用、工具名或 `--program` 不合法、规则不对、启动失败）；127 没装、程序文件缺失、规则文件还没写出来；71 内存不够。

### `cc`：给外置工具编纯 C 库

`zc-tool cc <工具名> [选项…] <源文件.c…> -o <相对路径>.so`：用内置 GNU GCC 16.2，按工具的 glibc 版本（2.31 / 2.41）自动带 `engine/glibc-include` 的头和该工具的开发头，编出**零依赖（无 `DT_NEEDED`、无解释器）的共享库**，由宿主工具 `dlopen` 加载：

- **R**：`zc-tool cc r ext.c -o ext.so` → R 里 `dyn.load("ext.so")`，再调 `.C` / `.Call`；
- **Python（外置）**：`zc-tool cc python ext.c -o ext.so` → `ctypes.CDLL("…/ext.so")`（内置 Python 仍然禁用 ctypes）；
- **JDK**：`javac -h` 出 JNI 头 → `zc-tool cc jdk … -o libext.so` → Java 里 `System.load("…/libext.so")`；
- **C#**：`zc-tool cc dotnet … -o ext.so` → `[DllImport]` / `NativeLibrary.Load`；
- **Dart**：`zc-tool cc dart … -o ext.so` → `DynamicLibrary.open`；
- 其余工具（`libtv` / `ffmpeg` / `curl` / `rust` / `imagemagick` / `sqlline` / `ssh`）用 glibc 头编纯 C 库；**Octave / PHP / OCR / LaTeX / Pandoc 这次编不了**（内置 GCC 是安卓版、和外置工具对不上，又没带它们的开发包；规则里带「没带开发包」的说明，`zc-tool cc octave` / `zc-tool cc php` / `zc-tool cc ocr` / `zc-tool cc latex` / `zc-tool cc pandoc` 直接 127）。
- 只收 `.c` / `.i` / `.o` / `.a`，**只支持 C**：拒绝 C++ 后缀（`.cpp` / `.cc` / `.hpp` …）和汇编；选项只放行 `-I` / `-isystem` / `-idirafter` / `-iquote` / `-D` / `-U` / `-include` / `-O*` / `-g*` / `-std=*` / `-x c`；拒绝 `-l` / `-L` / `-Wl,` / `-Xlinker` / `-B` / `-shared` / `-static` / `-nostdlib` / `@file` 等；`-I` 等目录只能是工作区里的相对路径。
- 输出必须是**当前工作区里的相对 `.so`**（不能以 `/` 开头、不能带 `..`、目录要先存在、不能是软链接或已存在的非普通文件）。
- **不能当工具内部（`R CMD SHLIB` / `build.rs` / `phpize`）的编译器**：工具内部自己调编译器的路不通（工具窄权限也读不到编译器和头）；`cargo` 的 `build.rs` 调 `cc`、R 的 `install.packages()` 调编译器这类，**如实说改成模型分步做**：由模型在 shell 里先 `zc-tool cc rust` / `zc-tool cc r` 编好库，再把库放进工作区交给工具加载（或等以后的外置全量版 GCC）。
- 失败码：125 用法错；127 工具没装、不支持（含 Octave / PHP / OCR / LaTeX / Pandoc 没带开发包）；126 工具被停用、输出越出工作区；2 参数或输入不合规矩；71 内存不够。

### `builtin`：外置工具调内置命令

外置工具进程里要调内置命令时写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> [参数…]`（模型 shell 里可写 `zc-tool builtin …`）。只放行**第一批 10 个**：`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`；别的名字（`bash`、`go`、`java` 系、`gcc` 全家等）直接 126。**内置 `yq` 不在这批名单里**（仍是 10 个），外置工具要处理 YAML 等数据时走下面的工作区转递，不要用 `builtin yq`。
内置 Poppler 的 `pdftotext`、`pdftoppm`、`pdfinfo` 也**不在**这批名单里（`zc-tool builtin pdftotext` 等一律返回 126）：外置工具需要 PDF 文本或栅格页时走工作区模型转递，由模型在自己的命令里调用 `pdftotext`/`pdftoppm`/`pdfinfo`。

- **`git` 用隔离空家**（`<App>/cache/builtin/git/home`）、禁用钩子、提交身份固定，**读不到用户的 `~/.gitconfig` / `~/.git-credentials`**。
- **内置子进程跑的是整机护栏**（能读写 App 目录和 `Download`、能读引擎和别的项目），比外置工具的窄权限宽；**白名单不是隔离**：放行 `make` / `node` 之后，它们的子孙照样能按 PATH 或绝对路径执行 `files/bin` 里任何程序。只在确实需要内置命令时用。
- **工具进程的 `PATH` 与自动拦截**：`cli_run` 等工具进程的 `PATH` 本来就是 `<App>/files/bin:/system/bin:/system/xbin`（有 `git` / `node` / `protoc` 等），但 `builtin` **不是自动拦截器**——PATH 里能看见不等于工具内部敲 `git` / `node` 会自动走 `builtin`，跨 bionic/glibc 或窄权限也不保证直接调得动；工具要调内置命令仍显式写上面那行完整路径。
- 失败码：125 用法错；126 命令不在白名单、规则缺条目、HOME / TMPDIR 不对；127 规则文件没写出来或内置程序不在；71 内存不够。

### `serve`：受控常驻服务（MCP 工具）

三个 MCP 工具：`cli_serve`（启动一个常驻服务，需用户确认）、`cli_stop`（按 id 停，需用户确认）、`cli_services`（列出全部工作区的服务，只读免确认）。这一版只支持已装且开着的 `php` / `python`（Vite / Node 开发服务器、`dotnet`、OCR / LaTeX、`pandoc server` 都不在范围；`nohup` 对 shell 函数不成立）。必须显式写端口（1024–65535）并在参数里绑 `127.0.0.1`（垫片不解析 `localhost`，`0.0.0.0` 会被拒；例如 `php -S 127.0.0.1:8000 -t .`、`python -m http.server 8000 --bind 127.0.0.1`）。常驻**不套 600 秒超时**，仍过 45% 内存预算和看门狗；日志在 `<工作区>/.zcode/artifacts/cli-serve/<id>.log`，登记在 `files/run/cli-serve.json`；停止时把 `cli_services` 给的 id 原样传给 `cli_stop`。

### 转递：第二批和只有 shell 函数的命令

`builtin` 只放行第一批 10 个。下面两类**一律走模型转递**（工具把输入放工作区 → 模型在自己的命令行里跑 → 输出放工作区 → 工具再读）：

- **第二批**：`bash`、`go`、`gofmt`、`java` / `javac` / `jar` / `keytool` / `jshell`、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`。
- **只有 shell 函数的**：`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`。其中 `cmake` / `ctest` / `ninja` 是 1.7.6 内置的 shell 函数，**不是新增的 `builtin` 命令**，外置工具需要时同样走模型转递；项目依赖 `cmake/fetchcontent`、`cmake/cpm` 按项目管理（见 `c-go-projects` 技能）。

三条规矩：

1. 工具里需要这些命令时**不要直接调名字**（会失败），也**不要用 `builtin`**（不提供）。
2. 输入、中间产物、输出**一律放工作区**（建议 `.zcode/artifacts/`）；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。
3. 工具**内部自己**调的（不会停下来等）不能指望自动走 `builtin`：`builtin` 不是自动拦截器，`PATH` 里有 `files/bin`（含 `git` / `node` 等）也不等于跨 bionic/glibc 或权限都能直接调；`composer` 调 git、Gradle 调 node 这类仍可能失败，需要时显式用 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin git/node …` 或模型转递；`cargo` 的 `build.rs` 调 cc、R 的 `install.packages()` 调编译器这类，如实说「改成模型分步做」（或等以后的外置全量版 GCC）。

### 跨侧交接：一律走工作区

- 模型 shell 的 `$TMPDIR` 是 App 缓存，外置工具没权限；外置工具的 `$TMPDIR` 是它自己家里的临时目录，模型也读写不到。**两边交接只能用当前工作区里的文件**（建议 `.zcode/artifacts/`），产物也落工作区，再按需要由你在工作区与 `Download` 之间搬运。
- **内置媒体工具、文档工具、内置 Python 不会自动调外置工具**（这一版没有做桥，媒体「窄桥」也没做）：需要外置能力时，由你单独跑外置工具，把输入从工作区交给它、产物读回工作区。内置 Python 仍保持隔离：审计钩子硬拒子进程，也不能用 ctypes / Java 互调。
- 内置命令和工具互调：脚本 / 构建系统调外置工具走 `zc-tool run`；外置工具调第一批内置命令走 `zc-tool builtin <命令>`；其余走模型转递。内置 `yq` 不是外置 CLI、也不在 `builtin` 名单里，和外置工具只按上面的工作区转递协作（模型 shell 里直接运行受限 `yq`，输入 / 输出都在当前工作区）。

### 失败码（统一入口）

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 / 2 | 工具自己的用法 / 业务错误（原样透传，如 `sqlline` 的 SQL 错是 2） |
| 71 | 入口自己内存不够（少见） |
| 124 | `cli_run` 超时（进程组已被结束） |
| 125 | 用法错（参数写错、缺 `-o`、子命令不认识） |
| 126 | 拒绝：工具被停用 / 参数或工作区越界 / 规则不对 / 启动失败 / 借用的运行时（如 JDK）没装或停用 |
| 127 | 没装、程序文件缺失、规则文件还没写出来、`cc` / `builtin` 不支持该工具或命令 |
| 128 + 信号号 | 被信号终止（或系统杀掉）；看门狗超内存另见 125 的 stderr 提示 |

看门狗（125 超内存）只在 `cli_run` 和 `cli_serve` 那条路有；命令行直跑没有运行期看门狗。

## 窄权限边界与红线

外置工具的权限**比模型自己的命令更窄**，而且**即使「文件访问范围」选了「整个存储」，外置工具依然走窄规则**：

- **可读写**：① 当前工作区；② 工具自己的家（`files/cli-home/<名字>`，只有该工具自身进程能读写，模型连读都不许）；③ 本项目依赖目录里属于它的子目录：`python` 的 `py-ext`（`PYTHONUSERBASE`）、`ffmpeg` 的 `ffmpeg-cache`、`rust` 的 `rust-cache`、`jdk` 的 `jdk-cache`（`GRADLE_USER_HOME` / `MAVEN_OPTS` / `ANDROID_USER_HOME`）、`dart` 的 `pub-cache`（`PUB_CACHE`）、`r` 的 `r-lib`（`R_LIBS_USER`）、`php` 的 `composer-cache`（`COMPOSER_CACHE_DIR`）、`dotnet` 的 `nuget`（`NUGET_PACKAGES` / `NUGET_HTTP_CACHE_PATH`）、`ocr` 的 `ocr-site`、`latex` 的 `latex-texmf`；这些项目级目录在「设置 → 项目管理 → 项目依赖」里按项目清理。`libtv`、`curl`、`octave`、`imagemagick`、`sqlline`、`ssh`、`pandoc` 没有专属依赖子目录（SSH 的密钥和 `known_hosts` 在 `.ssh` 里；Pandoc 的用户模板 / 参数文件放当前工作区用显式路径传，不要放模型读写不到的工具家）；④ `/dev`。
- **只读**：自己的程序目录（`files/cli/<名字>`）、对应 glibc 运行库（2.31；PHP / ImageMagick / C# / SSH / Pandoc 用 2.41）、CA 证书目录、系统只读目录（`/system`、`/vendor`、`/proc` 等）；**借了运行时的工具，运行时工具的目录对它只读（SQLLine 对 JDK 的目录；OCR / LaTeX 对「Python（外置）」的目录）**。
- **当前工作区里编出来的 glibc 程序**（只有清单里标了「会编译」的工具能运行它们——`rust`、`jdk`、`dart` 和 `dotnet`：`cargo run` / `cargo test` / build script、`jlink` 做出来的镜像里的 `java`、`dart compile exe` 编出来的程序、`dotnet build` / `publish` 编出来的 apphost 走的就是这条路）：只在启动器核对过的当前工作区里，权限比装好的工具更窄——拿不到工具自己的家。
- **一律拒绝**：**下载文件夹（`Download`）**、外部存储、其他项目和其他项目的依赖目录、App 配置与凭据、引擎其余目录、日志、其他工具的家、App 公共缓存。

必须遵守的红线：

1. **没有管理类工具**：你不能装、删、开关或换档；不要假装能装，也不要去别处下载二进制来跑。工具版本钉死，也没有升级换版这个动作。
2. **绝不让外置工具直接碰下载文件夹（`Download`）**：输入在 `Download` 里时，先由你拷进当前工作区再交给工具；工具的最终产物先落当前工作区，再调 `mcp__zcode_documents__present_file`（`paths` 数组）出卡，用户可点「存到下载文件夹」。白名单外的 `.tar.gz`、`.log`、`.so`、二进制等直接给路径，不要强出卡；用户明确要求存进 `Download` 时再由你单独搬运。
3. **不要碰工具的两个私有目录**：程序目录 `files/cli/<名字>/` 模型只读；工具家目录 `files/cli-home/<名字>/` 模型**连读都不许，更不许写或塞文件**。
4. **临时文件**：外置工具自己的 `$TMPDIR` 已被启动器指到它家目录下的 `tmp/`，工具内部临时文件用工具自己的接口（Python 的 `tempfile`）建；**模型 shell 的 `$TMPDIR` 是 App 缓存、外置工具没权限，跨侧交接一律用工作区里的文件**。不要用系统命令（`sh -c "echo … > …"`、`mktemp`）去建工具家的临时文件。
5. **不要拿系统命令去读外置工具碰不到的地方**：`python` 里 `subprocess` 起的 `/system/bin/cat`、R 的 `system()` 拉起的安卓 bionic 程序**受的是整机护栏而不是该工具的窄权限**，仍然只碰当前工作区和本项目依赖目录；要读文件用工具自己的接口（窄权限会拦住并给出原因）。**Pandoc 的外部子进程接口则全部禁用（模型使用规则，代码没有硬阻断）**：Lua `os.execute` / `io.popen` / `pandoc.pipe` 和外部 `--filter` 在本工具链一律禁止——这是模型纪律，Pandoc 本体未为此打补丁、启动器也不拦 `--filter` 参数，代码层面没有硬阻断；违规调用**行为不保证、可能直接失败**（glibc 2.41 libc 编译串里的 shell 路径是 `/bin/sh`，而安卓没有该路径且 `guard.c` / `glibc-shim.c` 不重写它，Pandoc 下未做真机实测，既不保证能起 bionic 子进程也不保证一定失败）。**若违规真的拉起了 bionic 子进程**，其权限是**顶层护栏范围**（安卓版 `libzcguard.so` 按顶层规则判：含 App 非保护区域和**其他 App 项目**，并按文件访问范围设置含 `Download` 或整个存储；秘密目录与命令底线等通用规则仍在），**不继承 Pandoc 的 glibc 窄权限**，绝不能把 Pandoc 主进程窄权限当成安全边界。Pandoc 的外部处理一律由模型分步做、走工作区模型转递；Lua filter 只用 `--lua-filter` 做进程内 AST / 文本变换。
6. **需要确认的调用走 App 确认流程**，不绕过。

## 出问题怎么判断

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `没有装「…」` / `<工具>：还没有装`（退出码 127） | 工具还没装 | 用人话请用户到「设置 → CLI」里点开对应条目看介绍并安装（你没有安装工具） |
| 开关已停用 / `被停用了` / `已在「设置 → CLI」里停用`（退出码 126） | 用户在「设置 → CLI」里关掉了这个工具的开关 | 如实告诉用户它当前是关闭状态（模型和终端都不能用），请去「设置 → CLI」把开关打开后再试，**不要自行绕过或擅自换路子** |
| 退出码 126，stderr 说 JDK（外置）没装 / 已停用（`sqlline`） | SQLLine（外置）借外置 JDK 的 `bin/java` 运行，JDK 没装或被停用 | 请用户先到「设置 → CLI」里装好并打开「JDK（外置）」，SQLLine 是它底下的可选子项；**不要换路子绕过** |
| 退出码 2，stderr 有 `Error: [SQLITE_ERROR]`（`sqlline`） | SQLLine 的 SQL 出错、连不上库或驱动不对 | 错误原文在 stderr（带一段 Java 栈）；先用 `-e "!tables"` 核对表名，改 SQL 重试；详情见 `cli-sqlline` |
| 退出码 125（`zc-tool` / `cli_run` 之前的用法错） | 参数写错、缺 `-o`、子命令不认识 | 看 stderr 的用法行，改对再跑 |
| 退出码 126（`zc-tool`：工具名 / `--program` 不合法、规则不对、启动失败、工具被停用） | 被入口或启动器拒绝 | 把 stderr 原文告诉用户；是停用就请用户去「设置 → CLI」打开开关，是路径写错就改对，不要绕 |
| 退出码 127（`zc-tool`：没装 / 程序文件缺失 / 规则文件还没写出来） | 没装、安装记录坏了，或引擎刚启动规则还没写好 | 规则没写出来等几秒再试；没装请用户去「设置 → CLI」装；记录坏了请用户删除再装 |
| `zc-tool cc` 退出码 127（「没带开发包」） | Octave / PHP / OCR / LaTeX / Pandoc 这次不支持编扩展 | 如实说这次编不了；R / Python / JDK / C# / Dart 按上面 `cc` 示例做 |
| `Permission denied` / `No such file or directory`（碰了 `Download`、其他项目或受保护目录） | 触发了外置工具的窄权限护栏（外置工具绝不碰下载文件夹，不受「整个存储」影响） | 绝不绕过；若是下载文件夹里的文件，由你在工作区和下载文件夹之间搬运；若是受保护目录或工具家目录，照实告知不允许访问 |
| `「…」的程序文件不见了` / `「…」的安装记录不完整`（退出码 127） | 程序文件丢失或残留坏记录 | 请用户到「设置 → CLI」里「清除记录」后重新安装 |
| `「…」不是官方 Linux 版（glibc）的程序，跑不了` | 工具不是官方 Linux（glibc）版 | 如实告诉用户这一版不支持，不要换跑法去试 |
| `护栏的规则文件还没写出来` / `读不到护栏的规则文件` | 引擎刚启动，规则文件还没写好 | 等几秒再试；一直如此就把原文告诉用户，别绕 |
| `找不到 CLI 的启动器` / `这一版安装包里缺…` / `启动失败：…` | 安装包里缺少 CLI 启动环境 | 原文告诉用户这个包的 CLI 环境不完整 |
| `没有这个工具：cli_xxx` | 你只有 `cli_list` / `cli_run` / `cli_serve` / `cli_stop` / `cli_services` 这五个工具，没有安装、删除或改设置的工具 | 改用这五个；安装、删除、开关、换档请用户去「设置 → CLI」 |
| 返回里带 `超时` / `超过 N 秒，已经结束`（退出码 124） | 没在时限内跑完，进程组已被结束 | 调大 `timeoutMs`（上限 600000）或改用命令行方式（常驻用 `cli_serve`）；带「没能确认它起的子进程都结束了」的照实转告用户 |
| 返回「被信号 … 终止」（退出码 128+信号号），或看门狗提示超内存上限（退出码 125） | 运行期超 `cli_run` / `cli_serve` 内存硬限被看门狗终止，或被系统杀掉 | 把信号和报错原文如实告诉用户，建议拆小任务、降内存占用或等其他重任务结束 |
| 退出码 126 且 stderr 有启动器 / 内存预算提示 | 后台内存超过 45% 预算被拒启，或启动器拒绝运行 | 把退出码和 stderr 原文告诉用户；若是预算不足，等其他重任务结束后再试 |

## 做不到的（如实说）

- 只支持**官方 Linux 版（glibc，arm64）**的程序；安卓版（如 Termux 软件源里的）、macOS / Windows 版、x86_64、静态链接程序都跑不了。
- 要 Docker、要显卡加速、要图形界面的工具不行；外置 SSH 没有交互终端（只能密钥认证、非交互命令），也只能连 IPv4。
- 只能用清单里由用户在「设置 → CLI」装好的工具；自己随手下载的二进制不能运行（见「涂鸦zcode使用引导」）。
- 模型没有安装、删除、开关或换档的工具；工具版本钉死、不会升版；模型也没法让内置媒体 / 文档 / 内置 Python 自动去调外置工具（没有桥，只走工作区文件交接）。
- `zc-tool cc` 只支持纯 C，不支持 C++ / Fortran / 汇编；Octave / PHP / OCR / LaTeX / Pandoc 这次编不了扩展。
- 直接按绝对路径执行工具程序仍然不行（要经 `zc-tool` / `cli_run`）；工具内部自己调编译器（`R CMD SHLIB` / `build.rs` / `phpize`）不行，改成模型分步做。

## 1.7.8 受控 JS 调试器（不是外置 CLI）

需要断点、单步、局部变量、只读表达式或 Node 文档脚本校验时，用内置 MCP `zcode_js`（19 个 `js_*` 工具，默认每次审批）。它不是第 18 个外置工具，不在「设置 → CLI」、不经 `cli_run`、不在 `zc-tool builtin` 名单，也不给普通 `node` / pnpm / `cli_serve` 注入启动参数。

- `js_start` 直接用工作区 `.js/.cjs/.mjs` 文件，或用 `packageScript` + `packageDir` + 显式 `phase`；只接受单个 `node <工作区脚本>` 和字面量参数，不经过 pnpm/sh。Worker fd3 + `connectToMainThread()`，没有 HTTP broker、TCP LISTEN 或 broker token。
- `js_print` 用封闭 AST 只读子集；任意 `evaluate`、函数调用、赋值、条件断点、attach、Worker 跟随都禁。`js_source` 只读工作区源码，`js_output` 增量读取输出，`js_verify` 只接受自然退出 0、且 `expectedOutput` 相对启动前基线有变化（大小、修改时间、SHA-256 任一不同，或启动前不存在）的产物；三者全同按旧产物报 `unchanged`，旧产物不冒充新结果。
- 目标进程组独立于普通 Node；bootstrap 首 `await` 前清理 execArgv/NODE_OPTIONS 并自验 `Dumpable==0`（内核的 `/proc/self/status` 不输出这一行时，按本线程 `/proc` 文件属主为 root 判定加固已生效）。`libzcjshard.so` 只做 `PR_SET_DUMPABLE(0)`，不改变其它工具或护栏。终端 PTY、CMake 步骤、条件断点和任意表达式本版不做。
