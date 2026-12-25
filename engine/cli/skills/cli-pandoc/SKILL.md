---
name: cli-pandoc
description: "在手机上用外置 Pandoc 3.1.11.1（Debian 13 官方包 pandoc，通用文档转换器）互转 Markdown/HTML/docx/epub/odt/rst 等到 docx/pptx/html/LaTeX：工作区显式模板路径、CJKmainfont 默认值与中文 PDF 两段式（--template=zcode + latex build）、Lua filter 进程内 AST 与子进程禁用边界、zcode-documents 与 zcode-browser 分工与回读自检。"
when_to_use: "手机上已安装并开启「Pandoc（外置）」，且任务要把 Markdown / HTML / docx / epub / odt / rst / org / textile / man / docbook 等整篇互转成 docx / pptx / html / epub / odt / LaTeX，或要处理 rst / org / textile / man / docbook 等内置工具读不了的文本标记格式时使用（doc / ppt / pptx 不能当 Pandoc 输入，pptx 只写不读）；读 / 写 / 自检 Office 文件本身优先用内置文档工具。"
---

# 外置 Pandoc 3.1.11.1（Debian 13 官方包）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「Pandoc（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 Debian 13 的 Pandoc 3.1.11.1（不升版，要新能力另立新工具）。它是**独立工具**（自己就是原生程序），不是哪张卡片下的子项，不借 Python / JDK 运行；普通转换不依赖任何别的工具，**只有开关、没有档位**。

- **装了什么**：Pandoc 3.1.11.1（Debian 13 官方包 `pandoc 3.1.11.1+ds-2`，二进制自报 3.1.11.1；带 Lua 5.4 脚本引擎）、`pandoc-data`（默认模板、docx / odt / pptx 参考样式等数据文件）和依赖库（libgmp / libffi / libyaml / liblua5.4 / libnuma）。用**第二套 glibc（2.41）**（PHP / ImageMagick / C# / SSH 也用这套，各走各的）。下载约 **27 MB**、装好约 **206 MB**（按向上取整的 MB 显示：取件约 204.6 MiB + 附件约 0.6 MiB，pandoc 本体一个文件就占约 203.2 MiB / 213,067,440 字节）。
- **附件**（`pandoc-support`，安装时由安装器叠进工具目录）：给现有 LaTeX（外置）载荷用的中文模板 `zcode`（数据目录的 `templates/zcode.latex`）、改过中文字体声明的 docx 默认样式（`docx/word/styles.xml`）、许可全文和来源清单 `SOURCES.txt`。都落在数据目录里，靠清单的 `redirect` 被找到（见第五节），不用手指定 `--data-dir`；模板与样式**不要手工改工具目录里的副本**（重装会被覆盖，工具目录对工具本身也是只读的）。
- **前期材料记录的真机验证**（来自前期调研记录，不是本工作副本重跑的结果）：
  - 隔离探针（加载器 + 护栏规则直接拉起）：Markdown → DOCX / EPUB 生成，内置 `read_document` 读回；6.6 MB 的 Markdown（5 万段中文 + 100 个表格）→ DOCX 用时 23 秒、峰值 VmRSS 约 1.29 GiB；Markdown → 原 `zcode` 模板 `.tex` → `latex build` → 可选文字的中文 PDF（粗体 / 斜体 / 等宽中文、插图、表格、公式核对过）；Pandoc 主进程只读写工作区和工具自己的家，读 Download / 别的工具目录 / 秘密目录、写工作区外都被窄权限护栏拒。
  - 前期诊断 APK（非主线正式构建产物）记录过：在 pad「设置 → CLI」下载并安装 7 个包、经 `cli_run` 跑 `pandoc --version`、Markdown → DOCX / `.tex` / HTML，以及内置文档回读与 LaTeX 编译出 PDF。
- **本工作副本未测 / 还没逐项验收的**：本工作副本没有连接或操作设备，没有重跑上述真机链。**`zcode` 模板这次给 `CJKmainfont` 加了默认值 `FandolSong-Regular.otf`**（改后的默认分支未在真机用 xelatex 重编验证；下面第四节推荐命令仍显式写 `-V CJKmainfont=FandolSong-Regular.otf`，与已测记录一致）。另外几十 MB 的超大文档峰值与耗时、复杂 docx / epub（脚注、公式、嵌入字体）还原度、pptx 版面、大文档的中文 PDF、`cli_run` 3 GB 看门狗实测都未逐项验收——遇到不对的如实告诉用户，不要换路子硬凑。

---

## 一、工具归属、边界与真实工作链

先认清**这些工具分属两个不同的内置服务**（别因为它们名字像或一起被提到就当成同一个模块）：

- **`zcode-documents` 服务**（`documents` 技能，工具全名前缀 `mcp__zcode_documents__`）：`read_document`、`docx_lint`、`pptx_lint` / `xlsx_lint` 等。读文字、结构、做文档自检走它们。
- **`zcode-browser` 服务**（`zcode-browser` 技能，工具全名前缀 `mcp__zcode_browser__`）：里面**既有网页标签页工具 `browser_open` / `browser_read` / `browser_screenshot` / `browser_pdf`，也有文档桥工具 `document_screenshot` / `document_pdf`**。`document_screenshot` 和 `document_pdf` 只是借界面进程的渲染桥来画文档 / 转文档，**归属在 `zcode-browser` 服务**（`documents` 技能和 `zcode-browser` 技能都写了它们），不是 `zcode-documents` 的工具；而它们的行为又和 `browser_pdf` 很不一样（见下表）。

