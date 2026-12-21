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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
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
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.pathObj
import com.tangzhuo.zcode.data.sub
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * 输入框上方的状态胶囊，照上游 ConversationStatusPanel 的折叠态：目标、待办、后台活动各一个，
 * 顺序固定；都没有时整行不显示。点一个胶囊在下面展开对应的内容：
 * 目标可以暂停 / 继续，待办是清单，后台活动里的任务可以单独停止。
 */
@Composable
fun StatusCapsules(model: AppModel, conversation: ConversationModel, session: ConversationSession, modifier: Modifier = Modifier) {
    val goal = conversation.goal
    val plan = conversation.planItems
    val runningWorks = conversation.backgroundWorks.filter { it.str("status") == "running" }
    val endedWorks = conversation.backgroundWorks.filter { it.str("status") != "running" }
    val runningAgents = conversation.subagentsRunning
    val hasGoal = goal != null
    val hasTodo = plan.isNotEmpty()
    val hasActivity = runningWorks.isNotEmpty() || runningAgents.isNotEmpty() || endedWorks.isNotEmpty()
    if (!hasGoal && !hasTodo && !hasActivity) return
    var open by remember { mutableStateOf<String?>(null) }
    val todoCompleted = plan.count { it.str("status") == "completed" }
    val todoLabel = when {
        plan.any { it.str("status") == "inProgress" } -> Zh.CHAT_CAPSULE_TODO_RUNNING
        todoCompleted == plan.size -> Zh.CHAT_CAPSULE_TODO_COMPLETED
        else -> Zh.CHAT_CAPSULE_TODO_PENDING
    }
    val failedWorks = endedWorks.count { it.str("status") == "failed" }
    val activityLabel = when {
        runningWorks.isNotEmpty() || runningAgents.isNotEmpty() -> Zh.CHAT_CAPSULE_ACTIVITY_RUNNING
        failedWorks > 0 -> Zh.CHAT_CAPSULE_ACTIVITY_FAILED
        else -> Zh.CHAT_CAPSULE_ACTIVITY_COMPLETED
    }
    val runningCount = runningWorks.size + runningAgents.size
    val goalStatus = goal?.str("status")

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
                    selected = open == "goal",
                    onClick = { open = if (open == "goal") null else "goal" },
                )
            }
            if (hasTodo) {
                val allDone = todoCompleted == plan.size
                Capsule(
                    icon = if (allDone) ZIcons.CircleCheck else ZIcons.ListChecks,
                    iconTint = if (allDone) ZCodeTheme.colors.success else MaterialTheme.colorScheme.onSurface,
                    label = todoLabel,
                    secondary = "$todoCompleted/${plan.size}",
                    selected = open == "todo",
                    onClick = { open = if (open == "todo") null else "todo" },
                )
            }
            if (hasActivity) {
                Capsule(
                    icon = if (runningCount > 0) ZIcons.Activity else ZIcons.CircleCheck,
                    iconTint = MaterialTheme.colorScheme.onSurface,
                    label = activityLabel,
                    secondary = if (runningCount > 0) runningCount.toString() else endedWorks.size.toString(),
                    selected = open == "activity",
                    onClick = { open = if (open == "activity") null else "activity" },
                )
            }
        }
        if (open == "goal" && goal != null) {
            ScrollablePanel { GoalPanel(conversation, goal, session) }
        } else if (open == "todo") {
            ScrollablePanel { TodoListPanel(plan) }
        } else if (open == "activity") {
            ScrollablePanel { ActivityPanel(conversation, runningWorks, runningAgents, endedWorks, session) }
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
    conversation: ConversationModel,
    runningWorks: List<JsonObject>,
    runningAgents: List<JsonObject>,
    endedWorks: List<JsonObject>,
    session: ConversationSession,
) {
    val scope = rememberCoroutineScope()
    // 面板开着时每秒刷新一次耗时。
    val now by produceState(System.currentTimeMillis()) {
        while (true) {
            delay(1_000)
            value = System.currentTimeMillis()
        }
    }
    Panel {
        runningWorks.forEach { work ->
            // 工作流运行的行（上游 ConversationStatusPanel）：名字等于运行号就当没起名，用「工作流脚本」；后面列参与它的子智能体。
            val workflow = work.str("kind") == "workflow"
            val title = work.str("title").orEmpty()
            val actors = if (workflow) conversation.workflowRuns.firstOrNull { it.str("runId") == work.str("workId") }?.objects("actors").orEmpty() else emptyList()
            val name = if (workflow && (title.isBlank() || title == work.str("workId"))) Zh.CHAT_TOOL_CALL_WORKFLOW_FALLBACK_NAME else title
            val crew = if (actors.isEmpty()) "" else " · " + actors.take(3).joinToString(StringsChat.STATUS_ACTOR_SEPARATOR) { it.str("name")?.takeIf { n -> n.isNotBlank() } ?: it.str("siteId").orEmpty() } + if (actors.size > 3) "…" else ""
            ActivityRow(if (workflow) ZIcons.Workflow else ZIcons.Terminal, name + crew, elapsed(work.long("startedAt"), now)) {
            if (work.bool("cancellable", true) && work.str("workId") != null) StopButton { scope.launch { session.cancelBackgroundWork(work.str("workId").orEmpty()) } }
        } }
        runningAgents.forEach { agent ->
            val stop = agent.sub("stopControl")
            ActivityRow(ZIcons.Bot, agent.str("title")?.takeIf { it.isNotBlank() } ?: agent.str("subagentType").orEmpty(), elapsed(agent.long("startedAt"), now)) {
                if (stop != null && stop.str("taskId") != null && stop.str("executionId") != null) {
                    StopButton { scope.launch { session.stopSubagent(stop.str("taskId").orEmpty(), stop.str("executionId").orEmpty()) } }
                }
            }
        }
        endedWorks.forEach { work ->
            val title = work.str("title").orEmpty()
            val summary = work.str("resultSummary").orEmpty()
            val ended = work.long("endedAt")
            val started = work.long("startedAt")
            Column {
                Text(title, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                if (summary.isNotBlank() && summary != title) Text(summary, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val duration = if (ended != null && started != null) elapsed(started, ended) else null
                Text(
                    listOfNotNull(
                        when (work.str("status")) {
                            "failed" -> Zh.CHAT_CAPSULE_ACTIVITY_FAILED
                            "cancelled" -> Zh.CHAT_CAPSULE_ACTIVITY_STOPPED
                            else -> Zh.CHAT_CAPSULE_ACTIVITY_COMPLETED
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
private fun StopButton(onClick: () -> Unit) {
    Icon(
        ZIcons.CircleStop,
        contentDescription = Zh.CHAT_STATUS_PANEL_RUNNING_STOP,
        tint = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.size(28.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable(onClick = onClick).padding(6.dp),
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

/** 已经跑了多久：不满一分钟按秒，否则「M 分 S 秒」；最少算 1 秒。 */
private fun elapsed(startedAt: Long?, now: Long = System.currentTimeMillis()): String {
    if (startedAt == null) return ""
    val seconds = ((now - startedAt) / 1000).coerceAtLeast(1)
    return if (seconds < 60) {
        Zh.CHAT_LONG_RUNNING_ELAPSED_SECONDS.replace("{seconds}", seconds.toString())
    } else {
        Zh.CHAT_LONG_RUNNING_ELAPSED_MINUTES_SECONDS.replace("{minutes}", (seconds / 60).toString()).replace("{seconds}", (seconds % 60).toString())
    }
}
