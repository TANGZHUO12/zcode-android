// 受控常驻 serve 的管理器（1.7.4，最小版）。跑在**引擎进程**里（main.mjs 在 registerCliServer 之前启动）：
// 只有引擎进程不受 Node 文件护栏约束，能写受保护目录 files/run（模型 / MCP / 外置工具只读或读不到）。
//
// 模型那一侧还是 stdio 的 MCP（engine/cli/agent-server.mjs），三个工具转发到这里：
//   cli_serve     启动一个常驻服务（只允许 php / python；需用户确认）
//   cli_stop      按 id 停一个服务（整组 SIGTERM → SIGKILL；需用户确认）
//   cli_services  列出全部工作区的服务（只读，可进免确认名单）
//
// 通道：引擎进程里起一个只听 127.0.0.1 的小 HTTP 服务（端口随机），令牌随机生成、只放在 MCP 服务器配置的 env 里
// （和浏览器 / Python / 媒体桥同一种强度：模型进程读得到令牌，挡的是别的 App 和误用；启动 / 停止的逐次确认由
// ZCode 的权限层按工具名做）。
//
// 登记文件：<appDir>/files/run/cli-serve.json，原子写（临时文件 + rename）、0600。每项只有：
//   { id, tool, pid, pgid, startTicks, bootId, port, workspace, log, startedAt, state }
// 不放令牌、不放参数。
//
// 启动：只 php / python；端口必填 1024–65535，先自己绑一次 127.0.0.1:<port> 确认空闲；参数里必须显式写 127.0.0.1
// 和端口（启动器的环境白名单会丢掉 PORT / ASPNETCORE_URLS；glibc 垫片不解析 localhost）；拒绝 localhost / 0.0.0.0，
// 拒绝 --reload / watch / --debug 这类会自己起子进程的开关（工具自己起的子进程会退化成安卓版护栏、丢掉窄权限）。
// 用统一入口 <nativeDir>/libzctool.so run --program <入口相对路径> <工具名> ...参数 起**进程组**（detached）；
// 日志写 <工作区>/.zcode/artifacts/cli-serve/<id>.log——逐级拒绝符号链接目录、确认父目录 realpath 在工作区里面、
// 打开日志用 O_NOFOLLOW + O_EXCL、0600（模型能写工作区，防它预先放软链把引擎的写引到别处）。
//
// 就绪：每 200 ms 回环 connect 一次 127.0.0.1:<port>，最多 startupTimeoutMs（默认 30 秒，上限 120 秒）；
// 期间进程退出或超时 → 整组杀、清登记、把日志尾部回给模型。常驻**不套** cli_run 的 600 秒超时。
//
// 看门狗：每秒把每个服务的进程组 VmRSS 加起来，超过该工具的 rssLimitKb / rssLimitPercent（和 cli_run 同一个 helper）就杀整组；启动器原有的 45% 内存预算照旧，
// 它是按同 uid 把所有进程的 PSS 加起来的，常驻进程自动计入后续工具的预算。
//
// 停止：cli_stop { id } 只按登记里的 id 找（不限制工作区，不按端口杀）：SIGTERM 整组 → 等 2.5 秒 → SIGKILL 整组 →
// 确认进程组真的没了；等不到就如实回「未确认消失」并保留条目。
//
// 重启 / 孤儿：引擎启动时读登记文件，逐项用 bootId + /proc/<pid>/stat 的启动时间 + pgrp == pid + /proc/<pid>/cmdline
// 核验；通过的领养（保留、看门狗照管、以后能停），不过的只删条目、绝不杀 pid（bootId 不同说明设备重启过）。
// 引擎被系统硬杀时 detached 进程组可能存活：这次不做 shutdown 清理（会和重启后领养打架），靠下次启动核验 + cli_stop。
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest, createServer as createHttpServer } from "node:http";
import { createConnection, createServer as createNetServer } from "node:net";
import { dirname, join } from "node:path";
import { guardRulesFile, groupRssKb, readTotalMemKb as readProcTotalMemKb, resolveRssLimitKb, toolEnvironment } from "./run.mjs";
import { catalogEntry, homeDir, isDisabled, normalizeRecord, readRegistry, toolDir } from "./state.mjs";
import { resolveWorkspace } from "./workspace.mjs";

export const SERVE_TOOLS = ["php", "python"];
export const REGISTRY_FILE_NAME = "cli-serve.json";
export const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
export const MIN_STARTUP_TIMEOUT_MS = 1_000;
export const MAX_STARTUP_TIMEOUT_MS = 120_000;
export const PROBE_INTERVAL_MS = 200;
export const STOP_TERM_GRACE_MS = 2_500;
export const STOP_KILL_WAIT_MS = 1_500;
export const STOP_POLL_MS = 50;
export const WATCHDOG_INTERVAL_MS = 1_000;
const LOG_TAIL_BYTES = 8 * 1024;
const MAX_ARGS = 64;
const MAX_ARG_LENGTH = 4096;
const MAX_BODY_BYTES = 1024 * 1024;
const HOST = "127.0.0.1";

// PHP 内置服务器用的 SAPI 叫 cli-server，zz-zcode.ini 只写死了 opcache.enable_cli=0，管不到它；opcache 启动时要
// 建 POSIX 命名信号量锁（落在 /dev/shm），这台设备上应用进不去 /dev/shm（Permission denied）→ php 直接退出 255。
// -d 在扩展启动前生效，关掉 opcache 就不会去建锁。python 不用加。
export const PHP_OPCACHE_ARGS = ["-d", "opcache.enable=0", "-d", "opcache.enable_cli=0"];

