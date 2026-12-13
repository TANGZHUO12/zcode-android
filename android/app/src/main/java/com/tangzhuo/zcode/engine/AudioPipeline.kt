package com.tangzhuo.zcode.engine

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 音频的流式管线（纯计算，不碰安卓框架，JVM 单测直接测）：解码出一块、处理一块、交出去一块，谁都不攒。
 *
 * 为什么：媒体进程的堆上限是 256MB。原来的做法是把每个采样装进 ArrayList<Short>，一两分钟的音频就把它撑爆了；
 * 现在整条管线上任何时刻只有「当前这一块」（4096 帧）和几个有上限的小缓冲（淡出那几秒、混音对齐用的一个块）。
 *
 * 接法：每一级都实现 [PcmSink]、包住它的下一级；数据是「推」下去的（上游 accept → 自己处理 → 交给下一级）。
 * 采样是交错的（左右左右…）、16 位。解码器和编码器在 AudioCodec.kt 里，只管两头。
 */
internal const val PCM_BLOCK_FRAMES = 4096

/** 上游可以停了（比如裁剪的终点到了）：不是错误，解码循环接到它就正常收尾。 */
internal object PipelineDone : RuntimeException(null, null, false, false)

internal interface PcmSink {
    /**
     * 收一块：[samples] 里从 [offset] 起的 [frames] × 声道数 个采样。返回之后这块缓冲会被上游复用，要留就自己拷走。
     * 可以就地改这块数据再交给下一级（混音就是这么做的）。
     */
    fun accept(samples: ShortArray, offset: Int, frames: Int)

    /** 上游不会再给了：把手里压着的数据交下去、收尾（回填文件头的、让编码器收尾的都在这里）。 */
    fun finish()

    /** 放弃（出错、取消）：不留产物。 */
    fun close()
}

/** 把 finish / close 原样交给下一级的小底座；大多数级只需要写 accept。 */
internal abstract class PcmStage(protected val next: PcmSink) : PcmSink {
    override fun finish() = next.finish()
    override fun close() = next.close()
}

/** 数交过去多少帧，别的原样往下传（成品多长就从它读）。 */
internal class CountingSink(private val next: PcmSink) : PcmSink {
    var frames = 0L
        private set

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        next.accept(samples, offset, frames)
        this.frames += frames
    }

    override fun finish() = next.finish()
    override fun close() = next.close()
}

/**
 * 声道转换，按帧算。多 → 单取平均，单 → 多复制；别的组合（比如 6 声道 → 2）把隔着的声道归成一组取平均。
 * 原来的重采样没有按帧算，立体声的左右声道会串；现在每个阶段都以「帧」为单位。
 */
internal class ChannelConverter(next: PcmSink, private val from: Int, private val to: Int) : PcmStage(next) {
    init {
        require(from > 0 && to > 0) { "声道数不对：$from → $to" }
    }

    private val buffer = ShortArray(PCM_BLOCK_FRAMES * to)

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        if (from == to) {
            next.accept(samples, offset, frames)
            return
        }
        var at = 0
        while (at < frames) {
            val take = min(frames - at, PCM_BLOCK_FRAMES)
            var out = 0
            for (frame in 0 until take) {
                val base = offset + (at + frame) * from
                when {
                    to == 1 -> {
                        var sum = 0
                        for (channel in 0 until from) sum += samples[base + channel]
                        buffer[out++] = (sum / from).toShort()
                    }
                    from == 1 -> {
                        val value = samples[base]
                        for (channel in 0 until to) buffer[out++] = value
                    }
                    else -> for (channel in 0 until to) {
                        var sum = 0
                        var counted = 0
                        var source = channel
                        while (source < from) { sum += samples[base + source]; counted++; source += to }
                        buffer[out++] = (sum / counted).toShort()
                    }
                }
            }
            next.accept(buffer, 0, take)
            at += take
        }
    }
}

