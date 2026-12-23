package com.tangzhuo.zcode.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ArtSurface
import com.tangzhuo.zcode.ui.theme.ArtSurfaceState
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.artSurface
import com.tangzhuo.zcode.ui.theme.controlTextColor
import com.tangzhuo.zcode.ui.theme.menuSkin
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.rememberSketchShape
import com.tangzhuo.zcode.ui.theme.sketchBorder
import com.tangzhuo.zcode.ui.theme.themedDivider
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 基础控件。尺寸和圆角照 ZCode 设计规范（`docs/design/02-ZCode桌面版界面清单.md` §1）：
 * 基础单位 4px；常规按钮高 28（h-7）；图标默认 16（size-4）；控件圆角 8（rounded-lg），
 * 菜单项圆角 6；日常布局不靠阴影，靠背景对比 + 边框 + 圆角分层。
 */
object ZSizes {
    val iconXs = 12.dp
    val iconSm = 14.dp
    val icon = 16.dp
    val iconMd = 20.dp
    val iconLg = 24.dp
    val controlXs = 20.dp
    val controlSm = 24.dp
    val control = 28.dp
    val controlLg = 32.dp
    val input = 36.dp
    val radiusSm = 4.dp
    val radiusMd = 6.dp
    val radiusLg = 8.dp
    val radiusXl = 12.dp
    val radius2xl = 16.dp
}

val ZRadius = RoundedCornerShape(ZSizes.radiusLg)
val ZRadiusMd = RoundedCornerShape(ZSizes.radiusMd)
val ZRadiusSm = RoundedCornerShape(ZSizes.radiusSm)
val ZRadiusXl = RoundedCornerShape(ZSizes.radiusXl)

/** 菜单内边距：ZCode 菜单默认 p-1、项间距 2px。 */
val ZMenuPadding = PaddingValues(4.dp)
val ZMenuItemSpacing = 2.dp

/**
 * 可点击 + 按下反馈。触摸屏上没有 hover，所以按下时用 ZCode 的 hover 色。
 * 不用水波纹——ZCode 的桌面界面没有这种反馈。
 */
@Composable
fun Modifier.zClickable(
    enabled: Boolean = true,
    role: Role = Role.Button,
    shape: Shape = ZRadiusMd,
    selected: Boolean = false,
    onLongClick: (() -> Unit)? = null,
    onClick: () -> Unit,
): Modifier {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val colors = ZCodeTheme.colors
    return this
        .clip(shape)
        .background(
            when {
                pressed -> colors.hover
                selected -> colors.selected
                else -> Color.Transparent
            },
        )
        .then(
            if (onLongClick == null) {
                Modifier.clickable(interactionSource = interaction, indication = null, enabled = enabled, role = role, onClick = onClick)
            } else {
                Modifier.combinedClickable(interactionSource = interaction, indication = null, enabled = enabled, role = role, onLongClick = onLongClick, onClick = onClick)
            },
        )
}

/** 方形图标按钮。[contentDescription] 给读屏软件说明这个按钮是干什么的。 */
@Composable
fun ZIconButton(
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    size: Dp = ZSizes.control,
    iconSize: Dp = ZSizes.icon,
    tint: Color = ZCodeTheme.colors.foregroundSubtle,
    selected: Boolean = false,
    enabled: Boolean = true,
    contentDescription: String? = null,
) {
    // 涂鸦保持原来的 6dp 圆角；水彩用轻微角差的小圆角盒。
    val shape = rememberArtStyleShape(ZSizes.radiusMd, ZRadiusMd)
    Box(
        modifier = modifier
            .size(size)
            .zClickable(enabled = enabled, selected = selected, shape = shape, onClick = onClick)
            .padding((size - iconSize) / 2),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = contentDescription, tint = tint.copy(alpha = if (enabled) tint.alpha else tint.alpha * 0.4f))
    }
}

