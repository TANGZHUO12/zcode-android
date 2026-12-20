// GDB 的目标 / 工作区 / 护栏规则 / 环境校验。
//
// 几条硬规矩：
//   1. 目标必须是「当前工作区」里的普通 .so：按真实路径判在工作区下面，原始路径不能经过符号链接，不能带 ..；
//   2. 缺 ZCODE_GUARD_RULES、规则文件读不懂、规则不覆盖当前工作区，一律拒绝启动 GDB（目标必须带护栏）；
//   3. 目标环境从零构造：只给 ZCODE_GUARD_RULES / HOME / PATH / LC_ALL / 固定 LD_LIBRARY_PATH=nativeDir，
//      不带引擎令牌、ZCODE_GUARD_MODE、PYTHON* 或从引擎继承的 LD_*；
//   4. GDB 自己的环境也从零构造：LD_PRELOAD 只有 libzcgdbfs.so，沙箱规则路径由引擎给；
//   5. stdio 代理的当前工作区由 broker 从 /proc/<pid>/cwd 取得后强校验（resolveTrustedWorkspace）；不信任请求路径。
// 所有错误都抛 GdbConfigError（message 是给模型 / 用户看的中文，不带环境里的秘密值）。
import { closeSync, constants as fsConstants, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, posix, relative, resolve } from "node:path";
import { GDB_LIMITS, GDB_SANDBOX_RULES_ENV } from "./protocol.mjs";

export class GdbConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "GdbConfigError";
  }
}

const CONTROL = /[\u0000-\u001f\u007f]/;
const isWithin = (root, candidate) => candidate === root || candidate.startsWith(root === "/" ? "/" : `${root}/`);
const stripSlash = (value) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
const safeString = (value) => (typeof value === "string" ? value : "");
const errorCode = (error) => (error && typeof error.code === "string" ? error.code : "");

function requireString(value, what, { absolute = true, max = GDB_LIMITS.maxTargetPath } = {}) {
  if (typeof value !== "string" || value.length === 0) throw new GdbConfigError(`${what}没有配置`);
  if (value.length > max) throw new GdbConfigError(`${what}太长了`);
  if (CONTROL.test(value)) throw new GdbConfigError(`${what}里不能有控制字符`);
  if (absolute && !isAbsolute(value)) throw new GdbConfigError(`${what}要是绝对路径`);
  if (value.split("/").includes("..")) throw new GdbConfigError(`${what}里不能有 ..`);
  return value;
}

