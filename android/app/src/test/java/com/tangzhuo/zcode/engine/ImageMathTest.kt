package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.roundToInt

/**
 * 图片的纯计算（ImageMath.kt）：解码前的采样倍数、调色和滤镜的矩阵、锐化的卷积、拼接的排版。
 * 采样这一组盯的是一个真出过的事故：把「缩小几倍」当成「最长边」，超过 2400 万像素的图被缩成 1–2 个像素。
 */
class ImageMathTest {
    private fun decoded(width: Int, height: Int, sample: Int): Long =
        ((width + sample - 1) / sample).toLong() * ((height + sample - 1) / sample)

    /** 不缩也满足的话，这个倍数就不该是它：取到的必须是最小的那个 2 的幂。 */
    private fun assertMinimal(width: Int, height: Int, sample: Int, maxEdge: Int = 0) {
        val w = (width + sample - 1) / sample
        val h = (height + sample - 1) / sample
        assertTrue("($width×$height) ÷ $sample = ${w.toLong() * h} 像素，超过 1200 万", w.toLong() * h <= ImageSampling.SAFE_PIXELS)
        assertTrue("($width×$height) ÷ $sample 的最长边 ${maxOf(w, h)} 超过 $maxEdge", maxEdge <= 0 || maxOf(w, h) <= maxEdge)
        if (sample > 1) {
            val half = sample / 2
            val tooWide = maxEdge > 0 && maxOf((width + half - 1) / half, (height + half - 1) / half) > maxEdge
            assertTrue("($width×$height) ÷ $half 已经够了，不该再缩", tooWide || decoded(width, height, half) > ImageSampling.SAFE_PIXELS)
        }
    }

    @Test
    fun `images within twelve megapixels are not sampled`() {
        assertEquals(1, ImageSampling.sampleSizeFor(4000, 3000))  // 正好 1200 万
        assertEquals(1, ImageSampling.sampleSizeFor(1920, 1080))
        assertEquals(1, ImageSampling.sampleSizeFor(3840, 2160))  // 4K 的一帧，830 万
        assertEquals(1, ImageSampling.sampleSizeFor(1, 1))
    }

    @Test
    fun `twenty megapixels come down to twelve or fewer`() {
        val sample = ImageSampling.sampleSizeFor(5000, 4000)
        assertEquals(2, sample)
        assertEquals(5_000_000L, decoded(5000, 4000, sample))
        assertMinimal(5000, 4000, sample)
    }

    @Test
    fun `forty eight megapixels are halved once`() {
        val sample = ImageSampling.sampleSizeFor(8000, 6000)
        assertEquals(2, sample)                                    // 4000×3000 正好 1200 万
        assertEquals(12_000_000L, decoded(8000, 6000, sample))
        assertMinimal(8000, 6000, sample)
    }

    @Test
    fun `fifty megapixels drop to a quarter and still have millions of pixels`() {
        // 文档里最容易崩的那一档：5000 万像素原样解开要 192MB
        val sample = ImageSampling.sampleSizeFor(8664, 5776)
        assertEquals(4, sample)
        assertEquals(2166L * 1444, decoded(8664, 5776, sample))
        assertMinimal(8664, 5776, sample)
    }

    @Test
    fun `a hundred megapixels are not turned into a couple of pixels`() {
        val sample = ImageSampling.sampleSizeFor(10000, 10000)
        assertEquals(4, sample)
        assertEquals(6_250_000L, decoded(10000, 10000, sample))
        assertMinimal(10000, 10000, sample)
    }

    @Test
    fun `two hundred megapixels can still be looked at`() {
        // 「看图、缩小、压缩：多大都行」——2 亿像素 = 800MB，只能缩小着解
        val sample = ImageSampling.sampleSizeFor(16000, 12500)
        assertEquals(8, sample)
        assertEquals(2000L * 1563, decoded(16000, 12500, sample))
        assertMinimal(16000, 12500, sample)
    }

    @Test
    fun `the sample size is always a power of two`() {
        for ((width, height) in listOf(4001 to 3000, 6000 to 4001, 7215 to 5412, 12000 to 9000, 20000 to 10000)) {
            val sample = ImageSampling.sampleSizeFor(width, height)
            assertEquals("$width×$height", 0, sample and (sample - 1))
            assertMinimal(width, height, sample)
        }
    }

    @Test
    fun `a longest-edge limit is a separate stricter cap`() {
        // 4800 万像素、最长边要 1920：像素数那一档只要缩 2 倍，最长边这一档要缩 8 倍，取严的
        assertEquals(8, ImageSampling.sampleSizeFor(8000, 6000, maxEdge = 1920))
        assertEquals(1000 to 750, ImageSampling.targetSize(8000, 6000, maxEdge = 1920))
        // 4096×3072 略超 1200 万、最长边 2000：缩 2 倍是 2048 还差一点，得缩 4 倍
        assertEquals(4, ImageSampling.sampleSizeFor(4096, 3072, maxEdge = 2000))
        assertEquals(1024 to 768, ImageSampling.targetSize(4096, 3072, maxEdge = 2000))
        // 上限比图还大：不缩
        assertEquals(1, ImageSampling.sampleSizeFor(1000, 800, maxEdge = 4000))
    }

