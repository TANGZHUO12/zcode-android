---
name: documents
description: 读和写文档。读：docx、xlsx、pptx、pdf、rtf、odt、epub，以及 GBK/GB18030 的 txt、csv 等纯文本（用户发来文件、或 Read 读出来是乱码时用）。写：Word/docx（报告、合同、公文、简历、论文）、Excel/xlsx（表格、预算、数据分析、汇总）、PPT/pptx（演示文稿、汇报、路演、培训课件）；也用来改已有的 Office 文件、自检、算 Excel 公式（xlsx_calc，核对公式结果）、转图片型 PDF、截图看版面。
---

# 读和写文档

三条路，先分清用户要哪条：

- **读正文**：用户发来一个文件，或让你看里面写了什么 → 用 `read_document`，见下面第一节。
- **审阅批注 / 修订 / diff / 回写批注**：要看批注、回复、done、修订三视图或批注结构，比较两份文档语义差异，或给批注做显式接受/拒绝与增删改 → 用 `document_review` / `document_diff` / `document_edit`（见第一节末「审阅批注、修订、diff 与审阅回写」）。
- **写新正文**：用户要一份 Word / Excel / PPT → 写脚本调库，跑通后自检，见第二节。

写出来的产物一律放**当前工作区**：Word / PPT 脚本用 Bash 跑，相对路径就是工作区；Excel 和「改已有的 Word / PPT」走 `python_run`，要把 `cwd` 指到工作区（不写 `cwd` 时文件会落到 App 的主目录，见下面「写 Excel」）。只有用户明确说「放到我能找到的地方」才放 `Download`。
**文档工具不会自动调外置工具**（没有做桥）：外置工具（ffmpeg（外置） / ImageMagick（外置） / JDK（外置）等）生成的产物，跨工具交接推荐落成当前工作区普通文件再交给下一个工具。

**读路径范围分两类，别混**：
- `read_document` 与 `docx_lint` / `xlsx_lint` / `pptx_lint`（以及 `xlsx_calc`）**没有固定四根限制**：`path` 按进程继承的 `file-guard` 文件访问范围与秘密/受保护目录规则判定（`files/cli-home` 工具家、凭据、数据库等秘密根由共享秘密规则拒读，受保护目录按写规则限制），不是只认四个目录。
- 固定四个可读根（当前工作区、`Download`、`Android/data/<包名>/files`、`Android/obb/<包名>`，**不随「整个存储」设置放宽**）**只属于 `document_screenshot` / `document_pdf`**：`$TMPDIR`、工具家、App 主目录都不在这四根之内（相对路径按工作区解析）。
- `present_file` 是第三类：**只认当前工作区内的真实文件路径**，即使文件访问范围开到「整个存储」也不收 Download、App 主目录或越界软链；它只校验和出卡，不写文件。

### 工具一览（注意各自的服务前缀）

| 工具 | 参数（默认） | 回什么 |
|---|---|---|
| `read_document` | `path`；`pages`（PDF 页范围）、`slide`（pptx 页范围，`pages` 也认）、`sheet`（xlsx 表名或从 1 起的序号）、`range`（xlsx 单元格范围 / txt、csv、rtf 行范围）、`maxChars`（默认和上限都是 204800）、`mode`（`auto` / `info` / `outline`） | 一段文字：第一行元信息，后面正文；图片够小时附一张图 |
| `docx_lint` / `xlsx_lint` / `pptx_lint` | `path` | 一段「必须改 / 建议改 / 查了」的报告；文件打不开算「必须改」 |
| `xlsx_calc` | `path`；`sheet`（只列这张表的结果，表名或序号；别的表照算）、`maxRows`（默认 200，上限 2000）、`timeoutMs`（默认 20000，上限 60000） | 一段文字：一共多少个公式、算了多久；错误值、这里没有的函数、没算出来的各列出来；最后是前若干格的结果。只算不写 |
| `xlsx_calc_write` | 同上 | 同上，并把算出来的结果写回这个文件（每次调用都要用户确认） |
| `present_file`（全名 `mcp__zcode_documents__present_file`） | `paths`（最多 6 个路径） | 只校验当前工作区内的最终成品，不写文件；成功后出文件卡片，免确认 |
| `document_review` | `path`；`cursor`、`limit`（默认 100，上限 500）、`maxChars`（默认 122880，范围 1024–204800）、`kind` / `section`（可选过滤） | 只读、免确认的审阅 JSON：`version` / `sourceSha256` / `summary` / `items`（带 `locator`）/ `views`（docx、odt 三视图）/ `unsupportedFeatures` / `nextCursor` / `truncated` |
| `document_diff` | `basePath`、`targetPath`；`maxEditLength`（默认 2000）、`maxHunks`（默认 100）、`maxChars`（默认 122880）、`cursor`、`mode`（`auto` / `structured` / `text`） | 只读、免确认的 diff JSON：正文 `body.hunks` 与批注/备注 `comments.hunks` 分开；同格式 `modeUsed="structured"`、`structureScope="supported-semantic-model"`、`exactStructure=false`（真实语义模型比较，不是全包/版式精确证明）；跨格式退化为 `modeUsed="text"`、`exactStructure=false`；超限标 `degraded:true` |
| `document_edit` | `path`、`expectedSourceSha256`（必填 64 位 hex）、`operations`（1–50 个判别联合）；`outputPath`（可选，默认工作区内 `原名_reviewed.ext`） | **写、每次用户确认，绝不免确认**；只另存新文件，绝不原地覆盖；返回 JSON 回执（`outputPath`、`outputSha256`、`sourceSha256`、`changedParts`、`verification`） |
| `document_screenshot` | `path`；`page`（从 1 起，默认 1）；`width`（240–960，默认 960） | PNG 路径、宽高、页号，并把压过的图随结果发给你 |
| `document_pdf` | `path`；`paper`（`a4` / `letter`，默认 a4）；`landscape`（默认竖版）；`scale`（0.5–2，默认 1）；`pages`（`"1-3"` / `"2"` / `"1,3,5-7"`，默认全部）；`quality`（1–3，默认 2） | PDF 路径、这次写了几页、总页数；一次最多 200 页、150 秒 |

