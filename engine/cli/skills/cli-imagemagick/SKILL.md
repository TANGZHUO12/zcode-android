---
name: cli-imagemagick
description: "在手机上使用外置 ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript 10.05、HEIC / AVIF 读写和两个中文字体，入口 magick 及 8 个映射入口）：和内置图像工具 / Pillow / ffmpeg 的分工与两档规则、能补的格式与能力、安全加固边界、窄权限、8 GB 内存建议、退出码与失败回话。这份技能随外置 ImageMagick 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启「ImageMagick（外置）」，且任务涉及 TIFF / PSD / ICO / 相机 RAW / SVG / PDF 等格式、透明通道 / 蒙版 / 多图合成、动图逐帧、批量改图、拼图 / 联系表、文字排版、精细滤镜或 ICC 色彩管理时使用。"
---

# 外置 ImageMagick 7.1.1（Debian 13 官方包，带 Ghostscript）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「ImageMagick（外置）」（没装这个工具时不存在；**开关关掉时也不出现**；卸载工具后消失）。

- **装了什么**：ImageMagick 7.1.1（Debian 13 官方包，Linux arm64），全部都装：133 个格式模块 + HEIC / AVIF 读写 + **Ghostscript 10.05**（读 PDF / PS / EPS）+ 文泉驿微米黑、文泉驿正黑两个中文字体。下载 53,730,088 字节（约 **52 MB**）、装好 153,526,362 字节（约 **147 MB**）。用**第二套 glibc（2.41）**（9 个老工具照旧用 2.31，PHP 和 C# 也用这套 2.41，各走各的）。
- **真机验证过（pad，App 进程里）**：能启动（`magick -version` 输出 7.1.1-43 Q16）、配置 / 格式模块 / 滤镜模块 / 字体 / 策略都能找到；模块目录里的 `.la` 描述文件必须随模块带上（libltdl 靠它定位模块），生成器已经带上。
- **控制权**：安装、卸载、开关和换档**全由用户在「设置 → CLI」里做**，你没有安装、卸载或改设置的工具。它**有两档**（默认「省着用」/「大活优先」），档位只决定平时先用内置还是先用外置，**不影响装多少**。开关关掉以后，模型和用户终端都不能用它，这份技能也会同步消失。
- **设备建议**：**建议 8 GB 内存及以上的手机使用。**
- **已经验证的**：基本格式互转（jpg/tiff/bmp/gif/webp/avif/heic/psd/ico/tga/dds/pcx/pnm/xpm）、透明通道与合成、动图拆/合帧、mogrify 批量、montage、中文文字（文泉驿字体）、SVG 转 PNG、写 PDF / EPS、经由 Ghostscript 读 PDF / EPS、安全策略拦截、窄权限、中文文件名、1200 万像素图的常见操作和内存峰值。
- **还没有逐项验证的**：相机 RAW 输入、ICC / HDR / OpenEXR、复杂 SVG 的渲染效果、中文 PDF 的字体显示（嵌入字体的 PDF 读取正常）、资源上限里线程数的实际效果。

---

## 一、和内置图像工具 / Pillow / ffmpeg 的分工

| 场景 | 用什么 |
|---|---|
| 看图片底子、看视频 / 音频信息、抽帧看画面、质检 | 内置 `media` 技能的工具（`media_info` / `video_probe` / `video_frames` 等） |
| 单张图片转格式 / 压缩 / 裁剪 / 加水印 / 调色 / 拼接 | 内置 `image_convert` / `image_edit`：更快、更省内存，模型写起来也简单 |
| 更细的像素处理（写代码） | 内置 `python_run` + Pillow |
| 内置图像工具和 Pillow 都做不到的格式 / 能力（见第四节） | 外置 `ImageMagick`（用户装了并开着时） |
| 视频 / 音频剪辑、转码、字幕、软字幕轨 | 内置媒体工具或外置 `ffmpeg`（`cli-ffmpeg`）；**不要拿 ImageMagick 替代音视频工具** |

**三条不变的底线（两档都遵守）**

