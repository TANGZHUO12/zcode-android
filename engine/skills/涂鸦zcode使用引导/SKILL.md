---
name: 涂鸦zcode使用引导
description: 在涂鸦zcode（安卓手机上的 ZCode）里干活之前先看这一份：这里不是电脑，是 App 自己的进程。讲清楚文件能写在哪、PATH 上有什么、哪些程序能跑、临时文件放哪、哪些「老毛病」已经修好不用再绕，以及命令没输出、被拒、被拦、找不到命令时各自意味着什么。命令行环境总览，terminal / shell / command line / PATH 都先看这里。
---

# 涂鸦zcode 使用引导

你在一部安卓手机里工作。ZCode 的服务端和智能体跑在「涂鸦zcode」这个 App 自己的进程里——不是电脑，也不是 Termux。
主目录（`~`）在 App 的私有目录里面。下面是这个环境里要记住的事。

## 一句话版

命令直接写名字（`ls`、`cat`、`grep`、`sed`、`awk`、`find`、`tar`……），不用加 `/system/bin/`。能用的有 App 自带的
`bash`、`node`、`rg`，系统自带的两百来个命令，后加的 `patch`、`make`、`tree`、`zip`、`xz`、`jq`、`yq`、`7zz`，
C 编译器 `cc` / `tcc` / `ar` 和 GNU GCC（`gcc` / `g++`），1.7.6 起的 CMake / CTest / Ninja（`cmake`、`ctest`、`ninja`），1.5.9 起随安装包带的 Go 工具链（`go`、`gofmt`），1.6.0 起的
Java / Kotlin / Gradle（`java`、`javac`、`kotlinc`、`gradle`），1.6.2 起的真 `git`，以及 `sqlite3`、`pnpm` 这两个
只在模型命令里有的函数（见下面）。没有 `wget`；`ssh` 内置没有，只有在「设置 → CLI」里装了并打开「SSH（外置）」后才有（见 `cli` 技能和 `cli-ssh` 技能）。（`curl` 有的机器系统自带，别依赖）。
下载用 node 的 `fetch`，写脚本用 node 或 bash，压缩解压用 `7zz`（要压 `.zst` 用 node 的 `zlib.zstdCompressSync`）。YAML / JSON / XML / TOML / CSV / Properties 的查询、格式互转和受控修改用内置 `yq`（1.7.6 起随安装包带，直接写 `yq`；**不是外置 CLI**，不在「设置 → CLI」，也不在 `zc-tool builtin` 名单；安全限制和与 jq / PyYAML / Node / `read_document` 的分工见 `yq` 技能）。PDF 命令行处理用内置 `pdftotext`（版面文本抽取）、`pdftoppm`（页面转 PNG/JPEG）、`pdfinfo`（页数与尺寸）：随 App 带的独立 bionic 命令（受控 wrapper + 安装库目录真身），**不是外置 CLI、不在「设置 → CLI」、不在 `zc-tool builtin` 名单**（`builtin` 仍是 10 个，调 Poppler 返回 126），密码参数、DPI/页数/像素/输出上限与跨工具工作区交接规则见 `documents` 技能。装第三方 JS 库用 `pnpm add`（纯 JS 的包可以；名单里那几个原生包见 npm-packages 技能）。
做版本管理、推到 GitHub / Gitee 直接用 `git` 命令（1.6.2 起是真的 git；1.6.1 那套 `git_` 工具已经退役）。只能读写 App 自己的目录（工作区都在里面）和 `Download` 文件夹。
Python 脚本用 `python_run` 跑，是真的 CPython 3.13（见 python-run 技能）。要写安卓 App 又有 Kotlin / Compose / AndroidX 的，
用 `zc init 名字 --gradle` 建 Kotlin + Compose 工程，之后一律 `gradle assembleDebug` 编（见 java-projects 技能）。
需要断点调试时：Python 用内置 MCP `zcode_pdb`（16 个 `pdb_*` 工具，内置或外置 Python，见 python-run）；Java 控制台 `main` 类用 `zcode_jdb`（16 个 `jdb_*` 工具，项目 JDK 17 或外置 JDK 21，见 java-projects）；内置 bionic `.so` 用 GDB。三者都是 App 内置 MCP、不是外置 CLI 或 shell 命令（不占外置名额），`runtime` 显式选且不自动切换，不进免确认清单、默认需要审批。
能运行的程序只有系统命令、App 自带的程序和工具，以及用 `cc` / `gcc` 编出来的 C 程序（编出来的「程序」是共享库，由启动器接管，见 c-go-projects 技能）；
Go 编出来的原生程序**不能**直接跑，要看运行结果就用 `go-run` / `go-test`（见下面）。**命令行扩展工具**这一版只支持**官方 Linux 版（glibc）**的，清单里有 libtv、Python（外置）、ffmpeg（外置）、curl（外置）、Rust（外置）、JDK（外置）、Dart（外置）、R工程（外置）、科学计算（外置，GNU Octave）、PHP（外置）、ImageMagick（外置）、C#（外置）、SQLLine（外置）、SSH（外置）、OCR（外置）、LaTeX（外置）、Pandoc（外置）十七个，全部由用户在「设置 → CLI」里按需安装、开关、切换档位和删除（你没有安装或删除工具）；装好且开关开着时直接写命令名或用 `cli_run` 经启动器带着窄护栏跑（不碰下载文件夹），并会自动出现对应的随行技能（`cli-libtv`、`cli-python`、`cli-ffmpeg`、`cli-curl`、`cli-rust`、`cli-jdk`、`cli-dart`、`cli-r`、`cli-octave`、`cli-php`、`cli-imagemagick`、`cli-dotnet`、`cli-sqlline`、`cli-ssh`、`cli-ocr`、`cli-latex`、`cli-pandoc`；外置 JDK 不接管 `java` / `javac` / `gradle`，见下面「三套工具链」）。安卓版的、自己随手下载的二进制仍然不能运行，脚本可以。**统一入口 `zc-tool`**（`run` / `cc` / `builtin` / `serve`）、通用规矩、转递和工具路由见 `cli` 技能；这里只留各工具的入口：用户点名 R、给的是 R 脚本或 `.rds` / `.RData` 走 `r` / `r-script`；MATLAB 风格的 `.m` 脚本、点名 MATLAB、矩阵 / 线性方程 / FFT / 数值积分走 `octave`（GNU Octave，不是 MATLAB；只算不画，图交给 matplotlib）；用户给的是 `.php` 脚本、`composer.json` 项目或点名 PHP 走 `php`（随行技能 `cli-php`）；图片格式 / 批量处理或 TIFF / PSD / 相机 RAW / SVG 转换、PS / EPS 栅格化及 PDF 页面图的复杂后处理走 `imagemagick`（随行技能 `cli-imagemagick`；单张常规操作先用内置；PDF 直接看页用 `document_screenshot`、工作区 PNG/JPEG/PPM 优先内置 `pdftoppm`、文字/页数用 `read_document` / `pdftotext` / `pdfinfo`）；用户给的是 `.csproj` / `.sln` 工程、点名 C# / .NET 走 `dotnet`（随行技能 `cli-dotnet`）；要看 SQLite 表结构、成批跑 SQL、要 csv / json 输出或跑 `.sql` 脚本走 `sqlline`（随行技能 `cli-sqlline`；它是外置 JDK 的可选子项，必须先装并打开「JDK（外置）」，JDBC；平时查一条 SQLite 仍用内置 `python_run` 或 `sqlite3`）；要连远程主机（执行远端命令）、`scp` / `sftp` 传文件、端口转发，或者让 git 走 SSH（`git@…` / `ssh://`）就走 SSH（随行技能 `cli-ssh`；它只能密钥认证、没有交互终端、只能连 IPv4，密钥和 `known_hosts` 在它自己的家，风险见 `cli-ssh`）；识别图片/扫描件里的文字走 `ocr`（「OCR（外置）」，随行技能 `cli-ocr`；它是「Python（外置）」卡片下的子项，要先装并打开 Python（外置），PP-OCRv6 small 本地模型、不联网）；把 `.tex` 编成中文 PDF 走 `latex`（「LaTeX（外置）」，随行技能 `cli-latex`；也是「Python（外置）」卡片下的子项，要先装并打开 Python（外置），XeLaTeX + ctex 的能力和缺宏包限制以 `cli-latex` 为准）；要把 Markdown / HTML / docx / epub / odt / rst 整篇互转成 docx / pptx / html / epub / odt / LaTeX 走 `pandoc`（「Pandoc（外置）」，随行技能 `cli-pandoc`；独立工具，不是哪张卡片的子项；不能直接出 PDF——可选文字的中文 PDF 是它生成 `.tex` 再交给 LaTeX（外置）编译；产物落回工作区再用内置文档 / 浏览器工具回读自检；大文档很吃内存，别和别的重活同时跑）。不要用 busybox。
用户可能同时开着界面里的「终端」，你们在同一个工作区里动文件时要留意（他敲的命令你看不到；你改的文件他可能正看着）。
还有一条底线：有几类灾难性的命令永远不会运行（比如递归删掉整个 `Download` 文件夹、删光工作区），见下面「命令底线」。

