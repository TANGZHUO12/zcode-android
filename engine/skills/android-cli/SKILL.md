---
name: android-cli
description: 在这台安卓手机的 App 里跑命令行时用。说明本机有哪些工具（node、rg、bash、系统自带的 toybox 命令，patch、make、tree、zip、xz、jq，以及 C 编译器 cc、ar）、哪些没有（python3、git、curl、wget），以及几条限制（能读写哪些地方、什么程序能运行）。要在手机上编安卓 App 用 zc（见 android-build 技能），要编 C 程序见 c-projects 技能。
---

# 本机的命令行环境

这是一个安卓手机上的 App，服务端和智能体跑在 App 自己的进程里。PATH 里能用的有三部分：

1. App 自带的：`node`（24.x）、`rg`（ripgrep）、`bash`（5.3，Termux 为安卓编译的动态版）
2. 安卓系统自带的 `/system/bin`：toybox 提供约两百个常用命令（`ls`、`cat`、`cp`、`mv`、`rm`、`mkdir`、`head`、`tail`、`wc`、`grep`、`sed`、`find`、`sort`、`uniq`、`cut`、`tr`、`date`、`df`、`du`、`stat`、`xargs`、`tar`、`gzip`、`diff`、`base64`、`md5sum`、`strings`、`od`、`timeout`、`env`、`uname`、`which`、`realpath`、`printf`、`seq`、`file`、`vi`…），外加独立的 `awk`、`unzip`、`sh`，以及 `pm`、`settings`、`getprop`、`logcat` 这些安卓命令
3. `/system/xbin`（通常为空）

`command -v ls` 可能显示 `/bin/ls` 或 `/sbin/ls`：在安卓上这些目录都指向 `/system/bin`，是同一个程序，正常。

**另外自带**（1.5.4 起，Termux 编的程序，直接写名字就能用，脚本里也能用）：`patch`、`make`、`tree`、`zip`、`xz`、`jq`。
**C 工具链**（1.5.8 起）：`cc` / `gcc`（同一个编译器，背后是 TinyCC）、`tcc`、`ar` / `ranlib`、`zc-run`（见 c-projects 技能）。
  - `patch -p1 < 补丁.diff`、`make`、`tree -L 2`、`zip -r 包.zip 目录`、`xz -d 文件.xz`、`jq '.foo' 文件.json`
  - `make` 的默认 shell 是系统的 `/system/bin/sh`（1.5.8 修好了，之前指向 Termux 的路径、一条配方都跑不了）；Makefile 里自己写了 `SHELL` 的按你的来。`patch -e` 需要一个 `ed` 编辑器，那个没有，别用 `-e`。
**没有**：`python3`、`git`、`curl`、`wget`、任何 JDK / Android SDK / adb。
如果用户连了 NAS（工具表里有 `nas_*`），这些装不上的东西可以借 NAS 跑：先把文件传上去，在那边装、跑，再把结果传回来。工程的家永远在手机上；用法见那些工具自己的说明。

## 规则

- 命令直接写名字就行（`ls`、`cat`、`head`…），不需要 `/system/bin/` 前缀。`[[ -x 文件 ]]`、`[ -r 文件 ]`、`type`、`command -v`、`which` 都能用。
- **要在手机上编 C 程序**：`cc`、`ar`、`make`，编出来的「程序」直接 `./程序名` 就能跑（它是一个共享库，由启动器接管，见 c-projects 技能）。只能编 C，不能编 C++。
- **要在手机上编安卓 App**：用 `zc init` / `zc build` / `zc install`（还有 `aapt2`、`javac`、`d8`、`apksigner`），做法和限制见 android-build 技能。只能编纯 Java 8 的 App。
- 读写文件只能在 App 自己的目录（所有工作区都在里面，`~` 也算）和 `Download` 里；`files/bin`、`files/engine`、`files/build-tools`、`files/signing`、`files/chaquopy`、`files/chaquopy-ext`（内置 Python 的运行时和包）这些是只读的受保护目录，命令里提到它们会被直接拒绝（退出码 126）。
- **有一道命令底线**：递归删掉整个 `Download` 文件夹、删光工作区或主目录、往块设备写、重启、恢复出厂、fork 炸弹、把下载的内容直接交给 shell 执行——这几类永远不会运行（用户同意也不行），退出码 126，输出里有「命令底线」。不要换写法去绕，如实告诉用户，提出更小范围的做法（删具体的文件或子目录是可以的）。
- 临时文件放 `$TMPDIR`（已经指到 App 自己的临时目录）。安卓上没有 `/tmp`、`/var/tmp`，别往那里写。
- **能运行的程序**：系统自带的、App 自带的（node、rg、bash 和上面那些工具），以及**用 `cc` 编出来的 C 程序**（直接 `./名字` 就行）。别的可执行文件——下载来的二进制、别的工具编出来的——放进 App 数据目录一律不能运行（`Permission denied`，退出码 126）。脚本不受影响：`node 脚本.mjs`、`bash 脚本.sh` 都能跑。
- 不要用 `busybox`：这个 App 以前带过 BusyBox，在本机上它的命令一执行就会被系统杀掉，还会连带把整条命令的输出丢掉。现在没有 busybox。
- 搜索文件内容优先用 `rg`（快、支持正则），不要用 `grep -r`。
- 需要 JS 脚本时用 `node`（`node -e '…'` 或写成 .mjs 再跑）。没有 `python` 命令；要跑 Python 用 `python_run` 工具（见 python-run 技能，有 requests、openpyxl、Pillow 这些）。
- 下载用 `node -e "fetch(url).then(r=>r.text()).then(t=>require('fs').writeFileSync('x',t))"`，没有 `curl` / `wget`（这两个是网络工具，有意不带：体积大，还会和命令底线里「下载的内容直接喂给 shell」那条混淆）。
- 打包压缩：`tar -czf` / `tar -xzf`，或者 `.zip` 用 `zip -r` / `unzip`。`xz` 也能用。
- 读 `/proc/version` 这类内核文件会被系统拒绝（Permission denied），这是正常的，不是命令坏了。
- toybox 的命令参数比 GNU 的少：`--version`、`-P` 这类常见参数可能不支持。命令失败先看退出码和 stderr。

## 已验证可用（2026-12-05，P26 真机的 App 进程里，直接写命令名）

cat、head、tail、wc、grep、sed、find、cp、mv、rm、mkdir、touch、chmod、sort、uniq、cut、tr、date、df、du、stat、
xargs、tar、gzip、diff、strings、od、env、uname、sh、awk、unzip、node、rg、bash 全部能执行；
python3、git、curl、wget、java、gradle、adb 都没有；`javac`、`aapt2`、`d8`、`apksigner` 和 `patch`、`make`、`tree`、`zip`、`xz`、`jq` 已经有了（见上面）。
