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
internal class OffscreenPageRenderer(
    private val context: Context,
    private val scope: CoroutineScope,
    /** 与主浏览器 WebView 共用的本地虚拟 host 拦截器；文档调用方可不传，仍用默认失败关闭的本地拦截兜底 `.invalid` 与 file://。 */
    private val localGuard: BrowserLocalWebGuard? = null,
) {
    private val effectiveLocalGuard: BrowserLocalWebGuard by lazy {
        localGuard ?: BrowserLocalWebGuard({ defaultBrowserLocalScope(context, workspacePath = null, allowLocalFiles = false) })
    }

    /**
     * 把 [url] 画成图。视口宽 [cssWidth] 个 CSS 像素。[fullPage] 时把整页滚一遍拼成长图。
     * 加载不了、显示开不出来都抛 [BrowserFailure]。
     *
     * 加载完之后等多久再取图，看调用方给没给 [waitFor]（两条路互斥）：
     *  - 给了（文档查看页）：等页面自己报告「画完了」，最多 30 秒；
     *  - 没给（`browser_screenshot`）：页面上有看得见的 canvas 就再等页面自己的两帧动画（见 [awaitCanvasFrames]），没有就不等。
     *    1.6.8 以前是固定的「加载完成 → 等一帧 + 120 毫秒」就取图，取到的是页面刚重新加载、才跑了几帧的样子
     *    （2026-12-14 平板实测：截图里的帧号是 31～33）。
     */
    suspend fun render(
        url: String,
        cssWidth: Int,
        fullPage: Boolean,
        isLoadable: (android.net.Uri) -> Boolean,
        /** 拦下页面要的请求自己回（文档查看页就是这样：页面和文档字节都从安装包和手机本地取，不联网）。 */
        intercept: ((WebResourceRequest) -> WebResourceResponse?)? = null,
        /**
         * 等页面里的这段脚本返回真（页面自己报告「画完了」）再取图；不给就按页面加载完算，再加上有 canvas 时等两帧动画
         * （[awaitCanvasFrames]）。文档那两个工具（`document_screenshot` / `document_pdf`）给的是查看页的 READY_SCRIPT。
         */
        waitFor: String? = null,
        /** 视口多高（CSS 像素）。不给按常见竖屏手机的 [BrowserCapturePlan.OFFSCREEN_ASPECT] 倍宽度（转文档时按纸张给）。 */
        cssHeight: Int? = null,
        /** 1 个 CSS 像素画成几个图像像素（虚拟显示的密度是它 × 160）。默认和浏览器截图一样是 2。 */
        pixelRatio: Int = BrowserCapturePlan.OFFSCREEN_DPR,
        /** 页面报告画完、取图之前要做的事（转文档时读页面报的内容矩形，见 DocumentPdfExport）。 */
        afterReady: (suspend (WebView) -> Unit)? = null,
        /** 兼容保留的旧参数：P0-1 起一律强制 false（忽略传入 true），本地字节只经虚拟 host 拦截器白名单供给。 */
        allowFileAccess: Boolean = false,
    ): BrowserCapture.Shot =
        withContext(Dispatchers.Main.immediate) {
            @Suppress("UNUSED_VARIABLE")
            val ignoreLegacyAllowFileFlag = allowFileAccess
            BrowserLocalWebGuard.ensureServiceWorkerPolicy()
            // 所有 file:// 和裸路径入口先 toVirtualUrl，转换失败明确抛 NAVIGATION_BLOCKED；虚拟 URL 本身也须过 isLoadable。
            val trimmedUrl = url.trim()
            val effectiveUrl = if (trimmedUrl.startsWith("/") || trimmedUrl.startsWith("file:", ignoreCase = true)) {
                effectiveLocalGuard.toVirtualUrlForInput(trimmedUrl)
                    ?: throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "local path/URL cannot be mapped to an allowed virtual URL: $url")
            } else {
                trimmedUrl
            }
            val uri = runCatching { android.net.Uri.parse(effectiveUrl) }.getOrNull()
            if (uri == null || !isLoadable(uri)) throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "only allowed http, https pages and mapped virtual local pages can be rendered: $url")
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
                // P0-1：离屏与主 WebView 一致，强制 allowFileAccess=false；本地字节只经同一虚拟 host 拦截器按 policy 供给。
                view.settings.allowFileAccess = false
                view.settings.allowContentAccess = false
                view.settings.setSupportMultipleWindows(false)
                view.settings.setGeolocationEnabled(false)
                view.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val reqUri = request.url
                        if (BrowserVirtualOriginMap.isLocalVirtualHost(reqUri.host)) return !isLoadable(reqUri)
                        if (reqUri.scheme.equals("file", ignoreCase = true)) {
                            val virtual = effectiveLocalGuard.toVirtualUrlForInput(reqUri.toString())
                            val vUri = virtual?.let { runCatching { android.net.Uri.parse(it) }.getOrNull() }
                            if (virtual != null && vUri != null && isLoadable(vUri)) view.loadUrl(virtual)
                            return true
                        }
                        return !isLoadable(reqUri)
                    }

                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                        // 1) 本地虚拟域名（含未注册 host / http 降级）与 file://：本地拦截器保证非 null（403/404 或合规 200）。
                        effectiveLocalGuard.intercept(request)?.let { return it }
                        // 2) 调用方自定义拦截（文档工具在此把 appassets.androidplatform.net 继续交给 DocumentViewer.serve）。
                        if (intercept != null) return intercept.invoke(request)
                        // 3) 普通 http/https（含 127.0.0.1）返回 null，照常走网络。
                        return null
                    }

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

                view.loadUrl(effectiveUrl)
                // 页面 15 秒还没加载完就按现状画（很多页面一直有请求在飞）；主框架直接出错才报错。
                val failure = runCatching { withTimeoutOrNull(LOAD_TIMEOUT_MS) { loaded.await() } }.exceptionOrNull()
                if (failure is BrowserFailure) throw failure
                // 等页面「可以画了」（VisualStateCallback 回来之后，下一次画的就是完整的状态）。
                view.awaitVisualState(VISUAL_TIMEOUT_MS)
                // 没给 waitFor（browser_screenshot）：页面上有看得见的 canvas（3D、动画、图表）就再等页面自己的两帧动画，
                // 让第一帧画出来。**只在没给 waitFor 时做**：文档那两个工具给了 waitFor，由页面自己报告画完了，不能被这一步拖慢。
                if (waitFor == null) awaitCanvasFrames(view)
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

    /**
     * 等页面的第一帧动画（只在 [render] 没拿到 `waitFor` 时做，也就是 `browser_screenshot`）。
     *
     * 「加载完成」不等于「画出来了」：3D、动画的每一帧是页面在自己的动画回调（requestAnimationFrame）里画的，取图的时候回调
     * 跑没跑过不一定，刚加载完就取，拿到的可能是画布还空着的那一帧。所以先看页面上有没有看得见的 `<canvas>`
     * （[BrowserScripts.visibleCanvas]，只读）：有，就等页面自己的动画再走 [CANVAS_FRAMES] 帧（[BrowserScripts.countFrames]）；没有，不等
     * （只多跑一段只读脚本，几毫秒）。两种情况各打一行日志，真机上核对它到底等没等、等了多久。
     *
     * 等不到也照样往下走：页面卡住不回答脚本、或者它的动画一直不来（被系统停了），最多各等一个上限。
     * 这一步只能把「已经画出来了」的机会放大一点，管不了慢慢加载的：模型、贴图要下载好几秒的页面，两帧过后多半还是空的。
     * 那样的页面（还有要带着操作过的状态看的）得在面板显示着的时候截（captureMethod 是 pixelCopy 那一路），这里不做保状态。
     */
    private suspend fun awaitCanvasFrames(view: WebView) {
        // 页面卡住时 evaluateJson 会一直等：给它一个上限，等不到就当没有 canvas。
        val probe = withTimeoutOrNull(CANVAS_PROBE_TIMEOUT_MS) { view.evaluateJson(BrowserScripts.visibleCanvas()) }
        val canvases = probe?.get("canvases").asNumber()?.toInt() ?: 0
        val visible = probe?.get("visible").asNumber()?.toInt() ?: 0
        if (visible <= 0) {
            Log.i(TAG, "offscreen page has no visible canvas (canvas elements: $canvases, script answered: ${probe != null}): not waiting for its first frame")
            return
        }
        val cover = probe?.get("cover").asNumber() ?: 0.0
        val started = SystemClock.uptimeMillis()
        var counted = 0
        val finished = withTimeoutOrNull(CANVAS_FRAME_TIMEOUT_MS) {
            while (true) {
                // 第一遍是开始数，之后每一遍读数到了第几帧。
                val answer = view.evaluateJson(BrowserScripts.countFrames(CANVAS_FRAMES))
                counted = answer?.get("frames").asNumber()?.toInt() ?: 0
                if (answer?.get("done").isJsonTrue() == true) break
                delay(CANVAS_POLL_MS)
            }
            true
        } == true
        val gaveUp = if (finished) "" else " (gave up: the page's animation did not come)"
        Log.i(TAG, "offscreen page shows a canvas (covering $cover of the first screen): waited ${SystemClock.uptimeMillis() - started} ms for $counted frame(s) of the page's own animation$gaveUp")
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
        /** browser_screenshot 的页面上有看得见的 canvas 时，等页面自己的动画走这么多帧（见 [awaitCanvasFrames]）。 */
        const val CANVAS_FRAMES = 2
        /** 那两帧最多等多久：动画不来（页面被停了）也得往下走。 */
        const val CANVAS_FRAME_TIMEOUT_MS = 1_500L
        /** 看页面上有没有 canvas 的那段脚本最多等多久（页面卡住不回答就当没有）。 */
        const val CANVAS_PROBE_TIMEOUT_MS = 500L
        /** 数帧的那段脚本多久问一次（60 赫兹的屏一帧约 16 毫秒，两帧约 33 毫秒）。 */
        const val CANVAS_POLL_MS = 33L
    }
}

/**
 * 等页面报告「现在的状态可以画了」（VisualStateCallback：回来之后，下一次画的就是完整、最新的页面——刚跑完的脚本、
 * 刚加载的图都算在内，不是上一帧留下的旧画面）。
 * 页面没挂在窗口上、窗口没在画、或者卡住了，就等不到：到 [timeoutMs] 照样往下走，最多是多等了一会儿、多画一次。
 * 只能在主线程上调。面板里的截图（BrowserCapture.awaitDrawn）和离屏渲染（OffscreenPageRenderer.render）用的是同一个。
 */
internal suspend fun WebView.awaitVisualState(timeoutMs: Long) {
    withTimeoutOrNull(timeoutMs) {
        suspendCancellableCoroutine { continuation ->
            runCatching {
                postVisualStateCallback(1, object : WebView.VisualStateCallback() {
                    override fun onComplete(requestId: Long) {
                        if (continuation.isActive) continuation.resume(Unit)
                    }
                })
            }.onFailure { if (continuation.isActive) continuation.resume(Unit) }
        }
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
