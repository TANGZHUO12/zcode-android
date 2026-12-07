package com.tangzhuo.zcode.ui.panel

import android.annotation.SuppressLint
import android.content.Context
import android.os.Environment
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.SystemClock
import android.os.Looper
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
import androidx.compose.material3.Text
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.rememberCoroutineScope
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
import com.tangzhuo.zcode.ui.components.DoodleIconButton
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonArray
import java.io.IOException
import java.io.File
import com.tangzhuo.zcode.engine.EnginePrefs
import com.tangzhuo.zcode.engine.FileAccessScope
import kotlin.coroutines.resume

/** 内置浏览器没法完成某个操作时带的原因码（和上游的九个错误码对齐）。 */
class BrowserFailure(val code: String, message: String) : IOException(message)

/** 浏览器能看的本地文件：范围不设限（「整个存储」档），或者在其中一个根目录之下。路径按真实路径比，解析掉 `..` 和符号链接。 */
internal fun allowsLocalPath(path: String, anyLocal: Boolean, roots: List<String>): Boolean {
    if (anyLocal) return true
    if (path.isEmpty()) return false
    val real = runCatching { File(path).canonicalPath }.getOrDefault("")
    return roots.any { root -> real == root || real.startsWith(root.trimEnd('/') + "/") }
}

/**
 * 浏览器能看的本地文件范围，和引擎里护栏的范围一致（`docs/01` 第 41 条）：App 自己的目录总是可以；
 * 「仅 Download 文件夹」档、而且用户开了「所有文件访问」时加上 Download；「整个存储」档不设限。
 * 第一项是根目录，第二项是「不设限」。
 */
internal fun browserLocalAccess(context: Context): Pair<List<String>, Boolean> {
    val dataDir = runCatching { File(context.applicationInfo.dataDir).canonicalPath }.getOrDefault("")
    if (EnginePrefs.fileAccessScope(context) == FileAccessScope.Storage) return emptyList<String>() to true
    val downloads = if (Environment.isExternalStorageManager()) {
        runCatching { Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).canonicalPath }.getOrDefault("")
    } else ""
    return listOf(dataDir, downloads).filter(String::isNotEmpty) to false
}

/**
 * 内置浏览器的面板（主内容区下半部分；用户 2026-12-04 定「从简」，`docs/01` 第 42 条）。
 * 一个系统 WebView 加一行地址栏。WebView 归 [BrowserSession]（AppModel 持有，面板关了也留着），这里只负责把它显示出来。
 * 说明见 `docs/02` 的「内置浏览器」。
 *
 * 工具条上另有「截图」「录屏」两个按钮（1.4.2，只给用户用，实现在 [BrowserCapture]）：截的、录的只有下面的网页，
 * 不含浏览器外面的任何东西；截图按一下就存，录屏按一下开始、再按一下结束。
 * 有意不做的：跨域 iframe 里的内容、下载、上传、忽略证书校验、多个标签页。
 */
@Composable
fun BrowserPane(model: AppModel, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val controller = remember { model.browser.ensureController(context) }
    val recordingSince = controller.recordingSince
    fun toast(text: String) = Toast.makeText(context, text, Toast.LENGTH_LONG).show()
    val pageUrl = controller.url
    val progress = controller.progress
    // 别的地方（预览面板的「用内置浏览器打开」）要在这里打开的地址。
    val pendingUrl = model.browser.pendingUrl
    LaunchedEffect(pendingUrl) {
        pendingUrl?.let { controller.load(it); model.browser.consumePendingUrl() }
    }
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
            // 截图：按一下就把网页当前的画面存成一张图（只有网页，不含浏览器外面）。只有网页显示着才截得到。
            DoodleIconButton(
                DoodleIcon.BrowserScreenshot,
                onClick = {
                    scope.launch {
                        val saved = runCatching { controller.saveScreenshot() }
                        toast(saved.fold({ Texts.BROWSER_SCREENSHOT_SAVED.replace("{path}", BrowserCapturePlan.displayPath(it.path)) }, { Texts.BROWSER_CAPTURE_FAILED.replace("{reason}", it.message ?: "") }))
                    }
                },
                enabled = recordingSince == null,
                size = 28.dp,
                iconSize = 20.dp,
                contentDescription = Texts.BROWSER_SCREENSHOT,
            )
            // 录屏：按一下开始、再按一下结束；录的时候显示已经录了多久。面板收起、App 切到后台时自动结束并保存。
            if (recordingSince != null) RecordingClock(recordingSince)
            DoodleIconButton(
                DoodleIcon.BrowserRecord,
                onClick = {
                    if (recordingSince != null) {
                        controller.stopRecording()
                    } else {
                        toast(Texts.BROWSER_RECORD_STARTED)
                        controller.startRecording { result ->
                            toast(
                                result.fold(
                                    { Texts.BROWSER_RECORD_SAVED.replace("{path}", BrowserCapturePlan.displayPath(it.path)) },
                                    { Texts.BROWSER_RECORD_FAILED.replace("{reason}", it.message ?: "") },
                                ),
                            )
                        }
                    }
                },
                size = 28.dp,
                iconSize = 20.dp,
                selected = recordingSince != null,
                contentDescription = if (recordingSince != null) Texts.BROWSER_RECORD_STOP else Texts.BROWSER_RECORD,
            )
        }
        if (progress in 1..99) LinearProgressIndicator(progress = { progress / 100f }, modifier = Modifier.fillMaxWidth().height(2.dp))
        // 界面这边也裁到 WebView 自己的范围里（WebView 自己那边也设了，两头都做）：
        // 系统 WebView 没加载过页面时，会把它所在裁剪区域里的东西整个清掉；而 Compose 放原生 View 的容器默认不裁剪，
        // 这个区域就是整个窗口——面板一开整屏变白、连左侧栏都没了（2026-12-04 用户实测）。
        AndroidView(factory = { controller.webView }, modifier = Modifier.fillMaxWidth().weight(1f).clip(RectangleShape))
    }
}

