package com.tangzhuo.zcode.ui.panel

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.pdf.PdfDocument
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.PixelCopy
import android.view.ViewTreeObserver
import android.view.Surface
import android.webkit.WebView
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.ui.StringsChat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Callable
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.resume
import kotlin.math.roundToInt

/**
 * 内置浏览器的截图、录屏、转 PDF（1.4.2）。由 [BrowserController] 在主线程上调用；写文件、编码的重活放到后台线程。
 *
 *  - **截图、录屏的按钮是给用户用的**（浏览器面板工具条上的两个）：截的、录的只有浏览器里的画面，不含浏览器外面的任何东西
 *    （用户 2026-12-06 定的）。按钮不变。
 *  - **转 PDF 和截图也是给模型用的工具**（`browser_pdf`、`browser_screenshot`，竖屏版加的）：模型要能自己看到页面的画面。
 *    截图在面板显示着时取的就是现在的画面；面板没显示、App 在后台时走离屏渲染（[OffscreenPageRenderer]），不依赖屏幕。
 *
 * 做法上向真实浏览器看齐，受安卓公开接口限制的地方都是查过 SDK 才定的：
 *  - 抓画面用系统的 PixelCopy：把 App 窗口上「浏览器那一块」的像素拷出来，截到的就是用户看到的。
 *    系统 WebView 没有公开的「抓位图」方法；拿不到窗口时退到它自己的 capturePicture（软件绘制，WebGL 和视频的区域是空的）。
 *    退的时候打日志，给模型的截图结果里 `captureMethod` 也写明是哪一种——1.5.8 到 1.6.7 这里找窗口的办法是坏的，
 *    每一次都退了、却没人知道（见 [window]）。
 *    代价是页面必须在屏幕上显示着——App 退到后台、面板收起时抓不到，录屏会在那时自动结束并保存。
 *  - PDF 是「按画面生成」的：把整页滚一遍截下来拼成长图，按纸张比例分页，用系统的 PdfDocument 写成文件，每页是一张图。
 *    Chrome 的「另存为 PDF」走的是打印管线，那条路第三方 App 走不了（打印回调类的构造函数不对 App 开放），
 *    所以这里的 PDF 文字不能选中，但版面和屏幕上看到的一致。
 *  - 录屏相当于 Chrome DevTools 的 screencast：按帧率连拍，交给安卓系统自带的编码器做成 MP4（H.264，安卓到处能播）。
 */
