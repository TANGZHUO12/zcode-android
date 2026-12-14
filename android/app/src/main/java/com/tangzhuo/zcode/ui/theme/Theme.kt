package com.tangzhuo.zcode.ui.theme

import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.tangzhuo.zcode.R
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.sp

/**
 * ZCode 官方主题（Zai Light / Zai Dark）。
 *
 * 色值取自 ZCode 源码 `packages/ui/src/styles.css` 的 `.theme-zai-light` / `.theme-zai-dark`；
 * 字号对应它强制的 `text-ui-*` 刻度（基准 14px）。这样原生界面和桌面版的观感一致。
 * 清单见 `docs/design/02-ZCode桌面版界面清单.md` §1。
 */

private fun hex(value: Long) = Color(value.toInt())
private fun rgba(value: Long, alpha: Float) = Color(value.toInt()).copy(alpha = alpha)

/** Material 之外还需要语义色，按 ZCode 的 token 原样命名（去掉 `--color-` 前缀）。 */
@Immutable
data class ZCodeColors(
    val brand: Color,
    val accent: Color,
    val accentForeground: Color,
    /** 表面：轻微叠色，用于 hover / 选中之外的弱层次。 */
    val surface: Color,
    val surfaceHover: Color,
    val hover: Color,
    val selected: Color,
    val userMessageBubble: Color,
    val panel: Color,
    val card: Color,
    val tab: Color,
    val tabActive: Color,
    val tag: Color,
    val menu: Color,
    val menuHover: Color,
    val tooltip: Color,
    val tooltipForeground: Color,
    /** 图表色 `--color-usage-chart-1..5`：上下文来源的分段条和套餐额度条用。 */
    val usageChart1: Color,
    val usageChart2: Color,
    val usageChart3: Color,
    val usageChart4: Color,
    val usageChart5: Color,
    val toast: Color,
    val foregroundSubtle: Color,
    val foregroundSubtlest: Color,
    val borderHover: Color,
    val success: Color,
    val successForeground: Color,
    val successSurface: Color,
    val successSurfaceForeground: Color,
    val warning: Color,
    val warningForeground: Color,
    val warningSurface: Color,
    val warningSurfaceForeground: Color,
    val destructiveSurface: Color,
    val destructiveSurfaceForeground: Color,
    val interactionConfirmationSurface: Color,
    val interactionConfirmationForeground: Color,
    val interactionAskSurface: Color,
    val interactionAskForeground: Color,
    val idleTask: Color,
    val idleTaskSurface: Color,
    val markdownInlineCode: Color,
    val iconBlue: Color,
    val iconPurple: Color,
    val terminal: Color,
    /** 提及标签的颜色（输入框里的标签和气泡里的标记），按类别各一种。 */
    val fileNode: Color,
    val fileNodeBackground: Color,
    val skillNode: Color,
    val skillNodeBackground: Color,
    val commandNode: Color,
    val commandNodeBackground: Color,
    val subagentNode: Color,
    val subagentNodeBackground: Color,
    val sessionNode: Color,
    val sessionNodeBackground: Color,
    val pluginNode: Color,
    val pluginNodeBackground: Color,
) {
    val isDark: Boolean get() = brand == Color.White
}

private val Neutral900 = hex(0xFF171717)
private val Neutral600 = hex(0xFF525252)
private val Neutral300 = hex(0xFFD4D4D4)
private val Neutral100 = hex(0xFFF5F5F5)

