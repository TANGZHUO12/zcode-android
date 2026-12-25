import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const GUARD_PRELOAD_NAMES = Object.freeze(["file-guard.cjs", "android-env.cjs"]);

// 显式允许的 NODE_OPTIONS 运行时项（不含任何 --inspect/--debug/--import/loader/eval）。
const RUNTIME_FLAG_PATTERNS = [
  /^--max-old-space-size=\d{2,5}$/,
  /^--max-semi-space-size=\d{1,4}$/,
  /^--network-family-autoselection-attempt-timeout=\d{1,6}$/,
  /^--enable-source-maps$/,
  /^--no-warnings$/,
  /^--trace-warnings$/,
  /^--jitless$/,
];

export function isAllowedRuntimeNodeOption(token) {
  if (typeof token !== "string") return false;
  return RUNTIME_FLAG_PATTERNS.some((re) => re.test(token));
}

export function isInspectOrDebugOption(token) {
  if (typeof token !== "string") return false;
  if (token === "--inspect" || token.startsWith("--inspect=") || token.startsWith("--inspect-")) {
    // --inspect-publish-uid 也算 inspect 家族
    return true;
  }
  if (token === "--debug" || token.startsWith("--debug=") || token.startsWith("--debug-")) return true;
  return false;
}

const INSPECT_VALUE_FLAGS = new Set(["--inspect-port", "--debug-port", "--inspect-publish-uid"]);
const INSPECT_BARE_FLAGS = new Set(["--inspect", "--inspect-brk", "--inspect-wait", "--debug", "--debug-brk"]);
const PORTLIKE_RE = /^(?:\d{1,5}|localhost:\d{1,5}|127\.0\.0\.1:\d{1,5}|\[::1\]:\d{1,5})$/;

function tryRealPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** 把 --import 的参数（file:// URL 或路径）解析成可比较的真实路径与规范化路径。 */
export function resolveImportValue(value, cwd = process.cwd()) {
  if (typeof value !== "string" || value.length === 0 || value.startsWith("-")) return null;
  let rawPath = value;
  if (value.startsWith("file://")) {
    try {
      rawPath = fileURLToPath(value);
    } catch {
      return null;
    }
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) {
    // data: / node: 等其它 scheme 不可能是本 bootstrap 文件路径
    return null;
  }
  const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath);
  const real = tryRealPath(abs);
  return { abs, real: real || abs, url: pathToFileHref(abs) };
}

function pathToFileHref(p) {
  // 避免在同步热路径引入额外依赖，标准库 url 之外的最小 file href 规范化仅用于字符串精确比对辅助；
  // 主比较用 realpath / abs，这里只作补充。
  const encoded = p.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return `file://${encoded.startsWith("/") ? "" : "/"}${encoded}`;
}

/** 判断 --import 的值是否精确指向本 bootstrap 自身（按 realpath/绝对路径/URL 精确相等，绝不 endsWith）。 */
export function isSelfImportValue(value, self = {}) {
  if (!self || !self.selfPath) return false;
  const resolved = resolveImportValue(value);
  if (!resolved) return false;
  const candidatesReal = new Set([self.selfReal || self.selfPath].filter(Boolean));
  const candidatesAbs = new Set([self.selfPath, self.selfReal].filter(Boolean));
  if (candidatesReal.has(resolved.real)) return true;
  if (candidatesAbs.has(resolved.abs)) return true;
  if (self.selfUrl && value === self.selfUrl) return true;
  return false;
}

// 在 token 列表中清理 inspect/debug 开关，以及精确指向自身 bootstrap 的 --import（单独项或 = 项）。
export function cleanNodeArgTokens(tokens, self = {}, { cwd = process.cwd() } = {}) {
  const input = Array.isArray(tokens) ? tokens : [];
  const out = [];
  for (let i = 0; i < input.length; i += 1) {
    const tok = input[i];
    if (typeof tok !== "string" || tok.length === 0) continue;
    if (isInspectOrDebugOption(tok)) {
      const flagName = tok.split("=", 1)[0];
      if (!tok.includes("=") && INSPECT_VALUE_FLAGS.has(flagName)) {
        if (i + 1 < input.length && !String(input[i + 1]).startsWith("--")) i += 1;
      } else if (!tok.includes("=") && INSPECT_BARE_FLAGS.has(flagName)) {
        if (i + 1 < input.length && PORTLIKE_RE.test(String(input[i + 1]))) i += 1;
      }
      continue;
    }
    if (tok === "--import") {
      const next = input[i + 1];
      if (next !== undefined && isSelfImportValue(String(next), self)) {
        i += 1;
        continue;
      }
      out.push(tok);
      continue;
    }
    if (tok.startsWith("--import=")) {
      const value = tok.slice("--import=".length);
      if (isSelfImportValue(value, self)) continue;
      out.push(tok);
      continue;
    }
    out.push(tok);
  }
  return out;
}

/** 清理 process.execArgv（同步，在任何 await 之前执行；只删自身精确 --import 和 inspect/debug）。 */
export function cleanExecArgvTokens(execArgv, self) {
  return cleanNodeArgTokens(execArgv, self);
}

