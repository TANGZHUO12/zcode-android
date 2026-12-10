package com.tangzhuo.zcode.ui.panel

import android.annotation.SuppressLint
import android.app.Presentation
import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.SystemClock
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.coroutines.resume

/**
 * 离屏渲染（竖屏版加的）：不依赖屏幕，把一个地址在后台画成一张图。给模型用的 `browser_screenshot` 在浏览器面板没显示、
 * App 在后台时走这里（用户 2026-12-07 要求：模型要能自己看到页面的画面）。
 *
 * 做法是系统的「虚拟显示器」：开一块只有本 App 看得见的显示（[DisplayManager.createVirtualDisplay]），画面输出到一个
 * 图像缓冲（[ImageReader]）；再在这块显示上放一个同样只有本 App 看得见的窗口（[Presentation]），窗口里装一个 WebView。
 * WebView 以为自己在一块真屏幕上，照常排版、画图，每一帧都进了图像缓冲，取最新的一帧就是页面画面。
 *
 * 和面板里那个浏览器是两个 WebView：这里是一次全新的加载（同一个 App，登录状态、缓存是共用的），
 * 面板里点过、填过的状态不会带过来。视口大小由参数定，不受面板大小影响。
 * 只能在主线程上用（WebView 和窗口都要求）。
 */
@SuppressLint("SetJavaScriptEnabled")
internal class OffscreenPageRenderer(private val context: Context, private val scope: CoroutineScope) {

