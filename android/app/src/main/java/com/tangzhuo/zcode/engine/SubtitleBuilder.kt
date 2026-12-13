package com.tangzhuo.zcode.engine

import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToLong

/** 一条字幕。[text] 里的换行就是断好的行。 */
internal data class Cue(val startMs: Long, val endMs: Long, val text: String)

/**
 * 一个字在字幕里占多宽、读它要多久（纯计算）。
 *
 * 占位：汉字（日文假名、韩文一样）一个算 1，拉丁字母和数字算 0.55，空格算 0.3。给模型的规矩「横屏每行 ≤ 16、竖屏 ≤ 10」就是按这个数说的，
 * 所以中英混排也是同一把尺子。
 * 读速：汉字 4.5 个/秒，拉丁字母和数字 12 个/秒，空格标点不占时间。以前只数汉字，一句英文的分量是 0、时间轴全错。
 */
internal object TextUnits {
    const val WIDE = 1        // 汉字、假名、韩文
    const val WIDE_PUNCT = 2  // 全角的标点
    const val NARROW = 3      // 拉丁字母、数字
    const val SPACE = 4
    const val OTHER = 5       // 半角标点、符号、表情

    fun kind(character: Char): Int {
        val code = character.code
        if (character == ' ' || code == 0x3000) return SPACE
        if (isWidePunctuation(code)) return WIDE_PUNCT
        if (code in 0x4E00..0x9FFF || code in 0x3400..0x4DBF || code in 0xF900..0xFAFF) return WIDE  // 汉字
        if (code in 0x3040..0x30FF || code in 0x31F0..0x31FF) return WIDE                              // 假名
        if (code in 0xAC00..0xD7AF || code in 0x1100..0x11FF || code in 0x3130..0x318F) return WIDE    // 韩文
        if (code in 0xFF21..0xFF3A || code in 0xFF41..0xFF5A || code in 0xFF10..0xFF19) return WIDE    // 全角的字母数字
        if (Character.isSurrogate(character)) return OTHER                                                   // 表情的一半，两半合起来算 1
        if (character.isLetterOrDigit()) return NARROW
        return OTHER
    }

    private fun isWidePunctuation(code: Int): Boolean =
        code in 0x3001..0x303F || code in 0xFE30..0xFE4F || code in 0xFF01..0xFF20 || code in 0xFF3B..0xFF40 ||
            code in 0xFF5B..0xFF65 || code == 0x2014 || code == 0x2026 || code == 0x00B7

    /** 一个字的占位。 */
    fun width(character: Char): Double = when (kind(character)) {
        WIDE, WIDE_PUNCT -> 1.0
        NARROW -> 0.55
        SPACE -> 0.3
        OTHER -> 0.5
        else -> 0.5
    }

    fun width(text: CharSequence, from: Int = 0, until: Int = text.length): Double {
        var total = 0.0
        for (index in from until until) total += width(text[index])
        return total
    }
}

internal object ReadingSpeed {
    /** 读完 [text] 要多少毫秒。 */
    fun durationMs(text: String): Long {
        var wide = 0
        var narrow = 0
        for (character in text) {
            when (TextUnits.kind(character)) {
                TextUnits.WIDE -> wide++
                TextUnits.NARROW -> narrow++
            }
        }
        return ((wide / 4.5 + narrow / 12.0) * 1000).toLong()
    }
}

/**
 * 断行（纯计算）。每一行按占位算、不超过上限；装不下了在这一行里从后往前找断点：
 * 优先上一个标点之后，其次上一个空格之后（都要至少占了半行，不然第一行只剩几个字），都不行才硬断。
 * 以前是数够 16 个字就切，英文单词会被切成两半，标点也会落在行首。
 */
internal object LineBreaker {
    /** 这些之后可以断。 */
    const val BREAK_AFTER = "，。！？；：、…,.!?;:）》」』】〕〉"
    /** 不能落在行首的：断点正好在它们前面的话，挤到上一行的行尾去（最多宽出一个字）。 */
    private const val NO_LINE_START = "，。！？；：、…）》」』】〕〉,.!?;:"
    /** 不能落在行尾的（开引号、开括号）：挪到下一行。 */
    private const val NO_LINE_END = "《「『（【"

