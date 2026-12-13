package com.tangzhuo.zcode.engine

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.min
import kotlin.math.roundToLong

/**
 * 音频的流式管线（AudioPipeline.kt）：声道转换、重采样、裁剪、混音、音量 / 淡入淡出、WAV。
 * 这些都在 JVM 上跑，不碰安卓框架；解码器和编码器那一层（AudioCodec.kt）只有真机能验。
 */
class AudioPipelineTest {
    @get:Rule
    val temporary = TemporaryFolder()

    /** 把交下来的采样都收起来，好对着看。[channels] 是这一路几个声道（accept 说的是「多少帧」）。 */
    private class Collector(private val channels: Int = 1) : PcmSink {
        val samples = ShortArray(1 shl 16)
        var count = 0
        var finished = false

        override fun accept(samples: ShortArray, offset: Int, frames: Int) {
            System.arraycopy(samples, offset, this.samples, count, frames * channels)
            count += frames * channels
        }

        override fun finish() {
            finished = true
        }

        override fun close() {
            count = 0
        }

        fun toList(): List<Int> = samples.take(count).map { it.toInt() }
    }

    private fun shorts(vararg values: Int): ShortArray = ShortArray(values.size) { values[it].toShort() }

    /** 交错的两声道：左声道是帧号，右声道是帧号加上 [second]。 */
    private fun stereoRamp(frames: Int, second: Int): ShortArray = ShortArray(frames * 2) { (it / 2 + (if (it % 2 == 1) second else 0)).toShort() }

    private fun resample(input: ShortArray, channels: Int, from: Int, to: Int, block: Int = input.size / channels): Collector {
        val out = Collector(channels)
        val resampler = LinearResampler(out, from, to, channels)
        var at = 0
        while (at < input.size) {
            val frames = min(block, (input.size - at) / channels)
            resampler.accept(input, at, frames)
            at += frames * channels
        }
        resampler.finish()
        return out
    }

    private fun track(vararg values: Int): TrackBuffer {
        val buffer = TrackBuffer(1)
        buffer.accept(shorts(*values), 0, values.size)
        buffer.finish()
        return buffer
    }

    // ── 声道 ───────────────────────────────────────────────────────────────────

    @Test
    fun `mono is copied into both channels`() {
        val out = Collector(channels = 2)
        ChannelConverter(out, from = 1, to = 2).accept(shorts(1, 2, 3), 0, 3)
        assertEquals(listOf(1, 1, 2, 2, 3, 3), out.toList())
    }

    @Test
    fun `stereo is averaged to mono frame by frame`() {
        val out = Collector()
        ChannelConverter(out, from = 2, to = 1).accept(shorts(10, 20, 30, 44, -100, 100), 0, 3)
        // 以前的转换没有按帧算，左右声道会串。现在 (10, 20) 是一帧、(30, 44) 是另一帧
        assertEquals(listOf(15, 37, 0), out.toList())
    }

    @Test
    fun `six channels come down to two without mixing unrelated channels`() {
        val out = Collector(channels = 2)
        ChannelConverter(out, from = 6, to = 2).accept(shorts(1, 2, 3, 4, 5, 6), 0, 1)
        assertEquals(listOf(3, 4), out.toList())   // 左 = (1 + 3 + 5) ÷ 3，右 = (2 + 4 + 6) ÷ 3
    }

    @Test
    fun `the same channel count passes straight through and big blocks are handled`() {
        val out = Collector(channels = 2)
        ChannelConverter(out, from = 2, to = 2).accept(shorts(1, 2), 0, 1)
        assertEquals(listOf(1, 2), out.toList())
        // 一块比 4096 帧大：分几块处理，不丢
        val wide = Collector(channels = 2)
        ChannelConverter(wide, from = 1, to = 2).accept(ShortArray(5000) { it.toShort() }, 0, 5000)
        assertEquals(10_000, wide.count)
        assertEquals(listOf(4999, 4999), wide.toList().takeLast(2))
    }

    // ── 重采样 ─────────────────────────────────────────────────────────────────

    @Test
    fun `44_1k to 48k follows the same ramp`() {
        val input = ShortArray(1000) { it.toShort() }
        val out = resample(input, 1, 44_100, 48_000)
        assertEquals((1000 * 48_000.0 / 44_100).roundToLong().toInt(), out.count)
        assertEquals(1088, out.count)
        for (index in 0 until out.count) assertEquals("第 $index 个采样", index * 44_100.0 / 48_000, out.samples[index].toDouble(), 1.0)
    }

