import {
  selectDebugRuntime, assertSessionRuntime, validateMainClass, validateProgramArgs, validateToolInput, readClassHeaderMajor,
} from "../debug-runtime.mjs";
import { resolveClassPathEntries, mainClassFile } from "../debug-target.mjs";
import { JDB_TOOL_DEFINITIONS, JDB_TOOLS } from "./protocol.mjs";

const TOOL_MAP = new Map(JDB_TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

class StaleEpochError extends Error {
  constructor(message = "调试会话已被 stop、restart 或更新的操作替换") {
    super(message);
    this.name = "StaleEpochError";
  }
}

export function createJdbServer({
  workspace,
  availability,
  dependencyRoots = {},
  adapters,
  acquireSessionSlot,
  log = () => {},
  maxOutputTextBytes = 512 * 1024,
}) {
  if (typeof workspace !== "string" || !workspace) throw new Error("JDB 服务缺少可信工作区");
  let session = null;
  let config = null;
  let internal = null;
  let activeSlotRelease = null;
  const adapterEpoch = new WeakMap();
  const state = {
    closed: false,
    active: null,
    closePromise: null,
    stopPromise: null,
    sessions: new Set(),
    inflightStarts: new Set(),
    rawAdapterCreates: new Set(),
    closeReason: "",
    epoch: 0,
  };

  const availabilityFn = () => (typeof availability === "function" ? availability() : availability);
  const rootsFn = (runtimeName) => (typeof dependencyRoots === "function" ? dependencyRoots(runtimeName) : (dependencyRoots?.[runtimeName] || []));

  function assertEpoch(myEpoch) {
    if (state.closed) throw new StaleEpochError("JDB 服务已关闭");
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
    assertSessionRuntime({ kind: "jdb", runtime: cfg.runtime.name, version: cfg.runtime.version }, states);
  }

  function validateClasspathAndMain(rawEntries, mainClassRaw, runtimeName) {
    const mainClass = validateMainClass(mainClassRaw);
    const roots = rootsFn(runtimeName);
    const classPath = resolveClassPathEntries(workspace, rawEntries, Array.isArray(roots) ? roots : []);
    const mainFile = mainClassFile(classPath, mainClass);
    // P2：只读前 10 字节并先核文件大小上限（O_NOFOLLOW），不 readFileSync 整读 .class。
    const classMajor = readClassHeaderMajor(mainFile, runtimeName);
    return { mainClass, classPath, mainFile, classMajor };
  }

  async function disposeAdapter(target) {
    if (!target) return;
    try {
      if (typeof target.close === "function") await target.close();
      else if (typeof target.closeSync === "function") target.closeSync();
    } catch {
      // 尽力回收
    }
    state.sessions.delete(target);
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

  async function startInternal(args, myEpoch) {
    assertEpoch(myEpoch);
    if (state.stopPromise) throw new Error("调试会话正在停止（jdb_stop 尚未返回），拒绝启动，请待 stop 完成后重试");
    if (session) throw new Error("已有调试会话，请先 jdb_restart 或 jdb_stop");
    state.closeReason = "";
    const states = await availabilityFn();
    assertEpoch(myEpoch);
    if (session) throw new Error("已有调试会话，请先 jdb_restart 或 jdb_stop");
    const runtime = selectDebugRuntime("jdb", args.runtime, states);
    const { mainClass, classPath, mainFile, classMajor } = validateClasspathAndMain(args.classPath, args.mainClass, runtime.name);
    const programArgs = validateProgramArgs(args.args || []);
    const adapter = adapters && Object.hasOwn(adapters, runtime.name) ? adapters[runtime.name] : null;
    if (typeof adapter !== "function") throw new Error(`运行时 ${runtime.name} 没有配置 JDI 适配器`);

    const release = typeof acquireSessionSlot === "function" ? acquireSessionSlot() : null;
    let releaseOwnedBySession = false;
    let created = null;
    try {
      assertEpoch(myEpoch);
      const rawCreate = Promise.resolve().then(() => adapter({ workspace, classPath, mainClass, args: programArgs }));
      state.rawAdapterCreates.add(rawCreate);
      rawCreate.then((made) => {
        if (state.closed) {
          try { made?.closeSync?.(); } catch {}
          try { Promise.resolve(made?.close?.()).catch(() => {}); } catch {}
        }
      }).catch(() => {});
      rawCreate.finally(() => state.rawAdapterCreates.delete(rawCreate)).catch(() => {});

      created = await rawCreate;
      state.sessions.add(created);
      adapterEpoch.set(created, myEpoch);
      assertEpoch(myEpoch);

      const st = await created.call("state", {}, 10_000);
      assertEpoch(myEpoch);
      if (state.stopPromise) throw new StaleEpochError("调试会话正在停止（stop 尚未完成）");
      if (!st || st.state !== "ready") throw new Error(`JDI 目标未处于 ready（实际 ${st?.state ?? "unknown"}）`);
      assertEpoch(myEpoch);

      session = created;
      config = { runtime, mainClass, classPath, args: programArgs, classMajor, mainFile };
      internal = { rawClassPath: [...args.classPath], rawMainClass: args.mainClass, programArgs };
      activeSlotRelease = release;
      releaseOwnedBySession = true;
      return { ...config, state: "ready" };
    } finally {
      if (!releaseOwnedBySession) {
        if (release) release();
        if (created) await disposeAdapter(created);
      }
    }
  }

  async function publicStart(args) {
    if (state.stopPromise) throw new Error("调试会话正在停止（jdb_stop 尚未返回），本次 start 未执行");
    const myEpoch = ++state.epoch;
    return startInternal(args, myEpoch);
  }

  async function restart() {
    if (state.stopPromise) throw new Error("调试会话正在停止（jdb_stop 尚未返回），本次 restart 未执行");
    const myEpoch = ++state.epoch;
    if (!session || !config || !internal) throw new Error("还没有调试会话，请先 jdb_start");
    const s0 = session;
    const cfg0 = config;
    const int0 = internal;
    await assertAvailableRuntime(s0, myEpoch);
    const points = await s0.call("breakpoint_list", {}, 15_000);
    assertSessionCurrent(s0, myEpoch);

    const runtimeName = cfg0.runtime.name;
    validateClasspathAndMain(int0.rawClassPath, int0.rawMainClass, runtimeName);
    const jStates = await availabilityFn();
    assertSessionCurrent(s0, myEpoch);
    selectDebugRuntime("jdb", runtimeName, jStates);
    assertSessionCurrent(s0, myEpoch);

    const detached = detachSession("restart");
    state.closeReason = "";
    await disposeAdapter(detached || s0);
    assertEpoch(myEpoch);

    const started = await startInternal({
      runtime: runtimeName,
      mainClass: int0.rawMainClass,
      classPath: int0.rawClassPath,
      args: int0.programArgs,
    }, myEpoch);
    assertEpoch(myEpoch);
    const replayed = [];
    const errors = [];
    for (const point of Array.isArray(points) ? points : []) {
      assertEpoch(myEpoch);
      const active = session;
      try {
        const added = await active.call("break", { className: point.className, line: point.line }, 15_000);
        assertSessionCurrent(active, myEpoch);
        replayed.push(added);
      } catch (error) {
        assertEpoch(myEpoch);
        assertSessionCurrent(active, myEpoch);
        errors.push({ className: point.className, line: point.line, error: error && error.message ? String(error.message) : String(error) });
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
    if (!s || !config || !internal) throw new Error("还没有调试会话，请先 jdb_start");
    await assertAvailableRuntime(s, myEpoch);
    const timeoutMs = args.timeoutMs === undefined ? 60_000 : args.timeoutMs;
    assertSessionCurrent(s, myEpoch);
    s.events = s.events.filter((event) => event.kind !== "stopped" && event.kind !== "exited" && event.kind !== "breakpointFailed");
    await s.call(action, {}, 30_000);
    assertSessionCurrent(s, myEpoch);
    const warnings = [];
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`等待 ${action} 超过 ${Math.round(timeoutMs / 1000)} 秒（目标 JVM 未因此被杀，可查 jdb_state/jdb_output 或 jdb_stop）${warnings.length ? `；期间断点告警：${JSON.stringify(warnings)}` : ""}`);
      }
      const event = await s.waitEvent(
        "any",
        (item) => item.kind === "stopped" || item.kind === "exited" || item.kind === "breakpointFailed",
        remaining,
      );
      assertSessionCurrent(s, myEpoch);
      if (event.kind === "breakpointFailed") {
        warnings.push({
          id: event.id ?? null,
          className: event.className ?? null,
          line: event.line ?? null,
          error: String(event.error || "断点无效").slice(0, 512),
        });
        continue;
      }
      return warnings.length ? { ...event, breakpointWarnings: warnings } : event;
    }
  }

  function stopSession(reason = "user_stop") {
    // 缓存同一 stopPromise：并发重复 stop 共享同一收尾过程；在 stop 未返回前 state.stopPromise 恒非 null，
    // 所有 start/restart 同步被拒（见 callTool 与 publicStart/restart/startInternal 多重防线），绝不交错返回误导性的 ready 成功。
    if (state.stopPromise) return state.stopPromise;
    const stopEpoch = ++state.epoch;
    const pendingStarts = [...state.inflightStarts];
    const detached = detachSession(reason === "user_stop" ? "user_stop" : reason);
    state.active = null;
    state.closeReason = "";

    state.stopPromise = (async () => {
      try {
        await Promise.allSettled([detached ? disposeAdapter(detached) : Promise.resolve(), ...pendingStarts]);
        // 保留 adapterEpoch 防误杀：只清理本次 stop 之前创建的适配器，绝不碰更新代际的适配器。
        const staleLeftovers = [...state.sessions].filter((item) => {
          const createdEpoch = adapterEpoch.get(item);
          return typeof createdEpoch !== "number" || createdEpoch < stopEpoch;
        });
        if (staleLeftovers.length > 0) {
          await Promise.allSettled(staleLeftovers.map((item) => disposeAdapter(item)));
        }
        return { state: "exited", stopped: true };
      } finally {
        state.stopPromise = null;
      }
    })();
    state.stopPromise.catch(() => {});
    return state.stopPromise;
  }

  async function invoke(name, args) {
    if (name === "jdb_start") return publicStart(args);
    if (name === "jdb_stop") return stopSession("user_stop");
    if (name === "jdb_restart") return restart();

    const s = session;
    const myEpoch = state.epoch;
    await assertAvailableRuntime(s, myEpoch);
    const cfg = config;

    if (name === "jdb_continue" || name === "jdb_step" || name === "jdb_next" || name === "jdb_finish") {
      return resume(name.slice(4), args);
    }
    if (name === "jdb_break") return s.call("break", { className: args.className, line: args.line }, 20_000);
    if (name === "jdb_breakpoint_list") return s.call("breakpoint_list", {}, 15_000);
    if (name === "jdb_breakpoint_delete") return s.call("breakpoint_delete", { id: args.id }, 15_000);
    if (name === "jdb_backtrace") return s.call("backtrace", {}, 30_000);
    if (name === "jdb_locals") return s.call("locals", {}, 30_000);
    if (name === "jdb_print") return s.call("print", { expression: args.expression }, 30_000);
    if (name === "jdb_threads") return s.call("threads", {}, 30_000);
    if (name === "jdb_output") return s.readOutput();
    if (name === "jdb_state") {
      const current = await s.call("state", {}, 15_000);
      assertSessionCurrent(s, myEpoch);
      return { runtime: cfg.runtime, mainClass: cfg.mainClass, classPath: cfg.classPath, args: cfg.args, ...current, classMajor: cfg.classMajor };
    }
    throw new Error(`未知 JDB 工具 ${name}`);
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
    name: "zcode_jdb",
    version: "1.0.0",
    tools: JDB_TOOL_DEFINITIONS,
    toolNames: JDB_TOOLS,
    isClosed() {
      return state.closed;
    },
    hasSession() {
      return Boolean(session);
    },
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
      if (state.closed) return { text: "JDB 服务已关闭", isError: true };
      if (!JDB_TOOLS.includes(name)) return { text: `没有这个工具：${name}`, isError: true };
      if ((name === "jdb_start" || name === "jdb_restart") && state.stopPromise) {
        return { text: "调试会话正在停止（jdb_stop 尚未返回），本次 start/restart 未执行；请待 jdb_stop 完成后重试", isError: true };
      }
      if (name !== "jdb_stop" && state.active) {
        return { text: "上一条 JDB 操作还在进行中；请等它返回，或先调用 jdb_stop 立即结束会话", isError: true };
      }
      let task = null;
      task = (async () => {
        try {
          const checked = validateToolInput(TOOL_MAP.get(name).inputSchema, args);
          const result = await invoke(name, checked);
          return { text: formatOutcome(result), isError: false };
        } catch (error) {
          const message = error && error.message ? String(error.message) : String(error);
          if (!(error instanceof StaleEpochError)) log(`jdb tool ${name}: ${message}`);
          const suffix = state.closeReason ? `（会话结束原因：${state.closeReason}）` : "";
          return { text: `${message}${suffix}`, isError: true };
        } finally {
          if (name !== "pdb_stop" && name !== "jdb_stop" && state.active === task) state.active = null;
        }
      })();
      if (name !== "jdb_stop") {
        state.active = task;
        task.finally(() => {
          if (state.active === task) state.active = null;
        }).catch(() => {});
      }
      if (name === "jdb_start" || name === "jdb_restart") {
        state.inflightStarts.add(task);
        task.finally(() => state.inflightStarts.delete(task)).catch(() => {});
      }
      return task;
    },
    closeSync(reason = "JDB 服务已关闭") {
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
    },
    async close(reason = "JDB 服务已关闭") {
      if (state.closePromise) return state.closePromise;
      state.closed = true;
      state.epoch += 1;
      if (reason) state.closeReason = reason;
      state.closePromise = (async () => {
        const current = detachSession(reason);
        const first = new Set(state.sessions);
        if (current) first.add(current);
        await Promise.allSettled([...first].map((item) => disposeAdapter(item)));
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