private fun material(dark: Boolean): ColorScheme {
    val background = if (dark) hex(0xFF161616) else hex(0xFFF8F8F8)
    val foreground = if (dark) Neutral100 else Neutral900
    val border = if (dark) rgba(0xFFFFFF, 0.10f) else rgba(0x0D0D0D, 0.10f)
    val borderHover = if (dark) rgba(0xFFFFFF, 0.15f) else rgba(0x0D0D0D, 0.15f)
    val builder = if (dark) darkColorScheme(primary = hex(0xFFFFFFFF), onPrimary = hex(0xFF000000))
    else lightColorScheme(primary = hex(0xFF000000), onPrimary = hex(0xFFFFFFFF))
    return builder
        .copy(
            primaryContainer = if (dark) hex(0xFF363636) else hex(0xFFE6E6E6),
            onPrimaryContainer = foreground,
            secondaryContainer = if (dark) hex(0xFF363636) else hex(0xFFE6E6E6),
            onSecondaryContainer = foreground,
            tertiary = if (dark) hex(0xFF80BEFF) else hex(0xFF0066DD),
            onTertiary = if (dark) hex(0xFF000000) else hex(0xFFFFFFFF),
            tertiaryContainer = if (dark) hex(0xFF001D3D) else hex(0xFFEBF4FF),
            onTertiaryContainer = if (dark) hex(0xFF80BEFF) else hex(0xFF0066DD),
            error = if (dark) hex(0xFFFF5C5C) else hex(0xFFE03131),
            onError = hex(0xFFFFFFFF),
            errorContainer = if (dark) rgba(0xFF5C5C, 0.16f) else rgba(0xE03131, 0.10f),
            onErrorContainer = if (dark) hex(0xFFFF8585) else hex(0xFFB42020),
            background = background,
            onBackground = foreground,
            surface = if (dark) hex(0xFF2B2B2B) else hex(0xFFFFFFFF),
            onSurface = foreground,
            surfaceVariant = if (dark) hex(0xFF161616) else hex(0xFFF0F0F0),
            onSurfaceVariant = if (dark) Neutral300 else Neutral600,
            outline = border,
            outlineVariant = borderHover,
            inverseSurface = foreground,
            inverseOnSurface = background,
            surfaceTint = Color.Transparent,
            surfaceBright = if (dark) hex(0xFF2B2B2B) else hex(0xFFFFFFFF),
            surfaceDim = background,
            surfaceContainerLowest = if (dark) hex(0xFF111111) else hex(0xFFFFFFFF),
            surfaceContainerLow = if (dark) hex(0xFF1B1B1B) else hex(0xFFFAFAFA),
            surfaceContainer = if (dark) hex(0xFF202020) else hex(0xFFF0F0F0),
            surfaceContainerHigh = if (dark) hex(0xFF2B2B2B) else hex(0xFFE6E6E6),
            surfaceContainerHighest = if (dark) hex(0xFF363636) else hex(0xFFE0E0E0),
        )
}

