// broker 侧单目标会话适配器（运行在每个会话自含的 stdio MCP agent-server 进程内）。
// 直接 spawn 目标（无独立 HTTP broker、无新增 TCP LISTEN），通过 fd3 与目标内控制 Worker 交换 JSON 行。
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { ByteRing, attachBoundedLineReader, rssGroupKb } from "../debug-session.mjs";
import { assertWorkerOpAllowed, isAllowedCdpEvent } from "./cdp-guard.mjs";
import { buildTargetLaunchSpec } from "./target-env.mjs";
import { firstTopLevelStatementLine } from "./entry-line.mjs";
import { JS_LIMITS } from "./protocol.mjs";

const START_WORKER_READY_TIMEOUT_MS = 15_000;
const INIT_BREAKPOINT_TIMEOUT_MS = 20_000;
const ENTRY_PAUSE_TIMEOUT_MS = 20_000;
const DEFAULT_CALL_TIMEOUT_MS = 20_000;
const EOF_KILL_GRACE_MS = 30;
const STDERR_SCAN_TAIL_BYTES = 64 * 1024;
const FORBIDDEN_STDERR_LINE_MARKER = "Debugger listening on ";

function inside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function tailStr(text, maxChars) {
  return text.length > maxChars ? text.slice(text.length - maxChars) : text;
}

export class JsTargetSession {
  constructor({
    workspace,
    target,
    args = [],
    cwd,
    engineDir,
    nativeDir,
    nodeBin,
    runtimeNodeOptions = [],
    baseEnv = process.env,
    maxRssKb = JS_LIMITS.rssWatchdogDefaultKb,
    procRoot = "/proc",
    spawnImpl = spawn,
    killImpl = null,
  }) {
    this.workspace = workspace;
    this.workspaceReal = realpathSync(resolve(workspace));
    this.target = target;
    this.args = [...args];
    this.cwd = cwd || this.workspaceReal;
    this.engineDir = engineDir;
    this.nativeDir = nativeDir;
    this.nodeBin = nodeBin;
    this.runtimeNodeOptions = runtimeNodeOptions;
    this.baseEnv = baseEnv;
    this.maxRssKb = maxRssKb;
    this.procRoot = procRoot;
    this.spawnImpl = spawnImpl;
    this.killImpl = typeof killImpl === "function" ? killImpl : null;

    this.child = null;
    this.pgid = null;
    this.pid = null;
    this.control = null;
    this.outRing = new ByteRing(JS_LIMITS.output);
    this.errRing = new ByteRing(JS_LIMITS.output);
    this.stderrScan = "";

    this.pending = new Map(); // requestId -> { resolve, reject, timer, expired, op }
    this.nextId = 1;
    this.events = [];
    this.waiters = [];
    this.handlersBound = false;

    this.state = "starting";
    this.exited = false;
    this.exit = null;
    this.closeStarted = false;
    this.closeSyncDone = false;
    this.closePromise = null;
    this.faulted = false;
    this.stoppedByUser = false;
    this.closeReason = "";
    this.gateOpened = false;
    this.workerReadySeen = false;
    this.eofTimer = null;
    this.pausedSeqCounter = 0;
    this.pauseSeq = 0;
    this.lastPause = null;
    this.rssKbReported = null;
    this.lastRssAt = 0;

    this.breakpoints = new Map(); // broker 数字 id -> { id, breakpointId, path, line, url, locations }
    this.nextBreakpointId = 1;
    this.entryBreakpointId = null;

    // broker 侧句柄归属集合（Worker 侧还独立按 objectId 与 pauseSeq 归属再查一次）
    this.ownedHandles = new Set();
    this.handleEpoch = 0;

    this._workerReadyResolve = null;
    this._workerReadyReject = null;
    this._workerReadyPromise = new Promise((res, rej) => {
      this._workerReadyResolve = res;
      this._workerReadyReject = rej;
    });
    this._workerReadyPromise.catch(() => {});
  }

  get closed() {
    return this.closeStarted || this.exited;
  }

  isWorkspaceUrl(url) {
    if (typeof url !== "string" || !url.startsWith("file://") || url.length > 4096) return false;
    try {
      const u = new URL(url);
      if (u.search || u.hash) return false;
      const raw = fileURLToPath(u.href);
      const real = realpathSync(raw);
      return inside(this.workspaceReal, real) && pathToFileURL(real).href === u.href;
    } catch {
      return false;
    }
  }

