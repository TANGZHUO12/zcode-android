package com.tangzhuo.zcode.ui.panel

import com.tangzhuo.zcode.data.arr
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.strOrNull
import com.tangzhuo.zcode.data.sub
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URI

/**
 * 插件界面的沙箱：两个源、网页的安全策略、外壳页面。上游是 `packages/desktop/src/main/pluginSandbox/`
 * （`contract.ts` 的两个源、`csp.ts` 的内容安全策略）和 `packages/desktop/src/renderer/src/plugin-sandbox/main.ts`（外壳页面）。
 *
 * 结构和桌面版一样是两层：受信的外壳页面里套一个 iframe 放插件网页。插件网页用的是官方 SDK，固定和 `window.parent`
 * 通信；直接把它当顶层页面加载的话它会自己发给自己，宿主插不进去。
 *
 * 和桌面版不一样的一处：桌面版用自定义协议 `zcode-sandbox://`；WebView 里自定义协议不算安全上下文，所以这里换成
 * https 地址，由 WebView 的请求拦截就地供给（见 [PluginUiPane]），不会真的联网。两个源的主机名里都带着 appIdentity
 * （智能体按工作区、插件、连接算出来的身份），不同插件、不同工作区之间存储互相隔离。
 */
object PluginSandbox {
    const val SANDBOX_DOMAIN = "appassets.androidplatform.net"
    private const val SHELL_HOST_PREFIX = "shell-"
    private const val PLUGIN_HOST_PREFIX = "plugin-"

    fun shellOrigin(appIdentity: String): String = "https://$SHELL_HOST_PREFIX$appIdentity.$SANDBOX_DOMAIN"

    fun pluginOrigin(appIdentity: String): String = "https://$PLUGIN_HOST_PREFIX$appIdentity.$SANDBOX_DOMAIN"

    /** 外壳页面的地址。 */
    fun shellUrl(appIdentity: String, sandboxId: String): String = "${shellOrigin(appIdentity)}/instance/$sandboxId/"

    /** 插件网页在 iframe 里的地址。 */
    fun pluginUrl(appIdentity: String, sandboxId: String): String = "${pluginOrigin(appIdentity)}/instance/$sandboxId/index.html"

    /** iframe 的 sandbox 属性（上游：规范要求 allow-scripts + allow-same-origin，表单交互放行 allow-forms）。 */
    const val IFRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms"

    /** 网页能碰的四组域名（上游 McpToolUiCsp），每一组都是完整的源（`https://主机[:端口]`）。 */
    data class Csp(
        val resourceDomains: List<String> = emptyList(),
        val connectDomains: List<String> = emptyList(),
        val frameDomains: List<String> = emptyList(),
        val baseUriDomains: List<String> = emptyList(),
    )

    /** 资源项 `_meta` 里和沙箱有关的声明（上游 normalizeMcpAppResourceMeta 里宿主用到的三项）。 */
    data class ResourceMeta(val csp: Csp?, val unsafeEval: Boolean, val wasmUnsafeEval: Boolean, val permissions: List<String>)

    /** 规范里的四种权限，顺序固定（上游 MCP_APPS_RESOURCE_PERMISSIONS）。 */
    val RESOURCE_PERMISSIONS = listOf("camera", "microphone", "geolocation", "clipboardWrite")

    /**
     * 读资源项的 `_meta`：`ui.csp`（四组域名）、`zcode/csp`（放宽 `unsafe-eval` / `wasm-unsafe-eval`，只认 true）、
     * `ui.permissions`（值为对象的才认）。什么都没声明返回空。
     */
    fun resourceMeta(meta: JsonObject?): ResourceMeta? {
        val ui = meta?.sub("ui")
        val csp = ui?.sub("csp")?.let { raw ->
            fun domains(key: String): List<String> = raw.arr(key).mapNotNull { it.strOrNull()?.let(::normalizeCspOrigin) }
            Csp(domains("resourceDomains"), domains("connectDomains"), domains("frameDomains"), domains("baseUriDomains"))
        }
        val relax = meta?.sub("zcode/csp")
        val unsafeEval = relax?.bool("unsafeEval") == true
        val wasmUnsafeEval = relax?.bool("wasmUnsafeEval") == true
        val permissions = RESOURCE_PERMISSIONS.filter { ui?.sub("permissions")?.get(it) is JsonObject }
        return if (csp == null && !unsafeEval && !wasmUnsafeEval && permissions.isEmpty()) null else ResourceMeta(csp, unsafeEval, wasmUnsafeEval, permissions)
    }

