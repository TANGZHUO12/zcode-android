// 受控 JS 调试器的控制 Worker：独占 fd3，connectToMainThread() 连接主线程 Inspector。
// 主线程 bootstrap 在放行前 top-level await 门控；Worker 完成 Debugger.enable 后先向 broker 发 workerReady，
// 收到初始断点下发并 ack、再收到 go 后才通知主线程放行门控。Worker 本身不装载目标业务模块、不执行 eval。
import { parentPort, isMainThread, workerData } from "node:worker_threads";
import inspector from "node:inspector";
import net from "node:net";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { relative, resolve, isAbsolute, sep } from "node:path";
import { assertCdpAllowed, assertWorkerOpAllowed, isAllowedCdpEvent } from "./cdp-guard.mjs";
import { evaluateExpression, JsExprError, BANNED_PROPERTY_KEYS } from "./expr.mjs";
import { readSelfProcStatus } from "./proc-status.mjs";
import { runGetPropertiesGuarded, GET_PROPERTIES_TIMEOUT_MS } from "./getprops-guard.mjs";

if (isMainThread) {
  try { fs.writeSync(2, "controller-worker 禁止在主线程加载\n"); } catch { /* 忽略 */ }
  process.exit(91);
}

const MAX_IN_LINE_BYTES = 512 * 1024;
const MAX_OUT_LINE_BYTES = 256 * 1024;
const GET_PROPS_TIMEOUT_MS = GET_PROPERTIES_TIMEOUT_MS; // 1720ms（1.5–2s 墙钟内）
const RSS_INTERVAL_MS = 400;       // 300–500ms 自读 /proc/self/status 上报 RSS
const MAX_STRING_OUT = 1024;
const MAX_LOCALS_PROPS = 64;
const MAX_FRAMES = 32;
const MAX_HANDLES = 512;
const MAX_OWNED_OBJECTS = 4096;
const ALLOWED_SCOPE_TYPES = new Set(["local", "closure", "block", "catch", "script", "module"]);

const BOUNDARY_NOTE = "只读边界：仅读取当前暂停工作区帧 local/closure/block/catch/script/module 自有数据属性（Runtime.getProperties ownProperties=true），从不调用 getter/setter、函数或原型方法，普通 getter 与 bound getter 均不会被本工具执行。残余副作用边界：对 Proxy 调 Runtime.getProperties 仍可能触发其 ownKeys/getOwnPropertyDescriptor 陷阱，绑定原生资源的代理对象内部行为亦不完全由纯 JS 保证。getProperties 约 1.7s 墙钟超时会同步作废全部句柄并 SIGKILL 目标进程组。";

const workspaceInput = typeof workerData?.workspaceReal === "string" ? workerData.workspaceReal : process.cwd();
const pgid = Number.isSafeInteger(workerData?.pgid) && workerData.pgid > 1 ? workerData.pgid : process.pid;

function realpathOrNull(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}
const workspaceReal = realpathOrNull(workspaceInput) || resolve(workspaceInput);

function inside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function clipStr(value, max = MAX_STRING_OUT) {
  const s = typeof value === "string" ? value : String(value ?? "");
  return s.length > max ? s.slice(0, max) : s;
}

function isLinuxLike() {
  return process.platform === "linux" || process.platform === "android";
}

let selfKilled = false;
let closing = false;
let fd3FailTimer = null;
let handlesEpoch = 0;

function invalidateHandles() {
  handlesEpoch += 1;
  handles.clear();
  objectToHandle.clear();
  ownedObjectIds.clear();
}

function writeEmergencyLine(obj) {
  try {
    let line = `${JSON.stringify(obj)}\n`;
    if (Buffer.byteLength(line, "utf8") > MAX_OUT_LINE_BYTES) line = `${JSON.stringify({ v: 1, kind: "fatal", code: "emergency_truncated" })}\n`;
    fs.writeSync(3, line);
  } catch { /* 管道已断 */ }
}

function killSelfGroup(reason) {
  if (selfKilled) return;
  selfKilled = true;
  closing = true;
  try { clearTimeout(fd3FailTimer); } catch { /* 忽略 */ }
  invalidateHandles();
  writeEmergencyLine({ v: 1, kind: "fatal", code: "worker_fail_closed", reason: clipStr(reason, 256) });
  try { session.disconnect(); } catch { /* 已断开 */ }
  try { process.kill(-pgid, "SIGKILL"); } catch { /* 组已不存在 */ }
  try { process.kill(pgid, "SIGKILL"); } catch { /* 已退出 */ }
  try { process.exit(93); } catch { /* 忽略 */ }
}

