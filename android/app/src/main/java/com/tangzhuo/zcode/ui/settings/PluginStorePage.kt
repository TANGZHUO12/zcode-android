package com.tangzhuo.zcode.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AccountState
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDivider
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch

/** 市场页的三种视图（上游 `PluginStoreView`）。 */
enum class PluginStoreView { Store, Detail, Manage }

/** 一个分组收起时只显示前几个，其余折进「查看 …」里（上游 `CATEGORY_VISIBLE_LIMIT`）。 */
private const val CATEGORY_VISIBLE_LIMIT = 6

/**
 * 插件市场页（上游 `PluginStorePage.tsx`）：主内容区的整页，三种视图——
 * 商店（公开 / 社区 / 个人三个分段、搜索、应用插件专区、Featured、按分类折叠）、详情、「插件管理」（就是设置里的管理列表）。
 * 市场卡片读写的是用户层的配置；项目里的覆盖在「插件管理」里维护。
 *
 * 手机上的实际情况：顶栏多一个返回箭头（桌面版主导航里的市场页没有）；外链用系统浏览器打开；
 * 「打开插件界面」只在桌面版的会话侧栏市场里有，这里不提供；Claude 官方市场是 GitHub 源，手机上没有 git，拉不下来。
 */
@Composable
fun PluginStorePage(model: AppModel) {
    val state by model.plugins.state.collectAsStateWithLifecycle()
    val skills by model.skills.state.collectAsStateWithLifecycle()
    val account by model.account.state.collectAsStateWithLifecycle()
    val accountRestored by model.account.restored.collectAsStateWithLifecycle()
    val addMarketplaceOnOpen by model.pluginStoreAddMarketplace.collectAsStateWithLifecycle()
    val coroutineScope = rememberCoroutineScope()
    val scroll = rememberScrollState()

    var view by rememberSaveable { mutableStateOf(PluginStoreView.Store) }
    var detailPluginId by rememberSaveable { mutableStateOf<String?>(null) }
    var segmentName by rememberSaveable { mutableStateOf(PluginStoreSegment.Public.name) }
    var query by rememberSaveable { mutableStateOf("") }
    var sourcesOpen by remember { mutableStateOf(false) }
    var addSourceOpen by remember { mutableStateOf(false) }
    var addMarketplaceError by remember { mutableStateOf<String?>(null) }
    var uninstallId by remember { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    // 被手动收起的分组；没记着的默认展开。
    var collapsedGroups by remember { mutableStateOf(setOf<String>()) }
    var order by remember { mutableStateOf<PluginStoreModeOrder?>(null) }
    var recommendedUi by remember { mutableStateOf<List<String>>(emptyList()) }
    val segment = PluginStoreSegment.valueOf(segmentName)

    // 市场对着当前任务的目录（新建任务页就是它选定的项目）读用户层的配置。
    val workspacePath = model.anchorWorkspacePath().orEmpty()
    LaunchedEffect(workspacePath) {
        model.plugins.load(workspacePath, PluginStore.SCOPE_USER)
        model.skills.load(null, "user")
        // 官方下发的展示配置：分类和插件的排序、界面插件的推荐名单（这里按编程模式那一份）。读不到就按默认顺序。
        model.plugins.clientConfig()?.let { config ->
            order = PluginStoreModeOrder.parse(config.sub("pluginStoreOrder")?.sub("code"))
            recommendedUi = config.objects("uiPluginRecommendations").mapNotNull { it.str("pluginId") }
        }
    }
    // 进市场页就刷新官方市场的目录（10 分钟节流，刚失败过的不重试），否则新上架的插件要手动刷新才看得见。
    LaunchedEffect(state.marketplaces) { model.plugins.autoRefreshOfficialMarketplace() }
    LaunchedEffect(addMarketplaceOnOpen) {
        if (addMarketplaceOnOpen) {
            addSourceOpen = true
            model.consumePluginStoreAddMarketplace()
        }
    }

    // 商店浏览只看当前登录区域可见的条目（已安装的始终显示）；登录态还没读到时区域未知，先藏起带区域限定的。
    val region = when (val current = account) {
        is AccountState.SignedIn -> resolvePluginLoginRegion(current.providerId, loading = !accountRestored, readFailed = false)
        AccountState.SignedOut -> PluginLoginRegion.None
        else -> PluginLoginRegion.Unknown
    }
    val items = remember(state.plugins, state.overview, region) {
        buildStoreItems(state.plugins, state.overview).filter { isPluginStoreVisible(it.id) && isPluginVisibleForLoginRegion(it, region) }
    }
    val itemById = remember(items) { items.associateBy { it.id } }
    val detailItem = detailPluginId?.let(itemById::get)

    // 没装的条目进详情时按需向服务端要组件清单；条目没了（卸掉可恢复的内置之后记录被移除）就回到列表。
    LaunchedEffect(view, detailItem) {
        val item = detailItem ?: return@LaunchedEffect
        if (view == PluginStoreView.Detail && item.info == null) model.plugins.describe(item.id, item.name, item.marketplace)
    }
    LaunchedEffect(itemById, view, detailPluginId) {
        if (view == PluginStoreView.Detail && detailPluginId != null && detailPluginId !in itemById) {
            view = PluginStoreView.Store
            detailPluginId = null
        }
    }

    fun notify(text: String) = model.store.notify(Notice.Message(text))

    fun install(item: StorePluginItem) {
        // 示例提示词对没装的条目也走这里：不兼容的版本不能装，按钮之外的入口同样挡住。
        if (isStoreItemInstallBlocked(item)) return
        coroutineScope.launch {
            val failure = if (item.restorable) model.plugins.restore(item.id) else model.plugins.install(item.name, item.marketplace)
            if (failure != null) notify(failure)
        }
    }

    /** 顶栏的刷新：真的重拉全部市场的目录，再按可更新的数量提示一句。 */
    fun refresh() {
        coroutineScope.launch {
            refreshing = true
            try {
                val failure = model.plugins.updateMarketplace(null)
                if (failure != null) {
                    notify(failure)
                    return@launch
                }
                val pending = model.plugins.state.value.installedPlugins.count(::hasInstallableUpdate)
                notify(if (pending > 0) Zh.SETTINGS_PLUGINS_CHECK_FOR_UPDATES_FOUND.replace("{count}", pending.toString()) else Zh.SETTINGS_PLUGINS_CHECK_FOR_UPDATES_NONE)
            } finally {
                refreshing = false
            }
        }
    }

    /** 添加市场源。错误显示在弹窗里；成功后关掉弹窗并切到「个人」，让用户立刻看到刚加的来源。 */
    fun addMarketplace(source: String) {
        coroutineScope.launch {
            addMarketplaceError = model.plugins.addMarketplace(source)
            if (addMarketplaceError == null) {
                addSourceOpen = false
                segmentName = PluginStoreSegment.Personal.name
            }
        }
    }

    /** 「立即试用」：没装时先引导安装；装了就开一个新任务，把插件提及和示例提示词预填进去（不自动发送）。 */
    fun usePrompt(item: StorePluginItem, prompt: String) {
        if (!item.installed) {
            install(item)
            return
        }
        model.newTaskWithPluginTry(pluginTryMention(item), prompt)
    }

    fun toggleGroup(key: String) {
        collapsedGroups = if (key in collapsedGroups) collapsedGroups - key else collapsedGroups + key
    }

    val actions = PluginActions(
        onOpenDetail = {
            detailPluginId = it
            view = PluginStoreView.Detail
        },
        onInstall = ::install,
        onUninstall = { uninstallId = it },
        onUpdate = { pluginId -> coroutineScope.launch { model.plugins.update(pluginId) } },
        onSetEnabled = { pluginId, enabled -> coroutineScope.launch { model.plugins.setEnabled(pluginId, enabled) } },
    )

    // 系统的返回键：详情和管理视图回到商店，商店回到主界面（和左上角的箭头一样）。
    BackHandler(enabled = view != PluginStoreView.Store) { view = PluginStoreView.Store }
    BackHandler(enabled = view == PluginStoreView.Store) { model.back() }

    fun backOneStep() {
        if (view == PluginStoreView.Store) model.back() else view = PluginStoreView.Store
    }

    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface)) {
        Row(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // 商店这一层的左边就是 dock，不用返回键；管理和详情这两层才有，回到商店。
            if (view != PluginStoreView.Store) ZIconButton(ZIcons.ArrowLeft, onClick = ::backOneStep, contentDescription = Zh.PROJECT_BACK)
            Text(
                if (view == PluginStoreView.Manage) Zh.SETTINGS_PLUGINS_STORE_MANAGE_INSTALLED else Zh.WORKSPACE_OPEN_PLUGINS_SETTINGS,
                style = ZCodeType.uiLg.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (view == PluginStoreView.Store) {
                ZIconButton(ZIcons.RefreshCw, onClick = ::refresh, enabled = !refreshing, tint = MaterialTheme.colorScheme.onSurface, contentDescription = if (refreshing) Zh.SETTINGS_PLUGINS_REFRESHING else Zh.SETTINGS_PLUGINS_REFRESH)
                ZIconButton(ZIcons.Store, onClick = { sourcesOpen = true }, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.SETTINGS_PLUGINS_STORE_SOURCES_TITLE)
                PluginAddMenu(
                    creatorAvailable = pluginCreatorSkill(skills.skills) != null,
                    secondary = true,
                    large = true,
                    onCreate = { newTaskWithSkill(model, "plugin-creator", pluginCreatorSkill(skills.skills)) },
                    onAddMarketplace = {
                        addMarketplaceError = null
                        addSourceOpen = true
                    },
                )
                ZButton(Zh.SETTINGS_PLUGINS_STORE_MANAGE_INSTALLED, onClick = { view = PluginStoreView.Manage }, primary = true, large = true)
            }
        }
        ZDivider()

        when (view) {
            PluginStoreView.Store -> StoreView(
                state = state, scroll = scroll, segment = segment, query = query, items = items, order = order, recommendedUi = recommendedUi,
                collapsedGroups = collapsedGroups, addSourceOpen = addSourceOpen, actions = actions,
                onSegmentChange = { segmentName = it.name }, onQueryChange = { query = it }, onToggleGroup = ::toggleGroup,
            )

            PluginStoreView.Detail -> if (detailItem != null) {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    ZButton(Zh.SETTINGS_PLUGINS_STORE_BACK, onClick = { view = PluginStoreView.Store; detailPluginId = null }, icon = ZIcons.ArrowLeft)
                    // 已安装且有更新：详情顶上一条更新横幅。
                    updateBannerText(detailItem)?.let { banner ->
                        Row(
                            Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(banner, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                                Text(Zh.SETTINGS_PLUGINS_DETAIL_UPDATE_NEW_SESSIONS_NOTE, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtle)
                            }
                            ZButton(Zh.SETTINGS_PLUGINS_DETAIL_UPDATE, onClick = { coroutineScope.launch { model.plugins.update(detailItem.id) } }, outline = true, loading = "update:${detailItem.id}" in state.busy)
                        }
                    }
                    val info = detailItem.info
                    val warnings = pluginWarningsFor(state.diagnostics, detailItem.id)
                    PluginDetailView(
                        item = detailItem,
                        enabled = if (info != null) state.isEnabled(info) else false,
                        actions = actions,
                        busy = state.itemBusy(detailItem),
                        describe = state.describe[detailItem.id],
                        onRetryDescribe = { coroutineScope.launch { model.plugins.describe(detailItem.id, detailItem.name, detailItem.marketplace, force = true) } },
                        onUsePrompt = ::usePrompt,
                        onOpenUrl = model.account::openExternal,
                        // 已安装的才有高级区：警告、根路径、钩子明细。
                        advanced = if (info != null) ({
                            PluginAdvancedSection {
                                if (warnings.isNotEmpty()) {
                                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Text(Zh.SETTINGS_PLUGINS_DETAIL_WARNINGS, style = ZCodeType.uiXs.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface)
                                        PluginWarningList(warnings)
                                    }
                                }
                                PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_ROOT_PATH, info.str("rootPath"))
                                if (info.objects("hookDetails").isNotEmpty()) PluginHookDetails(info.objects("hookDetails"))
                            }
                        }) else null,
                    )
                }
            }

            PluginStoreView.Manage -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
                PluginManageList(
                    model = model,
                    configScope = PluginStore.SCOPE_USER,
                    workspacePath = workspacePath.takeIf(String::isNotEmpty),
                    query = "",
                    onOpenPluginStore = null,
                    onVisibleCountChange = {},
                )
            }
        }
    }

    uninstallId?.let { id ->
        PluginUninstallDialog(
            pluginName = itemById[id]?.displayName ?: id,
            pending = "uninstall:$id" in state.busy,
            onDismiss = { uninstallId = null },
            onConfirm = { coroutineScope.launch { if (model.plugins.uninstall(id) == null) uninstallId = null } },
        )
    }
    if (sourcesOpen) {
        PluginSourcesDialog(
            marketplaces = state.marketplaces,
            isBusy = { label -> label in state.busy },
            onDismiss = { sourcesOpen = false },
            onUpdate = { id -> coroutineScope.launch { model.plugins.updateMarketplace(id) } },
            onRemove = { id -> coroutineScope.launch { model.plugins.removeMarketplace(id) } },
        )
    }
    if (addSourceOpen) {
        AddMarketplaceSourceDialog(error = addMarketplaceError, adding = state.isBusyWith("marketplace:add:"), onDismiss = { addSourceOpen = false }, onAdd = ::addMarketplace)
    }
}

