package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.settingsScopeProject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.ui.theme.ArtSurface
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.artSurface

/**
 * 「用户级 / 项目级」资源页的通用部件（上游 `PluginsSection.tsx` 的外壳、`SettingsResourceGroup.tsx`、
 * `SettingsResourceHeaderActions.tsx`、`PluginScopeMenu.tsx`、`PluginInstallEmptyState.tsx`）：
 * 插件、MCP、技能、命令、钩子、子智能体这几页共用。
 *
 * 桌面版是「作用域菜单 | 标签和计数 | 右侧搜索框」一行；手机上放不下，改成两行：第一行是作用域按钮、标签和计数、操作按钮，
 * 第二行搜索框占满。桌面版的作用域菜单是「用户」加一个「项目」子菜单；手机上拍平成一个列表。
 */

/** 项目超过这个数，作用域菜单里才出现搜索框（上游 PROJECT_SEARCH_THRESHOLD）。 */
const val SCOPE_PROJECT_SEARCH_THRESHOLD = 8

/**
 * 作用域按钮（上游 PluginScopeMenu 的触发器）：「设备 · 作用域」加一个下拉箭头。点开选「用户」或者某个项目。
 * 按钮文字是「本机 · 用户」或「本机 · 项目名」，两段之间那个点是最淡的颜色。
 */
@Composable
fun ScopeMenuButton(scope: SettingsScope, projects: List<JsonObject>, modifier: Modifier = Modifier, enabled: Boolean = true, onSelect: (SettingsScope) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val project = settingsScopeProject(scope, projects)
    val scopeName = project?.str("name") ?: Zh.SETTINGS_PLUGIN_SCOPE_USER
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Box(modifier) {
        Row(
            Modifier
                .height(28.dp)
                .clip(rememberArtStyleShape(14.dp, CircleShape))
                .border(1.dp, material.outline, rememberArtStyleShape(14.dp, CircleShape))
                .zClickable(enabled = enabled, shape = rememberArtStyleShape(14.dp, CircleShape)) { open = true }
                .padding(start = 10.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(if (project == null) ZIcons.Monitor else ZIcons.Folder, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(16.dp))
            Text(
                buildAnnotatedString {
                    append(Zh.SETTINGS_SCOPE_LOCAL_DEVICE)
                    withStyle(SpanStyle(color = colors.foregroundSubtlest)) { append(" · ") }
                    append(scopeName)
                },
                style = ZCodeType.uiBaseMedium,
                color = material.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 224.dp),
            )
            Icon(ZIcons.ChevronDown, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(16.dp))
        }
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            ScopeMenuItems(scope, projects) {
                open = false
                onSelect(it)
            }
        }
    }
}

/** 作用域菜单的内容：分组标题「本机」、「用户」、然后是各个项目。项目多了（超过 [SCOPE_PROJECT_SEARCH_THRESHOLD]）先给一个搜索框。 */
@Composable
private fun ScopeMenuItems(scope: SettingsScope, projects: List<JsonObject>, onSelect: (SettingsScope) -> Unit) {
    val subtle = ZCodeTheme.colors.foregroundSubtle
    Text(
        Zh.SETTINGS_SCOPE_LOCAL_DEVICE,
        style = ZCodeType.uiSm.copy(fontWeight = FontWeight.Medium),
        color = subtle,
        modifier = Modifier.width(SCOPE_MENU_WIDTH).padding(horizontal = 8.dp, vertical = 6.dp),
    )
    var query by remember { mutableStateOf("") }
    if (projects.size > SCOPE_PROJECT_SEARCH_THRESHOLD) {
        ZTextField(
            value = query,
            onValueChange = { query = it },
            modifier = Modifier.width(SCOPE_MENU_WIDTH).padding(horizontal = 4.dp),
            placeholder = Zh.SETTINGS_SCOPE_SEARCH_PROJECTS,
        )
    }
    ZMenuItem(
        text = Zh.SETTINGS_PLUGIN_SCOPE_USER,
        selected = scope is SettingsScope.User,
        icon = ZIcons.CircleUserRound.takeIf { scope !is SettingsScope.User },
        modifier = Modifier.width(SCOPE_MENU_WIDTH),
        onClick = { onSelect(SettingsScope.User) },
    )
    val keyword = query.trim()
    val visible = if (keyword.isEmpty()) projects else projects.filter { it.str("name").orEmpty().contains(keyword, ignoreCase = true) }
    if (keyword.isNotEmpty() && visible.isEmpty()) {
        Text(Zh.SETTINGS_SCOPE_NO_MATCHING_PROJECTS, style = ZCodeType.uiBase, color = subtle, modifier = Modifier.width(SCOPE_MENU_WIDTH).padding(horizontal = 8.dp, vertical = 8.dp))
    }
    // 同名的项目分不清是哪一个时，标题里带上它的上一级目录（上游的做法）。
    val nameCounts = visible.groupingBy { it.str("name").orEmpty() }.eachCount()
    visible.forEach { project ->
        val selected = scope is SettingsScope.Project && scope.projectId == project.str("id")
        val label = project.str("name").orEmpty()
        val shownName = if ((nameCounts[label] ?: 0) > 1) StringsSettings.SCOPE_PROJECT_LABEL.replace("{name}", label).replace("{dir}", projectDirLabel(project)) else label
        ZMenuItem(
            text = shownName,
            selected = selected,
            icon = ZIcons.Folder.takeIf { !selected },
            modifier = Modifier.width(SCOPE_MENU_WIDTH),
            onClick = { project.str("id")?.let { onSelect(SettingsScope.Project(it)) } },
        )
    }
}

