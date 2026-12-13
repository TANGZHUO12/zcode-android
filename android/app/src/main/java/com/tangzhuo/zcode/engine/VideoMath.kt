package com.tangzhuo.zcode.engine

import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * 视频的纯计算（不碰安卓框架，JVM 单测直接测）：缩放的目标尺寸、压体积该用的码率、联系表的网格。
 *
 * 尺寸一律按**显示方向**算（竖拍的视频存的画面是横的 1920×1080、靠旋转 90 度才立起来；Media3 的 Transformer 在进效果之前
 * 已经把它转正，所以给效果的尺寸也按转正之后的算）。以前 scale:"720p" 写死 1280×720 再裁切，竖屏的就只剩中间三分之一高。
 */
internal object VideoSizing {
    /** 画面显示出来是多大：旋转 90 / 270 度的宽高是反的。 */
    fun displaySize(width: Int, height: Int, rotation: Int): Pair<Int, Int> {
        val normalized = ((rotation % 180) + 180) % 180
        return if (normalized == 90) height to width else width to height
    }

    /**
     * scale 参数 → 目标画面（显示方向的宽、高），交给 Presentation.createForWidthAndHeight(…, LAYOUT_SCALE_TO_FIT)。
     * 不用缩就返回 null（已经够小，或者认不出这个写法）：
     *  - "480p" / "720p" / "1080p" …：短边缩到这么多，不放大。两边按源画面的比例算、取偶数，所以不会加边；
     *  - "宽x高"：等比缩到这个框里。框就是画面的尺寸，比例不一样时 Media3 会加边。
     */
    fun scaleTarget(spec: String, width: Int, height: Int): Pair<Int, Int>? {
        if (width <= 0 || height <= 0) return null
        val text = spec.trim().lowercase().replace('×', 'x')
        val shortSide = when (text) {
            "360p" -> 360
            "480p" -> 480
            "720p" -> 720
            "1080p" -> 1080
            "1440p" -> 1440
            "2160p", "4k" -> 2160
            else -> 0
        }
        if (shortSide > 0) return shortSideAtMost(width, height, shortSide)
        val parts = text.split('x')
        if (parts.size != 2) return null
        val boxWidth = parts[0].trim().toIntOrNull() ?: return null
        val boxHeight = parts[1].trim().toIntOrNull() ?: return null
        if (boxWidth <= 0 || boxHeight <= 0) return null
        if (width <= boxWidth && height <= boxHeight) return null
        return even(boxWidth) to even(boxHeight)
    }

    /** 短边缩到 [shortSide]，不放大；已经不到这个数就返回 null。 */
    fun shortSideAtMost(width: Int, height: Int, shortSide: Int): Pair<Int, Int>? {
        if (width <= 0 || height <= 0 || min(width, height) <= shortSide) return null
        return if (width <= height) {
            shortSide to even(height.toDouble() * shortSide / width)
        } else {
            even(width.toDouble() * shortSide / height) to shortSide
        }
    }

    /**
     * 改比例之后画面多大。算法照 Media3 1.11.1 的 Presentation.applyAspectRatio（LAYOUT_SCALE_TO_FIT，加边不裁）：
     * 目标比例比画面更宽 → 高不变、宽 = 高 × 比例；不然 → 宽不变、高 = 宽 ÷ 比例。两边各自四舍五入。
     * 压体积要再追加一层缩小时，得按改完比例的这个尺寸算，不然档位会算错（比如 1:1 之后是 1920×1920，不是 1920×1080）。
     */
    fun sizeForAspectRatio(width: Int, height: Int, ratio: Float): Pair<Int, Int> {
        if (width <= 0 || height <= 0 || ratio <= 0f || ratio.isNaN()) return width to height
        val current = width.toFloat() / height
        return if (ratio > current) (height.toFloat() * ratio).roundToInt() to height else width to (width.toFloat() / ratio).roundToInt()
    }

    /** 输出的规格封顶：画面最长边不超过这个数（1080p）。不做 4K 输出，4K 的输入照样能收。 */
    const val MAX_OUTPUT_EDGE = 1920

