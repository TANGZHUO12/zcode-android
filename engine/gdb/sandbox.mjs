// GDB 专用的文件沙箱规则（libzcgdbfs.so 读它；不是通用 libzcguard 的 guard-rules.json）。
//
// 规则格式和 tools/native/gdb-sandbox.c / gdb-sandbox-policy.h 钉死，是逐行「键=绝对路径」的纯文本
// （不引入 JSON 解析器）：
//
//   version=1
//   app-dir=/data/user/0/com.tangzhuo.zcode.android      （realpath）
//   allow-read=/.../files/home/.zcode/workspace/ws-1      （当前目标所在的工作区）
//   allow-read=/.../files/gdb/<版本>/share/gdb            （GDB 数据目录）
//   allow-read=/data/app/.../lib/arm64                    （安装库目录）
//   allow-read=/system
//   allow-exec=/data/app/.../lib/arm64/libzcrun.so        （只允许 exec 目标启动器）
//
// 规则文件由引擎在每次调试会话开始时写进 files/run/gdb-sandbox.rules（受保护、模型改不了），
// 路径通过环境变量 ZCODE_GDB_SANDBOX_RULES 交给 GDB 子进程（libzcgdbfs.so 读它）。
//
// 校验规则（和 gdb-sandbox-policy.h 的解析器一致，失败就关闭，不启动 GDB）：
//   - version=1 必须是第一项；app-dir 必须在 allow-* 之前；
//   - 每个路径必须是 realpath 成功的绝对路径，不能是 /、不能在 /proc /dev /storage /sdcard /mnt 下面；
//   - allow-read 不能覆盖 app-dir 或任何秘密目录（也不能是它们的祖先），最多 32 条；
//   - allow-exec 最多 8 条，不能是秘密目录或 /；
//   - 规则必须覆盖 GDB 运行必需的目录和 libzcrun.so；缺任何一项都不启动 GDB。
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { randomBytes } from "node:crypto";
import { GDB_SANDBOX_RULES_ENV } from "./protocol.mjs";

export const GDB_SANDBOX_VERSION = 1;
export const GDB_SANDBOX_MAX_READ = 32;
export const GDB_SANDBOX_MAX_EXEC = 8;
export const GDB_SANDBOX_MAX_TEXT = 64 * 1024;
export const GDB_SANDBOX_DEFAULT_FILE = "gdb-sandbox.rules";

/** 和 gdb-sandbox-policy.h 里 zc_gdb_is_secret / zc_gdb_policy_parse 同一组名单。 */
const SECRET_SUFFIXES = Object.freeze([
  "shared_prefs",
  "databases",
  "files/adbw",
  "files/signing",
  "files/certs",
  "files/cli-home",
  "files/run/private",
  "files/vault",
  "files/home/.zcode/projects",
]);
const SECRET_DOWNLOADS = Object.freeze([
  "/storage/emulated/0/Download",
  "/storage/self/primary/Download",
  "/sdcard/Download",
  "/mnt/user/0/emulated/0/Download",
  "/mnt/pass_through/0/emulated/0/Download",
  "/data/media/0/Download",
]);
const FORBIDDEN_READ_ROOTS = Object.freeze(["/proc", "/dev", "/storage", "/sdcard", "/mnt"]);
/** 只读的系统目录：存在（realpath 成功）且不违反策略的才写进规则。 */
const SYSTEM_READ_ROOTS = Object.freeze(["/system", "/apex", "/vendor", "/product", "/system_ext", "/linkerconfig", "/odm", "/data/app"]);

export class GdbSandboxRulesError extends Error {
  constructor(message) {
    super(message);
    this.name = "GdbSandboxRulesError";
  }
}