    @Test
    fun `48k to 44_1k follows the same ramp`() {
        val input = ShortArray(1000) { it.toShort() }
        val out = resample(input, 1, 48_000, 44_100)
        assertEquals((1000 * 44_100.0 / 48_000).roundToLong().toInt(), out.count)
        assertEquals(919, out.count)
        for (index in 0 until out.count) assertEquals("第 $index 个采样", index * 48_000.0 / 44_100, out.samples[index].toDouble(), 1.0)
    }

    @Test
    fun `resampling is interpolation not nearest neighbour`() {
        // 2 个采样 0 和 100，升到 1.5 倍：中间那个输出落在输入的 0.667 处，是 67，不是 0 也不是 100
        assertEquals(listOf(0, 67, 100), resample(shorts(0, 100), 1, 20_000, 30_000).toList())
        // 降到 1/3：每 3 个取 1 个，值正好落在原采样上
        val third = resample(ShortArray(3000) { it.toShort() }, 1, 48_000, 16_000)
        assertEquals(1000, third.count)
        for (index in 0 until third.count) assertEquals(index * 3, third.samples[index].toInt())
    }

    @Test
    fun `the same rate is a passthrough`() {
        val input = ShortArray(1000) { (it * 7).toShort() }
        val out = resample(input, 1, 48_000, 48_000)
        assertEquals(1000, out.count)
        assertArrayEquals(input, out.samples.copyOf(1000))
    }

    @Test
    fun `resampling keeps the channels apart across block boundaries`() {
        // 左声道是一条斜线，右声道是同一条斜线抬高 10000：重采样之后还得各走各的（以前的最近邻重采样会串道）
        val frames = 2000
        val out = resample(stereoRamp(frames, 10_000), 2, 48_000, 44_100, block = 333)
        assertEquals((frames * 44_100.0 / 48_000).roundToLong().toInt(), out.count / 2)
        for (frame in 0 until out.count / 2) {
            assertEquals("左声道第 $frame 帧", frame * 48_000.0 / 44_100, out.samples[frame * 2].toDouble(), 1.0)
            assertEquals("右声道第 $frame 帧", frame * 48_000.0 / 44_100 + 10_000, out.samples[frame * 2 + 1].toDouble(), 1.0)
        }
    }

    @Test
    fun `upsampling a tiny clip keeps its length`() {
        // 只有 1 帧：输出还是这一帧的量（按比例），不会凭空多出半秒
        val out = resample(shorts(-7), 1, 8_000, 48_000)
        assertEquals(6, out.count)
        assertTrue(out.toList().all { it == -7 })
    }

    // ── 裁剪 ───────────────────────────────────────────────────────────────────

    @Test
    fun `trimming keeps only the wanted range and tells the source to stop`() {
        val out = Collector()
        val trim = TrimStage(out, channels = 1, startFrame = 10, endFrame = 20)
        try {
            trim.accept(ShortArray(100) { it.toShort() }, 0, 100)
            fail("过了终点应该叫上游别再喂了")
        } catch (done: PipelineDone) {
            // 预期
        }
        assertEquals((10 until 20).toList(), out.toList())
    }

    @Test
    fun `trimming across several blocks`() {
        val out = Collector()
        val trim = TrimStage(out, 1, 5, 12)
        try {
            trim.accept(shorts(0, 1, 2, 3), 0, 4)
            trim.accept(shorts(4, 5, 6, 7, 8, 9), 0, 6)
            trim.accept(shorts(10, 11, 12, 13), 0, 4)
            trim.accept(shorts(20), 0, 1)
            fail("第四块不该被喂进来")
        } catch (done: PipelineDone) {
            // 预期
        }
        assertEquals(listOf(5, 6, 7, 8, 9, 10, 11), out.toList())
    }

    // ── 音量、淡入淡出 ─────────────────────────────────────────────────────────

    @Test
    fun `gain fade in and fade out`() {
        val out = Collector()
        val stage = DynamicsStage(out, channels = 1, gain = 2.0, fadeInFrames = 4, fadeOutFrames = 4)
        stage.accept(shorts(1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 30000), 0, 10)
        // 淡出要等结尾才知道从哪儿开始：没收到「没有了」之前先压着最后 4 帧
        assertEquals(listOf(0, 500, 1000, 1500, 2000, 2000), out.toList())
        stage.finish()
        assertEquals(listOf(0, 500, 1000, 1500, 2000, 2000, 1500, 1000, 500, 0), out.toList())
    }

