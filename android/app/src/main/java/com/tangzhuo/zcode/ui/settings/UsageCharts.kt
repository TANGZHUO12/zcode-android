package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.theme.ArtNativeSkin
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.LocalUiFont
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlin.math.cos
import kotlin.math.sin

/**
 * 使用统计的四个图（上游用 Recharts，这里用 Canvas 自己画）：折线、环形、52×7 的热力图、并排的柱。
 * 手机上没有悬浮提示，改成点一下选中一列、在图旁边显示这一列的数值。算法上的规矩照上游（规格见 ~/Desktop/规划C.md 的 A.7）。
 */

/** 图旁边的数值：标题一行，下面每行一个色点（[Color] 为 null 时不画）、名字、右对齐的数值。 */
@Composable
internal fun ChartReadout(title: String, rows: List<Triple<Color?, String, String>>, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        if (title.isNotEmpty()) Text(title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        for ((color, name, value) in rows) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.size(8.dp), contentAlignment = Alignment.Center) { color?.let { Box(Modifier.size(8.dp).background(it, CircleShape)) } }
                Text(name, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(value, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
            }
        }
    }
}

/** 触点的横坐标换成第几列；点在图的左右留白里是 -1。 */
internal fun columnAt(x: Float, left: Float, plotWidth: Float, count: Int): Int {
    if (count <= 0 || plotWidth <= 0f || x < left || x > left + plotWidth) return -1
    return ((x - left) / plotWidth * count).toInt().coerceIn(0, count - 1)
}

/**
 * 折线图 X 轴显示哪几个标签（上游是 `interval="preserveStartEnd"` 加最小间距）：首尾必显，中间的从前到后，和上一个显示的隔得够开才显；
 * 末尾那个如果被挤到，就撤掉它前面那一个。
 */
internal fun tickIndices(widths: List<Float>, plotWidth: Float, minGap: Float): List<Int> {
    val count = widths.size
    if (count == 0) return emptyList()
    fun center(index: Int) = plotWidth * (if (count == 1) 0.5f else index / (count - 1f))
    val picked = mutableListOf<Int>()
    var lastRight = Float.NEGATIVE_INFINITY
    for (index in 0 until count) {
        val fits = center(index) - widths[index] / 2 >= lastRight + minGap
        when {
            index == count - 1 -> {
                if (!fits && picked.isNotEmpty() && picked.last() != 0) picked.removeAt(picked.lastIndex)
                picked += index
            }
            index == 0 || fits -> {
                picked += index
                lastRight = center(index) + widths[index] / 2
            }
        }
    }
    return picked
}

/** 柱状图 X 轴显示哪几个（上游：不超过 14 个全显；更多时步长 5，超过 45 个步长 7；首尾必显），再按放不放得下去掉挤着的。 */
internal fun barTickIndices(count: Int, widths: List<Float>, plotWidth: Float, minGap: Float): List<Int> {
    if (count <= 0) return emptyList()
    val step = when {
        count <= 14 -> 1
        count > 45 -> 7
        else -> 5
    }
    val candidates = (0 until count step step).toMutableList()
    if (candidates.last() != count - 1) candidates += count - 1
    val picked = mutableListOf<Int>()
    var lastRight = Float.NEGATIVE_INFINITY
    for (index in candidates) {
        val center = plotWidth * (index + 0.5f) / count
        val fits = center - widths[index] / 2 >= lastRight + minGap
        val last = index == candidates.last()
        when {
            last -> {
                if (!fits && picked.isNotEmpty()) picked.removeAt(picked.lastIndex)
                picked += index
            }
            fits -> {
                picked += index
                lastRight = center + widths[index] / 2
            }
        }
    }
    return picked
}

/** 柱状图的 X 轴文字：小时粒度（`HH:mm`）原样，日粒度是 `M月d日`。 */
internal fun chartTimeLabel(value: String): String = if (value.contains(':')) value else dayLabel(value)

/** 热力图 1–4 档的颜色：主色和卡片底色的混合（深色主题混得更多），第 4 档换成更深的那个颜色。0 档由调用方给。 */
internal fun heatLevelColor(level: Int, base: Color, tint: Color, top: Color, dark: Boolean): Color = when (level) {
    0 -> base
    4 -> lerp(base, top, if (dark) 0.78f else 0.82f)
    else -> lerp(base, tint, (if (dark) floatArrayOf(0f, 0.24f, 0.42f, 0.62f) else floatArrayOf(0f, 0.18f, 0.36f, 0.58f))[level])
}