internal class BrowserCapture(
    private val context: Context,
    private val webView: WebView,
    /** 录屏的循环跑在它上面：要比面板活得久——面板收起之后，录屏也要能正常收尾、把文件存下来。 */
    private val scope: CoroutineScope,
    /** 在页面里跑一段脚本（见 [BrowserScripts]）。 */
    private val evaluate: suspend (String) -> JsonObject?,
    /**
     * 怎么抓一帧。默认是从 App 窗口里把 WebView 那一块拷出来（要显示着才抓得到）；
     * 离屏渲染的那个 WebView 不在窗口里，换成从它的画面缓冲里取（见 [OffscreenPageRenderer]）。
     */
    private val frameSource: (suspend () -> Bitmap?)? = null,
    /**
     * 当前会话（工作区 + 会话 ID）：截图、录屏、PDF 都写进它工作区下的 `.zcode/artifacts/<会话ID>/`。
     * 每次现问：用户随时会切任务。没有会话（或者离屏渲染那一路，它只抓画面、不写文件）返回 null，
     * 退回 App 专属的外部目录（见 [BrowserOutputDir]）。
     */
    private val sessionTarget: () -> SessionRef? = { null },
) {
    /**
     * 怎么抓一帧：构造时给了就用给的（离屏渲染从画面缓冲里取），没给就从 App 窗口里拷
     * （先 PixelCopy，拷不到才退到 capturePicture，见 [grabFromWindow]）。
     */
    private val grabFrame: suspend () -> Bitmap? = frameSource ?: { grabFromWindow() }
    private val handler = Handler(Looper.getMainLooper())

    /**
     * 这次截图里每一屏是怎么抓的（[BrowserCapturePlan.CAPTURE_PIXEL_COPY] / [BrowserCapturePlan.CAPTURE_PICTURE]），
     * 各屏不一样时留差的那个（见 [noteGrab]）。一次截图开始时清掉，见 [captureMethod]。
     */
    private var grabbedWith: String? = null

    /** 上一次 PixelCopy 为什么没拷到：退到 capturePicture 时写进日志。 */
    private var pixelCopyProblem: String? = null

    /** 这次写哪个目录：有当前会话就是它的产物文件夹（见 [BrowserOutputDir]）。每次现算，切了任务就跟着换。 */
    private fun outputRoot(): File = BrowserOutputDir(context).resolve(sessionTarget())

    // ── 抓画面 ──────────────────────────────────────────────────────────────

    /**
     * 把 App 窗口上「浏览器那一块」的像素拷出来。只有这一块：浏览器外面的东西（对话、侧栏、别的 App）都不在里面。
     * WebView 不在窗口里、App 在后台没在画：是 null，原因记在 [pixelCopyProblem]。
     */
    private suspend fun pixelCopy(): Bitmap? {
        pixelCopyProblem = null
        val window = window() ?: return noPixelCopy("the WebView is not in an Activity's window")
        if (webView.width <= 0 || webView.height <= 0) return noPixelCopy("the WebView has no size")
        val location = IntArray(2)
        webView.getLocationInWindow(location)
        val rect = Rect(location[0], location[1], location[0] + webView.width, location[1] + webView.height)
        val root = window.decorView
        // 只拷窗口里放得下的那一部分（WebView 有一部分伸到窗口外面时）。
        if (!rect.intersect(0, 0, root.width, root.height) || rect.width() <= 0 || rect.height() <= 0) return noPixelCopy("the WebView is outside the window")
        val bitmap = Bitmap.createBitmap(rect.width(), rect.height(), Bitmap.Config.ARGB_8888)
        val result = withTimeoutOrNull(GRAB_TIMEOUT_MS) {
            suspendCancellableCoroutine { continuation ->
                try {
                    PixelCopy.request(window, rect, bitmap, { code -> if (continuation.isActive) continuation.resume(code) }, handler)
                } catch (problem: Throwable) {
                    // 当成「不明错误」往下走，原因单独记着（下面写日志用）。
                    pixelCopyProblem = "PixelCopy.request threw $problem"
                    if (continuation.isActive) continuation.resume(PixelCopy.ERROR_UNKNOWN)
                }
            }
        }
        if (result == PixelCopy.SUCCESS) return bitmap
        bitmap.recycle()
        return noPixelCopy(if (result == null) "PixelCopy did not answer within ${GRAB_TIMEOUT_MS} ms" else pixelCopyProblem ?: "PixelCopy error $result")
    }

    /** PixelCopy 没拷到：记下原因，返回 null。 */
    private fun noPixelCopy(reason: String): Nothing? {
        pixelCopyProblem = reason
        return null
    }

    /** PixelCopy 之外的另一条路：WebView 自己按需出的一张画面（只有视口里看得见的那一块）。 */
    private fun picture(): Bitmap? = runCatching {
        @Suppress("DEPRECATION")
        val picture = webView.capturePicture() ?: return null
        if (picture.requiresHardwareAcceleration() || picture.width <= 0 || picture.height <= 0) return null
        val bitmap = Bitmap.createBitmap(picture.width, picture.height, Bitmap.Config.ARGB_8888)
        picture.draw(Canvas(bitmap))
        bitmap
    }.getOrNull()

    /**
     * 从 App 窗口里拷一帧；拷不到才退到 WebView 自己按需出的那张画面（[picture]）。
     * 退的时候打日志：退下去的这条路是软件绘制，WebGL、视频的区域是空的。
     * 1.5.8 到 1.6.7 每一次截图都是这么退的（[window] 一直找不到窗口），异常又被外面吞掉，一个字都没留下来。
     */
    private suspend fun grabFromWindow(): Bitmap? {
        val copied = pixelCopy()
        if (copied != null) {
            noteGrab(BrowserCapturePlan.CAPTURE_PIXEL_COPY)
            return copied
        }
        Log.w(TAG, "PixelCopy did not work ($pixelCopyProblem); falling back to WebView.capturePicture(), where WebGL and video come out blank")
        return picture()?.also { noteGrab(BrowserCapturePlan.CAPTURE_PICTURE) }
    }

    /** 这一屏是这么抓到的。 */
    private fun noteGrab(method: String) {
        grabbedWith = BrowserCapturePlan.weakerCaptureMethod(grabbedWith, method)
    }

    /** 抓一帧当前画面（怎么抓由构造时给的 [grabFrame] 定）。抓不到是 null。 */
    private suspend fun grab(): Bitmap? = grabFrame()

    private suspend fun grabOrNull(): Bitmap? = withTimeoutOrNull(GRAB_TIMEOUT_MS) { grab() }

    /**
     * WebView 挂着的那个窗口（给 PixelCopy 用）。
     *
     * 不能从 `webView.context` 里找：这个 WebView 是用 Application 的上下文建的（1.5.8 起在 BrowserSession 里建，面板关了也留着），
     * Application 是个 ContextWrapper，一层层解到底下的 ContextImpl 就完了，里面没有 Activity。1.5.8 到 1.6.7 这里只从
     * `context` 找，所以恒为 null，PixelCopy 一次都没执行过。现在从它挂上去的那些 View 上找：WebView 自己的 context 是 Application，
     * 但装着它的那些 View（面板、窗口的 DecorView）的 context 是宿主 Activity。
     * WebView 还没挂到窗口上、或者挂的不是 Activity 的窗口：null。
     */
    private fun window(): android.view.Window? {
        var node: android.view.View? = webView
        while (node != null) {
            activityOf(node.context)?.window?.let { return it }
            node = node.parent as? android.view.View
        }
        // 挂在窗口上的时候 rootView（DecorView）就是上面走到头的那个；没挂在窗口上时 rootView 是 WebView 自己。再看一眼，不费事。
        activityOf(webView.rootView?.context)?.window?.let { return it }
        return activityOf(context)?.window
    }

    /** 从一个 context 里找出宿主 Activity：是包装（ContextWrapper）就一层层往里解。解到头不是、或者包装成了环：null。 */
    private fun activityOf(start: Context?): Activity? {
        var current = start
        val seen = HashSet<Context>()
        while (current != null && seen.add(current)) {
            if (current is Activity) return current
            current = (current as? ContextWrapper)?.baseContext
        }
        return null
    }

    /** 用户按「截图」、模型调 browser_screenshot 时页面没在显示：这句会经「没截到：{reason}」给用户看，所以跟着界面语言走。 */
    private fun notDrawn() = BrowserFailure(BrowserTools.RENDERER_UNREACHABLE, StringsChat.BROWSER_PAGE_NOT_SHOWN)

    /**
     * 等 WebView 把「现在」的画面真正画到窗口上（只对在窗口里的 WebView 有意义）：
     *  1. 先等它报告「现在的状态可以画了」（[awaitVisualState]）：回来之后，下一次画的就是页面此刻的状态——刚点过、刚填过的、
     *     刚画出来的 3D 画面都在里面，不是它上一帧留下的旧画面；
     *  2. 让它重画一次，等这一帧真的画了；
     *  3. 再等两拍（[settle]）：「画」是在界面线程上做的，像素是渲染线程接着才画进窗口的。
     * 第 1、2 步各有一个上限：WebView 不在窗口里、窗口没在画的时候等不到，到点照样往下走（接下来拷不到，会如实报「没在显示」）。
     */
    private suspend fun awaitDrawn() {
        webView.awaitVisualState(VISUAL_TIMEOUT_MS)
        webView.postInvalidate()
        withTimeoutOrNull(DRAW_TIMEOUT_MS) {
            suspendCancellableCoroutine { continuation ->
                val observer = webView.viewTreeObserver
                var listener: ViewTreeObserver.OnDrawListener? = null
                listener = ViewTreeObserver.OnDrawListener {
                    runCatching { if (observer.isAlive) observer.removeOnDrawListener(listener) }
                    if (continuation.isActive) continuation.resume(Unit)
                }
                observer.addOnDrawListener(listener)
            }
        }
        settle(pauseMs = 60)
    }

    /** 等界面重排、重画两帧再抓。 */
    private suspend fun settle(pauseMs: Long = 120) {
        delay(pauseMs)
        repeat(2) { withTimeoutOrNull(1_000) { suspendCancellableCoroutine { continuation -> webView.postOnAnimation { if (continuation.isActive) continuation.resume(Unit) } } } }
    }

    /** 截出来的一整页：拼好的画面，拼了几屏，有没有因为太长只截到前面一段。 */
    private class FullPage(val bitmap: Bitmap, val tiles: Int, val truncated: Boolean)

    /**
     * 整页画面：先把固定定位、吸顶的元素藏起来（不然每一屏里都会重复一遍），从顶开始滚一屏截一张，
     * 按实际滚动位置拼在一张长图上，最后滚回原处、把藏起来的元素恢复。
     * 页面不响应滚动（本身只有一屏，或者滚动发生在里面的某个容器里）：只有第一屏。
     */
    private suspend fun captureFullPage(): FullPage {
        val metrics = evaluate(BrowserScripts.pinFixed(true)) ?: jsonObj()
        val scrollHeight = metrics["scrollHeight"].asNumber()?.toInt() ?: 0
        val innerHeight = metrics["innerHeight"].asNumber()?.toInt() ?: 0
        val originY = metrics["scrollY"].asNumber()?.toInt() ?: 0
        try {
            val first = grabOrNull() ?: throw notDrawn()
            if (innerHeight <= 0 || scrollHeight <= innerHeight + 1) return FullPage(first, 1, truncated = false)
            val ratio = first.height.toDouble() / innerHeight
            val height = (scrollHeight * ratio).roundToInt().coerceAtMost(BrowserCapturePlan.FULL_PAGE_MAX_HEIGHT)
            val full = Bitmap.createBitmap(first.width, maxOf(height, first.height), Bitmap.Config.ARGB_8888)
            val canvas = Canvas(full)
            val paint = Paint()
            var tiles = 0
            var covered = 0
            try {
                var top = 0
                var previousTop = -1
                while (tiles < BrowserCapturePlan.FULL_PAGE_MAX_TILES) {
                    evaluate(BrowserScripts.scrollTo(top.toDouble()))
                    settle()
                    val tile = grabOrNull() ?: break
                    try {
                        val actualTop = evaluate(BrowserScripts.state())?.get("scrollY").asNumber()?.toInt() ?: top
                        val y = (actualTop * ratio).roundToInt().coerceAtMost(full.height - 1)
                        canvas.drawBitmap(tile, 0f, y.toFloat(), paint)
                        tiles++
                        covered = minOf(full.height, y + tile.height)
                        // 滚不动了（到了底，或者页面不理会滚动），或者整张已经拼满：收工。
                        if (actualTop == previousTop || covered >= full.height) break
                        previousTop = actualTop
                        top = actualTop + innerHeight
                    } finally {
                        tile.recycle()
                    }
                }
            } catch (problem: Throwable) {
                full.recycle()
                throw problem
            }
            if (tiles == 0) {
                full.recycle()
                return FullPage(first, 0, truncated = true)
            }
            first.recycle()
            val truncated = covered < full.height
            val result = if (truncated) Bitmap.createBitmap(full, 0, 0, full.width, covered) else full
            if (result !== full) full.recycle()
            return FullPage(result, tiles, truncated)
        } finally {
            evaluate(BrowserScripts.scrollTo(originY.toDouble()))
            evaluate(BrowserScripts.pinFixed(false))
        }
    }

    // ── 截图（用户用）───────────────────────────────────────────────────────

    /** 用户按「截图」：把浏览器里当前看得见的画面存成一张 PNG（全分辨率），返回文件。 */
    internal suspend fun saveScreenshot(): File = withContext(Dispatchers.Main.immediate) {
        val bitmap = grabOrNull() ?: throw notDrawn()
        try {
            val file = outputFile("截图")
            writePng(bitmap, file)
            file
        } finally {
            bitmap.recycle()
        }
    }

    // ── 截图（模型用，browser_screenshot）──────────────────────────────────

    /**
     * 一张截好的图：图本身，整页时拼了几屏、有没有因为太长只截到前面一段，以及是怎么抓的（[method]：
     * [BrowserCapturePlan.CAPTURE_PIXEL_COPY] / [BrowserCapturePlan.CAPTURE_PICTURE] / [BrowserCapturePlan.CAPTURE_OFFSCREEN] 之一，
     * 原样进给模型的结果 `captureMethod`）。
     */
    internal class Shot(val bitmap: Bitmap, val tiles: Int, val truncated: Boolean, val method: String)

    /**
     * 给模型的截图：只截看得见的一屏，或者把整页滚一遍拼成长图（和转 PDF 用的是同一个拼法）。
     * 页面没在显示（面板收着、App 在后台）时抓不到，抛「没在显示」：调用方据此改走离屏渲染。
     */
    internal suspend fun shot(fullPage: Boolean): Shot = withContext(Dispatchers.Main.immediate) {
        // 面板是为这次截图刚展开的：WebView 挂到窗口上的那一刻，窗口上画的还是它放上来之前的画面（2026-12-07 在模拟器上
        // 截到了 App 自己的对话页）。所以先等它真正被画一次，再去拷像素。离屏渲染的那个 WebView 不走窗口，不用等。
        if (frameSource == null) awaitDrawn()
        grabbedWith = null
        try {
            if (!fullPage) {
                Shot(grabOrNull() ?: throw notDrawn(), 1, truncated = false, method = captureMethod())
            } else {
                val page = captureFullPage()
                Shot(page.bitmap, page.tiles, page.truncated, captureMethod())
            }
        } finally {
            grabbedWith = null
        }
    }

    /**
     * 这次截图的办法（[Shot.method]）。离屏渲染那一路固定是 offscreen（它的帧不来自窗口，见 [frameSource]）；
     * 面板里的一路看每一屏是怎么抓到的。走到这里至少抓到过一屏，所以不会落到最后的兜底值。
     */
    private fun captureMethod(): String =
        if (frameSource != null) BrowserCapturePlan.CAPTURE_OFFSCREEN else grabbedWith ?: BrowserCapturePlan.CAPTURE_PICTURE

    /** 截图存到哪：和用户的截图、PDF 在同一个目录（本次会话的产物文件夹；没有会话时是 App 专属的外部目录）。 */
    internal fun outputFile(kind: String, title: String? = null): File =
        File(outputRoot(), "$kind-${BrowserCapturePlan.safeName(title)}-${BrowserCapturePlan.timeStamp()}.png")

    /** 把一张图存成 PNG（重活在后台线程）。太长的等比缩到最长边不超过上限。返回存下来的宽、高。 */
    internal suspend fun writePng(bitmap: Bitmap, file: File): Pair<Int, Int> = withContext(Dispatchers.IO) {
        val (width, height) = BrowserCapturePlan.fitWithin(bitmap.width, bitmap.height, SAVE_MAX_EDGE)
        val image = if (width == bitmap.width && height == bitmap.height) bitmap else Bitmap.createScaledBitmap(bitmap, width, height, true)
        try {
            FileOutputStream(file).use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        } finally {
            if (image !== bitmap) image.recycle()
        }
        width to height
    }

    /**
     * 随工具结果直接发给模型的那几张小图（JPEG，base64）：整页的长图按 [BrowserCapturePlan.inlineSlices] 切成几片，
     * 每片压到上游肯直接给模型看的大小以内（见 [BrowserCapturePlan]）。每片压不到那么小就干脆不传这片（文件是全的，路径在结果里）。
     * 返回 `mime` 和 `data`（base64）。
     */
    internal suspend fun inlineJpegs(bitmap: Bitmap): List<JsonObject> = withContext(Dispatchers.Default) {
        val plan = BrowserCapturePlan
        plan.inlineSlices(bitmap.width, bitmap.height).mapNotNull { (top, bottom) ->
            val piece = Bitmap.createBitmap(bitmap, 0, top, bitmap.width, bottom - top)
            try {
                plan.inlineAttempts(piece.width, piece.height).firstNotNullOfOrNull { (width, height, quality) ->
                    compressJpeg(piece, width, height, quality)?.let { bytes ->
                        jsonObj("mime" to "image/jpeg", "data" to android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP), "quality" to quality)
                    }
                }
            } finally {
                piece.recycle()
            }
        }
    }

    /** 把一片图缩到指定大小、按指定质量压成 JPEG；超过 [BrowserCapturePlan.INLINE_MAX_BYTES] 返回 null（这一档装不下）。 */
    private fun compressJpeg(piece: Bitmap, width: Int, height: Int, quality: Int): ByteArray? {
        val scaled = if (width == piece.width && height == piece.height) piece else Bitmap.createScaledBitmap(piece, width, height, true)
        return try {
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
            out.toByteArray().takeIf { it.size <= BrowserCapturePlan.INLINE_MAX_BYTES }
        } finally {
            if (scaled !== piece) scaled.recycle()
        }
    }

    // ── 录屏（用户用）───────────────────────────────────────────────────────

    /** 正在进行的一次录屏的把手：再按一下「录屏」就调 [stop]。 */
    internal class RecordingHandle(private val stopRequested: AtomicBoolean) {
        fun stop() {
            stopRequested.set(true)
        }
    }

    /**
     * 用户按「录屏」：开始按帧率连拍浏览器里的画面，直到 [RecordingHandle.stop]、或者页面离开屏幕
     * （面板收起、App 切到后台），录到上限也会自动停。停下来之后把已经录到的做成 MP4。
     * 不管成没成都回调一次 [onFinished]（在主线程上）。
     */
    internal fun startRecording(onFinished: (Result<File>) -> Unit): RecordingHandle {
        val stopRequested = AtomicBoolean(false)
        scope.launch(Dispatchers.Main.immediate) {
            val file = File(outputRoot(), "录屏-${BrowserCapturePlan.timeStamp()}.mp4")
            val encoder = FrameEncoder(file)
            val intervalMs = 1000.0 / BrowserCapturePlan.RECORD_FPS
            try {
                val start = SystemClock.uptimeMillis()
                var frames = 0
                while (!stopRequested.get()) {
                    val target = start + (frames * intervalMs).toLong()
                    val wait = target - SystemClock.uptimeMillis()
                    if (wait > 0) delay(wait)
                    // 页面不在屏幕上了（面板收起、App 切到了后台）就录不下去：到这里为止，已经录的照样存下来。
                    if (!webView.isShown) break
                    val bitmap = withTimeoutOrNull(GRAB_TIMEOUT_MS) { pixelCopy() } ?: break
                    val at = (SystemClock.uptimeMillis() - start).toInt()
                    encoder.add(bitmap, at)
                    frames++
                    if (at >= BrowserCapturePlan.RECORD_MAX_DURATION_MS) break
                }
            } finally {
                val path = withContext(Dispatchers.IO) { encoder.finish() }
                encoder.shutdown()
                onFinished(
                    path?.let { Result.success(File(it)) }
                        ?: Result.failure(BrowserFailure(BrowserTools.EXECUTION_ERROR, StringsChat.BROWSER_NO_FRAME_RECORDED)),
                )
            }
        }
        return RecordingHandle(stopRequested)
    }

    // ── 转 PDF（模型用）─────────────────────────────────────────────────────

    internal suspend fun pdf(format: String, landscape: Boolean, scaleFactor: Double?, pages: String?, margins: Boolean): JsonObject =
        withContext(Dispatchers.Main.immediate) {
            val url = webView.url
            val title = webView.title
            val zoom = BrowserCapturePlan.pdfScale(scaleFactor)
            val page = captureFullPage()
            try {
                val layout = BrowserCapturePlan.pdfLayout(page.bitmap.width, page.bitmap.height, format, landscape, zoom, margins)
                val total = layout.slices.size
                val wanted: List<Int>? = if (pages.isNullOrBlank()) {
                    null
                } else {
                    BrowserCapturePlan.pdfPages(pages, total)
                        ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "pages: could not read `$pages` as page numbers like \"1-3\" or \"2,5\" (the page comes to $total page(s))")
                }
                if (wanted != null && wanted.isEmpty()) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "pages: `$pages` is outside 1..$total")
                val file = File(outputRoot(), "网页-${BrowserCapturePlan.safeName(title)}-${BrowserCapturePlan.timeStamp()}.pdf")
                val written = withContext(Dispatchers.IO) { writePdf(page.bitmap, layout, wanted, file) }
                jsonObj(
                    "path" to file.absolutePath,
                    "pages" to written,
                    "totalPages" to total,
                    "bytes" to file.length(),
                    "format" to BrowserCapturePlan.pdfFormat(format),
                    "landscape" to landscape,
                    "scale" to zoom,
                    "margins" to margins,
                    // 每一页是一张图（见类说明）：文字不能选中、不能搜索。
                    "kind" to "image",
                    "truncated" to page.truncated,
                    "url" to url,
                    "title" to title,
                )
            } finally {
                page.bitmap.recycle()
            }
        }

    /** 把整页画面按排好的版写进 PDF。[wanted] 是要写的页码（从 1 起），null 是全部。返回写了几页。 */
    private fun writePdf(image: Bitmap, layout: BrowserCapturePlan.PdfLayout, wanted: List<Int>?, file: File): Int {
        val document = PdfDocument()
        var number = 0
        try {
            for (page in 1..layout.slices.size) {
                if (wanted != null && page !in wanted) continue
                val slice = layout.slices[page - 1]
                val info = PdfDocument.PageInfo.Builder(layout.pageWidthPt, layout.pageHeightPt, ++number).create()
                val pdfPage = document.startPage(info)
                val piece = Bitmap.createBitmap(image, slice.x, slice.y, slice.width, slice.height)
                try {
                    pdfPage.canvas.drawBitmap(
                        piece,
                        null,
                        RectF(slice.left, slice.top, slice.left + slice.drawWidth, slice.top + slice.drawHeight),
                        Paint(Paint.FILTER_BITMAP_FLAG),
                    )
                } finally {
                    piece.recycle()
                }
                document.finishPage(pdfPage)
            }
            check(number > 0) { "no page to write" }
            FileOutputStream(file).use { document.writeTo(it) }
        } catch (problem: Throwable) {
            file.delete()
            throw problem
        } finally {
            document.close()
        }
        return number
    }

    private companion object {
        const val TAG = "BrowserCapture"
        /** 抓一帧最多等多久。 */
        const val GRAB_TIMEOUT_MS = 5_000L
        /** 截图存盘时最长边不超过这个（和整页拼图的上限一致）。 */
        const val SAVE_MAX_EDGE = BrowserCapturePlan.FULL_PAGE_MAX_HEIGHT
        /** 截图前等 WebView 报告「可以画了」最多等多久（[awaitDrawn]）。等不到也往下走。 */
        const val VISUAL_TIMEOUT_MS = 1_000L
        /** 让它重画之后，等那一帧真的画了最多等多久（[awaitDrawn]）。 */
        const val DRAW_TIMEOUT_MS = 1_000L
    }
}