    /**
     * 规格封顶：画面（按显示方向）最长边超过 [maxEdge] 的，等比缩到最长边正好 [maxEdge]（不裁不变形，两边取偶数）；
     * 本来就不超过的返回 null。横屏的 3840×2160 → 1920×1080，竖屏的 2160×3840 → 1080×1920。
     */
    fun capped(width: Int, height: Int, maxEdge: Int = MAX_OUTPUT_EDGE): Pair<Int, Int>? {
        if (width <= 0 || height <= 0 || maxEdge <= 0 || maxOf(width, height) <= maxEdge) return null
        val scale = maxEdge.toDouble() / maxOf(width, height)
        return even(width * scale) to even(height * scale)
    }

    /** 封顶生效时给模型的一句提醒。 */
    fun cappedNote(width: Int, height: Int): String = "输入是 ${width}×${height}，已按 1080p 输出"

    /**
     * video_make 给的框（宽x高）：取偶数，框自己也要封顶——框的长边超过 1920 的再等比缩到 1920。
     * 每一帧先是等比缩进这个框的，框多大、出来的画面就多大，所以封顶封的是框。
     */
    fun cappedBox(width: Int, height: Int): Pair<Int, Int> {
        val box = even(width.coerceAtLeast(2)) to even(height.coerceAtLeast(2))
        return capped(box.first, box.second) ?: box
    }

    /** video_edit 开头缩到多大（[firstStep] 的结果）；[note] 是封顶生效时给模型的提醒，没封顶是 null。 */
    data class SizeStep(val width: Int, val height: Int, val note: String?)

    /** scale 认得出的几种写法：480p / 1080p / 4k，或者 宽x高。 */
    private val KNOWN_SCALE = Regex("(\\d+\\s*[pk]|\\d+\\s*x\\s*\\d+)")

    /**
     * video_edit 的第一步该不该缩、缩到多大。画面按显示方向给，结果也按显示方向：
     *  - 给了 scale、它算得出一个目标：照 scale（哪怕目标还比 1080p 大，那是模型明说的）；
     *  - 不然就规格封顶：输入长边超过 1920 的等比缩到 1920。「不然」包括没给 scale，也包括给了但没起作用的
     *    （写错了、或者片子本来就在它说的框里）——写错的 scale 不能让一条 4K 的片子悄悄溜出去，提醒里会说清是哪种。
     * 都不用缩返回 null。
     */
    fun firstStep(scaleSpec: String, width: Int, height: Int): SizeStep? {
        val target = if (scaleSpec.isBlank()) null else scaleTarget(scaleSpec, width, height)
        if (target != null) return SizeStep(target.first, target.second, null)
        val capped = capped(width, height) ?: return null
        val why = when {
            scaleSpec.isBlank() -> ""
            KNOWN_SCALE.matches(scaleSpec.trim().lowercase().replace('×', 'x')) -> "，scale「$scaleSpec」没让它变小"
            else -> "，scale「$scaleSpec」没认出来"
        }
        return SizeStep(capped.first, capped.second, "输入是 ${width}×${height}${why}，已按 1080p 输出")
    }

    /** 编码器要偶数的宽高。 */
    private fun even(value: Int): Int = max(2, (value + 1) / 2 * 2)
    private fun even(value: Double): Int = even(value.roundToInt())

    /**
     * 要把 [durationMs] 这么长的片子压到 [maxBytes] 以内，视频码率先定多少（bps）。
     *
     * 总码率 = 体积 × 8 ÷ 秒；先留一成给封装开销，再扣掉音轨（按 [audioKbps] 估），剩下的给画面。
     * 再低也不低于 [floorKbps]：比这还低画面已经糊了，不如如实告诉用户「压不到」。
     * 时长不知道返回 0：不指定码率，用编码器的默认值，转完再看体积。
     */
    fun bitrateForBytes(maxBytes: Long, durationMs: Long, hasAudio: Boolean = true, audioKbps: Int = 128, floorKbps: Int = 300): Long {
        if (maxBytes <= 0 || durationMs <= 0) return 0
        val seconds = durationMs / 1000.0
        val totalKbps = maxBytes * 8.0 / 1000.0 / seconds * 0.9
        val videoKbps = totalKbps - if (hasAudio) audioKbps else 0
        return (max(floorKbps.toDouble(), videoKbps) * 1000).toLong()
    }

