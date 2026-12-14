// 无线调试的工具。这一层只做「工具参数 → 动作 → 给模型看的文字」，协议在 lib/ 里，状态在 state.mjs，护栏在 guard.mjs。
//
// 这些工具在**引擎进程**里跑（engine/adbwifi/http.mjs 起的回环接口），不在模型那一侧的进程里：私钥存在受保护目录
// （files/adbw），模型的任何进程都读不到——放在它们那边，第一步「看看配过哪些设备」就会被护栏拦下（2026-12-11 平板实测）。
//
// 配对在设置里做（用户 2026-12-11 定：配一次以后一直用，只连一台设备）。模型手里只有「用」的工具，没有配对和忘记：
// 没配对设备时所有工具都不干活，只告诉用户去「设置 → 权限 → 对外调试」里配。
//
// 三个必须守住的点：
//   1. 每条远程命令先过命令底线（checkRemoteCommand），命中就抛 HardlineRefusal，命令一个字节都不发；
//   2. 每个碰设备的动作先过许可回调（checkPermission，默认允许）——用户确认在 ZCode 的权限那一层，这里是第二道；
//   3. 报错一律中文，私钥、配对码不进返回内容、不进日志。
import { createReadStream, createWriteStream, renameSync, statSync, unlinkSync } from "node:fs";
import { finished } from "node:stream/promises";
import { basename, dirname, resolve } from "node:path";
import net from "node:net";
import { AdbConnection, pair } from "./lib/adbw.mjs";
import { pull as syncPull, push as syncPush } from "./lib/sync.mjs";
import * as state from "./state.mjs";
import { assertServiceName, checkRemoteCommand, HardlineRefusal } from "./guard.mjs";
import { judgeLocalPath } from "../path-judge.mjs";

/** 设备上 shell 用户一定能写的目录；不以 / 开头的设备路径都落在这里。 */
export const REMOTE_TMP = "/data/local/tmp";
/** 一次 shell 命令等多久：默认 60 秒，模型最多要到 5 分钟。 */
export const DEFAULT_SHELL_TIMEOUT_MS = 60_000;
export const MAX_SHELL_TIMEOUT_MS = 300_000;
/** 传文件、装应用的上限。 */
export const DEFAULT_TRANSFER_TIMEOUT_MS = 120_000;
export const MAX_TRANSFER_TIMEOUT_MS = 300_000;
/** 配对：设备那边等握手只给 3 秒，这里留宽一点。 */
export const DEFAULT_PAIR_TIMEOUT_MS = 20_000;
/** 扫端口：20000 个端口，192 路并发，单个 500 毫秒。默认 90 秒。 */
export const DEFAULT_SCAN_TIMEOUT_MS = 90_000;
/** 一次连接（含握手）的上限。 */
export const CONNECT_TIMEOUT_MS = 20_000;
/** 一条命令回给模型的输出上限：再长就截断（真机上 6 万字节是正常量，512 KB 够用且不会撑爆上下文）。 */
export const MAX_OUTPUT_BYTES = 512 * 1024;
/** 命令后面追加的退出码标记。shell_v2 没实现，退出码靠 `echo $?` 拿（经验总结第 8 节第 6 条）。 */
export const EXIT_MARKER = "__ZCODE_ADBW_EXIT__";

/** 没配对设备时，每个工具都回这一段（用户 2026-12-11 定：配对只在设置里做）。 */
export const NOT_CONFIGURED_TEXT =
  "无线调试还没有配对设备，这一步做不了。\n" +
  "请让用户到「设置 → 权限 → 对外调试 → 无线调试」里配对一次：填那台设备「使用配对码配对设备」窗口上显示的 IP 地址和端口、6 位配对码。" +
  "配好之后这些工具马上能用，不用重启。\n" +
  "配对码只能由用户在设置里填（一次有效、窗口关了就失效），你这边没有配对的工具，不要想别的办法。";

/** 没配对设备。server 层把这段文字原样交给模型。 */
export class NotConfiguredError extends Error {
  constructor(text = NOT_CONFIGURED_TEXT) {
    super(text);
    this.name = "NotConfiguredError";
    this.plain = true;
  }
}

const number = (value, fallback, min, max) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
};

/** 带超时标记的错误：server 层据此提示「命令可能还在设备上跑」。 */
class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = "TimeoutError";
    this.timeout = true;
  }
}

function withTimeout(promise, ms, message, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        try {
          onTimeout?.();
        } catch {
          // 清理失败不影响超时结论
        }
        reject(new TimeoutError(message));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** 校验 host（IP 或主机名；端口要分开给）。 */
export function normalizeHost(value) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("缺少地址：对方设备的 IP 地址（要和本机在同一个局域网）。");
  if (text.includes(":")) throw new Error(`地址只填 IP，端口分开给。收到的是「${text}」。`);
  if (/[\s/]/.test(text)) throw new Error(`地址要是一个 IP 或主机名，收到的是「${text}」。`);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) {
    if (text.split(".").some((part) => Number(part) > 255)) throw new Error(`IP 地址不合法：${text}`);
    return text;
  }
  if (!/^[A-Za-z0-9.-]+$/.test(text)) throw new Error(`地址要是一个 IP 或主机名，收到的是「${text}」。`);
  return text;
}