/** 交给统一入口的实际启动参数：php 在最前面固定加两个 -d（关 opcache），python 原样。 */
export function serveLaunchArgs(tool, args) {
  return tool === "php" ? [...PHP_OPCACHE_ARGS, ...args] : [...args];
}

/** 登记文件的位置。 */
export function serveRegistryFile(appDir) {
  return join(appDir, "files", "run", REGISTRY_FILE_NAME);
}

/* ── 校验（纯逻辑） ───────────────────────────────────────────────────────── */

/** 只允许 php / python（这次不做 dotnet / node）。 */
export function validateServeTool(tool) {
  const value = typeof tool === "string" ? tool.trim() : "";
  if (!value) throw new Error("要启动哪个工具？常驻只支持 php 和 python。");
  if (!SERVE_TOOLS.includes(value)) {
    throw new Error(`常驻只支持 php 和 python（这一版不支持 dotnet / node）：收到「${value}」。`);
  }
  return value;
}

/** 端口必填、整数、1024–65535。 */
export function validatePort(port) {
  if (typeof port !== "number" || !Number.isInteger(port)) {
    throw new Error("port 必填，要是 1024–65535 之间的整数。");
  }
  if (port < 1024 || port > 65535) {
    throw new Error(`port 必须在 1024–65535 之间（收到 ${port}）。`);
  }
  return port;
}

/** 就绪探测的最长等待：默认 30 秒，上限 120 秒，下限 1 秒。 */
export function normalizeStartupTimeoutMs(value) {
  if (value === undefined || value === null) return DEFAULT_STARTUP_TIMEOUT_MS;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`startupTimeoutMs 要是正数（默认 ${DEFAULT_STARTUP_TIMEOUT_MS}，最多 ${MAX_STARTUP_TIMEOUT_MS}）。`);
  }
  return Math.min(Math.max(Math.floor(value), MIN_STARTUP_TIMEOUT_MS), MAX_STARTUP_TIMEOUT_MS);
}

/** args：数组、每项字符串、不过长、不能有 NUL。 */
export function normalizeServeArgs(args) {
  if (args === undefined) return [];
  if (!Array.isArray(args)) throw new Error("args 要是一个数组，元素是字符串（和命令行参数一样）");
  if (args.length > MAX_ARGS) throw new Error(`参数太多了（最多 ${MAX_ARGS} 个）`);
  return args.map((item) => {
    if (typeof item !== "string") throw new Error("args 里的每一项都必须是字符串");
    if (item.length > MAX_ARG_LENGTH) throw new Error("有一个参数太长");
    if (item.includes("\u0000")) throw new Error("参数里不能有 NUL 字符");
    return item;
  });
}

/** 参数里（或 /proc/<pid>/cmdline 的 token 里）有没有显式的 127.0.0.1。 */
export function argHasLoopbackHost(arg) {
  const text = String(arg);
  if (text === "127.0.0.1") return true;
  if (text.startsWith("127.0.0.1:")) return true;
  return /(?:^|=)127\.0\.0\.1(?::\d+)?$/.test(text);
}

/** 参数里（或 cmdline 的 token 里）有没有显式给出端口 [port]（单独一个数、127.0.0.1:<port>、--port=[port] / -p[port]）。 */
export function argHasPort(arg, port) {
  const text = String(arg);
  const wanted = String(port);
  if (text === wanted) return true;
  if (new RegExp(`^(?:--?port|-p)=?${wanted}$`, "i").test(text)) return true;
  return new RegExp(`(?:^|=|:)127\\.0\\.0\\.1:${wanted}$`).test(text);
}

/** 这个参数是不是会让工具自己再起子进程的开关（返回名字；不是返回 null）。 */
export function forbiddenServeSwitch(arg) {
  const text = String(arg).toLowerCase();
  const base = text.split("=")[0];
  if (text === "watch") return "watch";
  if (base === "--reload" || base.startsWith("--reload-")) return "--reload";
  if (base === "--watch" || base.startsWith("--watch-")) return "--watch";
  if (base === "--debug" || base.startsWith("--debug-") || base === "-debug") return "--debug";
  if (base === "--live-reload" || base === "--hot") return base;
  return null;
}

/**
 * 校验启动参数。返回 null（可以启动）或者一段拒绝的原因。
 * 规矩：不能出现 localhost / 0.0.0.0；不能有会自己起子进程的开关；必须显式写出 127.0.0.1 和端口。
 */
export function validateServeArgs(args, port) {
  const list = Array.isArray(args) ? args.map(String) : [];
  for (const arg of list) {
    const lower = arg.toLowerCase();
    if (lower.includes("localhost") || arg.includes("0.0.0.0")) {
      return "不允许使用 localhost 或 0.0.0.0：常驻服务必须显式绑定 127.0.0.1（glibc 垫片不解析 localhost，没有 /etc/hosts；0.0.0.0 会把服务暴露到网络上）。";
    }
  }
  for (const arg of list) {
    const bad = forbiddenServeSwitch(arg);
    if (bad) {
      return `不支持 ${bad} 这类会自己再起子进程的模式：工具自己起的子进程会退化成安卓版护栏、丢掉窄权限，所以常驻服务不能自动重启 / 监听重载。请去掉 ${arg}。`;
    }
  }
  const hasHost = list.some(argHasLoopbackHost);
  const hasPort = list.some((arg) => argHasPort(arg, port));
  if (!hasHost || !hasPort) {
    return `参数里必须显式写出 127.0.0.1 和端口 ${port}（例如 php -S 127.0.0.1:${port} -t . 或 python -m http.server ${port} --bind 127.0.0.1）。启动器的环境白名单会丢掉 PORT / ASPNETCORE_URLS 这类变量，端口只能走命令行参数。`;
  }
  return null;
}