    /** 把字节数说成人话：1.9MB、235KB。 */
    fun humanBytes(bytes: Long): String = when {
        bytes >= 1L shl 30 -> "${(bytes * 10 shr 30) / 10.0}GB"
        bytes >= 1L shl 20 -> "${(bytes * 10 shr 20) / 10.0}MB"
        bytes >= 1L shl 10 -> "${(bytes * 10 shr 10) / 10.0}KB"
        else -> "$bytes 字节"
    }

    /**
     * 时间点太多的时候均匀地留 [limit] 个（头尾都留着），不是简单地砍掉后半截——
     * 模型给了 40 个时间点、上限是 24，砍后半截的话片子的后一半一帧都看不到。
     */
    fun pickEvenly(values: List<Long>, limit: Int): List<Long> {
        if (limit <= 0 || values.isEmpty()) return emptyList()
        if (values.size <= limit) return values
        val last = (values.size - 1).toLong()
        val step = (limit - 1).toLong().coerceAtLeast(1)
        return (0 until limit).map { values[(it * last / step).toInt()] }
    }
}

/** 抽帧联系表的网格：每格多大、几列几行，整张图不超过多少像素。 */
internal object ContactSheet {
    class Layout(val columns: Int, val rows: Int, val cellWidth: Int, val cellHeight: Int) {
        val sheetWidth: Int get() = columns * cellWidth
        val sheetHeight: Int get() = rows * cellHeight

        /** 第 [index] 格的左上角。 */
        fun cellAt(index: Int): Pair<Int, Int> = (index % columns) * cellWidth to (index / columns) * cellHeight
    }

    /**
     * [count] 帧，每帧 [frameWidth] × [frameHeight]（显示方向）。
     * 列数取「差不多排成方形」的那个（帧数开方、向上取整），最多 [maxColumns] 列——竖屏的帧排出来自然就高。
     * 每格缩到宽不超过 [maxCellWidth]，整张图不超过 [maxPixels]（400 万像素 = 16MB）：格宽的上限从这两个条件里解出来。
     * 以前是把每帧缩到宽 960 竖着摞成一张长图，竖屏 24 帧是 960 × 四万多像素，一张就上百 MB。
     */
    fun layout(
        count: Int,
        frameWidth: Int,
        frameHeight: Int,
        maxCellWidth: Int = 480,
        maxColumns: Int = 4,
        maxPixels: Long = 4_000_000L,
    ): Layout {
        val frames = count.coerceAtLeast(1)
        val columns = ceil(sqrt(frames.toDouble())).toInt().coerceIn(1, maxColumns.coerceAtLeast(1))
        val rows = (frames + columns - 1) / columns
        val known = frameWidth > 0 && frameHeight > 0
        val aspect = if (known) frameWidth.toDouble() / frameHeight else 16.0 / 9.0
        // 整张图的像素 = 列 × 行 × 格宽² ÷ 宽高比，所以格宽 ≤ √(上限 × 宽高比 ÷ (列 × 行))。
        val byPixels = sqrt(maxPixels.toDouble() * aspect / (columns * rows)).toInt()
        var cellWidth = even(min(maxCellWidth, byPixels))
        var cellHeight = heightFor(cellWidth, frameWidth, frameHeight)
        // 取整可能多出一两个像素，超了就把格宽减 2 再算。
        while (columns.toLong() * rows * cellWidth * cellHeight > maxPixels && cellWidth > 2) {
            cellWidth -= 2
            cellHeight = heightFor(cellWidth, frameWidth, frameHeight)
        }
        return Layout(columns, rows, cellWidth, cellHeight)
    }

    /** 宽 [cellWidth] 的时候格高是多少：按帧的宽高比、整数算（480 × 1080 ÷ 1920 正好是 270，浮点算会飘成 270.0000006）。 */
    private fun heightFor(cellWidth: Int, frameWidth: Int, frameHeight: Int): Int {
        val height = if (frameWidth > 0 && frameHeight > 0) {
            ((cellWidth.toLong() * frameHeight + frameWidth - 1) / frameWidth).toInt()
        } else {
            ceil(cellWidth / (16.0 / 9.0)).toInt()
        }
        return even(height)
    }

    private fun even(value: Int): Int = max(2, (value + 1) / 2 * 2)
}
