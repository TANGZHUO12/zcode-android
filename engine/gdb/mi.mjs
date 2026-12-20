// GDB/MI2 的编码、解析和命令白名单（不依赖任何第三方包）。
//
// 会话只发引擎自己拼出来的固定 MI 命令（见 isAllowedMiCommand）。模型传进来的字符串（断点位置、条件、表达式、
// 目标路径和参数）只作为 C 字符串参数经过 miQuote() 转义，永远拼不成新的一条 MI 命令；换行/回车/NUL 在转义前
// 就被协议层拒绝了。
//
// 解析覆盖 MI2 的几类记录：
//   <token>^done,key=value,...        结果记录（done / running / error / connected …）
//   *stopped,reason="…",frame={…}     执行异步事件（停下 / 退出）
//   =thread-group-started,id="i1"     通知
//   ~"console\n"  @"target\n"  &"log\n"  流记录（C 字符串转义）
//   (gdb)                              提示符
// 值支持 c-string、元组 {key=value,…}、列表 [value,…]（列表元素可以带键：frame={…},frame={…}）。

/** 把字符串编码成 MI 的 C 字符串（带双引号）。控制字符用 C 转义或三位八进制。 */
export function miQuote(value) {
  const text = String(value ?? "");
  let out = '"';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (ch === "\v") out += "\\v";
    else if (ch === "\x07") out += "\\a";
    else if (ch === "\x1b") out += "\\e";
    else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/** 把若干个参数编码成一条 MI 命令的参数串（空格分隔）。 */
export function miArguments(values) {
  return values.map((value) => miQuote(value)).join(" ");
}

/** 解析一段 MI 输出里从 quote 开始的 C 字符串。返回 { value, next }。 */
export function parseCStringAt(text, start) {
  if (text[start] !== '"') throw new Error("MI 字符串要以双引号开头");
  let out = "";
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    i += 1;
    if (ch === '"') return { value: out, next: i };
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    if (i >= text.length) throw new Error("MI 字符串转义不完整");
    const esc = text[i];
    i += 1;
    if (esc === "n") out += "\n";
    else if (esc === "t") out += "\t";
    else if (esc === "r") out += "\r";
    else if (esc === "f") out += "\f";
    else if (esc === "v") out += "\v";
    else if (esc === "a") out += "\x07";
    else if (esc === "b") out += "\b";
    else if (esc === "e") out += "\x1b";
    else if (esc === "\\") out += "\\";
    else if (esc === '"') out += '"';
    else if (esc === "'") out += "'";
    else if (esc === "x") {
      const hex = /^[0-9a-fA-F]{1,2}/.exec(text.slice(i));
      if (!hex) throw new Error("MI 字符串里的 \\x 转义不完整");
      out += String.fromCharCode(parseInt(hex[0], 16));
      i += hex[0].length;
    } else if (/[0-7]/.test(esc)) {
      const oct = /^[0-7]{0,2}/.exec(text.slice(i));
      const digits = `${esc}${oct ? oct[0] : ""}`;
      out += String.fromCharCode(parseInt(digits, 8));
      i += digits.length - 1;
    } else {
      out += esc;
    }
  }
  throw new Error("MI 字符串没有结束");
}

function skipSpaces(text, index) {
  let i = index;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i += 1;
  return i;
}

function parseKey(text, index) {
  let i = skipSpaces(text, index);
  if (i >= text.length) return null;
  if (text[i] === '"') {
    const parsed = parseCStringAt(text, i);
    return { key: parsed.value, next: parsed.next };
  }
  const match = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(text.slice(i));
  if (!match) return null;
  return { key: match[0], next: i + match[0].length };
}