const CONTROL = /[\u0000-\u001f\u007f]/;
const stripSlash = (value) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
const isWithin = (root, candidate) => candidate === root || candidate.startsWith(root === "/" ? "/" : `${root}/`);
const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function canonical(value, what) {
  if (typeof value !== "string" || value.length === 0) throw new GdbSandboxRulesError(`${what}要是一个非空路径`);
  if (!isAbsolute(value)) throw new GdbSandboxRulesError(`${what}要是绝对路径`);
  if (CONTROL.test(value)) throw new GdbSandboxRulesError(`${what}里不能有控制字符`);
  if (value.split("/").includes("..")) throw new GdbSandboxRulesError(`${what}里不能有 ..`);
  let real;
  try {
    real = stripSlash(realpathSync(value));
  } catch {
    throw new GdbSandboxRulesError(`${what}不存在或解析不出真实路径：${value}`);
  }
  if (real === "/") throw new GdbSandboxRulesError(`${what}不能是根目录`);
  return real;
}

function isSecret(appDir, real) {
  for (const suffix of SECRET_SUFFIXES) {
    if (isWithin(`${appDir}/${suffix}`, real)) return true;
  }
  for (const download of SECRET_DOWNLOADS) {
    if (isWithin(download, real)) return true;
  }
  return false;
}

function validateAppDir(value) {
  const app = canonical(value, "app-dir");
  for (const root of FORBIDDEN_READ_ROOTS) {
    if (isWithin(root, app)) throw new GdbSandboxRulesError("app-dir 落在禁止的根下面");
  }
  return app;
}

function validateReadPath(value, appDir, what) {
  const real = canonical(value, what);
  for (const root of FORBIDDEN_READ_ROOTS) {
    if (isWithin(root, real)) throw new GdbSandboxRulesError(`${what}不能在 /proc /dev /storage /sdcard /mnt 下面：${real}`);
  }
  if (isWithin(real, appDir)) throw new GdbSandboxRulesError(`${what}覆盖了 app-dir：${real}`);
  if (isSecret(appDir, real)) throw new GdbSandboxRulesError(`${what}落在秘密目录里：${real}`);
  for (const suffix of SECRET_SUFFIXES) {
    const protectedPath = `${appDir}/${suffix}`;
    if (isWithin(real, protectedPath)) throw new GdbSandboxRulesError(`${what}是秘密目录的祖先：${real}`);
  }
  return real;
}

function validateExecPath(value, appDir, what) {
  const real = canonical(value, what);
  if (isSecret(appDir, real)) throw new GdbSandboxRulesError(`${what}落在秘密目录里：${real}`);
  return real;
}

/** 由可信参数生成一套 GDB 专用沙箱规则（当前目标工作区 + GDB 数据 + 安装库 + 系统只读目录 + libzcrun.so）。 */
export function buildGdbSandboxRules({ appDir, nativeDir, dataDirectory, workspaceDir, workspace, runner, gdbHome } = {}) {
  const app = validateAppDir(appDir);
  const requiredPaths = {
    workspace: canonical(workspaceDir || workspace, "工作区目录"),
    native: canonical(nativeDir, "安装库目录"),
    data: canonical(dataDirectory, "GDB 数据目录"),
  };
  const exec = validateExecPath(runner, app, "allow-exec");
  const reads = [];
  const add = (path, what) => {
    const real = validateReadPath(path, app, what);
    if (!reads.some((item) => item.real === real)) reads.push({ real, what });
  };
  add(requiredPaths.workspace, "allow-read（工作区）");
  add(requiredPaths.native, "allow-read（安装库）");
  add(requiredPaths.data, "allow-read（GDB 数据）");
  if (gdbHome) {
    const home = canonical(gdbHome, "GDB 解压目录");
    if (!isWithin(join(app, "files", "gdb"), home)) throw new GdbSandboxRulesError("GDB 解压目录必须在 files/gdb 下面");
    add(home, "allow-read（GDB 解压目录）");
  }
  for (const root of SYSTEM_READ_ROOTS) {
    if (!existsSync(root)) continue;
    try {
      const real = stripSlash(realpathSync(root));
      if (real === "/" || isWithin(real, app) || isSecret(app, real)) continue;
      // 系统目录只读：不把 app-dir / 秘密目录的祖先写进去。
      let allowed = true;
      for (const forbidden of FORBIDDEN_READ_ROOTS) {
        if (isWithin(forbidden, real)) allowed = false;
      }
      if (!allowed) continue;
      add(real, "allow-read（系统）");
    } catch {
      // 不存在或解析不了的系统目录跳过（Android 上常见的几个已列在 SYSTEM_READ_ROOTS 里）
    }
  }
  if (reads.length > GDB_SANDBOX_MAX_READ) throw new GdbSandboxRulesError("allow-read 条目太多");
  const allowRead = reads.map((item) => item.real);
  const allowExec = [exec];
  if (allowExec.length > GDB_SANDBOX_MAX_EXEC) throw new GdbSandboxRulesError("allow-exec 条目太多");
  // 生成结果再按同一套规则验一遍（覆盖检查也一起做）。
  return validateGdbSandboxRules(
    { version: GDB_SANDBOX_VERSION, appDir: app, allowRead, allowExec },
    { appDir: app, nativeDir: requiredPaths.native, dataDirectory: requiredPaths.data, workspaceDir: requiredPaths.workspace, runner: exec },
  );
}

