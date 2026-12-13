package com.tangzhuo.zcode.engine

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * 图片的纯计算（不碰安卓框架，JVM 单测直接测）：解码前算采样倍数、调色和滤镜的矩阵、锐化的卷积、拼接的排版。
 *
 * 内存是这些计算的出发点（docs/1.6.6 第二节）：一张位图占「宽 × 高 × 4」字节，媒体进程的堆上限是 256MB。
 */
internal object ImageSampling {
    /**
     * 一张位图最多按多少像素解。1200 万像素 = 48MB，再留出「手里同时有新旧两张」的余量。
     * 「2400 万像素以内按原尺寸处理、超过的先缩到 1200 万以内」是给模型的那段像素上限说明里定下的。
     */
    const val SAFE_PIXELS: Long = 12_000_000L

    /**
     * 解码时该缩小几倍（BitmapFactory 的 inSampleSize，只认 2 的幂）：让像素数不超过 [maxPixels]、最长边不超过 [maxEdge]，
     * 两个上限取更严的那个。不缩也满足就返回 1。
     *
     * 这里以前把「缩小几倍」当成了「最长边」：超过 2400 万像素的图算出来是缩 2 倍，再拿 2 当最长边去比，
     * 一路翻倍缩到只剩一两个像素。所以倍数和最长边现在分开算，并且单独有测试盯着。
     */
    fun sampleSizeFor(width: Int, height: Int, maxEdge: Int = 0, maxPixels: Long = SAFE_PIXELS): Int {
        if (width <= 0 || height <= 0) return 1
        var sample = 1
        // 一路翻倍，直到两个上限都满足。图再大也只要翻二十来次。
        while (!fits(width, height, sample, maxEdge, maxPixels) && sample < (1 shl 30)) sample = sample shl 1
        return sample
    }

    private fun fits(width: Int, height: Int, sample: Int, maxEdge: Int, maxPixels: Long): Boolean {
        // 解码器交出来的宽高是向上取整的（2001 缩 2 倍是 1001），这里也向上取整，别少算。
        val scaledWidth = (width.toLong() + sample - 1) / sample
        val scaledHeight = (height.toLong() + sample - 1) / sample
        if (maxPixels > 0 && scaledWidth * scaledHeight > maxPixels) return false
        if (maxEdge > 0 && (scaledWidth > maxEdge || scaledHeight > maxEdge)) return false
        return true
    }

    /**
     * 按 [sampleSizeFor] 的采样（给了最长边上限的，采样完再精确缩一次）之后图是多大。
     * ImageDecoder 那条兜底路按它设目标尺寸；给模型的「按多少万像素处理」也按它算。
     */
    fun targetSize(width: Int, height: Int, maxEdge: Int = 0, maxPixels: Long = SAFE_PIXELS): Pair<Int, Int> {
        if (width <= 0 || height <= 0) return width to height
        val sample = sampleSizeFor(width, height, maxEdge, maxPixels)
        val sampledWidth = ((width.toLong() + sample - 1) / sample).toInt()
        val sampledHeight = ((height.toLong() + sample - 1) / sample).toInt()
        return fitInside(sampledWidth, sampledHeight, maxEdge)
    }

    /** 等比缩到最长边不超过 [maxEdge]；不放大，没给上限就不动。 */
    fun fitInside(width: Int, height: Int, maxEdge: Int): Pair<Int, Int> {
        if (maxEdge <= 0 || maxOf(width, height) <= maxEdge) return width to height
        val scale = maxEdge.toDouble() / maxOf(width, height)
        return (width * scale).roundToInt().coerceAtLeast(1) to (height * scale).roundToInt().coerceAtLeast(1)
    }
}

/**
 * 调色和滤镜的颜色矩阵（4 × 5，行优先，交给 android.graphics.ColorMatrix）。
 * 一张图调亮度、对比度、饱和度、灰度、棕色，合成一个矩阵、画一遍就够——比逐个像素算快几个数量级。
 */
internal object ImageColor {
    /** 「亮」的权重：灰度、饱和度、棕色都按它算。 */
    private val LUMA = doubleArrayOf(0.299, 0.587, 0.114)

    private val GRAY = FloatArray(9) { LUMA[it % 3].toFloat() }
    private val SEPIA = floatArrayOf(
        0.393f, 0.769f, 0.189f,
        0.349f, 0.686f, 0.168f,
        0.272f, 0.534f, 0.131f,
    )