function canonicalExisting(path, what, { directory = false } = {}) {
  let info;
  let real;
  try {
    info = lstatSync(path);
    real = realpathSync(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new GdbConfigError(`${what}不存在：${path}`);
    throw new GdbConfigError(`${what}读不到（${errorCode(error) || (error && error.message) || "未知错误"}）`);
  }
  if (info.isSymbolicLink()) throw new GdbConfigError(`${what}不能是符号链接：${path}`);
  if (directory) {
    if (!statSync(real).isDirectory()) throw new GdbConfigError(`${what}不是目录：${path}`);
  } else if (!statSync(real).isFile()) {
    throw new GdbConfigError(`${what}不是普通文件：${path}`);
  }
  return stripSlash(real);
}

function realDirectory(path, what) {
  try {
    const real = realpathSync(path);
    if (!statSync(real).isDirectory()) throw new GdbConfigError(`${what}不是目录：${path}`);
    return stripSlash(real);
  } catch (error) {
    if (error instanceof GdbConfigError) throw error;
    throw new GdbConfigError(`${what}不存在或读不到：${path}`);
  }
}

/**
 * 解析 GDB 的数据目录（--data-directory）。支持：
 *   - 显式 dataDirectory（必须在 <appDir>/files/gdb 下面）；
 *   - 显式 gdbHome 或环境变量 ZCODE_GDB_DATA_DIR（同上）；
 *   - 可信标记文件 <appDir>/files/run/gdb-home（内容为解压目录 <appDir>/files/gdb/<版本>，数据在 share/gdb）；
 * 都没有就报错（不猜目录，缺数据目录就不启动）。
 */
export function resolveDataDirectory({ appDir, dataDirectory, gdbHome, env = process.env } = {}) {
  const app = resolveAppDir({ appDir, env });
  const gdbRoot = stripSlash(join(app.canonical, "files", "gdb"));
  const accept = (candidate, what) => {
    const raw = requireString(candidate, what);
    const real = canonicalExisting(raw, what, { directory: true });
    if (!isWithin(gdbRoot, real)) throw new GdbConfigError(`${what}必须在 ${gdbRoot} 下面`);
    return real;
  };
  if (typeof dataDirectory === "string" && dataDirectory.trim() !== "") return accept(dataDirectory.trim(), "GDB 数据目录");
  const envDir = safeString(env.ZCODE_GDB_DATA_DIR).trim();
  if (envDir) return accept(envDir, "GDB 数据目录（ZCODE_GDB_DATA_DIR）");
  let home = "";
  if (typeof gdbHome === "string" && gdbHome.trim() !== "") {
    home = accept(gdbHome.trim(), "GDB 解压目录");
  } else {
    const marker = join(app.canonical, "files", "run", "gdb-home");
    try {
      const text = readFileSync(marker, "utf8").trim();
      if (!text) throw new GdbConfigError("GDB 标记文件 files/run/gdb-home 是空的");
      home = accept(text, "GDB 解压目录（files/run/gdb-home）");
    } catch (error) {
      if (error instanceof GdbConfigError) throw error;
      if (errorCode(error) !== "ENOENT") throw new GdbConfigError(`读不到 GDB 标记文件 files/run/gdb-home：${errorCode(error) || "未知错误"}`);
      throw new GdbConfigError("GDB 数据目录没有就绪（缺少 dataDirectory，也没有 files/run/gdb-home）");
    }
  }
  return resolveDataDirectoryInHome(home, gdbRoot);
}

/**
 * 从解压目录（files/gdb/<版本>）里找 GDB 数据目录。兼容三种写法：
 *   - files/gdb/<版本>/share/gdb（build-gdb.py 的 gdb-runtime.tar.xz 解开后的布局）；
 *   - 直接把 share/gdb 路径写进标记/参数；
 *   - files/gdb/<版本> 本身就是 data directory（里面有 syscalls 或 gdb 子目录）。
 */
export function resolveDataDirectoryInHome(home, gdbRoot) {
  const root = stripSlash(realpathSync(gdbRoot));
  const acceptDir = (candidate, what) => {
    let real;
    try {
      real = canonicalExisting(candidate, what, { directory: true });
    } catch (error) {
      if (error instanceof GdbConfigError) throw error;
      throw new GdbConfigError(`${what}不存在：${candidate}`);
    }
    if (!isWithin(root, real)) throw new GdbConfigError(`${what}必须在 ${root} 下面`);
    return real;
  };
  const cleanHome = stripSlash(home);
  if (basename(cleanHome) === "gdb" && basename(join(cleanHome, "..")) === "share") {
    return acceptDir(cleanHome, "GDB 数据目录");
  }
  const share = join(cleanHome, "share", "gdb");
  if (existsSync(share)) return acceptDir(share, "GDB 的 share/gdb");
  if (existsSync(join(cleanHome, "syscalls")) || existsSync(join(cleanHome, "gdb"))) {
    return acceptDir(cleanHome, "GDB 数据目录");
  }
  throw new GdbConfigError(`GDB 解压目录里找不到 share/gdb：${cleanHome}`);
}

/** GDB 解压目录（files/gdb/<版本>）：数据目录在它下面的 share/gdb 时用它找 lib/libthread_db.so.1。 */
export function deriveGdbHome(dataDirectory) {
  const clean = stripSlash(dataDirectory);
  if (basename(clean) === "gdb" && basename(join(clean, "..")) === "share") {
    return stripSlash(join(clean, "..", ".."));
  }
  if (existsSync(join(clean, "share", "gdb"))) return clean;
  return clean;
}

export function resolveAppDir({ appDir, env = process.env } = {}) {
  const candidate = appDir || env.ZCODE_P26_APP_DIR;
  if (!candidate) throw new GdbConfigError("缺少 App 目录（ZCODE_P26_APP_DIR）");
  const raw = requireString(candidate, "App 目录");
  const canonical = realDirectory(raw, "App 目录");
  return { raw: stripSlash(resolve(raw)), canonical };
}

/**
 * 解析安装库目录里的 GDB 三件套：libzcgdb.so（GDB 本体）、libzcgdbfs.so（专用沙箱）、libzcrun.so（目标启动器）。
 * 任何一个不在都按失败关闭处理。
 */
export function resolveNativeTools({ nativeDir, env = process.env } = {}) {
  const candidate = nativeDir || env.ZCODE_NATIVE_DIR;
  if (!candidate) throw new GdbConfigError("缺少原生库目录（ZCODE_NATIVE_DIR）");
  const raw = requireString(candidate, "原生库目录");
  const dir = realDirectory(raw, "原生库目录");
  const file = (name, what) => {
    const path = join(dir, name);
    let info;
    try {
      info = lstatSync(path);
    } catch (error) {
      throw new GdbConfigError(`${what}（${name}）不在安装库目录里`);
    }
    if (info.isSymbolicLink() || !info.isFile()) throw new GdbConfigError(`${what}（${name}）不是普通文件`);
    try {
      // 用 stat 看执行位：安卓的 lib*.so 在安装库目录里是可执行的。
      const real = statSync(path);
      if (!real.isFile()) throw new Error("not a file");
    } catch {
      throw new GdbConfigError(`${what}（${name}）读不到`);
    }
    return path;
  };
  const gdbBin = file("libzcgdb.so", "GDB 程序");
  const sandboxLib = file("libzcgdbfs.so", "GDB 专用沙箱");
  const runner = file("libzcrun.so", "程序启动器");
  return { dir, gdbBin, sandboxLib, runner };
}

/**
 * 解析工作区。默认是 <appDir>/files/home/.zcode/workspace（所有内建工作区的父目录）；
 * 也可以用 workspace（单个工作区，如主程序按当前项目传）或 workspaceRoot 指定。
 * 返回 { root, exact, aliases, appDir, rawAppDir, ... }：aliases 同时认 /data/user/0 和 /data/data 两种写法。
 */
export function resolveWorkspace({ appDir, workspace, workspaceRoot, env = process.env } = {}) {
  const app = resolveAppDir({ appDir, env });
  const explicitWorkspace = typeof workspace === "string" && workspace.trim() !== ""
    ? workspace.trim()
    : safeString(env.ZCODE_GDB_WORKSPACE).trim();
  const explicitRoot = typeof workspaceRoot === "string" && workspaceRoot.trim() !== ""
    ? workspaceRoot.trim()
    : safeString(env.ZCODE_GDB_WORKSPACE_ROOT).trim();
  const homeRoot = join(app.canonical, "files", "home");
  const rawRoot = explicitWorkspace || explicitRoot || join(app.canonical, "files", "home", ".zcode", "workspace");
  const canonicalRoot = realDirectory(rawRoot, "工作区目录");
  if (!isWithin(homeRoot, canonicalRoot)) {
    throw new GdbConfigError("工作区必须在 App 的 files/home 下面");
  }
  if (!explicitWorkspace && !explicitRoot && !isWithin(join(homeRoot, ".zcode", "workspace"), canonicalRoot)) {
    throw new GdbConfigError("工作区默认根目录不对");
  }
  const aliases = new Set([canonicalRoot, stripSlash(resolve(rawRoot))]);
  const relFromApp = relative(app.canonical, canonicalRoot);
  if (relFromApp && !relFromApp.startsWith("..") && !isAbsolute(relFromApp)) {
    aliases.add(stripSlash(join(app.raw, relFromApp)));
  }
  return {
    appDir: app.canonical,
    rawAppDir: app.raw,
    root: canonicalRoot,
    exact: Boolean(explicitWorkspace),
    aliases: [...aliases].filter((item) => item.startsWith("/")),
    homeRoot,
  };
}

function suffixInAlias(rawPath, aliases) {
  const clean = stripSlash(rawPath);
  for (const alias of aliases) {
    if (clean.startsWith(`${alias}/`)) return { base: alias, suffix: clean.slice(alias.length + 1) };
  }
  return null;
}

/** 从 alias 的 base 往下逐级 lstat：任何一级是符号链接都拒绝。最后一级按 [wantFile] 判。 */
function walkNoSymlinks(base, suffixParts, what, { wantFile = true } = {}) {
  let current = base;
  for (let i = 0; i < suffixParts.length; i += 1) {
    const part = suffixParts[i];
    if (!part || part === "." || part === "..") throw new GdbConfigError(`${what}路径里不能有 . 或 ..`);
    current = join(current, part);
    let info;
    try {
      info = lstatSync(current);
    } catch (error) {
      if (errorCode(error) === "ENOENT") throw new GdbConfigError(`${what}不存在：${current}`);
      throw new GdbConfigError(`${what}读不到：${current}`);
    }
    if (info.isSymbolicLink()) throw new GdbConfigError(`${what}不能经过符号链接：${current}`);
    if (i < suffixParts.length - 1) {
      if (!info.isDirectory()) throw new GdbConfigError(`${what}不是目录：${current}`);
    } else if (wantFile ? !info.isFile() : !info.isDirectory()) {
      throw new GdbConfigError(`${what}不是普通文件：${current}`);
    }
  }
  return current;
}

function resolveInsideWorkspace(rawPath, workspace, what, { wantFile = true } = {}) {
  if (typeof rawPath !== "string" || rawPath.length === 0) throw new GdbConfigError(`${what}要是一个非空路径`);
  if (rawPath.length > GDB_LIMITS.maxTargetPath) throw new GdbConfigError(`${what}太长了`);
  if (CONTROL.test(rawPath)) throw new GdbConfigError(`${what}里不能有控制字符`);
  if (!isAbsolute(rawPath)) throw new GdbConfigError(`${what}要是绝对路径`);
  if (rawPath.split("/").includes("..")) throw new GdbConfigError(`${what}里不能有 ..`);
  if (cleanPath(rawPath) !== rawPath) throw new GdbConfigError(`${what}要写成展开后的绝对路径`);
  const matched = suffixInAlias(rawPath, workspace.aliases);
  if (!matched) throw new GdbConfigError(`${what}不在当前工作区里`);
  const parts = matched.suffix.split("/");
  if (parts.some((part) => !part)) throw new GdbConfigError(`${what}路径里有多余的斜杠`);
  const finalPath = walkNoSymlinks(matched.base, parts, what, { wantFile });
  let real;
  try {
    real = stripSlash(realpathSync(finalPath));
  } catch {
    throw new GdbConfigError(`${what}解析不出真实路径`);
  }
  if (!isWithin(workspace.root, real)) throw new GdbConfigError(`${what}不在当前工作区里`);
  const expected = stripSlash(join(workspace.root, matched.suffix));
  if (real !== expected) throw new GdbConfigError(`${what}经过了符号链接或路径写法不一致`);
  return { real, relative: matched.suffix, parts };
}

function cleanPath(rawPath) {
  return posix.normalize(rawPath);
}

/**
 * 校验调试目标：工作区里的普通 .so，拒软链、拒 ..、拒目录/设备、拒工作区外。
 * 返回 { real, workspaceDir, relative, parts }：workspaceDir 是目标所在的工作区目录（做 GDB 的 cwd 和相对源文件根）。
 */
export function validateWorkspaceTarget({ target, workspace }) {
  if (typeof target !== "string" || target.length === 0) throw new GdbConfigError("target 要是一个非空字符串");
  const resolved = resolveInsideWorkspace(target, workspace, "调试目标");
  if (!basename(resolved.real).endsWith(".so") || basename(resolved.real) === ".so") {
    throw new GdbConfigError("调试目标必须是 .so（内置 GCC 编出来的共享库程序）");
  }
  let workspaceDir;
  if (workspace.exact) {
    workspaceDir = workspace.root;
  } else {
    if (resolved.parts.length < 2) {
      throw new GdbConfigError("调试目标要在当前工作区的子目录里（不是工作区根目录下的散文件）");
    }
    workspaceDir = stripSlash(join(workspace.root, resolved.parts[0]));
  }
  return { ...resolved, workspaceDir };
}

/**
 * 校验工作区里的源文件（gdb_source / 断点 file:line）。file 可以是绝对路径，也可以是相对当前工作区目录的路径。
 * contextBase 是会话的 workspaceDir（或工作区根）。
 */
export function resolveWorkspaceSourceFile({ file, workspace, contextBase, scopeRoot, what = "源文件" }) {
  if (typeof file !== "string" || file.length === 0) throw new GdbConfigError(`${what}要是一个非空路径`);
  if (CONTROL.test(file)) throw new GdbConfigError(`${what}里不能有控制字符`);
  if (file.split("/").includes("..")) throw new GdbConfigError(`${what}里不能有 ..`);
  const scope = scopeRoot ? stripSlash(scopeRoot) : "";
  const inScope = (real) => !scope || isWithin(scope, real);
  if (isAbsolute(file)) {
    const resolved = resolveInsideWorkspace(file, workspace, what, { wantFile: true });
    if (!inScope(resolved.real)) throw new GdbConfigError(`${what}不在当前调试目标的工作区里`);
    return resolved;
  }
  const base = contextBase || scope || workspace.root;
  if (!isWithin(workspace.root, base)) throw new GdbConfigError("源文件的基准目录不在工作区里");
  if (scope && !isWithin(scope, base)) throw new GdbConfigError("源文件的基准目录不在当前调试目标的工作区里");
  const parts = file.split("/");
  if (parts.some((part) => !part || part === ".")) throw new GdbConfigError(`${what}路径写法不对`);
  // 逐级 lstat 从 base 往下走，避免工作区里藏个链接指向别处。
  const finalPath = walkNoSymlinks(base, parts, what, { wantFile: true });
  let real;
  try {
    real = stripSlash(realpathSync(finalPath));
  } catch {
    throw new GdbConfigError(`${what}解析不出真实路径`);
  }
  if (!isWithin(workspace.root, real)) throw new GdbConfigError(`${what}不在当前工作区里`);
  if (!inScope(real)) throw new GdbConfigError(`${what}不在当前调试目标的工作区里`);
  return { real, relative: relative(workspace.root, real), parts };
}

/** 读工作区源文件的一段（带行号和上下文）。文件大小有上限，按字节读，不整文件吃进超大文件。 */
export function readSourceSlice({ file, line, context = GDB_LIMITS.defaultSourceContext }) {
  let info;
  try {
    info = statSync(file);
  } catch {
    throw new GdbConfigError("源文件读不到");
  }
  if (!info.isFile()) throw new GdbConfigError("源文件不是普通文件");
  if (info.size > GDB_LIMITS.maxSourceFileBytes) throw new GdbConfigError("源文件太大了（超过 512 KB）");
  let fd;
  try {
    // O_NOFOLLOW：验证之后就算有人在最后一级把文件换成软链，也不会跟过去。
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const buffer = Buffer.allocUnsafe(Math.min(info.size, GDB_LIMITS.maxSourceFileBytes));
    let total = 0;
    while (total < buffer.length) {
      const read = readSync(fd, buffer, total, buffer.length - total, total);
      if (read <= 0) break;
      total += read;
    }
    const chunk = buffer.subarray(0, total);
    if (chunk.includes(0)) throw new GdbConfigError("源文件看起来不是文本文件");
    const lines = chunk.toString("utf8").split(/\r?\n/);
    if (!Number.isInteger(line) || line < 1 || line > lines.length) {
      throw new GdbConfigError(`源文件没有第 ${line} 行（共 ${lines.length} 行）`);
    }
    const start = Math.max(1, line - context);
    const end = Math.min(lines.length, line + context);
    const out = [];
    for (let number = start; number <= end; number += 1) {
      let text = lines[number - 1];
      if (text.length > GDB_LIMITS.maxSourceLineLength) {
        text = `${text.slice(0, GDB_LIMITS.maxSourceLineLength)}…`;
      }
      out.push({ line: number, text });
    }
    return { startLine: start, endLine: end, totalLines: lines.length, lines: out };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // 关闭失败不影响已经读到的内容
      }
    }
  }
}

