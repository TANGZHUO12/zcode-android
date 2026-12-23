import { connect } from "node:net";
import { randomUUID } from "node:crypto";
import { ByteRing } from "../debug-session.mjs";
import { attachBoundedLineReader } from "../debug-session.mjs";

/**
 * 内置 Python 桥的调试客户端（运行在引擎 broker 所在进程里，不在模型侧代理进程里）。
 * 普通 python_run 走另一个独立 worker，不共享解释器。
 */
export class BuiltinPdbSession {
  constructor(port, token, { maxOutputBytes = 64 * 1024 } = {}) {
    this.port = port;
    this.token = token;
    this.pending = new Map();
    this.events = [];
    this.waiters = [];
    this.outRing = new ByteRing(maxOutputBytes);
    this.errRing = new ByteRing(maxOutputBytes);
    this.closed = false;
    this.closeStarted = false;
    this.closePromise = null;
    this.closeReason = "";
    this.lastExit = null;

    this.socket = connect({ host: "127.0.0.1", port });
    this.socket.setEncoding("utf8");
    this.socket.setNoDelay(true);

    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.closeSync("连接内置 Python 调试桥超时");
        reject(new Error("连接内置 Python 调试桥超时（未收到 welcome）"));
      }, 10_000);
      if (typeof timer.unref === "function") timer.unref();
      const fail = (error) => {
        clearTimeout(timer);
        this.token = "";
        reject(error);
      };
      this._readyResolve = () => { clearTimeout(timer); resolve(); };
      this._readyReject = fail;
      this.socket.once("connect", () => {
        this.socket.write(`${JSON.stringify({ kind: "hello", role: "debug-mcp", token })}\n`);
        // hello 发出后即不再保留 token 字段引用（仅一次性握手使用）。
        this.token = "";
      });
      this.socket.once("error", fail);
      this.socket.once("close", () => fail(new Error("连接内置 Python 调试桥时被关闭")));
    });
    this.ready.catch(() => {});

    attachBoundedLineReader(this.socket, {
      maxLineBytes: 4 * 1024 * 1024,
      onLine: (line) => {
        if (!line.trim()) return;
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (!message || typeof message !== "object") return;
        if (message.kind === "welcome") {
          if (this._readyResolve) {
            const resolveReady = this._readyResolve;
            this._readyResolve = null;
            resolveReady();
          }
          return;
        }
        if (message.kind === "event" && typeof message.event === "string") {
          this.onEvent({ ...message, kind: message.event });
          return;
        }
        if (message.kind === "result") {
          const key = String(message.id);
          const pending = this.pending.get(key);
          if (!pending) return;
          this.pending.delete(key);
          clearTimeout(pending.timer);
          if (message.ok) pending.resolve(message.result);
          else {
            const raw = message.error;
            const text = raw && typeof raw === "object" && typeof raw.message === "string" ? raw.message : String(raw ?? "内置 PDB 调用失败");
            const err = new Error(text.slice(0, 4096));
            err.code = raw && typeof raw === "object" && typeof raw.code === "string" ? raw.code : undefined;
            pending.reject(err);
          }
        }
      },
      onOversize: () => {
        // 桥协议行超限只拒绝在途命令并结束本连接，不去影响普通 python worker。
        this.failAll(new Error("内置 Python 调试桥返回了超大控制消息，本会话连接已关闭"));
        this.closeSync("oversize bridge message");
      },
    });
    this.socket.on("error", (error) => {
      this.failAll(error);
      this.closeSync("socket error");
    });
    this.socket.on("close", () => {
      this.token = "";
      this.closeReason = this.closeReason || "内置 Python 调试桥连接已断开";
      this.failAll(new Error(this.closeReason));
      this.closed = true;
    });
  }

  onEvent(message) {
    // 与外置 JsonChild 的 exit 形状一致：{ code, signal }（signal 无则 null）。
    if (message.kind === "exited") {
      this.lastExit = {
        code: message.code !== undefined ? message.code : null,
        signal: message.signal !== undefined && message.signal !== null ? message.signal : null,
      };
    }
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
      if (this.events.length > 256) this.events.shift();
    }
  }

  pushEvent(message) {
    this.onEvent(message);
  }

  failAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.waiters = [];
  }

  async call(action, args = {}, timeoutMs = 60_000) {
    await this.ready;
    if (this.closed) throw new Error(this.closeReason || "内置 PDB 会话已关闭");
    const id = `pdb-${randomUUID()}`;
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 60_000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`内置 PDB 的 ${action} 超过 ${Math.round(timeout / 1000)} 秒没有结果`));
      }, timeout);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.write(`${JSON.stringify({ kind: "cmd", id, tool: "pdb_debug", args: { ...args, action } })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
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
    if (this.closed) return Promise.reject(new Error(this.closeReason || "内置 PDB 会话已关闭，等待不到事件"));
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 60_000;
    return new Promise((resolve, reject) => {
      const item = { kind, predicate, resolve, reject, timer: null };
      item.timer = setTimeout(() => {
        const at = this.waiters.indexOf(item);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error(`等待 ${kind} 超过 ${Math.round(timeout / 1000)} 秒（调试目标未因此被杀，可查 state/output 或 stop）`));
      }, timeout);
      if (typeof item.timer.unref === "function") item.timer.unref();
      this.waiters.push(item);
    });
  }

  output() {
    return { stdout: this.outRing.text(), stderr: this.errRing.text() };
  }

  async readOutput() {
    if (this.closed) {
      return { stdout: "", stderr: "", droppedStdoutBytes: 0, droppedStderrBytes: 0, truncated: false, exit: this.lastExit || null };
    }
    const result = await this.call("output", {}, 30_000);
    // driver.read_output 只返回输出流字段、不带 state；不能拿 result.state 判退出。
    // 在 output 之后查询一次 state（同一桥/worker 顺序处理，状态不早于这次 output 拉取点），
    // 与外置 JsonChild.readOutput 的 exit 语义对齐：目标未退出为 null，已退出为 { code, signal }。
    let stateResult = null;
    if (!result || result.state !== "exited") {
      try {
        stateResult = await this.call("state", {}, 30_000);
      } catch {
        stateResult = null; // 桥在拉完 output 后断开：退回已收到的 lastExit
      }
    }
    const exited = result?.state === "exited" || stateResult?.state === "exited" || this.lastExit !== null;
    if (exited && !this.lastExit) {
      const raw = result?.exit || stateResult?.exit || {};
      this.lastExit = {
        code: raw.code !== undefined ? raw.code : null,
        signal: raw.signal !== undefined && raw.signal !== null ? raw.signal : null,
      };
    }
    return {
      stdout: typeof result?.stdout === "string" ? result.stdout : "",
      stderr: typeof result?.stderr === "string" ? result.stderr : "",
      droppedStdoutBytes: Number(result?.droppedStdoutBytes || 0),
      droppedStderrBytes: Number(result?.droppedStderrBytes || 0),
      truncated: Boolean(result?.truncated),
      exit: exited ? (this.lastExit || { code: result?.exit?.code ?? null, signal: null }) : null,
    };
  }

  rssKb() {
    // 内置调试 worker 是 :python 服务下的独立子进程，进程内自带 RSS 看门狗（默认约 1 GiB）与空闲退出。
    return null;
  }

  childPids() {
    return [];
  }

  /** 并发/重复 close 必须返回同一个 Promise；第二个调用者也等到 stop 与 socket 回收真正完成。 */
  close(reason = "") {
    if (this.closePromise) return this.closePromise;
    this.closeStarted = true;
    this.closeReason = reason || this.closeReason || "调试会话已关闭";
    this.closePromise = (async () => {
      try {
        if (!this.closed) await this.call("stop", {}, 4_000);
      } catch {
        // worker 已退出或超时：直接断本连接，桥端会回收 worker 进程
      } finally {
        this.closed = true;
        this.token = "";
        this.failAll(new Error(this.closeReason));
        try { this.socket.destroy(); } catch { /* 忽略 */ }
      }
    })();
    return this.closePromise;
  }

  closeSync(reason = "调试会话已同步关闭") {
    this.closeStarted = true;
    this.closed = true;
    this.token = "";
    this.closeReason = reason || this.closeReason;
    this.failAll(new Error(this.closeReason));
    try { this.socket.destroy(); } catch { /* 忽略 */ }
    if (!this.closePromise) this.closePromise = Promise.resolve();
  }

  killSync() {
    this.closeSync();
  }
}

export async function startBuiltinPdb({ port, token, workspace, target, args, startTimeoutMs = 30_000 }) {
  if (!Number.isInteger(port) || port <= 0 || !token) throw new Error("内置 Python 调试桥地址或令牌未就绪");
  if (typeof workspace !== "string" || !workspace.startsWith("/")) throw new Error("内置 Python 调试缺少 broker 验证的工作区");
  const session = new BuiltinPdbSession(port, token);
  try {
    await session.call("start", { workspace, target, args }, startTimeoutMs);
    return session;
  } catch (error) {
    session.closeSync("内置调试启动失败");
    throw error;
  }
}