private fun projectDirLabel(project: JsonObject): String = projectRootPath(project)?.trimEnd('/')?.substringAfterLast('/').orEmpty()

private val SCOPE_MENU_WIDTH = 256.dp

/**
 * 资源页顶部：第一行是作用域按钮、标题和计数、右侧的操作按钮；第二行是搜索框。
 * [scope] 和 [onScopeSelect] 不传时没有作用域按钮（比如只看用户级内容的页面）。
 */
@Composable
fun ResourceToolbar(
    title: String,
    count: Int,
    query: String,
    onQueryChange: (String) -> Unit,
    searchPlaceholder: String,
    modifier: Modifier = Modifier,
    scope: SettingsScope? = null,
    projects: List<JsonObject> = emptyList(),
    onScopeSelect: ((SettingsScope) -> Unit)? = null,
    actions: (@Composable RowScope.() -> Unit)? = null,
) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (scope != null && onScopeSelect != null) ScopeMenuButton(scope, projects, onSelect = onScopeSelect)
            Row(Modifier.weight(1f).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(count.toString(), style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
            }
            if (actions != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = actions)
        }
        SearchField(query, onQueryChange, Modifier.fillMaxWidth(), placeholder = searchPlaceholder)
    }
}

/** 带放大镜和清空按钮的搜索框（上游 SettingsSearchInput）。有内容时右边出现「清空搜索」。 */
@Composable
fun SearchField(query: String, onQueryChange: (String) -> Unit, modifier: Modifier = Modifier, placeholder: String = "") {
    val keyboard = LocalFocusManager.current
    Box(modifier) {
        ZTextField(
            value = query,
            onValueChange = onQueryChange,
            modifier = Modifier.fillMaxWidth(),
            placeholder = placeholder,
            startPadding = 36.dp,
            endPadding = 36.dp,
            onSearch = { keyboard.clearFocus() },
        )
        Icon(ZIcons.Search, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.align(Alignment.CenterStart).padding(start = 12.dp).size(16.dp))
        if (query.isNotEmpty()) {
            ZIconButton(ZIcons.X, onClick = { onQueryChange("") }, modifier = Modifier.align(Alignment.CenterEnd), contentDescription = Zh.SETTINGS_SEARCH_CLEAR)
        }
    }
}

/** 分组头（上游 SettingsResourceGroup）：标题、计数，右边是这一组的操作按钮。 */
@Composable
fun ResourceGroupHeader(title: String, count: Int?, modifier: Modifier = Modifier, actions: (@Composable RowScope.() -> Unit)? = null) {
    Row(modifier.fillMaxWidth().height(28.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.weight(1f).padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (count != null) Text(count.toString(), style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        }
        if (actions != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = actions)
    }
}

/**
 * 「更多操作」按钮（上游 SettingsResourceHeaderActions）：带边框的 28 方框，点开是菜单。
 * [content] 里放菜单项；每一项点了之后要调 [ColumnScope] 之外传进来的 `close` 把菜单收起。
 */
@Composable
fun MoreActionsButton(content: @Composable ColumnScope.(close: () -> Unit) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val outline = MaterialTheme.colorScheme.outline
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Box(Modifier.size(28.dp).clip(shape).border(1.dp, outline, shape).zClickable(shape = shape) { open = true }, contentAlignment = Alignment.Center) {
        Icon(ZIcons.MoreHorizontal, contentDescription = Zh.SETTINGS_RESOURCE_ACTIONS_MORE, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(16.dp))
    }
    ZMenu(expanded = open, onDismissRequest = { open = false }) {
        content { open = false }
    }
}

/**
 * 列表容器（上游 SettingsResourceList）：圆角 12、浅底色，行与行之间一条细线。
 * 里面只放 [ResourceListRow]；细线是容器的底色从行间 1dp 的缝隙里露出来的。
 */
@Composable
fun ResourceList(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(MaterialTheme.colorScheme.outline.copy(alpha = 0.5f)),
        verticalArrangement = Arrangement.spacedBy(1.dp),
        content = content,
    )
}

