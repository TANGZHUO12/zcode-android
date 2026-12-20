// 一个调试会话对应一个 GDB 子进程（MI2，stdin/stdout 管道）。
//
// 生命周期和边界：
//   - 独立进程组（spawn 时 detached: true）：stop / 超时 / 服务关闭都 kill(-pid)，目标（GDB 的子进程）一起回收；
//   - 同一时刻只允许一条 MI 命令在等（服务层还会挡并发）；
//   - 每条命令有超时；执行类命令等 *stopped 异步事件，超时就把整组杀掉；
//   - stdout 单行、控制台输出、stderr 都有上限（超出截断 / 丢弃并标记），不会无限吃内存；
//   - 只发 mi.mjs 白名单里的命令；模型传的值只能作为经 miQuote 转义的参数。
import { spawn as spawnChild } from "node:child_process";
import { readFileSync } from "node:fs";
import { GDB_LIMITS } from "./protocol.mjs";
import { isAllowedMiCommand, miErrorText, parseMiLine } from "./mi.mjs";

export class GdbSessionError extends Error {
  constructor(message) {
    super(message);
    this.name = "GdbSessionError";
    this.plain = true;
  }
}

export class GdbTimeoutError extends GdbSessionError {
  constructor(message) {
    super(message);
    this.name = "GdbTimeoutError";
    this.timeout = true;
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 从 /proc/<pid>/stat 读进程组号；读不到（比如开发机没有 /proc）返回 null。 */
function readProcPgid(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  try {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = text.lastIndexOf(")");
    if (end === -1) return null;
    const fields = text.slice(end + 2).trim().split(/\s+/);
    // fields: [0]=state(3), [1]=ppid(4), [2]=pgrp(5)
    const pgid = Number(fields[2]);
    return Number.isInteger(pgid) && pgid > 1 ? pgid : null;
  } catch {
    return null;
  }
}

export class GdbSession {
  /**
   * @param {{
   *   gdbBin: string, gdbArgs: string[], gdbEnv: object, cwd: string,
   *   spawn?: Function, log?: Function,
   *   startTimeoutMs?: number, commandTimeoutMs?: number,
   *   maxOutputBytes?: number, maxStreamBytes?: number, maxStderrBytes?: number, maxMiLineBytes?: number,
   * }} options
   */
  constructor({
    gdbBin,
    gdbArgs,
    gdbEnv,
    cwd,
    spawn = spawnChild,
    log = () => {},
    onExit = null,
    startTimeoutMs = GDB_LIMITS.startTimeoutMs,
    commandTimeoutMs = GDB_LIMITS.defaultCommandTimeoutMs,
    maxOutputBytes = GDB_LIMITS.maxOutputBytes,
    maxStreamBytes = GDB_LIMITS.maxStreamBytes,
    maxStderrBytes = GDB_LIMITS.maxStderrBytes,
    maxMiLineBytes = GDB_LIMITS.maxMiLineBytes,
  }) {
    this.gdbBin = gdbBin;
    this.gdbArgs = [...gdbArgs];
    this.gdbEnv = { ...gdbEnv };
    this.cwd = cwd;
    this.spawn = spawn;
    this.log = log;
    this.onExit = typeof onExit === "function" ? onExit : null;
    this.startTimeoutMs = startTimeoutMs;
    this.commandTimeoutMs = commandTimeoutMs;
    this.maxOutputBytes = maxOutputBytes;
    this.maxStreamBytes = maxStreamBytes;
    this.maxStderrBytes = maxStderrBytes;
    this.maxMiLineBytes = maxMiLineBytes;

    this.child = null;
    this.pid = null;
    this.stdoutBuffer = "";
    this.discardLine = false;
    this.stderr = "";
    this.stderrTruncated = false;
    this.processExited = false;
    this.exitInfo = null;
    this.closed = false;
    this.exitPromise = null;
    this.resolveExit = null;

    this.nextToken = 1;
    this.pending = new Map();
    this.stopSeq = 0;
    this.lastStop = null;
    this.capture = null;
    // 从 MI 的 =thread-group-started 记下的目标进程（pid/pgid）。stop / close / 超时 / GDB 意外退出时一起回收，
    // 不让 GDB detach 之后的目标留在后台。
    this.inferior = null;
  }

  /** 杀掉记录在案的目标进程和它的进程组（同步；幂等；不抛错）。 */
  killInferiorSync() {
    const inferior = this.inferior;
    this.inferior = null;
    if (!inferior) return;
    const pid = Number(inferior.pid);
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
    const pgid = readProcPgid(pid) || (Number.isInteger(inferior.pgid) ? inferior.pgid : null);
    const selfPgid = readProcPgid(process.pid);
    if (pgid && pgid > 1 && pgid !== selfPgid) {
      try {
        process.kill(-pgid, "SIGKILL");
      } catch {
        // 组可能已经没了
      }
    }
    // 没有 /proc 时：只对“目标自己是组长”的情况发 -pid（只有组长 pid 等于该 pid 时内核才会命中组）。
    if (!pgid) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // 不是组长或已经没了
      }
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // 已经退出
    }
  }