/**
 * 重采样：按帧做线性插值（在相邻两帧之间按位置取加权平均）。
 * 原来是最近邻（直接拿最近的那个采样），而且位置没按帧算：声音发毛，立体声还会串道。
 * 第 k 个输出帧落在输入时间轴的 k × 原采样率 ÷ 新采样率 处，用整数算（分子比分母），几千万个采样下来也不偏。
 */
internal class LinearResampler(next: PcmSink, private val fromRate: Int, private val toRate: Int, private val channels: Int) : PcmStage(next) {
    init {
        require(fromRate > 0 && toRate > 0 && channels > 0) { "采样率不对：$fromRate → $toRate" }
    }

    private val buffer = ShortArray(PCM_BLOCK_FRAMES * channels)
    private var previous = ShortArray(channels)
    private var hasPrevious = false
    private var inputFrames = 0L
    private var outputFrames = 0L

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        if (fromRate == toRate) {
            inputFrames += frames
            outputFrames += frames
            next.accept(samples, offset, frames)
            return
        }
        for (frame in 0 until frames) {
            val base = offset + frame * channels
            if (!hasPrevious) {
                // 第一帧就是时间轴的 0 点：原样交出去
                System.arraycopy(samples, base, previous, 0, channels)
                hasPrevious = true
                inputFrames = 1
                outputFrames = 1
                next.accept(samples, base, 1)
                continue
            }
            // previous 是第 inputFrames − 1 帧，眼前的是第 inputFrames 帧：落在这两者之间的输出帧现在都能算了
            var out = 0
            var numerator = outputFrames * fromRate
            while (numerator <= inputFrames * toRate) {
                val fraction = (numerator - (inputFrames - 1) * toRate).toDouble() / toRate
                for (channel in 0 until channels) {
                    val before = previous[channel]
                    val after = samples[base + channel]
                    buffer[out++] = (before + (after - before) * fraction).roundToInt().toShort()
                }
                outputFrames++
                numerator += fromRate
            }
            if (out > 0) next.accept(buffer, 0, out / channels)
            System.arraycopy(samples, base, previous, 0, channels)
            inputFrames++
        }
    }

    override fun finish() {
        if (fromRate != toRate && hasPrevious) {
            // 收尾：最后一帧再延续几个采样，让总时长对得上（按比例四舍五入到整帧）
            val total = (inputFrames * toRate + fromRate / 2) / fromRate
            var out = 0
            while (outputFrames < total) {
                System.arraycopy(previous, 0, buffer, out, channels)
                out += channels
                outputFrames++
                if (out == buffer.size) { next.accept(buffer, 0, out / channels); out = 0 }
            }
            if (out > 0) next.accept(buffer, 0, out / channels)
        }
        next.finish()
    }
}

/** 裁剪：只交 [startFrame, endFrame) 这一段。过了终点就告诉上游「够了」，后面的不用解。位置按输出采样率算。 */
internal class TrimStage(next: PcmSink, private val channels: Int, private val startFrame: Long, private val endFrame: Long) : PcmStage(next) {
    private var position = 0L

    /** 终点已经到了（后面的数据都不会再往下交）。输入先没了的话是 false。 */
    val finished: Boolean get() = position >= endFrame

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        val from = maxOf(position, startFrame)
        val to = minOf(position + frames, endFrame)
        if (from < to) next.accept(samples, offset + ((from - position) * channels).toInt(), (to - from).toInt())
        position += frames
        if (position >= endFrame) throw PipelineDone
    }
}

/**
 * 丢掉最前面的 [skipFrames] 帧再往下交。从长录音里剪一段时，它放在每一段输入的最前面：
 * startMs 之前的数据不进后面的处理（不用转换声道、不用重采样）。解码还是要从头解（这里不做跳转），省的是后面那些工夫。
 */
internal class SkipStage(next: PcmSink, private val channels: Int, skipFrames: Long) : PcmStage(next) {
    private var remaining = skipFrames.coerceAtLeast(0)

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        var at = offset
        var left = frames
        if (remaining > 0) {
            val skip = min(remaining, frames.toLong()).toInt()
            remaining -= skip
            at += skip * channels
            left -= skip
        }
        if (left > 0) next.accept(samples, at, left)
    }
}