    @Test
    fun `rounding up never lets the pixel cap slip`() {
        // 除不尽的：解码器交出来的宽高是向上取整的
        val sample = ImageSampling.sampleSizeFor(10001, 10001)
        assertEquals(4, sample)
        assertEquals(2501L * 2501, decoded(10001, 10001, sample))
        assertTrue(decoded(10001, 10001, sample) <= ImageSampling.SAFE_PIXELS)
    }

    @Test
    fun `fitting inside an edge never scales up`() {
        assertEquals(960 to 540, ImageSampling.fitInside(1920, 1080, 960))
        assertEquals(500 to 1000, ImageSampling.fitInside(1000, 2000, 1000))
        assertEquals(100 to 100, ImageSampling.fitInside(100, 100, 960))
        assertEquals(500 to 500, ImageSampling.fitInside(500, 500, 0))
        assertEquals(1 to 2000, ImageSampling.fitInside(1, 4000, 2000))
    }

    // ── 调色矩阵 ───────────────────────────────────────────────────────────────

    private fun apply(matrix: FloatArray, red: Int, green: Int, blue: Int): Triple<Int, Int, Int> = Triple(
        (matrix[0] * red + matrix[1] * green + matrix[2] * blue + matrix[4]).roundToInt(),
        (matrix[5] * red + matrix[6] * green + matrix[7] * blue + matrix[9]).roundToInt(),
        (matrix[10] * red + matrix[11] * green + matrix[12] * blue + matrix[14]).roundToInt(),
    )

    @Test
    fun `no adjustment is the identity`() {
        assertTrue(ImageColor.isIdentity(ImageColor.matrix()))
        assertTrue(ImageColor.isIdentity(ImageColor.matrix(0, 0, 0)))
        val identity = ImageColor.matrix()
        assertEquals(Triple(12, 200, 255), apply(identity, 12, 200, 255))
        // 透明度那一行不动
        assertEquals(1f, identity[18], 0f)
        for (index in listOf(3, 8, 13, 15, 16, 17, 19)) assertEquals(0f, identity[index], 0f)
        assertFalse(ImageColor.isIdentity(ImageColor.matrix(brightness = 1)))
    }

    @Test
    fun `gray uses the luminance weights for all three channels`() {
        val gray = ImageColor.matrix(gray = true)
        assertEquals(Triple(76, 76, 76), apply(gray, 255, 0, 0))    // 0.299 × 255
        assertEquals(Triple(150, 150, 150), apply(gray, 0, 255, 0)) // 0.587 × 255
        assertEquals(Triple(29, 29, 29), apply(gray, 0, 0, 255))    // 0.114 × 255
    }

    @Test
    fun `brightness contrast and saturation do what their numbers say`() {
        // 亮度 +100：全黑变成全白
        assertEquals(Triple(255, 255, 255), apply(ImageColor.matrix(brightness = 100), 0, 0, 0))
        // 对比度 +100：以中灰为中心拉到 2 倍
        assertEquals(Triple(72, 72, 72), apply(ImageColor.matrix(contrast = 100), 100, 100, 100))
        // 对比度 -100：压成一片中灰
        assertEquals(Triple(128, 128, 128), apply(ImageColor.matrix(contrast = -100), 10, 200, 90))
        // 饱和度 -100 就是灰度图
        assertEquals(Triple(76, 76, 76), apply(ImageColor.matrix(saturation = -100), 255, 0, 0))
        // 饱和度 +100：每个通道离开灰度更远（红的更红，别的更低），亮度不变
        val saturated = apply(ImageColor.matrix(saturation = 100), 200, 100, 0)
        assertTrue(saturated.first > 200 && saturated.second < 100 && saturated.third < 0)
        fun luma(red: Int, green: Int, blue: Int) = 0.299 * red + 0.587 * green + 0.114 * blue
        assertEquals(luma(200, 100, 0), luma(saturated.first, saturated.second, saturated.third), 1.0)
        // 超出 -100…100 的按边界算，不会算出负的比例
        assertEquals(Triple(128, 128, 128), apply(ImageColor.matrix(contrast = -500), 10, 200, 90))
        // 亮度和对比度一起给：先对比度后亮度
        assertEquals(Triple(127, 127, 127), apply(ImageColor.matrix(brightness = 100, contrast = 100), 0, 0, 0))
    }

    @Test
    fun `sepia warms the picture`() {
        val sepia = apply(ImageColor.matrix(sepia = true), 255, 255, 255)
        assertTrue(sepia.first > sepia.second && sepia.second > sepia.third)
    }

    // ── 锐化 ───────────────────────────────────────────────────────────────────

    private fun gray(value: Int) = (0xFF shl 24) or (value shl 16) or (value shl 8) or value

