package com.tangzhuo.zcode.ui.theme

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.ui.icons.watercolor
import androidx.compose.ui.draw.shadow
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/**
 * 水彩极简的独立色板（1.7.7）：纸白留白为底，水彩只做关键承托，墨线负责识别。
 *
 * 浅色是暖纸白 + 深墨 + 低饱和水彩；深色是墨蓝灰 + 米白 + 较亮的水彩亮边，两套分别调，不是反色。
 * 水蓝只给新建、发送、主按钮和焦点；嫩叶绿、暖黄、杏粉、玫粉、淡紫只做有限的语义色和晕染，不抢主行动。
 * 色值以 `design-system/水彩极简.md` 的候选为起点，按 `ArtStylePaletteTest` / `WatercolorPaletteTest` 里的对比度实测
 * 调过：正文 ≥ 4.5:1，功能性非正文（墨线、图标、状态、图表）≥ 3:1；[hairline] 是纯装饰线，不单独承担可交互边界。
 */
@Immutable
data class WatercolorColors(
    val dark: Boolean,
    // 纸面：页面、卡片、面板和几层承托
    val paper: Color,
    val paperRaised: Color,
    val panel: Color,
    val paperWash: Color,
    val paperWashStrong: Color,
    val paperDeep: Color,
    // 墨与线
    /** 正文和主要墨线。 */
    val ink: Color,
    /** 次要文字、淡墨。 */
    val inkMuted: Color,
    /** 更淡的说明字、占位字（≥ 3:1，不用于正文）。 */
    val inkFaint: Color,
    /** 干净墨线：卡片、输入框、菜单等控件的边界（≥ 3:1）。 */
    val line: Color,
    /** 装饰性细线（分隔线、弱边），不单独承担可交互边界的唯一提示。 */
    val hairline: Color,
    // 水蓝：新建、发送、主按钮、焦点
    /** 开关轨道用的水蓝（浅色底上够 3:1 的行动面）。 */
    val waterBlue: Color,
    /** 浅底上的水蓝文字和图标；也是 Material 的 primary。 */
    val waterBlueInk: Color,
    /** 水蓝晕染承托（提问卡、焦点承托）。 */
    val waterBlueWash: Color,
    /** 水蓝行动面（[waterBlue]）上的内容：浅色是白，深色底上的行动面较深、配米白。 */
    val onWaterBlue: Color,
    /** 把水蓝字色（[waterBlueInk]）当底色用（勾选框、开关轨道、Material primary）时上面的内容：浅色是白字，深色下它是亮色、要配深字。 */
    val onWaterBlueInk: Color,
    /**
     * 主按钮贴图的面（量自落地的素材：浅色 (205,228,243)、深色 (186,212,233)——深色的主按钮也是一支浅水蓝，不是深底）。
     * 只给测试和文档当参照，画的时候用的是贴图本身。
     */
    val buttonPrimaryFace: Color,
    /** 主按钮贴图上面的字：浅深两张都是浅水蓝面，都用深墨字。 */
    val buttonPrimaryText: Color,
    // 嫩叶绿：项目、文件、成功
    val leaf: Color,
    val leafWash: Color,
    // 暖黄：工作流、提醒
    val amber: Color,
    val amberWash: Color,
    // 珊瑚：危险
    /** 危险按钮贴图的面（量自落地的素材：浅色 (245,142,131)、深色 (241,125,117)）。只给测试和文档当参照。 */
    val buttonDangerFace: Color,
    /** 次按钮贴图的面（量自落地的素材：浅色 (239,239,236) 是浅面、深色 (53,66,73) 是深面）。只给测试和文档当参照。 */
    val buttonSecondaryFace: Color,
    /** 浅底上的危险文字（也是 Material 的 error）。 */
    val coralInk: Color,
    /** 把危险文字色当底色用（Material 的 error）时上面的内容：浅色白字，深色下它是亮色、要配深字。 */
    val onCoralInk: Color,
    val coralWash: Color,
    /** 危险按钮贴图上面的字：浅深两张都是珊瑚面，都用深字。 */
    val buttonDangerText: Color,
    // 玫粉：对话
    val rose: Color,
    val roseWash: Color,
    // 淡紫：插件、空闲任务
    val violet: Color,
    val violetWash: Color,
    // 五色晕染的平涂色：和 watercolor_accent_* 贴图同一组色相，用在没有贴图的选中底上
    val accentBlue: Color,
    val accentGreen: Color,
    val accentYellow: Color,
    val accentPink: Color,
    val accentPurple: Color,
    // 交互层次与容器
    /** 按下时盖上去的一层（带不透明度）。 */
    val hover: Color,
    /** 选中行 / 选中按钮的底（带不透明度）。 */
    val selected: Color,
    val menu: Color,
    val menuHover: Color,
    val toast: Color,
    val tooltip: Color,
    val tooltipForeground: Color,
    val tab: Color,
    val tabActive: Color,
    val tag: Color,
    /** 图表的五个分段色（卡片底上 ≥ 3:1）。 */
    val chart1: Color,
    val chart2: Color,
    val chart3: Color,
    val chart4: Color,
    val chart5: Color,
    val terminal: Color,
) {
    /** 某一种晕染的平涂色。 */
    fun accentColor(accent: ArtAccent): Color = when (accent) {
        ArtAccent.Blue -> accentBlue
        ArtAccent.Green -> accentGreen
        ArtAccent.Yellow -> accentYellow
        ArtAccent.Pink -> accentPink
        ArtAccent.Purple -> accentPurple
    }

    /** 某一种晕染当「淡底」用时的颜色（带不透明度，压在纸面上）。 */
    fun accentWash(accent: ArtAccent): Color = accentColor(accent).copy(alpha = if (dark) 0.26f else 0.22f)
}