/** 只数峰值，不留数据（归一要先知道峰值：第一遍解码接它，第二遍再按峰值放大）。 */
internal class PeakMeter(private val channels: Int) : PcmSink {
    var peak = 0
        private set

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        for (index in offset until offset + frames * channels) {
            val value = abs(samples[index].toInt())
            if (value > peak) peak = value
        }
    }

    override fun finish() = Unit
    override fun close() = Unit
}

/**
 * 波形图的数据：横着切成 [columns] 列，每列只记一个峰值。画波形不需要存采样——
 * 以前是先解出前 60 秒的全部采样再画，现在边解边往列里记。
 * [framesTotal] 是这段音频一共有多少帧（按时长 × 采样率算）；不知道的话按收到的最大帧数往上长。
 */
internal class WaveformPeaks(private val channels: Int, private val columns: Int, private var framesTotal: Long) : PcmSink {
    val peaks = IntArray(columns)
    private var position = 0L

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        if (position + frames > framesTotal) framesTotal = position + frames
        for (frame in 0 until frames) {
            val column = ((position + frame) * columns / framesTotal).toInt().coerceIn(0, columns - 1)
            for (channel in 0 until channels) {
                val value = abs(samples[offset + frame * channels + channel].toInt())
                if (value > peaks[column]) peaks[column] = value
            }
        }
        position += frames
    }

    override fun finish() = Unit
    override fun close() = Unit
}

/**
 * 音量、淡入、淡出。淡入从头数就行；淡出要从结尾倒着数，可流到一半不知道结尾在哪——
 * 所以把最后「淡出时长」那么多帧先压着不交，等上游说没有了，再按剩下的帧数补上。压着的只有这几秒。
 */
internal class DynamicsStage(
    next: PcmSink,
    private val channels: Int,
    private val gain: Double,
    private val fadeInFrames: Long,
    fadeOutFrames: Long,
) : PcmStage(next) {
    private val capacity = fadeOutFrames.coerceIn(0, MAX_FADE_FRAMES).toInt()
    private val held = ShortArray(capacity * channels)
    private var tail = 0    // 环形缓冲：下一个写入的位置（帧）；满的时候它同时也指着最老的那帧
    private var count = 0   // 压着多少帧
    private var position = 0L
    private val buffer = ShortArray(PCM_BLOCK_FRAMES * channels)
    private val passthrough = gain == 1.0 && fadeInFrames <= 0 && capacity == 0

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        if (passthrough) {
            position += frames
            next.accept(samples, offset, frames)
            return
        }
        var out = 0
        for (frame in 0 until frames) {
            val source = offset + frame * channels
            if (capacity == 0) {
                apply(samples, source, buffer, out, position + frame, 1.0)
                out += channels
            } else {
                if (count == capacity) {
                    // 满了：最老的那帧（正好在 tail 上）可以交出去了，它离结尾还远，不用淡出
                    apply(held, tail * channels, buffer, out, position + frame - capacity, 1.0)
                    out += channels
                } else {
                    count++
                }
                System.arraycopy(samples, source, held, tail * channels, channels)
                tail = (tail + 1) % capacity
            }
            if (out == buffer.size) { next.accept(buffer, 0, out / channels); out = 0 }
        }
        position += frames
        if (out > 0) next.accept(buffer, 0, out / channels)
    }

    /** [fadeOut]：1 表示不用淡出；不到 1 的是离结尾的比例。 */
    private fun apply(source: ShortArray, sourceOffset: Int, target: ShortArray, targetOffset: Int, frame: Long, fadeOut: Double) {
        var factor = gain * fadeOut
        if (fadeInFrames > 0 && frame < fadeInFrames) factor *= frame.toDouble() / fadeInFrames
        for (channel in 0 until channels) {
            target[targetOffset + channel] = (source[sourceOffset + channel] * factor).roundToInt().coerceIn(-32768, 32767).toShort()
        }
    }

    override fun finish() {
        // 压着的这几帧是全曲的最后几帧：离结尾越近越小声，最后一帧为 0
        val fadeLength = min(capacity, count).coerceAtLeast(1)
        // 最老的那帧在哪：缓冲满了的时候它就在 tail 上（tail 绕了一圈回到开头）；没满的时候要从 tail 往回数 count 格。
        // 以前两种情况都按 tail 算——片子比淡出时长还短时读到的是空格子，整段成了静音。
        val first = if (count > 0) ((tail - count) % capacity + capacity) % capacity else 0
        var out = 0
        for (index in 0 until count) {
            val source = (first + index) % capacity * channels
            apply(held, source, buffer, out, position - count + index, (count - 1 - index).toDouble() / fadeLength)
            out += channels
            if (out == buffer.size) { next.accept(buffer, 0, out / channels); out = 0 }
        }
        if (out > 0) next.accept(buffer, 0, out / channels)
        next.finish()
    }

    companion object {
        /** 淡出最多 15 秒（再长就是参数给错了，也免得缓冲跟着变大）。 */
        const val MAX_FADE_FRAMES: Long = 15L * 96_000
    }
}