/* ── 登记文件（原子写、0600） ─────────────────────────────────────────────── */

/** 读登记文件。不存在、读不懂、不是数组都当空表（不抛错；日志由调用方决定）。 */
export function readServeRegistry(file, log = () => {}) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error && error.code !== "ENOENT") log(`cannot read ${file}: ${error.message}`);
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    log(`registry ${file} is not valid JSON; treating it as empty`);
    return [];
  }
  if (!Array.isArray(parsed)) {
    log(`registry ${file} is not an array; treating it as empty`);
    return [];
  }
  return parsed;
}

/** 原子写登记文件：先序列化，再写同目录临时文件（O_NOFOLLOW|O_EXCL、0600、fsync），最后 rename；失败清掉临时文件。 */
export function writeServeRegistry(file, entries) {
  const json = JSON.stringify(entries, null, 2);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  let fd = null;
  try {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0);
    fd = openSync(tmp, flags, 0o600);
    fchmodSync(fd, 0o600);
    writeFileSync(fd, json, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, file);
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
}

/* ── /proc 核验（领养 / 清理孤儿） ────────────────────────────────────────── */

/** 解析 /proc/<pid>/stat（comm 里可能有空格和括号，从最后一个右括号往后数）。 */
export function parseProcStat(text) {
  if (typeof text !== "string") return null;
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open <= 0 || close <= open) return null;
  const pid = Number(text.slice(0, open).trim());
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const fields = text.slice(close + 1).trim().split(/\s+/);
  // state(0) ppid(1) pgrp(2) session(3) … starttime 是第 22 个字段 = 这里下标 19。
  if (fields.length < 20) return null;
  const starttime = Number(fields[19]);
  if (!Number.isFinite(starttime)) return null;
  return {
    pid,
    comm: text.slice(open + 1, close),
    state: fields[0],
    ppid: Number(fields[1]),
    pgrp: Number(fields[2]),
    starttime,
  };
}

/** /proc/<pid>/cmdline 是 NUL 分隔的。 */
export function parseProcCmdline(text) {
  if (typeof text !== "string" || !text) return [];
  return text.split("\u0000").filter((item) => item.length > 0);
}

/**
 * 核验一条登记项是不是还对应着同一个服务进程（纯逻辑，/proc 的读取由调用方注入）：
 * bootId 相同、/proc/<pid>/stat 存在且不是僵尸、pgrp == pid、启动时间相同、命令行是启动器跑的
 * 这个工具且在监听这个 127.0.0.1:<port>。返回 `{ ok: true }` 或 `{ ok: false, reason }`。
 */
export function verifyServiceEntry(entry, { currentBootId, readStat, readCmdline } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return fail("条目不是对象");
  if (typeof entry.id !== "string" || !entry.id) return fail("条目缺 id");
  if (typeof entry.tool !== "string" || !SERVE_TOOLS.includes(entry.tool)) return fail("条目的工具名不认识");
  if (!Number.isInteger(entry.pid) || entry.pid <= 1) return fail("条目的 pid 不对");
  if (!Number.isInteger(entry.pgid) || entry.pgid !== entry.pid) return fail("条目的 pgid 不等于 pid");
  if (validatePortSafe(entry.port) !== true) return fail("条目的端口不对");
  if (entry.startTicks === undefined || entry.startTicks === null || entry.startTicks === "") return fail("条目缺启动时间");
  if (typeof entry.bootId !== "string" || !entry.bootId) return fail("条目缺 bootId");
  if (typeof currentBootId !== "string" || !currentBootId) return fail("读不到当前 bootId，无法核验");
  if (entry.bootId !== currentBootId) return fail("设备重启过（bootId 不同）");

  let statText;
  try {
    statText = readStat(entry.pid);
  } catch {
    return fail(`进程 ${entry.pid} 已经不在了（读不到 /proc/${entry.pid}/stat）`);
  }
  const stat = parseProcStat(statText);
  if (!stat) return fail("读不懂 /proc/<pid>/stat");
  if (stat.pid !== entry.pid) return fail("pid 对不上");
  if (stat.state === "Z" || stat.state === "X") return fail("进程是僵尸（已经退出）");
  if (stat.pgrp !== entry.pid) return fail("进程组不对（pgrp 不等于 pid）");
  if (String(stat.starttime) !== String(entry.startTicks)) return fail("pid 被复用了（启动时间不同）");

  let cmdText;
  try {
    cmdText = readCmdline(entry.pid);
  } catch {
    return fail("读不到进程命令行");
  }
  const tokens = parseProcCmdline(cmdText);
  if (!tokens.length) return fail("进程命令行是空的");
  if (!tokens.includes("--library-path")) return fail("命令行里没有启动器的标志（不是受控启动的）");
  if (!tokens.some((token) => token.includes(`files/cli/${entry.tool}/`))) {
    return fail(`命令行不是 ${entry.tool} 的工具程序`);
  }
  if (!tokens.some(argHasLoopbackHost) || !tokens.some((token) => argHasPort(token, entry.port))) {
    return fail("命令行里的地址不是 127.0.0.1 和登记的端口");
  }
  return { ok: true };
}

