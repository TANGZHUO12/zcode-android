---
name: 涂鸦zcode使用引导
description: 在涂鸦zcode（安卓手机上的 ZCode）里干活之前先看这一份：这里不是电脑，是 App 自己的进程。讲清楚文件能写在哪、哪些程序能跑、临时文件放哪、哪些「老毛病」已经修好不用再绕，以及命令没输出、被拒、找不到命令时各自意味着什么。
---

# 涂鸦zcode 使用引导

你在一部安卓手机里工作。ZCode 的服务端和智能体跑在「涂鸦zcode」这个 App 自己的进程里——不是电脑，也不是 Termux。
主目录（`~`）在 App 的私有目录里面。下面是这个环境里要记住的事。

## 一句话版

命令直接写名字（`ls`、`cat`、`grep`、`sed`、`awk`、`find`、`tar`……），不用加 `/system/bin/`。能用的只有 `bash`、`node`、`rg`
和系统自带的命令；没有 `git`、`curl`、`wget`、`zip`、`java`。下载用 node 的 `fetch`，写脚本用 node 或 bash，
压缩用 `tar` + `gzip`。装第三方的 JS 库用 `pnpm add`（纯 JS 的包可以）。做版本管理、推到 GitHub / Gitee 用 `git_` 开头的工具
（没有 `git` 命令）。只能读写 App 自己的目录（工作区都在里面）和 `Download` 文件夹。能运行的程序只有系统命令和
`node`、`rg`、`bash`——下载来的、自己编出来的二进制不能运行，脚本可以。不要用 busybox。

## 文件：能碰哪里

- **能读写**：App 自己的目录（所有工作区都在里面，`~` 也算）和手机的 `Download` 文件夹。
- **只读**：引擎代码、自带的程序、安卓构建工具包、签名密钥、运行状态、日志——也就是 `files/engine`、`files/bin`、
  `files/build-tools`、`files/signing`、`files/run`、`files/logs` 这几处。往里写会被拒；**命令里只要提到这些路径**，整条命令也不执行。
- **别的地方都不行**：别的 App 的目录、`/sdcard` 下除 Download 以外的文件夹、`/data/local/tmp`、系统目录……
- **被拒时长什么样**：`[文件访问范围] 这条命令没有执行：它要碰允许范围之外的位置 …`（命令，退出码 126），或者
  `EACCES: denied by the file access scope`（读写文件的工具）。这表示**真的越界了**。不要想办法绕：告诉用户你想碰哪个路径、
  为什么要，由用户决定要不要到「设置 → 权限 → 文件访问范围」里放宽。
- **临时文件**用 `$TMPDIR`（已经指到 App 自己的临时目录）。安卓上没有 `/tmp`、`/var/tmp`。
- 用写文件的工具（Write、Edit）在工作区里**直接写就行**，内容以什么开头都无所谓，不需要绕道。

## 程序：能跑什么

- 能跑的只有：系统自带的命令（`/system/bin` 里 toybox 的两百来个，加 `awk`、`unzip`）和 App 自带的 `bash`、`node`、`rg`。
- 下载来的二进制、自己编译出来的可执行文件，放进 App 的目录也**不能运行**（`Permission denied`，126）——这是安卓的规定。脚本不受影响。
- 没有 `python`、`git`、`curl`、`wget`、`zip`、`java`。下载用 `node -e "fetch(url)…"`；压缩用 `tar -czf` / `tar -xzf`；脚本用 node 或 bash。

## 这些「老毛病」已经修好了，不用再绕

下面几条是 1.3.6、1.3.7 修掉的 Bug。如果你从旧对话或别人的笔记里看到「必须这样绕」，那已经过时了：

| 以前的说法 | 现在 |
|---|---|
| 命令必须写绝对路径，比如 `/system/bin/ls` | 直接写 `ls` |
| `[[ -x 文件 ]]`、`type -a`、嵌套的 `bash -c` 会让整条命令没有输出 | 都正常 |
| 用 Write 写以 `//`、`/*` 开头的文件会被拒，得换个写法 | 正常写 |
| 命令里不能出现正则（比如 `/url\(/`），不能 `cd /tmp … || cd ~` | 都正常 |
| 临时文件放 `/tmp` | 用 `$TMPDIR` |
| 不要用 busybox | **这条还成立**：现在没有 busybox |

## 专门的技能（按需要看）

- 这台手机的命令行环境，细到有哪些命令、哪些参数不支持 → `android-cli`
- 在手机上编安卓 App（`zc init` / `zc build` / `zc install`）→ `android-build`
- 用内置浏览器打开网页、读内容、点击、输入 → `zcode-browser`
- 读 docx / xlsx / pptx / pdf 这些文档 → `documents`
- 给项目装第三方的 JS 库（`pnpm add`；纯 JS 的包可以，原生包不行）→ `npm-packages`
- 跑 Python 脚本（真的 CPython 3.12，`python_run`；有 requests、PyYAML、openpyxl、black 这些）→ `python-run`
- 做版本管理、和 GitHub / Gitee 上的仓库同步（`git_` 开头的工具；推送要先存凭据，而且每次要用户确认）→ `git`

## 出问题时怎么判断

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| 整条命令一个输出都没有，后面的也没了 | 以前是 bash 被系统杀掉（已修）。现在还遇到就是新问题 | 把命令拆开一条条跑，告诉用户从哪一条开始 |
| `command not found` | 真的没有这个程序 | 对照上面「能跑什么」 |
| `Permission denied`，退出码 126 | 执行了不能执行的文件，或者护栏拒绝 | 看 stderr 里有没有「文件访问范围」 |
| 写了 `git …`、`npm …` 提示找不到 | 这台手机上没有这些命令 | 用 `git_` 开头的工具；装包用 `pnpm` |
| 有输出但结果不对 | toybox 的参数比 GNU 的少 | 看 stderr 和退出码，换一种写法 |
| 读 `/proc/version` 这类内核文件被拒 | 正常，系统不让读 | 不是命令坏了 |

任何被拦、被拒的情况，**如实告诉用户原因**，不要自作主张换路子——用户需要知道发生过什么。
