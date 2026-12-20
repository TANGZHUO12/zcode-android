#!/usr/bin/env node
// 写 GDB 专用沙箱规则文件的极小 helper（由引擎的 stdio MCP 服务在 file-guard 已装进进程时调用）。
//
// 为什么需要它：stdio MCP 服务跑在模型那一侧的 Node 里，file-guard 会拦住对受保护目录 files/run 的写入，
// 同时它的原生护栏注入会把 LD_PRELOAD 换成 libzcguard（GDB 不能用它，ptrace 会被 seccomp 拦）。
// 这个 helper 由 GDB 服务用干净的 NODE_OPTIONS（不装 file-guard）和干净环境起起来，只做一件事：
// 把 stdin 里的规则文本写到 <appDir>/files/run 下面指定的文件。路径由 GDB 服务自己生成，模型碰不到。
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { randomBytes } from "node:crypto";

const CONTROL = /[\u0000-\u001f\u007f]/;
const stripSlash = (value) => (value.length > 1 ? value.replace(/\/+$/, "") : value);

function fail(message) {
  // 同步写 stderr：process.stderr.write 在管道上是异步的，process.exit(1) 可能把它截掉（真机上就是这样看不到原因）。
  try {
    writeSync(2, `gdb-write-rules: ${message}\n`);
  } catch {
    // stderr 已经关了也不影响退出码
  }
  process.exit(1);
}

function safeErrorText(value, roots) {
  let text = String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  for (const root of roots) {
    if (root) text = text.split(root).join("<app>");
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** 路径参数可能带 /data/user/0 与 /data/data 这类互为链接的写法；按真实目录解析回 <appDir>/files/run。 */
function resolveCanonicalTarget(appArg, pathArg, app) {
  const rawApp = stripSlash(normalize(appArg));
  const runDir = join(app, "files", "run");
  const clean = normalize(pathArg);
  const lexicalRuns = [join(rawApp, "files", "run"), runDir];
  let suffix = null;
  for (const candidate of lexicalRuns) {
    if (clean.startsWith(`${candidate}/`)) {
      suffix = clean.slice(candidate.length + 1);
      break;
    }
  }
  if (suffix === null) {
    // 路径本身用了另一种别名写法（例如 appArg 是 /data/data/…，pathArg 是 /data/user/0/…）：
    // 从父目录里已存在的那一级解析真实路径，再确认它确实落到 canonical run 目录下面。
    let current = dirname(clean);
    const tail = [basename(clean)];
    for (;;) {
      try {
        const real = stripSlash(realpathSync(current));
        const resolved = join(real, ...tail.reverse());
        if (resolved.startsWith(`${runDir}/`)) suffix = resolved.slice(runDir.length + 1);
        break;
      } catch (error) {
        if (!error || error.code !== "ENOENT") fail(`cannot resolve rules path (${error && error.code ? error.code : "error"})`);
        const parent = dirname(current);
        if (parent === current) break;
        tail.push(basename(current));
        current = parent;
      }
    }
  }
  if (suffix === null) fail("rules path must be under files/run");
  const parts = suffix.split("/");
  if (parts.length === 0 || parts.some((part) => !part || part === "." || part === "..")) {
    fail("rules path has invalid components");
  }
  return { runDir, parts, target: join(runDir, ...parts) };
}

const [appArg, pathArg] = process.argv.slice(2);
if (!appArg || !pathArg) fail("usage: write-rules.mjs <appDir> <rulesPath>");
if (!isAbsolute(appArg) || appArg.split("/").includes("..") || CONTROL.test(appArg)) {
  fail("appDir must be a clean absolute path");
}
let app;
try {
  app = stripSlash(realpathSync(appArg));
} catch {
  fail("appDir does not exist");
}
if (!isAbsolute(pathArg) || pathArg.split("/").includes("..") || CONTROL.test(pathArg)) {
  fail("rules path is not a clean absolute path");
}
const clean = normalize(pathArg);
if (clean !== pathArg) fail("rules path must be normalized");

let target;
let runDir;
let parts;
try {
  ({ target, runDir, parts } = resolveCanonicalTarget(appArg, clean, app));
} catch (error) {
  fail(error && error.message ? error.message : "rules path is invalid");
}

// 逐级检查目录：不能有符号链接；最后一级只能是普通文件或还不存在。
let current = app;
for (const part of ["files", "run"]) {
  current = join(current, part);
  let info;
  try {
    info = lstatSync(current);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      current = null;
      break;
    }
    fail(`cannot stat files/run (${error && error.code ? error.code : "error"})`);
  }
  if (info.isSymbolicLink()) fail("files/run must not contain symlinks");
  if (!info.isDirectory()) fail("files/run is not a directory");
}
if (current !== null) {
  let probe = runDir;
  for (let i = 0; i < parts.length; i += 1) {
    probe = join(probe, parts[i]);
    let info;
    try {
      info = lstatSync(probe);
    } catch (error) {
      if (error && error.code === "ENOENT") break;
      fail(`cannot stat rules path (${error && error.code ? error.code : "error"})`);
    }
    if (info.isSymbolicLink()) fail("rules path must not contain symlinks");
    if (i < parts.length - 1) {
      if (!info.isDirectory()) fail("rules parent is not a directory");
    } else if (!info.isFile()) {
      fail("rules path is not a regular file");
    }
  }
}

let text;
try {
  text = readFileSync(0, "utf8");
} catch {
  fail("cannot read rules from stdin");
}
if (!text || Buffer.byteLength(text, "utf8") > 64 * 1024) fail("rules text is empty or too large");

const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
let fd = null;
try {
  mkdirSync(dirname(target), { recursive: true });
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0);
  fd = openSync(tmp, flags, 0o600);
  writeFileSync(fd, text, "utf8");
  closeSync(fd);
  fd = null;
  renameSync(tmp, target);
} catch (error) {
  if (fd !== null) {
    try {
      closeSync(fd);
    } catch {
      // 已经关闭
    }
  }
  try {
    unlinkSync(tmp);
  } catch {
    // 临时文件可能还没建
  }
  const code = error && error.code ? ` (${error.code})` : "";
  const detail = safeErrorText(error && error.message ? error.message : "write failed", [app, stripSlash(normalize(appArg))]);
  fail(`cannot write rules file${code}${detail ? `: ${detail}` : ""}`);
}
