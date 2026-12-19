package com.tangzhuo.zcode.ui.panel

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/** 内置浏览器的工具名和错误码（名字和 engine/browser-mcp.mjs、engine/browser-bridge.mjs 里登记的一致；加工具三处一起改）。 */
object BrowserTools {
    const val OPEN = "browser_open"
    const val READ = "browser_read"
    const val CLICK = "browser_click"
    const val TYPE = "browser_type"
    const val SCROLL = "browser_scroll"
    const val STATE = "browser_state"
    /** 1.5.8 加的：后退 / 前进 / 刷新（界面上一直有这三个键，模型以前只能靠重新打开）。 */
    const val NAVIGATE = "browser_navigate"
    /** 1.5.8：等页面里的某个元素、某段文字出现（现代页面点了以后是异步渲染的，固定延时不可靠）。 */
    const val WAIT = "browser_wait"
    /** 1.5.8：标签页——列出、新建、关闭、切换。 */
    const val TABS = "browser_tabs"
    /** 1.4.2 加的：转 PDF（实现在 BrowserCapture）。 */
    const val PDF = "browser_pdf"
    /** 竖屏版加的：给模型的截图（实现在 BrowserCapture，面板没显示时走 OffscreenPageRenderer）。面板上的截图、录屏按钮还是只给用户用。 */
    const val SCREENSHOT = "browser_screenshot"
    /**
     * 1.5.9 加的：把一份文档（PDF、Word、Excel、PPT）的第一页画成图给模型看。
     * 它借浏览器的这条桥（界面进程才有 WebView），但不碰网页也不碰标签页：用查看文档的那套网页库离屏渲染（见 DocumentViewer）。
     */
    const val DOCUMENT_SCREENSHOT = "document_screenshot"
    /**
     * 1.6.1 加的：把一份文档（PDF / Word / Excel / PPT）或一张图片转成 PDF 文件。
     * 和 [DOCUMENT_SCREENSHOT] 一样借这条桥（只有界面进程才有离屏 WebView），不碰网页也不碰标签页。
     */
    const val DOCUMENT_PDF = "document_pdf"
    /**
     * 1.7.4 加的调试三件套（只读）：控制台 / JS 报错、网络请求元数据、DOM 与元素样式。
     * 捕获在页面注入脚本 + 原生 onConsoleMessage（见 BrowserDebugScripts / BrowserDiagnostics），只放内存、脱敏、有上限。
     */
    const val CONSOLE = "browser_console"
    const val NETWORK = "browser_network"
    const val DOM = "browser_dom"
    /**
     * 1.7.4 加的执行页面 JS：能读 cookie / localStorage、能改页面、能带登录态发同源请求。
     * **每次都要用户确认**，永远不能进免确认清单（engine/browser-bridge.mjs 里单独拆表）。
     */
    const val EVAL = "browser_eval"

    /** 桥上的错误码（和上游的九个对齐，这里只会用到这几个）。 */
    const val RENDERER_UNREACHABLE = "renderer_unreachable"
    const val NAVIGATION_BLOCKED = "navigation_blocked"
    const val REF_NOT_FOUND = "ref_not_found"
    const val EXECUTION_ERROR = "execution_error"
    /** 标签页开到上限了：先关一个再开。 */
    const val TOO_MANY_TABS = "too_many_tabs"
    /** 要动的标签不是自己的：模型关不掉、也切不了用户的标签。 */
    const val NOT_OWNED = "not_owned"
}

/** 工具的参数、页面脚本的返回值里的数字。 */
internal fun JsonElement?.asNumber(): Double? = (this as? JsonPrimitive)?.content?.toDoubleOrNull()

/** 模型给的布尔值：JSON 的 true 才算 true（`"true"` 这种字符串不算，免得把 "false" 当真）。 */
internal fun JsonElement?.isJsonTrue(): Boolean = (this as? JsonPrimitive)?.let { !it.isString && it.content == "true" } == true

/**
 * 在网页里跑的脚本（`evaluateJavascript`，只在主框架里）。每个都返回一段 JSON 文字。
 * 约定：读页面时给每个能操作的元素打上 `data-zcode-ref` 属性，之后点击和输入靠它找回；页面一重绘属性就没了，
 * 所以技能里要求模型「页面变了就重新读」。
 */
object BrowserScripts {
    private val json = Json

    /** 查询串：ref 优先（按 `data-zcode-ref` 属性找），否则是调用方给的 CSS 选择器；都没有就是 null。 */
    fun query(ref: String?, selector: String?): String? =
        ref?.takeIf { it.isNotBlank() }?.let { "[data-zcode-ref=" + quote(it) + "]" } ?: selector?.takeIf { it.isNotBlank() }

