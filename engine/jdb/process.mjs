import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, rmSync, rmdirSync, unlinkSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { ByteRing, JsonChild, killPidGroup, killProcessGroup, rssGroupKb, waitForExit } from "../debug-session.mjs";

export const JDB_SESSION_TMP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

/**
 * 只清理本会话的项目桶 jdb-tmp/<launchId> 目录（进程组回收后调用，幂等）：
 * - 严格形状闸门：父目录 basename 必须恰为 jdb-tmp，目录名必须匹配合法 launchId（绝不接受 . / .. / 任意路径）；
 * - lstatSync 不跟随软链：若该路径本身是软链只 unlinkSync 链接本身（绝不触碰链接目标）；
 * - 目录用 fs.rmSync（Node 内部按 lstat 逐项处理软链只 unlink 不递归跟随目标）；
 * - 非目录普通文件不删（防误删用户文件）；父目录 jdb-tmp 只用 rmdirSync 尝试删空目录（非空即保留，绝不碰其它会话目录）。
 */
/**
 * 只清理本会话目录（进程组回收后调用，幂等，严格防误删与软链穿透）：
 * 根约束（二选一）：
 *  - 传入 expectedRoot（已校验的 jdbTmpRoot）：父目录 real/字符串必须精确等于 resolve(expectedRoot)，且其 basename 为 jdb-tmp；
 *  - 未传 expectedRoot：只允许结构严格为 <...>/.zcode/projects/<16hex>/jdb-tmp/<launchId> 的路径（祖父 16hex、projects 根、.zcode），
 *    绝不对任意 /x/jdb-tmp/<id> 执行递归删除。
 * lstat 语义：只有 ENOENT 返回 true；EACCES/ENOTDIR 等其它错误一律返回 false。父目录 lstat 若是软链或非目录也返回 false。
 * 清理本身：软链只 unlinkSync 链接本身（不碰目标），真实目录用 fs.rmSync（内部 lstat 处理软链只 unlink），普通文件不删；
 * 父目录 jdb-tmp 只用 rmdirSync 尝试删空目录（非空保留兄弟会话目录）。
 */
export function cleanupJdbSessionTempDir(sessionTmpDir, expectedRoot = null) {
  if (typeof sessionTmpDir !== "string" || !sessionTmpDir || sessionTmpDir.includes("\0")) return false;
  if (sessionTmpDir.split(/[\\/]+/).includes("..")) return false;
  const p = resolve(sessionTmpDir);
  const parent = dirname(p);
  const id = basename(p);
  if (basename(parent) !== "jdb-tmp" || !JDB_SESSION_TMP_ID_RE.test(id)) return false;

  if (expectedRoot !== null && expectedRoot !== undefined) {
    if (typeof expectedRoot !== "string" || !expectedRoot || expectedRoot.includes("\0")) return false;
    if (expectedRoot.split(/[\\/]+/).includes("..")) return false;
    const rootR = resolve(expectedRoot);
    if (basename(rootR) !== "jdb-tmp" || parent !== rootR) return false;
  } else {
    const bucket = dirname(parent);
    const projectsDir = dirname(bucket);
    if (!/^[0-9a-f]{16}$/.test(basename(bucket))) return false;
    if (basename(projectsDir) !== "projects" || basename(dirname(projectsDir)) !== ".zcode") return false;
  }

  // 父目录 lstat：防软链父目录把递归删引到别处；只有 ENOENT 算已清空（true）
  try {
    const pst = lstatSync(parent);
    if (pst.isSymbolicLink() || !pst.isDirectory()) return false;
  } catch (err) {
    return Boolean(err && err.code === "ENOENT");
  }

  let st = null;
  try {
    st = lstatSync(p);
  } catch (err) {
    return Boolean(err && err.code === "ENOENT"); // 只有 ENOENT 返回 true，其它 lstat 错误 false
  }
  try {
    if (st.isSymbolicLink()) {
      unlinkSync(p);
    } else if (st.isDirectory()) {
      rmSync(p, { recursive: true, force: true });
    } else {
      return false;
    }
    try { rmdirSync(parent); } catch { /* 其它会话目录存在时父目录非空保留 */ }
    return true;
  } catch {
    return false;
  }
}