    /** [text] 里原有的换行照算一行；每行再按 [maxUnits] 断。 */
    fun wrap(text: String, maxUnits: Double): List<String> {
        val lines = mutableListOf<String>()
        for (paragraph in text.split('\n')) {
            val piece = paragraph.trim()
            if (piece.isNotEmpty()) lines += fill(piece, maxUnits)
        }
        return lines
    }

    private fun fill(text: String, maxUnits: Double): List<String> {
        val lines = mutableListOf<String>()
        var start = 0
        while (start < text.length) {
            // 先尽量往这一行里装
            var end = start
            var units = 0.0
            while (end < text.length) {
                val next = units + TextUnits.width(text[end])
                if (next > maxUnits && end > start) break
                units = next
                end++
            }
            if (end >= text.length) {
                lines += text.substring(start).trimEnd()
                break
            }
            var cut = -1
            val half = units * 0.5
            for (index in end downTo start + 1) {
                if (TextUnits.width(text, start, index) < half) break
                if (text[index - 1] in BREAK_AFTER) { cut = index; break }
            }
            if (cut < 0) {
                for (index in end downTo start + 1) {
                    if (TextUnits.width(text, start, index) < half) break
                    if (TextUnits.kind(text[index - 1]) == TextUnits.SPACE) { cut = index; break }
                }
            }
            if (cut < 0) cut = end
            if (cut < text.length && text[cut] in NO_LINE_START) cut++          // 收尾的标点跟着这一行
            if (cut > start + 1 && text[cut - 1] in NO_LINE_END) cut--          // 开引号跟着下一行
            lines += text.substring(start, cut).trim()
            start = cut
            while (start < text.length && TextUnits.kind(text[start]) == TextUnits.SPACE) start++
        }
        return lines
    }
}

/** 读 SRT / VTT、写 SRT / VTT（纯文本，纯计算）。 */
internal object SrtParser {
    private val TIME = Regex("(\\d{1,3}):(\\d{1,2})(?::(\\d{1,2}))?[.,](\\d{1,3})")
    private val BLOCK_SPLIT = Regex("\\n[\\s\\u00A0]*\\n")
    private val ABBREVIATION = "&amp;|&lt;|&gt;|&quot;|&apos;|&nbsp;|&#(\\d+);"

    /** "00:01:02,345" 或者 VTT 的 "01:02.345" → 毫秒；认不出返回 null。 */
    fun parseTime(text: String): Long? {
        val match = TIME.find(text) ?: return null
        val (first, second, third, fraction) = match.destructured
        val millis = fraction.padEnd(3, '0').toLong()
        return if (third.isEmpty()) {
            first.toLong() * 60_000 + second.toLong() * 1000 + millis
        } else {
            first.toLong() * 3_600_000 + second.toLong() * 60_000 + third.toLong() * 1000 + millis
        }
    }

    fun formatTime(ms: Long, vtt: Boolean = false): String {
        val total = ms.coerceAtLeast(0)
        val hours = total / 3_600_000
        val minutes = total % 3_600_000 / 60_000
        val seconds = total % 60_000 / 1000
        val millis = total % 1000
        return String.format(Locale.ROOT, if (vtt) "%02d:%02d:%02d.%03d" else "%02d:%02d:%02d,%03d", hours, minutes, seconds, millis)
    }

    /** 去掉 <i> 这类标记、<br> 当换行、还原 &amp; 这类写法。烧进画面的是字，不是标签。 */
    fun clean(text: String): String {
        val withoutTags = text.replace(Regex("(?i)<br\\s*/?>"), "\n").replace(Regex("<[^>]*>"), "")
        return Regex(ABBREVIATION).replace(withoutTags) { match ->
            when (match.value) {
                "&amp;" -> "&"
                "&lt;" -> "<"
                "&gt;" -> ">"
                "&quot;" -> "\""
                "&apos;" -> "'"
                "&nbsp;" -> " "
                else -> match.groupValues[1].toIntOrNull()?.let { String(Character.toChars(it)) } ?: match.value
            }
        }
    }

