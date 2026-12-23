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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.engine.EnginePrefs
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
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
    // 配色跟着 App 的主题走：浅深直接读当前解析主题的 dark，不靠 luminance 猜。
    val dark = LocalResolvedArtStyle.current.dark
    val theme = if (dark) TERMINAL_THEME_DARK else TERMINAL_THEME_LIGHT

    // 只有网关端口/令牌、cwd（或决定 HTML 语言包的界面语言）变了才在 host.configure 内 reload 页面；
    // 浅深配色、字体、字号只走原地 ZcodeTerminalUpdate，绝不断开 WebSocket（避免网关 pty.kill）。
    val localeTag = AppLanguage.current.tag
    LaunchedEffect(ready?.terminalPort, ready?.terminalToken, workspace, fontSize, fontFamily, dark, localeTag) {
        if (ready != null && ready.terminalPort > 0) {
            host.configure(context, ready.terminalPort, ready.terminalToken, workspace, fontSize, fontFamily, theme, dark, localeTag)
        }
    }

    // 终端页还没加载出来时 WebView 的底色：必须与当前 xterm 主题背景一致（浅色主题就是浅色底，不能预载深色反色闪底）。
    // 在创建 WebView 之前就传进去，构造期的初始底色也来自当前解析主题；切浅深时 SideEffect 同步更新已有 WebView。
    val shellBackground = terminalPreloadColors(theme, dark).backgroundArgb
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
    private var lastSpec: TerminalLaunchSpec? = null

    /** 首屏预载色：跟随最近一次 configure 的 xterm theme，注入到 index.html 的首屏 CSS。 */
    private var preloadColors: TerminalPreloadColors = terminalPreloadColors(TERMINAL_THEME_DARK, isDarkTheme = true)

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
            // 终端自带浅深两套完整配色：禁止 WebView 算法变暗 / force-dark 二次反色，保证浅色终端不被系统深色模式染黑。
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                settings.setAlgorithmicDarkeningAllowed(false)
            }
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                @Suppress("DEPRECATION")
                settings.setForceDark(android.webkit.WebSettings.FORCE_DARK_OFF)
            }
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
                        "/index.html" -> {
                            val raw = localizedAsset(context, LocalizedAssets.inDirectory("terminal", "index.html")).decodeToString()
                            respond("text/html", renderTerminalPreloadHtml(raw, preloadColors).toByteArray(Charsets.UTF_8))
                        }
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

    /**
     * 配置入口（纯策略见 [terminalConfigAction]）：
     * - 首次或连接/cwd/语言变化才 loadUrl / reload（网关会随之关掉旧会话）；
     * - 浅深、配色、字体字号变化只调 window.ZcodeTerminalUpdate 原地更新，不断开 WebSocket；
     * - 每次都同步 configJson、预载底色 preloadColors 与 WebView 底色，保证任何后续 reload 或兜底底色都与当前主题一致。
     */
    fun configure(
        context: android.content.Context,
        port: Int,
        token: String,
        cwd: String,
        fontSize: Int,
        fontFamily: String,
        theme: Map<String, String>,
        isDarkTheme: Boolean,
        localeTag: String = "zh-CN",
    ) {
        val nextSpec = TerminalLaunchSpec(port, token, cwd, fontSize, fontFamily, theme, isDarkTheme, localeTag)
        val action = terminalConfigAction(lastSpec, nextSpec, loaded)
        lastSpec = nextSpec
        configJson = terminalConfigJson(nextSpec)
        preloadColors = terminalPreloadColors(theme, isDarkTheme = isDarkTheme)
        val view = ensureWebView(context)
        view.setBackgroundColor(preloadColors.backgroundArgb)
        when (action) {
            TerminalConfigAction.INITIAL_LOAD -> {
                loaded = true
                view.loadUrl("http://$HOST/index.html")
            }
            TerminalConfigAction.RELOAD_CONNECTION -> view.reload()
            TerminalConfigAction.UPDATE_IN_PLACE -> view.evaluateJavascript(
                "window.ZcodeTerminalUpdate && window.ZcodeTerminalUpdate($configJson)",
                null,
            )
            TerminalConfigAction.NONE -> Unit
        }
    }

    private fun rebuild(context: android.content.Context) {
        val old = webView ?: return
        (old.parent as? android.view.ViewGroup)?.removeView(old)
        runCatching { old.destroy() }
        webView = null
        loaded = false
        lastSpec = null
        ensureWebView(context)
    }

    fun destroy() {
        (webView?.parent as? android.view.ViewGroup)?.removeView(webView)
        runCatching { webView?.destroy() }
        webView = null
        loaded = false
        lastSpec = null
    }

    private fun asset(context: android.content.Context, name: String): ByteArray = context.assets.open(name).use { it.readBytes() }

    /** 按界面语言挑出来的 asset（见 [LocalizedAssets]）：读第一个在的；一份都不在时抛 FileNotFoundException。 */
    private fun localizedAsset(context: android.content.Context, candidates: List<String>): ByteArray =
        LocalizedAssets.open(context, candidates)?.use { it.readBytes() } ?: throw java.io.FileNotFoundException(candidates.joinToString("、"))

    private fun respond(type: String, body: ByteArray): WebResourceResponse =
        WebResourceResponse(type, "utf-8", 200, "OK", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(body))

    private companion object {
        const val HOST = "terminal.local"
    }
}