private val LightZCode = ZCodeColors(
    brand = hex(0xFF000000),
    accent = hex(0xFFEBF4FF),
    accentForeground = hex(0xFF0066DD),
    surface = rgba(0x0D0D0D, 0.03f),
    surfaceHover = rgba(0x0D0D0D, 0.05f),
    hover = rgba(0x0D0D0D, 0.05f),
    selected = rgba(0x0D0D0D, 0.05f),
    userMessageBubble = rgba(0x0D0D0D, 0.05f),
    panel = hex(0xFFFFFFFF),
    card = hex(0xFFFFFFFF),
    tab = hex(0xFFF0F0F0),
    tabActive = hex(0xFFFFFFFF),
    tag = hex(0xFFE6E6E6),
    menu = hex(0xFFFFFFFF),
    menuHover = hex(0xFFF0F0F0),
    tooltip = hex(0xFFF0F0F0),
    toast = hex(0xFFFFFFFF),
    foregroundSubtle = Neutral900.copy(alpha = 0.70f),
    foregroundSubtlest = Neutral900.copy(alpha = 0.40f),
    borderHover = rgba(0x0D0D0D, 0.15f),
    success = hex(0xFF1E8A3E),
    successForeground = hex(0xFFFFFFFF),
    successSurface = hex(0xFFEAF7EE),
    successSurfaceForeground = hex(0xFF166B32),
    warning = hex(0xFFE07B00),
    warningForeground = hex(0xFFFFFFFF),
    warningSurface = rgba(0xE07B00, 0.12f),
    warningSurfaceForeground = hex(0xFF914E00),
    destructiveSurface = rgba(0xE03131, 0.10f),
    destructiveSurfaceForeground = hex(0xFFB42020),
    interactionConfirmationSurface = hex(0xFFEAF7EE),
    interactionConfirmationForeground = hex(0xFF166B32),
    interactionAskSurface = hex(0xFFEBF4FF),
    interactionAskForeground = hex(0xFF0066DD),
    idleTask = hex(0xFF9E77ED),
    idleTaskSurface = hex(0xFFF5F3FF),
    markdownInlineCode = rgba(0x0D0D0D, 0.06f),
    iconBlue = hex(0xFF0066DD),
    iconPurple = hex(0xFF7453B0),
    terminal = hex(0xFF1B1B1F),
    fileNode = hex(0xFF1A70B8),
    fileNodeBackground = rgba(0x1A70B8, 0.10f),
    skillNode = hex(0xFF7453B0),
    skillNodeBackground = rgba(0x7453B0, 0.10f),
    commandNode = hex(0xFF566270),
    commandNodeBackground = rgba(0x566270, 0.10f),
    subagentNode = hex(0xFF6F7A2F),
    subagentNodeBackground = rgba(0x6F7A2F, 0.10f),
    sessionNode = hex(0xFF14807A),
    sessionNodeBackground = rgba(0x14807A, 0.10f),
    pluginNode = hex(0xFFB87A1A),
    pluginNodeBackground = rgba(0xB87A1A, 0.10f),
    tooltipForeground = hex(0xFF0D0D0D),
    usageChart1 = hex(0xFF0B7FFF),
    usageChart2 = hex(0xFF1E8A3E),
    usageChart3 = hex(0xFF9E77ED),
    usageChart4 = hex(0xFFE03131),
    usageChart5 = hex(0xFFE07B00),
)

private val DarkZCode = LightZCode.copy(
    brand = hex(0xFFFFFFFF),
    accent = hex(0xFF001D3D),
    accentForeground = hex(0xFF80BEFF),
    surface = rgba(0xFFFFFF, 0.05f),
    surfaceHover = rgba(0xFFFFFF, 0.10f),
    hover = rgba(0xFFFFFF, 0.05f),
    selected = rgba(0xFFFFFF, 0.10f),
    userMessageBubble = rgba(0xFFFFFF, 0.08f),
    panel = hex(0xFF202020),
    card = hex(0xFF2B2B2B),
    tab = hex(0xFF202020),
    tabActive = hex(0xFF161616),
    tag = hex(0xFF363636),
    menu = hex(0xFF2B2B2B),
    menuHover = hex(0xFF363636),
    tooltip = hex(0xFF2B2B2B),
    toast = hex(0xFF2B2B2B),
    foregroundSubtle = Neutral300.copy(alpha = 0.60f),
    foregroundSubtlest = Neutral300.copy(alpha = 0.30f),
    borderHover = rgba(0xFFFFFF, 0.15f),
    success = hex(0xFF46BF72),
    successForeground = hex(0xFF000000),
    successSurface = rgba(0x46BF72, 0.16f),
    successSurfaceForeground = hex(0xFF87D9A4),
    warning = hex(0xFFFF8A30),
    warningForeground = hex(0xFF000000),
    warningSurface = rgba(0xFF8A30, 0.16f),
    warningSurfaceForeground = hex(0xFFFFA159),
    destructiveSurface = rgba(0xFF5C5C, 0.16f),
    destructiveSurfaceForeground = hex(0xFFFF8585),
    interactionConfirmationSurface = rgba(0x46BF72, 0.16f),
    interactionConfirmationForeground = hex(0xFF87D9A4),
    interactionAskSurface = hex(0xFF001D3D),
    interactionAskForeground = hex(0xFF80BEFF),
    idleTask = hex(0xFF7B5CE5),
    idleTaskSurface = hex(0xFF160D38),
    markdownInlineCode = rgba(0xFFFFFF, 0.08f),
    iconBlue = hex(0xFF80BEFF),
    iconPurple = hex(0xFFBDA5E6),
    terminal = hex(0xFF161616),
    fileNode = hex(0xFF8FC5EF),
    fileNodeBackground = rgba(0x70AEE0, 0.16f),
    skillNode = hex(0xFFBDA5E6),
    skillNodeBackground = rgba(0xA689DA, 0.16f),
    commandNode = hex(0xFFB5C0CC),
    commandNodeBackground = rgba(0x9AA6B4, 0.14f),
    subagentNode = hex(0xFFC8CD90),
    subagentNodeBackground = rgba(0xB7BD75, 0.16f),
    sessionNode = hex(0xFF93D8D2),
    sessionNodeBackground = rgba(0x68C4BC, 0.16f),
    pluginNode = hex(0xFFEFC58F),
    pluginNodeBackground = rgba(0xE0AE70, 0.16f),
    tooltipForeground = hex(0xFFF8F8F8),
    usageChart1 = hex(0xFF4099FF),
    usageChart2 = hex(0xFF46BF72),
    usageChart3 = hex(0xFF7B5CE5),
    usageChart4 = hex(0xFFFF5C5C),
    usageChart5 = hex(0xFFFF8A30),
)

