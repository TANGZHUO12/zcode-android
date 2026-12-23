#!/usr/bin/env node
// 媒体工具服务：一个 stdio 的 MCP 服务器（1.6.6）。
//
//   智能体 → 这里 → 引擎里的桥（media-bridge.mjs）→ App 的 :media 进程（MediaHost）→ 安卓的媒体 API
//
// 环境变量（登记配置时由 media-bridge.mjs 写进去）：
//   ZCODE_MEDIA_BRIDGE_PORT    桥监听的回环端口
//   ZCODE_MEDIA_BRIDGE_TOKEN   连接桥用的令牌
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 消息。
//
// 路径（红线，见 media-bridge.mjs 的文件头和 media-paths.mjs）：判路径的是桥——它是 :media 唯一的入口，命令从哪来都逃不过它。
// 这里只做发给桥之前的预处理（哪个参数是路径见 media-paths.mjs，和桥共用一份）：
//   - 路径开头的 `~/`、`$TMPDIR/` 先换掉（旧写法，仍然兼容），还是相对路径的按当前项目目录（process.cwd()）解析成绝对路径（做法同 browser-mcp.mjs 的文档工具）；
//     跨侧交接（模型 shell / 外置工具 ↔ 内置媒体）必须放当前工作区：模型 shell 的 $TMPDIR 是 App 缓存，外置工具没权限，不能用于交接；
//   - video_make 的 framesDir：在这里把目录列成 frames[]，每个文件到了桥里单独判一次；
//   - 不给 out：放当前项目目录的 .zcode/artifacts/media/ 下，绝不默认成输入文件本身（以前不给就写到源文件上，把原片毁了）；
//   - 只转发说明里登记过的参数；模型多写的在应答最后提醒一句，不悄悄丢掉。
// 这里自己的文件调用（列目录、读 preview）受这个进程的 Node 文件护栏约束。
//
// 图发给模型：:media 的结果里带 preview（一张给模型看的小图的绝对路径，JPEG，放在 App 的缓存目录里）时，读出来放进
// 应答的 content（type: image），排在文字前面——和 browser-mcp.mjs 的截图同一个做法（图片必须在最前面，后面跟一个文字说明）。
// preview 文件不归这里删。
//
// 长任务：合成、转码、烧字幕可能要几分钟，超过任何单次请求的合理超时。所以这四个工具
// （video_make / video_edit / subtitle_burn / audio_edit）可以给 `background: true`：立刻返回 jobId，
// 之后用 media_status 查进度、media_cancel 取消。不给就同步等（最多 600 秒）。
import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { MEDIA_PATHS, collectPaths } from "./media-paths.mjs";

const PORT = Number(process.env.ZCODE_MEDIA_BRIDGE_PORT || 0);
const TOKEN = process.env.ZCODE_MEDIA_BRIDGE_TOKEN || "";
/** 同步等的那一次最多等多久（媒体进程那边还有自己的上限）。 */
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;
const MARGIN_MS = 30_000;
/** preview 是 :media 压好的小图（几百 KB 以内）；读进来最多认这么多，超了不发、记一行日志。 */
const PREVIEW_MAX_BYTES = 1024 * 1024;
/** framesDir 里只收这几种图片。 */
const FRAME_FILE = /\.(jpe?g|png|webp)$/i;

/** 给模型看的像素上限，照实现写（ImageMath.kt 的 ImageSampling、MediaTools.kt 的 decodeScaled；和 media 技能「图片能处理多大」一致）：
 *  解码一律封顶 1200 万像素，超过的先按 2 的幂缩小再做；2400 万只是往大放、拼接的整张图、做视频每一帧的上限。 */
const PIXEL_NOTE =
  "图片能处理多大：看尺寸、看拍摄信息——多大都行（只读文件头，不解码）；转格式、改图、取动图的第一帧——1200 万像素以内按原尺寸做，" +
  "超过的工具自动先缩小（2 倍、4 倍地缩，缩到 1200 万以内）再做，裁剪、旋转也是在缩小后的那张图上做，返回的 note 里会写「原图 X 万像素，已按 Y 万像素处理」，" +
  "如实转告用户、不要当原尺寸交货；往大放（resize）、拼接出来的整张图、做视频的每一帧——不超过 2400 万像素。";

/** 内置 / 外置的分工（用户 2026-12-14 定：分工规则要写进模型总能看到的工具说明；1.6.8 补上）。写死的一句，不带开关状态——这个进程读不到清单。
 *  加在「做不到」最扎眼的四个工具上（video_edit / audio_edit / subtitle_burn / image_frames），和 engine/cli/server.mjs 的 MODE_RULES、
 *  media 技能最后一段是同一个口径：装没装外置 ffmpeg 由用户定，内置够用不主动劝装。 */
