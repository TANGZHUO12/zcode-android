package com.tangzhuo.zcode.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.key
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.settingsScopeProject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

/** 插件分区顶上的三个子标签（上游 `PluginsSection` 的 tab）。[label] 每次现取：词条按当前语言取值，写在构造参数里只会在类加载时取一次。 */
enum class PluginTab {
    Plugins, Mcps, Skills;

    val label: String
        get() = when (this) {
            Plugins -> Zh.SETTINGS_PLUGIN_TAB_PLUGINS
            Mcps -> Zh.SETTINGS_PLUGIN_TAB_MCPS
            Skills -> Zh.SETTINGS_PLUGIN_TAB_SKILLS
        }
}

/**
 * 设置里的「插件」分区（上游 `PluginsSection` 的 plugin 模式）：作用域、「插件 / MCP / 技能」三个带计数的子标签、搜索框，
 * 下面是管理列表（[PluginManageList]）。后两个子标签就是已经做好的 MCP、技能两个分区，点过去就是跳到那个分区；
 * 这里的计数口径和那两页工具条上的一样。
 */
@Composable
fun PluginSection(model: AppModel) {
    val scope by model.resourceScope.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val pluginState by model.plugins.state.collectAsStateWithLifecycle()
    val pluginRevision by model.plugins.revision.collectAsStateWithLifecycle()
    val mcpState by model.mcp.state.collectAsStateWithLifecycle()
    val skillState by model.skills.state.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    var visibleCount by remember { mutableStateOf(0) }

    val project = settingsScopeProject(scope, projects)
    LaunchedEffect(project, scope) {
        if (scope is SettingsScope.Project && project == null) model.selectResourceScope(SettingsScope.User)
    }
    val scopeKey = scope.key()
    val userScope = project == null
    val projectPath = project?.let(::projectRootPath)
    val workspacePath = projectPath ?: model.anchorWorkspacePath().orEmpty()
    val configScope = if (userScope) PluginStore.SCOPE_USER else PluginStore.SCOPE_WORKSPACE
    LaunchedEffect(scopeKey, workspacePath, pluginRevision) {
        model.plugins.load(workspacePath, configScope)
        model.mcp.load(projectPath, scopeKey)
        model.skills.load(projectPath, scopeKey)
    }
    val openPluginStore: () -> Unit = { model.openPluginStore() }

    val skillGroups = remember(skillState.skills) { groupSkills(skillState.skills, "") }
    val mcpCount = mcpState.servers.count { mcpInScope(it, userScope, projectPath) } +
        pluginState.plugins.filter { it.bool("enabled") ?: false }.sumOf { it.strings("mcpServerNames").size }
    val skillCount = skillGroups.local.size + skillGroups.plugin.size

    SettingsSectionFrame(model, Zh.SETTINGS_PLUGINS_TITLE, needsSettings = false) {
        Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ScopeMenuButton(scope = scope, projects = projects, onSelect = model::selectResourceScope)
                PluginTab.entries.forEach { tab ->
                    PluginTabPill(
                        tab = tab,
                        count = when (tab) {
                            PluginTab.Plugins -> visibleCount
                            PluginTab.Mcps -> mcpCount
                            PluginTab.Skills -> skillCount
                        },
                        active = tab == PluginTab.Plugins,
                        onClick = { if (tab != PluginTab.Plugins) model.selectSettingsSection(if (tab == PluginTab.Mcps) SettingsSection.Mcp else SettingsSection.Skill) },
                    )
                }
            }
            SearchField(query = query, onQueryChange = { query = it }, modifier = Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_PLUGIN_PLUGINS_SEARCH_PLACEHOLDER)
            PluginManageList(
                model = model,
                configScope = configScope,
                workspacePath = workspacePath.takeIf(String::isNotEmpty),
                query = query,
                onOpenPluginStore = if (userScope) openPluginStore else null,
                onVisibleCountChange = { visibleCount = it },
            )
        }
    }
}