    fun parse(text: String): List<Cue> {
        val normalized = text.removePrefix("\uFEFF").replace("\r\n", "\n").replace('\r', '\n')
        val cues = mutableListOf<Cue>()
        for (block in BLOCK_SPLIT.split(normalized)) {
            val lines = block.lines().map { it.trim() }.filter { it.isNotEmpty() }
            val timeIndex = lines.indexOfFirst { it.contains("-->") }
            if (timeIndex < 0) continue  // 序号那一行、VTT 的文件头和 NOTE 都没有时间轴
            val sides = lines[timeIndex].split("-->")
            if (sides.size < 2) continue
            val start = parseTime(sides[0]) ?: continue
            val end = parseTime(sides[1].trim().split(Regex("\\s")).first()) ?: continue
            if (end < start) continue
            val content = clean(lines.drop(timeIndex + 1).joinToString("\n")).trim()
            if (content.isNotEmpty()) cues += Cue(start, end, content)
        }
        return cues
    }

    fun format(cues: List<Cue>, vtt: Boolean = false): String {
        val builder = StringBuilder()
        if (vtt) builder.append("WEBVTT\n\n")
        cues.forEachIndexed { index, cue ->
            if (!vtt) builder.append(index + 1).append('\n')
            builder.append(formatTime(cue.startMs, vtt)).append(" --> ").append(formatTime(cue.endMs, vtt)).append('\n')
            builder.append(cue.text).append("\n\n")
        }
        return builder.toString()
    }
}

/**
 * 文字稿 → 字幕（纯计算）：断句、排时间、断行都算好，模型不用自己算。
 *
 * 断句：先按句末的标点（。！？；…，英文的句号后面要跟空格）和换行；一条超过 7 秒的在逗号处拆，还超才硬拆（每屏最多两行）。
 * 排时间：按读速算每条多长，最短 0.8 秒，相邻两条隔 0.2 秒；给了成片时长就按比例伸缩到这段时间里。
 */
internal object SubtitleBuilder {
    const val MIN_CUE_MS = 800L
    const val MAX_CUE_MS = 7_000L
    const val GAP_MS = 200L
    /** 读入的字幕伸缩之后一条至少这么长，免得缩成 0。 */
    const val MIN_IMPORTED_MS = 300L

    class Options(
        /** 横屏每行 16、竖屏每行 10。 */
        val landscape: Boolean = true,
        /** 成片总时长：配合文字稿是「排进这段时间」；配合已有的字幕是「伸缩到这么长」。不给就按读速自然排。 */
        val durationMs: Long = 0,
        /** 已有的字幕整体往后（正数）或往前（负数）挪这么多毫秒。 */
        val shiftMs: Long = 0,
    )

    class Output(val cues: List<Cue>, val note: String? = null, val rewrapped: Int = 0)

    /** 句号前面是这些词的不是句子的结尾（Mr. Smith 这种）。 */
    private val ABBREVIATIONS = setOf(
        "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "no", "inc", "ltd", "co", "fig",
        "approx", "min", "max", "dept", "univ", "mt", "ft", "eg", "ie",
    )
    private const val SENTENCE_ENDS = "。！？；…!?;"
    private const val COMMAS = "，,、"
    private const val CLOSERS = "”’」』）》】〕〉\"'"

    fun perLine(landscape: Boolean): Int = if (landscape) 16 else 10