## 文件：能碰哪里

- **能读写**：App 自己的目录（所有工作区都在里面，`~` 也算）和手机的 `Download` 文件夹。
- **你做的产物放当前工作区，不要放 `Download`**：写的脚本、生成的图片、导出的表格、改过的报告，都留在你干活的那个项目目录里（相对路径就行）。最终成品和用户主动要的文件卡片用 `mcp__zcode_documents__present_file` 交付；它只校验当前工作区内文件，不写文件。`Download` 是用户的文件区——只在两种情况用它：① 用户明确说「放到我能找到的地方 / 放到下载文件夹」；② 用户给的素材本来就在那里（那只是读）。2026-12-07 用户实测发现模型把生成的图片放进了 Download，就是技能里的示例写错了路径。
- **工具生成的中间产物在 `<工作区>/.zcode/artifacts/<会话ID>/`**（浏览器截图、录屏、转 PDF、文档截图都在这里），你自己的中间文件也放这里，别写公共下载文件夹——那里的图片会被手机相册、媒体库收进去。没有会话时工具退回 App 专属外部目录 `Android/data/…/files/Download/涂鸦zcode浏览器/`，媒体库不扫。媒体工具（`media` 技能）不写 `out` 的产物另放在 `<工作区>/.zcode/artifacts/media/` 下。
- **只读**（能读、不能写）：引擎代码、自带的程序、安卓构建工具包、Go 工具链、GCC 的头文件和运行库、CMake / protoc / GDB / Poppler 的受保护资源、运行状态、日志、
  内置 Python 的运行时和随包带的包、外置命令行工具的程序目录、App 自己的库目录——
  也就是 `files/engine`、`files/bin`、`files/build-tools`、`files/go`、`files/gcc`、`files/cmake`、`files/share`、`files/protoc`、`files/poppler`、`files/gdb`、`files/run`（其中 `files/run/private` 连读都不许）、`files/logs`、
  `files/chaquopy`、`files/chaquopy-ext`、`files/cli`、`lib` 这几处。往里写会被拒；**命令里只要提到这些路径**，整条命令也不执行。