/** 录屏进行中显示在工具条上的计时：一个红点加「分:秒」。 */
@Composable
private fun RecordingClock(since: Long) {
    var elapsed by remember(since) { mutableLongStateOf(0L) }
    LaunchedEffect(since) {
        while (true) {
            elapsed = (SystemClock.uptimeMillis() - since) / 1000
            delay(500)
        }
    }
    Text(
        text = "● ${elapsed / 60}:${(elapsed % 60).toString().padStart(2, '0')}",
        color = MaterialTheme.colorScheme.error,
        style = ZCodeType.uiSm,
        maxLines = 1,
    )
}

/**
 * 持有 WebView，在主线程上执行打开、读、点、输、滚、转 PDF、截图（命令的分发在 [BrowserSession]），
 * 以及用户按「截图」「录屏」时做的事（见 [BrowserCapture]）。
 * @param localAccess 浏览器能看的本地文件范围（见 [browserLocalAccess]），每次现问：用户随时会在系统设置里改权限。
 * @param onShownChanged WebView 被放进窗口 / 从窗口里拿出来了。
 */
@SuppressLint("SetJavaScriptEnabled")
class BrowserController(
    context: Context,
    private val localAccess: () -> Pair<List<String>, Boolean>,
    /** 录屏的循环跑在它上面（由 [BrowserSession] 给，比面板活得久）。 */
    private val scope: CoroutineScope,
    onShownChanged: (Boolean) -> Unit,
) {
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
        // 本地文件只在允许的范围内可以看（工作区里的 HTML 要能预览，用户 2026-12-05 定）；每条地址都过 isLoadable 的范围检查。
        // content 提供方一律不碰。
        settings.allowFileAccess = true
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
        recordingHandle?.stop()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.stopLoading()
        webView.destroy()
    }

    /** 没加载页面时 WebView 的底色。 */
    fun setBackground(color: Int) {
        webView.setBackgroundColor(color)
    }

    /** 用户在地址栏里输入的：带协议的原样用；以 / 开头的当本地文件；没写协议的当 https；不像网址的（有空格）不处理。 */
    fun navigate(input: String) {
        val text = input.trim()
        if (text.isEmpty() || text.contains(" ")) return
        load(
            when {
                text.contains("://") -> text
                text.startsWith("/") -> Uri.fromFile(File(text)).toString()
                else -> "https://$text"
            },
        )
    }

    /** 加载一个地址（来自地址栏、模型或别的面板）；不在允许范围里的本地文件不加载。 */
    fun load(target: String) {
        if (runCatching { isLoadable(Uri.parse(target)) }.getOrDefault(false)) webView.loadUrl(target)
    }

    /**
     * 能加载的地址：网页、空白页，和允许范围内的本地文件（工作区里的 HTML 这类）。
     * 别的不认（`intent://`、`market://`，和范围外的 `file://`——范围和引擎里护栏的一样，见 [allowsLocalPath]）。
     */
    private fun isLoadable(uri: Uri): Boolean = when (uri.scheme?.lowercase()) {
        "http", "https", "about" -> true
        "file" -> {
            val (roots, anyLocal) = localAccess()
            allowsLocalPath(uri.path.orEmpty(), anyLocal, roots)
        }
        else -> false
    }

    internal suspend fun open(target: String): JsonObject {
        // 模型给的也可能是本地文件的绝对路径（工作区里的 HTML）。
        val address = if (target.startsWith("/")) Uri.fromFile(File(target)).toString() else target
        val uri = runCatching { Uri.parse(address) }.getOrNull()
        if (uri == null || !isLoadable(uri)) {
            throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "only http, https and about:blank pages, and local files inside the allowed folders, can be opened: $target")
        }
        val done = CompletableDeferred<Unit>()
        loaded = done
        webView.loadUrl(address)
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

    // 截图、录屏、转 PDF 的实现在 BrowserCapture；第一次用到才建。
    private val capture: BrowserCapture by lazy { BrowserCapture(webView.context, webView, scope, evaluate = { script -> evaluate(script) }) }

    /** 正在录屏时是开始的时间；没录是 null。界面拿它显示计时和按钮状态。 */
    var recordingSince by mutableStateOf<Long?>(null)
        private set
    private var recordingHandle: BrowserCapture.RecordingHandle? = null

    /** 用户按「截图」：把浏览器里当前看得见的画面存成一张 PNG，返回文件。 */
    suspend fun saveScreenshot(): File = capture.saveScreenshot()

    /**
     * 用户按「录屏」：开始录浏览器里的画面。再按一下调 [stopRecording]；面板收起、App 切到后台时会自动结束。
     * 结束时（不管成没成）回调一次 [onFinished]。
     */
    fun startRecording(onFinished: (Result<File>) -> Unit) {
        if (recordingHandle != null) return
        recordingSince = SystemClock.uptimeMillis()
        recordingHandle = capture.startRecording { result ->
            recordingHandle = null
            recordingSince = null
            onFinished(result)
        }
    }

    fun stopRecording() {
        recordingHandle?.stop()
    }

    internal suspend fun pdf(format: String, landscape: Boolean, scale: Double?, pages: String?, margins: Boolean): JsonObject =
        capture.pdf(format, landscape, scale, pages, margins)

    /**
     * 给模型的截图（`browser_screenshot`）。浏览器面板在窗口里显示着：截的就是现在的画面（点过、填过的状态都在）。
     * 面板没显示、或者 App 在后台窗口没画：截不到，改走离屏渲染（[OffscreenPageRenderer]）——把这个地址在后台重新加载画一遍，
     * 页面里的状态不会带过来。结果里 `mode` 写明是哪一种（`visible` / `offscreen`）。
     *
     * 图存成 PNG（`path`）；`images` 是随结果直接发给模型看的几张小图（整页的长图只发前几片，见 [BrowserCapturePlan.inlineSlices]），
     * 这一段不在给模型看的文字里，由工具服务（engine/browser-mcp.mjs）拆成图片内容。
     *
     * @param width 只在离屏渲染时用得上：视口多宽（CSS 像素）。面板显示着时就是面板里现在的样子。
     */
    internal suspend fun screenshot(width: Double?, fullPage: Boolean): JsonObject = withContext(Dispatchers.Main.immediate) {
        val url = webView.url
        if (url.isNullOrBlank() || url == "about:blank") throw BrowserFailure(BrowserTools.RENDERER_UNREACHABLE, "no page has been opened yet: call browser_open first")
        val title = webView.title
        // 在窗口里、窗口可见、有大小：才算显示着，能截到现在的画面。
        val onScreen = webView.isShown && webView.windowVisibility == View.VISIBLE && webView.width > 0 && webView.height > 0
        var shot = if (onScreen) runCatching { capture.shot(fullPage) }.getOrNull() else null
        val mode: String
        if (shot != null) {
            mode = "visible"
        } else {
            mode = "offscreen"
            shot = try {
                OffscreenPageRenderer(webView.context, scope).render(url, BrowserCapturePlan.offscreenCssWidth(width), fullPage, ::isLoadable)
            } catch (problem: Throwable) {
                throw (problem as? BrowserFailure) ?: BrowserFailure(BrowserTools.EXECUTION_ERROR, problem.message ?: problem.toString())
            }
        }
        try {
            val file = capture.outputFile("预览", title)
            val (savedWidth, savedHeight) = capture.writePng(shot.bitmap, file)
            val images = capture.inlineJpegs(shot.bitmap)
            jsonObj(
                "path" to file.absolutePath,
                "width" to savedWidth,
                "height" to savedHeight,
                "fullPage" to fullPage,
                "tiles" to shot.tiles,
                "truncated" to shot.truncated,
                "mode" to mode,
                "url" to url,
                "title" to title,
                "slices" to BrowserCapturePlan.inlineSliceCount(shot.bitmap.width, shot.bitmap.height),
                "images" to JsonArray(images),
            )
        } finally {
            shot.bitmap.recycle()
        }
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
