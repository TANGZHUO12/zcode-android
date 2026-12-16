# 涂鸦zcode

[English](README_EN.md)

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
- 命令行工具：在「设置 → CLI」里按需安装**官方 Linux 版**的程序，装完在命令里直接写名字就能用。七个：`libtv`（LibTV 画布与生成）、`Python（外置）`（CPython 3.13 + pip，按项目装包）、`ffmpeg`（9.1，补齐内置媒体做不到的无损快剪 / MP3 / GIF / MKV / 软字幕轨 / 4K / 不变调变速）、`curl`（7.74.0，上传、断点续传、cookie、看响应头；没装或关掉时命令里的 `curl` 回落到系统自带的）、`Rust（外置）`（1.100.1，`rustc` / `cargo` / 标准库，约 500 MB，建议 12 GB 内存及以上的手机；编出来的程序可以在当前工作区里直接跑）、`JDK（外置）`（完整版 OpenJDK 21.0.13.1 LTS，Temurin / Adoptium；下载约 196 MB、装好约 346 MB，建议 12 GB 内存及以上的手机；入口 `jdk` 就是 java，另有 `jdk-javac` / `jdk-jar` / `jdk-javap` / `jdk-javadoc` / `jdk-jmod` / `jdk-jlink` / `jdk-keytool` / `jdk-jshell`；**和项目级 JDK 17 并存、不接管 `java` / `javac`**，项目级那套照旧管 Gradle 和 `zc build`；编出来的程序、jlink 做的镜像可以在当前工作区里跑）、`Dart（外置）`（3.13.7，官方 Dart SDK；下载约 226 MB、装好约 644 MB，建议 12 GB 内存及以上的手机；入口只有 `dart`，子命令 `dart run / compile / pub / analyze / test`；编出来的可执行文件可以在当前工作区里直接跑）。每个工具有独立开关；Python 和 ffmpeg 与内置工具重叠、JDK 与项目级 JDK 17 重叠，这三个都配「省着用 / 大活优先」两档；Dart 和内置工具不重叠，所以只有开关、没有两档。程序在 App 私有目录、登录凭据只有它自己的进程读得到；装、删、开关都在设置里由你自己管，模型只能列和跑。
- 终端：设置里开关，默认关；每行命令先过护栏。
- Python：内置 CPython 3.13（Chaquopy），带 numpy、pandas（数据分析）、openpyxl、python-dateutil、requests、PyYAML、black、isort、Pillow；asyncio 完整可用。
- Python 扩展（项目级，按需装、可清理）：`py-data` 画图（matplotlib，PNG / SVG / PDF）；`py-pdf` 处理 PDF；`py-office` 读写 Office（lxml / python-docx / python-pptx / XlsxWriter）；`py-db` 连数据库（纯 Python 驱动）。
- Go：自带整套工具链（`go`、`gofmt`、交叉编译、`go vet`）。手机上不能直接运行编出来的程序，所以 `go-run` / `go-test` 把程序编成 wasm、交给 Node 的 WASI 跑。
- C / C++：自带 TinyCC（`cc` / `tcc`）和 GNU GCC 16.2（`gcc` / `g++`），编出来的共享库用 `zc-run` 跑。
- Java / Kotlin / Gradle：JDK、kotlinc、Gradle 是项目级依赖，第一次用时自动下载。
- 前端：内置 pnpm，能装纯 JS 的 npm 包；`vite build`、`vitest`、`tsc` 都能跑。
- Git：真的 git 命令（2.56.1，随安装包带），clone / commit / push / pull / 分支 / 合并 / 变基 / 暂存 / 子模块 / 标签都能用，http 和 https 都行（没有 ssh）。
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
- 项目列表页三个标签：对话 / 预览 / 文件（不同屏，切换不影响引擎）。
- 17 个设置分区；深色浅色两套皮肤。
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
| 公共 CA 根证书包（给外置工具做 HTTPS 校验：`engine/cli-certs/cacert.pem`） | [curl 官方 caextract](https://curl.se/ca/cacert.pem)（取自 Mozilla 根证书） | MPL-2.0 |
| 手写体 | [站酷庆科黄油体](https://github.com/googlefonts/zcool-qingke-huangyou) | SIL Open Font License 1.1 |

GPL 组件的对应源码可从 [Termux packages](https://github.com/termux/termux-packages) 取得。外置 curl 带的 LGPL / GPL 库的对应源码是 Debian 的源码包，在 Debian 归档（`https://archive.debian.org/`）里按包名和版本查。
