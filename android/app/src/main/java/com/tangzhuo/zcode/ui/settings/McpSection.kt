package com.tangzhuo.zcode.ui.settings

import androidx.activity.compose.BackHandler
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.NasPrefs
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.isAppNasMcp
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.key
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.settingsScopeProject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.BrandDisplay
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZLinkButton
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 设置里的「MCP 服务器」（上游 `McpSettingsSection.tsx`，挂在 `PluginsSection` 的 mcp 模式下）。
 *
 * MCP 服务器给智能体添加工具。用户级的对所有项目生效，项目里的要先信任才会连。下面还有启用着的插件自带的 MCP（只读）。
 * 每一行右边是状态点和开关；点行进编辑。新建和编辑是一个整页的表单，可以填表单，也可以直接贴一段 JSON。
 *
 * 手机上的实际情况：连远程的（HTTP / SSE）能用；在本机起进程的（stdio）要靠手机上有没有那个命令。
 */
@Composable
fun McpSection(model: AppModel) {
    val context = LocalContext.current
    val nasActions = model.nas
    val nasBusy by nasActions.busy.collectAsStateWithLifecycle()
    val scope by model.resourceScope.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val state by model.mcp.state.collectAsStateWithLifecycle()
    val plugins by model.plugins.state.collectAsStateWithLifecycle()
    val pluginRevision by model.plugins.revision.collectAsStateWithLifecycle()
    var query by rememberSaveable { mutableStateOf("") }
    // 正在编辑的记录：null 是列表，[NEW_SERVER] 是新建。
    var editing by remember { mutableStateOf<JsonObject?>(null) }
    // 在这一层里按系统返回键是回列表，不是直接退出设置（和市场页、模型设置页一样）。
    BackHandler(enabled = editing != null) { editing = null }
    var importOpen by remember { mutableStateOf(false) }
    var failureDetail by remember { mutableStateOf<JsonObject?>(null) }
    var trustTarget by remember { mutableStateOf<JsonObject?>(null) }
    val coroutineScope = rememberCoroutineScope()

    val project = settingsScopeProject(scope, projects)
    LaunchedEffect(project, scope) {
        if (scope is SettingsScope.Project && project == null) model.selectResourceScope(SettingsScope.User)
    }
    val scopeKey = scope.key()
    val userScope = project == null
    // 用户级的目录不带工作区；问状态要有一个工作区，用户页拿锚点来问。
    val projectPath = project?.let(::projectRootPath)
    val anchor = model.anchorWorkspacePath().orEmpty()
    LaunchedEffect(scopeKey, userScope, projectPath, pluginRevision) {
        model.mcp.load(projectPath, scopeKey)
        model.mcp.refreshStatuses(projectPath ?: anchor, connect = false)
    }
    LaunchedEffect(Unit) { anchor.takeIf(String::isNotEmpty)?.let { model.plugins.load(it) } }

    // 「待处理优先」：出错的、等授权的排前面，其余保持原顺序。
    val servers = remember(state.servers, state.statuses, userScope, projectPath, query) {
        state.servers.filter { mcpInScope(it, userScope, projectPath) }
            .filter { matchesResourceQuery(query, it.str("name"), BrandDisplay.mcpDisplayName(it), mcpDescription(it)) }
            .sortedBy { if (mcpStatusTone(it, state.statuses[it.str("name")] as? JsonObject) == McpStatusTone.Error) 0 else 1 }
    }
    // 启用着的插件自带的 MCP：名字去掉 `plugin:<插件名>:` 前缀，按插件分组。
    val pluginGroups = remember(plugins.plugins, plugins.overview) {
        plugins.plugins.filter { it.bool("enabled") ?: false }.map { plugin ->
            val id = plugin.str("id").orEmpty()
            Triple(id, pluginDisplayName(id, plugin.str("name").orEmpty(), plugins.overview), plugin.strings("mcpServerNames").map { it.substringAfterLast(':') })
        }.filter { it.third.isNotEmpty() }.sortedBy { it.second }
    }
    val total = servers.size + pluginGroups.sumOf { it.third.size }

    SettingsSectionFrame(model, Zh.SETTINGS_MCP_TITLE, needsSettings = false) {
        val editingRecord = editing
        if (editingRecord == null) {
            Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                ResourceToolbar(
                    title = Zh.SETTINGS_PLUGIN_TAB_MCPS,
                    count = total,
                    query = query,
                    onQueryChange = { query = it },
                    searchPlaceholder = Zh.SETTINGS_MCP_SEARCH_PLACEHOLDER,
                    scope = scope,
                    projects = projects,
                    onScopeSelect = model::selectResourceScope,
                )
                state.error?.let { InlineNoticeBar(it, NoticeTone.Error) }
                when {
                    state.key != scopeKey || (state.loading && state.servers.isEmpty()) -> SettingsDashedNotice(Zh.COMMON_LOADING)
                    query.isNotBlank() && total == 0 -> SettingsDashedNotice(Zh.SETTINGS_PLUGIN_MCP_SEARCH_EMPTY)
                    else -> Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            ResourceGroupHeader(Zh.SETTINGS_PLUGIN_MCP_INSTALLED, servers.size) {
                                MoreActionsButton { close ->
                                    ZMenuItem(text = Zh.SETTINGS_RESOURCE_ACTIONS_IMPORT, icon = ZIcons.SquareArrowRightEnter) {
                                        close()
                                        importOpen = true
                                    }
                                }
                                SettingsRefreshButton(refreshing = state.refreshing, label = Zh.COMMON_REFRESH) {
                                    coroutineScope.launch {
                                        model.mcp.load(projectPath, scopeKey, keepCurrent = true)
                                        model.mcp.refreshStatuses(projectPath ?: anchor, connect = true)?.let { model.store.notify(Notice.Message(Zh.SETTINGS_MCP_REFRESH_FAILED.replace("{error}", it))) }
                                    }
                                }
                                ZButton(Zh.SETTINGS_CREATE_ACTION, icon = ZIcons.Plus, onClick = { editing = NEW_SERVER })
                            }
                            // 自己的一条都没有、也没在搜索时，是一张带两个按钮的空态卡（插件自带的另算）。
                            if (servers.isEmpty() && query.isBlank()) {
                                run {
                                    EmptyStateCard(
                                        title = Zh.SETTINGS_PLUGIN_MCP_EMPTY_INSTALLED_TITLE,
                                        description = Zh.SETTINGS_PLUGIN_MCP_EMPTY_INSTALLED_DESCRIPTION,
                                        actions = {
                                            ZButton(Zh.SETTINGS_PLUGIN_MCP_NEW_SERVER, large = true, onClick = { editing = NEW_SERVER })
                                            ZButton(Zh.SETTINGS_RESOURCE_ACTIONS_IMPORT, outline = true, large = true, onClick = { importOpen = true })
                                        },
                                    )
                                }
                            } else if (servers.isNotEmpty()) {
                                ResourceList {
                                    servers.forEach { record ->
                                        McpRow(
                                            record = record,
                                            toggleEnabled = !isAppNasMcp(record, nasActions.expectedMcp()) || nasBusy == 0,
                                            status = state.statuses[record.str("name")] as? JsonObject,
                                            onClick = if (record.sub("location")?.str("source") == "zcode") ({ editing = record }) else null,
                                            onToggle = { enabled -> coroutineScope.launch {
                                                mcpAction(model) {
                                                    if (isAppNasMcp(record, nasActions.expectedMcp())) {
                                                        val skill = nasActions.setEnabled(enabled)
                                                        if (skill.sub("skill")?.bool("keptUserSkill") == true) model.store.notify(Notice.Message(StringsSettings.NAS_USER_SKILL_KEPT))
                                                    } else {
                                                        model.mcp.setEnabled(record, enabled)
                                                    }
                                                }
                                            } },
                                            onTrust = { trustTarget = record },
                                            onShowFailure = { failureDetail = it },
                                        )
                                    }
                                }
                            }
                        }
                        pluginGroups.forEach { (_, title, names) ->
                            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                ResourceGroupHeader(title, names.size)
                                ResourceList {
                                    names.forEach { name ->
                                        ResourceListRow(name = BrandDisplay.mcpDisplayName(name), icon = ZIcons.Blocks, description = Zh.SETTINGS_MCP_STATUS_UNKNOWN_REASON)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else {
            McpFormView(
                model = model,
                record = editingRecord,
                scope = scope,
                projects = projects,
                onCancel = { editing = null },
                onSaved = { editing = null },
            )
        }
    }

    // 失败详情：一句处理建议，加等宽的原始错误。
    failureDetail?.let { status ->
        ZDialog(onDismissRequest = { failureDetail = null }, title = mcpFailureLabel(status.str("failureKind"))) {
            Text(status.str("error") ?: Zh.SETTINGS_MCP_STATUS_ERROR_REASON, style = ZCodeType.monoSm, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.heightIn(max = 200.dp).verticalScroll(rememberScrollState()))
            Row(Modifier.align(Alignment.End)) { ZButton(Zh.COMMON_CLOSE, onClick = { failureDetail = null }) }
        }
    }
    // 信任 / 撤销信任的确认框：说明会运行本地命令，附上这份声明的原文。
    trustTarget?.let { record ->
        val trust = (state.statuses[record.str("name")] as? JsonObject)?.sub("workspaceTrust")
        val trusted = trust?.bool("trusted") == true
        ConfirmDialog(
            title = (if (trusted) Zh.SETTINGS_MCP_TRUST_REVOKE_TITLE else Zh.SETTINGS_MCP_TRUST_TITLE).replace("{name}", BrandDisplay.mcpDisplayName(record)),
            description = Zh.SETTINGS_MCP_TRUST_DESCRIPTION,
            confirmLabel = if (trusted) Zh.SETTINGS_MCP_TRUST_REVOKE else Zh.SETTINGS_MCP_TRUST_ACTION,
            onDismiss = { trustTarget = null },
            body = {
                Text(trust?.str("display") ?: record.sub("config")?.toString().orEmpty(), style = ZCodeType.monoSm, color = MaterialTheme.colorScheme.onSurface, maxLines = 8, overflow = TextOverflow.Ellipsis, modifier = Modifier.heightIn(max = 160.dp).verticalScroll(rememberScrollState()))
            },
        ) {
            coroutineScope.launch {
                val ok = model.mcp.setTrust(projectPath ?: anchor, record.str("name").orEmpty(), trust?.str("declarationDigest").orEmpty(), !trusted)
                if (!ok) model.store.notify(Notice.Message(Zh.SETTINGS_MCP_TRUST_FAILED))
                model.mcp.refreshStatuses(projectPath ?: anchor, connect = false)
            }
        }
    }
    if (importOpen) {
        ImportDialog(model, category = "mcpServers", copy = ImportCopy.McpServers, workspacePath = projectPath ?: anchor, onDismiss = { importOpen = false }) {
            coroutineScope.launch { model.mcp.load(projectPath, scopeKey, keepCurrent = true) }
        }
    }
}

/** 一个 MCP 页上的写操作：失败把原因提示出来。 */
private suspend fun mcpAction(model: AppModel, action: suspend () -> Unit): Boolean {
    return try {
        action()
        true
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        model.store.notify(Notice.Message(error.message ?: error.toString()))
        false
    }
}

/** 状态点：连上绿、连接中黄并转圈、出错红、要注意（等授权、没信任）警告色，其余最淡。 */
@Composable
private fun StatusDot(tone: McpStatusTone) {
    val material = MaterialTheme.colorScheme
    val colors = ZCodeTheme.colors
    val color = when (tone) {
        McpStatusTone.Connected -> colors.success
        McpStatusTone.Connecting -> colors.warning
        McpStatusTone.Error -> material.error
        McpStatusTone.Attention -> colors.warning
        McpStatusTone.Idle -> colors.foregroundSubtlest
    }
    if (tone == McpStatusTone.Connecting) LocalArtStyleSpec.current.progressIndicator(Modifier, color, 12.dp, 1.5.dp) else Box(Modifier.size(10.dp).clip(RoundedCornerShape(50)).background(color))
}

/**
 * 一行 MCP 服务器：图标槽里是电缆图标加右下角的状态点；名字；「类型 · 地址」的描述；信任状态；出错时一句失败原因和详情按钮。
 * 右边是信任按钮、「打开授权」（要 OAuth 授权时）、开关。
 */
@Composable
private fun McpRow(
    record: JsonObject,
    status: JsonObject?,
    onClick: (() -> Unit)?,
    onToggle: (Boolean) -> Unit,
    onTrust: () -> Unit,
    onShowFailure: (JsonObject) -> Unit,
    toggleEnabled: Boolean = true,
) {
    val context = LocalContext.current
    val colors = ZCodeTheme.colors
    val tone = mcpStatusTone(record, status)
    val trust = status?.sub("workspaceTrust")
    val needsTrust = record.str("scope") == "workspace" && (trust != null || status?.str("status") == "untrusted")
    val trusted = trust?.bool("trusted") == true
    val authorizationUrl = status?.sub("authorization")?.str("authorizationUrl")
    ResourceListRow(
        name = BrandDisplay.mcpDisplayName(record),
        iconContent = {
            Box {
                Icon(ZIcons.Cable, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                Box(Modifier.align(Alignment.BottomEnd).size(16.dp).clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.background), contentAlignment = Alignment.Center) {
                    StatusDot(tone)
                }
            }
        },
        description = mcpDescription(record),
        detail = {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                if (needsTrust) Text(if (trusted) Zh.SETTINGS_MCP_TRUST_TRUSTED else Zh.SETTINGS_MCP_TRUST_PENDING, style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.padding(top = 2.dp))
                if (status?.str("status") == "error") {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(mcpFailureLabel(status.str("failureKind")), style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.error, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        ZIconButton(ZIcons.Info, onClick = { onShowFailure(status) }, contentDescription = Zh.COMMON_MORE, size = 20.dp, iconSize = 14.dp)
                    }
                }
            }
        },
        onClick = onClick,
        actions = {
            if (needsTrust && trust != null) ZButton(if (trusted) Zh.SETTINGS_MCP_TRUST_REVOKE else Zh.SETTINGS_MCP_TRUST_ACTION, outline = true, onClick = onTrust)
            if (!authorizationUrl.isNullOrBlank()) {
                ZLinkButton(Zh.SETTINGS_MCP_OAUTH_OPEN_AUTHORIZATION, onClick = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(authorizationUrl))) } })
            }
            ZSwitch(checked = mcpEnabled(record), enabled = toggleEnabled, onCheckedChange = onToggle)
        },
    )
}