private class BarPart(val label: String, val color: Color, val values: List<Double>)

/** 一条序列画成哪几段：模型维度是缓存 / 未缓存 / 输出三段（缓存那段深一点、输出那段浅一点），工具维度只有一段。 */
private fun barParts(item: UsageSeries, subject: UsageSubject, base: Color): List<BarPart> =
    if (subject == UsageSubject.Model) listOf(
        BarPart(Zh.SETTINGS_USAGE_MODEL_CHART_CACHED_INPUT, lerp(base, Color.Black, 0.12f), item.cached),
        BarPart(Zh.SETTINGS_USAGE_MODEL_CHART_UNCACHED_INPUT, base, item.uncached),
        BarPart(Zh.SETTINGS_USAGE_MODEL_CHART_OUTPUT, lerp(base, Color.White, 0.42f), item.output),
    ) else listOf(BarPart("", base, item.values))

/** 只有顶上两个角是圆的矩形。 */
private fun roundedTop(rect: Rect, radius: Float): Path = Path().apply {
    addRoundRect(RoundRect(rect, CornerRadius(radius, radius), CornerRadius(radius, radius), CornerRadius.Zero, CornerRadius.Zero))
}

private val ChartTickStyle: TextStyle
    @Composable get() = TextStyle(fontFamily = LocalUiFont.current, fontSize = 10.sp, color = ZCodeTheme.colors.foregroundSubtlest)

/** 折线图（每日 Token 趋势、系统健康度）。Y 轴不画，上限取所有值的最大；点一下选中一列，下面列出这一列的数值（只列不为 0 的线）。 */
@Composable
internal fun UsageLineChart(
    labels: List<String>,
    lines: List<Pair<String, List<Double>>>,
    colors: List<Color>,
    modifier: Modifier = Modifier,
    height: Dp = 220.dp,
    format: (Double) -> String = ::compactTokens,
    unit: String = Zh.SETTINGS_USAGE_TOKEN_UNIT,
) {
    val textMeasurer = rememberTextMeasurer()
    val tickStyle = ChartTickStyle
    val gridColor = MaterialTheme.colorScheme.outlineVariant
    var selected by remember(labels) { mutableIntStateOf(-1) }
    Canvas(
        modifier.fillMaxWidth().height(height).pointerInput(labels.size) {
            detectTapGestures { offset ->
                val pad = 8.dp.toPx()
                selected = columnAt(offset.x, pad, size.width - 2 * pad, labels.size)
            }
        },
    ) {
        val pad = 8.dp.toPx()
        val left = pad
        val top = pad
        val plotWidth = size.width - 2 * pad
        val plotHeight = size.height - 16.dp.toPx() - pad
        val count = labels.size
        for (step in 0..4) {
            val y = top + plotHeight * step / 4f
            drawLine(gridColor, Offset(left, y), Offset(left + plotWidth, y), strokeWidth = 1f, pathEffect = PathEffect.dashPathEffect(floatArrayOf(4f, 6f)))
        }
        if (count == 0) return@Canvas
        fun xOf(index: Int) = left + plotWidth * (if (count == 1) 0.5f else index / (count - 1f))
        val widths = labels.map { textMeasurer.measure(AnnotatedString(it), tickStyle).size.width.toFloat() }
        for (index in tickIndices(widths, plotWidth, 8.dp.toPx())) {
            val width = widths[index]
            drawText(textMeasurer, labels[index], topLeft = Offset((xOf(index) - width / 2).coerceIn(0f, size.width - width), top + plotHeight + 2.dp.toPx()), style = tickStyle)
        }
        val max = lines.maxOfOrNull { (_, values) -> values.maxOrNull() ?: 0.0 } ?: 0.0
        if (max <= 0) return@Canvas
        fun yOf(value: Double) = top + plotHeight * (1f - (value / max).toFloat().coerceIn(0f, 1f))
        if (selected in 0 until count) drawLine(gridColor, Offset(xOf(selected), top), Offset(xOf(selected), top + plotHeight), strokeWidth = 1f)
        lines.forEachIndexed { lineIndex, (_, values) ->
            val color = colors[lineIndex % colors.size]
            val points = (0 until minOf(count, values.size)).map { Offset(xOf(it), yOf(values[it])) }
            if (points.isEmpty()) return@forEachIndexed
            // 平滑的折线：每一段用前一个点当控制点的二次曲线连到中点（接近上游的 monotone 曲线）。
            val path = Path()
            path.moveTo(points[0].x, points[0].y)
            for (index in 1 until points.size) {
                val previous = points[index - 1]
                val current = points[index]
                path.quadraticTo(previous.x, previous.y, (previous.x + current.x) / 2, (previous.y + current.y) / 2)
            }
            val lastPoint = points.last()
            path.lineTo(lastPoint.x, lastPoint.y)
            drawPath(path, color, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round))
            if (selected in points.indices) drawCircle(color, radius = 4.dp.toPx(), center = points[selected])
        }
    }
    if (selected in labels.indices) {
        ChartReadout(
            title = labels[selected],
            rows = lines.mapIndexed { index, (name, values) -> Triple<Color?, String, String>(colors[index % colors.size], name, format(values.getOrNull(selected) ?: 0.0) + " " + unit) }
                .filterIndexed { index, _ -> (lines[index].second.getOrNull(selected) ?: 0.0) > 0.0 },
        )
    }
}