| 场景 | 用什么（含归属与关键边界） |
|---|---|
| 读 docx / xlsx / pptx / pdf / rtf / odt / epub 的正文文字 | `zcode-documents` 的 `read_document`——默认模式（`mode="auto"`）读正文；不要用 Pandoc |
| 写 Word / Excel / PPT，改已有 Office 文件 | `documents` 技能的内置文档库 + lint（版面可控、能自检）——不用 Pandoc |
| Markdown / HTML / rst / org / textile / man / docbook 等文本标记格式整篇转 docx / pptx / html / epub / odt / LaTeX | **外置 Pandoc**（rst / org / textile / man / docbook 等是它相对内置工具的增量） |
| docx / epub / odt 反转成 Markdown / HTML 再改 | **外置 Pandoc**（只限它有读取器的格式；pptx / doc / ppt 不能读） |
| `.doc` / `.ppt` / `.pptx` 想读 | 别交给 Pandoc：`.doc` / `.ppt` Pandoc 和内置 `read_document` 都读不了（请用户在 Word / WPS 另存为 `.docx`）；`.pptx` 在 Pandoc 里**只写不读**，读 pptx 用 `read_document` |
| 确认 Pandoc 出的 docx / pptx 文字、结构、字体与版面 | `zcode-documents` 的 `read_document`（默认模式读正文）与 `docx_lint` / `pptx_lint`；`zcode-browser` 的 `document_screenshot` 看单页版面（见第五节分页标记限制） |
| docx / pptx / PDF 或 PNG 等图片要导成图片型 PDF（xlsx 不由 Pandoc 产出） | `zcode-browser` 的 `document_pdf`（**图片型 PDF**，每页一张图、文字不能选；最多 200 页、单次 150 秒；不收 HTML / ODT / EPUB / Markdown）。要 `.xlsx` 用内置 `python_run` 的 openpyxl / pandas 或内置表格工具生成，Pandoc 没有 xlsx writer |
| 确认 ODT / EPUB 内容 | `read_document` 回读文字与结构（`document_pdf` / `document_screenshot` 都不认 ODT / EPUB，也别传 HTML / Markdown） |
| 看 Pandoc 出的 HTML 长什么样、网页文字 | `zcode-browser` 的网页工具：`browser_open` 打开工作区里 `.html` 的**绝对路径**（工作区在 App 目录内，属浏览器允许的本地范围），再 `browser_read`（读文字，`maxChars` 默认 8000）/ `browser_screenshot`（看画面；面板没显示时走 `offscreen` 后台重载，页面里点过的状态不保留）。要先 `browser_open`，这些工具操作「你自己的当前标签」 |
| 把网页（Pandoc 出的 HTML 或别的网页）存成 PDF | `zcode-browser` 的 `browser_pdf`：**图片型 PDF**（文字不可选）；**要求 App 在前台**（浏览器面板关着会自动展开）；**用户正在看自己的页面时会报错转不了**；**超过约 30 屏只截前一段**（结果 `truncated: true`，超长网页直接丢尾部）；单次工具超时 90 秒。网页太长想拿全文字优先 `browser_read` 分段或让用户自己打印 |
| 要**可选文字**的中文 PDF（已装并开启 Pandoc + LaTeX（外置）+ 外置 Python） | 两段式重排（第四节）：Pandoc `--template=zcode` 出 `.tex` → `latex build`（LaTeX 在「Python（外置）」卡片下）→ `read_document` 默认模式抽文字层核对 + `document_screenshot` 看版面。**是重排，版面会变、不保留原 Office 版式**；pptx / xlsx / doc / ppt 不能走这条读取路径 |
| 扫描件 / 图片里的字 | OCR（外置）（`cli-ocr`，Python 卡片子项；只吃图片，PDF 要工作区图片优先用内置 `pdftoppm` 转工作区 PNG，已有 `document_screenshot` PNG 也可直接用） |
| SVG 转 PNG、TIFF / PSD / 相机 RAW 等格式转换 | 单张常规图片操作先看内置 `media` 工具；内置做不到的用已装并开启的 ImageMagick（外置）（`cli-imagemagick`，入口 `imagemagick`） |
| 数据清洗 / 汇总写 Markdown、后处理转换结果 | 内置 `python_run`（日常小活优先，自带 pandas / openpyxl / Pillow / PyYAML 等，以 `python-run` 技能为准）或已装并开启的外置 Python（`cli-python`） |

### 通用工作链纪律

1. **每一步都是独立工具，只在工作区交接文件**：Pandoc 只读得到当前工作区（读不到 Download、别的项目、工具家以外的其他工具家）。文件在 Download 里时由模型搬进工作区（或请用户放进工作区），产物落在工作区（建议先 `mkdir -p .zcode/artifacts/pandoc`）。
2. **回读要读正文，不要把 `mode="outline"` 当正文**：
   - `read_document` 的 `mode="outline"` **只给结构**：对 docx 只给段数、表格数和标题目录（不给正文段落）；对 PDF **只报页数（`[pdf] 共 N 页`），一行文字都不抽**。
   - 所以核对「转出来的正文对不对」「PDF 有没有可选文字层」时，用 `read_document` 的**默认模式（`mode="auto"`，可配 `pages` 分段）**；`outline` 只用来先扫一眼标题结构或页数。
   - **read_document / lint 的 `path` 范围不是固定四根**：`read_document` 与 `docx_lint` / `pptx_lint` / `xlsx_lint`（及 `xlsx_calc`）没有固定四根限制，按继承的 `file-guard` 文件访问范围与秘密/受保护目录规则判定（`files/cli-home` 等秘密根由秘密规则拒读）。跨工具交接仍统一放当前工作区普通文件最稳（模型 shell 的 `$TMPDIR` 是 App 缓存、外置工具窄权限读不到）。
3. **`document_screenshot` / `document_pdf` 的范围与边界**（`zcode-browser` 服务）：
   - **不碰网页和标签页**：不用先 `browser_open`、不占你的标签、不要求浏览器面板显示（但 ZCode 界面进程得在运行）。
   - **固定四个可读根**：当前工作区、`Download`、`Android/data/<包名>/files`、`Android/obb/<包名>`——**不随「整个存储」设置放宽**，`$TMPDIR`、工具家、App 主目录不在其中（相对路径按工作区解析）。**只有 `document_screenshot` / `document_pdf` 受这个固定四根限制**，别套到 `read_document` / lint 上；所以交给它们看的 Pandoc 产物务必放当前工作区里。
   - **格式只认 PDF、docx、xlsx、pptx 和图片**（png / jpg / jpeg / webp / gif / bmp）：**不认 HTML / ODT / EPUB / Markdown / doc / xls / ppt / xlsm / docm / pptm**。图片型 PDF 由 `document_pdf` 出，不是可选文字 PDF。
4. **`document_pdf` 与 `browser_pdf` 别混**：两者都在 `zcode-browser` 服务、都是**图片型 PDF**（文字不能选），但 `document_pdf` 画的是文档文件（不依赖前台标签、最多 200 页 / 150 秒），`browser_pdf` 画的是当前网页标签（要前台、用户在看自己的标签时报错、约 30 屏截断）。要可选文字的中文 PDF 只有第四节的两段式（或 Python 库直接另排 PDF，也是另排版面）。
5. **交付**：docx / pptx / pdf 等白名单内最终成品用 `mcp__zcode_documents__present_file` 出卡；epub / odt 等白名单外产物直接给路径。用户要进 Download 再由你单独搬运（Pandoc 自己不碰 Download）。
6. **跨工具协作（OCR、ImageMagick、Python、LaTeX）全部模型分步做**：Pandoc 自己调不动它们；产物落工作区再交给下一个工具，**不自动安装任何依赖**（见第三节第 6 条的转递细则）。

---

## 二、入口：`pandoc`

只有一个入口 `pandoc`，后面全是 Pandoc 自己的参数（不给 `program`）：

```bash
pandoc --version
pandoc 输入.md -o 输出.docx                                   # Markdown → Word（默认样式已写好中文字体）
pandoc 输入.md -o 输出.epub
pandoc 输入.md -o 输出.odt
pandoc 输入.md -o 输出.pptx                                   # pptx 只写不读，不能反过来用 Pandoc 读 pptx
pandoc 输入.md -s -o 输出.html                                # -s 整篇网页（带 <head>）
pandoc 输入.md -s --embed-resources --mathml -o 输出.html      # 图内嵌、公式用 MathML，离线看最稳
pandoc 输入.docx -t gfm -o 输出.md                            # 反向：Word → GitHub 风格 Markdown
```

用 `cli_run` 调时（推荐）：

```json
{ "name": "pandoc", "args": ["--version"] }
{ "name": "pandoc", "args": ["输入.md", "-o", ".zcode/artifacts/pandoc/输出.docx"], "timeoutMs": 300000 }
{ "name": "pandoc", "args": ["输入.docx", "-t", "gfm", "-o", "输出.md"] }
```