/**
 * 校验目标用的可信护栏规则：ZCODE_GUARD_RULES 必须存在、是 files/run 下的普通文件、JSON 可读，
 * 并且它的可写范围覆盖当前工作区。缺了 / 读不懂 / 不覆盖都拒绝启动 GDB。
 */
export function resolveGuardRules({ guardRulesPath, env = process.env, appDir, workspaceRoot } = {}) {
  const candidate = (typeof guardRulesPath === "string" && guardRulesPath.trim() !== "")
    ? guardRulesPath.trim()
    : safeString(env.ZCODE_GUARD_RULES).trim();
  if (!candidate) {
    throw new GdbConfigError("缺少 ZCODE_GUARD_RULES：目标必须带可信护栏规则，拒绝启动 GDB");
  }
  const raw = requireString(candidate, "ZCODE_GUARD_RULES");
  const info = (() => {
    try {
      return lstatSync(raw);
    } catch (error) {
      if (errorCode(error) === "ENOENT") throw new GdbConfigError("ZCODE_GUARD_RULES 指向的规则文件不存在");
      throw new GdbConfigError("ZCODE_GUARD_RULES 指向的规则文件读不到");
    }
  })();
  if (info.isSymbolicLink() || !info.isFile()) throw new GdbConfigError("ZCODE_GUARD_RULES 必须是普通文件");
  const real = stripSlash(realpathSync(raw));
  if (appDir) {
    const canonicalApp = stripSlash(realpathSync(appDir));
    const runDir = join(canonicalApp, "files", "run");
    if (!isWithin(runDir, real)) throw new GdbConfigError("ZCODE_GUARD_RULES 不在可信的 files/run 目录下");
  }
  let text;
  try {
    const size = statSync(real).size;
    if (size > 4 * 1024 * 1024) throw new Error("too big");
    text = readFileSync(real, "utf8");
  } catch {
    throw new GdbConfigError("ZCODE_GUARD_RULES 读取失败");
  }
  let rules;
  try {
    rules = JSON.parse(text);
  } catch {
    throw new GdbConfigError("ZCODE_GUARD_RULES 不是合法的 JSON");
  }
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) {
    throw new GdbConfigError("ZCODE_GUARD_RULES 内容不对");
  }
  for (const key of ["rw", "ro", "protected", "secret"]) {
    if (!Array.isArray(rules[key]) || rules[key].some((item) => typeof item !== "string")) {
      throw new GdbConfigError(`ZCODE_GUARD_RULES 缺少合法的 ${key} 列表`);
    }
  }
  if (rules.rw.length === 0) throw new GdbConfigError("ZCODE_GUARD_RULES 没有可写范围");
  if (workspaceRoot) {
    const root = stripSlash(realpathSync(workspaceRoot));
    const covered = rules.rw.some((item) => {
      if (!isAbsolute(item) || CONTROL.test(item) || item.split("/").includes("..")) return false;
      let entry = stripSlash(resolve(item));
      try {
        entry = stripSlash(realpathSync(entry));
      } catch {
        // 规则里还不存在的目录按字面比
      }
      return isWithin(entry, root);
    });
    if (!covered) throw new GdbConfigError("ZCODE_GUARD_RULES 的可写范围没有覆盖当前工作区");
  }
  return { path: real, rules };
}