    /**
     * 把 [url] 画成图。视口宽 [cssWidth] 个 CSS 像素。[fullPage] 时把整页滚一遍拼成长图。
     * 加载不了、显示开不出来都抛 [BrowserFailure]。
     */
    suspend fun render(
        url: String,
        cssWidth: Int,
        fullPage: Boolean,
        isLoadable: (android.net.Uri) -> Boolean,
        /** 拦下页面要的请求自己回（文档查看页就是这样：页面和文档字节都从安装包和手机本地取，不联网）。 */
        intercept: ((WebResourceRequest) -> WebResourceResponse?)? = null,
        /** 等页面里的这段脚本返回真（页面自己报告「画完了」）再取图；不给就按页面加载完算。 */
        waitFor: String? = null,
        /** 视口多高（CSS 像素）。不给按常见竖屏手机的 [BrowserCapturePlan.OFFSCREEN_ASPECT] 倍宽度（转文档时按纸张给）。 */
        cssHeight: Int? = null,
        /** 1 个 CSS 像素画成几个图像像素（虚拟显示的密度是它 × 160）。默认和浏览器截图一样是 2。 */
        pixelRatio: Int = BrowserCapturePlan.OFFSCREEN_DPR,
        /** 页面报告画完、取图之前要做的事（转文档时读页面报的内容矩形，见 DocumentPdfExport）。 */
        afterReady: (suspend (WebView) -> Unit)? = null,
        /** 这个离屏 WebView 能不能直接读 `file://`。转文档时传 false：文档字节只经 [intercept] 的白名单。 */
        allowFileAccess: Boolean = true,
    ): BrowserCapture.Shot =
        withContext(Dispatchers.Main.immediate) {
            val uri = runCatching { android.net.Uri.parse(url) }.getOrNull()
            if (uri == null || !isLoadable(uri)) throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "only http, https pages and local files inside the allowed folders can be rendered: $url")
            val ratio = pixelRatio.coerceIn(1, MAX_PIXEL_RATIO)
            // 尺寸按「CSS 像素 × 清晰度」算：不给 cssHeight 时和浏览器截图的老算法一模一样（省得改动那条路的行为）。
            val (width, height) = if (cssHeight == null && ratio == BrowserCapturePlan.OFFSCREEN_DPR) {
                BrowserCapturePlan.offscreenPixelSize(cssWidth)
            } else {
                val boxWidth = cssWidth.coerceAtLeast(1)
                val boxHeight = cssHeight?.takeIf { it > 0 }
                    ?: (boxWidth * BrowserCapturePlan.OFFSCREEN_ASPECT).toInt().coerceAtLeast(1)
                (boxWidth * ratio) to (boxHeight * ratio)
            }
            val handler = Handler(Looper.getMainLooper())
            val manager = context.getSystemService(DisplayManager::class.java)
                ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "this device cannot create a virtual display")
            val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, MAX_IMAGES)
            /** 最新的一帧（上一次取走之前的都关掉，留着这一帧给抓图用）。 */
            var latest: Image? = null
            /** 画面缓冲一共收到过多少帧：抓图前记一下，等新的一帧来了再取。 */
            val frames = MutableStateFlow(0L)
            reader.setOnImageAvailableListener({ source ->
                val image = runCatching { source.acquireLatestImage() }.getOrNull() ?: return@setOnImageAvailableListener
                latest?.close()
                latest = image
                frames.value = frames.value + 1
            }, handler)
            val added = CompletableDeferred<Unit>()
            val listener = object : DisplayManager.DisplayListener {
                override fun onDisplayAdded(displayId: Int) {
                    if (manager.getDisplay(displayId)?.name == DISPLAY_NAME) added.complete(Unit)
                }
                override fun onDisplayRemoved(displayId: Int) = Unit
                override fun onDisplayChanged(displayId: Int) = Unit
            }
            var display: VirtualDisplay? = null
            var presentation: Presentation? = null
            var web: WebView? = null
            try {
                manager.registerDisplayListener(listener, handler)
                display = manager.createVirtualDisplay(
                    DISPLAY_NAME, width, height, ratio * 160, reader.surface,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION,
                ) ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the offscreen display could not be created")
                withTimeoutOrNull(DISPLAY_TIMEOUT_MS) { added.await() }
                    ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the offscreen display did not come up")
                val target = display.display ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the offscreen display is not valid")
                // 显示刚出来那一会儿窗口还挂不上去，稍等一下。
                delay(150)

                val loaded = CompletableDeferred<Unit>()
                val view = WebView(context).also { web = it }
                view.settings.javaScriptEnabled = true
                view.settings.domStorageEnabled = true
                view.settings.allowFileAccess = allowFileAccess
                view.settings.allowContentAccess = false
                view.settings.setSupportMultipleWindows(false)
                view.settings.setGeolocationEnabled(false)
                view.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = !isLoadable(request.url)

                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                        intercept?.invoke(request)

                    override fun onPageFinished(view: WebView, url: String) {
                        loaded.complete(Unit)
                    }

                    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                        if (!request.isForMainFrame) return
                        loaded.completeExceptionally(BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "${error.errorCode}: ${error.description}"))
                    }
                }
                val window = Presentation(context, target).also { presentation = it }
                window.window?.setBackgroundDrawableResource(android.R.color.transparent)
                window.setContentView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
                window.show()

                view.loadUrl(url)
                // 页面 15 秒还没加载完就按现状画（很多页面一直有请求在飞）；主框架直接出错才报错。
                val failure = runCatching { withTimeoutOrNull(LOAD_TIMEOUT_MS) { loaded.await() } }.exceptionOrNull()
                if (failure is BrowserFailure) throw failure
                // 等页面「可以画了」（VisualStateCallback 回来之后，下一次画的就是完整的状态）。
                awaitVisual(view)
                // 给了 waitFor 的（文档查看页）：页面是异步画出来的，再等它自己报告画完（最多 30 秒）。
                if (waitFor != null) {
                    val deadline = SystemClock.uptimeMillis() + WAIT_FOR_TIMEOUT_MS
                    while (SystemClock.uptimeMillis() < deadline) {
                        val answer = runCatching {
                            suspendCancellableCoroutine<String?> { continuation ->
                                view.evaluateJavascript(waitFor) { value -> if (continuation.isActive) continuation.resume(value) }
                            }
                        }.getOrNull()
                        if (answer != null && answer != "null" && answer != "false" && answer != "\"\"") break
                        delay(120)
                    }
                }
                // 然后主动让它画一次：App 在后台时没有人催 WebView 重画，光等的话不一定有新的一帧，
                // 取到的会是加载过程中留下的那一帧空白（2026-12-07 模拟器上实测）。画完再稍等一拍。
                // 转文档时先让页面自己报内容矩形（afterReady）：它要在这一帧之前读，不然拿到的可能是滚错位置的旧状态。
                afterReady?.invoke(view)
                val before = frames.value
                view.postInvalidate()
                withTimeoutOrNull(FIRST_FRAME_TIMEOUT_MS) { frames.first { it > before } }
                delay(GRACE_MS)

                /** 取一帧：等「从现在起新画的」那一帧来了，再稍等一拍让在路上的更新帧顶掉旧的，然后拷最新的那一帧。 */
                suspend fun grab(): Bitmap? {
                    val mark = frames.value
                    withTimeoutOrNull(FRAME_TIMEOUT_MS) { frames.first { it > mark } }
                    delay(GRACE_MS)
                    val image = latest ?: return null
                    return toBitmap(image)
                }
                // 整页的拼法和面板里转 PDF 用的是同一个（滚一屏取一张，按实际滚动位置拼起来）。
                BrowserCapture(context, view, scope, evaluate = { view.evaluateJson(it) }, frameSource = { grab() }).shot(fullPage)
            } finally {
                runCatching { presentation?.dismiss() }
                web?.let { view ->
                    runCatching { (view.parent as? ViewGroup)?.removeView(view) }
                    runCatching { view.stopLoading() }
                    runCatching { view.destroy() }
                }
                runCatching { manager.unregisterDisplayListener(listener) }
                runCatching { display?.release() }
                runCatching { reader.setOnImageAvailableListener(null, null) }
                runCatching { latest?.close() }
                runCatching { reader.close() }
            }
        }

    /** 等页面报告「现在的状态可以画了」（之后画的才是完整的页面）。等不到也往下走，最多是多画一次。 */
    private suspend fun awaitVisual(view: WebView) {
        withTimeoutOrNull(VISUAL_TIMEOUT_MS) {
            suspendCancellableCoroutine { continuation ->
                runCatching {
                    view.postVisualStateCallback(1, object : WebView.VisualStateCallback() {
                        override fun onComplete(requestId: Long) {
                            if (continuation.isActive) continuation.resume(Unit)
                        }
                    })
                }.onFailure { if (continuation.isActive) continuation.resume(Unit) }
            }
        }
    }

    /** 画面缓冲里的一帧拷成位图。行末可能有填充（rowStride 比像素宽），连着填充一起拷再裁掉。 */
    private fun toBitmap(image: Image): Bitmap? = runCatching {
        val plane = image.planes.firstOrNull() ?: return null
        val rowPixels = plane.rowStride / plane.pixelStride
        val full = Bitmap.createBitmap(rowPixels, image.height, Bitmap.Config.ARGB_8888)
        full.copyPixelsFromBuffer(plane.buffer)
        if (rowPixels == image.width) full else Bitmap.createBitmap(full, 0, 0, image.width, image.height).also { full.recycle() }
    }.onFailure { Log.w(TAG, "could not read a frame from the offscreen display", it) }.getOrNull()

    private companion object {
        const val TAG = "OffscreenPage"
        const val DISPLAY_NAME = "zcode-offscreen"
        /** 一个 CSS 像素最多画成几个图像像素（和 pdf.js 那边的 dpr 上限一样，再大图像缓冲装不下）。 */
        const val MAX_PIXEL_RATIO = 3
        /** 画面缓冲里同时留几帧。 */
        const val MAX_IMAGES = 3
        const val DISPLAY_TIMEOUT_MS = 3_000L
        const val LOAD_TIMEOUT_MS = 15_000L
        const val VISUAL_TIMEOUT_MS = 3_000L
        /** 主动要求重画之后，等那一帧出来。 */
        const val FIRST_FRAME_TIMEOUT_MS = 5_000L
        /** 之后每一次取帧，等「新画的一帧」最多等多久。 */
        const val FRAME_TIMEOUT_MS = 4_000L
        /** 等页面自己报告「画完了」最多等多久（给文档查看页用；页面是异步画出来的）。 */
        const val WAIT_FOR_TIMEOUT_MS = 30_000L
        /** 新的一帧来了之后再等的一拍：操作之前就在路上的那一帧会被更新的顶掉。 */
        const val GRACE_MS = 120L
    }
}

/** 在页面里跑一段脚本；脚本返回的是一段 JSON 文字（见 [BrowserScripts]）。和面板那个浏览器用的是同一种写法。 */
internal suspend fun WebView.evaluateJson(script: String): JsonObject? = suspendCancellableCoroutine { continuation ->
    evaluateJavascript(script) { raw ->
        val result = runCatching {
            val outer = Json.parseToJsonElement(raw ?: "null")
            val inner = (outer as? JsonPrimitive)?.content?.let { Json.parseToJsonElement(it) } ?: outer
            inner as? JsonObject
        }.getOrNull()
        if (continuation.isActive) continuation.resume(result)
    }
}