/** 规则对象 → 给 libzcgdbfs.so 的逐行文本。 */
export function formatGdbSandboxRules(rules) {
  const value = validateGdbSandboxRules(rules);
  const lines = [`version=${GDB_SANDBOX_VERSION}`, `app-dir=${value.appDir}`];
  for (const path of value.allowRead) lines.push(`allow-read=${path}`);
  for (const path of value.allowExec) lines.push(`allow-exec=${path}`);
  return `${lines.join("\n")}\n`;
}

/**
 * 校验规则对象（并检查覆盖必需目录）。失败抛 GdbSandboxRulesError。
 * required = { appDir?, nativeDir?, dataDirectory?, workspaceDir?, runner? }
 */
export function validateGdbSandboxRules(rules, required = {}) {
  if (!plainObject(rules)) throw new GdbSandboxRulesError("沙箱规则不是一个对象");
  const keys = Object.keys(rules).sort();
  if (keys.join(",") !== "allowExec,allowRead,appDir,version") {
    throw new GdbSandboxRulesError("沙箱规则的字段不对（只认 version / appDir / allowRead / allowExec）");
  }
  if (rules.version !== GDB_SANDBOX_VERSION) throw new GdbSandboxRulesError("沙箱规则的版本不认识");
  const app = validateAppDir(rules.appDir);
  if (required.appDir) {
    const expected = validateAppDir(required.appDir);
    if (expected !== app) throw new GdbSandboxRulesError("沙箱规则的 app-dir 和当前 App 目录不一致");
  }
  if (!Array.isArray(rules.allowRead) || rules.allowRead.length === 0) throw new GdbSandboxRulesError("沙箱规则缺少 allow-read");
  if (!Array.isArray(rules.allowExec)) throw new GdbSandboxRulesError("沙箱规则的 allow-exec 要是一个数组");
  if (rules.allowRead.length > GDB_SANDBOX_MAX_READ) throw new GdbSandboxRulesError("allow-read 条目太多");
  if (rules.allowExec.length > GDB_SANDBOX_MAX_EXEC) throw new GdbSandboxRulesError("allow-exec 条目太多");
  const allowRead = [];
  for (let i = 0; i < rules.allowRead.length; i += 1) {
    const real = validateReadPath(rules.allowRead[i], app, `allow-read[${i}]`);
    if (!allowRead.includes(real)) allowRead.push(real);
  }
  if (allowRead.length === 0) throw new GdbSandboxRulesError("沙箱规则缺少 allow-read");
  const allowExec = [];
  for (let i = 0; i < rules.allowExec.length; i += 1) {
    const real = validateExecPath(rules.allowExec[i], app, `allow-exec[${i}]`);
    if (!allowExec.includes(real)) allowExec.push(real);
  }
  const covers = (path) => allowRead.some((root) => isWithin(root, path));
  if (required.nativeDir && !covers(canonical(required.nativeDir, "安装库目录"))) {
    throw new GdbSandboxRulesError("allow-read 没有覆盖安装库目录");
  }
  if (required.dataDirectory && !covers(canonical(required.dataDirectory, "GDB 数据目录"))) {
    throw new GdbSandboxRulesError("allow-read 没有覆盖 GDB 数据目录");
  }
  const workspaceDir = required.workspaceDir || required.workspace;
  if (workspaceDir && !covers(canonical(workspaceDir, "工作区目录"))) {
    throw new GdbSandboxRulesError("allow-read 没有覆盖当前工作区");
  }
  if (required.runner && !allowExec.includes(canonical(required.runner, "allow-exec"))) {
    throw new GdbSandboxRulesError("allow-exec 没有包含 libzcrun.so");
  }
  return { version: GDB_SANDBOX_VERSION, appDir: app, allowRead, allowExec };
}

