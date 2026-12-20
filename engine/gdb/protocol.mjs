// GDB 服务的共用规则：工具名单、上限、输入校验（纯函数）。
//
// 模型只能发结构化请求，碰不到 GDB 命令行，也没有任意 MI 命令的入口。这里的校验是「语法白名单」：
//   - 目标必须是工作区里的普通 .so（路径语法在 target.mjs 里按真实路径再判一次）；
//   - 断点位置只认函数名或 工作区文件:行号，裸地址一律拒绝；
//   - print 表达式禁函数调用、禁赋值、禁 $ 便利变量和任何控制字符；
//   - memory 只认 0x 十六进制地址和受限长度；
//   - source 只读工作区里的普通文件（实际读取在 server.mjs，仍按工作区判）。
// 所有放进 MI 命令的值还会过 mi.mjs 的 C 字符串转义——模型永远拼不出一条额外的 MI 命令。
export const GDB_SERVER_NAME = "zcode_gdb";
/** 专供 GDB 子进程读沙箱规则的环境变量（libzcgdbfs.so 读它；值必须是引擎给的可信文件路径）。 */
export const GDB_SANDBOX_RULES_ENV = "ZCODE_GDB_SANDBOX_RULES";
/** stdio MCP 代理连引擎进程里 GDB broker 的连接信息（登记配置时写进 env；broker 只听 127.0.0.1）。 */
export const GDB_BROKER_PORT_ENV = "ZCODE_GDB_BROKER_PORT";
export const GDB_BROKER_TOKEN_ENV = "ZCODE_GDB_BROKER_TOKEN";
/** 测试用的 /proc 根目录覆盖：只影响代理读自己的 stat；broker 默认只读真实 /proc。 */
export const GDB_PROC_ROOT_ENV = "ZCODE_GDB_PROC_ROOT";

/** 给模型的工具（不带 mcp__ 前缀）。没有任何转发任意 GDB 命令 / 执行 shell / python / 写文件的工具。 */
export const GDB_TOOLS = Object.freeze([
  "gdb_start",
  "gdb_stop",
  "gdb_restart",
  "gdb_break",
  "gdb_breakpoint_list",
  "gdb_breakpoint_delete",
  "gdb_continue",
  "gdb_step",
  "gdb_next",
  "gdb_finish",
  "gdb_backtrace",
  "gdb_locals",
  "gdb_print",
  "gdb_memory",
  "gdb_source",
  "gdb_state",
]);

/**
 * 必须永远不存在的工具名（登记时也顺手从免确认清单里拿掉，以前配置里万一留过也不放行）。
 * 这些对应方案里明确禁掉的 GDB 能力：任意调用 / 任意 MI / shell / python / attach / target remote /
 * dump / restore / compile / set logging / source 命令。
 */
export const GDB_FORBIDDEN_TOOL_NAMES = Object.freeze([
  "gdb_call",
  "gdb_command",
  "gdb_mi",
  "gdb_shell",
  "gdb_python",
  "gdb_attach",
  "gdb_target",
  "gdb_target_remote",
  "gdb_dump",
  "gdb_restore",
  "gdb_compile",
  "gdb_set_logging",
  "gdb_source_command",
  "gdb_eval",
  "gdb_monitor",
]);

export const GDB_LIMITS = Object.freeze({
  maxTargetPath: 4096,
  maxArgs: 64,
  maxArgLength: 4096,
  maxArgv0Length: 512,
  maxLocationLength: 1024,
  maxExpressionLength: 512,
  maxBreakpoints: 64,
  maxIgnoreCount: 1_000_000,
  maxBacktraceFrames: 32,
  maxMemoryBytes: 256,
  defaultMemoryBytes: 64,
  maxSourceFileBytes: 512 * 1024,
  maxSourceContext: 20,
  defaultSourceContext: 5,
  maxSourceLineLength: 400,
  maxOutputBytes: 64 * 1024,
  maxStreamBytes: 32 * 1024,
  maxStderrBytes: 16 * 1024,
  maxMiLineBytes: 256 * 1024,
  defaultCommandTimeoutMs: 15_000,
  minCommandTimeoutMs: 1_000,
  maxCommandTimeoutMs: 60_000,
  startTimeoutMs: 15_000,
  maxBreakpointLine: 10_000_000,
  maxSourceLine: 10_000_000,
});

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const CONTROL = /[\u0000-\u001f\u007f]/;
const fail = (message) => ({ ok: false, message });
const ok = (value) => ({ ok: true, ...value });

function onlyKeys(input, allowed) {
  if (!plainObject(input)) return "参数要是一个 JSON 对象";
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) return `不认识的参数：${key}`;
  }
  return null;
}

