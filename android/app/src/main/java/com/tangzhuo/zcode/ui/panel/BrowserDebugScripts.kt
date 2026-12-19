package com.tangzhuo.zcode.ui.panel

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * 调试三件套（1.7.4）在网页里跑的脚本：注入的捕获脚本 + 调用它的小脚本 + `browser_eval` 的包装。
 *
 * 捕获脚本来自调研探针 `探针/01-浏览器调试捕获逻辑/debug-capture.js`（纯逻辑 11 组检查在 Node 里跑过），
 * 改成直接注入页面（不再带 CommonJS 分支，避免页面自己的 `module` 干扰）并补了：
 *   consoleData() / networkData() / clearSection() / snapshotDom() / describeElement()（含高亮）/
 *   serializeEval() / clearHighlight()；全部只读（高亮是临时 DOM 节点，会清掉），只在内存里留缓冲。
 * 注入用 `evaluateJavascript`（不受页面 CSP 限制），时机：onPageStarted / onPageFinished / 每次工具调用前兜底（见 BrowserPane）。
 * 注意：这个字符串里不能出现 Kotlin 模板（tools/test-browser-bridge.mjs 会原样取出来在 Node 的 vm 里跑）。
 */
object BrowserDebugScripts {
    private val json = Json

    /** 一次 JS 字面量：字符串加引号并转义，null 就是 null。 */
    private fun literal(value: String?): String =
        json.encodeToString(JsonElement.serializer(), value?.let(::JsonPrimitive) ?: kotlinx.serialization.json.JsonNull)

    /** 页面里是否已经装好了捕获脚本（给不返回 JSON 对象的 evaluateJavascript 回调直接用）。 */
    fun installedBoolean(): String =
        "(function(){try{return !!(window.__zcodeDebugCapture && window.__zcodeDebugCapture.ready);}catch(e){return false;}})()"

    /** 同上，返回一段 JSON 文字，给 BrowserController.evaluate 解析。 */
    fun installedProbe(): String =
        "(function(){try{return JSON.stringify({ready: !!(window.__zcodeDebugCapture && window.__zcodeDebugCapture.ready)});}catch(e){return JSON.stringify({ready: false});}})()"

    fun consoleDataCall(): String =
        "(function(){try{return window.__zcodeDebugCapture && window.__zcodeDebugCapture.consoleData ? window.__zcodeDebugCapture.consoleData() : JSON.stringify({console:[],errors:[],dropped:{console:0,errors:0}});}catch(e){return JSON.stringify({console:[],errors:[],dropped:{console:0,errors:0}});}})()"

    fun networkDataCall(): String =
        "(function(){try{return window.__zcodeDebugCapture && window.__zcodeDebugCapture.networkData ? window.__zcodeDebugCapture.networkData() : JSON.stringify({network:[],resources:[],dropped:{network:0,resources:0}});}catch(e){return JSON.stringify({network:[],resources:[],dropped:{network:0,resources:0}});}})()"

    fun clearSectionCall(section: String): String =
        "(function(){try{if(window.__zcodeDebugCapture && window.__zcodeDebugCapture.clearSection)window.__zcodeDebugCapture.clearSection(${literal(section)});}catch(e){}return JSON.stringify({ok:true});})()"

    fun domSummaryCall(maxChars: Int): String =
        "(function(){try{if(!window.__zcodeDebugCapture)return JSON.stringify({ok:false,reason:'not_installed'});return JSON.stringify(window.__zcodeDebugCapture.snapshotDom({maxChars:${maxChars.coerceIn(DiagnosticLimits.MIN_HTML, DiagnosticLimits.MAX_HTML)}}));}catch(e){return JSON.stringify({ok:false,reason:'execution_error',message:String(e)});}})()"

    fun describeElementCall(selector: String, maxChars: Int, highlight: Boolean): String =
        "(function(){try{if(!window.__zcodeDebugCapture)return JSON.stringify({ok:false,reason:'not_installed'});return JSON.stringify(window.__zcodeDebugCapture.describeElement(${literal(selector)},{maxChars:${maxChars.coerceIn(DiagnosticLimits.MIN_HTML, DiagnosticLimits.MAX_HTML)},highlight:$highlight}));}catch(e){return JSON.stringify({ok:false,reason:'execution_error',message:String(e)});}})()"

    /**
     * `browser_eval`：把模型给的代码当函数体塞进 `(function(){ <code> })()` 里直接执行（不走 eval / new Function，
     * 免得被页面 CSP 的 unsafe-eval 限制挡住），返回值交给注入脚本里的 serializeEval 做 JSON 序列化和截断。
     * evaluateJavascript 不会等 Promise；页面里返回 Promise 会在 serializeEval 之前被拦下（见下）。
     */
    fun evalCall(code: String, maxChars: Int): String = """
(function (serialize, maxChars) {
  try {
    var value = (function () {
${code}
    })();
    if (value && typeof value.then === "function") {
      return JSON.stringify({ ok: false, value: null, truncated: false, error: 'asynchronous (Promise) results are not supported; return a synchronous value' });
    }
    if (typeof serialize !== "function") {
      return JSON.stringify({ ok: false, value: null, truncated: false, error: 'the debug script is not installed' });
    }
    return serialize(value, maxChars);
  } catch (e) {
    var message = String(e && (e.stack || e.message) || e);
    return JSON.stringify({ ok: false, value: null, truncated: false, error: message.slice(0, 4000) });
  }
})(window.__zcodeDebugCapture && window.__zcodeDebugCapture.serializeEval, ${maxChars.coerceIn(1, DiagnosticLimits.MAX_EVAL_CHARS)})
""".trimIndent()