/** 环形图（模型用量）：中心是总量。扇区之间的缝用卡片底色描一圈。 */
@Composable
internal fun UsageDonutChart(slices: List<PieSlice>, colors: List<Color>, modifier: Modifier = Modifier, diameter: Dp = 176.dp) {
    val textMeasurer = rememberTextMeasurer()
    val outline = ZCodeTheme.colors.card
    val emphasis = MaterialTheme.colorScheme.onSurface
    val subtle = ZCodeTheme.colors.foregroundSubtle
    // 图表里的文字也要跟着界面字体（LocalUiFont）走；行高保持未指定，不改变环心文字的测量高度。
    val bigStyle = ZCodeType.uiBaseSemiBold.copy(fontSize = 14.sp, lineHeight = TextUnit.Unspecified, color = emphasis)
    val smallStyle = ZCodeType.uiSm.copy(fontSize = 12.sp, lineHeight = TextUnit.Unspecified, color = subtle)
    Canvas(modifier.size(diameter)) {
        val outlineWidth = 2.dp.toPx()
        val outer = (size.minDimension - outlineWidth) / 2
        val inner = outer * 56f / 86f
        val totalShare = slices.sumOf { it.share }.takeIf { it > 0 } ?: 1.0
        var start = -90f
        slices.forEachIndexed { index, slice ->
            val sweep = (slice.share / totalShare * 360f).toFloat()
            drawArc(
                colors[index % colors.size], start, sweep, useCenter = false,
                topLeft = Offset(size.width / 2 - outer, size.height / 2 - outer), size = Size(outer * 2, outer * 2),
                style = Stroke(width = outer - inner, cap = StrokeCap.Butt),
            )
            start += sweep
        }
        // 每片之间的一道缝：在各片的起始角上，用卡片底色画一条从内半径到外半径的短线。
        if (slices.size > 1) {
            var edge = -90f
            slices.forEach { slice ->
                val radians = Math.toRadians(edge.toDouble())
                drawLine(
                    outline,
                    Offset(size.width / 2 + inner * cos(radians).toFloat(), size.height / 2 + inner * sin(radians).toFloat()),
                    Offset(size.width / 2 + outer * cos(radians).toFloat(), size.height / 2 + outer * sin(radians).toFloat()),
                    strokeWidth = 2.dp.toPx(),
                )
                edge += (slice.share / totalShare * 360f).toFloat()
            }
        }
        val big = textMeasurer.measure(AnnotatedString(compactTokens(slices.sumOf { it.tokens })), bigStyle)
        val small = textMeasurer.measure(AnnotatedString(Zh.SETTINGS_USAGE_TOKEN_UNIT), smallStyle)
        drawText(big, topLeft = Offset((size.width - big.size.width) / 2, size.height / 2 - big.size.height - 1.dp.toPx()))
        drawText(small, topLeft = Offset((size.width - small.size.width) / 2, size.height / 2 + 1.dp.toPx()))
    }
}

/**
 * 热力图：52 列（一周一列）× 7 行（周日到周六），上面一行是月份。点一列选中它（描一圈边），
 * 旁边的文字由页面用 [heatColumnText] 生成。
 */