    fun fromText(text: String, options: Options): Output {
        val limit = perLine(options.landscape).toDouble()
        val pieces = splitToCueTexts(text, limit)
        if (pieces.isEmpty()) throw IllegalArgumentException("文字稿是空的")
        val natural = pieces.map { maxOf(MIN_CUE_MS, ReadingSpeed.durationMs(it.replace("\n", ""))) }
        val durations = fitDurations(natural, options.durationMs)
        val cues = ArrayList<Cue>(pieces.size)
        var at = 0L
        for (index in pieces.indices) {
            cues += Cue(at, at + durations[index], pieces[index])
            at += durations[index] + GAP_MS
        }
        val total = at - GAP_MS
        val note = if (options.durationMs > 0 && total > options.durationMs) {
            "文字有点多：按读速排下来是 ${total / 1000.0} 秒，放不进成片的 ${options.durationMs / 1000.0} 秒（每条最短 0.8 秒，没有再压）。" +
                "可以删掉一些字，或者把成片加长。"
        } else {
            null
        }
        return Output(cues, note)
    }

    /** 给了成片时长：按比例伸缩。时间富余就放慢、每条最多撑到原来的 3 倍；时间紧就加快，但每条不低于 0.8 秒。 */
    private fun fitDurations(natural: List<Long>, durationMs: Long): List<Long> {
        if (durationMs <= 0 || natural.isEmpty()) return natural
        val factor = (durationMs - GAP_MS * (natural.size - 1)).toDouble() / natural.sum()
        if (factor >= 1.0) return natural.map { (it * minOf(factor, 3.0)).toLong() }
        return natural.map { maxOf(MIN_CUE_MS, (it * factor).toLong()) }
    }

    /** 文字稿 → 每一条字幕的文字（已经断好行）。 */
    fun splitToCueTexts(text: String, maxUnits: Double): List<String> {
        val result = mutableListOf<String>()
        for (sentence in splitSentences(text)) {
            if (fits(sentence, maxUnits)) {
                result += LineBreaker.wrap(sentence, maxUnits).joinToString("\n")
            } else {
                for (group in groupClauses(sentence, maxUnits)) {
                    if (fits(group, maxUnits)) result += LineBreaker.wrap(group, maxUnits).joinToString("\n") else result += hardSplit(group, maxUnits)
                }
            }
        }
        return result.filter { it.isNotBlank() }
    }

    private fun fits(text: String, maxUnits: Double): Boolean =
        ReadingSpeed.durationMs(text) <= MAX_CUE_MS && LineBreaker.wrap(text, maxUnits).size <= 2

    /** 按句末标点和换行断句。 */
    fun splitSentences(text: String): List<String> {
        val normalized = text.removePrefix("\uFEFF").replace("\r\n", "\n").replace('\r', '\n')
        val sentences = mutableListOf<String>()
        val current = StringBuilder()
        var index = 0
        fun cut() {
            val piece = current.toString().trim()
            if (piece.isNotEmpty()) sentences += piece
            current.clear()
        }
        while (index < normalized.length) {
            val character = normalized[index]
            if (character == '\n') { cut(); index++; continue }
            current.append(character)
            val sentenceEnds = when (character) {
                '.' -> {
                    // 英文的句号：后面要跟着空白或者结尾才算句子的结尾；一串点（省略号）算一处；Mr. 这种缩写不算。
                    var dots = 0
                    while (index + 1 < normalized.length && normalized[index + 1] == '.') { current.append('.'); index++; dots++ }
                    val after = normalized.getOrNull(index + 1)
                    (after == null || TextUnits.kind(after) == TextUnits.SPACE) && (dots > 0 || !isAbbreviation(current))
                }
                // 半角的 ! ? ;：后面是空白或者汉字才算句子的结尾（代码、网址里的不算）
                '!', '?', ';' -> when (val after = normalized.getOrNull(index + 1)) {
                    null -> true
                    else -> {
                        val kind = TextUnits.kind(after)
                        kind == TextUnits.SPACE || kind == TextUnits.WIDE || kind == TextUnits.WIDE_PUNCT
                    }
                }
                else -> character in "。！？；…"
            }
            if (sentenceEnds) {
                // 收尾的引号、括号跟着这一句
                while (index + 1 < normalized.length && normalized[index + 1] in CLOSERS) { current.append(normalized[index + 1]); index++ }
                cut()
            }
            index++
        }
        cut()
        return sentences
    }