const FFMPEG_NOTE = "内置做不到的（无损快剪、MP3/GIF/MKV、软字幕轨、4K、不变调变速）由外置 ffmpeg 补位（见 cli-ffmpeg 技能）；内置媒体工具不会自动调外置（没有做桥），需要时由模型单独跑外置工具，输入 / 产物都必须落当前工作区（跨侧交接只走工作区，不要用 $TMPDIR）。";
/** 图像的外置补位（1.7.2）：内置图像工具做不到的格式 / 能力才用 ImageMagick；单张常规操作仍先用内置。写死，不带开关状态。 */
const IMAGEMAGICK_NOTE = "内置图像工具做不到的格式 / 能力（TIFF / PSD / ICO / 相机 RAW / SVG、透明通道 / 蒙版 / 多图合成、动图逐帧、一次改一整个目录、montage 拼图、文字排版、精细滤镜、ICC、AVIF 输出）由外置 ImageMagick 补位（见 cli-imagemagick 技能）；单张转格式 / 压缩 / 裁剪 / 加水印仍先用内置。PDF 路由：直接看页用 document_screenshot；要工作区 PNG/JPEG/PPM 文件优先在模型 shell 里跑内置 pdftoppm；文字/页数用 pdftotext / pdfinfo / read_document；外置 ImageMagick 只接 PS / EPS 或已转出 PDF 页面图的复杂后处理。内置媒体工具不会自动调外置（没有做桥），需要时由模型单独跑外置工具，输入 / 产物都必须落当前工作区（不要用 $TMPDIR）。";

/** 路径的统一说法（相对的在这里按项目目录解析成绝对路径）。跨侧交接必须工作区：模型 shell 的 $TMPDIR 是 App 缓存、外置工具没权限。 */
const PATH = (what) => ({ type: "string", description: `${what}的绝对路径，或者相对当前项目目录的路径；和外置工具交接必须放当前工作区（不要用 $TMPDIR）` });
/** out 的统一说法。[ext] 是不给 format 时用的扩展名。 */
const OUT = (ext) => ({
  type: "string",
  description: `产物的绝对路径，或者相对当前项目目录的路径；不写就放在当前项目目录的 .zcode/artifacts/media/ 下${ext ? `（${ext}）` : ""}`,
});