如果模型 shell 里有同名 `pandoc` 函数，写法一样。**写进独立 `.sh` 脚本 / 构建系统**时函数不在，用统一入口（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run pandoc 输入.md -o 输出.docx
```

工具入口的退出码：**125 用法错**（`zc-tool` / 入口自己的用法错，如子命令写错、`run` 缺工具名）；**126 拒绝**（工具被停用 / 参数或工作区不合规 / 启动前内存预算拒绝）；**127 没装或程序缺失**（含程序文件不在）。**124 超时**、**125 超内存看门狗**仅 `cli_run` 那条路报（命令行直跑 / shell 函数 / `zc-tool run` 有启动前预算检查，超预算报 126，但没有运行期看门狗）。`cli_run` 里给只有一个入口的 `pandoc` 乱传 `program` 会报 127。Pandoc 自己的退出码：**0 成功，非 0 时看 stderr**——第一行 `pandoc: …`（选项不认识、找不到输入、格式写错、读不了的文件都在这里）照原文处理；stderr 是 `zc-tool` 或入口的中文提示时才是被入口层拦下，不要只凭数字猜含义。

五条硬规矩：

1. **输入和输出都在当前工作区里**；输出目录要先建好（Pandoc 不会替你建目录）。文件名不要带空白，不要以 `-` 开头。
2. **不要把大结果打到标准输出**：`cli_run` 的 stdout、stderr 各截断 **200 KB**，结果一律 `-o` 写文件；默认超时 **120 秒**、最长 **600 秒**，大文档把 `timeoutMs` 设大。
3. **格式以 `pandoc --list-input-formats` / `--list-output-formats` 为准**，不要凭记忆猜；输入格式一般靠扩展名自动认（Markdown 认 Pandoc 扩展写法，GitHub 风格写 `-f gfm`；扩展名不是 `.md` 的文本如 OCR 出的 `.txt` 明写 `-f markdown`）。**Pandoc 没有 xlsx writer，不能 `-o 输出.xlsx`**；要 `.xlsx` 用内置 `python_run` 的 openpyxl / pandas 或内置表格工具生成，再用 `xlsx_lint` / `read_document` 核对。
4. **资源路径相对工作区根目录**（Pandoc 以工作区为当前目录）：`![](assets/a.png)`、`--reference-doc=templates/ref.docx`、`--lua-filter=filters/my.lua` 都按工作区里的相对路径写。
5. **docx 默认样式已经带中文字体**（附件改过的 `styles.xml`，13 处 `rFonts` 补了 `w:eastAsia="宋体"`），直接 `-o 输出.docx` 即可；用户给了模板 `.docx` 先放进工作区再用 `--reference-doc=工作区里的路径`，模板字体要常见（宋体 / 微软雅黑 / 仿宋 / Calibri 这类），否则 `docx_lint` 会提示。

---

## 三、做不到的事、权限真相与依赖边界（别绕）

1. **不能直接出 PDF**（`pandoc 输入.md -o 输出.pdf`）：Pandoc 要靠外部 PDF 引擎（`xelatex` 等），它调不到 LaTeX（外置）——工具进程里没有那个 PATH、窄权限读不到 LaTeX 的目录和项目依赖、裸 `xelatex` 也不会做 `latex build` 的首次解包和格式生成。前期探针里 `--pdf-engine=xelatex` 直接失败（退出码 47）。要可选文字的 PDF 走第四节的两段式；**不要**想办法绕（不放宽 PATH / 权限、不给它设 `runtime: latex`、不把 `--pdf-engine` 指向别的程序）。
2. **禁止外部 JSON filter（`--filter`）**：`--filter` 指定外部程序、要由 Pandoc 起外部子进程执行；它和下面第 4 条的 `os.execute` / `io.popen` / `pandoc.pipe` 在本工具链**全部禁用**——**行为不保证、可能直接失败**，即使子进程能起来也不继承 Pandoc 的 glibc 窄权限（工具进程 `PATH` 虽含 `<App>/files/bin:/system/bin:/system/xbin`，PATH 可见也不等于跨 bionic/glibc 或权限能直接调）。要改内容只用纯进程内 Lua AST filter（`--lua-filter`，规则见第 4 条），或者转成 Markdown 后由你直接改 / 走工作区模型转递；**不要传 `--filter`**。
3. **调不了别的外置工具、也不自动安装任何依赖**：OCR（外置）/ ImageMagick（外置）/ 外置 Python / LaTeX（外置）Pandoc 一个都调不到（跨工具：PATH 可见不等于跨 bionic/glibc 或权限都能直接调，窄权限也读不到别的工具目录和项目依赖）。**模型也没有安装工具、开关工具、装宏包或自动 `pip install` 的权力**；用户没装或没开某个工具时，按下面第 6 条找不依赖它的替代路径，做不到就直说，**不自动下载安装、不主动劝装**。
4. **Lua filter 只准进程内 AST；外部子进程接口全部禁用**：
   - **进程内**：`--lua-filter=filters/my.lua` 跑在 Pandoc 自带的 Lua 5.4（`liblua5.4.so.0`）里、就在 Pandoc 进程内，不另起 Lua 解释器。Lua 脚本里 `io.open` / `os.remove` 这类直接文件调用走 Pandoc 进程的 glibc libc 门口，受 `libzcguard31.so` 的窄权限约束（其中 `os.remove` 调 libc `remove()`，原生护栏已包装 `remove` 按与 `unlink` / `rmdir` 一致的写操作 `judge` 判定，范围外删除会被 `EACCES` 拒绝、文件保留）：读写只到当前工作区、工具家与 `/dev`（Pandoc 没有专属依赖子目录），工具程序目录（含数据目录）只读，Download / 别的项目 / 秘密目录读不到（护栏在 libc 门口判真实路径，挡误操作和一般绕法，不是防蓄意内核级绕过的沙箱）。
   - **Lua 环境自带外部进程入口，但本工具链全部禁用**：Lua 标准库有 `os.execute`、`io.popen`，Pandoc Lua API 提供 `pandoc.pipe`，命令行还有外部 `--filter`——这四类都会尝试拉起外部子进程，**在本工具链一律禁用**（这是**模型使用规则**，**代码没有硬阻断**：Pandoc 本体未为此打补丁、启动器也不拦 `--filter` 参数）；`package` 库的 `require` / `package.loadlib` 还可能尝试加载原生 C 模块（外部 C 模块同样禁用）。
   - **子进程行为不保证、可能直接失败；若违规拉起 bionic 子进程则是顶层护栏范围而非窄权限**：Pandoc 的 glibc 2.41 `libc.so.6` **编译字符串**里的 shell 路径是 `/bin/sh`，而项目历史文档明确**安卓没有 `/bin/sh`**（安卓 shell 在 `/system/bin/sh`），`guard.c` / `glibc-shim.c` 没有 `/bin/sh` 的**路径重写**；`os.execute` / `io.popen` 依赖这条 libc shell 路径，`pandoc.pipe` 与外部 `--filter` 则按 PATH/路径尝试执行外部程序，还受跨 bionic/glibc 与启动器核对限制。这条子进程链在 Pandoc 下**未做真机实测**：**既不保证能成功拉起 bionic（安卓）子进程，也不武断保证一定失败**。**若违规调用真的拉起了 bionic（安卓）子进程**，它的权限是**顶层护栏范围**（`guard.c` 给 bionic 子进程换安卓版 `libzcguard.so`、按 `guard-rules.json` 顶层规则判：能触及 App 目录内非保护区域与**其他 App 项目**，并按「文件访问范围」设置含 `Download`（`downloads` 档）或整个存储（`storage` 档读写 `/`）；秘密目录如工具家/凭据/偏好/数据库、受保护目录写入、命令底线与 seccomp 等通用规则仍在），**不继承 Pandoc 的 glibc 窄权限**（`libzcguard31.so` 的窄规则只约束 glibc 主进程）。因此**绝不能把 Pandoc 主进程窄权限当成安全边界、指望它兜住违规子进程**，更不能拿这些禁用接口去读窄权限外的文件。
   - **Lua filter 的硬纪律**：只用**你自己刚写进当前工作区**的明确 `.lua` 文件（`--lua-filter=filters/my.lua` 这类相对路径），只做**进程内纯 Pandoc AST / 文本变换**；**禁用 `os.execute` / `io.popen` / `pandoc.pipe` 与外部 `--filter`，不加载外部 C 模块**。文件输入优先由 Pandoc 命令行读入，filter 内确需读写文件只用 `io.open` 访问当前工作区内本次任务明确的文件（受窄权限约束），删临时文件只用 `os.remove` 删工作区内自己创建的文件；绝不跑来路不明的 `.lua`——**需要外部处理一律由模型分步做、走工作区模型转递**。
5. **Pandoc 加载 `.so` 的事实与 `cc` 边界**：「Pandoc 命令行本身不加载 `.so`」是错的——Pandoc **本身就是动态链接 ELF**，启动时由 glibc 加载器 `ld-2.41.so` 加载 `DT_NEEDED` 的共享库：`libm.so.6`、`libz.so.1`、`libyaml-0.so.2`、`liblua5.4.so.0`、`libgmp.so.10`、`libc.so.6`、`libffi.so.8`、`libnuma.so.1`（其中 `libyaml`/`liblua5.4`/`libgmp`/`libffi`/`libnuma` 5 个在工具 `lib/` 里，`libc`/`libm`/`libz` 由引擎 `glibc241` 提供）。运行期 Lua 的 `require` / `package.loadlib` 也可以尝试 `dlopen` C 扩展 `.so`（能否加载成功受文件权限与系统链接器限制，但绝不能声称它不加载 `.so`）。`cc` 用不上的真正原因是：**Pandoc 没带 C 开发头**（清单 `cc.headers: []`、`unavailable` 写明不支持 `cc`，`builds: false`）——`zc-tool cc pandoc` 在已启用且参数合规时报 **127**（编不了扩展），工具被停用报 **126**，`zc-tool cc` 用法错报 **125**。文档转换也不要去编 C 扩展给 Pandoc 用。
6. **与内置 / 外置 Python、OCR、ImageMagick 的工作区转递（不自动装依赖）**：
   - **总原则**：每个工具都由**你在自己的步骤里**调用（内置工具直接调工具；外置工具用 `cli_run` / shell 函数 / `zc-tool run`），中间产物写**当前工作区**（建议 `.zcode/artifacts/handoff/`）。**不要**用 `$TMPDIR`（App 缓存，外置工具没权限）、工具家（模型读写不到）或 Download（Pandoc 窄权限读不到）交接；用完把你在工作区建的临时中间文件清掉。目标工具没装或开关关着时如实说明或换不依赖它的做法，**不自动安装、不主动劝装**。
   - **OCR → Pandoc**（需 OCR（外置）和外置 Python 都已装并开启，用法以 `cli-ocr` 为准）：
     - OCR 只吃图片；输入是 PDF 扫描页时，要工作区 PNG 优先让模型在自己的 shell 里跑内置 `pdftoppm`（如先 `mkdir -p .zcode/artifacts/handoff`，再 `pdftoppm -png -r 150 -f 页码 -l 页码 输入.pdf .zcode/artifacts/handoff/page`）存成工作区 PNG；已经用 `document_screenshot` 截出的 PNG 也可直接用，普通 PDF 栅格化优先 `pdftoppm`、不要专门走 ImageMagick（`pdftoppm` 是内置 bionic 命令、不在 `zc-tool builtin` 名单——外置工具进程里 `zc-tool builtin pdftoppm` 返回 126，必须由模型在 shell 里跑再交接工作区 PNG；单次最多 50 页、DPI≤600；PS / EPS 或复杂后处理才在已装并开启时按 `cli-imagemagick`）。
     - 跑 `cli_run`：`{ "name": "ocr", "args": ["assets/scan.png", "--output", ".zcode/artifacts/handoff/ocr.txt"], "timeoutMs": 120000 }`（或 shell 函数 `ocr assets/scan.png --output .zcode/artifacts/handoff/ocr.txt`）。OCR 首次项目运行会离线解包 `ocr-site` 项目依赖，耗时较长把 `timeoutMs` 设够；识别结果落在工作区 `.txt`。
     - 模型把 `.txt` 里的文字整理成干净的 Markdown（修段落、加标题，存成 `.zcode/artifacts/handoff/ocr.md`），再交给 Pandoc：`pandoc .zcode/artifacts/handoff/ocr.md -o .zcode/artifacts/pandoc/ocr.docx`（或 `-f markdown` 读 `.txt`）。之后按第一节链回读 / lint。
     - OCR 未装/未开：如实说扫描图里的文字目前识别不了，或请用户提供文字稿，不要自己装 OCR。
   - **ImageMagick → Pandoc**（需 ImageMagick（外置）已装并开启，按 `cli-imagemagick`）：**SVG 先转 PNG**（docx / pptx 嵌入 SVG 不保险，LaTeX 载荷路线也不支持 SVG），TIFF / RAW 等也先转 PNG。shell 主函数是 `imagemagick`（写 `imagemagick convert assets/a.svg assets/a.png`，或用映射 shell 函数 `convert assets/a.svg assets/a.png`）；用 `cli_run` 时主入口写 `name: "imagemagick"` 且**不传 `program`**：`{ "name": "imagemagick", "args": ["convert", "assets/a.svg", "assets/a.png"], "timeoutMs": 300000 }`，映射入口则传 `program: "convert"` 且 `args` 不再带子命令名：`{ "name": "imagemagick", "program": "convert", "args": ["assets/a.svg", "assets/a.png"], "timeoutMs": 300000 }`。转成工作区 PNG 后在 Markdown 写 `![](assets/a.png)` 交 Pandoc。普通 PDF 不优先走 ImageMagick / Ghostscript（只接 PS / EPS 和已转出页面图的复杂后处理）。ImageMagick 未装/未开时常规图片先看内置 `media` 工具，做不到的如实说，**不自动安装 ImageMagick**。
   - **Python ↔ Pandoc**（内置 `python_run` 或已装并开启的外置 Python `python`，分别见 `python-run` / `cli-python`）：
     - 进 Pandoc 前：内置 `python_run`（日常小活首选，自带 pandas / openpyxl / Pillow / PyYAML 等，以 `python-run` 技能说明为准）在工作区把 CSV / JSON / Excel 数据清洗、汇总成 `summary.md` 或表格，再由 Pandoc 转 docx / html：`pandoc summary.md -o summary.docx`。
     - 出 Pandoc 后：Pandoc 把 docx / epub 转成 Markdown（`-t gfm`）落到工作区后，再用内置 `python_run` 做文本统计、批量改表格等后处理，结果仍写回工作区。**禁止**让 Pandoc 通过外部 `--filter` 或 Lua 子进程接口（`os.execute` / `io.popen` / `pandoc.pipe`）去调 Python。
     - 外置 Python 只有已装并开启时才用（`cli_run` `{ "name": "python", "args": ["script.py"], "timeoutMs": 300000 }`），且**只用它当前已有的库**——这条工作链绝不顺手 `pip install` 新包（内置 `python_run` 也没有 pip）。现有库做不到就如实说。
   - **内置 `yq`**：处理 YAML / JSON / XML / CSV 数据时可由你在模型 shell 里调内置 `yq`（内置命令，不占 17 个外置工具名额，不在 `builtin` 白名单里）在工作区转换数据文件，再交给 Pandoc；同样走工作区文件交接。
7. **不用 `pypandoc`、不用静态 musl 版**：不要在外置 Python 里装 `pypandoc` 或自己找 `pandoc`——它要么去下载官方静态 musl 版（静态链接程序在这台手机上跑不了，护栏只放行 glibc 版），要么找不到 Pandoc 的目录。要转换就用 `pandoc` 入口，产物落工作区再交给 Python。
8. **`pandoc server` 没编译，也进不了 `cli_serve`**：本包编译特性是 `Features: -server +lua`，没有 `pandoc server` 子命令；`cli_serve` 也只支持 `php` / `python`。不要用 `cli_run` 跑常驻进程，也不要 `nohup`。
9. **网络**：Pandoc 自己几乎不联网（把网址当输入、`--embed-resources` 抓远程图等特例除外）；要读网页用内置浏览器或 curl（外置）。抓远程资源时证书照常校验（启动器已通过 `SSL_CERT_FILE` / `REQUESTS_CA_BUNDLE` 提供引擎内置 CA 根证书包 `cli-certs/cacert.pem`），**严禁 `--no-check-certificate` 关闭证书校验**。
10. **离线看 HTML 里的公式**：HTML 输出默认用 MathJax（联网加载脚本）；离线看加 `--mathml`，远程插图要离线单文件看用 `--embed-resources`。本地 HTML 里带 ES module `import` 的脚本会被本地跨域规则拦（见 `zcode-browser`），普通静态单文件 HTML 用 `browser_open` 直接开即可。
11. **没有档位**：它只有开关。内置文档工具办得了的（读、写、自检 Office 文件）不要主动绕去用 Pandoc；用户点名要用 Pandoc 时照办。

---

## 四、可选文字的中文 PDF：两段式（Pandoc 出 `.tex`，LaTeX（外置）编译）

前提：用户**已经装好并开启**「Pandoc（外置）」和「LaTeX（外置）」（LaTeX 在「Python（外置）」卡片下，也要装好并开启外置 Python）；没装或没开就如实说这条可选文字 PDF 路径现在走不了，**不要主动劝装、不要自动安装**。两步各自是独立工具，由你分步调用，中间只交接工作区里的 `.tex`：

```bash
# 1) 先建输出目录；Pandoc 生成 LaTeX 源：-s 整篇、--template=zcode、语言 zh-Hans、显式 Fandol 主字体（不写 -V CJKmainfont 时模板默认也是它）
mkdir -p .zcode/artifacts/pandoc
pandoc 输入.md -s --template=zcode -V CJKmainfont=FandolSong-Regular.otf -M lang=zh-Hans -o .zcode/artifacts/pandoc/输出.tex

