export class CdpGuardError extends Error {
  constructor(message, code = "cdp_guard") {
    super(message);
    this.name = "CdpGuardError";
    this.code = code;
  }
}

export const ALLOWED_CDP_METHODS = Object.freeze([
  "Debugger.enable",
  "Debugger.setBreakpointByUrl",
  "Debugger.removeBreakpoint",
  "Debugger.resume",
  "Debugger.pause",
  "Debugger.stepOver",
  "Debugger.stepInto",
  "Debugger.stepOut",
  "Debugger.getScriptSource",
  "Runtime.getProperties",
]);
const ALLOWED_CDP_SET = new Set(ALLOWED_CDP_METHODS);

export const FORBIDDEN_CDP_METHODS = Object.freeze([
  "Runtime.evaluate", "Runtime.callFunctionOn", "Runtime.evaluateOnCallFrame", "Debugger.evaluateOnCallFrame",
  "Debugger.setVariableValue", "Debugger.restartFrame", "Debugger.setReturnValue", "Debugger.setScriptSource",
  "Runtime.runScript", "Runtime.compileScript", "Runtime.terminateExecution", "Debugger.terminateExecution",
  "HeapProfiler.enable", "HeapProfiler.takeHeapSnapshot", "Profiler.enable", "Profiler.start",
  "Target.createTarget", "Target.attachToTarget", "NodeWorker.sendMessageToWorker", "NodeWorker.enable",
  "NodeRuntime.notifyWhenWaitingForDebugger", "Debugger.setPauseOnExceptions",
]);

export const ALLOWED_CDP_EVENTS = Object.freeze([
  "Debugger.paused",
  "Debugger.resumed",
  "Debugger.scriptParsed",
]);
const ALLOWED_CDP_EVENT_SET = new Set(ALLOWED_CDP_EVENTS);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertKeys(params, allowed, method) {
  for (const key of Object.keys(params)) {
    if (!allowed.includes(key)) {
      if (key === "condition" || key === "terminateOnResume" || key === "urlRegex") {
        throw new CdpGuardError(`${method} 禁止参数 ${key}`, "cdp_param_forbidden");
      }
      throw new CdpGuardError(`${method} 不认识的参数：${String(key).slice(0, 64)}`, "cdp_param_unknown");
    }
  }
  for (const banned of ["condition", "terminateOnResume", "urlRegex", "accessorPropertiesOnly"]) {
    if (banned in params) throw new CdpGuardError(`${method} 禁止字段 ${banned}`, "cdp_param_forbidden");
  }
}

function assertInt(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new CdpGuardError(`${label} 必须是 ${min}–${max} 的整数`, "cdp_param_int");
  }
}

/**
 * CDP 方法 + 参数 + objectId/scriptId/breakpointId 归属双重白名单。
 * 返回裁剪后的全新 params 对象；ctx 需要提供对应域的归属/工作区谓词，缺谓词一律拒绝（fail closed）。
 */
