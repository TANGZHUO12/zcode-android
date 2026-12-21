package com.tangzhuo.zcode.ui.theme

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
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
import com.tangzhuo.zcode.data.ArtStyle
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * 涂鸦皮肤（Q25 版）。背景还是 ZCode 自己的素色，这一层只管三样东西：
 * 手绘感的形状（[sketchShape]）、墨线描边（[sketchBorder]）、马克笔高亮（[markerHighlight]），以及几支「笔」的颜色。
 * 颜色和 dock 图标是一套：藏青墨线，雾霭蓝、陶土红、芥末黄、灰绿四种低饱和的笔色。
 * 所有形状都是确定性的（由种子决定），不随帧变化。
 */
@Immutable
data class DoodleColors(
    /** 墨线：描边的主笔，也是标题这类「用笔写」的字的颜色。 */
    val ink: Color,
    /** 补笔：主笔旁边那一道更淡的线。 */
    val inkEcho: Color,
    /** 细一点的墨线（分隔、次一级的描边）。 */
    val inkSoft: Color,
    /** 淡墨：没选中的标签、说明性的小字。 */
    val inkFaint: Color,
    /** 纸色：贴纸的边、浮起来的卡片。 */
    val paper: Color,
    val blue: Color,
    val red: Color,
    val yellow: Color,
    val green: Color,
    /** 马克笔高亮（已经带不透明度）：选中的标签页背后那一道。 */
    val highlight: Color,
    /** 选中项的底色：比高亮更淡、更中性的那一道，用在 dock 和列表的选中行上。 */
    val selectedInk: Color,
) {
    val isDark: Boolean get() = 0.2126f * ink.red + 0.7152f * ink.green + 0.0722f * ink.blue > 0.5f
}


private fun ink(value: Long, alpha: Float) = Color(value.toInt()).copy(alpha = alpha)

internal val LightDoodle = DoodleColors(
    ink = ink(0xFF1F2A44, 0.88f),
    inkEcho = ink(0xFF1F2A44, 0.30f),
    inkSoft = ink(0xFF1F2A44, 0.22f),
    inkFaint = ink(0xFF1F2A44, 0.48f),
    paper = Color(0xFFFCFBF8),
    blue = Color(0xFF5F82AA),
    red = Color(0xFFBE6247),
    yellow = Color(0xFFD9A441),
    green = Color(0xFF6F8F7B),
    highlight = ink(0xFFE2B457, 0.42f),
    selectedInk = ink(0xFF1F2A44, 0.08f),
)

internal val DarkDoodle = DoodleColors(
    ink = Color(0xFFE6E4DC),
    inkEcho = Color(0xFFE6E4DC).copy(alpha = 0.26f),
    inkSoft = Color(0xFFE6E4DC).copy(alpha = 0.16f),
    inkFaint = Color(0xFFD4D4D4).copy(alpha = 0.55f),
    paper = Color(0xFFF4F2EC),
    blue = Color(0xFF8AA9C9),
    red = Color(0xFFD2866C),
    yellow = Color(0xFFE0B45E),
    green = Color(0xFF93B09C),
    highlight = ink(0xFFC79A3E, 0.30f),
    selectedInk = Color(0xFFE6E4DC).copy(alpha = 0.10f),
)

val LocalDoodleColors = compositionLocalOf { LightDoodle }

object DoodleTheme {
    val colors: DoodleColors
        @Composable get() = LocalDoodleColors.current
}

/** 伪随机（0..1）：同一个种子、同一个序号每次都给同一个数。 */
private fun noise(index: Int, seed: Int): Float {
    val x = sin((index + 1) * 12.9898 + (seed + 1) * 78.233) * 43758.5453
    return (x - kotlin.math.floor(x)).toFloat()
}

/** 沿着一条边弯一点点的波：按周长循环，首尾接得上。 */
private fun wave(t: Float, seed: Int): Float {
    val slow = sin(2.0 * PI * (3f * t + noise(1, seed))).toFloat()
    val quick = sin(2.0 * PI * (7f * t + noise(2, seed))).toFloat()
    return 0.62f * slow + 0.38f * quick
}

