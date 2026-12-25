---
name: cli-latex
description: "在手机上使用外置 LaTeX（XeLaTeX + ctex + Fandol / Debian 11 TeX Live 2020，借外置 Python 运行）：入口 latex build / which、两段编译（xelatex -no-pdf 后 xdvipdfmx）、能用的宏包和明确没有的宏包、ctexart 中文模板、项目依赖目录离线解包和首次生成 xelatex.fmt、窄权限边界、内存与失败回话。这份技能随外置 LaTeX 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启「LaTeX（外置）」，且任务要写 .tex 并用 XeLaTeX + ctex 排出带中文 / 公式 / 表格的中文 PDF 时使用；只是要公式图片或纯文本时优先用内置 Python / Markdown。"
---

# 外置 LaTeX（XeLaTeX + ctex，TeX Live 2020 / Debian 11）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「LaTeX（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 Debian 11 的 TeX Live 2020（不升版，要新宏包另立新工具）。LaTeX（外置）是**「Python（外置）」卡片下的子项**，借外置 Python 3.13 运行，**要先装好并打开「Python（外置）」**。

- **装了什么**：XeLaTeX + xdvipdfmx + kpsewhich（真 ELF）、ctex 2.5.5（`ctexart` / `ctexbook` / `ctexrep`）、Fandol 中文字体（宋 / 黑 / 楷 / 仿宋，默认）、Latin Modern 73 个字体（含 `lm-math`）、`latex-base` 和 `latex-recommended` 里的常用宏包，另有 `texlive-fonts-recommended` 里 hyperref 需要的真实 `pzdr.tfm`。下载约 **122 MB**（23 个 Debian 11 的 .deb），装到工具目录约 **141 MB**（8 个宏包 / 字体载荷 .deb 原样留在工具目录；另带 16 个依赖库、许可、locale）。首次在某个项目里用时，再从工具目录**离线**解出约 **87 MB**（90,840,016 字节 / 6,241 个文件）到项目依赖目录，第一次编译还会生成 `xelatex.fmt`。
- **没带什么**：**没有** tikz / pgf、tcolorbox、enumitem、biblatex、multirow、makecell、siunitx、titlesec、tocloft、xurl、cleveref 这些宏包；没有 pdfLaTeX / LuaLaTeX 等其他引擎、没有 bibtex / biber / tlmgr / Perl；**不能联网装宏包**，也不支持 `\write18` / shell-escape。
- **什么时候用**：用户要「LaTeX / XeLaTeX」「中文 PDF」「论文 / 报告排版」、`.tex` 文件要编译成 PDF 时。普通 Markdown、代码文档、表格导出用内置工具更快；公式图片可以用内置 Python 的 matplotlib，不一定值得用 LaTeX。用户明确要 TikZ 图、biblatex 参考文献或 enumitem 列表时，先如实说这一版没带，**不要硬写再试，也不要试图装**。

---

## 一、入口：`latex build` / `latex which`

`latex` 不是系统 TeX，是借外置 Python 运行的入口脚本（`bin/latex_main.py`）。只支持下面几个子命令；`build` 可以省略（`latex report.tex` 等价于 `latex build report.tex`）：

```bash
latex --version
latex build report.tex
latex build report.tex -o out/report.pdf --outdir build/latex
latex build report.tex --passes 2
latex which ctex.sty
latex prepare           # 只把载荷离线解到项目依赖目录（通常不用手动跑，build 会自动做）
```

用 `cli_run` 调（推荐，不依赖 shell 函数）：

```json
{ "name": "latex", "args": ["build", "report.tex"], "timeoutMs": 300000 }
{ "name": "latex", "args": ["build", "报告.tex", "-o", "out/报告.pdf", "--outdir", "build/latex"], "timeoutMs": 300000 }
{ "name": "latex", "args": ["which", "ctex.sty"] }
```