  /** 起 GDB 进程，等 spawn 成功（或失败）。 */
  async start() {
    if (this.child) throw new GdbSessionError("GDB 进程已经起过了");
    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
    let child;
    try {
      child = this.spawn(this.gdbBin, this.gdbArgs, {
        cwd: this.cwd,
        env: this.gdbEnv,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
    } catch (error) {
      this.closed = true;
      this.processExited = true;
      this.resolveExit?.();
      throw new GdbSessionError(`GDB 启动失败：${error && error.message ? error.message : error}`);
    }
    this.child = child;
    this.pid = child.pid || null;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => this.onStdout(chunk));
    child.stderr.on("data", (chunk) => this.onStderr(chunk));
    child.once("error", (error) => {
      this.lastError = error;
      if (!this.processExited) {
        this.failAll(new GdbSessionError(`GDB 进程出错：${error && error.message ? error.message : error}`));
      }
    });
    child.once("exit", (code, signal) => {
      this.processExited = true;
      this.exitInfo = { code, signal };
      if (this.stdoutBuffer.trim() !== "") this.onLine(this.stdoutBuffer);
      this.stdoutBuffer = "";
      // GDB 自己没了（被关掉、崩了）：还记着的目标也一起收掉，绝不留 detach 后的后台目标。
      this.killInferiorSync();
      this.failAll(new GdbSessionError(this.describeExit()));
      try {
        this.onExit?.({ code, signal });
      } catch {
        // 回调出错不影响退出处理
      }
      this.resolveExit?.();
    });
    child.once("close", () => {
      if (this.stdoutBuffer.trim() !== "") this.onLine(this.stdoutBuffer);
      this.stdoutBuffer = "";
    });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new GdbSessionError("GDB 启动超时")), this.startTimeoutMs);
        if (typeof timer.unref === "function") timer.unref();
        const onSpawn = () => {
          clearTimeout(timer);
          resolve();
        };
        const onError = (error) => {
          clearTimeout(timer);
          this.processExited = true;
          this.resolveExit?.();
          reject(new GdbSessionError(`GDB 启动失败：${error && error.message ? error.message : error}`));
        };
        child.once("spawn", onSpawn);
        child.once("error", onError);
      });
    } catch (error) {
      await this.kill();
      throw error;
    }
    this.log(`gdb session spawned (pid ${this.pid})`);
  }

  describeExit() {
    const info = this.exitInfo || {};
    if (info.signal) return `GDB 进程被信号 ${info.signal} 结束了`;
    if (info.code !== null && info.code !== undefined) return `GDB 进程退出了（退出码 ${info.code}）`;
    return "GDB 进程结束了";
  }

  isAlive() {
    return Boolean(this.child) && !this.processExited && !this.closed;
  }

  onStderr(chunk) {
    if (this.stderr.length >= this.maxStderrBytes) {
      this.stderrTruncated = true;
      return;
    }
    const room = this.maxStderrBytes - this.stderr.length;
    this.stderr += chunk.slice(0, room);
    if (chunk.length > room) this.stderrTruncated = true;
  }

  onStdout(chunk) {
    this.stdoutBuffer += chunk;
    for (;;) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline === -1) {
        if (this.stdoutBuffer.length > this.maxMiLineBytes) {
          this.stdoutBuffer = "";
          this.discardLine = true;
          this.log("gdb stdout: a single MI line exceeded the limit and was dropped");
        }
        return;
      }
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (this.discardLine) {
        this.discardLine = false;
        continue;
      }
      if (line.length > this.maxMiLineBytes) {
        this.log("gdb stdout: an MI line exceeded the limit and was dropped");
        continue;
      }
      this.onLine(line);
    }
  }

  onLine(line) {
    const record = parseMiLine(line);
    if (!record) return;
    if (record.type === "malformed") {
      this.log(`gdb MI malformed record: ${record.error}`);
      return;
    }
    if (record.type === "stream") {
      if (record.stream === "~" || record.stream === "@") this.captureStream(record.text);
      else if (record.stream === "&") this.log(`gdb: ${record.text.trimEnd().slice(0, 500)}`);
      return;
    }
    if (record.type === "notify-async") {
      if (record.class === "thread-group-started") {
        const id = record.results && typeof record.results.id === "string" ? record.results.id : "";
        const pid = Number(record.results && record.results.pid);
        if (Number.isInteger(pid) && pid > 1) {
          this.inferior = { id, pid, pgid: readProcPgid(pid) };
          this.log(`gdb inferior started (pid ${pid}${this.inferior.pgid ? `, pgid ${this.inferior.pgid}` : ""})`);
        }
      } else if (record.class === "thread-group-exited") {
        const id = record.results && typeof record.results.id === "string" ? record.results.id : "";
        if (!id || (this.inferior && this.inferior.id === id)) this.inferior = null;
      }
      return;
    }
    if (record.type === "exec-async" && record.class === "stopped") {
      this.stopSeq += 1;
      this.lastStop = record.results;
      for (const entry of this.pending.values()) {
        if (entry.waitForStop && entry.result && !entry.finished) {
          this.completeEntry(entry, { stop: record.results });
        }
      }
      return;
    }
    if (record.type === "result" && record.token !== null) {
      const entry = this.pending.get(record.token);
      if (!entry || entry.finished) return;
      if (record.class === "error") {
        this.completeEntry(entry, { error: new GdbSessionError(`GDB 命令失败：${miErrorText(record)}`) });
        return;
      }
      entry.result = record;
      if (!entry.waitForStop) {
        this.completeEntry(entry, {});
        return;
      }
      if (this.stopSeq > entry.startSeq) {
        this.completeEntry(entry, { stop: this.lastStop });
      }
    }
  }

  captureStream(text) {
    const capture = this.capture;
    if (!capture) return;
    if (capture.truncated) return;
    const bytes = Buffer.byteLength(text, "utf8");
    if (capture.bytes + bytes > this.maxStreamBytes) {
      const room = Math.max(0, this.maxStreamBytes - capture.bytes);
      if (room > 0) capture.chunks.push(Buffer.from(text, "utf8").subarray(0, room).toString("utf8"));
      capture.bytes = this.maxStreamBytes;
      capture.truncated = true;
      capture.chunks.push("\n…（输出已截断）");
      return;
    }
    capture.bytes += bytes;
    capture.chunks.push(text);
  }

  completeEntry(entry, { error, stop } = {}) {
    if (entry.finished) return;
    entry.finished = true;
    clearTimeout(entry.timer);
    this.pending.delete(entry.token);
    if (this.capture === entry.capture) this.capture = null;
    if (error) {
      entry.reject(error);
      return;
    }
    const output = entry.capture ? entry.capture.chunks.join("") : "";
    entry.resolve({
      result: entry.result || null,
      stop: stop ?? (entry.waitForStop ? this.lastStop : null),
      output,
      outputTruncated: Boolean(entry.capture && entry.capture.truncated),
      stderr: this.stderr,
    });
  }

  failAll(error) {
    for (const entry of [...this.pending.values()]) {
      if (!entry.finished) this.completeEntry(entry, { error });
    }
  }

  /**
   * 发一条白名单内的 MI 命令。返回 { result, stop, output, outputTruncated, stderr }。
   * [waitForStop] 用于执行类命令：等结果记录和这次命令之后的首个 *stopped 异步事件。
   */
  sendCommand(command, { waitForStop = false, timeoutMs = null } = {}) {
    if (!this.isAlive()) throw new GdbSessionError(this.processExited ? this.describeExit() : "调试会话已经结束");
    if (!isAllowedMiCommand(command)) throw new GdbSessionError("内部错误：不允许的 GDB/MI 命令");
    if (this.pending.size > 0) throw new GdbSessionError("GDB 正在执行上一条命令");
    const limit = timeoutMs ?? (waitForStop ? this.commandTimeoutMs : this.commandTimeoutMs);
    const token = this.nextToken;
    this.nextToken += 1;
    const capture = { chunks: [], bytes: 0, truncated: false };
    this.capture = capture;
    const entry = {
      token,
      command,
      waitForStop,
      startSeq: this.stopSeq,
      result: null,
      capture,
      finished: false,
      timer: null,
      resolve: null,
      reject: null,
    };
    const promise = new Promise((resolve, reject) => {
      entry.resolve = resolve;
      entry.reject = reject;
    });
    entry.timer = setTimeout(() => {
      if (entry.finished) return;
      entry.finished = true;
      clearTimeout(entry.timer);
      this.pending.delete(token);
      if (this.capture === capture) this.capture = null;
      const error = new GdbTimeoutError(`GDB 命令超过 ${Math.round(limit / 1000 * 10) / 10} 秒没有回应，已结束调试会话`);
      // 先发信号杀掉整个进程组（同步部分），再拒绝调用方；清理在后台收尾。
      this.kill().catch(() => {});
      entry.reject(error);
    }, limit);
    if (typeof entry.timer.unref === "function") entry.timer.unref();
    this.pending.set(token, entry);
    const line = `${token}${command}\n`;
    try {
      this.child.stdin.write(line, (error) => {
        if (error && !entry.finished) this.completeEntry(entry, { error: new GdbSessionError("写 GDB 命令失败") });
      });
    } catch {
      this.completeEntry(entry, { error: new GdbSessionError("写 GDB 命令失败") });
    }
    return promise;
  }

  /** 同步杀掉整组（引擎退出 / broker.closeSync 用，不等事件循环）。 */
  killSync() {
    this.closed = true;
    const child = this.child;
    this.failAll(new GdbSessionError("调试会话已经结束"));
    this.killInferiorSync();
    if (child && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // 进程组可能已经没了
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // 已经退出
      }
    }
    this.capture = null;
  }

  /** 杀掉 GDB 进程组、记录在案的目标 pid/进程组，并等 GDB 退出（幂等）。 */
  async kill() {
    const child = this.child;
    this.killSync();
    if (child && !this.processExited) {
      await Promise.race([this.exitPromise || Promise.resolve(), delay(2000)]);
    }
    if (child && !this.processExited) {
      try {
        child.kill("SIGKILL");
      } catch {
        // 尽力而为
      }
      await Promise.race([this.exitPromise || Promise.resolve(), delay(500)]);
    }
  }

  /** 测试 / 排查用：stderr 里 GDB 自己的报错（已截断）。 */
  stderrText() {
    return this.stderr + (this.stderrTruncated ? "\n…（stderr 已截断）" : "");
  }
}