    /**
     * CSP 允许列表里的一个源（上游 normalizeCspOrigin）：`https:` / `wss:` 任意主机；`http:` / `ws:` 只认 `127.0.0.1`
     * （插件自带的本机服务）；一律不接受凭据、查询、片段和路径。不合法的返回空（调用方丢掉）。
     */
    fun normalizeCspOrigin(value: String): String? {
        val uri = runCatching { URI(value.trim()) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host ?: return null
        val loopback = host == "127.0.0.1" && (scheme == "http" || scheme == "ws")
        if (scheme != "https" && scheme != "wss" && !loopback) return null
        if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return null
        if (uri.rawPath != null && uri.rawPath != "/") return null
        val port = uri.port
        return "$scheme://$host" + if (port != -1) ":$port" else ""
    }

    /**
     * 插件网页的内容安全策略（上游 buildPluginSandboxCsp）：默认什么都禁，脚本、样式、图片、媒体、字体只许自己的源
     * 和资源声明的那几个域名；联网、嵌框默认禁止，除非资源声明了；只有资源自己声明了才放开 `unsafe-eval` 和 WASM。
     * 这块面板是全屏的，只允许被我们的外壳页面嵌套。
     */
    fun buildPluginCsp(meta: ResourceMeta?, shellOrigin: String): String {
        val csp = meta?.csp
        fun quote(domains: List<String>) = domains.map { "'$it'" }
        val resource = quote(csp?.resourceDomains.orEmpty())
        val script = listOf("'self'", "'unsafe-inline'", "blob:", "data:") +
            (if (meta?.unsafeEval == true) listOf("'unsafe-eval'") else emptyList()) +
            (if (meta?.wasmUnsafeEval == true) listOf("'wasm-unsafe-eval'") else emptyList()) + resource
        val connect = csp?.connectDomains.orEmpty()
        val frame = csp?.frameDomains.orEmpty()
        return listOf(
            "default-src 'none'",
            "script-src ${script.joinToString(" ")}",
            "style-src ${(listOf("'self'", "'unsafe-inline'") + resource).joinToString(" ")}",
            "img-src ${(listOf("'self'", "data:", "blob:") + resource).joinToString(" ")}",
            "media-src ${(listOf("'self'", "data:", "blob:") + resource).joinToString(" ")}",
            "font-src ${(listOf("'self'", "data:") + resource).joinToString(" ")}",
            "connect-src ${if (connect.isNotEmpty()) quote(connect).joinToString(" ") else "'none'"}",
            "frame-src ${if (frame.isNotEmpty()) quote(frame).joinToString(" ") else "'none'"}",
            "base-uri ${(listOf("'self'") + quote(csp?.baseUriDomains.orEmpty())).joinToString(" ")}",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "frame-ancestors $shellOrigin",
            "form-action 'none'",
        ).joinToString("; ")
    }

    /** 外壳页面自己的策略（上游 PLUGIN_SANDBOX_SH_CSP）：只能嵌插件网页，不联网。外壳的脚本是内联的，所以多一个 `'unsafe-inline'`。 */
    fun buildShellCsp(pluginOrigin: String): String = listOf(
        "default-src 'none'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "frame-src $pluginOrigin",
        "connect-src 'none'",
        "form-action 'none'",
        "base-uri 'self'",
    ).joinToString("; ")

    /** iframe 的 `allow` 属性（上游 buildMcpAppsIframeAllow）：只给资源声明过的权限；没声明返回空串。 */
    fun iframeAllow(permissions: List<String>): String =
        RESOURCE_PERMISSIONS.filter { it in permissions }.joinToString("; ") { IFRAME_ALLOW_TOKENS.getValue(it) }

    private val IFRAME_ALLOW_TOKENS = mapOf("camera" to "camera", "microphone" to "microphone", "geolocation" to "geolocation", "clipboardWrite" to "clipboard-write")

    /**
     * 外壳页面：一个套着插件网页的 iframe，加一段转发消息的脚本。
     * - 插件网页 → 应用：只认来自插件源、而且确实是那个 iframe 发来的对象消息（上游 relay 的 source / origin 校验），转成文本交给应用；
     * - 应用 → 插件网页：应用用 postWebMessage 送来文本，解析成对象再转给 iframe（SDK 两头传的是对象）。
     */
    fun shellHtml(appIdentity: String, sandboxId: String, permissions: List<String>): String {
        val allow = iframeAllow(permissions)
        return """<!doctype html>
<html><head><meta charset="utf-8"><title>ZCode</title>
<style>html,body{margin:0;padding:0;width:100%;background:transparent;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style>
</head><body>
<iframe id="app" sandbox="$IFRAME_SANDBOX"${if (allow.isEmpty()) "" else " allow=\"$allow\""} referrerpolicy="no-referrer" title="plugin"></iframe>
<script>
(function () {
  'use strict';
  var frame = document.getElementById('app');
  // 高度不能靠百分比（height:100%）也不能靠视口单位（100vh）：有些安卓的系统 WebView 把它们解析成 0
  //（P26 上的 WebView 120 就是这样，2026-12-05 实测），iframe 会被压成 0 高，插件网页里的画布跟着是 0 高、起不来。
  // 窗口自己的高度（innerHeight）是对的，所以直接把它写成像素值，窗口大小一变就重写。
  function fit() {
    var h = window.innerHeight || document.documentElement.clientHeight || 0;
    document.documentElement.style.height = h + 'px';
    document.body.style.height = h + 'px';
  }
  fit();
  window.addEventListener('resize', fit);
  var pluginOrigin = ${jsonString(pluginOrigin(appIdentity))};
  window.addEventListener('message', function (event) {
    if (event.source !== frame.contentWindow) {
      if (typeof event.data === 'string' && event.data.charAt(0) === '{') frame.contentWindow.postMessage(JSON.parse(event.data), pluginOrigin);
      return;
    }
    if (event.origin !== pluginOrigin) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') return;
    window.ZcodeHost.onPageMessage(JSON.stringify(data));
  });
  frame.src = ${jsonString(pluginUrl(appIdentity, sandboxId))};
})();
</script></body></html>
"""
    }

    /** 在网页根元素上标明主题（上游在返回 HTML 前注入 `data-theme`，免得深色模式下首帧白闪）。页面自己写了就不动。 */
    fun withTheme(html: String, dark: Boolean): String {
        val tag = Regex("<html\\b[^>]*>").find(html) ?: return html
        if (tag.value.contains("data-theme")) return html
        return html.replaceRange(tag.range, tag.value.dropLast(1) + " data-theme=\"${if (dark) "dark" else "light"}\">")
    }

    /**
     * 在每个插件网页的最前面（紧跟在 `<head>` 之后）加一段脚本，把 WebGL2 报出来的几项「贴图上限」抬到图形库默认会要的数
     * （只在这台设备的实际数更低时才改；显卡本来就够的设备上什么都不动）。所有带界面的插件都经过这里，不是只给某一个插件用的
     * （用户 2026-12-05 定：类似的插件一起修）。
     *
     * 为什么要这样：用 Rust 的 wgpu 图形库写的应用（DeckCraft 是，别的同类应用多半也是）启动时按它的默认上限向显卡要设备：
     * 一维 / 二维贴图最大 8192、三维 2048、数组层数 256。手机显卡的二维上限多半只有 4096（P26 的 Mali-G57 就是），
     * 要的比给的多，wgpu 直接拒绝启动，报「Limit 'max_texture_dimension_2d' value 8192 is better than allowed 4096」。
     * wgpu 的 WebGL2 后端是读 WebGL 的 MAX_TEXTURE_SIZE 这几个参数来定这些数的，所以让它读到默认值，启动检查就能过
     * （2026-12-05 在 P26 上实测：不加这一段，DeckCraft 到这一步必失败）。
     *
     * 代价要说清楚：这只骗过了「检查」，显卡的真实上限没变——真要画超过真实上限的贴图仍然画不出来（本来也画不出来）。
     * 插件界面用到的贴图只有画布那么大，离 4096 差得远。别的门槛（要 WebGPU、要多线程的）这段脚本管不了。
     * 插件网页的内容安全策略允许内联脚本（script-src 里有 'unsafe-inline'）。
     */
    fun withGraphicsLimitsShim(html: String): String {
        val head = Regex("<head\\b[^>]*>").find(html) ?: Regex("<html\\b[^>]*>").find(html) ?: return html
        return html.replaceRange(head.range.last + 1, head.range.last + 1, "<script>$GRAPHICS_LIMITS_SHIM</script>")
    }

    /** [WebGL 参数名 constant] to 图形库默认要的数；设备报的比它低就报这个数。 */
    private val GRAPHICS_LIMITS = mapOf(
        // 一维、二维贴图的上限（wgpu 的 max_texture_dimension_1d / 2d，默认 8192）。
        0x0D33 to 8192, // MAX_TEXTURE_SIZE
        // 渲染缓冲的上限（默认也是 8192）。
        0x84E8 to 8192, // MAX_RENDERBUFFER_SIZE
        // 三维贴图的上限（wgpu 的 max_texture_dimension_3d，默认 2048）。
        0x8073 to 2048, // MAX_3D_TEXTURE_SIZE
        // 贴图数组的层数（wgpu 的 max_texture_array_layers，默认 256）。
        0x88FF to 256, // MAX_ARRAY_TEXTURE_LAYERS
    )

    /** 上面那张表的 JS 写法（`{0x0D33: 8192, …}`），垫进脚本里。 */
    private val GRAPHICS_LIMITS_JSON = GRAPHICS_LIMITS.entries.joinToString(prefix = "{", postfix = "}") { "0x%04X: %d".format(it.key, it.value) }

    private val GRAPHICS_LIMITS_SHIM = """(function () {
  'use strict';
  var floors = ${GRAPHICS_LIMITS_JSON};
  var realGetParameter = WebGL2RenderingContext.prototype.getParameter;
  // 这一段自己出任何错都不能连累插件网页，所以整段兜住。
  try {
    WebGL2RenderingContext.prototype.getParameter = function (parameter) {
      var value = realGetParameter.call(this, parameter);
      var floor = floors[parameter];
      if (floor !== undefined && typeof value === 'number' && value > 0 && value < floor) return floor;
      return value;
    };
  } catch (e) {}
})();"""

    private fun jsonString(value: String): JsonPrimitive = JsonPrimitive(value)
}
