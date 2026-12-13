package com.tangzhuo.zcode.engine

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 音频管线的两头（要安卓框架的部分）：把文件解码成 PCM 的 [AudioReader]，把 PCM 编码进文件的 [CodecFileSink]。
 * 中间的处理全在 AudioPipeline.kt（纯计算）。这一层只做一件事：把 MediaCodec「缓冲进、缓冲出」翻成 PcmSink 的一块块。
 *
 * 解码器、编码器、提取器、封装器不管从哪条路退出都一定放掉：以前 stop / release 写在 try 的末尾，一抛异常就跳过了。
 * 每个循环里都调 WorkControl.check()：取消了、或者超过总时限就抛，不让卡住的编解码器把重活锁一直占着。
 */
internal class AudioReader(private val file: File) : AutoCloseable {
    private val extractor = MediaExtractor()
    private var codec: MediaCodec? = null
    val sampleRate: Int
    val channels: Int
    /** 这条音轨多长（微秒）；读不到是 0。 */
    val durationUs: Long

    private val info = MediaCodec.BufferInfo()
    private var inputDone = false
    private var outputDone = false
    private var pending: ByteBuffer? = null
    private var pendingIndex = -1
    private var pendingSamples = 0
    private var floatingPoint = false

    /** 已经交出去多少帧。 */
    var framesRead = 0L
        private set

    init {
        var audioFormat: MediaFormat? = null
        var track = -1
        try {
            extractor.setDataSource(file.path)
            for (index in 0 until extractor.trackCount) {
                val candidate = extractor.getTrackFormat(index)
                if (candidate.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) { track = index; audioFormat = candidate; break }
            }
        } catch (error: Exception) {
            runCatching { extractor.release() }
            throw IllegalArgumentException("这个文件打不开（不是能认的视频或音频，或者文件坏了）：${file.name}", error)
        }
        val format = audioFormat
        if (track < 0 || format == null) {
            runCatching { extractor.release() }
            throw IllegalArgumentException("这个文件里没有音轨：${file.name}")
        }
        val mime = format.getString(MediaFormat.KEY_MIME) ?: ""
        try {
            extractor.selectTrack(track)
            sampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else 0L
            codec = MediaCodec.createDecoderByType(mime).also { decoder ->
                decoder.configure(format, null, null, 0)
                decoder.start()
            }
        } catch (error: Exception) {
            runCatching { codec?.release() }
            codec = null
            runCatching { extractor.release() }
            throw IllegalArgumentException("这条音轨解不了（设备不认「$mime」这个编码，或者文件坏了）：${file.name}", error)
        }
    }

    /**
     * 读下面的采样到 [target] 里（最多 [frames] 帧，从 target[0] 起交错放）。返回读到的帧数，0 表示到头了。
     * 解码器一次吐出几百到几千帧，一次读不完的先留在它的缓冲里，下次接着拷——所以调用方给的块再小也不会多占内存。
     */
    fun read(target: ShortArray, frames: Int, control: WorkControl): Int {
        val decoder = codec ?: return 0
        var written = 0
        while (written < frames) {
            val buffer = pending
            if (buffer != null && pendingSamples > 0) {
                val count = min(frames - written, pendingSamples / channels) * channels
                copyOut(buffer, count, target, written * channels)
                written += count / channels
                framesRead += count / channels
                pendingSamples -= count
                if (pendingSamples == 0) {
                    decoder.releaseOutputBuffer(pendingIndex, false)
                    pending = null
                    pendingIndex = -1
                }
                continue
            }
            if (outputDone) break
            control.check()
            val index = decoder.dequeueOutputBuffer(info, WAIT_US)
            when {
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val output = decoder.outputFormat
                    floatingPoint = output.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
                        output.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
                }
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> feed(decoder)
                index >= 0 -> {
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                    val output = if (info.size > 0) decoder.getOutputBuffer(index) else null
                    if (output != null) {
                        output.position(info.offset)
                        output.limit(info.offset + info.size)
                        pending = output
                        pendingIndex = index
                        pendingSamples = info.size / (if (floatingPoint) 4 else 2)
                    } else {
                        decoder.releaseOutputBuffer(index, false)
                    }
                }
            }
        }
        return written
    }

    /** 再喂一块给解码器；文件读完了就告诉它「没有了」。 */
    private fun feed(decoder: MediaCodec) {
        if (inputDone) return
        val index = decoder.dequeueInputBuffer(0)
        if (index < 0) return
        val input = decoder.getInputBuffer(index) ?: return
        val size = extractor.readSampleData(input, 0)
        if (size < 0) {
            decoder.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            inputDone = true
        } else {
            decoder.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
            extractor.advance()
        }
    }

    /** 从解码器交出来的缓冲里拷 [count] 个采样。16 位的直接拷；浮点的换成 16 位。 */
    private fun copyOut(source: ByteBuffer, count: Int, target: ShortArray, offset: Int) {
        if (floatingPoint) {
            val floats = source.order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
            for (index in 0 until count) {
                target[offset + index] = (floats.get() * 32767.0).roundToInt().coerceIn(-32768, 32767).toShort()
            }
            source.position(source.position() + count * 4)
        } else {
            source.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(target, offset, count)
            source.position(source.position() + count * 2)
        }
    }

    override fun close() {
        val decoder = codec ?: return
        codec = null
        if (pendingIndex >= 0) runCatching { decoder.releaseOutputBuffer(pendingIndex, false) }
        pending = null
        pendingIndex = -1
        pendingSamples = 0
        runCatching { decoder.stop() }
        runCatching { decoder.release() }
        runCatching { extractor.release() }
    }

    companion object {
        /** 等编解码器吐缓冲的一次多久（微秒）。等的时候循环还在转，能看一眼是不是该停了。 */
        const val WAIT_US = 10_000L
    }
}

