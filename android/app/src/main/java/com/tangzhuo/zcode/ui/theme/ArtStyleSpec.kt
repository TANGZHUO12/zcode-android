package com.tangzhuo.zcode.ui.theme

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.data.FontMode
import com.tangzhuo.zcode.ui.icons.DoodleIcon

/**
 * 两套美术风格并行契约（1.7.7 定为时尚涂鸦 + 水彩极简；国风简约皮肤退役，新国风体字体保留）。
 *
 * 时尚涂鸦（[DoodleArtStyleSpec]）和水彩极简（[WatercolorArtStyleSpec]）各自在 spec 里提供 ZCodeColors、Material、
 * 原生皮肤色、角色色、形状/描边/高亮/分隔/loading、默认字体、图标解析和表面皮肤（[surface]）。
 * 根 [ZCodeTheme] 与共享控件只消费 [ResolvedArtStyle] / [ArtStyleSpec]，不写「Doodle 主实现，非 Doodle 走别的主题」特判。
 *
 * 浅深模式通过参数显式传给需要它的接口成员（surface / border / divider / menuContent 等），
 * spec 是无状态单例，绝不保存 `currentDark` 这类全局可变状态。
 */

fun interface ArtIconResolver {
    /** 把语义图标解析成当前主题的 drawable 资源；每个主题提供自己的解析器。 */
    @DrawableRes
    fun resolve(icon: DoodleIcon): Int
}

/**
 * 一套主题自己的「皮肤色」原生调色板：涂鸦是 [DoodleColors]，水彩是 [WatercolorColors]。
 * 共享控件不按这个类型分支，而是读 [ArtStyleRoles] / [ResolvedArtStyle.skin] 这些统一角色；
 * 需要按原生皮肤区分的系统外壳（终端底色、树图色）对它做穷尽 `when`。
 */
sealed interface ArtNativeSkin {
    data class Doodle(val colors: DoodleColors) : ArtNativeSkin
    data class Watercolor(val colors: WatercolorColors) : ArtNativeSkin
}

/** 共享控件和外壳需要的角色色。两套主题都完整提供这一组值，控件只读角色，不自己判断风格。 */
@Immutable
data class ArtStyleRoles(
    /** 菜单 / 下拉外框的边线（[ArtStyleSpec.menuStroke] 使用）。 */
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
    /** 线性进度的轨道色（与填充色拉开层次）。 */
    val progressTrack: Color,
    /** 分组列表容器底色，让 1dp 行距露出分隔色（涂鸦为 Material outline，水彩为柔和 hairline）。 */
    val rowSeparator: Color,
    /** dock 当前项：底、边、补笔（没有补笔的主题为 null）、文字、非当前文字。 */
    val dockActiveFill: Color,
    val dockActiveStroke: Color,
    val dockActiveEcho: Color?,
    val dockActiveText: Color,
    val dockInactiveText: Color,
    /** 标签页 / 设置分区顶栏当前项：高亮底、可选印框（没有印框的主题为 null）、文字。 */
    val activeTabFill: Color,
    val activeTabBorder: Color?,
    val activeTabText: Color,
    /** 顶栏 / dock 分隔线颜色（传给 [ArtStyleSpec.drawVerticalDivider] 等）。 */
    val navDivider: Color,
)

/**
 * 共享控件的一块「表面」，按语义分类、不按风格：控件只说要画哪一种表面、现在是什么状态，
 * 怎么画由当前 [ArtStyleSpec] 决定（涂鸦程序绘制，水彩优先 LibTV 贴图、贴图未就绪/失败时回退到等价平涂 + 描边）。
 */
enum class ArtSurface {
    /** 设置卡片、提示卡这类阅读面。 */
    Card,
    /** 对话框、底部弹层。 */
    Dialog,
    /** 下拉菜单 / 弹出菜单的外壳。 */
    Menu,
    /** 输入框、下拉触发器。 */
    Input,
    /** 实心主按钮（水彩里是水蓝笔触）。 */
    ButtonPrimary,
    /** 实心次按钮：浅底（水彩里是中性笔触）。 */
    ButtonSecondary,
    /** 只有描边的次按钮。 */
    ButtonOutline,
    /** 透明底的文字按钮：任何主题都不画底。 */
    ButtonGhost,
    /** 危险按钮（水彩里是珊瑚色笔触）。 */
    ButtonDanger,
}

