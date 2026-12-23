import { closeSync, constants as fsConstants, lstatSync, openSync, readSync } from "node:fs";

export const MAX_CLASS_FILE_BYTES = 32 * 1024 * 1024;

const DEFINITIONS = Object.freeze({
  pdb: Object.freeze({
    builtin: Object.freeze({ name: "builtin", label: "内置 Python" }),
    external: Object.freeze({ name: "external", label: "外置 Python" }),
  }),
  jdb: Object.freeze({
    project: Object.freeze({ name: "project", label: "项目 JDK 17", classMajor: 61 }),
    external: Object.freeze({ name: "external", label: "外置 JDK 21", classMajor: 65 }),
  }),
});

export const MAIN_CLASS_PATTERN = "^[A-Za-z_$][A-Za-z0-9_$]*(?:\\.[A-Za-z_$][A-Za-z0-9_$]*)*$";
export const MAIN_CLASS_RE = new RegExp(MAIN_CLASS_PATTERN);

export class DebugRuntimeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DebugRuntimeError";
    this.code = code;
  }
}

/** 运行时只能显式选择；availability 缺项、未安装或停用都失败，绝不改选另一个。 */
export function selectDebugRuntime(kind, requested, availability) {
  const definitions = Object.hasOwn(DEFINITIONS, kind) ? DEFINITIONS[kind] : null;
  const definition = definitions && typeof requested === "string" && Object.hasOwn(definitions, requested)
    ? definitions[requested]
    : undefined;
  if (!definition) {
    throw new DebugRuntimeError("runtime.invalid", `${kind} 不支持运行时 ${JSON.stringify(requested)}`);
  }
  const state = availability && Object.hasOwn(availability, requested) ? availability[requested] : undefined;
  if (!state || state.installed !== true) {
    const detail = state && typeof state.message === "string" && state.message ? state.message : `${definition.label}尚未安装或不可用，不能启动调试`;
    const code = state && typeof state.code === "string" && state.code ? state.code : "runtime.notInstalled";
    throw new DebugRuntimeError(code, `${detail}；不会切换到其它运行时`);
  }
  if (state.enabled !== true) {
    const detail = state && typeof state.message === "string" && state.message ? state.message : `${definition.label}已停用，不能启动调试`;
    throw new DebugRuntimeError("runtime.disabled", `${detail}；不会切换到其它运行时`);
  }
  return Object.freeze({ ...definition, version: String(state.version || "unknown") });
}

/**
 * 会话进行中复核运行时仍可用、版本未变。由 server 在每次会话操作时实际调用（不是死代码）。
 * [session] 形如 { kind: "pdb"|"jdb", runtime: <运行时名>, version: <start 时的版本串> }。
 */
export function assertSessionRuntime(session, availability) {
  if (!session || typeof session !== "object"
    || typeof session.kind !== "string"
    || typeof session.runtime !== "string"
    || typeof session.version !== "string") {
    throw new DebugRuntimeError("session.invalid", "调试会话缺少固定的运行时信息");
  }
  const selected = selectDebugRuntime(session.kind, session.runtime, availability);
  if (selected.version !== session.version) {
    throw new DebugRuntimeError(
      "runtime.changed",
      `运行时版本已从 ${session.version} 变为 ${selected.version}，请新建调试会话`,
    );
  }
  return selected;
}

/** 返回 class 文件主版本；JDK 17 = 61，JDK 21 = 65。 */
export function classFileMajor(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 10 || bytes.readUInt32BE(0) !== 0xcafebabe) {
    throw new DebugRuntimeError("target.invalidClass", "目标不是有效的 Java class 文件");
  }
  return bytes.readUInt16BE(6);
}

/**
 * 只读 class 文件头 10 字节并先限制文件大小（防 GB 级稀疏 .class 被 readFileSync 整读撑爆内存）。
 * O_NOFOLLOW 打开再读，避免校验后被换成软链。
 */