const TOOLS = [
  {
    name: "media_info",
    description: "看一个图片/视频/音频文件的底子：类型、尺寸、时长、帧率、编码、码率、轨道、旋转、EXIF（GPS 只说「有定位」，不给坐标）、大小。" + PIXEL_NOTE,
    inputSchema: { type: "object", properties: { path: PATH("图片、视频或音频文件") }, required: ["path"] },
  },
  {
    name: "image_convert",
    description:
      "图片格式互转：HEIC→JPEG、PNG→WebP、WebP→PNG、AVIF→…；可以同时限最长边、限体积。系统能解 HEIC / WebP / AVIF，能存 JPEG / PNG / WebP（HEIC 要额外编码）。" +
      PIXEL_NOTE +
      "转换超大图时默认先缩小再转，返回里会写清原图多大、按多大处理的。" + IMAGEMAGICK_NOTE,
    inputSchema: {
      type: "object",
      properties: {
        path: PATH("图片"),
        out: OUT(),
        format: { type: "string", enum: ["jpeg", "png", "webp", "heic"], description: "目标格式（产物的扩展名跟着它）" },
        maxSize: { type: "number", description: "最长边不超过这个像素" },
        maxBytes: { type: "number", description: "成品不超过这么多字节（会调质量逼近）" },
        quality: { type: "number", description: "有损格式的质量 1–100，默认 90" },
      },
      required: ["path", "format"],
    },
  },
  {
    name: "image_edit",
    description:
      "改一张图：裁剪、旋转、翻转、缩放、加文字/水印、调色（亮度 / 对比度 / 饱和度）、灰度 / 模糊 / 锐化 / 复古、拼接（长图 / 横排 / 九宫格）、压到指定体积。" +
      "用安卓的图形 API 做（不依赖 Python）；需要更细的像素处理可以改用 python_run + Pillow。" + PIXEL_NOTE + IMAGEMAGICK_NOTE,
    inputSchema: {
      type: "object",
      properties: {
        path: PATH("图片"),
        out: OUT("jpg"),
        crop: { type: "string", description: "裁剪：x,y,w,h（像素）" },
        resize: { type: "string", description: "缩放：宽x高，或者 宽x 表示等比" },
        rotate: { type: "number", description: "旋转角度（顺时针）" },
        flip: { type: "string", enum: ["horizontal", "vertical"], description: "翻转" },
        text: { type: "string", description: "要写上去的文字（默认放在底部居中）" },
        textSize: { type: "number", description: "字号（像素），默认按画面高度的 5%" },
        color: { type: "string", description: "文字颜色 #RRGGBB，默认白色带黑描边" },
        brightness: { type: "number", minimum: -100, maximum: 100, description: "亮度 -100…100（0 是不变）" },
        contrast: { type: "number", minimum: -100, maximum: 100, description: "对比度 -100…100（0 是不变）" },
        saturation: { type: "number", minimum: -100, maximum: 100, description: "饱和度 -100…100（0 是不变；-100 是灰度）" },
        filter: { type: "string", enum: ["gray", "blur", "sharpen", "sepia"], description: "滤镜：gray 灰度、blur 模糊（半径见 blurRadius）、sharpen 锐化、sepia 复古" },
        blurRadius: { type: "number", minimum: 1, maximum: 40, description: "模糊半径 1…40（filter 给 blur 时用）" },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "拼接：要拼在一起的图片的绝对路径，或者相对当前项目目录的路径（按顺序）；拼接方式见 layout",
        },
        layout: { type: "string", enum: ["vertical", "horizontal", "grid"], description: "拼接的方式（和 paths 一起给）：vertical 长图、horizontal 横排、grid 网格" },
        columns: { type: "number", minimum: 1, description: "grid 布局每行几张" },
        quality: { type: "number", description: "JPEG 质量，默认 90" },
        maxBytes: { type: "number", description: "压到不超过这么多字节" },
      },
    },
  },
  {
    name: "image_frames",
    description:
      "动图（GIF / 动图 WebP）只能取到第一帧，存成一张静态图随结果发给你看——安卓没有逐帧的接口，要逐帧请用 python_run + Pillow 拆；" +
      "或者只取一张图的主色 / 配色（palette）。" + FFMPEG_NOTE + "动图逐帧拆解外置 ffmpeg、外置 ImageMagick 也能做（见 cli-ffmpeg / cli-imagemagick 技能）。" + PIXEL_NOTE,
    inputSchema: {
      type: "object",
      properties: {
        path: PATH("图片或动图"),
        out: OUT("jpg"),
        palette: { type: "boolean", description: "只取主色 / 配色（不存图）" },
      },
      required: ["path"],
    },
  },
  {
    name: "video_probe",
    description:
      "视频底子：时长、分辨率（width / height 是文件里存的方向，竖拍视频看 rotation；video_edit、video_make、subtitle_burn 返回的 width / height 才是显示方向）、" +
      "帧率、码率、编码、音轨、关键帧间隔。几十毫秒。",
    inputSchema: { type: "object", properties: { path: PATH("视频") }, required: ["path"] },
  },
  {
    name: "video_frames",
    description:
      "按时间点 / 每 N 秒抽帧，拼成一张带时间标注的网格联系表，随结果发给你看：看片、挑封面、生成联系表都用它。" +
      "取的是离那个时刻最近的一帧（准）。count 默认 6、上限 24。返回里 times 是每一格的时间（毫秒）、columns 是网格的列数。",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH("视频"),
        out: OUT("jpg"),
        times: { type: "array", items: { type: "number" }, description: "要抽的时间点（秒）" },
        everySeconds: { type: "number", description: "或者每 N 秒抽一帧" },
        count: { type: "number", minimum: 1, maximum: 24, description: "最多抽几帧（默认 6，上限 24）" },
      },
      required: ["path"],
    },
  },
  {
    name: "video_make",
    description:
      "把图片序列做成 MP4（AI 生成视频的核心）。frames 是图片文件的路径数组（按顺序），或者给 framesDir 一个目录（按文件名排序，取里面的 jpg / png / webp）。" +
      "画面默认按 1080p 封顶：宽、高不给就按第一帧的尺寸（长边不超过 1920）；给了就每一帧等比缩进这个框，框的最长边也不超过 1920。" +
      "默认 30fps，最长 120 秒。返回里有成品的 width / height，有 note 就照着转告用户。长任务给 background:true 拿 jobId，再用 media_status 查进度。",
    inputSchema: {
      type: "object",
      properties: {
        frames: { type: "array", items: { type: "string" }, description: "每一帧图片的绝对路径，或者相对当前项目目录的路径（按顺序）" },
        framesDir: { type: "string", description: "或者：放帧图片的目录的绝对路径，或者相对当前项目目录的路径（按文件名排序，只收 jpg / png / webp）" },
        out: OUT("mp4"),
        fps: { type: "number", description: "帧率，默认 30（1–60）；帧数不能超过 fps × 120，也就是最长 120 秒" },
        width: {
          type: "number",
          description: "宽（像素），要给就和 height 一起给：每一帧等比缩进「宽x高」这个框（比例不一样会加黑边）；框的最长边也封顶 1920，超了会缩，返回的 note 里会说明。不给就按第一帧的尺寸（长边不超过 1920）",
        },
        height: {
          type: "number",
          description: "高（像素），要给就和 width 一起给：每一帧等比缩进「宽x高」这个框（比例不一样会加黑边）；框的最长边也封顶 1920，超了会缩，返回的 note 里会说明。不给就按第一帧的尺寸（长边不超过 1920）",
        },
        bitrate: { type: "number", description: "码率（bps）；不给就用编码器的默认值" },
        audio: PATH("可选的一条音轨"),
        background: { type: "boolean", description: "为 true 时立刻返回 jobId" },
        timeoutMs: { type: "number", description: "同步等时的超时，最多 600000" },
      },
    },
  },
  {
    name: "video_edit",
    description:
      "剪、拼、转码、压缩到指定体积、变速、旋转/镜像、改比例（放不下的地方加黑边，不裁画面）、去掉音轨。用 Media3 Transformer（一段 Composition 串起来）。" +
      "这个工具总会重新编码，所以剪辑是精确的。输出默认按 1080p 封顶（画面长边超过 1920 的等比缩到 1920，见 scale）。" +
      "音轨：原片没有音轨的，成片也不带音轨；拼接时只要有一段带音轨，没有音轨的那几段会补静音（为了音画对齐）。" +
      "返回里有成品的 width / height，有 note 就照着转告用户。长任务给 background:true。" + FFMPEG_NOTE,
    inputSchema: {
      type: "object",
      properties: {
        path: PATH("输入视频"),
        paths: { type: "array", items: { type: "string" }, description: "拼接：多段视频的绝对路径，或者相对当前项目目录的路径（按顺序）；给了就忽略 path" },
        out: OUT("mp4"),
        startMs: { type: "number", description: "从第几毫秒开始剪" },
        endMs: { type: "number", description: "剪到第几毫秒" },
        scale: {
          type: "string",
          description:
            "缩放。写档位（360p / 480p / 720p / 1080p / 1440p / 2160p / 4k）是等比缩到短边那么长，不放大，竖屏横屏都不裁不变形" +
            "（档位比 1080p 高、输入又更大时照档位出，比如 4K 的输入给 1440p 出 1440p；出不了 4K）；" +
            "写 宽x高 是等比缩进这个框（框就是成品的画面，比例不一样会加黑边）。" +
            "不给、给了没让它变小、或者写错了，都照样默认按 1080p 输出：画面长边超过 1920 的等比缩到 1920，" +
            "返回的 note 里写「输入是 X×Y，已按 1080p 输出」（后两种还会说 scale 是没让它变小、还是没认出来）",
        },
        maxBytes: { type: "number", description: "压到不超过这么多字节：先按目标体积估一个码率转一遍，还超就再缩到 720p、480p 各试一遍；压不到会在返回里如实写 fits: false" },
        speed: { type: "number", description: "变速：0.5 表示慢一半，2 表示快一倍（0.1–8）。声音和画面一起变，音调会跟着变（不保持音高）" },
        rotate: { type: "number", description: "旋转角度（90 的倍数）" },
        aspect: {
          type: "string",
          description: "改比例：9:16 / 16:9 / 1:1 这种「宽:高」——画面整幅缩进新的画面，放不下的地方加黑边，不裁画面；和 scale 同时给时只按 scale 来（这里就不起作用了）",
        },
        removeAudio: { type: "boolean", description: "去掉音轨" },
        background: { type: "boolean", description: "为 true 时立刻返回 jobId" },
        timeoutMs: { type: "number", description: "同步等时的超时，最多 600000" },
      },
    },
  },
  {
    name: "video_verify",
    description: "成片质检：能读、时长/轨道对不对、首帧黑不黑、逐秒亮度（找全黑段）、有没有声音。",
    inputSchema: { type: "object", properties: { path: PATH("视频") }, required: ["path"] },
  },
  {
    name: "audio_probe",
    description: "音频底子：时长、采样率、声道、码率、编码；可选出一张波形图（存成 PNG，随结果发给你看）。",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH("音频或视频"),
        waveformOut: { type: "string", description: "要波形图就给：存到这个绝对路径，或者相对当前项目目录的路径（.png）；不给就没有" },
      },
      required: ["path"],
    },
  },
  {
    name: "audio_extract",
    description: "从视频/音频里提取音轨成一个文件（只搬数据，快；不支持转码，要转码用 audio_edit）。",
    inputSchema: { type: "object", properties: { path: PATH("视频或音频"), out: OUT("m4a") }, required: ["path"] },
  },
  {
    name: "audio_mux",
    description: "给视频配/换一条音轨（只搬数据，要求音轨已经是 AAC；WAV 先用 audio_edit 转成 AAC）。",
    inputSchema: {
      type: "object",
      properties: { video: PATH("视频"), audio: PATH("音轨（要已经是 AAC）"), out: OUT("mp4") },
      required: ["video", "audio"],
    },
  },
  {
    name: "audio_edit",
    description:
      "音频处理：裁剪、拼接、混音（背景+人声，调音量/偏移）、音量归一（按峰值）、淡入淡出、采样率/声道转换（线性插值，质量一般；更高品质可用外置 ffmpeg 的 soxr 重采样，见 cli-ffmpeg；没装再建议在电脑上做）、" +
      "转码（AAC/FLAC/Opus/WAV；MP3 只能作输入）。不生成配音、不做录音转文字（如实告诉用户这两样不做）。长任务给 background:true。" + FFMPEG_NOTE,
    inputSchema: {
      type: "object",
      properties: {
        path: PATH("输入音频"),
        paths: { type: "array", items: { type: "string" }, description: "拼接：多段音频的绝对路径，或者相对当前项目目录的路径（按顺序）" },
        out: OUT(),
        format: { type: "string", enum: ["aac", "flac", "opus", "wav"], description: "输出格式，默认 aac（产物的扩展名：aac / opus 是 .m4a，flac 是 .flac，wav 是 .wav）" },
        startMs: { type: "number", description: "剪的起点" },
        endMs: { type: "number", description: "剪的终点" },
        // 只用对象一种写法，不用 anyOf（「字符串或者对象」）：有的模型服务商解析工具说明时不认 anyOf，整个工具都登记不上。
        mix: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "这一路的音频（绝对路径，或者相对当前项目目录的路径）" },
              volume: { type: "number", description: "这一路的声音大小，0–2；不给按 1" },
            },
            required: ["path"],
          },
          description:
            "混音：要叠进来的音频（和 path 一起混）。每一项是 { path, volume }：path 是这一路的音频（绝对路径，或者相对当前项目目录的路径），" +
            "volume 是这一路的声音大小（0–2，不给按 1）；各路从成品的第几毫秒开始响由 offsetMs 定（所有混音各路共用）",
        },
        offsetMs: {
          type: "number",
          description: "混音的各路从成品的第几毫秒开始响：按成品的时间轴算，mix 里所有各路共用这一个值（不是只管其中一路）；不给、或者给了负数，都按 0",
        },
        gainDb: { type: "number", description: "整体音量调整（分贝）" },
        normalize: { type: "boolean", description: "按峰值归一（把最响的地方拉到满刻度）" },
        fadeInMs: { type: "number", description: "淡入时长" },
        fadeOutMs: { type: "number", description: "淡出时长" },
        sampleRate: { type: "number", description: "采样率（48000 等）" },
        channels: { type: "number", description: "声道数（1 或 2）" },
        background: { type: "boolean", description: "为 true 时立刻返回 jobId" },
        timeoutMs: { type: "number", description: "同步等时的超时，最多 600000" },
      },
    },
  },
  {
    name: "subtitle_build",
    description:
      "从文字稿生成 SRT（可选同时出 VTT）：自动断句、按读速排时间；也可以给已有的 SRT（srtFile）读进来改时间（整体平移 shiftMs、按比例伸缩到 durationMs）。" +
      "断句和排时间的规矩（工具算，你不要自己算）：中文约 4.5 字/秒、英文约 12 字符/秒；一条 0.8–7 秒；相邻两条的间隔不小于 0.2 秒；" +
      "横屏每行不超过 16 个汉字宽、竖屏不超过 10，优先在标点处断行；每屏最多 2 行。",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "文字稿（和 textFile 二选一；不和 srtFile 一起给）" },
        textFile: PATH("文字稿文件"),
        srtFile: PATH("已有的字幕文件（.srt）"),
        out: OUT("srt"),
        durationMs: { type: "number", description: "总时长：给了 srtFile 时把原字幕按比例伸缩到这么长；给了文字稿时按这么长排字幕" },
        shiftMs: { type: "number", description: "字幕整体平移多少毫秒（给了 srtFile 时用；正数往后、负数往前）" },
        orientation: { type: "string", enum: ["landscape", "portrait"], description: "横屏还是竖屏（决定每行字数）" },
        vtt: { type: "boolean", description: "同时输出一份 .vtt（和 out 同名、扩展名换成 .vtt）" },
      },
    },
  },
  {
    name: "subtitle_burn",
    description:
      "把字幕烧进画面（硬字幕）；也支持整段固定文字/水印。样式（字体、字号、描边、底部安全区）由工具定，你不要自己算排版。" +
      "烧字幕要重新编码，输出默认按 1080p 封顶：输入画面长边超过 1920 的等比缩到 1920，返回的 note 里写「输入是 X×Y，已按 1080p 输出」，" +
      "width / height 是成品的尺寸。原来的音轨照旧带着，原片没有音轨的成片也不带音轨。" +
      "MP4 装不了字幕轨：软字幕只能把 .srt 和成片一起给用户。长任务给 background:true。" + FFMPEG_NOTE,
    inputSchema: {
      type: "object",
      properties: {
        video: PATH("输入视频"),
        srt: PATH("字幕文件（.srt）"),
        text: { type: "string", description: "或者：整段固定文字/水印" },
        position: { type: "string", enum: ["bottom", "top", "center"], description: "固定文字的位置，默认 bottom" },
        out: OUT("mp4"),
        fontSize: {
          type: "number",
          description: "字号（像素），按输入画面的大小给；不给按画面高度的 5%。输入超过 1080p、画面被缩小时，字号也按同样的比例缩小（返回的 note 里会写缩成了多少）",
        },
        background: { type: "boolean", description: "为 true 时立刻返回 jobId" },
        timeoutMs: { type: "number", description: "同步等时的超时，最多 600000" },
      },
    },
  },
  {
    name: "media_status",
    description: "查一个后台媒体任务的进度：第 N 帧 / 共 M 帧、已用时、是否完成、产物路径、失败原因。",
    inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] },
  },
  {
    name: "media_cancel",
    description: "取消一个后台媒体任务（合成、转码会立刻停下；半截产物删掉）。",
    inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] },
  },
];

