package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.SavedWorkflowStore
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZRadius
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.sketchBorder

/** 工作流页里列表和详情共用的部件：实参窗、运行历史、状态徽标、小标签。 */

/** 一次「运行」的请求：哪个工作流、在哪个组（全局组 [project] 是 null）、它声明的参数。 */
internal class LaunchRequest(val project: SavedWorkflowStore.Project?, val entry: JsonObject) {
    val name: String get() = entry.str("name").orEmpty()
    val specs: List<ArgSpec> by lazy { parseArgSpecs(entry.sub("args")) }
}

/** 上游 formatDateTime：`YYYY-MM-DD HH:mm`，本地时区。 */
internal fun runTimeLabel(ts: Long?): String = ts?.let {
    DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").format(Instant.ofEpochMilli(it).atZone(ZoneId.systemDefault()))
} ?: "-"

/** 实参字段的错误文字（和启动被拒的原因用同一组词条）。 */
internal fun launchFieldErrorText(error: LaunchFieldError): String = launchErrorText(
    when (error) {
        LaunchFieldError.REQUIRED -> "required"
        LaunchFieldError.INVALID_NUMBER -> "invalid_number"
        LaunchFieldError.INVALID_JSON -> "invalid_json"
    },
)

/** 运行记录里的产物小标签（只读）：有名字用名字，没有用路径的最后一段。 */
internal fun artifactLabels(run: JsonObject): List<String> = run.objects("artifacts").mapNotNull { artifact ->
    (artifact.str("name") ?: artifact.str("path")?.substringAfterLast('/'))?.takeIf { it.isNotBlank() }
}

// ── 实参窗 ──────────────────────────────────────────────────────────────────

/**
 * 「运行 {名字}」的实参窗（上游 SavedWorkflowLaunchDialog）。项目档只有在工作流声明了参数时才会打开它；全局档总会打开，
 * 因为要选「运行于」哪个项目。校验一次收齐全部错误；启动被拒时原因和服务端的原话留在窗里。
 *
 * @param launch 真正去启动；返回 null 是成功（界面已经切到新会话），否则是给用户看的原因。
 */