function validatePortSafe(port) {
  try {
    validatePort(port);
    return true;
  } catch {
    return false;
  }
}

/**
 * 对一批登记项做领养 / 清理判定（纯逻辑，不杀任何进程）：
 * 核验通过的放进 adopted（state 归一成 running）；不通过的放进 dropped（只有 id / reason，调用方删条目）。
 */
export function reconcileServeEntries(entries, options = {}) {
  const adopted = [];
  const dropped = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const verdict = verifyServiceEntry(entry, options);
    if (verdict.ok) adopted.push({ ...entry, state: "running" });
    else dropped.push({ id: entry && typeof entry.id === "string" ? entry.id : null, reason: verdict.reason });
  }
  return { adopted, dropped };
}

/**
 * 引擎启动时用：读登记文件 → 领养 / 清理 → 把清理后的表写回去（只有原本有文件、或者有领养的才写）。
 * 绝不杀任何进程；核验不过的只删条目。
 */
export function reconcileServeRegistry(file, options = {}) {
  const existed = existsSync(file);
  const entries = readServeRegistry(file, options.log);
  const { adopted, dropped } = reconcileServeEntries(entries, options);
  const wrote = existed || adopted.length > 0;
  if (wrote) {
    try {
      writeServeRegistry(file, adopted);
    } catch (error) {
      if (options.log) options.log(`cannot write ${file}: ${error.message}`);
    }
  }
  return { adopted, dropped, wrote };
}

/* ── 日志文件（O_NOFOLLOW + 父目录 realpath 校验） ───────────────────────── */

function isInside(realCandidate, realRoot) {
  return realCandidate === realRoot || realCandidate.startsWith(`${realRoot}/`);
}

/**
 * 在工作区里建日志目录并打开 <workspace>/.zcode/artifacts/cli-serve/<id>.log：
 * 逐级 lstat 拒绝符号链接和不是目录的项（模型能写工作区，防它在任何一级放软链），
 * 再确认父目录的 realpath 在工作区真实路径里面，最后用 O_NOFOLLOW|O_EXCL 打开、0600、确认是普通文件。
 * 返回 { path, fd }（调用方 spawn 之后要 closeSync(fd)）。
 */
export function prepareServeLog(workspaceDir, id) {
  const safeId = String(id ?? "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(safeId)) throw new Error(`服务 id 不合法：${safeId}`);
  const realWorkspace = realpathSync(workspaceDir);
  let current = realWorkspace;
  for (const part of [".zcode", "artifacts", "cli-serve"]) {
    const next = join(current, part);
    let info = null;
    try {
      info = lstatSync(next);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    if (info) {
      if (info.isSymbolicLink()) throw new Error(`日志目录不安全：${next} 是符号链接（可能在把引擎的写引到工作区外）`);
      if (!info.isDirectory()) throw new Error(`日志目录不安全：${next} 不是目录`);
    } else {
      mkdirSync(next, { mode: 0o700 });
    }
    current = next;
  }
  const realParent = realpathSync(current);
  if (!isInside(realParent, realWorkspace)) {
    throw new Error(`日志目录不安全：真实路径 ${realParent} 不在工作区 ${realWorkspace} 里`);
  }
  const file = join(realParent, `${safeId}.log`);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_APPEND | (constants.O_NOFOLLOW || 0);
  const fd = openSync(file, flags, 0o600);
  try {
    fchmodSync(fd, 0o600);
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error("日志文件不是普通文件");
  } catch (error) {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(file); } catch { /* ignore */ }
    throw error;
  }
  return { path: file, fd };
}

/** 读日志尾部（O_NOFOLLOW；只读普通文件；最多 [limit] 字节）。读不到返回空串。 */
export function readServeLogTail(file, limit = LOG_TAIL_BYTES) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const info = fstatSync(fd);
    if (!info.isFile()) return "";
    const size = Number(info.size) || 0;
    const want = Math.min(size, limit);
    if (want <= 0) return "";
    const buffer = Buffer.alloc(want);
    const got = readSync(fd, buffer, 0, want, size - want);
    const text = buffer.subarray(0, got).toString("utf8");
    return size > want ? `…${text}` : text;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/* ── 端口 / 就绪探测 / 进程组 / 停止 ─────────────────────────────────────── */

/** 自己绑一次 127.0.0.1:<port> 确认空闲（马上关掉）。 */
export function checkLoopbackPortFree(port, { host = HOST } = {}) {
  return new Promise((resolve) => {
    const server = createNetServer();
    let settled = false;
    const finish = (free) => {
      if (settled) return;
      settled = true;
      resolve(free);
    };
    server.once("error", () => finish(false));
    server.listen({ host, port, exclusive: true }, () => {
      server.close((error) => finish(!error));
    });
  });
}

/** 回环 connect 一次，看有没有在监听。 */
export function probeLoopbackPort(port, { host = HOST, timeoutMs = 500 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const socket = createConnection({ host, port });
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(timeoutMs, () => finish(false));
  });
}