/**
 * 只对可信、已校验的 gdbHome/lib 生成 libthread-db 的启动命令（顺序固定）：
 *   1. set auto-load safe-path <gdbHome/lib>  —— 只放开这一个目录（构建默认仍是 /nonexistent）；
 *   2. set auto-load libthread-db on         —— 全局 auto-load 仍关着（gdb scripts / local-gdbinit 不放开），只重新打开这一类；
 *   3. set libthread-db-search-path <gdbHome/lib>。
 * gdbHome/lib 必须是 <appDir>/files/gdb 下面、没有符号链接的真实目录，且 libthread_db.so.1 是其中的普通文件；
 * 任何一项不满足就不生成（保持构建默认 /nonexistent 和全局关闭），绝不接受模型给的路径。
 */
export function libthreadDbStartupCommands({ gdbHome, appDir } = {}) {
  if (typeof gdbHome !== "string" || typeof appDir !== "string" || !gdbHome || !appDir) return [];
  try {
    if (!isAbsolute(gdbHome) || CONTROL.test(gdbHome) || gdbHome.split("/").includes("..")) return [];
    const app = stripSlash(realpathSync(appDir));
    if (!statSync(app).isDirectory()) return [];
    const gdbRoot = join(app, "files", "gdb");
    const home = stripSlash(realpathSync(gdbHome));
    if (home !== stripSlash(gdbHome) || !isWithin(gdbRoot, home)) return [];
    const libRaw = stripSlash(join(gdbHome, "lib"));
    const libInfo = lstatSync(libRaw);
    if (libInfo.isSymbolicLink() || !libInfo.isDirectory()) return [];
    const lib = stripSlash(realpathSync(libRaw));
    if (lib !== libRaw || !isWithin(gdbRoot, lib)) return [];
    const dbRaw = join(lib, "libthread_db.so.1");
    const dbInfo = lstatSync(dbRaw);
    if (dbInfo.isSymbolicLink() || !dbInfo.isFile()) return [];
    if (stripSlash(realpathSync(dbRaw)) !== dbRaw) return [];
    const safePath = (value) => {
      if (!/^\/[A-Za-z0-9._/-]+$/.test(value) || value.endsWith("/")) return false;
      return !value.slice(1).split("/").some((part) => part === "." || part === ".." || part === "");
    };
    if (!safePath(lib)) return [];
    return [
      `-gdb-set auto-load safe-path ${lib}`,
      "-gdb-set auto-load libthread-db on",
      `-gdb-set libthread-db-search-path ${lib}`,
    ];
  } catch {
    return [];
  }
}