export function readClassHeaderMajor(filePath, runtimeName) {
  if (typeof runtimeName !== "string" || !Object.hasOwn(DEFINITIONS.jdb, runtimeName)) {
    throw new DebugRuntimeError("runtime.invalid", `JDB 不支持运行时 ${JSON.stringify(runtimeName)}`);
  }
  let st;
  try {
    st = lstatSync(filePath);
  } catch {
    throw new DebugRuntimeError("target.invalidClass", `主类 .class 不存在或不可读`);
  }
  if (!st.isFile()) throw new DebugRuntimeError("target.invalidClass", "主类 .class 必须是普通文件");
  if (st.size < 10 || st.size > MAX_CLASS_FILE_BYTES) {
    throw new DebugRuntimeError("target.invalidClass", `class 文件大小不合法（${st.size} 字节，允许 10–${MAX_CLASS_FILE_BYTES}）`);
  }
  let fd = null;
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const buf = Buffer.alloc(10);
    const n = readSync(fd, buf, 0, 10, 0);
    if (n !== 10) throw new DebugRuntimeError("target.invalidClass", "class 文件头不足 10 字节");
    return assertClassRuntime(buf, runtimeName);
  } catch (error) {
    if (error instanceof DebugRuntimeError) throw error;
    throw new DebugRuntimeError("target.invalidClass", `class 文件头读取失败：${error && error.code ? error.code : "IO error"}`);
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* 忽略 */ }
    }
  }
}

/** 注册表 executable 与 catalog executable 的同源解析：record 存在时优先用且严格校验相对路径，非法即不装/拒用。 */
export function resolveRegisteredExecutable(record, catalogEntryValue, fallbackRel) {
  const candidate = record && Object.hasOwn(record, "executable") && record.executable !== undefined
    ? record.executable
    : (catalogEntryValue?.executable || fallbackRel);
  const ok = typeof candidate === "string"
    && candidate.length > 0 && candidate.length <= 512
    && !candidate.startsWith("/") && !candidate.startsWith("\\")
    && !candidate.split("/").includes("..") && !candidate.split("/").includes("")
    && !/[\u0000-\u001f\u007f\\]/.test(candidate);
  return { executable: ok ? candidate : "", valid: ok };
}

export function assertClassRuntime(bytes, runtime) {
  if (typeof runtime !== "string" || !Object.hasOwn(DEFINITIONS.jdb, runtime)) {
    throw new DebugRuntimeError("runtime.invalid", `JDB 不支持运行时 ${JSON.stringify(runtime)}`);
  }
  const definition = DEFINITIONS.jdb[runtime];
  const major = classFileMajor(bytes);
  if (major > definition.classMajor) {
    throw new DebugRuntimeError(
      "target.classTooNew",
      `class 主版本 ${major} 高于${definition.label}支持的 ${definition.classMajor}；不会切换运行时，请重编译或显式新建另一运行时会话`,
    );
  }
  return major;
}

export function validateMainClass(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    throw new DebugRuntimeError("target.invalidMainClass", "主类名不能为空且不能超过 256 字符");
  }
  if (!MAIN_CLASS_RE.test(value)) {
    throw new DebugRuntimeError("target.invalidMainClass", "主类名必须是 Java 二进制类名，不能包含路径、..、/、\\、冒号或参数");
  }
  return value;
}

export function validateProgramArgs(args, { maxArgs = 64, maxArgLength = 4096 } = {}) {
  if (!Array.isArray(args) || args.length > maxArgs) {
    throw new DebugRuntimeError("target.invalidArgs", `程序参数必须是最多 ${maxArgs} 个字符串的数组`);
  }
  for (const arg of args) {
    if (typeof arg !== "string" || arg.length > maxArgLength || arg.includes("\u0000")) {
      throw new DebugRuntimeError("target.invalidArgs", `每个程序参数都必须是不含 NUL 的字符串，长度不超过 ${maxArgLength}`);
    }
  }
  return [...args];
}

const patternCache = new Map();
function compiledPattern(pattern) {
  let re = patternCache.get(pattern);
  if (!re) {
    re = new RegExp(pattern, "u");
    patternCache.set(pattern, re);
  }
  return re;
}

