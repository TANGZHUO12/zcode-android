package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.pathObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 输入框上方的状态胶囊，照上游 ConversationStatusPanel 的折叠态：目标、待办、后台活动各一个，
 * 顺序固定；都没有时整行不显示。点一个胶囊在下面展开对应的内容：
 * 目标可以暂停 / 继续，待办是清单，后台活动里的任务可以单独停止。
 *
 * 活动的去重、停止来源与结束/dismissal 规则全部由纯 Kotlin 的 [StatusCapsuleModel] 给出（与桌面一致）：
 * backgroundWorks 只把 bash 当 bash 活动，子智能体只从 subagents.running 取并剔除 workflow actors，
 * 子智能体停止只走 stopControl，避免同一个子智能体在 backgroundWorks 和 subagents.running 里被算成两个「后台任务」。
 */
@Composable
fun StatusCapsules(model: AppModel, conversation: ConversationModel, session: ConversationSession, modifier: Modifier = Modifier) {
    val capsule = StatusCapsuleModel.from(conversation)
    var open by remember(session.sessionId) { mutableStateOf<String?>(null) }
    val activeOpen = effectiveCapsuleOpen(open, hasGoal = capsule.goal != null, hasTodo = capsule.hasTodo, hasActivity = capsule.hasActivity)
    // 当前展开的分区消失（goal 被清空 / todo 清空 / activity 清空）时清掉本地 open；open 按 sessionId 记忆，切会话自动重置。
    LaunchedEffect(session.sessionId, activeOpen) {
        if (open != activeOpen) open = activeOpen
    }
    if (!capsule.hasContent) return
    val goal = capsule.goal
    val plan = capsule.planItems
    val hasTodo = capsule.hasTodo
    val goalStatus = goal?.str("status")
    val todoCompleted = plan.count { it.str("status") == "completed" }
    val todoLabel = when {
        plan.any { it.str("status") == "inProgress" } -> Zh.CHAT_CAPSULE_TODO_RUNNING
        todoCompleted == plan.size -> Zh.CHAT_CAPSULE_TODO_COMPLETED
        else -> Zh.CHAT_CAPSULE_TODO_PENDING
    }
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val activityIconAndTint = when (activityCapsuleIconFor(capsule)) {
        ActivityCapsuleIcon.RUNNING -> ZIcons.Activity to material.onSurface
        ActivityCapsuleIcon.FAILED -> ZIcons.CircleAlert to material.error
        ActivityCapsuleIcon.STOPPED -> ZIcons.CircleStop to material.onSurface
        ActivityCapsuleIcon.COMPLETED -> ZIcons.CircleCheck to colors.success
    }
    val activityLabel = when (capsule.state) {
        ActivityCapsuleState.RUNNING -> Zh.CHAT_CAPSULE_ACTIVITY_RUNNING
        ActivityCapsuleState.FAILED -> Zh.CHAT_CAPSULE_ACTIVITY_FAILED
        ActivityCapsuleState.STOPPED -> Zh.CHAT_CAPSULE_ACTIVITY_STOPPED
        ActivityCapsuleState.COMPLETED -> Zh.CHAT_CAPSULE_ACTIVITY_COMPLETED
    }

    Column(modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)) {
            if (goal != null) {
                Capsule(
                    icon = if (goalStatus == "verified") ZIcons.CircleCheckBig else ZIcons.Goal,
                    iconTint = if (goalStatus == "verified") ZCodeTheme.colors.success else MaterialTheme.colorScheme.onSurface,
                    label = goal.str("summaryTitle")?.takeIf { it.isNotBlank() } ?: goal.str("objective").orEmpty(),
                    secondary = when (goalStatus) {
                        "active" -> Zh.CHAT_TARGET_ELAPSED.replace("{duration}", elapsed(goal.long("activeRunStartedAtMs")))
                        "verified" -> null
                        "paused" -> Zh.CHAT_CAPSULE_GOAL_PAUSED
                        "verifying" -> Zh.CHAT_CAPSULE_GOAL_VERIFYING
                        "notSatisfied" -> Zh.CHAT_CAPSULE_GOAL_NOT_SATISFIED
                        else -> Zh.CHAT_CAPSULE_GOAL_FAILED
                    },
                    selected = activeOpen == "goal",
                    onClick = { open = if (activeOpen == "goal") null else "goal" },
                )
            }
            if (hasTodo) {
                val allDone = todoCompleted == plan.size
                Capsule(
                    icon = if (allDone) ZIcons.CircleCheck else ZIcons.ListChecks,
                    iconTint = if (allDone) ZCodeTheme.colors.success else MaterialTheme.colorScheme.onSurface,
                    label = todoLabel,
                    secondary = "$todoCompleted/${plan.size}",
                    selected = activeOpen == "todo",
                    onClick = { open = if (activeOpen == "todo") null else "todo" },
                )
            }
            if (capsule.hasActivity) {
                Capsule(
                    icon = activityIconAndTint.first,
                    iconTint = activityIconAndTint.second,
                    label = activityLabel,
                    secondary = capsule.secondaryCount?.toString(),
                    selected = activeOpen == "activity",
                    onClick = { open = if (activeOpen == "activity") null else "activity" },
                )
            }
        }
        if (activeOpen == "goal" && goal != null) {
            ScrollablePanel { GoalPanel(conversation, goal, session) }
        } else if (activeOpen == "todo" && hasTodo) {
            ScrollablePanel { TodoListPanel(plan) }
        } else if (activeOpen == "activity" && capsule.hasActivity) {
            ScrollablePanel {
                ActivityPanel(
                    capsule = capsule,
                    session = session,
                    subagentsRevision = conversation.rawState.pathObj("subagents")?.long("revision") ?: 0L,
                    subagentsRunning = conversation.subagentsRunning,
                    onStopSubagentFailure = { model.store.notify(Notice.Message(Zh.CHAT_SUMMARY_PANEL_STOP_SUBAGENT_FAILED)) },
                )
            }
        }
    }
}