`document_screenshot` / `document_pdf` 只认 pdf / docx / xlsx / pptx 和图片（png / jpg / jpeg / webp / gif / bmp）；odt / epub / rtf 用 `read_document` 读文字，看不了版面；旧版 `.doc` / `.xls` / `.ppt` 也看不了 / 转不了，先让用户另存。`document_pdf` 的 `pages` 写错或超出总页数会报错（截图那条会画最后一页）；对 Excel，`pages` 是切出来的 PDF 页号（按工作表顺序、同一张表先往右再往下），不是工作表序号。

## 一、读文档

除了纯文本，别的文档都用 `read_document` 读（工具全名 `mcp__zcode_documents__read_document`）。
`Read` 只认文本、图片、视频和 PDF（PDF 在手机上不一定有渲染器），Office 文件用 Read 会读成乱码。图片两种都能读：小的用哪个都行。

    read_document(path="报告.docx")                 # 工作区里的文件用相对路径
    read_document(path="/storage/emulated/0/Download/报告.docx")   # 用户放在下载文件夹里的
    read_document(path="…/预算.xlsx", sheet="汇总")
    read_document(path="…/手册.pdf", pages="1-10")
    read_document(path="…/长文档.txt", range="1-400")
    read_document(path="…/截图.png")               # 图片：小的直接把图发给你；太大的会提示改用 document_screenshot

`read_document` 和三个 `*_lint` 的工作区内相对路径按当前项目目录解析；绝对路径能否读取由继承的 `file-guard` 范围与秘密/受保护目录规则决定，不设固定四根白名单。要截图或转 PDF 再交给 `document_screenshot` / `document_pdf` 时，才把文件放到上面四个可读根里（首选工作区）。

### 支持的格式

| 格式 | 能读到 |
|---|---|
| docx | 标题层级、段落、列表、表格（markdown）、图片占位符 `[图片]`；默认一次读完，`outline` 给段数、表格数和标题目录 |
| xlsx | 工作表名、单元格（共享字符串 / 数字 / 布尔 / 公式缓存值或公式文本）、日期、合并单元格；默认前 50 行，`range` 按单元格范围读 |
| pptx | 每页标题 + 正文要点，按幻灯片顺序；默认前 10 页 |
| pdf | 文本层（按页，默认前 10 页）；**没有文字层的页（扫描页、纯图片）会在第一行列出页码**——那些页用 `document_screenshot` 的 `page` 当图看 |
| png / jpg / jpeg / webp / gif / bmp | 小图（150000 字节以内，约 146 KB）直接把图发给你，第一行有尺寸；太大的提示改用 `document_screenshot` |
| rtf / odt / epub | 正文；epub 按章节（`pages` 按章，默认前 10 章），rtf 按行（`range`，默认 400 行）；odt 一次读完，靠 `maxChars` 截断 |
| txt / md / markdown / csv / tsv / json / jsonl / log / xml / html / htm / yaml / yml / ini / conf / srt / vtt | 自动识别 UTF-8、UTF-16（带 BOM）、GB18030（中文老文件常见）；按行分页，默认 400 行；md 的 `outline` 给标题目录，csv / tsv 给表头 |

旧格式 `doc` / `xls` / `ppt` 不支持，会提示另存为新格式。R 的数据文件（`.rds` / `.RData` / `.rda`）和 MATLAB 的 `.mat` 这里读不了：装了「R工程（外置）」（`cli-r`）用 `readRDS()` / `load()` 读出来转成表格；`.mat` 用「科学计算（外置）」（`cli-octave`）的 `load()`，或外置 Python 装 `scipy`。要排 `.tex` 生成中文 PDF 时，装了并打开「LaTeX（外置）」（Python（外置）卡片下的子项，先装开 Python）按 `cli-latex` 走，能用的宏包和缺宏包限制以 `cli-latex` 正文为准。要把 Markdown / HTML / rst / epub / odt 整篇转成 docx / pptx，或把 docx 反转成 Markdown，装了并打开「Pandoc（外置）」时按 `cli-pandoc` 走（独立工具；它不能直接出 PDF，可选文字的中文 PDF 是它用 `--template=zcode -V CJKmainfont=FandolSong-Regular.otf` 出 `.tex` 再交给 LaTeX（外置）`latex build` 编译，重排版面；Pandoc 独立，LaTeX 是 Python 卡片子项需先装开外置 Python）；它的产物先落回工作区，再用 `read_document`（默认模式读正文）/ `docx_lint` / `pptx_lint`（这些在 `zcode-documents` 服务）与 `document_screenshot`（这个在 `zcode-browser` 服务，借渲染桥画页、不碰网页标签，按分页标记切页时长文可能整篇算一页）回读自检；没装同上、不要主动劝装。`.xlsm`（带宏的工作簿）也不在支持列表里：`read_document`、`document_screenshot`、`document_pdf`、`xlsx_lint` 都不认，改用 `python_run` 里的 openpyxl（`load_workbook(..., keep_vba=True)`）；带宏的 `.docm` / `.pptm` 同样不认（`docx_lint` / `pptx_lint` 也只认 `.docx` / `.pptx`），先让用户另存为 `.docx` / `.pptx`。

`read_document` 默认（`mode="auto"`）才读正文 / 文字层；`mode="outline"` **只给结构不给正文**——docx 给段数、表格数和标题目录，PDF **只报页数、一行文字都不抽**。核对文档内容、或确认 PDF 文字可选时，用默认模式（PDF 默认只读前 10 页，后面的页加 `pages`）读回正文，别拿 `outline` 当文字回读。

`docx` 的 Heading 1 读出来是 `##`（文档标题 Title 才是 `#`），回读核对时别以为层级错了。修订里删掉的内容（`w:del`）和批注不读；新写的公式没有缓存值，`xlsx` 里读出来是公式文本（如 `SUM(A1:B1)`，不带 `=`），不是算好的结果。

### 怎么读大文档

- 先看结构：`mode="outline"`（PDF 给页数；pptx 给页数和每页标题；xlsx 给每张表的行列数；docx 给段数、表格数和标题目录；epub 给章数和章标题；rtf 只给行数；odt 给标题目录）。`mode="info"` 只看文件信息，不解析正文。
- 再分页读：`pages`（PDF 的页、epub 的章；pptx 也认）、`slide`（pptx）、`sheet` + `range`（xlsx）、`range`（txt / csv / rtf 的行）。
- 上限：文件 ≤128 MB；解析一个文件最多 30 秒；一次最多回 204800 字（`maxChars` 默认就是这个数，调大也超不过）；outline 最多列 300 项。
- 返回的第一行是元信息（共多少页/行、本次读了多少、怎么继续）；结尾若被截断会说明。

