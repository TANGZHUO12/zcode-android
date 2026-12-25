package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.key
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.settingsScopeProject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.engine.EngineInstaller
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.BrandDisplay
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.composer.EngineBuiltinSkills
import com.tangzhuo.zcode.ui.composer.MentionCategory
import com.tangzhuo.zcode.ui.composer.MentionData
import com.tangzhuo.zcode.ui.composer.MentionItem
import com.tangzhuo.zcode.ui.composer.MentionMarkdown
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 设置里的「技能」（上游 `SkillsSection.tsx`，挂在 `PluginsSection` 的 skill 模式下）。
 *
 * 上面是作用域、标题和计数、搜索框；下面是「已安装」（用户自己建的和工作区里的）和每个插件一组（插件自带的技能）。
 * 这里的技能写进对话的 `$` 面板和智能体的技能目录。新建技能不是表单：开一个新任务、把 `skill-creator` 技能放进输入框；
 * 编辑在 Mac 版里也没有，详情是只读的。
 */
@Composable
fun SkillsSection(model: AppModel) {
    val scope by model.resourceScope.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val state by model.skills.state.collectAsStateWithLifecycle()
    val plugins by model.plugins.state.collectAsStateWithLifecycle()
    val pluginRevision by model.plugins.revision.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    var detail by remember { mutableStateOf<JsonObject?>(null) }
    var confirmDelete by remember { mutableStateOf<JsonObject?>(null) }
    var importOpen by remember { mutableStateOf(false) }
    val coroutineScope = rememberCoroutineScope()
    // 安装包自带的内置技能：只能开关，不能删除（删了下次启动引擎又会被装回来，那个垃圾桶只会骗人）。
    val context = LocalContext.current
    val builtinSkills = remember { EngineInstaller.builtinSkillNames(context) }

    // 作用域选中的项目已经被删掉了：退回「用户」。
    val project = settingsScopeProject(scope, projects)
    LaunchedEffect(project, scope) {
        if (scope is SettingsScope.Project && project == null) model.selectResourceScope(SettingsScope.User)
    }
    val scopeKey = scope.key()
    // 用户作用域也要带一个目录给服务当锚点（上游的「本机 = 基础服务 + 锚点项目」）。
    val workspacePath = project?.let(::projectRootPath) ?: model.anchorWorkspacePath()
    LaunchedEffect(scopeKey, workspacePath, pluginRevision) {
        workspacePath?.let { model.skills.load(it, scopeKey) }
    }
    // 插件的显示名来自插件总览；插件一有变动上面的 effect 就重读技能。
    LaunchedEffect(Unit) { model.anchorWorkspacePath()?.let { model.plugins.load(it) } }

    val groups = remember(state.skills, query) { groupSkills(state.skills, query) }
    val overview = plugins.overview
    val pluginGroups = remember(groups.plugin, overview) {
        groupByPlugin(groups.plugin, { it.str("pluginId") }, { it.str("pluginName") }, overview)
    }

    SettingsSectionFrame(model, Zh.SETTINGS_SKILLS_TITLE, needsSettings = false) {
        Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
            ResourceToolbar(
                title = Zh.SETTINGS_PLUGIN_TAB_SKILLS,
                count = groups.local.size + groups.plugin.size,
                query = query,
                onQueryChange = { query = it },
                searchPlaceholder = Zh.SETTINGS_SKILLS_SEARCH_PLACEHOLDER,
                scope = scope,
                projects = projects,
                onScopeSelect = model::selectResourceScope,
            )
            if (state.diagnostics.isNotEmpty()) SkillDiagnostics(state.diagnostics)
            if (!state.userScopeAvailable) {
                InlineNoticeBar(Zh.SETTINGS_SKILLS_USER_SCOPE_DESKTOP_ONLY, NoticeTone.Warning, icon = ZIcons.Info)
            }
            state.error?.let { InlineNoticeBar(it, NoticeTone.Error) }
            when {
                workspacePath == null -> SettingsDashedNotice(Zh.COMMON_LOADING)
                state.key != scopeKey || (state.loading && state.skills.isEmpty()) -> SettingsDashedNotice(Zh.COMMON_LOADING)
                query.isNotBlank() && groups.local.isEmpty() && groups.plugin.isEmpty() -> SettingsDashedNotice(Zh.SETTINGS_PLUGIN_SKILLS_SEARCH_EMPTY)
                else -> Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                    // 搜索时「已安装」里没有命中的话，这一组连同它的按钮一起不显示。
                    if (query.isBlank() || groups.local.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            ResourceGroupHeader(Zh.SETTINGS_PLUGIN_SKILLS_INSTALLED, groups.local.size) {
                                MoreActionsButton { close ->
                                    ZMenuItem(text = Zh.SETTINGS_RESOURCE_ACTIONS_IMPORT, icon = ZIcons.SquareArrowRightEnter, enabled = state.userScopeAvailable) {
                                        close()
                                        importOpen = true
                                    }
                                }
                                SettingsRefreshButton(refreshing = state.loading, label = Zh.SETTINGS_SKILLS_REFRESH) {
                                    workspacePath.let { coroutineScope.launch { model.skills.load(it, scopeKey, keepCurrent = true) } }
                                }
                                ZButton(Zh.SETTINGS_CREATE_ACTION, icon = ZIcons.Plus, onClick = { newSkillWithCreator(model, state.skills) })
                            }
                            if (groups.local.isEmpty()) {
                                EmptyStateCard(
                                    title = Zh.SETTINGS_PLUGIN_SKILLS_EMPTY_INSTALLED_TITLE,
                                    description = Zh.SETTINGS_PLUGIN_SKILLS_EMPTY_INSTALLED_DESCRIPTION,
                                    actions = {
                                        ZButton(Zh.SETTINGS_PLUGIN_SKILLS_NEW_SKILL, large = true, onClick = { newSkillWithCreator(model, state.skills) })
                                        ZButton(Zh.SETTINGS_SKILLS_IMPORT_ACTION, outline = true, large = true, enabled = state.userScopeAvailable, onClick = { importOpen = true })
                                    },
                                )
                            } else {
                                ResourceList {
                                    groups.local.forEach { skill ->
                                        SkillRow(
                                            skill,
                                            onClick = { detail = skill },
                                            onToggle = { enabled -> coroutineScope.launch { model.skills.setEnabled(skill, enabled) } },
                                            onDelete = if (isBuiltinSkill(skill, builtinSkills)) null else ({ confirmDelete = skill }),
                                        )
                                    }
                                }
                            }
                        }
                    }
                    pluginGroups.forEach { (_, title, skills) ->
                        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            ResourceGroupHeader(title, skills.size)
                            ResourceList {
                                skills.forEach { skill -> SkillRow(skill, onClick = { detail = skill }) }
                            }
                        }
                    }
                }
            }
        }
    }

    detail?.let { skill -> SkillDetailDialog(skill, onDismiss = { detail = null }) }
    confirmDelete?.let { skill ->
        ConfirmDialog(
            title = Zh.SETTINGS_SKILLS_DELETE_TITLE,
            description = Zh.SETTINGS_SKILLS_DELETE_DESCRIPTION.replace("{name}", BrandDisplay.skillDisplayName(skill)),
            onDismiss = { confirmDelete = null },
            onConfirm = { coroutineScope.launch { model.skills.delete(skill) } },
        )
    }
    if (importOpen) {
        ImportDialog(model, category = "skills", copy = ImportCopy.Skills, workspacePath = workspacePath, onDismiss = { importOpen = false }) {
            workspacePath?.let { coroutineScope.launch { model.skills.load(it, scopeKey, keepCurrent = true) } }
        }
    }
}

