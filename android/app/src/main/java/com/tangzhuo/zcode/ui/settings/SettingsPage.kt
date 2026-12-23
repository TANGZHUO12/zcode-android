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
import com.tangzhuo.zcode.ui.components.DoodleImage
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.rememberSketchShape
import com.tangzhuo.zcode.ui.theme.selectionHighlight
import com.tangzhuo.zcode.ui.theme.sketchBorder
import com.tangzhuo.zcode.ui.theme.scaled
import com.tangzhuo.zcode.ui.theme.ArtSurface
import com.tangzhuo.zcode.ui.theme.ArtSurfaceState
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.artSurface

/** 面包屑里的一级。[onClick] 为空表示就是当前位置，点不动。 */
class SettingsBreadcrumbItem(val label: String, val onClick: (() -> Unit)?)

/**
 * 分区内容用它登记面包屑里分区名后面的各级（比如「模型设置 › 某供应商 › 添加供应商」）。
 * 顶栏会显示「分区名（点一下回到分区首页）› …」。
 */
val LocalSettingsBreadcrumb = compositionLocalOf<MutableState<List<SettingsBreadcrumbItem>>?> { null }

/**
 * 设置页，照上游 `SettingsPage.tsx`。内容照 Mac 版做（项不增不减），外壳按 Q25 改（用户 2026-12-05 定）：
 * 左边常驻的 dock 负责页面之间的进退，所以这里不要返回键，顶条上是各分区的入口——
 *
 * ```
 * [搜索]  [常规] [外观] [模型设置] [浏览器控制] [权限] │ [个性化] … │ [使用统计] …   ← 横向滚动，每格是涂鸦图标加分区名
 * 分区名 › 当前子页                              ← 面包屑条，只在分区的二级页里出现，高 48
 * 当前分区的内容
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
    // 换分区时清掉上一个分区留下的面包屑。
    LaunchedEffect(section) { breadcrumb.value = emptyList() }
    Column(Modifier.fillMaxSize().background(material.background)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            ZIconButton(ZIcons.Search, onClick = { searchOpen = true }, modifier = Modifier.padding(start = 4.dp), contentDescription = Zh.SETTINGS_SEARCH_TITLE)
            SettingsNav(section, Modifier.weight(1f)) { model.selectSettingsSection(it) }
        }
        val items = breadcrumb.value
        // 面包屑条占着顶上的位置；没有它（在分区的首页）时给内容留同样的上边距，标题不贴着顶条。
        Box(Modifier.weight(1f).fillMaxWidth().padding(top = if (items.isEmpty()) 12.dp else 0.dp)) {
            Column {
                if (items.isNotEmpty()) {
                    Row(
                        Modifier.fillMaxWidth().height(36.dp.scaled()).padding(horizontal = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(section.title, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, modifier = Modifier.zClickable { items.first().onClick?.invoke() })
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
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    CompositionLocalProvider(LocalSettingsBreadcrumb provides breadcrumb) {
                        when (section) {
                            SettingsSection.ModelProvider -> ModelProviderSection(model)
                            SettingsSection.Appearance -> AppearanceSection(model)
                            SettingsSection.General -> GeneralSection(model)
                            SettingsSection.Permissions -> PermissionsSection(model)
                            SettingsSection.Vault -> VaultSection(model)
                            SettingsSection.Browser -> BrowserSettingsSection(model)
                            SettingsSection.Projects -> ProjectManagementSection(model)
                            SettingsSection.Archives -> ArchiveManagementSection(model)
                            SettingsSection.Documents -> AppDocumentsSection(model)
                            SettingsSection.Cli -> CliSection(model)
                            SettingsSection.Usage -> UsageStatsSection(model)
                            SettingsSection.Personalization -> PersonalizationSection(model)
                            SettingsSection.AgentBehavior -> AgentBehaviorSection(model)
                            SettingsSection.Memory -> MemorySection(model)
                            SettingsSection.Skill -> SkillsSection(model)
                            SettingsSection.Commands -> CommandSection(model)
                            SettingsSection.Hooks -> HooksSection(model)
                            SettingsSection.Terminal -> TerminalSection(model)
                            SettingsSection.Nas -> NasSection(model)
                            SettingsSection.Subagents -> SubagentsSection(model)
                            SettingsSection.Mcp -> McpSection(model)
                            SettingsSection.Plugin -> PluginSection(model)
                        }
                    }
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

/**
 * 顶条上各分区的入口：一格 60 宽，上面是涂鸦图标 24，下面是分区名（[SettingsSection.navLabel]：英文界面下是一个词的短名，
 * 分区的全名太长放不下）；横向滚动，分组之间一道竖线。
 * 现在所在的分区背后划了一道马克笔。切到某个分区后往回滚两格，让它左右都有看得见的邻居（靠前的贴左）。
 */
