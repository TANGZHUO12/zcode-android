package com.tangzhuo.zcode.ui.panel

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.pdf.PdfDocument
import android.os.SystemClock
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strOrNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import java.io.File
import java.io.FileOutputStream
import kotlin.math.roundToInt

/**
 * `document_pdf`：把一份文档（PDF / Word / Excel / PPT）或一张图片转成 PDF 文件。
 *
 * 做法（和 `browser_pdf` 同一套：每一页是一张画面，文字不能选中）：
 *  1. 用文档查看页（[DocumentViewer]，pdf.js / docx-preview / SheetJS / pptx-renderer）在离屏 WebView 里
 *     把「一页」按纸张的宽度排版（`mode=paper`，见 assets/viewer/viewer.js）；
 *  2. 从离屏显示的画面缓冲里取一帧，按页面的内容矩形裁掉四周的空白；
 *  3. 用系统的 [PdfDocument] 把这一帧画到纸上。PDF / Word / PPT 一页对一页、等比缩到纸上；
 *     Excel 按纸张窗口先往右、再往下切块，一个窗口一页（见 [DocumentPdfPlan]）。
 *
 * 每一页都要重新加载一次查看页：这样不用在界面里留下半成品状态，也不用把整份文档的位图都留在内存里。
 * 代价是大文档慢一些，所以有 200 页和 150 秒两条上限（超了给一句人话，不一直挂着）。
 *
 * 护栏：只读调用方（[BrowserSession]）已经核对过的、在文件访问范围里的路径；页面和文档字节全部经
 * [DocumentViewer.serve] 从安装包的 assets 和允许的目录读，离屏 WebView 不联网；输出只写进 [outputDir]
 * （当前会话的 `.zcode/artifacts/<会话ID>/`，或它的退回目录）。
 */