/**
 * 展开面板的位置：胶囊行先量，面板拿剩下的高度；内容再多也在面板里滚。
 * 外层（ConversationPane 的 BoxWithConstraints）给这一列 heightIn 上限，所以 weight 在这里有界；
 * 面板自己不要 fillMaxSize / fillMaxHeight，否则滚动容器里的高度会变成无限。
 */
@Composable
private fun ColumnScope.ScrollablePanel(content: @Composable () -> Unit) {
    Box(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) { content() }
}

/** 展开面板的壳：卡片底色、12 的圆角、一圈边框。 */
@Composable
private fun Panel(content: @Composable () -> Unit) {
    val colors = ZCodeTheme.colors
    Column(
        Modifier.widthIn(max = 560.dp).clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(colors.card).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) { content() }
}

@Composable
private fun GoalPanel(conversation: ConversationModel, goal: JsonObject, session: ConversationSession) {
    val scope = rememberCoroutineScope()
    val colors = ZCodeTheme.colors
    val status = goal.str("status").orEmpty()
    val canPause = conversation.availability?.pathObj("pauseGoal")?.bool("allowed") != false
    val canResume = conversation.availability?.pathObj("resumeGoal")?.bool("allowed") != false
    Panel {
        Text(goal.str("objective").orEmpty(), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
        val iteration = goal.long("iteration") ?: 0
        Text(
            buildString {
                append(Zh.CHAT_SUMMARY_PANEL_GOAL_ITERATION_VALUE.replace("{count}", iteration.toString()))
                goal.str("summaryTitle")?.takeIf { it.isNotBlank() }?.let { append(" · ").append(it) }
            },
            style = ZCodeType.uiSm,
            color = colors.foregroundSubtle,
        )
        when (status) {
            "active", "verifying", "notSatisfied" -> ZButton(Zh.CHAT_TARGET_PAUSE, icon = ZIcons.Pause, enabled = canPause, onClick = { scope.launch { session.pauseGoal() } })
            "paused" -> ZButton(Zh.CHAT_TARGET_RESUME, icon = ZIcons.Play, enabled = canResume, onClick = { scope.launch { session.resumeGoal() } })
            "verified" -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(ZIcons.CircleCheckBig, contentDescription = null, tint = colors.success, modifier = Modifier.size(14.dp))
                Text(Zh.CHAT_GOAL_VERIFICATION_COMPLETE, style = ZCodeType.uiSm, color = colors.success)
            }
        }
    }
}