# 2) LaTeX（外置）编译（用的是 XeLaTeX；-o 与 --outdir 只接受工作区里的路径）
latex build .zcode/artifacts/pandoc/输出.tex -o .zcode/artifacts/pandoc/输出.pdf
```

用 `cli_run` 分步调用（不依赖 shell 函数）：

```json
{ "name": "pandoc", "args": ["输入.md", "-s", "--template=zcode", "-V", "CJKmainfont=FandolSong-Regular.otf", "-M", "lang=zh-Hans", "-o", ".zcode/artifacts/pandoc/输出.tex"], "timeoutMs": 300000 }
{ "name": "latex", "args": ["build", ".zcode/artifacts/pandoc/输出.tex", "-o", ".zcode/artifacts/pandoc/输出.pdf"], "timeoutMs": 600000 }
```

- **CJKmainfont 默认值（已改准）**：`zcode` 模板在 **XeLaTeX（`latex build` 用的引擎）下默认 `CJKmainfont=FandolSong-Regular.otf`**（`BoldFont=FandolSong-Bold.otf,ItalicFont=FandolKai-Regular.otf,BoldItalicFont=FandolSong-Bold.otf`），默认 `CJKsansfont` 是 `FandolHei-Regular.otf`（配 `FandolHei-Bold.otf`），默认 `CJKmonofont` 是 `FandolFang-Regular.otf`（伪粗伪斜）。所以**只写 `--template=zcode` 不传 `-V CJKmainfont` 也会排中文**；显式写 `-V CJKmainfont=FandolSong-Regular.otf` 与前期真机实测过的命令一致（上面推荐命令保留了它）。想换主字体只能换成载荷里有的 Fandol 字体文件名；**不要自己另传** `CJKsansfont` / `CJKmonofont`，也不要写手机系统字体名（手机里没有）。LuaLaTeX 分支没设默认主字体，但 `latex build` 固定走 XeLaTeX，不走 LuaLaTeX。
- **为什么必须 `--template=zcode`（默认模板硬断点是 `lmodern`）**：默认模板（`default.latex`）在没给 `fontfamily` 时写死 `\usepackage{lmodern}`，现有 LaTeX 载荷**没有 `lmodern.sty`**，编译必停在 `File lmodern.sty not found`。`upquote` 和 `xurl` 在默认模板里本来就是 `\IfFileExists`（没有自动跳过）；`selnolig` 在 `\ifLuaTeX` 里只有 LuaLaTeX 引——所以默认模板在 XeLaTeX 下的硬断点只有 `lmodern`。
- **`zcode` 模板只去 `lmodern` + 配 Fandol 默认字体，不是「缺包全改 `\IfFileExists`」**：除了第八节列的这几处模板改动，**模板里其他 `\usepackage` 一个都没改成 `\IfFileExists`**，正文 / 表格 / 参数一旦触发载荷里没有的宏包，照样在 `latex build` 时报 `File ….sty not found`。
- **中文语言用 `-M lang=zh-Hans`（或 YAML 头写 `lang: zh-Hans`），不要写 `lang=zh-CN`**：`zh-Hans` 命中 pandoc-data 的 `translations/zh-Hans.yaml`；`lang=zh-CN` 会让 Pandoc 找不存在的 `translations/zh.yaml`，stderr 冒出 `Could not load translations` 提示。
- **两段式明确缺宏包的写法（`zcode` 模板拦不住）**：
  - **删除线 `~~…~~`**：模板在 XeLaTeX 分支会引 `\usepackage{soul}`，载荷**缺 `soul.sty`**。生成前去掉 `~~…~~`，或用 `-f markdown-strikeout` 让 `~~` 当普通字符排（不会有删除线效果）。
  - **带底色的 `--highlight-style`**（如 `tango`）：会生成 `\usepackage{framed}` 与 `Shaded` 环境，载荷**缺 `framed.sty`**。**代码块默认高亮（不传 `--highlight-style`）/ 无底色样式可用**，或加 `--no-highlight`。
  - **HTML 表格里的 `rowspan`**：会让模板引 `\usepackage{multirow}`，载荷**缺 `multirow.sty`**。转 LaTeX 前先去掉 `rowspan` 改成普通行列表（`longtable` / `booktabs` / `array` 载荷里有）。
- **LaTeX（外置）自身的限制照样适用**（`cli-latex`）：没有 tikz / tcolorbox / enumitem / biblatex 等，不能 `\write18`（`latex build` 固定带 `-no-shell-escape`），不要调 `pdflatex` / `lualatex` / `bibtex`，参考文献手写 `\begin{thebibliography}`。插图路径相对**工作区根目录**（Pandoc 和 `latex build` 都以工作区根目录为当前目录）；图用 PNG / JPG / PDF，SVG 先转 PNG。
- **首次编译与退出码**：`latex build` 首次在项目里离线解包项目依赖 `latex-texmf`（约 87 MB / 6,241 个 TeX 文件）并生成 `xelatex.fmt`，第一次慢，给足 `timeoutMs`（最长 `600000`）。`latex` 入口自身：**路径 / 用法不合规（找不到 `.tex`、路径越出工作区、文件名不合规）退出码是 2，真正的编译 / 运行错误退出码是 1**（stderr 只带 `.log` 尾部约 40 行）——和 Pandoc 自己的退出码不一样，看 stderr 文本判断。
- **产物位置**：不给 `-o` 时 PDF 在 `.zcode/artifacts/latex/<文件名>.pdf`；给了 `-o` 必须是工作区内的路径。`.tex` 放 `.zcode/artifacts/pandoc/` 方便查找。
- **做好后怎么核对（关键）**：
  1. **文字层用默认模式回读**：`read_document(path=".zcode/artifacts/pandoc/输出.pdf", pages="1-10")`（`zcode-documents` 服务；默认 `mode="auto"` 抽文本层，能读出中文正文才说明文字可选）。**绝不用 `mode="outline"` 来确认文字可选——PDF 的 `outline` 只返回 `[pdf] 共 N 页` 页数，一行字都不抽！**（`outline` 看总页数可以，但确认文字层必须读默认模式的正文；PDF 默认一次只读前 10 页，后面的页用 `pages` 指定。）
  2. **版面核对**：要工作区里多页预览 PNG（或交给别的工具接着处理）优先让模型在自己的 shell 里用内置 `pdftoppm`（先 `mkdir -p .zcode/artifacts/poppler`，再 `pdftoppm -png -r 120 -f 1 -l 10 .zcode/artifacts/pandoc/输出.pdf .zcode/artifacts/poppler/preview`；内置 bionic 命令、不在 `zc-tool builtin` 名单），再把生成的 PNG 路径交给后续工具；要把单页图直接随结果发给你看，用 `document_screenshot`（`zcode-browser` 服务）`path` + `page` 挑关键页看插图、表格、公式有没有错位或空白。

---

## 五、权限、内存、数据目录、模板位置和临时文件

- **窄权限（指 Pandoc 主进程本身；外部子进程接口已禁用，见第三节第 2、4 条）**：只能读写当前工作区、工具自己的家（`files/cli-home/pandoc`）、`/dev`；工具家对模型是秘密目录，**模型读写都不许**。只读自己的程序目录（含 `usr/share/pandoc/data`，对 Pandoc 也**只读**）、配套 glibc 2.41 运行库、CA 证书目录（`cli-certs`）和系统只读目录。它**没有专属依赖子目录**，`builds: false`（自身不带编译器、不编译扩展）。**即使开了「整个存储」，Pandoc 主进程仍走窄规则**；不要让 Pandoc 主进程直接读写 Download；输入先由模型搬进工作区，白名单内最终成品用 `present_file` 出卡，其它格式直接给路径。通用规则见 `cli`。另：**时区**清单声明了 `systemTimezone: true`（跟设备时区走：启动器设 `TZ` 并把引擎目录的时区库交给 `TZDIR`，窄权限只读放行该时区库目录），Lua `os.date` 与日期排版按设备本地时间，不是固定 UTC（`PANDOC_DEFAULT_DATA_DIR` 等常量也都不是环境变量）。
- **数据目录（重定向）**：Debian 编的 Pandoc 把默认数据目录写死成 `/usr/share/pandoc/data`；清单的 `redirect` 让启动器通过垫片 `ZC_PATH_REDIRECT` 把 `/usr/share/pandoc` 前缀重定向到工具目录里的 `usr/share/pandoc`（护栏按原始路径判，实际读的是工具目录里只读的数据）。**真实 DOCX 已证明必须靠 `redirect`，单靠 `--data-dir` 替代不了**（`--data-dir` 只改用户数据目录，不替代默认数据目录的重定向；`PANDOC_DEFAULT_DATA_DIR` / 别名 `PANDOC_DATA_DIR` 只是 JS 默认数据目录路径常量，**不是环境变量名**，设同名环境变量不会被 Pandoc 当默认数据目录读）。**不要自己加 `--data-dir` 指到别处**。
- **用户自己的模板 / 参数文件 / CSL / defaults 放哪（重要更正）**：
  - **放当前工作区里的明确路径**（例如工作区下的 `templates/`、`defaults/`、`filters/` 目录），用**显式路径参数**传给 Pandoc。先把用户给的文件（若在 Download 或别处）由你搬进工作区对应目录，再按下面写法传：
    - 自定义 LaTeX 模板：`--template=./templates/my.latex`（写带 `./` 和扩展名的工作区相对文件路径或工作区内绝对路径，Pandoc 按存在的模板文件读；而 `--template=zcode` 这种不带 `./` 的裸名字才是去数据目录 `templates/zcode.latex` 找内置模板）
    - Word 参考样式：`--reference-doc=templates/ref.docx`
    - 文献引用样式：`--csl=templates/ref.csl`
    - 元数据文件：`--metadata-file=templates/meta.yaml`
    - 默认参数文件：`--defaults=defaults/pandoc.yaml`
    - Lua filter：`--lua-filter=filters/my.lua`（内容规则见第三节第 4 条）
  - **绝对不要**让用户模板放工具家（`files/cli-home/pandoc` 或 `pandoc --version` 里打印的 `User data directory`）——那里模型读写都被护栏拒，模型根本放不进去、也没法替用户维护；也不要让用户或模型往工具安装目录 `files/cli/pandoc/usr/share/pandoc/data` 塞自定义模板（工具目录只读且重装会被覆盖）。留在工作区里，随项目保存、模型能读能改、重装 Pandoc 也不丢。
- **内存**：启动前预留 **512 MB**（后台内存预算不够时退出码 **126**，命令行直跑、`cli_run`、`zc-tool run` 三条路都查）；运行期看门狗 **3 GB**（退出码 **125**，stderr 写明超内存）**只在 `cli_run` 那条路有**——它每秒查一次进程组的 RSS；命令行直跑和 `zc-tool run` 只有启动前预算检查，没有运行期看门狗。真机实测 6.6 MB 的 Markdown 转 DOCX 峰值约 1.29 GiB——**一次只跑一个大活**：别和 LaTeX 编译、OCR、媒体重活、Python / R / Octave 大计算同时跑，同时开两个大活会互相挤（预算不够 126，超 3 GB 看门狗 125）。几十 MB 的先按章节拆开分批转。
- **临时文件与 HOME / TMPDIR 禁区**：Pandoc 进程的 `HOME` 指到工具家（`files/cli-home/pandoc`）、`TMPDIR` 指到工具家 `tmp/`——Pandoc 主进程自己往里写内部临时文件是正常的，但**工具家模型读写不到**；Lua filter 若往 `os.getenv("HOME")` 写缓存，即使主进程能写，模型和后续工具也读不到。**模型交接、用户模板、脚本输出一律放当前工作区**（建议 `.zcode/artifacts/`），不要依赖模型 shell 的 `$TMPDIR`（那是 App 缓存，Pandoc 窄权限也读不到），用完把工作区里的临时文件删掉；工具家 `tmp/` 里进程遗留的文件不用管、不要让用户去翻 App 私有目录清理。模型写不进 `HOME`/`TMPDIR` 时改工作区路径，不要放宽权限；Lua 里也不要写 `$HOME` 缓存或起子进程（子进程接口已禁用）。
- **普通重装（不更新、不修复附件）**：所有 CLI 的版本与附件都钉死，没有“更新”或“附件修复”概念。同版本重复安装保持 `already`，不重新下载、不覆盖模板/附件；需要当前钉死的 support 时，由用户先卸载再重新安装。安装/卸载保留工作区文件，卸载会按原规则删除工具自己的程序目录与工具家。
- **内置 `builtin` 命令**：Pandoc 转换本身用不上 `builtin`（`make` / `git` / `node` / `jq` / `rg` / `tree` / `patch` / `zip` / `xz` / `7zz` 这十个只在工具子进程显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …` 时才给调用，且它们跑的是整机护栏、白名单不是隔离）。第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的命令（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）一律走**模型转递**（在模型自己的命令行里跑完、把输出放回工作区），不要直接调名字、也不要用 `builtin`。通用 `builtin` 与模型转递规则见 `cli` 技能（本工具的转换不依赖它们）。