/**
 * 当前会话的落脚点：工作区 + 会话 ID。工具生成的中间产物（截图、录屏、转 PDF、文档截图）写进
 * `<工作区>/.zcode/artifacts/<会话ID>/`，一个会话一个文件夹（用户 2026-12-10 定）。
 */
data class SessionRef(val workspacePath: String, val sessionId: String)

/**
 * 截图、录屏、PDF、文档截图存到哪。
 *
 *  - **有当前会话**（打开着的任务，或者新建任务页上预热好的草稿会话）：`<工作区>/.zcode/artifacts/<会话ID>/`。
 *    工作区在 App 私有目录（`files/home/.zcode/workspace/…`）里，系统媒体库根本不扫它，所以图片不会进相册。
 *    放在 `.zcode/` 下面而不是工作区根目录：不污染项目根，也不打扰用户和模型的文件列表（文件面板读隐藏文件，照样看得到）。
 *    按会话 ID 分文件夹：删会话、清工作区的时候一起就清掉了。
 *  - **没有会话**（比如浏览器面板在没有任务的页面上用）：App 专属的外部目录 `Android/data/…/files/Download/涂鸦zcode浏览器/`，
 *    媒体库同样不扫。
 *  - **都写不进去**：App 私有目录里的同名目录，至少别把文件丢了。
 *
 * 以前优先写公共的 `Download/涂鸦zcode浏览器/`，那里的图片会被相册 / 媒体库收进去，把用户的相册弄乱，所以现在任何情况都不往公共下载目录写。
 * 用户主动点「存到下载文件夹」（[FileActions]）是另一回事：那是有意的导出，不是工具自己产出的中间物。
 */