如果模型 shell 里有同名 `latex` 函数，写法一样。**写进独立 `.sh` 脚本 / 构建系统**时函数不在，用统一入口（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/python3.13 latex build report.tex
```

退出码 125 用法 / 126 拒绝（外置 Python 或 LaTeX 被停用 / 没装） / 127 缺东西；工具自己的退出码：**路径 / 用法错误（找不到输入的 `.tex`、输入或输出越过工作区、输出目录不合法、文件名不合规矩）固定是 2，真正的编译 / 运行 / 文件系统错误固定是 1**（文件系统 `OSError` 会包装成「无法创建输出目录 / 无法写入文件…」这类中文一句话，不会打出 Python traceback）。`cli_run` 的 stdout、stderr 各截断 200 KB，编译失败时工具已经只把 `.log` 尾部约 40 行打出来。

- **子项与统一入口边界**：LaTeX（外置）挂在「Python（外置）」卡片下，Python 没装或停用时 `cli_run` / 统一入口会被拒（126）。这个工具**没有 C 开发头**，`zc-tool cc latex` 会直接 127；`builtin` 只放行第一批十个命令（`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`），且跑的是整机护栏、白名单不是隔离，工具子进程里要显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`；其余命令（第二批 `bash`/`go`/`gofmt`/`java` 系/`cc`/`tcc`/`ar`/`ranlib`/`zc-run`，以及只有 shell 函数的 `zc`/`aapt2`/`d8`/`apksigner`/`gradle`/`kotlinc`/`pnpm`/`sqlite3`/`go-run`/`go-test`/`cmake`/`ctest`/`ninja`）走**模型转递**（输入 / 中间产物 / 输出放工作区）；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。

四条硬规矩：

1. **输入的 `.tex` 和插图必须在当前工作区里**；输出也只能写工作区（默认 `.zcode/artifacts/latex/`）。先让用户把 `~/Download` 里的文件放进工作区（外置工具读不到 Download）。
2. **默认输出目录是 `.zcode/artifacts/latex/`**；不给 `-o` 时 PDF 是 `.zcode/artifacts/latex/<文件名>.pdf`，中间文件（`.xdv`、`.aux`、`.log`）也留在那里，方便排错。`-o` 只接受工作区里的路径，`--outdir` 也一样。文件名不要带空白，不要以 `-` 开头。
3. **编译固定两段**：`bin/xelatex -no-shell-escape -interaction=nonstopmode -halt-on-error -no-pdf` → `bin/xdvipdfmx`。不要自己加 `-shell-escape`、不要用 `\write18`、不要调用 `pdflatex` / `lualatex` / `bibtex`；这些都没带。需要参考文献就手写 `\begin{thebibliography}…\end{thebibliography}`（不用 biblatex / bibtex）。
4. **`--passes`**：默认自动（第一遍日志提示 Rerun / 未定义引用时再跑一遍 xelatex，最多 2 遍），也可以显式 `--passes 1` 或 `2`。目录、交叉引用、超链接通常两遍就够。

编译时 xelatex 以**工作区根目录**为当前目录，所以 `\includegraphics{figures/demo.png}`、`\input{chapters/intro}` 都按**相对工作区根目录**写（不是按 `.tex` 所在子目录）。

### 编出 PDF 之后：用内置 Poppler 检查与预览（工作区文件转递）

LaTeX（外置 glibc）负责产 PDF；随 App 自带的 **bionic Poppler**（`pdfinfo` / `pdftotext` / `pdftoppm`，不是外置 CLI、不在 `zc-tool builtin`）负责读 PDF、抽文本和出预览图：

1. `latex build 报告.tex` 把 PDF 留在当前工作区（如 `.zcode/artifacts/latex/报告.pdf`）。
2. 模型在**自己的 shell 命令里**（不要在 LaTeX 子进程里 `zc-tool builtin pdftotext`——不在白名单返回 126）运行：
   ```bash
   mkdir -p .zcode/artifacts/poppler-latex
   pdfinfo .zcode/artifacts/latex/报告.pdf
   pdftotext -layout .zcode/artifacts/latex/报告.pdf .zcode/artifacts/poppler-latex/报告.txt
   pdftoppm -png -r 120 -f 1 -l 10 .zcode/artifacts/latex/报告.pdf .zcode/artifacts/poppler-latex/page
   ```
   核对页数/页面尺寸、版面文本是否缺字或乱码、前若干页预览图（交给 `read_document` 读图或直接看图）。单次最多 50 页，更多页用 `-f/-l` 分段。最终 PDF 用 `present_file` 交付出卡；`.xdv`、`.aux`、`.log` 和预览图是中间文件，不要交付。
3. **跨侧边界**：只交接工作区普通 PDF / TXT / PNG 文件（不用 `$TMPDIR`、工具家或 Download）。Poppler wrapper 在子进程内自己固定 `ZCODE_POPPLER_DATA` 和 `FONTCONFIG_*`（fontconfig 缓存放 App 专用 `cache/poppler-fontconfig`），不依赖外置 LaTeX 传环境变量；Poppler 的资源环境变量不会传给外置 LaTeX（LaTeX 用它自己的字体配置与项目级缓存）。Poppler 拒 `-upw`/`-opw` 密码参数和 DPI>600，超限失败不会把半截文件发布到目标路径。