**中文字体和 lint 提示怎么处理**：

- `docx_lint` 的「必须改」（`must`）要清零；「建议改」（`should`）里的 **「有 N 个标题但没有目录（TOC 域）：长文档建议加目录」是建议、不是故障**——长文档可以给 Pandoc 加 `--toc`（Word 里打开后更新域才出条目，WPS 这类可能要手动更新），不加就如实说是建议。
- 提示「字体声明没写东亚字体」或「用了多数电脑上没有的字体」：说明用了自己的 `--reference-doc` 模板，模板里的字体要换成常见的、东亚字体要写上（宋体 / 微软雅黑 / 仿宋这类）；默认样式已补 13 处 `w:eastAsia="宋体"`，不会报这两条（`docx_lint` 只从 `<w:rFonts>` 属性取字体名，不会把 `<w:lang w:eastAsia="zh-Hans">` 的语言代码误报成字体）。
- `pptx_lint` 查每一页的字体：Pandoc 出的 pptx 是「能打开、能改」的底稿，版面和字体讲究的演示文稿用内置 PPT 工具重做。
- HTML / EPUB 里的中文由看它的那一边负责（内置浏览器、阅读器），Pandoc 这边不嵌字体。

---

## 六、真实组合链速查（照这条顺序一步步做，都在工作区交接）