/**
 * 放涂鸦风图标（LibTV 生成的贴纸，见 DoodleIcons.kt）的小按钮：尺寸体系和 [ZIconButton] 一样，
 * 区别是图标是彩色的图、不跟着主题着色。[selected] 时底色高亮（比如录屏进行中）。
 * 现在用在浏览器面板工具条的「截图」「录屏」两个按钮上。
 */
@Composable
fun DoodleIconButton(
    icon: DoodleIcon,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    size: Dp = ZSizes.control,
    iconSize: Dp = ZSizes.iconMd,
    enabled: Boolean = true,
    selected: Boolean = false,
    contentDescription: String? = null,
) {
    val shape = rememberArtStyleShape(ZSizes.radiusMd, ZRadiusMd)
    Box(
        modifier = modifier
            .size(size)
            .zClickable(enabled = enabled, selected = selected, shape = shape, onClick = onClick)
            .padding((size - iconSize) / 2),
        contentAlignment = Alignment.Center,
    ) {
        DoodleImage(icon, size = iconSize, modifier = Modifier.alpha(if (enabled) 1f else 0.4f), contentDescription = contentDescription)
    }
}

/**
 * 文字按钮：高 28，圆角 8。[primary] 用 ZCode 的黑 / 白主色；[secondary] 是浅底色（上游的 secondary 按钮，
 * 比如「添加模型」）；[outline] 只有一圈边框（上游的 outline 按钮，比如「刷新」）；都不指定就是透明的 ghost。
 *
 * 皮肤走主题的表面契约（`artSurface`）：涂鸦照旧画上面说的底色和墨线；水彩按种类铺笔触贴图——
 * 主按钮水蓝、次按钮和描边按钮中性、危险按钮珊瑚、ghost 不画底，上面的字由主题给（配贴图的颜色）。
 */
