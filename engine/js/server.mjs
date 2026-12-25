// zcode_js 会话状态机（参考 pdb/server.mjs）：
// - 单调 epoch + stopSeq + stopPromise + pauseSeq：start/restart/stop/close/closeSync 同步递增 epoch；
//   每个 await 后 assertEpoch / assertSessionCurrent；stop 合并复用 stopPromise 也先递增 stopSeq 与 epoch。
// - stop 绕过 busy 队列，同步 SIGKILL 已保存 pgid，并等在途旧代 start/restart 收尾（其 finally 销毁半成品）。
// - 所有会话安装与清理都在当前 MCP 进程内完成，无独立 HTTP broker、无 config.json broker token。
import { closeSync as fsCloseSync, constants as fsConstants, fstatSync, openSync, readSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validateToolInput } from "../debug-runtime.mjs";
import { JS_LIMITS, JS_SERVER_NAME, JS_SERVER_VERSION, JS_TOOLS, JS_TOOL_DEFINITIONS } from "./protocol.mjs";
import { resolveJsStartSpec, resolveJsWorkspaceScript } from "./entry.mjs";
import { createJsTargetSession } from "./session.mjs";
import { snapshotExpectedOutput, evaluateVerifyGate, runDocVerifyChild, combineVerifyOutcome } from "./doc-verify.mjs";

const THIS_JS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ENGINE_DIR = dirname(THIS_JS_DIR);

const TOOL_MAP = new Map(JS_TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

export class JsStaleEpochError extends Error {
  constructor(message = "JS 调试会话已被 stop、restart 或更新的操作替换") {
    super(message);
    this.name = "StaleEpochError";
  }
}

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertInitialBreakpointsArray(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > JS_LIMITS.maxBreakpoints) {
    throw new Error(`breakpoints 必须是最多 ${JS_LIMITS.maxBreakpoints} 项的数组`);
  }
  return list.map((item, index) => {
    if (!plainObject(item)) throw new Error(`breakpoints[${index}] 必须是普通对象`);
    for (const k of Object.keys(item)) {
      if (k !== "path" && k !== "line") throw new Error(`breakpoints[${index}] 含未知字段 ${String(k).slice(0, 32)}`);
    }
    if (typeof item.path !== "string" || !item.path) throw new Error(`breakpoints[${index}].path 必须是非空字符串`);
    if (!Number.isSafeInteger(item.line) || item.line < 1 || item.line > 2147483646) {
      throw new Error(`breakpoints[${index}].line 必须是 1–2147483646 的整数`);
    }
    return { path: item.path, line: item.line };
  });
}

function readSourceLines(realPath, line, context = 4) {
  const fd = openSync(realPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > JS_LIMITS.maxSourceFileBytes) {
      throw new Error(`源码文件不存在/不是普通文件或超过 ${JS_LIMITS.maxSourceFileBytes} 字节上限`);
    }
    const buf = Buffer.alloc(st.size);
    let total = 0;
    while (total < st.size) {
      const n = readSync(fd, buf, total, st.size - total, null);
      if (n <= 0) break;
      total += n;
    }
    const lines = buf.toString("utf8", 0, total).replace(/\r\n?/g, "\n").split("\n");
    const totalLines = lines.length;
    const startLine = Math.max(1, line - context);
    const endLine = Math.min(totalLines, line + context);
    const slice = [];
    for (let n = startLine; n <= endLine; n += 1) {
      const raw = lines[n - 1] ?? "";
      slice.push({ line: n, text: raw.slice(0, 400), truncated: raw.length > 400, current: n === line });
    }
    return { path: realPath, line, startLine, endLine, totalLines, lines: slice };
  } finally {
    try { fsCloseSync(fd); } catch { /* 忽略 */ }
  }
}

