---
name: cli-ocr
description: "在手机上使用外置 OCR（PP-OCRv6 small，Apache-2.0）识别中文/英文图片：讲清入口、工作区输入、文本/JSON 输出、最长边 1600、PDF 先转图、项目级依赖解压、离线限制、内存超时和失败回话。要读图片或扫描件里的文字时先看这一份。"
when_to_use: "用户已安装并开启 OCR（外置）时，需要从工作区里的图片或扫描页提取可复制文字、坐标或置信度，或需要确认 OCR 依赖、内存、超时与失败原因时使用。"
---

# OCR（外置，PP-OCRv6 small）

这份技能随外置 OCR 出现：只有用户已经在「设置 → CLI」里装了 **OCR（外置）** 并打开开关，它才会出现。
OCR（外置）是 **「Python（外置）」卡片下的子项**，借 **Python（外置）** 的 `bin/python3.13` 运行，**必须**先装好并打开 `Python（外置）`；Python 没装或被停用时 OCR 也不能装、不能跑。

**控制权在用户手里**：安装、删除、开关、换档都只能在「设置 → CLI」由用户做；你没有安装 / 删除 / 开关 / 换档的工具。
**版本钉死、绝不升版**：`rapidocrlite 5.0.0a18` + `onnxruntime 1.32.0` + PP-OCRv6 small 的 det / rec 模型和字典 +
**PP-OCRv4 mobile 方向分类模型**（不是同一个模型代际）都钉死；以后要新模型或新包另立新工具。
**不用 OpenCV，不用 lite / OpenRAIL 模型**。

---

## 一、能做什么、不能做什么

- 能：识别当前工作区里的 **PNG / JPEG / WebP / BMP 等常见图片**里的中文、英文和数字，按行输出文本；`--json` 给出每行 `text`、`score`、`box`（四点坐标）。
- 不能：
  - **不能直接读 PDF**：PDF 扫描页要先变成图片（见第三节），再喂给 `ocr`。
  - 不产出可搜索 PDF、不做版面重建 / 表格结构化 / 手写体保证；复杂表格、密集小字、涂鸦字体的准确率会下降，**以实际输出为准，不要编造没识别出的内容**。
  - 不联网下载模型；不自动调用内置媒体/文档工具，跨侧交接只走当前工作区文件。
  - 不提供常驻服务（`cli_serve` 只支持 php / python）；不执行用户传入的脚本。
- 输入限制：默认 **最长边缩到 1600 像素**（不放大）；超大图（超过 8000 万像素）会直接拒绝以免内存爆掉。
  限制最长边是为了内存：历史实测同一张 2490×3320 大图缩放后内存可从 1 GB 级降到 400–800 MB 级（见材料 08/09），**不要为了“更清楚”把 `--max-side` 开得很大**。

---

## 二、怎么调用

### 1. 交互 shell / 模型命令

```bash
ocr 工作区图片.png
ocr 工作区图片.png --json
ocr 工作区图片.png --score 0.6 --max-side 1600 --output .zcode/artifacts/ocr.txt
```

- `ocr` 是 shell 函数，只在交互命令里直接写；`--output` 和输入路径一样必须在**当前工作区**里（相对路径按工作区解析）。
- 默认把识别出的行文本逐行打到 stdout；`--json` 输出带 `images[].lines[].{text,score,box}` 的 JSON；`--output` 写到工作区文件（原子写）。
- `--score` 是置信度阈值（0–1，默认 0.5）；`--no-cls` 关闭 180 度方向分类（模型仍在载荷里，默认开启）。

### 2. `cli_run`（需要超时 / 单独拿输出）

```json
{ "name": "ocr", "args": ["工作区图片.png", "--json"], "timeoutMs": 120000 }
```

- `cli_run` 工作目录是当前工作区，不经 shell、不接 stdin，stdout/stderr 各截断 200 KB；默认超时 **120 秒**、最长 **600 秒**。
- 多张大图要分批，不要一次塞几十张；单张一般几秒（历史实测首次加载到识别约 3–4 秒量级），首次还要加上解压依赖的时间。

### 3. 脚本 / 构建系统 / 跨工具互调