### 注意

- 表格优先整表读，不要一列一列反复读。
- `xlsx` 里公式有缓存值就给缓存值（Excel / WPS 存过的文件就是这样），没有缓存值就给公式文本（不带 `=`），第一行会提示有几个这样的格子——要结果调 `xlsx_calc`。`read_document` 自己不重新计算。
- 编码：UTF-8（含 BOM）、UTF-16、GB18030 自动识别；GB18030 里四字节的生僻字可能变成 `�`。
- `pdf` 里没有文字层的页（扫描件、纯图片页）读不出字：能看图的模型用 `mcp__zcode_browser__document_screenshot`
  （`path` 指向这个 PDF，`page` 填页码）一页一页看；页数多的先看 `mode="outline"` 的页数，挑关键的页看。要可复制文字 / 坐标时，用户装了并打开「OCR（外置）」（「Python（外置）」卡片下的子项，先装并开 Python）就按 `cli-ocr` 用 `ocr` 识别（OCR 只吃图片；给 OCR 准备 PDF 工作区 PNG 优先让模型在自己的 shell 里用内置 `pdftoppm` 转图，不用为普通 PDF 栅格化专门走外置 ImageMagick；PP-OCRv6 small 本地模型、不联网）；没装就如实说读不出图片里的字，请他提供文字版或去「设置 → CLI」看 OCR 介绍（不主动劝装）。别对同一页反复试。
- 不要用 Bash 里的 `unzip` 去拆 docx/xlsx——直接 `read_document`。

### 审阅批注、修订、diff 与审阅回写（1.7.8 新增）

三个新工具都在 `zcode_documents`（MCP 前缀 `mcp__zcode_documents__`）；旧 `read_document` 默认输出和三种 lint、`xlsx_calc`/`xlsx_calc_write` 的权限与行为不变。

| 工具 | 权限与用途 |
|---|---|
| `document_review` | **只读免确认**：结构化看批注/回复/done/修订、三视图、PDF Annots；不写文件 |
| `document_diff` | **只读免确认**：比较两份文档，正文与批注分开；不写文件 |
| `document_edit` | **写，每次用户确认，绝不免确认**：改批注/done、显式接受/拒绝修订、加 PDF 批注；只另存新文件 |

- `document_review` 输出 `{version,format,sourceSha256,summary,items,views,unsupportedFeatures,nextCursor,truncated}`：未知特性必须列在 `unsupportedFeatures`，不能静默报 0。`items.locator` 只对该源 SHA 有效；跨另存或后续编辑不要复用旧数组下标。
- `document_diff` 同格式给结构化语义 diff（`modeUsed="structured"`、`structureScope="supported-semantic-model"`、`exactStructure=false`），跨格式退化为真实抽取文本的行 diff 并标 `exactStructure=false`；正文与批注分开，XLSX 区分公式/缓存值，PDF 正文与批注分开。`maxEditLength/maxHunks/maxChars/cursor` 超限做确定性降级与分页，不丢项、不重复、无孤立代理。
- **回执字节与续页**：review/diff/edit 每块 JSON 都不超过 **45,000 UTF-8 字节**，`maxBytes=min(maxChars,45000)`；显式给小 `maxChars` 时同时满足字符与字节上限。review 游标绑定 `kind/section`，diff 绑定 `mode/maxEditLength`，续页必须原样传回。单条超长预览会标 `clipped/itemsTruncated` 或 `budgetDegraded`，不是把全文偷偷截掉。
- `document_edit` 回执始终保留完整 `outputPath/outputSha256` 与操作总数；长批注只回显预览并给显式省略计数（`resultsTotal/resultsReturned/resultsOmitted/resultsTruncated`），落盘全文不因此截断。
- `document_edit` 必填 `expectedSourceSha256` 和 1–50 个 `operations`，源必须是普通非软链文件且 `nlink===1`。只允许当前工作区与既有文档根（优先工作区）；`outputPath` 默认当前工作区 `原名_reviewed.ext`，必须尚不存在。绝不原地覆盖、绝不写 App 配置/缓存或秘密目录，源文件 SHA 永不变。

各格式操作与硬边界：
- **DOCX**：新增/编辑/删除批注、回复、`done`、接受/拒绝文本与移动修订。有回复的批注默认拒删；reject 把 `delText` 只留在 `w:del` 内，回复/锚点/`paraIdParent` 不得悬空；复杂表格、段落标记、属性格式或跨块修订整次拒绝，不半处理。
- **XLSX**：只改传统批注及必要的精确关系/Content Types/VML；批注文本不翻倍，作者只追加不重排，线程批注、`persons`、`sharedStrings`、公式与缓存字节不动。修订日志不接受/拒绝。
- **PPTX**：只改经典批注与作者表；`lastIdx` 只增不减，删除不复用旧 `idx`，既有 `clrIdx` 保持。现代批注只读并列 `unsupportedFeatures`。
- **ODT**：批注/tracked-changes 局部改包；`annotation.tail` 原字节保留，`dc:creator/dc:date` 与正文分开，拒绝修订时不会把作者日期拼进正文，复杂结构整次拒绝。
- **PDF**：只增删改 `Text` / `Highlight` / `StrikeOut` / `Underline` / `Squiggly` / `FreeText` 批注；`Contents` 可含中文（划线/高亮），`FreeText` 仅 ASCII 外观。回复写 `/IRT`，被回复的批注默认拒删；只改 `Annots`，原内容流与文字层不变，不做 FreeText CJK、加密/签名处理。

**`document_edit` 统一整次拒绝**：加密、宏、数字签名、ZIP64、分卷、旧 `.doc/.xls/.ppt`、未支持 Strict、复杂表格/段落/嵌套修订、任意正文 `replace_text`；重复条目、假 EOCD、CRC/ZIP 炸弹、逃逸名/软链条目、XML DTD/实体/多根/非法字符、悬空关系/ContentType 不匹配等。检测后整次拒绝，不输出半成品。