function hasDotDot(text) {
  return text.split("/").includes("..");
}

function targetString(value) {
  if (typeof value !== "string" || value.length === 0) return fail("target 要是一个非空字符串（工作区里的 .so 路径）");
  if (value.length > GDB_LIMITS.maxTargetPath) return fail("target 太长了");
  if (CONTROL.test(value)) return fail("target 里不能有控制字符");
  if (!value.startsWith("/")) return fail("target 要是绝对路径（当前工作区里的 .so）");
  if (hasDotDot(value)) return fail("target 里不能有 ..");
  return ok({ value });
}

export function validateTargetString(value) {
  return targetString(value);
}

function argsList(value) {
  if (value === undefined || value === null) return ok({ value: [] });
  if (!Array.isArray(value)) return fail("args 要是一个字符串数组");
  if (value.length > GDB_LIMITS.maxArgs) return fail(`args 最多 ${GDB_LIMITS.maxArgs} 个`);
  const out = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== "string") return fail(`args[${i}] 要是字符串`);
    if (item.length > GDB_LIMITS.maxArgLength) return fail(`args[${i}] 太长了`);
    if (CONTROL.test(item)) return fail(`args[${i}] 里不能有控制字符`);
    out.push(item);
  }
  return ok({ value: out });
}

function argv0Value(value) {
  if (value === undefined || value === null) return ok({ value: null });
  if (typeof value !== "string" || value.length === 0) return fail("argv0 要是一个非空字符串");
  if (value.length > GDB_LIMITS.maxArgv0Length) return fail("argv0 太长了");
  if (CONTROL.test(value)) return fail("argv0 里不能有控制字符");
  return ok({ value });
}

/** gdb_start 的参数：{ target, args?, argv0? }。 */
export function validateStartInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, ["target", "args", "argv0"]);
  if (bad) return fail(bad);
  const target = targetString(obj.target);
  if (!target.ok) return target;
  const args = argsList(obj.args);
  if (!args.ok) return args;
  const argv0 = argv0Value(obj.argv0);
  if (!argv0.ok) return argv0;
  return ok({ target: target.value, args: args.value, argv0: argv0.value });
}

/** gdb_restart 的参数：{ target?, args?, argv0? }（不给的沿用当前会话的值）。 */
export function validateRestartInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, ["target", "args", "argv0"]);
  if (bad) return fail(bad);
  const out = {
    target: undefined,
    args: undefined,
    argv0: undefined,
  };
  if (Object.prototype.hasOwnProperty.call(obj, "target") && obj.target !== undefined && obj.target !== null) {
    const target = targetString(obj.target);
    if (!target.ok) return target;
    out.target = target.value;
  }
  if (Object.prototype.hasOwnProperty.call(obj, "args") && obj.args !== undefined && obj.args !== null) {
    const args = argsList(obj.args);
    if (!args.ok) return args;
    out.args = args.value;
  }
  if (Object.prototype.hasOwnProperty.call(obj, "argv0") && obj.argv0 !== undefined && obj.argv0 !== null) {
    const argv0 = argv0Value(obj.argv0);
    if (!argv0.ok) return argv0;
    out.argv0 = argv0.value;
  }
  return ok({ value: out });
}

/**
 * 校验 print 表达式（禁函数调用）。会跳过字符串/字符字面量后逐字符扫描：
 *   - 只允许标识符、数字、成员访问 . ->、下标 []、括号分组、常见运算符和 ?:；
 *   - 标识符 / 右括号 / 下标后面紧跟 ( 一律当函数调用拒绝（含空格隔开的 foo (x) 和 (fp)(x)）；
 *   - 拒绝赋值（单个 =）、自增自减、$ 便利变量/寄存器、@、逗号、分号、反引号和控制字符。
 */
