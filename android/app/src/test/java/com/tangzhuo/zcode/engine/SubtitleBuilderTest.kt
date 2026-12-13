package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * 字幕的纯计算（SubtitleBuilder.kt）：占位和读速、断行、断句、排时间、读 SRT、烧进画面前的排版。
 * 中文、英文、中英混排都过一遍；以前一句英文的分量是 0、时间轴全错，长于两行的字幕直接丢掉后面的字。
 */
class SubtitleBuilderTest {
    private fun hanzi(count: Int, character: Char = '汉') = character.toString().repeat(count)

    // ── 占位和读速 ─────────────────────────────────────────────────────────────

    @Test
    fun `a hanzi is one a latin letter is about half a space is a third`() {
        assertEquals(1.0, TextUnits.width('中'), 0.0)
        assertEquals(0.55, TextUnits.width('a'), 0.0)
        assertEquals(0.55, TextUnits.width('7'), 0.0)
        assertEquals(0.3, TextUnits.width(' '), 0.0)
        assertEquals(1.0, TextUnits.width('，'), 0.0)   // 全角标点
        assertEquals(1.0, TextUnits.width('。'), 0.0)
        assertEquals(1.0, TextUnits.width('ア'), 0.0)   // 假名、韩文、全角字母都按一个汉字算
        assertEquals(1.0, TextUnits.width('한'), 0.0)
        assertEquals(1.0, TextUnits.width('Ａ'), 0.0)
        assertEquals(1.0, TextUnits.width("😀"), 0.0)   // 表情：两个代理各算一半
        assertEquals(16.0, TextUnits.width("中文测试中文测试中文测试中文测试"), 0.0)
        assertEquals(16 * 0.55, TextUnits.width("abcdefghijklmnop"), 1e-9)
        // 中英混排用同一把尺子：5 个字母 + 8 个汉字 + 2 个空格
        assertEquals(5 * 0.55 + 8 * 1.0 + 2 * 0.3, TextUnits.width("hello 你好世界你好 再见"), 1e-9)
    }

    @Test
    fun `chinese reads at four and a half per second and latin at twelve`() {
        assertEquals(2000L, ReadingSpeed.durationMs("一二三四五六七八九"))     // 9 ÷ 4.5
        assertEquals(1000L, ReadingSpeed.durationMs("abcdefghijkl"))         // 12 ÷ 12
        assertEquals(833L, ReadingSpeed.durationMs("Hello world"))           // 10 个字母，空格不算
        assertEquals(694L, ReadingSpeed.durationMs("你好abc"))               // 2 ÷ 4.5 + 3 ÷ 12
        assertEquals(0L, ReadingSpeed.durationMs("，。！ ？"))
        // 以前只数汉字：一句英文的分量是 0
        assertTrue(ReadingSpeed.durationMs("This is a fairly long English sentence.") > 0)
    }

    // ── 断行 ───────────────────────────────────────────────────────────────────

    @Test
    fun `lines break after punctuation before hitting the limit`() {
        val lines = LineBreaker.wrap("你好，世界，今天天气真不错，我们出去玩吧", 10.0)
        assertEquals(listOf("你好，世界，", "今天天气真不错，", "我们出去玩吧"), lines)
        for (line in lines) assertTrue(TextUnits.width(line) <= 10.0)
    }

    @Test
    fun `english breaks at spaces and keeps words whole`() {
        assertEquals(listOf("aaaa bbbb", "cccc dddd"), LineBreaker.wrap("aaaa bbbb cccc dddd", 5.5))
        assertEquals(listOf("The quick brown fox jumps over", "the lazy dog"), LineBreaker.wrap("The quick brown fox jumps over the lazy dog", 16.0))
        // 一个空格都没有的长串才硬断
        assertEquals(listOf("abcdefghij", "klmno"), LineBreaker.wrap("abcdefghijklmno", 5.5))
    }