/** 解析 NODE_OPTIONS 字符串为 token（支持单/双引号，不做 shell 展开）。无法解析（未闭合引号）时返回 null。 */
export function tokenizeNodeOptions(text) {
  if (text === undefined || text === null || text === "") return [];
  if (typeof text !== "string" || text.includes("\u0000")) return null;
  const tokens = [];
  let cur = "";
  let hasCur = false;
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && i + 1 < text.length && (text[i + 1] === '"' || text[i + 1] === "\\")) {
        cur += text[++i];
      } else cur += ch;
      hasCur = true;
    } else if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      hasCur = true;
    } else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      if (hasCur) { tokens.push(cur); cur = ""; hasCur = false; }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      hasCur = true;
    } else if (ch === "\\" && i + 1 < text.length) {
      cur += text[++i];
      hasCur = true;
    } else {
      cur += ch;
      hasCur = true;
    }
  }
  if (quote !== null) return null;
  if (hasCur) tokens.push(cur);
  return tokens;
}

function formatNodeOptionToken(tok) {
  if (/[\s"']/.test(tok)) return JSON.stringify(tok);
  return tok;
}

/**
 * 从零构造受控 NODE_OPTIONS：
 * 只含 file-guard.cjs、android-env.cjs 两个护栏 --require 预载，加上明确允许的运行时项（extraRuntimeOptions）。
 * 不继承 baseNodeOptions 里的 --import/--require/--inspect/--debug/eval/loader 等任何东西。
 */
export function buildGuardNodeOptions({ engineDir, extraRuntimeOptions = [] } = {}) {
  if (typeof engineDir !== "string" || !isAbsolute(engineDir)) throw new Error("engineDir 必须是绝对路径");
  const parts = [];
  for (const name of GUARD_PRELOAD_NAMES) {
    const full = resolve(engineDir, name);
    const real = tryRealPath(full);
    // 目标护栏文件必须存在且是普通文件真实路径；在极简测试目录里允许显式传入已存在的路径。
    if (!real) throw new Error(`护栏预载不存在：${full}`);
    // 用 --require <path> 两 token 形式（避免嵌套引号导致 Worker 的 NODE_OPTIONS 解析把引号带进模块名）。
    parts.push("--require", formatNodeOptionToken(real));
  }
  for (const opt of extraRuntimeOptions) {
    if (!isAllowedRuntimeNodeOption(opt)) throw new Error(`不允许的 NODE_OPTIONS 运行时项：${String(opt).slice(0, 64)}`);
    if (!parts.includes(opt)) parts.push(opt);
  }
  return parts.join(" ");
}

/**
 * bootstrap 首个 await 前清理 NODE_OPTIONS：去掉所有 inspect/debug、指向自身的 --import、重复项；
 * 保留现有护栏 --require（含 android-env 二次追加的 file-guard 去重）和明确允许的运行时项。
 */
export function cleanNodeOptionsEnv(nodeOptions, self = {}) {
  const tokens = tokenizeNodeOptions(nodeOptions || "");
  if (!tokens) return "";
  const cleaned = cleanNodeArgTokens(tokens, self);
  const seenRequire = new Set();
  const seenOther = new Set();
  const out = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const tok = cleaned[i];
    let isRequire = false;
    let reqVal = null;
    if (tok === "--require" || tok === "-r") {
      const next = cleaned[i + 1];
      if (typeof next !== "string" || next.length === 0) continue;
      reqVal = next;
      isRequire = true;
      i += 1;
    } else if (tok.startsWith("--require=") || tok.startsWith("-r=")) {
      reqVal = tok.slice(tok.indexOf("=") + 1);
      isRequire = true;
    }
    if (isRequire) {
      const resolved = resolveImportValue(reqVal);
      if (!resolved) continue;
      // 只保留明确给定的护栏预载真实路径（bootstrap 总是传入 file-guard.cjs / android-env.cjs 的 realpath）。
      if (!Array.isArray(self.guardPreloadReals) || !self.guardPreloadReals.includes(resolved.real)) continue;
      if (seenRequire.has(resolved.real)) continue;
      seenRequire.add(resolved.real);
      out.push("--require", formatNodeOptionToken(resolved.real));
      continue;
    }
    if (isAllowedRuntimeNodeOption(tok)) {
      if (!seenOther.has(tok)) { seenOther.add(tok); out.push(formatNodeOptionToken(tok)); }
    }
  }
  return out.join(" ");
}

const SENSITIVE_KEY_EXACT = new Set([
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy",
  "NODE_AUTH_TOKEN", "NPM_CONFIG_USERCONFIG", "ZCODE_STATUS_FILE", "ZCODE_CLI_ADMIN_TOKEN",
]);
const SENSITIVE_KEY_PREFIXES = [
  "ZCODE_DEBUG_", "ZCODE_CLI_", "ZCODE_PYTHON_", "ZCODE_ADBW_", "ZCODE_SIGNING", "ZCODE_GDB_",
  "ZCODE_BUILD_TOOLS", "ZCODE_ART_CACHE", "npm_config_", "NPM_CONFIG_",
];
const SENSITIVE_KEY_PART = /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|AUTHORIZATION|COOKIE|API_KEY|APIKEY|PRIVATE_KEY)(?:_|$)/i;

export function isSensitiveEnvKey(key) {
  if (typeof key !== "string") return true;
  if (SENSITIVE_KEY_EXACT.has(key)) return true;
  if (SENSITIVE_KEY_PREFIXES.some((p) => key.startsWith(p))) return true;
  return SENSITIVE_KEY_PART.test(key);
}

/** 原地剔除任何漏入的令牌/代理密码/调试桥管理变量（bootstrap 首 await 前防御性执行）。 */
export function stripSensitiveEnvInPlace(env) {
  for (const key of Object.keys(env)) {
    if (isSensitiveEnvKey(key)) {
      try { delete env[key]; } catch { env[key] = ""; }
    }
  }
}