### 反向接入 Pandoc：`.tex` → `latex build`（工作区文件交接）

Pandoc（外置）、LaTeX（外置）和前置的 Python（外置）都已装并开启时，要把 Markdown / HTML / docx 排成**文字可选的中文 PDF**，由**模型分步调用**下面两步，**没有自动桥**（模板与缺包细节见 `cli-pandoc`）：

1. **Pandoc 出 `.tex` 到工作区**：`cli_run` 调 `{"name":"pandoc","args":["输入.md","-s","--template=zcode","-V","CJKmainfont=FandolSong-Regular.otf","-M","lang=zh-Hans","-o",".zcode/artifacts/pandoc/报告.tex"],"timeoutMs":300000}`（先 `mkdir -p .zcode/artifacts/pandoc`；**不要让 Pandoc 直接出 PDF 或传 `--pdf-engine`**）。
2. **本工具 `latex build` 编译工作区里的 `.tex`**：`cli_run` 调 `{"name":"latex","args":["build",".zcode/artifacts/pandoc/报告.tex","-o",".zcode/artifacts/latex/报告.pdf"],"timeoutMs":600000}`（或 shell 函数 `latex build .zcode/artifacts/pandoc/报告.tex -o .zcode/artifacts/latex/报告.pdf`），再用 `read_document` 默认模式与 `document_screenshot` 核对。

交接只用**当前工作区里的普通 `.tex` / 图片 / `.pdf`**（插图路径相对工作区根目录，只用 PNG / JPG / PDF，SVG 先转 PNG），不用 `$TMPDIR`、工具家或 `Download`；两个工具各在自己的步骤里跑，不让 Pandoc 起 LaTeX 子进程（模型规则：Pandoc 的外部 `--filter` 与 Lua 子进程接口全部禁用，代码未硬阻断）。任一环没装或未开启如实说明，**不自动安装、不主动劝装**。

---

## 二、能用的宏包（以实际清单为准）

**能用的**（都在载荷里，直接 `\usepackage` 即可）：

- 中文：`ctex`（`\documentclass{ctexart}` / `ctexbook` / `ctexrep`，默认 `fontset=fandol`）、`xeCJK`、`fontspec`、`xunicode`、`zhnumber`、`zhmetrics`、`zhspacing`、`zhlipsum`、`xpinyin`、`ctexpatch`；
- 数学：`amsmath`、`amssymb`、`amsfonts`、`amscls`、`mathtools`、`bm`；
- 排版：`geometry`、`graphicx`、`graphics`、`xcolor`、`booktabs`、`array`、`longtable`、`tabularx`、`colortbl`、`caption`、`subcaption`、`float`、`listings`、`fancyhdr`、`hyperref`、`url`、`bookmark`、`microtype`、`setspace`、`parskip`、`ragged2e`、`pdfpages`、`pdflscape`、`polyglossia`、`babel`、`natbib`。

**没有的（写了会报 `File ... not found`，不要反复试，也不要试图装）**：

`tikz` / `pgf`、`tcolorbox`、`enumitem`、`biblatex`、`multirow`、`makecell`、`siunitx`、`titlesec`、`tocloft`、`xurl`、`cleveref`、`csquotes`、`lastpage`，以及任何不在上面的第三方宏包。要列表样式调整用 `enumitem` 之外的办法（比如手改 `\itemsep` / `\labelsep`，或直接用 `ctexart` 的默认列表）；要表格合并单元格只能手写 `\multicolumn` / `\raisebox`，没有 `multirow`。

想确认某个文件在不在：`latex which 文件名.sty`（走 `kpsewhich`），有就输出路径，没有输出空、退出码非 0。

---

## 三、写中文文档：最小可用模板

优先从这份模板改（`ctexart` + UTF8 + 默认 Fandol 字体，**不要写 `fontset=windows` / `fontset=ubuntu` / `fontset=mac`**——手机里没有那些字体）：

