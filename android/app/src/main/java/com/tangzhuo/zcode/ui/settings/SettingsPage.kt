package com.tangzhuo.zcode.ui.settings

import android.view.Gravity
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/** 面包屑里的一级。[onClick] 为空表示就是当前位置，点不动。 */
class SettingsBreadcrumbItem(val label: String, val onClick: (() -> Unit)?)

/**
 * 分区内容用它登记面包屑里分区名后面的各级（比如「模型设置 › 某供应商 › 添加供应商」）。
 * 顶栏会显示「分区名（点一下回到分区首页）› …」。
 */
val LocalSettingsBreadcrumb = compositionLocalOf<MutableState<List<SettingsBreadcrumbItem>>?> { null }

/**
 * 设置页，照上游 `SettingsPage.tsx`。手机屏不到 640dp，用上游给手机 Web 的布局
 * （`docs/settings-narrow-layout.md`）：
 *
 * ```
 * [←] [搜索]  常规  外观  模型设置 │ 个性化 … │ 使用统计 …   ← 横向滚动，分组之间有竖线
 * ┌──────────────────────────────────────────────┐
 * │ 分区名 › 当前子页                              │ ← 面包屑条，高 48
 * │                                              │
 * │ 当前分区的内容                                │
 * └──────────────────────────────────────────────┘
 * ```
 *
 * 分区的先后和分组见 [SettingsSection]。落在上次看的分区上（上游记在 localStorage）。
 */