export function assertCdpAllowed(method, params = {}, ctx = {}) {
  if (typeof method !== "string" || !/^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/.test(method)) {
    throw new CdpGuardError("非法 CDP 方法名", "cdp_method_shape");
  }
  if (!ALLOWED_CDP_SET.has(method)) {
    throw new CdpGuardError(`CDP 方法不在白名单内（已禁用求值/调用/修改/Profiler/Target/NodeWorker 等）：${method}`, "cdp_method_forbidden");
  }
  if (!isPlainObject(params)) throw new CdpGuardError(`${method} params 必须是普通对象`, "cdp_params_shape");

  switch (method) {
    case "Debugger.enable":
    case "Debugger.resume":
    case "Debugger.pause":
    case "Debugger.stepOver":
    case "Debugger.stepInto":
    case "Debugger.stepOut":
      assertKeys(params, [], method);
      return { method, params: {} };

    case "Debugger.setBreakpointByUrl": {
      assertKeys(params, ["url", "lineNumber", "columnNumber"], method);
      assertInt(params.lineNumber, 0, 2147483646, "lineNumber");
      if (typeof params.url !== "string" || params.url.length === 0 || params.url.length > 4096 || !params.url.startsWith("file://")) {
        throw new CdpGuardError("setBreakpointByUrl 只接受 file:// 工作区 URL", "cdp_url_shape");
      }
      if (typeof ctx.isWorkspaceUrl !== "function" || ctx.isWorkspaceUrl(params.url) !== true) {
        throw new CdpGuardError("setBreakpointByUrl 的 url 未通过工作区核验", "cdp_url_owner");
      }
      const clean = { url: params.url, lineNumber: params.lineNumber };
      if (params.columnNumber !== undefined) {
        assertInt(params.columnNumber, 0, 2147483646, "columnNumber");
        clean.columnNumber = params.columnNumber;
      }
      return { method, params: clean };
    }

    case "Debugger.removeBreakpoint": {
      assertKeys(params, ["breakpointId"], method);
      if (typeof params.breakpointId !== "string" || params.breakpointId.length === 0 || params.breakpointId.length > 512) {
        throw new CdpGuardError("breakpointId 非法", "cdp_breakpoint_id");
      }
      if (typeof ctx.isOwnedBreakpoint !== "function" || ctx.isOwnedBreakpoint(params.breakpointId) !== true) {
        throw new CdpGuardError("breakpointId 不属于本会话调试器拥有的断点", "cdp_breakpoint_owner");
      }
      return { method, params: { breakpointId: params.breakpointId } };
    }

    case "Debugger.getScriptSource": {
      assertKeys(params, ["scriptId"], method);
      if (typeof params.scriptId !== "string" || params.scriptId.length === 0 || params.scriptId.length > 128) {
        throw new CdpGuardError("scriptId 非法", "cdp_script_id");
      }
      if (typeof ctx.isWorkspaceScriptId !== "function" || ctx.isWorkspaceScriptId(params.scriptId) !== true) {
        throw new CdpGuardError("getScriptSource 仅限已核验的工作区脚本 scriptId", "cdp_script_owner");
      }
      return { method, params: { scriptId: params.scriptId } };
    }

    case "Runtime.getProperties": {
      assertKeys(params, ["objectId", "ownProperties"], method);
      if (typeof params.objectId !== "string" || params.objectId.length === 0 || params.objectId.length > 256) {
        throw new CdpGuardError("objectId 非法", "cdp_object_id");
      }
      if (params.ownProperties !== undefined && params.ownProperties !== true) {
        throw new CdpGuardError("Runtime.getProperties 必须 ownProperties=true（不下钻原型链）", "cdp_own_props");
      }
      if (typeof ctx.isOwnedObjectId !== "function" || ctx.isOwnedObjectId(params.objectId) !== true) {
        throw new CdpGuardError("objectId 未通过归属核验（非当前暂停会话产生的对象句柄）", "cdp_object_owner");
      }
      return { method, params: { objectId: params.objectId, ownProperties: true } };
    }

    default:
      throw new CdpGuardError(`未实现的 CDP 白名单分支：${method}`, "cdp_method_branch");
  }
}

export function isAllowedCdpEvent(method) {
  return typeof method === "string" && ALLOWED_CDP_EVENT_SET.has(method);
}

const HANDLE_RE = /^h[0-9]{1,12}$/;

/**
 * broker -> Worker 结构化控制操作白名单与参数校验（两侧都跑同一函数）。
 * 校验失败在 Worker 侧视为控制协议破坏（fail closed）；业务层错误（如表达式语法错）在操作内部处理、不断连。
 */
