package com.tangzhuo.zcode.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.annotator.AnnotatorSettings
import com.mikepenz.markdown.annotator.annotatorSettings
import com.mikepenz.markdown.annotator.buildMarkdownAnnotatedString
import com.mikepenz.markdown.compose.LocalMarkdownColors
import com.mikepenz.markdown.compose.LocalMarkdownInlineContent
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.ast.findChildOfType
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMTokenTypes
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape

/**
 * 对话里的表格（替换渲染库自带的那一个）。
 *
 * 库自带的表格是每列固定 160dp、每个格子只显示一行、放不下就显示省略号（见 mikepenz MarkdownTable.kt）。
 * 模型给的表格里一格常常是一整句话，于是大半被截成「…」（用户反馈「缺 GFM 表格渲染器」，2026-12-07）。
 * 这里的做法和电脑版网页里的表格一样：
 *  - 列宽按内容算：每列先取这一列里最宽的那格（不换行时的宽度）；
 *  - 表格比可用宽度窄时，多出来的空间按比例分给各列；
 *  - 表格比可用宽度宽时，先让最宽的列换行（压到它「最窄能压到多少」为止，也就是最长的一个不可断开的片段），
 *    一列一列压，直到放得下；
 *  - 怎么压都放不下（每一列都到了最窄），就按内容算、整张表横向滚动。
 * 单元格里的字正常换行，不显示省略号。
 *
 * 表头一行加粗；分隔行里写了 `:---` / `---:` / `:---:` 的列按它对齐。
 */
@Composable
fun ZMarkdownTable(content: String, node: ASTNode, style: TextStyle, modifier: Modifier = Modifier) {
    val colors = LocalMarkdownColors.current
    val inlineContent = LocalMarkdownInlineContent.current.inlineContent
    val settings = annotatorSettings()
    val density = LocalDensity.current

    val header = node.findChildOfType(GFMElementTypes.HEADER)?.children?.filter { it.type == GFMTokenTypes.CELL } ?: return
    val rows = node.children.filter { it.type == GFMElementTypes.ROW }.map { row -> row.children.filter { it.type == GFMTokenTypes.CELL } }
    val columns = header.size
    if (columns == 0) return
    val alignment = remember(node) { columnAlignments(node.findChildOfType(GFMTokenTypes.TABLE_SEPARATOR), content, columns) }

    BoxWithConstraints(modifier = modifier.background(colors.tableBackground, rememberArtStyleShape(TABLE_CORNER, RoundedCornerShape(TABLE_CORNER)))) {
        // 可用宽度要从滚动容器外面拿：滚动容器里面的最大宽度是无限的。
        val availablePx = with(density) { maxWidth.roundToPx() }
        val grid = remember { TableGrid() }
        Box(Modifier.horizontalScroll(rememberScrollState())) {
            Layout(
                content = {
                    header.forEachIndexed { column, cell ->
                        Cell(
                            cellText(content, cell, settings, style),
                            style.copy(fontWeight = FontWeight.Bold), alignment[column], inlineContent,
                        )
                    }
                    rows.forEach { cells ->
                        for (column in 0 until columns) {
                            val cell = cells.getOrNull(column)
                            Cell(
                                if (cell == null) AnnotatedString("") else cellText(content, cell, settings, style),
                                style, alignment[column], inlineContent,
                            )
                        }
                    }
                },
                modifier = Modifier.drawBehind { draw(grid, colors.dividerColor) },
            ) { measurables, _ ->
                val rowCount = rows.size + 1
                // 每列不换行时要多宽（ideal）、最窄能压到多窄（minimum = 最长的一个不可断开的片段）。
                val ideal = IntArray(columns)
                val minimum = IntArray(columns)
                for (row in 0 until rowCount) {
                    for (column in 0 until columns) {
                        val measurable = measurables[row * columns + column]
                        ideal[column] = maxOf(ideal[column], measurable.maxIntrinsicWidth(0))
                        minimum[column] = maxOf(minimum[column], measurable.minIntrinsicWidth(0))
                    }
                }
                val widths = columnWidths(ideal, minimum, availablePx)
                val heights = IntArray(rowCount)
                val placeables = arrayOfNulls<androidx.compose.ui.layout.Placeable>(measurables.size)
                for (row in 0 until rowCount) {
                    var height = 0
                    for (column in 0 until columns) {
                        val placeable = measurables[row * columns + column].measure(Constraints(minWidth = widths[column], maxWidth = widths[column], minHeight = 0))
                        placeables[row * columns + column] = placeable
                        height = maxOf(height, placeable.height)
                    }
                    heights[row] = height
                }
                val totalWidth = widths.sum()
                val totalHeight = heights.sum()
                grid.set(widths, heights)
                layout(totalWidth, totalHeight) {
                    var y = 0
                    for (row in 0 until rowCount) {
                        var x = 0
                        for (column in 0 until columns) {
                            placeables[row * columns + column]?.place(x, y)
                            x += widths[column]
                        }
                        y += heights[row]
                    }
                }
            }
        }
    }
}