/**
 * 列表里的一行：左边 36 的图标槽，中间是名称、徽标和说明，右边是操作（开关、按钮）。
 * [onClick] 不为空时整行可点（打开编辑或详情）；[detail] 是挂在名称和说明下面的补充行（失败原因、信任状态）；
 * [below] 是挂在整行下面、占满一行的一块（比如子智能体行里改模型和档位的控件）。
 */
@Composable
fun ResourceListRow(
    name: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    /** 自定义的图标内容（插件的头像）；传了它就不看 [icon]。 */
    iconContent: (@Composable BoxScope.() -> Unit)? = null,
    badges: (@Composable RowScope.() -> Unit)? = null,
    description: String? = null,
    descriptionMaxLines: Int = 1,
    detail: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null,
    actions: (@Composable RowScope.() -> Unit)? = null,
    below: (@Composable () -> Unit)? = null,
) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Column(modifier.fillMaxWidth().background(colors.surface)) {
        Row(
            Modifier
                .fillMaxWidth()
                .then(if (onClick != null) Modifier.zClickable(shape = RectangleShape, onClick = onClick) else Modifier)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(Modifier.size(36.dp).clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(material.background), contentAlignment = Alignment.Center) {
                if (iconContent != null) {
                    iconContent()
                } else if (icon != null) {
                    Icon(icon, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                }
            }
            Column(Modifier.weight(1f)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(name, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (badges != null) Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically, content = badges)
                }
                if (!description.isNullOrEmpty()) {
                    Text(
                        description,
                        style = ZCodeType.uiSm,
                        color = colors.foregroundSubtle,
                        maxLines = descriptionMaxLines,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                }
                detail?.invoke()
            }
            if (actions != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = actions)
        }
        if (below != null) Box(Modifier.fillMaxWidth().padding(start = 64.dp, end = 16.dp, bottom = 12.dp)) { below() }
    }
}
/** 虚线边框（上游的 `border border-dashed border-border`）：圆角 12、线宽 1、虚线的段和间隔各 3。 */
fun Modifier.dashedBorder(outline: Color, cornerRadius: Int = 12): Modifier = drawBehind {
    val stroke = 1.dp.toPx()
    val radius = cornerRadius.dp.toPx()
    drawRoundRect(
        color = outline,
        cornerRadius = CornerRadius(radius, radius),
        style = Stroke(width = stroke, pathEffect = PathEffect.dashPathEffect(floatArrayOf(stroke * 3, stroke * 3))),
        topLeft = Offset(stroke / 2, stroke / 2),
        size = Size(size.width - stroke, size.height - stroke),
    )
}

/** 虚线框里的居中提示（上游 PluginSearchEmptyState / PluginLoadingState）：只有一句话。 */
@Composable
fun SettingsDashedNotice(text: String, modifier: Modifier = Modifier) {
    val outline = MaterialTheme.colorScheme.outline
    Text(
        text,
        style = ZCodeType.uiBase,
        color = ZCodeTheme.colors.foregroundSubtle,
        textAlign = TextAlign.Center,
        modifier = modifier.fillMaxWidth().dashedBorder(outline).padding(horizontal = 16.dp, vertical = 40.dp),
    )
}

/**
 * 空态卡（上游 PluginInstallEmptyState）：虚线框里居中的标题、一句说明和几个按钮。
 */
