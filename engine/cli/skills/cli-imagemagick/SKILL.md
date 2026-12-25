---
name: cli-imagemagick
description: "在手机上使用 ImageMagick（外置）7.1.1（Debian 13 官方包，带 Ghostscript 10.05、HEIC / AVIF 读写和两个中文字体，入口 imagemagick 及 8 个映射入口）：和内置图像工具 / Pillow / ffmpeg / Poppler 的分工与两档规则、PS / EPS 与 PDF 复杂后处理、能补的格式与能力、安全加固边界、窄权限、8 GB 内存建议、退出码与失败回话。这份技能随外置 ImageMagick 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启「ImageMagick（外置）」，且任务涉及 TIFF / PSD / ICO / 相机 RAW / SVG / PS / EPS 或 PDF 页面图的复杂后处理、透明通道 / 蒙版 / 多图合成、动图逐帧、批量改图、拼图 / 联系表、文字排版、精细滤镜或 ICC 色彩管理时使用（PDF 直接看页优先 document_screenshot，普通 PDF 转工作区图片优先内置 pdftoppm）。"
---

# 外置 ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「ImageMagick（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 ImageMagick 7.1.1（不升版，新能力另立新工具）。

- **装了什么**：ImageMagick 7.1.1（Debian 13 官方包，Linux arm64），全部都装：133 个格式模块 + HEIC / AVIF 读写 + **Ghostscript 10.05**（处理 PS / EPS，也具备 PDF 解码能力，但普通 PDF 优先走内置路由，见第一节）+ 文泉驿微米黑、文泉驿正黑两个中文字体。下载 53,730,088 字节（约 **52 MB**）、装好 153,526,362 字节（约 **147 MB**）。用**第二套 glibc（2.41）**（PHP 和 C# 也用这套 2.41，各走各的）。
- **真机验证过（pad，App 进程里）**：能启动（`imagemagick -version` 输出 7.1.1-43 Q16）、配置 / 格式模块 / 滤镜模块 / 字体 / 策略都能找到；模块目录里的 `.la` 描述文件必须随模块带上，生成器已经带上；附件（`policy.xml` / `delegates.xml` 等）也在真机上生效。
- **已经验证的**：基本格式互转（jpg/tiff/bmp/gif/webp/avif/heic/psd/ico/tga/dds/pcx/pnm/xpm）、透明通道与合成、动图拆/合帧、mogrify 批量、montage、中文文字、SVG 转 PNG、写 PDF / EPS、经 Ghostscript 读 PDF / EPS、安全策略拦截、窄权限、中文文件名、1200 万像素图常见操作和内存峰值。
- **还没有逐项验证的**：相机 RAW 输入、ICC / HDR / OpenEXR、复杂 SVG 渲染效果、中文 PDF 字体显示、资源上限里线程数的实际效果。
- **设备建议**：**建议 8 GB 内存及以上的手机使用。** 它**有两档**（默认「省着用」/「大活优先」），档位只决定平时先用内置还是先用外置，**不影响装多少**。

---

## 一、和内置图像工具 / Pillow / ffmpeg 的分工

| 场景 | 用什么 |
|---|---|
| 看图片底子、看视频 / 音频信息、抽帧看画面、质检 | 内置 `media` 技能的工具（`media_info` / `video_probe` / `video_frames` 等） |
| 单张图片转格式 / 压缩 / 裁剪 / 加水印 / 调色 / 拼接 | 内置 `image_convert` / `image_edit`：更快、更省内存 |
| 更细的像素处理（写代码） | 内置 `python_run` + Pillow |
| 内置图像工具和 Pillow 都做不到的格式 / 能力（见第三节） | 外置 ImageMagick（用户装了并开着时） |
| 视频 / 音频剪辑、转码、字幕、软字幕轨 | 内置媒体工具或外置 `ffmpeg`（`cli-ffmpeg`）；**不要拿 ImageMagick 替代音视频工具** |

**三条不变的底线（两档都遵守）**