    @Test
    fun `clipping stays within sixteen bit`() {
        val out = Collector()
        val stage = DynamicsStage(out, 1, gain = 2.0, fadeInFrames = 0, fadeOutFrames = 0)
        stage.accept(shorts(20_000, -20_000, 100), 0, 3)
        stage.finish()
        assertEquals(listOf(32_767, -32_768, 200), out.toList())
    }

    @Test
    fun `a fade out longer than the clip still fades to zero`() {
        // 片子只有 3 帧、淡出写了 10 帧：按实际长度淡出，不能整段都压成静音（以前收尾时读错了缓冲的位置）
        val out = Collector()
        val stage = DynamicsStage(out, 1, gain = 1.0, fadeInFrames = 0, fadeOutFrames = 10)
        stage.accept(shorts(900, 900, 900), 0, 3)
        stage.finish()
        assertEquals(listOf(600, 300, 0), out.toList())
        // 7 帧、淡出 4 帧：前 3 帧原样；压着的 4 帧绕了一圈（缓冲在中间写满过），收尾时还要按先后顺序交出去
        val longer = Collector()
        val seven = DynamicsStage(longer, 1, gain = 1.0, fadeInFrames = 0, fadeOutFrames = 4)
        seven.accept(shorts(10, 20, 30, 40, 50, 60, 70), 0, 7)
        seven.finish()
        assertEquals(listOf(10, 20, 30, 30, 25, 15, 0), longer.toList())
    }

    @Test
    fun `a fade out on a clip much longer than the fade`() {
        // 20 帧、淡出 4 帧：前 16 帧原样、越靠结尾越小声，最后一帧为 0
        val out = Collector()
        val stage = DynamicsStage(out, 1, gain = 1.0, fadeInFrames = 0, fadeOutFrames = 4)
        stage.accept(ShortArray(20) { 800.toShort() }, 0, 20)
        stage.finish()
        val values = out.toList()
        assertEquals(20, values.size)
        assertEquals(listOf(800, 800, 800, 800, 800, 800, 800, 800, 800, 800, 800, 800, 800, 800, 800, 800, 600, 400, 200, 0), values)
    }

    @Test
    fun `nothing to do is a passthrough`() {
        val out = Collector(channels = 2)
        val stage = DynamicsStage(out, 2, gain = 1.0, fadeInFrames = 0, fadeOutFrames = 0)
        stage.accept(shorts(1, 2, 3, 4), 0, 2)
        stage.finish()
        assertEquals(listOf(1, 2, 3, 4), out.toList())
        assertTrue(out.finished)
    }

    // ── 混音 ───────────────────────────────────────────────────────────────────

    @Test
    fun `a second track is laid over the first at its offset`() {
        val out = Collector()
        val mix = MixStage(out, channels = 1, tracks = listOf(MixStage.Track(track(100, 100, 100, 100), volume = 1f, offsetFrames = 3)))
        mix.accept(ShortArray(10), 0, 10)
        assertEquals(listOf(0, 0, 0, 100, 100, 100, 100, 0, 0, 0), out.toList())
    }

    @Test
    fun `mixing is fed in blocks and keeps its place`() {
        val out = Collector()
        val mix = MixStage(out, 1, listOf(MixStage.Track(track(5, 6, 7, 8, 9, 10, 11, 12), volume = 1f, offsetFrames = 2)))
        for (start in listOf(0, 3, 6)) {
            val block = ShortArray(3) { (start + it + 1).toShort() }
            mix.accept(block, 0, min(3, 9 - start))
        }
        assertEquals(listOf(1, 2, 3 + 5, 4 + 6, 5 + 7, 6 + 8, 7 + 9, 8 + 10, 9 + 11), out.toList())
    }

    @Test
    fun `each track has its own volume and the sum is clipped`() {
        val out = Collector()
        val mix = MixStage(
            out, 1,
            listOf(MixStage.Track(track(1000, 1000), volume = 0.5f, offsetFrames = 0), MixStage.Track(track(400), volume = 2f, offsetFrames = 1)),
        )
        mix.accept(shorts(32_700, 0), 0, 2)
        assertEquals(listOf(32_767, 1300), out.toList())   // 32700 + 500 顶到头；0 + 500 + 800
    }

    @Test
    fun `a track that is longer or starts later than the clip is harmless`() {
        val out = Collector()
        val mix = MixStage(out, 1, listOf(MixStage.Track(track(7, 7, 7, 7, 7), volume = 1f, offsetFrames = 0), MixStage.Track(track(9), volume = 1f, offsetFrames = 50)))
        mix.accept(shorts(1, 1, 1), 0, 3)
        assertEquals(listOf(8, 8, 8), out.toList())
    }

