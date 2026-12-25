---
name: cli-ffmpeg
description: "在手机上使用 ffmpeg（外置）（GPL 9.1，单程序、不含 ffprobe/ffplay）以及和内置媒体工具（15 个处理工具，另有 media_status/media_cancel，共 17 个 MCP 工具）分工：讲清两档切换、烧中文字幕字体写法、1080p/4K 软编内存预警、HTTPS 证书校验、窄权限与临时文件规矩、开关关着怎么回话。这份技能随 ffmpeg 出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启外置 ffmpeg，且任务涉及音视频剪辑、无损快剪、转码、MP3/GIF/MKV/软字幕、烧字幕、4K 或批量媒体处理、或者拿不准该用内置媒体工具还是 ffmpeg 时使用。"
---

# ffmpeg（外置）（和内置 15 个处理工具怎么分工）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「ffmpeg（外置）」（开关关掉时这份技能不出现）。控制权在「设置 → CLI」，通用权限、退出码、排错见 `cli` 技能；版本钉死 FFmpeg 9.1（不升版，新能力另立新工具）。

- **装了什么**：官方 Linux（glibc）非共享 GPL 版 FFmpeg 9.1，**只装了 `ffmpeg` 一个程序，没有 `ffprobe`、没有 `ffplay`**。看文件底子优先用内置 `media_info` / `video_probe`；需要更细流信息时可用 `ffmpeg -hide_banner -i <文件>`（stderr 会打印轨道与编码详情）。
- **设备建议**：**适合 12 GB 内存及以上的手机**；内存小的手机可能带不动（4K 软编尤其吃内存）。它有两档（默认「省着用」/「大活优先」），档位只决定路由，不影响权限或装多少。

---

## 一、ffmpeg（外置）和内置 15 个处理工具的区别

内置 `media` 技能共 17 个 MCP 工具：**15 个处理工具**，另有 `media_status` / `media_cancel`（共 17 个 MCP 工具）；下面说的「内置 15 个处理工具」不包含这两个查进度 / 取消工具。

| 维度 | 内置 15 个处理工具（`media` 技能；另有 `media_status` / `media_cancel`，共 17 个 MCP 工具） | 外置 `ffmpeg`（CLI） |
|---|---|---|
| 编解码方式 | 安卓系统 **MediaCodec 硬件编解码**，常规 1080p 重编码、合成、烧硬字幕省电、发烫少 | **纯 CPU 软编**（无硬件加速），重编码明显更耗电、更吃内存 |
| 看图与质检 | `video_frames` / `image_frames` / `audio_probe` 直接把预览图回传给你；原生解 HEIC / AVIF / WebP | 只输出文件，不自动贴图；无 `ffprobe` |
| 保护机制 | 45% 后台内存预算、重活互斥锁、`background: true` 进度查询、取消自动删 `.part` | 启动前过 **45% 后台内存预算**（预估 512 MB），`cli_run` 有 **1.5 GB** `VmRSS` 看门狗；**没有 `:media` 重活互斥锁**，异常中止不自动删半截文件 |
| 功能上限 | 只出 H.264 MP4（默认 1080p 封顶，不出 4K）；总是重编码（无 `-c copy`）；不出 MP3/GIF/MKV/WebM/H.265；MP4 装不了软字幕轨；输入限 **2 GB / 30 分钟**（`audio_edit` 限 **10 分钟**）；变速会变调；不做画中画/抠像/转场/HDR→SDR | **全补齐**：`-c copy` 无损快剪/换封装、MP3(`libmp3lame`)/Opus/GIF/MKV/WebM/H.265(`libx265`)/4K、MP4(`mov_text`)/MKV 软字幕、ASS 烧录、`atempo` 不变调变速、`soxr` 重采样、`loudnorm` 响度归一、`overlay`/`chromakey`/`xfade`/`eq`/`delogo`/`cropdetect`/`vidstab`、命令行批量循环 |
| 文件权限 | 工作区 + Download（跟随权限设置） | **更窄**：仅当前工作区、自己家、本项目依赖目录专属块（`ffmpeg-cache`）、自己程序目录（只读）、CA 证书目录与系统只读（含 `/system/fonts`）；**绝不碰 Download** |

---

## 二、冲突时怎么选：两档决策规则

动手前先看当前是哪一档（写在 `cli_list` / `cli_run` 的说明里；拿不准就调一次免确认的 `cli_list`）。**不要自己改开关或档位**。