1. **用户点名听用户的**：明确要求用 ImageMagick 时照办；开关在会话中途被关，按第六节如实告知去「设置 → CLI」打开开关，**不要自行绕过或擅自换路子**。
2. **单张的常规活永远先走内置**：转格式、压缩、裁剪、加水印、调色、简单拼接，内置 `image_convert` / `image_edit` 够用就先用它；需要更细的像素处理用 `python_run` + Pillow。
3. **内置做不到的图像活，两档才用 ImageMagick**：TIFF / PSD / ICO / TGA / DDS / 相机 RAW（CR2 / CR3 / NEF / ARW / DNG）等格式、SVG 转 PNG、动图逐帧 / 合帧、透明通道 / 蒙版 / 多图合成、一次改一整个目录、拼图 / 联系表、文字排版、精细滤镜、ICC 色彩管理、AVIF 输出，以及下面的 **PS / EPS** 和 **PDF 页面图的复杂后处理**。普通 PDF 看页、抽文字/查页数或常规 PNG/JPEG/PPM 栅格化不属于 ImageMagick 补位场景。

**PDF / PS / EPS 统一路由（两档都按用途选，不按档位把普通 PDF 推给 ImageMagick）**：

- **直接看 PDF 某页 / 确认版面 / 看扫描页**：用 `document_screenshot`（`path` + `page`），图直接随结果给你看，不要为了直接看页先去栅格化成文件。
- **需要工作区里的 PNG/JPEG/PPM 文件**（交给 OCR、Pillow、`read_document` 或后续工具）：优先在**模型自己的 shell** 里跑内置 `pdftoppm`——例如先 `mkdir -p .zcode/artifacts/poppler`，再 `pdftoppm -png -r 150 -f 页码 -l 页码 输入.pdf .zcode/artifacts/poppler/page`（JPEG 用 `-jpeg`，PPM 不加格式开关）。`python_run` 里起不了子进程，由模型 shell 跑完再交接工作区文件。
- **文字 / 页数 / 元信息**：读正文用 `read_document`（默认模式按 `pages` 读文字层；`mode="outline"` 可报 PDF 页数，但不抽正文）；保留版面列或非内嵌中文 CMap 抽取用 `pdftotext`（如 `pdftotext -layout 输入.pdf 输出.txt`），查页数、页面尺寸和加密/元信息用 `pdfinfo`。
- **只有两类情况走外置 ImageMagick**：① **PS / EPS**（Poppler 只收 PDF，`document_screenshot` 也不收 PS / EPS）栅格化走 ImageMagick + Ghostscript；② PDF 页面已先用 `pdftoppm` 出工作区图片，还需要**复杂后处理**（拼图 `imagemagick montage`、精细调色 / 滤镜链、多图合成、WebP/TIFF/AVIF/HEIC 转格式等）时把这些工作区图片交给外置 ImageMagick 接着做（如 `imagemagick convert 工作区入.png 工作区出.webp`）。
- 随 App 的内置 bionic Poppler 三命令 `pdftotext`、`pdftoppm`、`pdfinfo` **不是外置 CLI**：不占 17 个外置工具名额、不在「设置 → CLI」、不在 `zc-tool builtin` 名单、没有 `cli-poppler` 随行技能。外置 ImageMagick 进程里调 `zc-tool builtin pdftotext` 会返回 126；也不要给 ImageMagick 进程传 `FONTCONFIG_*` 或 `ZCODE_POPPLER_DATA`（Poppler wrapper 在子进程里自己设资源环境和 App 专用 fontconfig 缓存）。跨 bionic/glibc 交接只走当前工作区普通文件（如 `.zcode/artifacts/poppler/`），不用 `$TMPDIR` 或 Download。Poppler 的 `pdftotext`/`pdftoppm` 单次展开最多 50 页（`pdfinfo` 默认摘要不受此限）、DPI≤600、拒绝密码参数，详见 `documents` 技能。
- ImageMagick 生成的 PDF 是图片型 PDF（文字不能选中），落工作区后也可用 `pdfinfo` / `pdftotext` / `pdftoppm` 或 `read_document` / `document_screenshot` 检查。**要可选文字的中文 PDF** 别走 ImageMagick：用户已装并开启 `Pandoc（外置）`（独立工具）与 `LaTeX（外置）`（Python 卡片子项，需先装开 Python（外置））时按 `cli-pandoc` 走两段式——Pandoc `--template=zcode -V CJKmainfont=FandolSong-Regular.otf` 在工作区出 `.tex`，再交 LaTeX（外置）`latex build` 编译（重排版面，不保留原 Office 像素版式）；没装不主动劝装。

**两档的区别**：**省着用（默认）**——平时用内置 `image_convert` / `image_edit`（更细的像素处理用 `python_run` + Pillow），内置做不到的格式 / 能力才用外置 ImageMagick；**大活优先**——成批的图、大尺寸的图、多步图像处理直接用外置 ImageMagick，单张的转格式 / 压缩 / 裁剪 / 加水印仍用内置。两档都不改变上面的 PDF 路由。