    @Test
    fun `a track buffer only keeps what is still needed`() {
        val buffer = track(1, 2, 3, 4, 5)
        assertEquals(5L, buffer.length())
        buffer.discardBefore(3)
        val target = shorts(0, 0)
        buffer.addInto(target, 0, 3, 2, 1f)
        assertArrayEquals(shorts(4, 5), target)
        assertEquals(5L, buffer.length())   // 总长不因为丢了前面的而变
        // 没收尾的不知道自己多长
        assertEquals(-1L, TrackBuffer(1).length())
    }

    // ── 数峰值、波形 ───────────────────────────────────────────────────────────

    @Test
    fun `the peak is the loudest sample either way`() {
        val meter = PeakMeter(1)
        meter.accept(shorts(-5, 10, -3000, 2000), 0, 4)
        assertEquals(3000, meter.peak)
    }

    @Test
    fun `the waveform keeps one peak per column not the samples`() {
        val peaks = WaveformPeaks(channels = 1, columns = 4, framesTotal = 8)
        peaks.accept(shorts(1, 2, 3, 4), 0, 4)
        peaks.accept(shorts(5, 6, 7, 8), 0, 4)
        assertArrayEquals(intArrayOf(2, 4, 6, 8), peaks.peaks)
        // 交错：第 0 帧是 (100, 300) → 第 0 列的峰值是 300
        val stereo = WaveformPeaks(channels = 2, columns = 2, framesTotal = 2)
        stereo.accept(shorts(100, 300, 50, 20), 0, 2)
        assertArrayEquals(intArrayOf(300, 50), stereo.peaks)
    }

    @Test
    fun `a counting sink counts frames not samples`() {
        val out = Collector(channels = 2)
        val counter = CountingSink(out)
        counter.accept(shorts(1, 2, 3, 4), 0, 2)
        counter.accept(shorts(9, 9, 9, 9, 9, 9), 0, 3)
        assertEquals(5L, counter.frames)
        assertEquals(10, out.count)
    }

    // ── WAV ────────────────────────────────────────────────────────────────────

    @Test
    fun `the wav header says what is in the file`() {
        val header = ByteBuffer.wrap(WavHeader.bytes(6, 8000, 1)).order(ByteOrder.LITTLE_ENDIAN)
        val raw = header.array()
        assertEquals("RIFF", String(raw, 0, 4, Charsets.US_ASCII))
        assertEquals(42, header.getInt(4))          // 36 + 数据
        assertEquals("WAVE", String(raw, 8, 4, Charsets.US_ASCII))
        assertEquals("fmt ", String(raw, 12, 4, Charsets.US_ASCII))
        assertEquals(16, header.getInt(16))
        assertEquals(1, header.getShort(20).toInt()) // 没压缩的 PCM
        assertEquals(1, header.getShort(22).toInt()) // 单声道
        assertEquals(8000, header.getInt(24))
        assertEquals(16000, header.getInt(28))       // 每秒的字节
        assertEquals(2, header.getShort(32).toInt())
        assertEquals(16, header.getShort(34).toInt())
        assertEquals("data", String(raw, 36, 4, Charsets.US_ASCII))
        assertEquals(6, header.getInt(40))
        assertEquals(44, WavHeader.SIZE)
    }

