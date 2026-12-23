package com.tangzhuo.zcode.ui.theme

import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.annotation.DrawableRes
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageShader
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Shader
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.unit.IntRect
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min

/**
 * 「LibTV 贴图表面」的公共设施：后台解码、像素测量、九宫格 / 三段网格绘制与进程级缓存。
 *
 * 性能纪律（1.7.7 审查修正）：
 * 1. **绝不在主线程 / 组合期 / 绘制回调里做首次解码**。所有解码都在后台线程池（单线程守护线程执行器）里执行；
 *    绘制期 [ArtTextureStore.get] 只做非阻塞内存查表，没解码完就先返回 null（调用方画回退平涂），解码完成后
 *    递增 [ArtTextureStore.revision] 让 drawWithCache 自动重建缓存并重绘。
 * 2. **不做每帧分配**。`ImageShader` 缓存在 [ArtTexture] 实例上只建一次；`Paint`、`ArtGrid`、`Path` 都在 `drawWithCache`
 *    的缓存块里创建（只在尺寸或贴图版本变化时重建），逐帧 `onDraw` 只做平移/缩放/绘制调用。整张铺开的图直接用
 *    [drawArtStretch]，连网格对象都不分配。
 *
 * 所有测量纯函数只吃 IntArray（ARGB）和尺寸，不碰 Android，JVM 单元测试可以直接调。
 */

internal const val TRIM_ALPHA = 24
internal const val TRIM_COVERAGE = 0.004f
internal const val TRIM_MIN_PIXELS = 2
internal const val FILL_ALPHA = 200
internal const val LINE_ALPHA = 40
internal const val LINE_DIFFERENCE = 40
internal const val TITLE_MIN_FRACTION = 0.15f
internal const val TITLE_ZONE = 0.6f
internal const val TITLE_COVERAGE = 0.45f
internal const val MIN_DECODED_SHORT_SIDE = 300

/** 判断内开窗时连续多少像素满足条件才算脱离边框（滤掉毛刺与纸纹）。 */
private const val INNER_RUN_PIXELS = 6

/**
 * 从一张贴图里量出来的尺寸（图像像素坐标，除标注外相对整张图）。
 * @property content 裁掉透明边距后的内容区。
 * @property filled 中央是不是实底（true：连底铺在内容下面；false：中央透明外框，边画在内容上面）。
 * @property titleLine 标题分隔线占的行（仅测量用，生产对话框不据此切行）。
 * @property innerInset 内开窗四边相对 [content] 左/上/右/下的内缩量（像素）：外框墨线与水彩晕染带的内侧边界。
 *   内容裁剪到这个内开窗里，行底色 / 卡片内容就不会压到边框墨线和晕染（也不会把晕染挤出框外）。
 */
@Immutable
class ArtTextureMetrics(
    val content: IntRect,
    val filled: Boolean,
    val titleLine: IntRange?,
    val innerInset: IntArray? = null,
)

/** 一张解码好的贴图和它量出来的尺寸。着色器缓存一份，绘制期复用，不每帧 new。 */
class ArtTexture(@DrawableRes val id: Int, val image: ImageBitmap, val metrics: ArtTextureMetrics) {
    val content: IntRect get() = metrics.content

    @Volatile
    private var cachedShader: Shader? = null

    val shader: Shader
        get() = cachedShader ?: ImageShader(image, TileMode.Clamp, TileMode.Clamp).also { cachedShader = it }
}

