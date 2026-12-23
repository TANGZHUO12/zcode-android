import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MAX_CONTROL_LINE_BYTES = 4 * 1024 * 1024;
const DEFAULT_OUTPUT_BYTES = 64 * 1024;
const MAX_EVENTS = 256;

/** 按字节上限裁剪字符串尾部（UTF-8 安全）。 */
export function appendLimited(current, chunk, limit = DEFAULT_OUTPUT_BYTES) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ""), "utf8");
  const prev = Buffer.from(String(current ?? ""), "utf8");
  const merged = Buffer.concat([prev, buf]);
  return merged.subarray(Math.max(0, merged.length - limit)).toString("utf8");
}

/** 有界字节环形缓冲：超出上限只丢最旧字节并累计 droppedBytes，绝不无界增长。 */
export class ByteRing {
  constructor(limit = DEFAULT_OUTPUT_BYTES) {
    this.limit = Math.max(1024, Math.floor(limit));
    this.chunks = [];
    this.size = 0;
    this.dropped = 0;
  }

  push(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ""), "utf8");
    if (buf.length === 0) return;
    if (buf.length >= this.limit) {
      this.dropped += this.size + (buf.length - this.limit);
      const keep = buf.subarray(buf.length - this.limit);
      this.chunks = [keep];
      this.size = keep.length;
      return;
    }
    this.chunks.push(buf);
    this.size += buf.length;
    while (this.size > this.limit && this.chunks.length > 0) {
      const first = this.chunks[0];
      const excess = this.size - this.limit;
      if (excess >= first.length) {
        this.chunks.shift();
        this.size -= first.length;
        this.dropped += first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.size -= excess;
        this.dropped += excess;
      }
    }
  }

  text() {
    return this.size === 0 ? "" : Buffer.concat(this.chunks, this.size).toString("utf8");
  }

  /** 取出当前内容并清空缓冲（增量读取）。 */
  take() {
    const text = this.text();
    const droppedBytes = this.dropped;
    this.chunks = [];
    this.size = 0;
    this.dropped = 0;
    return { text, droppedBytes };
  }
}

export function readVmRssKb(pid, procRoot = "/proc") {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    const text = readFileSync(join(procRoot, String(pid), "status"), "utf8");
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(text);
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * 按进程组（pgid）汇总所有存活成员的 VmRSS（kB）。/proc/<pid>/stat 第 5 项（fields[2]）是 pgrp。
 * 组里只有部分成员能读到 RSS 时返回已读到的合计（any=true）；一个都读不到返回 null（「读不到不拦」）。
 */
export function rssGroupKb(pgid, procRoot = "/proc") {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) return null;
  let entries = [];
  try {
    entries = readdirSync(procRoot, { withFileTypes: true });
  } catch {
    const only = readVmRssKb(pgid, procRoot);
    return only === null ? null : only;
  }
  let total = 0;
  let any = false;
  let sawLeader = false;
  for (const entry of entries) {
    const name = entry.name;
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (!Number.isSafeInteger(pid) || pid <= 1) continue;
    let memberOfGroup = false;
    let zombie = false;
    try {
      const raw = readFileSync(join(procRoot, name, "stat"), "utf8");
      const end = raw.lastIndexOf(")");
      if (end !== -1) {
        const fields = raw.slice(end + 1).trim().split(/\s+/);
        // fields[0]=state(3), fields[1]=ppid(4), fields[2]=pgrp(5)
        const pgrp = Number(fields[2]);
        memberOfGroup = Number.isSafeInteger(pgrp) && pgrp === pgid;
        zombie = fields[0] === "Z" || fields[0] === "X";
      }
    } catch {
      // 测试桩可能没有 stat：仅对组首 pid 兼容直接按 status 计入
      memberOfGroup = pid === pgid;
    }
    if (!memberOfGroup || zombie) continue;
    if (pid === pgid) sawLeader = true;
    const rss = readVmRssKb(pid, procRoot);
    if (rss !== null) {
      total += rss;
      any = true;
    }
  }
  if (!any && !sawLeader) {
    const leaderOnly = readVmRssKb(pgid, procRoot);
    if (leaderOnly !== null) return leaderOnly;
  }
  return any ? total : null;
}