function scheduleFailClosed(reason) {
  if (closing || selfKilled || fd3FailTimer) return;
  // 给自然退出留极短窗口（自然退出由主线程 loop drain 立即触发）；若进程仍在运行则 fail closed 杀整组。
  fd3FailTimer = setTimeout(() => {
    fd3FailTimer = null;
    if (!closing && !selfKilled) killSelfGroup(reason);
  }, 25);
}

process.on("exit", () => {
  closing = true;
  if (fd3FailTimer) { try { clearTimeout(fd3FailTimer); } catch { /* 忽略 */ } }
});

// ── fd3 独占通道（Worker 内 socket 保持 ref，确保 Worker 事件循环在会话期存活；主线程已 worker.unref()） ──
const sock = new net.Socket({ fd: 3, readable: true, writable: true, autoClose: false });
sock.on("error", () => scheduleFailClosed("fd3_error"));
sock.on("end", () => scheduleFailClosed("fd3_eof"));
sock.on("close", () => scheduleFailClosed("fd3_close"));

function sendBroker(obj) {
  if (selfKilled || closing) return;
  let text;
  try {
    text = `${JSON.stringify({ ...obj, v: 1 })}\n`;
  } catch (error) {
    writeEmergencyLine({ v: 1, kind: "fatal", code: "serialize_failed", error: clipStr(String(error), 512) });
    killSelfGroup("serialize_failed");
    return;
  }
  if (Buffer.byteLength(text, "utf8") > MAX_OUT_LINE_BYTES) {
    // 写 fd3 前裁剪兜底：绝不让 broker 收到超限帧。
    text = `${JSON.stringify({ v: 1, kind: "reply", id: Number.isSafeInteger(obj?.id) ? obj.id : -1, ok: false, error: "结果超过 Worker 单帧裁剪上限（已裁剪丢弃）", code: "worker_frame_clipped" })}\n`;
  }
  try {
    sock.write(text);
  } catch {
    scheduleFailClosed("fd3_write_failed");
  }
}

// ── CDP 会话（连接主线程 Inspector） ──
const session = new inspector.Session();
session.connectToMainThread();

const scriptUrls = new Map();
const workspaceScriptIds = new Set();
const urlInfoCache = new Map();
const ownedBreakpoints = new Map();
const ownedObjectIds = new Set();
const handles = new Map();
const objectToHandle = new Map();
let nextHandleId = 1;

function resolveScriptInfo(url) {
  if (typeof url !== "string" || !url) return { url: "", path: null, inWorkspace: false };
  if (urlInfoCache.has(url)) return urlInfoCache.get(url);
  let info = { url, path: null, inWorkspace: false };
  if (url.startsWith("file://")) {
    try {
      const u = new URL(url);
      u.hash = "";
      u.search = "";
      const rawPath = fileURLToPath(u.href);
      const real = realpathOrNull(rawPath);
      if (real && inside(workspaceReal, real)) {
        const canonicalUrl = pathToFileURL(real).href;
        if (canonicalUrl === u.href) {
          info = { url, path: real, inWorkspace: true };
        }
      }
    } catch { /* 非法 file URL 视为非工作区 */ }
  }
  if (urlInfoCache.size > 10000) {
    const k = urlInfoCache.keys().next().value;
    urlInfoCache.delete(k);
  }
  urlInfoCache.set(url, info);
  return info;
}

function urlForFrame(cf) {
  const scriptId = cf?.location?.scriptId;
  if (scriptId && scriptUrls.has(scriptId)) return scriptUrls.get(scriptId);
  if (typeof cf?.url === "string" && cf.url) return cf.url;
  return "";
}

function isWorkspaceCallFrame(cf) {
  const info = resolveScriptInfo(urlForFrame(cf));
  return info.inWorkspace === true;
}

function isOwnedObjectId(objectId) {
  return typeof objectId === "string" && ownedObjectIds.has(objectId);
}

const cdpGuardCtx = {
  isWorkspaceUrl: (url) => resolveScriptInfo(url).inWorkspace === true,
  isOwnedBreakpoint: (id) => ownedBreakpoints.has(id),
  isWorkspaceScriptId: (scriptId) => workspaceScriptIds.has(scriptId),
  isOwnedObjectId,
};