    @Test
    fun `punctuation never starts a line`() {
        // 正好在第 10 个字后面装不下、下一个是逗号：逗号挤到上一行行尾（宽出一个字），不能落在行首
        assertEquals(listOf("一二三四五六七八九十，"), LineBreaker.wrap("一二三四五六七八九十，", 10.0))
        // 开引号不留在行尾
        val lines = LineBreaker.wrap("一二三四五六七八九十「你好世界」", 10.0)
        assertEquals("一二三四五六七八九十", lines[0])
        assertEquals("「你好世界」", lines[1])
        // 正好装到开引号：引号挪到下一行去
        val opening = LineBreaker.wrap("一二三四五六七八九「你好", 10.0)
        assertEquals(listOf("一二三四五六七八九", "「你好"), opening)
    }

    @Test
    fun `line breaks already in the text are kept and blank lines dropped`() {
        assertEquals(listOf("ab", "cd", "ef"), LineBreaker.wrap("ab\ncd\n\nef", 10.0))
        assertEquals(emptyList<String>(), LineBreaker.wrap("", 10.0))
        assertEquals(emptyList<String>(), LineBreaker.wrap("  \n  ", 10.0))
    }

    @Test
    fun `no line goes over the limit`() {
        val samples = listOf(
            hanzi(80),
            "The quick brown fox jumps over the lazy dog and keeps running far away.",
            "你好 world 这是一个 mixed 中英文的句子",
            "数字123和abc混在一起加上English words的情况",
        )
        for (text in samples) for (limit in listOf(10.0, 16.0)) {
            val lines = LineBreaker.wrap(text, limit)
            for (line in lines) assertTrue("「$line」超过 $limit", TextUnits.width(line) <= limit + 1.0)
            assertEquals(text.replace("\n", "").replace(" ", ""), lines.joinToString("").replace(" ", ""))
        }
    }

    // ── 断句 ───────────────────────────────────────────────────────────────────

    @Test
    fun `sentences end at full stops question marks and line breaks`() {
        assertEquals(
            listOf("今天天气很好。", "我们去公园吧！", "好吗？", "好；", "行等等…", "然后呢"),
            SubtitleBuilder.splitSentences("今天天气很好。我们去公园吧！好吗？好；行等等…然后呢"),
        )
        assertEquals(listOf("第一行", "第二行", "第三行"), SubtitleBuilder.splitSentences("第一行\n第二行\n\n第三行\r\n"))
        // 收尾的引号、括号跟着前一句
        assertEquals(listOf("他说：「走。」", "然后走了"), SubtitleBuilder.splitSentences("他说：「走。」然后走了"))
    }

    @Test
    fun `english sentences split on real stops not on abbreviations or decimals`() {
        assertEquals(listOf("Hello there.", "How are you?"), SubtitleBuilder.splitSentences("Hello there. How are you?"))
        assertEquals(listOf("Mr. Smith is here."), SubtitleBuilder.splitSentences("Mr. Smith is here."))
        assertEquals(listOf("It costs 3.5 yuan."), SubtitleBuilder.splitSentences("It costs 3.5 yuan."))
        assertEquals(listOf("Wait...", "OK"), SubtitleBuilder.splitSentences("Wait... OK"))
        assertEquals(listOf("Nice!"), SubtitleBuilder.splitSentences("Nice!"))
    }

    @Test
    fun `splitting drops nothing`() {
        val text = "今天天气很好。我们去公园吧！Hello there. How are you?\n最后一句没有标点"
        val pieces = SubtitleBuilder.splitSentences(text)
        // 每一条前后的空白（句子之间那个空格、换行）不算字
        assertEquals(text.replace("\n", "").replace(" ", ""), pieces.joinToString("").replace(" ", ""))
        assertEquals(5, pieces.size)
    }

    // ── 排时间 ─────────────────────────────────────────────────────────────────

    @Test
    fun `cues follow the reading speed with a minimum duration and a gap`() {
        val output = SubtitleBuilder.fromText("你好。今天天气非常好，我们出去走走吧，顺便买点东西再回家。", SubtitleBuilder.Options())
        val cues = output.cues
        // 第一句 2 个汉字：读起来不到 0.8 秒，按最短的 0.8 秒算
        assertEquals(0L, cues[0].startMs)
        assertEquals(800L, cues[0].endMs)
        // 第二句 23 个汉字：23 ÷ 4.5 ≈ 5.1 秒
        assertEquals(1000L, cues[1].startMs)
        assertEquals(5111L, cues[1].endMs - cues[1].startMs)
        assertEquals("今天天气非常好，我们出去走走吧，\n顺便买点东西再回家。", cues[1].text)
        assertNull(output.note)
    }