    @Test
    fun `wav is written as it comes and its sizes are filled in at the end`() {
        val file = File(temporary.root, "a.wav")
        val sink = WavFileSink(file, sampleRate = 8000, channels = 2)
        sink.accept(shorts(1, 2, 3, 4), 0, 2)
        sink.accept(shorts(5, 6), 0, 1)
        sink.finish()
        assertEquals(56L, file.length())
        val bytes = ByteBuffer.wrap(file.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(48, bytes.getInt(4))
        assertEquals(12, bytes.getInt(40))
        assertEquals(8000, bytes.getInt(24))
        assertEquals(2, bytes.getShort(22).toInt())
        val body = ShortArray(6)
        bytes.position(44)
        bytes.asShortBuffer().get(body)
        assertArrayEquals(shorts(1, 2, 3, 4, 5, 6), body)
    }

    // ── 整条链接起来 ───────────────────────────────────────────────────────────

    @Test
    fun `the whole chain works end to end on awkward blocks`() {
        val out = Collector(channels = 2)
        val chain = ChannelConverter(TrimStage(out, channels = 2, startFrame = 100, endFrame = 200), from = 1, to = 2)
        try {
            var start = 0
            while (start < 1000) {
                val size = min(137, 1000 - start)
                chain.accept(ShortArray(size) { (start + it).toShort() }, 0, size)
                start += size
            }
        } catch (done: PipelineDone) {
            // 预期：裁剪的终点到了
        }
        chain.finish()
        val expected = (100 until 200).flatMap { listOf(it, it) }
        assertEquals(expected, out.toList())
    }

    // ── 从长录音里剪一段 ───────────────────────────────────────────────────────

    @Test
    fun `the start of a long recording is dropped before it enters the pipeline`() {
        val out = Collector()
        SkipStage(out, channels = 1, skipFrames = 250).accept(ShortArray(300) { it.toShort() }, 0, 300)
        assertEquals((250 until 300).toList(), out.toList())
        // 分几块喂，块边界落在要丢的那一段中间也对
        val pieced = Collector()
        val stage = SkipStage(pieced, channels = 1, skipFrames = 250)
        var at = 0
        while (at < 300) {
            val size = min(77, 300 - at)
            stage.accept(ShortArray(size) { (at + it).toShort() }, 0, size)
            at += size
        }
        assertEquals((250 until 300).toList(), pieced.toList())
        // 整段都在 startMs 之前的：一个采样都不往下交
        val nothing = Collector()
        SkipStage(nothing, channels = 1, skipFrames = 1000).accept(ShortArray(300) { it.toShort() }, 0, 300)
        assertEquals(0, nothing.count)
        // 立体声按帧丢，不丢半帧
        val stereo = Collector(channels = 2)
        SkipStage(stereo, channels = 2, skipFrames = 2).accept(shorts(1, 2, 3, 4, 5, 6), 0, 3)
        assertEquals(listOf(5, 6), stereo.toList())
    }

    @Test
    fun `a segment can be cut out of a long recording`() {
        // 一段 30 万帧的输入（1 帧当 1 毫秒用），只要第 25 万到 30 万那一段。以前输入超过 10 分钟直接拒绝。
        val plan = MediaRules.audioEditPlan(startMs = 250_000, endMs = 300_000, totalInputMs = 300_000)
        val (skipMs, untilMs) = MediaRules.segmentOf(plan, 0)
        assertEquals(250_000L to 300_000L, skipMs to untilMs)
        val out = Collector()
        val trim = TrimStage(out, channels = 1, startFrame = 0, endFrame = untilMs - skipMs)
        val head = SkipStage(trim, channels = 1, skipFrames = skipMs)
        assertFalse(trim.finished)
        try {
            head.accept(ShortArray(300_000) { (it % 32768).toShort() }, 0, 300_000)
            fail("到了 endMs 应该叫上游别再喂了")
        } catch (done: PipelineDone) {
            // 预期：终点到了
        }
        assertEquals((250_000 until 300_000).map { it % 32768 }, out.toList())
        assertTrue(trim.finished)
        // 输入比 endMs 短（先没了）：不算到了终点
        val short = TrimStage(Collector(), 1, 0, 1000)
        short.accept(shorts(1, 2, 3), 0, 3)
        assertFalse(short.finished)
    }

    @Test
    fun `a concatenation is cut on its shared timeline and later pieces are not opened`() {
        // 三段拼起来（每段 1000「毫秒」，第 n 段的采样值 = n × 1000 + 帧号），要第 800 到 1200：
        // 第一段丢掉前 800、整段都解；第二段全要、只解到自己的第 200；第三段整个在终点之后，不用打开
        val plan = MediaRules.audioEditPlan(startMs = 800, endMs = 1200, totalInputMs = 3000)
        val out = Collector()
        val trim = TrimStage(out, channels = 1, startFrame = 0, endFrame = plan.decodeUntilMs - plan.skipMs)
        var atMs = 0L
        var opened = 0
        for (piece in 0 until 3) {
            val (skipMs, untilMs) = MediaRules.segmentOf(plan, atMs)
            if (untilMs <= 0 || trim.finished) break
            opened++
            val decoded = ShortArray(min(untilMs, 1000L).toInt()) { (piece * 1000 + it).toShort() }
            try {
                SkipStage(trim, channels = 1, skipFrames = skipMs).accept(decoded, 0, decoded.size)
            } catch (done: PipelineDone) {
                // 预期：第二段喂到一半终点到了
            }
            atMs += decoded.size
        }
        assertEquals(2, opened)
        assertEquals((800 until 1200).toList(), out.toList())
        assertTrue(trim.finished)
    }
}