    @Test
    fun `sharpening leaves a flat area alone and pushes an edge apart`() {
        // 一条 3×3 的带：中间那格比四周亮。锐化后中间更亮、紧挨着的四格更暗
        val strip = intArrayOf(gray(128), gray(128), gray(128), gray(128), gray(255), gray(128), gray(128), gray(128), gray(128))
        val out = IntArray(3)
        ImageColor.sharpenStrip(strip, out, 3, 3)
        assertEquals(gray(1), out[0])      // 5 × 128 − (128 + 128 + 128 + 255)
        assertEquals(gray(255), out[1])    // 5 × 255 − 4 × 128，超过 255，限幅
        assertEquals(gray(1), out[2])
        val flat = IntArray(9) { gray(77) }
        ImageColor.sharpenStrip(flat, out, 3, 3)
        assertEquals(gray(77), out[0])
        assertEquals(gray(77), out[1])
        assertEquals(gray(77), out[2])
    }

    @Test
    fun `sharpening keeps alpha and treats the outside as a copy of the edge`() {
        // 带透明度 0x80 的颜色
        val color = (0x80 shl 24) or (0x10 shl 16) or (0xC8 shl 8) or 0x0A
        val strip = intArrayOf(color, color, color, color, color, color, color, color, color)
        val out = IntArray(3)
        ImageColor.sharpenStrip(strip, out, 3, 3)
        assertEquals(color, out[0])  // 四周和中间一样的颜色：不变
        assertEquals(color, out[2])
        // 一行 3 格、左右贴边：贴边那格的「外面」按重复最边上一格算
        val single = intArrayOf(gray(10), gray(200), gray(10))
        val three = IntArray(9)
        System.arraycopy(single, 0, three, 0, 3)
        System.arraycopy(single, 0, three, 3, 3)
        System.arraycopy(single, 0, three, 6, 3)
        ImageColor.sharpenStrip(three, out, 3, 3)
        assertEquals(gray(0), out[0])
        assertEquals(gray(255), out[1])
        assertEquals(gray(0), out[2])
    }

    // ── 拼接 ───────────────────────────────────────────────────────────────────

    @Test
    fun `a long image unifies the width and never widens a narrow one`() {
        val plan = StitchPlan.compute(listOf(2000 to 1000, 1000 to 1000, 500 to 1000), StitchPlan.Layout.VERTICAL)
        assertEquals(1080, plan.canvasWidth)   // 统一宽度 = 第一张的宽度，上限 1080
        // 比它宽的缩到 1080；比它窄的不放大
        assertEquals(listOf(1080 to 540, 1000 to 1000, 500 to 1000), plan.targets)
        assertEquals(540 + 1000 + 1000, plan.canvasHeight)
    }

    @Test
    fun `a row unifies the height instead`() {
        val plan = StitchPlan.compute(listOf(1000 to 2000, 1000 to 1000), StitchPlan.Layout.HORIZONTAL)
        assertEquals(1540, plan.canvasWidth)
        assertEquals(1080, plan.canvasHeight)
        assertEquals(listOf(540 to 1080, 1000 to 1000), plan.targets)
    }

    @Test
    fun `a grid gives every picture the same cell`() {
        val plan = StitchPlan.compute(List(5) { 1920 to 1080 }, StitchPlan.Layout.GRID, columns = 3)
        assertEquals(1080, plan.cellWidth)
        assertEquals(608, plan.cellHeight)
        assertEquals(3240, plan.canvasWidth)   // 3 列
        assertEquals(1216, plan.canvasHeight)  // 2 行
        assertEquals(5, plan.targets.size)
        for (target in plan.targets) assertTrue(target.first <= 1080 && target.second <= 608)
        // 列数不写就是 3
        val (layout, columns) = StitchPlan.layoutOf("grid", null)!!
        assertEquals(StitchPlan.Layout.GRID, layout)
        assertEquals(3, columns)
    }

    @Test
    fun `the canvas never goes past twenty four megapixels`() {
        for (count in listOf(30, 40, 80)) {
            val plan = StitchPlan.compute(List(count) { 1920 to 1080 }, StitchPlan.Layout.VERTICAL)
            assertTrue("$count 张：${plan.canvasWidth} × ${plan.canvasHeight}", plan.canvasWidth.toLong() * plan.canvasHeight <= 24_000_000)
            assertEquals(count, plan.targets.size)
        }
    }

    @Test
    fun `layout names are strict`() {
        assertEquals(StitchPlan.Layout.VERTICAL to 1, StitchPlan.layoutOf("vertical", null))
        assertEquals(StitchPlan.Layout.VERTICAL to 1, StitchPlan.layoutOf(" Vertical ", null))
        assertEquals(StitchPlan.Layout.GRID to 7, StitchPlan.layoutOf("grid", 7))
        assertEquals(StitchPlan.Layout.GRID to 12, StitchPlan.layoutOf("grid", 50))  // 最多 12 列
        assertEquals(StitchPlan.Layout.HORIZONTAL to 1, StitchPlan.layoutOf("horizontal", null))
        assertNull(StitchPlan.layoutOf("diagonal", null))
        assertNull(StitchPlan.layoutOf("", null))
    }
}
