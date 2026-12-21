package com.tangzhuo.zcode.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import com.tangzhuo.zcode.data.ArtStyle

/**
 * 美术风格 × 浅深模式的色板解析。单独放在这个文件里：
 * 这里只有纯 Kotlin / Compose Color 计算，不碰 Android 资源和字体，纯 JVM 测试可以直接调用
 * （见 `ArtStylePaletteTest`）。
 *
 * 涂鸦（[ArtStyle.Doodle]）的两套 ZCode 色板和 Material 配色保持原样，和改造前逐项一致；
 * 国风的完整色板在 [UkiyoeTheme.kt]。
 */

private fun hex(value: Long) = Color(value.toInt())
private fun rgba(value: Long, alpha: Float) = Color(value.toInt()).copy(alpha = alpha)

private val Neutral900 = hex(0xFF171717)
private val Neutral600 = hex(0xFF525252)
private val Neutral300 = hex(0xFFD4D4D4)
private val Neutral100 = hex(0xFFF5F5F5)

/**
 * 时尚涂鸦的 Material 配色，原行为保持不变。
 * 国风不走这里，走 [ukiyoeMaterial]（由 [UkiyoeColors] 同一套 token 派生）。
 */
internal fun material(dark: Boolean): ColorScheme {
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

internal val LightZCode = ZCodeColors(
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
    dark = false,
)

internal val DarkZCode = LightZCode.copy(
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
    // 显式深色：不再靠 brand == White 推断，copy 时也不会被 brand 带跑。
    dark = true,
)

/**
 * 按美术风格和浅深模式取 ZCode 语义色。两套主题各自通过 [ArtStyle.spec] 的穷尽映射提供实现；
 * 根 [ZCodeTheme] 不调用这些兼容入口，而是直接消费 [ResolvedArtStyle]。
 */
internal fun zCodeColorsFor(artStyle: ArtStyle, dark: Boolean): ZCodeColors = artStyle.spec().resolve(dark).zcode

/** 按美术风格和浅深模式取 Material 配色（涂鸦保持原来的 [material] 结果不变）。 */
internal fun materialSchemeFor(artStyle: ArtStyle, dark: Boolean): ColorScheme = artStyle.spec().resolve(dark).material

/** 按美术风格和浅深模式取旧涂鸦语义色 [DoodleColors]（涂鸦原色；国风映射到国风 token）。 */
internal fun doodleColorsFor(artStyle: ArtStyle, dark: Boolean): DoodleColors = artStyle.spec().resolve(dark).skin
