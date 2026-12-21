package com.tangzhuo.zcode.ui.theme

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.ui.icons.ukiyoe

/**
 * 国风简约的独立色板（清雅国风）：
 * 浅色是宣纸 + 墨线 + 朱红/玉绿，深色是墨夜 + 米白 + 明亮朱红/玉绿。
 * 色值取自 `docs/01-参考图与视觉方向.md` 的推荐色板，并为组件补全了浅底、边框、状态和选中层次。
 *
 * 约束：
 * - 正文（正文/说明/按钮文字/状态文字）对比度 ≥ 4.5:1；
 * - 功能性非正文（墨线、图标、选中/状态色、图表）对比度 ≥ 3:1；
 * - [hairline] 是纯装饰分隔线（1.55:1 左右），不单独用来表达可交互边界；控件边界统一走 [line]。
 */
@Immutable
data class UkiyoeColors(
    val dark: Boolean,
    // 宣纸 / 墨夜底色与层次
    val paper: Color,
    val paperRaised: Color,
    val panel: Color,
    val paperWash: Color,
    val paperWashStrong: Color,
    val paperDeep: Color,
    // 文字与墨线
    val ink: Color,
    val inkMuted: Color,
    /** 干净墨线：卡片、输入框、菜单等控件的边界（≥ 3:1）。 */
    val line: Color,
    /** 装饰性细线（分隔线、弱边），不承担可交互边界的唯一提示。 */
    val hairline: Color,
    // 朱红：主行动、当前项、印章
    val cinnabar: Color,
    val onCinnabar: Color,
    val cinnabarWash: Color,
    val cinnabarDeepText: Color,
    // 玉绿：次行动、成功、选中层次
    val jade: Color,
    val onJade: Color,
    val jadeWash: Color,
    // 竹青与金：克制的辅助与点缀
    val bamboo: Color,
    val bambooInk: Color,
    val bambooWash: Color,
    val antiqueGold: Color,
    val goldInk: Color,
    val goldDeepText: Color,
    val goldWash: Color,
    val onGold: Color,
    // 交互层次与容器
    val hover: Color,
    val selected: Color,
    /** 当前导航项 / 标签页的朱砂底（不是整行多选选中色）。 */
    val selectionFill: Color,
    val menu: Color,
    val menuHover: Color,
    val toast: Color,
    val tooltip: Color,
    val tooltipForeground: Color,
    val tab: Color,
    val tabActive: Color,
    val tag: Color,
    // 语义状态
    val error: Color,
    val errorContainer: Color,
    val onErrorContainer: Color,
    val success: Color,
    val successSurface: Color,
    val warning: Color,
    val warningSurface: Color,
    val warningSurfaceForeground: Color,
    val destructiveSurface: Color,
    val destructiveSurfaceForeground: Color,
    val confirmationSurface: Color,
    val confirmationForeground: Color,
    val askSurface: Color,
    val askForeground: Color,
    val idleTask: Color,
    val idleTaskSurface: Color,
    val markdownInlineCode: Color,
    val terminal: Color,
    // 提及标签的补充底色（其余类别复用上面的 jade/bamboo/gold/cinnabar 系）
    val commandWash: Color,
    val pluginInk: Color,
    val pluginWash: Color,
)

private fun hex(value: Long) = Color(value.toInt())