const rawCdp = (method, params) => new Promise((resolveP, rejectP) => {
  try {
    session.post(method, params, (err, result) => {
      if (err) rejectP(err instanceof Error ? err : new Error(String(err)));
      else resolveP(result ?? {});
    });
  } catch (error) {
    rejectP(error);
  }
});

async function cdp(method, params = {}) {
  const checked = assertCdpAllowed(method, params, cdpGuardCtx);
  return rawCdp(checked.method, checked.params);
}

/** Runtime.getProperties 专用墙钟守卫：约 1.72s 无返回即同步作废句柄并杀本次进程组（无协议 timeout 可依赖）。 */
function guardedGetProperties(objectId) {
  const checked = assertCdpAllowed("Runtime.getProperties", { objectId, ownProperties: true }, cdpGuardCtx);
  return runGetPropertiesGuarded(rawCdp(checked.method, checked.params), {
    timeoutMs: GET_PROPS_TIMEOUT_MS,
    onTimeout: () => {
      // 同步作废句柄 -> 尽力写 fatal -> 立即杀本次 session 的 pgid。
      invalidateHandles();
      writeEmergencyLine({
        v: 1, kind: "fatal", code: "getProperties_timeout",
        error: `Runtime.getProperties 超过 ${GET_PROPS_TIMEOUT_MS}ms 墙钟未返回，已同步作废句柄并终止目标进程组`,
      });
      killSelfGroup("getProperties_timeout");
    },
  }).then((res) => {
    const list = Array.isArray(res?.result) ? res.result : [];
    if (paused) {
      for (const item of list) {
        const id = item?.value?.objectId;
        if (typeof id === "string" && ownedObjectIds.size < MAX_OWNED_OBJECTS) ownedObjectIds.add(id);
      }
    }
    return list;
  });
}

function allowedScopesOf(cf) {
  const list = Array.isArray(cf?.scopeChain) ? cf.scopeChain : [];
  return list.filter((sc) => sc && ALLOWED_SCOPE_TYPES.has(sc.type) && sc.object && typeof sc.object.objectId === "string");
}

function mintHandle(objectId, type, subtype, className) {
  if (typeof objectId !== "string" || !paused || !ownedObjectIds.has(objectId)) return null;
  if (objectToHandle.has(objectId)) {
    const existing = objectToHandle.get(objectId);
    return handles.has(existing) ? existing : null;
  }
  if (handles.size >= MAX_HANDLES) return null;
  const handle = `h${nextHandleId++}`;
  handles.set(handle, { objectId, pauseSeq, type: type || "object" });
  objectToHandle.set(objectId, handle);
  return handle;
}

function convertRemoteObject(ro) {
  if (!ro || typeof ro !== "object") return undefined;
  if (ro.type === "undefined") return undefined;
  if (ro.type === "string") return typeof ro.value === "string" ? ro.value : String(ro.value ?? "");
  if (ro.type === "boolean") return Boolean(ro.value);
  if (ro.type === "number") {
    if (typeof ro.value === "number") return ro.value;
    switch (ro.unserializableValue) {
      case "NaN": return NaN;
      case "Infinity": return Infinity;
      case "-Infinity": return -Infinity;
      case "-0": return -0;
      default: return NaN;
    }
  }
  if (ro.type === "bigint") return String(ro.unserializableValue || "").replace(/n$/, "") + "n";
  if (ro.type === "symbol") return String(ro.description || "Symbol()");
  // object / function / wasm 等引用：封装成不透明远程引用，解释器只对宿主回传，不触碰目标函数
  return {
    __jsRemote: true,
    objectId: ro.objectId,
    type: ro.type === "function" ? "function" : "object",
    subtype: typeof ro.subtype === "string" ? ro.subtype : null,
    className: typeof ro.className === "string" ? ro.className : "",
  };
}

function formatValueForOutput(val) {
  if (val === undefined) return { type: "undefined" };
  if (val === null) return { type: "null", value: null };
  if (typeof val === "string") {
    return { type: "string", value: clipStr(val, MAX_STRING_OUT), length: val.length, truncated: val.length > MAX_STRING_OUT };
  }
  if (typeof val === "number") {
    if (Number.isNaN(val)) return { type: "number", value: "NaN", unserializableValue: "NaN" };
    if (val === Infinity) return { type: "number", value: "Infinity", unserializableValue: "Infinity" };
    if (val === -Infinity) return { type: "number", value: "-Infinity", unserializableValue: "-Infinity" };
    if (Object.is(val, -0)) return { type: "number", value: "-0", unserializableValue: "-0" };
    return { type: "number", value: val };
  }
  if (typeof val === "boolean") return { type: "boolean", value: val };
  if (val && val.__jsRemote) {
    const handle = mintHandle(val.objectId, val.type, val.subtype, val.className);
    return {
      type: val.type,
      ...(val.subtype ? { subtype: clipStr(val.subtype, 32) } : {}),
      ...(val.className ? { className: clipStr(val.className, 64) } : {}),
      ...(handle ? { handle } : {}),
    };
  }
  return { type: typeof val, value: clipStr(String(val), 128) };
}

