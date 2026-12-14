package com.tangzhuo.zcode.ui.panel

/**
 * 内置浏览器的截图、录屏、转 PDF 里不碰安卓类的那些计算。可以在开发机上测
 * （`android/app/src/test/.../BrowserCapturePlanTest.kt`）。
 *
 * 截图和录屏是给用户用的（浏览器面板工具条上的两个按钮，实现在 [BrowserCapture]），转 PDF 是给模型用的工具。
 */
internal object BrowserCapturePlan {
    /** 整页画面（转 PDF 用）最多拼多少屏，以及拼出来的长图最多多少像素高。再长的页面只取前面这一段，结果里标 truncated。 */
    const val FULL_PAGE_MAX_TILES = 30
    const val FULL_PAGE_MAX_HEIGHT = 8192

    /**
     * 用户按「录屏」：每秒拍几帧，一次最长录多久（到了自动结束并保存）。
     * 8 帧看得出滚动和点击的过程，对手机也不吃力；3 分钟够录一段完整的操作。
     */
    const val RECORD_FPS = 8
    const val RECORD_MAX_DURATION_MS = 180_000
    /** 视频的最长边。录屏看的是过程，不用全分辨率。 */
    const val VIDEO_MAX_EDGE = 720

    const val PDF_MIN_SCALE = 0.5
    const val PDF_MAX_SCALE = 2.0
    val PDF_FORMATS = listOf("a4", "a5", "a3", "letter", "legal")

    /** 把 (width, height) 等比缩到最长边不超过 [maxEdge]（本来就不超的不放大）。 */
    fun fitWithin(width: Int, height: Int, maxEdge: Int): Pair<Int, Int> {
        require(width > 0 && height > 0) { "size must be positive: ${width}x$height" }
        val longest = maxOf(width, height)
        if (longest <= maxEdge) return width to height
        val ratio = maxEdge.toDouble() / longest
        return maxOf(1, (width * ratio).toInt()) to maxOf(1, (height * ratio).toInt())
    }

    /** 视频尺寸：最长边不超过 [maxEdge]，并且宽高都是 16 的倍数（编码器要求对齐）。 */
    fun videoSize(width: Int, height: Int, maxEdge: Int = VIDEO_MAX_EDGE): Pair<Int, Int> {
        val (w, h) = fitWithin(width, height, maxEdge)
        return align16(w) to align16(h)
    }

    fun align16(value: Int): Int = maxOf(16, value / 16 * 16)

    /** H.264 的码率：按「每个像素每帧 0.12 位」估，下限 800 kbps（文字画面低了会糊），上限 6 Mbps。 */
    fun videoBitrate(width: Int, height: Int, fps: Int): Int = (width.toLong() * height * fps * 0.12).toInt().coerceIn(800_000, 6_000_000)

    /** PDF 的缩放（和 Chrome 打印框里的「缩放」是一个意思）。NaN、无穷大、不是数的都当 1。 */
    fun pdfScale(scale: Double?): Double = scale?.takeIf { it.isFinite() }?.coerceIn(PDF_MIN_SCALE, PDF_MAX_SCALE) ?: 1.0

    /** PDF 的纸张名：不认识的一律当 a4。 */
    fun pdfFormat(format: String?): String = PDF_FORMATS.firstOrNull { it == format?.trim()?.lowercase() } ?: "a4"

    /** 纸张竖着的时候有多大（单位是磅，1/72 英寸）。 */
    fun paperPoints(format: String): Pair<Int, Int> = when (pdfFormat(format)) {
        "a3" -> 842 to 1191
        "a5" -> 420 to 595
        "letter" -> 612 to 792
        "legal" -> 612 to 1008
        else -> 595 to 842
    }

    /** Chrome 打印框里的「默认」页边距是 0.4 英寸。 */
    const val PDF_DEFAULT_MARGIN_PT = 29

    /** PDF 的一页：从整页画面上裁哪一块（[x]、[y]、[width]、[height]，像素），画在纸上的哪里（[left]、[top]、[drawWidth]、[drawHeight]，磅）。 */
    data class PdfSlice(val x: Int, val y: Int, val width: Int, val height: Int, val left: Float, val top: Float, val drawWidth: Float, val drawHeight: Float)

