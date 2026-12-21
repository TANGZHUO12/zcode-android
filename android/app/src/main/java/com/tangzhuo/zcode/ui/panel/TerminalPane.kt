package com.tangzhuo.zcode.ui.panel

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.engine.EnginePrefs
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.ArtNativeSkin
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import java.io.ByteArrayInputStream

/**
 * 终端页（1.5.8，用户 2026-12-08 提的「项目列表第四个标签」）：WebView 里跑 xterm，连引擎里的终端网关
 * （engine/terminal-gateway.mjs）。护栏在网关里做，这一页只负责显示和收发。
 *
 * 页面和静态文件（xterm.js、样式、适配插件）都在安装包的 assets/terminal/ 里，由 [TerminalHost] 从内存供给：
 * 不落盘、不联网，假来源用 http（https 页面连 ws:// 会被当成混合内容拦掉）。页面本身跟着界面语言——英文读
 * assets/terminal-en-US/index.html，见 [LocalizedAssets]；xterm 那三个文件没有语言，照旧读 assets/terminal/。
 *
 * 这一页是**常驻**的：切到别的标签只是从窗口上摘下来（和内置浏览器一样），终端里的进程和内容都还在；
 * Activity 销毁才放掉。
 */
@Composable
fun TerminalPane(model: AppModel, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val host = remember { model.terminal }
    val state by model.engine.state.collectAsStateWithLifecycle()
    val ready = state as? EngineState.Ready
    val workspace = activeWorkspace(model)?.first.orEmpty()
    val fontSize = EnginePrefs.terminalFontSize(context)
    val fontFamily = EnginePrefs.terminalFont(context)
    // 配色跟着 App 的主题走（上游也是：终端的背景、前景、光标之外的颜色都来自 App 主题）。
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val theme = if (dark) TERMINAL_THEME_DARK else TERMINAL_THEME_LIGHT

    // 网关的端口 / 令牌变了（引擎重启过）就重新加载页面，页面会用新的配置重连；字体、字号、目录、界面语言变了也一样。
    LaunchedEffect(ready?.terminalPort, ready?.terminalToken, workspace, fontSize, fontFamily, dark, AppLanguage.current) {
        if (ready != null && ready.terminalPort > 0) {
            host.configure(context, ready.terminalPort, ready.terminalToken, workspace, fontSize, fontFamily, theme)
        }
    }

    // 终端页还没加载出来时 WebView 的底色：涂鸦保持原来的深色；国风用主题的墨夜/终端底色，避免闪出一块不属于当前主题的底。
    // 读当前主题已解析的原生皮肤，穷尽 when 无 else；新增风格必须显式补自己的底色。
    // 在创建 WebView 之前就传进去，构造期的初始底色也来自当前解析主题。
    val shellBackground = when (LocalResolvedArtStyle.current.nativeSkin) {
        is ArtNativeSkin.Doodle -> 0xFF171717.toInt()
        is ArtNativeSkin.Guofeng -> LocalResolvedArtStyle.current.zcode.terminal.toArgb()
    }
    val webView = host.webView(context, shellBackground)
    SideEffect { webView.setBackgroundColor(shellBackground) }
    Box(modifier.fillMaxSize()) {
        if (ready == null || ready.terminalPort <= 0) {
            // 引擎还没起来（或者这个安装包里没有终端网关）：说清楚，不显示一个空白页。
            TerminalMessage(StringsChat.TERMINAL_SERVICE_DOWN_HINT)
        } else {
            key(webView) {
                AndroidView(factory = { webView }, modifier = Modifier.fillMaxSize())
            }
        }
    }
}