internal class DocumentPdfExport(
    private val context: Context,
    private val scope: CoroutineScope,
    /** `document_pdf` 能读的目录（和 document_screenshot / 查看面板同一套，见 [DocumentViewer.roots]）。 */
    private val roots: List<String>,
    /** 本次的产物文件夹（见 [BrowserOutputDir]）。 */
    private val outputDir: File,
) {
    /** 页面报告的内容有多大、现在滚到哪（CSS 像素）。 */
    private class Content(val x: Int, val y: Int, val width: Int, val height: Int, val scrollX: Int, val scrollY: Int)

    /** 画好的一页：图、内容矩形、这份文档总共几页、一个 CSS 像素画了几个图像像素。 */
    private class Rendered(val bitmap: Bitmap, val content: Content, val pages: Int, val ratio: Int)

    /** Excel 的一页：第几张工作表里的哪一块。 */
    private class SheetPage(val sheet: Int, val slice: DocumentPdfPlan.Slice)

    suspend fun export(path: String, args: JsonObject): JsonObject = withContext(Dispatchers.Default) {
        val paper = DocumentPdfPlan.paperName(args.str("paper"))
        val landscape = args["landscape"].isJsonTrue()
        val scale = DocumentPdfPlan.scale(args["scale"].asNumber())
        val quality = args["quality"].asNumber()
        val spec = args.str("pages")
        val started = SystemClock.uptimeMillis()
        when {
            DocumentViewer.isImage(path) -> exportImage(path, paper, landscape, scale, spec)
            DocumentViewer.extension(path) == "xlsx" -> exportSheet(path, paper, landscape, scale, quality, spec, started)
            else -> exportPages(path, paper, landscape, scale, quality, spec, started)
        }
    }

    /** 一张图一页：不走 WebView（图片放进网页里画时页面高度会塌成 0），用系统解码器读，按 EXIF 摆正。 */
    private suspend fun exportImage(path: String, paper: String, landscape: Boolean, scale: Double, spec: String?): JsonObject =
        withContext(Dispatchers.IO) {
            val bitmap = DocumentViewer.loadImage(File(path), IMAGE_CSS_WIDTH)
                ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "这张图打不开（文件可能损坏，或者不是 png / jpg / webp / gif）")
            try {
                val wanted = wantedPages(spec, total = 1)
                val placement = DocumentPdfPlan.placement(bitmap.width, bitmap.height, paper, landscape, scale)
                val file = outputFile(path)
                val document = PdfDocument()
                try {
                    drawPage(document, 1, bitmap, placement)
                    write(document, file)
                } catch (problem: Throwable) {
                    file.delete()
                    throw problem
                } finally {
                    document.close()
                }
                report(file = file, written = wanted.size, mode = "image", total = 1, paper = paper, landscape = landscape, scale = scale)
            } finally {
                bitmap.recycle()
            }
        }

    /** PDF / Word / PPT：文档自己的一页对输出的一页（Word 看成一段一段的分节），等比缩到纸上，再乘缩放。 */
    private suspend fun exportPages(
        path: String,
        paper: String,
        landscape: Boolean,
        scale: Double,
        quality: Double?,
        spec: String?,
        started: Long,
    ): JsonObject {
        val (boxWidth, boxHeight) = DocumentPdfPlan.renderBoxCss(landscape)
        // 先画第一页：页数只有页面画出来之后才知道（PDF 几页 / Word 几节 / PPT 几张）。
        val first = renderPage(path, 1, boxWidth, boxHeight, quality, sx = 0, sy = 0)
        val file = outputFile(path)
        val document = PdfDocument()
        var written = 0
        try {
            val total = first.pages.takeIf { it > 0 } ?: 1
            val wanted = wantedPages(spec, total)
            for (page in wanted) {
                checkTimeout(started, written)
                val rendered = if (page == 1) first else renderPage(path, page, boxWidth, boxHeight, quality, sx = 0, sy = 0)
                try {
                    val cropped = cropContent(rendered)
                    try {
                        val placement = DocumentPdfPlan.placement(rendered.content.width, rendered.content.height, paper, landscape, scale)
                        drawPage(document, ++written, cropped, placement)
                    } finally {
                        if (cropped !== rendered.bitmap) cropped.recycle()
                    }
                } finally {
                    // 第一页的图最后统一回收（它可能还要在循环外面用）。
                    if (page != 1) rendered.bitmap.recycle()
                }
            }
            withContext(Dispatchers.IO) { write(document, file) }
        } catch (problem: Throwable) {
            file.delete()
            throw problem
        } finally {
            document.close()
            first.bitmap.recycle()
        }
        return report(file = file, written = written, mode = "offscreen", total = first.pages.takeIf { it > 0 } ?: written, paper = paper, landscape = landscape, scale = scale)
    }

    /**
     * Excel：一张工作表没有「页」，按纸张窗口切块。先把每张表量一遍（各画一次第一块，顺便读内容多大），
     * 再按页码把选中的块逐页画出来。
     */
    private suspend fun exportSheet(
        path: String,
        paper: String,
        landscape: Boolean,
        scale: Double,
        quality: Double?,
        spec: String?,
        started: Long,
    ): JsonObject {
        val (windowWidth, windowHeight) = DocumentPdfPlan.pageCssSize(paper, landscape, scale)
        // 第一张表的第一块：量尺寸，同时留着给第 1 页用。
        val first = renderPage(path, 1, windowWidth, windowHeight, quality, sx = 0, sy = 0)
        val file = outputFile(path)
        val document = PdfDocument()
        var written = 0
        var total = 0
        try {
            val sheets = first.pages.coerceAtLeast(1)
            val pages = ArrayList<SheetPage>()
            val layouts = HashMap<Int, DocumentPdfPlan.SheetLayout>()
            val firstLayout = DocumentPdfPlan.sheetLayout(first.content.width, first.content.height, paper, landscape, scale)
            layouts[1] = firstLayout
            for (slice in firstLayout.slices) pages += SheetPage(1, slice)
            for (sheet in 2..sheets) {
                checkTimeout(started, pages.size)
                val measured = renderPage(path, sheet, windowWidth, windowHeight, quality, sx = 0, sy = 0)
                try {
                    val layout = DocumentPdfPlan.sheetLayout(measured.content.width, measured.content.height, paper, landscape, scale)
                    layouts[sheet] = layout
                    for (slice in layout.slices) pages += SheetPage(sheet, slice)
                } finally {
                    measured.bitmap.recycle()
                }
                // 没指定页码范围、又已经超过一次能转的上限：不用把后面的表量完，直接给一句人话。
                if (spec.isNullOrBlank() && pages.size > DocumentPdfPlan.MAX_PAGES) throw tooManyPages(pages.size)
                if (pages.size > MAX_SHEET_PAGES) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "这份表格太大（切出来超过 $MAX_SHEET_PAGES 页），先用 pages 分一段再转。")
            }
            if (pages.isEmpty()) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "这份表格是空的，没有可以转换的内容。")
            total = pages.size
            val wanted = wantedPages(spec, total)
            for (index in wanted) {
                checkTimeout(started, written)
                val page = pages[index - 1]
                val layout = layouts[page.sheet] ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "工作表的状态读丢了：$path")
                val rendered = if (index == 1) {
                    first
                } else {
                    renderPage(path, page.sheet, windowWidth, windowHeight, quality, sx = page.slice.x, sy = page.slice.y)
                }
                try {
                    val cropped = cropSlice(rendered, page.slice)
                    try {
                        val placement = DocumentPdfPlan.Placement(
                            pageWidthPt = layout.pageWidthPt,
                            pageHeightPt = layout.pageHeightPt,
                            left = page.slice.left,
                            top = page.slice.top,
                            drawWidth = page.slice.drawWidth,
                            drawHeight = page.slice.drawHeight,
                        )
                        drawPage(document, ++written, cropped, placement)
                    } finally {
                        if (cropped !== rendered.bitmap) cropped.recycle()
                    }
                } finally {
                    if (index != 1) rendered.bitmap.recycle()
                }
            }
            withContext(Dispatchers.IO) { write(document, file) }
        } catch (problem: Throwable) {
            file.delete()
            throw problem
        } finally {
            document.close()
            first.bitmap.recycle()
        }
        return report(file = file, written = written, mode = "offscreen", total = total, paper = paper, landscape = landscape, scale = scale)
    }

    /** 在离屏 WebView 里画一页（`mode=paper`），取一帧，同时读回内容多大、现在滚到哪。 */
    private suspend fun renderPage(
        path: String,
        page: Int,
        cssWidth: Int,
        cssHeight: Int,
        quality: Double?,
        sx: Int,
        sy: Int,
    ): Rendered {
        val ratio = DocumentPdfPlan.pixelRatio(quality, cssWidth, cssHeight)
        var state: JsonObject? = null
        val shot = OffscreenPageRenderer(context, scope).render(
            url = DocumentViewer.url(path, page, shot = true, paper = true, sx = sx, sy = sy),
            cssWidth = cssWidth,
            fullPage = false,
            // 只认文档查看页那个虚拟域名；页面里的资源全由 DocumentViewer.serve 从安装包和本机读，不联网。
            isLoadable = { it.host == DocumentViewer.HOST },
            intercept = { request -> DocumentViewer.serve(request, context, roots) },
            waitFor = DocumentViewer.READY_SCRIPT,
            cssHeight = cssHeight,
            pixelRatio = ratio,
            afterReady = { view -> state = view.evaluateJson(DocumentViewer.PAPER_STATE_SCRIPT) },
            // 转文档不需要 WebView 直接读 file://：文档字节只经 DocumentViewer.serve 的白名单（见 DocumentViewer.roots）。
            allowFileAccess = false,
        )
        // 查看页自己报的错（文件损坏、旧格式、密码等）是中文的，原样给模型，不要画出一张错误提示的图。
        val error = state?.get("error").strOrNull().orEmpty()
        if (error.isNotBlank()) {
            shot.bitmap.recycle()
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, error)
        }
        // 30 秒还没画完（离屏渲染那边等页面的上限）：不要拿一张半成品/空白去写 PDF，如实说一句。
        if (!state?.get("ready").isJsonTrue()) {
            shot.bitmap.recycle()
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "这份文档 30 秒内没画完（可能太大或格式太复杂）：先用 pages 少转几页试试。")
        }
        val content = contentOf(state) ?: Content(0, 0, cssWidth, cssHeight, 0, 0)
        val pages = (state?.get("pages").asNumber() ?: 0.0).toInt()
        return Rendered(shot.bitmap, content, pages, ratio)
    }

    /** 页面报的内容矩形（CSS 像素）；没报、或者报了个空尺寸就返回 null，由调用方退回整块视口。 */
    private fun contentOf(state: JsonObject?): Content? {
        val content = state?.get("content") as? JsonObject ?: return null
        fun value(key: String): Int = (content[key].asNumber() ?: 0.0).roundToInt()
        val width = value("width")
        val height = value("height")
        if (width <= 0 || height <= 0) return null
        return Content(value("x"), value("y"), width, height, value("scrollX"), value("scrollY"))
    }

    /** 一页文档：把内容矩形以外的空白裁掉（页面是居中画的，四周可能有边）。 */
    private fun cropContent(rendered: Rendered): Bitmap {
        val content = rendered.content
        return crop(rendered.bitmap, content.x - content.scrollX, content.y - content.scrollY, content.width, content.height, rendered.ratio)
    }

    /**
     * Excel 的一页：从这一帧里裁出这一块。最后一列/行可能滚不到块的开头（页面已经到底了），
     * 实际滚动量比块起点小，所以按「块起点 - 实际滚动量」来裁——裁出来的还是从这一块开头往下的内容。
     */
    private fun cropSlice(rendered: Rendered, slice: DocumentPdfPlan.Slice): Bitmap {
        val content = rendered.content
        return crop(rendered.bitmap, slice.x - content.scrollX, slice.y - content.scrollY, slice.width, slice.height, rendered.ratio)
    }

    /** 从画面里裁一块（CSS 像素换成图像像素），夹在画面范围内；裁的是整张就原样返回。 */
    private fun crop(bitmap: Bitmap, leftCss: Int, topCss: Int, widthCss: Int, heightCss: Int, ratio: Int): Bitmap {
        val left = (leftCss.toLong() * ratio).coerceIn(0, (bitmap.width - 1).toLong()).toInt()
        val top = (topCss.toLong() * ratio).coerceIn(0, (bitmap.height - 1).toLong()).toInt()
        val width = (widthCss.toLong() * ratio).coerceIn(1, (bitmap.width - left).toLong()).toInt()
        val height = (heightCss.toLong() * ratio).coerceIn(1, (bitmap.height - top).toLong()).toInt()
        if (left == 0 && top == 0 && width == bitmap.width && height == bitmap.height) return bitmap
        return Bitmap.createBitmap(bitmap, left, top, width, height)
    }

    /** 把一张画面写到 PDF 的一页上。 */
    private fun drawPage(document: PdfDocument, number: Int, bitmap: Bitmap, placement: DocumentPdfPlan.Placement) {
        val info = PdfDocument.PageInfo.Builder(placement.pageWidthPt, placement.pageHeightPt, number).create()
        val page = document.startPage(info)
        page.canvas.drawColor(Color.WHITE)
        page.canvas.drawBitmap(
            bitmap,
            null,
            RectF(placement.left, placement.top, placement.left + placement.drawWidth, placement.top + placement.drawHeight),
            Paint(Paint.FILTER_BITMAP_FLAG),
        )
        document.finishPage(page)
    }

    private fun write(document: PdfDocument, file: File) {
        FileOutputStream(file).use { document.writeTo(it) }
    }

    /**
     * 这次要写哪几页：没给是全部；写错 / 超出范围 / 超过 200 页都给中文原因（和 browser_pdf 不一样的地方：
     * 这里的话是直接给模型看的，所以不用英文）。
     */
    private fun wantedPages(spec: String?, total: Int): List<Int> {
        val parsed = DocumentPdfPlan.pages(spec, total)
        if (parsed == null && !spec.isNullOrBlank()) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "pages: 读不懂 `$spec`，写法像 \"1-10\" / \"3\" / \"1,3,5-7\"（这份文档一共 $total 页）")
        }
        val wanted = parsed ?: (1..total).toList()
        if (wanted.isEmpty()) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "pages: `$spec` 超出了 1..$total 页")
        if (!DocumentPdfPlan.withinLimit(wanted.size)) throw tooManyPages(wanted.size)
        return wanted
    }

    private fun tooManyPages(count: Int) = BrowserFailure(
        BrowserTools.EXECUTION_ERROR,
        "这次要转 $count 页，超过一次最多 ${DocumentPdfPlan.MAX_PAGES} 页：用 pages 分小一点（比如 \"1-50\"）再转。",
    )

    /** 翻到下一张表/页之前看一眼时间：到点了给一句人话，不让模型干等桥那边超时。 */
    private fun checkTimeout(started: Long, done: Int) {
        if (SystemClock.uptimeMillis() - started <= MAX_DURATION_MS) return
        throw BrowserFailure(
            BrowserTools.EXECUTION_ERROR,
            "转换超时（已经转了 $done 页）：文档太大或页数太多，先用 pages 分一段再试（比如 \"1-50\"）。",
        )
    }

    private fun outputFile(path: String): File {
        outputDir.mkdirs()
        return File(outputDir, "文档-${BrowserCapturePlan.safeName(File(path).nameWithoutExtension)}-${BrowserCapturePlan.timeStamp()}.pdf")
    }

    private fun report(file: File, written: Int, mode: String, total: Int, paper: String, landscape: Boolean, scale: Double): JsonObject =
        jsonObj(
            "path" to file.absolutePath,
            "pages" to written,
            "bytes" to file.length(),
            "mode" to mode,
            // 每一页是一张画面（见类说明）：文字不能选中、不能搜索。
            "kind" to "image",
            "totalPages" to total,
            "paper" to paper,
            "landscape" to landscape,
            "scale" to scale,
        )

    private companion object {
        /** 转多久就收手：比桥那边的 180 秒和界面这边的 175 秒早，留出一页的时间把中文原因回给模型。 */
        const val MAX_DURATION_MS = 150_000L

        /** 图片走系统解码器读，宽度最多这么多 CSS 像素（和 document_screenshot 一样）。 */
        const val IMAGE_CSS_WIDTH = 960

        /** 表格切出来最多算到这么多页（防止一张病态的表把内存撑爆；正常内容远到不了）。 */
        const val MAX_SHEET_PAGES = 200_000
    }
}
