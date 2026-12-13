package com.tangzhuo.zcode.engine

import java.io.File
import java.io.IOException
import java.util.concurrent.CancellationException
import kotlin.math.min

/**
 * 媒体进程的几条规矩（1.6.6 返工）：纯计算，不碰安卓框架，JVM 单测直接测。
 *
 * 这里放的是 MediaHost 和 MediaTools 都要用、又必须能离开设备验证的那几样：哪个工具算重活、预计要占多少内存、
 * 算预算时哪个进程不算、半截文件怎么不留、做完的结果留多久。规矩本身见 docs/1.6.6 的第二节（内存）和第七节 D–G 组。
 */
internal object MediaRules {
    /** 要开编解码器、要占大内存的工具。它们不管前台后台都先拿「重活锁」，同一时刻只跑一个。 */
    val HEAVY_TOOLS: Set<String> = setOf(
        "video_make", "video_edit", "subtitle_burn", "audio_edit", "image_edit", "image_convert", "video_frames",
    )

    fun needsHeavy(tool: String): Boolean = tool in HEAVY_TOOLS

    /** 这个任务大概要多少 MB（按规格估的，没量过；在平板上量过之后改这里）。 */
    fun estimateMb(tool: String): Long = when (tool) {
        "video_make", "video_edit", "subtitle_burn" -> 512
        "audio_edit" -> 256
        else -> 128
    }

    private const val NICE_NAME = "--nice-name="

    /**
     * 这个进程是不是界面进程。界面进程不算进预算（A73：只算 App 的后台进程），它自己就有一两百 MB。
     *
     * [cmdline] 是 /proc/<pid>/cmdline 的内容：参数之间是 \0。两种长相都认：
     *  - 第一个词就是包名。安卓把进程改名的时候会把 cmdline 改写成只剩进程名（别的参数抹成 0），这是新系统上的样子；
     *  - 参数里有 `--nice-name=`，而且它的值里没有冒号。这是 tools/native/java.c（CLI 启动器的预算检查）的判据，
     *    老系统上参数还在的时候是这个样子。有冒号的是 `:media`、`:python`、`:engine` 这些，要算。
     * 两个判据都只认「包名本身」；认不出来的进程一律算进预算——宁可多算、拒绝开工，也不要少算。
     */
    fun isUiProcess(cmdline: String, packageName: String): Boolean {
        val arguments = cmdline.split('\u0000').filter { it.isNotEmpty() }
        if (arguments.isEmpty()) return false
        if (arguments.first() == packageName) return true
        return arguments.any { it.startsWith(NICE_NAME) && !it.substring(NICE_NAME.length).contains(':') }
    }

    /** 视频/音频输入的上限。超过就拒绝并说明，不让一个畸形文件把进程拖死。 */
    const val MAX_INPUT_BYTES: Long = 2L shl 30
    const val MAX_INPUT_MS: Long = 30L * 60_000

    /** audio_edit 的输入（各段加起来）最多 10 分钟；模型给的 maxMs 只能往下调。 */
    const val MAX_AUDIO_EDIT_MS: Long = 10L * 60_000

    fun gb(bytes: Long): String = ((bytes * 10) / (1L shl 30)).let { "${it / 10}.${it % 10}GB" }

    fun minutes(ms: Long): String = ((ms + 30_000) / 60_000).toString()

    /** 输入超过上限时返回一句给模型看的话；没超返回 null。 */
    fun inputProblem(name: String, bytes: Long, durationMs: Long): String? = when {
        bytes > MAX_INPUT_BYTES ->
            "$name 太大了（${gb(bytes)}）：媒体进程一次最多处理 2GB 以内的文件。先剪出要处理的一段。"
        durationMs > MAX_INPUT_MS ->
            "$name 太长了（${minutes(durationMs)} 分钟）：超过 30 分钟的上限。先剪出要处理的一段。"
        else -> null
    }

    /** 说一段时长：不满一分钟按秒说，满了按分钟说。 */
    fun length(ms: Long): String = if (ms < 60_000) "${(ms + 500) / 1000} 秒" else "${(ms + 30_000) / 60_000} 分钟"

    /** audio_edit 的产物该用什么扩展名（和引擎那头补 out 时用的一致）：aac / opus 是 .m4a，flac 是 .flac，wav 是 .wav。 */
    fun audioExtension(format: String): String = when (format) {
        "flac" -> "flac"
        "wav" -> "wav"
        else -> "m4a"
    }

