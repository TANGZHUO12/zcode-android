// 媒体工具的路径参数表（1.6.6）：每个工具的哪些参数是读进来的路径、哪些是写出去的路径、哪些不是路径。
//
// 为什么要有这张表：真正干活的是 App 的 :media 进程，它不受任何护栏约束，而路径都是模型给的。所以每条命令
// 在桥里（media-bridge.mjs，引擎进程，:media 的唯一入口）按这张表把路径一个个取出来、过文件护栏；MCP
// （media-mcp.mjs）也按它解析相对路径、补默认的 out。两头共用这一份名单，加参数时只改这里。
//
// 写法：
//   read / write  路径参数。名字后面带 [] 的是路径数组（paths[]、frames[]、mix[]）；mix[] 的每一项可以是一个路径
//                 字符串，也可以是 { path, volume }（路径在 path 里）。
//   expand        给一个目录、由 MCP 列成路径数组的参数（video_make 的 framesDir → frames）。目录不在桥里判：
//                 列成文件之后每个单独判一次（目录里若有指向秘密目录的符号链接，逐个文件看真实路径才看得出来）。
//                 桥不收这种参数。
//   plain         确定不是路径的参数（数字、开关、文字）。
//   表里没有的参数桥不认、不转发：判不了的不能放过去。
//
// 改工具的参数（media-mcp.mjs 的 inputSchema）时这里要跟着改——tools/test-media-bridge.mjs 钉着两边一字不差。

const entry = (read, write, plain = [], expand = {}) =>
  Object.freeze({ read: Object.freeze(read), write: Object.freeze(write), plain: Object.freeze(plain), expand: Object.freeze({ ...expand }) });

export const MEDIA_PATHS = Object.freeze({
  media_info: entry(["path"], []),
  image_convert: entry(["path"], ["out"], ["format", "maxSize", "maxBytes", "quality"]),
  image_edit: entry(
    ["path", "paths[]"],
    ["out"],
    ["crop", "resize", "rotate", "flip", "text", "textSize", "color", "filter", "quality", "maxBytes", "brightness", "contrast", "saturation", "blurRadius", "layout", "columns"],
  ),
  image_frames: entry(["path"], ["out"], ["palette"]),
  video_probe: entry(["path"], []),
  video_frames: entry(["path"], ["out"], ["times", "everySeconds", "count"]),
  video_make: entry(["frames[]", "audio"], ["out"], ["fps", "width", "height", "bitrate", "background", "timeoutMs"], { framesDir: "frames" }),
  video_edit: entry(
    ["path", "paths[]"],
    ["out"],
    ["startMs", "endMs", "scale", "maxBytes", "speed", "rotate", "aspect", "removeAudio", "background", "timeoutMs"],
  ),
  video_verify: entry(["path"], []),
  // waveformOut 是可选的：给了才写一张波形图。
  audio_probe: entry(["path"], ["waveformOut"]),
  audio_extract: entry(["path"], ["out"]),
  audio_mux: entry(["video", "audio"], ["out"]),
  audio_edit: entry(
    ["path", "paths[]", "mix[]"],
    ["out"],
    ["format", "startMs", "endMs", "gainDb", "normalize", "fadeInMs", "fadeOutMs", "sampleRate", "channels", "offsetMs", "background", "timeoutMs"],
  ),
  // vtt 为真时还多写一个「out 把扩展名换成 .vtt」的文件（vttSideCar）。
  subtitle_build: entry(["textFile", "srtFile"], ["out"], ["text", "durationMs", "orientation", "vtt", "shiftMs"]),
  subtitle_burn: entry(["video", "srt"], ["out"], ["text", "position", "fontSize", "background", "timeoutMs"]),
  // 查进度、取消：不涉及路径。
  media_status: entry([], [], ["jobId"]),
  media_cancel: entry([], [], ["jobId"]),
});

/** 这个工具有没有路径参数。没有的两个（media_status、media_cancel）在判定函数拿不到时也照常转发。 */
export function takesPaths(tool) {
  const table = MEDIA_PATHS[tool];
  return Boolean(table && (table.read.length > 0 || table.write.length > 0));
}

const knownFields = new Map(
  Object.entries(MEDIA_PATHS).map(([tool, table]) => [
    tool,
    new Set([...table.read, ...table.write, ...table.plain].map((name) => name.replace(/\[\]$/, ""))),
  ]),
);

/** 这个参数桥认不认（是登记过的路径参数或者不是路径的参数）。要 MCP 展开的目录参数（framesDir）不算：桥不收。 */
export function acceptsField(tool, field) {
  return Boolean(knownFields.get(tool)?.has(field));
}

/** 某个参数是不是「给一个目录、由 MCP 展开」的那种；是，返回展开后的字段名。 */
export function expandsTo(tool, field) {
  return MEDIA_PATHS[tool]?.expand[field];
}

/**
 * 一条命令里的全部路径，逐个列出来。
 * 返回 [{ field, mode, value, put }]：field 是给人看的参数名（paths[2]、mix[1].path），mode 是 "read" 或 "write"，
 * put(绝对路径) 把它写回原处。形状不对的值（数组参数给成了字符串、数组里混进了数字、mix 的某一项既不是字符串也不是
 * { path }）也照样列出来，value 原样给出——怎么处置由调用方定（桥拒绝，MCP 不碰）。
 */
export function collectPaths(tool, args) {
  const table = MEDIA_PATHS[tool];
  const slots = [];
  if (!table || !args || typeof args !== "object") return slots;
  const add = (field, mode, holder, key) => {
    slots.push({ field, mode, value: holder[key], put: (value) => {
      holder[key] = value;
    } });
  };
  for (const [mode, names] of [["read", table.read], ["write", table.write]]) {
    for (const name of names) {
      const isArray = name.endsWith("[]");
      const field = isArray ? name.slice(0, -2) : name;
      if (args[field] === undefined) continue;
      if (!isArray) {
        add(field, mode, args, field);
      } else if (!Array.isArray(args[field])) {
        add(field, mode, args, field);
      } else {
        args[field].forEach((item, index) => {
          if (field === "mix" && item !== null && typeof item === "object" && !Array.isArray(item)) add(`mix[${index}].path`, mode, item, "path");
          else add(`${field}[${index}]`, mode, args[field], index);
        });
      }
    }
  }
  return slots;
}

/** subtitle_build 的 vtt 为真时多写的那个文件：out 换成 .vtt（没有扩展名就接上）。:media 那头按同一个规矩写。 */
export function vttSideCar(out) {
  return /\.[^./]+$/.test(out) ? out.replace(/\.[^./]+$/, ".vtt") : `${out}.vtt`;
}