原子发布：内存执行 → 同目录 `O_EXCL|O_NOFOLLOW` 临时文件 + fsync → 从磁盘重开校验 ZIP/XML/OPC/ID/悬空引用与审阅语义 → 核对源 `dev/ino/size/mtime/SHA` → 原子发布。任一步失败只清自己的临时文件，不碰源文件或已有目标；回执给 `outputPath/outputSha256/sourceSha256/changedParts/verification`。

与 Pandoc / Poppler / OCR / Python **只走工作区普通文件交接**，不把外置工具当写路径，也不在 MCP 里起子进程：需要转换格式或复杂正文时由模型另存新文件，再 `document_review` / `document_diff` / `read_document` / lint 回读；Pandoc 只接它真实支持的输入，旧二进制 Office、加密、宏、Strict 或复杂结构不存在统一的外置退路。PDF 版面用 `document_screenshot`，要工作区 PNG 用内置 `pdftoppm`，文字用 `read_document` / `pdftotext` / `pdfinfo`，扫描页可再交 OCR。最终成品才用 `present_file` 交付，半成品不交。

### PDF 命令行补充：内置 Poppler（`pdftotext` / `pdftoppm` / `pdfinfo`）

随 App 自带的独立 **bionic** 命令（Poppler 26.12.0；`files/bin/<名字>` → 安装库目录里的受控 wrapper → 真身 `libzcpdftotext.so` / `libzcpdftoppm.so` / `libzcpdfinfo.so`）。**不是外置 CLI**：不占 17 个外置工具名额、不在「设置 → CLI」、没有 `cli-poppler` 随行技能；**不在 `zc-tool builtin` 名单**（白名单仍是第一批 10 个，`zc-tool builtin pdftotext` 返回 126）。在模型 shell、独立脚本和 CMake/Ninja 里直接写命令名就能跑，不用先设环境变量，也不新增专用 MCP。

- **统一 PDF 路由（不替换现有文档 MCP）**：① **直接看 PDF 某页 / 版面**用 `document_screenshot`（`path` + `page`），不要为直接看页先转图；② **需要工作区 PNG/JPEG/PPM 文件**优先在模型自己的 shell 里跑内置 `pdftoppm`（`-png` / `-jpeg` / 默认 PPM，如 `mkdir -p .zcode/artifacts/poppler && pdftoppm -png -r 150 -f 1 -l 5 输入.pdf .zcode/artifacts/poppler/page`），用 Splash + fontconfig 栅格化、不需要外置 Ghostscript；③ **文字 / 页数**用 `read_document`（pdf.js，默认模式读文字层，`mode="outline"` 看页数）、`pdftotext`（`-layout` 保留版面列抽取、靠 `poppler-data` 处理非内嵌中文 CMap）和 `pdfinfo`（页数、页面尺寸与加密/元信息）。**PS / EPS**（Poppler 只收 PDF）或 PDF 已转出页面图的**复杂后处理**（拼图 `montage`、精细滤镜、多图合成、特殊格式输出等）才在用户已装并开启时走外置 ImageMagick（`cli-imagemagick`）。Poppler 不编辑 PDF、不生成可搜索 PDF。
- **受控契约（防误操作与资源预算，不是对抗性沙箱；文件范围仍由文件护栏管）**：
  - 拒绝 `-upw` / `-opw`（含 `=值`）密码参数，不支持密码 PDF，不回显密码。未知选项、TIFF、ICC 配置覆盖、`-j` 线程参数一律拒（exit 2）。字符串选项的值不允许以 `-` 开头（防止 `-f/-l` 等被当作值错绑）。
  - 上限：展开页码范围 `-f..-l` ≤50 页（`pdftotext` / `pdftoppm` 对 >50 页文档省略 `-l` 也会按展开到总页数判超限而拒，提示 `-f/-l` 分段如 `-f 1 -l 50`；显式 `-l` 超过总页数按总页数截断；**`pdfinfo` 不带 `-l` 的默认摘要不受 50 页跨度限制**（>50 页文档直接 `pdfinfo 文档.pdf` 即可看总页数与摘要），要逐页尺寸再分段展开如 `pdfinfo -f 1 -l 50 文档.pdf`、`pdfinfo -f 51 -l 100 文档.pdf`，显式给 `-l` 后展开跨度 >50 页或小于 `-f` 才拒，`pdfinfo` 起始页超出总页数也拒）；`pdftoppm` 的 `-singlefile` 先把页码范围压到 `-f` 再做奇偶过滤（过滤后无匹配页报错 exit 2）；DPI `-r/-rx/-ry` 在 `(0, 600]`，`-scale-to` 与裁剪坐标/尺寸在 1/0..32768 范围内；单页 ≤4000 万像素且边长 ≤32768、单次总像素 ≤1.6 亿像素（超像素预算在渲染前预检拒绝）；输入 PDF ≤128 MiB（文件和 stdin 都是）；参数个数 ≤512；单文件/stdout ≤64 MiB、单批暂存输出总量 ≤256 MiB、stderr 捕获 ≤8 MiB（回放尾部 ≤64 KiB）、PDF 预检输出 ≤16 MiB。
  - 超时、总 deadline 与进程组内存：单次子进程超时 `pdfinfo`/`pdftotext` 60 秒、RSS 512 MiB（进程组 RSS 预算）；`pdftoppm` 120 秒、RSS 768 MiB（进程组 RSS 预算）；PDF 预检 30 秒（进程组 RSS 512 MiB）；整个调用总 deadline（含预检和 stdin 读取）`pdfinfo`/`pdftotext` 90 秒、`pdftoppm` 150 秒。stdin `-` 在启动子进程前先落私有 spool：15 秒内必须收到 EOF、≤128 MiB、非空并通过 PDF 预检，超时未 EOF 在 fork 任何子进程前拒绝（124）。子进程超时或总 deadline 杀整个进程组（exit 124）；进程组 RSS、输出文件/stdout 字节、stderr、暂存总量超限、`RLIMIT_FSIZE`（SIGXFSZ）或监控/RSS 读取失败杀组并 exit 125。退出码：用法/策略参数拒绝 2；超时/总 deadline 124；内存/输出字节/监控类超限 125；受保护资源缺失、App 缓存或真实入口链接不匹配返回 126（`zc-tool builtin pdftotext` 也返回 126）；真身 `exec` 失败 127；外部信号终止为 128+sig；其余干净运行传 Poppler 自己的非零退出码。只有干净正常退出、无信号且所有限制通过才发布产物，失败绝不发布半成品到目标路径，stdout 失败也不吐半截内容（外部断管 SIGPIPE 按信号语义处理）。
  - **暂存后发布**：先在私有临时目录跑，退出码 0 且核对文件集合/字节数/图片真实像素后才改名发布；多文件替换先备份、中途失败逆序回滚，**不碰目标目录里未列名的 siblings**。拒绝覆盖输入文件（含硬链接同 inode）和符号链接输出目标。`pdftotext` 省略输出路径时默认写输入旁的 `<主名>.txt`（`-htmlmeta`/`-bbox` 为 `.html`），建议显式给工作区输出路径或 `-`；stdin `-` 必须显式给输出。`pdftoppm` 不给前缀或前缀写 `-` 表示 stdout，此时一次只输出一页（配 `-singlefile` 或 `-f` = `-l`）；多页给前缀生成 `<前缀><分隔符><补零页码>.<扩展名>`：补零宽度按 **PDF 总页数**（120 页 PDF 即使 `-f 1 -l 3` 也产 `page-001.png … page-003.png`，不是 `page-1.png`）；`-sep` 省略时默认 `-`，显式 `-sep` 只收 1 个字母/数字/`_` `.`（`-` 本身因以 `-` 开头不能作为显式值传入）；`-singlefile` 不加 `-forcenum` 只产 `<前缀>.<扩展名>`，加 `-forcenum` 才带补零页码（如 `cover-002.png`）。
