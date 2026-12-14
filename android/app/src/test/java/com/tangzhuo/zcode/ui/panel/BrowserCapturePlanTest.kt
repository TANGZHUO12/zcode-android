package com.tangzhuo.zcode.ui.panel

import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 内置浏览器截图、录屏、转 PDF 里不碰安卓类的那些计算：PDF 分页、页码范围、视频尺寸、文件名。
 * 真正抓画面、编码、写文件的部分只能在设备上测（`docs/04` 里记着模拟器上的实测）。
 */
class BrowserCapturePlanTest {
    @Test
    fun `fitting keeps small images as they are and scales by the long edge`() {
        assertEquals(800 to 600, BrowserCapturePlan.fitWithin(800, 600, 4096))
        assertEquals(4096 to 2304, BrowserCapturePlan.fitWithin(7680, 4320, 4096))
        assertEquals(2304 to 4096, BrowserCapturePlan.fitWithin(4320, 7680, 4096))
        assertEquals(1 to 1, BrowserCapturePlan.fitWithin(1, 1, 4096))
    }

    @Test
    fun `pdf at scale one fits the page width and goes on downward`() {
        val layout = BrowserCapturePlan.pdfLayout(1000, 3000, "a4", landscape = false, scale = 1.0, margins = false)
        assertEquals(595, layout.pageWidthPt)
        assertEquals(842, layout.pageHeightPt)
        // 一页装 1000 × (842/595) ≈ 1415 像素高：3000 像素要 3 页。
        assertEquals(3, layout.slices.size)
        val first = layout.slices[0]
        assertEquals(0, first.x)
        assertEquals(0, first.y)
        assertEquals(1000, first.width)
        assertTrue(first.height in 1415..1416)
        assertEquals(595f, first.drawWidth, 0.01f)
        assertEquals(842f, first.drawHeight, 1.0f)
        val last = layout.slices[2]
        assertEquals(3000, last.y + last.height)
        assertTrue("最后一页只有剩下的那一截", last.height < first.height)
        for (slice in layout.slices) assertEquals(0f, slice.left, 0f)
    }

    @Test
    fun `pdf honours margins landscape paper zoom out and zoom in`() {
        // 页边距：纸不变，画面让出四周各 29 磅。
        val withMargins = BrowserCapturePlan.pdfLayout(1000, 1000, "a4", false, 1.0, margins = true)
        assertEquals(29f, withMargins.slices[0].left, 0f)
        assertEquals(29f, withMargins.slices[0].top, 0f)
        assertEquals((595 - 58).toFloat(), withMargins.slices[0].drawWidth, 0.01f)
        // 横版：纸的宽高对调。
        val landscape = BrowserCapturePlan.pdfLayout(1000, 1000, "a4", landscape = true, scale = 1.0, margins = false)
        assertEquals(842, landscape.pageWidthPt)
        assertEquals(595, landscape.pageHeightPt)
        // 信纸、法律纸。
        assertEquals(612, BrowserCapturePlan.pdfLayout(100, 100, "letter", false, 1.0, false).pageWidthPt)
        assertEquals(1008, BrowserCapturePlan.pdfLayout(100, 100, "legal", false, 1.0, false).pageHeightPt)
        // 缩小到一半：一页装两倍宽的内容，画面在纸上只占一半宽；页数变少。
        val zoomedOut = BrowserCapturePlan.pdfLayout(1000, 3000, "a4", false, scale = 0.5, margins = false)
        assertEquals(2, zoomedOut.slices.size)
        assertEquals(1000, zoomedOut.slices[0].width)
        assertEquals(297.5f, zoomedOut.slices[0].drawWidth, 0.01f)
        // 放大一倍：画面比一页宽，先往右分两栏、再往下：5 行 × 2 栏 = 10 页，第一行是左边一半、右边一半。
        val zoomedIn = BrowserCapturePlan.pdfLayout(1000, 3000, "a4", false, scale = 2.0, margins = false)
        assertEquals(10, zoomedIn.slices.size)
        assertEquals(0, zoomedIn.slices[0].x)
        assertEquals(500, zoomedIn.slices[1].x)
        assertEquals(0, zoomedIn.slices[0].y)
        assertEquals(0, zoomedIn.slices[1].y)
        assertEquals(595f, zoomedIn.slices[0].drawWidth, 0.01f)
        assertTrue(zoomedIn.slices[2].y > 0)
    }

