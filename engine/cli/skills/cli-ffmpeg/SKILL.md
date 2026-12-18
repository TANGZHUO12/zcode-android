---
name: cli-ffmpeg
description: "在手机上使用外置 ffmpeg（GPL 9.1，单程序、不含 ffprobe/ffplay）以及和内置 15 个媒体工具分工：讲清两档切换、烧中文字幕字体写法、1080p/4K 软编内存预警、HTTPS 证书校验、窄权限与临时文件规矩、开关关着怎么回话。这份技能随 ffmpeg 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 ffmpeg，且任务涉及音视频剪辑、无损快剪、转码、MP3/GIF/MKV/软字幕、烧字幕、4K 或批量媒体处理、或者拿不准该用内置媒体工具还是 ffmpeg 时使用。"
---

# 外置 ffmpeg（和内置 15 个媒体工具怎么分工）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了外置 `ffmpeg`（没装这个工具时不存在；**开关关掉时也不出现**；卸载工具后消失）。

- **装了什么**：官方 Linux（glibc）非共享 GPL 版 FFmpeg 9.1，**只装了 `ffmpeg` 一个程序，没有 `ffprobe`、没有 `ffplay`**。看文件底子优先用内置 `media_info` / `video_probe`；需要看更细流信息时可用 `ffmpeg -hide_banner -i <文件>`（stderr 会打印轨道与编码详情）。
- **控制权**：安装、卸载、开关和换档**全由用户在「设置 → CLI」里做**，你没有安装、卸载或改设置的工具。开关关掉以后，模型和用户终端都不能用它。

---

## 一、外置 ffmpeg 和内置 15 个媒体工具的区别

| 维度 | 内置 15 个媒体工具（`media` 技能） | 外置 `ffmpeg`（CLI） |
|---|---|---|
| 编解码方式 | 安卓系统 **MediaCodec 硬件编解码**，常规 1080p 重编码、合成、烧硬字幕省电、发烫少 | **纯 CPU 软编**（无硬件加速），重编码明显更耗电、更吃内存 |
| 看图与质检 | `video_frames` / `image_frames` / `audio_probe` **直接把预览图/联系表回传给你**；原生解 HEIC / AVIF / WebP | 只输出文件，不自动贴图给模型；无 `ffprobe` |
| 保护机制 | 自带 **45% 后台内存预算检查**、重活互斥锁、`background: true` 进度查询、取消自动删 `.part` | 启动前过 **45% 后台内存预算检查**（预估 512 MB），`cli_run` 有 **1.5 GB** `VmRSS` 看门狗；**没有 `:media` 重活互斥锁**，异常中止不自动删半截文件 |
| 功能上限 | 只出 H.264 MP4（默认 1080p 封顶，不出 4K）；总是重编码（无 `-c copy`）；不出 MP3/GIF/MKV/WebM/H.265；MP4 装不了软字幕轨；输入限 **2 GB / 30 分钟**（`audio_edit` 限 **10 分钟**）；变速会变调；不做画中画/抠像/转场/HDR→SDR | **全补齐**：`-c copy` 无损快剪/换封装、MP3(`libmp3lame`)/Opus/GIF/MKV/WebM/H.265(`libx265`)/4K、MP4(`mov_text`)/MKV 软字幕、ASS 烧录、`atempo` 不变调变速、`soxr` 重采样、`loudnorm` 响度归一、`overlay`/`chromakey`/`xfade`/`eq`/`delogo`/`cropdetect`/`vidstab`、命令行批量循环 |
| 文件权限 | 工作区 + Download（跟随权限设置） | **更窄**：仅当前工作区、自己家、本项目依赖目录专属块（`ffmpeg-cache`）、自己程序目录（只读）、CA 证书目录与系统只读（含 `/system/fonts`）；**绝不碰下载文件夹（Download）** |

---

## 二、冲突时怎么选：两档决策规则

动手前先看当前是哪一档（写在工具表里 `cli_list` / `cli_run` 的说明里；拿不准就调一次免确认的 `cli_list` 确认）。**不要自己改开关或档位**。

### 三条不变的底线（两档都遵守）