/** 桥的连接：一行一个 JSON。 */
let socket = null;
let welcomed = false;
const waiting = new Map();
const queue = [];

// ── 发给桥之前的预处理 ─────────────────────────────────────────────────────

/** 不给 out 时用的扩展名（按工具和 format）。 */
const EXTENSION = {
  image_convert: (args) => ({ jpeg: "jpg", png: "png", webp: "webp", heic: "heic" })[String(args.format || "").toLowerCase()] || "jpg",
  image_edit: () => "jpg",
  image_frames: () => "jpg",
  video_frames: () => "jpg",
  video_make: () => "mp4",
  video_edit: () => "mp4",
  subtitle_burn: () => "mp4",
  audio_mux: () => "mp4",
  audio_extract: () => "m4a",
  audio_edit: (args) => ({ aac: "m4a", flac: "flac", opus: "m4a", wav: "wav" })[String(args.format || "aac").toLowerCase()] || "m4a",
  subtitle_build: () => "srt",
};
/** 产物的名字从哪个输入文件取。video_make 的输入是一串帧，不取帧的名字（用「video」）。 */
const NAME_FROM = { default: ["path", "video"], subtitle_build: ["textFile", "srtFile"], video_make: [] };

function stamp(now = new Date()) {
  const two = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}

/**
 * 不给 out 时产物放哪：<项目目录>/.zcode/artifacts/media/<输入文件名>-<时间戳>.<扩展名>。
 * 不写 out 就写到源文件本身的事以前出过（把用户的原片毁了），所以这里另起一个目录、另起一个名字，绝不落在输入文件上。
 */