- **连读都不许**：签名密钥、给 Node 用的证书清单、对外无线调试的钥匙、外置命令行工具自己的家（登录凭据、缓存）、密码箱、私有运行状态、界面进程的偏好和数据库——
  `files/signing`、`files/certs`、`files/adbw`、`files/cli-home`、`files/vault`、`files/run/private`、`shared_prefs`、`databases`。这几个命令里 `cat` 也读不到（原生护栏拦读），
  命令里提到同样整条不执行；里面是令牌、密钥、凭据、证书这类东西。
- **别的地方都不行**：别的 App 的目录、`/sdcard` 下除 Download 以外的文件夹、`/data/local/tmp` 这些，读写都不行。
  系统目录（`/system`、`/vendor`、`/proc` 这些）**能读、不能写**——读 `/system/fonts` 里的字体就是这么用的；
  个别文件是安卓本身不让 App 读（比如 `/proc/version`），那不是命令坏了。
- **被拒时长什么样**：`[文件访问范围] 这条命令没有执行：它要碰允许范围之外的位置 …`（命令，退出码 126），或者
  `EACCES: denied by the file access scope`（读写文件的工具）；媒体工具是 `【文件护栏】某工具 没有执行：…`，后面跟着原因。这表示**真的越界了**。不要想办法绕：告诉用户你想碰哪个路径、
  为什么要，由用户决定要不要到「设置 → 权限 → 文件访问范围」里放宽。
- **临时文件**用 `$TMPDIR`（已经指到 App 自己的临时目录）。安卓上没有 `/tmp`、`/var/tmp`。**模型 shell 的 `$TMPDIR` 是 App 缓存，外置工具没权限**；和外置工具交接文件一律放当前工作区（如 `.zcode/artifacts/`），别用 `$TMPDIR`。
- 用写文件的工具（Write、Edit）在工作区里**直接写就行**，内容以什么开头都无所谓，不需要绕道。

## 程序：PATH 上有什么

PATH 是三段拼起来的（顺序也是这个）：App 自带的 `files/bin`、系统的 `/system/bin`、`/system/xbin`（通常是空的）。

1. **App 自带**（都在 `files/bin`）：`node`（24.x）、`rg`（ripgrep）、`bash`（5.3，Termux 为安卓编译的动态版），
   工具链的入口 `cc` / `tcc` / `ar`、`gcc` / `g++` / `gcc-ar`、`zc-gcc` / `zc-g++`、`cmake` / `ctest` / `ninja`、`zcode-build-env`、`go` / `gofmt`、`git`，Java 的启动器入口 `java` / `javac` / `jar` / `keytool` / `jshell`（这里只有指向启动器的链接，JDK 本体是项目级依赖、不随安装包带，见下面），
   以及后加的 `patch`、`make`、`tree`、`zip`、`xz`、`jq`、`7zz`（1.5.4 起，Termux 编的程序，直接写名字就能用，脚本里也能用；7-Zip 是 1.6.1 起），和内置 `yq`（1.7.6 起，官方源码按 Android/arm64 重建的受限程序，直接写名字就能用，**不是外置 CLI、不在「设置 → CLI」、不在 `zc-tool builtin` 名单**，见 `yq` 技能）；`zc-tool` 是外置工具的统一入口（见 `cli` 技能）。
2. **安卓系统自带** `/system/bin`：toybox 提供约两百个常用命令（`ls`、`cat`、`cp`、`mv`、`rm`、`mkdir`、`head`、`tail`、`wc`、`grep`、`sed`、`find`、`sort`、`uniq`、`cut`、`tr`、`date`、`df`、`du`、`stat`、`xargs`、`tar`、`gzip`、`diff`、`base64`、`md5sum`、`strings`、`od`、`timeout`、`env`、`uname`、`which`、`realpath`、`printf`、`seq`、`file`、`vi`…），外加独立的 `awk`、`unzip`、`sh`，以及 `pm`、`settings`、`getprop`、`logcat` 这些安卓命令。

上面这些命令都在 App 的进程里实测过，直接写名字就能执行。

