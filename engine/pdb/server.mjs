import { selectDebugRuntime, assertSessionRuntime, validateProgramArgs, validateToolInput } from "../debug-runtime.mjs";
import { resolveWorkspaceFile } from "../debug-target.mjs";
import { PDB_TOOL_DEFINITIONS, PDB_TOOLS } from "./protocol.mjs";

const TOOL_MAP = new Map(PDB_TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

class StaleEpochError extends Error {
  constructor(message = "调试会话已被 stop、restart 或更新的操作替换") {
    super(message);
    this.name = "StaleEpochError";
  }
}

/**
 * 每代理一个的 PDB 会话状态机：
 * - 单调 epoch：start / restart / stop / close / closeSync 同步递增；任何异步步骤在每次 await 后都必须通过
 *   assertEpoch（且会话类操作校验全局 session/config 仍是本地快照引用）才继续，杜绝跨代竞争与 await 后读 null。
 * - stop 同步递增 stopSeq 与 epoch、摘除当前会话，并 await 所有在它之前进入的 start/restart 任务收尾（这些任务的 finally
 *   会负责销毁未安装的新适配器）；stop#2 合并到同一 stopPromise 时也先递增 stopSeq。在 stop 屏障里排队的 start/restart 会记录
 *   入屏障前的 stopSeq，屏障后若 stopSeq 已变（说明 stop#2 在它之后到达）则 StaleEpochError 作废；只有最新 stop 之后新到的 start 才能启动。
 *   新会话的 adapterEpoch 不会落在旧 stop 的 < stopEpoch 残留清扫范围内。
 * - stop 不走 busy 队列；其它工具 busy 时立即返回提示，不无限排队。
 */
export function createPdbServer({
  workspace,
  availability,
  adapters,
  acquireSessionSlot,
  log = () => {},
  maxOutputTextBytes = 512 * 1024,
}) {
  if (typeof workspace !== "string" || !workspace) throw new Error("PDB 服务缺少可信工作区");
  let session = null;
  let config = null;
  let internal = null;
  let activeSlotRelease = null;
  const adapterEpoch = new WeakMap();
  const state = {
    closed: false,
    active: null,
    closePromise: null,
    sessions: new Set(),
    inflightStarts: new Set(),
    rawAdapterCreates: new Set(),
    closeReason: "",
    stopPromise: null,
    stopSeq: 0,
    epoch: 0,
  };
  const disposePromises = new WeakMap();

  const availabilityFn = () => (typeof availability === "function" ? availability() : availability);

  function assertEpoch(myEpoch) {
    if (state.closed) throw new StaleEpochError("PDB 服务已关闭");
    if (state.epoch !== myEpoch) throw new StaleEpochError();
  }

  function assertSessionCurrent(s, myEpoch) {
    assertEpoch(myEpoch);
    if (!s || session !== s || !config || !internal) throw new StaleEpochError();
  }

  async function assertAvailableRuntime(s, myEpoch) {
    assertSessionCurrent(s, myEpoch);
    const cfg = config;
    const states = await availabilityFn();
    assertSessionCurrent(s, myEpoch);
    assertSessionRuntime({ kind: "pdb", runtime: cfg.runtime.name, version: cfg.runtime.version }, states);
  }

  function disposeAdapter(target) {
    if (!target) return Promise.resolve();
    // 并发 dispose 复用在途 Promise，避免同时 close 两次；但完成后必须从 WeakMap 移除：
    // 若测试/适配器后续又把同一实例作为新会话返回，旧已 resolve 的 Promise 绝不能让它跳过从 state.sessions 删除
    // （否则 close() 的 while (state.sessions.size > 0) 会在已 resolve Promise 上空转死循环）。
    const existing = disposePromises.get(target);
    if (existing) return existing;
    const task = (async () => {
      try {
        if (typeof target.close === "function") await target.close();
        else if (typeof target.closeSync === "function") target.closeSync();
      } catch {
        // 收尾尽力而为
      } finally {
        state.sessions.delete(target);
      }
    })();
    disposePromises.set(target, task);
    task.finally(() => {
      if (disposePromises.get(target) === task) disposePromises.delete(target);
    }).catch(() => {});
    return task;
  }

  function releaseActiveSlot() {
    const release = activeSlotRelease;
    activeSlotRelease = null;
    if (release) release();
  }

  function detachSession(reasonForClose = "") {
    const current = session;
    session = null;
    config = null;
    internal = null;
    releaseActiveSlot();
    state.closeReason = ["", "restart", "user_stop"].includes(reasonForClose) ? "" : reasonForClose;
    return current;
  }

  /** 仅服务内部 start/restart 使用；myEpoch 由调用方在进入时同步递增并传入。 */
  async function startInternal(args, myEpoch) {
    assertEpoch(myEpoch);
    if (session) throw new Error("已有调试会话，请先 pdb_restart 或 pdb_stop");
    state.closeReason = "";
    const states = await availabilityFn();
    assertEpoch(myEpoch);
    if (session) throw new Error("已有调试会话，请先 pdb_restart 或 pdb_stop");
    const runtime = selectDebugRuntime("pdb", args.runtime, states);
    const target = resolveWorkspaceFile(workspace, args.path, ".py");
    const programArgs = validateProgramArgs(args.args || []);
    const adapter = adapters && Object.hasOwn(adapters, runtime.name) ? adapters[runtime.name] : null;
    if (typeof adapter !== "function") throw new Error(`运行时 ${runtime.name} 没有配置调试适配器`);

    const release = typeof acquireSessionSlot === "function" ? acquireSessionSlot() : null;
    let releaseOwnedBySession = false;
    let created = null;
    try {
      assertEpoch(myEpoch);
      const rawCreate = Promise.resolve().then(() => adapter({ workspace, target, args: programArgs }));
      state.rawAdapterCreates.add(rawCreate);
      rawCreate.then((made) => {
        // 若终端 close / closeSync 已经跑完而适配器此刻才生成出来，立刻就地销毁，不留孤儿。
        if (state.closed) {
          try { made?.closeSync?.(); } catch {}
          try { Promise.resolve(made?.close?.()).catch(() => {}); } catch {}
        }
      }).catch(() => {});
      rawCreate.finally(() => state.rawAdapterCreates.delete(rawCreate)).catch(() => {});

      created = await rawCreate;
      if (!created || typeof created.call !== "function") throw new Error("调试适配器未返回有效会话对象");
      state.sessions.add(created);
      adapterEpoch.set(created, myEpoch);
      assertEpoch(myEpoch);

      const ready = await created.call("state", {}, 10_000);
      assertEpoch(myEpoch);
      if (!ready || ready.state !== "ready") throw new Error(`PDB 未就绪：${ready?.state ?? "unknown"}`);
      assertEpoch(myEpoch);

      // 同步无 await 区间一次性安装；安装前一刻再核 epoch。
      session = created;
      config = { runtime, target, args: programArgs };
      internal = { rawPath: args.path, programArgs };
      activeSlotRelease = release;
      releaseOwnedBySession = true;
      return { runtime, target, args: programArgs, state: "ready" };
    } finally {
      if (!releaseOwnedBySession) {
        if (release) release();
        if (created) await disposeAdapter(created);
      }
    }
  }

  async function publicStart(args) {
    // stop 在途时进入的 start 不在 stop 的 pendingStarts 快照里：先等 stop 屏障再取新 epoch 启动。
    // 关键：进屏障前记录 stopSeq；若排队期间又到达 stop#2（即便 stop#2 合并复用了同一 stopPromise），
    // stopSeq 会递增，屏障后本次排队 start 必须 StaleEpochError 作废，不能在两个 stop 都返回后再启动新会话。
    // 只有最新一次 stop 之后才进入的 start（其 startStopSeq == 当前 stopSeq）才在屏障后放行。
    const startStopSeq = state.stopSeq;
    while (state.stopPromise) {
      const barrier = state.stopPromise;
      try { await barrier; } catch { /* stopSession 不抛，防御性兜底 */ }
    }
    if (state.closed || state.stopSeq !== startStopSeq) {
      throw new StaleEpochError(state.closed ? "PDB 服务已关闭" : "调试会话已被更新的 stop 取消");
    }
    const myEpoch = ++state.epoch;
    return startInternal(args, myEpoch);
  }

  async function restart() {
    const restartStopSeq = state.stopSeq;
    if (state.stopPromise) {
      try { await state.stopPromise; } catch { /* 同上 */ }
    }
    if (state.closed || state.stopSeq !== restartStopSeq) {
      throw new StaleEpochError(state.closed ? "PDB 服务已关闭" : "调试会话已被更新的 stop 取消");
    }
    // 进入即作废旧会话的在途 resume 和其它旧 start；stop 若随后进入会再递增 epoch 取消本次 restart。
    const myEpoch = ++state.epoch;
    if (state.closed) throw new StaleEpochError("PDB 服务已关闭");
    if (!session || !config || !internal) throw new Error("还没有调试会话，请先 pdb_start");
    const s0 = session;
    const cfg0 = config;
    const int0 = internal;
    await assertAvailableRuntime(s0, myEpoch);
    const points = await s0.call("breakpoint_list", {}, 15_000);
    assertSessionCurrent(s0, myEpoch);

    // 先用旧快照在关闭旧会话前预检目标与运行时（失败不白杀旧会话）。
    const target = resolveWorkspaceFile(workspace, int0.rawPath, ".py");
    const states = await availabilityFn();
    assertSessionCurrent(s0, myEpoch);
    const runtime = selectDebugRuntime("pdb", cfg0.runtime.name, states);

    const detached = detachSession("restart");
    state.closeReason = "";
    await disposeAdapter(detached || s0);
    assertEpoch(myEpoch);

    const started = await startInternal({ runtime: runtime.name, path: target, args: int0.programArgs }, myEpoch);
    assertEpoch(myEpoch);
    const errors = [];
    const replayed = [];
    for (const point of Array.isArray(points) ? points : []) {
      assertEpoch(myEpoch);
      const active = session;
      try {
        const added = await active.call("break", { path: point.file, line: point.line }, 15_000);
        assertSessionCurrent(active, myEpoch);
        replayed.push(added);
      } catch (error) {
        assertEpoch(myEpoch);
        assertSessionCurrent(active, myEpoch);
        errors.push({ file: point.file, line: point.line, error: error && error.message ? String(error.message) : String(error) });
      }
    }
    return {
      ...started,
      breakpoints: replayed,
      ...(errors.length ? { breakpointReplayErrors: errors } : {}),
    };
  }

  async function resume(action, args) {
    const s = session;
    const myEpoch = state.epoch;
    if (!s || !config || !internal) throw new Error("还没有调试会话，请先 pdb_start");
    await assertAvailableRuntime(s, myEpoch);
    const timeoutMs = args.timeoutMs === undefined ? 60_000 : args.timeoutMs;
    assertSessionCurrent(s, myEpoch);
    s.events = s.events.filter((event) => event.kind !== "stopped" && event.kind !== "exited");
    await s.call(action, {}, 30_000);
    assertSessionCurrent(s, myEpoch);
    const event = await s.waitEvent("any", (item) => item.kind === "stopped" || item.kind === "exited", timeoutMs);
    assertSessionCurrent(s, myEpoch);
    return event;
  }

  function stopSession(reason = "user_stop") {
    // 单调 stopSeq：每次 stopSession（含合并复用 stopPromise 的分支）都必须先递增，同时递增 epoch。
    // 合并分支以前不动 epoch/stopSeq，会让「stop#1(慢) → 排队 start S1 → stop#2」里 S1 在两个 stop 返回后继续启动。
    state.stopSeq += 1;
    state.epoch += 1;
    // 并发/重复 stop 合并到同一轮收尾：不会互相重复 close，也不会先到的 stop 在慢 dispose 时被后到的 start 穿插。
    if (state.stopPromise) return state.stopPromise;
    const stopEpoch = state.epoch;
    // 只等在途 start/restart（它们可能装入新会话）；不把自己已 detach 的旧会话上挂起的 continue/locals RPC 算作 stop 的前置条件
    // （旧适配器并发 close 会使其 RPC 失败退出，而它们的 assertSessionCurrent 会挡住任何后续状态读写）。
    const pendingStarts = [...state.inflightStarts];
    const detached = detachSession(reason === "user_stop" ? "user_stop" : reason);
    // 同步释放操作占位：旧 continue/state 任务即使稍后才 settle，其 finally 里的 state.active === task 也不会误清新任务的占位。
    state.active = null;
    state.closeReason = "";

    const task = (async () => {
      try {
        const closeCurrent = detached ? disposeAdapter(detached) : Promise.resolve();
        // 等所有旧代 start/restart 任务彻底退出（它们的 finally 已销毁各自未安装的适配器），再按 adapterEpoch 扫旧代残留。
        // 在 stop 返回之前不会放行新的 start/restart（见 publicStart / restart 的 stopPromise 屏障），
        // 因此 adapterEpoch >= stopEpoch 的新会话也不会在 stop 收尾期间诞生并被误杀。
        await Promise.allSettled([closeCurrent, ...pendingStarts]);
        const staleLeftovers = [...state.sessions].filter((item) => {
          const createdEpoch = adapterEpoch.get(item);
          return typeof createdEpoch !== "number" || createdEpoch < stopEpoch;
        });
        if (staleLeftovers.length > 0) {
          await Promise.allSettled(staleLeftovers.map((item) => disposeAdapter(item)));
        }
        return { state: "exited", stopped: true };
      } finally {
        if (state.stopPromise === task) state.stopPromise = null;
      }
    })();
    state.stopPromise = task;
    return task;
  }

  async function invoke(name, args) {
    if (name === "pdb_start") return publicStart(args);
    if (name === "pdb_stop") return stopSession("user_stop");
    if (name === "pdb_restart") return restart();

    const s = session;
    const myEpoch = state.epoch;
    await assertAvailableRuntime(s, myEpoch);
    const cfg = config; // 本地快照，await 后不读可能已置 null 的全局 config

    if (name === "pdb_continue" || name === "pdb_step" || name === "pdb_next" || name === "pdb_finish") {
      return resume(name.slice(4), args);
    }
    if (name === "pdb_break") {
      const path = resolveWorkspaceFile(workspace, args.path, ".py");
      assertSessionCurrent(s, myEpoch);
      return s.call("break", { path, line: args.line }, 15_000);
    }
    if (name === "pdb_breakpoint_list") return s.call("breakpoint_list", {}, 15_000);
    if (name === "pdb_breakpoint_delete") return s.call("breakpoint_delete", { id: args.id }, 15_000);
    if (name === "pdb_backtrace") return s.call("backtrace", {}, 30_000);
    if (name === "pdb_locals") {
      const callArgs = args.frame === undefined ? {} : { frame: args.frame };
      return s.call("locals", callArgs, 30_000);
    }
    if (name === "pdb_print") {
      const callArgs = { expression: args.expression, ...(args.frame === undefined ? {} : { frame: args.frame }) };
      return s.call("print", callArgs, 30_000);
    }
    if (name === "pdb_source") {
      const path = resolveWorkspaceFile(workspace, args.path, ".py");
      assertSessionCurrent(s, myEpoch);
      return s.call("source", { path, line: args.line, context: args.context }, 15_000);
    }
    if (name === "pdb_output") {
      return s.readOutput();
    }
    if (name === "pdb_state") {
      const current = await s.call("state", {}, 15_000);
      assertSessionCurrent(s, myEpoch);
      return { runtime: cfg.runtime, target: cfg.target, args: cfg.args, ...current };
    }
    throw new Error(`未知 PDB 工具 ${name}`);
  }

  function formatOutcome(result) {
    let text = JSON.stringify(result, null, 2);
    if (Buffer.byteLength(text, "utf8") > maxOutputTextBytes) {
      const budgetChars = Math.max(1024, Math.floor(maxOutputTextBytes / 4));
      text = JSON.stringify({
        truncated: true,
        note: `结果超过单次输出上限（${maxOutputTextBytes} 字节），已截断展示；调试会话仍然保留`,
        preview: text.slice(0, budgetChars),
      }, null, 2);
    }
    return text;
  }

  return {
    name: "zcode_pdb",
    version: "1.0.0",
    tools: PDB_TOOL_DEFINITIONS,
    toolNames: PDB_TOOLS,
    isClosed() {
      return state.closed;
    },
    hasSession() {
      return Boolean(session);
    },
    /** 测试/排查用：当前代数号。 */
    epoch() {
      return state.epoch;
    },
    rssKb(procRoot) {
      const current = session;
      if (!current || typeof current.rssKb !== "function") return null;
      try {
        return current.rssKb(procRoot);
      } catch {
        return null;
      }
    },
    async callTool(name, args = {}) {
      if (state.closed) return { text: "PDB 服务已关闭", isError: true };
      if (!PDB_TOOLS.includes(name)) return { text: `没有这个工具：${name}`, isError: true };
      if (name !== "pdb_stop" && state.active) {
        return { text: "上一条 PDB 操作还在进行中；请等它返回，或先调用 pdb_stop 立即结束会话", isError: true };
      }
      let task = null;
      task = (async () => {
        try {
          const checked = validateToolInput(TOOL_MAP.get(name).inputSchema, args);
          const result = await invoke(name, checked);
          return { text: formatOutcome(result), isError: false };
        } catch (error) {
          const message = error && error.message ? String(error.message) : String(error);
          if (!(error instanceof StaleEpochError)) log(`pdb tool ${name}: ${message}`);
          const suffix = state.closeReason ? `（会话结束原因：${state.closeReason}）` : "";
          return { text: `${message}${suffix}`, isError: true };
        } finally {
          if (name !== "pdb_stop" && name !== "jdb_stop" && state.active === task) state.active = null;
        }
      })();
      if (name !== "pdb_stop") {
        state.active = task;
        task.finally(() => {
          if (state.active === task) state.active = null;
        }).catch(() => {});
      }
      if (name === "pdb_start" || name === "pdb_restart") {
        // 同步注册（在任何 await 让出之前）：stop 一进入就能拿到完整旧代任务快照。
        state.inflightStarts.add(task);
        task.finally(() => state.inflightStarts.delete(task)).catch(() => {});
      }
      return task;
    },
    closeSync(reason = "PDB 服务已关闭") {
      state.closed = true;
      state.epoch += 1;
      const current = detachSession();
      if (reason) state.closeReason = reason;
      const all = new Set(state.sessions);
      if (current) all.add(current);
      for (const item of all) {
        try {
          if (typeof item.closeSync === "function") item.closeSync(reason);
          else if (typeof item.killSync === "function") item.killSync(reason);
          else Promise.resolve(item.close?.(reason)).catch(() => {});
        } catch {
          // 退出路径尽力而为
        }
      }
      state.sessions.clear();
      // 尚未完成的 adapter() 创建 promise：一旦 resolve 发现 state.closed，立即 closeSync（见 startInternal 观察者）。
    },
    async close(reason = "PDB 服务已关闭") {
      if (state.closePromise) return state.closePromise;
      state.closed = true;
      state.epoch += 1;
      if (reason) state.closeReason = reason;
      state.closePromise = (async () => {
        const current = detachSession(reason);
        const first = new Set(state.sessions);
        if (current) first.add(current);
        await Promise.allSettled([...first].map((item) => disposeAdapter(item)));
        // 等所有在途 start/restart 任务退出（它们的 finally 已销毁 created），并兜底关 raw adapter 创建 promise。
        await Promise.allSettled([...state.inflightStarts]);
        await Promise.allSettled([...state.rawAdapterCreates]);
        while (state.sessions.size > 0) {
          await Promise.allSettled([...state.sessions].map((item) => disposeAdapter(item)));
        }
        releaseActiveSlot();
      })();
      return state.closePromise;
    },
  };
}