export function killPidGroup(pid, signal = "SIGKILL") {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
    } catch {
      // 组已经不存在（或组长退出后只剩空组）是正常结果。
    }
  }
}

export function killProcessGroup(child, signal = "SIGKILL") {
  if (!child) return;
  const pid = typeof child === "number" ? child : child.pid;
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  killPidGroup(pid, signal);
  try {
    if (typeof child.kill === "function") child.kill(signal);
  } catch {
    // 已退出
  }
}

export function waitForExit(child, timeoutMs = 0) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let timer = null;
    const done = () => {
      if (timer) clearTimeout(timer);
      resolve();
    };
    child.once("exit", done);
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        child.off("exit", done);
        resolve();
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }
  });
}

/**
 * 按字节上限切行（不用 readline：readline 在换行到达前会无上限地拼字符串）。
 * 超限行直接丢弃到换行，内存占用不超过 maxLineBytes，然后回调 onOversize 而不杀进程。
 */
export function attachBoundedLineReader(stream, { maxLineBytes = MAX_CONTROL_LINE_BYTES, onLine, onOversize } = {}) {
  let parts = [];
  let partBytes = 0;
  let discarding = false;
  let discardedBytes = 0;

  const reset = () => {
    parts = [];
    partBytes = 0;
  };
  const flushLine = () => {
    if (discarding) {
      const total = discardedBytes;
      discarding = false;
      discardedBytes = 0;
      reset();
      if (typeof onOversize === "function") onOversize(total);
      return;
    }
    const buf = parts.length === 0 ? Buffer.alloc(0) : parts.length === 1 ? parts[0] : Buffer.concat(parts, partBytes);
    reset();
    let end = buf.length;
    if (end > 0 && buf[end - 1] === 0x0d) end -= 1;
    onLine(buf.subarray(0, end).toString("utf8"));
  };

  const onData = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let pos = 0;
    while (pos < buf.length) {
      const nl = buf.indexOf(0x0a, pos);
      const end = nl === -1 ? buf.length : nl;
      const len = end - pos;
      if (discarding) {
        discardedBytes = Math.min(Number.MAX_SAFE_INTEGER, discardedBytes + len);
      } else if (partBytes + len > maxLineBytes) {
        discarding = true;
        discardedBytes = partBytes + len;
        reset();
      } else if (len > 0) {
        parts.push(Buffer.from(buf.subarray(pos, end)));
        partBytes += len;
      }
      if (nl === -1) return;
      flushLine();
      pos = nl + 1;
    }
  };
  stream.on("data", onData);
  return {
    detach() {
      stream.off("data", onData);
    },
  };
}