带 `runtime` 的工具在统一入口必须给 `--program`（和 SQLLine 借 JDK 同一个规矩）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/python3.13 ocr 工作区图片.png
```

- 直接写 `zc-tool run ocr …` 不带 `--program` 会被统一入口拒绝（126）；交互 shell 里的 `ocr` 函数和 `cli_run` 已经替你带好。工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，脚本 / 构建系统仍写完整路径。
- 这个工具**没有 C 开发头**，`zc-tool cc ocr` 会直接 127；不要拿它编扩展。
- 工具内部若需要别的命令，`builtin` 只放行第一批十个（`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`），且跑的是整机护栏；其余一律走**转递**（输入/输出放工作区，由模型在命令里做），不要拿 `system` / `shell` 绕。

---

## 三、输入文件：先放进工作区，PDF 先转图

- 外置工具的窄权限**读不到下载文件夹和相册**；用户给的图在 Download/相册里时，先由模型把它拷进当前工作区（建议 `.zcode/artifacts/`），再把工作区路径交给 `ocr`。
- **PDF / 扫描件**：`ocr` 只吃图片。先用下面的内置方式把 PDF 页变成**当前工作区里的图片**，再把工作区图片路径交给 `ocr` / `cli_run` / `zc-tool run`：
  - **内置 Poppler `pdftoppm`（推荐直接栅格化，不占外置工具名额）**：在模型自己的 shell 命令里运行
    `mkdir -p .zcode/artifacts/poppler` → 先用 `pdftotext 扫描.pdf -` 看看有没有文字层（有文字层直接读文本，不必 OCR），
    再 `pdftoppm -png -r 150 -f 1 -l 20 扫描.pdf .zcode/artifacts/poppler/scan` 生成工作区 `scan-*.png`（补零宽度按 **PDF 总页数**：20 页文档是 `scan-01.png … scan-20.png`，百页文档从 `scan-001.png` 起；按页码数值顺序使用实际生成的文件列表）。
    它是随 App 带的独立 bionic 命令（不是外置 CLI、不在 `zc-tool builtin` 名单），不需要外置 ImageMagick/Ghostscript；DPI 上限 600、单次最多 50 页（大文档按 `-f/-l` 分段，多页保留页码顺序并核对实际文件清单，失败不会把半成品发出来）。
  - 也可以用内置 `document_screenshot` 按页看或拿 PNG；**PS / EPS** 才用已装且开启的外置 ImageMagick + Ghostscript 栅格化到工作区，普通 PDF 不默认走 ImageMagick / Ghostscript（只有已转出到工作区的页面图需要复杂后处理时才交给 ImageMagick）。
  - 多页 OCR 逐页识别、分批执行，不要一次超时；识别结果写回工作区（如 `.zcode/artifacts/ocr/`）。
  - **读取与截图的路径范围别混**：`read_document` / lint 没有固定四根限制，按继承的 `file-guard` 与秘密/受保护目录规则判 `path`；固定四个可读根只属于 `document_screenshot` / `document_pdf`（`$TMPDIR`、工具家、App 主目录不在那四根内）。跨工具交接仍统一放当前工作区普通文件。
  - **跨 bionic/glibc 边界（只走工作区文件模型转递）**：`pdftotext`/`pdftoppm`/`pdfinfo` **不在 `zc-tool builtin` 名单**（外置 OCR 进程里 `zc-tool builtin pdftotext` 返回 126），也不要指望 `ZCODE_POPPLER_DATA` / `FONTCONFIG_*` / `XDG_CACHE_HOME` 传进外置工具进程——Poppler wrapper 在它自己的子进程里固定资源环境和 App 缓存，外部 OCR 只读工作区 PNG。不要用 `$TMPDIR` 或 `Download` 交接。
- 输出建议写回工作区（例如 `.zcode/artifacts/ocr/`），再按需要由模型整理或导出；不要写系统目录、不要写别的项目。

### OCR 接 Pandoc：`pdftoppm` → `ocr` → Pandoc（扫描件转文档）

OCR 只吃图片、不产出 Word，Pandoc 也不读扫描页里的字；OCR（外置）（含前置外置 Python）和 Pandoc（外置）都已装并开启时，由**模型分步调用**下面三步，**没有自动桥**（Pandoc 侧细节见 `cli-pandoc`）：

1. **`pdftoppm` 出工作区 PNG**：模型在**自己的 shell** 里跑内置 `pdftoppm`（先 `mkdir -p .zcode/artifacts/handoff`，再 `pdftoppm -png -r 150 -f 1 -l 20 扫描.pdf .zcode/artifacts/handoff/scan`）。它是内置 bionic 命令、不在 `zc-tool builtin` 名单，**不要在 OCR 子进程里调**；已有工作区 PNG / `document_screenshot` PNG 可跳过这步，PDF 有文字层时优先 `pdftotext` / `read_document` 直接读文字。
2. **`ocr` 出工作区文本**：按实际生成的 `scan-*.png` 页码顺序逐批 `cli_run` 调 `{"name":"ocr","args":[".zcode/artifacts/handoff/scan-01.png","--output",".zcode/artifacts/handoff/ocr.txt"],"timeoutMs":120000}`（补零宽度随 PDF 总页数，多页核对实际文件名；首次离线解包 `ocr-site` 给足超时）。
3. **整理成 Markdown 后交 Pandoc**：模型把 `ocr.txt` 清样整理成工作区 `.zcode/artifacts/handoff/ocr.md`（修正段落/标题；也可不整理而明写 `-f markdown` 读 `.txt`），再单独 `cli_run` 调 `{"name":"pandoc","args":[".zcode/artifacts/handoff/ocr.md","-o",".zcode/artifacts/pandoc/ocr.docx"],"timeoutMs":300000}`（或输出 HTML 等 Pandoc 支持的目标格式）。OCR 不做版面重建，复杂表格、公式与错字要如实说明需核对。

交接只用**当前工作区里的普通 PNG / TXT / MD / DOCX 文件**（显式路径放 `.zcode/artifacts/...`），不用 `$TMPDIR`、工具家或 `Download`；OCR 与 Pandoc 互不内部调用（模型规则：Pandoc 的外部 `--filter` 与 Lua 子进程接口全部禁用，代码未硬阻断）。未装或未开启时如实说明，**不自动安装、不主动劝装**。

---

## 四、依赖落在哪、首次运行与换项目

- 工具目录 `files/cli/ocr/` 是**只读**的：里面有入口脚本 `bin/ocr_main.py`、载荷 `payload/wheels/*.whl`、`payload/models/*`、`payload.json`、许可和 `SOURCES.txt`。
- Python 包和模型按**项目级依赖**放：启动器把 `ZCODE_CLI_DEPS` 指到
  `~/.zcode/projects/<工作区哈希前16位>/ocr-site`；首次在该项目运行时，`ocr_main.py` 用标准库把 wheel 安全解压到
  `$ZCODE_CLI_DEPS/site-packages`，并把这 4 个模型放到 `site-packages/rapidocr/models/ppocrv6_small/`：
  PP-OCRv6 small 的 det / rec / 字典，以及 **PP-OCRv4 mobile** 的方向分类模型（不是 PP-OCRv6）。
- 完整性校验：`integrity.json` 列出解压后的全部文件路径和尺寸；每次运行快速核对全部路径/尺寸、关键文件抽样 sha256 和
  4 个模型的完整 sha256（不每次全量哈希整份项目载荷）。缺文件、尺寸不符或 import/引擎创建失败时会自动重新解压一次再报；
  启动时只清理本工具命名规则的陈旧 `.site-packages.tmp-*` / `.site-packages.old-*` / `.ocr-ready.json.tmp-*`。
- **不联网、不 pip、不调用 modelscope**：每个 wheel 和模型在解压/加载前都核字节数和 sha256；脚本显式把 `Det.model_path`、`Rec.model_path`、`Rec.rec_keys_path`、`Cls.model_path` 指到本地模型，禁止运行时下载。
- **换项目或清理后**：项目依赖目录随工作区变化；在「设置 → 项目管理 → 项目依赖」清理掉当前项目的 `ocr-site` 后，下次运行会**离线重新解压**（不删除别的项目的数据）。首次解压或重新解压会多花几秒，磁盘上项目依赖约 167 MB（175,173,704 字节，以实际清单为准）。
- `rapidocrlite` 上游 wheel 里自带的 `rapidocr/models/lite/`（Indra OCR，OpenRAIL-M）在解压时**排除**，不会落到项目依赖、不会加载；不要试图改成 lite 模式。
- 运行中如果 `python` 没装或被停用：启动器/入口会以 126 拒绝，**不要换路子绕过**，请用户去「设置 → CLI」装好并打开「Python（外置）」；`cli_run` / shell / zc-tool 三层都会拦。

---

## 五、内存、时间和失败回话

- 启动前过 45% 后台内存预算（清单预留暂定约 768 MB，以实际清单为准）；`cli_run` 有 1.5 GB 级 `VmRSS` 看门狗（超出退出码 125；命令行直跑没有运行期看门狗，只有启动预算）。
- 内存参考：历史真机 rapidocrlite 路线实测峰值约 **246 MB（合成小图）到 544 MB（缩到 1600 边长的大图）**；本次新载荷路线尚未在真机重测，最终以真机为准。建议 8 GB 内存及以上的手机；**一次只跑一个 OCR 大活**，不要和 ffmpeg / 大编译 / 其他重计算同时跑。
- 超时：`cli_run` 默认 120 秒、最长 600 秒；大图/多页分批，单张默认 `--max-side 1600`。
- 退出码：`0` 成功；`1` OCR 运行失败；`2` 用法 / 输入 / 工作区不对；`3` 载荷或项目依赖解压/校验失败；`4` 模型校验失败；`124` `cli_run` 超时；`125` 看门狗超内存；`126` 被拒（工具停用、Python 没装/停用、内存预算不够等）；`127` 没装 / 入口缺失。

常见失败怎么回话：

| 现象 | 原因 | 怎么回 |
|---|---|---|
| 退出码 126，提示已停用 / 找不到 Python | 用户在「设置 → CLI」关了 OCR 或 Python，或没装 Python | 如实告知当前不可用，请用户去「设置 → CLI」装好并打开「Python（外置）」；不要绕路 |
| 退出码 3，提示载荷/解压/版本标记失败 | 工具目录载荷缺失或项目依赖解压失败 | 把 stderr 原文告诉用户；请用户重装 OCR 或在「项目管理 → 项目依赖」清理后再试；不要删别的项目目录 |
| 退出码 4，模型 sha256/缺失 | 载荷模型文件被换/不完整 | 请用户在「设置 → CLI」删除 OCR 后重装；不要改成联网下载 |
| 退出码 2，输入不在工作区 / 打不开图片 | 图在 Download/相册或路径写错，或不是图片 | 先把图拷进当前工作区；PDF 先转图片；检查路径 |
| 退出码 125 / 126，内存相关 | 看门狗或 45% 预算 | 分批/缩图/等其他重任务结束；不要绕过预算 |
| 退出码 124 | `cli_run` 超时 | 调大 `timeoutMs`（上限 600000）或分批 |
| 识别结果有错字 / 小字漏识别 | 图片太小、模糊、手写或界面涂鸦字体 | 如实说明 OCR 局限；建议用户提供更清晰原图或缩小范围，不要编造 |

---

## 六、和内置能力的分工

- 内置 `document_screenshot` + 多模态模型能“看图”，但输出是图片，不能搜索/复制，也没有文本坐标；`read_document` 对无文字层 PDF 明确说没有 OCR。
- 需要**可复制文字、行文本/坐标、批量图片里的中文**时用外置 `ocr`；日常小活仍可先看内置能力，不要主动劝用户安装。
- 内置媒体 / 文档 / Python **不会自动调外置 OCR**（没有桥）；把图片放工作区后由模型显式调 `ocr` / `cli_run`。

---

## 七、许可与来源（模型/包）

- `rapidocrlite 5.0.0a18`（Apache-2.0，原生 `librapidocrlite.so`）、`onnxruntime 1.32.0`（MIT）及依赖（numpy/Pillow/PyYAML/requests/urllib3/charset-normalizer/idna/certifi/tqdm/flatbuffers/packaging/protobuf）；PP-OCRv6 small 的 det / rec / 字典和 PP-OCRv4 mobile 方向分类模型都来自 RapidAI/RapidOCR ModelScope（Apache-2.0）。
- 许可全文在工具目录 `LICENSES/`，来源/字节数/sha256 在 `SOURCES.txt` 和 `payload.json`；上游 wheel 里带但被排除的 lite 模型（OpenRAIL-M）许可/NOTICE 也保留说明，**本工具不加载它们**。
- 模型与包都随载荷分发，用户不需要也不允许在设备上 `pip install`；不要建议用户自行下载模型或换源。