@Composable
internal fun UsageHeatmapChart(heatmap: UsageHeatmap, picked: Int, modifier: Modifier = Modifier, onPick: (Int) -> Unit) {
    val textMeasurer = rememberTextMeasurer()
    val tickStyle = ChartTickStyle
    val colors = ZCodeTheme.colors
    val base = colors.card
    val tint = colors.usageChart1
    val dark = colors.isDark
    // 涂鸦沿用原来的蓝色热力档（主题里的 iconBlue）；国风用第一个图表色（朱红），不再写死蓝色。
    // 取当前主题已解析的原生皮肤并做穷尽 when：新增风格若不补分支会在编译期失败，不会走 else 错配。
    val top = when (LocalResolvedArtStyle.current.nativeSkin) {
        is ArtNativeSkin.Doodle -> colors.iconBlue
        is ArtNativeSkin.Guofeng -> colors.usageChart1
    }
    val emptyColor = lerp(base, colors.foregroundSubtlest, 0.10f)
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val gap = 2.dp
        val cell = (maxWidth - gap * 51) / 52
        val monthRow = 16.dp
        Canvas(
            Modifier.fillMaxWidth().height(monthRow + cell * 7 + gap * 6).pointerInput(cell) {
                detectTapGestures { offset ->
                    val column = ((offset.x + gap.toPx() / 2) / (cell.toPx() + gap.toPx())).toInt()
                    onPick(if (column in 0 until 52) column else -1)
                }
            },
        ) {
            val cellPx = cell.toPx()
            val gapPx = gap.toPx()
            val monthPx = monthRow.toPx()
            val corner = CornerRadius(2.dp.toPx())
            for ((column, label) in heatmap.monthLabels) {
                val measured = textMeasurer.measure(AnnotatedString(label), tickStyle)
                val x = (column * (cellPx + gapPx)).coerceIn(0f, (size.width - measured.size.width).coerceAtLeast(0f))
                drawText(textMeasurer, label, topLeft = Offset(x, 0f), style = tickStyle)
            }
            heatmap.weeks.forEachIndexed { column, days ->
                days.forEachIndexed { row, day ->
                    val levelColor = if (day.level > 0) heatLevelColor(day.level, base, tint, top, dark) else emptyColor
                    drawRoundRect(levelColor, topLeft = Offset(column * (cellPx + gapPx), monthPx + row * (cellPx + gapPx)), size = Size(cellPx, cellPx), cornerRadius = corner)
                }
            }
            if (picked in heatmap.weeks.indices) {
                drawRoundRect(
                    colors.accent,
                    topLeft = Offset(picked * (cellPx + gapPx) - 1.dp.toPx(), monthPx - 1.dp.toPx()),
                    size = Size(cellPx + 2.dp.toPx(), cellPx * 7 + gapPx * 6 + 2.dp.toPx()),
                    cornerRadius = CornerRadius(3.dp.toPx()),
                    style = Stroke(width = 1.5.dp.toPx()),
                )
            }
        }
    }
}

/**
 * 柱状图（个人套餐的明细）：每条序列一根柱，同一列里并排。Y 轴上限取单根柱的最高值（不是总和）。
 * 点一下选中一列，下面列出这一列的总数和每条序列里不为 0 的段。
 */