function withBoundedTimer(promise, ms) {
  let timer = null;
  const guard = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promise, guard]).finally(() => {
    if (timer) clearTimeout(timer); // 成功或失败分支都在 finally 清 timer，绝不空挂 5 秒定时器
  });
}

function raceWithTargetExit(promise, target, label) {
  if (!target) return promise;
  let onExit = null;
  let onError = null;
  const failurePromise = new Promise((_, reject) => {
    onExit = (code, signal) => reject(new Error(`${label}：目标 JVM 进程提前退出（${signal || code}）`));
    onError = (err) => reject(new Error(`${label}：目标 JVM 进程错误（${err && err.code ? String(err.code) : "error"}）`));
    target.once("exit", onExit);
    target.once("error", onError);
  });
  return Promise.race([promise, failurePromise]).finally(() => {
    // error 与 exit 两个监听器成对移除（常驻 error 兜底监听单独保留，绝不留孤儿监听器或泄漏）
    target.off("exit", onExit);
    target.off("error", onError);
  });
}

export class JdbProcessSession {
  constructor(helper, target, { maxOutputBytes = 64 * 1024, sessionTempDir = null, sessionTmpRoot = null } = {}) {
    this.helper = helper;
    this.target = target;
    this.sessionTempDir = sessionTempDir || null;
    this.sessionTmpRoot = sessionTmpRoot || null;
    this.outRing = new ByteRing(maxOutputBytes);
    this.errRing = new ByteRing(maxOutputBytes);
    this.targetExit = null;
    this.closed = false;

    target.stdout?.on("data", (chunk) => this.outRing.push(chunk));
    target.stderr?.on("data", (chunk) => this.errRing.push(chunk));
    target.once("exit", (code, signal) => {
      this.targetExit = { code, signal };
      this.helper.pushEvent({ kind: "exited", code, signal, fromTargetExit: true });
    });
    helper.child.once("exit", () => {
      killProcessGroup(this.target);
    });
  }

  call(action, args = {}, timeoutMs = 30_000) {
    return this.helper.call(action, args, timeoutMs);
  }

  get events() {
    return this.helper.events;
  }

  set events(value) {
    this.helper.events = value;
  }

  waitEvent(kind, predicate, timeoutMs) {
    return this.helper.waitEvent(kind, predicate, timeoutMs);
  }

  pushEvent(message) {
    this.helper.pushEvent(message);
  }