1. **用户点名听用户的**：用户明确要求用 `ImageMagick` / `magick` 时照办；如果开关在会话中途被关掉，按第九节如实告知去「设置 → CLI」打开开关，**不要自行绕过或擅自换路子**。
2. **单张的常规活永远先走内置**：转格式、压缩、裁剪、加水印、调色、简单拼接，内置 `image_convert` / `image_edit` 够用就先用它；需要更细的像素处理用 `python_run` + Pillow。
3. **内置做不到的，两档都用 ImageMagick**：TIFF / PSD / ICO / TGA / DDS / 相机 RAW（CR2 / CR3 / NEF / ARW / DNG）等格式、SVG 转 PNG、动图逐帧 / 合帧、透明通道 / 蒙版 / 多图合成、一次改一整个目录、拼图 / 联系表、文字排版、精细滤镜、ICC 色彩管理、AVIF 输出、读 PDF / PS / EPS（靠 Ghostscript）。

**两档的区别**

- **省着用（默认）**：平时用内置 `image_convert` / `image_edit`（更细的像素处理用 `python_run` + Pillow）；只有内置做不到的（TIFF / PSD / 相机 RAW / SVG / ICO 这类格式、透明通道和多图合成、动图逐帧、一次改一整个目录、`montage` 拼图、精细滤镜和文字排版）才用外置 ImageMagick。
- **大活优先**：成批的图、大尺寸的图、多步处理直接用外置 ImageMagick；单张的转格式 / 压缩 / 裁剪 / 加水印仍用内置。

**常见场景对照**

| 场景 | 省着用（默认） | 大活优先 |
|---|---|---|
| 单张 JPG / PNG / WebP / HEIC / AVIF 转格式、压体积、裁剪、加水印 | 内置 `image_convert` / `image_edit` | 内置 `image_convert` / `image_edit` |
| TIFF / PSD / ICO / 相机 RAW、SVG 转 PNG、读 PDF、透明 / 蒙版 / 多图合成、动图逐帧、拼图、文字排版、精细滤镜 | **外置 ImageMagick** | **外置 ImageMagick** |
| 一整个目录批量缩放 / 转格式 / 加水印（`mogrify`） | 先用内置逐个做；批量或内置做不到时用 **外置 ImageMagick** | **外置 ImageMagick** |
| 一批大图或多步处理链 | 内置够用就内置，超限或内置做不到再切 **外置 ImageMagick** | **外置 ImageMagick** |

---

## 二、入口：`magick` 主入口和 8 个映射入口

主入口是 `magick`，子命令写在它后面：`magick convert …`、`magick identify …`。另外 8 个映射入口等价于 `magick` 后跟同名子命令：

| 入口 | 等价于 | 用途 |
|---|---|---|
| `convert` | `magick convert` | 改图、转格式 |
| `identify` | `magick identify` | 看尺寸、格式、EXIF |
| `mogrify` | `magick mogrify` | 原地批量改 |
| `composite` | `magick composite` | 合成 |
| `montage` | `magick montage` | 拼图 / 联系表 |
| `compare` | `magick compare` | 比较两张图 |
| `conjure` | `magick conjure` | 跑 MSL 脚本（**策略里默认关了，见第四节**） |
| `stream` | `magick stream` | 按矩形流式取像素 |

```bash
magick -version
magick identify 图片.png
magick convert 输入.png 输出.jpg
identify 图片.png
mogrify -resize 1200x 图片目录/*.jpg
```

用 `cli_run` 调时：主入口不给 `program`；映射入口用 `program` 选（下面代码块里的 `magick` 只是命令的样子——`cli_run` 里 `name` 填 `imagemagick`、`args` 是 `magick` 后面的部分）：

```json
{ "name": "imagemagick", "args": ["-version"] }
{ "name": "imagemagick", "args": ["convert", "输入.png", "输出.jpg"], "timeoutMs": 300000 }
{ "name": "imagemagick", "program": "mogrify", "args": ["-resize", "1200x", "图片目录/*.jpg"], "timeoutMs": 300000 }
```