1. **用户点名听用户的**：用户明确说用 `ffmpeg` 或用内置媒体工具，照办；若 `ffmpeg` 开关在会话中途被用户关掉了，按第五节如实告知去「设置 → CLI」打开开关，**不要擅自换路子**。
2. **看底子、抽帧看画面、质检、常规单图处理永远走内置**：
   - 看信息用 `media_info` / `video_probe`；看画面/挑封面用 `video_frames`（直接回联系表图）；成片质检用 `video_verify`；
   - 单张图片转格式/改图（尤其是 HEIC / AVIF / WebP）用 `image_convert` / `image_edit`；内置做不到的图片格式 / 批量 / 合成等，用户装了外置 ImageMagick 时按 `cli-imagemagick` 走（本技能只管音视频）。
3. **内置明确做不到的，两档都用 `ffmpeg`**：
   - 无损快剪、无损拼接、换封装（`-c copy`）；
   - 输出 MP3、高质量 GIF（`palettegen` + `paletteuse`）、MKV、WebM、H.265 / AV1；
   - 给 MP4（`mov_text`）/ MKV 封装软字幕轨、烧录带复杂样式的 ASS 字幕；
   - 输出 4K、或输入超过 **2 GB / 30 分钟**（音频编辑超过 **10 分钟**）；
   - 变速不变调（`atempo` / `rubberband`）、高质量重采样（`soxr`）、响度归一（`loudnorm`）；
   - 画中画（`overlay`）、绿幕抠像（`chromakey`）、转场（`xfade`）、视频防抖（`vidstab`）、去角标（`delogo`）、自动裁黑边（`cropdetect`）、HDR→SDR、动图逐帧拆解。

### 两档的区别（只在「长视频 / 批处理 / 复杂滤镜」上分叉）

- **省着用（默认）**：默认走内置 15 个媒体工具。只有遇到上面第 3 条（内置做不到），或内置实际报错超限，才用 `ffmpeg`。
- **大活优先**：**长视频多段处理**、**批量处理一批音视频**（一条 shell 循环搞定，省去逐个单文件审批）、**多步复杂滤镜链或精细编码参数控制（CRF / 码率 / 像素格式）**，直接走 `ffmpeg`；单条常规 1080p 短片快速硬编、图片序列合成短片（≤120 秒）、看帧质检和单张图片仍走内置媒体工具。

### 常见场景对照表

| 场景 | 省着用（默认） | 大活优先 |
|---|---|---|
| 看信息 / 抽帧看画面 / 质检 / 单张 HEIC、WebP、JPEG 改图 | 内置媒体工具 | 内置媒体工具 |
| 无损快剪（`-c copy`）、换封装、转 MP3 / GIF / MKV / H.265、嵌软字幕轨、4K 或超 2 GB/30 分钟、不变调变速、画中画/抠像/去水印 | **`ffmpeg`** | **`ffmpeg`** |
| 单条 1080p 以内短视频裁剪/压缩、图片序列合成（≤120 秒）、简单硬字幕 | 内置媒体工具（硬编省电） | 内置媒体工具（若需精确控 CRF/多滤镜再走 `ffmpeg`） |
| 批量转码/裁剪/提音轨（几十个文件）、长视频多步滤镜组合出片 | 先用内置，超限或受重活锁卡住再切 `ffmpeg` | **`ffmpeg`** |

---

## 三、烧文字与烧中文字幕的字体铁律（真机实测）

安卓上**没有 `/etc/fonts/fonts.conf`**，直接照抄电脑上的 ffmpeg 字幕命令会失败或**悄悄不出字**。必须严格按下面写法：

1. **用 `drawtext` 叠加文字 / 水印**：**必须显式传 `fontfile=`**，绝不能省略（省略直接退出码 254 报 `Cannot find a valid font for the family Sans`）：
   - 中文：`drawtext=fontfile=/system/fonts/NotoSansCJK-Regular.ttc:text='你好世界':fontsize=36:fontcolor=white:borderw=2:x=(w-text_w)/2:y=h-80`
   - 英文：`drawtext=fontfile=/system/fonts/Roboto-Regular.ttf:text='Hello':fontsize=36:fontcolor=white:x=40:y=40`
