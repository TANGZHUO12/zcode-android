package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.ceil
import kotlin.math.sqrt

/**
 * 视频的纯计算（VideoMath.kt）：缩放的目标尺寸（含竖屏、含旋转）、压体积该用的码率、联系表的网格。
 * 缩放这一组盯的是：以前 scale:"720p" 写死 1280×720 再裁切，竖屏的只剩中间三分之一高。
 */
class VideoMathTest {
    @Test
    fun `a rotated video is stored sideways`() {
        assertEquals(1920 to 1080, VideoSizing.displaySize(1920, 1080, 0))
        assertEquals(1920 to 1080, VideoSizing.displaySize(1920, 1080, 180))
        assertEquals(1920 to 1080, VideoSizing.displaySize(1920, 1080, 360))
        assertEquals(1080 to 1920, VideoSizing.displaySize(1920, 1080, 90))
        assertEquals(1080 to 1920, VideoSizing.displaySize(1920, 1080, 270))
        assertEquals(1080 to 1920, VideoSizing.displaySize(1920, 1080, -90))
    }

    @Test
    fun `720p means the short side becomes 720 without cropping or stretching`() {
        assertEquals(1280 to 720, VideoSizing.scaleTarget("720p", 1920, 1080))
        // 竖屏（显示方向 1080×1920）：缩成 720×1280，不是裁成中间一条
        assertEquals(720 to 1280, VideoSizing.scaleTarget("720p", 1080, 1920))
        // 4:3 的保持 4:3
        assertEquals(960 to 720, VideoSizing.scaleTarget("720p", 1440, 1080))
        assertEquals(720 to 720, VideoSizing.scaleTarget("720p", 1080, 1080))
        assertEquals(854 to 480, VideoSizing.scaleTarget("480p", 1280, 720))
        assertEquals(1080 to 1920, VideoSizing.scaleTarget("1080p", 2160, 3840))
    }

    @Test
    fun `scaling never blows a video up`() {
        assertNull(VideoSizing.scaleTarget("1080p", 1080, 1920))   // 短边已经是 1080
        assertNull(VideoSizing.scaleTarget("720p", 1280, 720))
        assertNull(VideoSizing.scaleTarget("480p", 640, 480))
        assertNull(VideoSizing.scaleTarget("2160p", 1920, 1080))
        assertNull(VideoSizing.scaleTarget(" 4K ", 3840, 2160))
    }

    @Test
    fun `target sizes are even so the encoder takes them`() {
        // 1920×1088 这种比 16 的倍数多一点的：按比例算是 1270.6，取偶数
        assertEquals(1272 to 720, VideoSizing.scaleTarget("720p", 1920, 1088))
        for ((width, height) in listOf(1919 to 1081, 1081 to 1919, 1441 to 1079, 1080 to 2340, 1920 to 1080)) {
            for (spec in listOf("480p", "720p", "1080p")) {
                val target = VideoSizing.scaleTarget(spec, width, height) ?: continue
                assertEquals("$spec on ${width}×$height", 0, target.first % 2)
                assertEquals("$spec on ${width}×$height", 0, target.second % 2)
                // 短边正好是那一档（最多差一个像素的取整）
                val shortSide = spec.dropLast(1).toInt()
                assertTrue("$spec on ${width}×$height", minOf(target.first, target.second) in shortSide - 1..shortSide)
            }
        }
    }

    @Test
    fun `a box scales into the box and does not blow up small videos`() {
        assertEquals(1280 to 720, VideoSizing.scaleTarget("1280x720", 1920, 1080))
        // 横屏的视频放进竖屏的框：框是 1080×1920，Media3 等比缩进去再加边
        assertEquals(1080 to 1920, VideoSizing.scaleTarget("1080x1920", 1920, 1080))
        assertEquals(720 to 1280, VideoSizing.scaleTarget("720x1280", 1080, 1920))
        assertEquals(1920 to 1080, VideoSizing.scaleTarget("1920X1080", 3840, 2160))
        assertEquals(1920 to 1080, VideoSizing.scaleTarget("1920×1080", 3840, 2160))
        assertEquals(1282 to 722, VideoSizing.scaleTarget("1281x721", 5000, 4000))
        // 本来就装得下：不动
        assertNull(VideoSizing.scaleTarget("640x360", 640, 360))
        assertNull(VideoSizing.scaleTarget("1280x720", 640, 360))
    }