/**
 * 按 gdb-sandbox-policy.h 的解析器规则解析逐行文本（测试和读可信文件共用，两边语义保持一致）。
 */
export function parseGdbSandboxRulesText(text, required = {}) {
  if (typeof text !== "string" || text.length === 0 || Buffer.byteLength(text, "utf8") > GDB_SANDBOX_MAX_TEXT) {
    throw new GdbSandboxRulesError("沙箱规则文件为空或过大");
  }
  let versionSeen = false;
  let appDir = null;
  const allowRead = [];
  const allowExec = [];
  for (const rawLine of text.split("\n")) {
    let line = rawLine.replace(/\r+$/, "").replace(/^[ \t]+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) throw new GdbSandboxRulesError("沙箱规则行缺少等号");
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    if (key === "version") {
      if (versionSeen || value !== String(GDB_SANDBOX_VERSION)) throw new GdbSandboxRulesError("沙箱规则版本不认识");
      versionSeen = true;
      continue;
    }
    if (!versionSeen) throw new GdbSandboxRulesError("沙箱规则第一项必须是 version=1");
    if (key === "app-dir") {
      if (appDir !== null) throw new GdbSandboxRulesError("沙箱规则里 app-dir 重复");
      appDir = validateAppDir(value);
      continue;
    }
    if (key === "allow-read") {
      if (!appDir) throw new GdbSandboxRulesError("app-dir 必须在 allow-* 之前");
      const real = validateReadPath(value, appDir, "allow-read");
      if (!allowRead.includes(real)) {
        if (allowRead.length >= GDB_SANDBOX_MAX_READ) throw new GdbSandboxRulesError("allow-read 条目太多");
        allowRead.push(real);
      }
      continue;
    }
    if (key === "allow-exec") {
      if (!appDir) throw new GdbSandboxRulesError("app-dir 必须在 allow-* 之前");
      const real = validateExecPath(value, appDir, "allow-exec");
      if (!allowExec.includes(real)) {
        if (allowExec.length >= GDB_SANDBOX_MAX_EXEC) throw new GdbSandboxRulesError("allow-exec 条目太多");
        allowExec.push(real);
      }
      continue;
    }
    throw new GdbSandboxRulesError("沙箱规则里有不认识的键");
  }
  if (!versionSeen || !appDir || allowRead.length === 0) {
    throw new GdbSandboxRulesError("沙箱规则缺少 version / app-dir / allow-read");
  }
  return validateGdbSandboxRules({ version: GDB_SANDBOX_VERSION, appDir, allowRead, allowExec }, required);
}