  async output() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    return { stdout: this.outRing.text(), stderr: this.errRing.text(), exit: this.targetExit };
  }

  async readOutput() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const out = this.outRing.take();
    const err = this.errRing.take();
    return {
      stdout: out.text,
      stderr: err.text,
      droppedStdoutBytes: out.droppedBytes,
      droppedStderrBytes: err.droppedBytes,
      truncated: out.droppedBytes > 0 || err.droppedBytes > 0,
      exit: this.targetExit,
    };
  }

  childPids() {
    const pids = [];
    if (this.helper.pgid) pids.push(this.helper.pgid);
    if (Number.isSafeInteger(this.target.pid)) pids.push(this.target.pid);
    return pids;
  }

  rssKb(procRoot = "/proc") {
    let total = 0;
    let any = false;
    const helperRss = this.helper.pgid ? rssGroupKb(this.helper.pgid, procRoot) : null;
    const targetRss = Number.isSafeInteger(this.target.pid) ? rssGroupKb(this.target.pid, procRoot) : null;
    if (helperRss !== null) { total += helperRss; any = true; }
    if (targetRss !== null) { total += targetRss; any = true; }
    return any ? total : null;
  }

  cleanupSessionTempDir() {
    try { return cleanupJdbSessionTempDir(this.sessionTempDir, this.sessionTmpRoot); } catch { return false; }
  }

  close() {
    // 缓存并返回同一个 closePromise：并发/重复调用共享同一次收尾，不会拿到 undefined 立即返回
    if (this.closePromise) return this.closePromise;
    this.closeStarted = true;
    this.closed = true;
    this.closePromise = (async () => {
      try {
        if (Number.isSafeInteger(this.target.pid)) killPidGroup(this.target.pid, "SIGKILL");
        await this.helper.close();
      } finally {
        if (Number.isSafeInteger(this.target.pid)) killPidGroup(this.target.pid, "SIGKILL");
        try { await waitForExit(this.target, 2000); } catch { /* 已退出 */ }
        if (Number.isSafeInteger(this.target.pid)) killPidGroup(this.target.pid, "SIGKILL");
        this.cleanupSessionTempDir(); // 进程组回收之后再清理本会话临时目录
      }
    })();
    this.closePromise.catch(() => {});
    return this.closePromise;
  }

  closeSync(reason = "JDB 会话已结束") {
    this.closed = true;
    this.closeStarted = true;
    if (Number.isSafeInteger(this.target.pid) && this.target.pid > 1) {
      killPidGroup(this.target.pid, "SIGKILL");
      try { this.target.kill("SIGKILL"); } catch { /* 已退出 */ }
    }
    if (typeof this.helper.closeSync === "function") this.helper.closeSync(reason);
    else if (this.helper.pgid) killPidGroup(this.helper.pgid, "SIGKILL");
    this.cleanupSessionTempDir(); // closeSync 进程组回收后同步清理本会话临时目录
  }

  killSync(reason) {
    this.closeSync(reason);
  }
}

function validListenPort(listening) {
  if (!listening || typeof listening !== "object") return 0;
  const port = listening.port;
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) return 0;
  const address = String(listening.address || "");
  const match = /^(127\.0\.0\.1|localhost):([0-9]{1,5})$/.exec(address);
  if (!match || Number(match[2]) !== port) return 0;
  return port;
}

/**
 * listen 与 accept 分步（每次会话 256 位随机 nonce 挑战-应答，不依赖 /proc/net/tcp、fd 或外部工具）：
 *   1) helper.call("listen") 只开回环门岗监听，拿到端口；
 *   2) Node 生成 randomBytes(32) hex nonce，目标 JVM 以 -Dzcode.jdb.nonce=<nonce> 启动（server=n 连门岗）；
 *   3) helper.call("accept", { targetPid, nonce, timeoutMs })：helper 用 JDI getProperty 核对 nonce，
 *      错/无 nonce 或假握手关闭本次连接继续有界等待，只有一致才 ready 并桥接。
 * 目标连接前退出立即中止 accept；任何失败都回收 helper、目标和两组进程组；nonce 绝不写日志或错误文本。
 */
