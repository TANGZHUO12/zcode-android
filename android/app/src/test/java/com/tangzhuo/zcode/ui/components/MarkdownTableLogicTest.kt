package com.tangzhuo.zcode.ui.components

import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.flavours.gfm.GFMTokenTypes
import org.intellij.markdown.parser.MarkdownParser
import org.intellij.markdown.ast.findChildOfType
import org.junit.Assert.assertEquals
import org.junit.Test
import androidx.compose.ui.text.style.TextAlign

/** 表格的两处纯计算：列宽怎么算、每列怎么对齐（MarkdownTable.kt）。 */
class MarkdownTableLogicTest {
    @Test
    fun `放得下时按内容算 多余的空间按比例分给各列`() {
        val widths = columnWidths(intArrayOf(100, 300), intArrayOf(40, 60), available = 500)
        assertEquals(listOf(125, 375), widths.toList())
    }

    @Test
    fun `正好放得下就按内容来`() {
        assertEquals(listOf(100, 300), columnWidths(intArrayOf(100, 300), intArrayOf(40, 60), available = 400).toList())
    }

    @Test
    fun `放不下时先让最宽的列换行`() {
        assertEquals(listOf(200, 200), columnWidths(intArrayOf(200, 300), intArrayOf(80, 100), available = 400).toList())
    }

    @Test
    fun `一列压到头以后再压别的列`() {
        assertEquals(listOf(100, 100, 200), columnWidths(intArrayOf(100, 100, 300), intArrayOf(100, 100, 150), available = 400).toList())
    }

    @Test
    fun `只有一列时压到可用宽度`() {
        assertEquals(listOf(400), columnWidths(intArrayOf(900), intArrayOf(50), available = 400).toList())
    }

    @Test
    fun `怎么压都放不下就按内容算 交给外面横向滚动`() {
        assertEquals(listOf(300, 300), columnWidths(intArrayOf(300, 300), intArrayOf(250, 250), available = 400).toList())
    }

    @Test
    fun `可用宽度无限时按内容算`() {
        assertEquals(listOf(100, 300), columnWidths(intArrayOf(100, 300), intArrayOf(40, 60), available = Int.MAX_VALUE).toList())
    }

    @Test
    fun `压到刚好放得下就不会多压`() {
        val widths = columnWidths(intArrayOf(1000, 50), intArrayOf(300, 50), available = 600)
        assertEquals(listOf(550, 50), widths.toList())
    }

    @Test
    fun `每列的对齐方式从分隔行里读`() {
        val content = "| 左 | 中 | 右 |\n| --- | :---: | ---: |\n| 1 | 2 | 3 |\n"
        val parsed = MarkdownParser(GFMFlavourDescriptor()).buildMarkdownTreeFromString(content)
        val table = parsed.findChildOfType(GFMElementTypes.TABLE)!!
        val alignments = columnAlignments(table.findChildOfType(GFMTokenTypes.TABLE_SEPARATOR), content, 3)
        assertEquals(listOf(TextAlign.Start, TextAlign.Center, TextAlign.End), alignments)
    }

    @Test
    fun `表头行和表体行能从语法树里数出来`() {
        val content = "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n"
        val table = MarkdownParser(GFMFlavourDescriptor()).buildMarkdownTreeFromString(content).findChildOfType(GFMElementTypes.TABLE)!!
        val header = table.findChildOfType(GFMElementTypes.HEADER)!!.children.filter { it.type == GFMTokenTypes.CELL }
        val rows = table.children.filter { it.type == GFMElementTypes.ROW }
        assertEquals(2, header.size)
        assertEquals(2, rows.size)
        assertEquals(2, rows[0].children.count { it.type == GFMTokenTypes.CELL })
        assertEquals("a", content.substring(header[0].startOffset, header[0].endOffset).trim())
    }
}
