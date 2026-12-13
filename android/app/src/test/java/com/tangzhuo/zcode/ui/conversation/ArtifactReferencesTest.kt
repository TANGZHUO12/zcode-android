package com.tangzhuo.zcode.ui.conversation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 从助手正文里找产物文件（`ArtifactReferences`）：几种写法都认，不像文件的不认。 */
class ArtifactReferencesTest {
    private val workspace = "/home/.zcode/workspace/ws-1"

    private fun paths(text: String, root: String? = workspace) = ArtifactReferences.extract(text, root).map { it.path }

    @Test
    fun `the upstream citation directive is the explicit form`() {
        assertEquals(
            listOf("/tmp/报告.docx", "$workspace/表.xlsx"),
            paths("""做完了。::zcode-file-citation{path="/tmp/报告.docx" purpose="output"} 和 ::zcode-file-citation{path=表.xlsx purpose="output"}"""),
        )
    }

    @Test
    fun `markdown links, file urls and backticked names all count`() {
        val text = """
            见 [报告](报告.docx)、[网页版](./out/index.html)、[另一份](file:///sdcard/Download/说明.pdf) 和 `数据.csv`。
        """.trimIndent()
        assertEquals(
            listOf("$workspace/报告.docx", "$workspace/out/index.html", "/sdcard/Download/说明.pdf", "$workspace/数据.csv"),
            paths(text),
        )
    }

    @Test
    fun `links that are not files are ignored`() {
        val text = "见 [官网](https://example.com/a.docx)、[锚点](#第三节)、[邮箱](mailto:a@b.c)、[图](data:image/png;base64,AAAA) 和 `笔记.txt`。"
        assertEquals(listOf("$workspace/笔记.txt"), paths(text))
    }

    @Test
    fun `only common output formats count`() {
        val text = "改了 `Main.kt`、`notes.xyz` 和 `结果.pptx`。"
        assertEquals(listOf("$workspace/结果.pptx"), paths(text))
    }

    @Test
    fun `media outputs count as artifacts, half-written files do not`() {
        // 媒体工具（1.6.6）做出来的视频、音频、字幕要能出卡片。视频、音频原来只在挑图标时认得，这里没放行，
        // mp4 / m4a 出不了卡片（2026-12-13 复核时发现）。还在写的 `.part` 不算产物。
        val text = "成片在 [video](out.mp4)，配音 `配音.m4a`，字幕 `字幕.srt`；还在写的 `out.mp4.part` 不算。"
        assertEquals(listOf("$workspace/out.mp4", "$workspace/配音.m4a", "$workspace/字幕.srt"), paths(text))
    }

    @Test
    fun `a relative path needs a workspace`() {
        // 相对路径要按工作区补全；没有工作区就不列。
        assertEquals(emptyList<String>(), paths("见 `报告.docx`。", root = null))
        // 正文里裸写的路径不当成产物（只在引用指令、链接、反引号里找）：太容易误判。
        assertEquals(emptyList<String>(), paths("见 `报告.docx` 和 /tmp/a.pdf。", root = null))
        assertEquals(listOf("/tmp/a.pdf"), paths("见 `报告.docx` 和 [a](/tmp/a.pdf)。", root = null))
    }

    @Test
    fun `the same file is listed once and at most six files`() {
        val text = "`a.docx` [a](a.docx) " + (1..9).joinToString(" ") { "`f$it.pdf`" }
        assertEquals(6, paths(text).size)
        assertEquals("$workspace/a.docx", paths(text).first())
    }

    @Test
    fun `escaped, anchored and windows-style targets`() {
        assertEquals(listOf("$workspace/季度 报告.docx"), paths("[报告](%E5%AD%A3%E5%BA%A6%20%E6%8A%A5%E5%91%8A.docx)"))
        assertEquals(listOf("$workspace/a.pdf"), paths("[a](a.pdf#page=2)"))
        // 文件名里本来就有加号：没有转义就不去解，免得加号变成空格。
        assertEquals(listOf("$workspace/a+b.docx"), paths("[a](a+b.docx)"))
        assertEquals(emptyList<String>(), paths("[a](C:\\Users\\a.docx)"))
        // 不像路径的一句话里带个点，不当成文件。
        assertEquals(emptyList<String>(), paths("`见 3.14 和 e.g.`"))
    }

    @Test
    fun `the citation directive is removed from the shown text only when it marks an output`() {
        val text = """做完了。::zcode-file-citation{path="/tmp/报告.docx" purpose="output"} 请查收。::zcode-file-citation{path="/tmp/参考.docx" purpose="input"}"""
        assertEquals("做完了。 请查收。::zcode-file-citation{path=\"/tmp/参考.docx\" purpose=\"input\"}", ArtifactReferences.clean(text))
        assertTrue(ArtifactReferences.clean("没有指令的正文") == "没有指令的正文")
    }
}