private fun hex(value: Long) = Color(value.toInt())
private fun rgba(value: Long, alpha: Float) = Color(value.toInt()).copy(alpha = alpha)

internal val LightWatercolor = WatercolorColors(
    dark = false,
    paper = hex(0xFFFBFAF6),
    paperRaised = hex(0xFFFFFFFF),
    panel = hex(0xFFF7F6F1),
    paperWash = hex(0xFFF1F7FA),
    paperWashStrong = hex(0xFFE8F0F4),
    paperDeep = hex(0xFFDCEEF7),
    ink = hex(0xFF24323A),
    inkMuted = hex(0xFF5E6C72),
    inkFaint = hex(0xFF768991),
    line = hex(0xFF71858D),
    hairline = hex(0xFFCBD8DC),
    waterBlue = hex(0xFF4F8FB9),
    waterBlueInk = hex(0xFF2F6A90),
    waterBlueWash = hex(0xFFDCEEF7),
    onWaterBlue = hex(0xFFFFFFFF),
    onWaterBlueInk = hex(0xFFFFFFFF),
    buttonPrimaryFace = hex(0xFFCDE4F3),
    buttonPrimaryText = hex(0xFF12232B),
    leaf = hex(0xFF4B7444),
    leafWash = hex(0xFFE4EFE0),
    amber = hex(0xFF8F621E),
    amberWash = hex(0xFFF7EBD4),
    buttonDangerFace = hex(0xFFF58E83),
    buttonSecondaryFace = hex(0xFFEFEFEC),
    coralInk = hex(0xFF9C4A43),
    onCoralInk = hex(0xFFFFFFFF),
    coralWash = hex(0xFFF7E1DD),
    buttonDangerText = hex(0xFF3A1714),
    rose = hex(0xFFA5474F),
    roseWash = hex(0xFFF9E6E7),
    violet = hex(0xFF6C5AA6),
    violetWash = hex(0xFFEEEBF7),
    accentBlue = hex(0xFF4F8FB9),
    accentGreen = hex(0xFF7FB069),
    accentYellow = hex(0xFFE3B04B),
    accentPink = hex(0xFFE8A09A),
    accentPurple = hex(0xFFA99BD1),
    hover = rgba(0xFF24323A, 0.06f),
    selected = rgba(0xFF2F6A90, 0.14f),
    menu = hex(0xFFFFFFFF),
    menuHover = hex(0xFFE8F0F4),
    toast = hex(0xFFFFFFFF),
    tooltip = hex(0xFF24323A),
    tooltipForeground = hex(0xFFFBFAF6),
    tab = hex(0xFFF1F7FA),
    tabActive = hex(0xFFFFFFFF),
    tag = hex(0xFFE8F0F4),
    chart1 = hex(0xFF3D7FA6),
    chart2 = hex(0xFF4F8A45),
    chart3 = hex(0xFFB07A1E),
    chart4 = hex(0xFFC9616B),
    chart5 = hex(0xFF7A66B0),
    terminal = hex(0xFF1C2931),
)