    /** 读页面：文字（截到 maxChars 个字）和能操作的元素（最多 200 个；不在布局里的、密码框的值不算）。 */
    fun read(maxChars: Int): String = """
(function (maxChars) {
  var nodes = document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[contenteditable=""],[contenteditable="true"]');
  var elements = [];
  var limit = Math.min(nodes.length, 200);
  for (var i = 0; i < limit; i++) {
    var el = nodes[i];
    var rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    var tag = el.tagName.toLowerCase();
    var kind = el.type ? tag + ':' + el.type : tag;
    var name = (el.innerText || el.placeholder || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    var ref = 'e' + i;
    el.setAttribute('data-zcode-ref', ref);
    var item = { ref: ref, kind: kind, name: name };
    if ((tag === 'input' && el.type !== 'password') || tag === 'textarea') item.value = (el.value || '').slice(0, 200);
    if (tag === 'select') item.options = Array.prototype.slice.call(el.options, 0, 20).map(function (o) { return o.value; });
    elements.push(item);
  }
  var text = ((document.body && document.body.innerText) || '').replace(/\n{3,}/g, '\n\n').trim();
  return JSON.stringify({ text: text.slice(0, maxChars), truncated: text.length > maxChars, elements: elements });
})(${maxChars.coerceIn(200, 200000)})
""".trimIndent()

    /** 找一个元素，滚到视口中间，报告它的中心点（真事件的点击要用这个坐标）。 */
    fun resolve(query: String?): String = """
(function (query) {
  var el = query ? document.querySelector(query) : null;
  if (!el) return JSON.stringify({ ok: false, reason: 'not_found' });
  el.scrollIntoView({ block: 'center', inline: 'center' });
  var rect = el.getBoundingClientRect();
  return JSON.stringify({ ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, tag: el.tagName.toLowerCase(), type: el.type || null });
})(${literal(query)})
""".trimIndent()

    /** 页面里自己点击（不是「真」事件，有些站点不认；真事件走 WebView 的触摸事件）。 */
    fun clickInPage(query: String?): String = """
(function (query) {
  var el = query ? document.querySelector(query) : null;
  if (!el) return JSON.stringify({ ok: false, reason: 'not_found' });
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.click();
  return JSON.stringify({ ok: true });
})(${literal(query)})
""".trimIndent()

    /** 往输入框里填字：用原生的 setter 写值，再派发 input / change，受控组件也收得到。下拉框按选项的值或文字选。 */
    fun type(query: String?, text: String): String = """
(function (query, text) {
  var el = query ? document.querySelector(query) : null;
  if (!el) return JSON.stringify({ ok: false, reason: 'not_found' });
  var tag = el.tagName.toLowerCase();
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.focus();
  if (tag === 'select') {
    var options = Array.prototype.slice.call(el.options);
    var wanted = options.filter(function (o) { return o.value === text || o.text === text; })[0];
    if (!wanted) return JSON.stringify({ ok: false, reason: 'no_such_option', options: options.slice(0, 20).map(function (o) { return o.value; }) });
    el.value = wanted.value;
  } else if (tag === 'input' || tag === 'textarea') {
    var proto = tag === 'input' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
  } else if (el.isContentEditable) {
    el.textContent = text;
  } else {
    return JSON.stringify({ ok: false, reason: 'not_editable' });
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return JSON.stringify({ ok: true });
})(${literal(query)}, ${literal(text)})
""".trimIndent()

    /** 滚到最顶（[toTop]）或最底。 */
    fun scrollToEdge(toTop: Boolean): String = """
(function () {
  window.scrollTo(0, ${if (toTop) 0 else "document.documentElement.scrollHeight"});
  return JSON.stringify({ ok: true, scrollY: window.scrollY });
})()
""".trimIndent()

    /** 页面现在的样子：地址、标题、滚动位置。 */
    fun state(): String = "(function () { return JSON.stringify({ url: location.href, title: document.title, scrollX: window.scrollX, scrollY: window.scrollY }); })()"

    /** 立刻滚到页面的某个位置（页面 CSS 像素；没给的就保持不变）。写明 instant：页面自己设了平滑滚动也不等它。 */
    fun scrollTo(top: Double?): String = "(function () { window.scrollTo({ left: window.scrollX, top: ${top ?: "window.scrollY"}, behavior: 'instant' }); return JSON.stringify({ ok: true, scrollY: window.scrollY }); })()"

    /**
     * 整页截图（滚一屏截一张再拼）前后要做的事。
     * 开始前（[pin] = true）：把固定定位、吸顶的元素记下来藏起来——不然每一屏里都会重复一遍导航栏、悬浮按钮；
     * 同时报告页面有多高、视口有多高、现在滚到了哪。藏的时候只藏小的：铺满大半个屏幕的固定元素（整屏的弹窗、
     * 本身就是固定布局的应用）不动，否则有的页面会把正文一起藏掉。
     * 结束后（[pin] = false）：把记下的元素恢复。
     */
    fun pinFixed(pin: Boolean): String = """
(function (pin) {
  var STYLE = 'zcode-capture-style';
  var MARK = 'data-zcode-pinned';
  if (!pin) {
    var style = document.getElementById(STYLE);
    if (style) style.remove();
    var pinned = document.querySelectorAll('[' + MARK + ']');
    for (var j = 0; j < pinned.length; j++) pinned[j].removeAttribute(MARK);
    return JSON.stringify({ ok: true });
  }
  if (!document.getElementById(STYLE)) {
    var sheet = document.createElement('style');
    sheet.id = STYLE;
    sheet.textContent = '[' + MARK + ']{visibility:hidden !important}';
    (document.head || document.documentElement).appendChild(sheet);
  }
  var nodes = document.body ? document.body.querySelectorAll('*') : [];
  var limit = Math.min(nodes.length, 8000);
  var viewport = window.innerWidth * window.innerHeight;
  var pinned = 0;
  for (var i = 0; i < limit; i++) {
    var el = nodes[i];
    var position = window.getComputedStyle(el).position;
    if (position !== 'fixed' && position !== 'sticky') continue;
    var rect = el.getBoundingClientRect();
    if (rect.width * rect.height > viewport * 0.6) continue;
    el.setAttribute(MARK, '1');
    pinned++;
  }
  return JSON.stringify({ ok: true, pinned: pinned, scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight, scrollY: window.scrollY });
})(${pin})
""".trimIndent()