function defaultOut(tool, args) {
  const sources = NAME_FROM[tool] ?? NAME_FROM.default;
  const input = sources.map((field) => args[field]).find((value) => typeof value === "string" && value !== "");
  // 没有输入文件名的（video_make、只给了文字稿的 subtitle_build）用工具名的前半截：image / video / audio / subtitle。
  const fallback = tool.split("_")[0];
  const base = ((input ? basename(input).replace(/\.[^.]+$/, "") : "") || fallback).slice(0, 64);
  const extension = EXTENSION[tool](args);
  const dir = join(process.cwd(), ".zcode", "artifacts", "media");
  let file = join(dir, `${base}-${stamp()}.${extension}`);
  // 同一秒里对同一个输入再做一次：别盖掉上一次的产物，往后编号。
  for (let n = 2; existsSync(file); n++) file = join(dir, `${base}-${stamp()}-${n}.${extension}`);
  return file;
}

/** framesDir 里当帧用的图片：只收 jpg / jpeg / png / webp，按文件名排序。列不了（目录不在、护栏不许）就说明原因。 */
function listFrames(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    throw new Error(`列不了目录 ${dir}：${error && error.message ? error.message : error}`);
  }
  return names.filter((name) => FRAME_FILE.test(name)).sort().map((name) => join(dir, name));
}

