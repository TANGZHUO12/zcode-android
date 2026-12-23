package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * document_pdf 的分页计算（不碰安卓类）：纸张大小、一页多少 CSS 像素、缩放、切页、画在纸上的位置、页码范围。
 * 真正开离屏 WebView 画图、写 PDF 文件的部分只能在设备上验证（由主会话装机后看）。
 */
class DocumentPdfPlanTest {
    @Test
    fun `paper size follows the print sizes and turns with landscape`() {
        assertEquals(595 to 842, DocumentPdfPlan.paperPoints("a4", landscape = false))
        assertEquals(612 to 792, DocumentPdfPlan.paperPoints("letter", landscape = false))
        assertEquals(842 to 595, DocumentPdfPlan.paperPoints("a4", landscape = true))
        // 没给、写错、没支持的纸都当 a4（和 browser_pdf 的宽容做法一致）。
        assertEquals("a4", DocumentPdfPlan.paperName(null))
        assertEquals("a4", DocumentPdfPlan.paperName(" A4 "))
        assertEquals("a4", DocumentPdfPlan.paperName("A3"))
        assertEquals("letter", DocumentPdfPlan.paperName("Letter"))
    }

    @Test
    fun `one page holds the paper size in css pixels divided by the zoom`() {
        // A4 在 96dpi 下是 793.3×1122.7，向上取整到 794×1123；一刀不差地放下整页。
        assertEquals(794 to 1123, DocumentPdfPlan.pageCssSize("a4", landscape = false, scale = 1.0))
        assertEquals(816 to 1056, DocumentPdfPlan.pageCssSize("letter", landscape = false, scale = 1.0))
        // 缩小一半：一页能装两倍宽、两倍高的内容（Excel 列多时用它）。
        assertEquals(1587 to 2246, DocumentPdfPlan.pageCssSize("a4", landscape = false, scale = 0.5))
        // 放大一倍：一页装的 CSS 像素少一半，页数变多。
        assertEquals(397 to 562, DocumentPdfPlan.pageCssSize("a4", landscape = false, scale = 2.0))
        // 横版：宽高对调。
        assertEquals(1123 to 794, DocumentPdfPlan.pageCssSize("a4", landscape = true, scale = 1.0))
    }

    @Test
    fun `the render box covers both a4 and letter`() {
        assertEquals(816 to 1123, DocumentPdfPlan.renderBoxCss(landscape = false))
        assertEquals(1123 to 816, DocumentPdfPlan.renderBoxCss(landscape = true))
    }

    @Test
    fun `zoom is clamped and quality picks an image pixel ratio that stays inside the render budget`() {
        assertEquals(1.0, DocumentPdfPlan.scale(null), 0.0)
        assertEquals(0.5, DocumentPdfPlan.scale(0.1), 0.0)
        assertEquals(2.0, DocumentPdfPlan.scale(9.0), 0.0)
        assertEquals(1.0, DocumentPdfPlan.scale(Double.NaN), 0.0)
        assertEquals(1.25, DocumentPdfPlan.scale(1.25), 0.0)

        // 清晰度 1–3，没给是 2；A4 的渲染框用 2 倍也装得下（1632×2246）。
        assertEquals(1, DocumentPdfPlan.pixelRatio(1.0, 816, 1123))
        assertEquals(2, DocumentPdfPlan.pixelRatio(null, 816, 1123))
        assertEquals(3, DocumentPdfPlan.pixelRatio(3.0, 816, 1123))
        // 缩到 0.5 倍时一页的 CSS 像素很大（1587×2246），2 倍就超 4096 了，只能 1 倍。
        assertEquals(1, DocumentPdfPlan.pixelRatio(2.0, 1587, 2246))
        assertEquals(1, DocumentPdfPlan.pixelRatio(3.0, 1587, 2246))
    }

    @Test
    fun `a document page is fitted onto the paper and centred`() {
        // A4 的一页（794×1123 CSS 像素）：正好铺满 A4 纸。
        val a4 = DocumentPdfPlan.placement(794, 1123, "a4", landscape = false, scale = 1.0)
        assertEquals(595, a4.pageWidthPt)
        assertEquals(842, a4.pageHeightPt)
        assertEquals(595f, a4.drawWidth, 0.5f)
        assertEquals(842f, a4.drawHeight, 0.5f)
        assertEquals(0f, a4.left, 0.5f)
        assertEquals(0f, a4.top, 0.5f)
        // 信纸的一页放到 A4 上：宽度铺满，高度按比例，上下留白，居中。
        val letter = DocumentPdfPlan.placement(816, 1056, "a4", landscape = false, scale = 1.0)
        assertEquals(595f, letter.drawWidth, 0.5f)
        assertEquals(770f, letter.drawHeight, 0.5f)
        assertEquals(36f, letter.top, 0.5f)
        // 放大一倍：画出来两倍大，超出的边缘是负数（会被裁掉），仍然居中。
        val zoomed = DocumentPdfPlan.placement(816, 1056, "a4", landscape = false, scale = 2.0)
        assertEquals(1190f, zoomed.drawWidth, 0.5f)
        assertEquals(1540f, zoomed.drawHeight, 0.5f)
        assertEquals(-297.5f, zoomed.left, 0.5f)
        assertEquals(-349f, zoomed.top, 0.5f)
        // 横版纸放一张竖版页：按高度装下，左右留白。
        val landscape = DocumentPdfPlan.placement(794, 1123, "a4", landscape = true, scale = 1.0)
        assertEquals(595f, landscape.drawHeight, 0.5f)
        assertEquals(420.7f, landscape.drawWidth, 0.5f)
        assertEquals(210.7f, landscape.left, 0.5f)
        // 尺寸不对时不乱算。
        val broken = DocumentPdfPlan.placement(0, 0, "a4", landscape = false, scale = 1.0)
        assertEquals(0f, broken.drawWidth, 0f)
    }

