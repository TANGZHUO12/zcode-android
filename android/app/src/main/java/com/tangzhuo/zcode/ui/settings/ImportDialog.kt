package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZCheckbox
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZLinkButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject

/** 导入弹窗里跟着类别走的文案（上游 `ExternalAgentImportDialog` 按类别取词条）。三类的措辞只差一个类别名。 */
class ImportCopy(
    val title: String,
    val scanning: String,
    val empty: String,
    val scopeEmpty: String,
    val summary: String,
    val importing: String,
    /** 这一类让不让选「软链 / 直接复制」。 */
    val hasImportMode: Boolean,
) {
    companion object {
        val Skills = ImportCopy(
            Zh.SETTINGS_SKILLS_IMPORT_TITLE, Zh.SETTINGS_SKILLS_IMPORT_SCANNING, Zh.SETTINGS_SKILLS_IMPORT_EMPTY, Zh.SETTINGS_SKILLS_IMPORT_SCOPE_EMPTY,
            Zh.SETTINGS_SKILLS_IMPORT_SUMMARY, BrandText.SKILLS_IMPORT_IMPORTING, hasImportMode = true,
        )

        val Commands = ImportCopy(
            Zh.SETTINGS_COMMANDS_IMPORT_TITLE, Zh.SETTINGS_COMMANDS_IMPORT_SCANNING, Zh.SETTINGS_COMMANDS_IMPORT_EMPTY, Zh.SETTINGS_COMMANDS_IMPORT_SCOPE_EMPTY,
            Zh.SETTINGS_COMMANDS_IMPORT_SUMMARY, BrandText.COMMANDS_IMPORT_IMPORTING, hasImportMode = true,
        )

        val McpServers = ImportCopy(
            Zh.SETTINGS_MCP_SERVERS_IMPORT_TITLE, Zh.SETTINGS_MCP_SERVERS_IMPORT_SCANNING, Zh.SETTINGS_MCP_SERVERS_IMPORT_EMPTY, Zh.SETTINGS_MCP_SERVERS_IMPORT_SCOPE_EMPTY,
            Zh.SETTINGS_MCP_SERVERS_IMPORT_SUMMARY, BrandText.MCP_IMPORT_IMPORTING, hasImportMode = false,
        )
    }
}

/** 扫描出来的一个可导入项：名字、它的文件路径、属于哪个外部 Agent。 */
private class ImportCandidate(val agent: String, val path: String, val name: String)

private enum class ImportPhase { Scanning, Choosing, Importing, Done }

private const val SCOPE_GLOBAL = "global"
private const val SCOPE_PROJECT = "project"

/**
 * 「从外部 Agent 导入」（上游 `ExternalAgentImportDialog`）：扫描这台设备上别的 AI 工具（Claude Code、Codex、OpenCode…）
 * 的配置目录，把里面已有的技能、命令或 MCP 服务器复制过来。
 *
 * 手机上这些目录通常不存在，所以多半是空态；入口照 Mac 版保留。和桌面的一处不同：导入方式默认「直接复制」
 * （桌面上默认软链）——手机上外部目录不一定一直在，复制过来的更稳。
 */