    @Test
    fun `adjacent cues are at least two tenths of a second apart and no cue is under point eight seconds`() {
        val output = SubtitleBuilder.fromText("好。行。是的。没问题。一二三四五六七八。这是第七句字幕内容。", SubtitleBuilder.Options())
        val cues = output.cues
        for (index in 1 until cues.size) assertEquals(cues[index - 1].endMs + 200, cues[index].startMs)
        for (cue in cues) assertTrue(cue.endMs - cue.startMs >= 800)
    }

    @Test
    fun `no cue lasts more than seven seconds`() {
        // 40 个汉字、一个标点都没有：9 秒读不完，从中间切成两条
        val sentence = hanzi(40) + "。"
        val output = SubtitleBuilder.fromText(sentence, SubtitleBuilder.Options())
        val cues = output.cues
        assertEquals(2, cues.size)
        assertEquals(sentence, cues.joinToString("") { it.text.replace("\n", "") })
        assertEquals(4666L, cues[0].endMs - cues[0].startMs)
        assertEquals(4222L, cues[1].endMs - cues[1].startMs)
        for (cue in cues) {
            assertTrue(cue.endMs - cue.startMs <= 7000)
            assertTrue(cue.text.lines().size <= 2)
        }
    }

    @Test
    fun `a long sentence is cut at commas first`() {
        // 以前逗号根本不断句：22 + 23 个汉字的一句读 10 秒
        val output = SubtitleBuilder.fromText(hanzi(22, '甲') + "，" + hanzi(23, '乙') + "。", SubtitleBuilder.Options())
        val cues = output.cues
        assertEquals(2, cues.size)
        // 逗号跟着前半句走，不落到下一条的开头
        assertEquals(hanzi(22, '甲') + "，", cues[0].text.replace("\n", ""))
        assertEquals(hanzi(23, '乙') + "。", cues[1].text.replace("\n", ""))
        assertEquals(4888L, cues[0].endMs - cues[0].startMs)
        assertEquals(5111L, cues[1].endMs - cues[1].startMs)
    }

    @Test
    fun `short clauses next to each other are merged until they no longer fit`() {
        // 逗号拆开之后挨着的短句先合到一条里（免得一条只有三个字），合到放不下为止
        val output = SubtitleBuilder.fromText(hanzi(16) + "，" + hanzi(14) + "，" + hanzi(3) + "。", SubtitleBuilder.Options())
        val cues = output.cues
        assertEquals(2, cues.size)
        assertEquals(hanzi(16) + "，" + hanzi(14) + "，", cues[0].text.replace("\n", ""))   // 正好两行（32）
        assertEquals(hanzi(3) + "。", cues[1].text)
        assertEquals(6666L, cues[0].endMs - cues[0].startMs)   // 30 个汉字 ÷ 4.5
    }

    @Test
    fun `an english transcript gets real durations`() {
        val first = "The quick brown fox jumps over the lazy dog."
        val second = "Pack my box with five dozen liquor jugs."
        val output = SubtitleBuilder.fromText("$first $second", SubtitleBuilder.Options())
        assertEquals(2, output.cues.size)
        assertEquals(2916L, ReadingSpeed.durationMs(first))
        assertEquals(ReadingSpeed.durationMs(first), output.cues[0].endMs - output.cues[0].startMs)
        assertEquals(ReadingSpeed.durationMs(second), output.cues[1].endMs - output.cues[1].startMs)
        // 英文在空格处断行，单词不切成两半
        assertEquals("The quick brown fox jumps over\nthe lazy dog.", output.cues[0].text)
        assertEquals("Pack my box with five dozen\nliquor jugs.", output.cues[1].text)
    }

