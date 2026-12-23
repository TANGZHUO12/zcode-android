package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.SavedWorkflowStore
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZRadius
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 工作流的详情页（独占整页；上游 `SavedWorkflowDetailView`）：页头（名字、归属、运行、菜单）→ 最近产物 →
 * 「定义 / 运行历史」两个标签加路径 → 定义 = 基本信息表单加只读脚本；运行历史见 [RunHistory]。
 *
 * 手机上的改动：参数表从 6 列改成每个参数一张卡；脚本不高亮、不单独限高，长的先只显示前面几十行，可以展开；
 * 「查看实例」只跳到发起它的会话。
 */
@Composable
internal fun WorkflowDetailPage(
    model: AppModel,
    target: DetailTarget,
    projects: List<SavedWorkflowStore.Project>,
    groups: Map<String, GroupState>,
    actions: WorkflowActions,
    now: Long,
    onBack: () -> Unit,
    onRun: (JsonObject) -> Unit,
    onMove: (JsonObject) -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    // 详情：进页面和保存成功之后各读一次。
    var detail by remember(target) { mutableStateOf<JsonObject?>(null) }
    var failed by remember(target) { mutableStateOf<String?>(null) }
    var reloadKey by remember(target) { mutableIntStateOf(0) }
    var saving by remember(target) { mutableStateOf(false) }
    LaunchedEffect(target, reloadKey) {
        failed = null
        try {
            detail = model.workflows.detail(target.project, target.name)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            failed = error.message ?: error.toString()
        }
    }
    val group = groups[target.project?.id ?: GLOBAL_KEY]
    val entry = entryOf(groups, target)
    val runs = group?.data?.runs?.filter { it.str("name") == target.name }.orEmpty()
    val readyDetail = detail?.takeIf { it.bool("ok") == true }
    val name = detail?.str("name") ?: target.name
    val path = detail?.str("path") ?: entry?.str("path").orEmpty()
    val global = target.project == null
    val chatProject = target.project ?: defaultTarget(null, projects) { it.id }
    var tab by remember(target) { mutableStateOf(DetailTab.Definition) }
    var menuOpen by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf(false) }
    val busy = actions.isBusy(target.project, target.name)

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().height(48.dp).padding(start = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZIconButton(ZIcons.ArrowLeft, onClick = onBack)
            Text(name, style = ZCodeType.uiBaseMedium, color = material.onBackground, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            // 运行：要等列表里的这一条到了（启动要用它声明的参数）。
            ZButton(Zh.WORKFLOWS_HUB_DETAIL_RUN, onClick = { entry?.let(onRun) }, primary = true, enabled = entry != null && !busy, icon = ZIcons.Play)
            Box {
                ZIconButton(ZIcons.Ellipsis, onClick = { menuOpen = true }, contentDescription = Zh.WORKFLOWS_HUB_CARD_MENU)
                ZMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    ZMenuItem(text = Zh.WORKFLOWS_HUB_CARD_REVISE, enabled = chatProject != null) {
                        menuOpen = false
                        chatProject?.let { actions.revise(it, name, path, global) }
                    }
                    ZMenuItem(text = Zh.WORKFLOWS_HUB_CARD_COPY_PATH) {
                        menuOpen = false
                        clipboard.setText(AnnotatedString(path))
                        actions.notify(Zh.WORKFLOWS_HUB_COPIED)
                    }
                    if (global && entry != null) ZMenuItem(text = Zh.WORKFLOWS_HUB_CARD_MOVE_TO_PROJECT) {
                        menuOpen = false
                        onMove(entry)
                    }
                    ZMenuDivider()
                    ZMenuItem(text = Zh.WORKFLOWS_HUB_CARD_DELETE, danger = true, icon = ZIcons.Trash2) {
                        menuOpen = false
                        pendingDelete = true
                    }
                }
            }
        }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp, 12.dp, 16.dp, 32.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlineTag(if (global) Zh.WORKFLOWS_HUB_GLOBAL_TITLE else target.project.name.orEmpty())
                Text(detail?.sub("meta")?.str("description") ?: entry?.str("description").orEmpty(), style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            latestArtifacts(runs)?.let { artifacts ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(Zh.WORKFLOWS_HUB_ARTIFACTS_LATEST, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.weight(1f)) {
                        for (label in artifacts.take(3)) NameChip(label)
                        if (artifacts.size > 3) NameChip(Zh.WORKFLOWS_HUB_CARD_ARGS_MORE.replace("{count}", (artifacts.size - 3).toString()))
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SettingsSegmentedTabs(
                    items = DetailTab.entries, selected = tab,
                    label = { if (it == DetailTab.History && runs.isNotEmpty()) "${Zh.WORKFLOWS_HUB_DETAIL_TAB_HISTORY} ${runs.size}" else tabLabel(it) },
                    onSelect = { tab = it },
                )
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(path, style = ZCodeType.monoSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                ZIconButton(ZIcons.Copy, onClick = { clipboard.setText(AnnotatedString(path)); actions.notify(Zh.WORKFLOWS_HUB_COPIED) }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.WORKFLOWS_HUB_DETAIL_COPY_PATH)
            }

            if (tab == DetailTab.History) {
                RunHistory(
                    runs = runs, project = target.project, projects = projects, now = now,
                    onOpenRun = { run ->
                        val cwd = run.str("cwd")
                        val owner = if (global) projects.firstOrNull { it.workspacePath == cwd } else target.project
                        owner?.let { model.openWorkflowSession(run.str("parentSessionId").orEmpty(), it.workspacePath, it.id) }
                    },
                )
            } else {
                when {
                    detail == null && failed == null -> Box(Modifier.fillMaxWidth().height(80.dp), contentAlignment = Alignment.Center) {
                        LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 16.dp, 1.5.dp)
                    }
                    failed != null -> Text(Zh.WORKFLOWS_HUB_DETAIL_LOAD_ERROR.replace("{reason}", failed.orEmpty()), style = ZCodeType.uiBase, color = material.error)
                    readyDetail == null -> Text(
                        if (detail?.str("reason") == "not_found") Zh.WORKFLOWS_HUB_DETAIL_NOT_FOUND
                        else Zh.WORKFLOWS_HUB_DETAIL_LOAD_ERROR.replace("{reason}", reasonText(detail?.str("reason")) + (detail?.str("detail")?.let { StringsSettings.WORKFLOW_ERROR_DETAIL.replace("{detail}", it) } ?: "")),
                        style = ZCodeType.uiBase, color = material.error,
                    )
                    else -> {
                        Text(Zh.WORKFLOWS_HUB_DETAIL_BASICS, style = ZCodeType.uiBaseMedium, color = material.onSurface)
                        MetaForm(readyDetail.sub("meta"), saving, onSave = { meta ->
                            saving = true
                            val result = runCatching { model.workflows.updateMeta(target.project, target.name, meta) }
                            val body = result.getOrNull()
                            val ok = result.isSuccess && body?.bool("ok") == true
                            actions.notify(
                                if (ok) Zh.WORKFLOWS_HUB_DETAIL_META_SAVED
                                else Zh.WORKFLOWS_HUB_DETAIL_META_SAVE_FAILED.replace("{reason}", result.exceptionOrNull()?.message ?: reasonText(body?.str("reason"))),
                            )
                            saving = false
                            if (ok) {
                                reloadKey++
                                actions.refresh()
                            }
                            ok
                        })
                        ScriptBlock(name, readyDetail.str("script").orEmpty()) { text ->
                            clipboard.setText(AnnotatedString(text))
                            actions.notify(Zh.WORKFLOWS_HUB_COPIED)
                        }
                    }
                }
            }
        }
    }
    if (pendingDelete) {
        ConfirmDialog(
            title = Zh.WORKFLOWS_HUB_DELETE_TITLE.replace("{name}", name),
            description = Zh.WORKFLOWS_HUB_DELETE_DESCRIPTION.replace("{path}", path),
            confirmLabel = Zh.WORKFLOWS_HUB_DELETE_CONFIRM,
            onDismiss = { pendingDelete = false },
            onConfirm = {
                pendingDelete = false
                onBack()
                actions.delete(target.project, target.name)
            },
        )
    }
}