@Composable
fun ImportDialog(model: AppModel, category: String, copy: ImportCopy, workspacePath: String?, onDismiss: () -> Unit, onImported: () -> Unit) {
    var phase by remember { mutableStateOf(ImportPhase.Scanning) }
    var error by remember { mutableStateOf<String?>(null) }
    var candidates by remember { mutableStateOf<List<ImportCandidate>>(emptyList()) }
    var sourceScope by remember { mutableStateOf(SCOPE_GLOBAL) }
    var targetScope by remember { mutableStateOf(SCOPE_GLOBAL) }
    var importMode by remember { mutableStateOf("copy") }
    var selected by remember { mutableStateOf<Set<String>>(emptySet()) }
    var result by remember { mutableStateOf<JsonObject?>(null) }
    // 「重新扫描」和换来源范围都靠它触发。
    var scanTick by remember { mutableIntStateOf(0) }

    LaunchedEffect(scanTick, sourceScope) {
        phase = ImportPhase.Scanning
        error = null
        selected = emptySet()
        val services = model.store.activeServices ?: return@LaunchedEffect
        try {
            val found = services.settingsSyncDetect(workspacePath, category)
            candidates = found.objects("agents").flatMap { agent ->
                agent.objects("categories").filter { it.str("category") == category }.flatMap { entry ->
                    entry.objects("sourceRoots").filter { it.str("scope") == sourceScope }.flatMap { root ->
                        root.objects("skills") + root.objects("commands") + root.objects("mcpServers")
                    }.filter { it.bool("importable") == true }.map { item ->
                        ImportCandidate(agent.str("agent").orEmpty(), item.str("path").orEmpty(), item.str("name").orEmpty())
                    }
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            error = failure.message ?: failure.toString()
        }
        phase = ImportPhase.Choosing
    }

    // 导入：按「外部 Agent + 来源范围」凑成几份选择。
    LaunchedEffect(phase == ImportPhase.Importing) {
        if (phase != ImportPhase.Importing) return@LaunchedEffect
        val services = model.store.activeServices ?: run { phase = ImportPhase.Choosing; return@LaunchedEffect }
        val pathsKey = when (category) {
            "skills" -> "skillPaths"
            "commands" -> "commandPaths"
            else -> "mcpServerPaths"
        }
        val selections = candidates.filter { it.path in selected }.groupBy { it.agent }.map { (agent, items) ->
            jsonObj(
                "agent" to agent,
                "category" to category,
                "sourceScope" to sourceScope,
                "targetScope" to targetScope,
                "importMode" to if (copy.hasImportMode) importMode else null,
                pathsKey to items.map { it.path },
            )
        }
        try {
            result = services.settingsSyncImport(workspacePath, selections)
            phase = ImportPhase.Done
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            error = failure.message ?: failure.toString()
            phase = ImportPhase.Choosing
        }
    }

    val allSelected = candidates.isNotEmpty() && selected.size == candidates.size
    val colors = ZCodeTheme.colors

    ZDialog(onDismissRequest = onDismiss, title = copy.title) {
        // 来源范围：全局（用户目录）或项目（当前工作区的配置目录）。
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(Zh.SETTINGS_COMMANDS_IMPORT_SCOPE_LABEL, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            SettingsSegmentedTabs(
                items = listOf(SCOPE_GLOBAL, SCOPE_PROJECT),
                selected = sourceScope,
                label = { if (it == SCOPE_GLOBAL) Zh.SETTINGS_COMMANDS_IMPORT_SCOPE_GLOBAL else Zh.SETTINGS_COMMANDS_IMPORT_SCOPE_PROJECT },
                onSelect = { sourceScope = it },
            )
            Spacer(Modifier.weight(1f))
            ZLinkButton(Zh.SETTINGS_SYNC_ACTION_RESCAN, enabled = phase == ImportPhase.Choosing, onClick = { scanTick++ })
        }
        error?.let { InlineNoticeBar(it, NoticeTone.Error) }
        when (phase) {
            ImportPhase.Scanning -> Row(Modifier.padding(vertical = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 16.dp, 1.5.dp)
                Text(copy.scanning, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            }

            ImportPhase.Choosing -> if (candidates.isEmpty()) {
                Text(if (sourceScope == SCOPE_GLOBAL) copy.empty else copy.scopeEmpty, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            } else {
                Column(Modifier.fillMaxWidth().weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            copy.summary.replace("{count}", candidates.size.toString()) + "  " +
                                Zh.SETTINGS_COMMANDS_IMPORT_SELECTION_COUNT.replace("{selected}", selected.size.toString()).replace("{total}", candidates.size.toString()),
                            style = ZCodeType.uiBase,
                            color = colors.foregroundSubtle,
                            modifier = Modifier.weight(1f),
                        )
                        ZLinkButton(if (allSelected) Zh.SETTINGS_COMMANDS_IMPORT_CLEAR_ALL else Zh.SETTINGS_COMMANDS_IMPORT_SELECT_ALL, onClick = {
                            selected = if (allSelected) emptySet() else candidates.map { it.path }.toSet()
                        })
                    }
                    Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                        candidates.forEach { item ->
                            val checked = item.path in selected
                            Row(
                                Modifier.fillMaxWidth().zClickable { selected = if (checked) selected - item.path else selected + item.path },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                ZCheckbox(checked = checked, onCheckedChange = { on -> selected = if (on) selected + item.path else selected - item.path })
                                Text(
                                    item.name,
                                    style = ZCodeType.uiBase,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(item.agent, style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1)
                            }
                        }
                    }
                    if (copy.hasImportMode) {
                        Row(Modifier.fillMaxWidth().padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text(Zh.SETTINGS_COMMANDS_IMPORT_MODE_LABEL, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
                            SettingsSegmentedTabs(
                                items = listOf("copy", "symlink"),
                                selected = importMode,
                                label = { if (it == "copy") Zh.SETTINGS_COMMANDS_IMPORT_MODE_COPY else Zh.SETTINGS_COMMANDS_IMPORT_MODE_SYMLINK },
                                onSelect = { importMode = it },
                            )
                        }
                    }
                }
            }

            ImportPhase.Importing -> Row(Modifier.padding(vertical = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 16.dp, 1.5.dp)
                Text(copy.importing, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            }

            ImportPhase.Done -> Text(
                "${Zh.SETTINGS_COMMANDS_IMPORT_IMPORTED} ${result?.long("successCount") ?: 0} · " +
                    "${Zh.SETTINGS_COMMANDS_IMPORT_SKIPPED} ${result?.long("skippedCount") ?: 0} · " +
                    "${Zh.SETTINGS_COMMANDS_IMPORT_FAILED} ${result?.long("failedCount") ?: 0}",
                style = ZCodeType.uiBase,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (phase == ImportPhase.Done) {
                Spacer(Modifier.weight(1f))
                ZButton(Zh.SETTINGS_COMMANDS_IMPORT_FINISH, primary = true, onClick = {
                    onImported()
                    onDismiss()
                })
            } else {
                ZButton(Zh.SETTINGS_SYNC_ACTION_SKIP, onClick = onDismiss)
                Spacer(Modifier.weight(1f))
                // 导入到哪个范围：全局，或者当前的项目（没有项目就不能选）。
                SettingsSegmentedTabs(
                    items = listOf(SCOPE_GLOBAL, SCOPE_PROJECT),
                    selected = targetScope,
                    label = { if (it == SCOPE_GLOBAL) Zh.SETTINGS_COMMANDS_IMPORT_TARGET_GLOBAL else Zh.SETTINGS_COMMANDS_IMPORT_TARGET_PROJECT },
                    onSelect = { targetScope = it },
                    modifier = Modifier.padding(end = 8.dp),
                )
                ZButton(
                    Zh.SETTINGS_RESOURCE_ACTIONS_IMPORT,
                    primary = true,
                    enabled = phase == ImportPhase.Choosing && selected.isNotEmpty() && (targetScope == SCOPE_GLOBAL || workspacePath != null),
                    onClick = { phase = ImportPhase.Importing },
                )
            }
        }
    }
}
