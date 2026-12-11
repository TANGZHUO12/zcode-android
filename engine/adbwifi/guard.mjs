// 远程执行的护栏。两道：
//   1. 命令底线：和模型命令、终端同一套判定（engine/hardline.cjs）。命中就拒绝，命令一个字节都不发给对方设备。
//      这里不套本机的文件访问范围检查——对方设备的路径（/data、/sdcard）本来就是要操作的对象，
//      拿本机的护栏去量它们只会把正常命令误拦（经验总结第 6 节第 3 条）。
//   2. 服务名白名单：只允许 shell: / exec: / sync:。其它服务（abb:、remount:、tcpip: 之类）一律不发。
//
// 判定函数可以从参数注入（测试里替换成假的），默认就是引擎里的命令底线。
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** 命令底线模块的位置：engine/hardline.cjs（本文件在 engine/adbwifi/ 下）。 */
export const HARDLINE_FILE = join(here, "..", "hardline.cjs");

/** 允许打开的服务名前缀。 */
export const ALLOWED_SERVICE_PREFIXES = ["shell:", "exec:", "sync:"];

let cached;

/** 加载命令底线。拿不到、或者接口不完整就抛错（护栏不在宁可不启动）。 */
export function loadHardline(file = HARDLINE_FILE) {
  if (cached && file === HARDLINE_FILE) return cached;
  const mod = createRequire(import.meta.url)(file);
  if (typeof mod.checkCommand !== "function" || typeof mod.refusalText !== "function") {
    throw new Error(`命令底线模块 ${file} 不完整：需要 checkCommand 和 refusalText。`);
  }
  if (file === HARDLINE_FILE) cached = mod;
  return mod;
}

/**
 * 检查一条要在对方设备上执行的命令。命中命令底线时返回给模型看的拒绝文字（原样返回），否则返回 null。
 * @param {string} command
 * @param {{ checkCommand?: Function, refusalText?: Function, cwd?: string, env?: object }} [options]
 */
export function checkRemoteCommand(command, options = {}) {
  if (typeof command !== "string" || command.length === 0) return null;
  const hardline = options.checkCommand
    ? { checkCommand: options.checkCommand, refusalText: options.refusalText || defaultRefusalText }
    : loadHardline();
  // cwd 固定成对方设备的根：命令底线用它判断相对路径；env 用本机的，HOME、受保护目录这些规则照旧生效。
  const verdict = hardline.checkCommand(command, { cwd: options.cwd || "/", env: options.env || process.env });
  if (!verdict) return null;
  return hardline.refusalText(verdict);
}

/** 注入的判定函数只给一个结论时，用这段文字兜底（默认的 refusalText 需要 rule/summary/segment）。 */
function defaultRefusalText(verdict) {
  const rule = verdict && verdict.rule ? verdict.rule : "unknown";
  return `[命令底线] 这条命令没有执行（规则：${rule}）。\n` +
    "涂鸦zcode 永远不会运行这类命令——用户同意也不行，任何权限模式下都不行。不要换个写法、换个命令或换个工具去绕。\n" +
    `被拦的片段：${JSON.stringify(verdict && verdict.segment ? verdict.segment : "")}`;
}

/** 命令底线拒绝。server 层认出这个类型就把 refusalText 原样交给模型，不加前缀。 */
export class HardlineRefusal extends Error {
  constructor(text) {
    super(text);
    this.name = "HardlineRefusal";
    this.plain = true;
  }
}

/** 只许打开这几类服务；别的一律不发（包括空服务名和带 NUL 的）。 */
export function assertServiceName(name) {
  const text = String(name ?? "");
  if (!text || text.includes("\0")) throw new Error("服务名不合法：不能为空，也不能包含 \\0。");
  if (!ALLOWED_SERVICE_PREFIXES.some((prefix) => text.startsWith(prefix))) {
    throw new Error(`这个服务名不允许打开：${text.split(":")[0] || text}。只允许 shell: / exec: / sync:。`);
  }
  return text;
}