internal class BrowserOutputDir(private val context: Context) {
    fun resolve(target: SessionRef?): File {
        sessionDir(target)?.let { if (usable(it)) return it }
        val external = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
        if (external != null) {
            val fallback = File(external, DIRECTORY_NAME)
            if (usable(fallback)) return fallback
        }
        val privateFallback = File(context.filesDir, DIRECTORY_NAME)
        usable(privateFallback)
        return privateFallback
    }

    /**
     * 会话的产物文件夹。会话 ID 只拿来拼一层目录名：带路径分隔符的不认（免得写到工作区外面去）；
     * 工作区不是现成的目录也不认（别给已经删掉的项目凭空建出一套来）。
     */
    private fun sessionDir(target: SessionRef?): File? {
        if (target == null) return null
        val id = target.sessionId.takeIf { it.isNotBlank() && '/' !in it && '\\' !in it } ?: return null
        val workspace = File(target.workspacePath)
        if (!workspace.isDirectory) return null
        return File(File(File(workspace, ".zcode"), "artifacts"), id)
    }

    private fun usable(dir: File): Boolean = runCatching {
        if (!dir.isDirectory && !dir.mkdirs()) return false
        val probe = File(dir, ".probe")
        probe.outputStream().use { it.write(0) }
        probe.delete()
        true
    }.getOrDefault(false)

