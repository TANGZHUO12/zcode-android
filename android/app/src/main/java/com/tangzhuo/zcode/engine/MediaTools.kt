package com.tangzhuo.zcode.engine

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.Rect
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import androidx.exifinterface.media.ExifInterface
import androidx.media3.common.C
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.audio.SpeedProvider
import androidx.media3.effect.CanvasOverlay
import androidx.media3.effect.OverlayEffect
import androidx.media3.effect.Presentation
import androidx.media3.effect.ScaleAndRotateTransformation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * 媒体工具的实现（1.6.6，跑在 `:media` 进程里）。15 个工具，参数说明见 engine/media-mcp.mjs。
 *
 * 四条写死的规矩（不守，给模型的那段「像素上限」说明就不成立）：
 * 1. **先读尺寸再按目标缩小着解码**（[decodeScaled]、ImageSampling），不先整张解出来再缩。
 * 2. **同一时刻手里只有一张全尺寸位图**，用完就回收；旋转、翻转尽量在缩小后的图上做。
 * 3. **文件按路径传、不读进内存**；视频一帧一帧走；音频一块一块走（AudioPipeline.kt）。
 * 4. **产物先写 `.part`，成了才改名**（[PartedFile]）；输出绝不和输入是同一个文件（[outputFile]）。
 *
 * 路径：桥那头（引擎进程）已经把相对路径解析成绝对路径、过了护栏。这里只再防两道：相对路径直接报错、
 * 输出等于任何一个输入直接报错——用户的原片不许被覆盖。
 *
 * 图像：系统 ImageDecoder / BitmapFactory（能解 HEIC / WebP / AVIF；Pillow 解不了的那些靠它），
 *      Bitmap.compress 存 JPEG / PNG / WebP；HEIC 要 HeifWriter。
 * 视频：探测、抽帧用 MediaMetadataRetriever；合成、转码、变速、旋转走 Media3 Transformer（管得住时间戳）。
 * 音频：提取 / 换轨用 MediaExtractor + MediaMuxer（纯搬数据）；处理（裁剪、混音、音量、淡入淡出、重采样）是流式的 PCM 管线。
 * 字幕：生成 SRT 是纯计算（SubtitleBuilder.kt）；烧进画面用 Media3 的 CanvasOverlay（[SubtitleOverlay] 按时间画）。
 *
 * 纯计算都不在这个文件里（ImageMath / VideoMath / SubtitleBuilder / AudioPipeline / MediaRules），它们能在电脑上单测；
 * 这里只剩「调安卓的接口」这一层。**这一层只有真机能验。**
 */