  killGroup(signal = "SIGKILL") {
    if (!this.pgid || this.pgid <= 1) return;
    if (this.killImpl) {
      try { this.killImpl(this.pgid, signal); } catch { /* 测试桩 */ }
      return;
    }
    try { process.kill(-this.pgid, signal); } catch { /* 组已不存在 */ }
  }

  childPids() {
    return this.pgid ? [this.pgid] : [];
  }

  rssKb(procRoot = this.procRoot) {
    if (this.rssKbReported !== null) return this.rssKbReported;
    return this.pgid ? rssGroupKb(this.pgid, procRoot) : null;
  }

  peekOutput(maxChars = 8192) {
    return {
      stdout: tailStr(this.outRing.text(), maxChars),
      stderr: tailStr(this.errRing.text(), maxChars),
    };
  }

  async readOutput() {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const out = this.outRing.take();
    const err = this.errRing.take();
    return {
      stdout: out.text,
      stderr: err.text,
      droppedStdoutBytes: out.droppedBytes,
      droppedStderrBytes: err.droppedBytes,
      truncated: out.droppedBytes > 0 || err.droppedBytes > 0,
      exit: this.exit || null,
      state: this.state,
    };
  }

  invalidateHandles() {
    this.handleEpoch += 1;
    this.ownedHandles.clear();
  }

  _trackHandlesFromResult(result) {
    if (!result || typeof result !== "object" || this.closed) return;
    const add = (h) => { if (typeof h === "string" && /^h[0-9]{1,12}$/.test(h) && this.ownedHandles.size < 512) this.ownedHandles.add(h); };
    if (Array.isArray(result.variables)) for (const v of result.variables) if (v && v.handle) add(v.handle);
    if (Array.isArray(result.properties)) for (const v of result.properties) if (v && v.handle) add(v.handle);
    if (result.handle) add(result.handle);
  }

  failAll(error) {
    const err = error instanceof Error ? error : new Error(String(error));
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
    for (const w of this.waiters) {
      if (w.timer) clearTimeout(w.timer);
      w.reject(err);
    }
    this.waiters = [];
    if (this._workerReadyReject) {
      this._workerReadyReject(err);
      this._workerReadyResolve = null;
      this._workerReadyReject = null;
    }
  }

  failClosed(code, message, { keepCloseReason = false } = {}) {
    if (!keepCloseReason || !this.closeReason) this.closeReason = code || this.closeReason || "fail_closed";
    this.faulted = true;
    this.invalidateHandles();
    this.killGroup("SIGKILL");
    try { this.child?.kill?.("SIGKILL"); } catch { /* 已退出 */ }
    const err = new Error(message || `调试会话因不变量/协议破坏被关闭（${code}）`);
    err.code = code;
    this.failAll(err);
  }

  _checkStderrInvariant(chunk) {
    if (this.faulted || this.exited) return;
    this.stderrScan += chunk.toString("utf8");
    let nl;
    while ((nl = this.stderrScan.indexOf("\n")) !== -1) {
      let line = this.stderrScan.slice(0, nl);
      this.stderrScan = this.stderrScan.slice(nl + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.includes(FORBIDDEN_STDERR_LINE_MARKER)) {
        this.failClosed("stderr_debugger_listening", "目标 stderr 出现完整行 “Debugger listening on ”（不允许新增 TCP inspector），已 SIGKILL 整个进程组");
        return;
      }
    }
    if (this.stderrScan.length > STDERR_SCAN_TAIL_BYTES) {
      this.stderrScan = this.stderrScan.slice(-STDERR_SCAN_TAIL_BYTES);
    }
  }