/**
 * 目标程序的环境（从零构造；不带引擎令牌、ZCODE_GUARD_MODE=observe、PYTHON*，不继承引擎的 LD_*）。
 * LD_LIBRARY_PATH 固定指向安装库目录（和正常 zc-run 一样，供动态链接的 C++ 运行库 libestdc++/libegcc 使用），
 * 不是从引擎环境里带来的值。
 */
export function buildTargetEnvironment({ guardRulesPath, workspaceDir, nativeDir }) {
  return Object.freeze({
    ZCODE_GUARD_RULES: guardRulesPath,
    HOME: workspaceDir,
    PATH: "/system/bin:/system/xbin",
    LC_ALL: "C",
    LD_LIBRARY_PATH: nativeDir,
  });
}

/** GDB 子进程的环境（从零构造；LD_PRELOAD 只有专用沙箱 libzcgdbfs.so，绝不装 libzcguard）。 */
export function buildGdbEnvironment({ sandboxLib, sandboxRulesPath }) {
  const env = {
    LD_PRELOAD: sandboxLib,
    [GDB_SANDBOX_RULES_ENV]: sandboxRulesPath,
    LC_ALL: "C",
    LANG: "C",
  };
  if (env.LD_PRELOAD.includes("libzcguard")) {
    // 不该发生；写死在构造里，防止以后改错把通用护栏（带 ptrace seccomp）塞给 GDB。
    throw new GdbConfigError("GDB 专用沙箱配置有误");
  }
  return Object.freeze(env);
}

