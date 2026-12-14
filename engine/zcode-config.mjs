// ZCode 配置（~/.zcode/cli/config.json）的读写。浏览器、Python、文档、媒体、无线调试、CLI 的登记模块共用。
//
// 这个文件是用户数据：里面有登录令牌、模型配置、别的 MCP、技能开关。四个模块每次启动都要往 mcp.servers 和
// permission.allowedTools 里改一条再写回，所以「读不出来」的时候绝不能当成空配置——那样写回去的是一份只剩自己
// 那一条的配置，用户原来的东西全没了（读不出来可能只是一次临时的 EIO、文件被写了一半、或者顶层不是对象）。
//
// 读的结果分三种：ok（普通对象）、missing（没有数据：文件不存在，或者是个空文件；可以写）、
// broken（里面有数据但读不懂，不许写，原文件一个字节都不动）。broken 的原因只说哪里不对，**不带文件内容**——里面可能有令牌。
//
// 2026-12-13 的教训（用户：「新改的东西不要影响之前的其他功能」）：第一版的判断比这严得多——空文件、permission 不是对象、
// allowedTools 不是数组都算 broken。结果是这些**以前照常登记**的配置升级后四个服务都不登记了。这里只拦真正会出事的那几种
// （见 structureProblem），其余形状以前怎么登记现在还怎么登记。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** 配置文件的位置（四个模块原来各自拼一遍，这里收成一处）。 */
export function zcodeConfigPath(home) {
  return join(home, ".zcode", "cli", "config.json");
}

/**
 * 读配置。
 * @returns {{ config: object|null, state: "ok"|"missing"|"broken", reason?: string }}
 *   ok：读到了一个普通对象；missing：没有数据（文件不存在，或者是空文件），config 是 {}，可以写；
 *   broken：有数据但读不懂，config 是 null，不许写，reason 说明哪里不对。
 */
export function readZcodeConfig(home) {
  const file = zcodeConfigPath(home);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    // 只有「不存在」是第一次启动的正常情况；权限、I/O 错误都算读不出来。
    if (error && error.code === "ENOENT") return { config: {}, state: "missing" };
    return { config: null, state: "broken", reason: `cannot read the file: ${error.message}` };
  }
  // 空文件：里面没有任何数据，和不存在一样。以前的登记模块也是这么办的（解析失败 → 当空配置 → 照常登记），
  // 这里不改那个行为：没有数据可丢，工具照常能用。
  if (text.trim() === "") return { config: {}, state: "missing" };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 不用 JSON.parse 的错误文本：V8 会把读到的开头一段内容抄进消息里，令牌就跟着进日志了。
    return { config: null, state: "broken", reason: "the file is not valid JSON" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { config: null, state: "broken", reason: `the top level is ${describe(parsed)}, not a JSON object` };
  }
  const structure = structureProblem(parsed);
  if (structure) return { config: null, state: "broken", reason: structure };
  return { config: parsed, state: "ok" };
}

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * 只有「会让登记当场抛错」的那一种形状算读不懂：mcp 是对象，而 mcp.servers 是真值、又不是对象（字符串、数字、true、数组）。
 *
 * - 字符串 / 数字 / true：登记模块拿到这样的 servers 会往它上面挂属性；ES 模块是严格模式，对字符串挂属性直接抛 TypeError——
 *   而且是在监听的回调里抛，main.mjs 那层 try 接不到，引擎进程整个被带走（2026-12-13 在 Python 桥上复现过）。
 * - 数组：不抛，但写回去时那一条会被 JSON 丢掉（数组只序列化下标），登记静默失效、文件白写一遍。
 *
 * 别的形状一律照旧，不因为多了一道检查就不让用：
 * - mcp.servers 是 null / false / 0 / 空串：登记模块的写法是 `… || {}`，本来就当空的用，照常登记；
 * - mcp 不是对象：登记模块有 `typeof … === "object"` 的判断，本来就照常登记（它会把那个值摊成对象写回去，这是老行为，不动）；
 * - permission 不是对象、allowedTools 不是数组：免确认名单的模块（engine/allowlist.mjs）自己会容错，照常登记。
 */
function structureProblem(config) {
  if (!plainObject(config.mcp)) return null;
  const servers = config.mcp.servers;
  if (servers && !plainObject(servers)) return `mcp.servers is ${describe(servers)}, not an object`;
  return null;
}

/** 只说类型，不把值写进来（值可能是令牌）。 */
function describe(value) {
  if (Array.isArray(value)) return "an array";
  if (value === null) return "null";
  return `a ${typeof value}`;
}

/**
 * 写回配置：先写同目录下的 .tmp 再 rename（和四个模块原来的做法、内容、格式一致）。写失败会抛错，原文件保持原样。
 * 调用方负责先确认 readZcodeConfig 的 state 不是 broken。
 */
export function writeZcodeConfig(home, config) {
  const file = zcodeConfigPath(home);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2));
  renameSync(tmp, file);
}