internal val DarkWatercolor = WatercolorColors(
    dark = true,
    paper = hex(0xFF172229),
    paperRaised = hex(0xFF213038),
    panel = hex(0xFF1B2830),
    paperWash = hex(0xFF283C47),
    paperWashStrong = hex(0xFF304854),
    paperDeep = hex(0xFF365466),
    ink = hex(0xFFF1F0E9),
    inkMuted = hex(0xFFBBC7CB),
    inkFaint = hex(0xFF93A9B3),
    line = hex(0xFF90A6B1),
    hairline = hex(0xFF4C6068),
    waterBlue = hex(0xFF9CCDE8),
    waterBlueInk = hex(0xFF9CCDE8),
    waterBlueWash = hex(0xFF24465A),
    onWaterBlue = hex(0xFFF4F7F8),
    onWaterBlueInk = hex(0xFF172229),
    buttonPrimaryFace = hex(0xFFBAD4E9),
    buttonPrimaryText = hex(0xFF12232B),
    leaf = hex(0xFFA8CF9D),
    leafWash = hex(0xFF24382A),
    amber = hex(0xFFE2BD7C),
    amberWash = hex(0xFF3A3122),
    buttonDangerFace = hex(0xFFF17D75),
    buttonSecondaryFace = hex(0xFF354249),
    coralInk = hex(0xFFE3A19A),
    onCoralInk = hex(0xFF2B1714),
    coralWash = hex(0xFF3C2724),
    buttonDangerText = hex(0xFF2B1714),
    rose = hex(0xFFE3A3AA),
    roseWash = hex(0xFF3D272C),
    violet = hex(0xFFB9ACE0),
    violetWash = hex(0xFF2E2A44),
    accentBlue = hex(0xFF9CCDE8),
    accentGreen = hex(0xFFA8CF9D),
    accentYellow = hex(0xFFE2BD7C),
    accentPink = hex(0xFFE8B4B0),
    accentPurple = hex(0xFFB9ACE0),
    hover = rgba(0xFFF1F0E9, 0.08f),
    selected = rgba(0xFF9CCDE8, 0.20f),
    menu = hex(0xFF213038),
    menuHover = hex(0xFF304854),
    toast = hex(0xFF213038),
    tooltip = hex(0xFF314956),
    tooltipForeground = hex(0xFFF1F0E9),
    tab = hex(0xFF283C47),
    tabActive = hex(0xFF213038),
    tag = hex(0xFF304854),
    chart1 = hex(0xFF9CCDE8),
    chart2 = hex(0xFFA8CF9D),
    chart3 = hex(0xFFE2BD7C),
    chart4 = hex(0xFFE8B4B0),
    chart5 = hex(0xFFB9ACE0),
    terminal = hex(0xFF0E161B),
)

internal fun watercolorColors(dark: Boolean): WatercolorColors = if (dark) DarkWatercolor else LightWatercolor

/** 同一套水彩 token 派生 ZCodeColors，避免两套色表漂移。 */
internal fun watercolorZCodeColors(dark: Boolean): ZCodeColors {
    val c = watercolorColors(dark)
    return ZCodeColors(
        brand = c.waterBlueInk,
        accent = c.waterBlueWash,
        accentForeground = c.waterBlueInk,
        surface = c.paperWash,
        surfaceHover = c.paperWashStrong,
        hover = c.hover,
        selected = c.selected,
        userMessageBubble = c.paperWash,
        panel = c.panel,
        card = c.paperRaised,
        tab = c.tab,
        tabActive = c.tabActive,
        tag = c.tag,
        menu = c.menu,
        menuHover = c.menuHover,
        tooltip = c.tooltip,
        tooltipForeground = c.tooltipForeground,
        usageChart1 = c.chart1,
        usageChart2 = c.chart2,
        usageChart3 = c.chart3,
        usageChart4 = c.chart4,
        usageChart5 = c.chart5,
        toast = c.toast,
        foregroundSubtle = c.inkMuted,
        foregroundSubtlest = c.inkFaint,
        borderHover = c.line,
        success = c.leaf,
        successForeground = if (dark) c.paper else Color(0xFFFFFFFF),
        successSurface = c.leafWash,
        successSurfaceForeground = c.leaf,
        warning = c.amber,
        warningForeground = if (dark) c.paper else Color(0xFFFFFFFF),
        warningSurface = c.amberWash,
        warningSurfaceForeground = c.amber,
        destructiveSurface = c.coralWash,
        destructiveSurfaceForeground = c.coralInk,
        interactionConfirmationSurface = c.leafWash,
        interactionConfirmationForeground = c.leaf,
        interactionAskSurface = c.waterBlueWash,
        interactionAskForeground = c.waterBlueInk,
        idleTask = c.violet,
        idleTaskSurface = c.violetWash,
        markdownInlineCode = c.paperWashStrong,
        iconBlue = c.waterBlueInk,
        iconPurple = c.violet,
        terminal = c.terminal,
        // 提及标签按类别各一种水彩：文件嫩叶绿、技能暖黄、命令淡墨、子代理淡紫、会话玫粉、插件水蓝
        fileNode = c.leaf,
        fileNodeBackground = c.leafWash,
        skillNode = c.amber,
        skillNodeBackground = c.amberWash,
        commandNode = c.inkMuted,
        commandNodeBackground = c.paperWashStrong,
        subagentNode = c.violet,
        subagentNodeBackground = c.violetWash,
        sessionNode = c.rose,
        sessionNodeBackground = c.roseWash,
        pluginNode = c.waterBlueInk,
        pluginNodeBackground = c.waterBlueWash,
        dark = c.dark,
    )
}