    companion object {
        const val DIRECTORY_NAME = "涂鸦zcode浏览器"
    }
}

/**
 * 录屏的编码：主线程只管抓帧交给它，缩放、画进编码器都在一条后台线程上做（不卡界面）。
 * 排队的帧有上限：编码跟不上就丢帧，内存不会越积越多。
 */
private class FrameEncoder(private val file: File) {
    private val worker: ExecutorService = Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "zcode-browser-record") }
    private val queued = AtomicInteger(0)

    // 下面这些只在后台线程上碰。
    private var writer: Mp4Writer? = null
    private var failed = false
    private var width = 0
    private var height = 0
    private var frames = 0
    private var dropped = 0
    private var lastPtsUs = -1L

    /** 交一帧。[atMs] 是相对开头的毫秒数。 */
    fun add(bitmap: Bitmap, atMs: Int) {
        if (queued.get() >= MAX_QUEUED) {
            dropped++
            bitmap.recycle()
            return
        }
        queued.incrementAndGet()
        val ptsUs = atMs * 1000L
        worker.execute {
            try {
                if (width == 0) {
                    val (w, h) = BrowserCapturePlan.videoSize(bitmap.width, bitmap.height)
                    width = w
                    height = h
                }
                if (writer == null && !failed) {
                    writer = runCatching { Mp4Writer(file, width, height, BrowserCapturePlan.RECORD_FPS) }
                        .onFailure { Log.w(TAG, "the video encoder could not start", it) }
                        .getOrNull()
                        .also { if (it == null) failed = true }
                }
                val frame = if (bitmap.width == width && bitmap.height == height) bitmap else Bitmap.createScaledBitmap(bitmap, width, height, true)
                try {
                    val pts = maxOf(lastPtsUs + 1, ptsUs)
                    writer?.frame(frame, pts)
                    lastPtsUs = pts
                    frames++
                } finally {
                    if (frame !== bitmap) frame.recycle()
                }
            } catch (problem: Throwable) {
                if (!failed) Log.w(TAG, "the video encoder stopped", problem)
                failed = true
            } finally {
                bitmap.recycle()
                queued.decrementAndGet()
            }
        }
    }

    /** 收尾：等排队的帧编码完、把文件写完。返回做好的视频文件；一帧都没编码进去（或者编码器起不来）就是 null。只能调一次。 */
    fun finish(): String? {
        val path: String? = try {
            worker.submit(Callable {
                try {
                    writer?.finish()
                } catch (problem: Throwable) {
                    Log.w(TAG, "the video could not be finished", problem)
                    failed = true
                }
                val ok = !failed && writer != null && frames > 0 && file.isFile && file.length() > 0
                if (!ok) file.delete()
                if (dropped > 0) Log.i(TAG, "recorded $frames frames, dropped $dropped")
                if (ok) file.absolutePath else null
            }).get(30, TimeUnit.SECONDS)
        } catch (problem: Throwable) {
            Log.w(TAG, "the video encoder did not finish in time", problem)
            null
        }
        return path
    }

    fun shutdown() {
        worker.shutdown()
    }

    private companion object {
        const val TAG = "BrowserRecord"
        const val MAX_QUEUED = 6
    }
}

