package com.tangzhuo.zcode.ui.theme

import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.tangzhuo.zcode.R
import com.tangzhuo.zcode.data.ArtStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.sp

/**
 * ZCode 官方主题（Zai Light / Zai Dark）。
 *
 * 色值取自 ZCode 源码 `packages/ui/src/styles.css` 的 `.theme-zai-light` / `.theme-zai-dark`；
 * 字号对应它强制的 `text-ui-*` 刻度（基准 14px）。这样原生界面和桌面版的观感一致。
 * 清单见 `docs/design/02-ZCode桌面版界面清单.md` §1。
 *
 * 主题的美术风格维度（[ArtStyle]）：1.7.7 起只有时尚涂鸦和水彩极简两套并行主题（国风简约皮肤退役，新国风体字体保留），
 * 各自通过 [ArtStyleSpec] 提供全部色板、材质、角色色、形状/描边/高亮/分隔/loading、默认字体、图标解析和表面皮肤；
 * 根 [ZCodeTheme] 只解析并注入契约（见 [ArtStyleSpec.kt]）。
 */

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
    /**
     * 是否深色主题。显式保存，不在读取时拿 [brand] 是否白色来猜：
     * 水彩等品牌色是亮色，深色下也不一定是白色。
     *
     * 默认值按旧的构造方式推断（浅色 brand 是黑、深色 brand 是白），
     * 老实例不传这个字段时 isDark 行为和原来一致；内置的两套涂鸦色板都显式传入。
     */
    val dark: Boolean = brand == Color.White,
) {
    val isDark: Boolean get() = dark
}

/**
 * 当前美术风格。由根 [ZCodeTheme] 注入；默认时尚涂鸦（老用户没有风格键时保持原界面）。
 * 具体实现由 [LocalArtStyleSpec] / [LocalResolvedArtStyle] 提供；这里保留可跟踪的 ArtStyle 值，
 * 供图标解析的穷尽 `when` 和形状缓存键使用，不再让各控件自己猜风格。
 *
 * 用可跟踪的 [compositionLocalOf]：同一 Activity 运行中切换美术风格时，只读它的形状/图标/loading
 * 必须收到变化并重组，不能依赖其它颜色的变化顺带带动。
 */
val LocalArtStyle = compositionLocalOf { ArtStyle.Doodle }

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
 * @param uiFont 界面用的字；不传时用当前美术风格 spec 提供的默认字体（涂鸦→涂鸦体，水彩→系统字体；新国风体可通过显式字体覆盖选择）。
 * @param artStyle 美术风格：时尚涂鸦（默认）或水彩极简；主题只消费 [ArtStyleSpec] 解析出的契约。
 */
@Composable
fun ZCodeTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    uiFontScale: Float = 1f,
    uiFont: FontFamily? = null,
    artStyle: ArtStyle = ArtStyle.Doodle,
    content: @Composable () -> Unit,
) {
    val spec = artStyle.spec()
    val resolved = remember(spec, darkTheme) { spec.resolve(darkTheme) }
    val font = uiFont ?: spec.defaultFont
    val density = LocalDensity.current
    // 贴图表面（目前只有水彩用）：组合期不解码任何图；在 LaunchedEffect 里登记解码器并后台预解码整组贴图。
    // 没有贴图的主题（涂鸦）这里是空表，完全跳过，连解码器都不装。
    val context = LocalContext.current
    val textures = spec.surfaceTextures(resolved)
    LaunchedEffect(context, textures) {
        if (textures.isNotEmpty()) {
            ArtTextureStore.install(context.applicationContext.resources)
            ArtTextureStore.preload(textures)
        }
    }
    CompositionLocalProvider(
        LocalDensity provides Density(density.density, density.fontScale * uiFontScale),
        LocalUiFontScale provides uiFontScale,
        LocalUiFont provides font,
        LocalArtStyle provides artStyle,
        LocalArtStyleSpec provides spec,
        LocalResolvedArtStyle provides resolved,
        LocalZCodeColors provides resolved.zcode,
        LocalDoodleColors provides resolved.skin,
    ) {
        MaterialTheme(colorScheme = resolved.material, typography = zCodeTypography()) {
            // MaterialTheme 内部会用 colorScheme.primary 覆写 LocalTextSelectionColors，
            // 所以必须在 MaterialTheme 内部再提供一套清晰可读的选区配色（由当前主题契约提供）。
            CompositionLocalProvider(
                LocalTextSelectionColors provides resolved.selectionColors,
                content = content,
            )
        }
    }
}