**常见场景对照**

| 场景 | 省着用（默认） | 大活优先 |
|---|---|---|
| 单张 JPG / PNG / WebP / HEIC / AVIF 转格式、压体积、裁剪、加水印 | 内置 `image_convert` / `image_edit` | 内置 `image_convert` / `image_edit` |
| TIFF / PSD / ICO / 相机 RAW、SVG 转 PNG、PS / EPS 栅格化、PDF 页面图复杂后处理、透明 / 蒙版 / 多图合成、动图逐帧、拼图、文字排版、精细滤镜 | **外置 ImageMagick** | **外置 ImageMagick** |
| 一整个目录批量缩放 / 转格式 / 加水印（`mogrify`） | 先用内置逐个做；批量或内置做不到时用 **外置 ImageMagick** | **外置 ImageMagick** |
| 一批大图或多步处理链 | 内置够用就内置，超限或内置做不到再切 **外置 ImageMagick** | **外置 ImageMagick** |

---

## 二、入口：`imagemagick` 主入口和 8 个映射入口

主入口是 `imagemagick`，子命令写在它后面：`imagemagick convert …`、`imagemagick identify …`。另外 8 个映射入口等价于 `imagemagick` 后跟同名子命令：

| 入口 | 等价于 | 用途 |
|---|---|---|
| `convert` | `imagemagick convert` | 改图、转格式 |
| `identify` | `imagemagick identify` | 看尺寸、格式、EXIF |
| `mogrify` | `imagemagick mogrify` | 原地批量改 |
| `composite` | `imagemagick composite` | 合成 |
| `montage` | `imagemagick montage` | 拼图 / 联系表 |
| `compare` | `imagemagick compare` | 比较两张图 |
| `conjure` | `imagemagick conjure` | 跑 MSL 脚本（**策略里默认关了，见第四节**） |
| `stream` | `imagemagick stream` | 按矩形流式取像素 |

```bash
imagemagick -version
imagemagick identify 图片.png
imagemagick convert 输入.png 输出.jpg
identify 图片.png
mogrify -resize 1200x 图片目录/*.jpg
```

用 `cli_run` 调时：主入口不给 `program`；映射入口用 `program` 选：

```json
{ "name": "imagemagick", "args": ["-version"] }
{ "name": "imagemagick", "args": ["convert", "输入.png", "输出.jpg"], "timeoutMs": 300000 }
{ "name": "imagemagick", "program": "mogrify", "args": ["-resize", "1200x", "图片目录/*.jpg"], "timeoutMs": 300000 }
```

**写进 `.sh` 脚本 / 构建系统**时函数不在，用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径；映射入口写成往主入口传子命令）：

```bash
"$ZCODE_NATIVE_DIR/libzctool.so" run imagemagick identify 图片.png
"$ZCODE_NATIVE_DIR/libzctool.so" run imagemagick convert 输入.png 输出.jpg
```

退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 ImageMagick 自己的退出码。

五条硬规矩：

1. **没有带前缀的映射入口**：用 `imagemagick <子命令>`，或用 `convert` / `identify` 等 8 个映射入口。**真机验证：在命令行里直接跑别的主入口名字是 `command not found`（退出码 127）**——主入口只写 `imagemagick …`，映射入口写 `convert …` / `identify …`。
2. **`conjure` 不要用**：MSL 脚本类模块被安全策略关掉了；要批处理就用 `mogrify` 或命令行循环。
3. **`zc_cli imagemagick …` 只等价于 `imagemagick …`**（主入口）；`convert` / `identify` 等映射入口在交互 shell 里有同名函数，`cli_run` 里用 `program` 选。
4. **写进独立 `.sh` 脚本文件时函数就不在了**：用上面的 `"$ZCODE_NATIVE_DIR/libzctool.so" run imagemagick …` 写法，别直接写 `imagemagick` / `identify`。
5. **不要把长输出整段打印出来**：`cli_run` 的 stdout、stderr 各截断 **200 KB**，默认超时 **120 秒**、最长 **600 秒**；看元信息优先 `imagemagick identify`，跑不完的分步做。

具体子命令和参数以 **`imagemagick --help`**、**`imagemagick <子命令> --help`** 为准，不要凭记忆猜选项。

---

## 三、能做什么

