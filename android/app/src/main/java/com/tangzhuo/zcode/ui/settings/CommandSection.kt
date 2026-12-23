package com.tangzhuo.zcode.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.pathObj
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.key
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.settingsScopeProject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 设置里的「命令」（上游 `CommandsSection.tsx`，挂在 `PluginsSection` 的 command 模式下）。
 *
 * 用户自己写的命令是一个 Markdown 文件（`~/.zcode/commands/<名字>.md` 或项目里的 `.zcode/commands/`），正文是调用时发出去的提示词，
 * 在对话里敲 `/名字` 就能用；下面还有启用着的插件自带的命令。点一行进编辑；新建和编辑是整页的表单。
 */
@Composable
fun CommandSection(model: AppModel) {
    val scope by model.resourceScope.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val state by model.commands.state.collectAsStateWithLifecycle()
    val plugins by model.plugins.state.collectAsStateWithLifecycle()
    val pluginRevision by model.plugins.revision.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    var importOpen by remember { mutableStateOf(false) }
    // 正在编辑的命令：null 是列表，非 null 是表单。新建用 [NEW_COMMAND] 表示。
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
    // 用户作用域读的时候不带目录（带了会把项目里的也读出来）；项目作用域带项目的目录。
    val workspacePath = project?.let(::projectRootPath)
    val anchor = model.anchorWorkspacePath()
    LaunchedEffect(scopeKey, workspacePath, pluginRevision) { model.commands.load(scopeKey, workspacePath) }
    LaunchedEffect(Unit) { anchor?.let { model.plugins.load(it) } }

    val groups = remember(state.commands, query) { groupCommands(state.commands, query) }
    val overview = plugins.overview
    val pluginGroups = remember(groups.plugin, overview) {
        groupByPlugin(groups.plugin, { it.str("pluginId") }, { it.str("pluginName") }, overview)
    }

    val editingCommand = editing

    SettingsSectionFrame(model, Zh.SETTINGS_COMMANDS_TITLE, needsSettings = false) {
        if (editingCommand == null) {
            Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                ResourceToolbar(
                    title = Zh.SETTINGS_COMMANDS_TITLE,
                    count = groups.local.size + groups.plugin.size,
                    query = query,
                    onQueryChange = { query = it },
                    searchPlaceholder = Zh.SETTINGS_COMMANDS_SEARCH_PLACEHOLDER,
                    scope = scope,
                    projects = projects,
                    onScopeSelect = model::selectResourceScope,
                )
                state.error?.let { InlineNoticeBar(it, NoticeTone.Error) }
                when {
                    state.key != scopeKey || (state.loading && state.commands.isEmpty()) -> SettingsDashedNotice(Zh.COMMON_LOADING)
                    query.isNotBlank() && groups.local.isEmpty() && groups.plugin.isEmpty() -> SettingsDashedNotice(Zh.SETTINGS_PLUGIN_COMMANDS_SEARCH_EMPTY)
                    else -> Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                        if (query.isBlank() || groups.local.isNotEmpty()) {
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(Zh.SETTINGS_PLUGIN_COMMANDS_INSTALLED, groups.local.size) {
                                    MoreActionsButton { close ->
                                        ZMenuItem(text = Zh.SETTINGS_RESOURCE_ACTIONS_IMPORT, icon = ZIcons.SquareArrowRightEnter) {
                                            close()
                                            importOpen = true
                                        }
                                    }
                                    SettingsRefreshButton(refreshing = state.loading, label = Zh.COMMON_REFRESH) {
                                        coroutineScope.launch { model.commands.load(scopeKey, workspacePath, keepCurrent = true) }
                                    }
                                    ZButton(Zh.SETTINGS_CREATE_ACTION, icon = ZIcons.Plus, onClick = { editing = NEW_COMMAND })
                                }
                                if (groups.local.isEmpty()) {
                                    EmptyStateCard(
                                        title = Zh.SETTINGS_PLUGIN_COMMANDS_EMPTY_INSTALLED_TITLE,
                                        description = Zh.SETTINGS_PLUGIN_COMMANDS_EMPTY_INSTALLED_DESCRIPTION,
                                        actions = { ZButton(Zh.SETTINGS_CREATE_ACTION, large = true, onClick = { editing = NEW_COMMAND }) },
                                    )
                                } else {
                                    ResourceList {
                                        groups.local.forEach { command ->
                                            CommandRow(model, command) {
                                                if (isEditableCommand(command)) editing = command
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        pluginGroups.forEach { (_, title, commands) ->
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(title, commands.size)
                                ResourceList { commands.forEach { command -> CommandRow(model, command) } }
                            }
                        }
                    }
                }
            }
        } else {
            CommandFormView(
                model = model,
                command = editingCommand,
                scope = scope,
                projects = projects,
                onCancel = { editing = null },
                onDelete = if (editingCommand.str("id") != null) ({ confirmDelete = editingCommand }) else null,
                onSaved = { editing = null },
            )
        }
    }

    confirmDelete?.let { command ->
        ConfirmDialog(
            title = Zh.SETTINGS_COMMANDS_DELETE_TITLE,
            description = Zh.SETTINGS_COMMANDS_DELETE_DESCRIPTION.replace("{name}", command.str("name").orEmpty()),
            onDismiss = { confirmDelete = null },
            onConfirm = {
                editing = null
                coroutineScope.launch {
                    try {
                        model.commands.delete(command)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (error: Exception) {
                        model.store.notify(Notice.Message(error.message ?: error.toString()))
                    }
                }
            },
        )
    }
    if (importOpen) {
        ImportDialog(model, category = "commands", copy = ImportCopy.Commands, workspacePath = workspacePath ?: anchor, onDismiss = { importOpen = false }) {
            coroutineScope.launch { model.commands.load(scopeKey, workspacePath, keepCurrent = true) }
        }
    }
}

/** 这个命令的文件是 ZCode 自己管的（不是从 `.agents` 那类兼容目录读来的），才能编辑。 */
private fun isEditableCommand(command: JsonObject): Boolean = isUserCommand(command) && command.pathObj("location")?.str("source") == "zcode"

/** 命令行：图标、`/名字` 加参数提示、两行描述；用户自己写的右边有开关。能编辑的行传 [onClick]，插件自带的不可点。 */
@Composable
private fun CommandRow(model: AppModel, command: JsonObject, onClick: (() -> Unit)? = null) {
    val coroutineScope = rememberCoroutineScope()
    val hint = command.str("argumentHint")?.takeIf { it.isNotBlank() }
    val description = command.str("description")?.takeIf { it.isNotBlank() } ?: Zh.SETTINGS_COMMANDS_NO_DESCRIPTION
    ResourceListRow(
        name = command.str("name").orEmpty(),
        icon = ZIcons.Terminal,
        badges = hint?.let { { Text(it, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtlest, maxLines = 1) } },
        description = description,
        descriptionMaxLines = 2,
        onClick = onClick,
        actions = {
            if (isUserCommand(command)) {
                ZSwitch(
                    checked = enabledOrDefault(command),
                    onCheckedChange = { enabled ->
                        coroutineScope.launch {
                            try {
                                model.commands.setEnabled(command, enabled)
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (error: Exception) {
                                model.store.notify(Notice.Message(error.message ?: error.toString()))
                            }
                        }
                    },
                )
            }
        },
    )
}

/** 新建 / 编辑命令的整页表单：名称、作用域、描述、参数提示、提示词。名字和作用域在编辑时不能改。 */
@Composable
private fun CommandFormView(
    model: AppModel,
    command: JsonObject,
    scope: SettingsScope,
    projects: List<JsonObject>,
    onCancel: () -> Unit,
    onDelete: (() -> Unit)?,
    onSaved: () -> Unit,
) {
    val isNew = command.str("id") == null
    var form by remember { mutableStateOf(if (isNew) CommandForm() else CommandForm.fromCommand(command)) }
    // 只在点了保存之后才把字段的毛病摆出来；改哪个字段就清掉哪个的。
    var showErrors by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val coroutineScope = rememberCoroutineScope()

    fun save() {
        if (!form.canSave(isNew)) return
        saving = true
        coroutineScope.launch {
            try {
                // 用户作用域存到用户目录；项目作用域存到那个项目的目录。
                val project = if (isNew) settingsScopeProject(scope, projects)?.let(::projectRootPath) else command.str("projectPath")
                if (isNew) model.commands.create(form.toConfig(), project) else model.commands.update(command, form.toConfig())
                onSaved()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                val message = error.message ?: error.toString()
                model.store.notify(
                    Notice.Message(
                        // 文件已经在了：说成「文件 x.md 已存在」（上游的做法，文件名是用命令名拼的）；别的原因原样显示。
                        if (message.contains("exists") || message.contains("already")) {
                            Zh.FORMS_VALIDATION_FILE_EXISTS.replace("{fileName}", form.name.trim().trimStart('/') + ".md")
                        } else {
                            message
                        },
                    ),
                )
            } finally {
                saving = false
            }
        }
    }

    ResourceFormView(
        breadcrumb = if (isNew) Zh.SETTINGS_COMMANDS_ADD_NEW else command.str("name").orEmpty(),
        title = if (isNew) Zh.SETTINGS_COMMANDS_ADD_NEW else Zh.SETTINGS_COMMANDS_EDIT,
        description = if (isNew) Zh.SETTINGS_COMMANDS_ADD_DESCRIPTION else Zh.SETTINGS_COMMANDS_EDIT_DESCRIPTION,
        onCancel = onCancel,
        onDelete = onDelete,
        canSave = form.canSave(isNew),
        saving = saving,
        onSave = {
            showErrors = true
            save()
        },
    ) {
        FormField(Zh.SETTINGS_COMMANDS_FORM_NAME_LABEL, error = if (showErrors) form.nameError() else null) {
            ZTextField(
                value = form.name,
                onValueChange = { form = form.copy(name = it) },
                modifier = Modifier.fillMaxWidth(),
                placeholder = Zh.SETTINGS_COMMANDS_FORM_NAME_PLACEHOLDER,
                enabled = isNew,
                error = showErrors && form.nameError() != null,
            )
        }
        FormField(Zh.SETTINGS_SCOPE_LABEL) {
            ScopeMenuButton(scope, projects, enabled = isNew, onSelect = model::selectResourceScope)
        }
        FormField(Zh.SETTINGS_COMMANDS_FORM_DESCRIPTION_LABEL) {
            ZTextField(form.description, { form = form.copy(description = it) }, Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_COMMANDS_FORM_DESCRIPTION_PLACEHOLDER)
        }
        FormField(Zh.SETTINGS_COMMANDS_FORM_ARGUMENT_HINT_LABEL) {
            ZTextField(form.argumentHint, { form = form.copy(argumentHint = it) }, Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_COMMANDS_FORM_ARGUMENT_HINT_PLACEHOLDER)
        }
        FormField(Zh.SETTINGS_COMMANDS_FORM_PROMPT_LABEL, error = if (showErrors) form.promptError() else null) {
            ZTextField(form.prompt, { form = form.copy(prompt = it) }, Modifier.fillMaxWidth().heightIn(min = 120.dp), placeholder = Zh.SETTINGS_COMMANDS_FORM_PROMPT_PLACEHOLDER, singleLine = false, minLines = 5, mono = true, error = showErrors && form.promptError() != null)
        }
    }
}

/** 打开「新建」表单时代替命令的那个空对象。 */
private val NEW_COMMAND = jsonObj()