/** 进程组还在吗（在 → true；pid 无效或者整组没了 → false）。 */
export function defaultGroupAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleepDefault(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function signalGroup(kill, pgid, signal) {
  try {
    kill(-pgid, signal);
  } catch (error) {
    if (error && error.code === "ESRCH") return false;
    throw error;
  }
  return true;
}

/**
 * 停一个服务的进程组：SIGTERM 整组 → 等 [termGraceMs]（默认 2.5 秒）→ SIGKILL 整组 → 等 [killWaitMs] 确认没了。
 * 只对 -pgid 发信号（绝不按端口、绝不只杀 leader）。返回 { stopped, signal, alreadyGone? }。
 * 依赖可注入（测试用假时钟 / 假 kill）。
 */
export async function stopServiceGroup(entry, {
  kill = process.kill,
  groupAlive = defaultGroupAlive,
  sleep = sleepDefault,
  now = () => Date.now(),
  termGraceMs = STOP_TERM_GRACE_MS,
  killWaitMs = STOP_KILL_WAIT_MS,
  pollMs = STOP_POLL_MS,
} = {}) {
  const pgid = Number(entry && entry.pgid);
  if (!Number.isInteger(pgid) || pgid <= 1 || pgid !== Number(entry && entry.pid)) {
    throw new Error("服务条目的进程组不对，拒绝停止（不会按端口或单个 pid 杀进程）");
  }
  const waitGone = async (limitMs) => {
    const deadline = now() + limitMs;
    for (;;) {
      if (!groupAlive(pgid)) return true;
      if (now() >= deadline) return false;
      await sleep(pollMs);
    }
  };
  if (!groupAlive(pgid)) return { stopped: true, signal: null, alreadyGone: true };
  signalGroup(kill, pgid, "SIGTERM");
  if (await waitGone(termGraceMs)) return { stopped: true, signal: "SIGTERM" };
  signalGroup(kill, pgid, "SIGKILL");
  if (await waitGone(killWaitMs)) return { stopped: true, signal: "SIGKILL" };
  return { stopped: false, signal: "SIGKILL" };
}

/* ── 管理器（引擎进程里） ────────────────────────────────────────────────── */

/**
 * 管理器对象：持有内存里的登记表（引擎进程里唯一写登记文件的地方）、启动 / 停止 / 列表、看门狗。
 * 所有 /proc、spawn、kill、socket 操作都可以通过 options 注入（测试用；正常用默认）。
 */
export function createServeManager({
  appDir,
  engineDir,
  nativeDir,
  env = process.env,
  log = () => {},
  procRoot = "/proc",
  readBootId = () => readFileSync(join(procRoot, "sys", "kernel", "random", "boot_id"), "utf8").trim(),
  readStat = (pid) => readFileSync(join(procRoot, String(pid), "stat"), "utf8"),
  readCmdline = (pid) => readFileSync(join(procRoot, String(pid), "cmdline"), "utf8"),
  spawnProcess = spawn,
  portIsFree = checkLoopbackPortFree,
  probe = probeLoopbackPort,
  kill = process.kill,
  groupAlive = defaultGroupAlive,
  rssOfGroup = (pgid) => groupRssKb(pgid),
  readTotalMemKb = readProcTotalMemKb,
  now = () => Date.now(),
  sleep = sleepDefault,
  newId = () => `srv-${randomBytes(4).toString("hex")}`,
  prepareLog = prepareServeLog,
  readTail = readServeLogTail,
  stopOptions = {},
} = {}) {
  const registryFile = serveRegistryFile(appDir);
  let entries = [];
  const killing = new Set();
  const rssLimits = new Map();

  /** 每个工具的看门狗上限算一次（/proc/meminfo 读不到也不重复刷日志）。 */
  const rssLimitFor = (tool) => {
    if (!rssLimits.has(tool)) {
      let totalMemKb = null;
      try {
        totalMemKb = readTotalMemKb();
      } catch {
        totalMemKb = null;
      }
      rssLimits.set(tool, resolveRssLimitKb(catalogEntry(tool), totalMemKb, { log, name: tool }));
    }
    return rssLimits.get(tool);
  };

  const persist = () => writeServeRegistry(registryFile, entries);

  const removeEntry = (id) => {
    const before = entries.length;
    entries = entries.filter((item) => item.id !== id);
    if (entries.length === before) return false;
    try {
      persist();
    } catch (error) {
      log(`cli serve: cannot write registry: ${error.message}`);
    }
    return true;
  };

  async function waitGroupGone(pgid, limitMs) {
    const deadline = now() + limitMs;
    for (;;) {
      if (!groupAlive(pgid)) return true;
      if (now() >= deadline) return false;
      await sleep(STOP_POLL_MS);
    }
  }

  function resolveToolSetup(tool) {
    const record = readRegistry(appDir)[tool];
    const entry = catalogEntry(tool);
    if (!record) throw new Error(`没有装「${tool}」。请到「设置 → CLI」里点开它的介绍安装。`);
    if (isDisabled(appDir, tool) || normalizeRecord(entry, record).enabled === false) {
      throw new Error(`「${tool}」在「设置 → CLI」里被停用了，现在不能用。请到那里把开关打开。`);
    }
    if (!record.executable) {
      throw new Error(`「${tool}」的安装记录不完整（没有入口）。请到「设置 → CLI」里删掉再装一次。`);
    }
    const relative = String(record.executable);
    if (relative.startsWith("/") || relative.split("/").includes("..")) {
      throw new Error(`「${tool}」的入口写得不对（${relative}）。请到「设置 → CLI」里删掉再装一次。`);
    }
    const file = join(toolDir(appDir, tool), relative);
    if (!existsSync(file)) {
      throw new Error(`「${tool}」的程序文件不见了（${file}）。请到「设置 → CLI」里删掉再装一次。`);
    }
    const kind = entry?.kind ?? record.kind;
    if (kind !== "glibc") {
      throw new Error(`「${tool}」不是官方 Linux 版（glibc）的程序，跑不了。这一版只支持官方 Linux 版的工具。`);
    }
    const rules = guardRulesFile(appDir);
    if (!existsSync(rules)) {
      throw new Error(`护栏的规则文件还没写出来（${rules}）。没有它工具不带护栏，所以不运行。等引擎启动完再试。`);
    }
    try {
      mkdirSync(homeDir(appDir, tool), { recursive: true });
    } catch {
      // 交给启动器
    }
    return { executable: relative };
  }

  /** 引擎启动时读登记文件、核验、领养 / 清理（只用读，不杀任何进程）。 */
  function reconcile() {
    const existed = existsSync(registryFile);
    const old = readServeRegistry(registryFile, log);
    let bootId = null;
    if (old.length > 0) {
      try {
        bootId = readBootId();
      } catch (error) {
        log(`cli serve: cannot read boot_id: ${error.message}`);
      }
    }
    const { adopted, dropped } = reconcileServeEntries(old, {
      currentBootId: bootId,
      readStat,
      readCmdline,
    });
    entries = adopted;
    if (existed || adopted.length > 0) {
      try {
        persist();
      } catch (error) {
        log(`cli serve: cannot write registry: ${error.message}`);
      }
    }
    for (const item of adopted) {
      log(`cli serve: adopted ${item.id} (${item.tool}, pid ${item.pid}, 127.0.0.1:${item.port}, workspace ${item.workspace})`);
    }
    for (const item of dropped) {
      log(`cli serve: removed stale entry ${item.id ?? "(no id)"}: ${item.reason}（没有杀任何进程）`);
    }
    return { adopted, dropped };
  }

  function services() {
    return entries.map((entry) => ({
      id: entry.id,
      tool: entry.tool,
      pid: entry.pid,
      pgid: entry.pgid,
      port: entry.port,
      workspace: entry.workspace,
      log: entry.log,
      startedAt: entry.startedAt,
      state: entry.state,
    }));
  }

  async function serve(input = {}) {
    const tool = validateServeTool(input.tool ?? input.name);
    const port = validatePort(input.port);
    const args = normalizeServeArgs(input.args);
    const problem = validateServeArgs(args, port);
    if (problem) throw new Error(problem);
    const timeoutMs = normalizeStartupTimeoutMs(input.startupTimeoutMs);
    const { executable } = resolveToolSetup(tool);

    const workspaceRaw = typeof input.workspace === "string" ? input.workspace : "";
    const where = resolveWorkspace(appDir, workspaceRaw);
    if (!where) throw new Error("工作区不合法：常驻服务只能在当前会话的工作区里启动（不能指定任意目录）。");

    const samePort = entries.find((item) => item.port === port);
    if (samePort) throw new Error(`端口 ${port} 已经被常驻服务 ${samePort.id} 占用（127.0.0.1）。`);
    const free = await portIsFree(port);
    if (!free) throw new Error(`端口 ${port} 在 127.0.0.1 上已经被占用，换一个端口。`);

    let bootId;
    try {
      bootId = readBootId();
    } catch (error) {
      throw new Error(`读不到设备的启动标识（boot_id）：${error.message}`);
    }
    if (typeof bootId !== "string" || !bootId) throw new Error("读不到设备的启动标识（boot_id），不能启动常驻服务。");

    const id = newId();
    let logHandle;
    try {
      logHandle = prepareLog(where.dir, id);
    } catch (error) {
      throw new Error(`建不出日志文件：${error.message}`);
    }
    const closeLog = () => {
      try { closeSync(logHandle.fd); } catch { /* ignore */ }
    };

    const command = join(nativeDir, "libzctool.so");
    const spawnArgs = ["run", "--program", executable, tool, ...serveLaunchArgs(tool, args)];
    const toolEnv = toolEnvironment({ name: tool, base: env, workspaceRaw: where.raw });
    let child;
    try {
      child = spawnProcess(command, spawnArgs, {
        env: toolEnv,
        cwd: where.dir,
        stdio: ["ignore", logHandle.fd, logHandle.fd],
        detached: true,
      });
    } catch (error) {
      closeLog();
      throw new Error(`启动 ${tool} 失败：${error.message}`);
    }
    let exited = false;
    let exitCode = null;
    let exitSignal = null;
    let spawnError = null;
    child.once("error", (error) => {
      spawnError = error;
      exited = true;
    });
    child.once("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
    });
    closeLog();

    if (!child.pid) {
      await sleep(10);
      const message = spawnError ? spawnError.message : "没有拿到进程号";
      throw new Error(`启动 ${tool} 失败：${message}`);
    }

    let startTicks;
    try {
      const parsed = parseProcStat(readStat(child.pid));
      if (!parsed) throw new Error("读不懂 /proc/<pid>/stat");
      startTicks = parsed.starttime;
    } catch (error) {
      try { signalGroup(kill, child.pid, "SIGKILL"); } catch { /* ignore */ }
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      throw new Error(`启动 ${tool} 后读不到它的启动时间（${error.message}），已经停掉。`);
    }

    const entry = {
      id,
      tool,
      pid: child.pid,
      pgid: child.pid,
      startTicks,
      bootId,
      port,
      workspace: where.raw,
      log: logHandle.path,
      startedAt: new Date(now()).toISOString(),
      state: "starting",
    };
    entries.push(entry);
    try {
      persist();
    } catch (error) {
      entries = entries.filter((item) => item.id !== id);
      try { signalGroup(kill, entry.pgid, "SIGKILL"); } catch { /* ignore */ }
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      throw new Error(`登记常驻服务失败：${error.message}`);
    }

    const deadline = now() + timeoutMs;
    let ready = false;
    let failure = null;
    for (;;) {
      if (spawnError) {
        failure = `启动失败：${spawnError.message}`;
        break;
      }
      if (exited) {
        failure = `进程在监听前就退出了（${exitCode !== null ? `退出码 ${exitCode}` : exitSignal ? `信号 ${exitSignal}` : "未知"}）`;
        break;
      }
      if (!entries.some((item) => item.id === id)) {
        failure = "启动过程中服务被停止了";
        break;
      }
      if (await probe(port)) {
        ready = true;
        break;
      }
      if (now() >= deadline) {
        failure = `等了 ${Math.round(timeoutMs / 1000)} 秒还没在 127.0.0.1:${port} 上监听`;
        break;
      }
      await sleep(PROBE_INTERVAL_MS);
    }

    if (!ready) {
      try { signalGroup(kill, entry.pgid, "SIGKILL"); } catch { /* ignore */ }
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      const gone = await waitGroupGone(entry.pgid, 1_000);
      removeEntry(id);
      const tail = readTail(logHandle.path);
      try { child.unref?.(); } catch { /* ignore */ }
      const tailText = tail ? `\n--- 日志尾部 ---\n${tail.replace(/\s+$/, "")}` : "\n（日志是空的）";
      const groupNote = gone ? "" : `\n（SIGKILL 后没能确认进程组 ${entry.pgid} 消失）`;
      throw new Error(`${failure}。已停掉进程组并清理登记。\n日志：${logHandle.path}${tailText}${groupNote}`);
    }

    entry.state = "running";
    try {
      persist();
    } catch (error) {
      log(`cli serve: cannot write registry after start: ${error.message}`);
    }
    try { child.unref?.(); } catch { /* ignore */ }
    log(`cli serve: started ${tool} on 127.0.0.1:${port} (id ${id}, pid ${child.pid}, workspace ${where.raw})`);
    return { ...entry };
  }

  async function stop(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!key) throw new Error("要给服务 id（必须照 cli_services 给的 id 填）。");
    const entry = entries.find((item) => item.id === key);
    if (!entry) throw new Error(`没有这个常驻服务 id：${key}（请先照 cli_services 给的 id 填；不会按端口猜）。`);
    const previousState = entry.state;
    entry.state = "stopping";
    try {
      persist();
    } catch (error) {
      entry.state = previousState;
      throw new Error(`写登记失败：${error.message}`);
    }
    let outcome;
    try {
      outcome = await stopServiceGroup(entry, { kill, groupAlive, sleep, now, ...stopOptions });
    } catch (error) {
      entry.state = previousState;
      try { persist(); } catch { /* ignore */ }
      throw error;
    }
    if (outcome.stopped) {
      removeEntry(entry.id);
      log(`cli serve: stopped ${entry.id} (${entry.tool}, pgid ${entry.pgid}${outcome.signal ? `, ${outcome.signal}` : ", 已经不在"})`);
      return { id: entry.id, stopped: true, pgid: entry.pgid, method: outcome.signal || "already-gone" };
    }
    entry.state = previousState;
    try { persist(); } catch { /* ignore */ }
    log(`cli serve: stop ${entry.id}: 进程组 ${entry.pgid} 未确认消失，保留条目`);
    return {
      id: entry.id,
      stopped: false,
      pgid: entry.pgid,
      method: outcome.signal,
      note: `未确认消失：进程组 ${entry.pgid} 在 SIGTERM + SIGKILL 之后仍然在；条目已保留，可以稍后再 cli_stop。`,
    };
  }

  /** 每秒一次：清掉已经不在的登记项；超过工具 rssLimitKb 的杀整组并清登记。 */
  function tick() {
    for (const entry of [...entries]) {
      if (entry.state === "stopping") continue;
      if (!groupAlive(entry.pgid)) {
        if (entry.state === "running") {
          log(`cli serve: ${entry.id} (${entry.tool}) 进程组已经不在了，清掉登记`);
          removeEntry(entry.id);
        }
        continue;
      }
      const limit = rssLimitFor(entry.tool);
      if (limit > 0 && !killing.has(entry.id)) {
        const rss = rssOfGroup(entry.pgid);
        if (rss > limit) {
          killing.add(entry.id);
          log(`cli serve: ${entry.tool} (${entry.id}) 内存超过上限（${Math.round(rss / 1024)} MB > ${Math.round(limit / 1024)} MB），停掉整组`);
          try {
            signalGroup(kill, entry.pgid, "SIGKILL");
          } catch (error) {
            log(`cli serve: kill group ${entry.pgid} failed: ${error.message}`);
          }
          waitGroupGone(entry.pgid, 1_000)
            .then((gone) => {
              killing.delete(entry.id);
              if (gone) removeEntry(entry.id);
            })
            .catch(() => {
              killing.delete(entry.id);
            });
        }
      }
    }
  }

  return {
    registryFile,
    reconcile,
    services,
    serve,
    stop,
    tick,
    get entries() { return entries.map((entry) => ({ ...entry })); },
  };
}