    @Test
    fun `a total duration stretches or squeezes the cues`() {
        // 成片 10 秒、字幕只有 1.6 秒：放宽到 3 倍（最多 3 倍）
        val relaxed = SubtitleBuilder.fromText("一二三。四五六。", SubtitleBuilder.Options(durationMs = 10_000))
        assertEquals(listOf(Cue(0, 2400, "一二三。"), Cue(2600, 5000, "四五六。")), relaxed.cues)
        assertNull(relaxed.note)
        // 成片只有 1 秒：加快，但每条不低于 0.8 秒——放不下就如实说
        val tight = SubtitleBuilder.fromText("一二三。四五六。", SubtitleBuilder.Options(durationMs = 1000))
        assertEquals(800L, tight.cues[0].endMs - tight.cues[0].startMs)
        assertNotNull(tight.note)
        assertTrue(tight.note!!, tight.note.contains("1.0"))
    }

    @Test
    fun `an empty transcript is an error not an empty file`() {
        for (empty in listOf("", "   ", "\n\n", "  \n ")) {
            try {
                SubtitleBuilder.fromText(empty, SubtitleBuilder.Options())
                fail("空的文字稿应该报错")
            } catch (error: IllegalArgumentException) {
                assertTrue(error.message!!.contains("空"))
            }
        }
    }

    @Test
    fun `portrait allows ten per line and landscape sixteen`() {
        val text = "今天天气非常好我们出去走走吧"  // 15 个汉字
        val landscape = SubtitleBuilder.fromText(text + "。", SubtitleBuilder.Options(landscape = true))
        val portrait = SubtitleBuilder.fromText(text + "。", SubtitleBuilder.Options(landscape = false))
        assertEquals(1, landscape.cues[0].text.lines().size)
        assertEquals(2, portrait.cues[0].text.lines().size)
        assertEquals("今天天气非常好我们出", portrait.cues[0].text.lines()[0])   // 10 个字
        assertEquals("去走走吧。", portrait.cues[0].text.lines()[1])
    }

    // ── SRT / VTT ──────────────────────────────────────────────────────────────

    @Test
    fun `srt is read with any line ending optional numbers and messy text`() {
        val text = "1\r\n00:00:01,000 --> 00:00:03,500\r\n你好\r\n世界\r\n\r\n00:00:04.250 --> 00:00:06,000\r\n<v Bob>Hi &amp; bye</v>\r\n"
        val cues = SrtParser.parse(text)
        assertEquals(listOf(Cue(1000, 3500, "你好\n世界"), Cue(4250, 6000, "Hi & bye")), cues)
    }

    @Test
    fun `a vtt file is read too`() {
        val cues = SrtParser.parse("WEBVTT\n\n00:01.000 --> 00:02.000 line:0 position:50%\n你好\n\nNOTE 这不是字幕\n")
        assertEquals(listOf(Cue(1000, 2000, "你好")), cues)
    }

    @Test
    fun `timestamps in their various spellings`() {
        assertEquals(1000L, SrtParser.parseTime("00:00:01,000"))
        assertEquals(3723450L, SrtParser.parseTime("01:02:03.450"))
        assertEquals(500L, SrtParser.parseTime("00:00:00,5"))
        assertEquals(61000L, SrtParser.parseTime("01:01.000"))   // 分:秒.毫秒
        assertNull(SrtParser.parseTime("later"))
        assertEquals("01:02:05,999", SrtParser.formatTime(3_725_999))
        assertEquals("01:02:05.999", SrtParser.formatTime(3_725_999, vtt = true))
        // 坏掉的条目跳过，不带着往下走
        assertEquals(emptyList<Cue>(), SrtParser.parse("00:00:05,000 --> 00:00:01,000\n反了\n\n没有时间轴\n\n00:00:01,000 --> 00:00:02,000\n   \n"))
    }

    @Test
    fun `srt and vtt are written in the standard shape and round trip`() {
        val cues = listOf(Cue(1000, 2500, "你好\n世界"), Cue(3000, 4000, "Hello"))
        val srt = "1\n00:00:01,000 --> 00:00:02,500\n你好\n世界\n\n2\n00:00:03,000 --> 00:00:04,000\nHello\n\n"
        assertEquals(srt, SrtParser.format(cues))
        assertEquals(cues, SrtParser.parse(srt))
        assertEquals("WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n你好\n世界\n\n00:00:03.000 --> 00:00:04.000\nHello\n\n", SrtParser.format(cues, vtt = true))
    }