五条硬规矩（8 个映射入口用 `program` 选的走法已在真机验证，等价于 `magick` 后跟同名子命令）：

1. **没有 `imagemagick-convert`、`magick-identify` 这类带前缀的入口**：用 `magick <子命令>`，或者用 `convert` / `identify` 等 8 个映射入口。**在命令行里直接跑时没有叫 `magick` 的命令**（真机验证：写 `magick …` 是 `command not found`、退出码 127）——主入口写 `imagemagick …`（等于 `magick …`），映射入口写 `convert …` / `identify …`。
2. **`conjure` 不要用**：MSL 脚本类模块被安全策略关掉了；要批处理就用 `mogrify` 或命令行循环。
3. **`zc_cli imagemagick …` 只等价于 `magick …`**（主入口）；`convert` / `identify` 等映射入口在交互 shell 里有同名函数，`cli_run` 里用 `program` 选。
4. **写进独立 `.sh` 脚本文件时函数就不在了**：照 `~/.zcode/cli-tools.sh` 文件头注释里的完整写法经启动器调 `files/cli/imagemagick/bin/magick`，后面接子命令和参数（工具的家是 App 数据目录下的 `files/cli-home/imagemagick`）。
5. **不要把长输出整段打印出来**：`cli_run` 的 stdout、stderr 各截断 **200 KB**，默认超时 **120 秒**、最长 **600 秒**；看元信息优先 `magick identify`，跑不完的分步做。

具体子命令和参数以 **`magick --help`**、**`magick <子命令> --help`** 为准，不要凭记忆猜选项。

---

## 三、能做什么

- **格式互转**：TIFF、PSD、ICO、TGA、DDS、PCX、XCF、DICOM 等 133 个格式模块；相机 RAW（CR2 / CR3 / NEF / ARW / DNG / RAF 等）也能读。
- **SVG 转 PNG**：内置的简化渲染器，复杂 SVG 不保证效果。
- **HEIC / AVIF 读写**：libheif 插件；AVIF 输出可用。
- **透明通道、蒙版、多图合成**：`composite`、`-compose`、蒙版等。
- **动图逐帧拆帧、合帧、优化 GIF**：`-coalesce`、`-delay`、`-loop` 等。
- **一次改一整个目录**：`mogrify`。
- **拼图 / 联系表**：`montage`。
- **文字排版**：位置、描边、字号。字体名用 `magick -list font` 里的名字：中文用 `WenQuanYi-Micro-Hei`（微米黑）或 `WenQuanYi-Zen-Hei`（正黑），拉丁字母用 `DejaVu-Sans` / `DejaVu-Serif`（随工具带了这些字体）。**字体名写错时 ImageMagick 只在 stderr 给一条 `UnableToReadFont` 警告，退出码还是 0，字没画出来**；`DejaVu` 这类没有中文字形的字体写中文不报错、但中文是空的——写完要看 stderr。
- **精细滤镜**：形态学、卷积、阈值、抖动、色彩量化、`compare` 差异比较等。
- **ICC 色彩管理、HDR / OpenEXR**。
- **读 PDF / PS / EPS**：靠一起装的 Ghostscript 10.05（**写 PDF / PS / EPS 是 ImageMagick 自己就能做的**）。

---

## 四、做不到和限制（安全加固在它自己的配置里）

- **外部代理只放行 Ghostscript**：`delegates.xml` 全禁后按名单只放行 `gs` 的 10 条代理；**不能调 curl / ffmpeg / rsvg-convert / libreoffice / display / lpr 等外部程序**。
- **不能联网取图**：`url` / `http` / `https` / `ftp` / `ftps` 已关闭，不能拿 `magick` 直接抓远程图片。
- **不能用管道**：文件名写成 `|命令` 的管道用法已关闭。
- **不能用 MSL 脚本和危险模块**：`msl`、`video`、`x`、`dot`、`html` 等关闭；`conjure` 用不了；`@文件` 读文件也已关闭。
- **资源上限收到手机档**：内存、映射、像素、磁盘、线程（**限 4**）由 `policy.xml` 限制；policy 是上限，`-limit` 只能往下调，不能往上报。
- **不能自己改 policy / 配置**：程序目录和配置只读；也不要让用户去改，安全加固是有意的。
- **不是 ffmpeg**：不做音视频压制、转码、字幕；这些走 `media` 或 `cli-ffmpeg`。
- **不能保证所有冷门格式和复杂 SVG**：遇到解不开 / 渲染不对的文件如实告诉用户，不要换路子硬试。