    private fun isAbbreviation(current: StringBuilder): Boolean {
        val word = current.toString().takeLastWhile { it.isLetterOrDigit() || it == '.' }.removeSuffix(".").lowercase()
        return word in ABBREVIATIONS
    }

    /** 超长的句子在逗号处拆开，再把挨着的短句合到一条里（免得一条只有一个字）。 */
    private fun groupClauses(sentence: String, maxUnits: Double): List<String> {
        val clauses = mutableListOf<String>()
        var start = 0
        for (index in sentence.indices) {
            if (sentence[index] in COMMAS) {
                var end = index + 1
                while (end < sentence.length && sentence[end] in CLOSERS) end++
                clauses += sentence.substring(start, end).trim()
                start = end
            }
        }
        val rest = sentence.substring(start).trim()
        if (rest.isNotEmpty()) clauses += rest
        val groups = mutableListOf<String>()
        var held = ""
        for (clause in clauses) {
            val merged = if (held.isEmpty()) clause else "$held$clause"
            if (held.isNotEmpty() && !fits(merged, maxUnits)) { groups += held; held = clause } else held = merged
        }
        if (held.isNotEmpty()) groups += held
        return groups
    }

    /**
     * 还超就只能硬拆：从显示宽度的一半附近切成两半（优先切在标点或空格之后），切到每一块既不超过两行、读起来又不超过 7 秒为止。
     * 不能按「两行一组」直接切：一行 16 个汉字，两行就是 7.1 秒。
     */
    private fun hardSplit(text: String, maxUnits: Double): List<String> {
        val groups = mutableListOf<String>()
        val queue = ArrayDeque<String>()
        queue.add(text)
        var guard = 0
        while (queue.isNotEmpty() && guard++ < 10_000) {
            val piece = queue.removeFirst()
            val lines = LineBreaker.wrap(piece, maxUnits)
            if (lines.size <= 2) {
                groups += lines.joinToString("\n")
                continue
            }
            val cut = halve(piece)
            if (cut <= 0 || cut >= piece.length) {
                // 切不开了（一个拆不开的超长串）：只能两行一组
                lines.chunked(2).forEach { groups += it.joinToString("\n") }
                continue
            }
            queue.addFirst(piece.substring(cut).trim())
            queue.addFirst(piece.substring(0, cut).trim())
        }
        return groups.filter { it.isNotBlank() }
    }

    /** 从显示宽度的一半附近切开，优先切在标点或空格之后。返回切点（前一半是 [0, 切点)）；没有可断的地方就从一半处硬切。 */
    private fun halve(text: String): Int {
        val total = TextUnits.width(text)
        var seen = 0.0
        var best = -1
        var bestDistance = Double.MAX_VALUE
        for (index in text.indices) {
            val here = seen + TextUnits.width(text[index])
            val breakable = text[index] in LineBreaker.BREAK_AFTER || TextUnits.kind(text[index]) == TextUnits.SPACE
            if (breakable) {
                val distance = abs(here - total / 2)
                if (distance < bestDistance) { bestDistance = distance; best = index + 1 }
            }
            seen = here
        }
        if (best > 0 && best < text.length) return best
        var index = 0
        var half = 0.0
        while (index < text.length - 1 && half < total / 2) {
            half += TextUnits.width(text[index])
            index++
        }
        if (index > 0 && Character.isHighSurrogate(text[index - 1])) index++  // 别把一个表情切成两半
        return index.coerceAtMost(text.length)
    }