    // ── 已有的字幕：平移、伸缩 ─────────────────────────────────────────────────

    @Test
    fun `an existing subtitle can be shifted`() {
        val cues = listOf(Cue(1000, 2000, "一"), Cue(3000, 4000, "二"), Cue(5000, 6000, "三"))
        val later = SubtitleBuilder.fromCues(cues, SubtitleBuilder.Options(shiftMs = 500))
        assertEquals(listOf(1500L, 3500L, 5500L), later.cues.map { it.startMs })
        assertEquals(listOf(2500L, 4500L, 6500L), later.cues.map { it.endMs })
        assertTrue(later.note!!, later.note.contains("往后") && later.note.contains("500"))
        // 往前挪 3.5 秒：第一条整个到了 0 之前就丢了，第二条的头贴到 0
        val earlier = SubtitleBuilder.fromCues(cues, SubtitleBuilder.Options(shiftMs = -3500))
        assertEquals(listOf(Cue(0, 500, "二"), Cue(1500, 2500, "三")), earlier.cues)
        assertTrue(earlier.note!!, earlier.note.contains("往前"))
        // 全挪到 0 之前：一条不剩，报错
        try {
            SubtitleBuilder.fromCues(cues, SubtitleBuilder.Options(shiftMs = -9000))
            fail("一条不剩应该报错")
        } catch (error: IllegalArgumentException) {
            assertTrue(error.message!!.contains("9000"))
        }
    }

    @Test
    fun `an existing subtitle is stretched to the video length`() {
        val cues = listOf(Cue(0, 2000, "一"), Cue(2000, 6000, "二"))
        val stretched = SubtitleBuilder.fromCues(cues, SubtitleBuilder.Options(durationMs = 9000))
        // 最后一条在 6 秒结束，成片 9 秒：全部 × 1.5
        assertEquals(listOf(Cue(0, 3000, "一"), Cue(3000, 9000, "二")), stretched.cues)
        assertTrue(stretched.note!!, stretched.note.contains("9.0"))
        // 压短：每条至少留 0.3 秒，不缩成 0（最后一条因此会比成片稍微长出去一点）
        val squeezed = SubtitleBuilder.fromCues(listOf(Cue(0, 10000, "一"), Cue(10000, 10050, "二")), SubtitleBuilder.Options(durationMs = 1000))
        assertEquals(995L, squeezed.cues[0].endMs)                          // 10000 × 1000 ÷ 10050
        assertEquals(995L, squeezed.cues[1].startMs)
        assertTrue(squeezed.cues[1].endMs - squeezed.cues[1].startMs >= 300)
    }

    @Test
    fun `too long lines in an existing subtitle are broken again`() {
        val built = SubtitleBuilder.fromCues(listOf(Cue(0, 3000, hanzi(40))), SubtitleBuilder.Options())
        assertEquals(1, built.rewrapped)
        assertEquals(3, built.cues[0].text.lines().size)
        assertTrue(built.note!!, built.note.contains("重新断"))
        // 本来就合规矩的不动
        val kept = SubtitleBuilder.fromCues(listOf(Cue(0, 3000, "你好\n世界")), SubtitleBuilder.Options())
        assertEquals(0, kept.rewrapped)
        assertEquals("你好\n世界", kept.cues[0].text)
        assertNull(kept.note)
    }

    @Test
    fun `an empty subtitle file is an error`() {
        try {
            SubtitleBuilder.fromCues(emptyList(), SubtitleBuilder.Options())
            fail("空字幕应该报错")
        } catch (error: IllegalArgumentException) {
            // 预期
        }
    }

    // ── 烧进画面前：每条最多两行 ───────────────────────────────────────────────

    @Test
    fun `a cue that fits two lines is left alone`() {
        val result = SubtitleLayout.fit(listOf(Cue(0, 2000, "你好世界"), Cue(2000, 4000, hanzi(32))), landscape = true)
        assertEquals(0, result.shrunk)
        assertEquals(0, result.split)
        assertEquals(listOf("你好世界", hanzi(32)), result.cues.map { it.text })
        assertTrue(result.cues.all { it.scale == 1f })
    }