export function validateExpression(value) {
  if (typeof value !== "string") return fail("表达式要是一个字符串");
  const text = value.trim();
  if (text.length === 0) return fail("表达式不能是空的");
  if (text.length > GDB_LIMITS.maxExpressionLength) return fail(`表达式最多 ${GDB_LIMITS.maxExpressionLength} 个字符`);
  if (CONTROL.test(text)) return fail("表达式里不能有控制字符");
  let last = "start";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === " " || c === "\t") {
      i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      i += 1;
      let closed = false;
      while (i < text.length) {
        const ch = text[i];
        i += 1;
        if (ch === "\\") {
          if (i >= text.length) return fail("表达式里的字符串没有结束");
          i += 1;
          continue;
        }
        if (ch === quote) {
          closed = true;
          break;
        }
        if (CONTROL.test(ch)) return fail("表达式里不能有控制字符");
      }
      if (!closed) return fail("表达式里的字符串没有结束");
      last = "literal";
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j += 1;
      i = j;
      last = "ident";
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[0-9A-Za-z_.]/.test(text[j])) j += 1;
      i = j;
      last = "number";
      continue;
    }
    if (c === "(") {
      if (last === "ident" || last === "closeParen" || last === "closeBracket" || last === "literal") {
        return fail("print 只用于看值，不支持函数调用");
      }
      i += 1;
      last = "openParen";
      continue;
    }
    if (c === ")") {
      i += 1;
      last = "closeParen";
      continue;
    }
    if (c === "[") {
      i += 1;
      last = "openBracket";
      continue;
    }
    if (c === "]") {
      i += 1;
      last = "closeBracket";
      continue;
    }
    if (c === ".") {
      i += 1;
      last = "op";
      continue;
    }
    if ("+-*/%<>&|^~!?:".includes(c)) {
      if ((c === "+" && text[i + 1] === "+") || (c === "-" && text[i + 1] === "-")) {
        return fail("表达式不支持自增 / 自减");
      }
      i += 1;
      last = "op";
      continue;
    }
    if (c === "=") {
      const prev = text[i - 1];
      const next = text[i + 1];
      if (next === "=" || prev === "!" || prev === "<" || prev === ">" || prev === "=") {
        i += 1;
        last = "op";
        continue;
      }
      return fail("表达式不支持赋值");
    }
    return fail(`表达式里有不认识的字符：${JSON.stringify(c)}`);
  }
  return ok({ value: text });
}

/**
 * 解析断点位置。只接受：
 *   - 函数名（C 标识符：[A-Za-z_][A-Za-z0-9_]*）；
 *   - 工作区文件:行号（如 src/main.c:12；文件路径在 target.mjs 里按工作区判）。
 * 裸地址（0x…、十进制数字、*0x…）、带括号/引号/分号/空白的写法一律拒绝。
 */
export function parseBreakLocation(location) {
  if (typeof location !== "string") return fail("location 要是一个字符串（函数名，或 工作区文件:行号）");
  const text = location.trim();
  if (text.length === 0) return fail("location 不能是空的");
  if (text.length > GDB_LIMITS.maxLocationLength) return fail("location 太长了");
  if (CONTROL.test(text)) return fail("location 里不能有控制字符");
  if (/^(?:0[xX][0-9a-fA-F]+|\d+)\b/.test(text) || text.startsWith("*")) {
    return fail("不接受裸地址：断点只能按函数名或 工作区文件:行号 设");
  }
  const match = /^(.+):([0-9]+)$/.exec(text);
  if (match) {
    const file = match[1].trim();
    const line = Number(match[2]);
    if (!file || /^0[xX][0-9a-fA-F]+$/.test(file) || /^\d+$/.test(file)) {
      return fail("不接受裸地址：断点只能按函数名或 工作区文件:行号 设");
    }
    if (!Number.isSafeInteger(line) || line < 1 || line > GDB_LIMITS.maxBreakpointLine) return fail("断点行号不对");
    if (CONTROL.test(file) || file.includes("\0")) return fail("文件路径里不能有控制字符");
    if (hasDotDot(file)) return fail("断点文件路径里不能有 ..");
    if (file.includes(":")) return fail("断点文件路径里不能有冒号");
    return ok({ kind: "fileLine", file, line });
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(text)) {
    return fail("断点位置只接受函数名或 工作区文件:行号，不接受裸地址或特殊语法");
  }
  return ok({ kind: "symbol", symbol: text });
}

/** gdb_break 的参数：{ location, condition?, ignore? }。 */
export function validateBreakInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, ["location", "condition", "ignore"]);
  if (bad) return fail(bad);
  const location = parseBreakLocation(obj.location);
  if (!location.ok) return location;
  let condition = null;
  if (obj.condition !== undefined && obj.condition !== null) {
    const checked = validateExpression(obj.condition);
    if (!checked.ok) return fail(`断点条件不对：${checked.message}`);
    condition = checked.value;
  }
  let ignore = 0;
  if (obj.ignore !== undefined && obj.ignore !== null) {
    if (!Number.isInteger(obj.ignore) || obj.ignore < 0 || obj.ignore > GDB_LIMITS.maxIgnoreCount) {
      return fail(`ignore 要是 0 到 ${GDB_LIMITS.maxIgnoreCount} 的整数`);
    }
    ignore = obj.ignore;
  }
  return ok({ value: { location, condition, ignore } });
}

/** gdb_breakpoint_delete 的参数：{ id }。 */
export function validateBreakpointIdInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, ["id"]);
  if (bad) return fail(bad);
  if (typeof obj.id !== "string" || !/^bp-[1-9][0-9]{0,5}$/.test(obj.id)) return fail("断点 id 不对（形如 bp-1）");
  return ok({ value: { id: obj.id } });
}

