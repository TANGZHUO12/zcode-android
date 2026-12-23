package com.tangzhuo.zcode.ui.theme

import androidx.compose.ui.unit.IntRect
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * 贴图表面公共设施的纯 JVM 测试：用合成的像素阵列（ARGB）喂给裁边、量底色、找标题线这三个量尺寸的函数，
 * 再核对网格怎么切。不依赖 Android / 位图。合成的素材照着落地的 `watercolor_*` 的结构造：
 * 浅色面板是米白底 + 深墨线，深色面板是墨蓝底 + 亮线（上缘附近还有一道双线描边），卡片外框中央透明。
 */
class ArtTexturesTest {

    private val ink = 0xFF2A3238.toInt()
    private val lightLine = 0xFFF2F1EA.toInt()
    private val cream = 0xFFFAF8F4.toInt()
    private val navy = 0xFF273338.toInt()

    /** 半透明的水彩（和底色差得多，算「线 / 水彩」而不是底）。 */
    private fun wash() = 0x6080C0E0.toInt()

    private fun bitmap(width: Int, height: Int, paint: (x: Int, y: Int) -> Int = { _, _ -> 0 }): IntArray =
        IntArray(width * height) { i -> paint(i % width, i / width) }

    /**
     * 一块外框：离四边 [margin] 像素、线宽 [line] 的一圈线。给了 [fill] 就是带底色的面板（线画在底色上），
     * 没给就是中央透明的外框。左上角内侧一团水彩。[innerTopLine] 给了就在那一行再横着一道线
     * （深色对话框的双线描边）。
     */
    private fun frame(
        width: Int,
        height: Int,
        margin: Int = 6,
        line: Int = 2,
        fill: Int? = null,
        lineColor: Int = ink,
        innerTopLine: Int? = null,
    ): IntArray = bitmap(width, height) { x, y ->
        val inside = x in margin until width - margin && y in margin until height - margin
        when {
            !inside -> 0
            x in margin until margin + line || x in width - margin - line until width - margin -> lineColor
            y in margin until margin + line || y in height - margin - line until height - margin -> lineColor
            innerTopLine != null && y == innerTopLine -> lineColor
            x in margin + line until margin + line + 8 && y in margin + line until margin + line + 8 -> wash()
            else -> fill ?: 0
        }
    }

    private fun contentOf(width: Int, height: Int, margin: Int = 6) = IntRect(margin, margin, width - margin, height - margin)

    /** 在 [row] 横着一道贯穿的线。 */
    private fun hline(pixels: IntArray, width: Int, row: Int, color: Int, thickness: Int = 2) {
        for (y in row until row + thickness) for (x in 6 until width - 6) pixels[y * width + x] = color
    }

    // ── 透明边距 ─────────────────────────────────────────────────────────────

    @Test
    fun `trimTransparent crops the transparent margin and ignores stray noise`() {
        val w = 60
        val h = 40
        val pixels = bitmap(w, h) { x, y ->
            if (x in 10..49 && (y in 5..6 || y in 33..34) || y in 5..34 && (x in 10..11 || x in 48..49)) ink else 0
        }
        // 四角各一个够实的杂点：孤零零一个像素不算内容行 / 列。
        pixels[1] = 0x80FFFFFF.toInt()
        pixels[(h - 1) * w + (w - 1)] = 0x80FFFFFF.toInt()
        assertEquals(IntRect(10, 5, 50, 35), trimTransparent(w, h, pixels))
    }

    @Test
    fun `trimTransparent keeps a fully transparent image whole`() {
        assertEquals(IntRect(0, 0, 12, 8), trimTransparent(12, 8, IntArray(96)))
    }

    // ── 底色 ─────────────────────────────────────────────────────────────────

    @Test
    fun `measureFill finds the colour of an opaque panel and nothing in a transparent centre`() {
        val w = 120
        val h = 90
        val panel = frame(w, h, fill = cream)
        val content = contentOf(w, h)
        assertEquals(cream, measureFill(w, panel, content))
        // 纸纹：底色略有出入的像素按中位色取，不被几个偏色的带跑。
        val speckled = panel.copyOf().also { px -> for (i in px.indices) if (px[i] == cream && i % 5 == 0) px[i] = 0xFFF0EEE8.toInt() }
        assertEquals(cream, measureFill(w, speckled, content))
        // 中央透明：没有底色。
        assertNull(measureFill(w, frame(w, h), content))
    }