1. **Markdown → DOCX → 自检 / 回读 / 截图 / 图片型 PDF**：
   - 模型先确保源文件在工作区，跑 `mkdir -p .zcode/artifacts/pandoc`。
   - `cli_run` 跑 `pandoc`：`{"name":"pandoc","args":["report.md","--toc","-o",".zcode/artifacts/pandoc/report.docx"],"timeoutMs":300000}`。
   - `docx_lint`（`zcode-documents`）：`must` 清零；TOC 建议项按上面说明处理。
   - `read_document`（`zcode-documents`）：`path=".zcode/artifacts/pandoc/report.docx"`，默认模式读正文与表格（不是 `outline`）核对内容完整。
   - `document_screenshot`（`zcode-browser`）：`path` + `page`（如 `1`）挑封面 / 表格页看版面。**注意 Pandoc 出的 DOCX 默认没有分页标记**，`document_screenshot` / `document_pdf` 按分页标记切页时**长文可能整篇算一页**（显示 1 页不等于全文只有 1 页，正文核对靠 `read_document`）。
   - 要图片型 PDF 再调 `document_pdf`（`zcode-browser`）：`path` 同上（可选 `pages` 分段，最多 200 页 / 单次 150 秒），产物在 `.zcode/artifacts/<会话ID>/`，每页一张图、文字不可选。