    @Test
    fun `a scale spec that makes no sense is ignored`() {
        for (bad in listOf("", "abc", "720", "0x100", "x100", "100x", "1x2x3", "high")) {
            assertNull(bad, VideoSizing.scaleTarget(bad, 1920, 1080))
        }
        assertNull(VideoSizing.scaleTarget("720p", 0, 0))
        assertNull(VideoSizing.scaleTarget("1280x720", 0, 0))
    }

    @Test
    fun `the bitrate for a size target`() {
        // 10MB、60 秒：总码率 1333 kbps，留一成、再扣掉音轨的 128k，画面 1072 kbps
        assertEquals(1_072_000L, VideoSizing.bitrateForBytes(10_000_000, 60_000))
        // 去掉音轨：那 128k 让给画面
        assertEquals(1_200_000L, VideoSizing.bitrateForBytes(10_000_000, 60_000, hasAudio = false))
        // 再低也不低于 300 kbps：1MB 想装 5 分钟装不下，如实说压不到，不给出一个看不清的码率
        assertEquals(300_000L, VideoSizing.bitrateForBytes(1_000_000, 300_000))
        assertEquals(300_000L, VideoSizing.bitrateForBytes(100_000, 60_000))
        // 时长不知道、或者没给体积：不指定码率
        assertEquals(0L, VideoSizing.bitrateForBytes(10_000_000, 0))
        assertEquals(0L, VideoSizing.bitrateForBytes(0, 60_000))
        // 片子长一倍、同样的体积：总码率减半，扣掉的音轨不变
        assertEquals(472_000L, VideoSizing.bitrateForBytes(10_000_000, 120_000))
    }

    @Test
    fun `sizes are spelled out for the model`() {
        assertEquals("1.4MB", VideoSizing.humanBytes(1_500_000))
        assertEquals("292.9KB", VideoSizing.humanBytes(300_000))
        assertEquals("3.0GB", VideoSizing.humanBytes(3L shl 30))
        assertEquals("512 字节", VideoSizing.humanBytes(512))
    }

    @Test
    fun `too many timestamps keep both ends`() {
        // 40 个时间点只留 24 个：均匀地留，头尾都在（砍后半截的话片子的后一半一帧都看不到）
        val picked = VideoSizing.pickEvenly((0 until 40).map { it.toLong() }, 24)
        assertEquals(24, picked.size)
        assertEquals(0L, picked.first())
        assertEquals(39L, picked.last())
        assertEquals(picked, picked.distinct().sorted())
        assertEquals(listOf(5L, 9L), VideoSizing.pickEvenly(listOf(5L, 9L), 24))
        assertEquals(emptyList<Long>(), VideoSizing.pickEvenly(emptyList(), 24))
        assertEquals(emptyList<Long>(), VideoSizing.pickEvenly(listOf(1L, 2L, 3L), 0))
        assertEquals(listOf(0L), VideoSizing.pickEvenly((0 until 10).map { it.toLong() }, 1))
        assertEquals(listOf(0L, 3L), VideoSizing.pickEvenly((0 until 4).map { it.toLong() }, 2))
    }

    @Test
    fun `twenty four portrait frames fit in four megapixels`() {
        // 以前每帧宽 960 竖着摞：960 × 四万多像素，一张就上百 MB
        val layout = ContactSheet.layout(24, 1080, 1920)
        assertEquals(4, layout.columns)
        assertEquals(6, layout.rows)
        assertEquals(306, layout.cellWidth)
        assertEquals(544, layout.cellHeight)
        assertEquals(1224, layout.sheetWidth)
        assertEquals(3264, layout.sheetHeight)
        assertTrue(layout.sheetWidth.toLong() * layout.sheetHeight <= 4_000_000)
        // 格子是 9:16 的，竖屏的帧放进去不会被裁
        assertEquals(9.0 / 16, layout.cellWidth.toDouble() / layout.cellHeight, 0.01)
    }

    @Test
    fun `landscape frames fill the width`() {
        val layout = ContactSheet.layout(6, 1920, 1080)
        assertEquals(3, layout.columns)
        assertEquals(2, layout.rows)
        assertEquals(480, layout.cellWidth)
        assertEquals(270, layout.cellHeight)
        assertEquals(1440, layout.sheetWidth)
        assertEquals(540, layout.sheetHeight)
        assertEquals(960 to 270, layout.cellAt(5))
        assertEquals(0 to 0, layout.cellAt(0))
        assertEquals(480 to 270, layout.cellAt(4))
    }