function formatPropertyDescriptors(descriptors, maxCount) {
  const out = [];
  let skippedInternal = 0;
  for (let i = 0; i < descriptors.length; i += 1) {
    const d = descriptors[i];
    if (!d || typeof d.name !== "string") continue;
    if (d.name.startsWith("Symbol(") || d.name.startsWith("#")) { skippedInternal += 1; continue; }
    if (d.name.length > 128) { skippedInternal += 1; continue; }
    if (out.length >= maxCount) {
      return { items: out, truncated: true, skippedInternal };
    }
    if (d.get || d.set || ("get" in d) || ("set" in d)) {
      out.push({ name: d.name, type: "accessor", accessor: true, note: "访问器属性（getter/setter 未调用）" });
      continue;
    }
    if (!d.value) {
      out.push({ name: d.name, type: "uninitialized", note: "词法绑定尚未初始化（TDZ）" });
      continue;
    }
    const formatted = formatValueForOutput(convertRemoteObject(d.value));
    out.push({ name: d.name, ...formatted });
  }
  return { items: out, truncated: false, skippedInternal };
}

async function fetchOwnDataProperties(objectId) {
  const list = await guardedGetProperties(objectId);
  return list;
}

function trimFrame(cf, index) {
  const url = urlForFrame(cf);
  const info = resolveScriptInfo(url);
  const base = {
    index,
    functionName: clipStr(cf?.functionName || "", 128) || "(anonymous)",
    line: Number.isSafeInteger(cf?.location?.lineNumber) ? cf.location.lineNumber + 1 : 1,
    column: Number.isSafeInteger(cf?.location?.columnNumber) ? cf.location.columnNumber + 1 : 1,
    inWorkspace: info.inWorkspace,
  };
  if (info.inWorkspace) {
    base.path = info.path;
    // 工作区帧也只给精简作用域描述（不含 objectId）；非工作区帧连 scopeChain/this 都不出现（已剥离）。
    base.scopes = (Array.isArray(cf?.scopeChain) ? cf.scopeChain : []).slice(0, 16).map((sc) => ({
      type: clipStr(sc?.type || "", 24),
      ...(sc?.name ? { name: clipStr(sc.name, 64) } : {}),
    }));
  } else {
    base.url = clipStr(url || "(native/internal)", 200);
  }
  return base;
}

let paused = false;
let pauseSeq = 0;
let lastPausedRaw = null;
let entryBreakpointReleased = false;

// 断点引用计数：ownerKey 级归属，避免内部入口断点与用户断点在同一行冲突或互删 V8 breakpointId。
async function addBreakpointTracked(url, line, ownerKey) {
  for (const entry of ownedBreakpoints.values()) {
    if (entry.url === url && entry.line === line) {
      entry.owners.add(ownerKey);
      return { breakpointId: entry.breakpointId, locations: entry.locations, shared: true };
    }
  }
  const r = await cdp("Debugger.setBreakpointByUrl", { url, lineNumber: line - 1 });
  if (typeof r.breakpointId !== "string" || !r.breakpointId) throw new Error("Debugger.setBreakpointByUrl 未返回 breakpointId");
  const locations = Array.isArray(r.locations) ? r.locations.slice(0, 32).map((loc) => ({
    line: (loc?.lineNumber ?? 0) + 1,
    column: (loc?.columnNumber ?? 0) + 1,
  })) : [];
  const entry = { breakpointId: r.breakpointId, url, line, owners: new Set([ownerKey]), locations };
  ownedBreakpoints.set(r.breakpointId, entry);
  return { breakpointId: entry.breakpointId, locations };
}

async function releaseBreakpointOwner(breakpointId, ownerKey) {
  const entry = ownedBreakpoints.get(breakpointId);
  if (!entry) return { removed: false };
  if (entry.owners.has(ownerKey)) entry.owners.delete(ownerKey);
  if (entry.owners.size === 0) {
    await cdp("Debugger.removeBreakpoint", { breakpointId });
    ownedBreakpoints.delete(breakpointId);
    return { removed: true };
  }
  return { removed: true, sharedKept: true };
}