/* ── 引擎进程里的 HTTP 服务 + 给 agent-server 的客户端 ───────────────────── */

function errorText(error) {
  return error && error.message ? String(error.message) : String(error);
}

function sameToken(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function bearerOf(header) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(header || ""));
  return match ? match[1] : "";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("请求体太大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * 在引擎进程里起管理器 + 只听 127.0.0.1 的 HTTP 服务。
 * 返回 { port, token, url, manager, close }；main.mjs 把 port/token 传给 registerCliServer（写进 MCP 服务器配置的 env）。
 */
export async function startServeManager(options = {}) {
  const log = options.log || (() => {});
  const manager = createServeManager(options);
  const { adopted, dropped } = manager.reconcile();
  const token = randomBytes(32).toString("hex");

  const sendJson = (res, status, body) => {
    if (res.writableEnded) return;
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const server = createHttpServer((req, res) => {
    (async () => {
      if (!sameToken(bearerOf(req.headers.authorization), token)) {
        sendJson(res, 401, { ok: false, error: "unauthorized" });
        return;
      }
      const pathname = String(req.url || "/").split("?")[0];
      if (pathname === "/services" && req.method === "GET") {
        sendJson(res, 200, { ok: true, services: manager.services() });
        return;
      }
      if (pathname !== "/serve" && pathname !== "/stop") {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return;
      }
      let input;
      try {
        input = JSON.parse((await readBody(req)) || "{}");
      } catch {
        sendJson(res, 200, { ok: false, error: "请求体不是合法的 JSON" });
        return;
      }
      if (pathname === "/serve") {
        try {
          const service = await manager.serve(input ?? {});
          sendJson(res, 200, { ok: true, service });
        } catch (error) {
          sendJson(res, 200, { ok: false, error: errorText(error) });
        }
        return;
      }
      try {
        const result = await manager.stop(input?.id);
        sendJson(res, 200, { ok: true, result });
      } catch (error) {
        sendJson(res, 200, { ok: false, error: errorText(error) });
      }
    })().catch((error) => {
      log(`cli serve http: ${errorText(error)}`);
      sendJson(res, 500, { ok: false, error: "internal error" });
    });
  });
  server.requestTimeout = 180_000;
  server.headersTimeout = 30_000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, resolve);
  });
  const { port } = server.address();
  let timer = null;
  if (options.watchdog !== false) {
    timer = setInterval(() => {
      try {
        manager.tick();
      } catch (error) {
        log(`cli serve watchdog: ${errorText(error)}`);
      }
    }, options.watchdogIntervalMs || WATCHDOG_INTERVAL_MS);
    timer.unref?.();
  }
  log(`cli serve manager listening on 127.0.0.1:${port} (${adopted.length} adopted, ${dropped.length} stale removed)`);

  let closed = false;
  return {
    port,
    token,
    url: `http://${HOST}:${port}`,
    manager,
    close: async () => {
      if (closed) return;
      closed = true;
      if (timer) clearInterval(timer);
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * 给 agent-server（智能体进程里的 stdio MCP）用的客户端：通过回环 HTTP 找引擎进程里的管理器。
 * 令牌由 registerCliServer 写进 MCP 服务器配置的 env。
 */
export function createServeClient({ port, token, host = HOST } = {}) {
  if (!Number.isInteger(port) || port <= 0 || typeof token !== "string" || !token) {
    throw new Error("常驻服务管理器的连接信息不完整");
  }
  const call = (method, pathname, body, timeoutMs) => new Promise((resolve, reject) => {
    const payload = body === undefined || body === null ? null : Buffer.from(JSON.stringify(body), "utf8");
    const req = httpRequest({
      host,
      port,
      path: pathname,
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload ? { "content-type": "application/json", "content-length": payload.length } : {}),
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          req.destroy(new Error("常驻服务管理器的回复太大"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        } catch {
          reject(new Error(`常驻服务管理器的回复读不懂（HTTP ${res.statusCode}）`));
          return;
        }
        if (res.statusCode === 401) {
          reject(new Error("常驻服务管理器拒绝了这个请求（令牌不对）"));
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(parsed && parsed.error ? parsed.error : `常驻服务管理器出错（HTTP ${res.statusCode}）`));
          return;
        }
        if (!parsed || parsed.ok !== true) {
          reject(new Error(parsed && parsed.error ? parsed.error : "常驻服务管理器没有给结果"));
          return;
        }
        resolve(parsed);
      });
      res.on("error", reject);
    });
    req.on("error", (error) => {
      reject(new Error(`连不上常驻服务管理器（引擎里的 cli-serve 服务可能没启动）：${error.message}`));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`常驻服务管理器超过 ${Math.round(timeoutMs / 1000)} 秒没有回应`));
    });
    if (payload) req.write(payload);
    req.end();
  });
  return {
    async services() {
      const reply = await call("GET", "/services", null, 15_000);
      return Array.isArray(reply.services) ? reply.services : [];
    },
    async serve(params) {
      const reply = await call("POST", "/serve", params, 150_000);
      return reply.service;
    },
    async stop(id) {
      const reply = await call("POST", "/stop", { id }, 30_000);
      return reply.result;
    },
  };
}