/**
 * 「新建技能」：开一个新任务，把 `skill-creator` 这个技能作为提及放进输入框（上游是新建会话并带上这段初始输入）。
 * 装了 skill-creator 插件时带上它的路径，没装就只有一个名字。
 */
internal fun newSkillWithCreator(model: AppModel, skills: List<JsonObject>) {
    newTaskWithSkill(model, "skill-creator", skills.firstOrNull { it.str("name") == "skill-creator" })
}

/** 开一个新任务，把一个技能作为提及放进输入框。技能页的「新建技能」和插件页的「创建插件」都用它。 */
internal fun newTaskWithSkill(model: AppModel, name: String, skill: JsonObject?) {
    val path = skill?.str("path").orEmpty()
    model.newTaskWithMention(
        MentionItem(
            id = skill?.str("id")?.let { "skill:$it" } ?: "skill:$name",
            category = MentionCategory.Skills,
            label = name,
            description = skill?.str("description").orEmpty(),
            value = name,
            markdown = MentionMarkdown.skill(name, path.takeIf { it.isNotEmpty() }),
            data = MentionData(path = path.takeIf { it.isNotEmpty() }, scope = skill?.str("scope")),
        ),
    )
}

/**
 * 技能行：图标、名字、一行描述。自己建的技能右边有开关和删除；安装包自带的内置技能只有开关（[onDelete] 不给）；
 * 插件自带的什么都不能改。
 */