/** 一个受管 JSON 行子进程；协议外层 requestId 与工具参数 id 分离。 */
export class JsonChild {
  constructor(command, args, {
    cwd,
    env = {},
    controlFd = 1,
    detached = true,
    name = "debug",
    maxLineBytes = MAX_CONTROL_LINE_BYTES,
    maxOutputBytes = DEFAULT_OUTPUT_BYTES,
    procRoot = "/proc",
  } = {}) {
    this.name = name;
    this.procRoot = procRoot;
    this.maxOutputBytes = maxOutputBytes;
    this.pending = new Map();
    this.events = [];
    this.waiters = [];
    this.nextId = 1;
    this.outRing = new ByteRing(maxOutputBytes);
    this.errRing = new ByteRing(maxOutputBytes);
    this.exited = false;
    this.closeStarted = false;
    this.exit = null;
    this.oversizedLines = 0;

    const stdio = controlFd === 3 ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"];
    this.child = spawn(command, args, { cwd, env, stdio, detached });
    this.pgid = Number.isSafeInteger(this.child.pid) && this.child.pid > 1 ? this.child.pid : null;
    this.control = controlFd === 3 ? this.child.stdio[3] : this.child.stdout;

    if (controlFd === 3) {
      this.child.stdout?.on("data", (chunk) => this.outRing.push(chunk));
    }
    this.child.stderr?.on("data", (chunk) => this.errRing.push(chunk));
    this.child.on("error", (error) => {
      this.failAll(error instanceof Error ? error : new Error(String(error)));
    });
    this.child.stdin?.on("error", (error) => {
      this.failPending(error instanceof Error ? error : new Error(String(error)));
    });
    this.child.once("exit", (code, signal) => {
      this.exited = true;
      this.exit = { code, signal };
      // 组长退出后，同进程组里留下的孙进程仍按保存的 pgid 回收。
      this.killGroup("SIGKILL");
      this.failAll(new Error(`${this.name} 已退出（${signal || code}）`));
    });

    attachBoundedLineReader(this.control, {
      maxLineBytes,
      onLine: (line) => {
        if (!line.trim()) return;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (message && typeof message === "object" && !Array.isArray(message)) this.onMessage(message);
      },
      onOversize: (bytes) => {
        this.oversizedLines += 1;
        // 协议行太大只丢弃并拒绝在途调用，绝不杀进程组（会话仍然可用）。
        this.failPending(new Error(`${this.name} 的控制消息超过 ${maxLineBytes} 字节（约 ${bytes} 字节），已丢弃该行；调试进程仍保留`));
      },
    });
  }

  get closed() {
    return this.closeStarted || this.exited;
  }

  get stdout() {
    return this.outRing.text();
  }

  set stdout(value) {
    this.outRing = new ByteRing(this.maxOutputBytes);
    if (value) this.outRing.push(value);
  }

  get stderr() {
    return this.errRing.text();
  }

  set stderr(value) {
    this.errRing = new ByteRing(this.maxOutputBytes);
    if (value) this.errRing.push(value);
  }

  killGroup(signal = "SIGKILL") {
    if (!this.pgid) return;
    killPidGroup(this.pgid, signal);
  }

  onMessage(message) {
    if (message.kind === "result") {
      const key = String(message.id);
      const pending = this.pending.get(key);
      if (!pending) {
        // 协议解析失败等情况下子进程只能回 id:null 的错误：不能让在途调用空等超时。
        if ((message.id === null || message.id === undefined) && message.ok === false && this.pending.size > 0) {
          const raw = message.error;
          const text = raw && typeof raw === "object" && typeof raw.message === "string" ? raw.message : String(raw ?? "协议错误");
          this.failPending(new Error(`${this.name} 协议错误（未关联到请求 id）：${text.slice(0, 1024)}`));
        }
        return;
      }
      this.pending.delete(key);
      clearTimeout(pending.timer);
      if (message.ok) pending.resolve(message.result);
      else {
        const raw = message.error;
        const text = raw && typeof raw === "object" && typeof raw.message === "string"
          ? raw.message
          : String(raw ?? `${this.name} 调用失败`);
        pending.reject(new Error(text.slice(0, 8192)));
      }
      return;
    }
    this.pushEvent(message);
  }

  pushEvent(message) {
    const index = this.waiters.findIndex((item) => {
      if (!(item.kind === "any" || item.kind === message.kind)) return false;
      try {
        return item.predicate(message) !== false;
      } catch {
        return false;
      }
    });
    if (index >= 0) {
      const [item] = this.waiters.splice(index, 1);
      clearTimeout(item.timer);
      item.resolve(message);
    } else {
      this.events.push(message);
      if (this.events.length > MAX_EVENTS) this.events.shift();
    }
  }

  failPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  failAll(error) {
    this.failPending(error);
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.waiters = [];
  }