- **环境与缓存**：`ZCODE_POPPLER_DATA`（`files/poppler/current/share/poppler`）、`FONTCONFIG_FILE`、`FONTCONFIG_PATH` 和 `XDG_CACHE_HOME` **只由 wrapper 在 exec 前给子进程设置**，不写进父 shell、`EngineEnv`、`PythonHost` 或外置 CLI 环境，也不靠跨进程继承。`XDG_CACHE_HOME` 指向 **App 专用缓存 `<App>/cache/poppler-fontconfig`**（fontconfig 写到其下 `fontconfig/`）：这是设备系统字体的派生元数据索引，不是项目级构建依赖（不进「项目管理 → 项目依赖」，也不和外部 glibc fontconfig 混用缓存格式），随 App 缓存管理清理。`files/poppler` 是受保护只读资源（不是秘密目录），模型不能往里写。

**跨工具交接只走当前工作区普通文件**（推荐 `.zcode/artifacts/<会话或任务>/poppler/`，先 `mkdir -p` 父目录）：不要把 `$TMPDIR`（App 缓存）、`Download`（外置工具窄权限读不到）或工具家当交接目录。典型链路：
- 扫描件 PDF → `pdftoppm -png -r 150 -f 1 -l 10 扫描.pdf .zcode/artifacts/poppler/scan` → 工作区 `scan-*.png`（先 `pdftotext` 确认无文字层再 OCR）→ 装了并开「OCR（外置）」时按 `cli-ocr` 用 `ocr` / `cli_run` / `zc-tool run` 识别工作区 PNG，或把 PNG 交给 `read_document` 当图看（<150 KB 直接随结果发图）。
- 外置 LaTeX / 其它 PDF 生成侧在工作区产出 PDF → 模型在自己的 shell 里跑 `pdfinfo`、`pdftotext -layout`、`pdftoppm` 预览 → 再把工作区 TXT/PNG/PDF 交给 `read_document` 或后续工具。外置工具进程内部不要用 `zc-tool builtin pdftotext`（不在白名单返回 126），跨 bionic/glibc 由**模型转递工作区文件**。

## 二、写文档

### 先选路

| 用户要的 | 用什么 | 先读哪份资料 |
|---|---|---|
| Word、docx、报告、合同、公文、简历、论文、试卷、文案 | 写 `.cjs` 脚本，`require("docx")` | 本技能目录下 `references/docx-js-core.md` |
| Excel、xlsx、表格、台账、预算、汇总、数据分析 | `python_run`，用 openpyxl / pandas | 本技能目录下 `references/xlsx-design.md` |
| PPT、pptx、演示文稿、汇报、路演、培训课件 | 写 `.cjs` 脚本，`require("pptxgenjs")` | 本技能目录下 `references/pptx-pptxgenjs.md` |

三个库都是随 App 带的（`docx`、`pptxgenjs` 由引擎设好 `NODE_PATH`，直接按包名 `require`），**不用安装任何东西**。

### 通用流程（三种格式一样）

1. **定文件**：要几个文件、叫什么名字、放工作区哪里。默认不动用户给的原文件；要改就另存 `原名_updated.xxx`。
2. **读规范**：先读 `references/common-rules.md`（字体、字号、行距、页边距、占位符、通用禁令），再读对应格式的参考资料；有匹配的场景就读 `scenes/` 里那一份。
3. **写**：Word / PPT 用 Write 工具写 `.cjs` 脚本；Excel 直接用 `python_run` 写 Python（带 `cwd` 指到工作区）。
4. **跑**：Word / PPT 用 Bash 执行 `node 脚本.cjs`；Excel 用 `python_run`（同样带 `cwd`）。看输出和退出码，报错就改脚本重跑，不要手改产物。
5. **自检**：`mcp__zcode_documents__docx_lint` / `xlsx_lint` / `pptx_lint`，参数 `path`（工作区相对路径或绝对路径）。结果分「必须改」和「建议改」，带数量；**先把「必须改」清零**，再挑「建议改」。Excel 里写了公式的，lint 之后调 `xlsx_calc` 核对一遍（错误值、这里没有的函数、循环引用当场能看到）。
6. **看版面**：`mcp__zcode_browser__document_screenshot`，参数 `path`（可选 `page`：PDF 的页码、PPT 的幻灯片号、Excel 的工作表序号、Word 的第几页——工具描述里也叫「第几屏」，实际按分页标记切，可能和 Word 里显示的页码不同，不给就是第一页；`width` 240–960、默认 960；一页最多等 30 秒）。一次画一页，图直接给你看，存下来的 PNG 在 `.zcode/artifacts/<本次会话ID>/` 里；篇幅长的挑关键页多点几次。
7. **回读核对**：`read_document` 再读一遍产物，核对标题层级、章节顺序、表格行数、关键数字、占位符有没有漏。注意 docx 的 Heading 1 读出来是 `##`，不是 `#`。lint 查结构，回读查内容，截图查观感，三样都要。
8. **交付**：先调 `mcp__zcode_documents__present_file`，`paths` 传当前工作区内 1–6 个最终成品；用户主动要文件卡片也调它。工具成功才出卡；随后一句话说清文件名、几页/几张表/几张幻灯片、占位符和仍需用户手动做的事。旧的正文链接 / 反引号引用继续作兜底，不要手写伪造成功结果。