    /**
     * audio_edit 的 format 和 out 的扩展名对不上时的一句提醒；对得上返回 null。
     * 不报错：照 format 写，内容是对的，只是名字可能让播放器认错。
     * 扩展名看的是最后一段路径里的那个点（`dir.d/out` 没有扩展名），大小写不分。
     */
    fun audioFormatNote(format: String, out: String): String? {
        val name = out.substringAfterLast('/').substringAfterLast('\\')
        val dot = name.lastIndexOf('.')
        val actual = if (dot <= 0 || dot == name.length - 1) "" else name.substring(dot + 1).lowercase()
        val accepted = when (format) {
            "aac", "opus" -> setOf("m4a", "mp4")  // 都是 MP4 封装
            "flac" -> setOf("flac")
            "wav" -> setOf("wav")
            else -> setOf(audioExtension(format))
        }
        if (actual in accepted) return null
        val what = if (actual.isEmpty()) "文件名里没有扩展名" else "文件名却是 .$actual"
        return "按 $format 写的，$what，播放器可能认错；要改名就说一声"
    }

    /** audio_edit 这一次按输入时长规矩算出来的结果（见 [audioEditPlan]）。 */
    data class AudioEditPlan(
        /** 一次最多处理多长（10 分钟；maxMs 只能往下调）。 */
        val capMs: Long,
        /** 拼接的各段解到拼接时间轴的这么多毫秒为止。 */
        val decodeUntilMs: Long,
        /** 成品从拼接时间轴的第几毫秒开始；之前的数据不进后面的处理。 */
        val skipMs: Long,
    )

    /**
     * audio_edit 的输入时长规矩。以前是不管多长都直接拒绝，而别的工具都裁不了音频，长录音就完全没法处理：
     *  - 没给 endMs：拼接的各段加起来不超过上限（10 分钟；maxMs 只能往下调），从头处理到上限为止；
     *  - 给了 endMs、而且要处理的那一段（endMs − startMs）不超过上限：输入多长都行（另有 2GB / 30 分钟的总上限，见 [inputProblem]）。
     *    只解到 endMs 就停，startMs 之前的数据不进后面的处理。拼接的各段在同一条拼接时间轴上算；
     *    混音的各路和主路齐头走，只会被解到这一段用得着的地方为止。
     * 违反了抛一句给模型看的话。
     */
    fun audioEditPlan(startMs: Long, endMs: Long, totalInputMs: Long, maxMs: Long = MAX_AUDIO_EDIT_MS): AudioEditPlan {
        val capMs = if (maxMs <= 0) MAX_AUDIO_EDIT_MS else min(maxMs, MAX_AUDIO_EDIT_MS)
        val start = startMs.coerceAtLeast(0)
        if (endMs > 0) {
            if (endMs <= start) throw IllegalArgumentException("endMs 要大于 startMs（现在是 startMs=$start、endMs=$endMs）")
            val segmentMs = endMs - start
            if (segmentMs > capMs) {
                throw IllegalArgumentException("要处理的这一段有 ${length(segmentMs)}，超过 ${length(capMs)}的上限：把 endMs 往前挪，或者分几次处理。")
            }
            return AudioEditPlan(capMs, decodeUntilMs = endMs, skipMs = start)
        }
        if (totalInputMs > capMs) {
            throw IllegalArgumentException(
                "音频加起来 ${length(totalInputMs)}，超过 ${length(capMs)}的上限：给出 endMs（要处理的那一段不超过 ${length(capMs)}），多长的输入都能从里面剪一段；" +
                    "不给 endMs 就要先把输入剪到 ${length(capMs)}以内。",
            )
        }
        return AudioEditPlan(capMs, decodeUntilMs = capMs, skipMs = start)
    }

    /**
     * 拼接里的一段：它在整条拼接时间轴上从 [atMs] 开始。返回（这一段自己要丢掉开头的毫秒数，解到它自己的第几毫秒为止）。
     * 第二个数是 0 就是这一段整个都在终点之后，不用打开。整段都在 startMs 之前的，第一个数会比它整个的长度还大。
     */
    fun segmentOf(plan: AudioEditPlan, atMs: Long): Pair<Long, Long> =
        maxOf(0L, plan.skipMs - atMs) to maxOf(0L, plan.decodeUntilMs - atMs)