function pauseResultFields(s, event) {
  const frames = Array.isArray(event.frames) ? event.frames : [];
  const f0 = frames.length > 0 ? frames[0] : null;
  return {
    state: "stopped",
    reason: event.reason || "other",
    pauseSeq: event.pauseSeq ?? (s.pauseSeq || null),
    hitBreakpoints: Array.isArray(event.hitBreakpoints) ? event.hitBreakpoints : [],
    location: f0 ? { path: f0.path || null, line: f0.line, column: f0.column, inWorkspace: f0.inWorkspace !== false, functionName: f0.functionName } : null,
    frames,
    stdoutAtPause: typeof s.peekOutput === "function" ? s.peekOutput(8192).stdout : undefined,
  };
}

/**
 * 创建每会话 stdio MCP 自含控制服务器实例。
 */
export function createJsServer({
  workspace,
  engineDir = DEFAULT_ENGINE_DIR,
  nativeDir = process.env.ZCODE_NATIVE_DIR || undefined,
  nodeBin = process.env.ZCODE_NODE_BIN || undefined,
  baseEnv = process.env,
  maxRssKb = JS_LIMITS.rssWatchdogDefaultKb,
  sessionFactory,
  acquireSessionSlot,
  log = () => {},
  maxOutputTextBytes = 512 * 1024,
  verifyChildScript = join(THIS_JS_DIR, "doc-verify-child.mjs"),
  verifyNodeBin,
} = {}) {
  if (typeof workspace !== "string" || !workspace) throw new Error("JS 调试服务缺少可信工作区");
  if (typeof engineDir !== "string" || !engineDir) throw new Error("JS 调试服务缺少 engineDir");
  const resolvedNodeBin = nodeBin || (nativeDir ? join(nativeDir, "libdshnode.so") : process.execPath);

  const defaultFactory = (ctx) => createJsTargetSession({
    workspace: ctx.workspace,
    target: ctx.target,
    args: ctx.args,
    cwd: ctx.cwd,
    engineDir: ctx.engineDir,
    nativeDir: ctx.nativeDir,
    nodeBin: ctx.nodeBin,
    runtimeNodeOptions: ctx.runtimeNodeOptions,
    baseEnv: ctx.baseEnv,
    maxRssKb: ctx.maxRssKb,
  });
  const makeSession = typeof sessionFactory === "function" ? sessionFactory : defaultFactory;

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

  function assertEpoch(myEpoch) {
    if (state.closed) throw new JsStaleEpochError("JS 调试服务已关闭");
    if (state.epoch !== myEpoch) throw new JsStaleEpochError();
  }

  function assertSessionCurrent(s, myEpoch) {
    assertEpoch(myEpoch);
    if (!s || session !== s || !config || !internal) throw new JsStaleEpochError();
  }

  function disposeAdapter(target) {
    if (!target) return Promise.resolve();
    const existing = disposePromises.get(target);
    if (existing) return existing;
    const task = (async () => {
      try {
        if (typeof target.close === "function") await target.close({ kill: true });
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

  function killNowSync(target) {
    if (!target) return;
    try { target.closeSync?.(); } catch { /* 忽略 */ }
    try { target.killGroup?.("SIGKILL"); } catch { /* 忽略 */ }
  }

  function releaseActiveSlot() {
    const release = activeSlotRelease;
    activeSlotRelease = null;
    if (release) {
      try { release(); } catch { /* 忽略 */ }
    }
  }

  function detachSession(reasonForClose = "") {
    const current = session;
    if (current && reasonForClose === "user_stop") current.stoppedByUser = true;
    session = null;
    config = null;
    internal = null;
    releaseActiveSlot();
    state.closeReason = ["", "restart", "user_stop"].includes(reasonForClose) ? "" : reasonForClose;
    return current;
  }

  function buildAdapterContext(resolved, opts) {
    return {
      workspace,
      target: resolved.script,
      args: [...resolved.args],
      cwd: resolved.cwd,
      engineDir,
      nativeDir,
      nodeBin: resolvedNodeBin,
      runtimeNodeOptions: resolved.runtimeNodeOptions || [],
      baseEnv,
      maxRssKb,
      entryKind: resolved.kind,
      opts,
    };
  }

  /** 内部 start（start/restart 共用）；initialResolvedPoints 在任何断点下发前已解析好并在 go 前下发。 */
  async function startInternal(plan, myEpoch) {
    assertEpoch(myEpoch);
    if (session) throw new Error("已有调试会话，请先 js_restart 或 js_stop");
    state.closeReason = "";

    const resolved = resolveJsStartSpec({ workspace, ...plan.entryArgs });
    const expectedOutputRaw = plan.expectedOutputRaw;
    let baselineSnapshot = null;
    if (expectedOutputRaw !== undefined) {
      baselineSnapshot = snapshotExpectedOutput(workspace, expectedOutputRaw);
      if (baselineSnapshot.path === resolved.script) {
        throw new Error("expectedOutput 不能与调试入口脚本指向同一文件");
      }
    }

    const release = typeof acquireSessionSlot === "function" ? acquireSessionSlot() : null;
    let releaseOwnedBySession = false;
    let created = null;
    try {
      assertEpoch(myEpoch);
      const ctx = buildAdapterContext(resolved, plan);
      const rawCreate = Promise.resolve().then(() => makeSession(ctx));
      state.rawAdapterCreates.add(rawCreate);
      rawCreate.then((made) => {
        // closeSync 已同步跑完但适配器此刻才生成出来：立刻就地销毁，不留孤儿进程组。
        if (state.closed) killNowSync(made);
      }).catch(() => {});
      rawCreate.finally(() => state.rawAdapterCreates.delete(rawCreate)).catch(() => {});

      created = await rawCreate;
      if (!created || typeof created.start !== "function") throw new Error("会话工厂未返回有效的调试目标适配器");
      state.sessions.add(created);
      adapterEpoch.set(created, myEpoch);
      assertEpoch(myEpoch);

      const started = await created.start({ breakpoints: plan.initialResolvedPoints || [] });
      assertEpoch(myEpoch);
      if (state.closed) throw new JsStaleEpochError("JS 调试服务已关闭");

      // 同步无 await 区间一次性安装；安装前一刻已核 epoch。
      session = created;
      config = { target: resolved.script, args: [...resolved.args], cwd: resolved.cwd, entrySpec: resolved };
      internal = {
        entryArgs: { ...plan.entryArgs },
        expectedOutputRaw,
        expectedOutputBaseline: baselineSnapshot,
      };
      activeSlotRelease = release;
      releaseOwnedBySession = true;
      return started;
    } finally {
      if (!releaseOwnedBySession) {
        if (release) { try { release(); } catch { /* 忽略 */ } }
        if (created) await disposeAdapter(created);
      }
    }
  }

  async function publicStart(args) {
    const startStopSeq = state.stopSeq;
    while (state.stopPromise) {
      const barrier = state.stopPromise;
      try { await barrier; } catch { /* stop 不抛 */ }
    }
    if (state.closed || state.stopSeq !== startStopSeq) {
      throw new JsStaleEpochError(state.closed ? "JS 调试服务已关闭" : "调试会话已被更新的 stop 取消");
    }
    const myEpoch = ++state.epoch;
    return startInternal({
      entryArgs: {
        ...(args.path !== undefined ? { path: args.path } : {}),
        ...(args.packageScript !== undefined ? { packageScript: args.packageScript } : {}),
        ...(args.packageDir !== undefined ? { packageDir: args.packageDir } : {}),
        ...(args.phase !== undefined ? { phase: args.phase } : {}),
        args: Array.isArray(args.args) ? args.args : [],
      },
      initialResolvedPoints: resolveInitialPoints(workspace, args.breakpoints),
      expectedOutputRaw: args.expectedOutput,
    }, myEpoch);
  }

  function resolveInitialPoints(ws, rawList) {
    const items = assertInitialBreakpointsArray(rawList);
    return items.map((bp) => ({ path: resolveJsWorkspaceScript(ws, bp.path), line: bp.line }));
  }

  async function restart() {
    const restartStopSeq = state.stopSeq;
    if (state.stopPromise) {
      try { await state.stopPromise; } catch { /* 忽略 */ }
    }
    if (state.closed || state.stopSeq !== restartStopSeq) {
      throw new JsStaleEpochError(state.closed ? "JS 调试服务已关闭" : "调试会话已被更新的 stop 取消");
    }
    const myEpoch = ++state.epoch;
    if (state.closed) throw new JsStaleEpochError("JS 调试服务已关闭");
    if (!session || !config || !internal) throw new Error("还没有调试会话，请先 js_start");

    const s0 = session;
    const int0 = internal;

    // 先用旧快照预检入口路径与参数（失败不白杀旧会话），再关旧会话（释放 pgid 后重记 expectedOutput 基线）。
    const resolvedPreview = resolveJsStartSpec({ workspace, ...int0.entryArgs });
    assertSessionCurrent(s0, myEpoch);

    const rawPoints = typeof s0.breakpointList === "function" ? s0.breakpointList() : [];
    const validPoints = [];
    const replayErrors = [];
    for (const bp of Array.isArray(rawPoints) ? rawPoints : []) {
      try {
        validPoints.push({ path: resolveJsWorkspaceScript(workspace, bp.path), line: bp.line });
      } catch (error) {
        replayErrors.push({
          path: bp && bp.path,
          line: bp && bp.line,
          error: error && error.message ? String(error.message) : String(error),
        });
      }
    }
    void resolvedPreview;

    const detached = detachSession("restart");
    state.closeReason = "";
    // 同步先杀旧 pgid，再异步等收尾完成，确保旧目标在重记 expectedOutput 基线前彻底停止写盘。
    killNowSync(detached);
    await disposeAdapter(detached || s0);
    assertEpoch(myEpoch);

    const started = await startInternal({
      entryArgs: { ...int0.entryArgs },
      initialResolvedPoints: validPoints,
      expectedOutputRaw: int0.expectedOutputRaw,
    }, myEpoch);
    assertEpoch(myEpoch);
    const current = session;
    const replayed = current && typeof current.breakpointList === "function" ? current.breakpointList() : [];
    return {
      ...started,
      breakpoints: replayed,
      replayedCount: validPoints.length,
      ...(replayErrors.length ? { breakpointReplayErrors: replayErrors } : {}),
    };
  }

  async function resume(action, args) {
    const s = session;
    const myEpoch = state.epoch;
    if (!s || !config || !internal) throw new Error("还没有调试会话，请先 js_start");
    assertSessionCurrent(s, myEpoch);
    const cfg = config;
    if (s.exited || s.state === "exited") {
      throw new Error(`目标已退出（exitCode=${s.exit?.code ?? "null"}, signal=${s.exit?.signal || "无"}），请使用 js_restart 重新启动`);
    }
    if (s.state !== "stopped") {
      throw new Error(`目标当前状态为 ${s.state}（非暂停），不能继续/单步；请先 js_pause 暂停或 js_state 查看`);
    }
    const timeoutMs = args.timeoutMs === undefined ? JS_LIMITS.defaultTimeoutMs : args.timeoutMs;
    if (typeof s.clearBufferedPauseEvents === "function") s.clearBufferedPauseEvents();
    await s.resume(action);
    assertSessionCurrent(s, myEpoch);

    let event;
    try {
      event = await s.waitEvent("any", (item) => item.kind === "paused" || item.kind === "exit", timeoutMs);
    } catch (error) {
      assertSessionCurrent(s, myEpoch);
      if (error && error.timeout) {
        return {
          state: "running",
          timedOut: true,
          target: cfg.target,
          args: cfg.args,
          pgid: s.pgid,
          note: `等待暂停/退出超过 ${Math.round(timeoutMs / 1000)} 秒；目标未被终止，可用 js_pause 暂停、js_output 看输出或 js_stop 结束`,
          outputPreview: typeof s.peekOutput === "function" ? s.peekOutput(4096) : undefined,
        };
      }
      throw error;
    }
    assertSessionCurrent(s, myEpoch);
    if (event.kind === "exit") {
      const peek = typeof s.peekOutput === "function" ? s.peekOutput(8192) : { stdout: "", stderr: "" };
      return {
        state: "exited",
        exitCode: event.exitCode,
        signal: event.signal || null,
        stoppedByUser: Boolean(event.stoppedByUser),
        closeReason: event.closeReason || "",
        target: cfg.target,
        args: cfg.args,
        pgid: s.pgid,
        stdoutTail: peek.stdout,
        stderrTail: peek.stderr,
      };
    }
    return { ...pauseResultFields(s, event), target: cfg.target, pgid: s.pgid };
  }

  async function pauseTool(args) {
    const s = session;
    const myEpoch = state.epoch;
    if (!s || !config || !internal) throw new Error("还没有调试会话，请先 js_start");
    assertSessionCurrent(s, myEpoch);
    const cfg = config;
    if (s.exited || s.state === "exited") {
      return { state: "exited", exitCode: s.exit?.code ?? null, signal: s.exit?.signal || null, target: cfg.target, pgid: s.pgid };
    }
    if (s.state === "stopped") {
      if (s.lastPause) {
        return {
          ...pauseResultFields(s, {
            reason: s.lastPause.reason,
            pauseSeq: s.lastPause.pauseSeq,
            frames: s.lastPause.frames || [],
            hitBreakpoints: s.lastPause.hitBreakpoints,
          }),
          alreadyPaused: true,
          target: cfg.target,
          pgid: s.pgid,
        };
      }
      const bt = await s.backtrace();
      if (bt && bt.state === "stopped") {
        return { ...pauseResultFields(s, bt), alreadyPaused: true, target: cfg.target, pgid: s.pgid };
      }
    }
    const timeoutMs = args.timeoutMs === undefined ? JS_LIMITS.defaultPauseTimeoutMs : args.timeoutMs;
    if (typeof s.clearBufferedPauseEvents === "function") s.clearBufferedPauseEvents();
    await s.pause();
    assertSessionCurrent(s, myEpoch);
    let event;
    try {
      event = await s.waitEvent("any", (item) => item.kind === "paused" || item.kind === "exit", timeoutMs);
    } catch (error) {
      assertSessionCurrent(s, myEpoch);
      if (error && error.timeout) {
        return { state: "running", timedOut: true, target: cfg.target, pgid: s.pgid, note: "已发出 Debugger.pause 但超时未停；目标未因此被工具杀死，可再 js_pause 或 js_stop" };
      }
      throw error;
    }
    assertSessionCurrent(s, myEpoch);
    if (event.kind === "exit") {
      return { state: "exited", exitCode: event.exitCode, signal: event.signal || null, target: cfg.target, pgid: s.pgid };
    }
    return { ...pauseResultFields(s, event), target: cfg.target, pgid: s.pgid };
  }

  async function verifyTool() {
    const s = session;
    const myEpoch = state.epoch;
    if (!s || !config || !internal) throw new Error("还没有调试会话，请先 js_start");
    assertSessionCurrent(s, myEpoch);
    const baseline = internal.expectedOutputBaseline;
    const expectedOutputRaw = internal.expectedOutputRaw;
    const cfg = config;
    if (!baseline || !expectedOutputRaw) {
      throw new Error("本次 js_start 未配置 expectedOutput，无法做产物校验（重启或重新 js_start 时传入 expectedOutput）");
    }
    const exitState = {
      state: s.exited ? "exited" : s.state,
      exitCode: s.exit && typeof s.exit.code === "number" ? s.exit.code : null,
      signal: (s.exit && s.exit.signal) || null,
      stoppedByUser: Boolean(s.stoppedByUser),
      closeReason: s.closeReason || "",
    };

    let current = null;
    if (exitState.state === "exited" && !exitState.stoppedByUser && !exitState.signal && exitState.exitCode === 0) {
      try {
        current = snapshotExpectedOutput(workspace, expectedOutputRaw);
      } catch (error) {
        return {
          verified: false,
          code: "output_path_rejected",
          path: baseline.path,
          baseline,
          message: `expectedOutput 当前路径未通过 resolveWorkspaceFile 核验（拒绝越界/软链/非普通文件）：${error.message}`,
        };
      }
    }
    const gate = evaluateVerifyGate({ baseline, current, exitState });
    const baseInfo = { path: baseline.path, baseline, current };
    if (!gate.runCheck) return combineVerifyOutcome(gate, baseInfo, null);

    assertSessionCurrent(s, myEpoch);
    const childResult = await runDocVerifyChild({
      nodeBin: verifyNodeBin || (process.platform === "darwin" ? process.execPath : resolvedNodeBin),
      childScript: verifyChildScript,
      workspace,
      targetFile: current.path,
    });
    assertSessionCurrent(s, myEpoch);
    void cfg;
    return combineVerifyOutcome(gate, baseInfo, childResult);
  }

  function stopSession(reason = "user_stop") {
    state.stopSeq += 1;
    state.epoch += 1;
    if (state.stopPromise) return state.stopPromise;
    const stopEpoch = state.epoch;
    const pendingStarts = [...state.inflightStarts];
    const detached = detachSession(reason === "user_stop" ? "user_stop" : reason);
    state.active = null;
    state.closeReason = "";

    if (detached) {
      detached.stoppedByUser = true;
      killNowSync(detached); // 同步立即 SIGKILL pgid（绕过 busy、不等任何 RPC 超时）
    }

    const task = (async () => {
      try {
        const closeCurrent = detached ? disposeAdapter(detached) : Promise.resolve();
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
    if (name === "js_start") return publicStart(args);
    if (name === "js_stop") return stopSession("user_stop");
    if (name === "js_restart") return restart();

    const s = session;
    const myEpoch = state.epoch;
    if (!s || !config || !internal) throw new Error("还没有调试会话，请先 js_start");
    assertSessionCurrent(s, myEpoch);
    const cfg = config;

    switch (name) {
      case "js_continue": return resume("continue", args);
      case "js_step": return resume("step", args);
      case "js_next": return resume("next", args);
      case "js_finish": return resume("finish", args);
      case "js_pause": return pauseTool(args);
      case "js_state":
        return {
          state: s.state,
          paused: s.state === "stopped",
          target: cfg.target,
          args: cfg.args,
          cwd: cfg.cwd,
          entryKind: cfg.entrySpec.kind,
          pgid: s.pgid,
          pid: s.pid ?? (Array.isArray(s.childPids?.()) ? s.childPids()[0] : null),
          exitCode: s.exit ? s.exit.code : null,
          signal: s.exit ? s.exit.signal || null : null,
          stoppedByUser: Boolean(s.stoppedByUser),
          closeReason: s.closeReason || "",
          pauseSeq: s.pauseSeq ?? null,
          rssKb: typeof s.rssKb === "function" ? s.rssKb() : null,
          breakpoints: typeof s.breakpointList === "function" ? s.breakpointList() : [],
        };
      case "js_break": {
        const realPath = resolveJsWorkspaceScript(workspace, args.path);
        assertSessionCurrent(s, myEpoch);
        const added = await s.addBreakpoint({ path: realPath, line: args.line });
        assertSessionCurrent(s, myEpoch);
        return added;
      }
      case "js_breakpoint_list":
        return s.breakpointList();
      case "js_breakpoint_delete": {
        const deleted = await s.removeBreakpointById(args.id);
        assertSessionCurrent(s, myEpoch);
        return deleted;
      }
      case "js_backtrace": {
        const bt = await s.backtrace();
        assertSessionCurrent(s, myEpoch);
        return { target: cfg.target, pgid: s.pgid, ...bt };
      }
      case "js_locals": {
        const r = await s.locals({ frame: args.frame });
        assertSessionCurrent(s, myEpoch);
        return r;
      }
      case "js_properties": {
        const r = await s.properties({ handle: args.handle, maxProperties: args.maxProperties });
        assertSessionCurrent(s, myEpoch);
        return r;
      }
      case "js_print": {
        const r = await s.print({ expression: args.expression, frame: args.frame });
        assertSessionCurrent(s, myEpoch);
        return r;
      }
      case "js_source": {
        const realPath = resolveJsWorkspaceScript(workspace, args.path);
        assertSessionCurrent(s, myEpoch);
        return readSourceLines(realPath, args.line, args.context === undefined ? 4 : args.context);
      }
      case "js_output": {
        const out = await s.readOutput();
        assertSessionCurrent(s, myEpoch);
        return out;
      }
      case "js_verify":
        return verifyTool();
      default:
        throw new Error(`未知或已禁用的 JS 工具 ${String(name).slice(0, 64)}`);
    }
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
    name: JS_SERVER_NAME,
    version: JS_SERVER_VERSION,
    tools: JS_TOOL_DEFINITIONS,
    toolNames: JS_TOOLS,
    isClosed() { return state.closed; },
    hasSession() { return Boolean(session); },
    epoch() { return state.epoch; },
    stopSeq() { return state.stopSeq; },
    hasActiveTask() { return Boolean(state.active); },
    rssKb(procRoot) {
      const current = session;
      if (!current || typeof current.rssKb !== "function") return null;
      try { return current.rssKb(procRoot); } catch { return null; }
    },
    async callTool(name, args = {}) {
      if (state.closed) return { text: "JS 调试服务已关闭", isError: true };
      if (!JS_TOOLS.includes(name) || typeof name !== "string") {
        return { text: `未知或已禁用的 JS 工具：${String(name).slice(0, 64)}（js_eval/js_exec/js_call/js_repl/js_attach/js_cdp 等均不提供）`, isError: true };
      }
      if (name !== "js_stop" && state.active) {
        return { text: "上一条 JS 操作还在进行中；请等它返回，或先调用 js_stop 立即结束会话（js_stop 可绕过 busy）", isError: true };
      }
      let task = null;
      task = (async () => {
        try {
          const checked = validateToolInput(TOOL_MAP.get(name).inputSchema, args);
          const result = await invoke(name, checked);
          return { text: formatOutcome(result), isError: false };
        } catch (error) {
          const message = error && error.message ? String(error.message) : String(error);
          if (!(error instanceof JsStaleEpochError)) log(`js tool ${name}: ${message}`);
          const sessionReason = session && session.closeReason ? session.closeReason : "";
          const suffixReason = state.closeReason || sessionReason;
          const suffix = suffixReason ? `（会话结束原因：${suffixReason}）` : "";
          return { text: `${message}${suffix}`, isError: true };
        } finally {
          if (name !== "js_stop" && state.active === task) state.active = null;
        }
      })();
      if (name !== "js_stop") {
        state.active = task;
        task.finally(() => {
          if (state.active === task) state.active = null;
        }).catch(() => {});
      }
      if (name === "js_start" || name === "js_restart") {
        // 同步注册（任何 await 让出之前）：stop 一进入就能拿到完整旧代 start/restart 任务快照。
        state.inflightStarts.add(task);
        task.finally(() => state.inflightStarts.delete(task)).catch(() => {});
      }
      return task;
    },
    closeSync(reason = "JS 调试服务已关闭") {
      state.closed = true;
      state.epoch += 1;
      state.stopSeq += 1;
      const current = detachSession();
      if (reason) state.closeReason = reason;
      const all = new Set(state.sessions);
      if (current) all.add(current);
      for (const item of all) {
        try {
          if (item) item.stoppedByUser = true;
          if (typeof item.closeSync === "function") item.closeSync(reason);
          else if (typeof item.killSync === "function") item.killSync(reason);
          else if (typeof item.close === "function") Promise.resolve(item.close()).catch(() => {});
        } catch {
          // 退出路径尽力而为
        }
      }
      state.sessions.clear();
      // 尚未完成的 sessionFactory 创建 promise：一旦 resolve 发现 state.closed 会立即 closeSync（startInternal 观察者 + finally）。
    },
    async close(reason = "JS 调试服务已关闭") {
      if (state.closePromise) return state.closePromise;
      state.closed = true;
      state.epoch += 1;
      state.stopSeq += 1;
      if (reason) state.closeReason = reason;
      state.closePromise = (async () => {
        const current = detachSession(reason);
        const first = new Set(state.sessions);
        if (current) first.add(current);
        for (const item of first) {
          try { if (item) item.stoppedByUser = true; } catch { /* 忽略 */ }
        }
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