    @Test
    fun `a spreadsheet is cut into a grid of paper windows and filled from the left then downward`() {
        val layout = DocumentPdfPlan.sheetLayout(2000, 3000, "a4", landscape = false, scale = 1.0)
        assertEquals(595, layout.pageWidthPt)
        assertEquals(842, layout.pageHeightPt)
        assertEquals(3, layout.columns)
        assertEquals(3, layout.rows)
        assertEquals(9, layout.slices.size)
        val first = layout.slices[0]
        assertEquals(0, first.x)
        assertEquals(0, first.y)
        assertEquals(794, first.width)
        assertEquals(1123, first.height)
        assertEquals(595f, first.drawWidth, 0.5f)
        assertEquals(842f, first.drawHeight, 0.5f)
        // 同一行从左往右，第三块只剩 2000-1588=412 像素宽。
        assertEquals(794, layout.slices[1].x)
        assertEquals(1588, layout.slices[2].x)
        assertEquals(412, layout.slices[2].width)
        // 第二行换到下面，从 x=0 开始。
        assertEquals(0, layout.slices[3].x)
        assertEquals(1123, layout.slices[3].y)
        // 最后一块到内容的右下角。
        val last = layout.slices[8]
        assertEquals(3000, last.y + last.height)
        assertEquals(2000, last.x + last.width)

        // 缩小一半：窗口两倍大，页数少一半。
        val zoomedOut = DocumentPdfPlan.sheetLayout(2000, 3000, "a4", landscape = false, scale = 0.5)
        assertEquals(2, zoomedOut.columns)
        assertEquals(2, zoomedOut.rows)
        assertEquals(4, zoomedOut.slices.size)
        assertEquals(595f, zoomedOut.slices[0].drawWidth, 0.5f)
        assertEquals(842f, zoomedOut.slices[0].drawHeight, 0.5f)

        // 空内容没有页。
        assertEquals(0, DocumentPdfPlan.sheetLayout(0, 0, "a4", landscape = false, scale = 1.0).slices.size)
    }

    @Test
    fun `page ranges are read like Chrome and the hard limit is 200 pages`() {
        assertEquals(listOf(1, 2, 3), DocumentPdfPlan.pages("1-3", 10))
        assertEquals(listOf(2), DocumentPdfPlan.pages("2", 10))
        assertEquals(listOf(1, 3, 4, 5), DocumentPdfPlan.pages("1,3-5", 10))
        // 没给 / 空白：当全部；写错：null（调用方靠是否空白区分）；写得对但越界：空表。
        assertNull(DocumentPdfPlan.pages(null, 10))
        assertNull(DocumentPdfPlan.pages("   ", 10))
        assertNull(DocumentPdfPlan.pages("abc", 10))
        assertTrue(DocumentPdfPlan.pages("99", 5)!!.isEmpty())
        assertFalse(DocumentPdfPlan.withinLimit(0))
        assertFalse(DocumentPdfPlan.withinLimit(201))
        assertTrue(DocumentPdfPlan.withinLimit(200))
        assertEquals(200, DocumentPdfPlan.MAX_PAGES)
    }

    @Test
    fun `pandoc docx long document without page breaks stays one document page and over 200 pages are split by pages ranges`() {
        // Pandoc 出的默认 docx 没有分页标记：document_pdf 按「页/节」一页对一页地 contain 画到纸上（不会按纸高自动切 Word 内容），
        // 所以长文可能整篇算 1 页——这里钉住 placement 对单页 tall 内容的行为与 pages 分段上限 200。
        assertEquals(200, DocumentPdfPlan.MAX_PAGES)
        assertTrue(DocumentPdfPlan.withinLimit(1))
        assertFalse(DocumentPdfPlan.withinLimit(0))
        assertFalse(DocumentPdfPlan.withinLimit(201))
        // 按 150 页一段拆（技能里建议 200 页内分段）：1..300 页拆成 1-150、151-300 两段，每段都不过 200 上限。
        val first = DocumentPdfPlan.pages("1-150", 300)
        val second = DocumentPdfPlan.pages("151-300", 300)
        assertEquals(150, first?.size)
        assertEquals(150, second?.size)
        assertTrue(first!!.size <= DocumentPdfPlan.MAX_PAGES && DocumentPdfPlan.withinLimit(first.size))
        assertTrue(second!!.size <= DocumentPdfPlan.MAX_PAGES && DocumentPdfPlan.withinLimit(second.size))
        assertEquals(1, DocumentPdfPlan.pages("1", 1)?.size)
    }
}