class MediaTools(
    private val context: Context,
    private val onProgress: (JSONObject) -> Unit,
    /** 这个请求是不是被取消了（桥发了 cancel，或者后台任务被 media_cancel）。干活的循环隔一会儿看一眼。 */
    private val cancelled: () -> Boolean = { false },
) {
    /** 取消和总时限都从它这儿看。 */
    private val control = WorkControl(cancelled)

    fun execute(tool: String, args: JSONObject): JSONObject = try {
        when (tool) {
            "media_info" -> mediaInfo(args)
            "image_convert" -> imageConvert(args)
            "image_edit" -> imageEdit(args)
            "image_frames" -> imageFrames(args)
            "video_probe" -> videoProbe(args)
            "video_frames" -> videoFrames(args)
            "video_make" -> videoMake(args)
            "video_edit" -> videoEdit(args)
            "video_verify" -> videoVerify(args)
            "audio_probe" -> audioProbe(args)
            "audio_extract" -> audioExtract(args)
            "audio_mux" -> audioMux(args)
            "audio_edit" -> audioEdit(args)
            "subtitle_build" -> subtitleBuild(args)
            "subtitle_burn" -> subtitleBurn(args)
            else -> throw IllegalArgumentException("未知的媒体工具：$tool")
        }
    } catch (error: OutOfMemoryError) {
        // 内存不够不该只留一句崩溃：说清该怎么办
        throw IllegalStateException("内存不够（媒体进程的上限是 256MB）：这个文件太大，或者图太大了。把图缩小、把音视频剪短一点再试。", error)
    }

    // ── 路径、文件、进度 ───────────────────────────────────────────────────────

    /** 路径参数只认绝对的。相对路径不猜是相对谁（以前会悄悄按外置存储去解析）。 */
    private fun absolute(path: String): File {
        val target = File(path)
        if (!target.isAbsolute) throw IllegalArgumentException("要绝对路径，不收相对路径：$path")
        return target
    }

    private fun inputFile(path: String, what: String): File {
        val target = absolute(path)
        if (!target.isFile) throw IllegalArgumentException("找不到$what：$path")
        return target
    }

    /** 输入防畸形：文件超过 2GB、时长超过 30 分钟就拒绝并说明（规矩在 MediaRules.inputProblem）。 */
    private fun checkInput(file: File, durationMs: Long) {
        MediaRules.inputProblem(file.name, file.length(), durationMs)?.let { throw IllegalArgumentException(it) }
    }

    private fun requiredPath(args: JSONObject, key: String = "path"): String =
        args.optString(key).takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("要给 $key（输入文件的绝对路径）")

    private fun stringList(args: JSONObject, key: String): List<String> {
        val array = args.optJSONArray(key) ?: return emptyList()
        return (0 until array.length()).map { array.optString(it) }.filter { it.isNotBlank() }
    }

    /** 真实路径（跟着软链接、去掉 . 和 ..），用来比「输出是不是输入」。 */
    private fun realPath(file: File): String = runCatching { file.canonicalPath }.getOrDefault(file.absolutePath)

    /** 参数里所有当输入用的路径。 */
    private fun inputPaths(args: JSONObject): List<String> {
        val paths = mutableListOf<String>()
        for (key in listOf("path", "video", "audio", "srt", "srtFile", "textFile", "framesDir")) {
            args.optString(key).takeIf { it.isNotBlank() }?.let { paths += it }
        }
        for (key in listOf("paths", "frames")) paths += stringList(args, key)
        args.optJSONArray("mix")?.let { array ->
            for (index in 0 until array.length()) {
                val path = when (val item = array.opt(index)) {
                    is String -> item
                    is JSONObject -> item.optString("path")
                    else -> ""
                }
                if (path.isNotBlank()) paths += path
            }
        }
        return paths
    }

    private fun takenPaths(args: JSONObject): Set<String> = inputPaths(args).map { realPath(File(it)) }.toSet()

    /**
     * 产物写到哪里。`out` 缺省时按 [source] 给一个；但绝不能和任何一个输入是同一个文件——
     * 模型忘了改扩展名、或者缺省路径算出来正好是源文件（jpg 改完还叫 jpg），都会把用户的原片盖掉。
     * [source] 给 null 的工具没有缺省路径（video_make、audio_mux），不给 out 就报错，不崩。
     */
    private fun outputFile(args: JSONObject, extension: String, source: String?): File {
        if (args.optString("out").isBlank() && source == null) throw IllegalArgumentException("要给 out（产物的绝对路径）")
        val taken = takenPaths(args)
        val out = absolute(args.optString("out").ifBlank { defaultOut(source!!, extension, taken) })
        if (realPath(out) in taken) throw IllegalArgumentException("输出不能和输入是同一个文件，换一个输出路径：${out.path}")
        return out
    }

    /**
     * 缺省的产物：放在源文件旁边、同名换扩展名。那样算出来正好是输入自己，就换个名字（`名字-media.扩展名`）。
     * 以前不带 out 就直接写到源文件上——说明里还写着「放在会话产物目录」。
     */
    private fun defaultOut(source: String, extension: String, taken: Set<String>): String {
        val base = File(source).nameWithoutExtension.ifBlank { "output" }
        val directory = File(source).parentFile ?: context.getExternalFilesDir(null) ?: context.filesDir
        val candidate = File(directory, "$base.$extension")
        return if (realPath(candidate) in taken) File(directory, "$base-media.$extension").path else candidate.path
    }

    private fun progress(stage: String, vararg fields: Pair<String, Any>) {
        val json = JSONObject().put("stage", stage)
        for ((key, value) in fields) json.put(key, value)
        onProgress(json)
    }

    /** 给模型看的预览图叫什么：一次一张，名字不重复就行。 */
    private fun newName(): String = System.nanoTime().toString(36)

    /** MediaFormat 里取一个可选整数（没有这个键就是 0）。 */
    private fun MediaFormat.intOr(key: String): Int = if (containsKey(key)) runCatching { getInteger(key) }.getOrDefault(0) else 0

    private fun MediaFormat.longOr(key: String): Long = if (containsKey(key)) runCatching { getLong(key) }.getOrDefault(0L) else 0L

    private fun metadata(retriever: MediaMetadataRetriever, key: Int): Long = retriever.extractMetadata(key)?.toLongOrNull() ?: 0L

    /** 打开一个视频/音频。打不开（格式不认、文件坏了）就说人话，不让进程带着系统的异常往下走。 */
    private fun openRetriever(file: File): MediaMetadataRetriever {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.path)
        } catch (error: Exception) {
            runCatching { retriever.release() }
            throw IllegalArgumentException("这个文件打不开（不是能认的视频或音频，或者文件坏了）：${file.name}", error)
        }
        return retriever
    }

    /** MediaExtractor 的简单包装（用它自己的 release）。 */
    private class Extractor(val extractor: MediaExtractor) : Closeable {
        override fun close() {
            runCatching { extractor.release() }
        }
    }

    private fun openExtractor(file: File): Extractor {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.path)
        } catch (error: Exception) {
            runCatching { extractor.release() }
            throw IllegalArgumentException("这个文件打不开（不是能认的视频或音频，或者文件坏了）：${file.name}", error)
        }
        return Extractor(extractor)
    }

    /** 第一条某类轨道（"audio/"、 "video/"）；没有返回 -1。 */
    private fun firstTrack(holder: Extractor, prefix: String): Int {
        for (index in 0 until holder.extractor.trackCount) {
            if (holder.extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)?.startsWith(prefix) == true) return index
        }
        return -1
    }

    private class VideoInfo(val width: Int, val height: Int, val rotation: Int, val durationMs: Long) {
        /** 显示出来是多大（竖拍的视频存的宽高是反的）。 */
        val displayWidth: Int
        val displayHeight: Int

        init {
            val (width, height) = VideoSizing.displaySize(width, height, rotation)
            displayWidth = width
            displayHeight = height
        }
    }

    private fun probeVideo(file: File): VideoInfo {
        val retriever = openRetriever(file)
        return try {
            VideoInfo(
                metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt(),
                metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt(),
                metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION).toInt(),
                metadata(retriever, MediaMetadataRetriever.METADATA_KEY_DURATION),
            )
        } finally {
            retriever.release()
        }
    }

    /** MediaExtractor 的一路：类型、宽高、码率这些。 */
    private fun tracksJson(holder: Extractor): JSONArray {
        val tracks = JSONArray()
        for (index in 0 until holder.extractor.trackCount) {
            val format = holder.extractor.getTrackFormat(index)
            val mime = format.getString(MediaFormat.KEY_MIME) ?: ""
            val track = JSONObject().put("index", index).put("mime", mime)
            if (mime.startsWith("video/")) {
                track.put("width", format.intOr("width")).put("height", format.intOr("height")).put("bitrate", format.intOr("bitrate"))
                if (format.containsKey(MediaFormat.KEY_FRAME_RATE)) track.put("frameRate", format.getInteger(MediaFormat.KEY_FRAME_RATE))
                if (format.containsKey(MediaFormat.KEY_CAPTURE_RATE)) track.put("captureRate", format.getInteger(MediaFormat.KEY_CAPTURE_RATE))
            }
            if (mime.startsWith("audio/")) {
                track.put("sampleRate", format.intOr("sample-rate")).put("channels", format.intOr("channel-count")).put("bitrate", format.intOr("bitrate"))
            }
            tracks.put(track)
        }
        return tracks
    }

    private class AudioInfo(val sampleRate: Int, val channels: Int, val durationMs: Long, val mime: String)

    private fun probeAudio(file: File): AudioInfo {
        openExtractor(file).use { holder ->
            val track = firstTrack(holder, "audio/")
            if (track < 0) throw IllegalArgumentException("这个文件里没有音轨：${file.name}")
            val format = holder.extractor.getTrackFormat(track)
            var durationMs = format.longOr(MediaFormat.KEY_DURATION) / 1000
            if (durationMs <= 0) {
                // 格式里没写时长：翻到最后一个采样，拿它的时间当长度（画波形要按全长分列）
                runCatching {
                    holder.extractor.selectTrack(track)
                    holder.extractor.seekTo(Long.MAX_VALUE, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
                    durationMs = holder.extractor.sampleTime / 1000
                }
            }
            return AudioInfo(
                format.intOr(MediaFormat.KEY_SAMPLE_RATE), format.intOr(MediaFormat.KEY_CHANNEL_COUNT),
                durationMs, format.getString(MediaFormat.KEY_MIME) ?: "",
            )
        }
    }

    /** 搬数据用的缓冲：一块最大多大，格式里写着；没写的、小得离谱的，至少给 1MB。 */
    private fun bufferFor(format: MediaFormat): ByteBuffer =
        ByteBuffer.allocate(max(format.intOr(MediaFormat.KEY_MAX_INPUT_SIZE), 1 shl 20).coerceAtMost(64 shl 20))

    /**
     * 把 [holder] 里第 [sourceTrack] 条轨道的采样原样搬进 muxer 的第 [outputTrack] 条轨道。
     * 两个下标不是一回事：muxer 里的轨道号是「先加的那几条」，和文件里原来的轨道号对不上
     * （2026-12-13 真机实测：给视频配音轨时拿 muxer 的 1 号去问音频文件——它只有 0 号——直接抛异常）。
     */
    private fun copyTrack(holder: Extractor, sourceTrack: Int, muxer: MediaMuxer, outputTrack: Int, offsetUs: Long) {
        val extractor = holder.extractor
        val buffer = bufferFor(extractor.getTrackFormat(sourceTrack))
        val info = MediaCodec.BufferInfo()
        while (true) {
            control.check()
            val size = extractor.readSampleData(buffer, 0)
            if (size < 0) break
            info.offset = 0
            info.size = size
            info.presentationTimeUs = extractor.sampleTime + offsetUs
            info.flags = if (extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
            muxer.writeSampleData(outputTrack, buffer, info)
            extractor.advance()
        }
    }

    /**
     * 给 MediaMuxer 用的「干净」格式：只带封装需要的那些键（类型、宽高 / 采样率声道、编码器配置、时长、旋转）。
     * 提取器报出来的格式里还带着一堆别的键（最大输入、轨道号、码率……），有的类型封装器不认，直接抛一句没有消息的
     * IllegalArgumentException（2026-12-13 真机实测，audio_mux）。这里按封装器认的键重建一份，认不出来的键就不带。
     */
    private fun muxFormat(source: MediaFormat, video: Boolean): MediaFormat {
        val mime = source.getString(MediaFormat.KEY_MIME) ?: throw IllegalArgumentException("这条轨道没有写类型")
        val clean = MediaFormat().apply { setString(MediaFormat.KEY_MIME, mime) }
        fun copyInt(key: String) {
            if (source.containsKey(key)) runCatching { clean.setInteger(key, source.getInteger(key)) }
        }
        fun copyLong(key: String) {
            if (source.containsKey(key)) runCatching { clean.setLong(key, source.getLong(key)) }
        }
        fun copyBuffer(key: String) {
            if (source.containsKey(key)) runCatching { source.getByteBuffer(key)?.let { clean.setByteBuffer(key, it) } }
        }
        if (video) {
            for (key in listOf(
                MediaFormat.KEY_WIDTH, MediaFormat.KEY_HEIGHT, MediaFormat.KEY_ROTATION, MediaFormat.KEY_FRAME_RATE,
                MediaFormat.KEY_PROFILE, MediaFormat.KEY_LEVEL,
                MediaFormat.KEY_COLOR_STANDARD, MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.KEY_COLOR_RANGE,
            )) copyInt(key)
        } else {
            for (key in listOf(
                MediaFormat.KEY_SAMPLE_RATE, MediaFormat.KEY_CHANNEL_COUNT, MediaFormat.KEY_BIT_RATE, MediaFormat.KEY_AAC_PROFILE,
            )) copyInt(key)
        }
        copyLong(MediaFormat.KEY_DURATION)
        // 编码器的配置数据（H.264 的 SPS/PPS、AAC 的 AudioSpecificConfig）：封装器靠它写 avcC / esds。
        // 公开的 SDK 里没有这几个常量（平台内部用），名字是固定的，直接写字符串。
        for (key in listOf("csd-0", "csd-1", "csd-2")) copyBuffer(key)
        return clean
    }

    /** 报错时带上「抛在哪一个调用里」：只有一句没有消息的异常时，排查只能靠猜（2026-12-13 真机实测的教训）。 */
    private fun describe(error: Throwable): String {
        val message = error.message ?: error.toString()
        val frame = error.stackTrace.firstOrNull()
        return if (frame == null) message else "$message（${frame.className.substringAfterLast('.')}.${frame.methodName}）"
    }

    /** 这个文件里有没有音轨。 */
    private fun hasAudioTrack(file: File): Boolean = openExtractor(file).use { firstTrack(it, "audio/") >= 0 }

    /** 把 [current] 换成 [transform] 做出来的新图，旧的马上回收（同一时刻手里只有一张）。transform 返回原来的那张就什么都不动。 */
    private inline fun replace(current: Bitmap, transform: (Bitmap) -> Bitmap?): Bitmap {
        val next = transform(current)
        if (next == null || next === current) return current
        current.recycle()
        return next
    }

    private fun even(value: Int): Int = max(2, (value + 1) / 2 * 2)

    private fun parseColor(text: String, fallback: Int): Int =
        if (text.isBlank()) fallback else runCatching { Color.parseColor(text) }.getOrDefault(fallback)

    private fun kindOf(file: File): String = when (file.name.lowercase().substringAfterLast('.', "")) {
        "jpg", "jpeg", "png", "webp", "heic", "heif", "avif", "gif", "bmp", "tif", "tiff" -> "image"
        "mp4", "mov", "m4v", "mkv", "webm", "3gp", "ts" -> "video"
        "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "amr" -> "audio"
        else -> "unknown"
    }

    // ── 图片：解码、编码、预览 ──────────────────────────────────────────────────

    /** 解出来的图，加上它原来多大（给模型的说明要用）。 */
    private class Decoded(val bitmap: Bitmap, val originalPixels: Long) {
        val pixels: Long get() = bitmap.width.toLong() * bitmap.height
    }

    /** 「原图 X 万像素，已按 Y 万像素处理」；缩得不多（不到三成）就只说按多大处理的。 */
    private fun sizeNote(original: Long, used: Long): String =
        if (original > used * 13 / 10) "原图 ${original / 10_000} 万像素，已按 ${used / 10_000} 万像素处理" else "按原尺寸处理（${used / 10_000} 万像素）"

    /**
     * 先读尺寸、再按目标缩小着解码。[maxEdge] 是最长边的上限（0 = 不限），另外永远不超过 1200 万像素（ImageSampling.SAFE_PIXELS）。
     * 以前这里把「缩小几倍」当成了「最长边」，超过 2400 万像素的图被缩到只剩一两个像素。
     */
    private fun decodeScaled(path: String, maxEdge: Int): Decoded {
        val source = inputFile(path, "图片")
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        runCatching { BitmapFactory.decodeFile(source.path, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            // BitmapFactory 读不出尺寸的（某些 HEIC / AVIF 变体、动图）：交给 ImageDecoder，它自己会按目标尺寸解、也会照 EXIF 转正
            val decoded = decodeWithImageDecoder(source, maxEdge)
                ?: throw IllegalArgumentException("这张图解不开（格式不支持，或者文件坏了）：${source.name}")
            return Decoded(decoded.first, decoded.second.toLong() * decoded.third)
        }
        val original = bounds.outWidth.toLong() * bounds.outHeight
        val sample = ImageSampling.sampleSizeFor(bounds.outWidth, bounds.outHeight, maxEdge)
        var rotatedAlready = false
        var bitmap: Bitmap = runCatching { BitmapFactory.decodeFile(source.path, BitmapFactory.Options().apply { inSampleSize = sample }) }.getOrNull()
            ?: decodeWithImageDecoder(source, maxEdge)?.also { rotatedAlready = true }?.first
            ?: throw IllegalArgumentException("这张图解不开（格式不支持，或者文件坏了）：${source.name}")
        try {
            // 采样只能按 2 的幂粗着缩；给了最长边上限的，解出来再精确缩一次（这时候图已经小了）
            val fit = ImageSampling.fitInside(bitmap.width, bitmap.height, maxEdge)
            if (fit.first != bitmap.width || fit.second != bitmap.height) {
                val scaled = Bitmap.createScaledBitmap(bitmap, fit.first, fit.second, true)
                bitmap.recycle()
                bitmap = scaled
            }
            // 手机拍的照片是「横着存、靠 EXIF 说不该转多少度」的。BitmapFactory 不看 EXIF，在这里转（已经缩小过了，不占第二张全尺寸的）；
            // ImageDecoder 那条路自己会转，不用再来一遍。
            if (!rotatedAlready) bitmap = applyExif(bitmap, source)
        } catch (error: Throwable) {
            bitmap.recycle()
            throw error
        }
        val note = sizeNote(original, bitmap.width.toLong() * bitmap.height)
        if (note.startsWith("原图")) Log.i(TAG, note)
        return Decoded(bitmap, original)
    }

    /** ImageDecoder 那条兜底路：返回（位图，原宽，原高）；解不开返回 null。位图是可改的（后面要往上面画字）。 */
    private fun decodeWithImageDecoder(source: File, maxEdge: Int): Triple<Bitmap, Int, Int>? = runCatching {
        var width = 0
        var height = 0
        val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(source)) { decoder, info, _ ->
            width = info.size.width
            height = info.size.height
            val (targetWidth, targetHeight) = ImageSampling.targetSize(width, height, maxEdge)
            decoder.setMutableRequired(true)
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE)
            if (targetWidth != width || targetHeight != height) decoder.setTargetSize(targetWidth, targetHeight)
        }
        Triple(bitmap, width, height)
    }.getOrNull()

    /** 按 EXIF 的方向把图转正（1 = 不用转）。5 和 7 两种（翻转加旋转）极少见，按通行的写法处理。 */
    private fun applyExif(bitmap: Bitmap, source: File): Bitmap {
        val orientation = runCatching {
            ExifInterface(source).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
        if (orientation == ExifInterface.ORIENTATION_NORMAL || orientation == ExifInterface.ORIENTATION_UNDEFINED) return bitmap
        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f) }
            ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(270f); matrix.postScale(-1f, 1f) }
        }
        return replace(bitmap) { Bitmap.createBitmap(it, 0, 0, it.width, it.height, matrix, true) }
    }

    /** 只读图片的尺寸（不解码）。BitmapFactory 读不出的交给 ImageDecoder（会解一张很小的，只为拿尺寸）。 */
    private fun imageSize(source: File): Pair<Int, Int> {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        runCatching { BitmapFactory.decodeFile(source.path, bounds) }
        if (bounds.outWidth > 0 && bounds.outHeight > 0) return bounds.outWidth to bounds.outHeight
        val decoded = decodeWithImageDecoder(source, 16) ?: throw IllegalArgumentException("这个文件不是能认的图片：${source.name}")
        decoded.first.recycle()
        return decoded.second to decoded.third
    }

    private fun encode(bitmap: Bitmap, target: File, format: String, quality: Int) {
        when (format.lowercase().let { if (it == "jpg") "jpeg" else it }) {
            "jpeg" -> save(bitmap, Bitmap.CompressFormat.JPEG, quality, target)
            "png" -> save(bitmap, Bitmap.CompressFormat.PNG, 100, target)
            "webp" -> save(bitmap, Bitmap.CompressFormat.WEBP_LOSSY, quality, target)
            "heic" -> try {
                HeifWriter.encode(context, bitmap, target, quality)
            } catch (error: Exception) {
                throw IllegalArgumentException("这台设备存不了 HEIC（${error.message ?: "编码器起不来"}）：换成 jpeg 再试。", error)
            }
            else -> throw IllegalArgumentException("不支持的图片格式：$format（能存 jpeg / png / webp / heic）")
        }
    }

    private fun save(bitmap: Bitmap, format: Bitmap.CompressFormat, quality: Int, target: File) {
        // JPEG 没有透明：透明的地方直接存会变黑，先铺到一张白底的图上
        val source = if (format == Bitmap.CompressFormat.JPEG && bitmap.hasAlpha()) onWhite(bitmap) else bitmap
        try {
            FileOutputStream(target).use { stream ->
                if (!source.compress(format, quality, stream)) throw IllegalStateException("图片编码失败（${target.name}）")
            }
        } finally {
            if (source !== bitmap) source.recycle()
        }
    }

    private fun onWhite(bitmap: Bitmap): Bitmap {
        val flat = Bitmap.createBitmap(bitmap.width, bitmap.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(flat)
        canvas.drawColor(Color.WHITE)
        canvas.drawBitmap(bitmap, 0f, 0f, null)
        return flat
    }

    /**
     * 给模型看的预览图：最长边 ≤ 1568、不超过 150KB 的 JPEG，放在缓存目录里（不放工作区；MediaHost 每次启动把这个目录清空）。
     * 引擎那头读这个文件发给模型，不负责删。压不到 150KB 就再缩小一圈（最多三次）。
     */
    private fun previewOf(bitmap: Bitmap, name: String): String? {
        var current = bitmap
        try {
            val small = ImageSampling.fitInside(current.width, current.height, PREVIEW_EDGE)
            val scaled = Bitmap.createScaledBitmap(current, small.first, small.second, true)
            val flat = onWhite(scaled)
            if (scaled !== bitmap) scaled.recycle()
            current = flat
            val directory = File(context.cacheDir, PREVIEW_DIR)
            directory.mkdirs()
            val out = File(directory, "$name.jpg")
            PartedFile.write(out) { part ->
                // 质量从 85 往下降，降到 40 还超就再缩边，然后从头再降
                outer@ for (round in 0..3) {
                    for (quality in intArrayOf(85, 76, 67, 58, 49, 40)) {
                        FileOutputStream(part).use { stream -> current.compress(Bitmap.CompressFormat.JPEG, quality, stream) }
                        if (part.length() <= PREVIEW_BYTES) break@outer
                    }
                    // 降到很低还超：再缩小一圈
                    val smaller = Bitmap.createScaledBitmap(current, max(1, current.width * 3 / 4), max(1, current.height * 3 / 4), true)
                    current.recycle()
                    current = smaller
                }
            }
            return out.path
        } catch (error: Throwable) {
            return null  // 预览是锦上添花：出不成不该让主产物也失败
        } finally {
            if (current !== bitmap) current.recycle()
        }
    }

    /** 调色和灰度 / 棕色合成一个颜色矩阵，画一遍就够（以前是逐个像素 getPixel / setPixel，1200 万像素要两千多万次调用）。 */
    private fun applyColorMatrix(bitmap: Bitmap, matrix: FloatArray): Bitmap? {
        if (ImageColor.isIdentity(matrix)) return null
        val output = Bitmap.createBitmap(bitmap.width, bitmap.height, Bitmap.Config.ARGB_8888)
        val paint = Paint().apply { setColorFilter(ColorMatrixColorFilter(ColorMatrix(matrix))) }
        Canvas(output).drawBitmap(bitmap, 0f, 0f, paint)
        return output
    }

    /**
     * 廉价的高斯模糊：缩到 1/2、1/4 或 1/8 再放回来（缩放本身就带平均），半径大的多走几遍。
     * 以前 blur 和 sharpen 都是从 else 分支原样复制一份，等于没做。
     */
    private fun blur(bitmap: Bitmap, radius: Int): Bitmap {
        val strength = radius.coerceIn(1, 40)
        val factor = when {
            strength <= 8 -> 2
            strength <= 20 -> 4
            else -> 8
        }
        val passes = 1 + (strength - 1) / 14
        val paint = Paint(Paint.FILTER_BITMAP_FLAG)
        var current = bitmap
        repeat(passes) {
            control.check()
            val small = Bitmap.createScaledBitmap(current, max(1, current.width / factor), max(1, current.height / factor), true)
            val output = Bitmap.createBitmap(bitmap.width, bitmap.height, Bitmap.Config.ARGB_8888)
            Canvas(output).drawBitmap(small, null, Rect(0, 0, bitmap.width, bitmap.height), paint)
            small.recycle()
            if (current !== bitmap) current.recycle()
            current = output
        }
        return current
    }

    /** 3×3 锐化，一条横带一条横带地算（每带 64 行，上下各多取一行），每带的 getPixels / setPixels 各调一次。 */
    private fun sharpen(bitmap: Bitmap): Bitmap {
        val width = bitmap.width
        val height = bitmap.height
        val output = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        var y = 0
        while (y < height) {
            control.check()
            val rows = min(64, height - y)
            val strip = IntArray(width * (rows + 2))
            val written = IntArray(width * rows)
            bitmap.getPixels(strip, 0, width, 0, max(0, y - 1), width, 1)                             // 上一行（第一条带就是它自己）
            bitmap.getPixels(strip, width, width, 0, y, width, rows)                                   // 这一条带
            bitmap.getPixels(strip, width * (rows + 1), width, 0, min(height - 1, y + rows), width, 1) // 下一行（最后一条带就是它自己）
            ImageColor.sharpenStrip(strip, written, width, rows + 2)
            output.setPixels(written, 0, width, 0, y, width, rows)
            y += rows
        }
        return output
    }

    // ── media_info / image_* ──────────────────────────────────────────────────

    private fun mediaInfo(args: JSONObject): JSONObject {
        val source = inputFile(requiredPath(args), "文件")
        val result = JSONObject().put("path", source.path).put("bytes", source.length())
        val kind = kindOf(source)
        result.put("kind", kind)
        when (kind) {
            "image" -> {
                val (width, height) = imageSize(source)
                result.put("width", width).put("height", height)
                runCatching {
                    val exif = ExifInterface(source)
                    result.put("exif", JSONObject()
                        .put("orientation", exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, 0))
                        .put("takenAt", exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL))
                        .put("make", exif.getAttribute(ExifInterface.TAG_MAKE))
                        .put("model", exif.getAttribute(ExifInterface.TAG_MODEL))
                        .put("hasLocation", exif.latLong != null))  // GPS 只说有没有，不给坐标（隐私）
                }
            }
            "video", "audio" -> {
                val retriever = openRetriever(source)
                try {
                    result.put("durationMs", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_DURATION))
                        .put("width", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt())
                        .put("height", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt())
                        .put("rotation", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION).toInt())
                        .put("bitrate", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_BITRATE))
                } finally {
                    retriever.release()
                }
                openExtractor(source).use { holder -> result.put("tracks", tracksJson(holder)) }
            }
        }
        return result
    }

    private fun imageConvert(args: JSONObject): JSONObject {
        val path = requiredPath(args)
        val format = args.optString("format").trim().lowercase().let { if (it == "jpg") "jpeg" else it }
        if (format !in IMAGE_FORMATS) throw IllegalArgumentException("不支持的图片格式：$format（能存 jpeg / png / webp / heic）")
        val out = outputFile(args, if (format == "jpeg") "jpg" else format, path)
        val maxBytes = args.optLong("maxBytes", 0)
        val decoded = decodeScaled(path, args.optInt("maxSize", 0).coerceAtLeast(0))
        try {
            var used = 0
            PartedFile.write(out) { part ->
                used = args.optInt("quality", 90).coerceIn(1, 100)
                encode(decoded.bitmap, part, format, used)
                // 限体积：有损的格式一步一步降质量。png 没有质量可降，压不到就如实说。
                while (maxBytes > 0 && part.length() > maxBytes && used > 30 && format != "png") {
                    control.check()
                    used -= 10
                    encode(decoded.bitmap, part, format, used)
                }
            }
            val bytes = out.length()
            val note = sizeNote(decoded.originalPixels, decoded.pixels) +
                if (maxBytes > 0 && bytes > maxBytes) "。压不到 ${VideoSizing.humanBytes(maxBytes)}（现在是 ${VideoSizing.humanBytes(bytes)}，" +
                    (if (format == "png") "png 不降质量" else "质量已经降到 $used") + "）：缩小 maxSize、换 jpeg，或者放宽 maxBytes" else ""
            return JSONObject().put("out", out.path).put("bytes", bytes).put("format", format).put("note", note)
        } finally {
            decoded.bitmap.recycle()
        }
    }

    private fun imageEdit(args: JSONObject): JSONObject {
        if (stringList(args, "paths").isNotEmpty()) return imageStitch(args)
        val path = requiredPath(args)
        val decoded = decodeScaled(path, 0)
        val note = sizeNote(decoded.originalPixels, decoded.pixels)
        var bitmap = decoded.bitmap
        try {
            args.optString("crop").takeIf { it.isNotBlank() }?.let { spec ->
                val parts = spec.split(',').map { it.trim().toIntOrNull() ?: throw IllegalArgumentException("crop 要写成 x,y,w,h（都是整数像素）：$spec") }
                if (parts.size != 4) throw IllegalArgumentException("crop 要写成 x,y,w,h（四个数）：$spec")
                val left = parts[0].coerceIn(0, bitmap.width - 1)
                val top = parts[1].coerceIn(0, bitmap.height - 1)
                val width = parts[2].coerceIn(1, bitmap.width - left)
                val height = parts[3].coerceIn(1, bitmap.height - top)
                bitmap = replace(bitmap) { Bitmap.createBitmap(it, left, top, width, height) }
            }
            args.optString("resize").takeIf { it.isNotBlank() }?.let { spec ->
                val (width, height) = parseSize(spec, bitmap.width, bitmap.height)
                if (width.toLong() * height > ImageSampling.SAFE_PIXELS * 2) {
                    throw IllegalArgumentException("resize 之后是 ${width}×${height}，超过 2400 万像素了：放大别超过这个数")
                }
                bitmap = replace(bitmap) { Bitmap.createScaledBitmap(it, width, height, true) }
            }
            val rotate = args.optInt("rotate", 0)
            if (rotate % 360 != 0) {
                val matrix = Matrix().apply { postRotate(rotate.toFloat()) }
                bitmap = replace(bitmap) { Bitmap.createBitmap(it, 0, 0, it.width, it.height, matrix, true) }
            }
            args.optString("flip").takeIf { it.isNotBlank() }?.let { direction ->
                val matrix = Matrix().apply { if (direction.trim().lowercase() == "horizontal") postScale(-1f, 1f) else postScale(1f, -1f) }
                bitmap = replace(bitmap) { Bitmap.createBitmap(it, 0, 0, it.width, it.height, matrix, true) }
            }
            val filter = args.optString("filter").trim().lowercase()
            if (filter.isNotEmpty() && filter !in setOf("gray", "blur", "sharpen", "sepia")) {
                throw IllegalArgumentException("不认识的 filter：$filter（能做 gray / blur / sharpen / sepia）")
            }
            control.check()
            val colorMatrix = ImageColor.matrix(
                args.optInt("brightness", 0), args.optInt("contrast", 0), args.optInt("saturation", 0),
                gray = filter == "gray", sepia = filter == "sepia",
            )
            bitmap = replace(bitmap) { applyColorMatrix(it, colorMatrix) }
            when (filter) {
                "blur" -> bitmap = replace(bitmap) { blur(it, args.optInt("blurRadius", 8)) }
                "sharpen" -> bitmap = replace(bitmap) { sharpen(it) }
            }
            args.optString("text").takeIf { it.isNotBlank() }?.let { text ->
                // 画字要能改的位图；裁剪、旋转出来的那几张是只读的，先拷一份
                if (!bitmap.isMutable) bitmap = replace(bitmap) { it.copy(Bitmap.Config.ARGB_8888, true) }
                val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = parseColor(args.optString("color"), Color.WHITE)
                    textSize = args.optInt("textSize", (bitmap.height * 0.05f).toInt().coerceAtLeast(12)).coerceAtLeast(8).toFloat()
                    textAlign = Paint.Align.CENTER
                    isFakeBoldText = true
                }
                val width = paint.measureText(text)
                if (width > bitmap.width * 0.9f) paint.textSize *= bitmap.width * 0.9f / width
                paint.setShadowLayer((paint.textSize * 0.08f).coerceAtLeast(2f), 0f, 0f, Color.BLACK)
                Canvas(bitmap).drawText(text, bitmap.width / 2f, bitmap.height - paint.textSize * 1.2f, paint)
            }
            val out = outputFile(args, "jpg", path)
            val format = out.extension.lowercase().let { if (it == "jpg") "jpeg" else it.ifBlank { "jpg" } }
            if (format !in IMAGE_FORMATS) throw IllegalArgumentException("out 的扩展名要是 .jpg / .png / .webp / .heic（现在是 .${out.extension}）")
            val maxBytes = args.optLong("maxBytes", 0)
            var used = 0
            PartedFile.write(out) { part ->
                used = args.optInt("quality", 90).coerceIn(1, 100)
                encode(bitmap, part, format, used)
                while (maxBytes > 0 && part.length() > maxBytes && used > 30 && format != "png") {
                    control.check()
                    used -= 10
                    encode(bitmap, part, format, used)
                }
            }
            val bytes = out.length()
            val result = JSONObject().put("out", out.path).put("bytes", bytes).put("note", note)
            if (maxBytes > 0) {
                result.put("maxBytes", maxBytes).put("fits", bytes <= maxBytes)
                if (bytes > maxBytes) result.put("note", "$note。压不到 ${VideoSizing.humanBytes(maxBytes)}：缩小 resize，或者放宽 maxBytes")
            }
            return result
        } finally {
            bitmap.recycle()
        }
    }

    /**
     * 拼接（长图 / 横排 / 九宫格）。排版只算尺寸（StitchPlan）；然后一张一张解码、画上去、回收——
     * 每张解码时就缩到它该有的大小，多张图从不同时留在内存里。
     */
    private fun imageStitch(args: JSONObject): JSONObject {
        val paths = stringList(args, "paths")
        if (paths.size > MAX_STITCH_IMAGES) throw IllegalArgumentException("一次最多拼 ${MAX_STITCH_IMAGES} 张（现在是 ${paths.size} 张）")
        val (layout, columns) = StitchPlan.layoutOf(args.optString("layout", "vertical"), args.optInt("columns", 3))
            ?: throw IllegalArgumentException("layout 只能是 vertical（长图）、horizontal（横排）、grid（九宫格）")
        val files = paths.map { inputFile(it, "图片") }
        val plan = StitchPlan.compute(files.map { imageSize(it) }, layout, columns)
        if (plan.canvasWidth > 65_500 || plan.canvasHeight > 65_500) {
            throw IllegalArgumentException("拼出来的图太长（${plan.canvasWidth} × ${plan.canvasHeight}），JPEG / PNG 存不下：少拼几张")
        }
        val out = outputFile(args, "jpg", files.first().path)
        val format = out.extension.lowercase().let { if (it == "jpg") "jpeg" else it.ifBlank { "jpg" } }
        val bitmap = Bitmap.createBitmap(plan.canvasWidth, plan.canvasHeight, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            if (format == "jpeg" || format == "webp") canvas.drawColor(Color.WHITE)  // 这两种格式没有透明，不铺白底就是黑的
            val paint = Paint(Paint.FILTER_BITMAP_FLAG)
            var x = 0
            var y = 0
            for ((index, file) in files.withIndex()) {
                control.check()
                val target = plan.targets[index]
                if (target.first.toLong() * target.second > ImageSampling.SAFE_PIXELS) {
                    throw IllegalArgumentException("第 ${index + 1} 张缩了还是很长（${target.first} × ${target.second} 像素），拼不进来：先把它裁短")
                }
                val decoded = decodeScaled(file.path, maxOf(target.first, target.second))
                try {
                    val scaled = if (decoded.bitmap.width == target.first && decoded.bitmap.height == target.second) {
                        decoded.bitmap
                    } else {
                        Bitmap.createScaledBitmap(decoded.bitmap, target.first, target.second, true)
                    }
                    val (left, top) = when (layout) {
                        StitchPlan.Layout.VERTICAL -> {
                            val at = (plan.canvasWidth - scaled.width) / 2 to y
                            y += scaled.height
                            at
                        }
                        StitchPlan.Layout.HORIZONTAL -> {
                            val at = x to (plan.canvasHeight - scaled.height) / 2
                            x += scaled.width
                            at
                        }
                        StitchPlan.Layout.GRID -> {
                            val column = index % columns
                            val row = index / columns
                            (column * plan.cellWidth + (plan.cellWidth - scaled.width) / 2) to (row * plan.cellHeight + (plan.cellHeight - scaled.height) / 2)
                        }
                    }
                    canvas.drawBitmap(scaled, left.toFloat(), top.toFloat(), paint)
                    if (scaled !== decoded.bitmap) scaled.recycle()
                } finally {
                    decoded.bitmap.recycle()
                }
                progress("拼接", "done" to index + 1, "total" to files.size)
            }
            PartedFile.write(out) { part -> encode(bitmap, part, format, args.optInt("quality", 90).coerceIn(1, 100)) }
            return JSONObject().put("out", out.path).put("bytes", out.length()).put("images", files.size)
                .put("width", bitmap.width).put("height", bitmap.height)
        } finally {
            bitmap.recycle()
        }
    }

    /** 动图只能取第一帧（系统没有逐帧的接口）；也能只取主色。取到的那张图给模型带一张预览。 */
    private fun imageFrames(args: JSONObject): JSONObject {
        val path = requiredPath(args)
        val palette = args.optBoolean("palette", false)
        val decoded = decodeScaled(path, if (palette) 256 else 1600)
        try {
            val bitmap = decoded.bitmap
            val note = sizeNote(decoded.originalPixels, decoded.pixels)
            if (palette) {
                val pixels = IntArray(bitmap.width * bitmap.height)
                bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)  // 一次取完（图已经缩到 256 以内）
                val counts = HashMap<Int, Int>()
                for (color in pixels) {
                    val key = ((color shr 16 and 0xE0) shl 16) or ((color shr 8 and 0xE0) shl 8) or (color and 0xE0)
                    counts[key] = (counts[key] ?: 0) + 1
                }
                val colors = counts.entries.sortedByDescending { it.value }.take(8).map { String.format(Locale.ROOT, "#%06X", it.key and 0xFFFFFF) }
                return JSONObject().put("palette", JSONArray(colors)).put("note", note)
            }
            val out = outputFile(args, "jpg", path)
            PartedFile.write(out) { part -> encode(bitmap, part, "jpeg", 92) }
            return JSONObject().put("out", out.path).put("bytes", out.length()).put("preview", previewOf(bitmap, newName()))
                .put("note", "动图只取了第一帧（安卓没有逐帧解 GIF / 动图 WebP 的接口；要逐帧用 python_run + Pillow）。$note")
        } finally {
            decoded.bitmap.recycle()
        }
    }

    // ── 视频 ─────────────────────────────────────────────────────────────────

    private fun videoProbe(args: JSONObject): JSONObject {
        val source = inputFile(requiredPath(args), "视频")
        val retriever = openRetriever(source)
        val result = try {
            JSONObject()
                .put("path", source.path)
                .put("durationMs", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_DURATION))
                .put("width", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt())
                .put("height", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt())
                .put("rotation", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION).toInt())
                .put("bitrate", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_BITRATE))
        } finally {
            retriever.release()
        }
        openExtractor(source).use { holder ->
            val tracks = tracksJson(holder)
            var videoTrack = -1
            for (index in 0 until tracks.length()) {
                if (tracks.optJSONObject(index)?.optString("mime")?.startsWith("video/") == true) { videoTrack = index; break }
            }
            result.put("tracks", tracks).put("keyframeIntervalMs", if (videoTrack >= 0) keyframeInterval(holder, videoTrack) else 0L)
        }
        return result
    }

    /**
     * 关键帧间隔：前 10 个关键帧（只看前 2 分钟）里相邻两个的最大间隔，它决定剪辑精度。
     * 缓冲按格式里写的「一块最大多大」来给，至少 4MB——以前只给 256KB，高码率视频一帧比它大，读不出来被当成「没有了」。
     */
    private fun keyframeInterval(holder: Extractor, track: Int): Long {
        val extractor = holder.extractor
        val buffer = ByteBuffer.allocate(max(extractor.getTrackFormat(track).intOr(MediaFormat.KEY_MAX_INPUT_SIZE), 4 shl 20).coerceAtMost(64 shl 20))
        extractor.selectTrack(track)
        var previous = -1L
        var count = 0
        var largest = 0L
        var guard = 0
        while (count < 10 && guard++ < 40_000) {
            control.check()
            val size = extractor.readSampleData(buffer, 0)
            if (size < 0) break
            val time = extractor.sampleTime
            if (time > 120_000_000L) break
            if (extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) {
                if (previous >= 0) largest = max(largest, time - previous)
                previous = time
                count++
            }
            extractor.advance()
        }
        return largest
    }

    /**
     * 抽帧拼成网格（联系表）：每格缩到很小、整张图不超过 400 万像素，左上角画上时间；返回每一格的时间（times）和列数，
     * 模型能对上「第几格是第几秒」。另出一张预览图（preview）给模型看。
     * 用的是离给定时间最近的那一帧（OPTION_CLOSEST），不是最近的关键帧——以前取的是关键帧，误差有关键帧间隔那么大，能差好几秒。
     * 以前是每帧宽 960 竖着摞一张长图，竖屏 24 帧是 960 × 四万多像素，一张就上百 MB。
     */
    private fun videoFrames(args: JSONObject): JSONObject {
        val source = inputFile(requiredPath(args), "视频")
        val out = outputFile(args, "jpg", source.path)
        val retriever = openRetriever(source)
        try {
            val durationMs = metadata(retriever, MediaMetadataRetriever.METADATA_KEY_DURATION)
            val width = metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt()
            val height = metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt()
            val rotation = metadata(retriever, MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION).toInt()
            val times = frameTimes(args, durationMs)
            if (times.isEmpty()) {
                throw IllegalArgumentException("定不下抽哪些时间点：给 times（秒）、everySeconds，或者 count；视频的时长也得读得出来")
            }
            val (displayWidth, displayHeight) = VideoSizing.displaySize(width, height, rotation)
            val grid = ContactSheet.layout(times.size, displayWidth, displayHeight)
            val sheet = Bitmap.createBitmap(grid.sheetWidth, grid.sheetHeight, Bitmap.Config.ARGB_8888)
            try {
                val canvas = Canvas(sheet)
                canvas.drawColor(Color.rgb(24, 24, 24))
                val label = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = Color.WHITE
                    textSize = (grid.cellHeight / 16f).coerceIn(18f, 34f)
                    isFakeBoldText = true
                }
                val box = Paint().apply { color = Color.argb(170, 0, 0, 0) }
                val taken = mutableListOf<Long>()
                for ((index, timeMs) in times.withIndex()) {
                    control.check()
                    val frame = grabFrame(retriever, timeMs, grid.cellWidth, grid.cellHeight)
                    if (frame != null) {
                        try {
                            val (cellX, cellY) = grid.cellAt(index)
                            val left = cellX + (grid.cellWidth - frame.width) / 2
                            val top = cellY + (grid.cellHeight - frame.height) / 2
                            canvas.drawBitmap(frame, left.toFloat(), top.toFloat(), null)
                            drawTimestamp(canvas, left, top, timeMs, label, box)
                        } finally {
                            frame.recycle()
                        }
                        taken += timeMs
                    }
                    progress("抽帧", "done" to index + 1, "total" to times.size)
                }
                if (taken.isEmpty()) throw IllegalStateException("一帧都抽不到（这个视频的编码设备解不了，或者文件坏了）")
                PartedFile.write(out) { part -> encode(sheet, part, "jpeg", 90) }
                return JSONObject()
                    .put("out", out.path).put("frames", taken.size).put("durationMs", durationMs)
                    .put("times", JSONArray(taken)).put("columns", grid.columns).put("rows", grid.rows)
                    .put("preview", previewOf(sheet, newName()))
                    .put("note", "抽的是离每个时间最近的一帧（不是关键帧）。每格左上角是它的时间（分:秒）；" +
                        "times[i] 是第 i 格的毫秒数，格子从左到右、从上到下数。")
            } finally {
                sheet.recycle()
            }
        } finally {
            retriever.release()
        }
    }

    /** 要抽哪些时间点（毫秒，从小到大，最多 24 个）：模型给的 times；或者每 N 秒一个；或者均分 count 个。 */
    private fun frameTimes(args: JSONObject, durationMs: Long): List<Long> {
        val wanted = mutableListOf<Long>()
        val explicit = args.optJSONArray("times")
        if (explicit != null && explicit.length() > 0) {
            for (index in 0 until explicit.length()) {
                val seconds = explicit.optDouble(index, Double.NaN)
                if (seconds.isNaN() || seconds < 0) continue
                val timeMs = (seconds * 1000).toLong()
                wanted += if (durationMs > 0) timeMs.coerceAtMost(durationMs) else timeMs
            }
            // 上限：模型明说了 count 就按它，没说就是硬上限 24；超了均匀地留，不砍后半截
            val limit = if (args.has("count")) args.optInt("count", 24).coerceIn(1, 24) else 24
            return VideoSizing.pickEvenly(wanted.distinct().sorted(), limit)
        }
        val count = args.optInt("count", 6).coerceIn(1, 24)
        val every = args.optDouble("everySeconds", 0.0)
        if (every > 0) {
            var at = 0.0
            while (wanted.size < count && (durationMs <= 0 || at * 1000 < durationMs)) {
                wanted += (at * 1000).toLong()
                at += every
            }
        } else {
            if (durationMs <= 0) return emptyList()
            for (index in 0 until count) wanted += (durationMs * (index + 0.5) / count).toLong()
        }
        return wanted
    }

    /**
     * 抽一帧：先按格子的大小要一张缩小好的（解出来就小，不占全尺寸的位图）；设备不给再用原尺寸取了再缩。取不到返回 null。
     * [precise]：true 是离这个时间最近的一帧（准，一帧 0.1–1 秒）；false 是最近的关键帧（快，只看亮度的时候用）。
     */
    private fun grabFrame(retriever: MediaMetadataRetriever, timeMs: Long, maxWidth: Int, maxHeight: Int, precise: Boolean = true): Bitmap? {
        val timeUs = timeMs * 1000
        val option = if (precise) MediaMetadataRetriever.OPTION_CLOSEST else MediaMetadataRetriever.OPTION_CLOSEST_SYNC
        runCatching { retriever.getScaledFrameAtTime(timeUs, option, maxWidth, maxHeight) }.getOrNull()?.let { return it }
        val full = runCatching { retriever.getFrameAtTime(timeUs, option) }.getOrNull() ?: return null
        val (width, height) = ImageSampling.fitInside(full.width, full.height, max(maxWidth, maxHeight))
        if (width == full.width && height == full.height) return full
        val scaled = Bitmap.createScaledBitmap(full, width, height, true)
        full.recycle()
        return scaled
    }

    private fun drawTimestamp(canvas: Canvas, left: Int, top: Int, timeMs: Long, label: Paint, box: Paint) {
        val text = String.format(Locale.ROOT, "%02d:%02d", timeMs / 60_000, timeMs % 60_000 / 1000)
        val padding = label.textSize * 0.4f
        val height = label.textSize * 1.5f
        val textWidth = label.measureText(text)
        canvas.drawRoundRect(left + 6f, top + 6f, left + 6f + textWidth + padding * 2, top + 6f + height, 6f, 6f, box)
        val baseline = top + 6f + height / 2 - (label.ascent() + label.descent()) / 2
        canvas.drawText(text, left + 6f + padding, baseline, label)
    }

    /**
     * 帧序列做成 MP4。out 必须给（以前不带 out 会去读一个这个工具根本没有的参数，直接崩）。
     * width / height：给了就每帧等比缩到这个框里（比例不一样会加边）；不给就按第一帧的尺寸（长边超过 1920 的等比缩到 1920）。
     */
    private fun videoMake(args: JSONObject): JSONObject {
        if (args.optString("out").isBlank()) throw IllegalArgumentException("video_make 要给 out（产物的 .mp4 绝对路径）")
        val frames = stringList(args, "frames").toMutableList()
        val dir = args.optString("framesDir")
        if (frames.isEmpty() && dir.isNotBlank()) {
            val directory = absolute(dir)
            if (!directory.isDirectory) throw IllegalArgumentException("找不到放帧的目录：$dir")
            directory.listFiles()
                ?.filter { Regex(".*\\.(jpe?g|png|webp|heif?)$", RegexOption.IGNORE_CASE).matches(it.name) }
                ?.sortedBy { it.name }
                ?.forEach { frames += it.path }
        }
        if (frames.isEmpty()) throw IllegalArgumentException("没有帧：给 frames 数组，或者一个放图片的目录（framesDir）")
        val fps = args.optInt("fps", 30).coerceIn(1, 60)
        if (frames.size > fps * 120) throw IllegalArgumentException("帧太多了：${frames.size} 帧 × 1/$fps 秒超过 120 秒的上限")
        val out = outputFile(args, "mp4", null)
        // 先读尺寸（不解码）：第一帧的定画面大小；哪一张都别太大（Media3 要一张张解开，1080p 一张就是 8MB）
        val sizes = frames.map { imageSize(File(it)) }
        val biggest = sizes.maxOf { it.first.toLong() * it.second }
        if (biggest > ImageSampling.SAFE_PIXELS * 2) {
            throw IllegalArgumentException("有的帧太大了（${biggest / 10_000} 万像素）：画帧的时候别超过 1920×1080")
        }
        val givenWidth = args.optInt("width", 0)
        val givenHeight = args.optInt("height", 0)
        val notes = mutableListOf<String>()
        val (width, height) = if (givenWidth > 0 && givenHeight > 0) {
            // 给了框：帧等比缩进这个框，出来的画面就是框那么大，所以框自己也要封顶（默认 1080p、不做 4K 输出）。
            VideoSizing.capped(givenWidth, givenHeight)?.let { (cappedWidth, cappedHeight) ->
                notes += "给的框是 ${givenWidth}×${givenHeight}，超过 1080p 的上限，已按 ${cappedWidth}×${cappedHeight} 输出"
            }
            VideoSizing.cappedBox(givenWidth, givenHeight)
        } else {
            // 不给框：按第一帧的尺寸，长边不超过 1920
            val fit = ImageSampling.fitInside(sizes.first().first, sizes.first().second, VideoSizing.MAX_OUTPUT_EDGE)
            even(fit.first) to even(fit.second)
        }
        val durationUs = 1_000_000L / fps
        val presentation = Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT)
        val items = frames.map { frame ->
            // 图片序列必须让 Media3 认出来是「图片」：MediaItem 上要写明图片的 MIME 类型和这张图显示多久（setImageDurationMs），
            // Transformer 才会改用图片加载器（ImageAssetLoader）。不写的话它按普通媒体走 ExoPlayer 的加载器，图片轨（track type 4）
            // 不被支持，直接报 "Asset loader error"——2026-12-13 真机实测：logcat 里是 ExoPlayerAssetLoader: Unsupported track type: 4。
            // 加载器要求 EditedMediaItem 上的 durationUs 和 frameRate 都给（两个 checkState），下面两行就是。
            val mime = when (File(frame).extension.lowercase(Locale.ROOT)) {
                "jpg", "jpeg" -> MimeTypes.IMAGE_JPEG
                "png" -> MimeTypes.IMAGE_PNG
                "webp" -> MimeTypes.IMAGE_WEBP
                "heic", "heif" -> MimeTypes.IMAGE_HEIC
                else -> throw IllegalArgumentException("帧只支持 jpg / png / webp / heic：$frame")
            }
            val media = MediaItem.Builder()
                .setUri(Uri.fromFile(File(frame)))
                .setMimeType(mime)
                .setImageDurationMs((durationUs / 1000).coerceAtLeast(1))
                .build()
            EditedMediaItem.Builder(media)
                .setFrameRate(fps)
                .setDurationUs(durationUs)
                .setEffects(Effects(emptyList(), listOf(presentation)))
                .build()
        }
        val video = EditedMediaItemSequence.withVideoFrom(items)
        val audioPath = args.optString("audio")
        val composition = if (audioPath.isBlank()) {
            Composition.Builder(video).build()
        } else {
            // 可选的一条音轨：另起一条只有声音的序列。音轨比画面短，后面是静音；比画面长，画面停在最后一帧等它放完。
            val audio = inputFile(audioPath, "音轨")
            val sound = EditedMediaItemSequence.withAudioFrom(
                listOf(EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(audio))).build()),
            )
            Composition.Builder(video, sound).build()
        }
        progress("合成", "frames" to frames.size, "fps" to fps)
        runTransformer(composition, out, args.optLong("bitrate", 0), "合成")
        val result = JSONObject().put("out", out.path).put("frames", frames.size).put("fps", fps)
            .put("width", width).put("height", height).put("bytes", out.length())
        if (notes.isNotEmpty()) result.put("note", notes.joinToString(" "))
        return result
    }

    /**
     * 剪、拼、转码、变速、旋转、改比例、压体积、去音轨。这个工具总是重新编码，剪辑本来就是精确的（precise 参数没有用、也不用给）。
     */
    private fun videoEdit(args: JSONObject): JSONObject {
        val paths = stringList(args, "paths").ifEmpty { listOf(requiredPath(args)) }
        val files = paths.map { inputFile(it, "视频") }
        val out = outputFile(args, "mp4", files.first().path)
        val removeAudio = args.optBoolean("removeAudio", false)
        val infos = files.map { probeVideo(it) }
        for ((file, info) in files.zip(infos)) {
            MediaRules.inputProblem(file.name, file.length(), info.durationMs)?.let { throw IllegalArgumentException(it) }
        }
        val startMs = args.optLong("startMs", -1)
        val endMs = args.optLong("endMs", -1)
        if (startMs >= 0 && endMs > 0 && endMs <= startMs) {
            throw IllegalArgumentException("endMs 要大于 startMs（现在是 startMs=$startMs、endMs=$endMs）")
        }
        val source = infos.first()
        // 效果链：先缩放 / 改比例，再旋转。变速不走效果链，是每一段自己的属性（setSpeed，见下面）。
        val effects = mutableListOf<Effect>()
        val notes = mutableListOf<String>()
        var frameWidth = source.displayWidth   // 走到压体积那一轮之前画面多大（显示方向）
        var frameHeight = source.displayHeight
        val scaleSpec = args.optString("scale")
        val aspectSpec = args.optString("aspect")
        // 第一步（VideoSizing.firstStep）：给了 scale 照 scale（等比缩，不裁不变形；以前是写死 1280×720 再裁切，竖屏的只剩中间三分之一高）；
        // 没给、而输入超过 1080p 的，规格封顶到长边 1920——默认 1080p、不做 4K 输出，4K 的输入照样能收。
        // 尺寸都按显示方向算：竖拍的视频存的宽高是反的，Transformer 在进效果之前已经把它转正了。这里和竖拍视频的其它处理
        // 用的是同一个换算（VideoSizing.displaySize，在 probeVideo 里做），不是另一套。
        VideoSizing.firstStep(scaleSpec, frameWidth, frameHeight)?.let { step ->
            effects += Presentation.createForWidthAndHeight(step.width, step.height, Presentation.LAYOUT_SCALE_TO_FIT)
            step.note?.let { notes += it }
            frameWidth = step.width
            frameHeight = step.height
        }
        // 改比例排在缩放后面（给了 scale 就不改比例，和原来一样）
        if (scaleSpec.isBlank() && aspectSpec.isNotBlank()) {
            val ratio = parseRatio(aspectSpec)
            if (ratio > 0f) {
                effects += Presentation.createForAspectRatio(ratio, Presentation.LAYOUT_SCALE_TO_FIT)
                // 改完比例画面多大（Media3 自己的算法，见 VideoSizing.sizeForAspectRatio）：后面压体积追加缩小档时要按这个尺寸算
                val (width, height) = VideoSizing.sizeForAspectRatio(frameWidth, frameHeight, ratio)
                frameWidth = width
                frameHeight = height
            }
        }
        val rotate = args.optInt("rotate", 0)
        if (rotate % 360 != 0) {
            effects += ScaleAndRotateTransformation.Builder().setRotationDegrees(rotate.toFloat()).build()
            if (rotate % 180 != 0) { val width = frameWidth; frameWidth = frameHeight; frameHeight = width }
        }
        val speed = args.optDouble("speed", 1.0)
        val speedProvider = if (speed > 0 && speed != 1.0) constantSpeed(speed.toFloat().coerceIn(0.1f, 8f)) else null

        fun editedItems(effectList: List<Effect>): List<EditedMediaItem> = files.map { file ->
            val media = MediaItem.Builder().setUri(Uri.fromFile(file))
            if (startMs >= 0 || endMs > 0) {
                media.setClippingConfiguration(
                    MediaItem.ClippingConfiguration.Builder()
                        .setStartPositionMs(startMs.coerceAtLeast(0))
                        .apply { if (endMs > 0) setEndPositionMs(endMs) }
                        .build(),
                )
            }
            // 变速：Media3 1.11 把 SpeedChangeEffect 整个类标了废弃，改成每一段自己的属性，声音和画面一起变
            EditedMediaItem.Builder(media.build())
                .setEffects(Effects(emptyList(), effectList))
                .setRemoveAudio(removeAudio)
                .apply { if (speedProvider != null) setSpeed(speedProvider) }
                .build()
        }
        fun compositionOf(effectList: List<Effect>): Composition {
            val items = editedItems(effectList)
            // Media3 的 withAudioAndVideoFrom 会「硬要」一条音轨：输入里一条音轨都没有时，它给补一条静音的
            // （2026-12-13 真机实测：没音轨的片子剪完，凭空多出一条 AAC 音轨）。没音轨的片子不该多这一条，按只有画面处理；
            // 只要有一段带音轨（拼接时常见），仍然交给它——没有音轨的那几段补静音，音画才对得齐。
            val sequence = if (removeAudio || !paths.any { hasAudioTrack(File(it)) }) {
                EditedMediaItemSequence.withVideoFrom(items)
            } else {
                EditedMediaItemSequence.withAudioAndVideoFrom(items)
            }
            return Composition.Builder(sequence).build()
        }

        // 限体积：先按目标体积估一个码率，带着全部效果转；还超就在同一组效果上再追加一层缩小（720p、再 480p）、码率减半，最多两轮。
        // 以前这一轮是拿不带剪辑、不带效果的 MediaItem 重转的——剪过的地方白剪、加过的效果全没了，压没压到也不说。
        val maxBytes = args.optLong("maxBytes", 0)
        val givenBitrate = args.optLong("bitrate", 0)
        val outputMs = infos.sumOf { it.durationMs }.let { if (speed > 0) (it / speed).toLong() else it }
        val estimate = VideoSizing.bitrateForBytes(maxBytes, outputMs, hasAudio = !removeAudio)
        var bitrate = if (givenBitrate > 0 && estimate > 0) min(givenBitrate, estimate) else max(givenBitrate, estimate)
        var effectList = effects.toList()
        val retries = ArrayDeque(RETRY_SCALES)
        var round = 0
        while (true) {
            val stage = if (round == 0) "转码" else "压体积"
            progress(stage, "segments" to files.size, "bitrate" to bitrate, "round" to round)
            runTransformer(compositionOf(effectList), out, bitrate, stage)
            if (maxBytes <= 0 || out.length() <= maxBytes || round >= 2) break
            while (retries.isNotEmpty()) {
                val spec = retries.removeFirst()
                val target = VideoSizing.scaleTarget(spec, frameWidth, frameHeight)
                if (target == null) continue  // 已经比这一档小了，试下一档
                effectList = effectList + Presentation.createForWidthAndHeight(target.first, target.second, Presentation.LAYOUT_SCALE_TO_FIT)
                frameWidth = target.first
                frameHeight = target.second
                break
            }
            bitrate = if (bitrate > 0) max(300_000, bitrate / 2) else 1_500_000
            round++
        }
        val bytes = out.length()
        val result = JSONObject().put("out", out.path).put("bytes", bytes)
            .put("width", frameWidth).put("height", frameHeight)   // 出来的画面多大（压体积缩小过的话是缩小之后的）
        if (maxBytes > 0) {
            result.put("maxBytes", maxBytes).put("fits", bytes <= maxBytes)
            if (bytes > maxBytes) {
                notes += "压了 $round 轮还是超过 maxBytes（现在是 ${VideoSizing.humanBytes(bytes)}）：再缩短时长、去掉音轨，或者把 maxBytes 放宽"
            }
        }
        if (notes.isNotEmpty()) result.put("note", notes.joinToString(" "))
        return result
    }

    /** 转码到 [out]：整段包在 `.part` 里，成了才改名。 */
    private fun runTransformer(composition: Composition, out: File, bitrate: Long, stage: String) {
        PartedFile.write(out) { part -> export(composition, part, bitrate, stage) }
    }

    /**
     * 跑 Media3 的 Transformer，等它做完。
     * Transformer 的创建、start、查进度、cancel 都 post 到 TransformerThread 上（它要有 Looper 的线程）；这里在 IO 线程上等。
     * 等的方式还是轮询：每 0.5 秒看一眼是不是被取消了、是不是超时了，顺便报一次进度。
     */
    private fun export(composition: Composition, part: File, bitrate: Long, stage: String) {
        control.check()
        val finished = CountDownLatch(1)
        var failure: String? = null
        var transformer: Transformer? = null
        TransformerThread.call {
            val builder = Transformer.Builder(context).setVideoMimeType(MimeTypes.VIDEO_H264)
            if (bitrate > 0) {
                builder.setEncoderFactory(
                    DefaultEncoderFactory.Builder(context)
                        .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(bitrate.toInt()).build())
                        .build(),
                )
            }
            val created = builder
                .addListener(object : Transformer.Listener {
                    override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                        finished.countDown()
                    }

                    override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                        failure = "${exportException.getErrorCodeName()}：${exportException.message ?: exportException.toString()}"
                        finished.countDown()
                    }
                })
                .build()
            transformer = created
            created.start(composition, part.path)
        }
        val holder = ProgressHolder()
        try {
            // Transformer 的 getProgress 返回的是状态；AVAILABLE 的时候 holder.progress 才是 0–100
            while (!finished.await(500, TimeUnit.MILLISECONDS)) {
                control.check()
                val state = TransformerThread.call {
                    runCatching { transformer?.getProgress(holder) }.getOrDefault(Transformer.PROGRESS_STATE_NOT_STARTED)
                }
                if (state == Transformer.PROGRESS_STATE_AVAILABLE) progress(stage, "percent" to holder.progress)
            }
        } finally {
            if (finished.count > 0) {
                // 取消了、或者超时了：让 Transformer 自己收尾（它要回到自己的线程上放掉编解码器和图形资源）
                runCatching { TransformerThread.call { transformer?.cancel() } }
                finished.await(5, TimeUnit.SECONDS)
            }
        }
        failure?.let { throw IllegalStateException("转码失败：$it") }
    }

    /** 成片质检：能读、轨道对不对、首帧黑不黑、逐秒亮度（找全黑段）、有没有声音。长片子只看前 120 秒（返回里说明）。 */
    private fun videoVerify(args: JSONObject): JSONObject {
        val probe = videoProbe(args)
        val source = inputFile(requiredPath(args), "视频")
        val durationMs = probe.optLong("durationMs")
        val retriever = openRetriever(source)
        try {
            val brightness = ArrayList<Int>()
            val pixels = IntArray(32 * 32)
            var at = 0L
            while (at < durationMs && at < VERIFY_LIMIT_MS) {
                control.check()
                val frame = grabFrame(retriever, at, 32, 32, precise = false)
                brightness += if (frame == null) -1 else luma(frame, pixels).also { frame.recycle() }
                at += 1000
            }
            val tracks = probe.optJSONArray("tracks")
            val hasAudio = (0 until (tracks?.length() ?: 0)).any { tracks?.optJSONObject(it)?.optString("mime")?.startsWith("audio/") == true }
            val dark = brightness.withIndex().filter { it.value in 0..8 }.map { it.index }
            probe.put("firstFrameDark", (brightness.firstOrNull() ?: -1) in 0..8)
                .put("darkSeconds", JSONArray(dark))
                .put("hasAudio", hasAudio)
                .put("checkedSeconds", brightness.size)
            if (durationMs > VERIFY_LIMIT_MS) probe.put("note", "片子超过 2 分钟：亮度只看了前 120 秒（每秒一帧）。")
            return probe
        } finally {
            retriever.release()
        }
    }

    /** 平均亮度（0–255）。一次把像素取进数组再算，不逐个像素调 getPixel。 */
    private fun luma(bitmap: Bitmap, pixels: IntArray): Int {
        val count = bitmap.width * bitmap.height
        val buffer = if (pixels.size >= count) pixels else IntArray(count)
        bitmap.getPixels(buffer, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        var sum = 0L
        for (index in 0 until count) {
            val color = buffer[index]
            sum += ((color shr 16 and 255) * 299 + (color shr 8 and 255) * 587 + (color and 255) * 114) / 1000
        }
        return (sum / count).toInt()
    }

    // ── 音频 ─────────────────────────────────────────────────────────────────

    private fun audioProbe(args: JSONObject): JSONObject {
        val source = inputFile(requiredPath(args), "音频")
        val retriever = openRetriever(source)
        val result = try {
            JSONObject().put("path", source.path).put("bytes", source.length())
                .put("durationMs", metadata(retriever, MediaMetadataRetriever.METADATA_KEY_DURATION))
        } finally {
            retriever.release()
        }
        openExtractor(source).use { holder -> result.put("tracks", tracksJson(holder)) }
        val waveformOut = args.optString("waveformOut")
        if (waveformOut.isNotBlank()) {
            val out = absolute(waveformOut)
            if (realPath(out) in takenPaths(args)) throw IllegalArgumentException("waveformOut 不能和输入是同一个文件：$waveformOut")
            val image = drawWaveform(source)
            try {
                PartedFile.write(out) { part -> encode(image, part, "png", 100) }
                result.put("waveform", out.path).put("preview", previewOf(image, newName()))
            } finally {
                image.recycle()
            }
        }
        return result
    }

    /**
     * 波形图（最多前 60 秒）：边解码边往 1200 列里记峰值，不存采样；是一张 1200 × 300 的 PNG。
     * 以前是先把 60 秒的采样全解出来攒着再画。
     */
    private fun drawWaveform(source: File): Bitmap {
        val info = probeAudio(source)
        val spanMs = min(if (info.durationMs > 0) info.durationMs else WAVEFORM_MS, WAVEFORM_MS)
        val width = 1200
        val height = 300
        val frames = max(1L, spanMs * info.sampleRate / 1000)
        val peaks = WaveformPeaks(info.channels, width, frames)
        decodePcm(source, frames, peaks, control)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        val paint = Paint().apply { color = Color.rgb(40, 70, 120); strokeWidth = 1f }
        val middle = height / 2f
        for (x in 0 until width) {
            val half = peaks.peaks[x] / 32768f * (middle - 4f)
            canvas.drawLine(x.toFloat(), middle - half, x.toFloat(), middle + half, paint)
        }
        return bitmap
    }

    /** 把音轨原样搬出来（不转码，快）。设备不认这种编码放进 m4a，就说清楚去用 audio_edit。 */
    private fun audioExtract(args: JSONObject): JSONObject {
        val source = inputFile(requiredPath(args), "视频或音频")
        val out = outputFile(args, "m4a", source.path)
        openExtractor(source).use { holder ->
            val track = firstTrack(holder, "audio/")
            if (track < 0) throw IllegalArgumentException("这个文件里没有音轨：${source.name}")
            val format = holder.extractor.getTrackFormat(track)
            checkInput(source, format.longOr(MediaFormat.KEY_DURATION) / 1000)
            holder.extractor.selectTrack(track)
            var muxerStarted = false
            PartedFile.write(out) { part ->
                val muxer = MediaMuxer(part.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                try {
                    val outputTrack = muxer.addTrack(muxFormat(format, video = false))
                    muxer.start()
                    muxerStarted = true
                    copyTrack(holder, track, muxer, outputTrack, 0)
                    muxer.stop()
                    muxerStarted = false
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    throw IllegalArgumentException(
                        "这条音轨原样搬不出来（设备不认「${format.getString(MediaFormat.KEY_MIME)}」在 m4a 里的写法，或者文件坏了）：" +
                            "用 audio_edit 转成 aac。${describe(error)}",
                        error,
                    )
                } finally {
                    runCatching { if (muxerStarted) muxer.stop() }
                    runCatching { muxer.release() }
                }
            }
            return JSONObject().put("out", out.path).put("bytes", out.length()).put("mime", format.getString(MediaFormat.KEY_MIME))
        }
    }

    /** 给视频配 / 换一条音轨（只搬数据，音轨必须是 AAC）。 */
    private fun audioMux(args: JSONObject): JSONObject {
        val videoPath = args.optString("video").takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("要给 video（视频的绝对路径）")
        val audioPath = args.optString("audio").takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("要给 audio（音频的绝对路径）")
        val video = inputFile(videoPath, "视频")
        val audio = inputFile(audioPath, "音频")
        val out = outputFile(args, "mp4", null)
        val videoHolder = openExtractor(video)
        val audioHolder = openExtractor(audio)
        try {
            val videoTrack = firstTrack(videoHolder, "video/")
            if (videoTrack < 0) throw IllegalArgumentException("视频里没有画面轨：${video.name}")
            val audioTrack = firstTrack(audioHolder, "audio/")
            if (audioTrack < 0) throw IllegalArgumentException("音频文件里没有音轨：${audio.name}")
            val videoFormat = videoHolder.extractor.getTrackFormat(videoTrack)
            val audioFormat = audioHolder.extractor.getTrackFormat(audioTrack)
            val mime = audioFormat.getString(MediaFormat.KEY_MIME)
            if (mime != MediaFormat.MIMETYPE_AUDIO_AAC) throw IllegalArgumentException("音轨不是 AAC（$mime）：先用 audio_edit 转成 aac 再配")
            checkInput(video, videoFormat.longOr(MediaFormat.KEY_DURATION) / 1000)
            checkInput(audio, audioFormat.longOr(MediaFormat.KEY_DURATION) / 1000)
            videoHolder.extractor.selectTrack(videoTrack)
            audioHolder.extractor.selectTrack(audioTrack)
            var muxerStarted = false
            PartedFile.write(out) { part ->
                val muxer = MediaMuxer(part.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                try {
                    val videoOut = muxer.addTrack(muxFormat(videoFormat, video = true))
                    val audioOut = muxer.addTrack(muxFormat(audioFormat, video = false))
                    muxer.start()
                    muxerStarted = true
                    copyTrack(videoHolder, videoTrack, muxer, videoOut, 0)
                    copyTrack(audioHolder, audioTrack, muxer, audioOut, 0)
                    muxer.stop()
                    muxerStarted = false
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    throw IllegalArgumentException("配不出这个文件（画面和这条音轨放不进同一个 MP4，或者文件坏了）：${describe(error)}", error)
                } finally {
                    runCatching { if (muxerStarted) muxer.stop() }
                    runCatching { muxer.release() }
                }
            }
            return JSONObject().put("out", out.path).put("bytes", out.length())
        } finally {
            videoHolder.close()
            audioHolder.close()
        }
    }

    private class MixItem(val path: String, val volume: Float)

    /**
     * mix：要叠进来的音频。只用对象数组 [{ path, volume }]：path 必填，volume 0–2、不给按 1。
     * 说明里不写「字符串或者对象」两种写法——有的模型服务商解析工具说明时不认 anyOf，整个工具都登记不上。
     * 真收到了字符串形式的项，也当成 { path } 处理，不崩。
     */
    private fun mixItems(args: JSONObject): List<MixItem> {
        val array = args.optJSONArray("mix") ?: return emptyList()
        val items = mutableListOf<MixItem>()
        for (index in 0 until array.length()) {
            val (path, volume) = when (val item = array.opt(index)) {
                is String -> item to 1.0
                is JSONObject -> item.optString("path") to item.optDouble("volume", 1.0)
                else -> "" to 1.0
            }
            if (path.isBlank()) throw IllegalArgumentException("mix 里的每一项都要给 path（写成 { path, volume }）")
            items += MixItem(path, volume.toFloat().coerceIn(0f, 2f))
        }
        return items
    }

    /**
     * 音频处理，全程流式（AudioPipeline.kt）：解码 → 丢掉 startMs 之前的 → 声道转换 / 重采样 → 裁到 endMs → 混音 → 音量 / 淡入淡出 → 编码，
     * 一路只留当前这一块（4096 帧）。拼接是多段按顺序喂；混音的第二路各有自己的解码器，按采样位置和主路对齐、逐帧相加。
     * 归一要先知道峰值：第一遍解码只数峰值、不存数据，第二遍应用。
     * 输入多长的规矩在 MediaRules.audioEditPlan：给了 endMs 就能从长录音里剪一段出来（别的工具都裁不了音频）。
     * 以前是把每个采样装进 ArrayList<Short>，一两分钟的音频就把 256MB 撑爆了。
     */
    private fun audioEdit(args: JSONObject): JSONObject {
        val format = args.optString("format", "aac").trim().lowercase().let { if (it == "m4a") "aac" else it }
        if (format !in setOf("aac", "flac", "opus", "wav")) throw IllegalArgumentException("不支持的输出格式：$format（能出 aac / flac / opus / wav）")
        var mix = mixItems(args)
        var paths = stringList(args, "paths")
        if (paths.isEmpty() && args.optString("path").isNotBlank()) paths = listOf(args.optString("path"))
        if (paths.isEmpty() && mix.isNotEmpty()) { paths = listOf(mix.first().path); mix = mix.drop(1) }  // 只给了 mix：第一路当主路
        if (paths.isEmpty()) throw IllegalArgumentException("要给 path（输入音频）、paths（拼接），或者 mix（混音）")
        if (mix.size > MAX_MIX_TRACKS) throw IllegalArgumentException("混音最多 ${MAX_MIX_TRACKS} 路（现在是 ${mix.size} 路）")
        val files = paths.map { inputFile(it, "音频") }
        val mixFiles = mix.map { inputFile(it.path, "混音用的音频") to it }
        // 默认的扩展名和引擎那头补 out 时用的一样：aac / opus 是 .m4a，flac 是 .flac，wav 是 .wav
        val out = outputFile(args, MediaRules.audioExtension(format), files.first().path)
        val targetChannels = when (args.optInt("channels", 2)) {
            1 -> 1
            2 -> 2
            else -> throw IllegalArgumentException("channels 只能是 1 或 2")
        }
        var targetRate = args.optInt("sampleRate", 44_100)
        if (targetRate < 8_000 || targetRate > 96_000) throw IllegalArgumentException("sampleRate 要在 8000–96000 之间")
        val notes = mutableListOf<String>()
        if (format == "opus" && targetRate !in OPUS_RATES) {
            notes += "Opus 不认 $targetRate Hz，采样率改成了 48000。"
            targetRate = 48_000
        }
        // format 和文件名的扩展名对不上：不报错，照 format 写，提醒一句
        MediaRules.audioFormatNote(format, out.path)?.let { notes += it }
        // 2GB / 30 分钟的总上限：拼接的各段、混音的各路，每一段输入各自查
        val infos = files.map { probeAudio(it) }
        for ((file, info) in files.zip(infos)) checkInput(file, info.durationMs)
        for ((file, _) in mixFiles) checkInput(file, probeAudio(file).durationMs)
        // 输入时长的规矩（MediaRules.audioEditPlan）：没给 endMs 最多处理 10 分钟；给了 endMs、要的那一段不超过 10 分钟，多长的输入都能从里面剪一段。
        // 开工前就查，别解到一半才发现。
        val startMs = args.optLong("startMs", -1)
        val endMs = args.optLong("endMs", -1)
        val plan = MediaRules.audioEditPlan(startMs, endMs, infos.sumOf { it.durationMs }, args.optLong("maxMs", MediaRules.MAX_AUDIO_EDIT_MS))
        val gain = 10.0.pow(args.optDouble("gainDb", 0.0) / 20.0)
        val fadeInFrames = args.optLong("fadeInMs", 0).coerceIn(0, 15_000) * targetRate / 1000
        val fadeOutFrames = args.optLong("fadeOutMs", 0).coerceIn(0, 15_000) * targetRate / 1000
        // startMs 之前的在每一段输入的开头就丢掉（SkipStage），走到裁剪这一级时已经是成品的第 0 帧：这里只管终点
        val endFrame = if (endMs > 0) (endMs - plan.skipMs) * targetRate / 1000 else Long.MAX_VALUE
        // 混音的几路从成品的第几毫秒开始叠（offsetMs 是顶层的参数，几路共用一个）
        val mixOffsetMs = args.optLong("offsetMs", 0).coerceAtLeast(0)

        /** 走一遍整条管线，交进 [output]；返回交出去多少帧。 */
        fun runPass(output: PcmSink, normalize: Double): Long {
            val counter = CountingSink(output)
            var sink: PcmSink = DynamicsStage(counter, targetChannels, gain * normalize, fadeInFrames, fadeOutFrames)
            if (mixFiles.isNotEmpty()) {
                // 混音的各路和主路齐头走：主路只做出 startMs 到 endMs 这一段，它们也只会被解到这一段用得着的地方为止
                val tracks = mixFiles.map { (file, item) ->
                    MixStage.Track(DecoderSource(file, targetRate, targetChannels, plan.capMs, control), item.volume, mixOffsetMs * targetRate / 1000)
                }
                sink = MixStage(sink, targetChannels, tracks)
            }
            val trim = TrimStage(sink, targetChannels, 0, endFrame)
            sink = trim
            // 拼接的各段按顺序喂，每一段按同一个规矩各自算（MediaRules.segmentOf）：丢掉 startMs 之前的、解到终点为止；
            // 整段都在终点之后的那些不用打开。没给 endMs 时终点就是上限（10 分钟）。
            var atMs = 0L   // 下一段从拼接时间轴的第几毫秒开始
            try {
                for (file in files) {
                    val (skipMs, untilMs) = MediaRules.segmentOf(plan, atMs)
                    if (untilMs <= 0 || trim.finished) break
                    progress("解码", "file" to file.name)
                    val reader = withAudioReader(file) { reader ->
                        // startMs 之前的数据进管线之前就丢掉：不用转换声道、不用重采样
                        val entered = SkipStage(trim, reader.channels, skipMs * reader.sampleRate / 1000)
                        val converted = LinearResampler(ChannelConverter(entered, reader.channels, targetChannels), reader.sampleRate, targetRate, targetChannels)
                        pump(reader, untilMs * reader.sampleRate / 1000, converted, control)
                    }
                    atMs += reader.framesRead * 1000 / reader.sampleRate
                }
                progress("编码")
                sink.finish()
            } catch (error: Throwable) {
                sink.close()
                throw error
            }
            return counter.frames
        }

        val normalize = args.optBoolean("normalize", false)
        var peak = 0
        if (normalize) {
            progress("归一", "pass" to 1)
            val meter = PeakMeter(targetChannels)
            runPass(meter, 1.0)
            peak = meter.peak
        }
        val written = PartedFile.write(out) { part ->
            runPass(AudioFileSink.create(part, format, targetRate, targetChannels, AUDIO_BITRATE, control), if (peak > 0) 32000.0 / peak else 1.0)
        }
        val result = JSONObject().put("out", out.path).put("bytes", out.length()).put("format", format)
            .put("sampleRate", targetRate).put("channels", targetChannels).put("durationMs", written * 1000 / targetRate)
        if (normalize) result.put("peakBefore", peak)
        if (notes.isNotEmpty()) result.put("note", notes.joinToString(" "))
        return result
    }

    // ── 字幕 ─────────────────────────────────────────────────────────────────

    /**
     * 生成字幕文件。两种来路：
     *  - 文字稿（text / textFile）：断句、按读速排时间、断行都算好（SubtitleBuilder）；
     *  - 已有的字幕（srtFile）：读进来，按 durationMs 伸缩、按 shiftMs 平移，太长的行重新断。
     * vtt: true 时另出一份「out 的扩展名换成 .vtt」的文件（路径规矩和引擎那头的 vttSideCar 一字不差）。
     */
    private fun subtitleBuild(args: JSONObject): JSONObject {
        val landscape = args.optString("orientation", "landscape").trim().lowercase() != "portrait"
        val options = SubtitleBuilder.Options(landscape, args.optLong("durationMs", 0), args.optLong("shiftMs", 0))
        val srtFile = args.optString("srtFile")
        val built = if (srtFile.isNotBlank()) {
            SubtitleBuilder.fromCues(SrtParser.parse(readText(inputFile(srtFile, "字幕文件"))), options)
        } else {
            val text = args.optString("text")
            if (text.isNotBlank()) {
                SubtitleBuilder.fromText(text, options)
            } else {
                val file = args.optString("textFile").takeIf { it.isNotBlank() }
                    ?: throw IllegalArgumentException("文字稿是空的：给 text，或者 textFile（文字稿文件的绝对路径）")
                SubtitleBuilder.fromText(readText(inputFile(file, "文字稿")), options)
            }
        }
        val out = outputFile(args, "srt", "字幕")
        PartedFile.write(out) { part -> part.writeText(SrtParser.format(built.cues)) }
        val result = JSONObject().put("out", out.path).put("cues", built.cues.size)
        built.note?.let { result.put("note", it) }
        if (args.optBoolean("vtt", false)) {
            val vtt = absolute(MediaRules.vttSideCar(out.path))
            if (realPath(vtt) in takenPaths(args)) throw IllegalArgumentException("vtt 的输出不能和输入是同一个文件：${vtt.path}")
            PartedFile.write(vtt) { part -> part.writeText(SrtParser.format(built.cues, vtt = true)) }
            result.put("vtt", vtt.path)
        }
        return result
    }

    private fun readText(file: File): String = try {
        file.readText()
    } catch (error: Exception) {
        throw IllegalArgumentException("读不了 ${file.name}（不是文本，或者编码不对）", error)
    }

    private fun subtitleBurn(args: JSONObject): JSONObject {
        val videoPath = args.optString("video").takeIf { it.isNotBlank() } ?: throw IllegalArgumentException("要给 video（输入视频的绝对路径）")
        val video = inputFile(videoPath, "视频")
        val out = outputFile(args, "mp4", video.path)
        val info = probeVideo(video)
        MediaRules.inputProblem(video.name, video.length(), info.durationMs)?.let { throw IllegalArgumentException(it) }
        if (info.width <= 0 || info.height <= 0) throw IllegalArgumentException("读不到视频的画面尺寸：${video.name}")
        val srtPath = args.optString("srt")
        val fixedText = args.optString("text")
        val cues: List<Cue> = when {
            srtPath.isNotBlank() -> SrtParser.parse(readText(inputFile(srtPath, "字幕文件")))
            fixedText.isNotBlank() -> listOf(Cue(0, if (info.durationMs > 0) info.durationMs else 3_600_000, fixedText))
            else -> throw IllegalArgumentException("给 srt（字幕文件）或者 text（整段固定文字）")
        }
        if (cues.isEmpty()) throw IllegalArgumentException("字幕文件里没有内容")
        // 每条最多两行：放不下的先缩字号（最多到 60%），再放不下就按两行一组拆成几条、时间均分。以前是 take(2)，后面的字直接丢了。
        val layout = SubtitleLayout.fit(cues, landscape = info.displayWidth >= info.displayHeight)
        val notes = mutableListOf<String>()
        // 规格封顶：烧字幕一定要重编码，输出不超过 1080p——输入（显示方向）长边超过 1920 的等比缩到 1920，排在叠加层前面。
        // 和 video_edit 是同一个算法（VideoSizing.capped），显示方向的尺寸也是 probeVideo 里按旋转信息换好的那一个。
        val capped = VideoSizing.capped(info.displayWidth, info.displayHeight)
        val effects = mutableListOf<Effect>()
        if (capped != null) {
            effects += Presentation.createForWidthAndHeight(capped.first, capped.second, Presentation.LAYOUT_SCALE_TO_FIT)
            notes += VideoSizing.cappedNote(info.displayWidth, info.displayHeight)
        }
        // 模型给字号的时候只知道输入多大（它是按输入的画面给的）：画面缩小了，字号按同样的比例缩小，看上去才和它设计的一样大。
        val givenFontSize = args.optInt("fontSize", 0)
        val fontSize = if (capped == null || givenFontSize <= 0) {
            givenFontSize
        } else {
            (givenFontSize * capped.second.toDouble() / info.displayHeight).toInt().coerceAtLeast(8)
        }
        if (capped != null && givenFontSize > 0 && fontSize != givenFontSize) {
            notes += "给的字号按同样的比例缩小了（$givenFontSize → $fontSize）"
        }
        val overlay = SubtitleOverlay(layout.cues, fontSize, args.optString("position", "bottom"))
        progress("烧字幕", "cues" to cues.size)
        // 用 Media3 的 CanvasOverlay 按时间画字幕（它每帧回调带时间），保留原来的音轨。
        // 叠加层的画布跟着进来的每一帧走（见 SubtitleOverlay）：排在前面的封顶先把画面缩到 1080p，画布就是 1080p 的。
        // 这里不加「裁到某个尺寸」的那种 Presentation——帧本来就已经是显示方向，再加一道只会在两头读到的旋转信息不一致时把画面裁掉大半。
        effects += OverlayEffect(listOf(overlay))
        val item = EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(video)))
            .setEffects(Effects(emptyList(), effects))
            .build()
        // 原来的音轨照旧带着；原片没有音轨的，不补静音轨（同 video_edit：withAudioAndVideoFrom 会硬要一条音轨）。
        val sequence = if (hasAudioTrack(video)) {
            EditedMediaItemSequence.withAudioAndVideoFrom(listOf(item))
        } else {
            EditedMediaItemSequence.withVideoFrom(listOf(item))
        }
        val composition = Composition.Builder(sequence).build()
        runTransformer(composition, out, 0L, "烧字幕")
        val result = JSONObject().put("out", out.path).put("cues", cues.size).put("bytes", out.length())
            .put("width", capped?.first ?: info.displayWidth).put("height", capped?.second ?: info.displayHeight)
        if (layout.shrunk > 0 || layout.split > 0) {
            result.put("shrunk", layout.shrunk).put("split", layout.split)
            notes += "有 ${layout.shrunk} 条缩小了字号、${layout.split} 条被拆成了多条（每条最多两行），字没有丢。"
        }
        if (notes.isNotEmpty()) result.put("note", notes.joinToString(" "))
        return result
    }

    /**
     * 按时间画字幕的叠加层（Media3 每帧回调带时间）。排成几行、缩不缩字号在 SubtitleLayout 里算好了，这里只管画：
     * 默认放在底部安全区（留 8% 的高度，避开手势条），白字黑描边；position 给 top / center 时换位置。
     *
     * 画布跟着进来的每一帧的大小走：竖拍的视频（存的是 1920×1080、靠旋转 90 度立起来）进到这里时已经被 Transformer 转正，
     * 画布就是竖的 1080×1920。以前画布按存储方向的 1920×1080 建，字幕落在画面正中间、还偏小。
     *
     * 线程：onDraw 在 Media3 的图形线程上调用，只读不可变的数据（排好版的字幕、样式），不碰外部可变状态。
     * 这块画布 Media3 是复用的：换了一条才重画，重画前先擦干净。
     */
    private class SubtitleOverlay(
        private val cues: List<SubtitleLayout.Fitted>,
        private val fontSize: Int,
        private val position: String,
    ) : CanvasOverlay(true) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textAlign = Paint.Align.CENTER
            isFakeBoldText = true
        }
        private var drawnWidth = -1
        private var drawnHeight = -1
        private var drawnCue = -2

        override fun onDraw(canvas: Canvas, presentationTimeUs: Long) {
            val width = canvas.width
            val height = canvas.height
            val ms = presentationTimeUs / 1000
            val index = cues.indexOfFirst { ms >= it.startMs && ms < it.endMs }
            // 画面没变就不重画：Media3 只在位图内容变了的时候才重新上传贴图，每帧重画一张 1080p 的图是白费劲
            if (width == drawnWidth && height == drawnHeight && index == drawnCue) return
            canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
            drawnWidth = width
            drawnHeight = height
            drawnCue = index
            if (index < 0) return
            val cue = cues[index]
            val lines = cue.text.split('\n')
            val base = fontSize.takeIf { it > 0 } ?: (height * 0.05f).toInt().coerceAtLeast(12)
            paint.textSize = base * cue.scale
            // 一行比画面还宽（特别长的英文单词、或者画面特别窄）：再缩到装得下为止
            val widest = lines.maxOf { paint.measureText(it) }
            if (widest > width * 0.92f) paint.textSize *= width * 0.92f / widest
            paint.setShadowLayer((paint.textSize * 0.10f).coerceAtLeast(2f), 0f, 0f, Color.BLACK)
            val lineHeight = paint.textSize * 1.25f
            val total = lineHeight * lines.size
            val top = when (position) {
                "top" -> height * 0.06f
                "center" -> (height - total) / 2f
                else -> height - height * 0.08f - total
            }
            var baseline = top + paint.textSize
            for (line in lines) {
                canvas.drawText(line, width / 2f, baseline, paint)
                baseline += lineHeight
            }
        }
    }

    /** "宽x高"、"宽x"（等比）或者 "x高"（等比）。 */
    private fun parseSize(spec: String, originalWidth: Int, originalHeight: Int): Pair<Int, Int> {
        val parts = spec.lowercase().replace('×', 'x').split('x')
        if (parts.size != 2) throw IllegalArgumentException("resize 要写成 宽x高、宽x，或者 x高：$spec")
        val width = parts[0].trim().toIntOrNull()
        val height = parts[1].trim().toIntOrNull()
        return when {
            width != null && width > 0 && height != null && height > 0 -> width to height
            width != null && width > 0 -> width to (originalHeight.toLong() * width / originalWidth).toInt().coerceAtLeast(1)
            height != null && height > 0 -> (originalWidth.toLong() * height / originalHeight).toInt().coerceAtLeast(1) to height
            else -> throw IllegalArgumentException("resize 要写成 宽x高、宽x，或者 x高：$spec")
        }
    }

    /** "9:16" → 0.5625；认不出返回 0。 */
    private fun parseRatio(spec: String): Float {
        val parts = spec.split(':')
        if (parts.size != 2) return 0f
        val width = parts[0].trim().toDoubleOrNull() ?: return 0f
        val height = parts[1].trim().toDoubleOrNull() ?: return 0f
        if (width <= 0 || height <= 0) return 0f
        return (width / height).toFloat()
    }

    /**
     * 速度固定的 SpeedProvider：从头到尾都是这个速度，没有下一次变化。交给 EditedMediaItem.Builder.setSpeed。
     * 以前变速走的是 SpeedChangeEffect，Media3 1.11 把整个类标了废弃，它内部包的也是这么一个 provider。
     * setSpeed(SpeedProvider) 是稳定接口，音高不保持（变速之后声音的调子跟着变）；要保持音高得用带 ExperimentalApi 的那个重载。
     */
    private fun constantSpeed(speed: Float): SpeedProvider = object : SpeedProvider {
        override fun getSpeed(timeUs: Long): Float = speed
        override fun getNextSpeedChangeTimeUs(timeUs: Long): Long = C.TIME_UNSET
    }

    companion object {
        private const val TAG = "MediaTools"
        /** 给模型看的预览图放在缓存目录的这个子目录里（MediaHost 每次启动清空），不放工作区。 */
        private const val PREVIEW_DIR = "media-preview"
        private const val PREVIEW_EDGE = 1568
        /**
         * 预览图最大 150KB。上游只把 base64 之后不超过 200KiB 的图直接给模型看，再大会存成产物、换成一行文字——
         * 所以 150–300KB 的小图模型反而看不到，宁可多压一点。
         */
        private const val PREVIEW_BYTES = 150_000L
        private const val MAX_STITCH_IMAGES = 60
        private const val MAX_MIX_TRACKS = 4
        private const val AUDIO_BITRATE = 128_000
        /** 逐秒看亮度的上限：再长的片子只看前 2 分钟。 */
        private const val VERIFY_LIMIT_MS = 120_000L
        /** 波形图最多画前 60 秒。 */
        private const val WAVEFORM_MS = 60_000L
        private val OPUS_RATES = setOf(8000, 12000, 16000, 24000, 48000)
        private val IMAGE_FORMATS = setOf("jpeg", "png", "webp", "heic")
        /** 压体积重试时追加的缩小档：先 720p，再 480p。 */
        private val RETRY_SCALES = listOf("720p", "480p")
    }
}