/**
 * 打开一个文件的音轨，交给 [block] 用，出来时一定关掉（解码器、提取器都放掉）。返回它的信息（采样率、声道、时长）。
 */
internal inline fun withAudioReader(file: File, block: (AudioReader) -> Unit): AudioReader {
    val reader = AudioReader(file)
    try {
        block(reader)
    } finally {
        reader.close()
    }
    return reader
}

/**
 * 把 [reader] 里的采样一块一块（最多 4096 帧）交给 [sink]，不攒。到 [maxFrames] 帧、文件结尾、
 * 或者下游说够了（裁剪的终点到了）就停。调用方在后面自己调 sink.finish() 收尾。
 */
internal fun pump(reader: AudioReader, maxFrames: Long, sink: PcmSink, control: WorkControl) {
    val block = ShortArray(PCM_BLOCK_FRAMES * reader.channels)
    loop@ while (reader.framesRead < maxFrames) {
        control.check()
        val wanted = min(PCM_BLOCK_FRAMES.toLong(), maxFrames - reader.framesRead).toInt()
        val got = reader.read(block, wanted, control)
        if (got <= 0) break
        try {
            sink.accept(block, 0, got)
        } catch (done: PipelineDone) {
            break@loop
        }
    }
}

/** 回调式的「解码成 PCM」：解码出一块就交给 [sink] 一块。返回解码器的信息（采样率、声道、时长）。 */
internal fun decodePcm(file: File, maxFrames: Long, sink: PcmSink, control: WorkControl): AudioReader =
    withAudioReader(file) { pump(it, maxFrames, sink, control) }

/**
 * 一路混音源的来源：自己的解码器，主路要哪一段就解到哪一段。
 * 解出来的数据按输出的采样率和声道数排好（和主路同一条处理顺序），存在 [TrackBuffer] 里等着被加进去。
 * [maxMs] 是这一路最多解多长（按它自己的采样率换算成帧）。
 */
internal class DecoderSource(
    file: File,
    targetRate: Int,
    targetChannels: Int,
    maxMs: Long,
    private val control: WorkControl,
) : PcmSource {
    private val reader = AudioReader(file)
    private val maxFrames = maxMs * reader.sampleRate / 1000
    private val buffer = TrackBuffer(targetChannels)
    private val chain: PcmSink = LinearResampler(
        ChannelConverter(buffer, reader.channels, targetChannels),
        reader.sampleRate, targetRate, targetChannels,
    )
    private val block = ShortArray(PCM_BLOCK_FRAMES * reader.channels)
    private var closed = false

    override fun ensure(until: Long) {
        if (closed) return
        try {
            while (buffer.length() < 0 && buffer.covered < until) {
                control.check()
                if (reader.framesRead >= maxFrames) { chain.finish(); break }
                val wanted = min(PCM_BLOCK_FRAMES.toLong(), maxFrames - reader.framesRead).toInt()
                val got = reader.read(block, wanted, control)
                if (got <= 0) { chain.finish(); break }
                chain.accept(block, 0, got)
            }
        } catch (error: Throwable) {
            close()
            throw error
        }
    }

    override fun length(): Long = buffer.length()
    override fun addInto(target: ShortArray, offset: Int, from: Long, frames: Int, volume: Float) =
        buffer.addInto(target, offset, from, frames, volume)

    override fun discardBefore(frame: Long) = buffer.discardBefore(frame)

    override fun close() {
        if (closed) return
        closed = true
        runCatching { reader.close() }
        buffer.close()
    }
}