/** 新建 / 编辑的整页表单：右上能切「表单 / JSON」两种填法。 */
@Composable
private fun McpFormView(model: AppModel, record: JsonObject, scope: SettingsScope, projects: List<JsonObject>, onCancel: () -> Unit, onSaved: () -> Unit) {
    val isNew = record.str("name") == null
    var jsonMode by rememberSaveable { mutableStateOf(false) }
    var form by remember { mutableStateOf(McpForm.fromRecord(record)) }
    var jsonText by remember { mutableStateOf("") }
    var jsonDirty by remember { mutableStateOf(false) }
    var jsonError by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val coroutineScope = rememberCoroutineScope()
    val context = LocalContext.current
    val nasActions = model.nas

    fun save() {
        // JSON 模式：先解析成名字和配置；解析不了把原因摆在文本框下面。
        val json = if (jsonMode) parseMcpJson(jsonText, form.name).getOrElse { error ->
            jsonError = error.message
            return
        } else null
        val config = json?.config ?: form.toConfig()
        val name = json?.name ?: form.name.trim()
        if (name.isBlank() || (json == null && !form.canSave())) return
        if (!isNew && isAppNasMcp(record, nasActions.expectedMcp())) {
            val expected = nasActions.expectedMcp()!!
            val comparable = JsonObject(config.filterKeys { it != "enabled" && it != "enable" })
            if (name != NasPrefs.MCP_NAME || comparable != expected) {
                model.store.notify(Notice.Message(StringsSettings.NAS_EDIT_IN_SETTINGS))
                return
            }
        }
        saving = true
        coroutineScope.launch {
            try {
                // 编辑原来是停用的，保存时保留规范 enabled:false；不再新写旧 enable 键。
                val carried = if (!isNew && !mcpEnabled(record)) JsonObject(config.filterKeys { it != "enable" } + ("enabled" to JsonPrimitive(false))) else config
                nasActions.saveMcp(
                    name,
                    carried,
                    if (scope is SettingsScope.Project) settingsScopeProject(scope, projects)?.let(::projectRootPath) else null,
                    carried.bool("enabled") ?: carried.bool("enable") ?: true,
                )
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

    val parsedOk = jsonMode && parseMcpJson(jsonText, form.name).isSuccess && form.name.isNotBlank()
    ResourceFormView(
        breadcrumb = if (isNew) Zh.SETTINGS_MCP_FORM_CREATE_TITLE else Zh.SETTINGS_MCP_FORM_EDIT_TITLE,
        title = if (isNew) Zh.SETTINGS_MCP_FORM_CREATE_TITLE else Zh.SETTINGS_MCP_FORM_EDIT_TITLE,
        description = if (isNew) Zh.SETTINGS_MCP_FORM_CREATE_DESCRIPTION else Zh.SETTINGS_MCP_FORM_EDIT_DESCRIPTION,
        onCancel = onCancel,
        // 安装包自带的 MCP 不能删除（删了下次启动又会被登记回来）；用户自己加的照旧能删。
        onDelete = if (!isNew && !com.tangzhuo.zcode.data.BuiltinMcp.isBuiltin(record.str("name"))) ({ confirmDelete = true }) else null,
        canSave = if (jsonMode) parsedOk else form.canSave(),
        saving = saving,
        onSave = { save() },
    ) {
        SettingsSegmentedTabs(
            items = listOf(false, true),
            selected = jsonMode,
            label = { if (it) Zh.SETTINGS_MCP_FORM_FULL_CONFIG else Zh.SETTINGS_MCP_FORM_MODE_FORM },
            onSelect = { target ->
                if (target && !jsonMode) {
                    val next = mcpJsonDraftOnEnterJson(McpJsonDraft(jsonText, jsonDirty), form)
                    jsonText = next.text
                    jsonDirty = next.dirty
                }
                jsonMode = target
            },
        )
        if (jsonMode) {
            ZTextField(
                value = jsonText,
                onValueChange = { jsonText = it; jsonDirty = true; jsonError = null },
                modifier = Modifier.fillMaxWidth().heightIn(min = 280.dp),
                placeholder = "{\"server-name\": {\"command\": \"npx\", \"args\": [\"-y\", \"@modelcontextprotocol/server-memory\"]}}",
                singleLine = false,
                minLines = 14,
                mono = true,
                error = jsonError != null,
            )
            Text("${Zh.SETTINGS_MCP_FORM_PASTE_HINT_PREFIX} `{\"mcpServers\": {…}}` ${Zh.SETTINGS_MCP_FORM_PASTE_HINT_MIDDLE} `{\"server-name\": {…}}`${Zh.SETTINGS_MCP_FORM_PASTE_HINT_SUFFIX}", style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
            jsonError?.let { Text(it, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.error) }
        } else {
            FormField(Zh.SETTINGS_MCP_FORM_NAME) {
                ZTextField(form.name, { form = form.copy(name = it) }, Modifier.fillMaxWidth(), placeholder = "my-mcp-server", enabled = isNew)
            }
            FormField(Zh.SETTINGS_SCOPE_LABEL) { ScopeMenuButton(scope, projects, enabled = isNew, onSelect = model::selectResourceScope) }
            FormField(Zh.SETTINGS_MCP_FORM_TYPE) {
                ZSelect(form.type, listOf(MCP_TYPE_STDIO to Zh.SETTINGS_MCP_FORM_TYPE_STDIO, MCP_TYPE_HTTP to "HTTP", MCP_TYPE_SSE to Zh.SETTINGS_MCP_FORM_TYPE_SSE), onSelect = { form = form.copy(type = it) }, modifier = Modifier.fillMaxWidth())
            }
            if (form.type != MCP_TYPE_SSE) {
                FormField(Zh.SETTINGS_MCP_FORM_TIMEOUT_MS) { ZTextField(form.timeoutMs, { form = form.copy(timeoutMs = it) }, Modifier.fillMaxWidth(), placeholder = "30000", numeric = true) }
                FormField(Zh.SETTINGS_MCP_FORM_PROTOCOL_VERSION) {
                    ZSelect(
                        form.protocolVersion,
                        listOf(MCP_PROTOCOL_AUTO to Zh.SETTINGS_MCP_FORM_PROTOCOL_VERSION_AUTO, MCP_PROTOCOL_LEGACY to Zh.SETTINGS_MCP_FORM_PROTOCOL_VERSION_LEGACY, MCP_PROTOCOL_MODERN to Zh.SETTINGS_MCP_FORM_PROTOCOL_VERSION_MODERN),
                        onSelect = { form = form.copy(protocolVersion = it) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            if (form.type == MCP_TYPE_STDIO) {
                FormField(Zh.SETTINGS_MCP_FORM_COMMAND) { ZTextField(form.command, { form = form.copy(command = it) }, Modifier.fillMaxWidth(), placeholder = "npx", mono = true) }
                FormField(Zh.SETTINGS_MCP_FORM_ARGS) { ZTextField(form.args, { form = form.copy(args = it) }, Modifier.fillMaxWidth(), placeholder = "-y @modelcontextprotocol/server-memory", mono = true) }
                FormField(Zh.SETTINGS_MCP_FORM_ENV_OPTIONAL) { ZTextField(form.env, { form = form.copy(env = it) }, Modifier.fillMaxWidth().heightIn(min = 96.dp), placeholder = "{\"MY_API_KEY\":\"your-key\"}", singleLine = false, minLines = 4, mono = true) }
            } else {
                FormField("URL") { ZTextField(form.url, { form = form.copy(url = it) }, Modifier.fillMaxWidth(), placeholder = "https://mcp.example.com/mcp", mono = true) }
                FormField(Zh.SETTINGS_MCP_FORM_HEADERS_OPTIONAL) { ZTextField(form.headers, { form = form.copy(headers = it) }, Modifier.fillMaxWidth().heightIn(min = 96.dp), placeholder = "{\"Authorization\":\"Bearer your-token\"}", singleLine = false, minLines = 4, mono = true) }
            }
        }
    }

    if (confirmDelete) {
        ConfirmDialog(
            title = Zh.SETTINGS_MCP_DELETE_CONFIRM_TITLE.replace("{name}", BrandDisplay.mcpDisplayName(record)),
            description = Zh.SETTINGS_MCP_DELETE_CONFIRM_DESCRIPTION,
            confirmLabel = Zh.SETTINGS_MCP_DELETE_CONFIRM_ACTION,
            onDismiss = { confirmDelete = false },
            onConfirm = { coroutineScope.launch {
                val ok = mcpAction(model) {
                    if (isAppNasMcp(record, nasActions.expectedMcp())) {
                        // 删除 App 的 MCP 行等同关闭 NAS，保留配对；只有 NAS 页「忘记」才清钥匙。
                        nasActions.setEnabled(false)
                    } else {
                        model.mcp.delete(record.str("name").orEmpty(), record.str("projectPath"))
                    }
                }
                if (ok) onCancel()
            } },
        )
    }
}

/** 打开「新建」表单时代替记录的那个空对象。 */
private val NEW_SERVER = jsonObj()