internal fun trimTransparent(width: Int, height: Int, pixels: IntArray, alphaThreshold: Int = TRIM_ALPHA, minCoverage: Float = TRIM_COVERAGE): IntRect {
    if (width <= 0 || height <= 0) return IntRect(0, 0, max(0, width), max(0, height))
    val rowNeed = max(TRIM_MIN_PIXELS, (width * minCoverage).toInt())
    var top = -1
    var bottom = -1
    for (y in 0 until height) {
        var count = 0
        val base = y * width
        for (x in 0 until width) if ((pixels[base + x] ushr 24) >= alphaThreshold) count++
        if (count >= rowNeed) {
            if (top < 0) top = y
            bottom = y
        }
    }
    if (top < 0) return IntRect(0, 0, width, height)
    val colNeed = max(TRIM_MIN_PIXELS, ((bottom - top + 1) * minCoverage).toInt())
    var left = -1
    var right = -1
    for (x in 0 until width) {
        var count = 0
        for (y in top..bottom) if ((pixels[y * width + x] ushr 24) >= alphaThreshold) count++
        if (count >= colNeed) {
            if (left < 0) left = x
            right = x
        }
    }
    return IntRect(left, top, right + 1, bottom + 1)
}

internal fun measureFill(width: Int, pixels: IntArray, content: IntRect): Int? {
    val x0 = content.left + content.width * 3 / 8
    val x1 = content.left + content.width * 5 / 8
    val y0 = content.top + content.height * 3 / 8
    val y1 = content.top + content.height * 5 / 8
    if (x1 <= x0 || y1 <= y0 || x1 > width) return null
    val reds = ArrayList<Int>()
    val greens = ArrayList<Int>()
    val blues = ArrayList<Int>()
    var solid = 0
    var total = 0
    for (y in y0 until y1) {
        val base = y * width
        for (x in x0 until x1) {
            val p = pixels[base + x]
            total++
            if ((p ushr 24) >= FILL_ALPHA) {
                solid++
                reds += p and 0xFF
                greens += (p shr 8) and 0xFF
                blues += (p shr 16) and 0xFF
            }
        }
    }
    if (total == 0 || solid * 2 < total) return null
    reds.sort()
    greens.sort()
    blues.sort()
    val mid = reds.size / 2
    return 0xFF000000.toInt() or (blues[mid] shl 16) or (greens[mid] shl 8) or reds[mid]
}

internal fun differsFromFill(argb: Int, fill: Int?): Boolean {
    if ((argb ushr 24) < LINE_ALPHA) return false
    if (fill == null) return true
    val dr = kotlin.math.abs((argb and 0xFF) - (fill and 0xFF))
    val dg = kotlin.math.abs(((argb shr 8) and 0xFF) - ((fill shr 8) and 0xFF))
    val db = kotlin.math.abs(((argb shr 16) and 0xFF) - ((fill shr 16) and 0xFF))
    return max(dr, max(dg, db)) >= LINE_DIFFERENCE
}

internal fun detectTitleLine(width: Int, pixels: IntArray, content: IntRect, fill: Int?): IntRange? {
    val w = content.width
    val h = content.height
    if (w < 8 || h < 8) return null
    val x0 = content.left + w / 4
    val x1 = content.right - w / 4
    val need = ((x1 - x0) * TITLE_COVERAGE).toInt().coerceAtLeast(1)
    val covered = BooleanArray(h)
    for (y in 0 until h) {
        var count = 0
        val base = (content.top + y) * width
        for (x in x0 until x1) if (differsFromFill(pixels[base + x], fill)) count++
        covered[y] = count >= need
    }
    val bands = mutableListOf<IntRange>()
    var start = -1
    var end = -1
    for (y in 0 until h) {
        if (covered[y]) {
            if (start < 0) start = y
            end = y
        } else if (start >= 0 && y - end > 2) {
            bands += start..end
            start = -1
        }
    }
    if (start >= 0) bands += start..end
    val from = (h * TITLE_MIN_FRACTION).toInt()
    val to = (h * TITLE_ZONE).toInt()
    val line = bands.firstOrNull { it.first in from until to } ?: return null
    return (content.top + line.first)..(content.top + line.last)
}

/**
 * 量内开窗四边内缩量（相对内容区左上角，像素）：实底面板找「和底色一致的连续内区」的起始边，
 * 中央透明外框找「连续透明的内区」的起始边。找不到内区就退回内容区 5% 的安全内缩，绝不给出交叉矩形。
 */