  _attachChildStreams() {
    if (this.handlersBound) return;
    this.handlersBound = true;
    this.child.stdout?.on("data", (chunk) => this.outRing.push(chunk));
    this.child.stderr?.on("data", (chunk) => {
      this.errRing.push(chunk);
      this._checkStderrInvariant(chunk);
    });
    this._attachControlChannel();

    this.child.on("error", (error) => {
      const msg = `目标 spawn 失败：${error && error.message ? error.message : error}`;
      if (!this.exited) {
        this.state = "exited";
        this.exit = this.exit || { code: null, signal: null, spawnError: String(error?.code || "") };
        this.exited = true;
        this.closeReason = this.closeReason || "spawn_error";
        this.failAll(new Error(msg));
        this.killGroup("SIGKILL");
      }
    });
    this.child.once("exit", (code, signal) => {
      this.exited = true;
      this.exit = { code, signal };
      if (this.eofTimer) { clearTimeout(this.eofTimer); this.eofTimer = null; }
      this.state = "exited";
      this.invalidateHandles();
      // 组长退出后同组残留孙进程仍按保存的 pgid 回收（目标进程组不留孤儿）。
      this.killGroup("SIGKILL");
      const exitEvent = {
        kind: "exit",
        exitCode: code,
        signal,
        stoppedByUser: this.stoppedByUser,
        closeReason: this.closeReason,
      };
      // 先投递匹配 paused/exit 的等待者，再拒绝其余挂起调用
      const err = new Error(`目标已退出（${signal || code}）${this.closeReason ? `，原因：${this.closeReason}` : ""}`);
      for (const entry of this.pending.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        // resume 发出后目标立刻自然退出是正常竞争：让调用方走统一 exit 事件/状态汇总而不是误报工具错误。
        if (entry.op === "resume") entry.resolve({ resumed: true, exitedDuringResume: true });
        else entry.reject(err);
      }
      this.pending.clear();
      const delivered = this._deliverExitToWaiters(exitEvent, err);
      if (!delivered) {
        this.events.push(exitEvent);
        if (this.events.length > 256) this.events.shift();
      }
      if (this._workerReadyReject) {
        this._workerReadyReject(err);
        this._workerReadyResolve = null;
        this._workerReadyReject = null;
      }
    });
  }

  _attachControlChannel() {
    const fd3 = this.control;
    attachBoundedLineReader(fd3, {
      maxLineBytes: JS_LIMITS.maxFd3LineBytes,
      onLine: (line) => this._onControlLine(line),
      onOversize: (bytes) => {
        this.failClosed("oversize_control_line", `fd3 控制消息超过 ${JS_LIMITS.maxFd3LineBytes} 字节（约 ${bytes}），fail closed 杀整组`);
      },
    });
    fd3.on("error", (error) => {
      if (this.exited || this.closeStarted) return;
      this.failClosed("fd3_error", `fd3 控制通道错误：${error && error.message ? error.message : error}`);
    });
    const onEof = () => {
      if (this.exited || this.closeStarted) return;
      if (this.child && (this.child.exitCode !== null || this.child.signalCode !== null)) return;
      if (this.eofTimer) return;
      this.eofTimer = setTimeout(() => {
        this.eofTimer = null;
        if (this.exited || this.closeStarted) return;
        if (this.child && (this.child.exitCode !== null || this.child.signalCode !== null)) return;
        this.failClosed("fd3_eof", "控制通道 fd3 意外 EOF，fail closed 已 SIGKILL 目标进程组");
      }, EOF_KILL_GRACE_MS);
    };
    fd3.on("end", onEof);
    fd3.on("close", onEof);
  }