1. **用户点名听用户的**：明确说用 ffmpeg 或用内置媒体工具就照办；若开关在会话中途被用户关掉，按第五节如实告知去「设置 → CLI」打开开关，**不要擅自换路子**。
2. **看底子、抽帧看画面、质检、常规单图处理永远走内置**：看信息用 `media_info` / `video_probe`；看画面 / 挑封面用 `video_frames`（直接回联系表图）；成片质检用 `video_verify`；单张图片转格式 / 改图（尤其 HEIC / AVIF / WebP）用 `image_convert` / `image_edit`；内置做不到的图片格式 / 批量 / 合成等，用户装了「ImageMagick（外置）」时按 `cli-imagemagick` 走（本技能只管音视频）。
3. **内置明确做不到的，两档都用 `ffmpeg`**：无损快剪 / 拼接 / 换封装（`-c copy`）；输出 MP3、高质量 GIF（`palettegen` + `paletteuse`）、MKV、WebM、H.265 / AV1；给 MP4（`mov_text`）/ MKV 封装软字幕轨、烧录复杂样式 ASS 字幕；输出 4K、或输入超过 **2 GB / 30 分钟**（音频编辑超过 **10 分钟**）；变速不变调（`atempo` / `rubberband`）、高质量重采样（`soxr`）、响度归一（`loudnorm`）；画中画（`overlay`）、绿幕抠像（`chromakey`）、转场（`xfade`）、视频防抖（`vidstab`）、去角标（`delogo`）、自动裁黑边（`cropdetect`）、HDR→SDR、动图逐帧拆解。
4. **两档区别（只在「长视频 / 批处理 / 复杂滤镜」上分叉）**：**省着用（默认）**——默认走内置 15 个处理工具，只有上面第 3 条或内置超限才用 `ffmpeg`；**大活优先**——长视频多段处理、批量处理一批音视频、多步复杂滤镜链或精细编码参数控制（CRF / 码率 / 像素格式）直接走 `ffmpeg`，单条常规 1080p 短片快速硬编、图片序列合成短片（≤120 秒）、看帧质检和单张图片仍走内置。

---

## 三、烧文字与烧中文字幕的字体铁律（真机实测）

安卓上**没有 `/etc/fonts/fonts.conf`**，直接照抄电脑上的 ffmpeg 字幕命令会失败或**悄悄不出字**：

1. **`drawtext` 叠加文字 / 水印**：**必须显式传 `fontfile=`**（省略直接退出码 254 报 `Cannot find a valid font for the family Sans`）：
   - 中文：`drawtext=fontfile=/system/fonts/NotoSansCJK-Regular.ttc:text='你好世界':fontsize=36:fontcolor=white:borderw=2:x=(w-text_w)/2:y=h-80`
   - 英文：`drawtext=fontfile=/system/fonts/Roboto-Regular.ttf:text='Hello':fontsize=36:fontcolor=white:x=40:y=40`
2. **`subtitles=` 烧录 SRT / ASS 中文字幕**：**必须同时指定 `fontsdir=/system/fonts` 和 `force_style='FontName=Noto Sans CJK SC,...'`**。只写 `subtitles=sub.srt` 或漏 `force_style`，libass 找不到 SRT 默认字体 `Arial`，**退出码仍为 0 但一个字都不画**。
   - 先建好输出目录（如 `mkdir -p .zcode/artifacts/ffmpeg`），输出先写工作区里的 `.part`，成功再改名：
     ```bash
     mkdir -p .zcode/artifacts/ffmpeg
     ffmpeg -hide_banner -y -i in.mp4 \
       -vf "subtitles=sub.srt:fontsdir=/system/fonts:force_style='FontName=Noto Sans CJK SC,FontSize=24'" \
       -c:v libx264 -preset fast -crf 23 -threads 2 -c:a copy .zcode/artifacts/ffmpeg/out.part.mp4 \
       && mv .zcode/artifacts/ffmpeg/out.part.mp4 out_sub.mp4
     ```
   - 不同机型字体文件略有差异，首次烧字幕前先 `ls /system/fonts` 核对；烧完建议用内置 `video_frames` 抽 1–2 帧肉眼确认字确实在画面上。

---

## 四、内存、线程、证书与权限

- **内存与线程**：启动前过 45% 后台内存预算（按 **512 MB** 预估留量，不够退出码 126）；通过 `cli_run` 执行时有每秒看 `VmRSS` 的看门狗，超过 **1.5 GB** 硬上限自动停止进程组；**没有 `:media` 的重活互斥锁**，命令行直跑无运行期看门狗。**4K 软编峰值会到 1 GB 以上**，实测基线（1080p / 4K 耗时与内存）见 `references/recipes-and-limits.md`。
  - **强制规矩**：所有视频软编或复杂滤镜**默认加 `-threads 2`**（最多 `-threads 4`），绝不用默认满核 `-threads 0`；能 `-c copy` 绝不重编码；不需要 4K 时优先缩到 1080p。用户明确要 4K 重编码时先提醒内存占 1 GB 以上（建议 12 GB 及以上内存手机）、耗时较长且可能发热，同时加 `-preset veryfast -x264-params rc-lookahead=10 -filter_threads 1 -threads 2` 压低帧缓冲。**一次只跑一个大活**（见 `cli`）。