internal fun measureInnerInset(width: Int, height: Int, pixels: IntArray, content: IntRect, fill: Int?): IntArray {
    val cw = content.width
    val ch = content.height
    if (cw < 8 || ch < 8) return intArrayOf(0, 0, 0, 0)
    val xMid = content.left + cw / 2
    val yMid = content.top + ch / 2
    fun isInside(p: Int): Boolean =
        if (fill != null) (p ushr 24) >= FILL_ALPHA && !differsFromFill(p, fill) else (p ushr 24) < LINE_ALPHA

    fun inwardRun(coordCount: Int, sampleAt: (Int) -> Int): Int {
        val limit = coordCount / 3
        for (i in 0 until limit) {
            var ok = true
            for (k in 0 until INNER_RUN_PIXELS) {
                if (i + k >= limit || !isInside(sampleAt(i + k))) {
                    ok = false
                    break
                }
            }
            if (ok) return i
        }
        return coordCount * 5 / 100
    }

    val left = inwardRun(cw) { i -> pixels[yMid * width + (content.left + i)] }
    val right = inwardRun(cw) { i -> pixels[yMid * width + (content.right - 1 - i)] }
    val top = inwardRun(ch) { i -> pixels[(content.top + i) * width + xMid] }
    val bottom = inwardRun(ch) { i -> pixels[(content.bottom - 1 - i) * width + xMid] }
    val safeL = min(left, cw / 4)
    val safeR = min(right, cw / 4)
    val safeT = min(top, ch / 4)
    val safeB = min(bottom, ch / 4)
    return intArrayOf(safeL, safeT, safeR, safeB)
}

internal fun analyzeTexture(@DrawableRes id: Int, image: ImageBitmap, width: Int, height: Int, pixels: IntArray): ArtTexture {
    val content = trimTransparent(width, height, pixels)
    val fill = measureFill(width, pixels, content)
    val inset = measureInnerInset(width, height, pixels, content, fill)
    return ArtTexture(id, image, ArtTextureMetrics(content, filled = fill != null, titleLine = detectTitleLine(width, pixels, content, fill), innerInset = inset))
}

/**
 * 通用的「非阻塞读 + 后台去重加载」缓存状态机（纯 Kotlin、泛型，不依赖 Android，JVM 用真实多线程可测）。
 * - [peek] 只查内存表，绝不在调用线程执行 [loader]；
 * - [request] 只向 [executor] 投递任务；同一 id 在已缓存 / 已失败 / 在途时不重复投递；
 * - 加载完成后写入缓存并触发一次 [onChanged]，失败（返回 null 或抛异常）记入失败集，不崩溃也不无限重试。
 */
internal class AsyncTextureCache<T>(
    private val executor: Executor,
    private val loader: (Int) -> T?,
) {
    private val cache = ConcurrentHashMap<Int, T>()
    private val failed = ConcurrentHashMap.newKeySet<Int>()
    private val inFlight = ConcurrentHashMap.newKeySet<Int>()

    @Volatile
    private var onChanged: (() -> Unit)? = null

    fun setOnChanged(listener: (() -> Unit)?) {
        onChanged = listener
    }

    fun peek(id: Int): T? = cache[id]

    fun isFailed(id: Int): Boolean = failed.contains(id)

    /** 清除失败记忆：解码器后装（install）或换源后允许之前失败的项重新解码。 */
    fun clearFailed() {
        failed.clear()
    }

    fun inFlightCount(): Int = inFlight.size

    fun request(id: Int): Boolean {
        if (cache.containsKey(id) || failed.contains(id)) return false
        if (!inFlight.add(id)) return false
        if (cache.containsKey(id) || failed.contains(id)) {
            inFlight.remove(id)
            return false
        }
        executor.execute {
            try {
                val value = runCatching { loader(id) }.getOrNull()
                if (value != null) {
                    cache[id] = value
                    onChanged?.invoke()
                } else {
                    failed.add(id)
                }
            } finally {
                inFlight.remove(id)
            }
        }
        return true
    }

    fun clearForTest() {
        cache.clear()
        failed.clear()
        inFlight.clear()
    }
}

