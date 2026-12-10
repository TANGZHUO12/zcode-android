package com.tangzhuo.zcode.ui.panel

import kotlin.math.ceil
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * `document_pdf` 的分页计算：纸张多大、渲染的画面要多少 CSS 像素、一页能放多少、总共几页、页码范围落到哪几页。
 * 全是纯函数，不碰安卓类，可以在开发机上跑单测（`android/app/src/test/.../DocumentPdfPlanTest.kt`）。
 *
 * 单位说明（和打印、Chrome 的「另存为 PDF」一致）：
 *  - 纸的大小用「磅」（1/72 英寸）：A4 595×842，信纸 612×792；
 *  - 网页的画面用 CSS 像素（1/96 英寸）：1 磅 = 96/72 = 4/3 个 CSS 像素；
 *  - 图片实际是 [CSS_PER_POINT] 个 CSS 像素乘上清晰度倍数画出来的。
 *
 * 三种内容的落页方式：
 *  - PDF / Word / PPT：文档自己就有「页」（PDF 的页、Word 的分节、PPT 的幻灯片），一页对一页，
 *    整页等比缩到纸上（contain），再乘缩放。缩放大于 1 时超出纸面的边缘会被裁掉——这是「放大」的必然结果。
 *  - Excel：一张工作表没有「页」，按纸张窗口先往右、再往下切块（和打印表格一样）；缩放小于 1 时窗口更大，
 *    一页能装更多列、更多行，这就是「Excel 列多时调小 scale」的用处。
 *  - 图片：一张图一页，和 PDF 一样等比缩到纸上。
 */
internal object DocumentPdfPlan {
    /** 一次最多写多少页。再多的文档让模型用 pages 分几次转（渲染一页要开一次离屏 WebView，太多会等很久）。 */
    const val MAX_PAGES = 200

    /** 缩放的取值范围（和 browser_pdf 一致）。 */
    const val MIN_SCALE = 0.5
    const val MAX_SCALE = 2.0

    /** 1 个 CSS 像素 = 1/96 英寸；PDF 的 1 磅 = 1/72 英寸。 */
    const val CSS_PER_POINT = 96.0 / 72.0

    /** 支持的纸张（小写）。 */
    val PAPERS = listOf("a4", "letter")

    /**
     * 离屏画面（图像像素）最长边最多这么大。不是某台机器的数字：网页控件的贴图在常见设备上都装得下这个尺寸，
     * 再大就只能少画几个像素（清晰度降一档），不能把内存撑爆。
     */
    const val MAX_RENDER_PIXELS = 4096

    /** 纸张名：不认识的（没给、写错、a3 这类没支持的）一律当 a4。 */
    fun paperName(paper: String?): String = PAPERS.firstOrNull { it == paper?.trim()?.lowercase() } ?: "a4"

    /** 纸有多大（磅），横版时宽高对调。 */
    fun paperPoints(paper: String?, landscape: Boolean): Pair<Int, Int> {
        val (width, height) = when (paperName(paper)) {
            "letter" -> 612 to 792
            else -> 595 to 842
        }
        return if (landscape) height to width else width to height
    }

    /** 缩放：不是数、无穷大、超出范围的都夹到 0.5–2；没给是 1。 */
    fun scale(value: Double?): Double = value?.takeIf { it.isFinite() }?.coerceIn(MIN_SCALE, MAX_SCALE) ?: 1.0

    /**
     * 一页纸在 96dpi 下有多少 CSS 像素，再除以缩放：这是「一页能放多少 CSS 像素」。
     * Excel 的工作表就按这个窗口切块。向上取整，免得差一点点把最后一列/行挤到下一页。
     */
    fun pageCssSize(paper: String?, landscape: Boolean, scale: Double): Pair<Int, Int> {
        val (widthPt, heightPt) = paperPoints(paper, landscape)
        val zoom = scale(scale)
        return ceil(widthPt * CSS_PER_POINT / zoom).toInt().coerceAtLeast(1) to
            ceil(heightPt * CSS_PER_POINT / zoom).toInt().coerceAtLeast(1)
    }

    /**
     * PDF / Word / PPT 一页画面的渲染框（CSS 像素）：取 a4 和信纸里大的那个方向，保证整页都装得下。
     * 不够大的页面会等比放大到框里（最多 1.5 倍，见查看器），再由排版缩到纸上。
     */
    fun renderBoxCss(landscape: Boolean): Pair<Int, Int> {
        val widths = PAPERS.map { paperPoints(it, landscape).first * CSS_PER_POINT }
        val heights = PAPERS.map { paperPoints(it, landscape).second * CSS_PER_POINT }
        return ceil(widths.maxOrNull() ?: 0.0).toInt() to ceil(heights.maxOrNull() ?: 0.0).toInt()
    }

    /**
     * 1 个 CSS 像素用几个图像像素画：清晰度 1–3（默认 2），再把画面限制在 [MAX_RENDER_PIXELS] 以内
     * （大表缩小比例后一页的 CSS 像素会很多，只能用 1 倍画，不然画面缓冲装不下）。
     */
    fun pixelRatio(quality: Double?, cssWidth: Int, cssHeight: Int): Int {
        val wanted = quality?.takeIf { it.isFinite() }?.roundToInt()?.coerceIn(1, 3) ?: 2
        var ratio = wanted
        while (ratio > 1 && (cssWidth.toLong() * ratio > MAX_RENDER_PIXELS || cssHeight.toLong() * ratio > MAX_RENDER_PIXELS)) {
            ratio -= 1
        }
        return ratio
    }