function parseValue(text, index) {
  const i = skipSpaces(text, index);
  if (i >= text.length) throw new Error("MI 值不完整");
  const ch = text[i];
  if (ch === '"') {
    const parsed = parseCStringAt(text, i);
    return { value: parsed.value, next: parsed.next };
  }
  if (ch === "{") {
    const parsed = parseResults(text, i + 1, "}");
    return { value: parsed.value, next: parsed.next };
  }
  if (ch === "[") {
    const items = [];
    let j = skipSpaces(text, i + 1);
    if (text[j] === "]") return { value: [], next: j + 1 };
    for (;;) {
      j = skipSpaces(text, j);
      if (text[j] === "]") return { value: items, next: j + 1 };
      // 列表元素可以直接是值，也可以是 key=value（如 frame={...}）。
      const saved = j;
      const key = parseKey(text, j);
      if (key) {
        const afterKey = skipSpaces(text, key.next);
        if (text[afterKey] === "=") {
          const value = parseValue(text, afterKey + 1);
          items.push(value.value);
          j = value.next;
        } else {
          j = saved;
          const value = parseValue(text, j);
          items.push(value.value);
          j = value.next;
        }
      } else {
        const value = parseValue(text, j);
        items.push(value.value);
        j = value.next;
      }
      j = skipSpaces(text, j);
      if (text[j] === ",") {
        j += 1;
        continue;
      }
      if (text[j] === "]") return { value: items, next: j + 1 };
      throw new Error(`MI 列表里遇到不认识的字符：${text[j] ?? "结尾"}`);
    }
  }
  // 裸词（数字、标识符），读到分隔符为止。
  let j = i;
  while (j < text.length && text[j] !== "," && text[j] !== "]" && text[j] !== "}") j += 1;
  return { value: text.slice(i, j).trim(), next: j };
}

function parseResults(text, start = 0, terminator = "") {
  const result = {};
  let i = skipSpaces(text, start);
  if (terminator && text[i] === terminator) return { value: result, next: i + 1 };
  if (!terminator && i >= text.length) return { value: result, next: i };
  for (;;) {
    i = skipSpaces(text, i);
    if (terminator && text[i] === terminator) return { value: result, next: i + 1 };
    if (!terminator && i >= text.length) return { value: result, next: i };
    const key = parseKey(text, i);
    if (!key) throw new Error(`MI 结果里缺少键：${text.slice(i, i + 24)}`);
    i = skipSpaces(text, key.next);
    if (text[i] !== "=") throw new Error(`MI 结果的 ${key.key} 后面缺少 =`);
    const value = parseValue(text, i + 1);
    if (Object.prototype.hasOwnProperty.call(result, key.key)) {
      // 同一个键出现多次时收成数组，不丢数据。
      result[key.key] = Array.isArray(result[key.key]) ? [...result[key.key], value.value] : [result[key.key], value.value];
    } else {
      result[key.key] = value.value;
    }
    i = skipSpaces(text, value.next);
    if (text[i] === ",") {
      i += 1;
      continue;
    }
    if (terminator && text[i] === terminator) return { value: result, next: i + 1 };
    if (!terminator && i >= text.length) return { value: result, next: i };
    throw new Error(`MI 结果里遇到不认识的字符：${text[i] ?? "结尾"}`);
  }
}

const ASYNC_TYPES = {
  "^": "result",
  "*": "exec-async",
  "+": "status-async",
  "=": "notify-async",
};

/**
 * 解析一行 MI 输出（不含换行）。空行返回 null；格式不对返回 { type: "malformed", raw, error }（会话会跳过并记日志）。
 * @returns {null | { type: string, [key: string]: any }}
 */
export function parseMiLine(line) {
  const raw = String(line ?? "").replace(/\r$/, "");
  if (raw.trim() === "") return null;
  if (/^\s*\(gdb\)\s*$/.test(raw)) return { type: "prompt" };
  const head = /^(\d*)([\^*+=~@&])([\s\S]*)$/.exec(raw);
  if (!head) return { type: "unknown", raw };
  const [, tokenText, kind, rest] = head;
  const token = tokenText ? Number(tokenText) : null;
  if (kind === "~" || kind === "@" || kind === "&") {
    try {
      const parsed = parseCStringAt(rest, 0);
      return { type: "stream", stream: kind, text: parsed.value }; // ~ 控制台，@ 目标输出，& 日志
    } catch (error) {
      return { type: "malformed", raw, error: error.message };
    }
  }
  const type = ASYNC_TYPES[kind];
  const comma = rest.indexOf(",");
  const cls = (comma === -1 ? rest : rest.slice(0, comma)).trim();
  let results = {};
  try {
    if (comma !== -1) {
      const parsed = parseResults(rest, comma + 1, "");
      results = parsed.value;
    }
  } catch (error) {
    return { type: "malformed", raw, error: error.message };
  }
  return { type, token, class: cls, results };
}