---

## 五、常用例子（下面这些例子里的格式、批量、拼图、动图、中文文字、PDF 转 PNG 都已在真机验证）

```bash
# 格式转换（TIFF → PNG）
magick convert 输入.tif 输出.png

# 改尺寸 / 控制质量
magick convert 输入.jpg -resize 1200x800 -quality 85 输出.jpg

# 批量改一整个目录（mogrify 原地改，先确认用户有备份）
mogrify -resize 1200x\> -path 输出目录 图片目录/*.jpg

# 拼图 / 联系表
montage 图1.jpg 图2.jpg -tile 2x1 -geometry +4+4 拼图.jpg

# 动图拆帧
mkdir 帧
magick 动画.gif -coalesce 帧/frame-%03d.png

# 动图合帧
magick -delay 20 -loop 0 帧/frame-*.png 动画.gif

# 加中文文字（字体名要用 magick -list font 里的名字；真机验证过的是 WenQuanYi-Micro-Hei / WenQuanYi-Zen-Hei，
# 写「文泉驿微米黑」「SimHei」「sans-serif」都不行——会报 UnableToReadFont 警告、退出码仍是 0、字没画出来）
magick convert 输入.jpg -font WenQuanYi-Micro-Hei -pointsize 48 -fill white -stroke black -strokewidth 2 -annotate +40+80 '中文文字' 输出.jpg

# 读 PDF 第一页转 PNG（靠 Ghostscript）
magick -density 150 '文档.pdf[0]' 第1页.png
```


---

## 六、内存与耗时

- **设备建议**：**建议 8 GB 内存及以上的手机使用。**
- **两档只决定路由**：不管哪一档，安装时都是全部模块；换档不改变权限。
- **启动前会过 45% 后台内存预算检查**：清单里有内存预留（**512 MB**），不够直接拒（退出码 **126**，stderr 里有「内存不够，不启动」的人话提示）；经 `cli_run` 跑还有运行期看门狗（**1.5 GB**，超了退出码 **125**）。
- **真机量过的峰值（pad）**：1200 万像素图缩到一半约 132 MB、模糊半径 25 约 220 MB、调色+锐化约 150 MB、转 TIFF 约 129 MB、转 AVIF 约 **454 MB**；看门狗 1.5 GB 有约 3 倍余量。
- **一次只跑一个大活**：ImageMagick 的批量大图 / 多步处理，不要和内置 `python_run` / `:media` 的重活、外置 `ffmpeg` 软编、外置 Rust / JDK / Dart / C# 的大编译、外置 Python / R / Octave 的大计算、外置 ImageMagick 的批量大图处理同时跑——它们共用 45% 的后台内存预算，撞上了是被拒启（126）或被看门狗停掉（125）。
- **大图 / 批量要拆**：一张一张处理或分批跑，别把几百张大图堆在一条命令里；能用 `-limit` 往下调就更稳。

---

## 七、窄权限与下载文件夹