/** 一路混音源的来源（按它自己的时间轴）。解码器背着的在 AudioCodec.kt 里；单测里直接用 [TrackBuffer] 装一段现成的采样。 */
internal interface PcmSource {
    /** 保证它自己的第 [until] 帧之前（不含）都已经读进来了，或者已经到头。 */
    fun ensure(until: Long)

    /** 一共有多少帧；还没到头、不知道的话返回 −1。 */
    fun length(): Long

    /** 把它自己的第 [from] 起 [frames] 帧（超出长度的部分当静音）乘上 [volume]，逐个加到 target 从 [offset] 起的位置上，加完限幅。 */
    fun addInto(target: ShortArray, offset: Int, from: Long, frames: Int, volume: Float)

    /** 第 [frame] 帧之前的都不用留了。 */
    fun discardBefore(frame: Long)

    fun close()
}

/**
 * 混音源的缓冲：它自己的解码链把数据交到这里存着，主路要用哪一段就从这里取哪一段。
 * 主路和它是齐头走的（主路每来一块，各路才解到那一块为止），所以这里永远只有「一块多一点」。
 */
internal class TrackBuffer(private val channels: Int) : PcmSink, PcmSource {
    private var data = ShortArray(PCM_BLOCK_FRAMES * 4 * channels)
    private var start = 0L       // data[0] 是这条音轨的第几帧
    private var count = 0        // data 里存着多少帧
    private var total = 0L       // 一共收到多少帧
    private var ended = false

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        val needed = (count + frames) * channels
        if (needed > data.size) data = data.copyOf(maxOf(data.size * 2, needed))
        System.arraycopy(samples, offset, data, count * channels, frames * channels)
        count += frames
        total += frames
    }

    override fun finish() { ended = true }

    override fun close() { count = 0 }

    override fun ensure(until: Long) = Unit  // 解码在 DecoderSource 里做，这里只管存

    override fun length(): Long = if (ended) total else -1

    /** 已经收到第几帧（不含）：[start] + 存着的帧数。 */
    val covered: Long get() = start + count

    override fun discardBefore(frame: Long) {
        val drop = min(count.toLong(), frame - start).coerceAtLeast(0).toInt()
        if (drop <= 0) return
        System.arraycopy(data, drop * channels, data, 0, (count - drop) * channels)
        start += drop
        count -= drop
    }

    override fun addInto(target: ShortArray, offset: Int, from: Long, frames: Int, volume: Float) {
        for (frame in 0 until frames) {
            val index = from + frame - start
            if (index < 0 || index >= count) continue
            val source = (index * channels).toInt()
            val at = offset + frame * channels
            for (channel in 0 until channels) {
                target[at + channel] = (target[at + channel] + data[source + channel] * volume).roundToInt().coerceIn(-32768, 32767).toShort()
            }
        }
    }
}