`docx_lint` 会提醒没写文档标题：`new Document({ title: "…" })` 写上就没了；倍数行距（`line: 312` 这种不写 `lineRule` 的）它不会报。`pptx_lint` 的字体检查扫每一页幻灯片，母版和主题里的字体不查。lint 也不是全查：`docx_lint` 的字体只看正文和 `styles.xml`（页眉页脚、脚注里的字体不查），`xlsx_lint` 的占位符查共享字符串和各张工作表里的文字；这几处自己再看一眼。

不要派子智能体做文档质检；这条链路就是 lint + 截图 + 回读，自己做完。

### 三条硬规矩

1. **内置环境不装东西**：不能 `npm` / `pip` 装任意包（也没有 `bun`），也不能联网下字体；项目级包组用 `zc_dep_ensure`
   装（`py-data` 画图、`py-pdf` 处理 PDF、`py-office` 改已有的 Word / PPT）。用户已经在「设置 → CLI」里装了并打开「Python（外置）」的话，缺的库按 `cli-python` 技能里的分工去装；装了并打开「PHP（外置）」的话，需要 Composer 包按 `cli-php` 技能里的分工去装；没装就不要主动劝装。
2. **字体只用白名单里的名字**：中文写 `宋体`、`黑体`、`仿宋`、`楷体`、`微软雅黑`、`等线`、`华文小标宋`、`方正小标宋`、`思源宋体`、`思源黑体`。
   **代码里也写中文名**（`font: { eastAsia: "宋体" }`、PPT 的 `fontFace: "黑体"`）——`docx_lint` / `pptx_lint` 的字体自检只认
   白名单里的名字，写 `SimSun`、`Microsoft YaHei` 这类内部名会被当成「多数电脑上没有的字体」报出来；`苹方` 不在白名单里。
   英文可以用白名单里的 `Times New Roman`、`Calibri`、`Arial` 等（lint 也认这些）。不要让模型去找字体文件或字体路径。
3. **产物放工作区**，不要放 `Download`，除非用户明确要求。

### 这台手机上做不到的事

- **内置 `document_pdf` 是「图片型」**：用 `document_pdf`（全名 `mcp__zcode_browser__document_pdf`）转（Word / Excel / PPT / PDF / 图片都行；纸型 A4 / Letter、横竖、缩放 0.5–2、页码范围、清晰度 1–3 都能指定；**一次最多 200 页、单次最多 150 秒**，超了用 `pages` 分几段），每一页是一张图，文字不能选中、不能搜索。Excel 按纸张窗口切块（`scale` 调小，一页装更多列），渲染最多 2000 行 × 64 列，超出部分不会进 PDF；Word 的页也按分页标记切，没有分页标记的长文可能整篇算一页。产物在 `.zcode/artifacts/<会话ID>/`，工具会回路径。看版面用 `document_screenshot`（`page` 可以看任意一页）。**要文字能选中的 PDF**：保留原 Office 版式直转做不到；可由库直接生成（比如 pypdf 拼页、matplotlib 存 PDF，本身也是另排）；或在用户**已安装并开启**「Pandoc（外置）」和「LaTeX（外置）」时，把 **Markdown / HTML / docx** 按 `cli-pandoc` 两段式重排（`--template=zcode` 出 `.tex` 再 `latex build`）成可选文字 PDF——版面会变、不保留原 Office 版式；**pptx / xlsx / doc / ppt 不支持这条两段式读取路径**（Pandoc 里 pptx 只写不读、doc / ppt 读不了）。Pandoc / LaTeX 没装或没开时如实说明，**不要主动劝装**。
- **Excel 公式这里能算，但只算常用的**：内置的公式引擎认识 450 多个函数（SUM / IF / VLOOKUP / SUMIF / COUNTIF 这些都在），没有 XLOOKUP、INDIRECT、LET、SEQUENCE，动态数组（FILTER / UNIQUE / SORT）只在第一格出结果。所以默认还是**能写值就写值**；写了公式的，交之前调一次 `xlsx_calc` 核对——错误值、没有的函数、循环引用当场就能看到。算不了的格子留着不动，Excel / WPS 打开照常能算。
- **`document_screenshot` 一次只画一页**：默认第一页，可以用 `page` 指定。页数多的别一页一页全看：挑关键的页（封面、有表格或图表的页），其余用 `read_document` 回读核对。
- **Excel 一次只截当前工作表的第一屏**：数据多时下面的行看不到，要看全就用 `read_document` 回读；要看别的工作表就换 `page`（工作表序号）。查看页和截图**不画图表**，只画单元格：图表对不对，要到 Excel / WPS 里看。
- **Word 的批注和修订能写，PPT 的不行**：新建时 `docx` 库有 `CommentRangeStart` / `CommentReference` 写批注，`InsertedTextRun` /
  `DeletedTextRun` 写修订（文件里是 `w:ins` / `w:del`）；改已有的 `.docx` 时 python-docx 1.2 也能加批注
  （`Document.add_comment(run, text=..., author=...)`），但 python-docx 没有改修订的接口。写完要在 Word / WPS 里打开确认显示效果。
  PPT 的批注、动画、切换做不到。需要评审意见又不想动原文件，也可以写一张「修改对照表」，需要动画就请用户在 PowerPoint 里加。

用户要的东西真做不到时（PPT 的批注和动画、保留原 Office 版式直转出文字可选中的 PDF），**直接说明做不到，并给替代方案**，
不要换个说法假装能做；Word 的批注 / 修订能写，但要如实说「显示效果以 Word / WPS 打开为准」。

### 改已有的 Word / PPT