@Composable
private fun TerminalMessage(text: String) {
    Box(Modifier.fillMaxSize(), contentAlignment = androidx.compose.ui.Alignment.Center) {
        androidx.compose.material3.Text(text, style = com.tangzhuo.zcode.ui.theme.ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
    }
}

private fun androidx.compose.ui.graphics.Color.luminance(): Float = 0.2126f * red + 0.7152f * green + 0.0722f * blue

/** 浅色主题下终端的一整套颜色（和上游 styles.css 里浅色那一套一致）。 */
internal val TERMINAL_THEME_LIGHT = linkedMapOf(
    "background" to "#fafafa", "foreground" to "#0a0a0a", "cursor" to "#0a0a0a", "cursorAccent" to "#fafafa",
    "selectionBackground" to "rgba(14,165,233,0.32)",
    "black" to "#404040", "red" to "#ef4444", "green" to "#22c55e", "yellow" to "#eab308", "blue" to "#0ea5e9",
    "magenta" to "#d946ef", "cyan" to "#06b6d4", "white" to "#737373",
    "brightBlack" to "#737373", "brightRed" to "#ef4444", "brightGreen" to "#22c55e", "brightYellow" to "#eab308",
    "brightBlue" to "#0ea5e9", "brightMagenta" to "#d946ef", "brightCyan" to "#06b6d4", "brightWhite" to "#0a0a0a",
)

/** 深色主题那一套（同上，来自上游深色）。 */
internal val TERMINAL_THEME_DARK = linkedMapOf(
    "background" to "#0a0a0a", "foreground" to "#fafafa", "cursor" to "#fafafa", "cursorAccent" to "#0a0a0a",
    "selectionBackground" to "rgba(2,132,199,0.26)",
    "black" to "#262626", "red" to "#dc2626", "green" to "#16a34a", "yellow" to "#ca8a04", "blue" to "#0284c7",
    "magenta" to "#c026d3", "cyan" to "#0891b2", "white" to "#e5e5e5",
    "brightBlack" to "#737373", "brightRed" to "#dc2626", "brightGreen" to "#16a34a", "brightYellow" to "#ca8a04",
    "brightBlue" to "#0284c7", "brightMagenta" to "#c026d3", "brightCyan" to "#0891b2", "brightWhite" to "#fafafa",
)

/**
 * 终端页的宿主：一个 WebView（切标签不销毁）、当前配置，以及给页面的 JS 桥（页面用它拿配置）。
 * 由 AppModel 持有，Activity 销毁时放掉。
 */
class TerminalHost {
    private var webView: WebView? = null
    private var configJson: String = "{}"
    private var loaded = false

    /** 页面里 `ZcodeTerminal.config()` 拿到的就是这份配置。 */
    private inner class Bridge {
        @android.webkit.JavascriptInterface
        fun config(): String = configJson

        /** 页面把状态和错误报给日志，出问题时用 adb logcat 就能看到卡在哪一步（不带钥匙）。 */
        @android.webkit.JavascriptInterface
        fun log(message: String) {
            android.util.Log.i("TerminalPage", message.take(300))
        }
    }

    /** 当前解析主题的终端底色；TerminalPane 在建 WebView 前传入，重建时沿用同一份。 */
    private var background: Int? = null

    @SuppressLint("SetJavaScriptEnabled")
    fun webView(context: android.content.Context, background: Int): WebView {
        this.background = background
        webView?.let { return it }
        val view = WebView(context.applicationContext).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.setSupportMultipleWindows(false)
            // 和内置浏览器一样：WebView 只在自己 bounds 里画，不然它的上层会清出一片白（用户看到顶上一条白条）。
            setBackgroundColor(background)
            addOnLayoutChangeListener { view, _, _, right, bottom, _, _, _, _ -> view.clipBounds = android.graphics.Rect(0, 0, right, bottom) }
            // 终端页是我们自己的：不许跳到别处（真跳了也只会停在这个假来源里）。
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = request.url.host != HOST
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    val url = request.url
                    if (url.host != HOST) return null
                    return when (url.path) {
                        "/index.html" -> respond("text/html", localizedAsset(context, LocalizedAssets.inDirectory("terminal", "index.html")))
                        "/xterm.js" -> respond("application/javascript", asset(context, "terminal/xterm.js"))
                        "/xterm.css" -> respond("text/css", asset(context, "terminal/xterm.css"))
                        "/addon-fit.js" -> respond("application/javascript", asset(context, "terminal/addon-fit.js"))
                        else -> WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                    }
                }

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    // 网页的渲染进程没了：换一个新的，等一下用新配置重新打开。
                    view.post { rebuild(context) }
                    return true
                }
            }
            addJavascriptInterface(Bridge(), "ZcodeTerminal")
        }
        webView = view
        return view
    }

    /** 已创建就复用；还没创建时用 TerminalPane 最近一次传入的解析底色。 */
    private fun ensureWebView(context: android.content.Context): WebView =
        webView ?: webView(context, checkNotNull(background) { "TerminalPane 必须先传入当前主题解析出的终端底色" })

    /** 配置变了就重新加载页面（页面会按新配置重连；旧终端在网关那边随连接断开回收）。 */
    fun configure(
        context: android.content.Context,
        port: Int,
        token: String,
        cwd: String,
        fontSize: Int,
        fontFamily: String,
        theme: Map<String, String>,
    ) {
        configJson = buildString {
            append("{\"port\":").append(port)
            append(",\"token\":").append(quote(token))
            append(",\"cwd\":").append(quote(cwd))
            append(",\"fontSize\":").append(fontSize)
            append(",\"fontFamily\":").append(quote(fontFamily))
            append(",\"theme\":{")
            theme.entries.forEachIndexed { index, (key, value) ->
                if (index > 0) append(',')
                append(quote(key)).append(':').append(quote(value))
            }
            append("}}")
        }
        val view = ensureWebView(context)
        if (!loaded) {
            loaded = true
            view.loadUrl("http://$HOST/index.html")
        } else {
            view.evaluateJavascript("window.ZcodeTerminalReload && window.ZcodeTerminalReload()", null)
            view.reload()
        }
    }

    private fun rebuild(context: android.content.Context) {
        val old = webView ?: return
        (old.parent as? android.view.ViewGroup)?.removeView(old)
        runCatching { old.destroy() }
        webView = null
        loaded = false
        ensureWebView(context)
    }

    fun destroy() {
        (webView?.parent as? android.view.ViewGroup)?.removeView(webView)
        runCatching { webView?.destroy() }
        webView = null
        loaded = false
    }

    private fun asset(context: android.content.Context, name: String): ByteArray = context.assets.open(name).use { it.readBytes() }

    /** 按界面语言挑出来的 asset（见 [LocalizedAssets]）：读第一个在的；一份都不在时抛 FileNotFoundException。 */
    private fun localizedAsset(context: android.content.Context, candidates: List<String>): ByteArray =
        LocalizedAssets.open(context, candidates)?.use { it.readBytes() } ?: throw java.io.FileNotFoundException(candidates.joinToString("、"))

    private fun respond(type: String, body: ByteArray): WebResourceResponse =
        WebResourceResponse(type, "utf-8", 200, "OK", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(body))

    private fun quote(text: String): String = buildString {
        append('"')
        for (char in text) when (char) {
            '"' -> append("\\\"")
            '\\' -> append("\\\\")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> if (char < ' ') append(String.format("\\u%04x", char.code)) else append(char)
        }
        append('"')
    }

    private companion object {
        const val HOST = "terminal.local"
    }
}
