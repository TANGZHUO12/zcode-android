package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.CancellationException

/**
 * 媒体进程的几条规矩（MediaRules.kt）：哪些算重活、算预算时谁不算、输入多大算太大、半截文件怎么不留、结果留多久。
 * 这些以前一条测试都没有；vtt 旁车的路径规矩和引擎那头的 engine/media-paths.mjs 钉在一起。
 */
class MediaRulesTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun `seven tools are heavy and the rest are light`() {
        // 抽帧、图片处理也算重活（以前不算，能和别的重活同时跑，内存翻倍）
        assertEquals(
            setOf("video_make", "video_edit", "subtitle_burn", "audio_edit", "image_edit", "image_convert", "video_frames"),
            MediaRules.HEAVY_TOOLS,
        )
        assertTrue(MediaRules.needsHeavy("video_frames"))
        assertTrue(MediaRules.needsHeavy("image_convert"))
        // 看信息、探测、质检、只搬数据的、生成字幕文件：轻的，直接跑
        for (light in listOf("media_info", "image_frames", "video_probe", "video_verify", "audio_probe", "audio_extract", "audio_mux", "subtitle_build", "media_status", "media_cancel")) {
            assertFalse(light, MediaRules.needsHeavy(light))
        }
    }

    @Test
    fun `a heavy job reserves memory by its kind`() {
        assertEquals(512L, MediaRules.estimateMb("video_make"))
        assertEquals(512L, MediaRules.estimateMb("video_edit"))
        assertEquals(512L, MediaRules.estimateMb("subtitle_burn"))
        assertEquals(256L, MediaRules.estimateMb("audio_edit"))
        assertEquals(128L, MediaRules.estimateMb("image_edit"))
    }

    @Test
    fun `the ui process is left out of the budget`() {
        val nul = "\u0000"
        val packageName = "com.tangzhuo.zcode.android"
        // 新系统：进程改过名之后 cmdline 里只剩进程名
        assertTrue(MediaRules.isUiProcess("$packageName$nul", packageName))
        // 老系统：参数还在，照 tools/native/java.c 的判据——有 --nice-name=，而且它的值里没有冒号
        assertTrue(MediaRules.isUiProcess("app_process${nul}/system/bin${nul}--nice-name=$packageName${nul}com.android.internal.os.ZygoteInit", packageName))
    }

    @Test
    fun `every other process of the app is counted`() {
        val nul = "\u0000"
        val packageName = "com.tangzhuo.zcode.android"
        assertFalse(MediaRules.isUiProcess("$packageName:media$nul", packageName))
        assertFalse(MediaRules.isUiProcess("$packageName:python$nul", packageName))
        assertFalse(MediaRules.isUiProcess("--nice-name=$packageName:engine${nul}--socket-name=x", packageName))
        assertFalse(MediaRules.isUiProcess("/data/app/x/lib/libzcpython.so${nul}/data/files/python-worker.py", packageName))
        // 读不到 cmdline、或者名字只是像包名：一律不算界面进程（宁可多算、拒绝开工，也不要少算）
        assertFalse(MediaRules.isUiProcess("", packageName))
        assertFalse(MediaRules.isUiProcess("$packageName.push", packageName))
    }

    @Test
    fun `oversized or overlong inputs are refused with a reason`() {
        assertNull(MediaRules.inputProblem("a.mp4", 100L, 60_000))
        // 正好卡在上限上的不拒
        assertNull(MediaRules.inputProblem("a.mp4", MediaRules.MAX_INPUT_BYTES, MediaRules.MAX_INPUT_MS))
        val big = MediaRules.inputProblem("a.mp4", MediaRules.MAX_INPUT_BYTES + 1, 60_000)
        assertNotNull(big)
        assertTrue(big!!, big.contains("a.mp4") && big.contains("2GB") && big.contains("剪出"))
        val long = MediaRules.inputProblem("a.mp4", 100L, MediaRules.MAX_INPUT_MS + 1)
        assertNotNull(long)
        assertTrue(long!!, long.contains("30 分钟") && long.contains("剪出"))
    }

    @Test
    fun `the vtt side car follows the engine's rule exactly`() {
        // 期望值是拿引擎那头的 vttSideCar（engine/media-paths.mjs）跑出来的，两边差一个字就是「护栏判一个文件、写的是另一个文件」
        assertEquals("/w/a.vtt", MediaRules.vttSideCar("/w/a.srt"))
        assertEquals("/w/a.tar.vtt", MediaRules.vttSideCar("/w/a.tar.gz"))
        assertEquals("/w/subtitles.vtt", MediaRules.vttSideCar("/w/subtitles"))
        assertEquals("/w/.vtt", MediaRules.vttSideCar("/w/.hidden"))
        assertEquals("/w/a..vtt", MediaRules.vttSideCar("/w/a."))
        assertEquals("/w/a.b/c.vtt", MediaRules.vttSideCar("/w/a.b/c"))
        assertEquals("out.vtt", MediaRules.vttSideCar("out.srt"))
        assertEquals("x/y/z.part.vtt", MediaRules.vttSideCar("x/y/z.part.vtt"))
        assertEquals("/w/字幕（一）.vtt", MediaRules.vttSideCar("/w/字幕（一）.srt"))
    }

    @Test
    fun `output is written as a part file and renamed only when the work succeeds`() {
        val out = File(temporary.root, "dir/a.mp4")
        val result = PartedFile.write(out) { part ->
            assertEquals(File(temporary.root, "dir/a.mp4.part").path, part.path)
            part.writeText("done")
            42
        }
        assertEquals(42, result)
        assertEquals("done", out.readText())
        assertFalse(File(temporary.root, "dir/a.mp4.part").exists())
    }

    @Test
    fun `a failed or cancelled write leaves no part and keeps the old file`() {
        val out = File(temporary.root, "a.mp4")
        out.writeText("old")
        try {
            PartedFile.write(out) { part ->
                part.writeText("half")
                throw CancellationException("任务已取消")
            }
            fail("应该把异常原样抛出去")
        } catch (cancelled: CancellationException) {
            assertEquals("任务已取消", cancelled.message)
        }
        assertEquals("old", out.readText())
        assertFalse(File(temporary.root, "a.mp4.part").exists())
    }

    @Test
    fun `a leftover part is never continued and a write that produces nothing fails`() {
        val out = File(temporary.root, "a.mp4")
        File(temporary.root, "a.mp4.part").writeText("stale from a killed process")
        PartedFile.write(out) { part ->
            assertEquals(0L, part.length())
            part.writeText("fresh")
        }
        assertEquals("fresh", out.readText())
        val empty = File(temporary.root, "empty.mp4")
        try {
            PartedFile.write(empty) { }
            fail("没有产出文件应该报错，不能把一个不存在的文件当成功报出去")
        } catch (error: IllegalStateException) {
            assertTrue(error.message!!.contains("没有产出文件"))
        }
        assertFalse(empty.exists())
        assertFalse(File(temporary.root, "empty.mp4.part").exists())
    }

    @Test
    fun `finished jobs stay for ten minutes`() {
        var now = 1_000L
        val cache = ResultCache<String>(maxEntries = 32, ttlMs = 600_000) { now }
        cache.put("a", "结果")
        now += 599_000
        assertEquals("结果", cache.get("a"))
        now += 2_000
        assertNull(cache.get("a"))
    }

    @Test
    fun `at most thirty two finished jobs are kept and the oldest go first`() {
        var now = 0L
        val cache = ResultCache<Int>(maxEntries = 32, ttlMs = 600_000) { now }
        for (index in 1..40) {
            now = index.toLong()
            cache.put("job-$index", index)
        }
        assertEquals(32, cache.size())
        assertNull(cache.get("job-8"))
        assertEquals(9, cache.get("job-9"))
        assertEquals(40, cache.get("job-40"))
    }

    @Test
    fun `a job that is looked up again later still has its result`() {
        // 以前查到完成结果后这一条就从表里删了：模型隔一会儿再来查就查不到
        var now = 0L
        val cache = ResultCache<String>(maxEntries = 32, ttlMs = 600_000) { now }
        cache.put("job", "产物路径")
        now += 120_000
        assertEquals("产物路径", cache.get("job"))
        assertEquals("产物路径", cache.get("job"))
    }

    @Test
    fun `work is abandoned when cancelled or past the time limit`() {
        try {
            WorkControl(cancelled = { true }).check()
            fail("取消了应该抛")
        } catch (cancelled: CancellationException) {
            // 预期
        }
        WorkControl(cancelled = { false }, timeoutMs = 60_000).check()  // 没取消、没超时：什么都不抛
        try {
            WorkControl(cancelled = { false }, timeoutMs = -1, what = "这段音频的解码").check()
            fail("超时了应该抛")
        } catch (timeout: IllegalStateException) {
            assertTrue(timeout.message!!, timeout.message!!.contains("这段音频的解码"))
        }
    }

    // ── audio_edit 的输入时长 ──────────────────────────────────────────────────

    private fun minute(count: Int) = count * 60_000L

    private fun refusal(block: () -> Unit): String {
        try {
            block()
            fail("应该拒绝")
        } catch (error: IllegalArgumentException) {
            return error.message ?: ""
        }
        throw AssertionError("到不了这里")
    }

    @Test
    fun `audio is limited to ten minutes unless a segment is asked for`() {
        // 没给 endMs：10 分钟以内照常，从头处理到上限为止
        assertEquals(MediaRules.AudioEditPlan(minute(10), minute(10), 0), MediaRules.audioEditPlan(startMs = -1, endMs = -1, totalInputMs = minute(8)))
        // 没给 endMs、输入 12 分钟：拒绝，话里教它怎么办（别的工具都裁不了音频）
        val tooLong = refusal { MediaRules.audioEditPlan(-1, -1, minute(12)) }
        assertTrue(tooLong, tooLong.contains("12 分钟") && tooLong.contains("10 分钟") && tooLong.contains("endMs"))
        // 给了 startMs、没给 endMs：前面的丢掉，还是只解 10 分钟
        assertEquals(MediaRules.AudioEditPlan(minute(10), minute(10), minute(2)), MediaRules.audioEditPlan(minute(2), -1, minute(8)))
    }

    @Test
    fun `a segment of up to ten minutes can be cut out of any length of recording`() {
        // 要第 25 到 30 分钟那一段（5 分钟）：30 分钟的录音也能剪。以前输入超过 10 分钟直接拒绝
        assertEquals(MediaRules.AudioEditPlan(minute(10), minute(30), minute(25)), MediaRules.audioEditPlan(minute(25), minute(30), minute(30)))
        // 拼接的各段在同一条时间轴上：要第 4 到 12 分钟（8 分钟），解到第 12 分钟为止
        assertEquals(MediaRules.AudioEditPlan(minute(10), minute(12), minute(4)), MediaRules.audioEditPlan(minute(4), minute(12), minute(20)))
        // 正好 10 分钟的那一段可以
        assertEquals(MediaRules.AudioEditPlan(minute(10), minute(10), 0), MediaRules.audioEditPlan(-1, minute(10), minute(95)))
        // 要的那一段自己就超过 10 分钟：拒绝
        val tooWide = refusal { MediaRules.audioEditPlan(0, minute(11), minute(12)) }
        assertTrue(tooWide, tooWide.contains("这一段") && tooWide.contains("11 分钟"))
        // endMs 不比 startMs 大：参数给反了
        assertTrue(refusal { MediaRules.audioEditPlan(10_000, 5_000, minute(1)) }.contains("endMs 要大于 startMs"))
        // maxMs 只能往下调（满 60 秒按实现说成「1 分钟」）；往上调没用，不能超过 10 分钟
        assertEquals(60_000L, MediaRules.audioEditPlan(-1, -1, 30_000, maxMs = 60_000).decodeUntilMs)
        assertTrue(refusal { MediaRules.audioEditPlan(0, minute(5), minute(5), maxMs = 60_000) }.contains("超过 1 分钟的上限"))
        assertEquals(minute(10), MediaRules.audioEditPlan(-1, -1, minute(1), maxMs = minute(60)).capMs)
        // 不满一分钟的上限按秒说
        assertTrue(refusal { MediaRules.audioEditPlan(0, 20_000, 30_000, maxMs = 10_000) }.contains("10 秒"))
    }

    @Test
    fun `each piece of a concatenation is worked out on the shared timeline`() {
        // 要第 4 到 12 分钟
        val plan = MediaRules.audioEditPlan(minute(4), minute(12), minute(20))
        // 第一段（从 0 开始）：丢掉开头 4 分钟，解到自己的第 12 分钟为止
        assertEquals(minute(4) to minute(12), MediaRules.segmentOf(plan, 0))
        // 从第 2 分钟开始的一段：丢 2 分钟，解到自己的第 10 分钟
        assertEquals(minute(2) to minute(10), MediaRules.segmentOf(plan, minute(2)))
        // 从第 5 分钟开始的一段：整段都要，解到自己的第 7 分钟
        assertEquals(0L to minute(7), MediaRules.segmentOf(plan, minute(5)))
        // 整段都在第 12 分钟之后：不用打开
        assertEquals(0L to 0L, MediaRules.segmentOf(plan, minute(15)))
        // 没给 endMs（输入 8 分钟，在上限之内）：终点就是上限 10 分钟
        val whole = MediaRules.audioEditPlan(-1, -1, minute(8))
        assertEquals(0L to minute(10), MediaRules.segmentOf(whole, 0))
        assertEquals(0L to 0L, MediaRules.segmentOf(whole, minute(10)))
        // 没给 endMs 的长输入（30 分钟）根本到不了这一步：建计划的时候就拒绝了
        assertTrue(refusal { MediaRules.audioEditPlan(-1, -1, minute(30)) }.contains("endMs"))
    }

    @Test
    fun `a format that does not match the file name gets a reminder not an error`() {
        // 要 flac 却给了 .m4a：不报错，照 flac 写，提醒一句
        assertEquals("按 flac 写的，文件名却是 .m4a，播放器可能认错；要改名就说一声", MediaRules.audioFormatNote("flac", "x.m4a"))
        // 对得上的不提醒
        assertNull(MediaRules.audioFormatNote("aac", "/w/a.m4a"))
        assertNull(MediaRules.audioFormatNote("opus", "/w/a.m4a"))
        assertNull(MediaRules.audioFormatNote("aac", "/w/a.mp4"))
        assertNull(MediaRules.audioFormatNote("flac", "/w/a.FLAC"))
        assertNull(MediaRules.audioFormatNote("wav", "a.wav"))
        // aac 写出来的是 MP4 封装，叫 .aac 播放器会按裸流去认
        assertEquals("按 aac 写的，文件名却是 .aac，播放器可能认错；要改名就说一声", MediaRules.audioFormatNote("aac", "x.aac"))
        // 没有扩展名也算对不上；路径里带点的目录不算扩展名
        assertEquals("按 wav 写的，文件名里没有扩展名，播放器可能认错；要改名就说一声", MediaRules.audioFormatNote("wav", "out"))
        assertEquals("按 wav 写的，文件名里没有扩展名，播放器可能认错；要改名就说一声", MediaRules.audioFormatNote("wav", "dir.d/out"))
        assertEquals("按 aac 写的，文件名里没有扩展名，播放器可能认错；要改名就说一声", MediaRules.audioFormatNote("aac", "out."))
        // 默认的扩展名和引擎那头补 out 时用的一致
        assertEquals("m4a", MediaRules.audioExtension("aac"))
        assertEquals("m4a", MediaRules.audioExtension("opus"))
        assertEquals("flac", MediaRules.audioExtension("flac"))
        assertEquals("wav", MediaRules.audioExtension("wav"))
    }
}