internal val LightUkiyoe = UkiyoeColors(
    dark = false,
    paper = hex(0xFFF4EDDC),
    paperRaised = hex(0xFFFFF9EB),
    panel = hex(0xFFFBF4E5),
    paperWash = hex(0xFFEFE7D5),
    paperWashStrong = hex(0xFFE9DFCB),
    paperDeep = hex(0xFFE1D5BE),
    ink = hex(0xFF171914),
    inkMuted = hex(0xFF5D6155),
    line = hex(0xFF7F7866),
    hairline = hex(0xFFCDBFA6),
    cinnabar = hex(0xFFB63A2D),
    onCinnabar = hex(0xFFFFF9EB),
    cinnabarWash = hex(0xFFF8E4DE),
    cinnabarDeepText = hex(0xFF8E2B21),
    jade = hex(0xFF2F6654),
    onJade = hex(0xFFFFF9EB),
    jadeWash = hex(0xFFDDE9E2),
    bamboo = hex(0xFF66704B),
    bambooInk = hex(0xFF56613D),
    bambooWash = hex(0xFFEEF0E4),
    antiqueGold = hex(0xFFA77B36),
    goldInk = hex(0xFF805A1E),
    goldDeepText = hex(0xFF78500F),
    goldWash = hex(0xFFF2E7D2),
    onGold = hex(0xFF171914),
    hover = hex(0xFFE9DFCB),
    selected = hex(0xFFDDE9E2),
    selectionFill = hex(0xFFF8E4DE),
    menu = hex(0xFFFFF9EB),
    menuHover = hex(0xFFF5EEDF),
    toast = hex(0xFFFFF9EB),
    tooltip = hex(0xFF171914),
    tooltipForeground = hex(0xFFFFF9EB),
    tab = hex(0xFFEFE7D5),
    tabActive = hex(0xFFFFF9EB),
    tag = hex(0xFFEFE7D5),
    error = hex(0xFFB63A2D),
    errorContainer = hex(0xFFF8E4DE),
    onErrorContainer = hex(0xFF8E2B21),
    success = hex(0xFF2F6654),
    successSurface = hex(0xFFDDE9E2),
    warning = hex(0xFF805A1E),
    warningSurface = hex(0xFFF2E7D2),
    warningSurfaceForeground = hex(0xFF78500F),
    destructiveSurface = hex(0xFFF8E4DE),
    destructiveSurfaceForeground = hex(0xFF8E2B21),
    confirmationSurface = hex(0xFFDDE9E2),
    confirmationForeground = hex(0xFF2F6654),
    askSurface = hex(0xFFF8E4DE),
    askForeground = hex(0xFF8E2B21),
    idleTask = hex(0xFF56613D),
    idleTaskSurface = hex(0xFFEEF0E4),
    markdownInlineCode = hex(0xFFECE3D1),
    terminal = hex(0xFF141C18),
    commandWash = hex(0xFFECE7DA),
    pluginInk = hex(0xFF8E4A24),
    pluginWash = hex(0xFFF3E5D8),
)

internal val DarkUkiyoe = UkiyoeColors(
    dark = true,
    paper = hex(0xFF0D1210),
    paperRaised = hex(0xFF18221D),
    panel = hex(0xFF111915),
    paperWash = hex(0xFF1E2A24),
    paperWashStrong = hex(0xFF243029),
    paperDeep = hex(0xFF2A3830),
    ink = hex(0xFFF1E7D0),
    inkMuted = hex(0xFFB8B09D),
    line = hex(0xFF768478),
    hairline = hex(0xFF34423A),
    cinnabar = hex(0xFFE16B56),
    onCinnabar = hex(0xFF0D1210),
    cinnabarWash = hex(0xFF2E1E1A),
    cinnabarDeepText = hex(0xFFE16B56),
    jade = hex(0xFF83B89A),
    onJade = hex(0xFF0D1210),
    jadeWash = hex(0xFF18332A),
    bamboo = hex(0xFF9CAC7E),
    bambooInk = hex(0xFF9CAC7E),
    bambooWash = hex(0xFF202B20),
    antiqueGold = hex(0xFFD3B579),
    goldInk = hex(0xFFD3B579),
    goldDeepText = hex(0xFFD3B579),
    goldWash = hex(0xFF2A251A),
    onGold = hex(0xFF0D1210),
    hover = hex(0xFF223029),
    selected = hex(0xFF18332A),
    selectionFill = hex(0xFF2E1E1A),
    menu = hex(0xFF1E2A24),
    menuHover = hex(0xFF243029),
    toast = hex(0xFF1E2A24),
    tooltip = hex(0xFF243029),
    tooltipForeground = hex(0xFFF1E7D0),
    tab = hex(0xFF131C17),
    tabActive = hex(0xFF243029),
    tag = hex(0xFF243029),
    error = hex(0xFFE16B56),
    errorContainer = hex(0xFF2E1E1A),
    onErrorContainer = hex(0xFFE16B56),
    success = hex(0xFF83B89A),
    successSurface = hex(0xFF18332A),
    warning = hex(0xFFD3B579),
    warningSurface = hex(0xFF2A251A),
    warningSurfaceForeground = hex(0xFFD3B579),
    destructiveSurface = hex(0xFF2E1E1A),
    destructiveSurfaceForeground = hex(0xFFE16B56),
    confirmationSurface = hex(0xFF18332A),
    confirmationForeground = hex(0xFF83B89A),
    askSurface = hex(0xFF2E1E1A),
    askForeground = hex(0xFFE16B56),
    idleTask = hex(0xFF9CAC7E),
    idleTaskSurface = hex(0xFF202B20),
    markdownInlineCode = hex(0xFF243029),
    terminal = hex(0xFF0A0F0D),
    commandWash = hex(0xFF243029),
    pluginInk = hex(0xFFE2B77E),
    pluginWash = hex(0xFF33261B),
)