    @Test
    fun `differsFromFill treats dark lines on a light panel and light lines on a dark panel alike`() {
        assertTrue("浅色面板上的深墨线", differsFromFill(ink, cream))
        assertTrue("深色面板上的亮线", differsFromFill(lightLine, navy))
        assertTrue("底色上的水彩", differsFromFill(wash(), cream))
        assertFalse("底色自己", differsFromFill(cream, cream))
        assertFalse("底色的纸纹", differsFromFill(0xFFF0EEE8.toInt(), cream))
        assertFalse("很淡的像素不算", differsFromFill(0x20FF0000.toInt(), cream))
        // 中央透明的外框没有底色可比：有颜色就算。
        assertTrue(differsFromFill(wash(), null))
        assertFalse(differsFromFill(0, null))
    }

    @Test
    fun `measureFill and detectTitleLine agree on what a panel is`() {
        val w = 120
        val h = 90
        val content = contentOf(w, h)
        // 面板：有底色；没有标题线就是 null。
        val panel = frame(w, h, fill = navy, lineColor = lightLine)
        val fill = measureFill(w, panel, content)
        assertEquals(navy, fill)
        assertNull(detectTitleLine(w, panel, content, fill))
        // 中央透明的外框：没有底色（filled = false 由调用方按它判断）。
        assertNull(measureFill(w, frame(w, h), content))
    }

    // ── 对话框标题线 ─────────────────────────────────────────────────────────

    @Test
    fun `detectTitleLine finds the separator under the title area of a light panel`() {
        val w = 120
        val h = 90
        val pixels = frame(w, h, fill = cream)
        // 内容区高 78；标题线在内容区 27% 处（落地的浅色对话框：125 / 461）。
        hline(pixels, w, row = 6 + 21, color = ink)
        val content = contentOf(w, h)
        assertEquals(27..28, detectTitleLine(w, pixels, content, measureFill(w, pixels, content)))
    }

    @Test
    fun `detectTitleLine skips the double outline near the top of a dark panel`() {
        val w = 120
        val h = 90
        // 深色对话框：亮线画在墨蓝底上，上缘下面不远处还有一道双线描边，真正的标题线在 28% 处（落地的深色对话框：163 / 581）。
        val pixels = frame(w, h, fill = navy, lineColor = lightLine, innerTopLine = 6 + 4)
        hline(pixels, w, row = 6 + 22, color = lightLine)
        val content = contentOf(w, h)
        assertEquals(28..29, detectTitleLine(w, pixels, content, measureFill(w, pixels, content)))
    }

    @Test
    fun `detectTitleLine is null without a separator, and never takes the bottom edge or a misplaced line`() {
        val w = 120
        val h = 90
        val content = contentOf(w, h)
        val plain = frame(w, h, fill = cream)
        assertNull("只有外框的上、下边线", detectTitleLine(w, plain, content, measureFill(w, plain, content)))
        // 太靠下的一根线（内容区 70% 处）不是标题线。
        val low = frame(w, h, fill = cream)
        hline(low, w, row = 6 + 54, color = ink)
        assertNull(detectTitleLine(w, low, content, measureFill(w, low, content)))
        // 离顶太近的（12%，还在外框边线和双线描边那一带）也不算。
        val high = frame(w, h, fill = navy, lineColor = lightLine, innerTopLine = 6 + 9)
        assertNull(detectTitleLine(w, high, content, measureFill(w, high, content)))
    }

    @Test
    fun `detectTitleLine works on a transparent frame too`() {
        val w = 120
        val h = 90
        val pixels = frame(w, h)
        hline(pixels, w, row = 6 + 21, color = ink)
        assertEquals(27..28, detectTitleLine(w, pixels, contentOf(w, h), fill = null))
    }

    // ── 网格 ─────────────────────────────────────────────────────────────────

    @Test
    fun `frameGrid keeps the corners fixed and stretches the middle`() {
        val grid = frameGrid(srcW = 100f, srcH = 60f, dstW = 300f, dstH = 120f, cornerSrc = 20f, cornerX = 40f, cornerY = 24f)
        assertEquals(3, grid.cols)
        assertEquals(3, grid.rows)
        assertArrayEquals(floatArrayOf(0f, 20f, 80f, 100f), grid.srcCols, 0f)
        assertArrayEquals(floatArrayOf(0f, 20f, 40f, 60f), grid.srcRows, 0f)
        assertArrayEquals(floatArrayOf(0f, 40f, 260f, 300f), grid.dstCols, 0f)
        assertArrayEquals(floatArrayOf(0f, 24f, 96f, 120f), grid.dstRows, 0f)
        assertTrue("中央透明的外框：中间一块不画", grid.isSkipped(1, 1))
        assertFalse(grid.isSkipped(0, 0))
        assertFalse(grid.isSkipped(1, 0))
        assertFalse(grid.isSkipped(2, 2))
    }