@Immutable
class ArtGrid internal constructor(
    val srcCols: FloatArray,
    val srcRows: FloatArray,
    val dstCols: FloatArray,
    val dstRows: FloatArray,
    private val skipped: LongArray,
) {
    val rows: Int get() = srcRows.size - 1
    val cols: Int get() = srcCols.size - 1

    fun isSkipped(row: Int, col: Int): Boolean = skipped.contains((row.toLong() shl 32) or col.toLong())
}

private fun clampLines(values: FloatArray, max: Float): FloatArray {
    val out = FloatArray(values.size)
    var previous = 0f
    for (i in values.indices) {
        out[i] = if (i == values.lastIndex) max else min(max, max(values[i], previous)).coerceAtLeast(0f)
        previous = out[i]
    }
    return out
}

internal fun artGrid(srcCols: FloatArray, srcRows: FloatArray, dstCols: FloatArray, dstRows: FloatArray, width: Float, height: Float, skipped: Set<Pair<Int, Int>> = emptySet()): ArtGrid {
    require(srcCols.size == dstCols.size && srcRows.size == dstRows.size) { "源图和目标的切线数要对得上" }
    return ArtGrid(srcCols, srcRows, clampLines(dstCols, width), clampLines(dstRows, height), skipped.map { (r, c) -> (r.toLong() shl 32) or c.toLong() }.toLongArray())
}

/** 源图相对内容区的坐标 [srcValue] 经过分段线性网格映射到目标坐标（纯函数，供内容内开窗对齐源图内区用）。 */
internal fun mapGridAxis(srcLines: FloatArray, dstLines: FloatArray, srcValue: Float): Float {
    if (srcLines.size < 2 || dstLines.size != srcLines.size) return 0f
    for (i in 0 until srcLines.size - 1) {
        if (srcValue <= srcLines[i + 1]) {
            val span = srcLines[i + 1] - srcLines[i]
            val t = if (span <= 0f) 0f else ((srcValue - srcLines[i]) / span).coerceIn(0f, 1f)
            return dstLines[i] + (dstLines[i + 1] - dstLines[i]) * t
        }
    }
    return dstLines.last()
}

@Immutable
class ArtTitleBand(val srcStart: Float, val srcEnd: Float, val dstEnd: Float, val scale: Float)

internal fun frameGrid(
    srcW: Float,
    srcH: Float,
    dstW: Float,
    dstH: Float,
    cornerSrc: Float,
    cornerX: Float,
    cornerY: Float,
    title: ArtTitleBand? = null,
    skipCenter: Boolean = true,
): ArtGrid {
    val cx = cornerSrc.coerceIn(0f, srcW / 2f)
    val cy = cornerSrc.coerceIn(0f, srcH / 2f)
    val cols = floatArrayOf(0f, cx, srcW - cx, srcW)
    val dstColLines = floatArrayOf(0f, cornerX, dstW - cornerX, dstW)
    val skipped: Set<Pair<Int, Int>> = if (!skipCenter) {
        emptySet()
    } else if (title == null) {
        setOf(1 to 1)
    } else {
        setOf(1 to 1, 3 to 1)
    }
    if (title == null) {
        return artGrid(cols, floatArrayOf(0f, cy, srcH - cy, srcH), dstColLines, floatArrayOf(0f, cornerY, dstH - cornerY, dstH), dstW, dstH, skipped)
    }
    val lowerLimit = srcH - cy
    val sepStart = title.srcStart.coerceIn(cy, lowerLimit)
    val sepEnd = title.srcEnd.coerceIn(sepStart, lowerLimit)
    val sepHeight = (sepEnd - sepStart) * title.scale
    return artGrid(
        cols,
        floatArrayOf(0f, cy, sepStart, sepEnd, lowerLimit, srcH),
        dstColLines,
        floatArrayOf(0f, cornerY, title.dstEnd - sepHeight, title.dstEnd, dstH - cornerY, dstH),
        dstW, dstH,
        skipped,
    )
}