  call(action, args = {}, timeoutMs = 60_000) {
    if (this.closed) return Promise.reject(new Error(`${this.name} 已关闭或已退出`));
    const requestId = this.nextId++;
    const key = String(requestId);
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 60_000;
    let line;
    try {
      // requestId / action 放在展开之后，参数里的同名字段永远覆盖不了外层协议字段。
      line = `${JSON.stringify({ ...args, requestId, action })}\n`;
    } catch (error) {
      return Promise.reject(new Error(`无法编码 ${action} 参数：${error.message}`));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(key)) return;
        this.pending.delete(key);
        // 单次请求超时不杀整个进程组：迟到回复按 requestId 丢弃，调用方可查 state 或显式 stop。
        reject(new Error(`${this.name} 的 ${action} 超过 ${Math.round(timeout / 1000)} 秒没有结果（调试进程未因此被杀，可用 state 检查或 stop 收尾）`));
      }, timeout);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(key, { resolve, reject, timer });
      try {
        this.child.stdin.write(line, (error) => {
          if (!error) return;
          const entry = this.pending.get(key);
          if (!entry) return;
          this.pending.delete(key);
          clearTimeout(entry.timer);
          entry.reject(error);
        });
      } catch (error) {
        this.pending.delete(key);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  send(action, args = {}) {
    if (this.closed) throw new Error(`${this.name} 已关闭或已退出`);
    const requestId = this.nextId++;
    this.child.stdin.write(`${JSON.stringify({ ...args, requestId, action })}\n`);
  }

  waitEvent(kind, predicate = () => true, timeoutMs = 60_000) {
    const index = this.events.findIndex((event) => {
      if (!(kind === "any" || event.kind === kind)) return false;
      try {
        return predicate(event) !== false;
      } catch {
        return false;
      }
    });
    if (index >= 0) return Promise.resolve(this.events.splice(index, 1)[0]);
    if (this.closed) return Promise.reject(new Error(`${this.name} 已关闭或已退出，等待不到 ${kind}`));
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 60_000;
    return new Promise((resolve, reject) => {
      const item = { kind, predicate, resolve, reject, timer: null };
      item.timer = setTimeout(() => {
        const at = this.waiters.indexOf(item);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error(`等待 ${kind} 超过 ${Math.round(timeout / 1000)} 秒（调试进程仍在运行，可查 state/output 或 stop）`));
      }, timeout);
      if (typeof item.timer.unref === "function") item.timer.unref();
      this.waiters.push(item);
    });
  }

  async output() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    return { stdout: this.outRing.text(), stderr: this.errRing.text(), exit: this.exit || null };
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
      exit: this.exit || null,
    };
  }

  childPids() {
    return this.pgid ? [this.pgid] : [];
  }

  rssKb(procRoot = this.procRoot) {
    // 按整个 pgid 汇总（含组长退出后仍在同组的孙进程），不只算组长一个进程。
    return rssGroupKb(this.pgid, procRoot);
  }

  async close({ kill = true } = {}) {
    // 即使组长早已退出（exited=true），也必须按保存的 pgid 再杀一次进程组，清掉残留孙进程。
    if (kill) this.killGroup("SIGKILL");
    if (this.closeStarted) return;
    this.closeStarted = true;
    try {
      this.child.stdin?.end();
    } catch {
      // 已关闭
    }
    if (!this.exited) {
      await waitForExit(this.child, 2000);
      this.killGroup("SIGKILL");
      await waitForExit(this.child, 1000);
    }
  }

  /** 同步收尾（引擎退出 / broker.closeSync 用）：直接杀进程组，不等事件循环。 */
  closeSync() {
    this.closeStarted = true;
    this.failAll(new Error(`${this.name} 会话已结束`));
    this.killGroup("SIGKILL");
    try {
      this.child?.kill("SIGKILL");
    } catch {
      // 已退出
    }
    try {
      this.child.stdin?.end();
    } catch {
      // 忽略
    }
  }

  killSync() {
    this.closeSync();
  }
}