    /**
     * 三样调色都是 -100…100（和常见修图软件一致）：
     *  - 亮度：每个通道加（减）这么多比例的 255；
     *  - 对比度：以中灰 128 为中心拉伸，+100 拉到 2 倍，−100 压成一片灰；
     *  - 饱和度：每个通道 = 灰度 + 饱和度 ×（原值 − 灰度），−100 就是灰度图。
     * 顺序：先换成灰度 / 棕色，再调饱和度，最后对比度、亮度（后面的不改变颜色之间的比例，前面的改变）。
     */
    fun matrix(brightness: Int = 0, contrast: Int = 0, saturation: Int = 0, gray: Boolean = false, sepia: Boolean = false): FloatArray {
        val base = when {
            gray -> GRAY
            sepia -> SEPIA
            else -> FloatArray(9) { if (it % 4 == 0) 1f else 0f }
        }
        val amount = (1 + saturation.coerceIn(-100, 100) / 100.0).coerceAtLeast(0.0)
        val saturated = FloatArray(9) { index -> (amount * (if (index % 4 == 0) 1.0 else 0.0) + (1 - amount) * LUMA[index % 3]).toFloat() }
        val combined = FloatArray(9) { index ->
            val row = index / 3
            val column = index % 3
            saturated[row * 3] * base[column] + saturated[row * 3 + 1] * base[3 + column] + saturated[row * 3 + 2] * base[6 + column]
        }
        val stretch = (1 + contrast.coerceIn(-100, 100) / 100.0).coerceAtLeast(0.0)
        val offset = (128 * (1 - stretch) + 255.0 * brightness.coerceIn(-100, 100) / 100).toFloat()
        val result = FloatArray(20)
        for (row in 0 until 3) {
            for (column in 0 until 3) result[row * 5 + column] = (combined[row * 3 + column] * stretch).toFloat()
            result[row * 5 + 4] = offset
        }
        result[18] = 1f  // 透明度不动
        return result
    }

    /** 矩阵是不是等于「什么都不做」：是的话调用方就少画一遍。 */
    fun isIdentity(matrix: FloatArray): Boolean {
        val identity = FloatArray(20) { if (it % 6 == 0) 1f else 0f }
        for (index in matrix.indices) if (Math.abs(matrix[index] - identity[index]) > 1e-4f) return false
        return true
    }

    /** 钳到 0–255。 */
    private fun clamp(value: Int): Int = if (value < 0) 0 else if (value > 255) 255 else value

    /**
     * 3×3 锐化：中间那个乘 5，上下左右各减 1（等于把和周围的差再叠回去，边缘就清楚了）。贴边的那一圈按「外面重复最边上一格」算。
     *
     * 一次只算一条横带：[strip] 是「上一行 + 这一带 + 下一行」共 [rows] 行，结果写进 [out] 的 [rows] − 2 行。
     * 调用方用 getPixels 一次取一条带、setPixels 一次写回去（不是逐个像素调 getPixel / setPixel：1200 万像素那样要调两千多万次）。
     * 行和行的间隔按 [width] 算；不满 2 行的带不做。
     */
    fun sharpenStrip(strip: IntArray, out: IntArray, width: Int, rows: Int) {
        if (width <= 0 || rows < 3) return
        for (y in 1 until rows - 1) {
            val here = y * width
            val above = here - width
            val below = here + width
            for (x in 0 until width) {
                val left = if (x > 0) x - 1 else 0
                val right = if (x < width - 1) x + 1 else width - 1
                val center = strip[here + x]
                // 四个邻居一个个减（不建临时数组：这条循环一步就是一个像素）
                var red = 5 * ((center shr 16) and 255)
                var green = 5 * ((center shr 8) and 255)
                var blue = 5 * (center and 255)
                var neighbour = strip[above + x]
                red -= (neighbour shr 16) and 255; green -= (neighbour shr 8) and 255; blue -= neighbour and 255
                neighbour = strip[below + x]
                red -= (neighbour shr 16) and 255; green -= (neighbour shr 8) and 255; blue -= neighbour and 255
                neighbour = strip[here + left]
                red -= (neighbour shr 16) and 255; green -= (neighbour shr 8) and 255; blue -= neighbour and 255
                neighbour = strip[here + right]
                red -= (neighbour shr 16) and 255; green -= (neighbour shr 8) and 255; blue -= neighbour and 255
                out[(y - 1) * width + x] = (center and 0xFF000000.toInt()) or (clamp(red) shl 16) or (clamp(green) shl 8) or clamp(blue)
            }
        }
    }
}