internal fun ukiyoeColors(dark: Boolean): UkiyoeColors = if (dark) DarkUkiyoe else LightUkiyoe

/**
 * 国风原生 token 放进 CompositionLocal；只在国风简约风格下提供（其它风格为 null）。
 * 共享控件请改读 [LocalResolvedArtStyle] 的 [ArtStyleRoles] / [DoodleColors] 角色，不直接读国风 token。
 * 用可跟踪的 [compositionLocalOf]，浅深/风格切换时只读这些 token 的控件会跟着重组。
 */
val LocalUkiyoeColors = compositionLocalOf<UkiyoeColors?> { null }

/**
 * 旧页面兼容入口：国风简约下返回当前浅深模式的 [UkiyoeColors]；其它风格下返回 [LightUkiyoe] 只为让
 * 旧的 `val ukiyoe = UkiyoeTheme.colors` 赋值不崩（旧代码都用 `if (artStyle != Doodle)` 保护读取）。
 * 新代码和共享控件不要用这个入口，改读 [LocalResolvedArtStyle] 的 [ArtStyleRoles] / [DoodleColors]。
 */
object UkiyoeTheme {
    val colors: UkiyoeColors
        @Composable get() = LocalUkiyoeColors.current ?: LightUkiyoe
}

/** 同一套国风 token 派生 ZCodeColors，避免两套色表漂移。 */
internal fun ukiyoeZCodeColors(dark: Boolean): ZCodeColors {
    val c = ukiyoeColors(dark)
    return ZCodeColors(
        brand = c.cinnabar,
        accent = c.jade,
        accentForeground = c.onJade,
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
        usageChart1 = c.cinnabar,
        usageChart2 = c.jade,
        usageChart3 = c.antiqueGold,
        usageChart4 = c.bamboo,
        usageChart5 = c.inkMuted,
        toast = c.toast,
        foregroundSubtle = c.inkMuted,
        foregroundSubtlest = c.line,
        borderHover = c.line,
        success = c.success,
        successForeground = c.onJade,
        successSurface = c.successSurface,
        successSurfaceForeground = c.jade,
        warning = c.warning,
        warningForeground = c.warning,
        warningSurface = c.warningSurface,
        warningSurfaceForeground = c.warningSurfaceForeground,
        destructiveSurface = c.destructiveSurface,
        destructiveSurfaceForeground = c.destructiveSurfaceForeground,
        interactionConfirmationSurface = c.confirmationSurface,
        interactionConfirmationForeground = c.confirmationForeground,
        interactionAskSurface = c.askSurface,
        interactionAskForeground = c.askForeground,
        idleTask = c.idleTask,
        idleTaskSurface = c.idleTaskSurface,
        markdownInlineCode = c.markdownInlineCode,
        iconBlue = c.jade,
        iconPurple = c.bambooInk,
        terminal = c.terminal,
        fileNode = c.jade,
        fileNodeBackground = c.jadeWash,
        skillNode = c.bambooInk,
        skillNodeBackground = c.bambooWash,
        commandNode = c.inkMuted,
        commandNodeBackground = c.commandWash,
        subagentNode = c.goldInk,
        subagentNodeBackground = c.goldWash,
        sessionNode = c.cinnabar,
        sessionNodeBackground = c.cinnabarWash,
        pluginNode = c.pluginInk,
        pluginNodeBackground = c.pluginWash,
        dark = c.dark,
    )
}

