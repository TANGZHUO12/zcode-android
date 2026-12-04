package com.tangzhuo.zcode.ui.components

import androidx.compose.ui.graphics.Color
import com.tangzhuo.zcode.ui.theme.CodeThemes
import dev.snipme.highlights.model.SyntaxLanguage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 代码块的语法高亮（语言标签的映射、着色区间、主题）。 */
class CodeHighlightTest {
    @Test
    fun `language labels from markdown map to the highlighter`() {
        assertEquals(SyntaxLanguage.TYPESCRIPT, syntaxLanguage("ts"))
        assertEquals(SyntaxLanguage.TYPESCRIPT, syntaxLanguage("typescript"))
        assertEquals(SyntaxLanguage.JAVASCRIPT, syntaxLanguage("JS"))
        assertEquals(SyntaxLanguage.SHELL, syntaxLanguage("sh"))
        assertEquals(SyntaxLanguage.SHELL, syntaxLanguage("bash"))
        assertEquals(SyntaxLanguage.PYTHON, syntaxLanguage("py"))
        assertEquals(SyntaxLanguage.KOTLIN, syntaxLanguage("kotlin"))
        assertEquals(SyntaxLanguage.CPP, syntaxLanguage("c++"))
        // 标签后面带的附加信息不算语言名；不认识的语言用默认规则。
        assertEquals(SyntaxLanguage.JAVASCRIPT, syntaxLanguage("js title=\"a.js\""))
        assertEquals(SyntaxLanguage.DEFAULT, syntaxLanguage("json"))
        assertEquals(SyntaxLanguage.DEFAULT, syntaxLanguage(""))
        assertEquals(SyntaxLanguage.DEFAULT, syntaxLanguage(null))
    }

    @Test
    fun `keywords strings numbers and comments get the theme colors`() {
        val code = "const n = 1; // hi"
        val theme = CodeThemes.get("github-light")
        val annotated = highlightCode(code, SyntaxLanguage.JAVASCRIPT, theme)
        // 文字原样保留。
        assertEquals(code, annotated.text)
        fun colorOf(word: String) = annotated.spanStyles.first { code.substring(it.start, it.end) == word }?.item?.color
        assertEquals(Color(theme.keyword), colorOf("const"))
        assertEquals(Color(theme.literal), colorOf("1"))
        assertEquals(Color(theme.comment), colorOf("// hi"))
        // 所有区间都落在代码范围内、不颠倒。
        assertTrue(annotated.spanStyles.all { it.start >= 0 && it.end <= code.length && it.start < it.end })
        assertTrue(highlightCode("", SyntaxLanguage.DEFAULT, theme).spanStyles.isEmpty())
    }

    @Test
    fun `every bundled theme exists and unknown ones fall back`() {
        val ids = listOf("github-light", "github-dark", "vitesse-light", "vitesse-dark", "min-light", "min-dark", "github-light-high-contrast", "github-dark-high-contrast", "catppuccin-latte", "catppuccin-mocha")
        ids.forEach { assertEquals(it, CodeThemes.get(it).key) }
        assertEquals("github-light", CodeThemes.get("nope").key)
        // GitHub Light 的几种颜色和 shiki 的主题数据一致。
        assertEquals(0xFF24292E.toInt(), CodeThemes.get("github-light").code)
        assertEquals(0xFFD73A49.toInt(), CodeThemes.get("github-light").keyword)
        assertEquals(0xFF032F62.toInt(), CodeThemes.get("github-light").string)
        assertEquals(0xFF6A737D.toInt(), CodeThemes.get("github-light").comment)
    }
}