/**
 * 手绘感的圆角轮廓：四个角的半径略有不同，边也不是笔直的（向外或向内偏不超过 [wobble]）。
 * 沿周长取 96 个点连成一条闭合线。
 */
private fun sketchPath(size: Size, radius: Float, wobble: Float, seed: Int): Path {
    val w = size.width
    val h = size.height
    if (w <= 0f || h <= 0f) return Path()
    val limit = min(w, h) / 2f
    val tl = (radius * (0.84f + 0.32f * noise(11, seed))).coerceIn(0f, limit)
    val tr = (radius * (0.84f + 0.32f * noise(12, seed))).coerceIn(0f, limit)
    val br = (radius * (0.84f + 0.32f * noise(13, seed))).coerceIn(0f, limit)
    val bl = (radius * (0.84f + 0.32f * noise(14, seed))).coerceIn(0f, limit)
    // 直边的长度和四段弧的长度；周长按这个分配采样点。
    val straight = max(0f, w - tr - tl) + max(0f, h - tr - br) + max(0f, w - br - bl) + max(0f, h - bl - tl)
    val arcs = (tl + tr + br + bl) * PI.toFloat() / 2f
    val total = straight + arcs
    val amp = min(wobble, limit * 0.25f)
    val path = Path()

    /** 走到周长的比例 [t] 处：返回点和朝外的法线。 */
    fun at(t: Float, out: FloatArray) {
        var s = t * total
        // 上边：从左上角的弧结束处到右上角的弧开始处。
        val top = max(0f, w - tr - tl)
        if (s < top) {
            val x = tl + s
            out[0] = x; out[1] = 0f; out[2] = 0f; out[3] = -1f
            return
        }
        s -= top
        var arc = tr * PI.toFloat() / 2f
        if (s < arc && tr > 0f) {
            val a = -PI.toFloat() / 2f + s / tr
            out[0] = w - tr + tr * cos(a); out[1] = tr + tr * sin(a); out[2] = cos(a); out[3] = sin(a)
            return
        }
        s -= arc
        val right = max(0f, h - tr - br)
        if (s < right) {
            val y = tr + s
            out[0] = w; out[1] = y; out[2] = 1f; out[3] = 0f
            return
        }
        s -= right
        arc = br * PI.toFloat() / 2f
        if (s < arc && br > 0f) {
            val a = s / br
            out[0] = w - br + br * cos(a); out[1] = h - br + br * sin(a); out[2] = cos(a); out[3] = sin(a)
            return
        }
        s -= arc
        val bottom = max(0f, w - br - bl)
        if (s < bottom) {
            val x = w - br - s
            out[0] = x; out[1] = h; out[2] = 0f; out[3] = 1f
            return
        }
        s -= bottom
        arc = bl * PI.toFloat() / 2f
        if (s < arc && bl > 0f) {
            val a = PI.toFloat() / 2f + s / bl
            out[0] = bl + bl * cos(a); out[1] = h - bl + bl * sin(a); out[2] = cos(a); out[3] = sin(a)
            return
        }
        s -= arc
        val left = max(0f, h - bl - tl)
        if (s < left) {
            val y = h - bl - s
            out[0] = 0f; out[1] = y; out[2] = -1f; out[3] = 0f
            return
        }
        s -= left
        val a = PI.toFloat() + (if (tl > 0f) s / tl else 0f)
        out[0] = tl + tl * cos(a); out[1] = tl + tl * sin(a); out[2] = cos(a); out[3] = sin(a)
    }

    val point = FloatArray(4)
    val steps = 96
    for (i in 0 until steps) {
        val t = i.toFloat() / steps
        at(t, point)
        val d = amp * wave(t, seed)
        // 墨线别画出边界：只往里偏，往外偏的那一半收掉。
        val off = if (d > 0f) d * 0.35f else d
        val x = (point[0] + point[2] * off).coerceIn(0f, w)
        val y = (point[1] + point[3] * off).coerceIn(0f, h)
        if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    path.close()
    return path
}

/** 手绘感的圆角形状。[radius] 是名义上的圆角半径，[wobble] 是边最多弯多少，[seed] 换一个就是另一笔。 */
fun sketchShape(radius: Dp, seed: Int = 1, wobble: Dp = 1.dp): Shape = object : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline =
        Outline.Generic(sketchPath(size, with(density) { radius.toPx() }, with(density) { wobble.toPx() }, seed))
}