/**
 * 表面当前的状态。共享控件把知道的状态传进来，由主题决定用不用。
 * [titled]：对话框有没有标题，只是给主题挑外框用的布尔值，不参与测量、不改变内边距。
 */
@Immutable
data class ArtSurfaceState(
    val focused: Boolean = false,
    val error: Boolean = false,
    val enabled: Boolean = true,
    val titled: Boolean = false,
) {
    companion object {
        val Default = ArtSurfaceState()
    }
}

/**
 * 某套主题在给定浅深模式下的完整解析结果。根 [ZCodeTheme] 只把它注入 CompositionLocal。
 */
@Immutable
data class ResolvedArtStyle(
    val spec: ArtStyleSpec,
    val artStyle: ArtStyle,
    val dark: Boolean,
    val zcode: ZCodeColors,
    val material: androidx.compose.material3.ColorScheme,
    /** 旧页面兼容的皮肤语义色（涂鸦原色；水彩映射到水彩 token）。 */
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

/** 一套美术风格的完整实现契约。两套主题各自实现，共享控件只调用这里的成员。 */
interface ArtStyleSpec {
    val artStyle: ArtStyle
    val defaultFont: FontFamily
    val icons: ArtIconResolver

    /** 解析指定浅深模式下的完整主题；纯函数，不修改 spec 自身状态。 */
    fun resolve(dark: Boolean): ResolvedArtStyle

    fun shape(radius: Dp, seed: Int, wobble: Dp): Shape
    fun circle(seed: Int, wobble: Dp): Shape
    fun roleShape(radius: Dp, fallback: Shape): Shape

    /** 描边。[dark] 由调用方从组合环境显式传入，禁止读全局可变浅深。 */
    fun border(modifier: Modifier, shape: Shape, color: Color, width: Dp, echo: Color?, seed: Int, dark: Boolean): Modifier

    fun highlight(modifier: Modifier, color: Color, seed: Int, radius: Dp): Modifier
    fun selectionHighlight(modifier: Modifier, color: Color, seed: Int, corner: Dp): Modifier

    /** 顶栏 / dock 那道 2dp 分隔（只改绘制，不改占位）。返回 drawWithCache 修饰符，缓存块里预建路径与网格。 */
    fun verticalRule(modifier: Modifier, color: Color, dark: Boolean): Modifier
    fun horizontalRule(modifier: Modifier, color: Color, dark: Boolean): Modifier

    /** 卡片内相邻两行之间、落在固定高度空档里的分隔线（[resolved] 提供浅深与线色，不改布局占位）。 */
    fun drawRowDivider(scope: DrawScope, resolved: ResolvedArtStyle, top: Float, heightPx: Float)

    /** 公共 DoodleSpinner 的手绘/水彩 loading。 */
    val spinner: @Composable (modifier: Modifier, color: Color, size: Dp, strokeWidth: Dp) -> Unit

    /** 普通页面 / 按钮 / 设置 / 启动页 / 状态位里的不定进度 loading。 */
    val progressIndicator: @Composable (modifier: Modifier, color: Color, size: Dp, strokeWidth: Dp) -> Unit

    /**
     * 线性进度（安装、下载、套餐额度、页面加载）：[progress] 为 null 表示不定进度，非 null 画确定进度（夹到 0..1）。
     * 轨道色由主题角色统一给，调用方用 `modifier` 控制宽度、高度与圆角外框。
     */
    val linearProgress: @Composable (modifier: Modifier, progress: Float?, color: Color) -> Unit

    /** 确定进度的圆环（如附件上传进度）。 */
    val determinateProgress: @Composable (modifier: Modifier, progress: Float, color: Color, size: Dp, strokeWidth: Dp) -> Unit

    /**
     * 给一块表面铺皮肤。涂鸦按程序绘制（底色 + 墨线）原样画；水彩铺贴图，并在贴图未就绪/解码失败时
     * 回退到不透明的语义底色 + 可见描边。禁用态只压暗表面自身的绘制，不对整块子树套 alpha（避免文字双 alpha）。
     */
    fun surface(
        modifier: Modifier,
        surface: ArtSurface,
        shape: Shape,
        fill: Color,
        border: Color?,
        borderWidth: Dp,
        echo: Color?,
        state: ArtSurfaceState,
        dark: Boolean,
    ): Modifier

    /** 表面里文字和图标的颜色；返回 null 表示沿用调用方按 Material 算出来的默认值。 */
    fun surfaceTextColor(surface: ArtSurface, dark: Boolean): Color?

    fun menuStroke(roles: ArtStyleRoles): BorderStroke?

    /** Material DropdownMenu 外壳容器的形状（水彩外框自带圆角，外壳用矩形避免二次裁切外扩贴图）。 */
    fun menuContainerShape(default: Shape, dark: Boolean): Shape

    /** Material DropdownMenu 外壳容器底色（水彩用透明，由 menuContent 画纸面或兜底底色）。 */
    fun menuContainerColor(default: Color, dark: Boolean): Color

    /** Material DropdownMenu 外壳的 Material 阴影高度（水彩为 0，阴影改由 menuContent 非裁切绘制）。 */
    val menuShadowElevation: Dp

    /** Material 菜单外壳里面内容层的皮肤（非组合函数；绘制期自检查贴图可用性，缺失时画回退描边）。 */
    fun menuContent(modifier: Modifier, dark: Boolean): Modifier

    /** 细分隔线：占满宽、固定 1dp 占位的一条。 */
    fun divider(modifier: Modifier, color: Color, dark: Boolean): Modifier

    /** 当前浅深模式下的表面贴图清单（drawable id）：根主题据此做后台预解码；没有贴图的主题返回空表。 */
    fun surfaceTextures(resolved: ResolvedArtStyle): List<Int>
}

/**
 * 程序绘制的表面：裁切 + 底色 + 一圈当前主题自己的 [ArtStyleSpec.border]。涂鸦的 [ArtStyleSpec.surface] 走这里。
 */
internal fun ArtStyleSpec.programmaticSurface(
    modifier: Modifier,
    shape: Shape,
    fill: Color,
    strokeColor: Color?,
    strokeWidth: Dp,
    echo: Color?,
    dark: Boolean,
): Modifier = modifier
    .clip(shape)
    .background(fill)
    .then(if (strokeColor != null) border(Modifier, shape, strokeColor, strokeWidth, echo, seed = 1, dark = dark) else Modifier)

/** 当前美术风格对应的完整 spec（两风格穷尽 `when`，无 else）。 */
fun ArtStyle.spec(): ArtStyleSpec = when (this) {
    ArtStyle.Doodle -> DoodleArtStyleSpec
    ArtStyle.Watercolor -> WatercolorArtStyleSpec
}

/** 界面字体模式到 FontFamily 的解析（显式选择时用）；默认字体由当前 spec 的 [ArtStyleSpec.defaultFont] 提供。 */
fun FontMode.fontFamily(): FontFamily = when (this) {
    FontMode.Doodle -> DoodleDisplay
    FontMode.System -> FontFamily.Default
    FontMode.Guofeng -> GuofengDisplay
}

/** 当前美术风格的 spec。 */
val LocalArtStyleSpec = compositionLocalOf<ArtStyleSpec> { DoodleArtStyleSpec }

/** 当前美术风格 × 浅深模式的完整解析结果。 */
val LocalResolvedArtStyle = compositionLocalOf<ResolvedArtStyle> { DoodleArtStyleSpec.resolve(false) }

/** 控件文字禁用 alpha 系数：只乘在文字自身 color.alpha 上一次，不套在外层容器上。 */
fun disabledTextAlphaFactor(enabled: Boolean): Float = if (enabled) 1f else 0.4f

/** 给定文字颜色的禁用态颜色：alpha 只乘一次（baseAlpha × factor），配合表面内容层恒为 1 不产生双 alpha。 */
fun controlTextColor(color: Color, enabled: Boolean): Color =
    if (enabled) color else color.copy(alpha = color.alpha * disabledTextAlphaFactor(false))

/** 平涂分隔线（涂鸦）：1dp 高、调用方给的线色。 */
internal fun flatDivider(modifier: Modifier, color: Color): Modifier =
    modifier.height(1.dp).background(color)