    /**
     * 注入页面的捕获脚本（控制台 / JS 错误 / fetch / XHR / Resource Timing / DOM 摘要 / 元素信息 / 高亮 / eval 序列化）。
     * 约定：全 ES5、页面里挂 `window.__zcodeDebugCapture`，重复注入不重置已有缓冲；任何捕获异常都不能影响页面。
     * 硬要求：捕获时脱敏、条数与体积上限、只存内存。
     */
    fun capture(): String = """
(function (root) {
  "use strict";
  if (!root) return;
  if (root.__zcodeDebugCapture && root.__zcodeDebugCapture.ready) return;

  var DEFAULTS = {
    maxConsole: 100,
    maxErrors: 30,
    maxNetwork: 100,
    maxResources: 100,
    maxConsoleMessage: 1000,
    maxStack: 1200,
    maxUrl: 400,
    maxHeaderValue: 120,
    maxHtml: 4000,
    maxText: 1000,
    maxReportChars: 12000,
    dedupeWindowMs: 15000,
    maskPii: false
  };

  var SENSITIVE_QUERY_KEY = "access_token|refresh_token|id_token|token|auth|authorization|password|passwd|pwd|secret|client_secret|api[_-]?key|apikey|key|signature|sig|session|sessionid|session_id|sid|jsessionid|code|ticket|otp|cookie|set-cookie";
  var SENSITIVE_VALUE_KEY = "access_token|refresh_token|id_token|token|auth|authorization|password|passwd|pwd|secret|client_secret|api[_-]?key|apikey|x-api-key|signature|sig|session|sessionid|session_id|sid|jsessionid|ticket|otp|cookie|set-cookie";
  var SENSITIVE_HEADER_RE = /(?:authorization|proxy-authorization|cookie|set-cookie|token|secret|api[-_]?key|password|passwd|session)/i;
  var URL_ATTRIBUTE_RE = /^(href|src|action|data-url|formaction)$/i;
  var HIGHLIGHT_ID = "zcode-debug-highlight";

  function clampInt(value, min, max, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    n = Math.floor(n);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function truncate(text, max) {
    var s = String(text == null ? "" : text);
    if (!isFinite(max) || max <= 0 || s.length <= max) return s;
    var suffix = "…(+" + (s.length - max) + ")";
    var keep = Math.max(0, max - suffix.length);
    return s.slice(0, keep) + suffix;
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^{}()|[\]\\$]/g, function (ch) { return "\\" + ch; });
  }

  /** 敏感字符串脱敏：Bearer/Basic、JWT、URL 参数、key=value、JSON 片段。 */
  function redactText(value, maskPii) {
    var s = String(value == null ? "" : value);
    s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]+/gi, function (m, p1) { return p1 + " ***"; });
    s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, "[JWT]");
    var queryRe = new RegExp("([?&#](?:" + SENSITIVE_QUERY_KEY + ")=)([^&#\\s\"'<>]+)", "gi");
    s = s.replace(queryRe, function (m, p1) { return p1 + "***"; });
    var pairRe = new RegExp("([\"']?(?:" + SENSITIVE_VALUE_KEY + ")[\"']?\\s*[:=]\\s*)([\"']?)([^\"'&\\s,;}\\]]+)", "gi");
    s = s.replace(pairRe, function (m, p1, p2) { return p1 + p2 + "***"; });
    if (maskPii) {
      s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
      s = s.replace(/(^|[^\d])1[3-9]\d{9}(?!\d)/g, function (m, p1) { return p1 + "[phone]"; });
    }
    return s;
  }

  /** URL 脱敏：userinfo、查询串/片段里的敏感参数、超长截断。 */
  function redactUrl(raw, maxUrl) {
    var s = String(raw == null ? "" : raw);
    if (!s) return "";
    s = redactText(s, false);
    s = s.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^\/@\s]+)@/i, function (m, p1) { return p1 + "***@"; });
    var cut = s.indexOf("?");
    var hash = s.indexOf("#");
    var end = cut >= 0 ? cut : (hash >= 0 ? hash : s.length);
    var base = s.slice(0, end);
    var rest = s.slice(end);
    if (rest) rest = redactText(rest, false);
    s = base + rest;
    if (maxUrl && s.length > maxUrl) s = s.slice(0, maxUrl - 1) + "…";
    return s;
  }

  /** 把 Headers / 数组 / 普通对象统一成 [[name, value], ...]。 */
  function headerPairs(headers) {
    var out = [];
    if (!headers) return out;
    try {
      if (typeof headers.forEach === "function" && typeof headers.get === "function") {
        headers.forEach(function (value, key) {
          out.push([String(key), String(value)]);
        });
      } else if (Object.prototype.toString.call(headers) === "[object Array]") {
        for (var i = 0; i < headers.length; i++) {
          var item = headers[i];
          if (Object.prototype.toString.call(item) === "[object Array]" && item.length >= 2) {
            out.push([String(item[0]), String(item[1])]);
          }
        }
      } else if (typeof headers === "object") {
        var keys = Object.keys(headers);
        for (var j = 0; j < keys.length; j++) {
          out.push([keys[j], String(headers[keys[j]])]);
        }
      }
    } catch (e) {
      // 忽略 headers 读取错误
    }
    return out;
  }

  function redactHeaders(headers, maxValue, SENSITIVE_HEADER_RE) {
    var pairs = headerPairs(headers);
    var out = {};
    for (var i = 0; i < pairs.length; i++) {
      var name = pairs[i][0];
      var lower = name.toLowerCase();
      var value;
      if (SENSITIVE_HEADER_RE.test(lower)) {
        value = "***";
      } else {
        value = truncate(redactText(pairs[i][1], false), maxValue);
      }
      out[name] = value;
    }
    return out;
  }

  function getHeader(headers, name) {
    if (!headers) return null;
    try {
      if (typeof headers.get === "function") {
        var v = headers.get(name);
        return v == null ? null : String(v);
      }
      var pairs = headerPairs(headers);
      var wanted = String(name).toLowerCase();
      for (var i = 0; i < pairs.length; i++) {
        if (pairs[i][0].toLowerCase() === wanted) return pairs[i][1];
      }
    } catch (e) {
      // 忽略
    }
    return null;
  }

  function headerNumber(headers, name) {
    var value = getHeader(headers, name);
    if (value == null) return null;
    var n = Number(value);
    return isFinite(n) ? n : null;
  }

  function createDebugCapture(env, options) {
    env = env || {};
    var win = env.window || {};
    var doc = env.document || win.document || {};
    var opts = {};
    var k;
    for (k in DEFAULTS) if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) opts[k] = DEFAULTS[k];
    if (options) for (k in options) if (Object.prototype.hasOwnProperty.call(options, k) && options[k] !== undefined) opts[k] = options[k];

    var clock = typeof env.now === "function" ? env.now : function () { return Date.now(); };
    var state = {
      installed: false,
      seq: 0,
      console: [],
      errors: [],
      network: [],
      resources: [],
      resourceSeen: {},
      dropped: { console: 0, errors: 0, network: 0, resources: 0 },
      observer: null
    };

    // ── 安全序列化 ───────────────────────────────────────────────────────
    function formatValue(value, depth, seen) {
      if (value === undefined) return "undefined";
      if (value === null) return "null";
      var t = typeof value;
      if (t === "string") return truncate(redactText(value, false), opts.maxConsoleMessage);
      if (t === "number" || t === "boolean" || t === "bigint") return String(value);
      if (t === "function") return "[Function " + (value.name || "anonymous") + "]";
      if (t === "symbol") return String(value);
      if (value && typeof value === "object" && typeof value.stack === "string" && typeof value.message === "string") {
        return truncate(redactText(value.name || "Error") + ": " + redactText(value.message) + "\n" + redactText(value.stack), opts.maxStack);
      }
      if (value && typeof value === "object" && value.nodeType && value.tagName) {
        return "<" + String(value.tagName).toLowerCase() + (value.id ? "#" + value.id : "") + ">";
      }
      if (depth <= 0) return "[Object]";
      if (!value || typeof value !== "object") return String(value);
      if (seen.indexOf(value) >= 0) return "[Circular]";
      seen.push(value);
      var out;
      try {
        if (Object.prototype.toString.call(value) === "[object Array]") {
          var items = [];
          var maxItems = Math.min(value.length, 20);
          for (var i = 0; i < maxItems; i++) items.push(formatValue(value[i], depth - 1, seen));
          if (value.length > maxItems) items.push("…(+" + (value.length - maxItems) + " items)");
          out = "[" + items.join(", ") + "]";
        } else {
          var keys = [];
          try { keys = Object.keys(value); } catch (e) { keys = []; }
          var maxKeys = Math.min(keys.length, 20);
          var pairs = [];
          for (var j = 0; j < maxKeys; j++) {
            var key = keys[j];
            var val;
            try { val = formatValue(value[key], depth - 1, seen); } catch (e2) { val = "[Getter threw]"; }
            pairs.push(JSON.stringify(String(key)) + ":" + val);
          }
          if (keys.length > maxKeys) pairs.push("…(+" + (keys.length - maxKeys) + " keys)");
          out = "{" + pairs.join(", ") + "}";
        }
      } catch (e3) {
        out = "[Unserializable]";
      }
      seen.pop();
      return out;
    }

    // ── 控制台 ──────────────────────────────────────────────────────────
    function publicConsole(entry) {
      return { seq: entry.seq, t: entry.t, level: entry.level, message: entry.message, source: entry.source || "", line: entry.line || 0, count: entry.count };
    }

    function pushConsole(level, args) {
      var parts = [];
      for (var i = 0; i < args.length; i++) parts.push(formatValue(args[i], 3, []));
      var message = truncate(redactText(parts.join(" "), opts.maskPii), opts.maxConsoleMessage);
      var sig = level + "\u0000" + message;
      var now = clock();
      for (var j = state.console.length - 1; j >= 0; j--) {
        var entry = state.console[j];
        if (entry._sig === sig && now - entry.lastT <= opts.dedupeWindowMs) {
          entry.count += 1;
          entry.lastT = now;
          return entry;
        }
      }
      var created = { seq: ++state.seq, t: now, lastT: now, level: level, message: message, count: 1, _sig: sig };
      state.console.push(created);
      if (state.console.length > opts.maxConsole) {
        state.console.shift();
        state.dropped.console += 1;
      }
      return created;
    }

    function installConsole() {
      var c = win.console || env.console;
      if (!c) return;
      var levels = ["log", "info", "warn", "error", "debug"];
      for (var i = 0; i < levels.length; i++) {
        (function (level) {
          var original = c[level];
          if (typeof original !== "function" || original.__zcodeWrapped) return;
          var wrapped = function () {
            try { pushConsole(level, Array.prototype.slice.call(arguments)); } catch (e) { /* 捕获不能影响页面 */ }
            return original.apply(c, arguments);
          };
          wrapped.__zcodeWrapped = true;
          wrapped.__zcodeOriginal = original;
          try { c[level] = wrapped; } catch (e) { /* 只读 console 时放弃 */ }
        })(levels[i]);
      }
    }

    // ── JS 错误 ─────────────────────────────────────────────────────────
    function publicError(entry) {
      return { seq: entry.seq, t: entry.t, kind: entry.kind, message: entry.message, source: entry.source, line: entry.line, col: entry.col, stack: entry.stack, count: entry.count };
    }

    function pushError(kind, message, source, line, col, stack) {
      var msg = truncate(redactText(String(message == null ? "" : message), opts.maskPii), opts.maxConsoleMessage);
      var src = source ? redactUrl(source, opts.maxUrl) : "";
      var ln = Number(line) || 0;
      var cl = Number(col) || 0;
      var st = stack ? truncate(redactText(String(stack), opts.maskPii), opts.maxStack) : "";
      var sig = kind + "\u0000" + msg + "\u0000" + src + "\u0000" + ln + "\u0000" + cl;
      var now = clock();
      for (var i = state.errors.length - 1; i >= 0; i--) {
        var entry = state.errors[i];
        if (entry._sig === sig && now - entry.lastT <= opts.dedupeWindowMs) {
          entry.count += 1;
          entry.lastT = now;
          return entry;
        }
      }
      var created = { seq: ++state.seq, t: now, lastT: now, kind: kind, message: msg, source: src, line: ln, col: cl, stack: st, count: 1, _sig: sig };
      state.errors.push(created);
      if (state.errors.length > opts.maxErrors) {
        state.errors.shift();
        state.dropped.errors += 1;
      }
      return created;
    }

    function installErrors() {
      if (!win || typeof win.addEventListener !== "function") return;
      try {
        win.addEventListener("error", function (event) {
          try {
            var err = event && event.error;
            var message = (event && (event.message || event.error && event.error.message)) || "Script error";
            var source = event && (event.filename || event.sourceId);
            var line = event && (event.lineno || event.lineNumber);
            var col = event && (event.colno || event.columnNumber);
            pushError("error", message, source, line, col, err && err.stack);
          } catch (e) { /* 忽略 */ }
        }, true);
        win.addEventListener("unhandledrejection", function (event) {
          try {
            var reason = event && event.reason;
            var message = reason && (reason.message || String(reason)) || "Unhandled rejection";
            var stack = reason && reason.stack;
            pushError("unhandledrejection", message, "", 0, 0, stack);
          } catch (e) { /* 忽略 */ }
        }, false);
      } catch (e) { /* 忽略 */ }
    }

    // ── 网络 ────────────────────────────────────────────────────────────
    function pushNetwork(entry) {
      state.network.push(entry);
      if (state.network.length > opts.maxNetwork) {
        state.network.shift();
        state.dropped.network += 1;
      }
    }

    function requestMeta(input, init) {
      var method = (init && init.method) || (input && input.method) || "GET";
      var url;
      if (typeof input === "string") url = input;
      else if (input && typeof input.url === "string") url = input.url;
      else if (input && typeof input.href === "string") url = input.href;
      else url = String(input);
      var headers = (init && init.headers) || (input && input.headers) || null;
      return {
        method: String(method).toUpperCase(),
        url: String(url),
        headers: redactHeaders(headers, opts.maxHeaderValue, SENSITIVE_HEADER_RE)
      };
    }

    function recordFetch(meta, id, start, response, error) {
      var entry = {
        seq: id, t: start, source: "fetch", method: meta.method, url: redactUrl(meta.url, opts.maxUrl),
        status: 0, statusText: "", ok: false, durationMs: Math.max(0, Math.round(clock() - start)),
        reqHeaders: meta.headers, resHeaders: {}, type: "", redirected: false, size: null, error: null
      };
      if (response) {
        try {
          entry.status = Number(response.status) || 0;
          entry.statusText = truncate(redactText(response.statusText || "", false), 80);
          entry.ok = !!response.ok;
          entry.type = response.type || "";
          entry.redirected = !!response.redirected;
          entry.resHeaders = redactHeaders(response.headers, opts.maxHeaderValue, SENSITIVE_HEADER_RE);
          entry.size = headerNumber(response.headers, "content-length");
        } catch (e) { /* 忽略 */ }
      }
      if (error) entry.error = truncate(redactText(error && error.message || String(error), false), 300);
      pushNetwork(entry);
    }

    function installFetch() {
      var original = win.fetch;
      if (typeof original !== "function" || original.__zcodeWrapped) return;
      var PromiseImpl = win.Promise || (typeof Promise === "function" ? Promise : null);
      var wrappedFetch = function (input, init) {
        var meta = requestMeta(input, init);
        var start = clock();
        var id = ++state.seq;
        var result;
        try {
          result = original.apply(win, arguments);
        } catch (error) {
          recordFetch(meta, id, start, null, error);
          throw error;
        }
        if (!result || typeof result.then !== "function") {
          recordFetch(meta, id, start, result || null, null);
          return result;
        }
        if (!PromiseImpl) return result;
        // 返回一个新 Promise：页面不处理 rejection 时，unhandledrejection 仍由页面看到的这个 Promise 触发。
        return new PromiseImpl(function (resolve, reject) {
          result.then(function (response) {
            try { recordFetch(meta, id, start, response, null); } catch (e) { /* 忽略 */ }
            resolve(response);
          }, function (error) {
            try { recordFetch(meta, id, start, null, error); } catch (e) { /* 忽略 */ }
            reject(error);
          });
        });
      };
      wrappedFetch.__zcodeWrapped = true;
      wrappedFetch.__zcodeOriginal = original;
      try { win.fetch = wrappedFetch; } catch (e) { /* 只读时放弃 */ }
    }

    function recordXhr(xhr, meta, start, id) {
      var url = meta.url;
      var status = 0;
      var statusText = "";
      var resHeaders = {};
      var size = null;
      try { if (xhr.responseURL) url = xhr.responseURL; } catch (e) { /* 忽略 */ }
      try { status = Number(xhr.status) || 0; } catch (e) { /* 忽略 */ }
      try { statusText = xhr.statusText || ""; } catch (e) { /* 忽略 */ }
      try {
        if (typeof xhr.getResponseHeader === "function") {
          var ct = xhr.getResponseHeader("content-type");
          var cl = xhr.getResponseHeader("content-length");
          if (ct != null) resHeaders["content-type"] = ct;
          if (cl != null) resHeaders["content-length"] = cl;
        }
      } catch (e) { /* 忽略 */ }
      try {
        if (typeof xhr.responseText === "string") size = xhr.responseText.length;
        else if (xhr.response && typeof xhr.response.byteLength === "number") size = xhr.response.byteLength;
      } catch (e) { /* 忽略 */ }
      pushNetwork({
        seq: id, t: start, source: "xhr", method: meta.method || "GET", url: redactUrl(url, opts.maxUrl),
        status: status, statusText: truncate(redactText(statusText, false), 80),
        ok: status >= 200 && status < 300,
        durationMs: Math.max(0, Math.round(clock() - start)),
        reqHeaders: meta.headers || {}, resHeaders: redactHeaders(resHeaders, opts.maxHeaderValue, SENSITIVE_HEADER_RE),
        type: "xhr", redirected: false, size: size,
        error: status === 0 ? "network_error_or_cors_or_aborted" : null
      });
    }

    function installXhr() {
      var Xhr = win.XMLHttpRequest;
      var proto = Xhr && Xhr.prototype;
      if (!proto || proto.__zcodeWrapped) return;
      var metaMap = typeof WeakMap === "function" ? new WeakMap() : null;
      function metaOf(xhr) {
        if (metaMap) {
          var found = metaMap.get(xhr);
          if (!found) { found = { headers: {} }; metaMap.set(xhr, found); }
          return found;
        }
        if (!xhr.__zcodeXhr) xhr.__zcodeXhr = { headers: {} };
        return xhr.__zcodeXhr;
      }
      var originalOpen = proto.open;
      var originalSet = proto.setRequestHeader;
      var originalSend = proto.send;
      proto.open = function (method, url) {
        var meta = metaOf(this);
        meta.method = String(method || "GET").toUpperCase();
        meta.url = String(url || "");
        meta.headers = {};
        meta.recorded = false;
        return originalOpen.apply(this, arguments);
      };
      proto.setRequestHeader = function (name, value) {
        var meta = metaOf(this);
        try {
          var redacted = redactHeaders([[name, value]], opts.maxHeaderValue, SENSITIVE_HEADER_RE);
          meta.headers[name] = redacted[name];
        } catch (e) { /* 忽略 */ }
        return originalSet.apply(this, arguments);
      };
      proto.send = function () {
        var xhr = this;
        var meta = metaOf(xhr);
        var start = clock();
        var id = ++state.seq;
        meta.recorded = false;
        if (typeof xhr.addEventListener === "function") {
          xhr.addEventListener("loadend", function () {
            if (meta.recorded) return;
            meta.recorded = true;
            try { recordXhr(xhr, meta, start, id); } catch (e) { /* 忽略 */ }
          }, false);
        }
        try {
          return originalSend.apply(this, arguments);
        } catch (error) {
          if (!meta.recorded) {
            meta.recorded = true;
            pushNetwork({
              seq: id, t: start, source: "xhr", method: meta.method || "GET", url: redactUrl(meta.url, opts.maxUrl),
              status: 0, statusText: "", ok: false, durationMs: Math.max(0, Math.round(clock() - start)),
              reqHeaders: meta.headers || {}, resHeaders: {}, type: "xhr", redirected: false, size: null,
              error: truncate(redactText(error && error.message || String(error), false), 300)
            });
          }
          throw error;
        }
      };
      proto.__zcodeWrapped = true;
    }

    // ── Resource Timing（只看得到名字/耗时/大小，没有状态码和头）──────────
    function publicResource(entry) {
      return {
        seq: entry.seq, t: entry.t, name: entry.name, initiatorType: entry.initiatorType,
        startTime: entry.startTime, durationMs: entry.durationMs, transferSize: entry.transferSize,
        encodedBodySize: entry.encodedBodySize, decodedBodySize: entry.decodedBodySize, count: entry.count
      };
    }

    function addResourceEntries(entries) {
      if (!entries || !entries.length) return;
      var limit = Math.min(entries.length, 500);
      for (var i = 0; i < limit; i++) {
        var raw = entries[i];
        if (!raw) continue;
        var name = redactUrl(raw.name || "", opts.maxUrl);
        var startTime = Math.round(Number(raw.startTime) || 0);
        var duration = Math.round(Number(raw.duration) || 0);
        var kind = String(raw.initiatorType || "");
        var key = name + "|" + startTime + "|" + duration + "|" + kind;
        var found = null;
        for (var j = state.resources.length - 1; j >= 0; j--) {
          if (state.resources[j]._key === key) { found = state.resources[j]; break; }
        }
        if (found) {
          found.count += 1;
          continue;
        }
        // 已经收过、后来被清掉或被上限挤掉的资源不再从 Performance 缓冲里反复捞回来。
        if (state.resourceSeen[key]) continue;
        state.resourceSeen[key] = true;
        state.resources.push({
          seq: ++state.seq, t: clock(), _key: key, name: name, initiatorType: kind,
          startTime: startTime, durationMs: duration,
          transferSize: typeof raw.transferSize === "number" ? raw.transferSize : null,
          encodedBodySize: typeof raw.encodedBodySize === "number" ? raw.encodedBodySize : null,
          decodedBodySize: typeof raw.decodedBodySize === "number" ? raw.decodedBodySize : null,
          count: 1
        });
        if (state.resources.length > opts.maxResources) {
          state.resources.shift();
          state.dropped.resources += 1;
        }
      }
    }

    function collectResources() {
      var perf = env.performance || win.performance;
      if (!perf || typeof perf.getEntriesByType !== "function") return;
      try {
        addResourceEntries(perf.getEntriesByType("resource"));
      } catch (e) { /* 忽略 */ }
    }

    function installResources() {
      var PO = env.PerformanceObserver || win.PerformanceObserver || (typeof PerformanceObserver !== "undefined" ? PerformanceObserver : null);
      if (PO && !state.observer) {
        try {
          state.observer = new PO(function (list) {
            try {
              var entries = list && typeof list.getEntries === "function" ? list.getEntries() : list;
              addResourceEntries(entries);
            } catch (e) { /* 忽略 */ }
          });
          try {
            state.observer.observe({ type: "resource", buffered: true });
          } catch (e1) {
            state.observer.observe({ entryTypes: ["resource"] });
          }
        } catch (e2) {
          state.observer = null;
        }
      }
      collectResources();
    }

    // ── DOM 摘要 / 元素信息 / 高亮（只读；高亮是临时节点）────────────────
    function countNodes(selector, tag) {
      try {
        if (typeof doc.getElementsByTagName === "function") return doc.getElementsByTagName(tag).length;
        if (typeof doc.querySelectorAll === "function") return doc.querySelectorAll(selector).length;
      } catch (e) { /* 忽略 */ }
      return 0;
    }

    function currentUrl() {
      return (doc.location && doc.location.href) || (win.location && win.location.href) || "";
    }

    function clearHighlight() {
      try {
        var old = null;
        if (typeof doc.getElementById === "function") old = doc.getElementById(HIGHLIGHT_ID);
        if (!old && typeof doc.querySelector === "function") {
          try { old = doc.querySelector("#" + HIGHLIGHT_ID); } catch (e0) { old = null; }
        }
        if (old && old.parentNode && typeof old.parentNode.removeChild === "function") old.parentNode.removeChild(old);
      } catch (e) { /* 忽略 */ }
    }

    function drawHighlight(el) {
      try {
        if (!doc || typeof doc.createElement !== "function" || !doc.documentElement || typeof doc.documentElement.appendChild !== "function") return false;
        var r = el.getBoundingClientRect();
        var box = doc.createElement("div");
        box.id = HIGHLIGHT_ID;
        if (typeof box.setAttribute === "function") box.setAttribute("data-zcode-debug-highlight", "1");
        if (box.style) {
          box.style.position = "fixed";
          box.style.left = r.left + "px";
          box.style.top = r.top + "px";
          box.style.width = r.width + "px";
          box.style.height = r.height + "px";
          box.style.border = "2px solid #ff3b30";
          box.style.background = "rgba(255, 59, 48, 0.12)";
          box.style.boxSizing = "border-box";
          box.style.pointerEvents = "none";
          box.style.zIndex = "2147483647";
        }
        doc.documentElement.appendChild(box);
        return true;
      } catch (e) {
        return false;
      }
    }

    function snapshotDom(options) {
      var o = options || {};
      var maxChars = clampInt(o.maxChars, 100, 16000, opts.maxHtml);
      var maxText = clampInt(o.maxText, 0, 10000, opts.maxText);
      clearHighlight();
      var root = doc.documentElement || {};
      var body = doc.body || {};
      var html = "";
      try { html = String(root.outerHTML || ""); } catch (e) { /* 忽略 */ }
      var text = "";
      try { text = String(body.innerText || body.textContent || "").replace(/\s+/g, " ").trim(); } catch (e) { /* 忽略 */ }
      var redactedHtml = redactText(html, false);
      var redactedText = redactText(text, opts.maskPii);
      var url = currentUrl();
      return {
        ok: true,
        url: redactUrl(url, opts.maxUrl),
        title: truncate(redactText(doc.title || "", false), 200),
        viewport: {
          width: Number(win.innerWidth) || 0,
          height: Number(win.innerHeight) || 0,
          dpr: Number(win.devicePixelRatio) || 1
        },
        counts: {
          elements: countNodes("*", "*"),
          scripts: countNodes("script", "script"),
          stylesheets: doc.styleSheets && typeof doc.styleSheets.length === "number" ? doc.styleSheets.length : countNodes("style", "style"),
          images: countNodes("img", "img"),
          iframes: countNodes("iframe", "iframe")
        },
        text: truncate(redactedText, maxText),
        textTruncated: redactedText.length > maxText,
        html: truncate(redactedHtml, maxChars),
        htmlTruncated: redactedHtml.length > maxChars,
        htmlLength: redactedHtml.length
      };
    }

    function collectAttributes(el) {
      var out = [];
      try {
        var attrs = el.attributes;
        if (!attrs) return out;
        if (typeof attrs.length === "number") {
          for (var i = 0; i < Math.min(attrs.length, 30); i++) {
            var a = attrs[i];
            if (!a) continue;
            var name = String(a.name || "");
            var value = String(a.value == null ? "" : a.value);
            if (URL_ATTRIBUTE_RE.test(name)) value = redactUrl(value, opts.maxUrl);
            else value = truncate(redactText(value, false), 200);
            if ((name.toLowerCase() === "value") && String(el.tagName || "").toLowerCase() === "input" && String(el.type || "").toLowerCase() === "password") {
              value = "***";
            }
            out.push({ name: name, value: value });
          }
        }
      } catch (e) { /* 忽略 */ }
      return out;
    }

    function describeElement(selector, options) {
      var o = options || {};
      var maxChars = clampInt(o.maxChars, 100, 16000, opts.maxHtml);
      clearHighlight();
      var el = null;
      try {
        if (typeof doc.querySelector === "function") el = doc.querySelector(selector);
      } catch (e) {
        return { ok: false, reason: "invalid_selector", selector: String(selector), message: String(e && e.message || e) };
      }
      if (!el) return { ok: false, reason: "not_found", selector: String(selector) };
      var highlighted = false;
      if (o.highlight) {
        try { if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", inline: "center" }); } catch (e1) { /* 忽略 */ }
        highlighted = drawHighlight(el);
      }
      var rect = { x: 0, y: 0, width: 0, height: 0 };
      try {
        var r = el.getBoundingClientRect();
        rect = {
          x: Math.round(Number(r.left) * 100) / 100,
          y: Math.round(Number(r.top) * 100) / 100,
          width: Math.round(Number(r.width) * 100) / 100,
          height: Math.round(Number(r.height) * 100) / 100
        };
      } catch (e) { /* 忽略 */ }
      var computed = {};
      var style = null;
      try {
        var getComputed = win.getComputedStyle || env.getComputedStyle;
        if (typeof getComputed === "function") style = getComputed.call(win, el);
      } catch (e) { /* 忽略 */ }
      if (style) {
        var props = ["display", "position", "visibility", "opacity", "color", "backgroundColor", "fontSize", "fontFamily", "overflow", "zIndex", "boxSizing", "margin", "padding"];
        for (var i = 0; i < props.length; i++) {
          var prop = props[i];
          var value = null;
          try {
            if (typeof style[prop] === "string" && style[prop] !== "") value = style[prop];
            else if (typeof style.getPropertyValue === "function") value = style.getPropertyValue(prop.replace(/[A-Z]/g, function (m) { return "-" + m.toLowerCase(); }));
          } catch (e2) { value = null; }
          if (value != null && value !== "") computed[prop] = truncate(redactText(String(value), false), 120);
        }
      }
      var html = "";
      try { html = String(el.outerHTML || ""); } catch (e3) { /* 忽略 */ }
      var redactedHtml = redactText(html, false);
      if (String(el.tagName || "").toLowerCase() === "input" && String(el.type || "").toLowerCase() === "password") {
        // 密码框的值不采：outerHTML 里的 value 属性也打码（属性表那边同样处理）。
        redactedHtml = redactedHtml.replace(/(\bvalue\s*=\s*)(["']?)[^"'\s>]*/i, function (m, p1, p2) { return p1 + p2 + "***"; });
      }
      var text = "";
      try { text = String(el.innerText || el.textContent || "").trim(); } catch (e4) { /* 忽略 */ }
      var classes = [];
      try {
        if (el.classList && typeof el.classList.length === "number") {
          for (var c = 0; c < Math.min(el.classList.length, 20); c++) classes.push(String(el.classList[c]));
        } else if (typeof el.className === "string") {
          classes = el.className.split(/\s+/).filter(Boolean).slice(0, 20);
        }
      } catch (e5) { /* 忽略 */ }
      return {
        ok: true,
        url: redactUrl(currentUrl(), opts.maxUrl),
        selector: String(selector),
        tag: String(el.tagName || "").toLowerCase(),
        id: String(el.id || ""),
        classes: classes,
        rect: rect,
        computed: computed,
        attributes: collectAttributes(el),
        text: truncate(redactText(text, opts.maskPii), 300),
        outerHTML: truncate(redactedHtml, maxChars),
        outerHTMLTruncated: redactedHtml.length > maxChars,
        highlighted: highlighted
      };
    }

    // ── 报告 / 分节数据 / eval 序列化（带输出体积上限）────────────────────
    function cloneEntry(entry) {
      var out = {};
      for (var key in entry) {
        if (!Object.prototype.hasOwnProperty.call(entry, key)) continue;
        if (key === "_sig" || key === "_key" || key === "lastT") continue;
        out[key] = entry[key];
      }
      return out;
    }

    function buildReport(options) {
      var o = options || {};
      var maxChars = clampInt(o.maxChars, 300, 60000, opts.maxReportChars);
      var out = {
        ok: true,
        generatedAt: clock(),
        url: redactUrl(currentUrl(), opts.maxUrl),
        title: truncate(redactText(doc.title || "", false), 200),
        limits: {
          console: opts.maxConsole, errors: opts.maxErrors, network: opts.maxNetwork, resources: opts.maxResources,
          message: opts.maxConsoleMessage, url: opts.maxUrl, reportChars: maxChars
        },
        dropped: {
          console: state.dropped.console, errors: state.dropped.errors, network: state.dropped.network, resources: state.dropped.resources
        },
        omitted: { console: 0, errors: 0, network: 0, resources: 0 },
        truncated: false,
        console: state.console.map(publicConsole),
        errors: state.errors.map(publicError),
        network: state.network.map(cloneEntry),
        resources: state.resources.map(publicResource)
      };
      if (o.dom) out.dom = snapshotDom(o.dom === true ? {} : o.dom);
      var json = JSON.stringify(out);
      var sections = ["console", "errors", "network", "resources"];
      var guard = 0;
      while (json.length > maxChars && guard < 5000) {
        guard += 1;
        var target = null;
        var maxLen = -1;
        for (var i = 0; i < sections.length; i++) {
          var name = sections[i];
          if (!out[name] || out[name].length === 0) continue;
          var len = JSON.stringify(out[name]).length;
          if (len > maxLen) { maxLen = len; target = name; }
        }
        if (!target) break;
        out[target].shift();
        out.omitted[target] += 1;
        out.truncated = true;
        json = JSON.stringify(out);
      }
      if (json.length > maxChars) {
        delete out.dom;
        out.truncated = true;
        json = JSON.stringify(out);
      }
      if (json.length > maxChars) {
        out.console = [];
        out.errors = [];
        out.network = [];
        out.resources = [];
        json = JSON.stringify(out);
      }
      return json;
    }

    function consoleData() {
      return JSON.stringify({
        console: state.console.map(publicConsole),
        errors: state.errors.map(publicError),
        dropped: { console: state.dropped.console, errors: state.dropped.errors }
      });
    }

    function networkData() {
      collectResources();
      return JSON.stringify({
        network: state.network.map(cloneEntry),
        resources: state.resources.map(publicResource),
        dropped: { network: state.dropped.network, resources: state.dropped.resources }
      });
    }

    /** browser_eval 的返回值：JSON 序列化 + 截断（结果必须是合法的 JSON 值；超长时变成截断后的字符串并标 truncated）。 */
    function serializeEval(value, maxChars) {
      var cap = clampInt(maxChars, 1, 16000, 8000);
      var serialized;
      try {
        serialized = JSON.stringify(value, function (k, v) {
          if (typeof v === "bigint") return String(v);
          if (typeof v === "function") return "[Function " + (v.name || "anonymous") + "]";
          if (typeof v === "symbol") return String(v);
          return v;
        });
      } catch (e1) {
        return JSON.stringify({ ok: false, value: null, truncated: false, error: "the result is not JSON-serializable: " + String(e1 && e1.message || e1) });
      }
      if (serialized === undefined) serialized = "null";
      var truncated = serialized.length > cap;
      var parsed;
      if (truncated) {
        parsed = serialized.slice(0, Math.max(0, cap - 1)) + "…";
      } else {
        try { parsed = JSON.parse(serialized); } catch (e2) { parsed = serialized; }
      }
      return JSON.stringify({ ok: true, value: parsed, truncated: truncated, error: null });
    }

    function clear() {
      state.seq = 0;
      state.console = [];
      state.errors = [];
      state.network = [];
      state.resources = [];
      state.dropped = { console: 0, errors: 0, network: 0, resources: 0 };
      clearHighlight();
    }

    function clearSection(section) {
      var name = String(section || "all").toLowerCase();
      if (name === "console") {
        state.console = [];
        state.errors = [];
        state.dropped.console = 0;
        state.dropped.errors = 0;
      } else if (name === "network") {
        state.network = [];
        state.resources = [];
        state.dropped.network = 0;
        state.dropped.resources = 0;
      } else {
        clear();
      }
    }

    function install() {
      if (state.installed) return api;
      state.installed = true;
      installConsole();
      installErrors();
      installFetch();
      installXhr();
      installResources();
      return api;
    }

    var api = {
      ready: true,
      install: install,
      clear: clear,
      clearSection: clearSection,
      report: buildReport,
      consoleData: consoleData,
      networkData: networkData,
      snapshotDom: snapshotDom,
      describeElement: describeElement,
      clearHighlight: clearHighlight,
      collectResources: collectResources,
      serializeEval: serializeEval,
      redactText: function (text) { return redactText(text, opts.maskPii); },
      redactUrl: function (url) { return redactUrl(url, opts.maxUrl); },
      redactHeaders: function (headers) { return redactHeaders(headers, opts.maxHeaderValue, SENSITIVE_HEADER_RE); },
      limits: function () { return opts; },
      state: function () { return { seq: state.seq, console: state.console, errors: state.errors, network: state.network, resources: state.resources, dropped: state.dropped }; }
    };
    return api;
  }

  try {
    var api = createDebugCapture({
      window: root,
      console: root.console,
      document: root.document,
      performance: root.performance,
      PerformanceObserver: root.PerformanceObserver
    });
    root.__zcodeDebugCapture = api;
    api.install();
  } catch (e) {
    // 注入失败不能影响页面
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));
""".trimIndent()
}