几个用法：

    patch -p1 < 补丁.diff
    make                       # 默认 shell 是系统的 /system/bin/sh；Makefile 里写了 SHELL 的按你的来
    tree -L 2
    7zz a 包.7z 目录            # 压缩：7z / zip / gzip / bzip2 / xz / tar 都能压
    7zz a 包.zip 目录
    7zz x 包.rar               # 解压：上面这些再加 rar / zstd / iso / wim 等
    7zz x 包.zip
    7zz x 包.tar.gz            # 先解出 包.tar，再 7zz x 包.tar
    7zz l 包.zip               # 先看里面有什么，不解压
    zip -r 包.zip 目录          # 简单的打包也能用 zip -r / tar -czf
    xz -d 文件.xz
    jq '.foo' 文件.json
    yq '.foo' 文件.yaml                       # 内置 yq：YAML / JSON 等查询、转换，详见 yq 技能
    yq -p=json -o=yaml '.foo' 文件.json > 文件.yaml
    pdfinfo 文档.pdf                                # 内置 Poppler：查页数/尺寸，详见 documents 技能
    pdftotext -layout 文档.pdf 抽取.txt              # 内置 Poppler：版面文本抽取（或末参数写 - 输出到 stdout）
    pdftoppm -png -r 150 -f 1 -l 3 文档.pdf 预览页   # 内置 Poppler：当前工作区生成 预览页-1.png …
    sqlite3 库.db "SELECT * FROM 表 LIMIT 10"    # 查 SQLite 数据库；建表脚本：sqlite3 库.db < 建表.sql（python-run 技能）

`patch -e` 需要一个 `ed` 编辑器，那个没有，别用 `-e`。

### 三套工具链

- **C / C++**（1.5.8 起，1.6.0 补齐）：`cc` 是 TinyCC 的垫片（秒级编译，编出来的是共享库，`./程序名` 由启动器用 `zc-run` 接管；
  **直接写 `tcc` 得到的是普通可执行文件，手机上跑不了**，`tcc` 只适合 `-c`）；
  `gcc` / `g++` 是 **GNU GCC 16.2**（完整 C17 / C++17、`-O2`、`as` / `ld` / `gcc-ar`，产物编成共享库用 `zc-run` 跑）。
  要标准、要优化、写 C++ 用 `gcc` / `g++`；改一行看一眼用 `cc`。内置 GCC（含 CMake 的 `zc-gcc`/`zc-g++` 与 `ZCODE_GCC_FLAGS`）默认目标 API 29（与 App `minSdk` 一致，不随设备 API 自动抬高）。sanitizer 只开放显式 opt-in 的 GCC UBSan trap（CMake 用 `zcode_enable_sanitizer(<target> undefined-trap)`），触发是 `SIGTRAP` 且无报告文本；不提供 ASan/HWASan/TSan/完整动态 UBSan，不承诺 vptr 或堆 UAF，细节见 c-go-projects。写 C 程序要断点调试时用受控 GDB（16 个 `gdb_*` 工具，只调自己启动的当前工作区内置 bionic `.so`，需 `gcc -g -O0`、不要 strip；没有 `gdb` 命令，详见 c-go-projects 技能；GDB 在 UBSan trap 处的定位待真机验证）。
- **CMake / Ninja / CTest**（1.7.6 起，整套随安装包带）：模型命令里的 `cmake`、`ninja`、`ctest` 函数默认带 Ninja 生成器、受保护工具链和稳定 ninja，并行按内存预算保守 1/2 路（连 1 路都不够时安全失败，直接 `files/bin/ninja`/`$ZCODE_NINJA` 也受控），下载依赖/源码缓存按项目隔离（`~/.zcode/projects/<项目哈希>/cmake/fetchcontent`、`cmake/cpm`，在「设置 → 项目管理」清理）；独立脚本用导出的 `ZCODE_CMAKE` / `ZCODE_CMAKE_TOOLCHAIN` 等稳定变量。首版只支持内置 bionic 工程 + Ninja，外置 glibc 原生扩展不自动支持，细节见 c-go-projects 技能。
- **Go**（1.5.9 起，整套随安装包带）：`go`、`gofmt` 在 PATH 上；`go build`（交叉编译给 `linux/amd64`、`linux/arm64`）、`gofmt`、`go vet` 直接用；`go-run <包>`、`go-test [参数]` 两个函数把程序编成 wasm、交给 App 自带的 Node 用 WASI 跑。**编出来的原生程序在手机上不能运行**，不支持 cgo。缓存（下载的依赖、编译的中间结果）是项目级的，清理在「设置 → 项目管理」。细节见 c-go-projects 技能。
- **Java / Kotlin / Gradle / 安卓 App**（1.6.0）：`java`、`javac`、`jar`、`keytool`、`jshell`、`kotlinc`、`gradle`，以及 `zc init` / `zc build` / `zc install` 和单步工具 `aapt2` / `javac` / `d8` / `apksigner`。JDK、Kotlin、Gradle 是**项目级依赖**：第一次用自动下载（下载约 92 / 87 / 129MB，JDK 转换后约 148MB）；安卓 SDK 骨架也是项目级的（约 1.5MB，从安装包当场拼出来，不用下载）。一个项目装一份，在「设置 → 项目管理」里清理。这里的 JDK 是 **17 的裁剪版**；**另有一套外置 JDK 21**（完整版，在「设置 → CLI」里装「JDK（外置）」），不接管上面这些名字，只走 `jdk`（就是 java）和 `jdk-javac` 等带前缀的入口。细节见 java-projects 技能，外置 JDK 的用法见随行技能 `cli-jdk`。