@Composable
internal fun LaunchDialog(
    request: LaunchRequest,
    projects: List<SavedWorkflowStore.Project>,
    activeProjectId: String?,
    onDismiss: () -> Unit,
    launch: suspend (SavedWorkflowStore.Project, JsonObject?) -> SavedWorkflowStore.Launch.Rejected?,
) {
    val scope = rememberCoroutineScope()
    val global = request.project == null
    val candidates = if (global) projects else listOfNotNull(request.project)
    var target by remember(request) { mutableStateOf(defaultTarget(activeProjectId, candidates) { it.id }) }
    val values = remember(request) { mutableStateMapOf<String, String>() }
    LaunchedEffect(request) {
        // 布尔永远有值：有默认值用默认值，没有就是 false。
        for (spec in request.specs) if (spec.type == ArgType.BOOLEAN) values[spec.name] = spec.defaultText ?: "false"
    }
    var errors by remember(request) { mutableStateOf<Map<String, LaunchFieldError>>(emptyMap()) }
    var rejection by remember(request) { mutableStateOf<SavedWorkflowStore.Launch.Rejected?>(null) }
    var pending by remember(request) { mutableStateOf(false) }

    fun submit() {
        val project = target ?: return
        val collected = collectLaunchArgs(request.specs, values.toMap())
        if (collected.errors.isNotEmpty()) {
            errors = collected.errors
            return
        }
        scope.launch {
            pending = true
            rejection = launch(project, collected.args)
            pending = false
        }
    }

    val danger = MaterialTheme.colorScheme.error
    ZDialog(onDismissRequest = { if (!pending) onDismiss() }, title = Zh.WORKFLOWS_HUB_LAUNCH_TITLE.replace("{name}", request.name)) {
        Column(Modifier.fillMaxWidth().heightIn(max = 400.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                (if (global) Zh.WORKFLOWS_HUB_LAUNCH_SCOPE_GLOBAL else Zh.WORKFLOWS_HUB_LAUNCH_SCOPE_PROJECT) +
                    (request.entry.str("description")?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""),
                style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle,
            )
            if (global) {
                Text(Zh.WORKFLOWS_HUB_LAUNCH_TARGET, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                if (projects.isEmpty()) {
                    Text(Zh.WORKFLOWS_HUB_LAUNCH_NO_LOCAL_PROJECT, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
                } else {
                    ZSelect(
                        value = target?.id,
                        options = projects.map { it.id to it.name },
                        onSelect = { id -> target = projects.firstOrNull { it.id == id } },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            for (spec in request.specs) {
                ArgField(spec, values[spec.name].orEmpty(), errors[spec.name]) { text -> values[spec.name] = text }
            }
            Text(
                Zh.WORKFLOWS_HUB_LAUNCH_NOTE.replace("{project}", target?.name ?: Zh.WORKFLOWS_HUB_LAUNCH_SCOPE_GLOBAL),
                style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle,
            )
            rejection?.let { rejected ->
                Text(launchErrorText(rejected.reason), style = ZCodeType.uiBase, color = danger)
                rejected.message?.takeIf { it.isNotBlank() }?.let { Text(it, style = ZCodeType.uiSm, color = danger) }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Spacer(Modifier.weight(1f))
                ZButton(Zh.WORKFLOWS_HUB_LAUNCH_CANCEL, onClick = onDismiss, outline = true, enabled = !pending)
                ZButton(Zh.WORKFLOWS_HUB_LAUNCH_SUBMIT, onClick = ::submit, primary = true, enabled = target != null && !pending, icon = ZIcons.Play)
            }
        }
    }
}

@Composable
private fun ArgField(spec: ArgSpec, value: String, error: LaunchFieldError?, onChange: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(spec.name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            if (spec.required) OutlineTag(Zh.WORKFLOWS_HUB_LAUNCH_REQUIRED)
        }
        if (spec.description.isNotBlank()) Text(spec.description, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        when (spec.type) {
            ArgType.BOOLEAN -> Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Text(spec.type.key, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
                ZSwitch(checked = value == "true", onCheckedChange = { onChange(if (it) "true" else "false") })
            }
            ArgType.JSON -> ZTextField(value, onChange, Modifier.fillMaxWidth(), mono = true, singleLine = false, minLines = 3)
            ArgType.NUMBER -> ZTextField(value, onChange, Modifier.fillMaxWidth(), mono = true, numeric = true)
            ArgType.STRING -> ZTextField(value, onChange, Modifier.fillMaxWidth(), mono = true)
        }
        error?.let { Text(launchFieldErrorText(it), style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.error) }
    }
}

// ── 运行历史 ────────────────────────────────────────────────────────────────

/**
 * 运行历史（上游 SavedWorkflowRunHistory）。手机上每行两行：第一行状态、时间、「查看实例」；第二行项目、时长、Token 数、实参和产物的小标签。
 * 这些记录是列表阶段一起拉回来的最多 50 条，打开标签时不再请求。
 *
 * @param onOpenRun 点「查看实例」：回到发起它的那个会话（手机上没有桌面那个实例侧栏，第一版只跳过去）。
 */
@Composable
internal fun RunHistory(
    runs: List<JsonObject>,
    project: SavedWorkflowStore.Project?,
    projects: List<SavedWorkflowStore.Project>,
    now: Long,
    onOpenRun: (JsonObject) -> Unit,
) {
    val colors = ZCodeTheme.colors
    if (runs.isEmpty()) {
        Text(Zh.WORKFLOWS_HUB_HISTORY_EMPTY, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
        return
    }
    Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, ZRadius)).background(LocalResolvedArtStyle.current.roles.rowSeparator).sketchBorder(rememberArtStyleShape(8.dp, ZRadius), com.tangzhuo.zcode.ui.theme.DoodleTheme.colors.inkSoft, width = 1.dp).padding(1.dp), verticalArrangement = Arrangement.spacedBy(1.dp)) {
        for (run in runs.sortedByDescending { it.long("createdAt") ?: 0L }) {
            Column(Modifier.fillMaxWidth().background(colors.card).padding(12.dp, 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    RunBadgeView(run, now, colors.success, MaterialTheme.colorScheme.error, colors.warning, colors.foregroundSubtle)
                    Text(runTimeLabel(run.long("createdAt")), style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.weight(1f))
                    if (canOpenRun(run, project, projects)) {
                        Text(
                            Zh.WORKFLOWS_HUB_HISTORY_OPEN, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.clip(rememberArtStyleShape(6.dp, ZRadiusMd)).zClickable { onOpenRun(run) }.padding(horizontal = 6.dp, vertical = 4.dp),
                        )
                    }
                }
                val facts = mutableListOf<String>()
                run.long("updatedAt")?.let { facts += runDurationLabel(runDurationMs(run, now)) }
                run["spentTokens"]?.let { facts += Zh.WORKFLOWS_HUB_HISTORY_TOKENS.replace("{tokens}", runTokensLabel((it as? JsonPrimitive)?.content?.toDoubleOrNull())) }
                val cwd = run.str("cwd")
                val owner = if (project == null && cwd != null) {
                    val known = projects.firstOrNull { it.workspacePath == cwd }
                    StringsSettings.WORKFLOW_RUN_PROJECT.replace("{name}", known?.name ?: cwd.substringAfterLast('/'))
                } else {
                    null
                }
                Text(listOfNotNull(owner, facts.joinToString(" · ")).joinToString("   "), style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                val chips = runArgChips(run.sub("args")) + artifactLabels(run)
                if (chips.isNotEmpty()) FlowText(chips)
            }
        }
    }
    Text(Zh.WORKFLOWS_HUB_HISTORY_NOTE, style = ZCodeType.uiSm, color = colors.foregroundSubtlest)
}

/** 「查看实例」的门（上游）：知道是哪个会话、哪次工具调用发起的；全局档还要求那个目录是已打开的项目。 */
internal fun canOpenRun(run: JsonObject, project: SavedWorkflowStore.Project?, projects: List<SavedWorkflowStore.Project>): Boolean {
    if (run.str("parentSessionId").isNullOrBlank() || run.str("toolCallId").isNullOrBlank()) return false
    if (project != null) return true
    val cwd = run.str("cwd") ?: return false
    return projects.any { it.workspacePath == cwd }
}

/** 几段小标签，放不下就换行。 */
@Composable
internal fun FlowText(chips: List<String>) {
    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (chip in chips) {
            Text(
                chip, style = ZCodeType.uiXs.copy(fontFamily = ZCodeType.mono), color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.clip(rememberArtStyleShape(6.dp, ZRadiusMd)).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(6.dp, ZRadiusMd)).padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
    }
}

// ── 小件 ───────────────────────────────────────────────────────────────────

/** 状态徽标：图标加状态词；有运行记录时带上「多久以前」。 */
@Composable
internal fun RunBadgeView(run: JsonObject?, now: Long, success: Color, danger: Color, warning: Color, subtle: Color) {
    val badge = runBadge(run?.str("status"))
    val (icon, label, color) = when (badge) {
        RunBadge.NEVER -> Triple(null, Zh.WORKFLOWS_HUB_LAST_RUN_NEVER, subtle)
        RunBadge.RUNNING -> Triple(ZIcons.LoaderCircle, Zh.WORKFLOWS_HUB_LAST_RUN_RUNNING, warning)
        RunBadge.COMPLETED -> Triple(ZIcons.CircleCheck, Zh.WORKFLOWS_HUB_LAST_RUN_COMPLETED, success)
        RunBadge.ERRORED -> Triple(ZIcons.TriangleAlert, Zh.WORKFLOWS_HUB_LAST_RUN_ERRORED, danger)
        RunBadge.STOPPED -> Triple(ZIcons.Ban, Zh.WORKFLOWS_HUB_LAST_RUN_STOPPED, subtle)
    }
    iconBadge(icon, label, color, extra = runRelativeTime(run?.long("createdAt"), now))
}

@Composable
private fun iconBadge(icon: ImageVector?, label: String, color: Color, extra: String?) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (icon != null) androidx.compose.material3.Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(14.dp))
        Text(label + (extra?.let { " · $it" } ?: ""), style = ZCodeType.uiSm, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** 描边的小标签（「全局」「当前」「必填」）。 */
@Composable
internal fun OutlineTag(text: String, modifier: Modifier = Modifier) {
    Text(
        text, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtlest, maxLines = 1,
        modifier = modifier.clip(rememberArtStyleShape(6.dp, ZRadiusMd)).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(6.dp, ZRadiusMd)).padding(horizontal = 6.dp, vertical = 1.dp),
    )
}

/** 实参名的小方块（等宽字）。 */
@Composable
internal fun NameChip(text: String) {
    Text(
        text, style = ZCodeType.uiXs.copy(fontFamily = ZCodeType.mono), color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.clip(rememberArtStyleShape(6.dp, ZRadiusMd)).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(6.dp, ZRadiusMd)).padding(horizontal = 6.dp, vertical = 2.dp).widthIn(max = 96.dp),
    )
}
