package com.tangzhuo.zcode.ui.theme

import androidx.annotation.DrawableRes
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.Dp
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.data.FontMode
import com.tangzhuo.zcode.ui.icons.DoodleIcon

/**
 * 双主题并行契约（1.7.6）。
 *
 * 时尚涂鸦（[DoodleArtStyleSpec]）和国风简约（[GuofengArtStyleSpec]）是两套真正并行的完整主题：
 * 每套主题都在自己的 spec 里提供 ZCodeColors、Material、皮肤色、控件/装饰角色色、形状/描边/高亮/分隔/loading、
 * 默认字体和图标解析。根 [ZCodeTheme] 与共享控件只消费 [ResolvedArtStyle] / [ArtStyleSpec]，
 * 不再写「Doodle 主实现，非 Doodle 走国风 else」这种特判。
 *
 * 新增第三种美术风格时，必须在 [ArtStyle.spec] 的穷尽 `when` 里补上对应 spec；否则编译失败，
 * 不会静默落到涂鸦或国风实现上。
 */
fun interface ArtIconResolver {
    /** 把语义图标解析成当前主题的 drawable 资源；每个主题提供自己的解析器。 */
    @DrawableRes
    fun resolve(icon: DoodleIcon): Int
}

/**
 * 一套主题自己的「皮肤色」原生调色板：涂鸦是 [DoodleColors]，国风是 [UkiyoeColors]。
 * 共享控件不按这个类型分支，而是读 [ArtStyleRoles] / [ResolvedArtStyle.skin] 这些统一角色；
 * 这里保留原生调色板是为了让两套主题的完整皮肤色都在契约里可测、可访问。
 */
sealed interface ArtNativeSkin {
    data class Doodle(val colors: DoodleColors) : ArtNativeSkin
    data class Guofeng(val colors: UkiyoeColors) : ArtNativeSkin
}

/**
 * 共享控件和外壳需要的角色色。两套主题都要完整提供这一组值，控件只读角色，不再自己判断风格。
 */
@Immutable
data class ArtStyleRoles(
    /** 菜单 / 下拉外框的边线。 */
    val menuBorder: Color,
    /** 菜单选中项前面的对勾颜色。 */
    val menuSelectedCheck: Color,
    /** 输入框静置 / 聚焦的边线。 */
    val fieldBorderIdle: Color,
    val fieldBorderFocused: Color,
    /** 勾选框：选中/未选中的底、边和对勾颜色。 */
    val checkboxCheckedFill: Color,
    val checkboxUncheckedFill: Color,
    val checkboxCheckedBorder: Color,
    val checkboxUncheckedBorder: Color,
    val checkboxCheckTint: Color,
    /** 开关：开/关轨道和滑块。 */
    val switchTrackOn: Color,
    val switchTrackOff: Color,
    val switchThumb: Color,
    /** dock 当前项：底、边、补笔（没有补笔的主题为空）、文字、非当前文字。 */
    val dockActiveFill: Color,
    val dockActiveStroke: Color,
    val dockActiveEcho: Color?,
    val dockActiveText: Color,
    val dockInactiveText: Color,
    /** 标签页 / 设置分区顶栏当前项：高亮底、可选印框（没有印框的主题为空）、文字。 */
    val activeTabFill: Color,
    val activeTabBorder: Color?,
    val activeTabText: Color,
    /** 设置分区之间的装饰竖线，以及 dock/顶栏分隔线的线色与落款色（落款色在不需要的主题里不使用）。 */
    val navDivider: Color,
    val dividerLine: Color,
    val dividerAccent: Color,
)

/**
 * 某套主题在给定浅深模式下的完整解析结果。根 [ZCodeTheme] 只把它注入 CompositionLocal，
 * 自己不再拼色板、猜选中色或分支形状。
 */
@Immutable
data class ResolvedArtStyle(
    val spec: ArtStyleSpec,
    val artStyle: ArtStyle,
    val dark: Boolean,
    val zcode: ZCodeColors,
    val material: androidx.compose.material3.ColorScheme,
    /** 旧页面兼容的皮肤语义色（涂鸦原色；国风映射到国风 token）。 */
    val skin: DoodleColors,
    /** 本主题自己的原生皮肤调色板。 */
    val nativeSkin: ArtNativeSkin,
    /** 共享控件/外壳直接消费的角色色。 */
    val roles: ArtStyleRoles,
    /** 文本选区手柄和选区底色。 */
    val selectionColors: TextSelectionColors,
    /** Android 10 导航条 scrim 色（Android 11+ 由根表面透出）。 */
    val navigationBarScrim: Color,
)