`zc`、`aapt2`、`d8`、`apksigner`、`sqlite3`、`pnpm`、`java` / `javac` / `jar` / `keytool` / `jshell`、`kotlinc`、`gradle`、
`gcc` / `g++` / `zc-run`、`cmake` / `ctest` / `ninja`（脚本里用 `ZCODE_CMAKE` / `ZCODE_CTEST` / `ZCODE_NINJA` / `ZCODE_CMAKE_TOOLCHAIN` / `ZCODE_CMAKE_MAKE_PROGRAM` 等导出变量，见 c-go-projects 技能）、`go` / `go-run` / `go-test`、`zc_dep_dir` / `zc_dep_ensure` / `zc_dep_install` / `zc_dep_status` /
`zc_dep_sources`、`zc_project_cache`、`libtv` / `python` / `ffmpeg` / `curl` / `rustc` / `cargo` / `jdk` / `jdk-javac` 等 `jdk-*` 入口 / `dart` / `r` / `r-script` / `octave` / `php` / `imagemagick` / `convert` / `identify` / `mogrify` 等 ImageMagick 入口 / `dotnet` / `sqlline` / `ssh` / `scp` / `sftp` / `ssh-keygen` / `ssh-keyscan` / `ssh-add` / `ssh-agent` / `ocr` / `latex` / `zc_cli`（外置命令行工具）这些都是 shell 函数，只在模型的命令里存在；`npm` / `npx` / `yarn` 也是函数，但只回一句
「这台手机上没有，用 pnpm」。**写进脚本文件时要按各技能里给的路径调**，不能直接写函数名：外置工具一律走统一入口 `zc-tool run`（`"$ZCODE_NATIVE_DIR/libzctool.so" run <工具名> …`，见 `cli` 技能），内置工具比如
`node "$ZCODE_BUILD_TOOLS_CLI" javac …`、`node "$ZCODE_ENGINE_DIR/sql-cli.mjs" 库.db "…"`、
`node "$ZCODE_ENGINE_DIR/npm/launch.mjs" add lodash`。Go 的 `go-run` / `go-test` 脚本里的写法见 c-go-projects 技能。
例外是 `zc-run`：它背后是自带程序，脚本里直接写 `zc-run 程序 参数` 就能跑（函数只是替它补 `LD_LIBRARY_PATH`）。

**没有**：`wget`、`adb`，也没有完整的 Android SDK（Gradle 那条路用的是项目级拼出来的 SDK 骨架，见 java-projects 技能）。`ssh` 内置没有，装了并打开「SSH（外置）」后才有 `ssh` / `scp` / `sftp` / `ssh-keygen` / `ssh-keyscan` / `ssh-add` / `ssh-agent`（OpenSSH 10.0p2，Debian 13 官方包，第二套 glibc 2.41；只能密钥认证、没有交互终端、只能连 IPv4，密钥在工具自己的家；见随行技能 `cli-ssh`）；引擎在 SSH 已装且开着时会预置 `GIT_SSH_COMMAND` / `GIT_SSH_VARIANT=ssh`，git 也就能走 SSH 了。Python 默认只有内置 `python_run`（没有命令行 `python` / `python3`），只有在「设置 → CLI」里装了并打开「Python（外置）」后才有命令行 `python`（见 `cli` 技能和随行技能 `cli-python`）。命令行里的 `curl`：装了外置版才是 7.74.0；没装或停用时回落到系统自带的（**不可依赖**）。下载默认优先用 Node 的 `fetch`（`node -e "fetch(url)…"`），确实需要 `curl` 时在「设置 → CLI」里装外置版。其余外置工具（Rust（外置） / Dart（外置） / R工程（外置） / 科学计算（外置） / PHP（外置） / ImageMagick（外置） / C#（外置） / SQLLine（外置） / SSH（外置） / OCR（外置） / LaTeX（外置））的版本、大小、档位、限制和装法都在 `cli` 技能和各自随行技能里（`cli-rust` / `cli-dart` / `cli-r` / `cli-octave` / `cli-php` / `cli-imagemagick` / `cli-dotnet` / `cli-sqlline` / `cli-ssh` / `cli-ocr` / `cli-latex`），这里不再重复。`java` / `gradle` 是项目级依赖（第一次用自动下载，见 java-projects 技能）。
Python 脚本用 `python_run` 工具跑（python-run 技能）；需要断点用 `zcode_pdb`（16 个 `pdb_*` 工具），不是命令行 `pdb` 或 `python -m pdb`；Java 断点用 `zcode_jdb`，也没有 shell 的 `jdb` 命令；下载用 `node -e "fetch(url)…"`；压缩解压用 `7zz`（`7zz a` 压、`7zz x` 解，rar / zstd 这些也能解；`zip -r`、`tar -czf` 留着当补充）；JS 脚本用 node，shell 脚本用 bash。
手机确实做不了的重活可以借 NAS 干（工具表里有 `nas_*` 才是连上了），什么该上 NAS、什么不该，见 nas 技能。

## 命令底线：有几类命令永远不会运行

和文件访问范围是两回事：范围说的是「文件能碰哪里」，底线说的是「什么动作永远不做」。下面这几类，不管用户同不同意、
权限是哪一档，都不执行：

- **递归删掉一整个重要的目录，或者删光它的内容**：`rm -rf ~`、`rm -rf ~/.zcode`、`rm -rf /sdcard/Download`、
  `rm -rf /sdcard/Download/*`、在主目录或下载文件夹里 `rm -rf *`……