/** 结果记录 / 异步记录里的出错信息（给模型看的中文包一层，不把原始 MI 行整行倒出去）。 */
export function miErrorText(result) {
  if (!result || typeof result !== "object") return "GDB 返回了错误";
  const msg = result.results && typeof result.results.msg === "string" ? result.results.msg : "";
  if (msg) return msg;
  if (result.class === "error") return "GDB 执行命令失败";
  return "GDB 返回了错误";
}

/**
 * 允许会话发给 GDB 的 MI 命令白名单。模型给的值只能作为参数出现在这些命令里；
 * -interpreter-exec console 只认两条固定命令（清空 inferior 环境、停在入口）。
 */
export const ALLOWED_CONSOLE_COMMANDS = Object.freeze([
  // 加载 runner 之后丢掉 runner 的符号（符号表是空的无参数 symbol-file）：让 main / 文件:行号 只可能落在目标 .so 上。
  '-interpreter-exec console "symbol-file"',
  '-interpreter-exec console "unset environment"',
  '-interpreter-exec console "starti"',
]);

/** -gdb-set 只认引擎自己会用的这几个设置；logging / python / args / source 这些一律不认。 */
const SAFE_GDB_SET_COMMANDS = Object.freeze([
  "-gdb-set confirm off",
  "-gdb-set pagination off",
  "-gdb-set width 0",
  "-gdb-set height 0",
  "-gdb-set breakpoint pending on",
  "-gdb-set startup-with-shell off",
  // 全局 auto-load off 是 -iex 参数里设的；这里只放行重新打开 libthread-db 这一小类。
  "-gdb-set auto-load libthread-db on",
]);

/** 只接受引擎生成的可信绝对路径参数（给 auto-load safe-path / libthread-db-search-path 用）。 */
function isSafePathArgument(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) return false;
  if (!/^\/[A-Za-z0-9._/-]+$/.test(value) || value.endsWith("/")) return false;
  return !value.slice(1).split("/").some((part) => part === "." || part === ".." || part === "");
}

const SAFE_MI_PREFIXES = Object.freeze([
  "-gdb-set environment ",
  "-file-exec-file ",
  "-environment-cd ",
  "-exec-arguments ",
  "-break-insert ",
  "-break-delete ",
  "-exec-continue",
  "-exec-step",
  "-exec-next",
  "-exec-finish",
  "-stack-list-frames",
  "-stack-list-locals ",
  "-data-evaluate-expression ",
  "-data-read-memory-bytes ",
]);

export function isAllowedMiCommand(command) {
  if (typeof command !== "string" || command.length === 0) return false;
  if (/[\r\n\0]/.test(command)) return false;
  if (ALLOWED_CONSOLE_COMMANDS.includes(command)) return true;
  if (command.startsWith("-interpreter-exec")) return false;
  if (SAFE_GDB_SET_COMMANDS.includes(command)) return true;
  if (command.startsWith("-gdb-set auto-load safe-path ")) {
    return isSafePathArgument(command.slice("-gdb-set auto-load safe-path ".length));
  }
  if (command.startsWith("-gdb-set libthread-db-search-path ")) {
    return isSafePathArgument(command.slice("-gdb-set libthread-db-search-path ".length));
  }
  return SAFE_MI_PREFIXES.some((prefix) => command === prefix.trim() || command.startsWith(prefix));
}

/** 解析帧对象（MI 的 frame={level="0",addr="0x…",func="main",file="…",fullname="…",line="12"}）。 */
export function frameOf(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const level = Number(value.level);
  const line = value.line === undefined || value.line === null || value.line === "?" ? null : Number(value.line);
  return {
    level: Number.isFinite(level) ? level : 0,
    function: typeof value.func === "string" ? value.func : "",
    file: typeof value.file === "string" ? value.file : "",
    fullname: typeof value.fullname === "string" ? value.fullname : "",
    line: Number.isFinite(line) ? line : null,
    // 地址只在本次输出里出现，会话状态和断点定义里都不保存（ASLR 每次重启都会变）。
    address: typeof value.addr === "string" ? value.addr : "",
  };
}