export async function startJdbProcess({
  helperLaunch,
  targetLaunch,
  listenTimeoutMs = 15_000,
  acceptTimeoutMs = 20_000,
  sessionTempDir = null,
  sessionTmpRoot = null,
}) {
  const helperSpec = helperLaunch();
  const helperOptions = { ...helperSpec.options, controlFd: 1, name: "jdb-helper" };
  const helperEnv = { ...(helperOptions.env || {}) };
  helperEnv.ZCODE_JDI_PROC_ROOT = undefined;
  delete helperEnv.ZCODE_JDI_PROC_ROOT;
  helperOptions.env = helperEnv;
  const helperArgs = [...(helperSpec.args || [])];

  const helper = new JsonChild(helperSpec.command, helperArgs, helperOptions);
  let target = null;
  let session = null;
  let targetSpawnError = null;
  const nonce = randomBytes(32).toString("hex");
  try {
    const listening = await helper.call("listen", {}, listenTimeoutMs);
    const port = validListenPort(listening);
    if (!port) {
      throw new Error(`JDI 返回了不可信或不一致的监听地址/端口：${JSON.stringify(listening).slice(0, 200)}`);
    }
    const address = `127.0.0.1:${port}`;
    const targetSpec = targetLaunch(address, nonce);
    target = spawn(targetSpec.command, targetSpec.args, {
      cwd: targetSpec.options?.cwd,
      env: targetSpec.options?.env || {},
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    // 常驻 error 监听在任何 await/事件派发前同步挂上：ENOENT 等 spawn 失败只触发异步 error，绝不崩 Node 主进程。
    const onTargetErrorPersistent = (err) => {
      targetSpawnError = err || targetSpawnError;
      if (session) session.targetError = targetSpawnError;
    };
    target.on("error", onTargetErrorPersistent);
    session = new JdbProcessSession(helper, target, { sessionTempDir, sessionTmpRoot });
    session.port = port;

    if (!Number.isSafeInteger(target.pid) || target.pid <= 1) {
      throw new Error("目标 JVM 启动失败（spawn 未返回有效 PID，已中止 accept 并回收进程组）");
    }
    if (target.exitCode !== null || target.signalCode !== null || targetSpawnError) {
      throw new Error(`目标 JVM 在 accept 前已退出或启动失败（${targetSpawnError?.code || target.signalCode || target.exitCode}）`);
    }

    const acceptArgs = {
      targetPid: target.pid,
      nonce,
      timeoutMs: acceptTimeoutMs,
    };
    const accepted = await raceWithTargetExit(
      helper.call("accept", acceptArgs, acceptTimeoutMs + 15_000),
      target,
      "JDI accept",
    );
    if (!accepted || accepted.state !== "ready") throw new Error(`JDI accept 未返回 ready：${JSON.stringify(accepted)}`);
    // Node 侧 ready 前再核一次目标进程句柄未退出（与 helper 侧 nonce 核对及存活复核双保险）。
    if (target.exitCode !== null || target.signalCode !== null) {
      throw new Error(`JDI ready 复核发现目标 JVM 已退出（${target.signalCode || target.exitCode}）`);
    }
    return session;
  } catch (error) {
    const redact = (text) => String(text || "").split(nonce).join("<redacted-nonce>");
    // 立即中止：先杀目标整组（包括可能在途的 accept 所等的目标），再关 helper（关闭 helper 会同步 reject 在途 accept 并杀 helper 组）。
    if (target) {
      if (Number.isSafeInteger(target.pid) && target.pid > 1) {
        try { killPidGroup(target.pid, "SIGKILL"); } catch {}
        // 绝不在 pid 无效（spawn ENOENT 的 undefined）时调用 target.kill()：
        // 此时底层 _handle 的 uv pid 为 0，原生 uv_kill(0) 会等同于 kill(0) 杀掉宿主自己的进程组！
        try { if (target.exitCode === null && target.signalCode === null) target.kill("SIGKILL"); } catch {}
      }
    }
    const helperErr = redact((helper.stderr || "").trim().slice(-1500));
    const targetErr = session ? redact((session.errRing?.text?.() || "").trim().slice(-1500)) : "";
    const detail = [
      redact(error && error.message ? error.message : String(error)),
      targetSpawnError ? `target error code: ${redact(String(targetSpawnError.code || "error"))}` : "",
      helperErr ? `helper stderr: ${helperErr}` : "",
      targetErr ? `target stderr: ${targetErr}` : "",
    ].filter(Boolean).join("；");
    try {
      if (session) {
        await withBoundedTimer(session.close(), 5000);
        session.closeSync("JDB 启动失败同步兜底回收");
      } else {
        await withBoundedTimer(helper.close(), 5000);
        helper.closeSync?.("JDB 启动失败同步兜底回收");
      }
    } catch { /* 收尾尽力而为，不覆盖原始错误 */ }
    if (target && Number.isSafeInteger(target.pid)) killPidGroup(target.pid, "SIGKILL");
    if (helper.pgid) killPidGroup(helper.pgid, "SIGKILL");
    try { cleanupJdbSessionTempDir(sessionTempDir, sessionTmpRoot); } catch {} // startJdbProcess 失败兜底只清理本会话临时目录
    throw new Error(detail);
  }
}
