package com.tangzhuo.zcode.ui.panel

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.IOException
import kotlin.coroutines.resume

/** 内置浏览器没法完成某个操作时带的原因码（和上游的九个错误码对齐）。 */
class BrowserFailure(val code: String, message: String) : IOException(message)

/**
 * 内置浏览器的面板（主内容区下半部分；用户 2026-12-04 定「从简」，`docs/01` 第 42 条）。
 * 一个系统 WebView 加一行地址栏。WebView 归 [BrowserSession]（AppModel 持有，面板关了也留着），这里只负责把它显示出来。
 * 说明见 `docs/02` 的「内置浏览器」。
 *
 * 有意不做的：截图（系统 WebView 只能抓前台可见的那一块）、跨域 iframe 里的内容、下载、上传、忽略证书校验、多个标签页。
 */
@Composable
fun BrowserPane(model: AppModel, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val controller = remember { model.browser.ensureController(context) }
    val pageUrl = controller.url
    val progress = controller.progress
    val panelColor = ZCodeTheme.colors.panel
    // 还没加载页面的时候跟面板一个颜色（系统 WebView 默认是白的）。
    SideEffect { controller.setBackground(panelColor.toArgb()) }
    // 地址栏：页面地址变了就跟着变；用户正在输入时不打扰（输入框里的内容和页面地址不同就是正在输入）。
    var address by remember { mutableStateOf("") }
    LaunchedEffect(pageUrl) {
        val current = pageUrl.orEmpty()
        if (current != "about:blank" && address.isBlank()) address = current
    }

    Column(modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            val canGoBack = controller.webView.canGoBack()
            val canGoForward = controller.webView.canGoForward()
            ZIconButton(ZIcons.ArrowLeft, onClick = { controller.webView.goBack() }, enabled = canGoBack, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.BROWSER_BACK)
            ZIconButton(ZIcons.ArrowRight, onClick = { controller.webView.goForward() }, enabled = canGoForward, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.BROWSER_FORWARD)
            ZIconButton(ZIcons.RotateCcw, onClick = { controller.webView.reload() }, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.BROWSER_RELOAD)
            ZTextField(
                value = address,
                onValueChange = { address = it },
                modifier = Modifier.weight(1f),
                placeholder = Zh.BROWSER_ADDRESS_PLACEHOLDER,
                singleLine = true,
                mono = true,
                onSearch = { controller.navigate(address) },
            )
            ZIconButton(ZIcons.CornerDownLeft, onClick = { controller.navigate(address) }, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.BROWSER_ADDRESS_PLACEHOLDER)
        }
        if (progress in 1..99) LinearProgressIndicator(progress = { progress / 100f }, modifier = Modifier.fillMaxWidth().height(2.dp))
        // 界面这边也裁到 WebView 自己的范围里（WebView 自己那边也设了，两头都做）：
        // 系统 WebView 没加载过页面时，会把它所在裁剪区域里的东西整个清掉；而 Compose 放原生 View 的容器默认不裁剪，
        // 这个区域就是整个窗口——面板一开整屏变白、连左侧栏都没了（2026-12-04 用户实测）。
        AndroidView(factory = { controller.webView }, modifier = Modifier.fillMaxWidth().weight(1f).clip(RectangleShape))
    }
}

/**
 * 持有 WebView，在主线程上执行打开、读、点、输、滚（命令的分发在 [BrowserSession]）。
 * @param onShownChanged WebView 被放进窗口 / 从窗口里拿出来了。
 */
@SuppressLint("SetJavaScriptEnabled")
class BrowserController(context: Context, onShownChanged: (Boolean) -> Unit) {
    var url by mutableStateOf<String?>(null)
        private set
    var progress by mutableIntStateOf(100)
        private set

    /** 一次导航什么时候算完：`open` 等它。 */
    private var loaded: CompletableDeferred<Unit>? = null

    val webView: WebView = WebView(context).apply {
        // 只在自己 bounds 里画（理由见 BrowserPane）。「裁剪到自身范围」那个开关不是公开接口，所以跟着布局把裁剪区域设成自己的大小。
        addOnLayoutChangeListener { view, _, _, right, bottom, _, _, _, _ -> view.clipBounds = Rect(0, 0, right, bottom) }
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        // 本地文件和 content 提供方一律不碰：这个浏览器只看网页。
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setSupportMultipleWindows(false)
        settings.setGeolocationEnabled(false)
        addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) {
                onShownChanged(true)
            }