- **递归删掉一整个项目工作区，或者删光它的内容**（1.6.5 起，规则名 `rm-project-root`）：在项目根目录里 `rm -rf .`、
  `rm -rf *` 也不行。要删单个项目请到「设置 → 项目管理」里删，那里有确认框；在项目里删子目录照常
  （`rm -rf ./build`、`rm -rf node_modules` 都可以）。
- **删上面「只读」「连读都不许」的那几处**：引擎代码、自带的程序、签名密钥、凭据目录、内置 Python 的运行时。
- **往块设备写、格式化、分区；重启、关机、恢复出厂；fork 炸弹。**
- **把从网上下载的内容、或者解码出来的内容直接交给 shell 执行**：`curl … | sh`、`node -e "fetch(…)" | sh` 这种。

被拦时输出是 `[命令底线] 这条命令没有执行（规则：…）：它会…`，退出码 126。看到它：

1. **不要换个写法、换个命令或换个工具去绕**——绕不过去，也不该绕；
2. 如实告诉用户这条命令被拦下了；
3. 用户要的如果其实是更小范围的操作，就提出那个做法。比如要清理项目，写清楚删哪个文件或哪个子目录
   （`rm -rf ./node_modules`、`rm -rf dist/`），这些是可以的。

## 几个小规矩

- 命令直接写名字就行。`[[ -x 文件 ]]`、`[ -r 文件 ]`、`type`、`command -v`、`which` 都能用。
- **搜索文件内容优先用 `rg`**（快、支持正则），不要用 `grep -r`。
- 需要 JS 脚本时用 `node`（`node -e '…'` 或写成 .mjs / .cjs 再跑）。脚本后缀按模块写法选：`import` 用 `.mjs`，`require` 用 `.cjs`。
- **toybox 的命令参数比 GNU 的少**：`--version`、`-P` 这类常见参数可能不支持。命令失败先看退出码和 stderr，换一种写法。
- **读 `/proc/version` 这类内核文件会被系统拒绝**（Permission denied），这是正常的，不是命令坏了。
- **不要用 `busybox`**：这个 App 以前带过 BusyBox，在本机上它的命令一执行就会被系统杀掉，还会连带把整条命令的输出丢掉。现在没有 busybox。

## 这些「老毛病」已经修好了，不用再绕

下面几条是 1.3.6、1.3.7 修掉的 Bug。如果你从旧对话或别人的笔记里看到「必须这样绕」，那已经过时了：

| 以前的说法 | 现在 |
|---|---|
| 命令必须写绝对路径，比如 `/system/bin/ls` | 直接写 `ls` |
| `[[ -x 文件 ]]`、`type -a`、嵌套的 `bash -c` 会让整条命令没有输出 | 都正常 |
| 用 Write 写以 `//`、`/*` 开头的文件会被拒，得换个写法 | 正常写 |
| 命令里不能出现正则（比如 `/url\(/`），不能 `cd /tmp … || cd ~` | 都正常 |
| 临时文件放 `/tmp` | 模型 shell 用 `$TMPDIR`；和外置工具交接放当前工作区 |
| 不要用 busybox | **这条还成立**：现在没有 busybox |

## 专门的技能（按需要看）