    @Test
    fun `a single frame is just the frame`() {
        val layout = ContactSheet.layout(1, 1920, 1080)
        assertEquals(1, layout.columns)
        assertEquals(1, layout.rows)
        assertEquals(480, layout.sheetWidth)
        assertEquals(270, layout.sheetHeight)
    }

    @Test
    fun `columns grow to nearly square and stop at four`() {
        assertEquals(2 to 1, ContactSheet.layout(2, 1920, 1080).let { it.columns to it.rows })
        assertEquals(2 to 2, ContactSheet.layout(4, 1920, 1080).let { it.columns to it.rows })
        assertEquals(3 to 2, ContactSheet.layout(5, 1920, 1080).let { it.columns to it.rows })
        assertEquals(3 to 3, ContactSheet.layout(9, 1920, 1080).let { it.columns to it.rows })
        assertEquals(4 to 3, ContactSheet.layout(10, 1920, 1080).let { it.columns to it.rows })
        assertEquals(4 to 4, ContactSheet.layout(16, 1920, 1080).let { it.columns to it.rows })
        assertEquals(4 to 5, ContactSheet.layout(17, 1920, 1080).let { it.columns to it.rows })
    }

    @Test
    fun `the size after changing the aspect ratio is what media3 computes`() {
        // Media3 改比例（加边不裁）是「宽、高里有一个不变，另一个跟着比例走」：
        // 目标比例比画面更宽 → 高不变；不然 → 宽不变。
        // 所以横屏改 1:1 是 1920×1920（宽不变、高变成 1920），不是 1080×1080
        assertEquals(1920 to 1920, VideoSizing.sizeForAspectRatio(1920, 1080, 1f))
        // 竖屏（1080×1920）改 1:1：目标比例比画面宽 → 高不变，宽变成 1920
        assertEquals(1920 to 1920, VideoSizing.sizeForAspectRatio(1080, 1920, 1f))
        // 横屏改 9:16（比画面更高）：宽不变，高 = 1920 ÷ 9/16
        assertEquals(1920 to 3413, VideoSizing.sizeForAspectRatio(1920, 1080, 9f / 16f))
        // 竖屏改 16:9（比画面更宽）：高不变，宽 = 1920 × 16/9
        assertEquals(3413 to 1920, VideoSizing.sizeForAspectRatio(1080, 1920, 16f / 9f))
        // 4:3 改 16:9：高不变，宽变成 1920
        assertEquals(1920 to 1080, VideoSizing.sizeForAspectRatio(1440, 1080, 16f / 9f))
        // 比例没变：尺寸也不变
        assertEquals(1920 to 1080, VideoSizing.sizeForAspectRatio(1920, 1080, 16f / 9f))
        assertEquals(1080 to 1920, VideoSizing.sizeForAspectRatio(1080, 1920, 9f / 16f))
        // 认不出的比例：尺寸不动
        assertEquals(1920 to 1080, VideoSizing.sizeForAspectRatio(1920, 1080, 0f))
        assertEquals(1920 to 1080, VideoSizing.sizeForAspectRatio(1920, 1080, Float.NaN))
    }

    @Test
    fun `a compression step after an aspect change is sized from the new frame`() {
        // 1920×1080 改成 1:1 是 1920×1920，再缩到 720p 是 720×720。
        // 按改比例之前的尺寸算会得到 1280×720：方画面放进去左右多出两条黑边。
        val square = VideoSizing.sizeForAspectRatio(1920, 1080, 1f)
        assertEquals(1920 to 1920, square)
        assertEquals(720 to 720, VideoSizing.scaleTarget("720p", square.first, square.second))
        assertEquals(480 to 480, VideoSizing.scaleTarget("480p", square.first, square.second))
        assertEquals(1280 to 720, VideoSizing.scaleTarget("720p", 1920, 1080))
        // 竖屏 1080×1920 改成 1:2（更高）是 1080×2160，再缩到 720p 是 720×1440
        val tall = VideoSizing.sizeForAspectRatio(1080, 1920, 0.5f)
        assertEquals(1080 to 2160, tall)
        assertEquals(720 to 1440, VideoSizing.scaleTarget("720p", tall.first, tall.second))
        // 横屏 1280×720 改成 9:16（更高）是 1280×2276，再缩到 720p 是 720×1280
        val tallNarrow = VideoSizing.sizeForAspectRatio(1280, 720, 9f / 16f)
        assertEquals(1280 to 2276, tallNarrow)
        assertEquals(720 to 1280, VideoSizing.scaleTarget("720p", tallNarrow.first, tallNarrow.second))
        // 改完比例短边已经不到 720 的不用再缩
        val small = VideoSizing.sizeForAspectRatio(640, 360, 9f / 16f)
        assertEquals(640 to 1138, small)
        assertNull(VideoSizing.scaleTarget("720p", small.first, small.second))
    }