/** 产物的文件 sink：wav 直接写；flac 编码后直接写流（.flac）；aac / opus 编码后封进 MP4（.m4a）。 */
internal object AudioFileSink {
    fun create(part: File, format: String, sampleRate: Int, channels: Int, bitrate: Int, control: WorkControl): PcmSink = when (format) {
        "wav" -> WavFileSink(part, sampleRate, channels)
        else -> CodecFileSink(part, format, sampleRate, channels, bitrate, control)
    }

    fun mimeOf(format: String): String = when (format) {
        "flac" -> "audio/flac"
        "opus" -> "audio/opus"
        else -> MediaFormat.MIMETYPE_AUDIO_AAC
    }
}

/**
 * PCM → AAC / Opus 封进 MP4，或者 FLAC 直接写流。一边收一边喂编码器、一边把编码器吐出来的写进文件，手里只有「当前这一块」。
 * 上游一块（4096 帧）通常比编码器的输入缓冲大，所以先放进 carry，再分几次塞进去。
 *
 * FLAC 不走 MediaMuxer（它不支持 FLAC）：编码器先交出文件头（csd-0：fLaC 标记和 STREAMINFO），后面每一块都是 FLAC 帧，
 * 按顺序接到文件里就是一个 .flac。产物的扩展名也是 .flac（和引擎那头补 out 时用的一致）。
 */
