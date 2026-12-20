// 把 GDB 专用沙箱规则写到 files/run/gdb-sandbox.rules。
//
// - 没有装 file-guard 的进程（单元测试、开发机）直接写；
// - 装了 file-guard 的 stdio MCP 进程（App 里模型那一侧起的服务）：file-guard 会拦受保护目录 files/run 的写，
//   改由 write-rules.mjs 这个极小 helper 来写。helper 用干净的 NODE_OPTIONS（不装 file-guard）和干净环境启动，
//   只接受 <appDir>/files/run 下面的规范路径（校验在 helper 里也做一遍）。
import { spawn as spawnChild } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GdbSandboxRulesError, writeGdbSandboxRulesFile } from "./sandbox.mjs";

const HELPER = fileURLToPath(new URL("./write-rules.mjs", import.meta.url));
const DEFAULT_HELPER_TIMEOUT_MS = 5000;
const MAX_HELPER_STDERR_BYTES = 2048;
const MAX_HELPER_DETAIL_BYTES = 512;
const SENSITIVE_ENV_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|CREDENTIAL|COOKIE/i;

/** 按 UTF-8 字节截断，不把多字节字符切坏。 */
function truncateUtf8(text, maxBytes) {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const budget = Math.max(1, maxBytes - 3);
  let result = "";
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, "utf8");
    if (used + size > budget) break;
    result += ch;
    used += size;
  }
  return `${result}…`;
}

function sensitiveEnvValues(env = process.env) {
  const values = [];
  if (!env || typeof env !== "object") return values;
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || value.length < 8) continue;
    if (!SENSITIVE_ENV_NAME.test(key)) continue;
    values.push(value);
  }
  return values.sort((left, right) => right.length - left.length);
}

/** helper 的 stderr 是诊断材料，不是给模型的原始环境/日志转储：去控制字符、压成单行、脱敏、按字节截断。 */
function sanitizeHelperDetail(text, { env = process.env } = {}) {
  let detail = String(text || "");
  // ANSI 控制序列
  detail = detail.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, " ");
  // 控制字符（保留空白，最后统一压成空格）
  detail = detail.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");
  detail = detail.replace(/\s+/g, " ").trim();
  for (const value of sensitiveEnvValues(env)) {
    if (value) detail = detail.split(value).join("<redacted>");
  }
  return truncateUtf8(detail, MAX_HELPER_DETAIL_BYTES);
}

function wantsJitless({ env = process.env, execArgv = process.execArgv } = {}) {
  for (const arg of Array.isArray(execArgv) ? execArgv : []) {
    if (arg === "--jitless" || arg === "--jitless=true" || arg === "--jitless=1") return true;
  }
  const nodeOptions = env && typeof env.NODE_OPTIONS === "string" ? env.NODE_OPTIONS : "";
  return /(?:^|\s)--jitless(?:\s|=|$)/.test(nodeOptions);
}

/**
 * 子进程的 Node 启动参数。Android 16 上引擎可能因 V8 JIT 崩溃而开着 --jitless；
 * helper 的 env 必须是干净的（不能继承 NODE_OPTIONS 里的 file-guard），所以把这一项显式放到 argv 里，
 * 而不是把 NODE_OPTIONS 整份传过去。
 */
function helperNodeArgs(binary, env = process.env) {
  const androidBinary = typeof binary === "string" && /(?:^|\/)libdshnode\.so$/i.test(binary);
  return process.platform === "android" || androidBinary || wantsJitless({ env })
    ? ["--jitless"]
    : [];
}

function spawnFailureMessage(error) {
  const code = error && typeof error.code === "string" ? error.code : "";
  const raw = error && error.message ? error.message : String(error || "");
  return { code, text: sanitizeHelperDetail(raw) };
}