/**
 * 每列的对齐方式：从分隔行里读。这个版本的解析器把分隔行（`| --- | :---: | ---: |`）当成一整个叶子节点，
 * 没有拆成格子，所以按竖线切开：首尾两个空片段丢掉，剩下的每一段去掉首尾空白再看冒号。
 * `:---` 和 `---` 都是左对齐（GFM 的默认），`:---:` 居中，`---:` 右对齐。某一列读不出来按左对齐。
 */
internal fun columnAlignments(separator: ASTNode?, content: String, columns: Int): List<TextAlign> {
    val line = separator?.let { content.substring(it.startOffset, it.endOffset) } ?: ""
    val cells = line.split('|').map { it.trim() }.dropWhile { it.isEmpty() }.dropLastWhile { it.isEmpty() }
    return List(columns) { column ->
        when {
            column >= cells.size -> TextAlign.Start
            cells[column].startsWith(":") && cells[column].endsWith(":") -> TextAlign.Center
            cells[column].endsWith(":") -> TextAlign.End
            else -> TextAlign.Start
        }
    }
}

/**
 * 列宽（像素）。[ideal] 每列不换行时的宽度，[minimum] 每列最窄能压到多少，[available] 可用宽度。
 * 返回的宽度合计：放得下时等于 [available]（多出来的空间按比例分给各列）；怎么都放不下时等于 ideal 的合计（交给外面横向滚动）。
 * 纯函数，单测在 MarkdownTableLogicTest。
 */
internal fun columnWidths(ideal: IntArray, minimum: IntArray, available: Int): IntArray {
    val widths = ideal.copyOf()
    val count = widths.size
    if (count == 0) return widths
    val total = widths.sum()
    if (available == Int.MAX_VALUE || total <= 0) return widths
    if (total <= available) {
        // 放得下：多出来的空间按比例分给各列，最后一列拿余数。
        val extra = (available - total).toLong()
        var handed = 0L
        for (column in 0 until count) {
            val share = if (column == count - 1) extra - handed else extra * ideal[column] / total
            widths[column] += share.toInt()
            handed += share
        }
        return widths
    }
    // 放不下：先看把每一列都压到最窄，能不能放下。压不动的话按内容算，横向滚动。
    var deficit = (total - available).toLong()
    val slack = widths.indices.sumOf { (widths[it] - minimum[it]).toLong() }
    if (slack < deficit) return ideal.copyOf()
    // 反复从当前最宽的、还能压的列上压：压到和第二宽的列一样宽（但不低于它的下限）。
    while (deficit > 0) {
        var widest = -1
        for (column in widths.indices) {
            if (widths[column] > minimum[column] && (widest == -1 || widths[column] > widths[widest])) widest = column
        }
        if (widest == -1) break
        val second = widths.indices.filter { it != widest }.maxOfOrNull { widths[it] } ?: minimum[widest]
        val target = maxOf(minimum[widest], minOf(widths[widest], second))
        var cut = minOf(deficit, (widths[widest] - target).toLong())
        if (cut <= 0L) cut = minOf(1L, deficit)   // 已经和第二宽的一样了：至少压 1 像素，保证能往下走
        widths[widest] -= cut.toInt()
        deficit -= cut
    }
    return widths
}

/** 表格线要用的位置：量完之后记下来，画的时候用。 */
internal class TableGrid {
    var widths = IntArray(0)
        private set
    var heights = IntArray(0)
        private set

    fun set(widths: IntArray, heights: IntArray) {
        this.widths = widths.copyOf()
        this.heights = heights.copyOf()
    }
}

/** 横线画在每一行下面，竖线画在每一列右边。 */
private fun DrawScope.draw(grid: TableGrid, color: Color) {
    val totalWidth = grid.widths.sum().toFloat()
    val totalHeight = grid.heights.sum().toFloat()
    var y = 0f
    grid.heights.forEach { height ->
        y += height
        drawLine(color, Offset(0f, y), Offset(totalWidth, y), strokeWidth = 1f)
    }
    var x = 0f
    grid.widths.forEach { width ->
        x += width
        drawLine(color, Offset(x, 0f), Offset(x, totalHeight), strokeWidth = 1f)
    }
}

/** 一个格子里的文字：按渲染库的规则把行内标记（粗体、代码、链接……）翻成带样式的字符串。 */
private fun cellText(content: String, node: ASTNode, settings: AnnotatorSettings, style: TextStyle): AnnotatedString = buildAnnotatedString {
    pushStyle(style.toSpanStyle())
    buildMarkdownAnnotatedString(content = content, node = node, annotatorSettings = settings)
    pop()
}

@Composable
private fun Cell(text: AnnotatedString, style: TextStyle, align: TextAlign, inlineContent: Map<String, InlineTextContent>) {
    Box(Modifier.padding(horizontal = CELL_PADDING, vertical = CELL_PADDING)) {
        BasicText(
            text = text,
            modifier = Modifier.fillMaxWidth(),
            style = style.copy(textAlign = align),
            inlineContent = inlineContent,
        )
    }
}

/** 格子里的留白，和渲染库默认的一样。 */
private val CELL_PADDING: Dp = 8.dp
private val TABLE_CORNER: Dp = 8.dp