    data class PdfLayout(val pageWidthPt: Int, val pageHeightPt: Int, val slices: List<PdfSlice>)

    /**
     * 把一张整页画面分到 PDF 的各页上，规则照 Chrome 的打印：
     *  - 缩放是 1 时，画面宽度正好铺满一页的宽度，往下每页装一页高，装不完就再来一页；
     *  - 缩放小于 1（缩小）：一页能装更多内容，页数变少，画面在纸上只占缩放比例那么宽；
     *  - 缩放大于 1（放大）：画面比一页宽，先往右分栏、再往下分页（和打印「先横后纵」的顺序一样），页数变多。
     * 返回的每一块按页码排好。
     */
    fun pdfLayout(imageWidth: Int, imageHeight: Int, format: String, landscape: Boolean, scale: Double, margins: Boolean): PdfLayout {
        val (portraitWidth, portraitHeight) = paperPoints(format)
        val pageWidth = if (landscape) portraitHeight else portraitWidth
        val pageHeight = if (landscape) portraitWidth else portraitHeight
        val margin = if (margins) PDF_DEFAULT_MARGIN_PT else 0
        val contentWidth = pageWidth - 2 * margin
        val contentHeight = pageHeight - 2 * margin
        val zoom = pdfScale(scale)
        // 一页能装下的画面范围（像素）：宽是「画面宽度 ÷ 缩放」，高按内容区的长宽比。
        val windowWidth = imageWidth / zoom
        val windowHeight = windowWidth * contentHeight / contentWidth
        val columns = Math.ceil(imageWidth / windowWidth).toInt().coerceAtLeast(1)
        val rows = Math.ceil(imageHeight / windowHeight).toInt().coerceAtLeast(1)
        val pointsPerPixel = (contentWidth / windowWidth).toFloat()
        val slices = ArrayList<PdfSlice>()
        for (row in 0 until rows) {
            for (column in 0 until columns) {
                val x = (column * windowWidth).toInt().coerceAtMost(imageWidth)
                val y = (row * windowHeight).toInt().coerceAtMost(imageHeight)
                val width = minOf(imageWidth - x, Math.ceil(windowWidth).toInt())
                val height = minOf(imageHeight - y, Math.ceil(windowHeight).toInt())
                if (width <= 0 || height <= 0) continue
                slices += PdfSlice(
                    x, y, width, height,
                    left = margin.toFloat(),
                    top = margin.toFloat(),
                    drawWidth = width * pointsPerPixel,
                    drawHeight = height * pointsPerPixel,
                )
            }
        }
        return PdfLayout(pageWidth, pageHeight, slices)
    }

    /**
     * PDF 的页码范围，写法和 Chrome / Playwright 一样：`"1-3"`、`"2"`、`"1,3,5-7"`。
     * - 没给（null、空白）：返回 null，当全部。
     * - 写得不对（`"abc"`、`"3-1"`）：返回 null，调用方报「读不懂」。
     * - 写得对但没有一页落在 1..[totalPages] 里（`"99"`、`"0"`）：返回空表，调用方报「超出页数」。
     * 「1-99999」这种一端超过总页数的：照 Chrome 的办法夹到最后一页，不算错。返回升序、去重的页码。
     */
    fun pdfPages(spec: String?, totalPages: Int): List<Int>? {
        val text = spec?.trim().orEmpty()
        if (text.isEmpty()) return null
        val pages = sortedSetOf<Int>()
        for (part in text.split(',')) {
            val piece = part.trim()
            if (piece.isEmpty()) continue
            val match = Regex("^(\\d+)(?:\\s*-\\s*(\\d+))?$").find(piece) ?: return null
            val from = match.groupValues[1].toInt()
            val to = match.groupValues[2].takeIf { it.isNotEmpty() }?.toInt() ?: from
            if (to < from) return null
            for (page in from..minOf(to, totalPages)) if (page >= 1) pages += page
        }
        return pages.toList()
    }

    /** 文件名里能用的标题：只留字母数字（中文也算）、空格和少数符号，限制长度；清完是空的就用「页面」。 */
    fun safeName(title: String?): String {
        val cleaned = title.orEmpty()
            .map { ch -> if (ch.isLetterOrDigit() || ch == ' ' || ch == '-' || ch == '_' || ch == '.') ch else '_' }
            .joinToString("")
            .trim('_', ' ', '.')
            .take(40)
            .trim('_', ' ', '.')
        return cleaned.ifEmpty { "页面" }
    }