/** 同一套国风 token 派生 Material ColorScheme。 */
internal fun ukiyoeMaterial(dark: Boolean): ColorScheme {
    val c = ukiyoeColors(dark)
    val builder = if (dark) {
        darkColorScheme(
            primary = c.cinnabar,
            onPrimary = c.onCinnabar,
            secondary = c.jade,
            onSecondary = c.onJade,
            tertiary = c.antiqueGold,
            onTertiary = c.onGold,
            background = c.paper,
            onBackground = c.ink,
            surface = c.paperRaised,
            onSurface = c.ink,
            error = c.error,
            onError = c.onCinnabar,
        )
    } else {
        lightColorScheme(
            primary = c.cinnabar,
            onPrimary = c.onCinnabar,
            secondary = c.jade,
            onSecondary = c.onJade,
            tertiary = c.antiqueGold,
            onTertiary = c.onGold,
            background = c.paper,
            onBackground = c.ink,
            surface = c.paperRaised,
            onSurface = c.ink,
            error = c.error,
            onError = c.onCinnabar,
        )
    }
    return builder.copy(
        primaryContainer = c.cinnabarWash,
        onPrimaryContainer = if (dark) c.cinnabar else c.cinnabarDeepText,
        secondaryContainer = c.jadeWash,
        onSecondaryContainer = c.jade,
        tertiaryContainer = c.goldWash,
        onTertiaryContainer = if (dark) c.antiqueGold else c.goldDeepText,
        errorContainer = c.errorContainer,
        onErrorContainer = c.onErrorContainer,
        surfaceVariant = c.paperWash,
        onSurfaceVariant = c.inkMuted,
        outline = c.line,
        outlineVariant = c.hairline,
        inverseSurface = c.ink,
        inverseOnSurface = c.paper,
        surfaceTint = Color.Transparent,
        surfaceBright = if (dark) c.paperWashStrong else c.paperRaised,
        surfaceDim = c.paper,
        surfaceContainerLowest = if (dark) c.paper else c.paperRaised,
        surfaceContainerLow = c.panel,
        surfaceContainer = c.paperWash,
        surfaceContainerHigh = c.paperWashStrong,
        surfaceContainerHighest = c.paperDeep,
    )
}

/**
 * 把旧的 DoodleColors 语义槽位映射到国风 token，让还没接入角色 API 的旧页面也跟着换色：
 * ink→墨、paper→底色、blue→玉绿、red→朱红、yellow→金、green→竹青、highlight→朱砂底、selectedInk→玉绿选中底。
 * 注意深色下 paper 取墨夜底（旧页面用它当反白字时，压在玉绿/朱红上仍够亮）。
 */
internal fun ukiyoeDoodleColors(dark: Boolean): DoodleColors {
    val c = ukiyoeColors(dark)
    return DoodleColors(
        ink = c.ink,
        inkEcho = c.ink.copy(alpha = if (dark) 0.20f else 0.16f),
        inkSoft = c.line,
        inkFaint = c.inkMuted,
        paper = c.paper,
        blue = c.jade,
        red = c.cinnabar,
        yellow = c.antiqueGold,
        green = c.bamboo,
        highlight = c.selectionFill,
        selectedInk = c.selected,
    )
}

/**
 * 国风 loading：淡墨圆环 + 一段清晰的墨弧，匀速旋转，干净不手抖。
 */
@Composable
private fun GuofengInkSpinner(modifier: Modifier, color: Color, size: Dp, strokeWidth: Dp) {
    val transition = rememberInfiniteTransition(label = "ukiyoe-spinner")
    val angle by transition.animateFloat(0f, 360f, infiniteRepeatable(tween(1100, easing = LinearEasing), RepeatMode.Restart), label = "angle")
    Canvas(modifier.size(size)) {
        val stroke = strokeWidth.toPx()
        val r = (this.size.minDimension - stroke) / 2f
        if (r <= 0f) return@Canvas
        val ring = Stroke(stroke, cap = StrokeCap.Round)
        drawCircle(color.copy(alpha = color.alpha * 0.18f), radius = r, center = center, style = ring)
        drawArc(
            color = color,
            startAngle = angle,
            sweepAngle = 250f,
            useCenter = false,
            style = ring,
            topLeft = Offset(center.x - r, center.y - r),
            size = Size(r * 2, r * 2),
        )
    }
}

/**
 * 国风简约的完整主题实现：清雅国风 token、由同一套 token 派生的 ZCodeColors / Material / 兼容 DoodleColors、
 * 控件角色色、切角形状、单笔墨线、平涂高亮、直线+朱砂菱分隔、墨弧 loading、新国风体默认字体和 ukiyoe_* 图标解析，
 * 全部在这里提供，不借用涂鸦实现兜底。
 */
internal object GuofengArtStyleSpec : ArtStyleSpec {
    override val artStyle = ArtStyle.Guofeng
    override val defaultFont = GuofengDisplay
    override val icons = ArtIconResolver { icon -> icon.ukiyoe().res }