private enum class DetailTab { Definition, History }

private fun tabLabel(tab: DetailTab): String = if (tab == DetailTab.Definition) Zh.WORKFLOWS_HUB_DETAIL_TAB_DEFINITION else Zh.WORKFLOWS_HUB_DETAIL_TAB_HISTORY

/** 「最近产物」：最近一次跑完、并且带了产物的那次运行的产物（没有就是 null，整块不显示）。 */
internal fun latestArtifacts(runs: List<JsonObject>): List<String>? =
    runs.filter { it.str("status") == "completed" && artifactLabels(it).isNotEmpty() }.maxByOrNull { it.long("createdAt") ?: 0L }?.let { artifactLabels(it) }

/**
 * 「基本信息」：说明（必填）、使用时机、参数。改了什么才出现保存条；保存时只把元数据写回文件顶部，脚本不动。
 * @param onSave 返回是不是存成功了。
 */
@Composable
private fun MetaForm(baseline: JsonObject?, saving: Boolean, onSave: suspend (JsonObject) -> Boolean) {
    val scope = rememberCoroutineScope()
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val base = metaDraft(baseline)
    var description by remember(baseline) { mutableStateOf(base.description) }
    var whenToUse by remember(baseline) { mutableStateOf(base.whenToUse) }
    val rows = remember(baseline) { mutableStateListOf(*base.args.toTypedArray()) }
    var showErrors by remember(baseline) { mutableStateOf(false) }
    val built = buildMeta(MetaDraft(description, whenToUse, rows.toList()))
    val dirty = isMetaDirty(baseline, MetaDraft(description, whenToUse, rows.toList()))
    val canSave = dirty && !built.descriptionRequired && built.errors.isEmpty() && !saving

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(Zh.WORKFLOWS_HUB_DETAIL_DESCRIPTION, style = ZCodeType.uiBaseMedium, color = material.onSurface)
            ZTextField(description, { description = it }, Modifier.fillMaxWidth(), singleLine = false, minLines = 2, error = showErrors && built.descriptionRequired)
            if (showErrors && built.descriptionRequired) Text(Zh.WORKFLOWS_HUB_DETAIL_META_DESCRIPTION_REQUIRED, style = ZCodeType.uiSm, color = material.error)
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(Zh.WORKFLOWS_HUB_DETAIL_WHEN_TO_USE, style = ZCodeType.uiBaseMedium, color = material.onSurface)
            ZTextField(whenToUse, { whenToUse = it }, Modifier.fillMaxWidth(), singleLine = false, minLines = 2)
            Text(BrandText.WORKFLOW_WHEN_TO_USE_HELP, style = ZCodeType.uiSm, color = colors.foregroundSubtlest)
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(Zh.WORKFLOWS_HUB_DETAIL_ARGS, style = ZCodeType.uiBaseMedium, color = material.onSurface)
            for ((index, row) in rows.withIndex()) {
                ArgRow(index, row, error = if (showErrors) built.errors[index] else null, onChange = { rows[index] = it }, onRemove = { rows.removeAt(index) })
            }
            ZButton(Zh.WORKFLOWS_HUB_DETAIL_ARGS_ADD, onClick = { rows += ArgSpec("", ArgType.STRING, required = false, defaultText = null, description = "") }, secondary = true, icon = ZIcons.Plus)
        }
        if (dirty) {
            Row(Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, ZRadius)).background(colors.surface).padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(Zh.WORKFLOWS_HUB_DETAIL_META_NOTE, style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.weight(1f))
                ZButton(Zh.WORKFLOWS_HUB_DETAIL_META_DISCARD, onClick = { description = base.description; whenToUse = base.whenToUse; rows.clear(); rows.addAll(base.args); showErrors = false }, outline = true, enabled = !saving)
                ZButton(Zh.WORKFLOWS_HUB_DETAIL_META_SAVE, onClick = {
                    // 点了保存才把校验的结果亮出来（平时不主动报）。
                    showErrors = true
                    val meta = built.meta ?: return@ZButton
                    if (built.errors.isNotEmpty()) return@ZButton
                    scope.launch {
                        val ok = onSave(meta)
                        if (ok) showErrors = false
                    }
                }, primary = true, enabled = canSave)
            }
        }
    }
}