internal class CodecFileSink(
    private val part: File,
    private val format: String,
    private val sampleRate: Int,
    private val channels: Int,
    bitrate: Int,
    private val control: WorkControl,
) : PcmSink {
    private val mime = AudioFileSink.mimeOf(format)
    private val bytesPerFrame = 2 * channels
    private val codec: MediaCodec
    private val raw = mime == "audio/flac"
    private val stream: BufferedOutputStream?
    private val muxer: MediaMuxer?
    private val info = MediaCodec.BufferInfo()
    private val carry = ShortArray(PCM_BLOCK_FRAMES * channels)
    private var carried = 0        // carry 里攒了多少个采样（总是整帧）
    private var track = -1
    private var muxerStarted = false
    private var headerWritten = false
    private var written = 0L
    private var queuedFrames = 0L
    private var encoderDone = false

    init {
        var created: MediaCodec? = null
        try {
            created = MediaCodec.createEncoderByType(mime)
            val mediaFormat = MediaFormat.createAudioFormat(mime, sampleRate, channels).apply {
                setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
                if (mime == MediaFormat.MIMETYPE_AUDIO_AAC) {
                    setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                }
            }
            created.configure(mediaFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            created.start()
            if (raw) {
                stream = BufferedOutputStream(FileOutputStream(part), 256 * 1024)
                muxer = null
            } else {
                stream = null
                muxer = MediaMuxer(part.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            }
            codec = created
        } catch (error: Exception) {
            runCatching { created?.release() }
            throw IllegalArgumentException(
                "这台设备编不了 $format（$sampleRate Hz、$channels 声道）：换成 aac 或者 wav 再试。", error,
            )
        }
    }

    override fun accept(samples: ShortArray, offset: Int, frames: Int) {
        var done = 0
        while (done < frames) {
            control.check()
            val room = (carry.size - carried) / channels
            if (room == 0) { feed(); drain(AudioReader.WAIT_US); continue }
            val take = min(room, frames - done)
            System.arraycopy(samples, offset + done * channels, carry, carried, take * channels)
            carried += take * channels
            done += take
            feed()
        }
        drain()
    }

    /** 把攒着的采样尽量塞进编码器的输入缓冲。输入缓冲都在编码器手里就先回来，调用方会去收输出。 */
    private fun feed() {
        while (carried >= channels && !encoderDone) {
            val index = codec.dequeueInputBuffer(0)
            if (index < 0) return
            val input = codec.getInputBuffer(index) ?: return
            input.clear()
            val capacity = input.remaining() / bytesPerFrame
            if (capacity <= 0) return
            val take = min(capacity, carried / channels)
            input.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().put(carry, 0, take * channels)
            input.limit(take * bytesPerFrame)
            codec.queueInputBuffer(index, 0, take * bytesPerFrame, queuedFrames * 1_000_000 / sampleRate, 0)
            queuedFrames += take
            val rest = carried - take * channels
            if (rest > 0) System.arraycopy(carry, take * channels, carry, 0, rest)
            carried = rest
        }
    }

    /** 收编码器的输出、写进文件。[waitUs] 是等多久（0 就是看一眼）。 */
    private fun drain(waitUs: Long = 0) {
        while (true) {
            val index = codec.dequeueOutputBuffer(info, waitUs)
            when {
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> return
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val outputFormat = codec.outputFormat
                    if (raw) writeHeader(outputFormat.getByteBuffer("csd-0")) else startMuxer(outputFormat)
                }
                index >= 0 -> {
                    val configuration = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                    val output = if (info.size > 0) codec.getOutputBuffer(index) else null
                    if (output != null) {
                        output.position(info.offset)
                        output.limit(info.offset + info.size)
                        if (raw) {
                            // 文件头要么在格式的 csd-0 里，要么作为第一块交出来：两处只写一次
                            if (configuration) writeHeader(output) else writeBytes(output)
                        } else if (!configuration) {
                            if (!muxerStarted) startMuxer(codec.outputFormat)
                            muxer!!.writeSampleData(track, output, info)
                        }
                    }
                    codec.releaseOutputBuffer(index, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) { encoderDone = true; return }
                }
            }
        }
    }

    private fun writeHeader(header: ByteBuffer?) {
        if (headerWritten || header == null || !header.hasRemaining()) return
        writeBytes(header)
        headerWritten = true
    }

    private fun writeBytes(bytes: ByteBuffer) {
        val chunk = ByteArray(bytes.remaining())
        bytes.get(chunk)
        stream!!.write(chunk)
        written += chunk.size
    }

    private fun startMuxer(format: MediaFormat) {
        if (muxerStarted) return
        val target = muxer ?: return   // 直接写流的（FLAC）没有封装器，也不会走到这里
        try {
            track = target.addTrack(format)
            target.start()
            muxerStarted = true
        } catch (error: Exception) {
            throw IllegalArgumentException(
                "这台设备不认把 $mime 封进 MP4：换成 aac 或者 wav 再试。", error,
            )
        }
    }

    override fun finish() {
        try {
            while (carried > 0 && !encoderDone) { control.check(); feed(); drain(AudioReader.WAIT_US) }
            if (!encoderDone) {
                // 告诉编码器「没有了」，然后等它把剩下的吐完
                var signalled = false
                while (!signalled) {
                    control.check()
                    val index = codec.dequeueInputBuffer(AudioReader.WAIT_US)
                    if (index >= 0) {
                        codec.queueInputBuffer(index, 0, 0, queuedFrames * 1_000_000 / sampleRate, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        signalled = true
                    } else {
                        drain(AudioReader.WAIT_US)
                    }
                }
                while (!encoderDone) {
                    control.check()
                    drain(AudioReader.WAIT_US)
                }
            }
            if (raw) {
                if (!headerWritten || written <= 4) {
                    throw IllegalStateException("这台设备的 FLAC 编码器没有给出文件头，存不了 .flac：换成 aac 或者 wav 再试")
                }
                stream!!.flush()
            } else {
                if (!muxerStarted || track < 0) throw IllegalStateException("编码器没有产出任何数据（这段音频可能是空的）")
                muxer!!.stop()
            }
        } finally {
            release()
        }
    }

    override fun close() = release()

    private fun release() {
        runCatching { codec.stop() }
        runCatching { codec.release() }
        runCatching { stream?.close() }
        runCatching { if (muxerStarted) muxer!!.stop() }
        runCatching { muxer?.release() }
    }
}