            override fun onViewDetachedFromWindow(view: View) {
                onShownChanged(false)
            }
        })
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = !isLoadable(request.url)

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                this@BrowserController.url = url
            }

            override fun onPageFinished(view: WebView, url: String) {
                this@BrowserController.url = url
                loaded?.complete(Unit)
                loaded = null
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                // 单页应用在站内跳转时不重新加载页面，只有这里能知道地址变了。
                this@BrowserController.url = url
            }

            // 证书出错时这里什么都不做：系统默认取消加载（不放开，这是 Google Play 的规定）。

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                loaded?.completeExceptionally(BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "${error.errorCode}: ${error.description}"))
                loaded = null
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                this@BrowserController.progress = newProgress
            }

            override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean {
                Toast.makeText(view.context, message, Toast.LENGTH_SHORT).show()
                result.confirm()
                return true
            }
        }
    }

    /** 界面没了的时候放掉 WebView（面板关掉不放，模型还能接着用）。 */
    fun destroy() {
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.stopLoading()
        webView.destroy()
    }

    /** 没加载页面时 WebView 的底色。 */
    fun setBackground(color: Int) {
        webView.setBackgroundColor(color)
    }

    /** 用户在地址栏里输入的：没写协议就当 https；不像网址的（有空格）不处理。 */
    fun navigate(input: String) {
        val text = input.trim()
        if (text.isEmpty() || text.contains(" ")) return
        val target = if (text.contains("://")) text else "https://$text"
        if (runCatching { isLoadable(Uri.parse(target)) }.getOrDefault(false)) webView.loadUrl(target)
    }

    /** 能加载的地址：网页和空白页。别的不认（`intent://`、`market://`、`file://`）。 */
    private fun isLoadable(uri: Uri): Boolean = uri.scheme?.lowercase() in setOf("http", "https", "about")

    internal suspend fun open(target: String): JsonObject {
        val uri = runCatching { Uri.parse(target) }.getOrNull()
        if (uri == null || !isLoadable(uri)) throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "only http, https and about:blank pages can be opened: $target")
        val done = CompletableDeferred<Unit>()
        loaded = done
        webView.loadUrl(target)
        // 页面 15 秒还没加载完就按现状返回（很多页面一直有请求在飞）；主框架直接出错才报错。
        val failure = runCatching { withTimeoutOrNull(15_000) { done.await() } }.exceptionOrNull()
        if (failure is BrowserFailure) throw failure
        delay(300)
        return state()
    }

    internal suspend fun read(maxChars: Int): JsonObject {
        val page = evaluate(BrowserScripts.read(maxChars)) ?: jsonObj()
        return JsonObject(state() + page)
    }

    /** 点击：先把元素滚到视口中间，再在它的中心点发一次真实的触摸（和桌面版用 CDP 发真事件是一个意思）。 */
    internal suspend fun click(ref: String?, selector: String?): JsonObject {
        val hit = evaluate(BrowserScripts.resolve(BrowserScripts.query(ref, selector))) ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the page did not answer")
        if (hit.str("ok") != "true") throw BrowserFailure(BrowserTools.REF_NOT_FOUND, "no element matches ${ref?.let { "ref $it" } ?: selector ?: "anything"}")
        val x = hit["x"].asNumber()?.toFloat() ?: 0f
        val y = hit["y"].asNumber()?.toFloat() ?: 0f
        tap(x, y)
        delay(400)
        return state()
    }

    internal suspend fun type(ref: String?, selector: String?, text: String, submit: Boolean): JsonObject {
        val outcome = evaluate(BrowserScripts.type(BrowserScripts.query(ref, selector), text)) ?: jsonObj()
        if (outcome.str("ok") != "true") {
            val reason = outcome.str("reason") ?: "could not type"
            throw BrowserFailure(if (reason == "not_found") BrowserTools.REF_NOT_FOUND else BrowserTools.EXECUTION_ERROR, reason)
        }
        if (submit) pressEnter()
        delay(300)
        return JsonObject(state() + jsonObj("typed" to true))
    }

    internal suspend fun scroll(deltaY: Double?, to: String?): JsonObject {
        when {
            to == "top" || to == "bottom" -> evaluate(BrowserScripts.scrollToEdge(to == "top"))
            deltaY != null -> webView.scrollBy(0, (deltaY * scale()).toInt())
            else -> throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "give either deltaY or to")
        }
        delay(150)
        val page = evaluate(BrowserScripts.state())
        return jsonObj("ok" to true, "scrollY" to page?.get("scrollY"), "url" to webView.url)
    }

    internal fun state(): JsonObject = jsonObj(
        "url" to webView.url,
        "title" to webView.title,
        "canGoBack" to webView.canGoBack(),
        "canGoForward" to webView.canGoForward(),
    )

    /** 在页面里跑一段脚本；脚本返回的是一段 JSON 文字（见 BrowserScripts）。 */
    private suspend fun evaluate(script: String): JsonObject? = suspendCancellableCoroutine { continuation ->
        webView.evaluateJavascript(script) { raw ->
            val result = runCatching {
                val outer = Json.parseToJsonElement(raw ?: "null")
                val inner = (outer as? JsonPrimitive)?.content?.let { Json.parseToJsonElement(it) } ?: outer
                inner as? JsonObject
            }.getOrNull()
            if (continuation.isActive) continuation.resume(result)
        }
    }

    /**
     * 页面的 CSS 像素换算成 WebView 的像素要乘的比例。`WebView.getScale()` 虽然标了过时，但没有替代的取法
     * （官方文档到现在还是让用它换算），所以只在这一点上压掉过时提示。
     */
    @Suppress("DEPRECATION")
    private fun scale(): Float = webView.scale

    /** 在 WebView 的 (x, y)（CSS 像素）上点一下。 */
    private fun tap(x: Float, y: Float) {
        webView.requestFocusFromTouch()
        val ratio = scale()
        val down = SystemClock.uptimeMillis()
        val up = down + 60
        val properties = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER })
        val coordinates = arrayOf(MotionEvent.PointerCoords().apply { this.x = x * ratio; this.y = y * ratio })
        MotionEvent.obtain(down, down, MotionEvent.ACTION_DOWN, 1, properties, coordinates, 0, 0, 1f, 1f, 0, 0, 0, 0).let { webView.dispatchTouchEvent(it); it.recycle() }
        MotionEvent.obtain(down, up, MotionEvent.ACTION_UP, 1, properties, coordinates, 0, 0, 1f, 1f, 0, 0, 0, 0).let { webView.dispatchTouchEvent(it); it.recycle() }
    }

    private fun pressEnter() {
        val now = SystemClock.uptimeMillis()
        webView.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, 0))
        webView.dispatchKeyEvent(KeyEvent(now, now + 40, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER, 0))
    }
}