async function releaseAllOwnerKey(ownerKey) {
  for (const [id, entry] of [...ownedBreakpoints.entries()]) {
    if (!entry.owners.has(ownerKey)) continue;
    entry.owners.delete(ownerKey);
    if (entry.owners.size === 0) {
      try {
        await cdp("Debugger.removeBreakpoint", { breakpointId: id });
      } catch { /* 已随脚本销毁 */ }
      ownedBreakpoints.delete(id);
    }
  }
}

async function handleDebuggerPaused(p) {
  paused = true;
  pauseSeq += 1;
  lastPausedRaw = p;
  invalidateHandles();
  // 首次入口暂停在通知 broker 前释放内部入口断点的 V8 占用（用户同位置断点因 ownerKey 引用保留），
  // 保证 start 返回后 js_break 同位置不撞 V8 “already exists”，js_continue 也不会因内部断点卡住。
  if (!entryBreakpointReleased) {
    entryBreakpointReleased = true;
    try { await releaseAllOwnerKey("__entry__"); } catch { /* 尽力而为 */ }
  }
  // 只为当前暂停内的工作区帧注册作用域对象 objectId（归属集仅限本次暂停）。
  const rawFrames = Array.isArray(p.callFrames) ? p.callFrames : [];
  const frames = [];
  for (let i = 0; i < Math.min(rawFrames.length, MAX_FRAMES); i += 1) {
    const cf = rawFrames[i];
    if (isWorkspaceCallFrame(cf)) {
      for (const sc of allowedScopesOf(cf)) {
        if (ownedObjectIds.size < MAX_OWNED_OBJECTS) ownedObjectIds.add(sc.object.objectId);
      }
    }
    frames.push(trimFrame(cf, i));
  }
  const hit = Array.isArray(p.hitBreakpoints) ? p.hitBreakpoints.filter((x) => typeof x === "string").slice(0, 32) : [];
  if (!isAllowedCdpEvent("Debugger.paused")) return;
  sendBroker({
    kind: "event",
    method: "Debugger.paused",
    params: {
      reason: clipStr(p.reason || "other", 32),
      pauseSeq,
      hitBreakpoints: hit.map((s) => clipStr(s, 128)),
      frames,
    },
  });
}

session.on("Debugger.scriptParsed", (ev) => {
  try {
    const p = ev && ev.params ? ev.params : {};
    if (typeof p.scriptId !== "string") return;
    const url = typeof p.url === "string" ? p.url : "";
    scriptUrls.set(p.scriptId, url);
    if (scriptUrls.size > 50000) {
      const k = scriptUrls.keys().next().value;
      scriptUrls.delete(k);
    }
    if (resolveScriptInfo(url).inWorkspace) workspaceScriptIds.add(p.scriptId);
  } catch { /* 单个 scriptParsed 异常不影响主流程 */ }
});

session.on("Debugger.paused", (ev) => {
  const p = ev && ev.params ? ev.params : {};
  handleDebuggerPaused(p).catch((error) => {
    writeEmergencyLine({ v: 1, kind: "fatal", code: "paused_handler_error", error: clipStr(String(error && error.stack || error), 1024) });
    killSelfGroup("paused_handler_error");
  });
});

session.on("Debugger.resumed", () => {
  paused = false;
  invalidateHandles();
  if (isAllowedCdpEvent("Debugger.resumed")) sendBroker({ kind: "event", method: "Debugger.resumed" });
});

function getPausedFrameChecked(frameIdx) {
  if (!paused || !lastPausedRaw) throw new JsExprError("目标当前未处于暂停状态（请先暂停或等待断点）", "not_paused");
  const frames = Array.isArray(lastPausedRaw.callFrames) ? lastPausedRaw.callFrames : [];
  if (!Number.isSafeInteger(frameIdx) || frameIdx < 0 || frameIdx >= frames.length) {
    throw new JsExprError(`栈帧序号超出范围：请求 frame=${frameIdx}，当前共 ${Math.min(frames.length, MAX_FRAMES)} 帧`, "frame_range");
  }
  const cf = frames[frameIdx];
  if (!isWorkspaceCallFrame(cf)) {
    throw new JsExprError("非工作区栈帧不允许读取局部变量或求值表达式（scopeChain/this 已剥离）", "non_workspace_frame");
  }
  for (const sc of allowedScopesOf(cf)) {
    if (ownedObjectIds.size < MAX_OWNED_OBJECTS) ownedObjectIds.add(sc.object.objectId);
  }
  return cf;
}