/** 子标签的胶囊：选中的有底色；名字后面跟着计数。 */
@Composable
private fun PluginTabPill(tab: PluginTab, count: Int, active: Boolean, onClick: () -> Unit) {
    val colors = ZCodeTheme.colors
    val resolved = LocalResolvedArtStyle.current
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(999.dp))
    // 选中底读主题 zcode.selected（涂鸦原样）；选中文字读 activeTabText（涂鸦 onSurface，国风朱红）。
    val fill = if (active) resolved.zcode.selected else Color.Transparent
    val labelColor = if (active) resolved.roles.activeTabText else colors.foregroundSubtle
    Row(
        Modifier.clip(shape).background(fill).zClickable(shape = shape, onClick = onClick).padding(horizontal = 12.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(tab.label, style = ZCodeType.uiBaseMedium, color = labelColor, maxLines = 1)
        Text(count.toString(), style = ZCodeType.uiSm, color = if (active) colors.foregroundSubtle else colors.foregroundSubtlest)
    }
}

/**
 * 插件管理列表（上游 `PluginList`）：「已安装」和「内置」两组，每行一张卡片；点一行进详情（整个换掉列表）。
 * 设置里的插件分区和市场页的「插件管理」视图都是它。[configScope] 是 user 或 workspace，[workspacePath] 是目标目录。
 * [onOpenPluginStore] 不为空时才有「浏览插件市场」和「添加」菜单（上游：只在用户作用域、并且市场就在这台设备上时）。
 */