要改正文、图片、页序或套模板：可用 `python_run` 的 `python-docx` / `python-pptx`（`cwd` 必须显式设当前工作区，首次 `zc_dep_ensure py-office`），不要用整包重存或「解压替换文字」。
「命令行增强保护」必须开着，lxml 的 C 依赖已换成 16 KB 对齐；失败就如实说明，不要硬试。

    from docx import Document
    doc = Document("原文档.docx")
    for p in doc.paragraphs:
        if "旧文字" in p.text:
            p.text = p.text.replace("旧文字", "新文字")
    doc.add_comment(doc.paragraphs[0].runs[0], text="建议补充来源", author="审阅人")
    doc.save("原文档_updated.docx")

`python-pptx` 同理按 `slide.shapes` / `placeholders` 改文字并另存新文件。python-docx/pptx 的批注与修订能力有限（线程批注/person、ins/del/move 不能靠高层 API 保真）：要审阅编辑已有批注/修订，优先用上面的 `document_edit` 安全局部改包。旧 `.doc` / `.ppt` 先让用户另存新格式；PPT 动画、现代批注和修订痕迹不承诺。

### 写 Word（docx）

用随 App 带的 `docx` 9.16.2 和 CommonJS；`NODE_PATH` 已配好，直接 `require("docx")`，不要写库路径，也不要 `pnpm add`。最小结构：

```js
const fs = require("node:fs");
const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require("docx");
const doc = new Document({ sections: [{ children: [
  new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("第一章 背景")] }),
  new Paragraph({ children: [new TextRun("正文。")] }),
] }] });
async function main() { fs.writeFileSync("文档.docx", await Packer.toBuffer(doc)); }
main().catch((error) => { console.error(error); process.exit(1); });
```

`await Packer.toBuffer` 放 `async` 函数里，输出相对路径即当前工作区。API、目录、样式、封面与场景说明继续看 `references/docx-js-core.md`、`docx-js-advanced.md`、`docx-toc.md`、`docx-design-system.md` 和 `scenes/`；不要 Bash `unzip` 拆包。
新建可用 `CommentRangeStart` / `CommentReference` 写批注、`InsertedTextRun` / `DeletedTextRun` 写修订（见 `docx-js-advanced.md`）；已有文件的批注/修订则用上面的 `document_edit` 局部改包。写完继续 `docx_lint` / `read_document` / `document_review` / `document_diff` 回读。

### 写 Excel（xlsx）

用 `python_run`（全名 `mcp__zcode_python__python_run`）跑 Python 3.13，有 `openpyxl 3.1.5`、`numpy 1.26.2`、`pandas 2.1.3`。
参数：`code` 或 `path`（二选一）、`args`、`cwd`、`stdin`、`timeoutMs`（默认 60000，上限 300000）。一次最多 300 秒、约 1 GB
（1048576 KB），stdout / stderr 各留 100 KB；不能起子进程、不能用 `ctypes`，`multiprocessing` 能 import 但起不了进程。
**不写 `cwd` 时，当前目录是 App 的主目录、不是工作区**（和 `python-run` 技能里说的一样）。读写工作区里的文件就带上 `cwd`，填工作区的绝对路径（就是跑 Bash 命令时的当前目录，`echo $ZCODE_PROJECT_DIR` 能看到）；不带的话 `wb.save("汇总.xlsx")` 会存到主目录去，后面的 `xlsx_lint` / `read_document` 在工作区里找不到它。

视频 / 音频 / 字幕不在这份技能里：看 `media` 技能（先探测再动手；合成、剪辑、提换音轨、生成 SRT、烧字幕；长任务用 jobId 查进度）。图片格式转换 / 批量改图也先看 `media`（单张转格式 / 压缩 / 裁剪 / 加水印用 `image_convert` / `image_edit`）；这里的工具只认 png / jpg / jpeg / webp / gif / bmp，HEIC / AVIF 先用 `image_convert` 转成 JPEG / PNG；TIFF / PSD / SVG / 相机 RAW / PS / EPS 等内置图像工具也做不到的格式，用户装了并打开「ImageMagick（外置）」时按 `cli-imagemagick` 技能转换后再读（没装就如实告诉用户）；需要把 PDF 页面转成图片时，优先用内置 Poppler `pdftoppm -png -r 150 -f 页码 -l 页码 输入.pdf 工作区前缀`（不必装外置工具，产物落工作区再 `read_document` 读图），或用 `document_screenshot`；PS / EPS，或已用 `pdftoppm` 转出的 PDF 页面图需要外置 ImageMagick 的复杂后处理（拼图、精细滤镜、多图合成等）时，装了并打开「ImageMagick（外置）」就按 `cli-imagemagick` 技能（PS / EPS 用它的 Ghostscript；PDF 只接后处理）处理（没装就如实告诉用户）。
**文档工具不自动接外置桥**：跨工具交接推荐把产物落成当前工作区普通文件（模型 shell 的 `$TMPDIR` 是 App 缓存、外置工具没权限，不适合交接），再 `read_document` / lint / 截图。路径范围按上面「读路径范围分两类」执行：`read_document`、lint、`xlsx_calc` 按继承的 `file-guard` 与秘密/受保护规则判，无固定四根限制；只有 `document_screenshot` / `document_pdf` 限定固定四个可读根（`$TMPDIR`、工具家、App 主目录不在其中）。脚本 / 构建系统里调外置工具走 `zc-tool run`（见 `cli` 技能）。

调用 `python_run` 时带上 `cwd="<工作区>"`，下面的相对路径才落在工作区里：

```python
import openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws["B2"] = "2026 年销售汇总"
ws["B4"] = "产品"; ws["C4"] = "金额"
ws["B5"] = "A 产品"; ws["C5"] = 1200
wb.save("汇总.xlsx")
print("已写出 汇总.xlsx")
```

合计、占比这些仍然**先算好写数字**（默认不写公式）。确实写了公式的：openpyxl 自己不算，交之前调 `xlsx_calc(path="…")` 算一遍核对（只算、不改文件）；要让文件在打开前就有数（截图、别的看表软件不用重算就能看到），用 `xlsx_calc_write` 把结果补进文件——只补没有缓存值的格子，Excel / WPS 存过的数一律不碰，它每次都要用户确认。

接着读：

- 配色、版式、边框、标题/表头/合计、条件格式、原生图表 → `references/xlsx-design.md`
- 公式策略、读写、pandas、CSV 转换、大文件、核对 → `references/xlsx-data.md`
- 按场景 → `scenes/xlsx-scene-create.md`、`xlsx-scene-edit.md`、`xlsx-scene-analyze.md`、`xlsx-scene-finance.md`