    // ── 规格封顶：默认 1080p，不做 4K 输出 ─────────────────────────────────────

    @Test
    fun `a 4k input without a scale comes out as 1080p`() {
        assertEquals(1920 to 1080, VideoSizing.firstStep("", 3840, 2160)?.let { it.width to it.height })
        assertEquals(1080 to 1920, VideoSizing.firstStep("", 2160, 3840)?.let { it.width to it.height })
        assertEquals(VideoSizing.SizeStep(1920, 1080, "输入是 3840×2160，已按 1080p 输出"), VideoSizing.firstStep("  ", 3840, 2160))
        assertEquals(VideoSizing.SizeStep(1080, 1920, "输入是 2160×3840，已按 1080p 输出"), VideoSizing.firstStep("", 2160, 3840))
    }

    @Test
    fun `input that is already within 1080p is left alone`() {
        assertNull(VideoSizing.firstStep("", 1280, 720))
        assertNull(VideoSizing.firstStep("", 1920, 1080))
        assertNull(VideoSizing.firstStep("", 1080, 1920))
        assertNull(VideoSizing.firstStep("", 1919, 1088))
        assertNull(VideoSizing.firstStep("", 0, 0))
        assertNull(VideoSizing.capped(1280, 720))
        assertNull(VideoSizing.capped(1920, 1080))
        assertNull(VideoSizing.capped(3840, 2160, maxEdge = 0))
    }

    @Test
    fun `capping keeps the aspect ratio with even sides`() {
        assertEquals(1920 to 1080, VideoSizing.capped(2560, 1440))
        assertEquals(1920 to 800, VideoSizing.capped(3840, 1600))
        assertEquals(800 to 1920, VideoSizing.capped(1600, 3840))
        assertEquals(1920 to 1920, VideoSizing.capped(2400, 2400))
        // 2160 × 1920 ÷ 4096 = 1012.5：取整 1013，再取偶数 1014
        assertEquals(1920 to 1014, VideoSizing.capped(4096, 2160))
        // 很窄的一条：短边再小也不少于 2
        assertEquals(1920 to 48, VideoSizing.capped(4000, 100))
        assertEquals(960 to 540, VideoSizing.capped(3840, 2160, maxEdge = 960))
        for ((width, height) in listOf(3000 to 2000, 7680 to 4320, 2160 to 3840, 4000 to 1000, 4032 to 3024)) {
            val capped = VideoSizing.capped(width, height)!!
            assertEquals("$width×$height 长边要正好 1920", 1920, maxOf(capped.first, capped.second))
            assertEquals(0, capped.first % 2)
            assertEquals(0, capped.second % 2)
            // 不裁不变形：比例和原来差不到一个像素
            assertEquals(width.toDouble() / height, capped.first.toDouble() / capped.second, 0.02)
        }
    }

    @Test
    fun `a portrait shot is measured the same way as everywhere else`() {
        // 竖拍的视频存的是横的、靠旋转 90 度立起来：先换成显示方向（和 video_edit 的其它处理是同一个换算），再封顶
        val (displayWidth, displayHeight) = VideoSizing.displaySize(3840, 2160, 90)
        assertEquals(2160 to 3840, displayWidth to displayHeight)
        assertEquals(1080 to 1920, VideoSizing.capped(displayWidth, displayHeight))
        assertEquals(1080 to 1920, VideoSizing.firstStep("", displayWidth, displayHeight)?.let { it.width to it.height })
        // 不转的话（横的 4K）是 1920×1080，两个方向不会混
        assertEquals(1920 to 1080, VideoSizing.capped(3840, 2160))
    }

    @Test
    fun `a scale that is given is followed`() {
        // 给了 scale 就照 scale，不再封顶，也不提醒
        assertEquals(VideoSizing.SizeStep(1280, 720, null), VideoSizing.firstStep("720p", 3840, 2160))
        assertEquals(VideoSizing.SizeStep(1920, 1080, null), VideoSizing.firstStep("1080p", 3840, 2160))
        assertEquals(VideoSizing.SizeStep(1080, 1920, null), VideoSizing.firstStep("1080p", 2160, 3840))
        assertEquals(VideoSizing.SizeStep(960, 540, null), VideoSizing.firstStep("960x540", 3840, 2160))
        // 明说了要比 1080p 大的框，也照它（那是模型自己要的）
        assertEquals(VideoSizing.SizeStep(2560, 1440, null), VideoSizing.firstStep("2560x1440", 3840, 2160))
        assertNull(VideoSizing.firstStep("720p", 1280, 720))
    }