/** HEIC 编码（androidx.heifwriter；Bitmap.compress 不支持 HEIC）。 */
internal object HeifWriter {
    fun encode(context: Context, bitmap: Bitmap, out: File, quality: Int) {
        val writer = androidx.heifwriter.HeifWriter.Builder(
            out.path, bitmap.width, bitmap.height, androidx.heifwriter.HeifWriter.INPUT_MODE_BITMAP,
        ).setQuality(quality.coerceIn(1, 100)).build()
        try {
            writer.addBitmap(bitmap)
        } finally {
            writer.close()
        }
    }
}

/**
 * Media3 的 Transformer 要在有 Looper 的线程上创建和调用；以前是在 IO 协程里直接建、直接 start。
 * 现在专门给它一个线程：创建、start、查进度、cancel 都 post 到这个线程上做，等的活儿留在调用方（IO 线程）那边。
 * MediaHost 关闭的时候把它退出，下次用到再开。
 */
internal object TransformerThread {
    private val lock = Any()
    private var thread: HandlerThread? = null

    private fun handler(): Handler = synchronized(lock) {
        val current = thread?.takeIf { it.isAlive } ?: HandlerThread("media-transformer").apply { start() }.also { thread = it }
        Handler(current.looper)
    }

    /** 到 Transformer 线程上跑一段，原地等结果。线程正要退出、post 不进去的话，重开一个再试一次。 */
    fun <T> call(block: () -> T): T {
        repeat(2) {
            val task = FutureTask<T>(Callable<T> { block() })
            if (handler().post(task)) {
                try {
                    return task.get()
                } catch (wrapped: ExecutionException) {
                    // 线程那边抛的原样往外抛，别裹一层 ExecutionException（给模型看的就是一串英文类名了）
                    throw wrapped.cause ?: wrapped
                }
            }
            quit()
        }
        throw IllegalStateException("转码线程起不来")
    }

    /** 退出这个线程。下一次用到会重新开。 */
    fun quit() {
        synchronized(lock) {
            thread?.quitSafely()
            thread = null
        }
    }
}