val LocalZCodeColors = staticCompositionLocalOf { LightZCode }

/**
 * 涂鸦体的字（Q25 版）：站酷庆科黄油体，马克笔手写的味道，开源许可（OFL，见 `docs/licenses`）。
 * 用 `素材/scripts/subset_font.py` 整理过（`res/font/zcode_doodle.ttf`）：保留字体原有的全部字符，只去掉安卓用不上的东西。
 * 界面上的文字全用它——标题、标签、按钮、对话里输出的汉字和字母都是（用户 2026-12-05 定）；只有代码块和等宽内容还是等宽字体。
 * 字体里没有的字（假名、韩文、个别符号）由系统补上。
 */
val DoodleDisplay = FontFamily(Font(R.font.zcode_doodle))

/**
 * 现在界面用的是哪一套字：涂鸦体（默认），或者系统自己的字体（外观页的「界面字体」，用户 2026-12-08 提的）。
 * 放在 CompositionLocal 里：`ZCodeType` 的各档从它取字体，六百多处用到的地方一行不用改，换了字体整棵树重组。
 */
val LocalUiFont = staticCompositionLocalOf { DoodleDisplay }

/** ZCode 的 `text-ui-*` 字号刻度（基准 14px）。界面各档的字跟着 [LocalUiFont] 走；等宽的三档（模型 ID、代码这类）除外。 */
object ZCodeType {
    // 每一档都是取值时才算：字体是运行时能换的，不能在对象初始化时定死。
    private val font: FontFamily
        @Composable get() = LocalUiFont.current

    // 涂鸦体只有一个字重，写 Medium / SemiBold 也只是系统合成的假粗；换成系统字体后「中」「半粗」两档才是真的。
    private val medium: FontWeight
        @Composable get() = if (font === DoodleDisplay) FontWeight.Normal else FontWeight.Medium
    private val semiBold: FontWeight
        @Composable get() = if (font === DoodleDisplay) FontWeight.Normal else FontWeight.SemiBold