  _onControlLine(line) {
    // 会话已退出或已在关闭：后面到的帧一律忽略。'exit' 可能早于管道排空到达，目标退出前写出的 reply 这时
    // pending 已清空，再往下走会按“未知 id”fail closed，把一次正常退出记成协议破坏（closeReason 被改写、state 变回 stopped）。
    if (this.closed) return;
    if (!line || line.trim().length === 0) {
      this.failClosed("bad_frame_empty", "fd3 收到空帧，fail closed 杀整组");
      return;
    }
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this.failClosed("bad_frame_json", "fd3 控制消息不是合法 JSON，fail closed 杀整组");
      return;
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      this.failClosed("bad_frame_shape", "fd3 控制消息不是对象，fail closed 杀整组");
      return;
    }
    switch (msg.kind) {
      case "workerReady": {
        if (this.workerReadySeen) {
          this.failClosed("duplicate_worker_ready", "重复 workerReady 帧，fail closed 杀整组");
          return;
        }
        if (msg.v !== 1) {
          this.failClosed("bad_frame_version", "控制消息版本不匹配，fail closed 杀整组");
          return;
        }
        this.workerReadySeen = true;
        if (this._workerReadyResolve) {
          const r = this._workerReadyResolve;
          this._workerReadyResolve = null;
          this._workerReadyReject = null;
          r(msg);
        }
        return;
      }
      case "reply": {
        if (msg.v !== 1) { this.failClosed("bad_frame_version", "reply 帧版本错误"); return; }
        const id = msg.id;
        if (!Number.isSafeInteger(id) || id < 1 || typeof msg.ok !== "boolean") {
          this.failClosed("bad_reply_shape", "reply 帧 id/ok 字段非法，fail closed 杀整组");
          return;
        }
        const entry = this.pending.get(id);
        if (!entry) {
          // 未知 id（伪造、越界、已消费后重复）：一律 fail closed 杀整组。
          this.failClosed("unknown_reply_id", `fd3 收到未知或重复 reply id=${id}，fail closed 已 SIGKILL 目标进程组`);
          return;
        }
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.expired) return; // 非 getProperties 请求超时后迟到的已知 id 回复：忽略，不误判
        if (msg.ok) entry.resolve(msg.result);
        else {
          const err = new Error(typeof msg.error === "string" && msg.error ? msg.error.slice(0, 4096) : "Worker 操作失败");
          err.code = typeof msg.code === "string" ? msg.code : "worker_op_error";
          entry.reject(err);
        }
        return;
      }
      case "event": {
        if (msg.v !== 1 || !isAllowedCdpEvent(msg.method)) {
          this.failClosed("event_not_allowed", `fd3 事件不在白名单内：${String(msg.method).slice(0, 64)}，fail closed 杀整组`);
          return;
        }
        if (msg.method === "Debugger.paused") {
          const p = msg.params && typeof msg.params === "object" && !Array.isArray(msg.params) ? msg.params : null;
          if (!p || !Array.isArray(p.frames)) { this.failClosed("bad_paused_event", "Debugger.paused 参数非法"); return; }
          this.invalidateHandles();
          this.pauseSeq = Number.isSafeInteger(p.pauseSeq) && p.pauseSeq > 0 ? p.pauseSeq : ++this.pausedSeqCounter;
          this.state = "stopped";
          this.lastPause = {
            reason: typeof p.reason === "string" ? p.reason.slice(0, 32) : "other",
            pauseSeq: this.pauseSeq,
            hitBreakpoints: Array.isArray(p.hitBreakpoints) ? p.hitBreakpoints.filter((x) => typeof x === "string").slice(0, 32) : [],
            frames: p.frames.slice(0, 32),
          };
          this.pushEvent({ kind: "paused", ...this.lastPause });
        } else if (msg.method === "Debugger.resumed") {
          if (!this.exited) this.state = "running";
          this.invalidateHandles();
          this.pushEvent({ kind: "resumed" });
        }
        return;
      }
      case "rss": {
        const rssOk = msg.rssKb === null || (Number.isSafeInteger(msg.rssKb) && msg.rssKb >= 0);
        const dumpableOk = msg.dumpable === null || msg.dumpable === undefined || Number.isSafeInteger(msg.dumpable);
        if (!rssOk || !dumpableOk) { this.failClosed("bad_rss_frame", "rss 帧字段非法，fail closed 杀整组"); return; }
        if (typeof msg.dumpable === "number" && msg.dumpable !== 0) {
          this.failClosed("dumpable_nonzero", "Worker 自验 Dumpable 非 0，不变量破坏，已杀整组");
          return;
        }
        this.rssKbReported = msg.rssKb;
        this.lastRssAt = Date.now();
        if (this.maxRssKb > 0 && msg.rssKb !== null && msg.rssKb > this.maxRssKb && !this.exited) {
          this.failClosed("rss_limit", `目标 RSS（${msg.rssKb} KiB）超过看门狗上限（${this.maxRssKb} KiB），已 SIGKILL 目标进程组`);
        }
        return;
      }
      case "fatal": {
        const code = typeof msg.code === "string" && msg.code ? msg.code.slice(0, 64) : "worker_fatal";
        this.failClosed(code, `控制 Worker 报告致命状态（${code}）：${typeof msg.error === "string" ? msg.error.slice(0, 512) : "已终止目标进程组"}`);
        return;
      }
      default:
        this.failClosed("unknown_frame_kind", `fd3 未知消息类型 ${String(msg.kind).slice(0, 32)}，fail closed 杀整组`);
    }
  }

  pushEvent(event) {
    const index = this.waiters.findIndex((w) => {
      if (!(w.kind === "any" || event.kind === w.kind)) return false;
      try { return w.predicate(event) !== false; } catch { return false; }
    });
    if (index >= 0) {
      const [w] = this.waiters.splice(index, 1);
      if (w.timer) clearTimeout(w.timer);
      w.resolve(event);
      return;
    }
    this.events.push(event);
    if (this.events.length > 256) this.events.shift();
  }

  waitEvent(kind, predicate = () => true, timeoutMs = 60_000) {
    const idx = this.events.findIndex((e) => {
      if (!(kind === "any" || e.kind === kind)) return false;
      try { return predicate(e) !== false; } catch { return false; }
    });
    if (idx >= 0) return Promise.resolve(this.events.splice(idx, 1)[0]);
    if (this.exited) {
      if (kind === "any" || kind === "exit") {
        return Promise.resolve({
          kind: "exit",
          exitCode: this.exit?.code ?? null,
          signal: this.exit?.signal ?? null,
          stoppedByUser: this.stoppedByUser,
          closeReason: this.closeReason,
        });
      }
      return Promise.reject(new Error(`目标已退出（code=${this.exit?.code}, signal=${this.exit?.signal || "无"}），等待不到 ${kind}`));
    }
    if (this.closeStarted) {
      return Promise.reject(new Error(`会话正在关闭，等待不到 ${kind}`));
    }
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 60_000;
    return new Promise((resolveP, rejectP) => {
      const item = { kind, predicate, resolve: resolveP, reject: rejectP, timer: null };
      item.timer = setTimeout(() => {
        const at = this.waiters.indexOf(item);
        if (at >= 0) this.waiters.splice(at, 1);
        rejectP(Object.assign(new Error(`等待 ${kind} 超过 ${Math.round(timeout / 1000)} 秒`), { timeout: true }));
      }, timeout);
      if (typeof item.timer.unref === "function") item.timer.unref();
      this.waiters.push(item);
    });
  }

  clearBufferedPauseEvents() {
    this.events = this.events.filter((e) => e.kind !== "paused" && e.kind !== "resumed");
  }

  request(op, params = {}, { timeoutMs = DEFAULT_CALL_TIMEOUT_MS, getPropertiesGuard = false } = {}) {
    if (this.closeStarted) return Promise.reject(new Error("调试会话正在关闭或已关闭"));
    if (this.exited) return Promise.reject(new Error(`目标已退出（code=${this.exit?.code ?? "null"}），请用 js_restart 重启`));
    if (this.faulted) return Promise.reject(new Error(`调试会话已因 ${this.closeReason || "协议/不变量错误"} 终止`));
    if (!this.control || !this.child) return Promise.reject(new Error("目标尚未启动"));

    // broker 侧也执行同一套 op 参数 / 工作区 URL 白名单。
    const cleanParams = assertWorkerOpAllowed(op, params, { isWorkspaceUrl: (url) => this.isWorkspaceUrl(url) });
    const id = this.nextId++;
    const line = `${JSON.stringify({ v: 1, kind: "req", id, op, params: cleanParams })}\n`;
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_CALL_TIMEOUT_MS;

    return new Promise((resolveP, rejectP) => {
      const entry = { resolve: resolveP, reject: rejectP, timer: null, expired: false, op };
      entry.timer = setTimeout(() => {
        if (this.pending.get(id) !== entry) return;
        if (getPropertiesGuard) {
          // getProperties 无协议超时：约 1.5–2s 墙钟后同步作废句柄并杀「本次 session」的 pgid。
          this.pending.delete(id);
          this.invalidateHandles();
          this.closeReason = "getProperties_timeout";
          const err = new Error(`包含 Runtime.getProperties 的操作超过 ${timeout}ms 墙钟未返回，已同步作废句柄并 SIGKILL 本次 session 的进程组`);
          err.code = "getProperties_timeout";
          rejectP(err);
          this.failClosed("getProperties_timeout", err.message);
        } else {
          entry.expired = true;
          entry.timer = null;
          // 保留 pending 键记录以识别迟到回复（不当作 unknown id）；会话 close 时统一清理。
          rejectP(new Error(`${op} 超过 ${Math.round(timeout / 1000)} 秒未返回（目标未因此被杀，可查 js_state / js_pause / js_stop）`));
        }
      }, timeout);
      if (typeof entry.timer.unref === "function") entry.timer.unref();
      this.pending.set(id, entry);
      try {
        this.control.write(line, (error) => {
          if (!error) return;
          const cur = this.pending.get(id);
          if (!cur || cur !== entry) return;
          this.pending.delete(id);
          if (entry.timer) clearTimeout(entry.timer);
          if (!entry.expired) rejectP(error);
          this.failClosed("fd3_write_error", `写 fd3 失败：${error.message}`);
        });
      } catch (error) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        rejectP(error);
      }
    });
  }

  async start({ breakpoints = [] } = {}) {
    const spec = buildTargetLaunchSpec({
      engineDir: this.engineDir,
      nativeDir: this.nativeDir,
      nodeBin: this.nodeBin,
      workspaceReal: this.workspaceReal,
      targetScript: this.target,
      scriptArgs: this.args,
      cwd: this.cwd,
      baseEnv: this.baseEnv,
      runtimeNodeOptions: this.runtimeNodeOptions,
    });
    this.child = this.spawnImpl(spec.command, spec.args, spec.options);
    this.pid = this.child?.pid ?? null;
    this.pgid = Number.isSafeInteger(this.pid) && this.pid > 1 ? this.pid : null;
    this.control = this.child?.stdio?.[3] || null;
    if (!this.control) {
      this.killGroup("SIGKILL");
      throw new Error("未能建立目标 fd3 控制管道");
    }

    this._attachChildStreams();

    // 1. 等 Worker Debugger.enable 完成并发出 workerReady
    await Promise.race([
      this._workerReadyPromise,
      new Promise((_, rej) => {
        const t = setTimeout(() => rej(new Error(`等待控制 Worker 就绪超过 ${START_WORKER_READY_TIMEOUT_MS}ms`)), START_WORKER_READY_TIMEOUT_MS);
        if (typeof t.unref === "function") t.unref();
        this._workerReadyTimer = t;
      }),
    ]).finally(() => {
      if (this._workerReadyTimer) { clearTimeout(this._workerReadyTimer); this._workerReadyTimer = null; }
    }).catch((error) => {
      const stderrTail = this.errRing.text().trim().slice(-1500);
      this.closeReason = this.closeReason || "worker_ready_failed";
      this.killGroup("SIGKILL");
      throw new Error(`调试目标启动未就绪：${error && error.message ? error.message : error}${stderrTail ? `；目标 stderr：${stderrTail}` : ""}`);
    });

    if (this.closeStarted || this.exited || this.faulted) {
      throw new Error(`目标在就绪后被终止${this.closeReason ? `（${this.closeReason}）` : ""}`);
    }

    // 2. workerReady 后下发初始断点（含内部入口首行断点）并等 ack
    // 入口行取静态词法扫描出的首个顶层可执行语句行：避免 V8 把 function 声明行的断点绑进函数体内部。
    let entryLine = 1;
    try {
      entryLine = firstTopLevelStatementLine(readFileSync(this.target, "utf8"));
    } catch { entryLine = 1; }
    this.entryLine = entryLine;
    const prepared = breakpoints.map((bp) => {
      const id = this.nextBreakpointId++;
      return { id, ownerKey: `u${id}`, path: bp.path, line: bp.line };
    });
    const items = prepared.map((p) => ({ key: p.ownerKey, url: pathToFileURL(p.path).href, line: p.line }));
    items.push({ key: "__entry__", url: pathToFileURL(this.target).href, line: entryLine });

    const ack = await this.request("setInitialBreakpoints", { items, entryUrl: pathToFileURL(this.target).href }, { timeoutMs: INIT_BREAKPOINT_TIMEOUT_MS });
    if (this.closeStarted || this.exited || this.faulted) {
      throw new Error("初始断点下发期间会话已结束");
    }
    if (!ack || ack.ack !== true || !Array.isArray(ack.items)) {
      this.failClosed("bad_breakpoint_ack", "初始断点 ack 形状非法，fail closed 杀整组");
      throw new Error("初始断点 ack 形状非法");
    }
    const ackMap = new Map();
    for (const item of ack.items) {
      if (!item || typeof item.key !== "string" || typeof item.breakpointId !== "string" || !item.breakpointId) {
        this.failClosed("bad_breakpoint_ack_item", "初始断点 ack 项非法，fail closed 杀整组");
        throw new Error("初始断点 ack 项非法");
      }
      ackMap.set(item.key, item);
    }
    for (const p of prepared) {
      const got = ackMap.get(p.ownerKey);
      if (!got) {
        this.failClosed("breakpoint_ack_missing_key", "初始断点 ack 缺少对应 key，fail closed 杀整组");
        throw new Error("初始断点 ack 缺少 key");
      }
      this.breakpoints.set(p.id, {
        id: p.id,
        ownerKey: p.ownerKey,
        breakpointId: got.breakpointId,
        path: p.path,
        line: p.line,
        url: pathToFileURL(p.path).href,
        locations: Array.isArray(got.locations) ? got.locations : [],
      });
    }
    const entryAck = ackMap.get("__entry__");
    if (!entryAck) {
      this.failClosed("entry_breakpoint_ack_missing", "内部入口断点未收到 ack，fail closed 杀整组");
      throw new Error("内部入口断点未 ack");
    }
    this.entryBreakpointId = entryAck.breakpointId;

    // 3. 断点 ack 后才发 go 放行主线程门控，随后等待入口首行前暂停或自然退出。
    await this.request("go", {}, { timeoutMs: 10_000 });
    this.gateOpened = true;
    if (this.state === "starting") this.state = "running";

    const deadlineEvent = await this.waitEvent("any", (e) => e.kind === "paused" || e.kind === "exit", ENTRY_PAUSE_TIMEOUT_MS)
      .catch((error) => {
        if (error && error.timeout) {
          this.failClosed("entry_pause_timeout", "放行后未在时限内停在入口首行或退出，已杀整组");
          throw new Error("入口首行前暂停超时，已终止目标进程组");
        }
        throw error;
      });

    if (deadlineEvent.kind === "exit") {
      if (this.faulted) {
        const stderrTail = this.errRing.text().trim().slice(-1500);
        throw new Error(`目标在调试器就绪阶段因 ${this.closeReason || "不变量破坏"} 终止（exitCode=${deadlineEvent.exitCode}, signal=${deadlineEvent.signal || "无"}）${stderrTail ? `；stderr：${stderrTail}` : ""}`);
      }
      return {
        state: "exited",
        exitCode: deadlineEvent.exitCode,
        signal: deadlineEvent.signal || null,
        stoppedByUser: Boolean(deadlineEvent.stoppedByUser),
        target: this.target,
        args: [...this.args],
        pgid: this.pgid,
      };
    }
    this.state = "stopped";
    return {
      state: "stopped",
      ready: true,
      entryPaused: true,
      target: this.target,
      args: [...this.args],
      cwd: this.cwd,
      pgid: this.pgid,
      pauseSeq: this.lastPause?.pauseSeq || null,
      reason: this.lastPause?.reason || "other",
      location: frame0Location(this.lastPause?.frames),
      frames: (this.lastPause?.frames || []).slice(0, 8),
      stdoutAtPause: this.peekOutput(8192).stdout,
      breakpointCount: this.breakpoints.size,
    };
  }

  _deliverExitToWaiters(exitEvent, fallbackError) {
    const remaining = [];
    let delivered = 0;
    for (const w of this.waiters) {
      let matches = false;
      if (w.kind === "any" || w.kind === "exit") {
        try { matches = w.predicate(exitEvent) !== false; } catch { matches = false; }
      }
      if (matches) {
        if (w.timer) clearTimeout(w.timer);
        delivered += 1;
        w.resolve(exitEvent);
      } else {
        remaining.push(w);
      }
    }
    this.waiters = remaining;
    for (const w of this.waiters) {
      if (w.timer) clearTimeout(w.timer);
      w.reject(fallbackError);
    }
    this.waiters = [];
    return delivered;
  }

  breakpointList() {
    return [...this.breakpoints.values()].map((bp) => ({
      id: bp.id, path: bp.path, line: bp.line, locations: Array.isArray(bp.locations) ? bp.locations : [],
    }));
  }

  async addBreakpoint({ path, line }) {
    if (this.breakpoints.size >= JS_LIMITS.maxBreakpoints) throw new Error(`断点数已达上限 ${JS_LIMITS.maxBreakpoints}`);
    const url = pathToFileURL(path).href;
    const id = this.nextBreakpointId++;
    const ownerKey = `u${id}`;
    if (this.exited || this.closeStarted) {
      // 目标已退出时仍允许修改断点清单，供 js_restart 重放。
      const item = { id, ownerKey, breakpointId: null, path, line, url, locations: [] };
      this.breakpoints.set(id, item);
      return { id, path, line, locations: [], offline: true };
    }
    const r = await this.request("setBreakpoint", { url, line, ownerKey });
    const item = { id, ownerKey, breakpointId: r.breakpointId, path, line, url, locations: r.locations || [] };
    this.breakpoints.set(id, item);
    return { id, path, line, breakpointId: r.breakpointId, locations: item.locations };
  }

  async removeBreakpointById(id) {
    const item = this.breakpoints.get(id);
    if (!item) throw new Error(`找不到断点 id=${id}（可用 js_breakpoint_list 查看）`);
    if (item.breakpointId && !this.exited && !this.closeStarted) {
      await this.request("removeBreakpoint", { breakpointId: item.breakpointId, ownerKey: item.ownerKey });
    }
    this.breakpoints.delete(id);
    return { deleted: true, id };
  }

  async resume(action) {
    this.invalidateHandles();
    if (this.state !== "starting") this.state = "running";
    try {
      return await this.request("resume", { action });
    } catch (error) {
      if (this.exited) return { resumed: true, exitedDuringResume: true };
      throw error;
    }
  }

  async pause() {
    return this.request("pause", {});
  }

  async backtrace() {
    return this.request("backtrace", {});
  }

  async locals(args) {
    const r = await this.request("locals", { frame: args.frame }, { getPropertiesGuard: true, timeoutMs: JS_LIMITS.getPropertiesTimeoutMs });
    this._trackHandlesFromResult(r);
    return r;
  }

  async properties(args) {
    if (!this.ownedHandles.has(args.handle)) {
      throw new Error("句柄不属于当前会话当前暂停（或已失效/被作废）；请先用 js_locals 或 js_print 获取有效句柄");
    }
    const r = await this.request("properties", { handle: args.handle, maxProperties: args.maxProperties }, { getPropertiesGuard: true, timeoutMs: JS_LIMITS.getPropertiesTimeoutMs });
    this._trackHandlesFromResult(r);
    return r;
  }

  async print(args) {
    const r = await this.request("print", { expression: args.expression, frame: args.frame }, { getPropertiesGuard: true, timeoutMs: JS_LIMITS.getPropertiesTimeoutMs });
    this._trackHandlesFromResult(r);
    return r;
  }

  close({ kill = true } = {}) {
    if (this.closePromise) return this.closePromise;
    this.closeStarted = true;
    if (kill) this.killGroup("SIGKILL");
    try { this.child?.kill?.("SIGKILL"); } catch { /* 已退出 */ }
    this.invalidateHandles();
    this.failAll(new Error("调试会话已关闭"));
    this.closePromise = (async () => {
      if (this.eofTimer) { clearTimeout(this.eofTimer); this.eofTimer = null; }
      try { this.control?.end?.(); } catch { /* 忽略 */ }
      if (this.child && !this.exited && this.child.exitCode === null && this.child.signalCode === null) {
        const t0 = Date.now();
        await new Promise((resolveP) => {
          const done = () => { clearTimeout(t); resolveP(); };
          const t = setTimeout(() => { this.child.off("exit", done); resolveP(); }, 1500);
          this.child.once("exit", done);
          if (Date.now() - t0 > 1500) { clearTimeout(t); resolveP(); }
        });
      }
      // 即使组长早已退出，也按保存的 pgid 再杀一次，确保孙进程与 Worker 不残留。
      this.killGroup("SIGKILL");
      try { this.control?.destroy?.(); } catch { /* 忽略 */ }
    })();
    return this.closePromise;
  }

  closeSync() {
    if (this.closeSyncDone) return;
    this.closeSyncDone = true;
    this.closeStarted = true;
    this.state = this.exited ? this.state : "exited";
    if (this.eofTimer) { try { clearTimeout(this.eofTimer); } catch { /* 忽略 */ } this.eofTimer = null; }
    if (this._workerReadyTimer) { try { clearTimeout(this._workerReadyTimer); } catch { /* 忽略 */ } this._workerReadyTimer = null; }
    this.invalidateHandles();
    this.failAll(new Error("调试会话已同步关闭"));
    this.killGroup("SIGKILL");
    try { this.child?.kill?.("SIGKILL"); } catch { /* 已退出 */ }
    try { this.control?.destroy?.(); } catch { /* 忽略 */ }
  }

  killSync() {
    this.closeSync();
  }
}

function frame0Location(frames) {
  const f = Array.isArray(frames) && frames.length > 0 ? frames[0] : null;
  if (!f) return null;
  return { path: f.path || null, line: f.line, column: f.column, inWorkspace: f.inWorkspace !== false, functionName: f.functionName };
}

export function createJsTargetSession(options) {
  return new JsTargetSession(options);
}