export function assertWorkerOpAllowed(op, params = {}, ctx = {}) {
  if (typeof op !== "string" || !isPlainObject(params)) throw new CdpGuardError("Worker 操作名/参数形状非法", "op_shape");
  switch (op) {
    case "ping":
    case "pause":
    case "backtrace":
    case "go":
      assertKeys(params, [], `op:${op}`);
      return {};
    case "setInitialBreakpoints": {
      assertKeys(params, ["items", "entryUrl"], `op:${op}`);
      if (!Array.isArray(params.items) || params.items.length > 129) throw new CdpGuardError("初始断点数超过上限", "op_items");
      if (typeof params.entryUrl !== "string" || !params.entryUrl.startsWith("file://")) throw new CdpGuardError("entryUrl 非法", "op_entry_url");
      if (typeof ctx.isWorkspaceUrl === "function" && !ctx.isWorkspaceUrl(params.entryUrl)) {
        throw new CdpGuardError("entryUrl 未通过工作区核验", "op_entry_owner");
      }
      const items = params.items.map((item) => {
        if (!isPlainObject(item)) throw new CdpGuardError("断点项必须是对象", "op_item_shape");
        assertKeys(item, ["key", "url", "line"], "断点项");
        if (typeof item.key !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(item.key)) throw new CdpGuardError("断点 key 非法", "op_key");
        if (typeof item.url !== "string" || !item.url.startsWith("file://") || item.url.length > 4096) throw new CdpGuardError("断点 url 非法", "op_url");
        if (typeof ctx.isWorkspaceUrl !== "function" || !ctx.isWorkspaceUrl(item.url)) {
          throw new CdpGuardError("断点 url 未通过工作区核验", "op_url_owner");
        }
        assertInt(item.line, 1, 2147483646, "断点 line");
        return { key: item.key, url: item.url, line: item.line };
      });
      return { items, entryUrl: params.entryUrl };
    }
    case "setBreakpoint": {
      assertKeys(params, ["url", "line", "ownerKey"], `op:${op}`);
      if (typeof params.url !== "string" || !params.url.startsWith("file://") || params.url.length > 4096) throw new CdpGuardError("断点 url 非法", "op_url");
      if (typeof ctx.isWorkspaceUrl !== "function" || !ctx.isWorkspaceUrl(params.url)) {
        throw new CdpGuardError("断点 url 未通过工作区核验", "op_url_owner");
      }
      assertInt(params.line, 1, 2147483646, "line");
      if (typeof params.ownerKey !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(params.ownerKey)) throw new CdpGuardError("ownerKey 非法", "op_owner_key");
      return { url: params.url, line: params.line, ownerKey: params.ownerKey };
    }
    case "removeBreakpoint": {
      assertKeys(params, ["breakpointId", "ownerKey"], `op:${op}`);
      if (typeof params.breakpointId !== "string" || params.breakpointId.length === 0 || params.breakpointId.length > 512) {
        throw new CdpGuardError("breakpointId 非法", "op_bp_id");
      }
      if (typeof params.ownerKey !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(params.ownerKey)) throw new CdpGuardError("ownerKey 非法", "op_owner_key");
      return { breakpointId: params.breakpointId, ownerKey: params.ownerKey };
    }
    case "resume": {
      assertKeys(params, ["action"], `op:${op}`);
      if (!["continue", "step", "next", "finish"].includes(params.action)) throw new CdpGuardError("resume action 非法", "op_action");
      return { action: params.action };
    }
    case "locals": {
      assertKeys(params, ["frame"], `op:${op}`);
      const frame = params.frame === undefined ? 0 : params.frame;
      assertInt(frame, 0, 31, "frame");
      return { frame };
    }
    case "properties": {
      assertKeys(params, ["handle", "maxProperties"], `op:${op}`);
      if (typeof params.handle !== "string" || !HANDLE_RE.test(params.handle)) throw new CdpGuardError("handle 格式非法", "op_handle");
      const maxProperties = params.maxProperties === undefined ? 64 : params.maxProperties;
      assertInt(maxProperties, 1, 128, "maxProperties");
      return { handle: params.handle, maxProperties };
    }
    case "print": {
      assertKeys(params, ["expression", "frame"], `op:${op}`);
      if (typeof params.expression !== "string" || params.expression.length < 1 || params.expression.length > 512) {
        throw new CdpGuardError("expression 必须是 1–512 字符", "op_expression");
      }
      const frame = params.frame === undefined ? 0 : params.frame;
      assertInt(frame, 0, 31, "frame");
      return { expression: params.expression, frame };
    }
    default:
      throw new CdpGuardError(`未知的 Worker 控制操作：${String(op).slice(0, 64)}`, "op_unknown");
  }
}