2. **用 `subtitles=` 烧录 SRT / ASS 中文字幕**：**必须同时指定 `fontsdir=/system/fonts` 和 `force_style='FontName=Noto Sans CJK SC,...'`**。
   - 只写 `subtitles=sub.srt` 或只写 `subtitles=sub.srt:fontsdir=/system/fonts`（不设 `force_style`），`libass` 找不到 SRT 默认字体 `Arial`，**退出码仍为 0，但画面上一个字都不会画出来**！
   - 正确写法示例：
     ```bash
     ffmpeg -hide_banner -y -i in.mp4 \
       -vf "subtitles=sub.srt:fontsdir=/system/fonts:force_style='FontName=Noto Sans CJK SC,FontSize=24'" \
       -c:v libx264 -preset fast -crf 23 -threads 2 -c:a copy "$TMPDIR/out.part.mp4" \
       && mv "$TMPDIR/out.part.mp4" out_sub.mp4
     ```
   - 不同机型字体文件略有差异，首次烧字幕前先 `ls /system/fonts` 核对（如 `NotoSansCJK-Regular.ttc`、`NotoSerifCJK-Regular.ttc`、`DroidSansFallback.ttf`）；烧完后建议用内置 `video_frames` 抽 1–2 帧肉眼确认字确实在画面上。

---

## 四、内存预警、线程与安全规矩

### 1. 内存实测基线、硬上限与线程限制

- **设备建议**：**适合 12 GB 内存及以上的手机；内存小的手机可能带不动（`ffmpeg` 做 4K 软编时尤其吃内存）**。
- **已有保护**：启动前会过 **45% 后台内存预算检查**（按 512 MB 预估留量，不够会拒启，退出码 126）；通过 `cli_run` 执行时有每秒看 `VmRSS` 的看门狗，超过 **1.5 GB** 硬上限会自动停止进程组并返回中文提示；但它**没有 `:media` 的重活互斥锁**，且命令行直跑无运行期看门狗。
- **真机实测基线**（`libx264 -preset fast -threads 2`）：
  - **1080p 软编**（5 秒 30fps）：耗时 **4.73 秒**，峰值常驻内存（`VmHWM`）约 **361 MB**（360.9 MB）；
  - **4K 软编**（3 秒 24fps）：耗时 **9.03 秒**，峰值常驻内存（`VmHWM`）飙到 **1.25 GB**（1,280.0 MB）！

**强制规矩**：
- 所有涉及视频软编或复杂滤镜的命令，**默认加 `-threads 2`**（最多 `-threads 4`），绝不用默认满核 `-threads 0`。
- 能 `-c copy` 绝不重编码；不需要 4K 时优先缩放至 1080p。
- **4K 软编高内存预警**：如果用户明确要 4K 重编码，先提醒内存占 1 GB 以上（建议 12 GB 及以上内存手机）、耗时较长且可能发热，同时加上 `-preset veryfast -x264-params rc-lookahead=10 -filter_threads 1 -threads 2` 压低帧缓冲，避免撞到 1.5 GB 硬上限或被系统 LMK 杀掉。
- **一次只跑一个大活**：`ffmpeg` 软编 / 长视频处理，不要和内置 `python_run` / `:media` 的重活、外置 `ffmpeg` 软编、外置 Rust / JDK / Dart / C# 的大编译、外置 Python / R / Octave 的大计算、外置 ImageMagick 的批量大图处理同时跑——它们共用 45% 的后台内存预算，撞上了是被拒启（126）或被看门狗停掉（125）。

### 2. 联网与 HTTPS 证书校验

- 启动器已通过 `SSL_CERT_FILE` 指向引擎内置的公共 CA 根证书包（`cli-certs/cacert.pem`），`ffmpeg` 拉取标准 HTTPS 资源时能正常完成 TLS 证书校验。
- 对体积较大、或需要多次剪辑试参数的网络音视频，仍建议先下载到当前工作区本地再处理（更稳、省流量，也避免受单次命令超时影响）。
- **严禁添加 `-tls_verify 0` 跳过 TLS 证书校验**：遇到证书校验失败（如自签名、过期或代理问题）必须如实告知用户，绝不关校验硬连。