Excel 这条路上**做不到**：XLOOKUP / INDIRECT / LET / SEQUENCE 和动态数组（这些格子留给 Excel 打开再算）；生成 VBA 宏；解析 PDF 表格（说的是内置环境）。图表用 openpyxl 原生图表。

### 写 PPT（pptx）

库是随 App 带的 `pptxgenjs` 4.0.1。同样是 CommonJS、`.cjs` 脚本。**`require("pptxgenjs")` 拿到的就是构造函数本身**，不要再取 `.default`：

```js
const pptxgen = require("pptxgenjs");
```

最小例子：

```js
const pptxgen = require("pptxgenjs");

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";                 // 13.33 × 7.5 英寸，必须写
const s = pres.addSlide();
s.background = { color: "0B1C2C" };
s.addText("一季度经营分析", { x: 0.5, y: 2.4, w: 12.3, h: 1.3,
  fontSize: 52, bold: true, color: "FFFFFF", fontFace: "微软雅黑" });
s.addNotes("开场先讲结论。");

async function main() {
  await pres.writeFile({ fileName: "汇报.pptx" });
  console.log("已写出 汇报.pptx");
}
main().catch((error) => { console.error(error); process.exit(1); });
```

接着读：

- API（文字、列表、形状、图片、表格、图表、备注、坑）→ `references/pptx-pptxgenjs.md`
- 配色、版面、字体、AI 味避雷 → `references/pptx-design.md`
- 按场景 → `scenes/pptx-scene-report.md`、`pptx-scene-teaching.md`

PPT 这条路上**做不到**：动画、切换、SmartArt。套用用户给的模板、改一份已有的 `.pptx`：先 `zc_dep_ensure py-office`，
再用 python-pptx 打开原文件改（按 layout 增页、改占位符；整页克隆要复制那一页的 XML），见上面「改已有的 Word / PPT」。
要**转 PDF** 用 `document_pdf`（图片型，每页一张图）。

### 三种格式共同的禁令

- 不编数据、不编文献、不编法条、不编客户和案例。缺信息用 `【】` 占位，交付时说明。
- 不把 Markdown 残留写进成品（`#`、`**`、`- `、`| a | b |`）。
- 不要让 `undefined` / `null` / `NaN` 出现在文字里。
- 不要整篇项目符号、不要连续空行撑版面、不要满格黑框。
- 中文弯引号 `“ ” ‘ ’` 可以直接写在 JS 字符串里（它们是普通 Unicode 字符，不用转义）；会出事的是字符串里又出现没转义的 ASCII 双引号 `"`。

### 出错了怎么办

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `Cannot find module 'docx'` / `'pptxgenjs'` | 包名写错，或者引擎没装好 | 直接写 `require("docx")` / `require("pptxgenjs")`；先用 `node -e "console.log(require.resolve('docx'))"` 确认能找到 |
| `require is not defined` | 脚本被当成 ESM（后缀 `.mjs`，或项目 `package.json` 里有 `"type": "module"`） | 脚本改成 `.cjs` |
| `pptxgen is not a constructor` | 用了 `.default` 或者 ESM 的导入写法 | `const pptxgen = require("pptxgenjs")`，直接 `new pptxgen()` |
| `SyntaxError: Invalid or unexpected token` | 双引号字符串里又出现了没转义的 ASCII `"`，或者拿中文弯引号当了定界符 | 里面的 ASCII 引号写 `\"`，或外层换单引号 / 反引号；中文弯引号本身可以直接用 |
| 脚本跑完但没生成文件 | 路径写到了别处，或 `await` 漏了 | 用相对路径，检查 `writeFileSync` / `writeFile` 前有没有 `await`，异步都放进 `async` 函数里 |
| lint 报 zip / 部件 / XML 关系不对 | 文件没写完、被覆盖，或手工改过 XML | 重新跑脚本；改旧 docx/pptx 时别动 `_rels` 和 `[Content_Types].xml` |
| lint 报「必须改」一堆 | 结构问题 | 逐条改脚本，重新生成，再跑 lint；最多修 2–3 轮，剩下的如实告诉用户 |
| `document_screenshot` 打不开 | 文件不存在、路径不对、格式不支持（旧版 Office、odt / epub、别的类型） | 先 `ls` 看文件在不在；`page` 超过总页数会画最后一页，不会因此打不开 |
| `document_pdf` 报超过 200 页 / 超时 | 文档页数太多，或单页太复杂 | 用 `pages` 分段（如 `"1-50"`）；Word 先按分页标记分好页再转 |
| `ModuleNotFoundError` | Python 里没有这个包 | 随 App 带的有 openpyxl / pandas / numpy / Pillow / requests / PyYAML 等；matplotlib 要先 `zc_dep_ensure py-data`，pypdf 先 `py-pdf`，python-docx / python-pptx 先 `py-office` |
| Python 超时 / 内存超限 | 一次处理太多 | 拆段、分批、只读需要的列；单次最多 300 秒、约 1 GB |
| `[文件访问范围]` | 越界了 | 如实告诉用户想碰哪个路径、为什么，不要绕 |
| Python 说写好了，`xlsx_lint` / `read_document` 却说找不到文件 | `python_run` 没带 `cwd`，文件存到了 App 的主目录 | 带 `cwd` 指到工作区重跑（见「写 Excel」） |
| `xlsx_lint` 报「必须改：有 N 个错误值」 | 公式算出来是 `#DIV/0!`、`#REF!` 这些，或者引用的位置已经坏了 | 调 `xlsx_calc` 看是哪几格；多半是数据或引用不对，回去改 |
| `xlsx_calc` 说超时、内存超限、公式太多 | 表太大、公式太重（很多格引用很大的范围，整列的 AVERAGE / MAX / COUNT 尤其慢） | 把 `timeoutMs` 调大（最长 60 秒）再试一次；还不行就让用户在 Excel / WPS 里打开让它算 |

## 三、一句话总结

读用 `read_document`；写就「写脚本 → 跑 → lint → 截图看版面 → 回读 → `present_file` 交付」，Word / Excel / PPT 都走这一套。规范先看 `references/common-rules.md`，剩下的按格式和场景各取一份。