    /**
     * subtitle_build 的 vtt 为真时多写的那个文件：out 的最后一个扩展名换成 .vtt，没有扩展名就在后面接 .vtt。
     * 规矩和引擎那头的 engine/media-paths.mjs（vttSideCar）一字不差——桥按它判这个路径过不过护栏，这边按它写文件，
     * 两边差一个字就是「护栏判的是一个文件、写的是另一个文件」。所以照正则写，不用 nameWithoutExtension（"a." 这种两边不一样）。
     */
    fun vttSideCar(out: String): String {
        val extension = Regex("\\.[^./]+$")
        return if (extension.containsMatchIn(out)) out.replace(extension, ".vtt") else "$out.vtt"
    }
}

/**
 * 干活的循环隔一会儿看一眼：被取消了、或者超过总时限就抛，别让卡住的编解码器把重活锁一直占着。
 * 看一眼很便宜，循环里每处理一块调一次。
 */
internal class WorkControl(
    private val cancelled: () -> Boolean,
    private val timeoutMs: Long = DEFAULT_TIMEOUT_MS,
    /** 超时的话里怎么说这件事，比如「这段音频的解码」。 */
    private val what: String = "这个任务",
) {
    private val deadline = System.currentTimeMillis() + timeoutMs

    fun check() {
        if (cancelled()) throw CancellationException("任务已取消")
        if (System.currentTimeMillis() > deadline) {
            throw IllegalStateException("$what 超过 ${timeoutMs / 60_000} 分钟还没做完，已经停下了。把输入剪短一点再试。")
        }
    }

    companion object {
        const val DEFAULT_TIMEOUT_MS: Long = 10L * 60_000
    }
}

/**
 * 产物先写 `<out>.part`，成了才改名成 `<out>`。
 *
 * 为什么：写到一半失败、被取消、进程被杀，用户和模型看到的都是一个「有这个文件」的产物卡片——半截的正式文件比没有更坏。
 * 留在盘上的 `.part` 就是「没做完」的记号：进程被杀那种来不及删的，下次谁看到这个后缀也知道不能当正式文件用，
 * 所以任何产物都不许直接拿 `.part` 当正式名字往外报。
 */
internal object PartedFile {
    const val SUFFIX = ".part"

    fun partOf(out: File): File = File(out.path + SUFFIX)

    /**
     * 在 `<out>.part` 上干 [work]；没抛异常就改名成 [out]。抛了（包括取消）就把 `.part` 删掉，再原样抛出去。
     * 原来就有的 [out] 一直留到改名前一刻才动：干砸了，旧文件还在。
     */
    fun <T> write(out: File, work: (part: File) -> T): T {
        val directory = out.parentFile
        if (directory != null && !directory.isDirectory && !directory.mkdirs() && !directory.isDirectory) {
            throw IOException("建不了输出目录：${directory.path}")
        }
        val part = partOf(out)
        part.delete()  // 不接着上一次留下的半截往下写
        try {
            val result = work(part)
            if (!part.isFile) throw IllegalStateException("没有产出文件：${part.path}")
            if (out.exists() && !out.delete()) throw IOException("没法替换已有的文件（它可能是个目录）：${out.path}")
            if (!part.renameTo(out)) {
                // 改名不成（两边的存储不一样，或者系统不让改）：拷过去，再把 .part 删掉。
                part.copyTo(out, overwrite = true)
                part.delete()
            }
            return result
        } catch (error: Throwable) {
            runCatching { if (part.exists()) part.delete() }
            throw error
        }
    }
}

/**
 * 做完的任务结果留一小会儿，有条数上限、超了删最老的。
 *
 * 为什么不查完就删：模型常常是「启动 → 隔几十秒查一次 media_status」，查到就删的话它隔一会儿再来就查不到了。
 * 为什么不一直留：进程常驻的话会越攒越多。放进去和取出来的时候顺手清过期的，不用另起定时器。
 */
internal class ResultCache<V>(
    private val maxEntries: Int = 32,
    private val ttlMs: Long = 10L * 60_000,
    private val now: () -> Long = { System.currentTimeMillis() },
) {
    private class Entry<V>(val value: V, val at: Long)

    private val entries = LinkedHashMap<String, Entry<V>>()
    private val lock = Any()

    fun put(key: String, value: V) {
        synchronized(lock) {
            entries.remove(key)
            entries[key] = Entry(value, now())
            expire()
            while (entries.size > maxEntries) entries.remove(entries.keys.first())
        }
    }

    fun get(key: String): V? {
        synchronized(lock) {
            expire()
            return entries[key]?.value
        }
    }

    fun size(): Int = synchronized(lock) { expire(); entries.size }

    private fun expire() {
        val cutoff = now() - ttlMs
        entries.entries.removeAll { it.value.at <= cutoff }
    }
}