/** 待办：保持原顺序；完成的打勾加删除线，进行中的前面是箭头，其余是圆圈。 */
@Composable
private fun TodoListPanel(plan: List<JsonObject>) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Panel {
        val completed = plan.count { it.str("status") == "completed" }
        Text("${Zh.TODO_PANEL_TITLE} $completed/${plan.size}", style = ZCodeType.uiBaseMedium, color = material.onSurface)
        plan.forEach { item ->
            val status = item.str("status")
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val (icon, tint) = when (status) {
                    "completed" -> ZIcons.CircleCheck to colors.success
                    "inProgress" -> ZIcons.ArrowRight to material.onSurface
                    else -> ZIcons.Circle to colors.foregroundSubtlest
                }
                Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(14.dp))
                Text(
                    item.str("content").orEmpty(),
                    style = ZCodeType.uiBase.copy(color = if (status == "completed") colors.foregroundSubtle else material.onSurface),
                    textDecoration = if (status == "completed") TextDecoration.LineThrough else null,
                )
            }
        }
    }
}

@Composable
private fun ActivityPanel(
    capsule: StatusCapsuleModel,
    session: ConversationSession,
    subagentsRevision: Long,
    subagentsRunning: List<JsonObject>,
    onStopSubagentFailure: () -> Unit,
) {
    // 面板开着时每秒刷新一次耗时。
    val now by produceState(System.currentTimeMillis()) {
        while (true) {
            delay(1_000)
            value = System.currentTimeMillis()
        }
    }
    // 子智能体停止 pending 提升到面板级并按 sessionId 记忆（对齐上游 SessionPane 的 pendingSubagentStops map）：
    // 切会话自动重建清空；行重组 / 折叠详情不影响 pending；stop 目标（taskId/executionId）变化时 key 不同自然解锁新目标。
    val scope = rememberCoroutineScope()
    val currentOnStopSubagentFailure = rememberUpdatedState(onStopSubagentFailure)
    val subagentStops = remember(session.sessionId) {
        SubagentStopCoordinator(
            sessionId = session.sessionId,
            parentScope = scope,
            sendStop = { taskId, executionId -> session.stopSubagent(taskId, executionId) },
            onFailureNotice = { currentOnStopSubagentFailure.value() },
        )
    }
    DisposableEffect(subagentStops) {
        onDispose { subagentStops.close() }
    }
    LaunchedEffect(subagentStops, subagentsRevision, subagentsRunning) {
        subagentStops.onProjection(subagentsRevision, subagentsRunning)
    }
    val subagentStopState by subagentStops.state.collectAsState()
    Panel {
        capsule.runningEntries.forEach { entry ->
            val title = when (entry) {
                is RunningBashItem -> entry.title
                is RunningSubagentItem -> entry.title
                is RunningWorkflowItem -> {
                    val base = if (entry.title.isBlank() || entry.title == entry.runId) Zh.CHAT_TOOL_CALL_WORKFLOW_FALLBACK_NAME else entry.title
                    val crew = workflowActorLabelsText(entry.actors, StringsChat.STATUS_ACTOR_SEPARATOR)
                    if (crew.isEmpty()) base else "$base · $crew"
                }
            }
            val icon = when (entry.kind) {
                ActivityEntryKind.BASH -> ZIcons.Terminal
                ActivityEntryKind.WORKFLOW -> ZIcons.Workflow
                ActivityEntryKind.SUBAGENT -> ZIcons.Bot
            }
            // pending 阶段不计时（runningElapsedSeconds 返回 null），显示「等待开始」文案，不显示每秒跳动的耗时。
            val seconds = runningElapsedSeconds(runningEntryStatus(entry), entry.startedAt, now)
            val metaText = when {
                seconds != null -> formatElapsedSeconds(seconds)
                runningEntryStatus(entry) == "pending" -> Zh.CONVERSATION_SHARE_PHASE_COLLECTING_PENDING
                else -> null
            }
            // 停止按钮放在行最外层 trailing（折叠/详情之外，收起详情也点得到）。
            ActivityRow(icon, title, metaText) {
                StopActionButton(entry, session, subagentStopState, subagentStops, subagentsRevision)
            }
        }
        capsule.endedEntries.forEach { entry ->
            val title = if (entry is EndedWorkflowItem && (entry.title.isBlank() || entry.title == entry.runId)) {
                Zh.CHAT_TOOL_CALL_WORKFLOW_FALLBACK_NAME
            } else {
                entry.title
            }
            val summary = entry.summary
            Column {
                Text(title, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                if (entry is EndedWorkflowItem && entry.actors.isNotEmpty()) {
                    val actorsText = workflowActorLabelsText(entry.actors, StringsChat.STATUS_ACTOR_SEPARATOR, maxShown = 5)
                    if (actorsText.isNotEmpty()) {
                        Text(actorsText, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (summary.isNotBlank() && summary != title) Text(summary, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val sAt = entry.startedAt
                val eAt = entry.endedAt
                val duration = if (eAt != null && sAt != null) elapsed(sAt, eAt) else null
                Text(
                    listOfNotNull(
                        when (entry.result) {
                            ActivityResult.FAILED -> Zh.CHAT_CAPSULE_ACTIVITY_FAILED
                            ActivityResult.STOPPED -> Zh.CHAT_CAPSULE_ACTIVITY_STOPPED
                            ActivityResult.COMPLETED -> Zh.CHAT_CAPSULE_ACTIVITY_COMPLETED
                        },
                        duration,
                    ).joinToString(" · "),
                    style = ZCodeType.uiSm,
                    color = ZCodeTheme.colors.foregroundSubtle,
                )
            }
        }
    }
}

/**
 * 停止按钮：严格按模型给的 [CapsuleStopAction] 分发；stop 为 null 时不渲染。
 * - 子智能体 `StopSubagent`：与上游一致，accepted/noop/duplicate ACK 后仍保持 pending，直到 `subagents` 权威投影推进
 *   且对应 childSessionId 消失或 executionId 改变；拒绝/明确传输失败立即解锁可重试；超时不提示立即重发并由有界超时兜底解锁；
 *   pending 由 [SubagentStopCoordinator] 按 `(sessionId, childSessionId, taskId, executionId)` 去重，stop 目标变化或切会话不复用旧 pending。
 * - 其它后台工作 `CancelWork`：保留原 ACK 期防连点（[beginStopRequest] / [finishStopRequest]），remember(stop) 切换目标重置。
 * 按钮放在 [ActivityRow] 的 trailing，不进任何折叠层。
 */
@Composable
private fun StopActionButton(
    entry: RunningEntry,
    session: ConversationSession,
    subagentStopState: SubagentStopPendingState,
    subagentStops: SubagentStopCoordinator,
    subagentsRevision: Long,
) {
    val stop = entry.stop ?: return
    when (stop) {
        is CapsuleStopAction.StopSubagent -> {
            val childSessionId = (entry as? RunningSubagentItem)?.childSessionId.orEmpty()
            val target = SubagentStopTarget(session.sessionId, childSessionId, stop.taskId, stop.executionId)
            StopButton(pending = subagentStopState.isPending(target)) {
                subagentStops.requestStop(childSessionId, stop.taskId, stop.executionId, subagentsRevision)
            }
        }
        is CapsuleStopAction.CancelWork -> {
            val scope = rememberCoroutineScope()
            var requestState by remember(stop) { mutableStateOf(StopRequestState()) }
            StopButton(pending = requestState.pending) {
                val (next, shouldStart) = beginStopRequest(requestState, actionAvailable = true)
                if (!shouldStart) return@StopButton
                requestState = next
                scope.launch {
                    try {
                        session.cancelBackgroundWork(stop.workId)
                    } finally {
                        requestState = finishStopRequest(requestState)
                    }
                }
            }
        }
    }
}

@Composable
private fun ActivityRow(icon: ImageVector, title: String, elapsed: String?, trailing: @Composable () -> Unit) {
    val colors = ZCodeTheme.colors
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(icon, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp))
        Text(title, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        if (elapsed != null) Text(elapsed, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
        trailing()
    }
}

@Composable
private fun StopButton(pending: Boolean, onClick: () -> Unit) {
    Icon(
        ZIcons.CircleStop,
        contentDescription = Zh.CHAT_STATUS_PANEL_RUNNING_STOP,
        // 禁用/pending 只改图标自身 tint 一次 alpha，不再整层套 alpha；zClickable(enabled=!pending) 从事件侧挡住连点。
        tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (pending) MaterialTheme.colorScheme.onSurface.alpha * 0.4f else MaterialTheme.colorScheme.onSurface.alpha),
        modifier = Modifier.size(28.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable(enabled = !pending, onClick = onClick).padding(6.dp),
    )
}

@Composable
private fun Capsule(icon: ImageVector, iconTint: Color, label: String, secondary: String?, selected: Boolean, onClick: () -> Unit) {
    val colors = ZCodeTheme.colors
    val resolved = LocalResolvedArtStyle.current
    val roles = resolved.roles
    val shape = rememberArtStyleShape(14.dp, RoundedCornerShape(14.dp))
    // 选中底仍读主题的 zcode.selected（涂鸦原样）；选中文字和可选印框读角色：涂鸦无印框、文字 onSurface，
    // 国风是朱红线和朱红字。不在这里按 ArtStyle 写 else 分支。
    val fill = if (selected) resolved.zcode.selected else colors.card
    val border = if (selected) roles.activeTabBorder ?: MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.outline
    val labelColor = if (selected) roles.activeTabText else MaterialTheme.colorScheme.onSurface
    Row(
        Modifier.height(28.dp).clip(shape).background(fill).border(1.dp, border, shape)
            .zClickable(shape = shape, onClick = onClick).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(14.dp))
        Text(label, style = ZCodeType.uiSm, color = labelColor, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 220.dp))
        if (secondary != null) Text(secondary, style = ZCodeType.uiXs, color = colors.foregroundSubtlest, maxLines = 1)
    }
}

/** 已经跑了多久（goal 仍在跑用）：不满一分钟按秒，否则「M 分 S 秒」；最少算 1 秒。 */
private fun elapsed(startedAt: Long?, now: Long = System.currentTimeMillis()): String {
    val seconds = runningElapsedSeconds(status = null, startedAt = startedAt, now = now) ?: return ""
    return formatElapsedSeconds(seconds)
}

private fun formatElapsedSeconds(seconds: Long): String {
    return if (seconds < 60) {
        Zh.CHAT_LONG_RUNNING_ELAPSED_SECONDS.replace("{seconds}", seconds.toString())
    } else {
        Zh.CHAT_LONG_RUNNING_ELAPSED_MINUTES_SECONDS.replace("{minutes}", (seconds / 60).toString()).replace("{seconds}", (seconds % 60).toString())
    }
}