    @Test
    fun `a scale that does nothing still gets capped and says so`() {
        // 写错的 scale 不能让一条 4K 的片子悄悄溜出去
        assertEquals(VideoSizing.SizeStep(1920, 1080, "输入是 3840×2160，scale「abc」没认出来，已按 1080p 输出"), VideoSizing.firstStep("abc", 3840, 2160))
        // 片子本来就在它说的框里、短边本来就没到那一档：scale 没让它变小
        assertEquals(VideoSizing.SizeStep(1920, 1080, "输入是 3840×2160，scale「3840x2160」没让它变小，已按 1080p 输出"), VideoSizing.firstStep("3840x2160", 3840, 2160))
        assertEquals(
            VideoSizing.SizeStep(1920, 1080, "输入是 3840×2160，scale「2160p」没让它变小，已按 1080p 输出"),
            VideoSizing.firstStep("2160p", 3840, 2160),
        )
        // 本来就不超过 1080p 的：scale 没起作用也无所谓，什么都不做
        assertNull(VideoSizing.firstStep("abc", 1280, 720))
    }

    @Test
    fun `the frame box given to video_make is capped too`() {
        // 给 3840×2160：帧等比缩进这个框，框自己封顶到长边 1920
        assertEquals(1920 to 1080, VideoSizing.cappedBox(3840, 2160))
        assertEquals(1080 to 1920, VideoSizing.cappedBox(2160, 3840))
        assertEquals(1920 to 540, VideoSizing.cappedBox(3840, 1080))
        // 不超过的不动（只把宽高取成偶数）
        assertEquals(1920 to 1080, VideoSizing.cappedBox(1920, 1080))
        assertEquals(1280 to 720, VideoSizing.cappedBox(1280, 720))
        assertEquals(1282 to 722, VideoSizing.cappedBox(1281, 721))
        // 2561×1441 先取偶数成 2562×1442，1442 × 1920 ÷ 2562 = 1080.65 → 1081 → 取偶数 1082
        assertEquals(1920 to 1082, VideoSizing.cappedBox(2561, 1441))
        assertEquals(1920 to 1920, VideoSizing.cappedBox(2000, 2000))
        assertEquals(2 to 2, VideoSizing.cappedBox(1, 1))
    }

    @Test
    fun `capping only makes things smaller so the compression rounds are not affected`() {
        // 压体积那两轮是在封顶之后的尺寸上再往小缩：先封顶到 1080p，再缩到 720p，和直接从 4K 缩到 720p 是同一个比例
        val capped = VideoSizing.firstStep("", 3840, 2160)!!
        assertEquals(1280 to 720, VideoSizing.scaleTarget("720p", capped.width, capped.height))
        assertEquals(854 to 480, VideoSizing.scaleTarget("480p", capped.width, capped.height))
        assertEquals(1920, VideoSizing.MAX_OUTPUT_EDGE)
        assertEquals("输入是 3840×2160，已按 1080p 输出", VideoSizing.cappedNote(3840, 2160))
    }

    @Test
    fun `no frame count or shape breaks the limits`() {
        for (count in 1..24) {
            for ((width, height) in listOf(1920 to 1080, 1080 to 1920, 1440 to 1080, 1080 to 1080, 3840 to 2160, 0 to 0)) {
                val what = "$count 帧 ${width}×${height}"
                val layout = ContactSheet.layout(count, width, height)
                assertEquals("$what 至少 1 列", maxOf(1, ceil(sqrt(count.toDouble())).toInt()).coerceAtMost(4), layout.columns)
                assertTrue("$what 每格宽 ${layout.cellWidth} 超过 480", layout.cellWidth <= 480)
                assertTrue("$what 整张图 ${layout.sheetWidth}×${layout.sheetHeight} 超过 400 万像素", layout.sheetWidth.toLong() * layout.sheetHeight <= 4_000_000)
                assertTrue("$what 放不下 $count 帧", (layout.columns * layout.rows) >= count)
                assertEquals("$what 宽要是偶数", 0, layout.cellWidth % 2)
                assertEquals("$what 高要是偶数", 0, layout.cellHeight % 2)
                assertTrue(layout.sheetHeight > 0)
            }
        }
    }
}