/** 同一套水彩 token 派生 Material ColorScheme。 */
internal fun watercolorMaterial(dark: Boolean): ColorScheme {
    val c = watercolorColors(dark)
    val builder = if (dark) {
        darkColorScheme(
            primary = c.waterBlueInk,
            onPrimary = c.onWaterBlueInk,
            secondary = c.leaf,
            onSecondary = c.paper,
            tertiary = c.amber,
            onTertiary = c.paper,
            background = c.paper,
            onBackground = c.ink,
            surface = c.paperRaised,
            onSurface = c.ink,
            error = c.coralInk,
            onError = c.onCoralInk,
        )
    } else {
        lightColorScheme(
            primary = c.waterBlueInk,
            onPrimary = c.onWaterBlueInk,
            secondary = c.leaf,
            onSecondary = c.onWaterBlue,
            tertiary = c.amber,
            onTertiary = c.onWaterBlue,
            background = c.paper,
            onBackground = c.ink,
            surface = c.paperRaised,
            onSurface = c.ink,
            error = c.coralInk,
            onError = c.onCoralInk,
        )
    }
    return builder.copy(
        primaryContainer = c.waterBlueWash,
        onPrimaryContainer = c.waterBlueInk,
        secondaryContainer = c.leafWash,
        onSecondaryContainer = c.leaf,
        tertiaryContainer = c.amberWash,
        onTertiaryContainer = c.amber,
        errorContainer = c.coralWash,
        onErrorContainer = c.coralInk,
        surfaceVariant = c.paperWash,
        onSurfaceVariant = c.inkMuted,
        outline = c.line,
        outlineVariant = c.hairline,
        inverseSurface = c.ink,
        inverseOnSurface = c.paper,
        surfaceTint = Color.Transparent,
        surfaceBright = if (dark) c.paperWashStrong else c.paperRaised,
        surfaceDim = c.paper,
        surfaceContainerLowest = if (dark) hex(0xFF101A20) else c.paperRaised,
        surfaceContainerLow = c.panel,
        surfaceContainer = c.paperWash,
        surfaceContainerHigh = c.paperWashStrong,
        surfaceContainerHighest = c.paperDeep,
    )
}

/**
 * 把旧的 DoodleColors 语义槽位映射到水彩 token，让还没接入角色 API 的旧页面也跟着换色：
 * ink→墨、paper→卡片纸面、blue→水蓝、red→珊瑚、yellow→暖黄、green→嫩叶绿、highlight→水蓝晕染、selectedInk→选中底。
 * 深色下 paper 取深色卡片：旧页面拿它当「反白字」压在 blue（深色下是亮水蓝）上仍然够亮。
 */
internal fun watercolorDoodleColors(dark: Boolean): DoodleColors {
    val c = watercolorColors(dark)
    return DoodleColors(
        ink = c.ink,
        inkEcho = c.ink.copy(alpha = if (dark) 0.22f else 0.18f),
        inkSoft = c.line,
        inkFaint = c.inkMuted,
        paper = c.paperRaised,
        blue = c.waterBlueInk,
        red = c.coralInk,
        yellow = c.amber,
        green = c.leaf,
        highlight = c.waterBlueInk.copy(alpha = if (dark) 0.30f else 0.18f),
        selectedInk = c.waterBlueInk.copy(alpha = if (dark) 0.26f else 0.12f),
    )
}

// ── 形状 ───────────────────────────────────────────────────────────────────