/**
 * 一套美术风格的完整实现契约。所有共享的形状、描边、高亮、分隔线、loading、默认字体、图标解析
 * 都在这里收口；两套主题各自实现，新增风格必须补齐全部成员。
 */
interface ArtStyleSpec {
    val artStyle: ArtStyle
    val defaultFont: FontFamily
    val icons: ArtIconResolver

    /** 解析指定浅深模式下的完整主题。 */
    fun resolve(dark: Boolean): ResolvedArtStyle

    /** 手绘/切角形状（原 rememberSketchShape）。 */
    fun shape(radius: Dp, seed: Int, wobble: Dp): Shape

    /** 圆形/印章形状（原 rememberSketchCircle）。 */
    fun circle(seed: Int, wobble: Dp): Shape

    /** 控件角色形状：涂鸦保持调用方给的圆角 fallback，国风用切角形状。 */
    fun roleShape(radius: Dp, fallback: Shape): Shape

    /** 描边（原 sketchBorder）：涂鸦手绘双笔，国风一笔墨线。 */
    fun border(modifier: Modifier, shape: Shape, color: Color, width: Dp, echo: Color?, seed: Int): Modifier

    /** 矩形框（原 sketchFrame）。 */
    fun frame(modifier: Modifier, radius: Dp, color: Color, width: Dp, echo: Color?, seed: Int): Modifier

    /** 选中高亮（原 markerHighlight）。 */
    fun highlight(modifier: Modifier, color: Color, seed: Int, radius: Dp): Modifier

    /** 标签页/顶栏选中高亮：涂鸦保持默认马克笔半径，国风使用调用方给的切角半径 [corner]。 */
    fun selectionHighlight(modifier: Modifier, color: Color, seed: Int, corner: Dp): Modifier

    /** 标题下划线（原 squiggleUnderline）。 */
    fun underline(modifier: Modifier, color: Color, width: Dp, amplitude: Dp, seed: Int, progress: Float): Modifier

    /** dock 与内容之间的竖向分隔（原 SquiggleDivider 的绘制部分）。 */
    fun drawVerticalDivider(scope: DrawScope, resolved: ResolvedArtStyle, color: Color)

    /** 竖屏顶栏与内容之间的横向分隔（原 HorizontalSquiggleDivider 的绘制部分）。 */
    fun drawHorizontalDivider(scope: DrawScope, resolved: ResolvedArtStyle, color: Color)

    /** 公共 DoodleSpinner 的 loading 画法。 */
    val spinner: @Composable (modifier: Modifier, color: Color, size: Dp, strokeWidth: Dp) -> Unit

    /**
     * 普通页面 / 按钮 / 设置 / 启动页 / 状态位里的 loading：涂鸦保持 Material 转圈，国风用墨弧。
     * 共享 UI 不要直接调用 CircularProgressIndicator，统一走这里，避免国风回落成默认 Material 转圈。
     */
    val progressIndicator: @Composable (modifier: Modifier, color: Color, size: Dp, strokeWidth: Dp) -> Unit
}

/**
 * 当前美术风格对应的完整 spec。只有这里把 [ArtStyle] 映射到具体实现；`when` 穷尽且没有 `else`，
 * 新增枚举值而不补 spec 会在编译期失败。
 */
fun ArtStyle.spec(): ArtStyleSpec = when (this) {
    ArtStyle.Doodle -> DoodleArtStyleSpec
    ArtStyle.Guofeng -> GuofengArtStyleSpec
}

/** 界面字体模式到 FontFamily 的解析（显式选择时用）；默认字体由当前 spec 的 [ArtStyleSpec.defaultFont] 提供。 */
fun FontMode.fontFamily(): FontFamily = when (this) {
    FontMode.Doodle -> DoodleDisplay
    FontMode.System -> FontFamily.Default
    FontMode.Guofeng -> GuofengDisplay
}

/** 当前美术风格的 spec。用可跟踪的 compositionLocalOf：切换风格时只读形状/loading 的控件也会重组。 */
val LocalArtStyleSpec = compositionLocalOf<ArtStyleSpec> { DoodleArtStyleSpec }

/** 当前美术风格 × 浅深模式的完整解析结果。可跟踪，切换风格或浅深时只读角色的控件会重组。 */
val LocalResolvedArtStyle = compositionLocalOf<ResolvedArtStyle> { DoodleArtStyleSpec.resolve(false) }