/**
 * 把一串画面做成 MP4（H.264，安卓到处能播）。照安卓官方文档里同步模式的例子写：
 * 输入是一个 Surface，每帧往上面画一张图，编码后的数据交给 MediaMuxer 写进文件。
 * 所有方法只能在同一条线程上调。
 */
private class Mp4Writer(private val file: File, private val width: Int, private val height: Int, fps: Int) {
    private val codec: MediaCodec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
    private val muxer: MediaMuxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    private val surface: Surface
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private var track = -1
    private var written = 0
    private var released = false

    init {
        try {
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, BrowserCapturePlan.videoBitrate(width, height, fps))
                setInteger(MediaFormat.KEY_FRAME_RATE, fps)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            }
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            surface = codec.createInputSurface()
            codec.start()
        } catch (problem: Throwable) {
            runCatching { codec.release() }
            runCatching { muxer.release() }
            throw problem
        }
    }

    /** 画一帧。[ptsUs] 是这一帧的呈现时间（微秒，相对视频开头，必须一帧比一帧晚）。 */
    fun frame(bitmap: Bitmap, ptsUs: Long) {
        drain(endOfStream = false)
        val canvas: Canvas = surface.lockCanvas(null) ?: return
        try {
            canvas.drawBitmap(bitmap, null, Rect(0, 0, width, height), paint)
        } finally {
            surface.unlockCanvasAndPost(canvas)
        }
    }

    /** 收尾：告诉编码器没有帧了，等它把剩下的吐完，然后关文件。 */
    fun finish() {
        try {
            drain(endOfStream = true)
        } finally {
            release()
        }
        check(written > 0) { "the encoder produced no video data" }
    }

    /** 把编码器里已经出来的数据搬进文件。[endOfStream] 时等到它报告结束为止（最多等几秒）。 */
    private fun drain(endOfStream: Boolean) {
        if (endOfStream) codec.signalEndOfInputStream()
        val info = MediaCodec.BufferInfo()
        var idle = 0
        while (true) {
            val index = codec.dequeueOutputBuffer(info, if (endOfStream) 10_000L else 0L)
            when {
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                    if (!endOfStream) return
                    // 结尾：每轮等 10 毫秒，最多等 5 秒。
                    if (++idle > 500) return
                }

                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    check(track < 0) { "the encoder changed its output format twice" }
                    track = muxer.addTrack(codec.outputFormat)
                    muxer.start()
                }

                index >= 0 -> {
                    val buffer = codec.getOutputBuffer(index)
                    if (buffer != null && info.size > 0 && track >= 0) {
                        buffer.position(info.offset)
                        buffer.limit(info.offset + info.size)
                        muxer.writeSampleData(track, buffer, info)
                        written++
                    }
                    codec.releaseOutputBuffer(index, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
                }
            }
        }
    }

    private fun release() {
        if (released) return
        released = true
        runCatching { codec.stop() }
        runCatching { codec.release() }
        runCatching { surface.release() }
        if (track >= 0) runCatching { muxer.stop() }
        runCatching { muxer.release() }
    }
}
