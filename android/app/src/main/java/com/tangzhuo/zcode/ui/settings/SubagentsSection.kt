package com.tangzhuo.zcode.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.key
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.settingsScopeProject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZBadge
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZCheckbox
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.composer.thoughtLabel
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 设置里的「子智能体」（上游 `SubagentsSection.tsx`）。
 *
 * 子智能体是一个 Markdown 文件（`~/.zcode/agents/<名字>.md` 或项目里的 `.zcode/agents/`）：名字、给模型看的描述、系统提示词，
 * 智能体用 Agent 工具按名字调用它。列表分三块：用户自己建的「已安装」、每个插件一组、内置的两个（general-purpose、Explore）。
 * 内置的和插件带来的不能编辑，只能在行里单独指定模型和推理档位。
 */
@Composable
fun SubagentsSection(model: AppModel) {
    val scope by model.resourceScope.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val state by model.subagents.state.collectAsStateWithLifecycle()
    val modelView by model.store.modelView.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    // 正在编辑的子智能体：null 是列表，[NEW_SUBAGENT] 是新建。
    var editing by remember { mutableStateOf<JsonObject?>(null) }
    // 在这一层里按系统返回键是回列表，不是直接退出设置（和市场页、模型设置页一样）。
    BackHandler(enabled = editing != null) { editing = null }
    var confirmDelete by remember { mutableStateOf<JsonObject?>(null) }
    val coroutineScope = rememberCoroutineScope()

    val project = settingsScopeProject(scope, projects)
    LaunchedEffect(project, scope) {
        if (scope is SettingsScope.Project && project == null) model.selectResourceScope(SettingsScope.User)
    }
    val scopeKey = scope.key()
    // 用户页只看用户级的，目录只是给服务当锚点；项目页带项目的目录看全部。
    val userOnly = project == null
    val workspacePath = project?.let(::projectRootPath) ?: model.anchorWorkspacePath().orEmpty()
    LaunchedEffect(scopeKey, workspacePath, userOnly) { model.subagents.load(workspacePath, scopeKey, userOnly) }
    // 选模型要用的目录：进页面重读一遍。
    LaunchedEffect(Unit) { model.store.refreshModelView() }

    val groups = remember(state.agents, query, userOnly, workspacePath) { groupSubagents(state.agents, query, userOnly, workspacePath) }

    SettingsSectionFrame(model, Zh.SETTINGS_SUBAGENTS_TITLE, needsSettings = false) {
        val editingAgent = editing
        if (editingAgent == null) {
            Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                ResourceToolbar(
                    title = Zh.SETTINGS_SUBAGENTS_TITLE,
                    count = groups.user.size + groups.plugin.sumOf { it.third.size } + groups.builtIn.size,
                    query = query,
                    onQueryChange = { query = it },
                    searchPlaceholder = Zh.SETTINGS_SUBAGENTS_SEARCH_PLACEHOLDER,
                    scope = scope,
                    projects = projects,
                    onScopeSelect = model::selectResourceScope,
                )
                if (!state.userScopeAvailable) InlineNoticeBar(Zh.SETTINGS_SUBAGENTS_USER_SCOPE_DESKTOP_ONLY, NoticeTone.Warning, icon = ZIcons.Info)
                state.error?.let { InlineNoticeBar(it, NoticeTone.Error) }
                when {
                    state.key != scopeKey || (state.loading && state.agents.isEmpty()) -> SettingsDashedNotice(Zh.COMMON_LOADING)
                    query.isNotBlank() && groups.user.isEmpty() && groups.plugin.isEmpty() && groups.builtIn.isEmpty() -> SettingsDashedNotice(Zh.SETTINGS_SUBAGENTS_EMPTY)
                    else -> Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                        if (query.isBlank() || groups.user.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(Zh.SETTINGS_SUBAGENTS_GROUP_USER, groups.user.size) {
                                    SettingsRefreshButton(refreshing = state.loading, label = Zh.COMMON_REFRESH) {
                                        coroutineScope.launch { model.subagents.load(workspacePath, scopeKey, userOnly, keepCurrent = true) }
                                    }
                                    if (state.userScopeAvailable) ZButton(Zh.SETTINGS_CREATE_ACTION, icon = ZIcons.Plus, onClick = { editing = NEW_SUBAGENT })
                                }
                                if (groups.user.isEmpty()) {
                                    EmptyStateCard(
                                        title = Zh.SETTINGS_SUBAGENTS_EMPTY,
                                        description = Zh.SETTINGS_SUBAGENTS_ADD_DESCRIPTION,
                                        actions = {
                                            if (state.userScopeAvailable) {
                                                ZButton(Zh.SETTINGS_CREATE_ACTION, large = true, onClick = { editing = NEW_SUBAGENT })
                                            }
                                        },
                                    )
                                } else {
                                    ResourceList {
                                        groups.user.forEach { agent ->
                                            val selection = subagentModelSelection(agent)
                                            SubagentRow(
                                                agent = agent,
                                                name = agent.str("name").orEmpty(),
                                                badges = {
                                                    ZBadge(selection?.str("modelId") ?: Zh.SETTINGS_SUBAGENTS_MODEL_INHERIT)
                                                    ZBadge(subagentToolsLabel(agent))
                                                },
                                                onClick = { editing = agent },
                                                actions = {
                                                    if (agent.str("scope") == "user") {
                                                        ZIconButton(ZIcons.Trash2, onClick = { confirmDelete = agent }, contentDescription = Zh.COMMON_DELETE)
                                                        ZSwitch(
                                                            checked = agent.bool("enabled") ?: true,
                                                            onCheckedChange = { enabled -> coroutineScope.launch { runAgentAction(model) { model.subagents.setEnabled(agent, enabled) } } },
                                                        )
                                                    }
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        groups.plugin.forEach { (_, title, agents) ->
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(title, agents.size)
                                ResourceList {
                                    agents.forEach { agent ->
                                        SubagentRow(
                                            agent = agent,
                                            name = subagentDisplayName(agent),
                                            badges = { ZBadge(subagentToolsLabel(agent)) },
                                            pluginAvatar = true,
                                            below = {
                                                InlineModelControls(modelView, subagentModelSelection(agent)) { selection ->
                                                    coroutineScope.launch {
                                                        runAgentAction(model) { model.subagents.setPluginAgentModelOverride(agent.str("id").orEmpty(), selection) }
                                                    }
                                                }
                                            },
                                        )
                                    }
                                }
                            }
                        }
                        if (groups.builtIn.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(Zh.SETTINGS_SUBAGENTS_GROUP_BUILT_IN, groups.builtIn.size)
                                ResourceList {
                                    groups.builtIn.forEach { agent ->
                                        SubagentRow(
                                            agent = agent,
                                            name = agent.str("name").orEmpty(),
                                            below = {
                                                InlineModelControls(modelView, subagentModelSelection(agent)) { selection ->
                                                    coroutineScope.launch {
                                                        runAgentAction(model) { model.subagents.setBuiltInModelOverride(agent.str("name").orEmpty(), selection) }
                                                    }
                                                }
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else {
            SubagentFormView(
                model = model,
                modelView = modelView,
                agent = editingAgent,
                scope = scope,
                projects = projects,
                onCancel = { editing = null },
                onDelete = if (editingAgent.str("id") != null) ({ confirmDelete = editingAgent }) else null,
                onSaved = { editing = null },
            )
        }
    }

    confirmDelete?.let { agent ->
        ConfirmDialog(
            title = Zh.SETTINGS_SUBAGENTS_DELETE_TITLE,
            description = Zh.SETTINGS_SUBAGENTS_DELETE_DESCRIPTION.replace("{name}", agent.str("name").orEmpty()),
            onDismiss = { confirmDelete = null },
            onConfirm = {
                editing = null
                coroutineScope.launch { runAgentAction(model) { model.subagents.delete(agent) } }
            },
        )
    }
}

/** 一个子智能体页上的写操作：失败把服务端的原因提示出来（服务端的原因是英文原话，上游也这样直接显示）。 */
private suspend fun runAgentAction(model: AppModel, action: suspend () -> Unit) {
    try {
        action()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        model.store.notify(Notice.Message(error.message ?: error.toString()))
    }
}

/** 三组子智能体（上游 SubagentsSection 的分组）：[plugin] 是「插件显示名 → 这一条」。 */
private class SubagentGroups(val user: List<JsonObject>, val plugin: List<Triple<String, String, List<JsonObject>>>, val builtIn: List<JsonObject>)

/** 按来源分组并搜索。用户页不带别的项目里的插件子智能体（它们属于各自的项目）。 */
private fun groupSubagents(agents: List<JsonObject>, query: String, userOnly: Boolean, anchor: String): SubagentGroups {
    val shown = agents.filter { matchesSubagentQuery(query, it) && (!userOnly || it.str("projectPath") == null || it.str("projectPath") == anchor) }
    return SubagentGroups(
        user = shown.filter { subagentSource(it) == "user" },
        // 插件带来的按插件分组：按插件的 ID，没有就按名字；组名用插件显示名，按名字排序。
        plugin = shown.filter { subagentSource(it) == "plugin" }
            .groupBy { it.str("pluginId") ?: it.str("pluginName") ?: it.str("name").orEmpty().substringBefore(':') }
            .map { (key, list) -> Triple(key, pluginDisplayName(key, key, null), list) }
            .sortedBy { it.second },
        builtIn = shown.filter { subagentSource(it) == "built-in" },
    )
}

/**
 * 子智能体行：头像里是一张按颜色画的小脸；名字、模型和工具的徽标、两行描述。
 * 用户自己建的行能点开编辑，右边有开关和删除；内置的和插件带来的在行下面有单独指定模型和档位的控件。
 */
@Composable
private fun SubagentRow(
    agent: JsonObject,
    name: String,
    badges: (@Composable () -> Unit)? = null,
    pluginAvatar: Boolean = false,
    onClick: (() -> Unit)? = null,
    actions: (@Composable () -> Unit)? = null,
    below: (@Composable () -> Unit)? = null,
) {
    val color = agentColor(agent.str("color")) ?: agentColorFromName(name)
    val description = agent.str("description")?.takeIf { it.isNotBlank() } ?: Zh.SETTINGS_SUBAGENTS_NO_DESCRIPTION
    ResourceListRow(
        name = name,
        iconContent = {
            if (pluginAvatar) {
                // 插件带来的：图标槽里是插件的图标，右下角再叠一张身份小脸。
                Box {
                    Icon(ZIcons.Blocks, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                    Box(Modifier.align(Alignment.BottomEnd).size(20.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).background(ZCodeTheme.colors.card).padding(1.dp)) {
                        AgentFace(color, Modifier.fillMaxWidth())
                    }
                }
            } else {
                AgentFace(color, Modifier.size(20.dp))
            }
        },
        badges = badges?.let { { it() } },
        description = description,
        descriptionMaxLines = 2,
        onClick = onClick,
        actions = actions?.let { { it() } },
        below = below,
    )
}

/** 「继承默认」在模型下拉里的值。 */
private const val MODEL_INHERIT = "\u0000inherit"

/**
 * 单独指定模型和推理档位的两个下拉（上游 ModelConfigSelect 加 SubagentReasoningField）。选完立刻保存。
 * 模型下拉最上面是「继承默认」；换了模型之后档位先落到它的最高一档（上游的规矩）。只有一个档位的模型不显示档位下拉。
 */
@Composable
private fun InlineModelControls(modelView: JsonObject?, selection: JsonObject?, onChange: (JsonObject?) -> Unit) {
    val choices = remember(modelView) { availableModels(modelView) }
    val current = selection?.let { chosen -> choices.firstOrNull { it.providerId == chosen.str("providerId") && it.modelId == chosen.str("modelId") } }
    val thought = selection?.pathStr("options", "reasoningLevel")
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        ZSelect(
            value = current?.key ?: MODEL_INHERIT,
            options = listOf(MODEL_INHERIT to Zh.SETTINGS_SUBAGENTS_MODEL_INHERIT) + choices.map { it.key to it.label },
            onSelect = { key ->
                if (key == MODEL_INHERIT) {
                    onChange(null)
                } else {
                    val choice = choices.first { it.key == key }
                    onChange(jsonObj("providerId" to choice.providerId, "modelId" to choice.modelId, "options" to jsonObj("reasoningLevel" to highestReasoningLevel(choice.levels))))
                }
            },
            modifier = Modifier.weight(1f),
        )
        if (current != null && current.levels.size > 1) {
            ZSelect(
                value = thought ?: highestReasoningLevel(current.levels),
                options = current.levels.map { it to thoughtLabel(it) },
                onSelect = { level -> onChange(jsonObj("providerId" to current.providerId, "modelId" to current.modelId, "options" to jsonObj("reasoningLevel" to level))) },
                modifier = Modifier.width(104.dp),
            )
        }
    }
}

/**
 * 子智能体的小脸（上游 `WorkflowAgentFace`）：20 见方的圆角色块，上面两只药丸形的眼睛。
 * 颜色就是子智能体的颜色标记，和对话里子智能体干活时的标记是同一个。
 */
@Composable
private fun AgentFace(color: AgentColor, modifier: Modifier = Modifier) {
    Canvas(modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp)))) {
        drawRoundRect(Color(color.argb), cornerRadius = CornerRadius(6.dp.toPx()))
        val unit = size.minDimension / 20f
        val eye = Size(4f * unit, 6f * unit)
        drawRoundRect(AgentFaceEye, topLeft = Offset(7f * unit, 6f * unit), size = eye, cornerRadius = CornerRadius(2f * unit))
        drawRoundRect(AgentFaceEye, topLeft = Offset(13f * unit, 6f * unit), size = eye, cornerRadius = CornerRadius(2f * unit))
    }
}

/** 眼睛的颜色（上游 `--wf-face-eye`）：带一点透明的近黑，浅色深色的脸上都看得清。 */
private val AgentFaceEye = Color(0xB30D0D0D)

/** 新建 / 编辑子智能体的整页表单。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SubagentFormView(
    model: AppModel,
    modelView: JsonObject?,
    agent: JsonObject,
    scope: SettingsScope,
    projects: List<JsonObject>,
    onCancel: () -> Unit,
    onDelete: (() -> Unit)?,
    onSaved: () -> Unit,
) {
    val isNew = agent.str("id") == null
    var form by remember { mutableStateOf(if (isNew) SubagentForm() else SubagentForm.fromAgent(agent)) }
    var showErrors by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val coroutineScope = rememberCoroutineScope()
    val colors = ZCodeTheme.colors
    val choices = remember(modelView) { availableModels(modelView) }

    fun save() {
        if (!form.canSave(modelView)) return
        saving = true
        coroutineScope.launch {
            try {
                val config = form.toConfig(if (isNew) jsonObj() else carriedSubagentFields(agent))
                if (isNew) model.subagents.create(config) else model.subagents.update(agent, config)
                onSaved()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                model.store.notify(Notice.Message(error.message ?: error.toString()))
            } finally {
                saving = false
            }
        }
    }

    ResourceFormView(
        breadcrumb = if (isNew) Zh.SETTINGS_SUBAGENTS_ADD_NEW else agent.str("name").orEmpty(),
        title = if (isNew) Zh.SETTINGS_SUBAGENTS_ADD_NEW else Zh.SETTINGS_SUBAGENTS_EDIT,
        description = if (isNew) Zh.SETTINGS_SUBAGENTS_ADD_DESCRIPTION else Zh.SETTINGS_SUBAGENTS_EDIT_DESCRIPTION,
        onCancel = onCancel,
        onDelete = onDelete,
        canSave = form.canSave(modelView),
        saving = saving,
        onSave = { showErrors = true; save() },
    ) {
        FormField(Zh.SETTINGS_SUBAGENTS_SCOPE_LABEL) { ScopeMenuButton(scope, projects, enabled = isNew, onSelect = model::selectResourceScope) }
        FormField(Zh.SETTINGS_SUBAGENTS_FORM_NAME_LABEL, error = if (showErrors) form.nameError() else null) {
            ZTextField(form.name, { form = form.copy(name = it) }, Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_SUBAGENTS_FORM_NAME_PLACEHOLDER, error = showErrors && form.nameError() != null)
        }
        FormField(Zh.SETTINGS_SUBAGENTS_FORM_COLOR_LABEL) {
            // 八个颜色点排成一行；选中的那个大一号。
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                AgentColor.entries.forEach { color ->
                    Box(
                        Modifier
                            .size(if (color == form.color) 28.dp else 24.dp)
                            .clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
                            .background(MaterialTheme.colorScheme.background)
                            .padding(2.dp)
                            .zClickable(shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))) { form = form.copy(color = color) },
                        contentAlignment = Alignment.Center,
                    ) {
                        AgentFace(color, Modifier.size(if (color == form.color) 24.dp else 18.dp))
                    }
                }
            }
        }
        val currentChoice = choices.firstOrNull { it.providerId == form.providerId && it.modelId == form.modelId }
        FormField(Zh.SETTINGS_SUBAGENTS_FORM_MODEL_LABEL, error = if (showErrors) form.modelError(modelView) else null) {
            ZSelect(
                value = currentChoice?.key ?: MODEL_INHERIT,
                options = listOf(MODEL_INHERIT to Zh.SETTINGS_SUBAGENTS_MODEL_INHERIT) + choices.map { it.key to it.label },
                onSelect = { key ->
                    form = if (key == MODEL_INHERIT) {
                        form.copy(providerId = null, modelId = null, thoughtLevel = null)
                    } else {
                        val choice = choices.first { it.key == key }
                        // 换了模型：档位先落到它的最高一档；还是原来那个模型就保留档位。
                        val keep = if (form.providerId == choice.providerId && form.modelId == choice.modelId) form.thoughtLevel else null
                        form.copy(providerId = choice.providerId, modelId = choice.modelId, thoughtLevel = keep?.takeIf { it in choice.levels } ?: highestReasoningLevel(choice.levels))
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        // 推理档位紧跟在模型下面，自己不带标签（上游 SubagentReasoningField 在表单里也不显示标签）；模型只有一个档位时整个不出现。
        if (currentChoice != null && currentChoice.levels.size > 1) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                ZSelect(
                    value = form.thoughtLevel ?: highestReasoningLevel(currentChoice.levels),
                    options = currentChoice.levels.map { it to thoughtLabel(it) },
                    onSelect = { level -> form = form.copy(thoughtLevel = level) },
                    modifier = Modifier.fillMaxWidth(),
                )
                if (showErrors) form.thoughtLevelError(modelView)?.let { Text(it, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.error) }
            }
        }
        FormField(Zh.SETTINGS_SUBAGENTS_FORM_DESCRIPTION_LABEL, error = if (showErrors) form.descriptionError() else null) {
            ZTextField(form.description, { form = form.copy(description = it) }, Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_SUBAGENTS_FORM_DESCRIPTION_PLACEHOLDER, error = showErrors && form.descriptionError() != null)
        }
        FormField(Zh.SETTINGS_SUBAGENTS_FORM_TOOLS_LABEL, hint = Zh.SETTINGS_SUBAGENTS_FORM_TOOLS_CARD_TITLE) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ZSelect(
                    value = if (form.inheritAllTools) "all" else "custom",
                    options = listOf("all" to Zh.SETTINGS_SUBAGENTS_FORM_TOOLS_MODE_ALL, "custom" to Zh.SETTINGS_SUBAGENTS_FORM_TOOLS_MODE_CUSTOM),
                    onSelect = { mode ->
                        form = if (mode == "custom") {
                            // 切到「自定义」时一个都没勾，就先把九个全勾上（上游的规矩）。
                            form.copy(inheritAllTools = false, selectedTools = form.selectedTools.ifEmpty { SUBAGENT_TOOLS.toSet() })
                        } else {
                            form.copy(inheritAllTools = true)
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
                if (!form.inheritAllTools) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        SUBAGENT_TOOLS.forEach { tool ->
                            val checked = tool in form.selectedTools
                            Row(
                                Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { form = form.copy(selectedTools = if (checked) form.selectedTools - tool else form.selectedTools + tool) },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                ZCheckbox(checked = checked, onCheckedChange = { on -> form = form.copy(selectedTools = if (on) form.selectedTools + tool else form.selectedTools - tool) })
                                Text(tool, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                                // 会改动东西的工具，名字后面一个红点提醒。
                                if (tool in MUTATING_SUBAGENT_TOOLS) Box(Modifier.padding(start = 6.dp).size(6.dp).clip(CircleShape).background(MaterialTheme.colorScheme.error))
                            }
                        }
                    }
                }
            }
        }
        FormField(Zh.SETTINGS_SUBAGENTS_FORM_SYSTEM_PROMPT_LABEL, error = if (showErrors) form.promptError() else null) {
            ZTextField(form.systemPrompt, { form = form.copy(systemPrompt = it) }, Modifier.fillMaxWidth().heightIn(min = 96.dp), placeholder = Zh.SETTINGS_SUBAGENTS_FORM_SYSTEM_PROMPT_PLACEHOLDER, singleLine = false, minLines = 4, error = showErrors && form.promptError() != null)
        }
        Row(Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(MaterialTheme.colorScheme.background).padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(Zh.SETTINGS_SUBAGENTS_FORM_INJECT_AGENTS_MD_LABEL, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
            ZSwitch(checked = form.injectAgentsMd, onCheckedChange = { form = form.copy(injectAgentsMd = it) })
        }
    }
}

/** 打开「新建」表单时代替子智能体的那个空对象。 */
private val NEW_SUBAGENT = jsonObj()