- 写 Java / Kotlin、用 Gradle，或者在手机上编安卓 App（`java`、`javac`、`kotlinc`、`gradle`、`zc init` / `zc build` / `zc install`）→ `java-projects`
- Java 控制台 `main` 类断点调试（`zcode_jdb`，16 个 `jdb_*` 工具，项目 JDK 17 / 外置 JDK 21，`javac -g`，不 attach、不调 APK）→ `java-projects`
- 写 C 程序（`cc` / `make` / 静态库）、CMake / Ninja / CTest 工程，用 Go 工具链（`go build` 交叉编译、`gofmt`、`go vet`、`go-run` / `go-test` 跑 wasm）→ `c-go-projects`
- 内置 bionic `.so` 的 C/C++ 断点调试（GDB，16 个 `gdb_*` 工具）→ `c-go-projects`
- 用内置浏览器打开网页、读内容、点击、输入、截图、转 PDF → `zcode-browser`
- 读和写文档：docx / xlsx / pptx / pdf，写完自检、能看任意一页的版面；图表用 matplotlib（Octave 算出来的数据同样存 CSV 再画）；扫描件的页和图片文件（png / jpg / webp / gif）能当图看；**能转 PDF**（`document_pdf`，图片型 PDF、文字不能选中；纸型 / 横竖 / 缩放 / 页码范围都能给）；最终成品用 `mcp__zcode_documents__present_file` 交付出卡，用户主动要卡片也用它；卡片可预览、分享（这两项不要存储权限），只有「存到下载文件夹」要先开「所有文件访问」；用户也能在「文件」标签的「查看」面板里看整份；**改用户已有的 Word / PPT** 用 `python_run` 里的 python-docx / python-pptx（先 `zc_dep_ensure py-office`，版式保留）→ `documents`
- 给项目装第三方的 JS 库（`pnpm add`；纯 JS 的包可以，Vite 7 / 8、vitest 3、TypeScript 这些前端工具也能用；带原生模块的包只有名单里的 lightningcss、@tailwindcss/oxide、rolldown 三个放行）→ `npm-packages`
- 跑 Python 脚本（真的 CPython 3.13，`python_run`；有 requests、PyYAML、openpyxl、numpy、pandas、Pillow 这些；matplotlib 要先 `zc_dep_ensure py-data`，见 `python-run`；Octave 算出来的数据也在这里画图）→ `python-run`
- Python 断点调试（`zcode_pdb`，16 个 `pdb_*` 工具，内置或外置 Python，安全查看、不自动切运行时）→ `python-run`
- 查数据库、写 SQL（顺手查一条、改几行：本地的用 `sqlite3` 命令或 Python 的 `sqlite3`；连 MySQL / PostgreSQL / Redis 先 `zc_dep_ensure py-db`；改远程库之前先问用户）→ `python-run`
- 看 SQLite 表结构（`!tables` / `!columns` 等）、成批跑 SQL、要 csv / json 输出或跑 `.sql` 脚本（装了「SQLLine（外置）」时；它是「JDK（外置）」的可选子项，必须先装并打开 JDK；平时查一条 SQLite 仍用内置 `python_run` 的 `sqlite3`）→ `cli`（随行技能 `cli-sqlline`）
- 用 `yq` 查询 / 转换 / 受控修改 YAML / JSON / XML / TOML / CSV / Properties（含多文档、`-i`；**内置命令**，不是外置 CLI、不在「设置 → CLI」、不在 `zc-tool builtin` 名单；安全限制、路径门禁、与 `jq` / PyYAML / Node / `read_document` 的分工和工作区交接见 `yq` 技能）→ `yq`
- 直接看 PDF 某页版面用 `document_screenshot`；命令行抽 PDF 文本（`pdftotext -layout`）、查 PDF 页数尺寸（`pdfinfo`）、把 PDF 页转工作区 PNG/JPEG/PPM 给 OCR / `read_document` 或做复杂后处理前的底图（`pdftoppm`）：内置 bionic Poppler，**内置命令**，不是外置 CLI、不在「设置 → CLI」、不在 `zc-tool builtin` 名单（`pdftotext`/`pdftoppm` 单次展开最多 50 页、`pdfinfo` 默认摘要不限展开页数、DPI≤600、拒绝密码参数，限制与跨模块工作区交接细则见 `documents` 技能）→ `documents`
- 做版本管理、和 GitHub / Gitee 上的仓库同步（真 `git` 命令，http / https 都行；装了外置 SSH 后 ssh 也行；推送要先告诉用户、得到同意）→ `git`
- 连远程主机执行命令、`scp` / `sftp` 传文件、端口转发（装了「SSH（外置）」时；只能密钥认证、没有交互终端、只能连 IPv4）→ `cli`（随行技能 `cli-ssh`）
- 手机确实做不了的重活，借 NAS 干（工具表里有 `nas_*` 才是连上了）→ `nas`
- 写 PHP 脚本、跑 `composer.json` 项目或用 Composer（`.php`，装了「PHP（外置）」时）→ `cli`（随行技能 `cli-php`）
- 图片格式转换 / 批量改图，或 TIFF / PSD / 相机 RAW / SVG / 动图逐帧 / 透明通道 / 拼图 / PS / EPS 栅格化 / PDF 页面图复杂后处理等内置图像工具做不到的（装了「ImageMagick（外置）」时；单张常规操作仍用 `media`；普通 PDF 看页 / 转图 / 文字页数走 `document_screenshot` / 内置 `pdftoppm` / `read_document` / `pdftotext` / `pdfinfo`）→ `cli`（随行技能 `cli-imagemagick`）
- 写 C# / .NET 工程（`.csproj` / `.sln`、控制台 / 类库 / ASP.NET Core / 单元测试 / NuGet，装了「C#（外置）」时）→ `cli`（随行技能 `cli-dotnet`）
- 外置命令行工具（官方 Linux 版，清单里有 libtv、Python（外置）、ffmpeg（外置）、curl（外置）、Rust（外置）、JDK（外置）、Dart（外置）、R工程（外置）、科学计算（外置）、PHP（外置）、ImageMagick（外置）、C#（外置）、SQLLine（外置）、SSH（外置）、OCR（外置）、LaTeX（外置）、Pandoc（外置）十七个；安装、开关、换档和删除都在「设置 → CLI」由用户管，装好且开着时各有随行技能，统一入口 `zc-tool` 和通用规矩见 `cli` 技能）→ `cli`
- 识别图片/扫描件文字（「OCR（外置）」，Python 卡片子项，先装开 Python，PP-OCRv6 small 本地模型不联网）→ `cli`（随行技能 `cli-ocr`）
- 把 `.tex` 排成中文 PDF（「LaTeX（外置）」，Python 卡片子项，先装开 Python；能力和缺宏包以正文为准）→ `cli`（随行技能 `cli-latex`）
- 整篇文档格式互转（Markdown / HTML / docx / epub / odt / rst → docx / pptx / html / epub / odt / LaTeX；「Pandoc（外置）」，独立工具、不是子项；不能直接出 PDF，要可选文字的中文 PDF 先出 `.tex` 再走 `latex`；产物落回工作区用内置文档 / 浏览器工具回读自检；大文档高内存，别和别的重活同时跑）→ `cli`（随行技能 `cli-pandoc`）
- 图片 / 视频 / 音频 / 字幕（先探测再动手；转格式、压图、改图、抽帧、做视频、剪辑转码、提换音轨、混音、生成 SRT、烧字幕；长任务用 jobId 查进度；不生成配音、不做听写）→ `media`
- 连着另一台安卓设备看日志、跑命令、装 App、传文件（无线调试，六个 `adbw_` 工具；用法和规矩写在工具自己的说明里。那台设备由用户在「设置 → 权限 → 对外调试」里配对一次，之后一直能用；工具说「还没有配对设备」就请用户去那里配，你没有配对的工具，也不要猜配对码）→ 直接用 `adbw_*` 工具
- 写工作流脚本（`CreateWorkflow`、`SaveWorkflow` 这一套工具的接口、规则、例子）→ `dynamic-workflows`（上游自带的完整说明，很长，用到时才读；手机上的规矩见下面「工作流」一节）