/** 分段的胶囊：「公开」「社区」「个人」，选中的有底色。 */
@Composable
private fun SegmentPill(label: String, active: Boolean, onClick: () -> Unit) {
    val colors = ZCodeTheme.colors
    val resolved = LocalResolvedArtStyle.current
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(999.dp))
    // 选中底读主题 zcode.selected（涂鸦原样）；选中文字读 activeTabText（涂鸦 onSurface，国风朱红）。
    val fill = if (active) resolved.zcode.selected else Color.Transparent
    val labelColor = if (active) resolved.roles.activeTabText else colors.foregroundSubtle
    Text(
        label,
        style = ZCodeType.uiBase.copy(fontWeight = FontWeight.Medium),
        color = labelColor,
        maxLines = 1,
        modifier = Modifier.clip(shape).background(fill).zClickable(shape = shape, onClick = onClick).padding(horizontal = 12.dp, vertical = 4.dp),
    )
}

/** 一张卡片。开关和「…」的状态跟着仓库走：乐观的开关值、进行中的操作。 */
@Composable
private fun StoreCard(item: StorePluginItem, state: PluginStore.State, actions: PluginActions) {
    PluginCard(item, if (item.info != null) state.isEnabled(item.info) else false, actions, state.itemBusy(item))
}

/** 一列卡片。 */
@Composable
private fun CardColumn(items: List<StorePluginItem>, state: PluginStore.State, actions: PluginActions) {
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        items.forEach { item -> key(item.id) { StoreCard(item, state, actions) } }
    }
}