/** 拼接的排版（长图 / 横排 / 九宫格）：只算尺寸，不解码。一张一张解码、画上去、回收是 MediaTools 的事。 */
internal object StitchPlan {
    enum class Layout { VERTICAL, HORIZONTAL, GRID }

    class Plan(val canvasWidth: Int, val canvasHeight: Int, val cellWidth: Int, val cellHeight: Int, val targets: List<Pair<Int, Int>>)

    fun layoutOf(name: String, columns: Int?): Pair<Layout, Int>? = when (name.trim().lowercase()) {
        "vertical", "长图" -> Layout.VERTICAL to 1
        "horizontal" -> Layout.HORIZONTAL to 1
        "grid" -> Layout.GRID to (columns ?: 3).coerceIn(1, 12)
        else -> null
    }

    /**
     * [sizes] 是每张图原来的宽高（按顺序）。
     *  - 长图：统一宽度 = 第一张的宽度（最多 [maxUnit]），比它宽的缩下来，窄的不放大；
     *  - 横排：同理，统一的是高度；
     *  - 九宫格：格子按第一张的宽高比定，每张等比缩到格子以内。
     * 画布的像素总数不超过 [maxPixels]（2400 万 = 96MB）：超了就把统一宽度再往小调，重排。
     */
    fun compute(
        sizes: List<Pair<Int, Int>>,
        layout: Layout,
        columns: Int = 3,
        maxUnit: Int = 1080,
        maxPixels: Long = 24_000_000L,
    ): Plan {
        val usable = sizes.filter { it.first > 0 && it.second > 0 }
        if (usable.isEmpty()) throw IllegalArgumentException("拼接要至少一张能读出尺寸的图")
        val unitWidth = if (layout == Layout.HORIZONTAL) usable.first().second else usable.first().first
        var unit = min(unitWidth, maxUnit).coerceAtLeast(2)
        var plan = arrange(usable, layout, columns, unit)
        var rounds = 0
        while (plan.canvasWidth.toLong() * plan.canvasHeight > maxPixels && unit > 2 && rounds++ < 60) {
            val area = plan.canvasWidth.toLong() * plan.canvasHeight
            unit = max(2, (unit * sqrt(maxPixels.toDouble() / area) * 0.98).toInt() / 2 * 2)
            plan = arrange(usable, layout, columns, unit)
        }
        return plan
    }

    private fun even(value: Int): Int = max(2, (value + 1) / 2 * 2)

    private fun arrange(sizes: List<Pair<Int, Int>>, layout: Layout, columns: Int, unit: Int): Plan {
        return when (layout) {
            Layout.VERTICAL -> {
                val targets = sizes.map { (width, height) -> if (width <= unit) width to height else unit to even((height.toDouble() * unit / width).roundToInt()) }
                Plan(targets.maxOf { it.first }, targets.sumOf { it.second }, unit, 0, targets)
            }
            Layout.HORIZONTAL -> {
                val targets = sizes.map { (width, height) -> if (height <= unit) width to height else even((width.toDouble() * unit / height).roundToInt()) to unit }
                Plan(targets.sumOf { it.first }, targets.maxOf { it.second }, 0, unit, targets)
            }
            Layout.GRID -> {
                val (firstWidth, firstHeight) = sizes.first()
                val cellWidth = min(firstWidth, unit)
                val cellHeight = if (firstWidth <= unit) firstHeight else even((firstHeight.toDouble() * unit / firstWidth).roundToInt())
                val targets = sizes.map { (width, height) ->
                    val scale = min(1.0, min(cellWidth.toDouble() / width, cellHeight.toDouble() / height))
                    (width * scale).roundToInt().coerceAtLeast(1) to (height * scale).roundToInt().coerceAtLeast(1)
                }
                val count = max(1, columns)
                Plan(cellWidth * count, cellHeight * ((targets.size + count - 1) / count), cellWidth, cellHeight, targets)
            }
        }
    }
}