    /** 已有的字幕：按成片时长伸缩、整体平移、太长的行重新断。 */
    fun fromCues(cues: List<Cue>, options: Options): Output {
        if (cues.isEmpty()) throw IllegalArgumentException("字幕文件里没有内容")
        var adjusted = cues
        if (options.durationMs > 0) {
            val lastEnd = adjusted.maxOfOrNull { it.endMs } ?: 0
            if (lastEnd > 0) {
                val factor = options.durationMs.toDouble() / lastEnd
                adjusted = adjusted.map { cue ->
                    val start = (cue.startMs * factor).roundToLong()
                    val end = (cue.endMs * factor).roundToLong()
                    cue.copy(startMs = start, endMs = maxOf(end, start + MIN_IMPORTED_MS))
                }
            }
        }
        if (options.shiftMs != 0L) {
            adjusted = adjusted.map { it.copy(startMs = it.startMs + options.shiftMs, endMs = it.endMs + options.shiftMs) }
                .filter { it.endMs > 0L }
                .map { if (it.startMs < 0L) it.copy(startMs = 0L) else it }
            if (adjusted.isEmpty()) throw IllegalArgumentException("往前挪了 ${-options.shiftMs} 毫秒之后，字幕全在 0 之前，一条也不剩了")
        }
        val limit = perLine(options.landscape).toDouble()
        var rewrapped = 0
        adjusted = adjusted.map { cue ->
            if (cue.text.lines().any { TextUnits.width(it) > limit }) {
                rewrapped++
                cue.copy(text = LineBreaker.wrap(cue.text, limit).joinToString("\n"))
            } else {
                cue
            }
        }
        val notes = mutableListOf<String>()
        if (options.durationMs > 0L) notes += "已按比例伸缩到 ${options.durationMs / 1000.0} 秒"
        if (options.shiftMs != 0L) notes += "整体${if (options.shiftMs > 0L) "往后" else "往前"}挪了 ${kotlin.math.abs(options.shiftMs)} 毫秒"
        if (rewrapped > 0) notes += "$rewrapped 条太长的行重新断了"
        return Output(adjusted, if (notes.isEmpty()) null else notes.joinToString("；") + "。", rewrapped)
    }
}

/**
 * 烧进画面前的排版（纯计算）：每条字幕最多两行。
 *
 * 一条超过两行时以前是 take(2)，后面的字直接没了。现在：先把字号缩小（一步 10%，最多缩到 60%；字小了，一行装得下更多），
 * 还放不下就按两行一组拆成几条、把这条的时间均分——一个字都不丢。返回里记着缩了几条、拆了几条，如实告诉模型。
 */
internal object SubtitleLayout {
    class Fitted(val startMs: Long, val endMs: Long, val text: String, val scale: Float)

    class Result(val cues: List<Fitted>, val shrunk: Int, val split: Int, val pieces: Int)

    /** 一步步缩到的字号（十分之几）：90%、80%、70%，最小 60%。 */
    private val SHRINK_TENTHS = intArrayOf(9, 8, 7, 6)

    fun fit(cues: List<Cue>, landscape: Boolean): Result {
        val base = SubtitleBuilder.perLine(landscape)
        val output = mutableListOf<Fitted>()
        var shrunk = 0
        var split = 0
        var pieces = 0
        for (cue in cues) {
            if (LineBreaker.wrap(cue.text, base.toDouble()).size <= 2) {
                output += Fitted(cue.startMs, cue.endMs, cue.text, 1f)
                continue
            }
            var scale = 0f
            var lines: List<String> = emptyList()
            for (tenths in SHRINK_TENTHS) {
                // 字缩到十分之几，同样宽的一行能装的字就是原来的 10 ÷ 那个数。用整数算：16 ÷ 0.8f 在浮点里是 19.99，取整就成了 19。
                val candidate = LineBreaker.wrap(cue.text, (base * 10 / tenths).toDouble())
                if (candidate.size <= 2) { scale = tenths / 10f; lines = candidate; break }
            }
            if (scale > 0f) {
                shrunk++
                output += Fitted(cue.startMs, cue.endMs, lines.joinToString("\n"), scale)
                continue
            }
            split++
            val groups = LineBreaker.wrap(cue.text, base.toDouble()).chunked(2)
            pieces += groups.size
            val span = cue.endMs - cue.startMs
            groups.forEachIndexed { index, group ->
                val from = cue.startMs + span * index / groups.size
                val to = if (index == groups.lastIndex) cue.endMs else cue.startMs + span * (index + 1) / groups.size
                output += Fitted(from, to, group.joinToString("\n"), 1f)
            }
        }
        return Result(output, shrunk, split, pieces)
    }
}