/**
 * 混音：主路照常往前走，每来一块就把各路背景按位置对齐加上去，相加后限幅。
 * [Track.offsetFrames] 是这一路从成品的第几帧开始响（offsetMs 换算过来的，按输出的时间轴）；它自己的解码器只解到当前这一块为止。
 */
internal class MixStage(next: PcmSink, private val channels: Int, private val tracks: List<Track>) : PcmStage(next) {
    class Track(val source: PcmSource, val volume: Float, val offsetFrames: Long)

    private var position = 0L

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        for (track in tracks) {
            // 这一块在成品的 [position, position + frames)；换到这一路音轨自己的时间轴上
            val localFrom = position - track.offsetFrames
            if (localFrom + frames <= 0) continue  // 还没轮到它
            track.source.ensure((localFrom + frames).coerceAtLeast(0))
            val length = track.source.length()
            val skip = (-localFrom).coerceAtLeast(0L).toInt()
            val beyond = if (length < 0) 0L else localFrom + frames - length
            val usable = frames - skip - beyond.coerceAtLeast(0L).toInt()
            if (usable > 0) track.source.addInto(samples, offset + skip * channels, localFrom + skip, usable, track.volume)
            track.source.discardBefore(localFrom.coerceAtLeast(0))
        }
        position += frames
        next.accept(samples, offset, frames)
    }

    override fun finish() {
        tracks.forEach { it.source.close() }
        next.finish()
    }

    override fun close() {
        tracks.forEach { runCatching { it.source.close() } }
        next.close()
    }
}

/** WAV 的文件头（44 个字节）。 */
internal object WavHeader {
    const val SIZE = 44

    fun bytes(dataBytes: Long, sampleRate: Int, channels: Int): ByteArray {
        val header = ByteBuffer.allocate(SIZE).order(ByteOrder.LITTLE_ENDIAN)
        header.put("RIFF".toByteArray())
        header.putInt((36 + dataBytes).toInt())
        header.put("WAVE".toByteArray())
        header.put("fmt ".toByteArray())
        header.putInt(16)
        header.putShort(1)  // 没压缩的 PCM
        header.putShort(channels.toShort())
        header.putInt(sampleRate)
        header.putInt(sampleRate * channels * 2)
        header.putShort((channels * 2).toShort())
        header.putShort(16)
        header.put("data".toByteArray())
        header.putInt(dataBytes.toInt())
        return header.array()
    }
}

/** WAV 边收边写，不在内存里再攒一份整段的字节（以前 wav 输出要再 allocate 一块和整段一样大的）。先写 44 个字节的头占位，写完回填两处大小。 */
internal class WavFileSink(private val file: File, private val sampleRate: Int, private val channels: Int) : PcmSink {
    private val stream = BufferedOutputStream(FileOutputStream(file), 256 * 1024)
    private val bytes = ByteBuffer.allocate(PCM_BLOCK_FRAMES * channels * 2).order(ByteOrder.LITTLE_ENDIAN)
    private var dataBytes = 0L

    init {
        stream.write(WavHeader.bytes(0, sampleRate, channels))
    }

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        if (frames <= 0) return
        bytes.clear()
        bytes.asShortBuffer().put(samples, offset, frames * channels)
        val length = frames * channels * 2
        stream.write(bytes.array(), 0, length)
        dataBytes += length
    }

    override fun finish() {
        stream.flush()
        stream.close()
        if (dataBytes > Int.MAX_VALUE) throw IllegalStateException("WAV 超过 4GB 了，存不下")
        // WAV 里的数是小端的。RandomAccessFile.writeInt 写的是大端，不能直接用——以前回填出来的长度是反的。
        val patch = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN)
        RandomAccessFile(file, "rw").use { random ->
            patch.clear()
            patch.putInt((36 + dataBytes).toInt())
            random.seek(4)
            random.write(patch.array())
            patch.clear()
            patch.putInt(dataBytes.toInt())
            random.seek(40)
            random.write(patch.array())
        }
    }

    override fun close() {
        runCatching { stream.close() }
    }
}