    val uiXl: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontWeight = FontWeight.Normal, fontSize = 18.sp, lineHeight = 26.sp)
    val uiLg: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontWeight = FontWeight.Normal, fontSize = 16.sp, lineHeight = 24.sp)
    val uiBase: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontSize = 14.sp, lineHeight = 22.sp)
    val uiBaseMedium: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontWeight = medium, fontSize = 14.sp, lineHeight = 22.sp)
    val uiBaseSemiBold: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontWeight = semiBold, fontSize = 14.sp, lineHeight = 22.sp)
    val uiCaption: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontSize = 13.sp, lineHeight = 19.sp)
    val uiSm: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontSize = 12.sp, lineHeight = 18.sp)
    val uiXs: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontSize = 10.sp, lineHeight = 14.sp)
    val settingsTitle: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontWeight = FontWeight.Normal, fontSize = 24.sp, lineHeight = 32.sp)
    val settingsTitleLg: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontWeight = FontWeight.Normal, fontSize = 30.sp, lineHeight = 36.sp)

    /** 正文（对话里的 Markdown）比 UI 基准大一号，和桌面版一致。 */
    val body: TextStyle
        @Composable get() = TextStyle(fontFamily = font, fontSize = 15.sp, lineHeight = 25.sp)

    // 等宽的三档不跟着界面字体换：代码、模型 ID 这些要的是等宽。
    val mono = FontFamily.Monospace
    val monoSm = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 18.sp)
    val monoBase = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 20.sp)
}

/**
 * 映射到 Material 的 Typography，方便直接用 Material 组件时不跑偏。在组合里按当前的字体算（见 [ZCodeType]）。
 */
@Composable
private fun zCodeTypography(): Typography = Typography(
    displayLarge = ZCodeType.settingsTitleLg,
    displayMedium = ZCodeType.settingsTitle,
    headlineMedium = ZCodeType.uiXl,
    headlineSmall = ZCodeType.uiLg,
    titleLarge = ZCodeType.uiBaseSemiBold,
    titleMedium = ZCodeType.uiBaseMedium,
    titleSmall = ZCodeType.uiSm,
    bodyLarge = ZCodeType.uiBase,
    bodyMedium = ZCodeType.body,
    bodySmall = ZCodeType.uiCaption,
    labelLarge = ZCodeType.uiBaseMedium,
    labelMedium = ZCodeType.uiSm,
    labelSmall = ZCodeType.uiXs,
)

object ZCodeTheme {
    val colors: ZCodeColors
        @Composable get() = LocalZCodeColors.current
}

/**
 * @param uiFontScale 界面字号的缩放（界面字号 ÷ [com.tangzhuo.zcode.data.BASE_UI_FONT_SIZE_PX]）。所有用 sp 的文字跟着变，
 * dp 的图标和间距不变；
 * 代码块自己把这个缩放抵消掉（`CodeText`）。
 * @param uiFont 界面用的字：涂鸦体（默认）或系统字体（外观页的「界面字体」）。
 */
@Composable
fun ZCodeTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    uiFontScale: Float = 1f,
    uiFont: FontFamily = DoodleDisplay,
    content: @Composable () -> Unit,
) {
    val zcode = if (darkTheme) DarkZCode else LightZCode
    val density = LocalDensity.current
    CompositionLocalProvider(
        LocalDensity provides Density(density.density, density.fontScale * uiFontScale),
        LocalUiFontScale provides uiFontScale,
        LocalUiFont provides uiFont,
        LocalZCodeColors provides zcode,
        LocalDoodleColors provides if (darkTheme) DarkDoodle else LightDoodle,
    ) {
        MaterialTheme(colorScheme = material(darkTheme), typography = zCodeTypography()) {
            // MaterialTheme 内部会用 colorScheme.primary（纯黑/纯白）覆写 LocalTextSelectionColors，
            // 所以必须在 MaterialTheme 内部再提供一套清晰可读的选区配色。
            val selectionColors = remember(zcode, darkTheme) {
                TextSelectionColors(
                    handleColor = zcode.iconBlue,
                    backgroundColor = zcode.iconBlue.copy(alpha = if (darkTheme) 0.30f else 0.22f),
                )
            }
            CompositionLocalProvider(
                LocalTextSelectionColors provides selectionColors,
                content = content,
            )
        }
    }
}