/** 参数表的一行，手机上是一张卡：名字、类型、必填、默认值、说明各占一行，最后是删除。 */
@Composable
private fun ArgRow(index: Int, row: ArgSpec, error: ArgRowError?, onChange: (ArgSpec) -> Unit, onRemove: () -> Unit) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(6.dp, ZRadiusMd)).border(1.dp, material.outline, rememberArtStyleShape(6.dp, ZRadiusMd)).padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZTextField(row.name, { onChange(row.copy(name = it)) }, Modifier.weight(1f), placeholder = Zh.WORKFLOWS_HUB_DETAIL_ARGS_NAME, mono = true, error = argRowInputErrors(error).first)
            ZIconButton(ZIcons.X, onClick = onRemove, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.WORKFLOWS_HUB_DETAIL_ARGS_REMOVE)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZSelect(
                value = row.type.key,
                options = ArgType.entries.map { it.key to it.key },
                onSelect = { key -> onChange(row.copy(type = ArgType.fromKey(key))) },
                modifier = Modifier.weight(1f),
            )
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Text(Zh.WORKFLOWS_HUB_DETAIL_ARGS_REQUIRED, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
                ZSwitch(checked = row.required, onCheckedChange = { onChange(row.copy(required = it)) })
            }
        }
        if (row.type == ArgType.BOOLEAN) {
            // 布尔的默认值三选一：没有 / true / false。
            ZSelect(
                value = row.defaultText ?: "", options = listOf("" to "—", "true" to "true", "false" to "false"),
                onSelect = { onChange(row.copy(defaultText = it.ifEmpty { null })) }, modifier = Modifier.fillMaxWidth(),
            )
        } else {
            ZTextField(row.defaultText.orEmpty(), { onChange(row.copy(defaultText = it.ifBlank { null })) }, Modifier.fillMaxWidth(), placeholder = Zh.WORKFLOWS_HUB_DETAIL_ARGS_DEFAULT, mono = true, error = argRowInputErrors(error).second)
        }
        ZTextField(row.description, { onChange(row.copy(description = it)) }, Modifier.fillMaxWidth(), placeholder = Zh.WORKFLOWS_HUB_DETAIL_ARGS_DESCRIPTION)
        error?.let {
            Text(
                when (it) {
                    ArgRowError.EMPTY_NAME -> Zh.WORKFLOWS_HUB_DETAIL_ARGS_ERROR_EMPTY_NAME
                    ArgRowError.DUPLICATE_NAME -> Zh.WORKFLOWS_HUB_DETAIL_ARGS_ERROR_DUPLICATE_NAME
                    ArgRowError.INVALID_DEFAULT -> Zh.WORKFLOWS_HUB_DETAIL_ARGS_ERROR_INVALID_DEFAULT
                },
                style = ZCodeType.uiSm, color = material.error,
            )
        }
    }
}