- **格式互转**：TIFF、PSD、ICO、TGA、DDS、PCX、XCF、DICOM 等 133 个格式模块；相机 RAW（CR2 / CR3 / NEF / ARW / DNG / RAF 等）也能读。
- **SVG 转 PNG**：内置的简化渲染器，复杂 SVG 不保证效果。
- **HEIC / AVIF 读写**：libheif 插件；AVIF 输出可用。
- **透明通道、蒙版、多图合成**：`composite`、`-compose`、蒙版等。
- **动图逐帧拆帧、合帧、优化 GIF**：`-coalesce`、`-delay`、`-loop` 等。
- **一次改一整个目录**：`mogrify`。**拼图 / 联系表**：`montage`。
- **文字排版**：字体名用 `imagemagick -list font` 里的名字：中文用 `WenQuanYi-Micro-Hei`（微米黑）或 `WenQuanYi-Zen-Hei`（正黑），拉丁字母用 `DejaVu-Sans` / `DejaVu-Serif`。**字体名写错时只在 stderr 给 `UnableToReadFont` 警告、退出码仍是 0，字没画出来**；`DejaVu` 写中文不报错但是空的——写完要看 stderr。
- **精细滤镜**：形态学、卷积、阈值、抖动、色彩量化、`compare` 差异比较等。**ICC 色彩管理、HDR / OpenEXR**。
- **PS / EPS 栅格化与 PDF 页面图复杂后处理**：PS / EPS 靠一起装的 Ghostscript 10.05；PDF 只接 `pdftoppm` 已生成页面图之后的复杂后处理，不作为普通 PDF 看页或栅格化的默认入口（**写 PDF / PS / EPS 是 ImageMagick 自己就能做的**，写出的 PDF 是图片型 PDF）。

---

## 四、做不到和限制（安全加固在它自己的配置里）

- **外部代理只放行 Ghostscript**：`delegates.xml` 全禁后按名单只放行 `gs` 的 10 条代理；**不能调 curl / ffmpeg / rsvg-convert / libreoffice / display / lpr 等外部程序**。
- **不能联网取图**：`url` / `http` / `https` / `ftp` / `ftps` 已关闭，不能拿 `imagemagick` 直接抓远程图片。
- **不能用管道**：文件名写成 `|命令` 的管道用法已关闭。**不能用 MSL 和危险模块**：`msl`、`video`、`x`、`dot`、`html` 等关闭；`conjure` 用不了；`@文件` 也已关闭。
- **资源上限收到手机档**：内存、映射、像素、磁盘、线程（**限 4**）由 `policy.xml` 限制；policy 是上限，`-limit` 只能往下调。**不能自己改 policy / 配置**（程序目录和配置只读；也不要让用户改）。
- **不是 ffmpeg**：不做音视频压制、转码、字幕；走 `media` 或 `cli-ffmpeg`。
- **不能保证所有冷门格式和复杂 SVG**：遇到解不开 / 渲染不对的文件如实告诉用户，不要换路子硬试。

---

## 五、常用例子（格式、批量、拼图、动图、中文文字、SVG 转 PNG 均已在真机验证）

```bash
# 格式转换（TIFF → PNG）
imagemagick convert 输入.tif 输出.png

# 改尺寸 / 控制质量
imagemagick convert 输入.jpg -resize 1200x800 -quality 85 输出.jpg

# 批量改一整个目录（mogrify 原地改，先确认用户有备份）
mogrify -resize 1200x\> -path 输出目录 图片目录/*.jpg

# 拼图 / 联系表
montage 图1.jpg 图2.jpg -tile 2x1 -geometry +4+4 拼图.jpg

# 动图拆帧 / 合帧
imagemagick 动画.gif -coalesce 帧/frame-%03d.png
imagemagick -delay 20 -loop 0 帧/frame-*.png 动画.gif

# 加中文文字（字体名要用 imagemagick -list font 里的名字，中文用 WenQuanYi-Micro-Hei / WenQuanYi-Zen-Hei）
imagemagick convert 输入.jpg -font WenQuanYi-Micro-Hei -pointsize 48 -fill white -stroke black -strokewidth 2 -annotate +40+80 '中文文字' 输出.jpg

# SVG 转 PNG（普通 PDF 不要用这条：直接看页用 document_screenshot，出工作区图片优先内置 pdftoppm）
imagemagick convert 图标.svg 图标.png
```

---

## 六、内存、权限、临时文件与失败回话