```latex
% 保存成 report.tex（工作区根目录或子目录都行）
\documentclass[UTF8,a4paper,11pt,fontset=fandol]{ctexart}

\usepackage{amsmath,amssymb}
\usepackage{geometry}
\geometry{margin=2.5cm}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage{xcolor}
\usepackage{hyperref}
\hypersetup{colorlinks=true,linkcolor=blue,urlcolor=blue}

\title{中文排版示例}
\author{作者}
\date{\today}

\begin{document}
\maketitle

\section{引言}
这是一段中文正文，行内公式 $E = mc^2$ 和标点、数字 123 都能正常排版。

\section{公式与表格}
\begin{equation}
  \int_{-\infty}^{+\infty} e^{-x^2}\,\mathrm{d}x = \sqrt{\pi}.
\end{equation}

\begin{table}[htbp]
  \centering
  \begin{tabular}{lcr}
    \toprule
    项目 & 数量 & 说明 \\
    \midrule
    甲 & 1 & 示例 \\
    乙 & 2 & 示例 \\
    \bottomrule
  \end{tabular}
  \caption{示例表格}
\end{table}

% 插图：图片放工作区里，路径相对工作区根目录
% \begin{figure}[htbp]
%   \centering
%   \includegraphics[width=0.6\linewidth]{figures/demo.png}
%   \caption{示例图片}
% \end{figure}

\end{document}
```

编译：`latex build report.tex`，产物 `.zcode/artifacts/latex/report.pdf`。

注意事项：

- **中文文件名可以**（`locale/C.UTF-8` 随工具目录带，启动器设 `LOCPATH`，清单设 `LC_ALL=C.UTF-8`）；但 `.tex` 文件名不要有空格。
- 图片用 `png` / `jpg` / `pdf` 都行（`graphicx` + XeLaTeX）；路径相对工作区根目录。SVG 不支持，先转 PNG/PDF。
- 代码块用 `listings`（`\usepackage{listings}`）；它没有 `minted`（minted 要 shell-escape 和 Pygments，不能用）。
- 不要用 `\write18`、`\ShellEscape` 或任何 `--shell-escape`；工具调用 xelatex 时固定带了 `-no-shell-escape`。
- 需要英文 / 拉丁字体时用 `fontspec`/`xeCJK` 选 Latin Modern（已带 `lmroman10-regular.otf` 等）；中文字体只能 Fandol（`FandolSong-Regular.otf`、`FandolHei-Regular.otf`、`FandolKai-Regular.otf`、`FandolFang-Regular.otf`）。不要选手机系统字体名。

---

## 四、依赖目录、离线解包和 `xelatex.fmt`

- 工具本体（`xelatex` / `xdvipdfmx` / `kpsewhich`、16 个库、`payload/debs/*.deb`、入口脚本、locale、许可）在 `files/cli/latex/`，**只读**。
- 宏包 / 字体 / 格式文件不装在工具目录里，而是在**当前项目的依赖目录**（`~/.zcode/projects/<哈希>/latex-texmf`，即 `$(zc_project_cache)/latex-texmf`；启动器通过 `ZCODE_CLI_DEPS` 交给工具）：
  - 第一次运行 / **换项目** / 在「设置 → 项目管理 → 项目依赖」清掉 `latex-texmf` 之后，工具会自动从工具目录 `payload/debs/` **离线重新解包**（不联网），解出约 87 MB（90,840,016 字节 / 6,241 个文件）的中文宏包与字体，并生成 `fonts.conf`、`ls-R`；其它无关旧文件不擅自删。
  - 复用已有依赖目录时，工具按 `deps-manifest.json` 的**完整文件清单（6,241 条相对路径 + 字节数）逐项核存在与大小**，另对 hyperref 必需的 `pzdr.tfm` 核对完整 sha256：少文件、尺寸或内容不对、以及旧版手工补的 `ls-R` 都会自动**离线重解 / 重建一次**再继续，不需要手动清项目依赖；解完仍然不对就报错退出 1。
  - 第一次编译会在这个依赖目录里生成 `xelatex.fmt`；首次编译多等几秒是正常的。格式文件含构建时间等信息，重建后的字节数可能小幅变化，不能拿字节数当唯一正确性判断。之后复用，不重复生成。
  - 换项目要重新解包（每个项目各一份）；清理也在「设置 → 项目管理 → 项目依赖」里操作。
- 不要尝试把宏包拷进工具目录、往 `files/cli/latex` 写文件，或改 `ZCODE_CLI_DEPS` 指向别处（护栏会拒绝）；直接 `latex build …` 让它自己准备。

---

## 五、权限、内存和限制