@Composable
fun ZButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    primary: Boolean = false,
    secondary: Boolean = false,
    outline: Boolean = false,
    danger: Boolean = false,
    enabled: Boolean = true,
    icon: ImageVector? = null,
    contentDescription: String? = null,
    /** 进行中：文字前面换成转圈，按钮点不动（上游「保存中」的保存按钮）。 */
    loading: Boolean = false,
    /** 大一号（上游 size=lg）：高 32、图标 16。套餐卡的主操作、弹窗的按钮用这种。 */
    large: Boolean = false,
) {
    val spec = LocalArtStyleSpec.current
    val dark = LocalResolvedArtStyle.current.dark
    val zcode = ZCodeTheme.colors
    val material = androidx.compose.material3.MaterialTheme.colorScheme
    val background = when {
        danger -> material.error
        primary -> zcode.brand
        secondary -> zcode.tag
        else -> Color.Transparent
    }
    val surfaceKind = when {
        danger -> ArtSurface.ButtonDanger
        primary -> ArtSurface.ButtonPrimary
        secondary -> ArtSurface.ButtonSecondary
        outline -> ArtSurface.ButtonOutline
        else -> ArtSurface.ButtonGhost
    }
    // 水彩的实心按钮是一张带颜色的贴图，上面的字要配贴图：主题给了就用它；涂鸦给的是 null，沿用下面按 Material 算的。
    val texturedText = spec.surfaceTextColor(surfaceKind, dark)
    val foreground = when {
        texturedText != null -> texturedText
        danger -> material.onError
        // 主按钮文字由各主题的 Material onPrimary 提供：涂鸦是黑/白反色（水彩主按钮不走这里，走主题表面字色）。
        primary -> material.onPrimary
        else -> material.onSurface
    }
    val iconSize = if (large) ZSizes.icon else ZSizes.iconSm
    // 涂鸦皮肤：按钮是一枚手画的小框（圆角略不规整）；描边按钮的边是墨线。
    val shape = rememberSketchShape(ZSizes.radiusLg, seed = 5, wobble = 0.6.dp)
    Row(
        modifier = modifier
            .height(if (large) ZSizes.controlLg else ZSizes.control)
            // 底色、描边照旧算好传给主题（涂鸦按原样画）；水彩不画底、按种类铺笔触贴图，禁用时整块变淡。
            .artSurface(
                surface = surfaceKind,
                shape = shape,
                fill = background,
                border = if (outline) DoodleTheme.colors.ink else null,
                borderWidth = 1.1.dp,
                state = ArtSurfaceState(enabled = enabled),
            )
            .zClickable(enabled = enabled && !loading, shape = shape, onClick = onClick)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        when {
            loading -> spec.progressIndicator(Modifier, foreground, iconSize, 1.5.dp)
            icon != null -> Icon(icon, contentDescription = contentDescription, tint = foreground.copy(alpha = if (enabled) 1f else 0.4f), modifier = Modifier.size(iconSize))
        }
        // 文字禁用 alpha 只在这里设一次（表面层不再对子树套 alpha，避免 0.4×0.4=0.16 的双 alpha）。
        Text(text, style = ZCodeType.uiBaseMedium, color = foreground.copy(alpha = if (enabled) 1f else 0.4f), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * 下拉选择（上游的 Select）：高 36 的触发器，左边是当前值（没选时是 [placeholder]），右边一个小箭头；
 * 点开是菜单，选中的那一项打勾。[options] 是「值 to 文字」。
 *
 * [description] 给出每个选项的说明（上游 SelectRichItem）：选项变成两行，菜单和触发器一样宽，说明在里面折行。
 * [badge] 是选项标题右边的小标签（比如动态工作流里的「默认」）。
 */
@Composable
fun ZSelect(
    value: String?,
    options: List<Pair<String, String>>,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    enabled: Boolean = true,
    /** 每个选项前面的小图标（按选项的值取）。 */
    icon: ((String) -> ImageVector)? = null,
    description: ((String) -> String?)? = null,
    badge: ((String) -> String?)? = null,
) {
    var open by remember { mutableStateOf(false) }
    val rich = description != null || badge != null
    var triggerWidth by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val colors = ZCodeTheme.colors
    val material = androidx.compose.material3.MaterialTheme.colorScheme
    val selected = options.firstOrNull { it.first == value }
    val triggerShape = rememberSketchShape(ZSizes.radiusLg, seed = 6, wobble = 0.6.dp)
    Box(modifier) {
        Row(
            Modifier
                .fillMaxWidth()
                .height(ZSizes.input)
                .onSizeChanged { triggerWidth = it.width }
                // 输入面的皮肤：涂鸦是卡片底 + 一圈墨线；水彩铺输入框贴图（禁用时整块变淡）。
                .artSurface(
                    surface = ArtSurface.Input,
                    shape = triggerShape,
                    fill = colors.card,
                    border = DoodleTheme.colors.inkSoft,
                    borderWidth = 1.1.dp,
                    state = ArtSurfaceState(focused = open, enabled = enabled),
                )
                .zClickable(enabled = enabled, shape = triggerShape) { open = true }
                .padding(start = 12.dp, end = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (selected != null && icon != null) Icon(icon(selected.first), contentDescription = null, tint = material.onSurface, modifier = Modifier.size(ZSizes.icon))
            Text(
                selected?.second ?: placeholder,
                style = ZCodeType.uiBase,
                // 禁用文字只在自己的 color.alpha 上乘一次 0.4（表面内容层 alpha 恒为 1，不再叠乘）。
                color = controlTextColor(if (selected != null) material.onSurface else colors.foregroundSubtlest, enabled),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Icon(ZIcons.ChevronDown, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(ZSizes.icon))
        }
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            // 带说明的选项文字长：菜单和触发器一样宽，不让最长的一条把它撑出屏幕。
            val itemModifier = if (rich && triggerWidth > 0) {
                Modifier.width(with(density) { (triggerWidth - 2 * ZMenuPadding.calculateLeftPadding(LayoutDirection.Ltr).roundToPx()).toDp() })
            } else {
                Modifier
            }
            options.forEach { (optionValue, label) ->
                ZMenuItem(
                    text = label,
                    selected = optionValue == value,
                    icon = icon?.invoke(optionValue)?.takeIf { optionValue != value },
                    description = description?.invoke(optionValue),
                    badge = badge?.invoke(optionValue),
                    modifier = itemModifier,
                ) {
                    open = false
                    onSelect(optionValue)
                }
            }
        }
    }
}

/** 链接样的文字操作（上游的 link 按钮：套餐卡里的「管理」「解绑」、「获取 API Key」）。主色、中等字重。 */
@Composable
fun ZLinkButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val material = androidx.compose.material3.MaterialTheme.colorScheme
    val shape = rememberArtStyleShape(ZSizes.radiusSm, ZRadiusSm)
    Text(
        text,
        style = ZCodeType.uiBaseMedium,
        color = material.primary.copy(alpha = if (enabled) 1f else 0.5f),
        maxLines = 1,
        modifier = modifier
            .clip(shape)
            .zClickable(enabled = enabled, shape = shape, onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 2.dp),
    )
}

/**
 * 字段旁边的帮助图标（上游 ModelConfigHelp 的 CircleHelp）。触屏没有悬停提示，点一下用对话框显示说明；
 * [text] 是 ZCode 语言包里的帮助文案（带 Markdown）。
 */
@Composable
fun ZHelpIcon(text: String, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    Box(
        modifier
            .size(28.dp)
            .clip(ZRadiusMd)
            .zClickable(shape = ZRadiusMd) { open = true },
        contentAlignment = Alignment.Center,
    ) {
        Icon(ZIcons.CircleHelp, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
    }
    if (open) {
        ZDialog(onDismissRequest = { open = false }) {
            ZMarkdown(text)
        }
    }
}

/**
 * 侧栏 / 菜单里的一行：高 28，图标 16，文字 14。选中态用 selected 色。
 * [trailing] 在最右侧；[detail] 紧跟在文字后面（计数、状态等）。
 */
@Composable
fun ZRow(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    selected: Boolean = false,
    enabled: Boolean = true,
    detail: String? = null,
    onLongClick: (() -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val colors = ZCodeTheme.colors
    val material = androidx.compose.material3.MaterialTheme.colorScheme
    Row(
        modifier = modifier
            .fillMaxWidth()
            .height(ZSizes.control)
            .zClickable(enabled = enabled, selected = selected, onLongClick = onLongClick, onClick = onClick)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(ZSizes.icon))
        Text(text, style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = trailing == null && detail == null))
        if (detail != null) Text(detail, style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1)
        if (trailing != null) {
            Spacer(Modifier.weight(1f))
            trailing()
        }
    }
}

/** 细分隔线：占位固定 1dp。涂鸦是边框色；水彩贴图画在框的中线（向上下溢出一点），不改变行距。 */
@Composable
fun ZDivider(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(1.dp).themedDivider())
}

@Composable
fun ZBadge(text: String, modifier: Modifier = Modifier) {
    val shape = rememberArtStyleShape(ZSizes.radiusSm, ZRadiusSm)
    Text(
        text,
        modifier = modifier.clip(shape).background(ZCodeTheme.colors.tag).padding(horizontal = 6.dp).defaultMinSize(minHeight = 16.dp),
        style = ZCodeType.uiXs,
        color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/**
 * 菜单里的一项：高 28，圆角 6。选中项前面带一个勾，没选中的留同样的位置对齐；带 [icon] 的把它画在勾的位置
 * （上游「重命名」「删除」这类带图标的菜单项）。禁用的变淡、点不动。
 * 带 [description] 的是两行的项（上游 SelectRichItem）：图标大一号，标题下面是说明；[badge] 跟在标题右边。
 */
@Composable
fun ZMenuItem(
    text: String,
    selected: Boolean = false,
    danger: Boolean = false,
    enabled: Boolean = true,
    icon: ImageVector? = null,
    description: String? = null,
    badge: String? = null,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val material = androidx.compose.material3.MaterialTheme.colorScheme
    val roles = LocalResolvedArtStyle.current.roles
    val itemShape = rememberArtStyleShape(ZSizes.radiusMd, ZRadiusMd)
    // 选中项的对勾颜色由主题角色直接提供（涂鸦主文字色）。
    val selectedTint = roles.menuSelectedCheck
    val rich = description != null
    val iconSize = if (rich) 18.dp else ZSizes.iconSm
    Row(
        modifier
            .fillMaxWidth()
            .then(if (rich) Modifier else Modifier.height(ZSizes.control))
            .zClickable(enabled = enabled, shape = itemShape, onClick = onClick)
            .alpha(if (enabled) 1f else 0.4f)
            .padding(horizontal = 8.dp, vertical = if (rich) 6.dp else 0.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(if (rich) 18.dp else ZSizes.icon), contentAlignment = Alignment.Center) {
            when {
                selected -> Icon(ZIcons.Check, contentDescription = null, tint = selectedTint, modifier = Modifier.size(iconSize))
                icon != null -> Icon(icon, contentDescription = null, tint = if (danger) material.error else ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(iconSize))
            }
        }
        Spacer(Modifier.width(6.dp))
        if (rich || badge != null) {
            Column {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(text, style = ZCodeType.uiBase, color = if (danger) material.error else material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    badge?.let { ZBadge(it) }
                }
                description?.let { Text(it, style = ZCodeType.uiSm.copy(lineHeight = 20.sp), color = ZCodeTheme.colors.foregroundSubtle) }
            }
        } else {
            Text(text, style = ZCodeType.uiBase, color = if (danger) material.error else material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * 方形的勾选框（上游 components/ui/checkbox.tsx）：16 的方框、圆角 2；没勾上是一圈边框，勾上是主色底加一个勾。
 * 四周留 12 的点按区，触屏上好点。[onCheckedChange] 为空是只读的。
 */
@Composable
fun ZCheckbox(checked: Boolean, onCheckedChange: ((Boolean) -> Unit)?, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val roles = LocalResolvedArtStyle.current.roles
    // 涂鸦是手画小方框，水彩是干净圆角小方框；勾选底、边与对勾色均取当前主题角色色。
    val shape = rememberSketchShape(3.dp, seed = 9, wobble = 0.5.dp)
    val fill = if (checked) roles.checkboxCheckedFill else roles.checkboxUncheckedFill
    val border = if (checked) roles.checkboxCheckedBorder else roles.checkboxUncheckedBorder
    // 对勾颜色由主题角色提供：对勾色由主题角色提供，保证与选中底对比度 ≥ 3:1。
    val checkTint = roles.checkboxCheckTint
    Box(
        modifier
            .padding(12.dp)
            .size(16.dp)
            .alpha(if (enabled) 1f else 0.4f)
            .clip(shape)
            .background(fill)
            .sketchBorder(shape, border, width = 1.2.dp)
            .then(
                if (onCheckedChange != null) Modifier.zClickable(enabled = enabled, role = Role.Checkbox, shape = shape) { onCheckedChange(!checked) } else Modifier,
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (checked) Icon(ZIcons.Check, contentDescription = null, tint = checkTint, modifier = Modifier.size(12.dp))
    }
}

/** 菜单里的分组分隔线：上下各留 3、中间 1dp，占位和原来完全一样；水彩贴图画在中间并溢出，不改占位。 */
@Composable
fun ZMenuDivider() {
    Box(Modifier.fillMaxWidth().padding(vertical = 3.dp).height(1.dp).themedDivider())
}

/**
 * 下拉菜单的外壳：菜单底色、8 的圆角、一圈边框，内边距和项间距照 ZCode 的规范。
 * 外壳本身是 Material 的 DropdownMenu：形状、底色、边线（[ArtStyleSpec.menuStroke]）、阴影交给它；
 * 外壳里面内容这一层再铺主题的皮肤（[ArtStyleSpec.menuContent]）——涂鸦什么都不铺，水彩在这里把菜单外框贴图往上、下各外扩固定 8dp 画出来（纯绘制溢出，不改尺寸和内边距）。
 */
@Composable
fun ZMenu(expanded: Boolean, onDismissRequest: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val spec = LocalArtStyleSpec.current
    val resolved = LocalResolvedArtStyle.current
    val dark = resolved.dark
    val defaultMenuShape = rememberSketchShape(ZSizes.radiusLg, seed = 7, wobble = 0.8.dp)
    androidx.compose.material3.DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismissRequest,
        shape = spec.menuContainerShape(defaultMenuShape, dark),
        containerColor = spec.menuContainerColor(ZCodeTheme.colors.menu, dark),
        border = spec.menuStroke(resolved.roles),
        tonalElevation = 0.dp,
        shadowElevation = spec.menuShadowElevation,
    ) {
        Column(Modifier.menuSkin().padding(ZMenuPadding), verticalArrangement = Arrangement.spacedBy(ZMenuItemSpacing), content = content)
    }
}

/**
 * 对话框：卡片底色。涂鸦下是一张手画了边的卡片（主笔加补笔的墨线框）；
 * 水彩是专用外框贴图（实底面板铺在内容下面，标题线按固定标题带切），内边距和标题排布与原来完全一样。
 */
@Composable
fun ZDialog(onDismissRequest: () -> Unit, title: String? = null, content: @Composable ColumnScope.() -> Unit) {
    val doodle = DoodleTheme.colors
    val spec = LocalArtStyleSpec.current
    val shape = rememberSketchShape(ZSizes.radius2xl, seed = 8, wobble = 1.2.dp)
    // 有没有标题只传一个布尔值：水彩据此挑专用对话框外框（素材不内嵌标题线），不测量标题、不传标题带高度。
    Dialog(onDismissRequest = onDismissRequest) {
        Column(
            Modifier
                .shadow(8.dp, shape)
                // 底色、描边照旧传给主题（涂鸦按原样画）；水彩把专用外框贴图铺在内容下面。
                .artSurface(
                    surface = ArtSurface.Dialog,
                    shape = shape,
                    fill = ZCodeTheme.colors.card,
                    border = doodle.ink,
                    borderWidth = 1.4.dp,
                    echo = doodle.inkEcho,
                    state = ArtSurfaceState(titled = title != null),
                )
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (title != null) Text(title, style = ZCodeType.uiLg, color = androidx.compose.material3.MaterialTheme.colorScheme.onSurface)
            content()
        }
    }
}

/**
 * 单行输入框：高 36、圆角 8、卡片底色加一圈边框（ZCode 的 Input 组件）。
 * 聚焦时边框加深，不另加光圈。
 *
 * [password]：密码框，输入内容遮住，键盘按密码类型弹（不联想、不自动更正）。
 * [onSearch]：不为空时键盘的回车键变成「搜索」，按下调它（用来收起键盘或选中第一条结果）。
 * [focusRequester]：要一出现就聚焦时传进来，由调用方 `requestFocus()`。
 * [readOnly]：能聚焦、能选中复制，但改不了（比禁用清楚：文字不变淡）。
 * [mono]：等宽字体（模型 ID、接口地址这类技术内容）。
 * [numeric]：只输数字，弹数字键盘。
 * [singleLine] 为 false 时是多行输入，[minLines] 是最少显示几行；高度由调用方用 modifier 定。
 * [align]：文字靠哪边（数字输入框靠右）。
 * [error]：内容不合规时打开。涂鸦照旧画边线（这个标记对涂鸦没有可见变化）；水彩换成错误态的输入框贴图，
 * 和聚焦互斥时错误优先。只是边线状态，提示文字由调用方自己放在输入框旁边。
 *
 * 皮肤走主题的表面契约（`artSurface`）：涂鸦是卡片底 + 手绘墨线（聚焦加重），
 * 水彩铺输入框贴图（常态 / 聚焦 / 错误三张）。
 */
@Composable
fun ZTextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    singleLine: Boolean = true,
    enabled: Boolean = true,
    password: Boolean = false,
    onSearch: (() -> Unit)? = null,
    focusRequester: FocusRequester? = null,
    readOnly: Boolean = false,
    mono: Boolean = false,
    numeric: Boolean = false,
    minLines: Int = 1,
    align: TextAlign? = null,
    error: Boolean = false,
    /** 文字右边的留白。里面还要放别的东西时（比如后缀「px」）把它留出来。 */
    endPadding: Dp = 12.dp,
    /** 文字左边的留白。里面还要放别的东西时（比如搜索图标）把它留出来。 */
    startPadding: Dp = 12.dp,
) {
    val colors = ZCodeTheme.colors
    val material = androidx.compose.material3.MaterialTheme.colorScheme
    val roles = LocalResolvedArtStyle.current.roles
    val fieldShape = rememberSketchShape(ZSizes.radiusLg, seed = 6, wobble = 0.6.dp)
    val interaction = remember { MutableInteractionSource() }
    val isFocused by interaction.collectIsFocusedAsState()
    val keyboard = remember(password, numeric, onSearch, singleLine) {
        KeyboardOptions(
            keyboardType = when {
                password -> KeyboardType.Password
                numeric -> KeyboardType.Number
                else -> KeyboardType.Text
            },
            autoCorrectEnabled = !password,
            imeAction = if (onSearch != null) ImeAction.Search else if (singleLine) ImeAction.Done else ImeAction.Default,
        )
    }
    androidx.compose.foundation.text.BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = singleLine,
        enabled = enabled,
        readOnly = readOnly,
        minLines = if (singleLine) 1 else minLines,
        textStyle = (if (mono) ZCodeType.uiBase.copy(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace) else ZCodeType.uiBase)
            .copy(color = controlTextColor(material.onSurface, enabled), textAlign = align ?: TextAlign.Unspecified),
        cursorBrush = androidx.compose.ui.graphics.SolidColor(material.onSurface),
        interactionSource = interaction,
        keyboardOptions = keyboard,
        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { onSearch?.invoke() }, onDone = { onSearch?.invoke() }),
        visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
        decorationBox = { inner ->
            androidx.compose.foundation.layout.Box(
                Modifier.padding(start = startPadding, end = endPadding, top = if (singleLine) 0.dp else 10.dp, bottom = if (singleLine) 0.dp else 10.dp),
                contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart,
            ) {
                if (value.isEmpty() && placeholder.isNotEmpty()) {
                    Text(
                        placeholder,
                        style = ZCodeType.uiBase.copy(textAlign = align ?: TextAlign.Unspecified),
                        color = controlTextColor(colors.foregroundSubtlest, enabled),
                        maxLines = if (singleLine) 1 else Int.MAX_VALUE,
                        modifier = if (singleLine) Modifier.fillMaxWidth() else Modifier,
                    )
                }
                inner()
            }
        },
        modifier = modifier
            .then(if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier)
            .then(if (singleLine) Modifier.height(ZSizes.input) else Modifier)
            // 边线颜色由主题角色提供：涂鸦墨线（聚焦加重），主题静置细墨线、聚焦玉绿线；
            // 水彩不看这两个颜色，按状态铺输入框贴图（禁用时整块变淡）。
            .artSurface(
                surface = ArtSurface.Input,
                shape = fieldShape,
                fill = colors.card,
                border = if (isFocused) roles.fieldBorderFocused else roles.fieldBorderIdle,
                borderWidth = if (isFocused) 1.5.dp else 1.1.dp,
                state = ArtSurfaceState(focused = isFocused, error = error, enabled = enabled),
            ),
    )
}

@Composable
fun ZSpacer(width: Dp = 0.dp, height: Dp = 0.dp) = Box(Modifier.width(width).height(height))