async function opLocals(params) {
  const cf = getPausedFrameChecked(params.frame);
  const scopes = allowedScopesOf(cf);
  const variables = [];
  const seenNames = new Set();
  let truncated = false;
  outer: for (const sc of scopes) {
    const descriptors = await fetchOwnDataProperties(sc.object.objectId);
    for (const d of descriptors) {
      if (!d || typeof d.name !== "string") continue;
      if (d.name.startsWith("Symbol(") || d.name.startsWith("#") || d.name.length > 128) continue;
      if (seenNames.has(d.name)) continue;
      seenNames.add(d.name);
      if (variables.length >= MAX_LOCALS_PROPS) { truncated = true; break outer; }
      // 与 formatPropertyDescriptors 相同的单项转换（复用同一裁剪规则）
      const formatted = formatPropertyDescriptors([d], 1).items[0];
      if (formatted) variables.push(formatted);
    }
  }
  if (variables.length === MAX_LOCALS_PROPS) truncated = truncated || false;
  return { frame: params.frame, pauseSeq, scopeCount: scopes.length, variables, truncated, boundary: BOUNDARY_NOTE };
}

async function opProperties(params) {
  const entry = handles.get(params.handle);
  if (!paused || !entry || entry.pauseSeq !== pauseSeq || !ownedObjectIds.has(entry.objectId)) {
    throw new JsExprError("句柄无效或不属于当前暂停（目标已继续运行、暂停已更新或句柄已作废），请重新 js_locals / js_print 获取", "bad_handle");
  }
  const descriptors = await fetchOwnDataProperties(entry.objectId);
  const { items, truncated } = formatPropertyDescriptors(descriptors, params.maxProperties);
  return { handle: params.handle, pauseSeq, properties: items, truncated, boundary: BOUNDARY_NOTE };
}

async function opPrint(params) {
  const cf = getPausedFrameChecked(params.frame);
  const scopes = allowedScopesOf(cf);
  const scopePropsCache = new Map();
  const objPropsCache = new Map();

  const loadMap = (objectId, cache) => {
    if (cache.has(objectId)) return cache.get(objectId);
    const p = fetchOwnDataProperties(objectId).then((list) => {
      const map = new Map();
      for (const d of list) {
        if (d && typeof d.name === "string" && !map.has(d.name)) map.set(d.name, d);
      }
      return map;
    });
    cache.set(objectId, p);
    return p;
  };

  const host = {
    async lookupVar(name) {
      if (BANNED_PROPERTY_KEYS.has(name)) throw new JsExprError("变量名不允许为原型特殊键", "expr_var_banned");
      for (const sc of scopes) {
        const map = await loadMap(sc.object.objectId, scopePropsCache);
        if (map.has(name)) {
          const d = map.get(name);
          if (d.get || d.set || ("get" in d) || ("set" in d)) {
            throw new JsExprError(`变量 ${name} 是访问器属性，只读解释器不调用 getter`, "expr_getter_banned");
          }
          return { found: true, value: d.value ? convertRemoteObject(d.value) : undefined };
        }
      }
      return { found: false };
    },
    async getProp(obj, key) {
      if (BANNED_PROPERTY_KEYS.has(key)) throw new JsExprError(`禁止访问属性 ${key}`, "expr_prop_banned");
      if (typeof obj === "string") {
        if (key === "length") return obj.length;
        if (/^(?:0|[1-9][0-9]{0,8})$/.test(key)) {
          const idx = Number(key);
          return idx < obj.length ? obj[idx] : undefined;
        }
        throw new JsExprError(`字符串原始值只支持 .length 与数字字面量下标（收到 .${clipStr(key, 64)}）`, "expr_str_prop");
      }
      if (obj === null || obj === undefined || typeof obj !== "object" || obj.__jsRemote !== true) {
        throw new JsExprError(`原始值（${typeof obj}）不支持属性成员访问`, "expr_prim_prop");
      }
      const objectId = obj.objectId;
      if (!isOwnedObjectId(objectId)) {
        throw new JsExprError("对象引用 objectId 归属核验失败（不属于当前暂停）", "expr_obj_owner");
      }
      const map = await loadMap(objectId, objPropsCache);
      if (!map.has(key)) return undefined; // 仅自有数据属性；原型链上的方法/属性不下钻
      const d = map.get(key);
      if (d.get || d.set || ("get" in d) || ("set" in d)) {
        throw new JsExprError(`属性 .${key} 是 getter/访问器属性，只读解释器不调用 getter`, "expr_getter_banned");
      }
      if (!d.value) return undefined;
      return convertRemoteObject(d.value);
    },
  };

  const { value, depth, nodes } = await evaluateExpression(params.expression, host);
  const formatted = formatValueForOutput(value);
  return {
    expression: clipStr(params.expression, 512),
    frame: params.frame,
    pauseSeq,
    result: formatted,
    ...(formatted.handle ? { handle: formatted.handle } : {}),
    depth,
    nodes,
    boundary: BOUNDARY_NOTE,
  };
}