/**
 * 路径开头的两种写法先换掉（兼容旧写法；现行技能要求中间文件 / 交接文件都放当前工作区，不再用 $TMPDIR）。
 * 为什么还保留展开：旧会话 / 旧脚本里可能还写着 `$TMPDIR/frames/` 这类地方；不认的话，它会被当成项目目录下一个叫这个名字的文件。
 * `~/` 换成主目录；`$TMPDIR/`、`${TMPDIR}/` 换成环境里的 TMPDIR。
 * 注意：模型 shell 的 $TMPDIR 是 App 缓存，外置工具没权限读；跨侧交接必须放当前工作区（不要用 $TMPDIR）。
 * 只认这两种、只认开头，不做通用的变量替换（那会引入新的不确定）。环境里没有 TMPDIR 就不展开，照旧往下走，
 * 让它在找不到文件时如实报错。换出来的是规范的绝对路径（TMPDIR 结尾带不带斜杠都行）。
 */
function expandKnownPrefixes(value) {
  if (value.startsWith("~/")) return resolve(homedir(), value.slice(2));
  const prefix = value.startsWith("${TMPDIR}/") ? "${TMPDIR}/" : value.startsWith("$TMPDIR/") ? "$TMPDIR/" : null;
  if (prefix && process.env.TMPDIR) return resolve(process.env.TMPDIR, value.slice(prefix.length));
  return value;
}