    /** 给文件名用的时间戳：20261206-101500。 */
    fun timeStamp(nowMillis: Long = System.currentTimeMillis()): String {
        val calendar = java.util.Calendar.getInstance().apply { timeInMillis = nowMillis }
        return String.format(
            java.util.Locale.ROOT,
            "%04d%02d%02d-%02d%02d%02d",
            calendar.get(java.util.Calendar.YEAR),
            calendar.get(java.util.Calendar.MONTH) + 1,
            calendar.get(java.util.Calendar.DAY_OF_MONTH),
            calendar.get(java.util.Calendar.HOUR_OF_DAY),
            calendar.get(java.util.Calendar.MINUTE),
            calendar.get(java.util.Calendar.SECOND),
        )
    }

    /** 给人看的路径：公共存储里的文件写成 Download/…，别照搬一长串 /storage/emulated/0；会话产物在 App 私有目录里，原样显示。 */
    fun displayPath(path: String): String = path.removePrefix("/storage/emulated/0/")

    // ── 给模型的截图（browser_screenshot，竖屏版加的）─────────────────────────

    /**
     * 离屏渲染的视口：一个 CSS 像素画成 [OFFSCREEN_DPR] 个图像像素（和好一点的手机屏一样清楚，图又不会太大）；
     * 高按常见竖屏手机的长宽比 [OFFSCREEN_ASPECT]。
     */
    const val OFFSCREEN_DPR = 2
    const val OFFSCREEN_ASPECT = 2.1
    const val OFFSCREEN_MIN_CSS_WIDTH = 320
    /**
     * 离屏渲染最宽多少（CSS 像素）。不是想多宽就多宽：像素宽是它的 [OFFSCREEN_DPR] 倍，高又是宽的 [OFFSCREEN_ASPECT] 倍，
     * 总有一头要落在网页控件能画的范围里。以前写的是 1280（高会到 5376 像素），在贴图上限 4096 的机器上会超；
     * 960 时最高 4032，哪台机器都不会超（2026-12-08 改）。这个数只是保守值，不对应某一台手机。
     */
    const val OFFSCREEN_MAX_CSS_WIDTH = 960
    const val OFFSCREEN_DEFAULT_CSS_WIDTH = 393

    /** 离屏渲染多宽（CSS 像素）：不给是常见手机的 393，太窄太宽的夹到两边。不是数、不是有限数的也用默认值。 */
    fun offscreenCssWidth(width: Double?): Int =
        width?.takeIf { it.isFinite() }?.toInt()?.takeIf { it > 0 }?.coerceIn(OFFSCREEN_MIN_CSS_WIDTH, OFFSCREEN_MAX_CSS_WIDTH) ?: OFFSCREEN_DEFAULT_CSS_WIDTH

    /** 离屏渲染的显示要多大（像素）：宽 × [OFFSCREEN_DPR]，高是宽的 [OFFSCREEN_ASPECT] 倍。 */
    fun offscreenPixelSize(cssWidth: Int): Pair<Int, Int> {
        val width = cssWidth * OFFSCREEN_DPR
        return width to (width * OFFSCREEN_ASPECT).toInt()
    }

    /** 离屏显示的密度（dpi）：这样 WebView 看到 1 个 CSS 像素 = [OFFSCREEN_DPR] 个图像像素。 */
    fun offscreenDensityDpi(): Int = OFFSCREEN_DPR * 160

    /**
     * 随工具结果直接发给模型看的图有多大：上游只肯把 200KB（base64）以内的图直接给模型，折成文件数据是 [INLINE_MAX_BYTES]；
     * 最长边不超过 [INLINE_MAX_EDGE]（再大模型那头也会缩）。
     */
    const val INLINE_MAX_BYTES = 150_000
    const val INLINE_MAX_EDGE = 1568

    /**
     * 长图切成片再发：一片最高是宽的 [INLINE_SLICE_ASPECT] 倍（2.25 刚好装下一屏竖屏截图，太长的图整张缩下来字就看不清了）；
     * 最多发前 [INLINE_MAX_SLICES] 片，整张在文件里。
     */
    const val INLINE_SLICE_ASPECT = 2.25
    const val INLINE_MAX_SLICES = 3