/** 脚本（只读）：等宽字，可以横向滚；长的先只显示前面几十行。 */
@Composable
private fun ScriptBlock(name: String, script: String, onCopy: (String) -> Unit) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    var expanded by remember { mutableStateOf(false) }
    val lines = script.lines()
    val clipped = !expanded && lines.size > SCRIPT_PREVIEW_LINES
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(Zh.WORKFLOWS_HUB_DETAIL_SCRIPT, style = ZCodeType.uiBaseMedium, color = material.onSurface)
            Text(BrandText.WORKFLOW_SCRIPT_NOTE, style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.weight(1f))
        }
        Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, ZRadius)).border(1.dp, material.outline, rememberArtStyleShape(8.dp, ZRadius))) {
            Row(Modifier.fillMaxWidth().background(colors.surface).padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("$name.dwf.ts · TypeScript", style = ZCodeType.monoSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                ZIconButton(ZIcons.Copy, onClick = { onCopy(script) }, size = 32.dp, iconSize = 14.dp, tint = material.onSurface, contentDescription = Zh.WORKFLOWS_HUB_DETAIL_SCRIPT_COPY)
            }
            Text(
                (if (clipped) lines.take(SCRIPT_PREVIEW_LINES) else lines).joinToString("\n"),
                style = ZCodeType.monoSm, color = material.onSurface,
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(12.dp),
            )
            if (lines.size > SCRIPT_PREVIEW_LINES) {
                Text(
                    if (clipped) Texts.SHOW_ALL_LINES else Texts.SHOW_FEWER_LINES,
                    style = ZCodeType.uiSm, color = material.onSurface,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).clip(rememberArtStyleShape(6.dp, ZRadiusMd)).zClickable { expanded = !expanded }.padding(horizontal = 6.dp, vertical = 4.dp),
                )
            }
        }
    }
}

private const val SCRIPT_PREVIEW_LINES = 40