2. **Markdown / HTML / docx → `.tex` → LaTeX → 可选文字 PDF → 回读**：照第四节的两步 JSON 依次 `cli_run`（`pandoc` 出 `.tex` → `latex build` 出 PDF），完成后用 `read_document` **默认模式**（`pages` 分段）读回 PDF 文字层，再 `document_screenshot` 挑页看版面。
3. **OCR / ImageMagick / Python（内置或外置）→ 工作区 → Pandoc**：照第三节第 6 条各自单独调用（OCR 出 `.txt` 整理成 `.md`、ImageMagick `imagemagick convert` 出 `.png`、Python 出汇总 `.md`），中间文件全部落当前工作区，最后一步才调 `pandoc`；哪一环工具没装/没开就换不依赖它的路线或如实告诉用户，**绝不自动安装依赖**。

---

## 七、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126（提示已停用） | 用户关了「Pandoc（外置）」开关（LaTeX 报 126 还可能是外置 Python 或 LaTeX 被关/没装） | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过、不要自动安装** |
| 退出码 126，stderr 有「内存不够，不启动」 | 后台内存预算不够（Pandoc 启动前预留 512 MB） | 把原文告诉用户；说明建议 8 GB 内存及以上、长文档建议 12 GB；等其他重任务结束再试，或把文档拆小 |
| 退出码 127（没装 / 程序缺失类提示） | 没装、程序文件不在；或 `cli_run` 给只有一个入口的 `pandoc` 传了 `program` | `pandoc` 只有一个入口，不给 `program`；没装告知去「设置 → CLI」安装（不主动劝装），程序文件不在请用户在「设置 → CLI」删掉重装 |
| 退出码 125，stderr 说超内存（`cli_run` 的 3 GB 看门狗） | 文档太大，内存峰值超了 3 GB（命令行直跑没有看门狗） | 按章节拆成小文件分批转；不要在后台留进程；如实说明这篇太大 |
| 命令超时（124 / 超过 `timeoutMs`） | 大文档，或 `latex build` 首次解包 `latex-texmf` 还没完 | Pandoc 调大 `timeoutMs`（上限 `600000`）、结果一律 `-o` 写文件、拆小分步做；`latex build` 首次解包给足 600 秒再重试 |
| `pandoc: ... Unknown input format` / `Unknown output format` / `--xxx` 不认识 | 扩展名或选项写错 | 用 `--list-input-formats` / `--list-output-formats` 和 `--help` 核对，`-f` / `-t` 明写格式；不要反复试同一串参数 |
| `pandoc: 输入.md: openBinaryFile: does not exist` / `Permission denied` | 文件在 Download / 别的项目，或路径不对 | 请用户先把文件放进工作区（或让模型用文件工具搬进来）；路径改成工作区内相对路径；不要绕护栏，也不要用 Lua `os.execute` / `io.popen` / `pandoc.pipe` 或外部 `--filter` 去偷读或绕路（这些接口本工具链全部禁用，行为不保证且子进程不继承窄权限） |
| `pandoc: 输出.docx: openBinaryFile: ... No such file or directory` | 输出目录还没建 | 先建好输出目录（如 `mkdir -p .zcode/artifacts/pandoc`）再跑 |
| `--template=./templates/my.latex` 报模板找不到 / 读取失败 | 模板不在当前工作区、或放进了工具家/数据目录，或把路径写成了裸名字 | 模板放当前工作区 `templates/` 下，用 `./templates/my.latex` 这类显式相对文件路径；不要放进工具家或加 `--data-dir` |
| Lua filter 报错 / 读取工作区外文件失败 / 调子进程接口报错或行为异常 | filter 试图读写窄权限外路径，或用了已禁用的 `os.execute` / `io.popen` / `pandoc.pipe` / 外部 `--filter`（行为不保证、可能直接失败） | 改成纯进程内 AST / 文本转换的 `--lua-filter`（文件输入由 Pandoc 读入或只用工作区 `io.open`）；外部处理由模型分步做、走工作区模型转递；不要重试子进程接口或拿它绕护栏 |
| `--pdf-engine=…` 失败（退出码 47 一类）/ `-o 输出.pdf` 报错 | Pandoc 调不到 PDF 引擎 | 如实说不能直接出 PDF；按第四节走两段式（需已装并开启 LaTeX（外置）和外置 Python），只要图片型 PDF 就用内置 `document_pdf` |
| 退出码 125，stderr 是用法提示（不是超内存） | `zc-tool` / 入口用法错（如 `run` 后面没带工具名） | 按正确写法 `pandoc <参数…>` 或 `"$ZCODE_NATIVE_DIR/libzctool.so" run pandoc <参数…>` 重跑 |
| `latex build` 退出码 2 | `.tex` 或 `-o` 路径不合规（不在当前工作区、目录/文件名不合规、参数写错） | 把 `.tex` 和 `-o` 都改成当前工作区里的干净相对路径（先确认第一步已生成该 `.tex`），用法细节以 `cli-latex` 为准 |
| `latex build` 退出码 1，`File lmodern.sty not found` | 第一步没用 `--template=zcode`（用了默认模板） | 第一步补 `--template=zcode` 重新生成 `.tex` 再编译 |
| `latex build` 退出码 1，`File soul.sty` / `framed.sty` / `multirow.sty`（或别的 `.sty`）`not found` | 源文有删除线（缺 `soul.sty`）、带底色 highlight-style 如 `tango`（缺 `framed.sty`）、HTML 表格有 `rowspan`（缺 `multirow.sty`），或触发 `cli-latex` 载荷外宏包 | 按第四节改掉后重新生成 `.tex`（代码块默认高亮/无底色可用）；不要试图联网装宏包，也不要以为 `zcode` 模板什么包都能编 |
| 生成的 PDF 中文空白 / xeCJK 字体报错 | 传了不存在的系统字体名给 `CJKmainfont` 等，或模板没用 `zcode` | 用默认 `--template=zcode`（模板默认 `CJKmainfont=FandolSong-Regular.otf`）或显式 `-V CJKmainfont=FandolSong-Regular.otf`；只用 Fandol 一族字体文件名，不要写手机系统字体名；默认分支仍异常时把 stderr 如实告诉用户 |
| `read_document` 读 PDF 返回只有 `[pdf] 共 N 页`、没有正文 | 调用传了 `mode="outline"`——PDF 的 outline 只报页数、不抽文字 | 去掉 `mode="outline"`，用默认 `mode="auto"`（配 `pages` 分段）读文字层；没文字层的页再用 `document_screenshot` 看 |
| `document_pdf` / `document_screenshot` 报格式不支持或找不到路径 | 传了 HTML / ODT / EPUB / Markdown / doc / ppt，或路径不在这两个工具专属的固定四根内（如 `$TMPDIR`、工具家、App 主目录） | 格式不对的按第一节换工具（ODT/EPUB 用 `read_document`，HTML 用 `browser_open`）；这两个工具要读的文件放回当前工作区再传路径 |
| `browser_pdf` 报错 / `truncated: true` / PDF 文字选不中 | 用户正看着自己的标签（报错）、页面超约 30 屏（截断），或期望可选文字（它是图片型 PDF） | 如实说明图片型、前台与用户标签冲突和截断边界；要完整可选文字走第四节两段式（源是 Markdown/HTML/docx 时），别反复重试 `browser_pdf` |
| 被看门狗杀掉后留下临时文件 | 进程被强行结束 | 工具家的 `tmp/` 模型读写不到，不用管；工作区里的半成品自己删掉重做 |
| 报 `HOME` / `TMPDIR` / `files/cli-home/pandoc` 路径的 `Permission denied` 或找不到文件，或 Lua 往 `$HOME` 写的文件后面读不到 | 把中间文件或交接写到了模型 shell 的 `$TMPDIR`（Pandoc 窄权限读不到）、工具家 `tmp/` 或 Lua `$HOME`（模型与后续工具读不到） | 所有中间文件、模板和交接改放**当前工作区**显式相对路径（如 `.zcode/artifacts/pandoc/`），脚本里写死工作区路径、不依赖 `$TMPDIR`/`HOME`；Lua 不写 `$HOME` 缓存、不起子进程；绝不放宽工具家权限或让用户去翻 App 私有目录 |
| `os.remove` 删工作区外文件返回失败（`nil` + `Permission denied`） | 新版原生护栏已包装 libc `remove`，越界删除按写操作拒绝（这是护栏正确工作，不是故障） | 只删当前工作区里本次任务创建的临时文件；不要试图改路径、起 shell 子进程或换函数绕过护栏 |
| `Permission denied`（碰了 Download、别的项目、工具家、受保护目录） | 被窄护栏拦下（针对 Pandoc 主进程） | 绝不绕过；Download 输入 / 产物由你在工作区与下载文件夹之间搬运；受保护目录照实说不允许访问 |
