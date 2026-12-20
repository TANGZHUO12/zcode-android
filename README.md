<a id="zh"></a>

# 涂鸦zcode

中文 · [English](#english)

把 [ZCode](https://github.com/zai-org/ZCode)（桌面端的 AI 编程智能体）整个搬进安卓手机本地运行。

- 服务端和智能体跑在 App 自己的进程里（Node 24 交叉编译到 arm64），模型直连各厂商 API，不经过中转服务器。
- 界面是**原生**的 Kotlin / Jetpack Compose，不是 WebView 套壳。
- 不 root，不用 Termux / proot，不依赖开发者模式。
- 竖屏布局：顶上第一栏是六个入口，第二栏是当前页的子选项；系统状态栏照常显示，不做全屏。

包名 `com.tangzhuo.zcode.android`，应用名「涂鸦zcode」。许可证 MIT。

> 这个仓库是手机用的这条线。另有一条方屏线（3.5 英寸方形屏手机），包名 `com.tangzhuo.zcode`，
> 两者可以装在同一台手机上，数据不互通。

## 能力

**AI 智能体**
- 对话式派活，支持流式输出、工具调用、中断与追问、排队消息、计划模式、子智能体、工作流、技能、插件、MCP。
- 模型自选：自己的 API Key（OpenAI 兼容 / Anthropic 等），或登录官方账号。

**在手机上直接干活**
- 命令：系统自带的 toybox 两百来个命令，外加自带的 `node`、`rg`、`bash`、`patch`、`make`、`tree`、`zip`、`xz`、`jq`、`7zz`（7-Zip，压缩解压 7z / zip 等，rar / zstd 也能解）。
- 命令行工具：在「设置 → CLI」里按需安装**官方 Linux 版**的程序，装完在命令里直接写名字就能用。十六个：`libtv`（LibTV 画布与生成）、`Python（外置）`（CPython 3.13 + pip，按项目装包）、`ffmpeg（外置）`（9.1，补齐内置媒体做不到的无损快剪 / MP3 / GIF / MKV / 软字幕轨 / 4K / 不变调变速）、`curl（外置）`（7.74.0，上传、断点续传、cookie、看响应头；没装或关掉时命令里的 `curl` 回落到系统自带的）、`Rust（外置）`（1.100.1，`rustc` / `cargo` / 标准库，约 500 MB，建议 12 GB 内存及以上的手机；编出来的程序可以在当前工作区里直接跑）、`JDK（外置）`（完整版 OpenJDK 21.0.13.1 LTS，Temurin / Adoptium；下载约 196 MB、装好约 346 MB，建议 12 GB 内存及以上的手机；入口 `jdk` 就是 java，另有 `jdk-javac` / `jdk-jar` / `jdk-javap` / `jdk-javadoc` / `jdk-jmod` / `jdk-jlink` / `jdk-keytool` / `jdk-jshell`；**和项目级 JDK 17 并存、不接管 `java` / `javac`**，项目级那套照旧管 Gradle 和 `zc build`；编出来的程序、jlink 做的镜像可以在当前工作区里跑）、`Dart（外置）`（3.13.7，官方 Dart SDK；下载约 226 MB、装好约 644 MB，建议 12 GB 内存及以上的手机；入口只有 `dart`，子命令 `dart run / compile / pub / analyze / test`；编出来的可执行文件可以在当前工作区里直接跑）、`R工程（外置）`（R 4.5.1，CRAN 的 Debian 11 官方包：统计计算、数据处理、建模和出图；下载约 86 MB、装好约 146 MB，建议 8 GB 内存及以上的手机；预装 base 和 15 个推荐包，装不了新版本的包；入口 `r` 和 `r-script`）、`科学计算（外置）`（GNU Octave 6.2.0，开源软件、不是 MATLAB：矩阵运算、解方程、FFT、拟合这类数值计算；下载约 40 MB、装好约 112 MB，建议 8 GB 内存及以上的手机；只能算不能画图，要图就把数据存成 CSV 交给 Python 画；入口 `octave`）、`PHP（外置）`（PHP 8.4.29，Debian 13 官方包：跑 PHP 脚本、SQLite、gd、curl、intl、zip 等 29 个扩展，可用 Composer；下载约 35 MB、装好约 111 MB，建议 8 GB 内存及以上的手机；没有 fpm / apache / mysqli，不能用 mail()、System V IPC、FFI；入口 `php`）、`ImageMagick（外置）`（ImageMagick 7.1.1，Debian 13 官方包，带 Ghostscript 10.05 和两个中文字体：TIFF / PSD / 相机 RAW / SVG / PDF 等格式、透明通道、多图合成、动图逐帧、批量处理（mogrify）、拼图（montage）、精细滤镜和文字排版；下载约 52 MB、装好约 147 MB，建议 8 GB 内存及以上的手机；入口 `imagemagick`（程序本体 `magick`），另有 7 个映射入口）、`C#（外置）`（微软官方 .NET 10 SDK 10.0.405：新建、编译、运行、测试、发布 C# 工程，自带 ASP.NET Core、完整 ICU 语言时区和 NuGet 源配置；下载源只有微软官方服务器；下载约 237 MB、装好约 689 MB，建议 12 GB 内存及以上的手机；入口 `dotnet`）、`SQLLine（外置）`（SQLLine 1.12.0，JDBC 控制台，自带 SQLite / MySQL / PostgreSQL 三个纯 Java JDBC 驱动：sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15；是外置 JDK 的可选子项，自己只有几个 jar、借「JDK（外置）」的 `bin/java` 运行，要先装好并打开「JDK（外置）」才装得了、跑得了；下载约 19 MB、装好约 20 MB，建议 12 GB 内存及以上的手机；入口 `sqlline`，只能非交互：`-e` 执行 SQL / 元命令或 `-f` 跑 `.sql` 脚本，连 SQLite 用 `-d org.sqlite.JDBC`，连 MySQL 用 `-d com.mysql.cj.jdbc.Driver`、连 PostgreSQL 用 `-d org.postgresql.Driver`，账号用 `-n` / `-p`；没有 CSV 导入）、`SSH（外置）`（OpenSSH 10.0p2 客户端，二进制自报 10.0p2、包名 `openssh-client 1:10.0p1-7+deb13u4`，Debian 13 官方包，18 个包，用第二套 glibc 2.41：`ssh` / `scp` / `sftp` / `ssh-keygen` / `ssh-keyscan` / `ssh-add` / `ssh-agent`，能连远程主机执行命令、传文件、做端口转发，也让 git 走 SSH；只能密钥认证、没有交互终端、只能连 IPv4，密钥和 known_hosts 在工具自己的家，模型生成密钥、公钥给用户去加；下载约 5 MB、装好约 15 MB，建议 8 GB 内存及以上的手机）、`OCR（外置）`（PP-OCRv6 small 中文 / 英文 OCR，Apache-2.0，不用 OpenCV，模型与依赖随载荷本地带、运行时不联网；是「Python（外置）」卡片下的子项，借外置 Python 3.13 运行，要先装好并打开「Python（外置）」；识别工作区里的图片，输出逐行文本或带坐标的 JSON，默认最长边 1600，不能直接读 PDF；下载约 93 MB，首次项目运行离线解压约 167 MB 到项目依赖目录，建议 8 GB 内存及以上的手机；入口 `ocr`）、`LaTeX（外置）`（XeLaTeX + ctex + Fandol 中文排版，TeX Live 2020；是「Python（外置）」卡片下的子项，借外置 Python 3.13 运行，要先装好并打开「Python（外置）」；把工作区里的 `.tex` 编成文字可选中的 PDF，常用宏包有限、没有 tikz / tcolorbox / enumitem / biblatex 等，不能联网装宏包；下载约 122 MB、装好约 141 MB，首次项目运行再离线解出约 87 MB，建议 8 GB 内存及以上的手机；入口 `latex`）。每个工具有独立开关；`Python（外置）`、`ffmpeg（外置）`、`JDK（外置）`、`ImageMagick（外置）`、`SQLLine（外置）`、`OCR（外置）` 这六个有两档（Python 和 ffmpeg 与内置工具重叠、JDK 与项目级 JDK 17 重叠、ImageMagick 与内置图像工具分工、SQLLine 与内置 Python 的 sqlite3 分工、OCR 与内置看图 / `read_document` 分工），都是「省着用 / 大活优先」；`libtv` 只有开关，`Dart（外置）`、`R工程（外置）`、`科学计算（外置）`、`PHP（外置）`、`C#（外置）`、`SSH（外置）` `LaTeX（外置）` 没有两档。程序在 App 私有目录、登录凭据只有它自己的进程读得到；装、删、开关都在设置里由你自己管，模型只能列和跑。
- 终端：设置里开关，默认关；每行命令先过护栏。
- Python：内置 CPython 3.13（Chaquopy），带 numpy、pandas（数据分析）、openpyxl、python-dateutil、requests、PyYAML、black、isort、Pillow；asyncio 完整可用。
- Python 扩展（项目级，按需装、可清理）：`py-data` 画图（matplotlib，PNG / SVG / PDF）；`py-pdf` 处理 PDF；`py-office` 读写 Office（lxml / python-docx / python-pptx / XlsxWriter）；`py-db` 连数据库（纯 Python 驱动）。
- Go：自带整套工具链（`go`、`gofmt`、交叉编译、`go vet`）。手机上不能直接运行编出来的程序，所以 `go-run` / `go-test` 把程序编成 wasm、交给 Node 的 WASI 跑。
- C / C++：自带 TinyCC（`cc` / `tcc`）和 GNU GCC 16.2（`gcc` / `g++`），编出来的共享库用 `zc-run` 跑。
- **受控 GDB**：内置受控调试（不是外置 CLI 工具，没有 `gdb` 命令），模型只有 16 个结构化 `gdb_*` 工具；只调试 GDB 自己启动的、当前工作区里由内置 GCC 编出来的 bionic `.so`（`gcc -g -O0`，不要 strip）；没有 attach、没有任意 GDB / MI 命令、没有 Python / Guile、不能调试外置工具或系统进程；每次调用（包括只读）都要你确认，同一时刻只开一个会话。
- Java / Kotlin / Gradle：JDK、kotlinc、Gradle 是项目级依赖，第一次用时自动下载。
- 前端：内置 pnpm，能装纯 JS 的 npm 包；`vite build`、`vitest`、`tsc` 都能跑。
- Git：真的 git 命令（2.56.1，随安装包带），clone / commit / push / pull / 分支 / 合并 / 变基 / 暂存 / 子模块 / 标签都能用，http / https 都行；装了「SSH（外置）」并打开后 ssh 也行（引擎给模型命令预置 `GIT_SSH_COMMAND` / `GIT_SSH_VARIANT=ssh`）。
- 文档：`read_document` 读 docx / xlsx / pptx / pdf / rtf / odt / epub；写 Word / Excel / PPT（随包带 `docx`、`pptxgenjs`，Excel 用 openpyxl 或 pandas）；写完能自检（`docx_lint` / `xlsx_lint` / `pptx_lint`），能让模型看任意一页（`document_screenshot`）；Excel 公式能算（`xlsx_calc` 只算不写，`xlsx_calc_write` 把结果补进文件、要确认；只认常用函数）。
- Office 转 PDF：`document_pdf` 把 Word / Excel / PPT / PDF / 图片转成 PDF（图片型，文字不能选中）。
- 浏览器：内置浏览器，模型能打开网页、读内容、点击、输入、转 PDF、截图（面板没显示时走离屏渲染）。
- 看文件：项目页「文件」标签下的「查看」面板能看 PDF / Word / Excel / PPT；对话里的产物可以点开预览、分享、存到下载文件夹。
- 图片 / 视频 / 音频 / 字幕（15 个工具，全部本地处理、不联网）：图片格式互转（HEIC / WebP / AVIF）、压缩、裁剪旋转调色加水印、拼图、取主色；视频抽帧、图片序列做视频、剪辑 / 拼接 / 转码 / 压缩 / 变速 / 旋转 / 改比例、成片质检；音频提取、配音轨、混音、归一、淡入淡出、转码；文字稿生成 SRT、改字幕时间、烧进画面。长任务可后台跑、查进度、取消；同一时刻只跑一个重活，开工前查内存预算。
- **编安卓 App**：自带 aapt2、javac（项目 JDK）、d8、apksigner，能在手机上把纯 Java + XML 的工程编成 APK 并安装，也能把 `jniLibs` 里的 `.so` 一起打进包；Kotlin + Compose 的工程走 `zc init --gradle` 模板 + `gradle assembleDebug`（AGP / Kotlin / Compose / SDK 骨架都是项目级依赖，Gradle 的内存按设备预算自动定）。
- 无线调试：像电脑上的 adb——在「设置 → 权限 → 对外调试 → 无线调试」里配对一次（填另一台设备的 IP 地址和端口、6 位配对码），之后模型一直能用；只连一台。模型拿它看日志、跑命令、推拉文件、装应用（6 个 `adbw_*` 工具，每一步都要你点确认）；远程命令同样先过本机命令底线。配对用的私钥由 App 自己保管，用系统密钥库加密后存在 App 私有目录里。
- NAS 辅助：连局域网里的 NAS 工具站，把手机干不了的重活（大编译、ffmpeg、Chromium）分过去跑。

**界面**
- 六个页面：新建任务、工作流、插件市场、项目列表、设置、个人中心。
- 项目列表页常规三个标签：对话 / 预览 / 文件（不同屏，切换不影响引擎）；在设置里打开终端后另有「终端」标签。
- 22 个设置分区；深色浅色两套皮肤。
- 界面语言：在「设置 → 外观」里切换中文 / English，默认中文。
- 连续的工具调用自动折叠成一行「已执行 N 项」，点开逐条展开。
- 对话里的文字能长按选一部分复制（助手回复、用户消息、思考过程、工具输出、报错详情），整轮复制按钮照旧。
- 钩子调用不再逐条显示在对话流里，收进每一轮底部的锚形按钮，点开是浮窗（列出这一轮真正执行过的钩子；这一轮没有的话按钮不出现）。

**运行方式**
- 引擎是前台服务（`specialUse`），常驻通知显示运行状态。
- 有任务在跑时持有 `PARTIAL_WAKE_LOCK`，锁屏后任务继续跑。
- 建议在「设置 → 权限」里开电池优化豁免，并把这台设备加入厂商的后台白名单。
- 文件访问有护栏（只能读写工作区与 Download），命令有底线（几类灾难性命令永不执行）。

## 环境

- Android 10（API 29）及以上，arm64
- 构建：JDK 21、Android SDK（build-tools 36、platform android-37）、Node 24.14、Gradle wrapper 自带

## 安装

从 Releases 下载 APK 安装。首次启动会自动解压引擎包（约 30 MB），十几秒。

安装编号：App 在检查更新时会上传一个随机安装编号，仅用于安装数量统计，不用于任何其它用途。

## 构建

```bash
source tools/env.sh

# 首次：把上游 ZCode 源码拉下来（不进仓库），装它的依赖
git clone https://github.com/zai-org/ZCode.git upstream/ZCode
(cd upstream/ZCode && pnpm install --frozen-lockfile --ignore-scripts \
  --filter "@zcode/cli..." --filter "@zcode/server..." --filter "@zcode/web...")

# 只编安卓工程（用现有的引擎包）
cd android && ./gradlew :app:assembleDebug

# 连引擎包一起重打
node engine/build-engine.mjs
cd android && ./gradlew :app:assembleDebug

# 单元测试（不需要手机）
cd android && ./gradlew :app:testDebugUnitTest

# 正式包（需要自己的签名配置，见 app/build.gradle.kts）
tools/build-release.sh --no-engine
```

原生部分（Node、bash、ripgrep、TinyCC / GCC、git、Go 这些）随仓库带着，平时不用重编。要重编护栏、启动器这些自己写的原生程序，需要 NDK 27.2，跑 `tools/build-native.sh`；重编 git 本体用 `tools/build-git.py`。

装到设备：`tools/dev-cycle.sh --no-engine`。设备通过环境变量选：

```bash
export ZCODE_SERIAL_P26=<adb devices 里的序列号>      # 真机
ZCODE_DEVICE=p26 tools/dev-cycle.sh --no-engine
ZCODE_DEVICE=emu-portrait tools/dev-cycle.sh         # 模拟器（端口 5560）
```

没设置序列号时脚本会拒绝执行，避免命令落到别的设备上。

## 目录

```
android/          安卓工程（Kotlin / Compose 界面、引擎前台服务、内置 Python 宿主）
  prebuilts/      原生库（Node、ripgrep、bash、aapt2 及依赖、命令行工具）、编安卓 App 的 jar
engine/           引擎入口、预载脚本、打包脚本、内置技能说明、文档解析、git、pnpm
tools/            构建、装机、测试脚本
docs/             开发文档（不随仓库分发）
```

## 更新记录

**1.7.5** — 「设置 → CLI」新增 `OCR（外置）`（PP-OCRv6 small）和 `LaTeX（外置）`（XeLaTeX + ctex），外置工具从 14 个到 16 个；新增受控 GDB（16 个结构化 `gdb_*` 工具）；外置工具的依赖与缓存统一按项目管理并一次性清理工具家旧缓存；诊断探针控制文件挪进秘密目录；除 `libtv` 外显示名统一带「外置」；技能全量重审。

- **OCR（外置）**：「设置 → CLI」的第十五个工具，PP-OCRv6 small 中文 / 英文 OCR（Apache-2.0，不用 OpenCV，也不用 lite / OpenRAIL 模型）；14 个 wheel + 4 个模型文件（det / rec / 字典是 PP-OCRv6 small，方向分类是 PP-OCRv4 mobile）随载荷本地带齐，运行时不联网、不 pip、不调用 modelscope。是「Python（外置）」卡片下的子项，借外置 Python 3.13 的 `bin/python3.13` 运行，要先装好并打开「Python（外置）」。识别当前工作区里的图片（PNG / JPEG / WebP / BMP 等），输出逐行文本或带坐标的 JSON，默认最长边 1600；不能直接读 PDF（先转图片），不做可搜索 PDF 或表格结构化。首次在项目里运行会把依赖与模型离线解到当前项目的 `ocr-site`（约 167 MB），换项目或清理后离线重新解压。下载约 93 MB，建议 8 GB 内存及以上的手机；带「省着用 / 大活优先」两档（和内置看图 / `read_document` 分工）。
- **LaTeX（外置）**：「设置 → CLI」的第十六个工具，XeLaTeX + xdvipdfmx + ctex + Fandol 中文字体（Debian 11 的 TeX Live 2020）。是「Python（外置）」卡片下的子项，借外置 Python 3.13 运行，要先装好并打开「Python（外置）」。把工作区里的 `.tex` 编成文字可选中的 PDF（默认输出 `.zcode/artifacts/latex/`，固定两段编译、`-no-shell-escape`），支持公式和常用宏包；没有 tikz / tcolorbox / enumitem / biblatex 等，也没有 pdfLaTeX / LuaLaTeX / bibtex / biber / tlmgr，不能联网装宏包。首次在项目里运行会把宏包 / 字体载荷离线解到当前项目的 `latex-texmf`（约 87 MB）并生成 `xelatex.fmt`。下载约 122 MB、装好约 141 MB，建议 8 GB 内存及以上的手机。**只有开关、没有两档**。
- **依赖与缓存按项目管理**：清单新增共享 `depsEnv` 字段，由启动器和窄权限规则按当前工作区的项目依赖目录展开 `{deps}`，并排在静态 env 之后；允许 JDK 的 `GRADLE_USER_HOME` / `MAVEN_OPTS` / `ANDROID_USER_HOME`、Dart 的 `PUB_CACHE`、R 的 `R_LIBS_USER`、PHP 的 `COMPOSER_CACHE_DIR`、C# 的 `NUGET_PACKAGES` / `NUGET_HTTP_CACHE_PATH` 等。JDK（Gradle / Maven / Android 用户缓存）、Dart（pub 缓存）、R（库目录）、C#（NuGet 包与 HTTP 缓存）、PHP（Composer 下载缓存）的依赖缓存都移进「设置 → 项目管理 → 项目依赖」，按项目查看和清理；`NuGet.Config`、Composer 认证、Dart 凭据、R 配置和历史仍留在工具家。OCR 的依赖与模型、LaTeX 的宏包与字体也离线解到当前项目的依赖目录。
- **一次性旧缓存清理**：升级后引擎启动时对工具家里旧的依赖缓存做一次保守清理——只处理已知的依赖 / 缓存子目录（如 JDK 的 `.gradle/caches` / `.gradle/wrapper/dists` / `.m2/repository`、Dart 的 `.pub-cache` 依赖子目录、R 的 `library`、C# 的 `.nuget/packages`、PHP 的 Composer 缓存、Python 的 pip 缓存、Rust 的 cargo registry / git 等），启动时只改名、之后异步分批删除；**不碰凭据、配置、历史、tmp 和工作区**，遇到符号链接 / 非目录 / 异常整项跳过，失败只记日志、不影响引擎启动。
- **受控 GDB**：内置 GDB 18.1（无 Python / Guile / debuginfod，保留 MI），不放进 `files/bin`、不提供 `gdb` 命令；模型只有 16 个结构化 `gdb_*` 工具（启动 / 停止 / 重启；断点增加 / 列表 / 删除；继续 / 单步 / 下一步 / 跳出；调用栈；局部变量；看值；读内存；读源码；状态），**每次调用（包括只读）都要用户确认**、不进免确认清单，同一时刻只开一个会话；只调试 GDB 自己启动的、当前工作区里由内置 GCC 编出来的 bionic `.so`（`gcc -g -O0`，不要 strip）；没有 attach、没有任意 GDB / MI 命令、没有 shell / Python / Guile，不能调试外置工具或系统进程；模型侧是每会话 stdio MCP，工作区只取可信会话目录；自动脚本全部关闭，只对受保护的 App 自带 `libthread_db` 开放精确路径，保留多线程调试；GDB 和目标的环境都从零构造，GDB 带专用沙箱 `libzcgdbfs.so`，目标由 `libzcrun.so` 带文件护栏启动；GDB 运行数据 `files/gdb` 受保护。
- **诊断探针控制文件**：诊断自检的控制文件从模型可写的 `files/diag.flag` 挪到秘密目录 `files/run/private/diag.flag`，模型读写都被拦，只能由电脑在诊断包上经 `run-as` 放入。
- **显示名与技能**：除 `libtv` 外所有外置工具显示名统一带「外置」（`ffmpeg（外置）`、`curl（外置）`、`R工程（外置）`、`科学计算（外置）` 等；英文对应 `(external)`）；14 份内置技能、16 份随行技能和各 MCP 工具说明按 1.7.5 的事实全量重审。

**1.7.4** — 统一入口 `zc-tool` 落地（外置工具从此都经它调用：`run` / `cc` / `builtin` / `serve` 四个动作，第二批和只有 shell 函数的走模型转递）；「设置 → CLI」新增 `SQLLine（外置）`（SQLLine 1.12.0，JDBC 控制台，自带 SQLite / MySQL / PostgreSQL 三个 JDBC 驱动：sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15）和 `SSH（外置）`（OpenSSH 10.0p2 客户端，能连远程主机、传文件、端口转发，也让 git 走 SSH）；内置 `protoc` 36.2 和内置密码箱（`vault_save` / `vault_list` / `vault_delete`）；浏览器加调试三件套和 `browser_eval`；闲时任务关掉；三件信任问题收口。

- **统一入口 `zc-tool`**：`files/bin/zc-tool`（真身 `libzctool.so`）成为跑外置工具的唯一入口——命令行函数、`cli_run`、脚本、构建系统、跨工具互调都走它；它按安装位置推 App 目录、按目标工具重算工具的家、拼好启动器要的环境，启动器的核查一样不少。四个动作：① `run`（跑工具；脚本 / 构建系统 / 跨工具互调专用，跨工具互调不再 126；`--program <相对路径>` 选多入口或借运行时的工具）；② `cc`（用内置 GCC 给外置工具编**纯 C** 零依赖共享库：自动按工具的 glibc 2.31 / 2.41 带头和开发头，产物由宿主 `dlopen`——R `dyn.load`、Python `ctypes`、JDK `System.load`、C# `DllImport` / `NativeLibrary.Load`、Dart `DynamicLibrary.open`；只收 `.c` / `.i` / `.o` / `.a`，拒绝 C++ 后缀和 `-l` / `-Wl,` / `@file` / `-B` / `-shared` 等，输出必须是工作区里的相对 `.so`；Octave / PHP 这次没带开发包、直接 127；不能当 `R CMD SHLIB` / `build.rs` / `phpize` 的编译器）；③ `builtin`（外置工具调内置命令，只放行第一批十个：`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`；`git` 用隔离空家、禁用钩子、读不到 `~/.gitconfig` / `~/.git-credentials`；内置子进程跑整机护栏、白名单不是隔离、不改工具进程的 PATH，必须显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`）；④ `serve`（受控常驻：`cli_serve` / `cli_stop` / `cli_services` 三个 MCP 工具，前两个要用户确认、第三个只读免确认；只支持已装且开着的 php / python，必须显式写端口并绑 `127.0.0.1`，不套 600 秒）。其余第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`）走模型转递：输入 / 中间产物 / 输出一律放工作区（建议 `.zcode/artifacts/`），`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接；工具内部自己调的（`cargo` 的 `build.rs` 调 cc、R 的 `install.packages()` 调编译器）改成模型分步做。工具版本钉死、没有升级入口。
- **内置 `protoc` 36.2**：Protocol Buffers 编译器，能生成 C++ / C# / Java / Kotlin / Objective-C / PHP / Python / Ruby 和描述符集合，标准 `.proto` 库自动 `-I`（只读），带三个 upb 插件；Go / Dart / gRPC 插件在手机上跑不起来，Gradle 的 protobuf 插件也不行；`protoc` 是 shell 函数（脚本里用 `$ZCODE_PROTOC` / `$ZCODE_PROTOC_INCLUDE`），外置 Rust 的 `prost-build` 经统一入口的 PATH 能按名字找到它。新技能 `protobuf`。
- **浏览器调试三件套 + `browser_eval`**：浏览器工具从 13 个到 17 个——`browser_console` / `browser_network` / `browser_dom` 只读（脱敏、条数 / 体积上限在 App 里强制做、只存内存、页面内容不当指令执行）；`browser_eval` 每次调用都要用户确认、不进免确认清单（能读 cookie / localStorage、改页面状态、带登录态发同源请求，说明里写明风险）。
- **内置密码箱**：`vault_save` / `vault_list` / `vault_delete` 三个工具；模型读不到密码（没有读取工具、也没有 `vault_use`），每次操作都要用户在弹窗里输入密码箱密码（6 位密码 + 设备钥匙、限速和锁定在 App / 引擎进程里）；对话里说过的密码仍留在会话库里，要如实告诉用户。新技能 `vault`。
- **闲时任务关掉**：引擎补丁让 `OffPeakCreate` / `OffPeakList` 两个工具对所有会话隐藏（安卓没有这个功能的界面和调度，模型调了也不会执行）。
- **三件信任问题收口**：① 模型环境里不再有访问令牌和 CLI 管理令牌（引擎就绪后从 `process.env` 删掉；状态文件挪进 `files/run/private/` 秘密目录，旧的 `files/run/access-token` / `engine-status.json` 迁走 / 清掉）；② 启动器「嵌套启动」不再看模型能改的 `ZCODE_CLI_TOOL` 环境变量，改看父进程的内核事实（`/proc/<ppid>/exe`）；③ 密码箱 `files/vault` 和 `files/run/private` 收进受保护 / 秘密名单（`~/.zcode/v2` 不在 Node / 原生护栏名单里，故意——智能体自己要读凭据）。
- **技能和 MCP 说明全量更新**：14 份内置技能 + 14 份随行技能 + 6 个 MCP 的工具说明 + 英文介绍表 + README 对齐 1.7.4 的事实（统一入口、转递、`cc`、`builtin`、`serve`、`$TMPDIR` 只是模型 shell 的临时目录、跨侧交接走工作区、`magick` → `imagemagick`、版本钉死、外置工具十四个）。

- **SQLLine（外置）**：「设置 → CLI」的第十三个工具，也是外置 JDK 的可选子项——装好并打开「JDK（外置）」之后才出现；它自己只有几个 jar，借外置 JDK 的 `bin/java` 运行，JDK 没装或被停用时装不了、也跑不了。下载约 19 MB、装好约 20 MB，建议 12 GB 内存及以上的手机。入口 `sqlline`（命令行函数 `sqlline`，`zc_cli sqlline …` 等价），只能非交互：`-e` 执行 SQL 或元命令、`-f` 跑 `.sql` 脚本，交互提示符用不了；连 SQLite 用 `-d org.sqlite.JDBC`，地址 `-u "jdbc:sqlite:<路径>"`；连 MySQL 用 `-d com.mysql.cj.jdbc.Driver`、`-u "jdbc:mysql://<主机>:<端口>/<库>"`，连 PostgreSQL 用 `-d org.postgresql.Driver`、`-u "jdbc:postgresql://<主机>:<端口>/<库>"`，用户名密码用 `-n <用户> -p <密码>`。能建表、增删改查、事务，看表结构（`!tables` / `!columns` 等元命令），换输出格式（`csv` / `tsv` / `json` / `vertical` 等），FTS5 / JSON 函数 / RTREE / 数学函数都编进去了（SQLite 3.55.0）；自带 SQLite / MySQL / PostgreSQL 三个纯 Java 驱动，没有 CSV 导入。和内置 Python 的 `sqlite3` 分工、带「省着用 / 大活优先」两档：默认省着用，平时查 SQLite 用内置 `python_run`，要看表结构、换输出格式、跑 `.sql` 脚本才用它；大活优先时成批 SQL、大库、反复查直接用。窄权限：读写当前工作区和自己的家，外置 JDK 的目录只读（借它的 java），碰不到下载文件夹、别的项目和 App 配置。

- **SSH（外置）**：「设置 → CLI」的第十四个工具，OpenSSH 10.0p2 客户端（二进制自报 10.0p2；Debian 13 包 `openssh-client 1:10.0p1-7+deb13u4`，18 个包，用第二套 glibc 2.41）。下载约 5 MB、装好约 15 MB，共 48 个文件（含 `LICENSES/` 里 18 个包的版权原文），另带附件 `SOURCES.txt`。全部可执行文件都装：主入口 `ssh`，另有 `scp`、`sftp`、`ssh-keygen`、`ssh-keyscan`、`ssh-add`、`ssh-agent` 六个入口（`ssh-copy-id` 是 `#!` 脚本，经启动器跑不了，不要调）。**只有一个开关、没有两档**；默认不装、不启用。硬限制：安卓没有伪终端，只能密钥认证（密钥不设口令；密码、口令和未知主机的确认都做不了，未知主机直接拒、不挂起）；只能连 IPv4；安卓没有 `/etc/passwd`，启动器按清单的 `passwd: true` 设 `ZC_PASSWD`，垫片如实回答 `getpwuid` / `getpwnam`（否则 `ssh` 一启动就退出 255）。密钥由模型用 `ssh-keygen` 生成在工具自己的家 `files/cli-home/ssh/.ssh/`，公钥打给用户去服务器 / GitHub 添加；`known_hosts` 也在这个家里。`scp` / `sftp` 传文件、`-L` / `-R` / `-D` 端口转发都能用。装了并打开时，引擎给模型命令预置 `GIT_SSH_COMMAND=<nativeDir>/libzctool.so run ssh` 和 `GIT_SSH_VARIANT=ssh`，`git clone / ls-remote / push` 走 `git@…` / `ssh://` 也行；关掉开关后 git 走 SSH 也停（启动器 126）。窄权限：读写当前工作区和自己的家（`.ssh`），别的工具、下载文件夹、别的项目、引擎和凭据都碰不到。**风险**：模型能通过 `scp` / `sftp` 把工具家里的私钥外传；护栏管文件、管不到网络；远端权限等于那把密钥在服务器上的权限——密码箱的 SSH 密钥条目做好之前请用专门的低权限密钥，并在服务器 `authorized_keys` 加 `restrict` / `from=`。

**1.7.3** — 紧急更新：修两个问题，都在界面上，不涉及引擎和命令行工具。
- **项目管理里移除 / 恢复项目报错**：以前一删就报「Provided value cannot be bound to SQLite parameter 3」，项目删不掉。原因是发给服务端的参数形状不对，已改成服务端认的写法，移除和恢复都能用了（移除仍是软删除：会话保留、磁盘上的文件不动，可以在「已移除的项目」里恢复）。顺带修了同一个页面上的一个小问题：做完一次移除 / 改名 / 置顶后按钮一直变灰，要刷新或重进才恢复。
- **计划模式的确认卡**：① 卡片不能滚动，长计划只能看到最上面一截，还把上面的对话挤没了——现在卡片最多占屏幕七成，内容在卡片里滚；② 卡片不显示计划正文——现在显示模型写的完整计划；③ 点「批准」会被当成拒绝（答案的格式和服务端对不上）——现在点「批准」直接生效，什么都不填就确认也算批准，只在文字框里写意见就是「不批准，按这些意见改」。
- **普通提问卡**：同一个答案格式问题也影响它——用户选的答案一直传不到模型手里，现在能传到了；卡片的样子没变。

**1.7.2** — 「设置 → CLI」新增三个外置工具：`PHP（外置）`（PHP 8.4.29）、`ImageMagick（外置）`（ImageMagick 7.1.1，带 Ghostscript 10.05）和 `C#（外置）`（微软官方 .NET 10 SDK 10.0.405）；全部外置工具的时间跟设备时区走；个人套餐额度卡的数字改成和进度条一致的剩余口径；平台加了第二套 glibc 2.41 运行库和共用的时区数据库；安装器支持附加 .deb、往工具的家预置配置、按清单调大解包上限，下载源测速更稳。

- **PHP（外置）**：第十个工具，PHP 8.4.29（Debian 13 官方包，命令行 `php`），带 29 个扩展（curl / sqlite3 / gd / intl / mbstring / zip 等）、可用 Composer；下载约 35 MB、装好约 111 MB，建议 8 GB 内存及以上的手机；用第二套 glibc 2.41。没有 fpm / apache / mysqli，不能用 mail()、System V IPC、FFI；自带时区数据库，默认 UTC。
- **ImageMagick（外置）**：第十一个工具，ImageMagick 7.1.1（Debian 13 官方包），全部模块 + HEIC / AVIF 读写 + Ghostscript 10.05（读 PDF / PS / EPS）+ 两个中文字体；补足内置图像工具做不到的 TIFF / PSD / 相机 RAW / SVG / PDF、透明通道、多图合成、动图逐帧、批量处理、拼图、精细滤镜和文字排版；下载约 52 MB、装好约 147 MB，建议 8 GB 内存及以上的手机；入口 `magick` 和 7 个可用的映射入口（第 8 个 conjure 依赖的 MSL 被安全策略禁用）；两档只管模型平时先用内置还是先用外置；安全加固在它自己的配置里（外部代理只放行 Ghostscript、关网络取图 / 管道 / MSL）。
- **C#（外置）**：第十二个工具，微软官方 .NET 10 SDK 10.0.405（长期支持版）：新建、编译、运行、测试、发布 C# 工程，自带 ASP.NET Core 和完整的 ICU 语言时区数据；NuGet 源安装时就配好（官方 + 华为云）；下载源只有微软官方服务器；下载约 237 MB、装好约 689 MB，建议 12 GB 内存及以上的手机；入口 `dotnet`；只有开关、没有两档。会编译，编出来的程序可以在当前工作区里直接跑。
- **时区**：所有外置工具（老工具 + C#）的本地时间跟设备时区走（启动器设 `TZ`，并把引擎里共用的时区数据库交给工具）；Python 的 `zoneinfo`、R 的时区换算、Octave / Dart / JDK 等的本地时间现在是正确的（之前是 UTC）。
- **套餐用量**：额度卡右上角那行小字改成「剩余 X / Y 单位」（英文 `X / Y credits left`），和卡片大字、进度条的剩余口径一致。
- **其它**：修复 / 补齐了把新工具装上手机后的几处问题（ImageMagick 模块目录要带 `.la` 描述文件、Ghostscript 需要 ICC 配置目录和按绝对路径放行、NuGet 配置放到这版 NuGet 真正读取的 `~/.nuget/NuGet/NuGet.Config`）；Debian 包来源加了 `snapshot.debian.org` 历史归档兜底。

**1.7.1** — 紧急更新：修登录页上「暂时跳过」没反应。全新安装、不想登录账号的用户，点「使用 API key」→「暂时跳过」现在能直接进主界面（和官方桌面版一致）。

**1.7.0** — 「设置 → CLI」新增外置 R 4.5.1（「R工程」）和 GNU Octave 6.2.0（「科学计算」）；修设置里的钩子删不掉；修个人套餐额度卡的数字（带积分单位）；设置 → 通用新增问题反馈邮箱；护栏补上 `execl` 一家。

- **外置 R 4.5.1（「R工程」）**：「设置 → CLI」的第八个工具，CRAN 给 Debian 11 编的官方包（base + 15 个推荐包），下载约 86 MB、装好约 146 MB，建议 8 GB 内存及以上的手机。入口 `r`（R 本体）和 `r-script`（`R --slave --no-echo -f`）；装不了新版本的包（没有编译器）；没有显示服务器开不了窗口，出图存成 png / svg / pdf 文件，图里的中文直接能显示（要中文 PDF 用 `cairo_pdf()`）。
- **外置 GNU Octave 6.2.0（「科学计算」）**：「设置 → CLI」的第九个工具，开源的数值计算软件（**不是 MATLAB**，语法和 MATLAB 高度兼容），下载约 40 MB、装好约 112 MB，建议 8 GB 内存及以上的手机。入口 `octave`；矩阵、线性方程、FFT、拟合、常微分方程、线性规划、凸包与三角化；只能算不能画图（要图把数据存成 CSV 交给内置 Python 的 matplotlib）；装不了扩展包。
- **钩子删不掉**：修了一个运算符优先级的错——用户自己建的钩子被分到「旧版」分组，那里只有「导入」没有「删除」；现在在「已安装」里，能编辑能删。
- **套餐额度数字**：个人套餐（智谱按积分计）的额度卡以前把接口的总额度当成已用（显示成「2.8万 / 5.6万」）；改成正确的已用 / 总额度，并标上单位（积分 / tokens / 次）。
- **问题反馈**：设置 → 通用的更新卡片下面加了一行作者邮箱。
- **护栏与启动器**：启动器按清单设死一组环境变量（R、Octave 需要）、清单里不许覆盖启动器自己的变量；护栏补上 `execl` / `execle` / `execlp` 入口的检查（以前漏了，程序可以借它们绕过命令底线）。

**1.6.9** — 「设置 → CLI」新增外置 JDK 21 和外置 Dart SDK 3.13.7；界面中英双语（只做界面层）；对话流不再逐条显示钩子调用；修内置 Python 内存看门狗的误杀；修外置工具在 App 进程里接不到连接的平台级毛病；外置 Python 能起监听服务了；Python / ffmpeg 的下载多一个镜像。

- **外置 JDK 21**：「设置 → CLI」的第六个工具，完整版 OpenJDK 21.0.13.1 LTS（Temurin / Adoptium），下载约 196 MB、装好约 346 MB，建议 12 GB 内存及以上的手机。和项目级 JDK 17 **并存、不接管 `java` / `javac`**（Gradle 和 `zc build` 照旧走项目级那套）；主入口 `jdk` 就是 java，完整版工具用带前缀的入口：`jdk-javac` / `jdk-jar` / `jdk-javap` / `jdk-javadoc` / `jdk-jmod` / `jdk-jlink` / `jdk-keytool` / `jdk-jshell`。带 UTF-8 locale 数据，中文输出和中文文件名直接正常；编出来的程序、jlink 做的镜像可以在当前工作区里跑；配「省着用 / 大活优先」两档，默认「省着用」。
- **外置 Dart SDK 3.13.7**：「设置 → CLI」的第七个工具，官方 Dart SDK（Linux arm64 版），下载约 226 MB、装好约 644 MB，建议 12 GB 内存及以上的手机。入口只有 `dart`，子命令写成 `dart run` / `dart compile` / `dart pub` / `dart analyze` / `dart test`；`dart compile exe` 编出来的可执行文件可以在当前工作区里直接运行。App 里没有内置 Dart、和内置工具不重叠，所以只有开关、没有两档。版本钉在 3.13.7：3.14 起要求更新的 glibc，在手机上加载不了。
- **界面中英双语**（只做界面层）：「设置 → 外观 → 界面语言」里切换中文 / English，默认中文，老用户升级后什么都不变。给模型看的技能和工具说明仍是中文。
- **对话流不显示钩子调用**：以前一轮里每个钩子调用各占一行；现在收进这一轮底部的锚形按钮，点开是浮窗，列出这一轮真正执行过的钩子（来源、耗时、异常状态）。这一轮没执行过钩子时按钮不出现。
- **修内置 Python 的内存看门狗**：读不到内存数时（比如脚本把文件描述符耗光、`/proc/self/status` 读不了）被当成「超过上限」，正在跑的脚本 0.5 秒内就被结束，还告诉模型「内存超限」；现在只有读到了、而且确实超过上限才结束。
- **修外置工具在 App 进程里接不到连接**：安卓给 App 进程的系统调用是白名单式的，Debian 11 的 glibc 里 `accept()` 发的是老系统调用号，被系统拦下后垫片让这次调用看起来成功了（返回的其实是监听描述符本身那个数）——经 glibc 的 `accept()` 接连接的程序，一个连接也接不到（实测复现的是 `jshell`；凡是靠它接本地连接的程序都一样）。调试身份（`run-as`）下没有这层白名单，以前在那里测都是绿的，所以一直没发现。现在 `accept()` 改走 `accept4`；「被安卓系统拦下的系统调用」也从假成功改成如实失败（返回「不支持」），程序走自己的出错分支。
- **外置 Python 能起监听服务了**（实测 `python -m http.server`）：原因是垫片的 `getaddrinfo` 以前不认空主机名（要监听所有地址的 `bind(("", 端口))` 这种写法一律报「不认识的名字」），现在给出通配地址或回环地址。
- **下载镜像**：Python 和 ffmpeg 各多一个 GitHub 加速镜像。

**1.6.8** — 外置 curl 和 Rust 进「设置 → CLI」；Excel 公式能算；对话里能选字复制；浏览器截图修根因；无线调试补本机路径护栏；护栏补丁（不再依赖 dlsym）。

- **外置 curl**：Debian 11 官方包的 curl 7.74.0（安装时从 Debian 官方归档和镜像站直接下载，上传、断点续传、cookie、看响应头）；没装或关掉时，命令里的 `curl` 回落到系统自带的。
- **外置 Rust**：官方 1.100.1（`rustc` / `cargo` / 标准库），装好约 500 MB，建议 12 GB 内存及以上的手机；**编出来的程序可以在当前工作区里直接运行**（`cargo run` / `cargo test`、build script），权限比装好的工具更窄；cargo 的缓存按项目放在「项目管理 → 项目依赖」。
- **Excel 公式**：`read_document` 以前把公式格读成「公式 + 数值」（每个真实 Excel 都读错），已修；新增 `xlsx_calc`（只算不写）和 `xlsx_calc_write`（把结果补进文件，要确认）。
- **对话里能选字复制**：长按助手回复、用户消息、展开的思考过程和工具输出、报错详情，拖水滴选一部分，用系统菜单复制；整轮「复制」照旧，且不再夹带内部的引用指令。
- **浏览器截图**：`window()` 自 1.5.8 起恒为空、面板显示着时一次都没截到（静默退到离屏重载），已修；结果里多了 `captureMethod`；离屏截图遇到 WebGL 页面会等它画出两帧。
- **无线调试**：`push` / `pull` / `install` 的本机路径现在过文件护栏的判定（以前只做了解析，模型能把本机任意可读的文件推走）。
- **护栏**：glibc 版护栏和垫片不再用 `dlsym`（自己查符号表），官方 rustc 不再卡死、不链 libdl 的程序不再崩；判定规则没变。
- **启动器**：工作区两种写法都认（以前命令行那条路会静默退回默认工作区），不对就拒绝；工具自带的 `lib` 进库搜索路径；嵌套启动按小值预留内存。
- **顺手修**：模型用命令起的子进程里，文件护栏自己的拦截记录以前写不进去，现在能写了；`build-native.sh --check` 现在会重算源码哈希（改了原生代码没重编会被拦住）。
- 内置技能和 MCP 工具说明按 1.6.7 / 1.6.8 的实现对了一遍；设置页新增两个工具的图标。

**1.6.7** — 换图标（桌面图标、主题层、常驻通知），CLI 重构（外置 Python 3.13 / ffmpeg 9.1、设置页安装、每工具开关与两档、随行技能、窄权限、内存保护、公共 CA 证书）。

- **图标**：桌面图标换成彩色涂鸦 Z（满铺版），另配主题图标层和状态栏用的白色 Z 小图标。源图和生成脚本在 `素材/launcher/`。
- **设置页装 CLI**：装、删、开关、换档都在「设置 → CLI」由你做；装是异步的，能看到下载 MB / 百分比 / 阶段，装完自动清下载包。模型手里只有 `cli_list` 和 `cli_run`，没有安装和删除的工具。
- **两档**：外置 Python 和 ffmpeg 各配「省着用（默认）/ 大活优先」，只影响模型选内置还是外置，不改任何权限。`libtv` 没有内置对应物，只有开关。
- **随行技能**：`cli-libtv` / `cli-python` / `cli-ffmpeg` 在工具已装且开关开着时自动出现，关掉或卸载就消失。
- **权限更窄**：外置工具只能读写当前工作区、自己的家和本项目依赖目录，**不碰下载文件夹**（不受「整个存储」档影响）；工具自己再起的子进程只多一个临时目录。
- **内存**：启动前过 45% 后台内存预算；`cli_run` 跑 Python 超过 1 GB、ffmpeg 超过 1.5 GB 会被停掉；建议 12 GB 内存及以上的手机用 ffmpeg。
- **顺手修**：老用户已装的 `libtv` 升级后照旧开着、登录不丢；外置工具联网能正常校验证书；pip 缓存默认关、包装进「项目管理 → 项目依赖」。

**1.6.6** — 两件大功能（命令行工具、图片视频音频字幕），外加护栏补五处早就存在的缺口。

- **命令行工具**：能让模型在对话里装「官方 Linux 版」的程序（第一版是 `libtv`：操作 LibTV 画布、生成图片和视频、下载产物）。装完当场就能用——命令里直接写 `libtv …`，或者让模型用 `cli_run` 跑。glibc 运行时和加载器随包带，程序放在 App 私有目录、它的「家」（登录凭据、缓存）单独放一处：**模型读不到那里的凭据**，只有那个工具自己的进程读写得了。删除和「清除登录」在「设置 → CLI」里（装不在这里，删也不在模型手里）。
- **图片 / 视频 / 音频 / 字幕，15 个工具，全部在手机本地做、不联网**：
  - 图片：HEIC / WebP / AVIF 互转、压到指定体积、裁剪旋转调色滤镜加水印、拼长图 / 九宫格、动图取第一帧、取主色。超过 1200 万像素的图自动先缩小再做，返回里会写「原图 X 万像素、已按 Y 万像素处理」。
  - 视频：看底子、抽帧（抽出来的图直接给模型看）、图片序列做成视频（AI 生成视频走这条路）、剪辑 / 拼接 / 转码 / 压到指定大小 / 变速 / 旋转 / 改比例 / 去音轨、成片质检。输出默认 1080p（不做 4K），长任务可以后台跑、查进度、取消。
  - 音频：看底子、画波形、从视频里提取音轨、给视频配音轨、裁剪拼接混音调音量淡入淡出转码。
  - 字幕：文字稿生成 SRT（断句、每行字数、时间都由工具算好）、改已有字幕的时间、烧进画面（长句自动缩字号或拆行，一个字都不丢）。MP4 装不了字幕轨，软字幕只能把 `.srt` 和成片一起给。
  - 产物会出现在对话里的产物卡片上，视频音频点开能直接播。
- **Python 进程的内存上限从 500MB 提到 1GB**，处理大一点的数据不会再轻易被结束。
- **护栏补了五处缺口**（都是从更早版本就有的）：环境变量改不掉护栏自己的规则（以前命令前加一个变量就能让它只记录不拦）；几种起程序的路子补上（`execveat`、按名字起的 `posix_spawnp`、`system` / `popen`，以前能借它们绕过去）；符号链接里带「..」绕不进受保护的目录（以前能读到偏好里的令牌）；硬链接不能再把受保护的文件链到工作区改写；受保护的目录连列目录都不行了。
- 修：媒体工具起不来（媒体进程拉不起来）；命令行工具把子命令多传一遍（`libtv status` 报错）；给视频配音轨失败；图片序列做成视频失败；没音轨的视频剪完凭空多一条静音轨。
- 出包检查加关卡：安装包里的引擎必须是刚打的那份、关键文件和技能齐全、CLI 的原生库在安装库里，对不上就不出包（这一版就是被这类问题咬过一次）。

**1.6.5** — 五件新东西，外加三处只有真机上才暴露的修复。

- **无线调试**：像电脑上的 adb——在「设置 → 权限 → 对外调试 → 无线调试」里配对一次（填另一台安卓设备「使用配对码配对设备」窗口上的 IP、端口和 6 位配对码），之后一直能用；只连一台。模型有 6 个 `adbw_*` 工具（看设备、连接、执行命令、推文件、拉文件、装应用），每一步都要你点确认，远程命令同样先过本机命令底线。配对用的私钥由 App 自己保管，用系统密钥库（有安全芯片的设备上钥匙在硬件里）加密后存在 App 私有目录；模型读不到、命令行也 `cat` 不到。
- **在平板上编安卓 App**：`zc init 名字 --gradle` 生成 Kotlin + Compose 工程，`gradle assembleDebug` 就能编出 APK。JDK、Kotlin、Gradle、安卓 SDK 骨架都是项目级依赖（第一次用时自动下载，在「设置 → 项目管理」里按项目清理），Gradle 的堆按设备内存预算自动定。
- **Python 升到 3.13**，numpy / pandas / matplotlib / Pillow / lxml 都换成 3.13 的版本；16KB 内存页的手机上也能用（重编了 freetype / libxml2 / libxslt / libgfortran）。
- **前端工具链**：放行三个安卓原生模块（lightningcss、@tailwindcss/oxide、rolldown），`vite build`、Tailwind 4 在设备上能真装真构建。
- **页面停久了发消息报 `Session not found`**：界面正开着的任务不再被空闲回收；万一还是被回收了，发消息会自动把它拉回来再发一次，不再只报一句冷冰冰的错误。

修的三处（都只有真机上才暴露）：
- Gradle 另起的那个真正干活的进程只拿到默认的 512MB 内存，从头编 Kotlin + Compose 时打包那一步会内存不足——现在内存给了对的地方。
- Python 进程被系统清内存清掉之后不会自己回来（之后一直报「Python 进程没有在运行」，要重启 App）——现在改成「用到的时候才拉」，最多等一两秒。
- 无线调试「配对成功但连不上」：配对窗口一次有效，配对成功后端口就关了；另外「忘记」不该顺手换掉本机钥匙（换了之后手机上记的还是旧的，怎么连都连不上）。

**1.6.4** — 护栏真拦：Python 改成**子进程 + 启动时预加载原生护栏**（原来在进程里后加载，排在系统库后面，SQLite 的 ATTACH、ssl 的证书加载都拦不到）；原生护栏补上带检查版本的入口（`__open_2` / `__openat_2` / `__readlink_chk`）并把 `/data/user/0` 归一成 `/data/data`；`sqlite3` 命令（用 Node 内置的 SQLite，不涨体积）和 `py-db` 包组（连 MySQL / PostgreSQL / Redis）；`py-office` 包组（lxml + python-docx + python-pptx）；`document_screenshot` / `document_pdf` 的相对路径按项目目录解析；修鼠标滚轮一停就被拉回底部、发送消息等回执没有时限且失败不出声。

**1.6.3** — 只修内置技能里过时的说明（没有功能改动）：`git` 不再是九个 `git_` 工具、`gcc` / `g++` 是 GNU GCC 而不是 TinyCC、内置浏览器是 13 个工具（含 `document_pdf`）且明文 http 整体放行、文档技能里「不能转 PDF / 没有绘图库 / 只能看第一页」的残留说法、`zc build` 支持 `jniLibs` 里的 `.so`、以及 NAS 技能里「手机没有 JDK / kotlinc」的旧说法。README 的能力段也同步改准。

**1.6.2** — 版本管理换成**真的 git 命令**（2.56.1，随安装包带、只依赖系统库）：`clone / commit / push / pull / branch / merge / rebase / stash / submodule / tag` 都能用，脚本里也能用；只支持 https 仓库（不带 ssh）、不带 git-lfs。旧的那套 `git_*` 工具整套退役（老配置里的登记启动时自动清掉、旧令牌自动迁移）。安卓不允许直接执行 `#!` 脚本，所以 git 的远端助手和自带脚本用一个很小的 ELF 启动器转交（https 走 App 自带的 Node，不额外带 curl / openssl）。钩子按「项目钩子要信任」的口径**默认不跑**，要用的仓库由用户自己打开。顺手：Office 文档转 PDF（`document_pdf`，图片型 PDF）、PDF 工具箱（`pypdf`，项目级依赖 `py-pdf`）、`zc build` 支持把 `jniLibs` 里的 `.so` 打进 APK（不压缩、16 KB 对齐）。`dynamic-workflows` 技能的说明译成中文。**完成平板适配**（宽屏自动用左侧 dock 布局，已在平板上实测可用）。体积只涨约 1.75 MB。

**1.6.1** — Python 装包：`py-data`（matplotlib 一组）做成项目级依赖，和 JDK 一个方案——固定清单、外源下载、逐文件校验、
解到项目缓存的 `deps/py-data/site-packages`，不跑 pip；第一次 `zc_dep_install py-data`（约 9 MB）。存 PDF / EPS 修复（fontTools
要用的 `timeit` 改在封存前预加载）。压缩解压：7-Zip 的 `7zz` 进安装包（只带这一个程序，约涨 1.2 MB），压缩解压 7z / zip / gzip /
bzip2 / xz / tar，也能解 rar、zstd、iso、wim 这些；说明改成以 `7zz` 为主。体验套餐：修好权益显示（以前会显示「获取失败」或串成付费套餐）。**这里不能领取**——体验套餐要在官方 ZCode 桌面版 App 里领，
领了之后在这个 App 里直接能用。顺带修两个同名 Start Plan、修平台标识漏掉的 `android-aarch64`（内置配置刷新一直 400 的原因）。
中间产物（截图、录屏、转 PDF、文档截图）改存到当前会话自己的文件夹 `<工作区>/.zcode/artifacts/<会话ID>/`，不再写公共下载目录（图片不再进相册）。
「目标 / 待办 / 后台活动」胶囊展开的面板限高、可滚动；修两个浏览器标签页都被模型占着时打开面板崩溃。进程：照官方那套空闲回收收紧
（会话常驻池 8/16/10 分钟 → 2/4/5 分钟，智能体进程本身 30 分钟没请求整棵回收，插件进程 10 分钟）。Python 进程也预加载同一套原生护栏
（这一版先 `observe` 只记录，验一轮再开拦）。

**1.6.0** — 工具链：JDK / Kotlin / Gradle 做成项目级依赖（第一次用时从公开的 Termux 镜像 / 官方源下载，手机里按固定步骤转换、校验；
默认源慢会自动测速选快的，也可以自己指定镜像）；GCC 16.2.0 进安装包，C 和 C++ 都能编（`-O2`、C17、C++17、`as`/`ld`/`ar`、
C/C++ 混编），编出来的共享库用 `zc-run` 跑，TinyCC 继续留着做「改一行马上跑」。
工作流：把官方那份教模型写工作流的技能随包带上，使用引导里加了手机上的规矩（没有定时自动化）。
读文档：PDF 里没有文字层的页会列出页码，`document_screenshot` 可以看任意一页；图片文件能直接读（小图发图给模型，大图转截图）。
修：存到下载崩溃（后台线程弹提示）和权限提示、对话列表 key 重复导致的崩溃、项目管理里把目录名当成项目名、读图变成白图、
终端里 go-run 起不来、`java -version` 拿不到 JDK 目录。

**1.5.9** — 泛办公：文档查看面板（在「文件」标签下看 PDF / Word / Excel / PPT）、对话里的产物卡片（查看 / 分享 / 存到下载文件夹）、
写 Word / Excel / PPT 并自检；Python 加 numpy、pandas；Go 整套工具链进安装包，下载的依赖和编译缓存按项目分，在「设置 → 项目管理」里一起清理；
工具调用那一行显示中文种类加一句简介；自动提示更新（打开 App 时查一次，同一个新版本只提示一次）。
内置的技能只能开关、内置的 MCP 不能删除（它们每次启动都会被装回来），退役的内置技能升级时自动清掉。
修：终端在某些系统 WebView 上只剩一行、`go-run` / `go-test` 起不来、`pandas` 在护栏下导不进、免确认清单写错层级、NAS 地址校验的两个缺口。

**1.5.8** — 终端（设置里开关，默认关；每一行命令先过护栏，整棵进程树套原生护栏）；C 工程（TinyCC、cc/ar、make，
编出来的程序直接运行）；命令外壳换成安卓动态 bash（重定向也能被护栏看到）；会话折叠把思考并进去；界面字体可跟随系统；
新增「应用文档」；浏览器加标签页并修掉卡死/崩溃；新增 NAS 辅助（配对、体检、下载工具站）。

**1.5.7** — 修界面卡顿：模型重建合并的闸门从 `Job` 改成布尔标记（`launch` 的返回值会覆盖 `finally` 里清的 null）。
同时给断档恢复的状态加 `@Volatile`（收帧与重同步在不同线程）。

**1.5.6** — 修 1.5.4 引入的卡顿（合并闸门位置写错，重建被放大成每帧一次）；合并间隔 16→50ms。

**1.5.5** — 修「项目依赖」卡片文字重叠（容器用错）；「重新扫描」显示扫描时间；技能说明改成把产物放工作区。

**1.5.4** — 修锁屏后对话拉不到底（收帧不丢、断档恢复照桌面端重写）；工具调用折叠；六个命令行工具
（patch / make / tree / zip / xz / jq，打包时把 ELF 的 RUNPATH 改成 `$ORIGIN`）；项目依赖查看与清理。

**1.5.3** — 竖屏两栏布局；系统状态栏适配；独立的包名与签名；浏览器截图工具（含离屏渲染）；
引擎堆上限按设备内存 15%；修「停止引擎」被拉回、Python 重连。

## 许可

本项目自己的代码采用 MIT（见 [LICENSE](LICENSE)）。随包分发的第三方部分各有各的许可证：

| 部分 | 来源 | 许可证 |
|---|---|---|
| 引擎运行时（Node 24 安卓原生库等）、ripgrep | [jackwener/DSH-Android](https://github.com/jackwener/DSH-Android) 的预编译产物。`libnode.so` 改过 8 个字节（`DT_FLAGS_1` 加 `DF_1_GLOBAL`，让项目里的原生 npm 包能解析 Node 的符号；见 `tools/patch-node-global.py`） | Node.js 许可 / Apache-2.0 |
| bash 5.3.20、readline 8.3 | Termux 的 `bash` / `readline` 包（为安卓编译的动态版，随包带着；没有打过补丁） | GPL-3.0-or-later |
| ncurses、libiconv、libandroid-support | Termux 的同名包（上面两个的依赖）；终端能力表取自 `ncurses` | X11 / LGPL-2.1 / Apache-2.0 |
| C 编译器 TinyCC 0.9.28；安卓系统头 | Termux 的 `tcc`、`ndk-sysroot` 包 | LGPL-2.1 / 安卓 SDK 许可 |
| GCC 16.2 | 本项目交叉编译 | GPL-3.0（带 GCC Runtime Library Exception） |
| git 2.56.1 | 本项目从源码编译 | GPL-2.0 |
| Go 1.27 | 本项目从源码交叉编译 | BSD-3-Clause |
| esbuild | npm 包 `@esbuild/android-arm64` 里的程序 | MIT |
| 命令行工具（patch / make / tree / zip / xz / jq 及其库） | Termux 软件源的预编译包 | GPL-3.0 / GPL-2.0 / Info-ZIP / MIT / BSD-2 |
| 7-Zip（`7zz`，26.06） | Termux 软件源的 `7zip` 包（只带 `bin/7zz`） | LGPL-2.1-or-later（大部分代码）；BSD-3-Clause（LZFSE / ZSTD 解压部分）；unRAR 许可（RAR 解压；不能用来重做 RAR 压缩） |
| 内置 protoc 36.2（**随安装包分发**：`libprotocbin.so` 和三个 upb 插件 `libprotocgenupb*.so`、它们依赖的 `libprotoc.so` / `libabsl_log_initialize.so` / `libz.so` 等原生库；标准 `.proto` 库 `assets/protoc-include.zip` 20 个文件） | Termux 软件源的 `protobuf 2:36.2-1` 包（版本、字节数和 sha256 见 `android/prebuilts/build-tools/termux.lock.json` 与 `SOURCES.txt`；标准 `.proto` 取自同一版本的 `libprotobuf` 包） | BSD-3-Clause（Protocol Buffers 项目；标准 `.proto` 库里每个文件头保留原版权声明） |
| 原生护栏、启动器、cc 垫片、ar | 本项目自己写的（`tools/native/`，NDK 编译） | MIT |
| 智能体与服务端 | [zai-org/ZCode](https://github.com/zai-org/ZCode) v4.0.0 | Apache-2.0 |
| 内置 Python | [Chaquopy](https://chaquo.com/chaquopy/) + CPython | MIT / PSF |
| 文档解析 | pdfjs 等 | Apache-2.0 |
| 写文档的库和公式引擎（全文见 `engine/vendor/office/LICENSES.txt`） | npm 包 `docx` 9.16.2、`pptxgenjs` 4.0.1 及依赖；`xlsx-calc` 0.9.2 + `@formulajs/formulajs` 4.6.1（`bessel`、`jstat`）。代码没改，用 esbuild 打成 CommonJS 单文件 | MIT；bessel 是 Apache-2.0；jszip 是 MIT OR GPL-3.0-or-later（按 MIT 用） |
| 媒体处理 | [AndroidX Media3](https://github.com/androidx/media) 1.11.1（transformer / effect / common / exoplayer / muxer）、androidx.heifwriter 1.2.0、androidx.exifinterface 1.3.7 | Apache-2.0 |
| glibc 2.31 运行时与加载器（给官方 Linux 版命令行工具用；libpthread 改了 3 处 4 字节，见 `tools/fetch-glibc.py`） | Debian 11（bullseye）官方包 | LGPL-2.1-or-later / GPL-3.0-with-GCC-exception |
| freetype 2.9.1、libxml2 2.9.8、libxslt 1.1.32（改过：只重编成 16KB 页对齐，版本和接口不变） | 本项目从上游同版本源码用 NDK 编译（`tools/build-python-libs.py`）；上游构建来自 Chaquopy 的 `chaquopy-freetype` / `chaquopy-libxml2` / `chaquopy-libxslt` | FTL / MIT（libxml2、libxslt）；改动说明见本表这一行 |
| libgfortran 4.9（重编的简化版：只导出 openblas 要的 11 个符号，按 16KB 页对齐；见 `tools/build-gfortran-wheel.py` 和 `tools/gfortran/`） | 上游 GCC 4.9.4 源码（官方 tarball） | GPL-3.0（带 GCC Runtime Library Exception）；改动说明见本表这一行 |
| 外置命令行工具（用户自己在「设置 → CLI」里从上游下载，不随包分发）：CPython 3.13.18（`python-build-standalone`） | [astral-sh/python-build-standalone](https://github.com/astral-sh/python-build-standalone) | PSF-2.0 及 CPython 内置各库的许可 |
| 外置命令行工具（同上）：FFmpeg 9.1 月末构建，只装 `ffmpeg` 单程序 | [FFmpeg-Builds](https://github.com/FFmpeg-Builds/FFmpeg-Builds)（原 BtbN） | GPL-3.0-or-later（`--enable-gpl --enable-version3`）；独立下载、独立子进程执行，不与本 App 链接 |
| 外置命令行工具（设备上从 Debian 官方归档与镜像站直接下载的 Debian 11 官方包，不随包分发）：curl 7.74.0 及随带的 29 个共享库 | Debian 11（bullseye）官方包 `curl` `libcurl4` `libssl1.1` `libnghttp2-14` 等 27 个，原文件未改、动态链接；App 安装时从 Debian 官方归档（`archive.debian.org`）和阿里云 / 华为云镜像站下载，按清单里钉死的字节数和 sha256 校验 | curl 许可（MIT 式）；OpenSSL License + SSLeay License；MIT；BSD-3-Clause；BSD-4-Clause；OpenLDAP Public License 2.8；LGPL-2+ / LGPL-2.1+ / LGPL-3+ 或 GPL-2+（都是独立文件的动态库）。27 份 copyright 和 6 份通用许可全文（Apache-2.0 / GPL-2 / GPL-3 / LGPL-2 / LGPL-2.1 / LGPL-3，取自 Debian base-files）随安装带在 `LICENSES/` 里；对应源码是 Debian 的源码包，在 Debian 归档（https://archive.debian.org/）里按包名和版本查 |
| 外置命令行工具（同上）：Rust 1.100.1 官方工具链（`rustc` / `cargo` / `rust-std` / `rustdoc`，`aarch64-unknown-linux-gnu`） | [rust-lang/rust](https://github.com/rust-lang/rust)、[rust-lang/cargo](https://github.com/rust-lang/cargo) | MIT OR Apache-2.0（Rust 自身）；内含 LLVM（Apache-2.0 with LLVM-exception）、libbacktrace（BSD-2-Clause 等）、cargo 内静态链接的 OpenSSL / libcurl / libgit2 / libssh2 等，全文在工具目录的 `COPYRIGHT`、`LICENSE-*`、`share/doc/rust/licenses/`；独立下载、独立子进程执行 |
| 外置 Rust 的链接环境（**随引擎包分发** `engine/cli/rust-support/`，装 Rust 时拷进工具目录的 `sysroot/`）：Debian 11 的 `libc6-dev` / `libgcc-10-dev` 里的 11 个 crt 对象和静态库，加 8 个 glibc 运行库副本（和上面 glibc 那行同一份字节，只给链接器解析符号用）；文本链接脚本和三个包装程序是本项目写的（`tools/rust-support/`） | Debian 11（bullseye）官方包 | LGPL-2.1-or-later（glibc 的 crt 对象、运行库副本；libz 是 zlib）；GPL-3.0-with-GCC-exception（libgcc 的 crt 对象和静态库）；MIT（包装程序、文本链接脚本）。许可全文见 `engine/cli/rust-support/licenses/` |
| 外置命令行工具（用户自己在「设置 → CLI」里从上游下载，不随包分发）：JDK 21.0.13.1（Temurin / Adoptium，完整版 OpenJDK 21 LTS） | [adoptium/temurin21-binaries](https://github.com/adoptium/temurin21-binaries) 的官方发布包（安装时从官方地址或清华 TUNA 的 Adoptium 镜像下载） | GPL-2.0-with-classpath-exception；独立下载、独立子进程执行 |
| 外置 JDK 自带的 UTF-8 locale 数据（**随引擎包分发** `engine/cli/jdk-support/locale/`，装 JDK 时拷进工具目录的 `locale/`）：Debian 11 的 `libc-bin` 包里的 `C.UTF-8`（12 个文件，原字节未改） | Debian 11（bullseye）官方包 | LGPL-2.1-or-later；来源、逐文件校验值和对应源码见 `engine/cli/jdk-support/SOURCES.txt` |
| 外置命令行工具（用户自己在「设置 → CLI」里从上游下载，不随包分发）：Dart SDK 3.13.7（官方 Linux arm64 版，整棵 SDK 目录树） | [dart-lang/sdk](https://github.com/dart-lang/sdk) 的官方发布包（安装时从官方地址或国内镜像下载） | BSD-3-Clause（全文在 SDK 目录的 `LICENSE` 里）；独立下载、独立子进程执行 |
| 外置命令行工具（设备上从 CRAN 与 Debian 11 官方归档 / 镜像站直接下载的官方包，不随包分发）：R 4.5.1（`r-base-core` + 15 个推荐包 + 71 个运行库 + 字体） | CRAN（`cloud.r-project.org` 等）与 Debian 11（bullseye）官方包 | GPL-2.0-or-later / GPL-3.0；各依赖库的许可全文装在工具目录的 `LICENSES/` 里 |
| 外置 R 自带的 UTF-8 locale 数据（**随引擎包分发** `engine/cli/r-support/locale/`）：Debian 11 的 `libc-bin` 里的 `C.UTF-8`（12 个文件，和 jdk-support 是同一份） | Debian 11（bullseye）官方包 | LGPL-2.1-or-later；来源见 `engine/cli/r-support/SOURCES.txt` |
| R 头文件（**随引擎包分发** `engine/cli/r-include/`，给外置 R 编纯 C 扩展用）：R 4.5.1 的 42 个头文件 | CRAN 的 `r-base-core 4.5.1-1~bullseyecran.0`（arm64）包里的 `usr/share/R/include`，原样拷贝（版本、字节数和 sha256 见 `engine/glibc-include/SOURCES.txt`） | GPL-2.0-or-later / GPL-3.0（R 的许可；copyright 全文在包内 `usr/share/doc/r-base-core/copyright`） |
| 外置命令行工具（设备上从 Debian 11 官方归档 / 镜像站直接下载的官方包，不随包分发）：GNU Octave 6.2.0 及依赖闭包（89 个 .deb） | Debian 11（bullseye）官方归档及其镜像 | GPL-3.0-or-later（各依赖库的许可全文装在工具目录的 `LICENSES/` 里，含 GPL-3 全文） |
| 外置 Octave 自带的 UTF-8 locale 数据（**随引擎包分发** `engine/cli/octave-support/locale/`）：Debian 11 的 `libc-bin` 里的 `C.UTF-8`（12 个文件，和 jdk-support 是同一份） | Debian 11（bullseye）官方包 | LGPL-2.1-or-later；来源见 `engine/cli/octave-support/SOURCES.txt` |
| 第二套 glibc 2.41 运行时与加载器（给 PHP / ImageMagick / C# / SSH 用；`engine/glibc241/`、`libld241.so`，set_robust_list 补丁见 `tools/fetch-glibc-sets.py`） | Debian 13（trixie）官方包 | LGPL-2.1-or-later / GPL-3.0-with-GCC-exception / zlib / MIT / BSD-3-Clause 等（来源见 `engine/glibc241/SOURCES.txt`） |
| glibc 头文件（**随引擎包分发** `engine/glibc-include/`：2.31（Debian 11）和 2.41（Debian 13）两套，`231.tar.xz` / `241.tar.xz`，给外置工具「zc-tool cc」编纯 C 库用；解压成 `231/` / `241/`） | Debian 11（bullseye）的 `libc6-dev`、`linux-libc-dev` 与 Debian 13（trixie）的 `libc6-dev`、`linux-libc-dev` 官方包（版本、字节数和 sha256 见 `engine/glibc-include/SOURCES.txt` 与 `manifest.json`） | glibc 头文件 LGPL-2.1-or-later；`linux-libc-dev`（内核 UAPI 头）GPL-2.0 WITH Linux-syscall-note；各包的 Debian copyright 全文在对应 .deb 的 `usr/share/doc/<包>/copyright` |
| 外置命令行工具（设备上从 Debian 13 官方源与镜像直接下载的官方包，不随包分发）：PHP 8.4.29 及依赖闭包（83 个 .deb，含 PHP 扩展库与时区数据 tzdata） | Debian 13（trixie）官方包及其镜像 | PHP 本体 PHP-3.01 许可；带的 Debian 扩展库各自许可（全文在工具目录的 `LICENSES/` 与 `SOURCES.txt`）；时区数据 tzdata 公共领域类许可 |
| 外置命令行工具（设备上从 Debian 13 官方源与镜像直接下载的官方包，不随包分发）：ImageMagick 7.1.1-43、Ghostscript 10.05.1、HEIC / AVIF 插件、中文字体及依赖闭包（111 个 .deb） | Debian 13（trixie）官方包及其镜像 | ImageMagick License / AGPL-3.0 / 各依赖库许可（全文在 `LICENSES/` 与 `SOURCES.txt`） |
| 外置命令行工具（用户从微软官方下载，不随包分发）：.NET 10 SDK 10.0.405 + Debian 13 的 OpenSSL / ICU 附加包 | 微软官方发布包 + Debian 13（trixie）官方包 | MIT（.NET）/ Apache-2.0（OpenSSL）/ Unicode License v3（ICU）（全文在工具目录 `LICENSES/`） |
| 外置命令行工具（用户自己在「设置 → CLI」里从上游下载，不随包分发）：SQLLine 1.12.0（含 JLine 3.21.0、jansi 2.4.0、JNA 5.9.0）和三个纯 Java 的 JDBC 驱动：SQLite 的 sqlite-jdbc 3.55.0.0（含 SQLite 3.55.0 的 Linux aarch64 原生库和 BSD-2-Clause 的 zentus 部分）、MySQL 的 mysql-connector-j 8.4.0、PostgreSQL 的 postgresql 42.7.15 | Maven Central 及国内镜像（阿里云、华为云、腾讯云；安装时按清单里钉死的字节数和 sha256 校验）；SQLite / MySQL / PostgreSQL 三个驱动之外，许可全文和来源逐项列在 `engine/cli/sqlline-support/SOURCES.txt`（jar 里没有的取自各自 GitHub 仓库并钉了 sha256） | SQLLine / JLine：BSD-3-Clause；jansi：Apache-2.0；JNA：LGPL-2.1-or-later OR Apache-2.0（按 Apache-2.0 用）；sqlite-jdbc：Apache-2.0（含 BSD-2-Clause 的 zentus 部分）；mysql-connector-j：GPL-2.0 with Universal FOSS Exception 1.0；postgresql：BSD-2-Clause（含 OnGres 的 4 个 BSD-2-Clause）；许可全文在工具目录 `LICENSES/` 里；独立下载、独立子进程执行 |
| 外置命令行工具（设备上从 Debian 13 官方源与镜像直接下载的官方包，不随包分发）：OpenSSH 客户端 10.0p2（二进制自报；`openssh-client 1:10.0p1-7+deb13u4`）及依赖闭包（18 个 .deb：libssl3t64、krb5 / libgssapi、libselinux1、libpcre2-8-0、libedit2、libfido2-1、libudev1 等） | Debian 13（trixie）官方包及其镜像（安装时按清单里钉死的字节数和 sha256 校验，按 pick 只取指定的文件；18 个包的清单、逐包来源与校验见 `engine/cli/ssh-packages.mjs` 和装好后工具目录的 `SOURCES.txt`） | OpenSSH 许可（BSD 式）；依赖库各自许可（OpenSSL Apache-2.0、krb5 MIT、libselinux1 公有领域、libpcre2-8-0 BSD、libedit2 BSD-3-Clause、libfido2-1 BSD-2-Clause、libudev1 LGPL-2.1+ 等），全文在工具目录 `LICENSES/` 与 `SOURCES.txt` 里；独立下载、独立子进程执行 |
| 外置命令行工具（用户自己在「设置 → CLI」里从上游下载，不随包分发）：OCR（外置）的载荷（14 个 Python wheel + 4 个模型文件（PP-OCRv6 small det / rec / 字典 + PP-OCRv4 mobile 方向分类），随载荷本地带、运行时不联网） | PyPI / 国内 PyPI 镜像及 RapidAI / PaddleOCR 的 PP-OCRv6 small det/rec/字典与 PP-OCRv4 mobile 方向分类模型（各 wheel 与模型的字节数、sha256 见工具目录 `SOURCES.txt` / `payload.json`）：rapidocrlite 5.0.0a18（含原生 `librapidocrlite.so`）、onnxruntime 1.32.0，以及 numpy、Pillow、PyYAML、requests、urllib3、charset-normalizer、idna、certifi、tqdm、flatbuffers、packaging、protobuf 等依赖 | Apache-2.0（RapidOCRLite 代码、PP-OCRv6 small det/rec + PP-OCRv4 mobile 方向分类模型、PaddleOCR）；MIT（onnxruntime）；各依赖按各自许可（全文在工具目录 `LICENSES/`）；上游 wheel 里的 lite 模型（OpenRAIL-M）在解压时排除、不加载 |
| 外置命令行工具（设备上从 Debian 11 官方归档与镜像站直接下载的官方包，不随包分发）：LaTeX（外置）—— XeLaTeX / xdvipdfmx / kpsewhich（`texlive-binaries 2020.20200327.54578-7+deb11u1`）、8 个宏包 / 字体载荷包（texlive-base、texlive-latex-base、texlive-latex-recommended、texlive-xetex、texlive-lang-cjk、texlive-lang-chinese、fonts-lmodern、texlive-fonts-recommended）和 14 个运行库依赖包（共 23 个 .deb） | Debian 11（bullseye）官方归档及其镜像（安装时按清单里钉死的字节数和 sha256 校验；版本、来源与校验见 `engine/cli/latex-packages.mjs` 和工具目录 `SOURCES.txt`） | TeX Live 2020 的汇编许可（LPPL / GPL / OFL 等；逐包 Debian copyright 原文在工具目录 `LICENSES/`）；独立下载、独立子进程执行 |
| 受控 GDB 18.1（原生构建；构建产物清单、补丁与许可文本以 `android/app/src/main/assets/gdb/SOURCES.txt`、`LICENSES/` 为准，这里不列体积） | GNU GDB 18.1 官方源码（sha256 与补丁见 `SOURCES.txt`）；GMP 6.3.0、MPFR 4.2.1（静态链接）；Termux `libthread-db` 22-2 的 bionic `libthread_db.so.1` | GDB GPL-3.0-or-later；GMP LGPL-3.0-or-later / GPL-2.0-or-later；MPFR LGPL-3.0-or-later；NDK / libthread_db 许可见 `LICENSES/`；以工具内 `SOURCES.txt` / `LICENSES/` 为准 |
| 共用时区数据库（**随引擎包分发** `engine/zoneinfo/`）：Debian 13 的 `tzdata` + `tzdata-legacy` 里的 599 个时区文件 | Debian 13（trixie）官方包 | 时区数据为公有领域；copyright 全文与来源见 `engine/zoneinfo/SOURCES.txt` |
| 公共 CA 根证书包（给外置工具做 HTTPS 校验：`engine/cli-certs/cacert.pem`） | [curl 官方 caextract](https://curl.se/ca/cacert.pem)（取自 Mozilla 根证书） | MPL-2.0 |
| 手写体 | [站酷庆科黄油体](https://github.com/googlefonts/zcool-qingke-huangyou) | SIL Open Font License 1.1 |

GPL 组件的对应源码可从 [Termux packages](https://github.com/termux/termux-packages) 取得。外置 curl 带的 LGPL / GPL 库的对应源码是 Debian 的源码包，在 Debian 归档（`https://archive.debian.org/`）里按包名和版本查。

---

<a id="english"></a>

# 涂鸦zcode — English

[中文](#zh) · English

Brings [ZCode](https://github.com/zai-org/ZCode) (the desktop AI coding agent) onto Android phones to run locally, in full.

- The server and the agent run inside the app's own process (Node 24 cross-compiled for arm64); the model connects directly to each vendor's API, with no relay server in between.
- The UI is **native** Kotlin / Jetpack Compose, not a WebView shell.
- No root, no Termux / proot, no developer mode needed.
- Portrait layout: the first bar at the top holds six entries and the second bar holds the sub-options of the current page; the system status bar stays visible — no full-screen mode.

Package name `com.tangzhuo.zcode.android`, app name "涂鸦zcode". MIT license.

> This repository is the phone line. There is also a square-screen line (3.5-inch square-screen phones) with the package name `com.tangzhuo.zcode`.
> The two can be installed on the same phone; their data is not shared.

## Capabilities

**AI agent**
- Hand out tasks in conversation, with streaming output, tool calls, interruption and follow-up questions, queued messages, plan mode, subagents, workflows, skills, plugins, and MCP.
- Bring your own model: your own API key (OpenAI-compatible / Anthropic, etc.), or sign in to the official account.

**Getting work done on the phone**
- Commands: the two-hundred-odd commands that come with the system's toybox, plus the bundled `node`, `rg`, `bash`, `patch`, `make`, `tree`, `zip`, `xz`, `jq`, and `7zz` (7-Zip; compresses and extracts 7z / zip and others, and extracts rar / zstd as well).
- Command-line tools: install **official Linux builds** on demand under "Settings → CLI"; once installed, just type the name in a command. Sixteen of them: `libtv` (LibTV canvas and generation), `Python (external)` (CPython 3.13 + pip, packages installed per project), `ffmpeg (external)` (9.1; covers what the built-in media tools can't do — lossless quick cuts / MP3 / GIF / MKV / soft subtitle tracks / 4K / speed changes without pitch shift), `curl (external)` (7.74.0; uploads, resumable transfers, cookies, viewing response headers; when it isn't installed or is switched off, `curl` in commands falls back to the system one), `Rust (external)` (1.100.1, `rustc` / `cargo` / the standard library, about 500 MB, recommended for phones with 12 GB of RAM or more; programs compiled with it can run directly in the current workspace), `JDK (external)` (the full OpenJDK 21.0.13.1 LTS, Temurin / Adoptium; about 196 MB to download and about 346 MB installed, recommended for phones with 12 GB of RAM or more; the entry point `jdk` is java, plus `jdk-javac` / `jdk-jar` / `jdk-javap` / `jdk-javadoc` / `jdk-jmod` / `jdk-jlink` / `jdk-keytool` / `jdk-jshell`; it **coexists with the project-level JDK 17 and does not take over `java` / `javac`** — the project-level one keeps handling Gradle and `zc build` as before; programs compiled with it and images produced by jlink can run in the current workspace), `Dart (external)` (3.13.7, the official Dart SDK; about 226 MB to download and about 644 MB installed, recommended for phones with 12 GB of RAM or more; the only entry point is `dart`, with subcommands `dart run / compile / pub / analyze / test`; executables compiled with it can run directly in the current workspace), `R Projects (external)` (R 4.5.1 from CRAN's official Debian 11 package: statistical computing, data processing, modeling and plotting; about 86 MB to download and about 146 MB installed, recommended for phones with 8 GB of RAM or more; comes with base and 15 recommended packages, newer packages can't be installed; entry points `r` and `r-script`), `Scientific Computing (external)` (GNU Octave 6.2.0, open source, not MATLAB: matrices, linear equations, FFT, fitting and other numerical computing; about 40 MB to download and about 112 MB installed, recommended for phones with 8 GB of RAM or more; computes only and cannot plot — save data as CSV and plot with Python; entry point `octave`), `PHP (external)` (PHP 8.4.29 from the official Debian 13 package: run PHP scripts, SQLite, gd, curl, intl, zip and 29 extensions in all, with Composer available; about 35 MB to download and about 111 MB installed, recommended for phones with 8 GB of RAM or more; no fpm / apache / mysqli, no mail(), System V IPC or FFI; entry point `php`), `ImageMagick (external)` (ImageMagick 7.1.1 from the official Debian 13 package, with Ghostscript 10.05 and two Chinese fonts: TIFF / PSD / camera RAW / SVG / PDF and other formats, transparency, compositing, animation frames, batch processing (mogrify), montages, fine filters and text layout; about 52 MB to download and about 147 MB installed, recommended for phones with 8 GB of RAM or more; entry point `imagemagick` (the program itself is `magick`), plus 7 mapped entries), `C# (external)` (Microsoft's official .NET 10 SDK 10.0.405: create, build, run, test and publish C# projects, with ASP.NET Core, full ICU language/time-zone data and NuGet source config included; downloads come only from Microsoft's official servers; about 237 MB to download and about 689 MB installed, recommended for phones with 12 GB of RAM or more; entry point `dotnet`), `SQLLine (external)` (SQLLine 1.12.0, a JDBC console with three pure-Java JDBC drivers bundled — SQLite (sqlite-jdbc 3.55.0.0), MySQL (mysql-connector-j 8.4.0) and PostgreSQL (postgresql 42.7.15); an optional sub-item of the external JDK — it only carries a few jars and runs on the external JDK's `bin/java`, so `JDK (external)` must be installed and switched on first before it can be installed or run; about 19 MB to download and about 20 MB installed, recommended for phones with 12 GB of RAM or more; entry point `sqlline`, non-interactive only: `-e` runs SQL / meta-commands or `-f` runs a `.sql` script; connect to SQLite with `-d org.sqlite.JDBC`, to MySQL with `-d com.mysql.cj.jdbc.Driver`, to PostgreSQL with `-d org.postgresql.Driver`, and pass credentials with `-n` / `-p`; no CSV import), and `SSH (external)` (OpenSSH 10.0p2 client — the binary self-reports 10.0p2; official Debian 13 package `openssh-client 1:10.0p1-7+deb13u4`, 18 packages, second glibc set 2.41 — with `ssh` / `scp` / `sftp` / `ssh-keygen` / `ssh-keyscan` / `ssh-add` / `ssh-agent`; runs commands on remote hosts, transfers files, sets up port forwarding and lets git use SSH; key-based authentication only, no interactive terminal, IPv4 only; keys and known_hosts live in its own home, the model generates keys and the user adds the public key; about 5 MB to download and about 15 MB installed, recommended for phones with 8 GB of RAM or more), `OCR (external)` (PP-OCRv6 small Chinese / English OCR, Apache-2.0, no OpenCV, with models and dependencies bundled locally in the payload and no runtime network access; a sub-item under the `Python (external)` card — it runs on external Python 3.13, so install and switch on `Python (external)` first; recognizes images in the workspace and returns line text or JSON with coordinates, longest side 1600 by default, no direct PDF input; about 93 MB to download, and the first run in a project unpacks about 167 MB offline into the project dependency directory, recommended for phones with 8 GB of RAM or more; entry point `ocr`), `LaTeX (external)` (XeLaTeX + ctex + Fandol Chinese typesetting, TeX Live 2020; a sub-item under the `Python (external)` card — it runs on external Python 3.13, so install and switch on `Python (external)` first; compiles `.tex` files in the workspace into PDFs with selectable text, with a limited set of common packages and without tikz / tcolorbox / enumitem / biblatex etc., and cannot install packages over the network; about 122 MB to download and about 141 MB installed, and the first run in a project unpacks about 87 MB offline, recommended for phones with 8 GB of RAM or more; entry point `latex`). Each tool has its own switch; `Python (external)`, `ffmpeg (external)`, `JDK (external)`, `ImageMagick (external)`, `SQLLine (external)` and `OCR (external)` — six tools — have two modes, "As needed" / "Heavy jobs first" (Python and ffmpeg overlap with the built-in tools, JDK with the project-level JDK 17, ImageMagick divides work with the built-in image tools, SQLLine with the built-in Python sqlite3, and OCR with the built-in image viewing / `read_document`); `libtv` has only a switch, and `Dart (external)`, `R Projects (external)`, `Scientific Computing (external)`, `PHP (external)`, `C# (external)`, `SSH (external)` `LaTeX (external)` only have a switch and no modes. The programs live in the app's private directory, and login credentials can only be read by each tool's own process; installing, removing, and switching them on or off is yours to do in Settings — the model can only list and run them.
- Terminal: switched on in Settings, off by default; every command line passes through the guardrail first.
- Python: built-in CPython 3.13 (Chaquopy) with numpy, pandas (data analysis), openpyxl, python-dateutil, requests, PyYAML, black, isort, and Pillow; asyncio fully works.
- Python extensions (project-level, installed on demand, cleanable): `py-data` for plotting (matplotlib, PNG / SVG / PDF); `py-pdf` for PDF; `py-office` for reading and writing Office files (lxml / python-docx / python-pptx / XlsxWriter); `py-db` for databases (pure-Python drivers).
- Go: the whole toolchain is included (`go`, `gofmt`, cross-compilation, `go vet`). Compiled programs can't run directly on the phone, so `go-run` / `go-test` compile the program to wasm and run it on Node's WASI.
- C / C++: TinyCC (`cc` / `tcc`) and GNU GCC 16.2 (`gcc` / `g++`) are included; the shared libraries they build are run with `zc-run`.
- **Controlled GDB**: built-in controlled debugging (not an external CLI tool; there is no `gdb` command); the model only gets 16 structured `gdb_*` tools; it only debugs a bionic `.so` built with the built-in GCC (`gcc -g -O0`, not stripped) inside the current workspace that GDB itself starts; no attach, no arbitrary GDB / MI commands, no Python / Guile, and no debugging external tools or system processes; every call (including read-only ones) requires your confirmation, and only one session can be open at a time.
- Java / Kotlin / Gradle: the JDK, kotlinc, and Gradle are project-level dependencies, downloaded automatically the first time they are used.
- Frontend: pnpm is built in and can install pure-JS npm packages; `vite build`, `vitest`, and `tsc` all run.
- Git: real git commands (2.56.1, shipped with the package). clone / commit / push / pull / branches / merge / rebase / stash / submodules / tags all work, over http and https; once `SSH (external)` is installed and switched on, ssh works too (the engine presets `GIT_SSH_COMMAND` / `GIT_SSH_VARIANT=ssh` for model commands).
- Documents: `read_document` reads docx / xlsx / pptx / pdf / rtf / odt / epub; writes Word / Excel / PPT (`docx` and `pptxgenjs` are bundled; Excel via openpyxl or pandas); written files can be self-checked (`docx_lint` / `xlsx_lint` / `pptx_lint`) and any page can be shown to the model (`document_screenshot`); Excel formulas can be calculated (`xlsx_calc` only calculates, `xlsx_calc_write` writes the results back into the file and asks for confirmation; only common functions are supported).
- Office to PDF: `document_pdf` converts Word / Excel / PPT / PDF / images to PDF (image-based; the text can't be selected).
- Browser: a built-in browser. The model can open pages, read content, click, type, convert to PDF, and take screenshots (rendered off-screen when the panel isn't shown).
- Viewing files: the "View" panel under the "Files" tab of the project page shows PDF / Word / Excel / PPT; artifacts in the conversation can be opened for preview, shared, or saved to the Downloads folder.
- Images / video / audio / subtitles (15 tools, all processed locally, no network): image format conversion (HEIC / WebP / AVIF), compression, crop / rotate / color / watermark, collages, dominant color; video frame extraction, image sequences into video, trim / concatenate / transcode / compress / speed change / rotate / aspect ratio, output QA; audio extraction, dubbing tracks, mixing, normalization, fade in / fade out, transcoding; transcripts into SRT, subtitle retiming, burning subtitles into the picture. Long tasks can run in the background with progress and cancel; only one heavy job runs at a time, and the memory budget is checked before starting.
- **Building Android apps**: aapt2, javac (project JDK), d8, and apksigner are included; pure Java + XML projects can be built into an APK on the phone and installed, and `.so` files in `jniLibs` can be packed in as well; Kotlin + Compose projects go through the `zc init --gradle` template + `gradle assembleDebug` (the AGP / Kotlin / Compose / SDK skeleton are all project-level dependencies, and Gradle's memory is set automatically from the device budget).
- Wireless debugging: like adb on a computer — pair once under "Settings → Permissions → Remote debugging → Wireless debugging" (enter the other device's IP address, port, and 6-digit pairing code), and the model can use it from then on; only one device at a time. The model uses it to read logs, run commands, push and pull files, and install apps (6 `adbw_*` tools, each step requiring your confirmation); remote commands likewise pass the local command hard limits first. The pairing private key is kept by the app, encrypted with the system keystore and stored in the app's private directory.
- NAS assist: connect to a NAS tool station on the LAN and hand off the heavy work the phone can't handle (large builds, ffmpeg, Chromium).

**Interface**
- Six pages: New task, Workflows, Plugin market, Project list, Settings, Account.
- Three tabs on the project list page normally: Chat / Preview / Files (separate screens; switching doesn't affect the engine); once the terminal is switched on in Settings, there is an additional Terminal tab.
- 22 settings sections; light and dark themes.
- UI language: switch between Chinese and English under "Settings → Appearance"; Chinese is the default.
- Consecutive tool calls collapse automatically into one line ("Ran N commands"); tap to expand them one by one.
- Text in the conversation can be partially selected and copied with a long press (assistant replies, user messages, reasoning, tool output, error details); the whole-turn copy button is still there.
- Hook calls are no longer listed one by one in the conversation stream; they are collected into an anchor-shaped button at the bottom of each turn, which opens a floating popup (listing the hooks that actually ran in that turn; the button doesn't appear if there are none).

**How it runs**
- The engine is a foreground service (`specialUse`); a persistent notification shows its status.
- While a task is running it holds a `PARTIAL_WAKE_LOCK`, so the task keeps running after the screen locks.
- It's recommended to turn on the battery optimization exemption under "Settings → Permissions" and to add this device to the vendor's background whitelist.
- File access has guardrails (only the workspace and Download can be read and written), and commands have hard limits (a few classes of catastrophic commands are never executed).

## Requirements

- Android 10 (API 29) or later, arm64
- Build: JDK 21, Android SDK (build-tools 36, platform android-37), Node 24.14; Gradle wrapper included

## Installation

Download the APK from Releases and install it. On first launch the engine package (about 30 MB) is unpacked automatically; it takes a dozen or so seconds.

Installation ID: when checking for updates, the app uploads a randomly generated installation ID, used only to count installations and for no other purpose.

## Building

```bash
source tools/env.sh

# First time: fetch the upstream ZCode source (not committed to this repository) and install its dependencies
git clone https://github.com/zai-org/ZCode.git upstream/ZCode
(cd upstream/ZCode && pnpm install --frozen-lockfile --ignore-scripts \
  --filter "@zcode/cli..." --filter "@zcode/server..." --filter "@zcode/web...")

# Build only the Android project (uses the existing engine package)
cd android && ./gradlew :app:assembleDebug

# Rebuild the engine package as well
node engine/build-engine.mjs
cd android && ./gradlew :app:assembleDebug

# Unit tests (no phone needed)
cd android && ./gradlew :app:testDebugUnitTest

# Release build (needs your own signing configuration; see app/build.gradle.kts)
tools/build-release.sh --no-engine
```

The native parts (Node, bash, ripgrep, TinyCC / GCC, git, Go, and so on) are carried in the repository and normally don't need to be rebuilt. To rebuild the native programs written in this project, such as the guardrail and the launchers, you need NDK 27.2; run `tools/build-native.sh`. To rebuild git itself, use `tools/build-git.py`.

To install on a device: `tools/dev-cycle.sh --no-engine`. The device is chosen through environment variables:

```bash
export ZCODE_SERIAL_P26=<serial number from adb devices>      # real device
ZCODE_DEVICE=p26 tools/dev-cycle.sh --no-engine
ZCODE_DEVICE=emu-portrait tools/dev-cycle.sh                   # emulator (port 5560)
```

When no serial number is set, the script refuses to run, so that commands never land on another device.

## Repository layout

```
android/          Android project (Kotlin / Compose UI, engine foreground service, built-in Python host)
  prebuilts/      native libraries (Node, ripgrep, bash, aapt2 and dependencies, command-line tools); jars for building Android apps
engine/           engine entry point, preload scripts, packaging scripts, built-in skill docs, document parsing, git, pnpm
tools/            build, install, and test scripts
docs/             development docs (not distributed with the repository)
```

## Changelog

**1.7.5** — `OCR (external)` (PP-OCRv6 small) and `LaTeX (external)` (XeLaTeX + ctex) join "Settings → CLI", taking the external tools from 14 to 16; controlled GDB (16 structured `gdb_*` tools) is added; external tools' dependencies and caches move to project-level management, with a one-time conservative cleanup of old tool-home caches; the diagnostics probe control file moves into the secret directory; every external tool except `libtv` now carries "(external)" in its display name; skills are fully re-audited.

- **OCR (external)**: the fifteenth tool under "Settings → CLI" — PP-OCRv6 small Chinese / English OCR (Apache-2.0, no OpenCV, no lite / OpenRAIL models); 14 wheels + 4 model files (PP-OCRv6 small det / rec / dictionary plus a PP-OCRv4 mobile direction classifier) come bundled locally in the payload, and nothing is downloaded at runtime (no pip, no modelscope). It is a sub-item under the `Python (external)` card and runs on the external Python 3.13's `bin/python3.13`, so `Python (external)` must be installed and switched on first. It recognizes images in the current workspace (PNG / JPEG / WebP / BMP etc.) and returns line text or JSON with coordinates; the default longest side is 1600; it cannot read PDFs directly (convert to images first) and does not produce searchable PDFs or structured tables. On first run in a project it unpacks its dependencies and models offline into the project's `ocr-site` (about 167 MB); switching projects or cleaning makes it unpack again offline. About 93 MB to download, recommended for phones with 8 GB of RAM or more; two modes, "As needed" / "Heavy jobs first" (divides work with the built-in image viewing / `read_document`).
- **LaTeX (external)**: the sixteenth tool under "Settings → CLI" — XeLaTeX + xdvipdfmx + ctex + Fandol Chinese fonts (Debian 11 TeX Live 2020). It is a sub-item under the `Python (external)` card and runs on external Python 3.13, so `Python (external)` must be installed and switched on first. It compiles `.tex` files in the workspace into PDFs with selectable text (default output `.zcode/artifacts/latex/`, fixed two-pass compilation, `-no-shell-escape`), supporting formulas and common packages; it has no tikz / tcolorbox / enumitem / biblatex etc., nor pdfLaTeX / LuaLaTeX / bibtex / biber / tlmgr, and cannot install packages over the network. On first run in a project it unpacks the package / font payload offline into the project's `latex-texmf` (about 87 MB) and generates `xelatex.fmt`. About 122 MB to download and about 141 MB installed, recommended for phones with 8 GB of RAM or more. **Switch only, no modes.**
- **Dependencies and caches under project management**: the catalog gains the shared `depsEnv` field, which expands `{deps}` to the current project's dependency directory and is applied after static env; supported values include JDK's `GRADLE_USER_HOME` / `MAVEN_OPTS` / `ANDROID_USER_HOME`, Dart's `PUB_CACHE`, R's `R_LIBS_USER`, PHP's `COMPOSER_CACHE_DIR` and C#'s `NUGET_PACKAGES` / `NUGET_HTTP_CACHE_PATH`. JDK (Gradle / Maven / Android user caches), Dart (pub cache), R (library directory), C# (NuGet packages and HTTP cache) and PHP (Composer download cache) dependency caches move into "Settings → Project management → Project dependencies" to view and clean per project; `NuGet.Config`, Composer auth, Dart credentials and R config/history stay in the tool home. OCR dependencies and models, and LaTeX packages and fonts, also unpack offline into the current project's dependency directory.
- **One-time old cache cleanup**: on the first engine start after upgrade, old dependency caches inside tool homes are conservatively cleaned once — only known dependency / cache subdirectories (such as JDK's `.gradle/caches` / `.gradle/wrapper/dists` / `.m2/repository`, Dart's `.pub-cache` dependency subdirectories, R's `library`, C#'s `.nuget/packages`, PHP's Composer cache, Python's pip cache, Rust's cargo registry / git, etc.). At startup targets are only renamed; deletion runs asynchronously in batches afterwards. **Credentials, configuration, history, tmp and the workspace are never touched**; symlinks / non-directories / errors skip the whole item, and failures are only logged without blocking engine startup.
- **Controlled GDB**: built-in GDB 18.1 (no Python / Guile / debuginfod; MI kept), not placed in `files/bin` and with no `gdb` command; the model only gets 16 structured `gdb_*` tools (start / stop / restart; breakpoint add / list / delete; continue / step / next / finish; backtrace; locals; print; memory; source; state). **Every call (including read-only ones) requires user confirmation** and none is in the approval-free list; only one session at a time. It only debugs a bionic `.so` in the current workspace built with the built-in GCC (`gcc -g -O0`, not stripped) that GDB itself starts; no attach, no arbitrary GDB / MI commands, no shell / Python / Guile, and no debugging external tools or system processes. The model side uses a per-session stdio MCP with the trusted session directory as its workspace. Automatic scripts stay disabled; only the App's protected, bundled `libthread_db` gets an exact allowed path so thread debugging remains available. Both GDB's and the target's environments are constructed from scratch; GDB carries the dedicated sandbox `libzcgdbfs.so`, and the target is started by `libzcrun.so` under the file guardrail; GDB runtime data under `files/gdb` is protected.
- **Diagnostics probe control file**: the control file for the diagnostics self-check moves from the model-writable `files/diag.flag` into the secret directory `files/run/private/diag.flag`; the model's reads and writes are both blocked, and only a computer can place it via `run-as` on a diagnostics build.
- **Display names and skills**: all external tools except `libtv` now carry "外置" in their Chinese display names and "(external)" in English (`ffmpeg (external)`, `curl (external)`, `R Projects (external)`, `Scientific Computing (external)`, etc.); the 14 built-in skills, 16 companion skills and all MCP tool descriptions were fully re-audited against the 1.7.5 facts.

**1.7.4** — The unified entry `zc-tool` lands (all external tools now go through it: `run` / `cc` / `builtin` / `serve`, with model relay for the second batch and shell-function-only commands); new `SQLLine (external)` (SQLLine 1.12.0, a JDBC console with three JDBC drivers bundled — SQLite sqlite-jdbc 3.55.0.0, MySQL mysql-connector-j 8.4.0 and PostgreSQL postgresql 42.7.15) and `SSH (external)` (OpenSSH 10.0p2 client: remote commands, file transfer, port forwarding and git over SSH) under "Settings → CLI"; built-in `protoc` 36.2 and the built-in password vault (`vault_save` / `vault_list` / `vault_delete`); browser debugging trio and `browser_eval`; off-peak tasks disabled; three trust issues closed.

- **Unified entry `zc-tool`**: `files/bin/zc-tool` (actually `libzctool.so`) is now the single entry for running external tools — shell functions, `cli_run`, scripts, build systems and cross-tool calls all go through it; it derives the App directory from its own install location, recomputes the tool home for the target tool and assembles the launcher environment, while all launcher checks stay in place. Four actions: (1) `run` (runs a tool; for scripts / build systems / cross-tool calls, which no longer hit 126; `--program <relative path>` selects a multi-entry or runtime-borrowing tool); (2) `cc` (builds a **pure-C**, zero-dependency shared library for an external tool with the built-in GCC: automatically adds glibc 2.31 / 2.41 headers and the tool's dev headers; the host `dlopen`s it — R `dyn.load`, Python `ctypes`, JDK `System.load`, C# `DllImport` / `NativeLibrary.Load`, Dart `DynamicLibrary.open`; accepts only `.c` / `.i` / `.o` / `.a`, rejects C++ suffixes and `-l` / `-Wl,` / `@file` / `-B` / `-shared` etc., and the output must be a relative `.so` inside the workspace; Octave / PHP have no dev packages this release and return 127; it cannot be used as the compiler inside `R CMD SHLIB` / `build.rs` / `phpize`); (3) `builtin` (external tools calling built-in commands, whitelisting only the first ten — `make`, `git`, `node`, `jq`, `rg`, `tree`, `patch`, `zip`, `xz`, `7zz`; `git` uses an isolated home, disables hooks and cannot read the user's `~/.gitconfig` / `~/.git-credentials`; the built-in subprocess runs under the whole-device guard, the whitelist is not isolation, and it does not change the tool's PATH, so the tool must explicitly call `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <command> …`); (4) `serve` (controlled resident services: `cli_serve` / `cli_stop` / `cli_services`, the first two need user confirmation and the third is read-only and approval-free; only installed and enabled php / python are supported, an explicit port and `127.0.0.1` binding are required, and there is no 600-second limit). The rest of the second batch (`bash`, `go`, `gofmt`, the `java` family, `cc` / `tcc` / `ar` / `ranlib` / `zc-run`) and the shell-function-only commands (`zc`, `aapt2`, `d8`, `apksigner`, `gradle`, `kotlinc`, `pnpm`, `sqlite3`, `go-run`, `go-test`) use model relay: inputs / intermediate files / outputs all live in the workspace (preferably `.zcode/artifacts/`), and `$TMPDIR` is App cache that external tools cannot access, so it cannot be used for handoff; calls made internally by a tool (`build.rs` invoking cc, R's `install.packages()` invoking a compiler) are rewritten as model steps. Tool versions are pinned with no upgrade path.
- **Built-in `protoc` 36.2**: the Protocol Buffers compiler generating C++ / C# / Java / Kotlin / Objective-C / PHP / Python / Ruby and descriptor sets; the standard `.proto` library is added automatically with `-I` (read-only) and three upb plugins are bundled; Go / Dart / gRPC plugins cannot run on the phone, nor can Gradle's protobuf plugin; `protoc` is a shell function (scripts use `$ZCODE_PROTOC` / `$ZCODE_PROTOC_INCLUDE`), and external Rust's `prost-build` finds it by name through the unified entry's PATH. New skill `protobuf`.
- **Browser debugging trio + `browser_eval`**: browser tools go from 13 to 17 — `browser_console` / `browser_network` / `browser_dom` are read-only (redaction, count / size limits enforced in the App, memory-only buffers, page content treated as untrusted data); `browser_eval` requires user confirmation on every call and is not in the approval-free list (it can read cookies / localStorage, change page state and send same-origin requests with the login session; the risks are spelled out).
- **Built-in password vault**: `vault_save` / `vault_list` / `vault_delete`; the model can never read a stored password (no read tool and no `vault_use`), and every call requires the user to enter the vault password in a dialog (6-digit PIN + device key; rate limiting and lockout live in the App / engine process); passwords typed in the conversation still remain in the conversation store and the user must be told so. New skill `vault`.
- **Off-peak tasks disabled**: an engine patch hides `OffPeakCreate` / `OffPeakList` from every session (the Android app has no UI or scheduler for this feature, so calls would never execute).
- **Three trust issues closed**: (1) the model environment no longer carries the access token or CLI management token (removed from `process.env` once the engine is ready; status files moved into the secret `files/run/private/` directory, old `files/run/access-token` / `engine-status.json` migrated or removed); (2) the launcher's nested-start detection no longer trusts the model-writable `ZCODE_CLI_TOOL` environment variable and instead inspects the parent process via `/proc/<ppid>/exe`; (3) the vault (`files/vault`) and `files/run/private` were added to the protected / secret lists (`~/.zcode/v2` is not in the Node / native guard lists — deliberately, since the agent itself needs to read credentials).
- **Skills and MCP descriptions updated**: 14 built-in skills + 14 companion skills + 6 MCP tool descriptions + the English description table + README now match the 1.7.4 facts (unified entry, relay, `cc`, `builtin`, `serve`, `$TMPDIR` is only the model shell's temp dir, cross-side handoff through the workspace, `magick` → `imagemagick`, pinned versions, fourteen external tools).

- **SQLLine (external)**: the thirteenth tool under "Settings → CLI" and an optional sub-item of the external JDK — it appears once `JDK (external)` is installed and switched on. It only carries a few jars and runs on the external JDK's `bin/java`; without the JDK installed or with it switched off, it can neither be installed nor run. About 19 MB to download and about 20 MB installed, recommended for phones with 12 GB of RAM or more. Entry `sqlline` (shell function `sqlline`; `zc_cli sqlline …` is equivalent), non-interactive only: `-e` runs SQL or meta-commands and `-f` runs a `.sql` script; the interactive prompt is not usable. Connect to SQLite with `-d org.sqlite.JDBC` and `-u "jdbc:sqlite:<path>"`; to MySQL with `-d com.mysql.cj.jdbc.Driver` and `-u "jdbc:mysql://<host>:<port>/<db>"`; to PostgreSQL with `-d org.postgresql.Driver` and `-u "jdbc:postgresql://<host>:<port>/<db>"`; pass the username and password with `-n <user> -p <password>`. It can create tables, insert/update/delete/query, use transactions, inspect schemas (`!tables` / `!columns` and other meta-commands), switch output formats (`csv` / `tsv` / `json` / `vertical` etc.), and bundles FTS5 / JSON functions / RTREE / math functions (SQLite 3.55.0); three pure-Java drivers (SQLite, MySQL, PostgreSQL) are included, with no CSV import. It divides work with the built-in Python `sqlite3` and has two modes, "As needed" / "Heavy jobs first": the default "As needed" uses the built-in `python_run` for SQLite lookups and SQLLine only for schema inspection, output formats and `.sql` scripts; "Heavy jobs first" uses SQLLine directly for batch SQL, large databases and repeated queries. Narrow permissions: read/write the current workspace and its own home, the external JDK directory is read-only (it borrows its java), and the Downloads folder, other projects and app config are out of reach.

- **SSH (external)**: the fourteenth tool under "Settings → CLI" — the OpenSSH 10.0p2 client (the binary self-reports 10.0p2; official Debian 13 package `openssh-client 1:10.0p1-7+deb13u4`, 18 packages, second glibc set 2.41). About 5 MB to download and about 15 MB installed (48 files, including the 18 packages' copyright texts in `LICENSES/`, plus the bundled `SOURCES.txt`). All executables are installed: the main entry is `ssh`, plus `scp`, `sftp`, `ssh-keygen`, `ssh-keyscan`, `ssh-add` and `ssh-agent` (`ssh-copy-id` is a `#!` script and cannot run through the launcher; do not call it). It has a single switch, no modes, and is not installed or enabled by default. Hard limits: Android has no pseudo-terminal, so only key authentication works (keys have no passphrase; passwords, passphrases and unknown-host confirmation are impossible, and unknown hosts are rejected without hanging); IPv4 only; Android has no `/etc/passwd`, so the launcher sets `ZC_PASSWD` for the catalog's `passwd: true` and the shim answers `getpwuid` / `getpwnam` (otherwise `ssh` exits 255 immediately). The model generates keys with `ssh-keygen` in the tool home `files/cli-home/ssh/.ssh/` and gives the public key to the user to add on the server / GitHub; `known_hosts` lives in the same home. `scp` / `sftp` transfer and `-L` / `-R` / `-D` forwarding work. When installed and switched on, the engine presets `GIT_SSH_COMMAND=<nativeDir>/libzctool.so run ssh` and `GIT_SSH_VARIANT=ssh` for model commands, so `git clone / ls-remote / push` over `git@…` / `ssh://` work; switching it off stops git over SSH too (launcher 126). Narrow permissions: read/write the current workspace and its own home (`.ssh`); other tools, the Downloads folder, other projects, the engine and credentials are out of reach. **Risks**: the model can send the private key in the tool home out via `scp` / `sftp`; the guard rails govern files, not the network; remote permissions equal what that key may do on the server — until the vault SSH key entries are ready, use a dedicated low-privilege key and add `restrict` / `from=` in the server's `authorized_keys`.

**1.7.3** — Hotfix for two user-facing problems. Neither touches the engine or the command-line tools.
- **Removing or restoring a project under project management failed** with "Provided value cannot be bound to SQLite parameter 3". The parameters sent to the server had the wrong shape; they are now sent the way the server expects, and both remove and restore work (remove is still a soft delete: conversations are kept, files on disk are untouched, and the project can be restored from "Removed projects"). Also fixed on the same page: after one remove / rename / pin, the buttons stayed greyed out until you refreshed or re-entered the page.
- **The plan-mode confirmation card**: (1) the card could not scroll, so a long plan showed only its top and pushed the conversation off screen — the card now takes at most 70% of the screen and scrolls internally; (2) it never showed the plan itself — it now shows the full plan the model wrote; (3) tapping "Approve" was treated as a rejection because the answer format did not match what the server reads — "Approve" now submits immediately, confirming with nothing filled in also counts as approval, and typing feedback without choosing anything means "do not approve; revise along these lines".
- **Regular question cards** had the same answer-format problem: the answers you picked never reached the model. Now they do; the card looks the same as before.

**1.7.2** — Three new external tools under "Settings → CLI": `PHP (external)` (PHP 8.4.29), `ImageMagick (external)` (ImageMagick 7.1.1 with Ghostscript 10.05) and `C# (external)` (Microsoft's official .NET 10 SDK 10.0.405); all external tools now follow the device time zone; the plan quota card's small print now shows the remaining amount consistent with the bar; the platform adds a second glibc runtime (2.41) and a shared time-zone database; the installer gains extra .deb packages, home-directory presets, per-tool extraction limits and steadier mirror speed tests.

- **PHP (external)**: the tenth tool — PHP 8.4.29 (official Debian 13 package, CLI `php`) with 29 extensions (curl / sqlite3 / gd / intl / mbstring / zip and more) and Composer support; about 35 MB to download and about 111 MB installed, recommended for phones with 8 GB of RAM or more; uses the second glibc 2.41. No fpm / apache / mysqli, no mail(), System V IPC or FFI; ships its own time-zone database and defaults to UTC.
- **ImageMagick (external)**: the eleventh tool — ImageMagick 7.1.1 (official Debian 13 package) with all modules, HEIC / AVIF read-write, Ghostscript 10.05 (reads PDF / PS / EPS) and two Chinese fonts; covers what the built-in image tools can't do — TIFF / PSD / camera RAW / SVG / PDF, transparency, compositing, animation frames, batch processing, montages, fine filters and text layout; about 52 MB to download and about 147 MB installed, recommended for phones with 8 GB of RAM or more; entry `magick` plus 7 usable mapped entries (the eighth, conjure, relies on MSL and is disabled by the security policy); its two modes only decide whether the model reaches for the built-in tools or ImageMagick first; security hardening lives in its own config (external delegates only allow Ghostscript; network fetching, pipes and MSL are disabled).
- **C# (external)**: the twelfth tool — Microsoft's official .NET 10 SDK 10.0.405 (LTS): create, build, run, test and publish C# projects, with ASP.NET Core and full ICU language/time-zone data included; NuGet sources are preconfigured (official + Huawei Cloud); downloads come only from Microsoft's own servers; about 237 MB to download and about 689 MB installed, recommended for phones with 12 GB of RAM or more; entry `dotnet`; a switch only, no modes. It compiles, and built programs run directly inside the current workspace.
- **Time zone**: every external tool (old tools plus C#) now follows the device time zone (the launcher sets `TZ` and hands the shared time-zone database in the engine to the tool); Python's `zoneinfo`, R's time-zone conversions, Octave / Dart / JDK local time, etc. are now correct (they used to be UTC).
- **Plan usage**: the small print on the quota card now reads "remaining X of Y units" (Chinese `剩余 X / Y 单位`), matching the big number and the bar.
- **Other fixes**: issues found after installing the new tools on a real device (ImageMagick module dirs must include the `.la` descriptors; Ghostscript needs its ICC profile dir and is allowed by absolute path; NuGet config lives at `~/.nuget/NuGet/NuGet.Config`, the location this NuGet actually reads); Debian packages now also use `snapshot.debian.org` as a historical fallback source.

**1.7.1** — Hotfix: "Skip for now" on the login screen did nothing. On a fresh install, "Use API key" → "Skip for now" now takes you straight into the app without signing in (same as the official desktop app).

**1.7.0** — External R 4.5.1 ("R Projects") and GNU Octave 6.2.0 ("Scientific Computing") join "Settings → CLI"; fixed hooks that couldn't be deleted; fixed the plan quota card numbers (with credit units); added a feedback email row under Settings → General; the guard now covers the `execl` family.

- **External R 4.5.1 ("R Projects")**: the eighth tool under "Settings → CLI" — CRAN's official Debian 11 package (base + 15 recommended packages), about 86 MB to download and about 146 MB installed, recommended for phones with 8 GB of RAM or more. Entry points `r` (R itself) and `r-script` (`R --slave --no-echo -f`); newer packages can't be installed (no compiler); there is no display server so no graphics window, but plots are saved to png / svg / pdf files and Chinese text in plots works out of the box (use `cairo_pdf()` for PDF with Chinese).
- **External GNU Octave 6.2.0 ("Scientific Computing")**: the ninth tool — open-source numerical computing software (**not MATLAB**, though the syntax is largely MATLAB-compatible), about 40 MB to download and about 112 MB installed, recommended for phones with 8 GB of RAM or more. Entry point `octave`; matrices, linear systems, FFT, fitting, ODEs, linear programming, convex hulls and triangulation; it computes only and cannot plot (save results as CSV and plot with the built-in Python's matplotlib); Octave packages can't be installed.
- **Hooks couldn't be deleted**: fixed an operator-precedence bug — user-created hooks were sorted into the "legacy" group, which has only Import and no Delete; they now appear under "Installed" where they can be edited and deleted.
- **Plan quota numbers**: the individual-plan quota card used to treat the API's total as the used amount (e.g. "28,000 / 56,000"); it now shows the correct used / total with units (credits / tokens / calls).
- **Feedback**: added the author's email row below the update card under Settings → General.
- **Guard and launcher**: the launcher pins a set of environment variables from the manifest (needed by R and Octave), and the manifest can't override the launcher's own variables; the guard now checks the `execl` / `execle` / `execlp` entry points (previously missed — programs could use them to bypass the command floor).

**1.6.9** — External JDK 21 and the external Dart SDK 3.13.7 join "Settings → CLI"; Chinese/English UI (interface layer only); hook calls are no longer listed in the conversation stream; fixed the built-in Python memory watchdog wrongly killing the process; fixed a platform-level problem where external tools in the app process could not accept a single connection; external Python can now run listening servers; one more download mirror for Python / ffmpeg.

- **External JDK 21**: the sixth tool under "Settings → CLI" — the full OpenJDK 21.0.13.1 LTS (Temurin / Adoptium), about 196 MB to download and about 346 MB installed, recommended for phones with 12 GB of RAM or more. It **coexists with the project-level JDK 17 and does not take over `java` / `javac`** (Gradle and `zc build` keep going through the project-level one as before); the main entry point `jdk` is java, and the full toolset is reached through the prefixed entry points `jdk-javac` / `jdk-jar` / `jdk-javap` / `jdk-javadoc` / `jdk-jmod` / `jdk-jlink` / `jdk-keytool` / `jdk-jshell`. UTF-8 locale data is included, so Chinese output and Chinese file names just work; programs compiled with it and images produced by jlink can run in the current workspace; two modes, "As needed" / "Heavy jobs first", defaulting to "As needed".
- **External Dart SDK 3.13.7**: the seventh tool under "Settings → CLI" — the official Dart SDK (Linux arm64 build), about 226 MB to download and about 644 MB installed, recommended for phones with 12 GB of RAM or more. The only entry point is `dart`, with subcommands written as `dart run` / `dart compile` / `dart pub` / `dart analyze` / `dart test`; executables produced by `dart compile exe` can run directly in the current workspace. There is no built-in Dart in the app and it doesn't overlap with any built-in tool, so it only has a switch and no modes. The version is pinned at 3.13.7: from 3.14 on, Dart requires a newer glibc and won't load on the phone.
- **Chinese/English UI** (interface layer only): switch between 中文 and English under "Settings → Appearance → Language"; Chinese is the default, so nothing changes for existing users after upgrading. The skills and tool descriptions the model reads remain in Chinese.
- **Hook calls no longer shown in the conversation stream**: previously every hook call in a turn took its own line; now they are collected into an anchor-shaped button at the bottom of the turn, which opens a floating popup listing the hooks that actually ran in that turn (source, duration, abnormal states). The button doesn't appear when no hook ran in the turn.
- **Fixed the built-in Python memory watchdog**: when the memory reading was unavailable (for example, a script had exhausted its file descriptors and `/proc/self/status` couldn't be read), it was treated as "over the limit" — the running script was killed within 0.5 seconds and the model was told it had "exceeded the memory limit". Now the process is ended only when a reading was obtained and really is over the limit.
- **Fixed external tools in the app process not accepting connections**: Android applies a syscall allowlist to app processes. In Debian 11's glibc, `accept()` issues the old syscall number; after the system blocked it, the shim made the call look successful (what it returned was in fact the number of the listening descriptor itself) — so programs that accept connections through glibc's `accept()` could not accept a single one (the case reproduced on a device is `jshell`; the same goes for any program that relies on it to accept local connections). There is no such allowlist under the debug identity (`run-as`), so tests run there had always passed and the problem went unnoticed. `accept()` now goes through `accept4`; along the way, "syscalls blocked by Android" were changed from false success to honest failure (returned as "unsupported"), so programs take their own error branches.
- **External Python can now run listening servers** (verified with `python -m http.server`): the cause was the shim's `getaddrinfo` not accepting an empty host name (bindings such as `bind(("", port))`, meant to listen on all addresses, always failed with "unknown name"); it now returns the wildcard or loopback address when a binding is requested.
- **Download mirrors**: Python and ffmpeg each get one more GitHub accelerator mirror.

**1.6.8** — External curl and Rust join "Settings → CLI"; Excel formulas can be calculated; text in the conversation can be selected and copied; browser screenshots fixed at the root cause; wireless debugging gains a local-path guardrail; guardrail patches (no longer depend on dlsym).

- **External curl**: curl 7.74.0 from the official Debian 11 packages (downloaded directly from the official Debian archive and mirror sites at install time; uploads, resumable transfers, cookies, viewing response headers); when it isn't installed or is switched off, `curl` in commands falls back to the system one.
- **External Rust**: the official 1.100.1 toolchain (`rustc` / `cargo` / the standard library), about 500 MB installed, recommended for phones with 12 GB of RAM or more; **programs compiled with it run directly in the current workspace** (`cargo run` / `cargo test`, build scripts) with narrower permissions than the installed tool itself; cargo's cache is kept per project under "Project management → Project dependencies".
- **Excel formulas**: `read_document` used to read formula cells as "formula + value" (it read every real Excel file wrong); fixed. Added `xlsx_calc` (calculates only) and `xlsx_calc_write` (writes the results back into the file; asks for confirmation).
- **Selecting and copying text in the conversation**: long-press an assistant reply, a user message, expanded reasoning or tool output, or error details, drag the handles to select part of it, and copy it from the system menu; the whole-turn "Copy" button works as before and no longer includes internal reference instructions.
- **Browser screenshots**: `window()` had always returned an empty result since 1.5.8, and not a single screenshot was captured while the panel was showing (it silently fell back to an off-screen reload); fixed. The result now includes `captureMethod`; off-screen screenshots wait for WebGL pages to draw two frames.
- **Wireless debugging**: the local paths given to `push` / `pull` / `install` are now checked by the file guardrail (previously they were only resolved, so the model could push any readable file on this phone).
- **Guardrail**: the glibc guardrail and shim no longer use `dlsym` (they look up the symbol table themselves); the official rustc no longer hangs and programs that don't link libdl no longer crash; the rules are unchanged.
- **Launcher**: both ways of writing the workspace path are accepted (previously the command-line route silently fell back to the default workspace), and anything invalid is rejected; a tool's own `lib` is added to the library search path; nested launches reserve memory using the smaller value.
- **Fixed along the way**: inside subprocesses started by the model through commands, the file guardrail couldn't write its own block log before; now it can. `build-native.sh --check` now recomputes source hashes (changing native code without rebuilding is caught).
- The built-in skills and MCP tool descriptions were checked against the 1.6.7 / 1.6.8 implementation; the Settings page gets icons for the two new tools.

**1.6.7** — New icons (launcher icon, themed icon layer, persistent notification); CLI rework (external Python 3.13 / ffmpeg 9.1, installation from the Settings page, a switch and two modes per tool, companion skills, narrow permissions, memory protection, public CA certificates).

- **Icons**: the launcher icon is now a colored doodle Z (full-bleed version), plus a themed icon layer and a small white Z for the status bar. Source images and the generation script are in `素材/launcher/`.
- **Installing CLI tools from Settings**: installing, removing, switching on or off, and changing modes are all done by you under "Settings → CLI"; installation is asynchronous and shows downloaded MB / percentage / stage, and the downloaded package is cleaned up automatically afterwards. The model only has `cli_list` and `cli_run`; it has no tools for installing or removing.
- **Two modes**: external Python and ffmpeg each have "As needed (default)" / "Heavy jobs first". The mode only affects whether the model picks the built-in or the external tool and changes no permissions. `libtv` has no built-in counterpart, so it only has a switch.
- **Companion skills**: `cli-libtv` / `cli-python` / `cli-ffmpeg` appear automatically when the tool is installed and switched on, and disappear when it is switched off or uninstalled.
- **Narrower permissions**: external tools can only read and write the current workspace, their own home, and the current project's dependency directory, and **never touch the Downloads folder** (unaffected by the "entire storage" level); subprocesses started by a tool itself get only one extra temporary directory.
- **Memory**: before launch, a 45% background memory budget is checked; under `cli_run`, Python is stopped above 1 GB and ffmpeg above 1.5 GB; ffmpeg is recommended for phones with 12 GB of RAM or more.
- **Fixed along the way**: for existing users, an installed `libtv` stays switched on after the upgrade and its login is kept; external tools now verify certificates properly when networking; the pip cache is off by default, and packages go under "Project management → Project dependencies".

**1.6.6** — Two major features (command-line tools; images, video, audio, and subtitles), plus five long-standing gaps closed in the guardrail.

- **Command-line tools**: "official Linux builds" can be installed and used right in the conversation (the first was `libtv`: operating the LibTV canvas, generating images and videos, downloading artifacts). They work right after installation — write `libtv …` directly in a command, or have the model run it with `cli_run`. The glibc runtime and loader are bundled; programs live in the app's private directory, and each one's "home" (login credentials, caches) is kept in a separate place: **the model cannot read the credentials there**; only that tool's own process can read and write them. Removal and "Clear login" are under "Settings → CLI" (installation isn't done there, and removal isn't in the model's hands either).
- **Images / video / audio / subtitles: 15 tools, all processed locally on the phone, no network**:
  - Images: HEIC / WebP / AVIF conversion, compressing to a target size, crop / rotate / color / filters / watermark, long-image / 3×3 collages, first frame of an animated image, dominant color. Images over 12 megapixels are scaled down first; the result says "original X megapixels, processed at Y megapixels".
  - Video: probing, frame extraction (extracted frames are shown to the model directly), image sequences into video (AI-generated video goes this route), trim / concatenate / transcode / compress to a target size / speed change / rotate / aspect ratio / remove audio track, output QA. Output defaults to 1080p (no 4K); long tasks can run in the background with progress and cancel.
  - Audio: probing, waveform drawing, extracting audio tracks from video, dubbing tracks onto video, trim / concatenate / mix / volume / fade in and out / transcode.
  - Subtitles: transcripts into SRT (segmentation, characters per line, and timing are all computed by the tool), retiming existing subtitles, burning subtitles into the picture (long lines are automatically shrunk or wrapped; not a single character is lost). MP4 can't hold a subtitle track, so for soft subtitles the `.srt` is delivered alongside the finished video.
  - Artifacts appear on artifact cards in the conversation; video and audio play directly when tapped.
- **The Python process memory limit went from 500 MB to 1 GB**, so handling somewhat larger data no longer gets the process killed so easily.
- **Five gaps closed in the guardrail** (all present since earlier versions): environment variables can no longer change the guardrail's own rules (previously, putting a variable in front of a command made it log only, not block); several ways of starting programs are now covered (`execveat`, `posix_spawnp` by name, `system` / `popen`, which could be used to get around it before); symlinks containing ".." can no longer get into protected directories (previously the token in preferences could be read); hard links can no longer be used to link a protected file into the workspace and rewrite it; protected directories can no longer even be listed.
- Fixed: media tools failing to start (the media process couldn't be launched); the command-line tools passing subcommands twice (`libtv status` erroring); failure when dubbing an audio track onto video; failure when making a video from an image sequence; a video with no audio track gaining a silent audio track after trimming.
- More gates in the release checks: the engine inside the package must be the one just built, key files and skills must all be present, and the CLI native libraries must be in the APK; if anything doesn't match, no package is produced (this version was bitten by exactly this kind of problem once).

**1.6.5** — Five new things, plus three fixes for problems that only showed up on real devices.

- **Wireless debugging**: like adb on a computer — pair once under "Settings → Permissions → Remote debugging → Wireless debugging" (enter the IP, port, and 6-digit pairing code shown in the other Android device's "Pair device with pairing code" window), and it works from then on; only one device at a time. The model has 6 `adbw_*` tools (view device, connect, run commands, push files, pull files, install apps), each step requires your confirmation, and remote commands likewise pass the local command hard limits first. The pairing private key is kept by the app, encrypted with the system keystore (in hardware on devices with a secure chip) and stored in the app's private directory; the model can't read it, and neither can `cat` on the command line.
- **Building Android apps on a tablet**: `zc init <name> --gradle` generates a Kotlin + Compose project, and `gradle assembleDebug` builds an APK. The JDK, Kotlin, Gradle, and Android SDK skeleton are all project-level dependencies (downloaded automatically on first use, cleaned up per project under "Settings → Project management"), and Gradle's heap is set automatically from the device's memory budget.
- **Python upgraded to 3.13**, with numpy / pandas / matplotlib / Pillow / lxml all moved to 3.13 builds; it also works on phones with 16 KB memory pages (freetype / libxml2 / libxslt / libgfortran rebuilt).
- **Frontend toolchain**: three Android native modules are allowed through (lightningcss, @tailwindcss/oxide, rolldown), so `vite build` and Tailwind 4 install and build for real on the device.
- **`Session not found` when sending a message after the page has been idle for a long time**: the task currently open in the UI is no longer reclaimed when idle; and if it is reclaimed anyway, sending a message automatically brings it back and sends again instead of just reporting a cold error.

The three fixes (all of which only showed up on real devices):
- The Gradle worker process that actually does the work only got the default 512 MB, so building Kotlin + Compose from scratch ran out of memory at the packaging step — the memory now goes to the right place.
- After the system killed the Python process to reclaim memory, it never came back (it kept reporting "Python process is not running" until the app was restarted) — it is now launched on demand, with a wait of a second or two at most.
- Wireless debugging "paired but can't connect": the pairing window is one-shot, and the port closes once pairing succeeds; also, "Forget" should not have replaced this phone's key (after that, the other phone still had the old one on record and could never connect).

**1.6.4** — The guardrail actually blocks: Python switched to **a subprocess + the native guardrail preloaded at startup** (previously it was loaded later inside the process, after the system libraries, so neither SQLite's ATTACH nor ssl's certificate loading was caught); the native guardrail gained the fortify entry points (`__open_2` / `__openat_2` / `__readlink_chk`) and normalizes `/data/user/0` to `/data/data`; the `sqlite3` command (using Node's built-in SQLite, no size increase) and the `py-db` package group (MySQL / PostgreSQL / Redis); the `py-office` package group (lxml + python-docx + python-pptx); relative paths for `document_screenshot` / `document_pdf` are resolved against the project directory; fixed the page being snapped back to the bottom as soon as the mouse wheel stopped, and waiting for the acknowledgment after sending a message having no time limit and giving no sound on failure.

**1.6.3** — Only outdated statements in the built-in skills were corrected (no functional changes): `git` is no longer nine `git_` tools; `gcc` / `g++` are GNU GCC, not TinyCC; the built-in browser has 13 tools (including `document_pdf`) and plain http is allowed across the board; leftover claims in the document skill such as "can't convert to PDF / no plotting library / can only view the first page"; `zc build` supports `.so` files in `jniLibs`; and the old claim in the NAS skill that "the phone has no JDK / kotlinc". The Capabilities section of the README was corrected to match.

**1.6.2** — Version control switched to **real git commands** (2.56.1, shipped with the package, depending only on system libraries): `clone / commit / push / pull / branch / merge / rebase / stash / submodule / tag` all work, in scripts too; only https repositories are supported (no ssh), and no git-lfs. The old `git_*` tools were retired as a whole (their registrations in old configurations are cleaned up automatically at startup, and old tokens are migrated automatically). Android doesn't allow executing `#!` scripts directly, so git's remote helpers and bundled scripts are handed off through a very small ELF launcher (https goes through the app's own Node; no extra curl / openssl is bundled). Hooks **do not run by default**, on the principle that "project hooks need to be trusted"; the user turns them on for the repositories that need them. Also: Office documents to PDF (`document_pdf`, image-based PDF), a PDF toolbox (`pypdf`, project-level dependency `py-pdf`), and `zc build` support for packing `.so` files from `jniLibs` into the APK (uncompressed, 16 KB aligned). The `dynamic-workflows` skill docs were translated into Chinese. **Tablet adaptation completed** (wide screens automatically use the left-dock layout; tested working on a tablet). Size grew by only about 1.75 MB.

**1.6.1** — Python package installation: `py-data` (the matplotlib group) became a project-level dependency, handled the same way as the JDK — a fixed manifest, downloads from external sources, per-file verification, extraction into the project cache's `deps/py-data/site-packages`, no pip; the first `zc_dep_install py-data` is about 9 MB. Fixed saving PDF / EPS (the `timeit` that fontTools needs is now preloaded before sealing). Compression and extraction: 7-Zip's `7zz` is now in the package (only this one program, about 1.2 MB larger); it compresses and extracts 7z / zip / gzip / bzip2 / xz / tar and also extracts rar, zstd, iso, wim, and the like; the docs now lead with `7zz`. Trial plan: fixed the benefits display (it used to show "failed to fetch" or mix in the paid plan). **It cannot be claimed here** — the trial plan has to be claimed in the official ZCode desktop app, after which it works directly in this app. Also fixed two Start Plans with the same name, and the missing `android-aarch64` platform identifier (the reason the built-in configuration refresh always returned 400). Intermediate artifacts (screenshots, screen recordings, PDF conversions, document screenshots) are now stored in each session's own folder, `<workspace>/.zcode/artifacts/<session ID>/`, instead of the public Downloads directory (images no longer go into the gallery). The panel that expands from the "Goals / To-dos / Background activity" pill is height-limited and scrollable; fixed a crash when opening the panel while both browser tabs were occupied by the model. Processes: idle reclamation tightened to match the official setup (session pool residency 8/16/10 minutes → 2/4/5 minutes, the agent process tree reclaimed after 30 minutes without requests, plugin processes after 10 minutes). The Python process also preloads the same native guardrail (in this version it starts in `observe` mode, logging only; blocking is turned on after a round of verification).

**1.6.0** — Toolchain: the JDK / Kotlin / Gradle made project-level dependencies (downloaded on first use from public Termux mirrors / official sources, converted and verified on the phone by fixed steps; if the default source is slow, speeds are measured automatically and the fastest is chosen, or you can specify a mirror yourself); GCC 16.2.0 is in the package, compiling both C and C++ (`-O2`, C17, C++17, `as`/`ld`/`ar`, mixed C/C++), with the resulting shared libraries run using `zc-run`, while TinyCC stays for "change a line and run immediately". Workflows: the official skill that teaches the model to write workflows is bundled, with the on-phone rules added to the usage guide (no scheduled automations). Reading documents: pages of a PDF without a text layer are listed by page number, and `document_screenshot` can view any page; image files can be read directly (small images are sent to the model, large ones are converted to screenshots). Fixed: crashes when saving to Downloads (a toast popped from a background thread) and when showing the permission prompt, a crash from duplicate keys in the conversation list, treating directory names as project names in project management, images read as blank, go-run failing to start in the terminal, and `java -version` not finding the JDK directory.

**1.5.9** — General office work: document viewer panel (view PDF / Word / Excel / PPT under the "Files" tab), artifact cards in the conversation (view / share / save to the Downloads folder), writing Word / Excel / PPT with self-checks; Python gains numpy and pandas; the full Go toolchain is in the package, with downloaded dependencies and build caches kept per project and cleaned up together under "Settings → Project management"; the tool call line shows the Chinese type name plus a one-line summary; automatic update prompts (checked once when the app opens; the same new version is prompted only once). Built-in skills can only be switched on or off, and built-in MCP servers can't be removed (they are installed again on every startup); retired built-in skills are cleaned up automatically on upgrade. Fixed: the terminal showing only one line on some system WebViews, `go-run` / `go-test` failing to start, `pandas` failing to import under the guardrail, the confirmation-exemption list written at the wrong nesting level, and two gaps in NAS address validation.

**1.5.8** — Terminal (switched in Settings, off by default; every command line passes through the guardrail first, and the whole process tree gets the native guardrail); C projects (TinyCC, cc/ar, make; compiled programs run directly); the command shell switched to Android's dynamically linked bash (redirections are now visible to the guardrail too); session folding now includes reasoning; the UI font can follow the system; new "App documents"; browser tabs, with hangs/crashes fixed; new NAS assist (pairing, health check, downloading the tool station).

**1.5.7** — Fixed UI stutter: the gate that merges model rebuilds changed from a `Job` to a boolean flag (the return value of `launch` overwrote the null cleared in `finally`). The gap-recovery state is also marked `@Volatile` (frames are received and resynchronized on different threads).

**1.5.6** — Fixed stutter introduced in 1.5.4 (the merge gate was in the wrong place, amplifying rebuilds to once per frame); merge interval 16 → 50 ms.

**1.5.5** — Fixed overlapping text on the "Project dependencies" card (wrong container); "Rescan" shows the scan time; skill docs now say to put artifacts in the workspace.

**1.5.4** — Fixed the conversation not scrolling to the bottom after the screen locked (received frames are no longer dropped; gap recovery rewritten to match the desktop); tool call folding; six command-line tools (patch / make / tree / zip / xz / jq, with the ELF RUNPATH rewritten to `$ORIGIN` at packaging time); viewing and cleaning project dependencies.

**1.5.3** — Two-bar portrait layout; system status bar adaptation; separate package name and signing; browser screenshot tool (including off-screen rendering); engine heap cap set to 15% of device memory; fixed being pulled back after "Stop engine", and Python reconnection.

## License

This project's own code is licensed under the MIT license (see [LICENSE](LICENSE)). The third-party parts distributed with the package each carry their own license:

| Component | Source | License |
|---|---|---|
| Engine runtime (the Android native Node 24 library, etc.), ripgrep | Prebuilt artifacts from [jackwener/DSH-Android](https://github.com/jackwener/DSH-Android). `libnode.so` has 8 bytes changed (`DF_1_GLOBAL` added to `DT_FLAGS_1` so that native npm packages in a project can resolve Node's symbols; see `tools/patch-node-global.py`) | Node.js license / Apache-2.0 |
| bash 5.3.20, readline 8.3 | Termux's `bash` / `readline` packages (dynamic builds for Android, bundled; unpatched) | GPL-3.0-or-later |
| ncurses, libiconv, libandroid-support | Termux's packages of the same names (dependencies of the two above); the terminal capability tables are taken from `ncurses` | X11 / LGPL-2.1 / Apache-2.0 |
| TinyCC 0.9.28 C compiler; Android system headers | Termux's `tcc` and `ndk-sysroot` packages | LGPL-2.1 / Android SDK license |
| GCC 16.2 | Cross-compiled by this project | GPL-3.0 (with GCC Runtime Library Exception) |
| git 2.56.1 | Built from source by this project | GPL-2.0 |
| Go 1.27 | Cross-compiled from source by this project | BSD-3-Clause |
| esbuild | The binary in the npm package `@esbuild/android-arm64` | MIT |
| Command-line tools (patch / make / tree / zip / xz / jq and their libraries) | Prebuilt packages from the Termux repository | GPL-3.0 / GPL-2.0 / Info-ZIP / MIT / BSD-2 |
| 7-Zip (`7zz`, 26.06) | The `7zip` package from the Termux repository (only `bin/7zz` is bundled) | LGPL-2.1-or-later (most of the code); BSD-3-Clause (the LZFSE / ZSTD decompression parts); unRAR license (RAR extraction; must not be used to recreate RAR compression) |
| Built-in protoc 36.2 (**distributed with the package**: `libprotocbin.so` and the three upb plugins `libprotocgenupb*.so`, plus the native libraries they need — `libprotoc.so` / `libabsl_log_initialize.so` / `libz.so` etc.; the standard `.proto` library `assets/protoc-include.zip`, 20 files) | The `protobuf 2:36.2-1` package from the Termux repository (versions, byte counts and sha256 in `android/prebuilts/build-tools/termux.lock.json` and `SOURCES.txt`; the standard `.proto` files come from the same version's `libprotobuf` package) | BSD-3-Clause (Protocol Buffers; each standard `.proto` file keeps its original copyright header) |
| Native guardrail, launchers, cc shim, ar | Written by this project (`tools/native/`, built with the NDK) | MIT |
| Agent and server | [zai-org/ZCode](https://github.com/zai-org/ZCode) v4.0.0 | Apache-2.0 |
| Built-in Python | [Chaquopy](https://chaquo.com/chaquopy/) + CPython | MIT / PSF |
| Document parsing | pdfjs and others | Apache-2.0 |
| Document-writing libraries and formula engine (full text in `engine/vendor/office/LICENSES.txt`) | npm packages `docx` 9.16.2, `pptxgenjs` 4.0.1, and dependencies; `xlsx-calc` 0.9.2 + `@formulajs/formulajs` 4.6.1 (`bessel`, `jstat`). The code is unmodified, bundled by esbuild into single CommonJS files | MIT; bessel is Apache-2.0; jszip is MIT OR GPL-3.0-or-later (used under MIT) |
| Media processing | [AndroidX Media3](https://github.com/androidx/media) 1.11.1 (transformer / effect / common / exoplayer / muxer), androidx.heifwriter 1.2.0, androidx.exifinterface 1.3.7 | Apache-2.0 |
| glibc 2.31 runtime and loader (for the official Linux command-line tools; libpthread has 3 patched spots, one 4-byte instruction each; see `tools/fetch-glibc.py`) | Official Debian 11 (bullseye) packages | LGPL-2.1-or-later / GPL-3.0-with-GCC-exception |
| freetype 2.9.1, libxml2 2.9.8, libxslt 1.1.32 (modified: only rebuilt with 16 KB page alignment; versions and interfaces unchanged) | Built by this project from the same upstream source versions with the NDK (`tools/build-python-libs.py`); the upstream builds come from Chaquopy's `chaquopy-freetype` / `chaquopy-libxml2` / `chaquopy-libxslt` | FTL / MIT (libxml2, libxslt); modification notes are in this table row |
| libgfortran 4.9 (rebuilt, simplified: exports only the 11 symbols openblas needs, aligned to 16 KB pages; see `tools/build-gfortran-wheel.py` and `tools/gfortran/`) | Upstream GCC 4.9.4 source (official tarball) | GPL-3.0 (with GCC Runtime Library Exception); modification notes are in this table row |
| External command-line tool (downloaded by the user from upstream under "Settings → CLI"; not distributed with the package): CPython 3.13.18 (`python-build-standalone`) | [astral-sh/python-build-standalone](https://github.com/astral-sh/python-build-standalone) | PSF-2.0 and the licenses of the libraries bundled in CPython |
| External command-line tool (as above): FFmpeg 9.1 end-of-month build, only the single `ffmpeg` program is installed | [FFmpeg-Builds](https://github.com/FFmpeg-Builds/FFmpeg-Builds) (formerly BtbN) | GPL-3.0-or-later (`--enable-gpl --enable-version3`); downloaded separately and run as a separate subprocess, not linked with this app |
| External command-line tool (official Debian 11 packages downloaded on the device directly from the official Debian archive and mirror sites; not distributed with the package): curl 7.74.0 and the 29 shared libraries that come with it | 27 official Debian 11 (bullseye) packages — `curl`, `libcurl4`, `libssl1.1`, `libnghttp2-14`, etc. — original files, unmodified, dynamically linked; at install time the app downloads them from the official Debian archive (`archive.debian.org`) and the Alibaba Cloud / Huawei Cloud mirror sites and verifies them against the byte counts and sha256 pinned in the manifest | curl license (MIT-style); OpenSSL License + SSLeay License; MIT; BSD-3-Clause; BSD-4-Clause; OpenLDAP Public License 2.8; LGPL-2+ / LGPL-2.1+ / LGPL-3+ or GPL-2+ (all dynamic libraries that are separate files). The 27 copyright files and 6 common license texts (Apache-2.0 / GPL-2 / GPL-3 / LGPL-2 / LGPL-2.1 / LGPL-3, taken from Debian base-files) are installed under `LICENSES/`; the corresponding source is Debian's source packages, found in the Debian archive (https://archive.debian.org/) by package name and version |
| External command-line tool (as above): the official Rust 1.100.1 toolchain (`rustc` / `cargo` / `rust-std` / `rustdoc`, `aarch64-unknown-linux-gnu`) | [rust-lang/rust](https://github.com/rust-lang/rust), [rust-lang/cargo](https://github.com/rust-lang/cargo) | MIT OR Apache-2.0 (Rust itself); includes LLVM (Apache-2.0 with LLVM-exception), libbacktrace (BSD-2-Clause, etc.), and the OpenSSL / libcurl / libgit2 / libssh2 etc. statically linked into cargo; full texts in the tool directory's `COPYRIGHT`, `LICENSE-*`, and `share/doc/rust/licenses/`; downloaded separately and run as a separate subprocess |
| Linking environment for external Rust (**distributed with the engine package** in `engine/cli/rust-support/`, copied into the tool directory's `sysroot/` when Rust is installed): 11 crt objects and static libraries from Debian 11's `libc6-dev` / `libgcc-10-dev`, plus 8 copies of glibc runtime libraries (byte-identical to the glibc row above; only for the linker to resolve symbols); the text linker scripts and three wrapper programs are written by this project (`tools/rust-support/`) | Official Debian 11 (bullseye) packages | LGPL-2.1-or-later (glibc's crt objects and runtime library copies; libz is under the zlib license); GPL-3.0-with-GCC-exception (libgcc's crt objects and static libraries); MIT (wrapper programs, text linker scripts). Full license texts are in `engine/cli/rust-support/licenses/` |
| External command-line tool (downloaded by the user from upstream under "Settings → CLI"; not distributed with the package): JDK 21.0.13.1 (Temurin / Adoptium, full OpenJDK 21 LTS) | Official release package from [adoptium/temurin21-binaries](https://github.com/adoptium/temurin21-binaries) (downloaded at install time from the official address or the Tsinghua TUNA Adoptium mirror) | GPL-2.0-with-classpath-exception; downloaded separately and run as a separate subprocess |
| UTF-8 locale data bundled for the external JDK (**distributed with the engine package** in `engine/cli/jdk-support/locale/`, copied into the tool directory's `locale/` when the JDK is installed): `C.UTF-8` from Debian 11's `libc-bin` package (12 files, original bytes unmodified) | Official Debian 11 (bullseye) packages | LGPL-2.1-or-later; source, per-file checksums, and corresponding source are documented in `engine/cli/jdk-support/SOURCES.txt` |
| External command-line tool (downloaded by the user from upstream under "Settings → CLI"; not distributed with the package): Dart SDK 3.13.7 (official Linux arm64 build, the whole SDK directory tree) | Official release package from [dart-lang/sdk](https://github.com/dart-lang/sdk) (downloaded at install time from the official address or mirrors in China) | BSD-3-Clause (full text in the SDK directory's `LICENSE`); downloaded separately and run as a separate subprocess |
| External command-line tool (official packages downloaded on the device from CRAN and the Debian 11 official archive / mirrors; not distributed with the package): R 4.5.1 (`r-base-core` + 15 recommended packages + 71 libraries + fonts) | CRAN (`cloud.r-project.org` etc.) and Debian 11 (bullseye) official packages | GPL-2.0-or-later / GPL-3.0; the full license texts of the bundled libraries are installed under `LICENSES/` in the tool directory |
| UTF-8 locale data carried by external R (**distributed with the engine package** `engine/cli/r-support/locale/`): Debian 11's `libc-bin` C.UTF-8 (12 files, the same copy as jdk-support) | Debian 11 (bullseye) official package | LGPL-2.1-or-later; sources in `engine/cli/r-support/SOURCES.txt` |
| R headers (**distributed with the engine package** `engine/cli/r-include/`, for building pure-C extensions for external R): the 42 headers of R 4.5.1 | `usr/share/R/include` from CRAN's `r-base-core 4.5.1-1~bullseyecran.0` (arm64) package, copied byte-for-byte (versions, byte counts and sha256 in `engine/glibc-include/SOURCES.txt`) | GPL-2.0-or-later / GPL-3.0 (R's license; the copyright text is in the package at `usr/share/doc/r-base-core/copyright`) |
| External command-line tool (official packages downloaded on the device from the Debian 11 official archive / mirrors; not distributed with the package): GNU Octave 6.2.0 and its dependency closure (89 .deb files) | Debian 11 (bullseye) official archive and mirrors | GPL-3.0-or-later (the full license texts of the bundled libraries are installed under `LICENSES/` in the tool directory, including the full GPL-3 text) |
| UTF-8 locale data carried by external Octave (**distributed with the engine package** `engine/cli/octave-support/locale/`): Debian 11's `libc-bin` C.UTF-8 (12 files, the same copy as jdk-support) | Debian 11 (bullseye) official package | LGPL-2.1-or-later; sources in `engine/cli/octave-support/SOURCES.txt` |
| Second glibc 2.41 runtime and loader (used by PHP / ImageMagick / C# / SSH; `engine/glibc241/`, `libld241.so`, set_robust_list patch as in `tools/fetch-glibc-sets.py`) | Debian 13 (trixie) official packages | LGPL-2.1-or-later / GPL-3.0-with-GCC-exception / zlib / MIT / BSD-3-Clause etc. (sources in `engine/glibc241/SOURCES.txt`) |
| glibc headers (**distributed with the engine package** `engine/glibc-include/`: two sets, 2.31 from Debian 11 and 2.41 from Debian 13, `231.tar.xz` / `241.tar.xz`, used by `zc-tool cc` to build pure-C libraries for external tools; extracted as `231/` / `241/`) | Official Debian 11 (bullseye) `libc6-dev` and `linux-libc-dev` and Debian 13 (trixie) `libc6-dev` and `linux-libc-dev` packages (versions, byte counts and sha256 in `engine/glibc-include/SOURCES.txt` and `manifest.json`) | glibc headers LGPL-2.1-or-later; `linux-libc-dev` (kernel UAPI headers) GPL-2.0 WITH Linux-syscall-note; each package's Debian copyright text lives in the .deb at `usr/share/doc/<package>/copyright` |
| External command-line tool (official Debian 13 packages downloaded on the device from official sources / mirrors; not distributed with the package): PHP 8.4.29 and its dependency closure (83 .deb files, including PHP extension libraries and tzdata time-zone data) | Debian 13 (trixie) official packages and mirrors | PHP itself under PHP-3.01; bundled Debian extension libraries under their respective licenses (full texts in the tool directory's `LICENSES/` and `SOURCES.txt`); tzdata time-zone data under a public-domain-like license |
| External command-line tool (official Debian 13 packages downloaded on the device from official sources / mirrors; not distributed with the package): ImageMagick 7.1.1-43, Ghostscript 10.05.1, HEIC / AVIF plugins, Chinese fonts and dependencies (111 .deb files) | Debian 13 (trixie) official packages and mirrors | ImageMagick License / AGPL-3.0 and dependency licenses (full texts in `LICENSES/` and `SOURCES.txt`) |
| External command-line tool (downloaded by the user from Microsoft; not distributed with the package): .NET 10 SDK 10.0.405 plus Debian 13 OpenSSL / ICU extra packages | Microsoft official releases + Debian 13 (trixie) official packages | MIT (.NET) / Apache-2.0 (OpenSSL) / Unicode License v3 (ICU) (full texts in the tool directory's `LICENSES/`) |
| External command-line tool (downloaded by the user from upstream under "Settings → CLI"; not distributed with the package): SQLLine 1.12.0 (with JLine 3.21.0, jansi 2.4.0, JNA 5.9.0) and three pure-Java JDBC drivers: the SQLite JDBC driver sqlite-jdbc 3.55.0.0 (with the Linux aarch64 native library for SQLite 3.55.0 and the BSD-2-Clause zentus parts), the MySQL driver mysql-connector-j 8.4.0, and the PostgreSQL driver postgresql 42.7.15 | Maven Central and mirrors in China (Alibaba Cloud, Huawei Cloud, Tencent Cloud; verified against the byte counts and sha256 pinned in the manifest at install time); beyond the three drivers, full license texts and sources are itemised in `engine/cli/sqlline-support/SOURCES.txt` (texts missing from jars come from each project's GitHub repo with pinned sha256) | SQLLine / JLine: BSD-3-Clause; jansi: Apache-2.0; JNA: LGPL-2.1-or-later OR Apache-2.0 (used as Apache-2.0); sqlite-jdbc: Apache-2.0 (with BSD-2-Clause zentus parts); mysql-connector-j: GPL-2.0 with Universal FOSS Exception 1.0; postgresql: BSD-2-Clause (including the four OnGres BSD-2-Clause texts); full texts in the tool directory's `LICENSES/`; downloaded separately and run as a separate subprocess |
| External command-line tool (official Debian 13 packages downloaded on the device from official sources / mirrors; not distributed with the package): OpenSSH client 10.0p2 (self-reported by the binary; `openssh-client 1:10.0p1-7+deb13u4`) and its dependency closure (18 .deb files: libssl3t64, krb5 / libgssapi, libselinux1, libpcre2-8-0, libedit2, libfido2-1, libudev1, etc.) | Debian 13 (trixie) official packages and mirrors (verified against the byte counts and sha256 pinned in the manifest at install time, picking only the listed files; the 18-package list with per-package sources and checksums is in `engine/cli/ssh-packages.mjs` and the installed tool's `SOURCES.txt`) | OpenSSH license (BSD-style); dependency licenses (OpenSSL Apache-2.0, krb5 MIT, libselinux1 public domain, libpcre2-8-0 BSD, libedit2 BSD-3-Clause, libfido2-1 BSD-2-Clause, libudev1 LGPL-2.1+, etc.), full texts in the tool directory's `LICENSES/` and `SOURCES.txt`; downloaded separately and run as a separate subprocess |
| External command-line tool (downloaded by the user from upstream under "Settings → CLI"; not distributed with the package): the OCR (external) payload (14 Python wheels + 4 model files (PP-OCRv6 small det / rec / dictionary + PP-OCRv4 mobile direction classifier), bundled locally in the payload with no runtime network access) | PyPI / mirrors in China and the RapidAI / PaddleOCR PP-OCRv6 small det/rec/dictionary and PP-OCRv4 mobile direction-classification models (byte counts and sha256 for every wheel and model are in the tool directory's `SOURCES.txt` / `payload.json`): rapidocrlite 5.0.0a18 (with the native `librapidocrlite.so`), onnxruntime 1.32.0, plus numpy, Pillow, PyYAML, requests, urllib3, charset-normalizer, idna, certifi, tqdm, flatbuffers, packaging, protobuf and other dependencies | Apache-2.0 (RapidOCRLite code, PP-OCRv6 small det/rec + PP-OCRv4 mobile direction classifier, PaddleOCR); MIT (onnxruntime); each dependency under its own license (full texts in the tool directory's `LICENSES/`); the lite models (OpenRAIL-M) inside the upstream wheel are excluded at unpack time and never loaded |
| External command-line tool (official Debian 11 packages downloaded on the device from the Debian 11 official archive and mirrors; not distributed with the package): LaTeX (external) — XeLaTeX / xdvipdfmx / kpsewhich (`texlive-binaries 2020.20200327.54578-7+deb11u1`), 8 package / font payload .debs (texlive-base, texlive-latex-base, texlive-latex-recommended, texlive-xetex, texlive-lang-cjk, texlive-lang-chinese, fonts-lmodern, texlive-fonts-recommended) and 14 runtime library packages (23 .deb files in total) | Debian 11 (bullseye) official archive and mirrors (verified against the byte counts and sha256 pinned in the manifest at install time; versions, sources and checksums are in `engine/cli/latex-packages.mjs` and the tool directory's `SOURCES.txt`) | TeX Live 2020 collection licenses (LPPL / GPL / OFL etc.; each package's Debian copyright text is in the tool directory's `LICENSES/`); downloaded separately and run as a separate subprocess |
| Controlled GDB 18.1 (native build; the build artifact manifest, patches and license texts are governed by `android/app/src/main/assets/gdb/SOURCES.txt` and `LICENSES/`; no size is listed here) | GNU GDB 18.1 official source (sha256 and patches in `SOURCES.txt`); GMP 6.3.0 and MPFR 4.2.1 (statically linked); Termux `libthread-db` 22-2 bionic `libthread_db.so.1` | GDB GPL-3.0-or-later; GMP LGPL-3.0-or-later / GPL-2.0-or-later; MPFR LGPL-3.0-or-later; NDK / libthread_db licenses in `LICENSES/`; the `SOURCES.txt` / `LICENSES/` inside the tool take precedence |
| Shared time-zone database (**distributed with the engine package** `engine/zoneinfo/`): 599 time-zone files from Debian 13's `tzdata` + `tzdata-legacy` | Debian 13 (trixie) official packages | Time-zone data is public domain; copyright texts and sources in `engine/zoneinfo/SOURCES.txt` |
| Public CA root certificate bundle (for HTTPS verification by external tools: `engine/cli-certs/cacert.pem`) | [curl's official caextract](https://curl.se/ca/cacert.pem) (taken from the Mozilla root store) | MPL-2.0 |
| Handwritten font | [站酷庆科黄油体 (ZCOOL QingKe HuangYou)](https://github.com/googlefonts/zcool-qingke-huangyou) | SIL Open Font License 1.1 |

The corresponding source for GPL components is available from [Termux packages](https://github.com/termux/termux-packages). The corresponding source for the LGPL / GPL libraries bundled with external curl is Debian's source packages, found in the Debian archive (`https://archive.debian.org/`) by package name and version.