    @Test
    fun `a longer cue is shrunk first`() {
        // 34 个汉字要三行：字缩到 90%，一行能装 17 个，两行够了
        val shrunk = SubtitleLayout.fit(listOf(Cue(1000, 5000, hanzi(34))), landscape = true)
        assertEquals(1, shrunk.shrunk)
        assertEquals(0, shrunk.split)
        assertEquals(1, shrunk.cues.size)
        assertEquals(0.9f, shrunk.cues[0].scale)
        assertEquals(2, shrunk.cues[0].text.lines().size)
        assertEquals(1000L, shrunk.cues[0].startMs)
        assertEquals(5000L, shrunk.cues[0].endMs)
        // 越长缩得越狠：40 个字缩到 80%，44 个缩到 70%，52 个缩到 60%
        assertEquals(0.8f, SubtitleLayout.fit(listOf(Cue(0, 1, hanzi(40))), landscape = true).cues[0].scale)
        assertEquals(0.7f, SubtitleLayout.fit(listOf(Cue(0, 1, hanzi(44))), landscape = true).cues[0].scale)
        assertEquals(0.6f, SubtitleLayout.fit(listOf(Cue(0, 1, hanzi(52))), landscape = true).cues[0].scale)
    }

    @Test
    fun `a cue that does not fit even at sixty percent is split in time and keeps every word`() {
        // 以前是 take(2)：60 个字只留前两行（32 个），后面 28 个字直接没了
        val result = SubtitleLayout.fit(listOf(Cue(1000, 5000, hanzi(60))), landscape = true)
        assertEquals(1, result.split)
        assertEquals(0, result.shrunk)
        assertEquals(2, result.pieces)
        assertEquals(listOf(1000L to 3000L, 3000L to 5000L), result.cues.map { it.startMs to it.endMs })
        assertEquals(hanzi(60), result.cues.joinToString("") { it.text.replace("\n", "") })
        assertTrue(result.cues.all { it.text.lines().size <= 2 })
        // 再长的拆成更多条，时间均分
        val longer = SubtitleLayout.fit(listOf(Cue(0, 9000, hanzi(130))), landscape = true)
        assertTrue(longer.cues.size >= 3)
        assertEquals(hanzi(130), longer.cues.joinToString("") { it.text.replace("\n", "") })
        assertEquals(0L, longer.cues.first().startMs)
        assertEquals(9000L, longer.cues.last().endMs)
        for (index in 1 until longer.cues.size) assertEquals(longer.cues[index - 1].endMs, longer.cues[index].startMs)
    }

    @Test
    fun `portrait counts ten per line and a mixed list is tallied`() {
        // 22 个汉字：竖屏一行 10 个，要三行 → 缩到 90%（一行 11 个）刚好两行
        val portrait = SubtitleLayout.fit(listOf(Cue(0, 1000, hanzi(22))), landscape = false)
        assertEquals(1, portrait.shrunk)
        assertEquals(0.9f, portrait.cues[0].scale)
        val mixed = SubtitleLayout.fit(listOf(Cue(0, 1000, "短句"), Cue(1000, 3000, hanzi(34)), Cue(3000, 8000, hanzi(60))), landscape = true)
        assertEquals(1, mixed.shrunk)
        assertEquals(1, mixed.split)
        assertEquals(4, mixed.cues.size)
        assertEquals("短句", mixed.cues[0].text)
        assertEquals(1f, mixed.cues[0].scale)
        assertEquals(0.9f, mixed.cues[1].scale)          // 34 个字：缩到 90% 就放得下两行
        assertEquals(1f, mixed.cues[2].scale)            // 60 个字：不缩，拆成两条
        assertEquals(3000L to 5500L, mixed.cues[2].startMs to mixed.cues[2].endMs)
        assertEquals(5500L to 8000L, mixed.cues[3].startMs to mixed.cues[3].endMs)
        // 一条字幕的先后顺序不乱
        assertEquals(listOf(0L, 1000L, 3000L, 5500L), mixed.cues.map { it.startMs })
    }
}