    @Test
    fun `paper names and page ranges are read the way Chrome reads them`() {
        assertEquals("a4", BrowserCapturePlan.pdfFormat(null))
        assertEquals("a4", BrowserCapturePlan.pdfFormat(" A4 "))
        assertEquals("letter", BrowserCapturePlan.pdfFormat("Letter"))
        assertEquals("a4", BrowserCapturePlan.pdfFormat("tabloid"))
        assertEquals(1.0, BrowserCapturePlan.pdfScale(null), 0.0)
        assertEquals(1.25, BrowserCapturePlan.pdfScale(1.25), 0.0)
        assertEquals(2.0, BrowserCapturePlan.pdfScale(5.0), 0.0)
        assertEquals(1.0, BrowserCapturePlan.pdfScale(Double.NaN), 0.0)
        assertEquals(1.0, BrowserCapturePlan.pdfScale(Double.POSITIVE_INFINITY), 0.0)
        // 没给：当全部。
        assertNull(BrowserCapturePlan.pdfPages(null, 10))
        assertNull(BrowserCapturePlan.pdfPages("   ", 10))
        // 写法同 Chrome。
        assertEquals(listOf(1, 2, 3), BrowserCapturePlan.pdfPages(" 1-3 ", 10))
        assertEquals(listOf(2), BrowserCapturePlan.pdfPages("2", 10))
        assertEquals(listOf(1, 3, 4, 5, 6, 7), BrowserCapturePlan.pdfPages("1,3,5-7,4", 10))
        assertEquals(listOf(1, 2, 3), BrowserCapturePlan.pdfPages("3,2,1", 10))
        // 一端超过总页数：夹到最后一页。
        assertEquals(listOf(8, 9, 10), BrowserCapturePlan.pdfPages("8-99", 10))
        // 写得不对：null（调用方报「读不懂」）。
        assertNull(BrowserCapturePlan.pdfPages("abc", 10))
        assertNull(BrowserCapturePlan.pdfPages("3-1", 10))
        assertNull(BrowserCapturePlan.pdfPages("1-2-x", 10))
        // 写得对但一页都不在范围里：空表（调用方报「超出页数」）。
        assertEquals(emptyList<Int>(), BrowserCapturePlan.pdfPages("99", 5))
        assertEquals(emptyList<Int>(), BrowserCapturePlan.pdfPages("0", 5))
    }

    @Test
    fun `video size lines up with the encoder and the bitrate stays sane`() {
        assertEquals(720 to 496, BrowserCapturePlan.videoSize(1440, 1000))
        assertEquals(720 to 720, BrowserCapturePlan.videoSize(1000, 1000))
        assertEquals(96 to 48, BrowserCapturePlan.videoSize(100, 60))
        assertEquals(16 to 16, BrowserCapturePlan.videoSize(3, 2))
        // 用户录屏是每秒 8 帧、最长 3 分钟。
        assertEquals(8, BrowserCapturePlan.RECORD_FPS)
        assertEquals(180_000, BrowserCapturePlan.RECORD_MAX_DURATION_MS)
        val bitrate = BrowserCapturePlan.videoBitrate(720, 496, BrowserCapturePlan.RECORD_FPS)
        assertTrue(bitrate in 800_000..6_000_000)
        assertEquals(6_000_000, BrowserCapturePlan.videoBitrate(4000, 3000, 30))
    }

    // ── captureMethod（1.6.8）：图是怎么抓到的 ──────────────────────────────

    @Test
    fun `capture method names match what the tool description tells the model`() {
        assertEquals("pixelCopy", BrowserCapturePlan.CAPTURE_PIXEL_COPY)
        assertEquals("capturePicture", BrowserCapturePlan.CAPTURE_PICTURE)
        assertEquals("offscreen", BrowserCapturePlan.CAPTURE_OFFSCREEN)
    }

    @Test
    fun `a full page reports the weakest way any of its screens was captured`() {
        // 只抓到一屏：就是那一屏的办法；一屏都没抓到是 null。
        assertEquals("pixelCopy", BrowserCapturePlan.weakerCaptureMethod(null, "pixelCopy"))
        assertEquals("capturePicture", BrowserCapturePlan.weakerCaptureMethod("capturePicture", null))
        assertNull(BrowserCapturePlan.weakerCaptureMethod(null, null))
        // 几屏都是窗口拷的：pixelCopy。
        assertEquals("pixelCopy", BrowserCapturePlan.weakerCaptureMethod("pixelCopy", "pixelCopy"))
        // 截到一半面板被收起，后面一屏退到了软件绘制：按差的报，先后都一样。
        assertEquals("capturePicture", BrowserCapturePlan.weakerCaptureMethod("pixelCopy", "capturePicture"))
        assertEquals("capturePicture", BrowserCapturePlan.weakerCaptureMethod("capturePicture", "pixelCopy"))
        assertEquals("capturePicture", BrowserCapturePlan.weakerCaptureMethod("capturePicture", "capturePicture"))
    }