/**
 * 代理/会话的当前工作区：只认进程的真实 cwd（broker 从 /proc/<pid>/cwd 读取后传进来；不信任模型或请求里的路径），
 * 必须是 <appDir>/files/home/.zcode/workspace/ 下面正好一层的目录。不合法就报错，不退回整个工作区父目录。
 */
export function resolveTrustedWorkspace({ appDir, raw, env = process.env } = {}) {
  const app = resolveAppDir({ appDir, env });
  if (typeof raw !== "string" || raw.length === 0 || !isAbsolute(raw)) {
    throw new GdbConfigError("当前会话工作区不可信（没有可信的进程当前目录）");
  }
  if (CONTROL.test(raw)) throw new GdbConfigError("当前会话工作区路径里有控制字符");
  let root;
  let dir;
  try {
    root = stripSlash(realpathSync(join(app.canonical, "files", "home", ".zcode", "workspace")));
    dir = stripSlash(realpathSync(raw));
  } catch {
    throw new GdbConfigError("当前会话工作区不存在或解析不出真实路径");
  }
  if (dir === root || !isWithin(root, dir)) throw new GdbConfigError("当前会话工作区不在 App 的工作区目录里");
  const leaf = dir.slice(root.length + 1);
  if (!leaf || leaf.includes("/") || leaf === "." || leaf === "..") {
    throw new GdbConfigError("当前会话工作区不是工作区根目录（不能是它的子目录或上级）");
  }
  try {
    if (!statSync(dir).isDirectory()) throw new Error("not dir");
  } catch {
    throw new GdbConfigError("当前会话工作区不是目录");
  }
  return { appDir: app.canonical, raw, dir, root };
}

