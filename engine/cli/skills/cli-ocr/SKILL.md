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
- **PDF / 扫描件**：`ocr` 只吃图片。先用内置 `document_screenshot`（按页渲染成 PNG，适合能看图的模型）或外置 ImageMagick + Ghostscript（ImageMagick 是已有可选工具，可把 PDF 页渲染成工作区图片）把页面变成图片；多页逐页识别、分批执行，不要一次超时。
- 输出建议写回工作区（例如 `.zcode/artifacts/ocr/`），再按需要由模型整理或导出；不要写系统目录、不要写别的项目。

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