- **窄权限**：外置 LaTeX 只能读写当前工作区、工具自己的家、项目依赖目录 `latex-texmf`；只读自己的工具目录和外置 Python 的目录；**读不到下载文件夹 / 别的项目 / App 凭据**。输入 `.tex`、图片和输出 PDF 都必须放工作区；不要用 `\input{/data/...}` 或 `\includegraphics{../...}` 绕。
- **设备建议**：建议 8 GB 内存及以上的手机。清单初始预留 **512 MB**、看门狗 **1.5 GB**（`memoryMb: 512` / `rssLimitKb: 1572864`，以真机实测为准）；和 OCR / 媒体 / R / Octave 共用 45% 后台内存预算，**编译大文档时别并行跑大活**。
- `cli_run` 单次最长 600 秒；大文档可以拆章节或把 `timeoutMs` 设大（不超过 600 秒）。不要用 `nohup` / 后台进程；没有交互终端。
- **没有 Perl / tlmgr / bibtex / makeindex 驱动**：不要做 `tlmgr install`、`bibtex`、`makeindex`；需要术语表 / 参考文献就手写静态内容。
- 已知未在真机验证的点（如遇到按失败回话）：CJK 的 `adobemapping` 软链没有带（`fonts/cmap/adobemapping` 的 212 条指向 poppler-data，当前未带）；如果 ctex 报某个 CJK CMap 找不到，如实说这一版没带、需要另立工具补，不要折腾系统目录。中文 PDF 的字体嵌入、第一次生成 `xelatex.fmt`、窄权限下的 `-output-directory` 都要真机验收。

---

## 六、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| `latex: ... 126` / 提示已停用 | 外置 Python 或 LaTeX 被用户在「设置 → CLI」关了 / 没装 | 如实告知去打开对应开关，先装「Python（外置）」；**不要换路子硬凑** |
| `错误：ZCODE_CLI_DEPS 没有设置` | 绕过了启动器直接跑脚本 | 一定要用 `latex …` / `cli_run` / `zc-tool run latex …`，不要直接 `python latex_main.py` |
| 首次运行报 `工具目录缺少载荷 ...` / sha256 不对 | 安装不完整或被改 | 让用户在「设置 → CLI」重新安装 LaTeX；不要继续尝试编译 |
| `xelatex 失败（退出码 1）：...` + `.log` 尾部 | LaTeX 源码错误（缺宏包、语法错、缺图片 / 字体） | 按 log 尾部改 `.tex`；如果是 File ... not found（找不到 .sty）就说这一版没带这个宏包并给替代方案；不要反复重试同一份源码 |
| `生成 xelatex.fmt 失败` | 项目依赖目录不完整 / 权限 / 空间 / 引擎问题 | 先在「设置 → 项目管理 → 项目依赖」清理 `latex-texmf` 后重跑一次；仍失败把错误原文告诉用户，不要手动改系统目录 |
| `xdvipdfmx 失败` / 字体嵌入报错 | 字体文件或 CMap 问题 | 把 log / stderr 尾部给用户；确认用的是 Fandol / Latin Modern，不要指定系统字体名 |
| `错误：输入的 .tex 必须在当前工作区里` / 输出路径必须在工作区（退出码 2） | 文件在 Download / 别的项目，或输出 / `--outdir` 写到了工作区外 | 请用户先把文件放进工作区（或让模型用文件工具搬进来）；`-o` / `--outdir` 改成工作区内相对路径；不要改 `ZCODE_CLI_DEPS` 或绕过护栏 |
| `错误：无法创建输出目录（…）` / `无法写入文件（…）`（退出码 1） | 输出目录的父路径是文件、没有权限或空间不足 | 把报错原文和路径给用户；确认输出路径在工作区里且不是已有文件名；必要时让用户清理存储 / 项目依赖后重试，不要手改系统目录 |
| `项目依赖目录里 N 个文件缺失或大小不对（…），离线重新解包…` | 之前解出的宏包 / 字体被删或改坏了（工具会自动重解一次；成功后照常编译） | 如果随后编译成功就正常继续；如果重解后仍失败，把错误原文告诉用户，引导在「设置 → 项目管理 → 项目依赖」清理 `latex-texmf` 后再试；旧文件不会被自动删 |
| 编译超时（`cli_run` 600 秒 / 工具 300 秒单步） | 文档太大或死循环 | 拆章节、减少图片 / 宏包；如实说明超时；不要在后台留进程 |
| `没有这个入口` / 退出码 127 | 没装 LaTeX 或外置 Python | 照 `cli` 的通用回话，告诉用户去「设置 → CLI」安装 / 开启，不要自己装 |