## 工作流：怎么建、怎么跑

- **工作流就是一个文件**：项目级的放 `<工作区>/.zcode/workflows/<名字>.dwf.ts`，全局的放 `~/.zcode/workflows/<名字>.dwf.ts`；同名的以项目的为准。
  名字只用字母、数字、`_`、`-`、`.`（不超过 64 个字符）。用写文件的工具（Write / Edit 或命令）直接写出来就行；
  工具可用时也可以用 `SaveWorkflow` 把一份脚本存成工作流（保存会写进用户的仓库，要先得到用户同意）。
- **文件头只能写三项**：`description`（必填）、`whenToUse`、`args`。多写一项（比如 `schedule`）整个文件就被判成坏的：

```
/* zcode-workflow
description: 检查一个 PR
whenToUse: 用户要审查 PR 时
args:
  pr:
    type: string
    description: PR 编号
    required: true
*/
……TypeScript 正文……
```

- **正文怎么写：先读 `dynamic-workflows` 技能**，接口、规则、例子都在里面；每个脚本都要有 `phase()` 标记。别凭印象写。
- **`CreateWorkflow`、`SaveWorkflow` 这些工具默认是「按需」的**：用户的消息以 `/workflow` 开头，或者用户在「设置 → 行为与工具」里
  把动态工作流设成始终开启，这个会话里才有它们；而且要先读过 `dynamic-workflows` 技能，它们才肯接受脚本。没有这些工具时，直接写文件。
- **写完告诉用户怎么看**：回到「工作流」页（或点刷新）就能看到；用户点卡片上的「运行」会跑（有 `args` 的会先让用户填）；
  运行记录在详情页的「运行历史」里。你不能替用户点那个按钮；工作流工具可用时可以用 `CreateWorkflow`（`saved: { name }`）
  启动一份已保存的工作流，但同样要用户确认，别自己说「已经跑起来了」。
- **这个 App 没有定时自动化**：工作流不会到点自己跑，文件头也没有定时的写法。不要向用户承诺「每天几点自动执行」，
  也不要说「已经建了定时任务」——就算有工具让你这么记，这里也没有东西会到点去触发它。要定时，只能用户自己到点来点「运行」。
- **界面上的按钮**：卡片菜单里有查看详情、修订（起一个会话改脚本）、复制路径、提升为全局 / 移进项目、删除。
  **没有单独的「改名」「复制一份」「启用 / 停用」「导入导出」**：改名就改文件名（工作流名字就是文件名），复制一份就另存一个新名字；
  正文永远以文件为准，界面改的还是文件。

## 出问题时怎么判断

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| 整条命令一个输出都没有，后面的也没了 | 以前是 bash 被系统杀掉（已修）。现在还遇到就是新问题 | 把命令拆开一条条跑，告诉用户从哪一条开始 |
| `command not found` | 真的没有这个程序 | 对照上面「程序：PATH 上有什么」 |
| `Permission denied`，退出码 126 | 执行了不能执行的文件，或者护栏拒绝 | 看 stderr 里有没有「文件访问范围」；Go 编出来的原生程序不能跑，改用 `go-run` |
| 输出里有「命令底线」，退出码 126 | 这类命令永远不会运行 | 不要绕；告诉用户，提出更小范围的做法（见上面「命令底线」） |
| 写了 `npm …`、`npx …`、`yarn …` | 这台手机上没有这三个命令；它们是函数，会回一句中文指引 | 照那句指引改用 `pnpm`（见 npm-packages 技能）；git 有真命令，照 `git` 技能写 |
| 有输出但结果不对 | toybox 的参数比 GNU 的少 | 看 stderr 和退出码，换一种写法 |
| 读 `/proc/version` 这类内核文件被拒 | 正常，系统不让读 | 不是命令坏了 |
| 工具报错说 `needs the "dynamic-workflows" skill loaded`（错误码 428） | 还没读技能就调了工作流工具 | 先用技能工具读 `dynamic-workflows`，再调一次 |
| 退出码 125 / 126 / 127（`zc-tool` 或 `cli_run` 跑的入口） | 用法错 / 被拒（停用、越界、内存不够）/ 没装或缺东西 | 照 `cli` 技能「失败码」表和 stderr 原文处理；是停用就请用户去「设置 → CLI」打开开关，不要绕 |

任何被拦、被拒的情况，**如实告诉用户原因**，不要自作主张换路子——用户需要知道发生过什么。