function checkValue(value, spec, label) {
  if (!spec || typeof spec !== "object") return;
  if (spec.type === "string" && typeof value !== "string") {
    throw new DebugRuntimeError("schema.invalid", `${label} 必须是字符串`);
  }
  if (spec.type === "integer" && !Number.isSafeInteger(value)) {
    throw new DebugRuntimeError("schema.invalid", `${label} 必须是安全整数`);
  }
  if (spec.type === "boolean" && typeof value !== "boolean") {
    throw new DebugRuntimeError("schema.invalid", `${label} 必须是布尔值`);
  }
  if (spec.type === "array" && !Array.isArray(value)) {
    throw new DebugRuntimeError("schema.invalid", `${label} 必须是数组`);
  }
  if (Array.isArray(spec.enum) && !spec.enum.some((item) => Object.is(item, value))) {
    throw new DebugRuntimeError("schema.invalid", `${label} 不在允许取值内`);
  }
  if (typeof value === "string") {
    if (Number.isSafeInteger(spec.maxLength) && value.length > spec.maxLength) {
      throw new DebugRuntimeError("schema.invalid", `${label} 长度不能超过 ${spec.maxLength}`);
    }
    if (Number.isSafeInteger(spec.minLength) && value.length < spec.minLength) {
      throw new DebugRuntimeError("schema.invalid", `${label} 长度不能小于 ${spec.minLength}`);
    }
    if (typeof spec.pattern === "string" && !compiledPattern(spec.pattern).test(value)) {
      throw new DebugRuntimeError("schema.invalid", `${label} 格式不符合要求`);
    }
  }
  if (Number.isSafeInteger(value)) {
    if (typeof spec.minimum === "number" && value < spec.minimum) {
      throw new DebugRuntimeError("schema.invalid", `${label} 不能小于 ${spec.minimum}`);
    }
    if (typeof spec.maximum === "number" && value > spec.maximum) {
      throw new DebugRuntimeError("schema.invalid", `${label} 不能大于 ${spec.maximum}`);
    }
  }
  if (Array.isArray(value)) {
    if (Number.isSafeInteger(spec.minItems) && value.length < spec.minItems) {
      throw new DebugRuntimeError("schema.invalid", `${label} 至少需要 ${spec.minItems} 项`);
    }
    if (Number.isSafeInteger(spec.maxItems) && value.length > spec.maxItems) {
      throw new DebugRuntimeError("schema.invalid", `${label} 最多 ${spec.maxItems} 项`);
    }
    if (spec.items) {
      for (let index = 0; index < value.length; index++) {
        checkValue(value[index], spec.items, `${label}[${index}]`);
      }
    }
  }
}

/**
 * 服务端本地按工具 schema 复核参数（不只靠上游客户端）：拒绝未知字段、错误类型、非整数和越界值。
 * 返回新的普通对象副本，并把缺省的 default 填上（调用方的对象不被修改）。
 */
export function validateToolInput(schema, args) {
  if (!schema || typeof schema !== "object" || schema.type !== "object") {
    throw new DebugRuntimeError("schema.invalid", "工具 schema 无效");
  }
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new DebugRuntimeError("schema.invalid", "工具参数必须是一个 JSON 对象");
  }
  const properties = schema.properties || {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!Object.hasOwn(properties, key)) {
        throw new DebugRuntimeError("schema.invalid", `不认识的参数：${key.slice(0, 64)}`);
      }
    }
  }
  for (const key of Array.isArray(schema.required) ? schema.required : []) {
    if (!Object.hasOwn(args, key) || args[key] === undefined) {
      throw new DebugRuntimeError("schema.invalid", `缺少必填参数：${key}`);
    }
  }
  const out = {};
  for (const key of Object.keys(properties)) {
    const present = Object.hasOwn(args, key) && args[key] !== undefined;
    if (present) {
      checkValue(args[key], properties[key], key);
      out[key] = Array.isArray(args[key]) ? [...args[key]] : args[key];
    } else if (Object.hasOwn(properties[key], "default")) {
      out[key] = properties[key].default;
    }
  }
  return out;
}