- 外置 ImageMagick 自己只能读写：**当前工作区**、**工具自己的家（`files/cli-home/imagemagick`，模型连读都不许）**；只能只读：自己的程序目录（含 `bin/gs` 和字体 / 配置）、配套的 glibc 2.41 运行库、CA 证书目录（`cli-certs`）、系统只读目录（`/system`、`/proc` 等）。它**没有项目依赖目录**，也不会编译。即使「文件访问范围」开了「整个存储」，外置工具依然走窄规则。
- **绝不让 ImageMagick 直接读写下载文件夹（`Download`）**，它也看不到其他项目、App 配置与凭据、引擎、日志和其他工具的家。
- **需要用下载文件夹里的素材，或交付产物时**：读输入先由你用正常文件操作拷进当前工作区；交付时把产物留在当前工作区，把路径写进回话出产物卡片（用户可点「存到下载文件夹」）；只有用户明确要求存进下载文件夹时，再由你单独搬运。
- **临时文件**：工具临时目录由启动器指到工具家目录下的 `tmp/`；工作区里的临时文件用完立刻删。被看门狗杀掉时可能留下 `magick-*` 临时文件，发现后清理。

---

## 八、退出码

| 码 | 含义 |
|---|---|
| 0 | 正常 |
| 126 | 启动前被拒：内存预算不够 / 工具被停用 / 工作区不合法 / 清单钉死的环境变量没设上 |
| 127 | 没装、`program` 写错或程序文件不在 |
| 124 / 125 | 超时 / 超出内存看门狗上限（只有 `cli_run` 这条道会报；命令行直跑没有看门狗） |
| 其它 | 程序自己的退出码，原样透传 |

---

## 九、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把报错原文告诉用户；说明建议 8 GB 内存及以上的手机使用；等其他重任务结束再试 |
| 退出码 126（提示已停用） | 用户把「ImageMagick（外置）」的开关关了 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「环境变量 … 设不上」 | 启动器按清单设 `MAGICK_CONFIGURE_PATH` / `GS_LIB` 等变量时没设上（正常不该出现） | 把报错原文如实告诉用户，请用户到「设置 → CLI」里删掉重装；不要自己去设这些变量绕 |
| 退出码 127 | 没装、`program` 写错，或程序文件不在 | `program` 只认 8 个映射入口名；没装就告知去「设置 → CLI」安装；程序文件不在就请用户到那里删掉重装；你没有安装工具 |
| 退出码 125（`cli_run`），返回里带「内存超过上限」 | 进程组内存超过看门狗上限（**1.5 GB**） | 如实把退出码和报错原文告诉用户；建议拆成小批量、缩小尺寸、不要并行跑重活 |
| 读 PDF / PS / EPS 失败、报 Ghostscript / gs 相关错误 | Ghostscript 没能启动、策略未放行或文件本身有问题 | 如实把报错原文告诉用户；先用内置文档工具读 PDF 文字（ImageMagick 读 PDF 需要一起装的 Ghostscript）；**不要换路子去绕策略** |
| 中文文字显示成空白 / 方框 | 字体名写错（`-font` 只认 `magick -list font` 里的名字，`SimHei` / `黑体` / `sans-serif` / 「文泉驿微米黑」这类都不行），或者用了没有中文字形的字体（`DejaVu` 写中文不报错但是空的） | stderr 里有 `UnableToReadFont '…'` 就是名字不对：中文改用 `WenQuanYi-Micro-Hei` 或 `WenQuanYi-Zen-Hei` 重画；还不行改成英文 / 数字标注，并如实告诉用户 |
| 被策略拒绝（代理、网络取图、管道、MSL 等） | ImageMagick 的安全加固配置生效 | 如实说明这个能力在手机上被安全策略关掉了；不要改配置或换写法绕过 |
| 某个格式 / SVG / RAW 打不开或渲染不对 | 该格式或复杂 SVG 没有保证，或文件本身有问题 | 用 `magick identify` 看实际格式；如实告诉用户做不到，不要硬试 |
| `Permission denied` / `No such file or directory`（碰了 `Download`、其他项目、工具的家或受保护目录） | 被外置工具的窄护栏拦下 | 绝不绕过；涉及下载文件夹的输入 / 产物按第七节先由你在工作区与下载文件夹之间搬运；涉及受保护目录或工具家目录照实告知不允许访问 |
| 命令超时（超过 `timeoutMs` / 600 秒） | 批量大图、复杂滤镜或 PDF 渲染耗时长 | 调大 `timeoutMs`（上限 `600000`）；拆成小批量，把中间结果存成文件，分步做 |
