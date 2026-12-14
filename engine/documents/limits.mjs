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
  /**
   * 算公式（xlsx_calc / xlsx_calc_write，1.6.8）。计算放在 worker 里，到点就 terminate，所以超时是硬闸；
   * 下面几个静态限额只是让常见的重活提前被拦下来。实测（电脑上，真机约 3.5 倍）：
   *   5000 行 × 5 列、25004 个普通公式：0.3 秒；5000 个「整列求和」：3 秒，20000 个：56 秒；
   *   一个范围里 SUM 很快（30 万格 0.16 秒），AVERAGE / MAX / COUNT 是平方级的慢（6.5 万格 1.4 秒、30 万格 30 秒）。
   */
  /** 一个工作簿最多交给引擎多少个公式（实测 5000 行 × 5 列正好 25004 个；2 万行会触顶，后面的报「没算」）。 */
  maxFormulaCells: 50_000,
  /** 一个引用范围最多覆盖多少格。整列 A:A、半截的 A2:A 按这张表的已用区域封顶。 */
  maxRangeCells: 400_000,
  /** 公式文本的上限（和 Excel 一样）。 */
  maxFormulaLength: 8192,
  /** 默认算多久、最长算多久（毫秒）。 */
  calcTimeoutMs: 20_000,
  calcMaxTimeoutMs: 60_000,
  /** worker 的老生代上限（MB）。超了 worker 带着内存超限的错退出，原文件不动。 */
  calcMemoryMb: 256,
  /** worker 的栈（MB）。默认栈下 30 万格的范围会栈溢出，16 MB 实测能过。 */
  calcStackMb: 16,
  /** 报告里最多列多少格的结果（maxRows 参数的默认值和上限）。 */
  calcDefaultRows: 200,
  calcMaxRows: 2000,
  /** 没算出来的公式，最多单独试多少条去找原因（「没有这个函数」）。 */
  calcMaxDiagnose: 2000,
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