- **内存**：**建议 8 GB 内存及以上**。启动前过 45% 后台内存预算（预留 **512 MB**，不够退出码 **126**）；经 `cli_run` 跑有 **1.5 GB** 运行期看门狗（退出码 **125**）。真机峰值：1200 万像素图缩到一半约 132 MB、模糊半径 25 约 220 MB、调色+锐化约 150 MB、转 TIFF 约 129 MB、转 AVIF 约 **454 MB**；看门狗 1.5 GB 有约 3 倍余量。**一次只跑一个大活**（别和媒体、ffmpeg、其他大编译、Python / R / Octave 大计算同时跑）。大图 / 批量要拆：一张一张或分批跑，能用 `-limit` 往下调更稳。
- **窄权限**：只能读写当前工作区、工具自己的家（`files/cli-home/imagemagick`，模型连读都不许）；只读自己的程序目录（含 `bin/gs` 和字体 / 配置）、配套 glibc 2.41 运行库、CA 证书目录（`cli-certs`）、系统只读目录。它**没有专属依赖子目录**，**自身不带编译器、不编译扩展**。即使开了「整个存储」仍走窄规则；**绝不让 ImageMagick 直接读写 Download**；输入先拷进工作区；PNG/JPEG 等白名单内最终成品用 `present_file` 出卡，TIFF/PSD 等白名单外格式直接给路径。通用规则见 `cli`。
- **临时文件**：工具进程的临时目录在工具家 `tmp/`；被看门狗杀掉时可能留下临时文件，发现后清理。**模型与工具交接不要用模型 shell 的 `$TMPDIR`**（App 缓存、外置工具没权限），放当前工作区（建议 `.zcode/artifacts/`），用完立刻删。
- **`cc` 与本工具无关**：`cc imagemagick` 没有 ImageMagick 开发头（只按通用 C 库带 glibc 头），ImageMagick 命令行本身**不加载 `.so`**，模块也是 C++ ABI；`cc` 也不能当工具内部编译器（窄权限读不到工具链），用不上。
- **内置命令、转递**：ImageMagick 自身被策略禁止起外部程序，`builtin` 十个（`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`）在它内部用不上；外部包装脚本要准备素材 / 打包时，在工具子进程里显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`。第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）一律走模型转递：不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。
- **退出码**：0 正常；126 被拒（预算 / 停用 / 工作区不合 / 环境变量没设上）；127 没装、`program` 写错或程序文件不在；124 / 125 超时 / 看门狗（只有 `cli_run` 报）；其它原样透传。

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126（提示已停用） | 用户关了「ImageMagick（外置）」开关 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把原文告诉用户；说明建议 8 GB 及以上；等其他重任务结束再试 |
| 退出码 127 | 没装、`program` 写错，或程序文件不在 | `program` 只认 8 个映射入口名；没装告知去「设置 → CLI」安装；程序文件不在请用户删掉重装 |
| PS / EPS 栅格化或 PDF 复杂后处理失败、报 Ghostscript / gs 错误 | Ghostscript 没能启动、策略未放行或文件有问题 | 把原文告诉用户；PS / EPS **不要换路子绕策略**，若是 PDF 则回到正常首选的内置 `pdftoppm` / `read_document` / `document_screenshot` |
| 中文文字空白 / 方框 | 字体名写错（`-font` 只认 `imagemagick -list font` 里的名字），或用了没有中文字形的字体 | stderr 有 `UnableToReadFont '…'` 就是名字不对：改用 `WenQuanYi-Micro-Hei` 或 `WenQuanYi-Zen-Hei`；还不行改英文 / 数字标注并如实告诉用户 |
| 被策略拒绝（代理、网络取图、管道、MSL） | 安全加固配置生效 | 如实说明这个能力在手机上被策略关掉；不要改配置或换写法绕过 |
| 某个格式 / SVG / RAW 打不开或渲染不对 | 该格式或复杂 SVG 没有保证，或文件本身有问题 | 用 `imagemagick identify` 看实际格式；如实告诉用户做不到，不要硬试 |
| `Permission denied`（碰了 Download、别的项目、工具家、受保护目录） | 被窄护栏拦下 | 绝不绕过；Download 输入 / 产物由你在工作区与下载文件夹之间搬运；受保护目录照实说不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 批量大图、复杂滤镜或 PS / EPS 处理耗时长 | 调大 `timeoutMs`（上限 `600000`）；拆成小批量，把中间结果存文件，分步做 |