/** gdb_memory 的参数：{ address: "0x…", length? }。 */
export function validateMemoryInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, ["address", "length"]);
  if (bad) return fail(bad);
  if (typeof obj.address !== "string" || !/^0[xX][0-9a-fA-F]{1,16}$/.test(obj.address)) {
    return fail("address 要是一个 0x 开头的十六进制地址（最多 16 位）");
  }
  let length = GDB_LIMITS.defaultMemoryBytes;
  if (obj.length !== undefined && obj.length !== null) {
    if (!Number.isInteger(obj.length) || obj.length < 1 || obj.length > GDB_LIMITS.maxMemoryBytes) {
      return fail(`length 要是 1 到 ${GDB_LIMITS.maxMemoryBytes} 的整数`);
    }
    length = obj.length;
  }
  const normalized = `0x${obj.address.slice(2).toLowerCase()}`;
  return ok({ value: { address: normalized, length } });
}

/** gdb_source 的参数：{ file?, line?, context? }。file/line 都不给时用当前停下位置（server 里取）。 */
export function validateSourceInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, ["file", "line", "context"]);
  if (bad) return fail(bad);
  let file = null;
  let line = null;
  if (obj.file !== undefined && obj.file !== null) {
    if (typeof obj.file !== "string" || obj.file.length === 0) return fail("file 要是一个非空字符串");
    if (obj.file.length > GDB_LIMITS.maxTargetPath) return fail("file 太长了");
    if (CONTROL.test(obj.file)) return fail("file 里不能有控制字符");
    if (hasDotDot(obj.file)) return fail("file 里不能有 ..");
    file = obj.file;
  }
  if (obj.line !== undefined && obj.line !== null) {
    if (!Number.isInteger(obj.line) || obj.line < 1 || obj.line > GDB_LIMITS.maxSourceLine) return fail("line 要是正整数");
    line = obj.line;
  }
  if (line !== null && file === null) return fail("给 line 的时候也要给 file");
  if (file !== null && line === null) return fail("给 file 的时候也要给 line");
  let context = GDB_LIMITS.defaultSourceContext;
  if (obj.context !== undefined && obj.context !== null) {
    if (!Number.isInteger(obj.context) || obj.context < 0 || obj.context > GDB_LIMITS.maxSourceContext) {
      return fail(`context 要是 0 到 ${GDB_LIMITS.maxSourceContext} 的整数`);
    }
    context = obj.context;
  }
  return ok({ value: { file, line, context } });
}

/** 执行类工具（continue / step / next / finish）的参数：{ timeoutMs? }。 */
export function validateExecutionInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, ["timeoutMs"]);
  if (bad) return fail(bad);
  if (obj.timeoutMs === undefined || obj.timeoutMs === null) return ok({ value: { timeoutMs: null } });
  if (!Number.isInteger(obj.timeoutMs) || obj.timeoutMs < GDB_LIMITS.minCommandTimeoutMs || obj.timeoutMs > GDB_LIMITS.maxCommandTimeoutMs) {
    return fail(`timeoutMs 要是 ${GDB_LIMITS.minCommandTimeoutMs} 到 ${GDB_LIMITS.maxCommandTimeoutMs} 的整数`);
  }
  return ok({ value: { timeoutMs: obj.timeoutMs } });
}

/** 无参数工具（gdb_stop / gdb_state / gdb_breakpoint_list / gdb_backtrace / gdb_locals）：只许空对象。 */
export function validateEmptyInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, []);
  if (bad) return fail(bad);
  return ok({ value: {} });
}

/** gdb_print 的参数：{ expression }。 */
export function validatePrintInput(input) {
  const obj = input === undefined || input === null ? {} : input;
  const bad = onlyKeys(obj, ["expression"]);
  if (bad) return fail(bad);
  const expression = validateExpression(obj.expression);
  if (!expression.ok) return expression;
  return ok({ value: { expression: expression.value } });
}

/** 输出截断（按 UTF-8 字节，保留可读文字）。 */
export function truncateText(text, maxBytes = GDB_LIMITS.maxOutputBytes) {
  const value = String(text ?? "");
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  const marker = "…（输出已截断）";
  const suffix = `\n${marker}`;
  if (maxBytes <= Buffer.byteLength(suffix, "utf8")) return marker;
  const room = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let out = Buffer.from(value, "utf8").subarray(0, room).toString("utf8");
  // 截在多字节字符中间时去掉末尾的替换符。
  out = out.replace(/\uFFFD+$/, "");
  return out ? `${out}${suffix}` : marker;
}