@Composable
internal fun UsageBarChart(
    xTimes: List<String>,
    series: List<UsageSeries>,
    colors: List<Color>,
    metric: UsageMetric,
    subject: UsageSubject,
    modifier: Modifier = Modifier,
    height: Dp = 240.dp,
) {
    val textMeasurer = rememberTextMeasurer()
    val tickStyle = ChartTickStyle
    val gridColor = MaterialTheme.colorScheme.outlineVariant
    var selected by remember(xTimes, series) { mutableIntStateOf(-1) }
    // 工具维度看的是调用次数，单位是「次」；模型维度是 Token 或积分。
    val countMetric = subject == UsageSubject.Tool && metric == UsageMetric.Tokens
    val format: (Double) -> String = if (metric == UsageMetric.Credits || countMetric) ::compactNumber else ::compactTokens
    val unit = when {
        metric == UsageMetric.Credits -> Zh.SETTINGS_USAGE_CREDIT_UNIT
        countMetric -> Zh.SETTINGS_USAGE_TOOL_CALLS_UNIT
        else -> Zh.SETTINGS_USAGE_TOKEN_UNIT
    }
    // 某一条序列在某一列上要画的段：三段的值全是 0 时（没有拆分数据）就画成一整段。
    fun partsAt(item: UsageSeries, base: Color, index: Int): List<Pair<BarPart, Double>> {
        val parts = barParts(item, subject, base)
        val amounts = parts.map { it.values.getOrNull(index) ?: 0.0 }
        return if (amounts.sum() > 0) parts.zip(amounts) else listOf(parts.first() to (item.values.getOrNull(index) ?: 0.0))
    }
    Canvas(
        modifier.fillMaxWidth().height(height).pointerInput(xTimes.size) {
            detectTapGestures { offset ->
                val pad = 8.dp.toPx()
                selected = columnAt(offset.x, pad, size.width - 2 * pad, xTimes.size)
            }
        },
    ) {
        val pad = 8.dp.toPx()
        val left = pad
        val top = pad
        val plotWidth = size.width - 2 * pad
        val plotHeight = size.height - 16.dp.toPx() - pad
        val count = xTimes.size
        for (step in 0..4) {
            val y = top + plotHeight * step / 4f
            drawLine(gridColor, Offset(left, y), Offset(left + plotWidth, y), strokeWidth = 1f, pathEffect = PathEffect.dashPathEffect(floatArrayOf(4f, 6f)))
        }
        if (count == 0) return@Canvas
        val widths = xTimes.map { textMeasurer.measure(AnnotatedString(chartTimeLabel(it)), tickStyle).size.width.toFloat() }
        for (index in barTickIndices(count, widths, plotWidth, 4.dp.toPx())) {
            val width = widths[index]
            val center = left + plotWidth * (index + 0.5f) / count
            drawText(textMeasurer, chartTimeLabel(xTimes[index]), topLeft = Offset((center - width / 2).coerceIn(0f, size.width - width), top + plotHeight + 2.dp.toPx()), style = tickStyle)
        }
        val max = series.maxOfOrNull { it.values.maxOrNull() ?: 0.0 } ?: 0.0
        if (max <= 0 || series.isEmpty()) return@Canvas
        val group = plotWidth / count
        val barWidth = (group * 0.8f / series.size).coerceAtMost(24.dp.toPx())
        val barGap = barWidth * 0.25f
        val block = barWidth * series.size + barGap * (series.size - 1)
        series.forEachIndexed { seriesIndex, item ->
            val base = colors[seriesIndex % colors.size]
            for (index in 0 until minOf(count, item.values.size)) {
                val value = item.values[index]
                if (value <= 0) continue
                val totalHeight = plotHeight * (value / max).toFloat().coerceIn(0f, 1f)
                val x = left + group * index + (group - block) / 2 + seriesIndex * (barWidth + barGap)
                val amountSum = partsAt(item, base, index).sumOf { it.second }
                var y = top + plotHeight
                val drawn = partsAt(item, base, index)
                drawn.forEachIndexed { partIndex, (part, amount) ->
                    val partHeight = if (amountSum > 0) totalHeight * (amount / amountSum).toFloat() else 0f
                    if (partHeight <= 0f) return@forEachIndexed
                    y -= partHeight
                    val rect = Rect(x, y, x + barWidth, y + partHeight)
                    // 只有最上面那段画圆角。
                    if (partIndex == drawn.indexOfLast { it.second > 0 }) drawPath(roundedTop(rect, 4.dp.toPx()), part.color)
                    else drawRect(part.color, topLeft = rect.topLeft, size = rect.size)
                }
            }
        }
    }
    if (selected in xTimes.indices) {
        val total = series.sumOf { it.values.getOrNull(selected) ?: 0.0 }
        val rows = mutableListOf<Triple<Color?, String, String>>(Triple(null, Zh.SETTINGS_USAGE_CODING_PLAN_LEGEND_TOTAL, format(total) + " " + unit))
        for ((itemIndex, item) in series.withIndex()) for ((part, amount) in partsAt(item, colors[itemIndex % colors.size], selected)) {
            if (amount <= 0) continue
            val name = if (part.label.isEmpty()) item.name else "${item.name} ${part.label}"
            rows += Triple(part.color, name, format(amount) + " " + unit)
        }
        ChartReadout(title = chartTimeLabel(xTimes[selected]), rows = rows)
    }
}
