// 文档解析的各项上限。一个畸形文件不能把 App 拖死，所以每条读入路径都要过这里。
export const LIMITS = {
  /** 单个文档文件本身的大小上限（再大就不打开）。 */
  maxFileBytes: 128 * 1024 * 1024,
  /** zip 条目数上限。 */
  maxEntries: 5000,
  /** 单个条目解压后的上限。 */
  maxEntryBytes: 64 * 1024 * 1024,
  /** 全部条目解压总量的上限。 */
  maxTotalBytes: 256 * 1024 * 1024,
  /** 单次返回给模型的文字上限（字符）。 */
  maxChars: 200 * 1024,
  /** 默认一次读多少：PDF 页、xlsx 行、txt 行。 */
  defaultPages: 10,
  defaultRows: 50,
  defaultLines: 400,
  /** 解析一个文件最多花多久（毫秒）。 */
  parseTimeoutMs: 30_000,
  /** mode=outline 时最多列多少条结构（标题、工作表、页）。 */
  outlineItems: 300,
  /**
   * 能随结果直接发给模型的图片文件上限（字节）。上游只放行 base64 不超过 200KiB 的图片内容块，
   * 超过的会换成一句占位文字（core/src/mcp/image-normalization.ts）；150000 字节的 base64 正好 200000 个字符，在限内。
   * 和界面那边截图的压缩上限（BrowserCapturePlan）是同一个数。
   */
  inlineImageBytes: 150_000,
};

/** outline 列不下时的那句说明；列得下返回空串。 */
export function outlineTail(total) {
  return total > LIMITS.outlineItems ? `\n…（还有 ${total - LIMITS.outlineItems} 项没列）` : "";
}

/** 把文字截到上限，并给一句「怎么继续读」。 */
export function clip(text, maxChars = LIMITS.maxChars) {
  if (text.length <= maxChars) return { text, truncated: false, total: text.length };
  const cut = text.slice(0, maxChars);
  // 尽量切在行尾，别把一句话劈两半。
  const lastBreak = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf("。"));
  return { text: lastBreak > maxChars * 0.8 ? cut.slice(0, lastBreak + 1) : cut, truncated: true, total: text.length };
}

/** 超时保护：不管 promise 是什么，到点就抛。 */
export function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}超过 ${Math.round(ms / 1000)} 秒还没读完，已放弃`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 行范围 "100-200" / "50" / 不写（从头取默认行数）。txt 这类纯文本和 rtf 都用它。 */
export function parseLineRange(spec, total, defaultCount) {
  const text = String(spec ?? "").trim();
  if (text === "") return { from: 1, to: Math.min(total, defaultCount) };
  const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(text);
  if (!match) throw new Error(`range 写得不对：${text}（要像 "100-200" 或 "50"）`);
  const from = Math.max(1, Number(match[1]));
  const to = match[2] ? Math.min(total, Number(match[2])) : Math.min(total, from + defaultCount - 1);
  if (to < from) throw new Error(`range 写得不对：${text}（结束行比开始行小）`);
  return { from, to };
}
