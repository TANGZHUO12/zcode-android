package com.tangzhuo.zcode.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.min

/**
 * 国风简约的「形」：干净墨线、适度切角、云头/窗棂式印框，以及干净平涂的选中底和简洁 loading。
 *
 * 这里是纯绘制辅助；对外仍然走 [Doodle.kt] 里那些已有函数（rememberSketchShape / sketchBorder /
 * markerHighlight / DoodleSpinner 等），由它们按 [LocalArtStyle] 集中分发，页面调用点不用感知风格。
 * 所有形状都不带随机手抖、不补第二笔；缓存形状时把 artStyle 放进 key。
 */

private fun Shape.outlinePath(size: Size, direction: LayoutDirection, density: Density): Path =
    when (val outline = createOutline(size, direction, density)) {
        is Outline.Rectangle -> Path().apply { addRect(outline.rect) }
        is Outline.Rounded -> Path().apply { addRoundRect(outline.roundRect) }
        is Outline.Generic -> outline.path
    }

/** 切角矩形路径：四角按 [cut] 做 45° 切角（委角 / 窗棂式收口）。 */
internal fun ukiyoeChamferPath(size: Size, cut: Float): Path {
    val w = size.width
    val h = size.height
    val path = Path()
    if (w <= 0f || h <= 0f) return path
    val c = cut.coerceIn(0f, min(w, h) / 2f)
    path.moveTo(c, 0f)
    path.lineTo(w - c, 0f)
    path.lineTo(w, c)
    path.lineTo(w, h - c)
    path.lineTo(w - c, h)
    path.lineTo(c, h)
    path.lineTo(0f, h - c)
    path.lineTo(0f, c)
    path.close()
    return path
}

/**
 * 云头 / 窗棂式印框路径：四角向内挖出一个小弧（海棠角），像一方印章的收口。
 * [notch] 是每个角挖进去的尺寸；用于小圆章（dock 选中、头像）时也保持清楚。
 */
internal fun ukiyoeSealPath(size: Size, notch: Float): Path {
    val w = size.width
    val h = size.height
    val path = Path()
    if (w <= 0f || h <= 0f) return path
    val n = notch.coerceIn(0f, min(w, h) * 0.4f)
    if (n <= 0f) {
        path.addRect(Rect(0f, 0f, w, h))
        return path
    }
    path.moveTo(n, 0f)
    path.lineTo(w - n, 0f)
    path.quadraticTo(w - n, n, w, n)
    path.lineTo(w, h - n)
    path.quadraticTo(w - n, h - n, w - n, h)
    path.lineTo(n, h)
    path.quadraticTo(n, h - n, 0f, h - n)
    path.lineTo(0f, n)
    path.quadraticTo(n, n, n, 0f)
    path.close()
    return path
}

/** 国风切角形状：把调用方给的圆角半径当作「收角预算」，取适中的 45° 切角，不再手抖。 */
internal fun ukiyoeShape(radius: Dp): Shape = object : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val limit = min(size.width, size.height) / 2f
        val nominal = with(density) { radius.toPx() }.coerceAtMost(limit)
        val cut = minOf(nominal * 0.62f, limit * 0.5f, with(density) { 9.dp.toPx() })
        return Outline.Generic(ukiyoeChamferPath(size, cut))
    }
}

/** 国风印章形状：用于原本的 rememberSketchCircle（dock 选中印、头像印）。 */
internal fun ukiyoeSealShape(): Shape = object : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val notch = min(min(size.width, size.height) * 0.20f, with(density) { 8.dp.toPx() })
        return Outline.Generic(ukiyoeSealPath(size, notch))
    }
}

/**
 * 给共享控件用的角色形状：由当前 [ArtStyleSpec] 提供（涂鸦保持调用方原来的圆角 [fallback]，
 * 国风返回干净切角）。缓存键里带完整 artStyle 和 spec，切换美术风格后不会继续用旧形状。
 */
@Composable
fun rememberArtStyleShape(radius: Dp, fallback: Shape): Shape {
    val artStyle = LocalArtStyle.current
    val spec = LocalArtStyleSpec.current
    return remember(artStyle, spec, radius, fallback) {
        spec.roleShape(radius, fallback)
    }
}

/**
 * 国风墨线描边：只有一笔，贴着形状内侧画，线头和转角干净利落，不补第二笔、不抖。
 * Doodle 的旧调用仍然走原来的双笔 [sketchBorder]；国风由 [sketchBorder] 分发到这里。
 */
internal fun Modifier.ukiyoeInkBorder(shape: Shape, color: Color, width: Dp = 1.2.dp): Modifier = this.drawWithCache {
    val path = shape.outlinePath(size, layoutDirection, this)
    val w = width.toPx()
    val inset = w / 2f + 0.4.dp.toPx()
    onDrawBehind {
        if (size.width <= inset * 2f || size.height <= inset * 2f) return@onDrawBehind
        translate(inset, inset) {
            scale(
                (size.width - 2 * inset) / size.width,
                (size.height - 2 * inset) / size.height,
                Offset.Zero,
            ) {
                drawPath(path, color, style = Stroke(width = w, cap = StrokeCap.Butt, join = StrokeJoin.Miter))
            }
        }
    }
}

/**
 * 国风选中底：干净的平涂切角块，没有马克笔的毛边和手抖。
 * 颜色由调用方传入（国风下 [DoodleColors.highlight] 已映射成朱砂底 [UkiyoeColors.selectionFill]）。
 */
internal fun Modifier.ukiyoeHighlight(color: Color, radius: Dp = 6.dp): Modifier = this.drawBehind {
    if (size.width <= 0f || size.height <= 0f) return@drawBehind
    val limit = min(size.width, size.height) / 2f
    val nominal = radius.toPx().coerceAtMost(limit)
    val cut = minOf(nominal * 0.62f, limit * 0.5f, 9.dp.toPx())
    drawPath(ukiyoeChamferPath(size, cut), color)
}

/**
 * 国风分隔线（流云成线）：一条极细的直线，开头/顶部点一枚小小的朱砂菱形作印章落款。
 * 只画在 dock 与内容之间、顶栏与内容之间的 2dp 空档里，不改布局，不盖住正文。
 */
internal fun DrawScope.drawUkiyoeVerticalRule(line: Color, bead: Color) {
    val w = size.width
    val h = size.height
    if (w <= 0f || h <= 0f) return
    val x = w / 2f
    drawLine(line, Offset(x, 0f), Offset(x, h), strokeWidth = 1.dp.toPx())
    val beadH = min(3.5.dp.toPx(), h / 4f)
    val cy = min(12.dp.toPx(), h - beadH)
    val path = Path().apply {
        moveTo(x, cy - beadH)
        lineTo(x + w / 2f, cy)
        lineTo(x, cy + beadH)
        lineTo(x - w / 2f, cy)
        close()
    }
    drawPath(path, bead)
}

internal fun DrawScope.drawUkiyoeHorizontalRule(line: Color, bead: Color) {
    val w = size.width
    val h = size.height
    if (w <= 0f || h <= 0f) return
    val y = h / 2f
    drawLine(line, Offset(0f, y), Offset(w, y), strokeWidth = 1.dp.toPx())
    val beadW = min(4.dp.toPx(), w / 4f)
    val cx = min(16.dp.toPx(), w - beadW)
    val path = Path().apply {
        moveTo(cx - beadW, y)
        lineTo(cx, y - h / 2f)
        lineTo(cx + beadW, y)
        lineTo(cx, y + h / 2f)
        close()
    }
    drawPath(path, bead)
}