/**
 * 发给桥之前把参数整好。返回 { args, ignored }：ignored 是模型多写的、没有带去桥的参数名（应答里要提醒）。
 * 整理不了（目录列不出来这类）返回 { error, ignored }，这时不发给桥。
 */
function prepareArgs(tool, raw) {
  const properties = TOOLS.find((entry) => entry.name === tool).inputSchema.properties;
  const source = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  // 只留说明里登记过的参数（说明和 media-paths.mjs 的表由测试钉着一致）：模型多写的（拼错的、已经去掉的）不带去桥，
  // 也不让 :media 去猜。但不悄悄丢——名字记下来，应答里提醒一句。
  const args = {};
  const ignored = [];
  for (const key of Object.keys(source)) {
    if (Object.hasOwn(properties, key)) args[key] = source[key];
    else ignored.push(key);
  }

  // 给了目录的，在这里列成文件列表（逐个文件去桥里判）。
  for (const [field, target] of Object.entries(MEDIA_PATHS[tool].expand)) {
    let given = args[field];
    if (given === undefined || given === null || given === "") {
      delete args[field];
      continue;
    }
    if (typeof given !== "string") return { error: `${field} 要是一个目录的路径`, ignored };
    if (args[target] !== undefined) return { error: `${field} 和 ${target} 只给一个`, ignored };
    given = expandKnownPrefixes(given);
    let files;
    try {
      files = listFrames(isAbsolute(given) ? given : resolve(process.cwd(), given));
    } catch (error) {
      return { error: error && error.message ? error.message : String(error), ignored };
    }
    if (files.length === 0) return { error: `目录 ${given} 里没有能当帧的图片（只收 .jpg / .jpeg / .png / .webp）`, ignored };
    args[target] = files;
    delete args[field];
  }

  // 开头的 ~、$TMPDIR 先换掉；还是相对路径的按当前项目目录解析——桥只认绝对路径。
  for (const slot of collectPaths(tool, args)) {
    if (typeof slot.value !== "string" || slot.value.trim() === "") continue;
    const expanded = expandKnownPrefixes(slot.value);
    slot.put(isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded));
  }

  // 写文件的工具不给 out：补一个默认位置（绝不落在输入文件上，见 defaultOut）。
  if (MEDIA_PATHS[tool].write.includes("out") && (typeof args.out !== "string" || args.out.trim() === "")) args.out = defaultOut(tool, args);
  return { args, ignored };
}

/**
 * 模型多写的参数的提醒（应答文字后面另起一段）；没有多写的返回 null。
 * 名字是模型自己给的字符串：去掉反引号和换行、最多留 64 个字，别把一段乱东西原样抄进应答。
 */
function ignoredNote(ignored) {
  if (!ignored || ignored.length === 0) return null;
  const names = ignored.map((key) => `\`${String(key).replace(/[`\r\n]/g, "").slice(0, 64)}\``);
  return `（参数 ${names.join("、")} 这个工具不认，没有生效）`;
}

// ── 结果里的小图 ───────────────────────────────────────────────────────────

const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

/** 结果里的 preview → MCP 的图片内容。不是绝对路径、读不到、太大（超过 PREVIEW_MAX_BYTES）都不发，只往标准错误记一行。 */
function previewImage(preview, tool) {
  if (typeof preview !== "string" || !isAbsolute(preview)) return null;
  const skip = (why) => {
    process.stderr.write(`media-mcp: ${tool}: the preview is not sent (${why}): ${preview}\n`);
    return null;
  };
  try {
    const info = statSync(preview);
    if (!info.isFile()) return skip("不是文件");
    if (info.size > PREVIEW_MAX_BYTES) return skip(`超过 ${PREVIEW_MAX_BYTES} 字节`);
    return { type: "image", data: readFileSync(preview).toString("base64"), mimeType: MIME[extname(preview).toLowerCase()] ?? "image/jpeg" };
  } catch (error) {
    return skip(error && error.message ? error.message : String(error));
  }
}

// ── 桥的连接 ───────────────────────────────────────────────────────────────