function trustedRulesPath(path, appDir) {
  if (typeof path !== "string" || path.length === 0 || !isAbsolute(path) || CONTROL.test(path) || path.split("/").includes("..")) {
    throw new GdbSandboxRulesError("沙箱规则文件路径不合法");
  }
  const clean = stripSlash(normalize(path));
  let info;
  try {
    info = lstatSync(clean);
  } catch (error) {
    if (error && error.code === "ENOENT") throw new GdbSandboxRulesError(`沙箱规则文件不存在：${clean}`);
    throw new GdbSandboxRulesError("沙箱规则文件读不到");
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new GdbSandboxRulesError("沙箱规则文件必须是普通文件");
  const real = stripSlash(realpathSync(clean));
  if (appDir) {
    const canonicalApp = validateAppDir(appDir);
    if (!isWithin(join(canonicalApp, "files", "run"), real)) {
      throw new GdbSandboxRulesError("沙箱规则文件必须在 files/run 下面");
    }
  }
  return real;
}

/** 读一个可信的沙箱规则文件并校验（逐行格式）。 */
export function loadGdbSandboxRulesFile(path, { appDir, required } = {}) {
  const real = trustedRulesPath(path, appDir);
  const size = statSync(real).size;
  if (size > GDB_SANDBOX_MAX_TEXT) throw new GdbSandboxRulesError("沙箱规则文件太大了");
  const text = readFileSync(real, "utf8");
  const rules = parseGdbSandboxRulesText(text, required);
  return { rules, text, path: real, source: "file" };
}

/** 把规则路径解析到 <appDir 真实路径>/files/run 下面；认 /data/user/0 与 /data/data 这类互为链接的写法。 */
function resolveRulesWritePath(path, canonicalApp, rawApp) {
  if (typeof path !== "string" || path.length === 0 || !isAbsolute(path) || CONTROL.test(path) || path.split("/").includes("..")) {
    throw new GdbSandboxRulesError("沙箱规则文件路径不合法");
  }
  const clean = stripSlash(normalize(path));
  const runDir = join(canonicalApp, "files", "run");
  const candidates = [runDir];
  if (typeof rawApp === "string" && isAbsolute(rawApp)) candidates.push(stripSlash(join(normalize(rawApp), "files", "run")));
  let suffix = null;
  for (const candidate of candidates) {
    if (clean.startsWith(`${candidate}/`)) {
      suffix = clean.slice(candidate.length + 1);
      break;
    }
  }
  if (suffix === null) {
    // 调用方给的是别名路径：从已存在的父目录解析真实路径，再确认仍在 canonical files/run 下面。
    let current = dirname(clean);
    const tail = [basename(clean)];
    for (;;) {
      try {
        const real = stripSlash(realpathSync(current));
        const resolved = join(real, ...tail.reverse());
        if (resolved.startsWith(`${runDir}/`)) suffix = resolved.slice(runDir.length + 1);
        break;
      } catch {
        const parent = dirname(current);
        if (parent === current) break;
        tail.push(basename(current));
        current = parent;
      }
    }
  }
  if (suffix === null) throw new GdbSandboxRulesError("沙箱规则只能写在 files/run 下面");
  const parts = suffix.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new GdbSandboxRulesError("沙箱规则文件路径不合法");
  }
  // files/run 下面已有的目录和最终文件都不能是符号链接（避免从受保护目录逃出去写别处）。
  let probe = canonicalApp;
  for (const part of ["files", "run", ...parts]) {
    probe = join(probe, part);
    let info;
    try {
      info = lstatSync(probe);
    } catch (error) {
      if (error && error.code === "ENOENT") break;
      throw new GdbSandboxRulesError("沙箱规则文件路径读不到");
    }
    if (info.isSymbolicLink()) throw new GdbSandboxRulesError("沙箱规则文件路径不能经过符号链接");
    const isLast = probe === join(runDir, ...parts);
    if (isLast ? !info.isFile() : !info.isDirectory()) throw new GdbSandboxRulesError("沙箱规则文件路径类型不对");
  }
  return { runDir, parts, target: join(runDir, ...parts) };
}

/** 把规则写进 files/run 下的可信位置（先写临时文件再改名，0600）。 */
export function writeGdbSandboxRulesFile(path, rulesOrText, { appDir } = {}) {
  if (!appDir) throw new GdbSandboxRulesError("写沙箱规则需要 App 目录");
  const canonicalApp = validateAppDir(appDir);
  const rawApp = typeof appDir === "string" ? appDir : "";
  const { target } = resolveRulesWritePath(path, canonicalApp, rawApp);
  const text = typeof rulesOrText === "string" ? rulesOrText : formatGdbSandboxRules(rulesOrText);
  if (Buffer.byteLength(text, "utf8") > GDB_SANDBOX_MAX_TEXT) throw new GdbSandboxRulesError("沙箱规则文本太大");
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    renameSync(tmp, target);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // 临时文件可能还没建
    }
    throw error;
  }
  return target;
}