@Composable
fun SettingsPage(model: AppModel) {
    val section by model.settingsSection.collectAsStateWithLifecycle()
    val breadcrumb = remember { mutableStateOf<List<SettingsBreadcrumbItem>>(emptyList()) }
    var searchOpen by rememberSaveable { mutableStateOf(false) }
    val material = MaterialTheme.colorScheme
    val colors = ZCodeTheme.colors
    val rounded = RoundedCornerShape(12.dp)
    // 换分区时清掉上一个分区留下的面包屑。
    LaunchedEffect(section) { breadcrumb.value = emptyList() }
    Column(Modifier.fillMaxSize().background(material.background)) {
        Row(Modifier.fillMaxWidth().padding(start = 8.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            NavSquare(ZIcons.ArrowLeft, Zh.WORKSPACE_BACK_TO_WORKSPACE, background = colors.surface) { model.back() }
            Spacer(Modifier.width(4.dp))
            NavSquare(ZIcons.Search, Zh.SETTINGS_SEARCH_TITLE, background = Color.Transparent) { searchOpen = true }
            SettingsNav(section, Modifier.weight(1f).padding(start = 4.dp)) { model.selectSettingsSection(it) }
        }
        Column(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .clip(rounded)
                .background(material.background)
                .border(1.dp, material.outline, rounded),
        ) {
            val items = breadcrumb.value
            Row(
                Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (items.isNotEmpty()) {
                    Text(section.title, style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1, modifier = Modifier.zClickable { items.first().onClick?.invoke() })
                    items.forEach { item ->
                        Icon(ZIcons.ChevronRight, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
                        Text(
                            item.label,
                            style = ZCodeType.uiBase,
                            color = material.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = if (item.onClick != null) Modifier.zClickable { item.onClick.invoke() } else Modifier,
                        )
                    }
                }
            }
            CompositionLocalProvider(LocalSettingsBreadcrumb provides breadcrumb) {
                when (section) {
                    SettingsSection.ModelProvider -> ModelProviderSection(model)
                    SettingsSection.Appearance -> AppearanceSection(model)
                    SettingsSection.General -> GeneralSection(model)
                    SettingsSection.Permissions -> PermissionsSection(model)
                    SettingsSection.Browser -> BrowserSettingsSection(model)
                    SettingsSection.Projects -> ProjectManagementSection(model)
                    SettingsSection.Archives -> ArchiveManagementSection(model)
                    SettingsSection.Usage -> UsageStatsSection(model)
                    SettingsSection.Personalization -> PersonalizationSection(model)
                    SettingsSection.AgentBehavior -> AgentBehaviorSection(model)
                    SettingsSection.Memory -> MemorySection(model)
                    SettingsSection.Skill -> SkillsSection(model)
                    SettingsSection.Commands -> CommandSection(model)
                    SettingsSection.Hooks -> HooksSection(model)
                    SettingsSection.Subagents -> SubagentsSection(model)
                    SettingsSection.Mcp -> McpSection(model)
                    SettingsSection.Plugin -> PluginSection(model)
                }
            }
        }
    }
    if (searchOpen) {
        SettingsSearchDialog(onDismiss = { searchOpen = false }, onSelect = { entry ->
            searchOpen = false
            model.selectSettingsSection(entry.section)
        })
    }
}

/** 导航条左边的方形按钮：40×40、圆角 12。没有底色时画一圈边框（上游返回键是 ghost、搜索键是 outline）。 */
@Composable
private fun NavSquare(icon: ImageVector, label: String, background: Color, onClick: () -> Unit) {
    val material = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(12.dp)
    Box(
        Modifier
            .size(48.dp)
            .padding(4.dp)
            .size(40.dp)
            .then(if (background == Color.Transparent) Modifier.border(1.dp, material.outline, shape) else Modifier)
            .clip(shape)
            .background(background)
            .zClickable(shape = shape, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
    }
}

/**
 * 横向滚动的分区按钮：图标 16 加文字 14，高 32、圆角 12；分组之间一条竖线。
 * 选中项是浅底色。切到某个分区后把它滚进可见区域（上游的做法）。
 */
@Composable
private fun SettingsNav(selected: SettingsSection, modifier: Modifier = Modifier, onSelect: (SettingsSection) -> Unit) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val groups = SettingsGroup.entries
    val sections = remember(groups) { groups.flatMap { group -> SettingsSection.entries.filter { it.group == group } } }
    val state = rememberLazyListState()
    LaunchedEffect(selected) {
        val index = sections.indexOf(selected)
        if (index >= 0) state.animateScrollToItem(index)
    }
    LazyRow(
        modifier,
        state = state,
        contentPadding = PaddingValues(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        itemsIndexed(sections, key = { _, item -> item.key }) { index, item ->
            val firstOfGroup = index == 0 || sections[index - 1].group != item.group
            if (index > 0 && firstOfGroup) {
                Box(Modifier.padding(start = 8.dp).width(1.dp).height(16.dp).background(material.outline))
            }
            val active = item == selected
            Row(
                Modifier
                    .padding(start = if (firstOfGroup && index > 0) 8.dp else 0.dp, end = 4.dp)
                    .height(32.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (active) colors.surfaceHover else Color.Transparent)
                    .zClickable(shape = RoundedCornerShape(12.dp)) { onSelect(item) }
                    .padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(item.icon, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(16.dp))
                Text(item.title, style = ZCodeType.uiBase, color = if (active) material.onSurface else colors.foregroundSubtle, maxLines = 1)
            }
        }
    }
}

/**
 * 搜索设置（上游 `settings-search/SettingsSearch.tsx`）：面板在屏幕上方约 15% 处，上面是输入框（一打开就聚焦），
 * 下面是结果（名称命中排前面，每行是名称和它所属的分区），没有结果是「未找到相关设置」。点面板外面关掉。
 */
@Composable
private fun SettingsSearchDialog(onDismiss: () -> Unit, onSelect: (SettingsSearchEntry) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val results = remember(query) { searchSettings(query) }
    val material = MaterialTheme.colorScheme
    val colors = ZCodeTheme.colors
    val focus = remember { FocusRequester() }
    val keyboard = LocalFocusManager.current
    val rounded = RoundedCornerShape(12.dp)
    val configuration = LocalConfiguration.current
    val dialogView = LocalView.current
    // 面板还没画出来时请求聚焦会抛异常，等一帧。
    LaunchedEffect(Unit) { focus.requestFocus() }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        // 对话框默认居中；这里让窗口贴顶，再用上留白把它放到偏上的位置。
        (dialogView.parent as? DialogWindowProvider)?.window?.setGravity(Gravity.TOP)
        Column(
            Modifier
                .padding(start = 16.dp, top = (configuration.screenHeightDp * SEARCH_TOP_FRACTION).dp, end = 16.dp)
                .fillMaxWidth()
                .clip(rounded)
                .background(colors.card)
                .border(1.dp, material.outline, rounded)
                .padding(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.fillMaxWidth()) {
                ZTextField(
                    value = query,
                    onValueChange = { query = it },
                    modifier = Modifier.fillMaxWidth().padding(end = if (query.isEmpty()) 0.dp else 36.dp),
                    placeholder = Zh.SETTINGS_SEARCH_TITLE,
                    onSearch = { keyboard.clearFocus() },
                    focusRequester = focus,
                )
                if (query.isNotEmpty()) ZIconButton(ZIcons.X, onClick = { query = "" }, modifier = Modifier.align(Alignment.CenterEnd))
            }
            LazyColumn(Modifier.heightIn(max = (configuration.screenHeightDp * SEARCH_LIST_FRACTION).dp)) {
                if (results.isEmpty()) {
                    item {
                        Text(Zh.SETTINGS_SEARCH_EMPTY, style = ZCodeType.uiBase, color = colors.foregroundSubtle, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 32.dp))
                    }
                } else {
                    items(results, key = { it.section.key + ":" + (it.item ?: "") }) { entry ->
                        Column(
                            Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).zClickable(shape = RoundedCornerShape(6.dp)) { onSelect(entry) }.padding(horizontal = 8.dp, vertical = 8.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(entry.label, style = ZCodeType.uiBase, color = material.onSurface)
                            Text(if (entry.item != null) entry.section.title else Zh.SETTINGS_SEARCH_SECTION, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                        }
                    }
                }
            }
        }
    }
}

/** 上游搜索面板离顶部 15%，结果列表最高占屏幕的 55%。 */
private const val SEARCH_TOP_FRACTION = 0.15f
private const val SEARCH_LIST_FRACTION = 0.55f