    /** 这一刻页面上有没有某个元素、某段文字（选择器和文字至少给一个）；`browser_wait` 每隔一会儿问一次。 */
    fun wait(selector: String?, text: String?): String = """
(function (selector, text) {
  var found = true;
  var reason = '';
  if (selector) {
    try { found = found && !!document.querySelector(selector); } catch (e) { found = false; reason = 'invalid selector'; }
  }
  if (text) {
    var body = (document.body && (document.body.innerText || document.body.textContent)) || '';
    found = found && body.indexOf(text) !== -1;
  }
  return JSON.stringify({ found: found, reason: reason, readyState: document.readyState });
})(${literal(selector?.takeIf { it.isNotBlank() })}, ${literal(text?.takeIf { it.isNotBlank() })})
""".trimIndent()

    /** CSS 属性选择器里用的带引号的值。 */
    private fun quote(value: String): String = literal(value)

    // ── 离屏截图等页面的第一帧（1.6.8；只有 browser_screenshot 走这里，见 OffscreenPageRenderer.awaitCanvasFrames）────

    /** [countFrames] 把数记在页面的 `window` 的哪一个属性上。 */
    private const val FRAMES_KEY = "__zcodeFrames"

    /**
     * 页面上有没有看得见的 `<canvas>`。**只读**：只看元素的位置和样式，不改页面里的任何东西，也不调 getContext
     * （那是写：对还没有上下文的画布，一调就给它建了一个）。
     * 「看得见」= 排了版（宽高不为 0，display: none 的不算）、没有 visibility: hidden、和第一屏有交集。
     * 回 `canvases`（页面里 canvas 的总数）、`visible`（看得见的个数）、`cover`（看得见的里面最大的一个盖住第一屏的比例，0–1）。
     * 只看得到主框架里的（和别的脚本一样）：iframe 里的画布不算。
     */
    fun visibleCanvas(): String = """
(function () {
  var nodes = document.querySelectorAll('canvas');
  var width = window.innerWidth;
  var height = window.innerHeight;
  var area = width * height;
  var visible = 0;
  var cover = 0;
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i];
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    var style = window.getComputedStyle(el);
    if (style && style.visibility === 'hidden') continue;
    var overlapWidth = Math.min(rect.right, width) - Math.max(rect.left, 0);
    var overlapHeight = Math.min(rect.bottom, height) - Math.max(rect.top, 0);
    if (overlapWidth <= 0 || overlapHeight <= 0) continue;
    visible++;
    if (area > 0) cover = Math.max(cover, Math.round(overlapWidth * overlapHeight / area * 1000) / 1000);
  }
  return JSON.stringify({ canvases: nodes.length, visible: visible, cover: cover });
})()
""".trimIndent()

    /**
     * 数页面自己的动画帧（requestAnimationFrame，页面里 3D、动画画一帧就是在它的回调里画的）。
     * 第一次跑：从现在起数 [total] 帧，数记在 `window` 的一个属性上（[FRAMES_KEY]），数够了就停，不占页面的帧。
     * 之后每跑一次只回报数到了第几帧（`frames`）、数够了没有（`done`）。
     * 除了 `window` 上那一个属性不碰页面里的任何东西。页面的动画不来（被系统停了）就数不到：由调用方设上限。
     */
    fun countFrames(total: Int): String = """
(function (total) {
  var key = ${literal(FRAMES_KEY)};
  var state = window[key];
  if (!state || typeof state.left !== 'number' || state.total !== total) {
    state = { total: total, left: total, done: 0 };
    window[key] = state;
    var tick = function () {
      state.left -= 1;
      state.done = total - Math.max(state.left, 0);
      if (state.left > 0) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  return JSON.stringify({ done: state.done >= total, frames: state.done });
})(${total.coerceAtLeast(1)})
""".trimIndent()

    /** 一段 JS 字面量：字符串就加引号并转义，null 就是 null。 */
    private fun literal(value: String?): String = json.encodeToString(JsonElement.serializer(), value?.let(::JsonPrimitive) ?: kotlinx.serialization.json.JsonNull)
}