/**
 * 水彩盒子圆角：尊重调用方给的 [radius]（夹到半短边），四角做极轻微确定性角差。
 * 不设 4dp 上限——表面外框贴图自带约 20–30dp 的圆角与晕染，小圆角盒会把素材外圆角和晕染裁成方角。
 */
internal fun watercolorCornerRadii(radiusPx: Float, width: Float, height: Float, seed: Int): FloatArray {
    if (width <= 0f || height <= 0f) return floatArrayOf(0f, 0f, 0f, 0f)
    val limit = min(width, height) / 2f
    val base = radiusPx.coerceIn(0f, limit)
    return floatArrayOf(
        (base * (0.92f + 0.16f * noise(11, seed))).coerceIn(0f, limit),
        (base * (0.92f + 0.16f * noise(12, seed))).coerceIn(0f, limit),
        (base * (0.92f + 0.16f * noise(13, seed))).coerceIn(0f, limit),
        (base * (0.92f + 0.16f * noise(14, seed))).coerceIn(0f, limit),
    )
}

internal fun watercolorBoxShape(radius: Dp, seed: Int): Shape = object : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val r = watercolorCornerRadii(with(density) { radius.toPx() }, size.width, size.height, seed)
        if (r.isEmpty()) return Outline.Rectangle(Rect(0f, 0f, size.width, size.height))
        return Outline.Rounded(
            RoundRect(
                rect = Rect(0f, 0f, size.width, size.height),
                topLeft = CornerRadius(r[0]),
                topRight = CornerRadius(r[1]),
                bottomRight = CornerRadius(r[2]),
                bottomLeft = CornerRadius(r[3]),
            ),
        )
    }
}

/** 水彩斑点圆：内部按椭圆双轴铺满整个区域，非方形也不会缩成中心小圆点。 */
internal class WatercolorBlobShape(val seed: Int) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        if (size.width <= 0f || size.height <= 0f) return Outline.Rectangle(Rect(0f, 0f, size.width, size.height))
        return watercolorBlobOutline(size, seed)
    }
}

// ── loading / progress ─────────────────────────────────────────────────────

/**
 * 水彩环 loading（蓝绿黄水彩环）：环匀速转动并轻微呼吸。
 * 贴图未就绪 / 解码失败时画 [color] 的圆环 + 旋转弧兜底，绝不出现空白 loading。
 * Paint 在 drawWithCache 缓存块建一次；逐帧只用 drawArtStretch 直接画，不分配网格或 FloatArray。
 */