@Composable
fun EmptyStateCard(title: String, modifier: Modifier = Modifier, description: String? = null, actions: (@Composable RowScope.() -> Unit)? = null) {
    val outline = MaterialTheme.colorScheme.outline
    val material = MaterialTheme.colorScheme
    Column(
        modifier.fillMaxWidth().dashedBorder(outline).padding(horizontal = 16.dp, vertical = 40.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(title, style = ZCodeType.uiBaseMedium, color = material.onSurface, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        if (description != null) {
            Text(description, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        }
        if (actions != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = actions)
    }
}

/** 一条横贯的提示（上游的红色错误条和琥珀色的审核提示）。[tone] 决定颜色。 */
enum class NoticeTone { Error, Warning }

@Composable
fun InlineNoticeBar(message: String, tone: NoticeTone, modifier: Modifier = Modifier, icon: ImageVector? = null, action: (@Composable RowScope.() -> Unit)? = null) {
    val material = MaterialTheme.colorScheme
    val colors = ZCodeTheme.colors
    val foreground = if (tone == NoticeTone.Error) material.error else colors.warning
    val rounded = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Row(
        modifier
            .fillMaxWidth()
            .clip(rounded)
            .background(foreground.copy(alpha = 0.10f))
            .border(1.dp, foreground.copy(alpha = 0.30f), rounded)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = foreground, modifier = Modifier.size(16.dp))
        // 错误条的字是红的；提示条只是底色带警告色，字还是正常颜色。
        Text(message, style = ZCodeType.uiBase, color = if (tone == NoticeTone.Error) foreground else material.onSurface, modifier = Modifier.weight(1f))
        if (action != null) action()
    }
}

/** 确认框（上游 ConfirmDialog 的 destructive 变体）：标题、一句说明、「取消」和一个确认按钮。 */
@Composable
fun ConfirmDialog(
    title: String,
    onDismiss: () -> Unit,
    confirmLabel: String = Zh.COMMON_DELETE,
    description: String? = null,
    body: (@Composable () -> Unit)? = null,
    onConfirm: () -> Unit,
) {
    ZDialog(onDismissRequest = onDismiss, title = title) {
        // 说明与正文自己滚动，「取消 / 确认」固定在弹窗底部；
        // 长描述、英文或大字号、小屏时不再把按钮挤出窗口。
        Column(
            modifier = Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (description != null) Text(description, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
            body?.invoke()
        }
        Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZButton(Zh.COMMON_CANCEL, onClick = onDismiss)
            ZButton(confirmLabel, danger = true, onClick = {
                onDismiss()
                onConfirm()
            })
        }
    }
}

/**
 * 新建 / 编辑表单的整页（上游各页的表单视图）：标题、一句说明、卡片里的字段、底部的操作。
 * 打开时在设置的面包屑条上报一项（[breadcrumb]，是这条资源的名字或「新建 ××」），点它返回列表。
 * 操作照上游 SettingsFormActions：左边「删除」（只在编辑时有），右边「保存」和「取消」。
 */
@Composable
fun ResourceFormView(
    breadcrumb: String,
    title: String,
    description: String,
    onCancel: () -> Unit,
    onSave: () -> Unit,
    modifier: Modifier = Modifier,
    canSave: Boolean = true,
    saving: Boolean = false,
    saveLabel: String = Zh.COMMON_SAVE,
    onDelete: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val breadcrumbState = LocalSettingsBreadcrumb.current
    DisposableEffect(breadcrumb, breadcrumbState) {
        breadcrumbState?.value = listOf(SettingsBreadcrumbItem(breadcrumb) { onCancel() })
        onDispose { breadcrumbState?.value = emptyList() }
    }
    val outline = MaterialTheme.colorScheme.outline
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = ZCodeType.uiXl, color = MaterialTheme.colorScheme.onSurface)
            Text(description, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
        }
        val formCardShape = rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))
        Column(Modifier.fillMaxWidth().artSurface(ArtSurface.Card, formCardShape, ZCodeTheme.colors.card, DoodleTheme.colors.inkSoft, 1.1.dp).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
        Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            if (onDelete != null) {
                ZButton(Zh.COMMON_DELETE, danger = true, icon = ZIcons.Trash2, enabled = !saving, onClick = onDelete)
            }
            Spacer(Modifier.weight(1f))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                ZButton(Zh.COMMON_CANCEL, enabled = !saving, onClick = onCancel)
                ZButton(saveLabel, primary = true, enabled = canSave && !saving, loading = saving, onClick = onSave)
            }
        }
    }
}

/** 表单里的一个字段：名字在上，控件在下；可以带一句说明。[modifier] 给并排的几个字段分宽度用。 */
@Composable
fun FormField(label: String, modifier: Modifier = Modifier, hint: String? = null, error: String? = null, content: @Composable () -> Unit) {
    val material = MaterialTheme.colorScheme
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
        content()
        if (error != null) {
            Text(error, style = ZCodeType.uiBase, color = material.error)
        } else if (hint != null) {
            Text(hint, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        }
    }
}

/** 并排的两个字段（桌面上两列、窄屏一列的那种）；手机上宽度够，仍然并排。 */
@Composable
fun FormFieldsRow(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), content = content)
}

/** 表单里的下拉选择：占满一行，用通用的下拉控件。 */
@Composable
fun FormSelect(value: String?, options: List<Pair<String, String>>, onSelect: (String) -> Unit, enabled: Boolean = true, modifier: Modifier = Modifier) {
    ZSelect(value = value, options = options, onSelect = onSelect, modifier = modifier.fillMaxWidth(), enabled = enabled)
}