/**
 * 一个可折叠的分组：默认全部展开；手动收起后只显示前 [CATEGORY_VISIBLE_LIMIT] 个和「查看 …」的入口（前面带最多三个小头像）；
 * 展开着且超过这个数时给「收起」。
 */
@Composable
private fun CardGroup(groupKey: String, items: List<StorePluginItem>, collapsed: Boolean, onToggle: () -> Unit, state: PluginStore.State, actions: PluginActions) {
    val colors = ZCodeTheme.colors
    val toggleShape = rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))
    Column {
        CardColumn(if (collapsed) items.take(CATEGORY_VISIBLE_LIMIT) else items, state, actions)
        val hidden = if (collapsed) items.drop(CATEGORY_VISIBLE_LIMIT) else emptyList()
        if (hidden.isNotEmpty()) {
            val names = hidden.take(2).joinToString(Zh.COMMON_LIST_SEPARATOR) { it.displayName }
            val label = if (hidden.size > 2) {
                Zh.SETTINGS_PLUGINS_STORE_VIEW_MORE.replace("{names}", names).replace("{count}", (hidden.size - 2).toString())
            } else {
                Zh.SETTINGS_PLUGINS_STORE_VIEW_MORE_FEW.replace("{names}", names)
            }
            Row(
                Modifier.fillMaxWidth().padding(top = 8.dp).clip(toggleShape).zClickable(shape = toggleShape, onClick = onToggle).padding(horizontal = 8.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    hidden.take(3).forEach {
                        Box(Modifier.size(20.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).background(colors.surface), contentAlignment = Alignment.Center) { PluginAvatarIcon(size = 12.dp) }
                    }
                }
                Text(label, style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        } else if (!collapsed && items.size > CATEGORY_VISIBLE_LIMIT) {
            Text(
                Zh.SETTINGS_PLUGINS_STORE_SHOW_LESS,
                style = ZCodeType.uiBase,
                color = colors.foregroundSubtle,
                maxLines = 1,
                modifier = Modifier.padding(top = 8.dp).clip(toggleShape).zClickable(shape = toggleShape, onClick = onToggle).padding(horizontal = 8.dp, vertical = 8.dp),
            )
        }
    }
}

/** 商店视图：分段和搜索、「应用插件」专区、搜索结果 / 公开分段的 Featured 和分类 / 个人分段的市场分组。 */
@Composable
private fun StoreView(
    state: PluginStore.State,
    scroll: ScrollState,
    segment: PluginStoreSegment,
    query: String,
    items: List<StorePluginItem>,
    order: PluginStoreModeOrder?,
    recommendedUi: List<String>,
    collapsedGroups: Set<String>,
    addSourceOpen: Boolean,
    actions: PluginActions,
    onSegmentChange: (PluginStoreSegment) -> Unit,
    onQueryChange: (String) -> Unit,
    onToggleGroup: (String) -> Unit,
) {
    val colors = ZCodeTheme.colors
    val segmentItems = items.filter { pluginStoreSegment(it) == segment }
    // 「应用插件」专区单独排：推荐名单上的在前，其余稳定排在后面。
    val ranks = recommendedUi.withIndex().associate { (index, id) -> id to index }
    val uiItems = segmentItems.filter(::isUiPluginItem).sortedBy { ranks[it.id] ?: ranks.size }
    val publicItems = segmentItems.filterNot(::isUiPluginItem)
    val keyword = query.trim()
    val loading = state.loading || state.isBusyWith(PluginStore.MARKETPLACE_UPDATE_PREFIX)

    Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(16.dp), verticalArrangement = Arrangement.spacedBy(24.dp)) {
        // 添加市场源的弹窗开着时，错误显示在弹窗里。
        if (state.error != null && !addSourceOpen) InlineNoticeBar(state.error.orEmpty(), NoticeTone.Error)
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                PluginStoreSegment.entries.forEach { candidate ->
                    SegmentPill(candidate.label(), active = candidate == segment, onClick = { onSegmentChange(candidate) })
                }
            }
            SearchField(query = query, onQueryChange = onQueryChange, modifier = Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_PLUGINS_STORE_SEARCH_PLACEHOLDER)
        }

        if (keyword.isEmpty() && uiItems.isNotEmpty()) {
            StoreSection(Zh.SETTINGS_PLUGINS_STORE_UI_TITLE) {
                CardGroup("ui:${segment.name}", uiItems, collapsed = "ui:${segment.name}" in collapsedGroups, onToggle = { onToggleGroup("ui:${segment.name}") }, state, actions)
            }
        }
        when {
            keyword.isNotEmpty() -> {
                val results = segmentItems.filter { storeItemMatches(it, keyword) }.sortedWith(::compareByDisplayName)
                StoreSection(Zh.SETTINGS_PLUGINS_STORE_SEARCH_RESULTS.replace("{count}", results.size.toString())) {
                    if (results.isEmpty()) SettingsDashedNotice(Zh.SETTINGS_PLUGINS_STORE_SEARCH_EMPTY) else CardColumn(results, state, actions)
                }
            }
            segment != PluginStoreSegment.Personal -> {
                if (segment == PluginStoreSegment.Community && segmentItems.isEmpty() && !loading) {
                    Text(
                        Zh.SETTINGS_PLUGINS_STORE_COMMUNITY_EMPTY,
                        style = ZCodeType.uiBase,
                        color = colors.foregroundSubtle,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp),
                    )
                }
                val featured = selectFeaturedItems(publicItems, state.marketplaces)
                val categoryGroups = groupItemsByCategory(publicItems, order)
                if (loading || categoryGroups.isNotEmpty() || featured.isNotEmpty() || (segment == PluginStoreSegment.Public && uiItems.isEmpty())) {
                    if (featured.isEmpty() && categoryGroups.isEmpty()) {
                        SettingsDashedNotice(if (loading) Zh.SETTINGS_PLUGINS_MARKETPLACE_CATALOG_LOADING else Zh.SETTINGS_PLUGINS_MARKETPLACE_PLUGINS_EMPTY)
                    } else {
                        if (featured.isNotEmpty()) {
                            StoreSection(Zh.SETTINGS_PLUGINS_STORE_FEATURED) { CardColumn(featured, state, actions) }
                        }
                        categoryGroups.forEach { group ->
                            val title = if (group.category == FALLBACK_PLUGIN_STORE_CATEGORY) Zh.SETTINGS_PLUGINS_STORE_CATEGORY_OTHER else pluginStoreCategoryLabel(group.category)
                            val key = "category:${group.category}"
                            StoreSection(title) { CardGroup(key, group.items, collapsed = key in collapsedGroups, onToggle = { onToggleGroup(key) }, state, actions) }
                        }
                    }
                }
            }
            else -> {
                val groups = personalMarketplaceGroups(publicItems, state.marketplaces, Zh.SETTINGS_PLUGINS_MARKETPLACE_CLAUDE_CODE_PLUGINS)
                if (groups.isEmpty()) {
                    SettingsDashedNotice(Zh.SETTINGS_PLUGINS_STORE_PERSONAL_EMPTY)
                } else {
                    groups.forEach { group ->
                        val key = "marketplace:${group.marketplace}"
                        StoreSection(group.title) { CardGroup(key, group.items, collapsed = key in collapsedGroups, onToggle = { onToggleGroup(key) }, state, actions) }
                    }
                }
            }
        }
    }
}

/** 分段的中文名（词条 `settings.plugins.store.segment.*`）。 */
private fun PluginStoreSegment.label(): String = when (this) {
    PluginStoreSegment.Public -> Zh.SETTINGS_PLUGINS_STORE_SEGMENT_PUBLIC
    PluginStoreSegment.Community -> Zh.SETTINGS_PLUGINS_STORE_SEGMENT_COMMUNITY
    PluginStoreSegment.Personal -> Zh.SETTINGS_PLUGINS_STORE_SEGMENT_PERSONAL
}