    @Test
    fun `file names drop path characters and survive empty titles`() {
        assertEquals("Example Domain", BrowserCapturePlan.safeName("Example Domain"))
        assertEquals("a_b_c", BrowserCapturePlan.safeName("a/b:c?"))
        assertEquals("页面", BrowserCapturePlan.safeName(""))
        assertEquals("页面", BrowserCapturePlan.safeName(null))
        assertEquals("页面", BrowserCapturePlan.safeName(" /// "))
        assertEquals("涂鸦zcode 使用引导", BrowserCapturePlan.safeName("涂鸦zcode 使用引导"))
        assertEquals(40, BrowserCapturePlan.safeName("x".repeat(200)).length)
        assertTrue(BrowserCapturePlan.timeStamp(0L).matches(Regex("\\d{8}-\\d{6}")))
    }

    @Test
    fun `paths shown to the user drop the shared-storage prefix`() {
        assertEquals("Download/涂鸦zcode浏览器/截图-20261206-101500.png", BrowserCapturePlan.displayPath("/storage/emulated/0/Download/涂鸦zcode浏览器/截图-20261206-101500.png"))
        assertEquals("/data/user/0/com.tangzhuo.zcode/files/x", BrowserCapturePlan.displayPath("/data/user/0/com.tangzhuo.zcode/files/x"))
    }

    @Test
    fun `a flag from the model counts as true only when it is JSON true`() {
        assertTrue(JsonPrimitive(true).isJsonTrue())
        assertFalse(JsonPrimitive("true").isJsonTrue())
        assertFalse(JsonPrimitive(false).isJsonTrue())
        assertFalse(JsonPrimitive("false").isJsonTrue())
        assertFalse(null.isJsonTrue())
    }

    // ── 给模型的截图（browser_screenshot）──────────────────────────────────

    @Test
    fun `the offscreen viewport is two device pixels per css pixel`() {
        assertEquals(786 to 1650, BrowserCapturePlan.offscreenPixelSize(393))
        assertEquals(320 * 2 to (320 * 2 * 2.1).toInt(), BrowserCapturePlan.offscreenPixelSize(320))
        // 一个 CSS 像素 = 2 个图像像素：dpi 是 160 的两倍
        assertEquals(320, BrowserCapturePlan.offscreenDensityDpi())
    }

    @Test
    fun `the offscreen width falls back to a phone width and stays inside the range`() {
        assertEquals(393, BrowserCapturePlan.offscreenCssWidth(null))
        assertEquals(393, BrowserCapturePlan.offscreenCssWidth(Double.NaN))
        assertEquals(393, BrowserCapturePlan.offscreenCssWidth(0.0))
        assertEquals(393, BrowserCapturePlan.offscreenCssWidth(-5.0))
        assertEquals(960, BrowserCapturePlan.offscreenCssWidth(4000.0))
        assertEquals(320, BrowserCapturePlan.offscreenCssWidth(100.0))
        assertEquals(768, BrowserCapturePlan.offscreenCssWidth(768.0))
    }

    @Test
    fun `a tall screenshot is sent to the model in slices and only the first few`() {
        // 一屏（竖屏比例 2.1）以内：只有一片，不切。
        assertEquals(listOf(0 to 1650), BrowserCapturePlan.inlineSlices(786, 1650))
        // 更长的按片数均分，末尾不剩小边。
        assertEquals(listOf(0 to 1500, 1500 to 3000), BrowserCapturePlan.inlineSlices(786, 3000))
        // 再长也只发前 3 片，总数另算。
        assertEquals(3, BrowserCapturePlan.inlineSlices(786, 8192).size)
        assertEquals(5, BrowserCapturePlan.inlineSliceCount(786, 8192))
        assertEquals(0, BrowserCapturePlan.inlineSlices(786, 8192).first().first)
    }

    @Test
    fun `the jpeg ladder lowers quality first and shrinks only after that`() {
        val small = BrowserCapturePlan.inlineAttempts(600, 1000)
        // 不超过上限尺寸的图不放大、不缩小。
        assertEquals(Triple(600, 1000, 85), small.first())
        assertEquals(listOf(85, 75, 65, 55, 45), small.take(5).map { it.third })
        assertTrue(small.take(5).all { it.first == 600 && it.second == 1000 })
        // 第一轮 5 档都装不下，才缩小一档重新从清楚往糊了降。
        assertTrue(small[5].first < 600 && small[5].third == 85)
        assertEquals(15, small.size)
        // 太长的图先等比缩到最长边不超过 1568。
        val (w, h) = BrowserCapturePlan.fitWithin(786, 6000, 1568)
        assertEquals(Triple(w, h, 85), BrowserCapturePlan.inlineAttempts(786, 6000).first())
    }
}
