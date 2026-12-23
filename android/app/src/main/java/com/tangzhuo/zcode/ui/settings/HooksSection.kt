package com.tangzhuo.zcode.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.key
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.settingsScopeProject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZBadge
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 设置里的「钩子」（上游 `HooksSection.tsx`）：任务生命周期的事件发生时自动执行一条命令。
 *
 * 用户级的钩子对所有会话生效；项目里的（`.zcode/config.json` 里的）默认不执行，要逐条信任。改动对新会话生效，
 * 正在跑的会话还是用它启动时的那一份。新建和编辑是整页的表单。
 */
@Composable
fun HooksSection(model: AppModel) {
    val scope by model.resourceScope.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val state by model.hooks.state.collectAsStateWithLifecycle()
    val plugins by model.plugins.state.collectAsStateWithLifecycle()
    val pluginRevision by model.plugins.revision.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    // 正在编辑的钩子：null 是列表，[NEW_HOOK] 是新建。
    var editing by remember { mutableStateOf<JsonObject?>(null) }
    // 在这一层里按系统返回键是回列表，不是直接退出设置（和市场页、模型设置页一样）。
    BackHandler(enabled = editing != null) { editing = null }
    var confirmDelete by remember { mutableStateOf<JsonObject?>(null) }
    val coroutineScope = rememberCoroutineScope()

    val project = settingsScopeProject(scope, projects)
    LaunchedEffect(project, scope) {
        if (scope is SettingsScope.Project && project == null) model.selectResourceScope(SettingsScope.User)
    }
    val projectPath = project?.let(::projectRootPath)
    val anchor = model.anchorWorkspacePath()
    // 用户作用域只看用户级的，目录只是给服务当锚点；项目作用域带项目的目录。
    LaunchedEffect(project, pluginRevision) {
        projectPath?.let { model.hooks.loadProject(scope.key(), it) } ?: anchor?.let { model.hooks.loadUser(it) }
    }
    LaunchedEffect(Unit) { anchor?.let { model.plugins.load(it) } }

    val scopeKey = scope.key()
    val hookScopeLabel = if (project == null) "user" else "project"
    val groups = remember(state.hooks, hookScopeLabel, query) { groupHooks(state.hooks, hookScopeLabel, query) }
    val fromPlugins = remember(plugins.plugins, plugins.overview, hookScopeLabel, query) { pluginHooks(plugins.plugins, plugins.overview, hookScopeLabel, query) }
    val pluginGroups = remember(fromPlugins, plugins.overview) {
        fromPlugins.groupBy { it.plugin.str("id").orEmpty() }
            .map { (pluginId, items) -> Triple(pluginId, pluginDisplayName(pluginId, items.first().plugin.str("name").orEmpty(), plugins.overview), items) }
            .sortedBy { it.second }
    }
    // 这个作用域里还有没信任的钩子时，顶上提示一句（只看已经读到的这个作用域的列表）。
    val needsReview = remember(state.hooks, state.key, scopeKey, hookScopeLabel) {
        state.key == scopeKey && state.hooks.any { hookScope(it) == hookScopeLabel && requiresHookTrust(it) }
    }

    SettingsSectionFrame(model, Zh.SETTINGS_HOOKS_TITLE, needsSettings = false) {
        val editingHook = editing
        if (editingHook == null) {
            Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                ResourceToolbar(
                    title = Zh.SETTINGS_HOOKS_TITLE,
                    count = groups.installed.size + groups.legacy.size + fromPlugins.size,
                    query = query,
                    onQueryChange = { query = it },
                    searchPlaceholder = Zh.SETTINGS_HOOKS_SEARCH_PLACEHOLDER,
                    scope = scope,
                    projects = projects,
                    onScopeSelect = model::selectResourceScope,
                )
                if (project != null && needsReview) InlineNoticeBar(Zh.SETTINGS_HOOKS_REVIEW_NOTICE, NoticeTone.Warning, icon = ZIcons.CircleAlert)
                state.error?.let { InlineNoticeBar(it, NoticeTone.Error) }
                when {
                    // 换作用域的瞬间不画旧作用域的列表。
                    state.key != scopeKey || (state.loading && state.hooks.isEmpty()) -> SettingsDashedNotice(Zh.COMMON_LOADING)
                    query.isNotBlank() && groups.installed.isEmpty() && groups.legacy.isEmpty() && fromPlugins.isEmpty() -> SettingsDashedNotice(Zh.SETTINGS_HOOKS_SEARCH_EMPTY)
                    else -> Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                        // 搜索时「已安装」里没有命中的话，这一组连同它的按钮一起不显示。
                        if (query.isBlank() || groups.installed.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(Zh.SETTINGS_HOOKS_GROUP_INSTALLED, groups.installed.size) {
                                    SettingsRefreshButton(refreshing = state.loading, label = Zh.COMMON_REFRESH) {
                                        projectPath?.let { coroutineScope.launch { model.hooks.loadProject(scopeKey, it, keepCurrent = true) } }
                                            ?: anchor?.let { coroutineScope.launch { model.hooks.loadUser(it, keepCurrent = true) } }
                                    }
                                    ZButton(Zh.SETTINGS_CREATE_ACTION, icon = ZIcons.Plus, onClick = { editing = NEW_HOOK })
                                }
                                if (groups.installed.isEmpty()) {
                                    EmptyStateCard(
                                        title = Zh.SETTINGS_PLUGIN_HOOKS_EMPTY_INSTALLED_TITLE,
                                        description = Zh.SETTINGS_PLUGIN_HOOKS_EMPTY_INSTALLED_DESCRIPTION,
                                        actions = { ZButton(Zh.SETTINGS_HOOKS_ADD, large = true, onClick = { editing = NEW_HOOK }) },
                                    )
                                } else {
                                    ResourceList {
                                        groups.installed.forEach { hook ->
                                            HookRow(hook, icon = ZIcons.Anchor, onClick = if (isEditableHook(hook)) ({ editing = hook }) else null) {
                                                HookTrustControls(model, hook, projectPath ?: anchor.orEmpty())
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        pluginGroups.forEach { (_, title, items) ->
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(title, items.size)
                                ResourceList {
                                    items.forEach { item ->
                                        HookRow(item.hook, icon = ZIcons.Blocks) {
                                            if (item.pluginScope == null) ZBadge(Zh.SETTINGS_HOOKS_SCOPE_UNKNOWN)
                                        }
                                    }
                                }
                            }
                        }
                        if (groups.legacy.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(Zh.SETTINGS_HOOKS_GROUP_LEGACY, groups.legacy.size)
                                ResourceList {
                                    groups.legacy.forEach { hook ->
                                        HookRow(hook, icon = ZIcons.Anchor) {
                                            ZButton(Zh.SETTINGS_HOOKS_IMPORT, outline = true, icon = ZIcons.Download, onClick = {
                                                val target = projectPath ?: anchor ?: return@ZButton
                                                coroutineScope.launch {
                                                    try {
                                                        model.hooks.save(state.hooks + importedHook(hook, target))
                                                        model.store.notify(Notice.Message(Zh.SETTINGS_HOOKS_IMPORTED))
                                                    } catch (cancelled: CancellationException) {
                                                        throw cancelled
                                                    } catch (error: Exception) {
                                                        model.store.notify(Notice.Message(error.message ?: error.toString()))
                                                    }
                                                }
                                            })
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else {
            HookFormView(
                model = model,
                hook = editingHook,
                scope = scope,
                projects = projects,
                workspacePath = projectPath ?: anchor.orEmpty(),
                onCancel = { editing = null },
                onDelete = if (editingHook.str("id") != null) ({ confirmDelete = editingHook }) else null,
                onSaved = { editing = null },
            )
        }
    }

    confirmDelete?.let { hook ->
        ConfirmDialog(
            title = Zh.SETTINGS_HOOKS_DELETE,
            description = Zh.SETTINGS_HOOKS_DELETE_DESCRIPTION.replace("{event}", hook.str("event").orEmpty()),
            onDismiss = { confirmDelete = null },
            onConfirm = {
                editing = null
                coroutineScope.launch {
                    try {
                        model.hooks.save(state.hooks.filterNot { it.str("id") == hook.str("id") })
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (error: Exception) {
                        model.store.notify(Notice.Message(error.message ?: error.toString()))
                    }
                }
            },
        )
    }
}

/**
 * 钩子行：图标、事件名（原样的英文）、下面一行等宽的命令。[actions] 里放信任按钮和开关（可编辑的 ZCode 钩子），
 * 或者「导入」（旧版的）、「作用域未知」（插件的）。
 */
@Composable
private fun HookRow(hook: JsonObject, icon: ImageVector, onClick: (() -> Unit)? = null, actions: (@Composable () -> Unit)? = null) {
    ResourceListRow(
        name = hook.str("event").orEmpty(),
        icon = icon,
        description = hookCommandText(hook).ifEmpty { null },
        onClick = onClick,
        actions = actions?.let { { it() } },
    )
}

/**
 * 可编辑钩子右边的两个控件：项目里的钩子要先信任，信任之前开关是关着的、点不了；入口脚本不在了连信任都不能做。
 * 信任走的是不经会话的「预先信任」（上游在没有审核流程可用时的做法）。
 */
@Composable
private fun HookTrustControls(model: AppModel, hook: JsonObject, workspacePath: String) {
    val coroutineScope = rememberCoroutineScope()
    var trusting by remember { mutableStateOf(false) }
    if (hookScriptUnavailable(hook)) {
        ZBadge(Zh.SETTINGS_HOOKS_REVIEW_SCRIPT_UNAVAILABLE)
        return
    }
    if (requiresHookTrust(hook)) {
        ZButton(Zh.SETTINGS_HOOKS_REVIEW_TRUST, outline = true, icon = ZIcons.ShieldCheck, enabled = !trusting, onClick = {
            trusting = true
            coroutineScope.launch {
                try {
                    val (accepted, reason) = model.hooks.grantTrust(hook, workspacePath)
                    if (!accepted) model.store.notify(Notice.Message(hookTrustFailureMessage(reason)))
                } finally {
                    trusting = false
                }
            }
        })
    }
    ZSwitch(
        checked = if (requiresHookTrust(hook)) false else (hook.bool("enabled") ?: true),
        enabled = !trusting && !requiresHookTrust(hook) && hook.bool("editable") != false,
        onCheckedChange = { enabled ->
            coroutineScope.launch {
                try {
                    model.hooks.save(model.hooks.state.value.hooks.map { if (it.str("id") == hook.str("id")) JsonObject(it + ("enabled" to JsonPrimitive(enabled))) else it })
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    model.store.notify(Notice.Message(error.message ?: error.toString()))
                }
            }
        },
    )
}

/**
 * 新建 / 编辑钩子的整页表单：事件、运行方式、作用域、匹配器、命令；「进程」有参数，「Shell 命令」有 Shell 和「后台运行」；
 * 「高级」里是超时、状态消息、自定义字段。
 */
@Composable
private fun HookFormView(
    model: AppModel,
    hook: JsonObject,
    scope: SettingsScope,
    projects: List<JsonObject>,
    workspacePath: String,
    onCancel: () -> Unit,
    onDelete: (() -> Unit)?,
    onSaved: () -> Unit,
) {
    val isNew = hook.str("id") == null
    var form by remember { mutableStateOf(if (isNew) HookForm() else HookForm.fromHook(hook)) }
    var advancedOpen by rememberSaveable { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val coroutineScope = rememberCoroutineScope()

    fun save() {
        if (!form.canSave()) return
        saving = true
        coroutineScope.launch {
            try {
                val next = form.toHook(hook.takeIf { !isNew }, workspacePath, projectLevel = scope is SettingsScope.Project)
                val current = model.hooks.state.value.hooks
                model.hooks.save(if (isNew) current + next else current.map { if (it.str("id") == next.str("id")) next else it })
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

    val isProcess = form.type == HOOK_TYPE_PROCESS
    ResourceFormView(
        breadcrumb = if (isNew) Zh.SETTINGS_HOOKS_ADD else hook.str("event").orEmpty(),
        title = if (isNew) Zh.SETTINGS_HOOKS_ADD else Zh.SETTINGS_HOOKS_EDIT,
        description = Zh.SETTINGS_HOOKS_DESCRIPTION,
        onCancel = onCancel,
        onDelete = onDelete,
        canSave = form.canSave(),
        saving = saving,
        onSave = { save() },
    ) {
        FormField(Zh.SETTINGS_HOOKS_EVENT) { FormSelect(form.event, HOOK_EVENTS.map { it to it }, onSelect = { form = form.copy(event = it) }) }
        FormField(Zh.SETTINGS_HOOKS_TYPE) {
            FormSelect(form.type, listOf(HOOK_TYPE_PROCESS to Zh.SETTINGS_HOOKS_TYPE_PROCESS, HOOK_TYPE_COMMAND to Zh.SETTINGS_HOOKS_TYPE_COMMAND), onSelect = { form = form.copy(type = it) })
        }
        // 作用域只在新建时能选：编辑时改了，等于把钩子写到另一个文件里去。
        FormField(Zh.SETTINGS_SCOPE_LABEL) { ScopeMenuButton(scope, projects, enabled = isNew, onSelect = model::selectResourceScope) }
        FormFieldsRow {
            FormField(Zh.SETTINGS_HOOKS_MATCHER, hint = Zh.SETTINGS_HOOKS_MATCHER_HINT, modifier = Modifier.weight(1f)) {
                ZTextField(form.matcher, { form = form.copy(matcher = it) }, Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_HOOKS_MATCHER_PLACEHOLDER)
            }
            FormField(Zh.SETTINGS_HOOKS_COMMAND, modifier = Modifier.weight(1f)) {
                ZTextField(form.command, { form = form.copy(command = it) }, Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_HOOKS_COMMAND_PLACEHOLDER, mono = true)
            }
        }
        if (isProcess) {
            FormField(Zh.SETTINGS_HOOKS_ARGS, hint = Zh.SETTINGS_HOOKS_ARGS_HINT) {
                ZTextField(form.args, { form = form.copy(args = it) }, Modifier.fillMaxWidth().heightIn(min = 96.dp), placeholder = Zh.SETTINGS_HOOKS_ARGS_PLACEHOLDER, singleLine = false, minLines = 4, mono = true)
            }
        } else {
            FormFieldsRow {
                FormField(Zh.SETTINGS_HOOKS_SHELL, modifier = Modifier.weight(1f)) {
                    ZTextField(form.shell, { form = form.copy(shell = it) }, Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_HOOKS_SHELL_PLACEHOLDER)
                }
                Column(Modifier.weight(1f).padding(top = 28.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ZSwitch(checked = form.async, onCheckedChange = { form = form.copy(async = it) })
                        Text(Zh.SETTINGS_HOOKS_ASYNC, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                    }
                }
            }
        }
        // 「高级」默认收起。
        Row(
            Modifier.fillMaxWidth().zClickable { advancedOpen = !advancedOpen }.padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(ZIcons.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(top = 2.dp).size(16.dp))
            Text(Zh.SETTINGS_HOOKS_ADVANCED, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
        }
        AnimatedVisibility(visible = advancedOpen) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                FormField(Zh.SETTINGS_HOOKS_TIMEOUT, hint = Zh.SETTINGS_HOOKS_TIMEOUT_HINT) {
                    ZTextField(form.timeout, { form = form.copy(timeout = it) }, Modifier.fillMaxWidth(), numeric = true)
                }
                FormField(Zh.SETTINGS_HOOKS_STATUS_MESSAGE) {
                    ZTextField(form.statusMessage, { form = form.copy(statusMessage = it) }, Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_HOOKS_STATUS_MESSAGE_PLACEHOLDER)
                }
                FormField(Zh.SETTINGS_HOOKS_CUSTOM_JSON, error = form.customError()) {
                    ZTextField(form.customJson, { form = form.copy(customJson = it) }, Modifier.fillMaxWidth().heightIn(min = 120.dp), placeholder = "{\n  \"customKey\": \"value\"\n}", singleLine = false, minLines = 5, mono = true, error = form.customError() != null)
                }
            }
        }
    }
}

/** 打开「新建」表单时代替钩子的那个空对象。 */
private val NEW_HOOK = jsonObj()