@Composable
private fun WatercolorRingSpinner(modifier: Modifier, color: Color, size: Dp, strokeWidth: Dp) {
    val transition = rememberInfiniteTransition(label = "watercolor-spinner")
    val angle by transition.animateFloat(0f, 360f, infiniteRepeatable(tween(1400, easing = LinearEasing), RepeatMode.Restart), label = "angle")
    val breath by transition.animateFloat(0f, 1f, infiniteRepeatable(tween(700, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "breath")
    Box(
        modifier.size(size).drawWithCache {
            ArtTextureStore.revision.intValue
            val paint = artTexturePaint()
            onDrawBehind {
                val texture = ArtTextureStore.get(WatercolorTextureId.Loading.res(isDark = false))
                if (texture != null) {
                    val side = this.size.minDimension * (0.9f + 0.1f * breath)
                    rotate(angle, pivot = center) {
                        drawArtStretch(texture, center.x - side / 2f, center.y - side / 2f, side, side, paint, alpha = 0.65f + 0.35f * breath)
                    }
                } else {
                    val strokePx = strokeWidth.toPx().coerceAtLeast(1f)
                    val r = (this.size.minDimension - strokePx) / 2f
                    if (r > 0f) {
                        val track = Stroke(strokePx, cap = StrokeCap.Round)
                        drawCircle(color.copy(alpha = color.alpha * 0.18f), radius = r, center = center, style = track)
                        drawArc(
                            color = color,
                            startAngle = angle,
                            sweepAngle = 250f,
                            useCenter = false,
                            style = track,
                            topLeft = Offset(center.x - r, center.y - r),
                            size = Size(r * 2f, r * 2f),
                        )
                    }
                }
            }
        },
    )
}

/** 线性进度确定段 / 不定段的绘制区间 [left, right]（目标宽度坐标）；null 表示宽度为 0 不画。纯函数，JVM 可测。 */
internal fun linearProgressSegment(progress: Float?, width: Float, indeterminatePhase: Float = 0f): FloatArray? {
    if (width <= 0f) return null
    if (progress != null) {
        val fill = (width * progress.coerceIn(0f, 1f)).coerceIn(0f, width)
        return if (fill > 0f) floatArrayOf(0f, fill) else null
    }
    val segW = width * 0.35f
    val start = (width + segW) * indeterminatePhase.coerceIn(0f, 1f) - segW
    val left = start.coerceIn(0f, width)
    val right = (start + segW).coerceIn(0f, width)
    return if (right > left) floatArrayOf(left, right) else null
}

@Composable
private fun WatercolorLinearProgress(modifier: Modifier, progress: Float?, color: Color) {
    val track = LocalResolvedArtStyle.current.roles.progressTrack
    val transition = rememberInfiniteTransition(label = "watercolor-linear")
    val phase by transition.animateFloat(0f, 1f, infiniteRepeatable(tween(1200, easing = LinearEasing), RepeatMode.Restart), label = "phase")
    Box(
        modifier.drawWithCache {
            onDrawBehind {
                val radius = size.height.coerceAtLeast(0f) / 2f
                if (radius <= 0f || size.width <= 0f) return@onDrawBehind
                drawRoundRect(track, topLeft = Offset.Zero, size = size, cornerRadius = CornerRadius(radius, radius))
                val seg = linearProgressSegment(progress, size.width, phase)
                if (seg != null) {
                    val segW = seg[1] - seg[0]
                    val r = min(radius, segW / 2f)
                    drawRoundRect(color, topLeft = Offset(seg[0], 0f), size = Size(segW, size.height), cornerRadius = CornerRadius(r, r))
                }
            }
        },
    )
}

@Composable
private fun WatercolorDeterminateRing(modifier: Modifier, progress: Float, color: Color, strokeWidth: Dp) {
    val track = LocalResolvedArtStyle.current.roles.progressTrack
    Box(
        modifier.drawWithCache {
            val sw = strokeWidth.toPx()
            val style = Stroke(sw, cap = StrokeCap.Round)
            val r = (size.minDimension - sw) / 2f
            onDrawBehind {
                if (r <= 0f) return@onDrawBehind
                drawCircle(track, radius = r, center = center, style = style)
                drawArc(
                    color = color,
                    startAngle = -90f,
                    sweepAngle = 360f * progress.coerceIn(0f, 1f),
                    useCenter = false,
                    topLeft = Offset(center.x - r, center.y - r),
                    size = Size(r * 2f, r * 2f),
                    style = style,
                )
            }
        },
    )
}

/**
 * 水彩极简的完整主题实现：纸白 / 墨蓝灰两套 token、角色色、小圆角盒子 + 斑点圆、LibTV 贴图表面（带完整兜底）、
 * 水彩环 loading、线性与确定进度、系统字体默认和 watercolor_* 图标解析。
 * 无状态单例：不保存 `currentDark`，所有浅深由参数显式传入，可多实例/多主题并存而不串色。
 */
internal object WatercolorArtStyleSpec : ArtStyleSpec {
    override val artStyle = ArtStyle.Watercolor
    override val defaultFont = FontFamily.Default
    override val icons = ArtIconResolver { icon -> icon.watercolor().res }

    override fun resolve(dark: Boolean): ResolvedArtStyle {
        val c = watercolorColors(dark)
        val zcode = watercolorZCodeColors(dark)
        val scheme = watercolorMaterial(dark)
        val skin = watercolorDoodleColors(dark)
        return ResolvedArtStyle(
            spec = this,
            artStyle = artStyle,
            dark = dark,
            zcode = zcode,
            material = scheme,
            skin = skin,
            nativeSkin = ArtNativeSkin.Watercolor(c),
            roles = ArtStyleRoles(
                menuBorder = c.line,
                menuSelectedCheck = c.waterBlueInk,
                fieldBorderIdle = c.line,
                fieldBorderFocused = c.waterBlueInk,
                checkboxCheckedFill = c.waterBlueInk,
                checkboxUncheckedFill = c.paperRaised,
                checkboxCheckedBorder = c.waterBlueInk,
                checkboxUncheckedBorder = c.line,
                checkboxCheckTint = c.onWaterBlueInk,
                switchTrackOn = if (dark) c.waterBlueInk else c.waterBlue,
                switchTrackOff = c.line,
                switchThumb = if (dark) c.onWaterBlueInk else c.onWaterBlue,
                progressTrack = c.paperDeep,
                rowSeparator = c.hairline,
                dockActiveFill = Color.Transparent,
                dockActiveStroke = c.ink,
                dockActiveEcho = null,
                dockActiveText = c.waterBlueInk,
                dockInactiveText = c.inkMuted,
                activeTabFill = c.waterBlueWash,
                activeTabBorder = null,
                activeTabText = c.waterBlueInk,
                navDivider = c.hairline,
            ),
            selectionColors = TextSelectionColors(
                handleColor = c.waterBlueInk,
                backgroundColor = c.waterBlueInk.copy(alpha = if (dark) 0.30f else 0.22f),
            ),
            navigationBarScrim = if (dark) rgba(0xFF172229, 0.50f) else rgba(0xFFFBFAF6, 0.90f),
        )
    }

    override fun shape(radius: Dp, seed: Int, wobble: Dp): Shape = watercolorBoxShape(radius, seed)
    override fun circle(seed: Int, wobble: Dp): Shape = WatercolorBlobShape(seed)

    /** 角色形状：`CircleShape`（圆或胶囊语义）在正方形上给水彩斑点圆，在非方形（进度条、胶囊 chip）上保留胶囊；其余给水彩圆角盒。 */
    override fun roleShape(radius: Dp, fallback: Shape): Shape {
        val isCircle = fallback === CircleShape
        val blob = WatercolorBlobShape(seed = 7)
        val box = watercolorBoxShape(radius, seed = 3)
        return object : Shape {
            override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline =
                when {
                    isCircle && watercolorRoleShapeIsBlob(true, size.width, size.height) -> blob.createOutline(size, layoutDirection, density)
                    isCircle -> fallback.createOutline(size, layoutDirection, density)
                    else -> box.createOutline(size, layoutDirection, density)
                }
        }
    }

    override fun border(modifier: Modifier, shape: Shape, color: Color, width: Dp, echo: Color?, seed: Int, dark: Boolean): Modifier {
        if (shape is WatercolorBlobShape) {
            val accent = watercolorDockAccent(shape.seed)
            val colors = watercolorColors(dark)
            return modifier.watercolorDockWash(shape, accent, colors.accentWash(accent), color)
        }
        return modifier.watercolorInkBorder(shape, color, width, echo)
    }

    override fun highlight(modifier: Modifier, color: Color, seed: Int, radius: Dp): Modifier =
        modifier.drawWithCache {
            val r = min(radius.toPx(), min(size.width, size.height) / 2f).coerceAtLeast(0f)
            val cr = CornerRadius(r, r)
            onDrawBehind { drawRoundRect(color, topLeft = Offset.Zero, size = size, cornerRadius = cr) }
        }

    override fun selectionHighlight(modifier: Modifier, color: Color, seed: Int, corner: Dp): Modifier =
        modifier.watercolorUnderline(ArtAccent.Blue, fallbackColor = Color(0xFF4F8FB9))

    override fun verticalRule(modifier: Modifier, color: Color, dark: Boolean): Modifier = watercolorRule(modifier, vertical = true, fallbackColor = color, dark = dark)

    override fun horizontalRule(modifier: Modifier, color: Color, dark: Boolean): Modifier = watercolorRule(modifier, vertical = false, fallbackColor = color, dark = dark)

    private fun watercolorRule(modifier: Modifier, vertical: Boolean, fallbackColor: Color, dark: Boolean): Modifier = modifier.drawWithCache {
        ArtTextureStore.revision.intValue
        val texture = ArtTextureStore.get(WatercolorTextureId.Divider.res(isDark = dark))
        val paint = artTexturePaint()
        val fallbackStroke = 1.2.dp.toPx()
        if (texture == null) {
            onDrawBehind {
                if (vertical) drawLine(fallbackColor, Offset(size.width / 2f, 0f), Offset(size.width / 2f, size.height), strokeWidth = fallbackStroke)
                else drawLine(fallbackColor, Offset(0f, size.height / 2f), Offset(size.width, size.height / 2f), strokeWidth = fallbackStroke)
            }
        } else {
            val t = texture
            val band = min(t.content.height * frameScale(t.metrics), WatercolorSurfaces.RULE_MAX_DP.dp.toPx())
            val cx = size.width / 2f
            val cy = size.height / 2f
            val pivot = Offset(cx, cy)
            if (vertical) {
                val bandLen = size.height
                val g = bandGridForRule(t.metrics, bandLen, band)
                val ox = cx - bandLen / 2f
                val oy = cy - band / 2f
                onDrawBehind {
                    rotate(90f, pivot = pivot) {
                        drawArtGrid(t, g, paint, originX = ox, originY = oy)
                    }
                }
            } else {
                val bandLen = size.width
                val g = bandGridForRule(t.metrics, bandLen, band)
                val ox = 0f
                val oy = cy - band / 2f
                onDrawBehind { drawArtGrid(t, g, paint, originX = ox, originY = oy) }
            }
        }
    }

    private fun bandGridForRule(metrics: ArtTextureMetrics, dstWidth: Float, bandPx: Float): ArtGrid {
        val w = metrics.content.width.toFloat()
        val h = metrics.content.height.coerceAtLeast(1).toFloat()
        return bandGrid(w, h, dstWidth, bandPx, 0.10f * w, 0.16f * w, bandPx / h)
    }

    override fun drawRowDivider(scope: DrawScope, resolved: ResolvedArtStyle, top: Float, heightPx: Float) {
        with(scope) {
            val xs = watercolorRowDividerEndpoints(size.width, min(12.dp.toPx(), size.width * 0.2f))
            drawLine(
                color = watercolorColors(resolved.dark).hairline,
                start = Offset(xs[0], top + heightPx / 2f),
                end = Offset(xs[1], top + heightPx / 2f),
                strokeWidth = heightPx,
            )
        }
    }

    override val spinner: @Composable (Modifier, Color, Dp, Dp) -> Unit = { modifier, color, size, strokeWidth ->
        WatercolorRingSpinner(modifier, color, size, strokeWidth)
    }

    override val progressIndicator: @Composable (Modifier, Color, Dp, Dp) -> Unit = { modifier, color, size, strokeWidth ->
        WatercolorRingSpinner(modifier, color, size, strokeWidth)
    }

    override val linearProgress: @Composable (Modifier, Float?, Color) -> Unit = { modifier, progress, color ->
        WatercolorLinearProgress(modifier, progress, color)
    }

    override val determinateProgress: @Composable (Modifier, Float, Color, Dp, Dp) -> Unit = { modifier, progress, color, _, strokeWidth ->
        WatercolorDeterminateRing(modifier, progress, color, strokeWidth)
    }

    override fun surface(
        modifier: Modifier,
        surface: ArtSurface,
        shape: Shape,
        fill: Color,
        border: Color?,
        borderWidth: Dp,
        echo: Color?,
        state: ArtSurfaceState,
        dark: Boolean,
    ): Modifier {
        val textureId = watercolorSurfaceTexture(surface, state, dark) ?: return modifier
        val surfaceAlpha = watercolorSurfaceAlpha(state.enabled)
        return when (surface) {
            ArtSurface.Card, ArtSurface.Dialog, ArtSurface.Menu, ArtSurface.Input ->
                modifier.watercolorFrame(surface, textureId.res(dark), dark, state, surfaceAlpha)
            ArtSurface.ButtonPrimary, ArtSurface.ButtonSecondary, ArtSurface.ButtonOutline, ArtSurface.ButtonDanger -> {
                val fallback = watercolorFallbackFor(surface, state, dark)
                modifier.watercolorButtonUnderlay(textureId.res(dark), fallback, surfaceAlpha, fallbackCornerRadius = 8.dp)
            }
            ArtSurface.ButtonGhost -> modifier
        }
    }

    override fun surfaceTextColor(surface: ArtSurface, dark: Boolean): Color? = watercolorSurfaceTextColor(surface, dark)

    override fun menuStroke(roles: ArtStyleRoles): BorderStroke = BorderStroke(1.dp, Color.Transparent)

    override fun menuContainerShape(default: Shape, dark: Boolean): Shape = RectangleShape

    override fun menuContainerColor(default: Color, dark: Boolean): Color = Color.Transparent

    override val menuShadowElevation: Dp = 0.dp

    override fun menuContent(modifier: Modifier, dark: Boolean): Modifier =
        modifier
            .shadow(4.dp, RoundedCornerShape(18.dp), clip = false)
            .watercolorMenuFrame(WatercolorTextureId.FrameMenu.res(dark), watercolorFallbackFor(ArtSurface.Menu, ArtSurfaceState.Default, dark), dark)

    override fun divider(modifier: Modifier, color: Color, dark: Boolean): Modifier =
        modifier.watercolorDivider(WatercolorTextureId.Divider.res(dark), fallbackColor = watercolorColors(dark).hairline)

    override fun surfaceTextures(resolved: ResolvedArtStyle): List<Int> = WatercolorSurfaces.allTextures(resolved.dark)
}