    /** 一张图切成几片：按一片的高度算出片数，再均分（免得末尾剩一条小边）。一屏以内是一片。 */
    fun inlineSliceCount(width: Int, height: Int): Int {
        require(width > 0 && height > 0) { "size must be positive: ${width}x${height}" }
        val slice = maxOf(1, (width * INLINE_SLICE_ASPECT).toInt())
        return (height + slice - 1) / slice
    }

    /**
     * 一张图按高度切成哪几片（每片的顶和底，像素）：均分，只给要发的前几片（[inlineSliceCount] 是总片数）。
     */
    fun inlineSlices(width: Int, height: Int): List<Pair<Int, Int>> {
        val count = inlineSliceCount(width, height)
        val each = (height + count - 1) / count
        return (0 until minOf(count, INLINE_MAX_SLICES)).map { index -> index * each to minOf(height, (index + 1) * each) }
    }

    /** 压 JPEG 时依次试的（宽、高、质量）：先按原大小从清楚往糊了降质量，都超就缩小一档再降。 */
    fun inlineAttempts(width: Int, height: Int): List<Triple<Int, Int, Int>> {
        val ladder = buildList {
            var size = fitWithin(width, height, INLINE_MAX_EDGE)
            repeat(INLINE_SCALE_ROUNDS) {
                for (quality in INLINE_QUALITIES) add(Triple(size.first, size.second, quality))
                size = fitWithin(maxOf(1, (size.first * INLINE_SHRINK).toInt()), maxOf(1, (size.second * INLINE_SHRINK).toInt()), INLINE_MAX_EDGE)
            }
        }
        return ladder
    }

    /** 一轮试的质量，从高到低；再低字就糊得看不清了，不如缩小一点保质量。 */
    private val INLINE_QUALITIES = listOf(85, 75, 65, 55, 45)
    private const val INLINE_SCALE_ROUNDS = 3
    private const val INLINE_SHRINK = 0.7

    // ── 这张图是怎么抓到的（captureMethod，1.6.8 加的）──────────────────────

    /**
     * 给模型的截图结果里的 `captureMethod`：图是用什么办法取到像素的。`mode` 说的是截的哪一个页面（面板里的、还是后台重新加载的），
     * 这个说的是取像素的办法——办法不同，图里能有什么不一样：
     *  - [CAPTURE_PIXEL_COPY]：面板显示着，从 App 窗口里把浏览器那一块拷出来（系统的 PixelCopy）。页面上有的都有，WebGL、视频也在。
     *  - [CAPTURE_PICTURE]：面板显示着，但窗口里那块拷不出来（WebView 不在窗口里、窗口没在画），退到 WebView 自己按需出的一张画面
     *    （已废弃的 capturePicture，软件绘制）。文字、图片正常，WebGL 和视频的区域是空白的。
     *  - [CAPTURE_OFFSCREEN]：面板没显示，在后台把地址重新加载画出来的。页面里操作过的状态不在。
     *
     * 这几个值原样进了模型看到的结果，和 engine/browser-mcp.mjs 里 browser_screenshot 的说明对得上
     * （tools/test-browser-bridge.mjs 核对）。改名要两边一起。
     */
    const val CAPTURE_PIXEL_COPY = "pixelCopy"
    const val CAPTURE_PICTURE = "capturePicture"
    const val CAPTURE_OFFSCREEN = "offscreen"

    /**
     * 整页是分几屏抓的，各屏的办法可能不一样（截到一半面板被收起了，后面几屏拷不到窗口，只能退到 capturePicture）。
     * 结果里只报一个：报差的那种。有一屏是软件绘制出来的，图里就有一块可能是空白，得让模型知道，不能按好的那种报。
     * null 是「这一屏还没抓到」，不参与比；两边都是 null 才是 null。
     */
    fun weakerCaptureMethod(first: String?, second: String?): String? = when {
        first == null -> second
        second == null -> first
        first == CAPTURE_PICTURE || second == CAPTURE_PICTURE -> CAPTURE_PICTURE
        else -> first
    }
}