@Composable
private fun SettingsNav(selected: SettingsSection, modifier: Modifier = Modifier, onSelect: (SettingsSection) -> Unit) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val roles = LocalResolvedArtStyle.current.roles
    val groups = SettingsGroup.entries
    val sections = remember(groups) { groups.flatMap { group -> SettingsSection.entries.filter { it.group == group } } }
    val state = rememberLazyListState()
    LaunchedEffect(selected) {
        val index = sections.indexOf(selected)
        if (index >= 0) state.animateScrollToItem((index - 2).coerceAtLeast(0))
    }
    LazyRow(
        modifier,
        state = state,
        contentPadding = PaddingValues(start = 2.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        itemsIndexed(sections, key = { _, item -> item.key }) { index, item ->
            val firstOfGroup = index == 0 || sections[index - 1].group != item.group
            if (index > 0 && firstOfGroup) {
                // 涂鸦：原来那道淡墨竖线；国风：极细的装饰线（发丝线），把分组轻轻分开。
                Box(Modifier.padding(horizontal = 3.dp).width(1.dp).height(30.dp).background(roles.navDivider))
            }
            val active = item == selected
            val shape = rememberSketchShape(12.dp, seed = 50 + item.ordinal, wobble = 0.6.dp)
            Column(
                Modifier
                    .width(60.dp.scaled())
                    .then(
                        // 涂鸦：马克笔划一道；国风：干净的朱砂底（盖一方小印，不再用马克笔圈）。
                        if (active) {
                            Modifier.selectionHighlight(roles.activeTabFill, seed = 50 + item.ordinal, corner = 12.dp)
                        } else Modifier,
                    )
                    .then(
                        if (active) {
                            roles.activeTabBorder?.let { Modifier.sketchBorder(shape, it, width = 1.dp) } ?: Modifier
                        } else Modifier,
                    )
                    .zClickable(shape = shape) { onSelect(item) }
                    .padding(top = 3.dp, bottom = 3.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                DoodleImage(item.doodle, size = 24.dp.scaled())
                Text(
                    item.navLabel,
                    style = ZCodeType.uiXs,
                    // 国风当前分区用朱红字配朱砂印框；涂鸦保持原来的主文字色。
                    color = if (active) roles.activeTabText else colors.foregroundSubtle,
                    maxLines = 1,
                    // 标签在格子里居中（1.6.9）。短标签的文字框比格子窄，本来由上面 Column 的居中摆正；放不下的（以后出现长词、
                    // 字号调大）文字框被压到格子宽，默认靠左、右边被裁，看着偏左——这里让它居中，单行省略兜底。
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                )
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
    // 涂鸦保持原来的 12dp 圆角；国风用切角卡片，搜索结果的 6dp 小行也换成同语言的切角。
    val rounded = rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))
    val resultShape = rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))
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
                .artSurface(
                    surface = ArtSurface.Dialog,
                    shape = rounded,
                    fill = colors.card,
                    border = DoodleTheme.colors.inkSoft,
                    borderWidth = 1.2.dp,
                    state = ArtSurfaceState(titled = false),
                )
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
                            Modifier.fillMaxWidth().clip(resultShape).zClickable(shape = resultShape) { onSelect(entry) }.padding(horizontal = 8.dp, vertical = 8.dp),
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