/**
 * 取本次会话 GDB 要读的专用沙箱规则。顺序：
 *   1. 参数 sandboxRules（可信对象）→ 校验后写 files/run/gdb-sandbox.rules；
 *   2. sandboxRulesPath / 环境变量 ZCODE_GDB_SANDBOX_RULES 指向的可信文件（必须在 files/run 下）；
 *   3. 用可信参数（appDir / nativeDir / dataDirectory / 当前工作区 / libzcrun.so）生成，每次会话重写
 *      files/run/gdb-sandbox.rules；
 *   4. 默认文件已存在（主程序预先放好的）且参数不全 → 读它并校验；
 *   5. 都不行就抛错（失败关闭，不启动 GDB）。
 * @returns {{ rules: object, text: string, path: string, source: "param"|"file"|"generated" }}
 */
export function planGdbSandboxRules({
  options = {},
  env = process.env,
  appDir,
  nativeDir,
  dataDirectory,
  workspaceDir,
  workspace,
  runner,
  gdbHome,
} = {}) {
  const required = { appDir, nativeDir, dataDirectory, workspaceDir: workspaceDir || workspace, runner };
  const canonicalApp = appDir ? validateAppDir(appDir) : "";
  const defaultPath = canonicalApp ? join(canonicalApp, "files", "run", GDB_SANDBOX_DEFAULT_FILE) : "";
  const explicitObject = options && options.sandboxRules;
  if (explicitObject !== undefined && explicitObject !== null) {
    const rules = validateGdbSandboxRules(explicitObject, required);
    if (!canonicalApp) throw new GdbSandboxRulesError("沙箱规则需要 App 目录才能落盘给 GDB 读");
    const text = formatGdbSandboxRules(rules);
    return { rules, text, path: defaultPath, source: "param", needsWrite: true, appDir: canonicalApp };
  }
  const explicitPath = options && typeof options.sandboxRulesPath === "string" && options.sandboxRulesPath.trim() !== ""
    ? options.sandboxRulesPath.trim()
    : (typeof env[GDB_SANDBOX_RULES_ENV] === "string" ? env[GDB_SANDBOX_RULES_ENV].trim() : "");
  if (explicitPath) {
    const loaded = loadGdbSandboxRulesFile(explicitPath, { appDir: canonicalApp || undefined, required });
    return { ...loaded, source: "file", needsWrite: false, appDir: canonicalApp };
  }
  if (canonicalApp && nativeDir && dataDirectory && (workspaceDir || workspace) && runner) {
    const built = buildGdbSandboxRules({ appDir: canonicalApp, nativeDir, dataDirectory, workspaceDir: workspaceDir || workspace, runner, gdbHome });
    const text = formatGdbSandboxRules(built);
    return { rules: built, text, path: defaultPath, source: "generated", needsWrite: true, appDir: canonicalApp };
  }
  if (defaultPath && existsSync(defaultPath)) {
    const loaded = loadGdbSandboxRulesFile(defaultPath, { appDir: canonicalApp, required });
    return { ...loaded, source: "file", needsWrite: false, appDir: canonicalApp };
  }
  throw new GdbSandboxRulesError("缺少 GDB 专用沙箱规则（需要可信规则文件，或者完整的 appDir / nativeDir / GDB 数据目录 / 当前工作区 / libzcrun.so）");
}

/** 同步版本（测试 / 辅助脚本用）：需要写文件时直接写。 */
export function resolveGdbSandboxRules(args = {}) {
  const plan = planGdbSandboxRules(args);
  if (plan.needsWrite) writeGdbSandboxRulesFile(plan.path, plan.text, { appDir: plan.appDir });
  return { rules: plan.rules, text: plan.text, path: plan.path, source: plan.source };
}

/** 测试 / 排查用：按规则文件格式解析并检查文本（不落盘）。 */
export function validateGdbSandboxRulesText(text, required = {}) {
  return parseGdbSandboxRulesText(text, required);
}