let gateReleased = false;

const OP_HANDLERS = Object.freeze({
  async ping() { return { pong: true, paused, pauseSeq }; },
  async setInitialBreakpoints(params) {
    const items = [];
    for (const item of params.items) {
      const r = await addBreakpointTracked(item.url, item.line, item.key);
      items.push({
        key: item.key,
        breakpointId: clipStr(r.breakpointId, 256),
        locations: r.locations,
      });
    }
    return { ack: true, items };
  },
  async setBreakpoint(params) {
    return addBreakpointTracked(params.url, params.line, params.ownerKey);
  },
  async removeBreakpoint(params) {
    return releaseBreakpointOwner(params.breakpointId, params.ownerKey);
  },
  async resume(params) {
    if (!paused) throw new JsExprError("目标当前未处于暂停状态，不能继续或单步", "not_paused");
    const methodMap = { continue: "Debugger.resume", step: "Debugger.stepInto", next: "Debugger.stepOver", finish: "Debugger.stepOut" };
    // 先置运行态并作废旧句柄，避免 CDP 回调与新 paused 事件交错时状态回跳。
    paused = false;
    invalidateHandles();
    const cdpMethod = methodMap[params.action];
    try {
      await cdp(cdpMethod, {});
    } catch (error) {
      throw error;
    }
    return { resumed: true, action: params.action };
  },
  async pause() {
    if (paused) return { paused: true, alreadyPaused: true };
    await cdp("Debugger.pause", {});
    return { pausedRequested: true };
  },
  async backtrace() {
    if (!paused || !lastPausedRaw) return { state: "running", paused: false, frames: [] };
    const rawFrames = Array.isArray(lastPausedRaw.callFrames) ? lastPausedRaw.callFrames : [];
    const frames = [];
    for (let i = 0; i < Math.min(rawFrames.length, MAX_FRAMES); i += 1) frames.push(trimFrame(rawFrames[i], i));
    return { state: "stopped", paused: true, pauseSeq, frames, reason: clipStr(lastPausedRaw.reason || "other", 32) };
  },
  async locals(params) { return opLocals(params); },
  async properties(params) { return opProperties(params); },
  async print(params) { return opPrint(params); },
  async go() {
    if (!gateReleased) {
      gateReleased = true;
      parentPort.postMessage({ type: "gate-release" });
    }
    return { released: true };
  },
});

// 控制通道帧解析与请求分发：EOF、坏帧、超限行、未知/重复 id、非白名单 op 一律 fail closed 杀整组。
let inChunks = [];
let inBytes = 0;
const inflightIds = new Set();
const completedIds = [];
const completedIdSet = new Set();

function handleIncomingLine(lineBuf) {
  let msg;
  try {
    const text = lineBuf.toString("utf8");
    if (text.length > MAX_IN_LINE_BYTES) { killSelfGroup("frame_text_oversize"); return; }
    msg = JSON.parse(text);
  } catch {
    killSelfGroup("bad_frame_json");
    return;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.v !== 1 || msg.kind !== "req") {
    killSelfGroup("bad_frame_envelope");
    return;
  }
  const id = msg.id;
  if (!Number.isSafeInteger(id) || id < 1) { killSelfGroup("bad_request_id"); return; }
  if (inflightIds.has(id) || completedIdSet.has(id)) { killSelfGroup("duplicate_or_unknown_id"); return; }

  inflightIds.add(id);
  runRequest(id, msg.op, msg.params === undefined ? {} : msg.params).finally(() => {
    inflightIds.delete(id);
    completedIdSet.add(id);
    completedIds.push(id);
    if (completedIds.length > 2048) {
      const oldest = completedIds.shift();
      completedIdSet.delete(oldest);
    }
  });
}