@Composable
fun PluginManageList(
    model: AppModel,
    configScope: String,
    workspacePath: String?,
    query: String,
    onOpenPluginStore: (() -> Unit)?,
    onVisibleCountChange: (Int) -> Unit,
) {
    val state by model.plugins.state.collectAsStateWithLifecycle()
    val skills by model.skills.state.collectAsStateWithLifecycle()
    val coroutineScope = rememberCoroutineScope()
    var selectedPluginId by remember { mutableStateOf<String?>(null) }
    // 在这一层里按系统返回键是回列表，不是直接退出设置（和市场页、模型设置页一样）。
    BackHandler(enabled = selectedPluginId != null) { selectedPluginId = null }
    var uninstallId by remember { mutableStateOf<String?>(null) }
    var updatingAll by remember { mutableStateOf(false) }
    // 每个插件里改过还没保存的配置项：插件 ID → 键 → 草稿（JSON 的 null 表示「清掉、恢复继承」）。
    var drafts by remember { mutableStateOf<Map<String, Map<String, JsonElement>>>(emptyMap()) }

    val storeMatchesTarget = state.key == "$configScope:$workspacePath"
    val items = remember(state.plugins, state.overview) { buildStoreItems(state.plugins, state.overview) }
    val itemsById = remember(items) { items.associateBy { it.id } }
    val builtInIds = remember(state.plugins, state.installedPlugins) { selectBuiltInPlugins(state.plugins, state.installedPlugins).mapNotNullTo(mutableSetOf()) { it.str("id") } }
    // 仓库读的还是别的作用域时什么都不画，免得切过去的一瞬间显示上一个作用域的插件。
    val scoped = if (storeMatchesTarget) state.plugins else emptyList()
    val visible = remember(scoped, query, itemsById) { filterPluginsByQuery(scoped, query, itemsById) }
    val visibleGroups = remember(visible, builtInIds) { partitionPluginsForSettings(visible, builtInIds) }
    val scopedGroups = remember(scoped, builtInIds) { partitionPluginsForSettings(scoped, builtInIds) }
    // 「全部更新」按已安装、内置两组的展示顺序来，不受搜索影响。
    val updateCandidates = remember(scopedGroups, itemsById) { (scopedGroups.installed + scopedGroups.builtIn).mapNotNull { itemsById[it.str("id")] }.filter(::canUpdatePlugin) }
    val hasEmptySearchResult = workspacePath != null && query.isNotBlank() && visibleGroups.installed.isEmpty() && visibleGroups.builtIn.isEmpty()
    LaunchedEffect(visibleGroups) { onVisibleCountChange(visibleGroups.installed.size + visibleGroups.builtIn.size) }

    fun displayNameOf(pluginId: String): String =
        itemsById[pluginId]?.displayName ?: state.plugins.firstOrNull { it.str("id") == pluginId }?.let { canonicalPluginName(it.str("name").orEmpty()) } ?: pluginId

    fun notify(text: String) = model.store.notify(Notice.Message(text))

    fun toggle(pluginId: String, enabled: Boolean) {
        val label = displayNameOf(pluginId)
        coroutineScope.launch {
            if (!model.plugins.setEnabled(pluginId, enabled)) {
                notify(model.plugins.state.value.error ?: Zh.SETTINGS_PLUGINS_TOGGLE_FAILED.replace("{plugin}", label))
                return@launch
            }
            val message = when {
                configScope == PluginStore.SCOPE_WORKSPACE && enabled -> Zh.SETTINGS_PLUGINS_TOGGLE_WORKSPACE_ENABLED
                configScope == PluginStore.SCOPE_WORKSPACE -> Zh.SETTINGS_PLUGINS_TOGGLE_WORKSPACE_DISABLED
                enabled -> Zh.SETTINGS_PLUGINS_TOGGLE_ENABLED
                else -> Zh.SETTINGS_PLUGINS_TOGGLE_DISABLED
            }
            notify(message.replace("{plugin}", label))
        }
    }

    fun trust(pluginId: String) {
        val label = displayNameOf(pluginId)
        coroutineScope.launch {
            val message = when (model.plugins.trustWorkspace(pluginId)) {
                PluginStore.TRUST_ACCEPTED -> Zh.SETTINGS_PLUGINS_WORKSPACE_TRUST_TRUSTED
                PluginStore.TRUST_DECLARATION_CHANGED -> Zh.SETTINGS_PLUGINS_WORKSPACE_TRUST_CHANGED
                else -> Zh.SETTINGS_PLUGINS_WORKSPACE_TRUST_FAILED
            }
            notify(message.replace("{plugin}", label))
        }
    }

    fun resetConfig(pluginId: String) {
        val label = displayNameOf(pluginId)
        coroutineScope.launch {
            val failure = model.plugins.resetConfig(pluginId, PluginStore.SCOPE_WORKSPACE)
            notify(if (failure == null) Zh.SETTINGS_PLUGINS_SCOPE_RESTORED.replace("{plugin}", label) else failure)
        }
    }

    /** 「全部更新」：逐个等单插件更新，单个失败不中断后面的；中途换了作用域就中止。 */
    fun updateAll() {
        val startKey = model.plugins.state.value.key
        coroutineScope.launch {
            updatingAll = true
            var succeeded = 0
            val failed = mutableListOf<String>()
            var aborted = false
            try {
                for (item in updateCandidates) {
                    val current = model.plugins.state.value
                    if (current.key != startKey) {
                        aborted = true
                        break
                    }
                    if (!needsPluginUpdate(current.installedPlugins, current.busy, item.id)) continue
                    if (model.plugins.update(item.id) == null) succeeded++ else failed += item.displayName
                }
            } finally {
                updatingAll = false
            }
            notify(
                when {
                    aborted -> Zh.SETTINGS_PLUGINS_UPDATE_ALL_ABORTED.replace("{count}", succeeded.toString())
                    failed.isEmpty() -> Zh.SETTINGS_PLUGINS_UPDATE_ALL_DONE.replace("{count}", succeeded.toString())
                    else -> Zh.SETTINGS_PLUGINS_UPDATE_ALL_PARTIAL.replace("{succeeded}", succeeded.toString()).replace("{failed}", failed.size.toString()).replace("{plugins}", failed.joinToString(", "))
                },
            )
        }
    }

    fun saveOptions(plugin: JsonObject) {
        val pluginId = plugin.str("id").orEmpty()
        val patch = buildPluginConfigPatch(plugin.sub("userConfig") ?: jsonObj(), drafts[pluginId].orEmpty())
        // 没有显式修改时不写，免得凭空造出一份项目覆盖。保存失败时草稿留着。
        if (patch.isEmpty) return
        coroutineScope.launch {
            if (model.plugins.configure(pluginId, patch.options, patch.clearOptionKeys, configScope) == null) drafts = drafts - pluginId
        }
    }

    val actions = PluginActions(
        onOpenDetail = { selectedPluginId = it },
        // 管理列表里不能装：装要去市场（上游的 onInstall 就是打开市场）。
        onInstall = { onOpenPluginStore?.invoke() },
        onUninstall = { uninstallId = it },
        onUpdate = { pluginId -> coroutineScope.launch { model.plugins.update(pluginId) } },
        onSetEnabled = ::toggle,
        onResetConfig = if (configScope == PluginStore.SCOPE_WORKSPACE) ::resetConfig else null,
        onTrustWorkspacePlugin = if (configScope == PluginStore.SCOPE_WORKSPACE) ::trust else null,
    )
    val creatorSkill = remember(skills.skills) { pluginCreatorSkill(skills.skills) }

    val selected = selectedPluginId?.let { id -> state.plugins.firstOrNull { it.str("id") == id } }
    val selectedItem = selected?.let { itemsById[it.str("id").orEmpty()] }

    if (selected != null && selectedItem != null) {
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            ZButton(Zh.COMMON_BACK, onClick = { selectedPluginId = null }, icon = ZIcons.ArrowLeft)
            PluginDetailView(
                item = selectedItem,
                enabled = state.isEnabled(selected),
                actions = actions,
                busy = state.itemBusy(selectedItem),
                describe = null,
                onRetryDescribe = {},
                onUsePrompt = { item, prompt -> model.newTaskWithPluginTry(pluginTryMention(item), prompt) },
                onOpenUrl = model.account::openExternal,
                advanced = if (selected.str("packageStatus") != "missing") ({
                    val warnings = pluginWarningsFor(state.diagnostics, selectedItem.id)
                    PluginAdvancedSection {
                        if (warnings.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(Zh.SETTINGS_PLUGINS_DETAIL_WARNINGS, style = ZCodeType.uiXs.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface)
                                PluginWarningList(warnings)
                            }
                        }
                        PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_ROOT_PATH, selected.str("rootPath"))
                        if (selected.objects("hookDetails").isNotEmpty()) PluginHookDetails(selected.objects("hookDetails"))
                        PluginConfigControls(
                            plugin = selected,
                            drafts = drafts[selectedItem.id].orEmpty(),
                            scope = configScope,
                            saving = "configure:${selectedItem.id}" in state.busy,
                            onSetDraft = { key, value -> drafts = drafts + (selectedItem.id to (drafts[selectedItem.id].orEmpty() + (key to value))) },
                            onClearOption = { key, clear ->
                                val current = drafts[selectedItem.id].orEmpty()
                                drafts = drafts + (selectedItem.id to if (clear) current + (key to JsonNull) else current - key)
                            },
                            onSave = { saveOptions(selected) },
                        )
                    }
                }) else null,
            )
        }
    } else {
        Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
            if (hasEmptySearchResult) SettingsDashedNotice(Zh.SETTINGS_PLUGIN_PLUGINS_EMPTY)
            // 搜索时「已安装」里没有命中的话，这一组连同它的按钮一起不显示。
            if (query.isBlank() || visibleGroups.installed.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    // 手机上组头和右侧的四个按钮放不进一行：标题和计数一行，按钮另起一行靠右。
                    ResourceGroupHeader(Zh.SETTINGS_PLUGIN_PLUGINS_INSTALLED, visibleGroups.installed.size)
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                        PluginUpdateAllButton(updateCandidates.size, updatingAll, ::updateAll)
                        SettingsRefreshButton(refreshing = state.loading, label = Zh.SETTINGS_PLUGINS_REFRESH) {
                            workspacePath?.let { coroutineScope.launch { model.plugins.load(it, configScope, keepCurrent = true) } }
                        }
                        if (configScope == PluginStore.SCOPE_USER && onOpenPluginStore != null) {
                            ZButton(Zh.CHAT_PLUGINS_BROWSE_MARKETPLACE, onClick = onOpenPluginStore, outline = true)
                            PluginAddMenu(
                                creatorAvailable = creatorSkill != null,
                                secondary = false,
                                large = false,
                                onCreate = { newTaskWithSkill(model, "plugin-creator", creatorSkill) },
                                onAddMarketplace = { model.openPluginStore(addMarketplace = true) },
                            )
                        }
                    }
                    state.error?.let { InlineNoticeBar(it, NoticeTone.Error) }
                    if (configScope == PluginStore.SCOPE_WORKSPACE) InlineNoticeBar(Zh.SETTINGS_PLUGINS_SCOPE_WORKSPACE_HINT, NoticeTone.Warning, icon = ZIcons.Info)
                    when {
                        workspacePath == null -> SettingsDashedNotice(Zh.SETTINGS_PLUGIN_NO_WORKSPACE)
                        !storeMatchesTarget -> SettingsDashedNotice(Zh.COMMON_CONNECTING)
                        state.loading && visible.isEmpty() -> SettingsDashedNotice(Zh.COMMON_LOADING)
                        visibleGroups.installed.isNotEmpty() -> PluginRows(visibleGroups.installed, itemsById, state, actions)
                        // 这个作用域里一个插件都没有：空态卡。
                        scopedGroups.installed.isEmpty() -> EmptyStateCard(
                            title = Zh.SETTINGS_PLUGIN_PLUGINS_EMPTY_INSTALLED_TITLE,
                            description = Zh.SETTINGS_PLUGIN_PLUGINS_EMPTY_INSTALLED_DESCRIPTION,
                            actions = onOpenPluginStore?.let { open -> {
                                ZButton(Zh.CHAT_PLUGINS_BROWSE_MARKETPLACE, onClick = open, primary = true, large = true, icon = ZIcons.Plus)
                            } },
                        )
                    }
                }
            }
            if (!hasEmptySearchResult && visibleGroups.builtIn.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    ResourceGroupHeader(Zh.SETTINGS_PLUGIN_PLUGINS_BUILT_IN, visibleGroups.builtIn.size)
                    PluginRows(visibleGroups.builtIn, itemsById, state, actions)
                }
            }
        }
    }

    uninstallId?.let { id ->
        PluginUninstallDialog(
            pluginName = displayNameOf(id),
            pending = "uninstall:$id" in state.busy,
            onDismiss = { uninstallId = null },
            onConfirm = { coroutineScope.launch { if (model.plugins.uninstall(id) == null) uninstallId = null } },
        )
    }
}

/** 一组插件的行。目录里对得上的条目用它的显示信息，对不上（内联的、来源已没了的）就用运行时信息现拼一个。 */
@Composable
private fun PluginRows(plugins: List<JsonObject>, itemsById: Map<String, StorePluginItem>, state: PluginStore.State, actions: PluginActions) {
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        plugins.forEach { plugin ->
            val id = plugin.str("id").orEmpty()
            val item = itemsById[id] ?: StorePluginItem(
                id = id,
                name = plugin.str("name").orEmpty(),
                marketplace = plugin.str("marketplace").orEmpty(),
                installed = true,
                restorable = false,
                orphaned = false,
                listing = null,
                summary = null,
                info = plugin,
                installedMeta = null,
            )
            key(id) { PluginCard(item, state.isEnabled(plugin), actions, state.itemBusy(item)) }
        }
    }
}