internal fun bandGrid(srcW: Float, srcH: Float, dstW: Float, dstH: Float, capLeftSrc: Float, capRightSrc: Float, scale: Float): ArtGrid {
    val maxCap = dstW * 0.4f
    val left = min(capLeftSrc * scale, maxCap)
    val right = min(capRightSrc * scale, maxCap)
    return artGrid(
        floatArrayOf(0f, capLeftSrc, srcW - capRightSrc, srcW),
        floatArrayOf(0f, srcH),
        floatArrayOf(0f, left, dstW - right, dstW),
        floatArrayOf(0f, dstH),
        dstW, dstH,
    )
}

internal fun fillGrid(srcW: Float, srcH: Float, dstW: Float, dstH: Float): ArtGrid =
    artGrid(floatArrayOf(0f, srcW), floatArrayOf(0f, srcH), floatArrayOf(0f, dstW), floatArrayOf(0f, dstH), dstW, dstH)

/** 按网格画一张贴图。复用调用方给的 [paint] 与贴图自带缓存的 [ArtTexture.shader]，函数内不 new 任何对象。 */
internal fun DrawScope.drawArtGrid(texture: ArtTexture, grid: ArtGrid, paint: Paint, originX: Float = 0f, originY: Float = 0f, alpha: Float = 1f) {
    val content = texture.content
    paint.alpha = alpha
    paint.shader = texture.shader
    for (row in 0 until grid.rows) {
        for (col in 0 until grid.cols) {
            if (grid.isSkipped(row, col)) continue
            val srcLeft = (content.left + grid.srcCols[col]).coerceAtLeast(0f)
            val srcTop = (content.top + grid.srcRows[row]).coerceAtLeast(0f)
            val srcW = grid.srcCols[col + 1] - grid.srcCols[col]
            val srcH = grid.srcRows[row + 1] - grid.srcRows[row]
            val left = originX + grid.dstCols[col]
            val top = originY + grid.dstRows[row]
            val w = grid.dstCols[col + 1] - grid.dstCols[col]
            val h = grid.dstRows[row + 1] - grid.dstRows[row]
            if (srcW <= 0f || srcH <= 0f || w <= 0f || h <= 0f) continue
            drawIntoCanvas { canvas ->
                canvas.save()
                canvas.translate(left, top)
                canvas.scale(w / srcW, h / srcH)
                canvas.translate(-srcLeft, -srcTop)
                canvas.drawRect(srcLeft, srcTop, srcLeft + srcW, srcTop + srcH, paint)
                canvas.restore()
            }
        }
    }
}

/** 整张内容区铺满指定目标矩形：不构造网格 / FloatArray，适合逐帧呼吸缩放的 loading 环等场景。 */
internal fun DrawScope.drawArtStretch(texture: ArtTexture, dstLeft: Float, dstTop: Float, dstW: Float, dstH: Float, paint: Paint, alpha: Float = 1f) {
    if (dstW <= 0f || dstH <= 0f) return
    val content = texture.content
    val srcW = content.width.toFloat()
    val srcH = content.height.toFloat()
    if (srcW <= 0f || srcH <= 0f) return
    paint.alpha = alpha
    paint.shader = texture.shader
    drawIntoCanvas { canvas ->
        canvas.save()
        canvas.translate(dstLeft, dstTop)
        canvas.scale(dstW / srcW, dstH / srcH)
        canvas.translate(-content.left.toFloat(), -content.top.toFloat())
        canvas.drawRect(content.left.toFloat(), content.top.toFloat(), content.right.toFloat(), content.bottom.toFloat(), paint)
        canvas.restore()
    }
}

internal fun artTexturePaint(): Paint = Paint().apply {
    isAntiAlias = false
    filterQuality = FilterQuality.Medium
}