@Composable
private fun SkillRow(skill: JsonObject, onClick: () -> Unit, onToggle: ((Boolean) -> Unit)? = null, onDelete: (() -> Unit)? = null) {
    val fromPlugin = skill.str("scope") == "plugin"
    ResourceListRow(
        name = BrandDisplay.skillDisplayName(skill),
        icon = if (fromPlugin) ZIcons.Blocks else ZIcons.WandSparkles,
        // 安装包自带的内置技能在英文界面下显示 EngineBuiltinSkills 里的英文介绍，详情里也是（中文界面下就是服务端给的那句）。
        description = BrandDisplay.polishDescription(EngineBuiltinSkills.description(skill)) ?: Zh.SETTINGS_SKILLS_NO_DESCRIPTION,
        onClick = onClick,
        actions = {
            if (!fromPlugin && onToggle != null) {
                if (onDelete != null) ZIconButton(ZIcons.Trash2, onClick = onDelete, contentDescription = Zh.COMMON_DELETE)
                ZSwitch(checked = skill.bool("enabled") ?: true, onCheckedChange = onToggle)
            }
        },
    )
}

/** 详情（只读）：描述、范围、状态、版本、Slug、发布时间、Owner ID、文件路径；哪一项没有值就不显示。 */
@Composable
private fun SkillDetailDialog(skill: JsonObject, onDismiss: () -> Unit) {
    val metadata = skill.sub("metadata")
    val colors = ZCodeTheme.colors
    val scopeLabel = when (skill.str("scope")) {
        "plugin" -> Zh.SETTINGS_SKILLS_SCOPE_PLUGIN
        "workspace" -> Zh.SETTINGS_SKILLS_SCOPE_WORKSPACE_FALLBACK
        else -> Zh.SETTINGS_SKILLS_SCOPE_PERSONAL
    }
    val enabled = skill.bool("enabled") ?: true
    val publishedAt = metadata?.long("publishedAt")?.let { runCatching { java.time.Instant.ofEpochMilli(it).toString() }.getOrNull() }
    val fields = listOf(
        Zh.SETTINGS_SKILLS_DETAIL_SCOPE to scopeLabel,
        Zh.SETTINGS_SKILLS_DETAIL_STATUS to if (enabled) Zh.SETTINGS_SKILLS_DETAIL_ENABLED else Zh.SETTINGS_SKILLS_DETAIL_DISABLED,
        Zh.SETTINGS_SKILLS_DETAIL_VERSION to metadata?.str("version"),
        Zh.SETTINGS_SKILLS_DETAIL_SLUG to metadata?.str("slug"),
        Zh.SETTINGS_SKILLS_DETAIL_PUBLISHED_AT to publishedAt,
        Zh.SETTINGS_SKILLS_DETAIL_OWNER_ID to metadata?.str("ownerId"),
        Zh.SETTINGS_SKILLS_DETAIL_PATH to skill.str("path"),
    )
    ZDialog(onDismissRequest = onDismiss, title = BrandDisplay.skillDisplayName(skill)) {
        // 描述和字段自己滚动，「关闭」固定留在弹窗底部，长说明时不会被挤出小屏窗口。
        Column(
            Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            EngineBuiltinSkills.description(skill)?.let { description ->
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(Zh.SETTINGS_SKILLS_DETAIL_DESCRIPTION, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
                    Text(BrandDisplay.polishDescription(description) ?: description, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                }
            }
            fields.forEach { (label, value) ->
                if (!value.isNullOrBlank()) {
                    val mono = label == Zh.SETTINGS_SKILLS_DETAIL_PATH
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(label, style = ZCodeType.uiBase, color = colors.foregroundSubtle, modifier = Modifier.width(96.dp))
                        Text(value, style = if (mono) ZCodeType.monoSm else ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
                    }
                }
            }
        }
        Row(Modifier.align(Alignment.End)) {
            ZButton(Zh.COMMON_CLOSE, onClick = onDismiss)
        }
    }
}

/** 诊断条（上游 SkillsSection 的 diagnostics）：有错误或警告才出现，点标题展开，每条是级别、原因、技能名和路径。 */
@Composable
private fun SkillDiagnostics(diagnostics: List<JsonObject>) {
    var expanded by remember { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    val errors = diagnostics.count { it.str("severity") == "error" }
    val warnings = diagnostics.size - errors
    val rounded = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Column(Modifier.fillMaxWidth().clip(rounded).background(colors.warning.copy(alpha = 0.10f))) {
        Row(
            Modifier.fillMaxWidth().zClickable(shape = rounded) { expanded = !expanded }.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                Zh.SETTINGS_SKILLS_DIAGNOSTICS_SUMMARY.replace("{errorCount}", errors.toString()).replace("{warningCount}", warnings.toString()),
                style = ZCodeType.uiBase,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            Icon(ZIcons.ChevronRight, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
        }
        if (expanded) {
            diagnostics.forEach { diagnostic ->
                Column(Modifier.fillMaxWidth().background(colors.warning.copy(alpha = 0.06f)).padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    val isError = diagnostic.str("severity") == "error"
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            (diagnostic.str("severity") ?: "").uppercase(),
                            style = ZCodeType.uiXs.copy(fontWeight = FontWeight.SemiBold),
                            color = if (isError) MaterialTheme.colorScheme.error else colors.warning,
                        )
                        Text(skillDiagnosticLabel(diagnostic.str("code")), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                        diagnostic.str("skillName")?.let { Text("· $it", style = ZCodeType.uiBase, color = colors.foregroundSubtle) }
                    }
                    diagnostic.str("message")?.let { Text(it, style = ZCodeType.uiSm, color = colors.foregroundSubtle) }
                    diagnostic.str("path")?.let { Text(it, style = ZCodeType.monoSm, color = colors.foregroundSubtle, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                }
            }
        }
    }
}

/** 诊断原因的中文说法（词条 `settings.skills.diagnostics.code.*`）；不认识的代码原样显示。 */
private fun skillDiagnosticLabel(code: String?): String = when (code) {
    "skill_root_not_found" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_ROOT_NOT_FOUND
    "skill_scan_failed" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_SCAN_FAILED
    "skill_read_failed" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_READ_FAILED
    "skill_missing_frontmatter" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_MISSING_FRONTMATTER
    "skill_invalid_frontmatter" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_INVALID_FRONTMATTER
    "skill_missing_name" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_MISSING_NAME
    "skill_invalid_name" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_INVALID_NAME
    "skill_missing_description" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_MISSING_DESCRIPTION
    "skill_description_too_long" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_DESCRIPTION_TOO_LONG
    "skill_unknown_frontmatter" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_UNKNOWN_FRONTMATTER
    "skill_duplicate_name" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_DUPLICATE_NAME
    "skill_too_large" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_TOO_LARGE
    "skill_not_found" -> Zh.SETTINGS_SKILLS_DIAGNOSTICS_CODE_SKILL_NOT_FOUND
    else -> code.orEmpty()
}