export function parsePort(value, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${label} 要是一个 1–65535 的端口号。`);
  return n;
}

/** 设备路径：不以 / 开头当作 /data/local/tmp 下（经验总结 4.4）。 */
export function remotePathOf(value) {
  let text = String(value ?? "").trim();
  if (!text) throw new Error("缺少设备上的路径。");
  if (text.includes("\0")) throw new Error("设备上的路径不能包含 \\0。");
  if (!text.startsWith("/")) text = `${REMOTE_TMP}/${text}`;
  return text;
}

/**
 * 本机路径：整理成绝对路径，并过一遍范围判定（1.6.8）。这三个工具跑在引擎进程里，不受两层护栏约束——1.6.8 之前
 * 这里只 resolve 了一下，模型能把本机任意可读的文件推到对方设备、或把文件写进任意目录（工具说明里却写着
 * 「本机文件要在工作区或 Download 里」）。判定和媒体桥是同一个（engine/path-judge.mjs，规则只有 file-guard.cjs 那一份）。
 * [pathRules] 是 borrowPathRules 给回来的 { scope, rules }；拿不到判定函数就一律不做：判不了就不放。
 */
function localPathOf(value, label, writing, pathRules) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`缺少 ${label} 参数：本机文件的路径（工作区或 Download 里）。`);
  if (text.includes("\0")) throw new Error("本机路径不能包含 \\0。");
  const resolved = resolve(text);
  checkLocalPath(resolved, label, writing, pathRules);
  return resolved;
}

function checkLocalPath(path, label, writing, pathRules) {
  if (!pathRules || !pathRules.rules) {
    throw new Error("本机路径的范围判定拿不到（文件护栏的判定函数没借出来），带本机路径的操作一律不做。");
  }
  const { problem } = judgeLocalPath({ rules: pathRules.rules, scope: pathRules.scope, value: path, writing, where: `参数 ${label} 的本机路径` });
  if (problem) throw new Error(problem);
}

/** 从设备 CNXN 的横幅里取型号：`device::ro.product.name=…;ro.product.model=…;features=…`。 */
export function parseBanner(banner) {
  const raw = String(banner ?? "");
  const body = raw.startsWith("device::") ? raw.slice("device::".length) : raw;
  const fields = {};
  for (const part of body.split(";")) {
    const at = part.indexOf("=");
    if (at > 0) fields[part.slice(0, at)] = part.slice(at + 1);
  }
  return { raw, name: fields["ro.product.name"] || "", model: fields["ro.product.model"] || "", features: fields.features || "" };
}

// ── 端口扫描 ────────────────────────────────────────────────────────────────

function probePort(host, port, timeoutMs) {
  return new Promise((resolveProbe) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveProbe(result);
    };
    socket.setTimeout(timeoutMs, () => done("timeout"));
    socket.once("connect", () => done("open"));
    socket.once("error", (error) => done(error && error.code === "EMFILE" ? "busy" : "closed"));
    socket.connect(port, host);
  });
}

/**
 * 扫一个 IP 的 30000–49999。只探测 TCP 能不能连上，不做协议判断（那一步在 probeDebugPorts）。
 * 并发 192、单个 500 毫秒：局域网里关着的端口一般立刻 RST，很快；全超时最坏约 52 秒。
 * EMFILE（本机文件句柄不够）的端口单独补扫，不当作「关着」。
 */
export async function scanPorts(host, { from = 30000, to = 49999, concurrency = 192, probeTimeoutMs = 500 } = {}) {
  const open = [];
  const runBatch = async (ports) => {
    let next = 0;
    const worker = async () => {
      for (;;) {
        const index = next++;
        if (index >= ports.length) return;
        const port = ports[index];
        const result = await probePort(host, port, probeTimeoutMs);
        if (result === "open") open.push(port);
        if (result === "busy") busy.push(port);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, ports.length) }, worker));
  };
  let busy = [];
  const all = [];
  for (let port = from; port <= to; port++) all.push(port);
  await runBatch(all);
  // 句柄不够时等一等再补，最多补三轮
  for (let round = 0; round < 3 && busy.length; round++) {
    const retry = busy;
    busy = [];
    await new Promise((done) => setTimeout(done, 100 * (round + 1)));
    await runBatch(retry);
  }
  return [...new Set(open)].sort((a, b) => a - b);
}

/** 对开着的端口逐个按 adb 协议握手，能握上的才是调试端口——也只有接受了本机钥匙的设备才握得上。 */
export async function probeDebugPorts(host, ports, identity, { timeoutMs = 8000, log = () => {}, deadline = 0 } = {}) {
  const found = [];
  for (const port of ports) {
    if (deadline && Date.now() > deadline) break;
    const timeout = deadline ? Math.max(1000, Math.min(timeoutMs, deadline - Date.now())) : timeoutMs;
    try {
      const conn = await AdbConnection.open(host, port, identity, { timeoutMs: timeout });
      const info = parseBanner(conn.banner);
      found.push({ host, port, name: info.name, model: info.model, banner: info.banner });
      conn.close();
    } catch (error) {
      log(`adbw scan: ${host}:${port} 不是能用的调试端口（${error.message}）`);
    }
  }
  return found;
}

// ── 连接复用 ────────────────────────────────────────────────────────────────

/** 同一个 IP:端口 只留一条连接，多条命令复用（经验总结 9.1：每条命令重连是浪费）。 */
class ConnectionPool {
  constructor({ getIdentity, log }) {
    this.getIdentity = getIdentity;
    this.log = log;
    this.entries = new Map();
  }

  key(host, port) {
    return `${host}:${port}`;
  }

  /** 这条连接还在不在（对方断了、我们自己丢过，都不算）。 */
  isLive(host, port) {
    const entry = this.entries.get(this.key(host, port));
    return !!(entry && entry.conn && !entry.conn.error && !entry.conn.sock.destroyed);
  }

  async get(host, port, { timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
    const key = this.key(host, port);
    const entry = this.entries.get(key);
    if (entry && this.isLive(host, port)) return entry.conn;
    if (entry && entry.pending) return entry.pending;
    if (entry) this.drop(host, port);
    const slot = { pending: null };
    this.entries.set(key, slot);
    slot.pending = (async () => {
      const conn = await AdbConnection.open(host, port, await this.getIdentity(), { timeoutMs });
      // 等握手的时候这条被丢掉了：别把它再放回去，直接关掉。
      if (this.entries.get(key) === slot) this.entries.set(key, { conn });
      else conn.close();
      return conn;
    })().catch((error) => {
      if (this.entries.get(key) === slot) this.entries.delete(key);
      throw error;
    });
    return slot.pending;
  }

  drop(host, port) {
    if (!host || !port) return;
    const key = this.key(host, port);
    const entry = this.entries.get(key);
    this.entries.delete(key);
    if (!entry) return;
    if (entry.conn) {
      try {
        entry.conn.close();
      } catch {
        // 已经断了
      }
    }
  }

  closeAll() {
    for (const key of [...this.entries.keys()]) {
      const [host, port] = key.split(":");
      this.drop(host, Number(port));
    }
  }
}

// ── 在设备上执行一条命令 ────────────────────────────────────────────────────

/** 把退出码接在命令后面。shell: 有终端（输出是 \r\n，标准错误混在标准输出里），exec: 没有终端。 */
function scriptWithExitCode(command) {
  return `${command}\n__zcode_adbw_rc=$?\necho ${EXIT_MARKER}$__zcode_adbw_rc\n`;
}

/** 从输出里切掉退出码标记，返回 { stdout, exitCode }。 */
export function splitExitCode(text) {
  const at = text.lastIndexOf(EXIT_MARKER);
  if (at === -1) return { stdout: text, exitCode: null };
  const rest = text.slice(at + EXIT_MARKER.length);
  const match = /^(\d+)/.exec(rest);
  let stdout = text.slice(0, at);
  // 有终端时那一行追加的命令可能被回显出来，去掉它
  const echoed = `echo ${EXIT_MARKER}$__zcode_adbw_rc\n`;
  if (stdout.endsWith(echoed)) stdout = stdout.slice(0, -echoed.length);
  return { stdout, exitCode: match ? Number(match[1]) : null };
}

async function runCommand(conn, command, mode, maxBytes) {
  const service = `${mode}:${scriptWithExitCode(command)}`;
  assertServiceName(service);
  const raw = await conn.service(service, { maxBytes });
  let text = raw.toString("utf8");
  if (mode === "shell") text = text.replace(/\r\n/g, "\n");
  return splitExitCode(text);
}

// ── 工具的说明（给模型看） ──────────────────────────────────────────────────
// 说明里写了用法和规矩，不再单独配一份技能：工具说明模型每次都看得到。

export const TOOLS = [
  {
    name: "adbw_devices",
    description:
      "看这台手机配对好的那台安卓设备：型号、地址、上次连上的时间，以及连接还在不在。开始操作前先看这个。" +
      "无线调试只连一台设备，由用户在「设置 → 权限 → 对外调试 → 无线调试」里配对（配一次以后一直用）。" +
      "提示「还没有配对设备」时，让用户到那里配一次——要那台设备屏幕上显示的配对码，你这边没有配对的工具，也不要猜配对码。" +
      "这些工具是用来操作另一台设备的；这台手机自己的事直接在命令里做，不要绕一圈连自己。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "adbw_connect",
    description:
      "连上（或重新连上）那台已配对的安卓设备，返回它的型号。连接会保持，后面的 adbw_shell / adbw_push / adbw_pull / adbw_install 直接复用。" +
      "对方重开「无线调试」之后端口会变，这时用它重新连；别的工具连不上时也会自己重连一次，所以一般不用先调这个。" +
      "找不到上次的端口时会在对方的 IP 上扫一遍（通常二十秒左右，网络不通时可能要一分多钟），扫的时候告诉用户在等。" +
      "连不上按顺序检查：对方的无线调试开着吗、两台在同一个局域网吗、路由器的「AP 隔离」关了吗。" +
      "提示设备不接受这把钥匙时，让用户到设置里重新配对，不要尝试绕过。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "adbw_shell",
    description:
      "在那台已配对的安卓设备上执行命令，返回标准输出和退出码（执行身份是设备上的 shell 用户，权限和电脑上的 adb shell 一样，不是 root）。" +
      "mode=shell（默认）：有终端，标准错误混在标准输出里，适合 logcat、pm list packages 这类；mode=exec：没有终端，输出原样，适合要拿干净文本去解析的场合。" +
      "命令发出去之前先过这台手机的命令底线：命中就拒绝、不会发给对方设备。被拒时如实告诉用户是哪条命令、被什么拦了，不要换写法、换模式、换工具去绕；" +
      "用户要的如果其实是更小范围的操作，就提出那个做法。" +
      "本机的「文件访问范围」不套在对方设备上：/sdcard、/data/local/tmp 这些路径本来就是要操作的对象——所以你手上的权限不小，只做用户让你做的事，" +
      "删文件、改系统设置这类操作先告诉用户再做。" +
      "超时默认 60 秒、最多 5 分钟（timeoutMs），跑长命令自己给个上限。一条命令最多回 512 KB；要完整的让它写进设备上的文件，再用 adbw_pull 拉回来。",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "要在设备上执行的命令（原样交给设备的 shell）" },
        timeoutMs: { type: "number", description: "最多等多久，默认 60000，上限 300000" },
        mode: { type: "string", enum: ["shell", "exec"], description: "shell：带终端（默认）；exec：不带终端，输出原样" },
      },
      required: ["command"],
    },
  },
  {
    name: "adbw_push",
    description:
      "把本机文件推到那台已配对的设备上，返回实际写过去的字节数。" +
      "remotePath 不以 / 开头时当作设备的 /data/local/tmp 目录下；不给就用本地文件名。本地文件要在工作区或 Download 里。" +
      "这会在对方设备上留下东西：先说清楚推什么、放哪、多大，得到用户同意再做；往 /sdcard 写要让用户知道（那是他的文件区）。推到 /data/local/tmp 最稳。",
    inputSchema: {
      type: "object",
      properties: {
        localPath: { type: "string", description: "本机文件的路径（工作区或下载文件夹里）" },
        remotePath: { type: "string", description: "设备上的路径；不以 / 开头当作 /data/local/tmp 下；不给就用文件名" },
        timeoutMs: { type: "number", description: "最多等多久，默认 120000，上限 300000" },
      },
      required: ["localPath"],
    },
  },
  {
    name: "adbw_pull",
    description:
      "把那台已配对的设备上的文件拉到本机，返回实际拉到的字节数。" +
      "remotePath 不以 / 开头时当作设备的 /data/local/tmp 目录下；localPath 要在工作区或 Download 里，目录要先建好。" +
      "二进制文件（截图、数据库、APK）原样拉，不做编码转换。",
    inputSchema: {
      type: "object",
      properties: {
        remotePath: { type: "string", description: "设备上的文件路径" },
        localPath: { type: "string", description: "存到本机的路径（工作区或下载文件夹里）" },
        timeoutMs: { type: "number", description: "最多等多久，默认 120000，上限 300000" },
      },
      required: ["remotePath", "localPath"],
    },
  },
  {
    name: "adbw_install",
    description:
      "把本机的 APK 装到那台已配对的设备上：先推到 /data/local/tmp，执行 pm install -r，再删掉临时文件（失败也会清）。" +
      "APK 路径要在工作区或 Download 里。装应用会在对方设备上留下东西，执行前先告诉用户、得到确认。" +
      "返回 pm install 的输出和退出码，如实报给用户。",
    inputSchema: {
      type: "object",
      properties: {
        apkPath: { type: "string", description: "本机 APK 文件的路径" },
        timeoutMs: { type: "number", description: "推送加安装的总时间，默认 120000，上限 300000" },
      },
      required: ["apkPath"],
    },
  },
];

// ── 实现 ────────────────────────────────────────────────────────────────────

function formatTime(value) {
  return value || "还没连过";
}

/**
 * 建一套工具处理器。测试可以直接调 `call(name, args)`，不用起进程。
 * @param {{
 *   home?: string,
 *   vault?: { wrap: Function, unwrap: Function } | null,
 *   plainOk?: boolean,
 *   log?: (message: string) => void,
 *   checkCommand?: Function,
 *   refusalText?: Function,
 *   pathRules?: { scope: string, rules: object | null },
 *   checkPermission?: (request: object) => boolean | { allow: boolean, reason?: string } | Promise<...>,
 *   now?: () => number,
 *   scanOptions?: object,
 * }} options vault 见 keyvault.mjs（私钥加密存）。没有 vault 时要看 [plainOk]：false 就拒绝启动——
 *   App 里通道没起来时宁可没有无线调试，也不把私钥明文存盘（电脑上的测试才是 true）。
 *   [pathRules] 是本机路径的范围判定（engine/path-judge.mjs 的 borrowPathRules 给回来的）：push / pull / install 的本机路径
 *   要过它；不给或者 rules 是 null，这三个工具一律不做（1.6.8）。
 */
export function createRunner({
  home,
  vault = null,
  plainOk = true,
  log = () => {},
  checkCommand,
  refusalText,
  pathRules = null,
  checkPermission = async () => true,
  now = () => Date.now(),
  scanOptions = {},
} = {}) {
  const dir = state.resolveHome(home);
  if (!vault && !plainOk) {
    throw new Error("没有系统密钥库的通道（ZCODE_ADBW_KEYVAULT），私钥不能明文存盘：无线调试不启动。");
  }
  state.ensureHome(dir);
  let identityPromise = null;
  const getIdentity = () => {
    if (!identityPromise) {
      identityPromise = state.loadIdentity(dir, { vault }).catch((error) => {
        identityPromise = null;
        throw error;
      });
    }
    return identityPromise;
  };
  const pool = new ConnectionPool({ getIdentity, log });

  /** 配对的那台设备；没配对就是 null。 */
  function pairedDevice() {
    const devices = state.loadDevices(dir);
    return devices.length ? devices[devices.length - 1] : null;
  }

  async function requirePermission(request) {
    let answer;
    try {
      answer = await checkPermission(request);
    } catch (error) {
      throw new Error(`许可检查出错，这次操作没有执行：${error.message}`);
    }
    const allowed = answer !== false && !(answer && typeof answer === "object" && answer.allow === false);
    if (!allowed) {
      const reason = answer && typeof answer === "object" && answer.reason ? `：${answer.reason}` : "。";
      throw new Error(`用户没有允许这次操作（${request.action}）${reason}`);
    }
  }

  function check(command) {
    const refusal = checkRemoteCommand(command, { checkCommand, refusalText });
    if (refusal) throw new HardlineRefusal(refusal);
  }

  function permissionRequest(action, extra = {}) {
    return { action, ...extra };
  }

  /** 在一个 IP 上找到当前的调试端口（对方重开「无线调试」端口会变，所以每次要用时找）。 */
  async function findDebugPort(host) {
    const open = await withTimeout(
      scanPorts(host, scanOptions),
      DEFAULT_SCAN_TIMEOUT_MS,
      `在 ${host} 上找调试端口，扫描超过 90 秒还没扫完。`,
    );
    const found = await probeDebugPorts(host, open, await getIdentity(), { log, deadline: now() + 30_000, timeoutMs: 8000 });
    return found[0] || null;
  }

  /**
   * 连上配对的那台设备。上次的端口连不上（对方重开了无线调试，端口变了）就在它的 IP 上重新找一次。
   * @returns {Promise<{ conn: object, record: object, rescanned: boolean }>}
   */
  async function openDevice({ rescan = true } = {}) {
    const record = pairedDevice();
    if (!record) throw new NotConfiguredError();
    const host = record.host;
    if (!host) throw new Error("配对记录里没有那台设备的地址。到「设置 → 权限 → 对外调试」里重新配对一次。");
    if (record.lastPort) {
      try {
        const conn = await pool.get(host, record.lastPort, { timeoutMs: CONNECT_TIMEOUT_MS });
        return { conn, record, rescanned: false };
      } catch (error) {
        if (!rescan) throw new Error(connectFailureText(host, record.lastPort, error));
        log(`adbw: ${host}:${record.lastPort} 连不上（${error.message}），在这个地址上重新找调试端口`);
      }
    }
    const found = await findDebugPort(host);
    if (!found) {
      throw new Error(
        `连不上 ${host}：${record.lastPort ? `上次用的端口 ${record.lastPort} 连不上，` : ""}在这个地址上也没有找到能用的调试端口。\n` +
          "检查：对方设备的「无线调试」开着吗？两台设备在同一个局域网吗？路由器的「AP 隔离」关了吗？" +
          "对方刚重开过无线调试的话等几秒再试；还不行就到「设置 → 权限 → 对外调试」里重新配对。",
      );
    }
    const next = state.touchDevice(dir, { guid: record.guid, host, port: found.port, model: found.model || record.model });
    const conn = await pool.get(host, found.port, { timeoutMs: CONNECT_TIMEOUT_MS });
    return { conn, record: { ...record, ...(next || {}), lastPort: found.port }, rescanned: true };
  }

  function connectFailureText(host, port, error) {
    const message = String(error.message || error);
    if (/没配对|AUTH|授权|CNXN/.test(message)) {
      return `连不上 ${host}:${port}：设备没有接受这把钥匙。让用户到「设置 → 权限 → 对外调试 → 无线调试」里重新配对。原始信息：${message}`;
    }
    if (/连不上|ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT|超时/.test(message)) {
      return (
        `连不上 ${host}:${port}：${message}\n` +
        "检查：对方设备的无线调试开着吗、两台设备在同一个局域网吗、路由器的 AP 隔离关了吗。"
      );
    }
    return `连接 ${host}:${port} 失败：${message}`;
  }

  /** 给设置页看的设备信息（不含钥匙）。 */
  function deviceView(record, extra = {}) {
    if (!record) return null;
    return {
      model: record.model || "",
      name: record.name || "",
      host: record.host || "",
      port: record.lastPort || 0,
      pairedAt: record.pairedAt || "",
      lastConnectedAt: record.lastConnectedAt || "",
      ...extra,
    };
  }

  /**
   * 配对码留空时：「只连接/更新地址」（用户 2026-12-11 晚定）。
   *
   * 用在已经配过对的时候——比如对方重开了「无线调试」，端口变了，把主页上那个 `IP:端口` 填进来就行，不用再配一次。
   * 这时的地址栏填的是**调试端口**（无线调试主页显示的那个），不是配对窗口里那个。
   * 先试给的端口、再试上次用的，都不行就在它的 IP 上找一遍。
   */
  async function connectOnly(host, port) {
    const existing = pairedDevice();
    if (!existing) {
      throw new Error(
        "还没有配过对。要配对请在那台设备上打开「设置 → 开发者选项 → 无线调试 → 使用配对码配对设备」，" +
          "把那一屏显示的 IP:端口 和 6 位配对码都填进来（两个都要）。\n" +
          "只有已经配过对（那台手机的「无线调试 → 已配对的设备」里能看到涂鸦zcode）的时候，才可以只填地址、配对码留空。",
      );
    }
    pool.closeAll();
    const candidates = [];
    if (port !== undefined) candidates.push(port);
    if (existing.lastPort && existing.lastPort !== port) candidates.push(existing.lastPort);
    let lastError = null;
    for (const candidate of candidates) {
      try {
        const conn = await pool.get(host, candidate, { timeoutMs: CONNECT_TIMEOUT_MS });
        const info = parseBanner(conn.banner);
        const next = state.touchDevice(dir, { guid: existing.guid, host, port: candidate, model: info.model }) ?? { ...existing, host, lastPort: candidate };
        return { device: deviceView({ ...next, host, lastPort: candidate }, { connected: true }), warning: "" };
      } catch (error) {
        lastError = error;
        pool.drop(host, candidate);
        log(`adbw connect: ${host}:${candidate} 连不上（${error.message}）`);
      }
    }
    // 没给端口、或者给的端口连不上：在它的 IP 上找一遍（对方重开无线调试之后端口会变）。
    const found = await findDebugPort(host).catch((error) => {
      log(`adbw connect: 找调试端口失败：${error.message}`);
      return null;
    });
    if (found) {
      const next = state.touchDevice(dir, { guid: existing.guid, host, port: found.port, model: found.model }) ?? { ...existing, host, lastPort: found.port };
      return { device: deviceView({ ...next, host, lastPort: found.port }, { connected: true }), warning: "" };
    }
    const detail = lastError ? `（${lastError.message}）` : "";
    throw new Error(
      `连不上 ${host}${port === undefined ? "" : `:${port}`}${detail}。\n` +
        "检查：地址是不是那台手机「无线调试」主页上现在显示的 IP:端口（重开无线调试会变）、那台设备的无线调试还开着吗、" +
        "两台设备在同一个局域网吗。\n" +
        "如果那台手机的「无线调试 → 已配对的设备」里没有涂鸦zcode，说明还没配对过——把配对码也填上再连。",
    );
  }

  // ── 给模型用的六个工具 ────────────────────────────────────────────────────

  async function devicesTool() {
    const record = pairedDevice();
    const live = record.lastPort ? pool.isLive(record.host, record.lastPort) : false;
    return (
      `已配对的设备：${record.model || record.name || "型号还没记下"}（${record.host}${record.lastPort ? `:${record.lastPort}` : ""}）。\n` +
      `配对时间 ${formatTime(record.pairedAt)}，上次连上 ${formatTime(record.lastConnectedAt)}。\n` +
      (live
        ? "连接保持着，可以直接执行命令。"
        : "现在没连着：下一条命令会自动连（几秒；要重新找端口的话通常二十秒左右，网络不通时可能要一分多钟）。")
    );
  }

  async function connectTool() {
    await requirePermission(permissionRequest("connect", { detail: "连接已配对的安卓设备" }));
    const { conn, record, rescanned } = await openDevice();
    const info = parseBanner(conn.banner);
    return (
      `已连上 ${record.host}:${record.lastPort}${rescanned ? "（端口是刚找到的）" : ""}。\n` +
      `设备：${info.model || info.name || "型号未知"}${info.name ? `（${info.name}）` : ""}\n` +
      "这条连接会保持并复用，后面的 adbw_shell / adbw_push / adbw_pull / adbw_install 不用再连。"
    );
  }

  async function shellTool(args) {
    const command = String(args.command ?? "");
    if (!command.trim()) throw new Error("缺少 command 参数：要在设备上执行的命令。");
    if (command.length > 64 * 1024) throw new Error("命令太长了（超过 64 KB）。把脚本写到文件里，用 adbw_push 推过去再执行。");
    const mode = args.mode === undefined || args.mode === null ? "shell" : String(args.mode);
    if (mode !== "shell" && mode !== "exec") throw new Error('mode 只能是 "shell" 或 "exec"。');
    // 护栏：命令底线先过，命中就拒绝，一个字节都不发给设备
    check(command);
    await requirePermission(permissionRequest("shell", { detail: command.slice(0, 200) }));
    const timeoutMs = number(args.timeoutMs, DEFAULT_SHELL_TIMEOUT_MS, 1000, MAX_SHELL_TIMEOUT_MS);
    const { conn, record } = await openDevice();
    let outcome;
    try {
      outcome = await withTimeout(
        runCommand(conn, command, mode, MAX_OUTPUT_BYTES),
        timeoutMs,
        `命令在 ${Math.round(timeoutMs / 1000)} 秒内没有结束。这条连接已经断开；命令可能还在设备上跑。`,
        () => pool.drop(record.host, record.lastPort),
      );
    } catch (error) {
      if (error.timeout) throw error;
      throw new Error(`命令没有执行完：${error.message}`);
    }
    const truncated = outcome.stdout.length >= MAX_OUTPUT_BYTES;
    const lines = [];
    lines.push(outcome.stdout.length ? `--- 标准输出 ---\n${outcome.stdout.replace(/\n$/, "")}` : "（没有输出）");
    if (truncated) lines.push(`（输出超过 ${Math.round(MAX_OUTPUT_BYTES / 1024)} KB，只回了前面这些；完整内容让命令写进文件再用 adbw_pull 拉回来。）`);
    lines.push(outcome.exitCode === null ? "退出码：没拿到（命令可能被中断，或最后一行是注释/后台任务）。" : `退出码 ${outcome.exitCode}。`);
    if (outcome.exitCode !== null && outcome.exitCode !== 0) lines.push("命令以非 0 退出（不一定是这里的错误：很多命令用非 0 表示「没有结果」）。");
    return lines.join("\n");
  }

  async function pushTool(args) {
    const localPath = localPathOf(args.localPath, "localPath", false, pathRules);
    const remotePath = remotePathOf(args.remotePath || basename(localPath));
    let info;
    try {
      info = statSync(localPath);
    } catch (error) {
      throw new Error(`读不了本机文件 ${localPath}：${error.code === "ENOENT" ? "文件不存在" : error.message}`);
    }
    if (!info.isFile()) throw new Error(`${localPath} 不是一个文件。`);
    await requirePermission(permissionRequest("push", { detail: `${localPath} → ${remotePath}` }));
    const timeoutMs = number(args.timeoutMs, DEFAULT_TRANSFER_TIMEOUT_MS, 5000, MAX_TRANSFER_TIMEOUT_MS);
    const { conn, record } = await openDevice();
    const source = createReadStream(localPath, { highWaterMark: 256 * 1024 });
    let sent;
    try {
      sent = await withTimeout(
        syncPush(conn, source, remotePath, { mtime: Math.floor(info.mtimeMs / 1000) }),
        timeoutMs,
        `推送在 ${Math.round(timeoutMs / 1000)} 秒内没有完成。这条连接已经断开；设备上可能留下半个文件。`,
        () => {
          source.destroy();
          pool.drop(record.host, record.lastPort);
        },
      );
    } catch (error) {
      source.destroy();
      if (error.timeout) throw error;
      throw new Error(`推送失败：${error.message}`);
    }
    return `已推送 ${sent} 字节到设备 ${remotePath}。`;
  }

  async function pullTool(args) {
    const remotePath = remotePathOf(args.remotePath);
    const localPath = localPathOf(args.localPath, "localPath", true, pathRules);
    try {
      if (!statSync(dirname(localPath)).isDirectory()) throw new Error("不是目录");
    } catch {
      throw new Error(`本机目录不存在：${dirname(localPath)}。先把目录建好（或用工作区里的路径）再拉。`);
    }
    await requirePermission(permissionRequest("pull", { detail: `${remotePath} → ${localPath}` }));
    const timeoutMs = number(args.timeoutMs, DEFAULT_TRANSFER_TIMEOUT_MS, 5000, MAX_TRANSFER_TIMEOUT_MS);
    const { conn, record } = await openDevice();
    // 先落在一个临时文件里再改名：中途断了不会留下半截的 localPath。临时文件和它同目录，名字不同——同样过一遍判定。
    const tmp = `${localPath}.part-${process.pid}`;
    checkLocalPath(tmp, "localPath", true, pathRules);
    const out = createWriteStream(tmp);
    let got;
    try {
      got = await withTimeout(
        syncPull(conn, remotePath, {
          onChunk: async (chunk) => {
            if (!out.write(chunk)) await new Promise((done) => out.once("drain", done));
          },
        }),
        timeoutMs,
        `拉取在 ${Math.round(timeoutMs / 1000)} 秒内没有完成。这条连接已经断开。`,
        () => {
          out.destroy();
          pool.drop(record.host, record.lastPort);
        },
      );
      out.end();
      await finished(out);
      renameSync(tmp, localPath);
    } catch (error) {
      out.destroy();
      try {
        unlinkSync(tmp);
      } catch {
        // 临时文件可能还没建出来
      }
      if (error.timeout) throw error;
      throw new Error(`拉取失败：${error.message}`);
    }
    return `已拉取 ${got} 字节到 ${localPath}。`;
  }

  async function installTool(args) {
    const apkPath = localPathOf(args.apkPath, "apkPath", false, pathRules);
    let info;
    try {
      info = statSync(apkPath);
    } catch (error) {
      throw new Error(`读不了本机 APK ${apkPath}：${error.code === "ENOENT" ? "文件不存在" : error.message}`);
    }
    if (!info.isFile()) throw new Error(`${apkPath} 不是一个文件。`);
    await requirePermission(permissionRequest("install", { detail: apkPath }));
    const timeoutMs = number(args.timeoutMs, DEFAULT_TRANSFER_TIMEOUT_MS, 10_000, MAX_TRANSFER_TIMEOUT_MS);
    const started = now();
    const remaining = () => timeoutMs - (now() - started);
    const { conn, record } = await openDevice();
    // 名字里不带用户信息，只用来避免并发时撞名
    const remote = `${REMOTE_TMP}/zcode-install-${now()}-${Math.random().toString(16).slice(2, 8)}.apk`;
    const source = createReadStream(apkPath, { highWaterMark: 256 * 1024 });
    try {
      await withTimeout(
        syncPush(conn, source, remote, { mtime: Math.floor(info.mtimeMs / 1000) }),
        Math.max(1000, Math.min(timeoutMs, remaining())),
        `推送 APK 在时限内没有完成。这条连接已经断开；设备上可能留下半个文件（${remote}）。`,
        () => {
          source.destroy();
          pool.drop(record.host, record.lastPort);
        },
      );
      const result = await withTimeout(
        runCommand(conn, `pm install -r '${remote}'`, "exec", MAX_OUTPUT_BYTES),
        Math.max(1000, remaining()),
        `pm install 在时限内没有结束。这条连接已经断开；设备上可能还装着这次安装的临时文件 ${remote}。`,
        () => pool.drop(record.host, record.lastPort),
      );
      if (result.exitCode !== 0 || /Failure/i.test(result.stdout)) {
        const detail = result.stdout.trim() || "（没有输出）";
        throw new Error(`安装失败（pm install 退出码 ${result.exitCode === null ? "未知" : result.exitCode}）：${detail}`);
      }
      return `已安装 ${basename(apkPath)}。\npm install 的输出：\n${result.stdout.trim() || "（没有输出）"}\n退出码 ${result.exitCode}。`;
    } catch (error) {
      source.destroy();
      throw error;
    } finally {
      // 清掉设备上的临时文件（尽力而为；失败不覆盖上面的结论）
      try {
        await withTimeout(runCommand(conn, `rm -f '${remote}'`, "exec", 64 * 1024), 10_000, "删除临时文件超时", () => pool.drop(record.host, record.lastPort));
      } catch (error) {
        log(`adbw install: 删除设备上的临时文件失败：${error.message}`);
      }
    }
  }

  const handlers = {
    adbw_devices: devicesTool,
    adbw_connect: connectTool,
    adbw_shell: shellTool,
    adbw_push: pushTool,
    adbw_pull: pullTool,
    adbw_install: installTool,
  };

  // ── 给设置页用的三件事（配对、忘记、看状态）。不走 call()：配对本身就是「让它可用」的那一步。 ──

  return {
    /** 状态目录（测试和排查用）。 */
    home: dir,

    /**
     * 调一个工具，返回给模型看的文字；出错抛 Error（HardlineRefusal、NotConfiguredError 的文字原样给模型）。
     * 没配对设备时什么工具都不干活（不连网、不读钥匙），顺手把可能留着的连接断掉。
     */
    async call(name, args = {}) {
      if (!Object.prototype.hasOwnProperty.call(handlers, name)) {
        throw new Error(`没有这个工具：${name}（有 ${Object.keys(handlers).join(" / ")}）`);
      }
      if (args === null || typeof args !== "object" || Array.isArray(args)) throw new Error("工具参数要是一个对象。");
      if (!pairedDevice()) {
        pool.closeAll();
        throw new NotConfiguredError();
      }
      return handlers[name](args);
    },

    /** 设置页看的状态：配没配、配的哪台、连没连着、本机钥匙还好不好。 */
    async status() {
      const record = pairedDevice();
      let identityOk = true;
      let identityError = "";
      if (record) {
        try {
          await getIdentity();
        } catch (error) {
          identityOk = false;
          identityError = error.message;
        }
      }
      const connected = !!(record && record.lastPort && pool.isLive(record.host, record.lastPort));
      return { configured: !!record, connected, identityOk, identityError, device: deviceView(record) };
    },

    /**
     * 设置页的「连接」按钮（用户 2026-12-11 晚定：不管是不是刚配对，都走这一个）。
     *
     * 两种用法：
     *   - **配对码填了**：先配对，再连一次。只留这一台（新配的顶掉以前的）。配对成功但连不上时不算失败
     *     （`warning` 里说明原因）：协议已经成功，记录也存下了，以后执行命令时会再连。
     *   - **配对码留空**：只连接/更新地址。用在「这台设备已经配过对了」的时候——比如手机里已经能看到涂鸦zcode，
     *     只是重开了「无线调试」端口变了，把主页上那个 `IP:端口` 填进来、点连接就行，不用再去配一次。
     *     这时的地址栏填的是**调试端口**（无线调试主页显示的那个），不是配对窗口里那个。
     * @returns {Promise<{ device: object | null, warning: string }>}
     */
    async pairDevice(input = {}) {
      const host = normalizeHost(input.host);
      const code = String(input.code ?? "").replace(/\s/g, "");
      const port = input.port === undefined || input.port === null || String(input.port).trim() === "" ? undefined : parsePort(input.port, "端口");
      // 配对码不入日志、不入报错（只做格式判断，不回显）
      if (code && !/^\d{6}$/.test(code)) throw new Error("配对码是 6 位数字（在对方设备的「使用配对码配对设备」窗口上显示）。留空表示只连接、不配对。");
      if (!code) return connectOnly(host, port);
      if (port === undefined) throw new Error("要配对请把对方设备配对窗口上的 IP 和端口一起填进来（写成 192.168.1.5:37215 这样）。");
      let id;
      try {
        id = await getIdentity();
      } catch (error) {
        // 本机钥匙坏了（解不开）：用户正在重新配对，正好换一把新的。
        if (!(error instanceof state.BrokenIdentityError)) throw error;
        log(`adbw pair: 本机钥匙解不开，换一把新的（${error.message}）`);
        state.resetIdentity(dir);
        identityPromise = null;
        id = await getIdentity();
      }
      let result;
      try {
        // 只配一次：配错、窗口关了都直接回报，不重试（配对码只能用一次）
        result = await pair(host, port, code, id, { timeoutMs: DEFAULT_PAIR_TIMEOUT_MS });
      } catch (error) {
        throw new Error(pairFailureText(error));
      }
      if (result.type !== 1) {
        throw new Error(`配对握手完成了，但对方回的信息类型是 ${result.type}，不是设备 GUID。这次配对不算成功，请重新打开配对窗口再试。`);
      }
      // 协议已经成功。状态保存失败只提醒，不能把配对说成失败（第 6 节第 10 条）。
      pool.closeAll();
      let record = { guid: result.guid, host, name: "", model: "", pairedAt: new Date().toISOString() };
      let warning = "";
      try {
        record = state.upsertDevice(dir, record);
      } catch (error) {
        warning = `配对成功了，但本机记录没存下来（${error.message}）。`;
        log(`adbw pair: 配对成功但保存记录失败：${error.message}`);
      }
      // 连一次：确认设备真的接受了这把钥匙，顺便记下当前的调试端口和型号。
      let connected = null;
      try {
        connected = await openDevice({ rescan: false });
      } catch (error) {
        // 配对已经成功了（对方设备那边已经记下这把钥匙），只是自动找端口/连接这一步没成。
        // 别让用户以为配对失败又去点一次——那时配对窗口已经关了，只会得到 ECONNREFUSED。直接告诉他下一步怎么做。
        warning +=
          `${warning ? "\n" : ""}配对成功了（对方设备里已经有这台手机），但还没连上：${error.message}\n` +
          "下一步：把对方「无线调试」主页上显示的 IP:端口 填到地址栏、配对码清空，再点一次「连接」——不用再配对。";
        log(`adbw pair: 配对成功但连接失败：${error.message}`);
      }
      return { device: deviceView(connected ? connected.record : record, { connected: !!connected }), warning };
    },

    /**
     * 忘掉那台设备（设置页用）：只丢掉配对记录，**不换本机钥匙**（用户 2026-12-11 晚定）。
     *
     * 为什么不换钥匙：换钥匙会让对方设备上记的那份作废——用户「忘记 → 重新配对」时，如果对方还留着旧钥匙的记录、
     * 而我们换了新钥匙，中间那一步「只连接」（配对码留空）就会因为钥匙对不上被设备重置，看起来像「配对成功但连不上」。
     * 钥匙本身留着没有害处（它只在 App 私有目录里、加密存着，模型读不到）；真要作废一把钥匙，到对方设备的
     * 「无线调试 → 已配对的设备」里删掉那条记录就行。
     */
    forget() {
      pool.closeAll();
      state.clearDevices(dir);
    },

    /** 关掉所有复用的连接（测试收尾、进程退出）。 */
    close() {
      pool.closeAll();
    },
  };
}

/** 配对失败时给用户的话：分得清「码不对/窗口关了」「端口没人听」「网络不通」，并且说明不会重试。 */
export function pairFailureText(error) {
  const message = String((error && error.message) || error);
  if (/ECONNREFUSED|拒绝连接/i.test(message)) {
    // 端口上没有服务在听：几乎总是「配对窗口已经关了」——配对窗口一次有效，配成功（或失败）之后就关，那个端口随之消失。
    // 2026-12-11 平板实测：手机显示配对成功、平板再点一次就报这个。
    return (
      "配对失败：那个端口上没有服务在监听（连接被拒绝）。\n" +
      "最可能的原因是**配对窗口已经关了**——配对窗口一次有效，配对成功之后它自己就关了，那个端口也随之消失。\n" +
      "分两种情况：\n" +
      "· 如果那台手机的「无线调试 → 已配对的设备」里已经能看到涂鸦zcode，说明配对其实成功了：把这一栏的配对码**清空**，" +
      "地址改填那台手机「无线调试」**主页**上显示的 IP:端口（那是调试端口，和配对窗口的不是同一个），再点连接。\n" +
      "· 如果看不到，说明还没配上：到那台手机上重新打开「使用配对码配对设备」，把那一屏的 IP:端口和 6 位配对码一起填进来（要在窗口开着的时候点连接）。"
    );
  }
  if (/配对码不对|解不开|authenticate|bad decrypt|unable to authenticate/i.test(message)) {
    return (
      "配对失败：配对码不对，或者对方的配对窗口已经关了。\n" +
      "配对码只能用一次、只在窗口开着时有效。请在对方设备上重新打开「使用配对码配对设备」，把新显示的 6 位配对码和地址填进来再试。"
    );
  }
  if (/连不上|TLS|握手|EHOSTUNREACH|ETIMEDOUT|超时|socket hang up/i.test(message)) {
    return (
      `配对失败：${message}\n` +
      "检查：地址和端口是不是对方设备配对窗口上现在显示的（窗口关掉就失效）、那台设备还开着配对窗口吗、两台设备在同一个局域网吗。"
    );
  }
  return `配对失败：${message}\n请重新打开对方的配对窗口再试。`;
}