/** 手绘感的圆形（略扁、略歪）。 */
fun sketchCircle(seed: Int = 1, wobble: Dp = 1.dp): Shape = object : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val side = min(size.width, size.height)
        val path = sketchPath(Size(side, side), side / 2f, with(density) { wobble.toPx() }, seed)
        return Outline.Generic(path)
    }
}

/**
 * 记住一个形状：同一个种子不要每次重组都造一个新的（新对象会让底色和描边重画）。
 * 按当前 [ArtStyleSpec] 分发：涂鸦是原来的手绘形状，国风是干净切角。
 * 缓存键包含完整的 artStyle 和 spec 对象，切换美术风格不会继续用旧形状。
 */
@Composable
fun rememberSketchShape(radius: Dp, seed: Int = 1, wobble: Dp = 1.dp): Shape {
    val artStyle = LocalArtStyle.current
    val spec = LocalArtStyleSpec.current
    return remember(artStyle, spec, radius, seed, wobble) {
        spec.shape(radius, seed, wobble)
    }
}

@Composable
fun rememberSketchCircle(seed: Int = 1, wobble: Dp = 1.dp): Shape {
    val artStyle = LocalArtStyle.current
    val spec = LocalArtStyleSpec.current
    return remember(artStyle, spec, seed, wobble) {
        spec.circle(seed, wobble)
    }
}

private fun Shape.toPath(size: Size, direction: LayoutDirection, density: Density): Path =
    when (val outline = createOutline(size, direction, density)) {
        is Outline.Rectangle -> Path().apply { addRect(outline.rect) }
        is Outline.Rounded -> Path().apply { addRoundRect(outline.roundRect) }
        is Outline.Generic -> outline.path
    }

/**
 * 描边：按当前 [ArtStyleSpec] 分发。
 * 涂鸦是原来的手绘双笔（主笔 + 更细更淡的补笔）；国风是干净的一笔墨线（不手抖、不补笔，echo 忽略）。
 * 两套都收在形状里面，不会被边界裁掉。
 */
@Composable
fun Modifier.sketchBorder(
    shape: Shape,
    color: Color,
    width: Dp = 1.2.dp,
    echo: Color? = null,
    seed: Int = 1,
): Modifier = LocalArtStyleSpec.current.border(this, shape, color, width, echo, seed)