function ensureConnection() {
  if (socket && !socket.destroyed) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const connection = createConnection({ host: "127.0.0.1", port: PORT });
    connection.setEncoding("utf8");
    connection.once("connect", () => {
      connection.write(`${JSON.stringify({ kind: "hello", role: "mcp", token: TOKEN })}\n`);
    });
    let buffer = "";
    connection.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.kind === "welcome") {
          welcomed = true;
          socket = connection;
          for (const pendingCall of queue.splice(0)) pendingCall();
          resolve();
          continue;
        }
        const waitingCall = waiting.get(message.id);
        if (!waitingCall) continue;
        if (message.kind === "progress") {
          waitingCall.progress(message.progress);
          continue;
        }
        waiting.delete(message.id);
        clearTimeout(waitingCall.timer);
        waitingCall.resolve(message);
      }
    });
    connection.on("error", (error) => {
      if (!welcomed) reject(error);
    });
    connection.on("close", () => {
      if (socket === connection) socket = null;
      welcomed = false;
      for (const [id, waitingCall] of waiting) {
        waiting.delete(id);
        clearTimeout(waitingCall.timer);
        waitingCall.resolve({ ok: false, error: { code: "media_unreachable", message: "媒体进程断开了" } });
      }
    });
  });
}

/** 发一条命令，等它的结果（进度回调可选）。 */
function call(tool, args, onProgress) {
  return new Promise((resolve) => {
    const id = randomUUID();
    const timeoutMs = Math.min(Number(args && args.timeoutMs) || DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS) + MARGIN_MS;
    const send = () => {
      waiting.set(id, { resolve, timer, progress: onProgress || (() => {}) });
      socket.write(`${JSON.stringify({ kind: "cmd", id, tool, args })}\n`);
    };
    const timer = setTimeout(() => {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      resolve({ ok: false, error: { code: "timeout", message: `${tool} 超过 ${Math.round(timeoutMs / 1000)} 秒没有结果` } });
    }, timeoutMs);
    if (welcomed && socket) send();
    else queue.push(() => { if (welcomed && socket) send(); });
    ensureConnection().catch((error) => {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      clearTimeout(timer);
      resolve({ ok: false, error: { code: "media_unreachable", message: error.message || "连不上媒体桥" } });
    });
  });
}

/** 应答的 content：小图在前（理由见文件头），正文一段，模型多写的参数的提醒（[note]）放最后一段。 */
function blocks(body, picture, note) {
  return [...(picture ? [picture] : []), { type: "text", text: body }, ...(note ? [{ type: "text", text: note }] : [])];
}

function text(value, picture, note) {
  const body = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  // 文字里留着 preview 的路径：图太大没被上游内联时，模型还找得到它。
  return { content: blocks(body, picture, note), isError: false };
}

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

function failure(id, code, message, note) {
  // 桥的拒绝原因已经是给调用方看的整句（「某某工具 没有执行：哪个参数、哪个路径、为什么」），前面只加一个标记。
  const body = code === "denied" ? `【文件护栏】${message}` : `媒体处理失败：${code} —— ${message}`;
  reply(id, { content: blocks(body, null, note), isError: true });
}

const JOB_TOOLS = new Set(["video_make", "video_edit", "subtitle_burn", "audio_edit"]);

async function onMessage(message) {
  const { id, method, params } = message;
  if (method === "initialize") {
    reply(id, { protocolVersion: (params && params.protocolVersion) || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "zcode_media", version: "1.6.6" } });
    return;
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    reply(id, { tools: TOOLS });
    return;
  }
  if (method !== "tools/call") {
    replyError(id, -32601, `method not found: ${method}`);
    return;
  }
  const name = params && params.name;
  if (!TOOLS.some((tool) => tool.name === name)) {
    replyError(id, -32602, `没有这个工具：${name}`);
    return;
  }
  const prepared = prepareArgs(name, params && params.arguments);
  // 模型多写的参数没有带去桥：提醒放在应答的最后一段。出错的应答也放——重试的时候更要知道是哪个参数没生效。
  const note = ignoredNote(prepared.ignored);
  if (prepared.error) {
    failure(id, "bad_arguments", prepared.error, note);
    return;
  }
  const outcome = await call(name, prepared.args, (progress) => {
    process.stderr.write(`media: ${name} ← ${JSON.stringify(progress)}\n`);
  });
  if (outcome.ok !== true) {
    const error = outcome.error || { code: "execution_error", message: "unknown error" };
    failure(id, error.code, error.message, note);
    return;
  }
  const result = outcome.result || {};
  // 任务式：把 jobId 明确告诉模型，并说明怎么查。
  if (JOB_TOOLS.has(name) && result.jobId) {
    reply(id, {
      content: blocks(`任务已开始（jobId ${result.jobId}）。用 media_status 查进度，用 media_cancel 取消；完成后产物路径在 media_status 的 result 里。`, null, note),
      isError: false,
    });
    return;
  }
  reply(id, text(result, previewImage(result.preview, name), note));
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed === "") return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  onMessage(message).catch((error) => {
    process.stderr.write(`media-mcp: ${error && error.stack ? error.stack : error}\n`);
  });
});
lines.on("close", () => {
  if (waiting.size === 0) process.exit(0);
  setTimeout(() => process.exit(0), 5000).unref();
  const done = setInterval(() => {
    if (waiting.size === 0) {
      clearInterval(done);
      process.exit(0);
    }
  }, 50);
});
process.stderr.write("media-mcp: ready\n");