/** 测试 / 排查：校验路径是否为工作区里的普通文件（不带 .so 限制）。 */
export function workspaceFileReal(workspace, file, what = "文件") {
  const resolved = resolveInsideWorkspace(file, workspace, what, { wantFile: true });
  return resolved.real;
}

/** 给 GDB 的命令行参数（固定顺序；模型改不了）。 */
export function gdbArguments({ dataDirectory }) {
  return [
    "--nx",
    "--nh",
    "-q",
    "--interpreter=mi2",
    `--data-directory=${dataDirectory}`,
    // 启动时全局关掉 auto-load（构建默认 dir/safe-path 是 /nonexistent；不自动加载 .gdbinit / 自动脚本），
    // 并禁止表达式求值触发 inferior 函数调用（C++ 重载运算符、GDB 调函数都依赖它；和 mi.mjs 的表达式扫描双保险）。
    // libthread-db 在启动序列里单独放开：见 libthreadDbStartupCommands（只开 auto-load libthread-db 和可信目录的 safe-path）。
    "-iex",
    "set auto-load off",
    "-iex",
    "set may-call-functions off",
  ];
}

/** 目标传给 libzcrun.so 的 argv（-- <argv0> <target.so> <args…>）。 */
export function runnerArguments({ argv0, targetReal, args }) {
  return ["--", argv0, targetReal, ...args];
}