async function runRequest(id, op, rawParams) {
  // 参数白名单校验失败属于协议破坏：fail closed 整组 SIGKILL（业务语法错误在 handler 内单独分类）。
  let params;
  try {
    params = assertWorkerOpAllowed(op, rawParams, {
      isWorkspaceUrl: (url) => resolveScriptInfo(url).inWorkspace === true,
    });
  } catch (error) {
    killSelfGroup(`op_guard:${error && error.code ? error.code : "invalid"}`);
    return;
  }
  const handler = OP_HANDLERS[op];
  if (typeof handler !== "function") { killSelfGroup("unknown_op_handler"); return; }
  try {
    const result = await handler(params);
    if (selfKilled) return;
    sendBroker({ kind: "reply", id, ok: true, result });
  } catch (error) {
    if (selfKilled) return;
    const isUserError = error instanceof JsExprError || !(error && error.code === "cdp_guard");
    sendBroker({
      kind: "reply",
      id,
      ok: false,
      code: clipStr(error && error.code ? error.code : "op_failed", 64),
      error: clipStr(error && error.message ? error.message : String(error), 2048),
      userError: Boolean(isUserError),
    });
  }
}

sock.on("data", (chunk) => {
  if (selfKilled || closing) return;
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  let start = 0;
  for (;;) {
    const nl = buf.indexOf(0x0a, start);
    const end = nl === -1 ? buf.length : nl;
    const pieceLen = end - start;
    if (inBytes + pieceLen > MAX_IN_LINE_BYTES) {
      killSelfGroup("oversize_control_line");
      return;
    }
    if (pieceLen > 0) inChunks.push(buf.subarray(start, end));
    inBytes += pieceLen;
    if (nl === -1) return;
    let lineBuf;
    if (inChunks.length === 0) lineBuf = Buffer.alloc(0);
    else if (inChunks.length === 1) lineBuf = inChunks[0];
    else lineBuf = Buffer.concat(inChunks, inBytes);
    let n = lineBuf.length;
    if (n > 0 && lineBuf[n - 1] === 0x0d) n -= 1;
    inChunks = [];
    inBytes = 0;
    start = nl + 1;
    const slice = n === lineBuf.length ? lineBuf : lineBuf.subarray(0, n);
    handleIncomingLine(slice);
    if (selfKilled) return;
  }
});

// RSS / 不可 dump 自验与 inspector TCP 开启检测（每 400ms 一次；dumpable=0 时 broker 读不到 /proc/<pid>/status 也仍由 Worker 自报）。
// 判定规则在 proc-status.mjs：内核不给 Dumpable 行时看 /proc 文件属主，所以这里不再只认那一行。
function tickWatchdog() {
  if (selfKilled || closing) return;
  try {
    if (typeof inspector.url === "function" && inspector.url()) {
      writeEmergencyLine({ v: 1, kind: "fatal", code: "inspector_tcp_opened", error: "目标进程内 inspector.url() 非空：疑似开启 TCP inspector" });
      killSelfGroup("inspector_tcp_opened");
      return;
    }
  } catch { /* 忽略 */ }
  let rssKb = null;
  let dumpable = null;
  if (isLinuxLike()) {
    const self = readSelfProcStatus();
    rssKb = self.rssKb;
    dumpable = self.dumpable;
    if (dumpable !== 0) {
      writeEmergencyLine({ v: 1, kind: "fatal", code: "dumpable_invariant", error: `本进程不可 dump 自验未通过（dumpable=${dumpable}; ${self.detail}），要求 0` });
      killSelfGroup("dumpable_nonzero");
      return;
    }
  } else {
    try { rssKb = Math.max(0, Math.round(process.memoryUsage().rss / 1024)); } catch { /* 忽略 */ }
  }
  sendBroker({ kind: "rss", rssKb, dumpable });
}
const rssTimer = setInterval(tickWatchdog, RSS_INTERVAL_MS);

// 启动序列：Debugger.enable 完成后立即向 broker 报 workerReady（不读业务源码、不自动放行主线程门控）。
(async () => {
  try {
    await cdp("Debugger.enable", {});
    if (selfKilled) return;
    sendBroker({ kind: "workerReady", pauseSeq, isMainThread: false });
  } catch (error) {
    writeEmergencyLine({ v: 1, kind: "fatal", code: "debugger_enable_failed", error: clipStr(String(error && error.message || error), 512) });
    killSelfGroup("debugger_enable_failed");
  }
})();