- **联网与 HTTPS 证书**：启动器通过 `SSL_CERT_FILE` 指向引擎内置公共 CA 根证书包（`cli-certs/cacert.pem`），`ffmpeg` 拉取标准 HTTPS 资源能正常校验。网络音视频建议先下载到当前工作区本地再处理。**严禁添加 `-tls_verify 0` 跳过 TLS 证书校验**：证书校验失败如实告知用户。
- **窄权限与下载文件夹**：`ffmpeg` 只能读写当前工作区、自己家、本项目依赖目录 `ffmpeg-cache`；只读自己程序目录、glibc 运行库、CA 证书目录（`cli-certs`）、系统只读目录（含 `/system/fonts`）。即使开了「整个存储」仍走窄规则。**绝不让 `ffmpeg` 直接读写 Download**：输入在 Download 时你先拷进工作区；成品先落工作区（如 `.zcode/artifacts/ffmpeg/`），确认不是 `.part` 后用 `present_file` 出卡，用户需要存下载文件夹时再由你单独搬过去。
- **不留半截脏文件与临时垃圾**：**输出先写到当前工作区里的 `.part`（如 `.zcode/artifacts/ffmpeg/<名>.part.<后缀>`）**，确认退出码 0 再 `mv` 到最终路径；失败立刻删 `.part`；跑完清理中间文件。**不要用模型 shell 的 `$TMPDIR` 交接**（那是 App 缓存，外置工具没权限）；工具进程内部的临时目录由启动器指到工具家 `tmp/`。通用权限、退出码回话见 `cli`。

---

## 五、脚本写法、`cc` / `builtin` / `serve` 与失败回话

- **脚本 / 构建系统写法**：交互 shell 的 `ffmpeg` 函数不在时，用统一入口 `zc-tool run`（工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调；脚本 / 构建系统仍写完整路径）：

  ```bash
  "$ZCODE_NATIVE_DIR/libzctool.so" run ffmpeg -hide_banner -i input.mp4 -c copy out.mp4
  ```

  退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余是 ffmpeg 自己的退出码。`cli_run` 里 `name` 填 `"ffmpeg"`，默认超时 120 秒、上限 **600 秒**，长任务分步。
- **`cc` 不适用**：`cc ffmpeg` 没有 libav* 开发头（只按通用 C 库带 glibc 头），ffmpeg 命令行本身不加载 `.so`；`cc` 也不能当工具内部编译器（窄权限读不到工具链）。
- **`builtin` 与转递**：ffmpeg 自身不调外部命令，`builtin` 的十个（`make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz`）在它内部用不上；包装脚本若在工具子进程里要调它们，显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`（`builtin` 不是自动拦截器，整机护栏，白名单不是隔离）。其余（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`，以及 `zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）走模型转递：不要直接调名字（会失败），也不要用 `builtin`（不提供）；输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`），模型在自己的命令行里跑完把输出放回工作区；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。**`serve` 不适用**：`cli_serve` 只支持 `php` / `python`，不含 `ffmpeg`；常驻/长任务不要指望 `cli_run` 超过 600 秒。
- **明确做不到的**：没有 `ffprobe`、`ffplay`（只装了 `ffmpeg` 单文件；探流用内置 `media_info` / `video_probe` 或 `ffmpeg -hide_banner -i`）；没有硬件编码加速（无 MediaCodec / NVENC / VAAPI / Vulkan）；不做配音（TTS）、不做语音听写（STT），没有交互播放窗口；内核版本低于 `4.18.20` 的极老旧安卓设备可能触发 `FATAL: kernel too old`，遇到即如实说明。
- **常见失败**（通用证书 / 权限 / 预算回话见 `cli`）：

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 提示「已停用」（退出码 126） | 用户关了「ffmpeg（外置）」开关 | 如实告知当前已关闭，请用户到「设置 → CLI」打开开关；**不要自行绕过或擅自换路子** |
| `Cannot find a valid font` / 烧完字幕退出码 0 却看不到字 | 漏传 `fontfile=` 或 `subtitles=` 漏传 `fontsdir` + `force_style` | 按第三节补全 `/system/fonts/` 字体路径与 `FontName`，并用 `video_frames` 复核 |
| `certificate verify failed`（退出码 251） | 目标站点证书过期、自签名，或代理 / 系统时间异常 | **绝不加 `-tls_verify 0` 关闭证书校验**；把原文告诉用户确认站点或网络环境 |
| `No such file or directory`（254）/ `Permission denied`（243） | 碰了下载文件夹、其他项目或受保护目录 | 绝不绕过；若是下载文件夹文件先搬进工作区；其余照实告知不允许访问 |
| 进程被信号终止、超预算拒启（126）或超时 | 后台内存超 45% 预算、4K / 高帧率软编撞 1.5 GB 硬上限，或单次命令超 `cli_run` 600 秒上限 | 删掉 `.part`；如实告知信号 / 报错、内存预算或时长问题，建议等其他重任务结束、降 1080p、分段或改用 `-c copy` |
| `ffprobe: not found` | 本环境刻意只装了 `ffmpeg` 单文件 | 改用内置 `media_info` / `video_probe`，或用 `ffmpeg -hide_banner -i <文件>` 看轨道信息 |

常用命令模板与实测参数见 `references/recipes-and-limits.md`。