    @Test
    fun `frameGrid draws the centre when the frame is an opaque panel`() {
        val grid = frameGrid(100f, 60f, 300f, 120f, 20f, 40f, 24f, skipCenter = false)
        for (row in 0 until grid.rows) for (col in 0 until grid.cols) assertFalse("实底面板连底一起画：$row,$col", grid.isSkipped(row, col))
    }

    @Test
    fun `frameGrid with a title band splits the top into corner, title area and separator`() {
        val grid = frameGrid(100f, 60f, 300f, 200f, 20f, 40f, 24f, ArtTitleBand(srcStart = 30f, srcEnd = 32f, dstEnd = 80f, scale = 2f))
        assertEquals(5, grid.rows)
        assertArrayEquals(floatArrayOf(0f, 20f, 30f, 32f, 40f, 60f), grid.srcRows, 0f)
        assertArrayEquals(floatArrayOf(0f, 24f, 76f, 80f, 176f, 200f), grid.dstRows, 0f)
        assertTrue("透明外框的标题区中间不画", grid.isSkipped(1, 1))
        assertTrue("透明外框的内容区中间不画", grid.isSkipped(3, 1))
        assertFalse("标题线自己（中列）要画", grid.isSkipped(2, 1))
        assertFalse("带晕染的角要画", grid.isSkipped(0, 0))
        val panel = frameGrid(100f, 60f, 300f, 200f, 20f, 40f, 24f, ArtTitleBand(30f, 32f, 80f, 2f), skipCenter = false)
        assertFalse(panel.isSkipped(1, 1))
        assertFalse(panel.isSkipped(3, 1))
    }

    @Test
    fun `grids never fold when the target is smaller than its fixed parts`() {
        val grid = frameGrid(100f, 60f, 30f, 20f, 20f, 40f, 24f, ArtTitleBand(30f, 32f, 15f, 2f))
        fun monotonic(values: FloatArray) = values.toList().zipWithNext().all { (a, b) -> a <= b }
        assertTrue(monotonic(grid.dstCols))
        assertTrue(monotonic(grid.dstRows))
        assertTrue(grid.dstCols.all { it in 0f..30f })
        assertTrue(grid.dstRows.all { it in 0f..20f })
        assertEquals(30f, grid.dstCols.last(), 0f)
        assertEquals(20f, grid.dstRows.last(), 0f)
        // 每格宽高都不为负：画出来什么都不画，不会翻过来把别处盖住。
        assertTrue((0 until grid.rows).all { r -> (0 until grid.cols).all { c -> grid.dstRows[r + 1] - grid.dstRows[r] >= 0f && grid.dstCols[c + 1] - grid.dstCols[c] >= 0f } })
    }

    @Test
    fun `bandGrid keeps both ends in proportion and caps them below half the width`() {
        val grid = bandGrid(srcW = 200f, srcH = 20f, dstW = 300f, dstH = 6f, capLeftSrc = 20f, capRightSrc = 32f, scale = 0.3f)
        assertArrayEquals(floatArrayOf(0f, 20f, 168f, 200f), grid.srcCols, 0f)
        assertArrayEquals(floatArrayOf(0f, 6f, 290.4f, 300f), grid.dstCols, 0.001f)
        assertArrayEquals(floatArrayOf(0f, 20f), grid.srcRows, 0f)
        assertArrayEquals(floatArrayOf(0f, 6f), grid.dstRows, 0f)
        // 目标特别短时两端最多各占 40%，中间至少留 20%。
        val tiny = bandGrid(200f, 20f, 10f, 6f, 20f, 32f, 0.3f)
        assertArrayEquals(floatArrayOf(0f, 4f, 6f, 10f), tiny.dstCols, 0.0001f)
    }

    @Test
    fun `fillGrid covers the whole target in one cell`() {
        val grid = fillGrid(40f, 30f, 9f, 9f)
        assertEquals(1, grid.rows)
        assertEquals(1, grid.cols)
        assertFalse(grid.isSkipped(0, 0))
        assertArrayEquals(floatArrayOf(0f, 9f), grid.dstCols, 0f)
        assertArrayEquals(floatArrayOf(0f, 9f), grid.dstRows, 0f)
    }

    @Test
    fun `artGrid refuses source and target lines that do not line up`() {
        try {
            artGrid(floatArrayOf(0f, 1f), floatArrayOf(0f, 1f), floatArrayOf(0f), floatArrayOf(0f, 1f), 1f, 1f)
            fail("切线数对不上应当直接报错，而不是悄悄画歪")
        } catch (expected: IllegalArgumentException) {
            // 这是不变量，不是运行期状态。
        }
    }
}