    /** 一页画在纸上的位置（磅）：[left]、[top] 是左上角，[drawWidth]、[drawHeight] 是画出来多大。 */
    data class Placement(
        val pageWidthPt: Int,
        val pageHeightPt: Int,
        val left: Float,
        val top: Float,
        val drawWidth: Float,
        val drawHeight: Float,
    )

    /**
     * 一页画面（PDF 页、Word 分节、PPT 幻灯片、图片）放到纸上的位置：先等比缩到整页都放得下（contain），
     * 再乘缩放；放大到超过纸面的部分会被裁掉（left/top 可能是负数）。
     */
    fun placement(contentWidth: Int, contentHeight: Int, paper: String?, landscape: Boolean, scale: Double): Placement {
        val (pageWidth, pageHeight) = paperPoints(paper, landscape)
        if (contentWidth <= 0 || contentHeight <= 0) {
            return Placement(pageWidth, pageHeight, 0f, 0f, 0f, 0f)
        }
        val fit = min(pageWidth.toDouble() / contentWidth, pageHeight.toDouble() / contentHeight) * scale(scale)
        val drawWidth = (contentWidth * fit).toFloat()
        val drawHeight = (contentHeight * fit).toFloat()
        return Placement(
            pageWidth, pageHeight,
            left = (pageWidth - drawWidth) / 2f,
            top = (pageHeight - drawHeight) / 2f,
            drawWidth = drawWidth,
            drawHeight = drawHeight,
        )
    }

    /**
     * Excel 切出来的一页：从工作表里取哪一块（[x]、[y]、[width]、[height]，CSS 像素），画在纸上的哪里
     * （[left]、[top]、[drawWidth]、[drawHeight]，磅）。
     */
    data class Slice(
        val column: Int,
        val row: Int,
        val x: Int,
        val y: Int,
        val width: Int,
        val height: Int,
        val left: Float,
        val top: Float,
        val drawWidth: Float,
        val drawHeight: Float,
    )

    /** 一张工作表切出来多少页：几列、几行，按「先往右、再往下」的顺序排好的每一块。 */
    data class SheetLayout(val pageWidthPt: Int, val pageHeightPt: Int, val columns: Int, val rows: Int, val slices: List<Slice>)

    /**
     * 把一张工作表按纸张窗口切页。窗口就是 [pageCssSize]：缩放小于 1 时窗口更大（一页装更多列/行），
     * 大于 1 时窗口更小、页数变多。切出来的顺序和打印一样：同一行从左往右，再换下一行。
     */
    fun sheetLayout(contentWidth: Int, contentHeight: Int, paper: String?, landscape: Boolean, scale: Double): SheetLayout {
        val (pageWidth, pageHeight) = paperPoints(paper, landscape)
        val (windowWidth, windowHeight) = pageCssSize(paper, landscape, scale)
        if (contentWidth <= 0 || contentHeight <= 0) {
            return SheetLayout(pageWidth, pageHeight, 0, 0, emptyList())
        }
        val columns = ceilDiv(contentWidth, windowWidth)
        val rows = ceilDiv(contentHeight, windowHeight)
        // 1 个 CSS 像素画成多少磅：窗口宽度正好铺满纸的宽度。
        val pointsPerCss = pageWidth.toDouble() / windowWidth
        val slices = ArrayList<Slice>(columns * rows)
        for (row in 0 until rows) {
            for (column in 0 until columns) {
                val x = column * windowWidth
                val y = row * windowHeight
                val width = min(windowWidth, contentWidth - x)
                val height = min(windowHeight, contentHeight - y)
                if (width <= 0 || height <= 0) continue
                slices += Slice(
                    column = column,
                    row = row,
                    x = x,
                    y = y,
                    width = width,
                    height = height,
                    left = 0f,
                    top = 0f,
                    drawWidth = (width * pointsPerCss).toFloat(),
                    drawHeight = (height * pointsPerCss).toFloat(),
                )
            }
        }
        return SheetLayout(pageWidth, pageHeight, columns, rows, slices)
    }

    /**
     * 页码范围：和 browser_pdf / Chrome 的写法一样（`"1-10"`、`"3"`、`"1,3,5-7"`）。
     * 没给（空白）返回 null，当全部；写得不对返回 null（调用方靠「是否空白」区分）；写得对但一页都不在范围里返回空表。
     * 直接转给 [BrowserCapturePlan.pdfPages]，不再写一份一样的解析。
     */
    fun pages(spec: String?, total: Int): List<Int>? = BrowserCapturePlan.pdfPages(spec, total)

    /** 这次要写的页数在不在上限以内。 */
    fun withinLimit(count: Int): Boolean = count in 1..MAX_PAGES

    private fun ceilDiv(value: Int, divisor: Int): Int {
        if (value <= 0 || divisor <= 0) return 0
        return (value + divisor - 1) / divisor
    }
}