function writeViaHelper({ path, text, appDir, spawn, nodeBin, log, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const envNodeBin = typeof process.env.ZCODE_NODE_BIN === "string" ? process.env.ZCODE_NODE_BIN.trim() : "";
    const requestedNodeBin = typeof nodeBin === "string" ? nodeBin.trim() : "";
    const binary = requestedNodeBin || envNodeBin || process.execPath;
    const args = [...helperNodeArgs(binary), HELPER, appDir, path];
    let child;
    try {
      child = spawn(binary, args, {
        env: { PATH: "/system/bin:/system/xbin", LC_ALL: "C", LANG: "C" },
        stdio: ["pipe", "pipe", "pipe"],
        detached: false,
      });
    } catch (error) {
      const failure = spawnFailureMessage(error);
      log(`gdb write-rules helper spawn failed${failure.code ? ` (${failure.code})` : ""}: ${failure.text || "(no detail)"}`);
      reject(new GdbSandboxRulesError(`写 GDB 沙箱规则失败：${failure.code || failure.text || "无法启动 helper"}`));
      return;
    }
    const stderrChunks = [];
    let stderrBytes = 0;
    const collectStderr = (chunk) => {
      if (stderrBytes >= MAX_HELPER_STDERR_BYTES) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ""), "utf8");
      const take = buffer.subarray(0, Math.min(buffer.length, MAX_HELPER_STDERR_BYTES - stderrBytes));
      if (take.length === 0) return;
      stderrChunks.push(take);
      stderrBytes += take.length;
    };
    const stderrDetail = () => sanitizeHelperDetail(Buffer.concat(stderrChunks).toString("utf8"));
    if (child.stderr) {
      child.stderr.on("data", collectStderr);
      child.stderr.on("error", () => {});
    }
    if (child.stdout) {
      child.stdout.on("error", () => {});
      if (typeof child.stdout.resume === "function") child.stdout.resume();
    }
    if (child.stdin) child.stdin.on("error", () => {});
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 已经退出
      }
      const detail = stderrDetail();
      log(`gdb write-rules helper timeout after ${timeoutMs}ms${detail ? `: ${detail}` : ""}`);
      finish(new GdbSandboxRulesError(`写 GDB 沙箱规则超时${detail ? `（helper 未退出：${detail}）` : ""}`));
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    child.once("error", (error) => {
      const failure = spawnFailureMessage(error);
      log(`gdb write-rules helper spawn failed${failure.code ? ` (${failure.code})` : ""}: ${failure.text || "(no detail)"}`);
      finish(new GdbSandboxRulesError(`写 GDB 沙箱规则失败：helper 启动失败${failure.code ? `（${failure.code}）` : ""}${failure.text ? `：${failure.text}` : ""}`));
    });
    // 用 close 而不是 exit：exit 可能在 stderr 管道还没读完时就触发，提前读会丢掉 helper 的报错（设备上就是这样没日志）。
    child.once("close", (code, signal) => {
      if (code === 0) {
        finish(null, path);
        return;
      }
      const detail = stderrDetail();
      const status = signal ? `signal ${signal}` : `code ${code}`;
      log(`gdb write-rules helper failed (${status}): ${detail || "(no stderr)"}`);
      const reason = signal ? `helper 被信号 ${signal} 终止` : `helper 退出码 ${code}`;
      finish(new GdbSandboxRulesError(`写 GDB 沙箱规则失败（${reason}${detail ? `：${detail}` : "，没有 stderr"}）`));
    });
    try {
      child.stdin.end(text);
    } catch (error) {
      const failure = spawnFailureMessage(error);
      log(`gdb write-rules helper stdin failed: ${failure.text || "(no detail)"}`);
      finish(new GdbSandboxRulesError(`写 GDB 沙箱规则失败：helper 输入写入失败${failure.code ? `（${failure.code}）` : ""}`));
    }
  });
}

/**
 * 按当前进程情况把规则文件落盘。返回 path。
 * [spawn] 只给测试换掉。
 */
export async function writeGdbSandboxRulesForProcess({
  path,
  text,
  appDir,
  log = () => {},
  spawn = spawnChild,
  nodeBin = process.env.ZCODE_NODE_BIN || process.execPath,
  timeoutMs = DEFAULT_HELPER_TIMEOUT_MS,
} = {}) {
  const guarded = Boolean(globalThis[Symbol.for("zcode.p26.fileGuard")]);
  if (!guarded) {
    try {
      writeGdbSandboxRulesFile(path, text, { appDir });
      return path;
    } catch (error) {
      if (!error || !["EACCES", "EPERM"].includes(error.code)) throw error;
    }
  }
  const effectiveTimeout = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_HELPER_TIMEOUT_MS;
  return writeViaHelper({ path, text, appDir, spawn, nodeBin, log, timeoutMs: effectiveTimeout });
}