    override fun resolve(dark: Boolean): ResolvedArtStyle {
        val u = ukiyoeColors(dark)
        val zcode = ukiyoeZCodeColors(dark)
        val scheme = ukiyoeMaterial(dark)
        val skin = ukiyoeDoodleColors(dark)
        return ResolvedArtStyle(
            spec = this,
            artStyle = artStyle,
            dark = dark,
            zcode = zcode,
            material = scheme,
            skin = skin,
            nativeSkin = ArtNativeSkin.Guofeng(u),
            roles = ArtStyleRoles(
                menuBorder = u.line,
                menuSelectedCheck = u.cinnabar,
                fieldBorderIdle = u.line,
                fieldBorderFocused = u.jade,
                checkboxCheckedFill = u.cinnabar,
                checkboxUncheckedFill = scheme.surface,
                checkboxCheckedBorder = u.cinnabar,
                checkboxUncheckedBorder = u.line,
                checkboxCheckTint = u.onCinnabar,
                switchTrackOn = u.jade,
                switchTrackOff = u.line,
                switchThumb = u.onJade,
                dockActiveFill = u.selectionFill,
                dockActiveStroke = u.cinnabar,
                dockActiveEcho = null,
                dockActiveText = u.cinnabar,
                dockInactiveText = u.inkMuted,
                activeTabFill = u.selectionFill,
                activeTabBorder = u.cinnabar,
                activeTabText = u.cinnabar,
                navDivider = u.hairline,
                dividerLine = u.hairline,
                dividerAccent = u.cinnabar,
            ),
            selectionColors = TextSelectionColors(
                handleColor = u.cinnabar,
                backgroundColor = u.cinnabar.copy(alpha = if (dark) 0.30f else 0.22f),
            ),
            navigationBarScrim = u.paper,
        )
    }

    override fun shape(radius: Dp, seed: Int, wobble: Dp): Shape = ukiyoeShape(radius)
    override fun circle(seed: Int, wobble: Dp): Shape = ukiyoeSealShape()
    override fun roleShape(radius: Dp, fallback: Shape): Shape = ukiyoeShape(radius)
    override fun border(modifier: Modifier, shape: Shape, color: Color, width: Dp, echo: Color?, seed: Int): Modifier =
        modifier.ukiyoeInkBorder(shape, color, width)
    override fun frame(modifier: Modifier, radius: Dp, color: Color, width: Dp, echo: Color?, seed: Int): Modifier =
        modifier.ukiyoeInkBorder(ukiyoeShape(radius), color, width)
    override fun highlight(modifier: Modifier, color: Color, seed: Int, radius: Dp): Modifier =
        modifier.ukiyoeHighlight(color, radius)
    override fun selectionHighlight(modifier: Modifier, color: Color, seed: Int, corner: Dp): Modifier =
        modifier.ukiyoeHighlight(color, corner)
    override fun underline(modifier: Modifier, color: Color, width: Dp, amplitude: Dp, seed: Int, progress: Float): Modifier =
        modifier.drawBehind {
            val w = size.width
            val h = size.height
            if (w <= 0f || h <= 0f || progress <= 0f) return@drawBehind
            val end = w * progress.coerceIn(0f, 1f)
            if (end > 0f) {
                drawLine(color, Offset(0f, h / 2f), Offset(end, h / 2f), strokeWidth = width.toPx(), cap = StrokeCap.Round)
            }
        }

    override fun drawVerticalDivider(scope: DrawScope, resolved: ResolvedArtStyle, color: Color) {
        with(scope) {
            drawUkiyoeVerticalRule(resolved.roles.dividerLine, resolved.roles.dividerAccent)
        }
    }

    override fun drawHorizontalDivider(scope: DrawScope, resolved: ResolvedArtStyle, color: Color) {
        with(scope) {
            drawUkiyoeHorizontalRule(resolved.roles.dividerLine, resolved.roles.dividerAccent)
        }
    }

    override val spinner: @Composable (Modifier, Color, Dp, Dp) -> Unit = { modifier, color, size, strokeWidth ->
        GuofengInkSpinner(modifier, color, size, strokeWidth)
    }

    override val progressIndicator: @Composable (Modifier, Color, Dp, Dp) -> Unit = { modifier, color, size, strokeWidth ->
        GuofengInkSpinner(modifier, color, size, strokeWidth)
    }
}