private fun Modifier.doodleSketchBorder(
    shape: Shape,
    color: Color,
    width: Dp,
    echo: Color?,
    seed: Int,
): Modifier = this.drawWithCache {
    val path = shape.toPath(size, layoutDirection, this)
    val w = width.toPx()
    val inset = w / 2f + 0.6.dp.toPx()
    val dx = 1.dp.toPx()
    val dy = -0.8.dp.toPx()
    onDrawBehind {
        // 第一笔：整体向内收一点，避免被边界裁掉。
        translate(inset, inset) {
            scale((size.width - 2 * inset) / size.width, (size.height - 2 * inset) / size.height, Offset.Zero) {
                drawPath(path, color, style = Stroke(w, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        }
        // 补笔：更细更淡，整体偏一点点。
        echo?.let {
            translate(inset + dx, inset + dy) {
                scale((size.width - 2 * inset - dx) / size.width, (size.height - 2 * inset + dy) / size.height, Offset.Zero) {
                    drawPath(path, it, style = Stroke(w * 0.7f, cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
            }
        }
    }
}

/**
 * 给一个矩形区域画墨线框（最常用的样子：圆角 12 的手绘框）。
 * 按当前 [ArtStyleSpec] 分发：涂鸦是手绘双笔框；国风是干净切角的一笔墨线（不补笔）。
 */
@Composable
fun Modifier.sketchFrame(
    radius: Dp = 12.dp,
    color: Color,
    width: Dp = 1.2.dp,
    echo: Color? = null,
    seed: Int = 1,
): Modifier = LocalArtStyleSpec.current.frame(this, radius, color, width, echo, seed)

private fun Modifier.doodleSketchFrame(
    radius: Dp,
    color: Color,
    width: Dp,
    echo: Color?,
    seed: Int,
): Modifier = this.drawWithCache {
    val path = sketchPath(size, min(with(this) { radius.toPx() }, min(size.width, size.height) / 2f), with(this) { 1.dp.toPx() }, seed)
    val w = width.toPx()
    val inset = w / 2f + 0.6.dp.toPx()
    val dx = 1.dp.toPx()
    val dy = -0.8.dp.toPx()
    onDrawBehind {
        translate(inset, inset) {
            scale((size.width - 2 * inset) / size.width, (size.height - 2 * inset) / size.height, Offset.Zero) {
                drawPath(path, color, style = Stroke(w, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        }
        echo?.let {
            translate(inset + dx, inset + dy) {
                scale((size.width - 2 * inset - dx) / size.width, (size.height - 2 * inset + dy) / size.height, Offset.Zero) {
                    drawPath(path, it, style = Stroke(w * 0.7f, cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
            }
        }
    }
}

/**
 * 选中高亮：按当前 [ArtStyleSpec] 分发。
 * 涂鸦是原来的马克笔高亮（毛边、略不齐）；国风是干净的平涂切角底（朱砂/玉绿），没有马克笔圈和手抖。
 */
@Composable
fun Modifier.markerHighlight(color: Color, seed: Int = 1, radius: Dp = 6.dp): Modifier =
    LocalArtStyleSpec.current.highlight(this, color, seed, radius)

/**
 * 标签页 / 设置分区顶栏的选中高亮。[corner] 是国风切角底使用的圆角预算；
 * 涂鸦保持原来的默认马克笔半径，不因调用方传入不同 corner 改变旧行为。
 */
@Composable
fun Modifier.selectionHighlight(color: Color, seed: Int = 1, corner: Dp = 6.dp): Modifier =
    LocalArtStyleSpec.current.selectionHighlight(this, color, seed, corner)

private fun Modifier.doodleMarkerHighlight(color: Color, seed: Int, radius: Dp): Modifier = this.drawBehind {
    val r = min(with(this) { radius.toPx() }, min(size.width, size.height) / 2f)
    val path = sketchPath(size, r, min(size.height * 0.09f, with(this) { 1.2.dp.toPx() }), seed)
    drawPath(path, color)
}

/** 手画的下划线（标题下面那一道略弯的线）。[progress] 用来做成动画：从左往右画出来。 */
@Composable
fun Modifier.squiggleUnderline(color: Color, width: Dp = 1.4.dp, amplitude: Dp = 1.dp, seed: Int = 1, progress: Float = 1f): Modifier =
    LocalArtStyleSpec.current.underline(this, color, width, amplitude, seed, progress)

private fun Modifier.doodleSquiggleUnderline(color: Color, width: Dp, amplitude: Dp, seed: Int, progress: Float): Modifier =
    this.drawBehind {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f) return@drawBehind
        val amp = with(this) { amplitude.toPx() }.coerceAtMost(h / 2f)
        val path = Path()
        val steps = 40
        for (i in 0..steps) {
            val t = i.toFloat() / steps
            if (t > progress) break
            val x = w * t
            val y = h / 2f + amp * sin(2.0 * PI * (1.5f * t + noise(3, seed))).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(path, color, style = Stroke(with(this) { width.toPx() }, cap = StrokeCap.Round))
    }

/**
 * 一个转圈 loading：任务运行中、设置刷新中用它代替 Material 的转圈。
 * 按当前 [ArtStyleSpec] 分发：涂鸦是慢速手绘转圈（两段断续弧、略随机大小）；国风是简洁的一笔墨弧（干净的圆环 + 一段弧）。
 */
@Composable
fun DoodleSpinner(modifier: Modifier = Modifier, color: Color = DoodleTheme.colors.ink, size: Dp = 16.dp, strokeWidth: Dp = 1.6.dp) {
    LocalArtStyleSpec.current.spinner(modifier, color, size, strokeWidth)
}

@Composable
private fun DoodleSketchSpinner(modifier: Modifier, color: Color, size: Dp, strokeWidth: Dp) {
    val transition = rememberInfiniteTransition(label = "doodle-spinner")
    val angle by transition.animateFloat(0f, 360f, infiniteRepeatable(tween(1600, easing = LinearEasing), RepeatMode.Restart), label = "angle")
    val scale = remember { 0.9f + 0.2f * noise(21, (size.value * 10).toInt()) }
    androidx.compose.foundation.Canvas(modifier.size(size)) {
        val stroke = strokeWidth.toPx()
        val r = (this.size.minDimension - stroke) / 2f * scale
        val start = angle
        // 两段不等长的弧，中间的缺口一大一小，看着像随手画的。
        drawArc(color, startAngle = start, sweepAngle = 150f, useCenter = false, style = Stroke(stroke, cap = StrokeCap.Round), topLeft = Offset(center.x - r, center.y - r), size = Size(r * 2, r * 2))
        drawArc(color.copy(alpha = color.alpha * 0.45f), startAngle = start + 190f, sweepAngle = 95f, useCenter = false, style = Stroke(stroke, cap = StrokeCap.Round), topLeft = Offset(center.x - r, center.y - r), size = Size(r * 2, r * 2))
    }
}

/**
 * 时尚涂鸦的完整主题实现：原来的色板、Material 配色、皮肤色、手绘形状、双笔描边、马克笔高亮、
 * 手绘分隔线/下划线、手绘转圈、涂鸦体默认字体和 doodle_* 图标解析都在这里，不靠别的主题兜底。
 */
internal object DoodleArtStyleSpec : ArtStyleSpec {
    override val artStyle = ArtStyle.Doodle
    override val defaultFont = DoodleDisplay
    override val icons = ArtIconResolver { icon -> icon.res }

    override fun resolve(dark: Boolean): ResolvedArtStyle {
        val zcode = if (dark) DarkZCode else LightZCode
        val scheme = material(dark)
        val doodle = if (dark) DarkDoodle else LightDoodle
        val ink = doodle.ink
        return ResolvedArtStyle(
            spec = this,
            artStyle = artStyle,
            dark = dark,
            zcode = zcode,
            material = scheme,
            skin = doodle,
            nativeSkin = ArtNativeSkin.Doodle(doodle),
            roles = ArtStyleRoles(
                menuBorder = ink.copy(alpha = ink.alpha * 0.55f),
                menuSelectedCheck = scheme.onSurface,
                fieldBorderIdle = doodle.inkSoft,
                fieldBorderFocused = doodle.ink,
                checkboxCheckedFill = doodle.ink,
                checkboxUncheckedFill = scheme.background,
                checkboxCheckedBorder = doodle.ink,
                checkboxUncheckedBorder = doodle.ink,
                checkboxCheckTint = if (doodle.isDark) Color(0xFF1F2A44) else doodle.paper,
                switchTrackOn = doodle.blue,
                switchTrackOff = doodle.inkFaint.copy(alpha = doodle.inkFaint.alpha * 0.45f),
                switchThumb = doodle.paper,
                dockActiveFill = doodle.selectedInk,
                dockActiveStroke = doodle.blue,
                dockActiveEcho = doodle.inkEcho,
                dockActiveText = doodle.ink,
                dockInactiveText = doodle.inkFaint,
                activeTabFill = doodle.highlight,
                activeTabBorder = null,
                activeTabText = scheme.onSurface,
                navDivider = doodle.inkSoft,
                dividerLine = doodle.inkSoft,
                dividerAccent = doodle.red,
            ),
            selectionColors = TextSelectionColors(
                handleColor = zcode.iconBlue,
                backgroundColor = zcode.iconBlue.copy(alpha = if (dark) 0.30f else 0.22f),
            ),
            navigationBarScrim = if (dark) Color(0x801B1B1B) else Color(0xE6FFFFFF),
        )
    }

    override fun shape(radius: Dp, seed: Int, wobble: Dp): Shape = sketchShape(radius, seed, wobble)
    override fun circle(seed: Int, wobble: Dp): Shape = sketchCircle(seed, wobble)
    override fun roleShape(radius: Dp, fallback: Shape): Shape = fallback
    override fun border(modifier: Modifier, shape: Shape, color: Color, width: Dp, echo: Color?, seed: Int): Modifier =
        modifier.doodleSketchBorder(shape, color, width, echo, seed)
    override fun frame(modifier: Modifier, radius: Dp, color: Color, width: Dp, echo: Color?, seed: Int): Modifier =
        modifier.doodleSketchFrame(radius, color, width, echo, seed)
    override fun highlight(modifier: Modifier, color: Color, seed: Int, radius: Dp): Modifier =
        modifier.doodleMarkerHighlight(color, seed, radius)
    override fun selectionHighlight(modifier: Modifier, color: Color, seed: Int, corner: Dp): Modifier =
        modifier.doodleMarkerHighlight(color, seed, 6.dp)
    override fun underline(modifier: Modifier, color: Color, width: Dp, amplitude: Dp, seed: Int, progress: Float): Modifier =
        modifier.doodleSquiggleUnderline(color, width, amplitude, seed, progress)

    override fun drawVerticalDivider(scope: DrawScope, resolved: ResolvedArtStyle, color: Color) {
        with(scope) {
            val wavelength = 26.dp.toPx()
            val amplitude = 0.7.dp.toPx()
            val steps = max(8, (size.height / (wavelength / 8)).toInt())
            val path = Path()
            for (i in 0..steps) {
                val t = i.toFloat() / steps
                val y = size.height * t
                val x = size.width / 2f + amplitude * sin(2.0 * PI * y / wavelength).toFloat()
                if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
            }
            drawPath(path, color, style = Stroke(1.1.dp.toPx(), cap = StrokeCap.Round))
        }
    }

    override fun drawHorizontalDivider(scope: DrawScope, resolved: ResolvedArtStyle, color: Color) {
        with(scope) {
            val wavelength = 26.dp.toPx()
            val amplitude = 0.7.dp.toPx()
            val steps = max(8, (size.width / (wavelength / 8)).toInt())
            val path = Path()
            for (i in 0..steps) {
                val t = i.toFloat() / steps
                val x = size.width * t
                val y = size.height / 2f + amplitude * sin(2.0 * PI * x / wavelength).toFloat()
                if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
            }
            drawPath(path, color, style = Stroke(1.1.dp.toPx(), cap = StrokeCap.Round))
        }
    }

    override val spinner: @Composable (Modifier, Color, Dp, Dp) -> Unit = { modifier, color, size, strokeWidth ->
        DoodleSketchSpinner(modifier, color, size, strokeWidth)
    }

    override val progressIndicator: @Composable (Modifier, Color, Dp, Dp) -> Unit = { modifier, color, size, strokeWidth ->
        CircularProgressIndicator(modifier.size(size), strokeWidth = strokeWidth, color = color)
    }
}

/** 在一块区域里画一个小圆点（状态标记）。 */
fun DrawScope.dot(color: Color, radius: Float, center: Offset = Offset(size.width / 2f, size.height / 2f)) {
    drawCircle(color, radius, center)
}