### 3. 窄权限、下载文件夹与临时文件

- `ffmpeg` 只能读写当前工作区、自己家、本项目依赖目录专属块（`ffmpeg-cache`），只能只读自己程序目录、glibc 运行库、CA 证书目录（`cli-certs`）和系统只读目录（含 `/system/fonts`）。即使「文件访问范围」开了「整个存储」，外置工具仍走窄规则。
- **绝不让 `ffmpeg` 直接读写下载文件夹（`Download`）**：输入在下载文件夹时，你先拷进工作区再跑；成品先落工作区（如 `.zcode/artifacts/media/`），在回话写出路径出产物卡片，用户需要存下载文件夹时再由你单独搬过去（或让用户点卡片上的「存到下载文件夹」）。
- **不留半截脏文件与临时垃圾**：先输出到 `$TMPDIR/<名>.part.<后缀>`，确认退出码为 0 再 `mv` 到工作区最终路径；失败时立刻删掉 `.part`；跑完清理不再需要的中间文件。

常用命令模板与排障参数见 `references/recipes-and-limits.md`。

---

## 五、哪些做不到与失败回话

### 明确做不到的（如实说）

- **没有 `ffprobe`、`ffplay`**（只装了 `ffmpeg` 单文件；探流用内置 `media_info`/`video_probe` 或 `ffmpeg -hide_banner -i`）。
- **没有硬件编码加速**（无 MediaCodec / NVENC / VAAPI / Vulkan），不能替代电脑长时间压制大片。
- **不做配音（TTS）、不做语音听写（STT）**，也没有交互播放窗口。
- 内核版本低于 `4.18.20` 的极老旧安卓设备可能触发 `FATAL: kernel too old`（静态 ABI 标记限制），遇到即如实说明。

### 遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 开关已关 / 提示「已停用」（退出码 126） | 用户在「设置 → CLI」里把 `ffmpeg` 关掉了（例如会话中途被关） | 如实告知 `ffmpeg` 当前已关闭（模型和终端都不能用），请用户到「设置 → CLI」打开开关后再试，**不要自行绕过或擅自换路子**（若内置媒体工具能先替着做，先征求用户同意再改用） |
| `Cannot find a valid font` / 烧完字幕退出码 0 却看不到字 | 漏传 `fontfile=` 或 `subtitles=` 漏传 `fontsdir` + `force_style` | 按第三节补全 `/system/fonts/` 字体路径与 `FontName`，并用 `video_frames` 复核 |
| `certificate verify failed`（退出码 251） | 目标站点证书过期、自签名，或网络代理/系统时间异常（公共 CA 根证书已通过 `SSL_CERT_FILE` 提供） | **绝不加 `-tls_verify 0` 关闭证书校验**；把证书报错原文如实告诉用户确认站点或网络环境 |
| `No such file or directory`（254）/ `Permission denied`（243） | 碰了下载文件夹、其他项目或受保护目录 | 绝不绕过；若是下载文件夹文件，先搬进工作区；其余照实告知不允许访问 |
| 进程被信号终止、超预算拒启（126）或超时 | 后台内存超 45% 预算、4K / 高帧率软编撞 1.5 GB 硬上限，或单次命令超 `cli_run` 600 秒上限 | 删掉 `.part` 半截文件；如实告知信号/报错、内存预算或时长问题，建议等其他重任务结束、降 1080p、分段剪辑或改用 `-c copy` |
| `ffprobe: not found` | 本环境刻意只装了 `ffmpeg` 单文件 | 改用内置 `media_info` / `video_probe`，或用 `ffmpeg -hide_banner -i <文件>` 看轨道信息 |
| 未装 `ffmpeg`（理论上没装或开关关着时不会看到本技能） | 工具未装或已损坏 | 请用户到「设置 → CLI」里点开 `ffmpeg` 查看介绍并安装（装好不用重启；你没有安装工具） |