/**
 * 进程级贴图缓存：解码全部后台执行（单线程守护执行器），组合期只 `install` + `preload`，绘制期只 `get`（非阻塞查表）。
 * [revision] 是 Compose 快照状态：每次后台解码入库自增 1；`drawWithCache` 的缓存块里读它，就能在新贴图就绪后
 * 自动重建网格与裁剪路径并重绘，不需要组合期订阅或每帧扫描。
 */
object ArtTextureStore {
    /** 解码器函数（install 后非空）；读它的工作线程任务在执行时读最新值。 */
    @Volatile
    private var loader: ((Int) -> ArtTexture?)? = null

    private val cache = AsyncTextureCache<ArtTexture>(
        executor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "art-texture-decode").apply { isDaemon = true }
        },
        loader = { id -> loader?.invoke(id) },
    )

    /** 调用方表达过兴趣的全部资源 id（包含 install 前就 get/preload 的 id）；install 后据此自动补投。 */
    private val interestedIds = java.util.concurrent.ConcurrentHashMap.newKeySet<Int>()

    val revision = mutableIntStateOf(0)

    init {
        cache.setOnChanged { revision.intValue = revision.intValue + 1 }
    }

    fun install(resources: Resources) {
        installLoader { id -> decodeOnWorker(resources, id) }
    }

    /**
     * 登记 / 替换解码器（组合期 install 与单测注入共用）：
     * 清除旧的失败记忆，并把此前表达过兴趣、但还没进缓存的全部 id 自动重新排队到后台解码。
     */
    internal fun installLoader(newLoader: ((Int) -> ArtTexture?)?) {
        loader = newLoader
        cache.clearFailed()
        if (newLoader != null) {
            interestedIds.forEach { id -> cache.request(id) }
        }
    }

    /** 后台预解码整组资源：立即返回；未 install 时只记兴趣，不投递失败任务。 */
    fun preload(ids: Collection<Int>) {
        val distinct = ids.distinct()
        interestedIds.addAll(distinct)
        if (loader != null) distinct.forEach { id -> cache.request(id) }
    }

    /**
     * 非阻塞取贴图：只查内存缓存；未命中时登记兴趣并在解码器已安装时才排队后台任务。
     * **未 install 前调用绝不把 id 推进失败集**，install 后由 [installLoader] 自动补投恢复。
     */
    operator fun get(@DrawableRes id: Int): ArtTexture? {
        cache.peek(id)?.let { return it }
        interestedIds.add(id)
        if (loader != null) cache.request(id)
        return null
    }

    internal fun peekForTest(id: Int): ArtTexture? = cache.peek(id)
    internal fun isFailedForTest(id: Int): Boolean = cache.isFailed(id)
    internal fun inFlightCountForTest(): Int = cache.inFlightCount()
    internal fun pendingInterestCountForTest(): Int = interestedIds.size

    internal fun resetForTest() {
        loader = null
        interestedIds.clear()
        cache.clearForTest()
    }

    private fun decodeOnWorker(resources: Resources, @DrawableRes id: Int): ArtTexture? {
        return runCatching {
            val bitmap = decodeSampled(resources, id) ?: return null
            val width = bitmap.width
            val height = bitmap.height
            if (width <= 0 || height <= 0) return null
            val pixels = IntArray(width * height)
            bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
            analyzeTexture(id, bitmap.asImageBitmap(), width, height, pixels)
        }.getOrNull()
    }

    private fun decodeSampled(resources: Resources, id: Int): Bitmap? {
        val bounds = BitmapFactory.Options().apply {
            inJustDecodeBounds = true
            inScaled = false
        }
        BitmapFactory.decodeResource(resources, id, bounds)
        var sample = 1
        while (min(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MIN_DECODED_SHORT_SIDE) sample *= 2
        val options = BitmapFactory.Options().apply {
            inSampleSize = sample
            inScaled = false
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        return BitmapFactory.decodeResource(resources, id, options)
    }
}
