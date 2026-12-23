package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.longOrNull
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.pathObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import kotlinx.serialization.json.JsonObject

/** 结束活动的结果归类（文案由界面按此映射，模型层不放字符串资源）。 */
enum class ActivityResult { COMPLETED, FAILED, STOPPED }

enum class ActivityEntryKind { BASH, WORKFLOW, SUBAGENT }

enum class ActivityCapsuleState { RUNNING, FAILED, STOPPED, COMPLETED }

/**
 * 状态胶囊里的停止动作：两种协议命令严格分开。
 * 子智能体只能来自 `subagents.running[].stopControl`（stopSubagent(taskId, executionId)），
 * 绝不能退化成拿 backgroundWorks 的 workId 去 cancelBackgroundWork。
 */
sealed interface CapsuleStopAction {
    data class CancelWork(val workId: String) : CapsuleStopAction
    data class StopSubagent(val taskId: String, val executionId: String) : CapsuleStopAction
}

data class RunningBashItem(
    val workId: String,
    override val title: String,
    override val startedAt: Long?,
    override val stop: CapsuleStopAction?,
) : RunningEntry {
    override val kind: ActivityEntryKind get() = ActivityEntryKind.BASH
    override val key: String get() = "bash:$workId"
}

data class RunningSubagentItem(
    val childSessionId: String,
    val subagentType: String,
    override val title: String,
    override val startedAt: Long?,
    /** 非空当且仅当 stopControl 里 taskId 与 executionId 都齐全；null 表示不显示停止按钮。 */
    override val stop: CapsuleStopAction?,
) : RunningEntry {
    override val kind: ActivityEntryKind get() = ActivityEntryKind.SUBAGENT
    override val key: String get() = "agent:$childSessionId"
}

data class WorkflowActorItem(
    val sessionId: String?,
    /** 展示名：name 非空取 name，否则 siteId。 */
    val label: String,
    /** 原始 actor 状态（pending / running / completed / errored 等），保留不丢。 */
    val status: String? = null,
    /** 协议 actor 序号（runEntryKey 的 (siteId, ordinal) 一员），保留不丢。 */
    val ordinal: Long? = null,
)

data class RunningWorkflowItem(
    val runId: String,
    val toolCallId: String?,
    /** pending / running；没有 run 投影支撑（或终态 run 仍有 running work 兜底）的降级行在无 run 记录时为 null。 */
    val status: String?,
    /** 原始题名；空或等于 runId 由界面换「工作流脚本」兜底名。 */
    override val title: String,
    override val startedAt: Long?,
    /** 只有对应 backgroundWorks 仍是 running 且可取消时才有。 */
    override val stop: CapsuleStopAction?,
    val actors: List<WorkflowActorItem>,
) : RunningEntry {
    override val kind: ActivityEntryKind get() = ActivityEntryKind.WORKFLOW
    override val key: String get() = "workflow:$runId"
}

sealed interface RunningEntry {
    val key: String
    val kind: ActivityEntryKind
    val title: String
    val startedAt: Long?
    val stop: CapsuleStopAction?
}

data class EndedBashItem(
    val workId: String,
    override val title: String,
    override val summary: String,
    val status: String,
    override val result: ActivityResult,
    val isResultPending: Boolean,
    override val startedAt: Long?,
    override val endedAt: Long?,
) : EndedEntry {
    override val kind: ActivityEntryKind get() = ActivityEntryKind.BASH
    override val key: String get() = "bash:$workId"
}

data class EndedSubagentItem(
    val childSessionId: String,
    val subagentType: String,
    override val title: String,
    override val summary: String,
    val status: String,
    override val result: ActivityResult,
    override val startedAt: Long?,
    override val endedAt: Long?,
) : EndedEntry {
    override val kind: ActivityEntryKind get() = ActivityEntryKind.SUBAGENT
    override val key: String get() = "agent:$childSessionId"
}

data class EndedWorkflowItem(
    val runId: String,
    override val title: String,
    override val summary: String,
    val status: String,
    override val result: ActivityResult,
    val actors: List<WorkflowActorItem>,
    override val startedAt: Long?,
    override val endedAt: Long?,
) : EndedEntry {
    override val kind: ActivityEntryKind get() = ActivityEntryKind.WORKFLOW
    override val key: String get() = "workflow:$runId"
}

sealed interface EndedEntry {
    val key: String
    val kind: ActivityEntryKind
    val title: String
    val summary: String
    val result: ActivityResult
    val startedAt: Long?
    val endedAt: Long?
}

/**
 * 输入框上方状态胶囊的纯 Kotlin 投影模型（对齐上游桌面 `conversationStatusPanelModel.ts` 与
 * `ConversationStatusPanel.tsx` 的活动胶囊）。只读 V4 快照字段，绝不改写 `backgroundWorks`、
 * `subagents` 或 `ConversationModel.rawState` 的原始存储；展示层的去重与筛选全部在这里完成：
 *
 * - `backgroundWorks` 里只有 `kind == "bash"` 才算 bash 活动（运行中进 runningBashWorks，结束进 endedBashWorks）；
 *   `kind == "subagent"` 的行一概不当独立子智能体显示（避免与 `subagents.running` 双投影相加变成两个「后台任务」）。
 * - 运行中的子智能体只从 `subagents.running` 取，并剔除 workflowRuns 里 actors.sessionId 已归属的 actor（workflow actor 去重）。
 * - 工作流按 `workId ≡ runId` 把 `workflowRuns`（pending/running）与 workflow backgroundWork 联接去重。
 * - 子智能体的停止句柄只认 `stopControl(taskId, executionId)`，不回落到 workId。
 * - ended 里的 bash 只收 `backgroundWorks` 中 `kind == "bash"` 且非 running 的行；子智能体结束项只从 `subagents.ended` 取
 *   （所以 backgroundWorks 里子智能体 resultPending 不会长期残留），三类结束项分别消费 `activitySummaryDismissed` 的
 *   workIds / subagentIds（含 endedAt > at 的新结束保留规则）/ workflowRunIds。
 */
data class StatusCapsuleModel(
    val goal: JsonObject?,
    val planItems: List<JsonObject>,
    val runningBashWorks: List<RunningBashItem>,
    val runningSubagents: List<RunningSubagentItem>,
    val runningWorkflowRuns: List<RunningWorkflowItem>,
    val endedBashWorks: List<EndedBashItem>,
    val endedSubagents: List<EndedSubagentItem>,
    val endedWorkflowRuns: List<EndedWorkflowItem>,
    val completedActivityCount: Long?,
    private val previewCompletedWorkflowCount: Int = 0,
    private val previewCompletedSubagentCount: Int = 0,
) {
    /** 运行活动合并列表：按 startedAt 升序（缺省排最后），再按稳定 key 排序（与桌面 activities 排序一致）。 */
    val runningEntries: List<RunningEntry> by lazy {
        (runningBashWorks + runningWorkflowRuns + runningSubagents)
            .map { it as RunningEntry }
            .sortedWith(compareBy({ it.startedAt ?: Long.MAX_VALUE }, { it.key }))
    }

    /** 结束明细：顺序与桌面 endedActivities 一致（bash → workflow runs → 独立子智能体），各自保持投影原顺序。 */
    val endedEntries: List<EndedEntry> by lazy {
        endedBashWorks + endedWorkflowRuns + endedSubagents
    }

    val runningCount: Int get() = runningBashWorks.size + runningSubagents.size + runningWorkflowRuns.size
    val endedCount: Int get() = endedBashWorks.size + endedSubagents.size + endedWorkflowRuns.size

    val hasGoal: Boolean get() = goal != null
    val hasTodo: Boolean get() = planItems.isNotEmpty()
    val hasActivity: Boolean get() = runningCount > 0 || endedEntries.isNotEmpty()
    val hasContent: Boolean get() = hasGoal || hasTodo || hasActivity

    val failedCount: Int get() = endedEntries.count { it.result == ActivityResult.FAILED }

    /** 可见结束项里结果为 COMPLETED 的数量（与 failedCount 同一口径，按 endedEntries 统计）。 */
    val completedCount: Int get() = endedEntries.count { it.result == ActivityResult.COMPLETED }

    val state: ActivityCapsuleState get() {
        if (runningCount > 0) return ActivityCapsuleState.RUNNING
        if (failedCount > 0) return ActivityCapsuleState.FAILED
        val completedBashCount = endedBashWorks.count { it.isResultPending }
        val previewCompletedCount = previewCompletedWorkflowCount + previewCompletedSubagentCount
        // 与桌面一致：completedActivityCount 为 null 时不抹掉已观察到的成功，回落用 previewCompletedCount 判 >0。
        val hasCompletedResult = ((completedActivityCount ?: 0L) + completedBashCount > 0L) || (completedBashCount + previewCompletedCount > 0L)
        val hasStopped = endedEntries.any { it.result == ActivityResult.STOPPED }
        return if (!hasCompletedResult && hasStopped) ActivityCapsuleState.STOPPED else ActivityCapsuleState.COMPLETED
    }

    /** 副计数：运行中看 runningCount；非运行按状态看 failedCount（有失败时）或 completedCount（无失败有完成时），不再拿混了停止/失败的 endedCount。 */
    val secondaryCount: Int? get() = when {
        runningCount > 0 -> runningCount
        failedCount > 0 -> failedCount
        completedCount > 0 -> completedCount
        else -> null
    }

    companion object {
        fun from(conversation: ConversationModel): StatusCapsuleModel = build(
            goal = conversation.goal,
            planItems = conversation.planItems,
            backgroundWorks = conversation.backgroundWorks,
            subagentsRunning = conversation.subagentsRunning,
            subagentsEnded = conversation.rawState.pathObj("subagents")?.objects("ended") ?: emptyList(),
            workflowRuns = conversation.workflowRuns,
            activitySummaryDismissed = conversation.rawState.sub("activitySummaryDismissed"),
            completedActivityCount = (conversation.rawState["completedActivityCount"] as? kotlinx.serialization.json.JsonPrimitive)?.longOrNull(),
        )

        fun build(
            goal: JsonObject? = null,
            planItems: List<JsonObject> = emptyList(),
            backgroundWorks: List<JsonObject> = emptyList(),
            subagentsRunning: List<JsonObject> = emptyList(),
            subagentsEnded: List<JsonObject> = emptyList(),
            workflowRuns: List<JsonObject> = emptyList(),
            activitySummaryDismissed: JsonObject? = null,
            completedActivityCount: Long? = null,
        ): StatusCapsuleModel {
            val dismissedAt = activitySummaryDismissed?.long("at") ?: 0L
            val dismissedWorkIds = activitySummaryDismissed?.strings("workIds")?.toSet().orEmpty()
            val dismissedSubagentIds = activitySummaryDismissed?.strings("subagentIds")?.toSet().orEmpty()
            val dismissedWorkflowRunIds = activitySummaryDismissed?.strings("workflowRunIds")?.toSet().orEmpty()

            // actor.sessionId 是协议里的归属事实：没有 sessionId 的旧数据不猜测、不隐藏。
            val workflowChildren = workflowRuns
                .flatMap { run -> run.objects("actors") }
                .mapNotNull { actor -> actor.str("sessionId")?.takeIf { it.isNotEmpty() } }
                .toSet()

            // 1) backgroundWorks 按 kind 分流：bash 单独走 bash 列表；workflow 进 workId ≡ runId 联接表；subagent 直接忽略。
            val workflowWorkByWorkId = LinkedHashMap<String, JsonObject>()
            val runningBashWorks = ArrayList<RunningBashItem>()
            val seenBashIds = HashSet<String>()
            for (work in backgroundWorks) {
                val workId = work.str("workId")?.takeIf { it.isNotEmpty() } ?: continue
                when (work.str("kind")) {
                    "workflow" -> workflowWorkByWorkId[workId] = work
                    "bash" -> {
                        if (work.str("status") != "running" || !seenBashIds.add(workId)) continue
                        val cancellable = work.bool("cancellable", true)
                        runningBashWorks.add(
                            RunningBashItem(
                                workId = workId,
                                title = work.str("title").orEmpty(),
                                startedAt = work.long("startedAt"),
                                stop = if (cancellable) CapsuleStopAction.CancelWork(workId) else null,
                            ),
                        )
                    }
                    else -> Unit // kind == "subagent" 等绝不进 bash 列表
                }
            }

            // 2) 活动工作流 run（pending 也是活动态）：与 workflow backgroundWork 按 runId ≡ workId 联接。
            val runningWorkflowRuns = ArrayList<RunningWorkflowItem>()
            val activeRunIds = HashSet<String>()
            val joinedWorkIds = HashSet<String>()
            val allRunIds = HashSet<String>()
            for (run in workflowRuns) {
                val runId = run.str("runId")?.takeIf { it.isNotEmpty() } ?: continue
                allRunIds.add(runId)
                val runStatus = run.str("status")
                if (runStatus != "pending" && runStatus != "running") continue
                if (!activeRunIds.add(runId)) continue
                val work = workflowWorkByWorkId[runId]
                if (work != null) joinedWorkIds.add(runId)
                runningWorkflowRuns.add(
                    RunningWorkflowItem(
                        runId = runId,
                        toolCallId = run.str("toolCallId"),
                        status = runStatus,
                        title = work?.str("title").orEmpty(),
                        startedAt = work?.long("startedAt"),
                        stop = workflowStop(work, runId),
                        actors = actorsOf(run),
                    ),
                )
            }
            // work 有、活动 run 无（老 CLI 不发 workflowRuns 投影或投影尚未到达）时的降级行：
            // 只收仍在 running 的 workflow work，追加在 run 支撑的行之后，保证 cancel 入口任何偏斜下都不丢。
            val seenRunningRows = runningWorkflowRuns.mapTo(HashSet()) { it.runId }
            for ((workId, work) in workflowWorkByWorkId) {
                if (workId in joinedWorkIds || work.str("status") != "running") continue
                if (!seenRunningRows.add(workId)) continue
                runningWorkflowRuns.add(
                    RunningWorkflowItem(
                        runId = workId,
                        toolCallId = null,
                        // run 投影已有终态但 work 仍在 running：明确是 running 行（非降级无投影的 null，也不是 pending）。
                        status = if (workId in allRunIds) "running" else null,
                        title = work.str("title").orEmpty(),
                        startedAt = work.long("startedAt"),
                        stop = if (work.bool("cancellable", true)) CapsuleStopAction.CancelWork(workId) else null,
                        actors = actorsOfRunId(workflowRuns, workId),
                    ),
                )
            }

            // 3) 运行中的子智能体只从 subagents.running 取，并剔除 workflow actors。
            val runningSubagentIds = HashSet<String>()
            val runningSubagents = ArrayList<RunningSubagentItem>()
            for (agent in subagentsRunning) {
                val childId = agent.str("childSessionId")?.takeIf { it.isNotEmpty() } ?: continue
                if (childId in workflowChildren || !runningSubagentIds.add(childId)) continue
                val stop = agent.sub("stopControl")
                val taskId = stop?.str("taskId")?.takeIf { it.isNotBlank() }
                val executionId = stop?.str("executionId")?.takeIf { it.isNotBlank() }
                val subagentType = agent.str("subagentType").orEmpty()
                runningSubagents.add(
                    RunningSubagentItem(
                        childSessionId = childId,
                        subagentType = subagentType,
                        title = agent.str("title")?.takeIf { it.isNotBlank() } ?: subagentType,
                        startedAt = agent.long("startedAt"),
                        stop = if (taskId != null && executionId != null) CapsuleStopAction.StopSubagent(taskId, executionId) else null,
                    ),
                )
            }

            // 4) ended 的 bash：backgroundWorks 里只保留 kind == "bash" 且非 running，且未被 activitySummaryDismissed.workIds 收起。
            val endedBashWorks = ArrayList<EndedBashItem>()
            val seenEndedBash = HashSet<String>()
            for (work in backgroundWorks) {
                if (work.str("kind") != "bash" || work.str("status") == "running") continue
                val workId = work.str("workId")?.takeIf { it.isNotEmpty() } ?: continue
                if (workId in dismissedWorkIds || !seenEndedBash.add(workId)) continue
                val status = work.str("status").orEmpty()
                endedBashWorks.add(
                    EndedBashItem(
                        workId = workId,
                        title = work.str("title").orEmpty(),
                        summary = work.str("resultSummary").orEmpty(),
                        status = status,
                        result = when (status) {
                            "failed" -> ActivityResult.FAILED
                            "cancelled" -> ActivityResult.STOPPED
                            else -> ActivityResult.COMPLETED
                        },
                        isResultPending = status == "resultPending",
                        startedAt = work.long("startedAt"),
                        endedAt = work.long("endedAt"),
                    ),
                )
            }

            // 5) ended 的工作流 run（已结算）与独立子智能体（subagents.ended），分别消费 workflowRunIds / subagentIds + at。
            val endedWorkflowRuns = ArrayList<EndedWorkflowItem>()
            val seenEndedRuns = HashSet<String>()
            val workById = backgroundWorks.mapNotNull { w -> w.str("workId")?.takeIf { id -> id.isNotEmpty() }?.let { id -> id to w } }.toMap()
            for (run in workflowRuns) {
                val runId = run.str("runId")?.takeIf { it.isNotEmpty() } ?: continue
                val runStatus = run.str("status")
                val work = workById[runId]
                // 终态 run 若对应 backgroundWork 仍报告 running（V4 投影先后差），归并成上面唯一的 running 行，
                // 不再同时输出一行 ended，避免同一个 run 在面板里一跑一结出现两行。
                if (runStatus == "pending" || runStatus == "running" || work?.str("status") == "running" || runId in dismissedWorkflowRunIds || !seenEndedRuns.add(runId)) continue
                endedWorkflowRuns.add(
                    EndedWorkflowItem(
                        runId = runId,
                        title = work?.str("title").orEmpty(),
                        summary = run.str("error")?.takeIf { it.isNotBlank() } ?: run.str("resultPreview").orEmpty(),
                        status = runStatus.orEmpty(),
                        result = when (runStatus) {
                            "errored" -> ActivityResult.FAILED
                            "stopped" -> ActivityResult.STOPPED
                            else -> ActivityResult.COMPLETED
                        },
                        actors = actorsOf(run),
                        startedAt = work?.long("startedAt"),
                        endedAt = work?.long("endedAt") ?: run.long("endedAt"),
                    ),
                )
            }

            val endedSubagents = ArrayList<EndedSubagentItem>()
            val seenEndedAgents = HashSet<String>()
            for (agent in subagentsEnded) {
                val childId = agent.str("childSessionId")?.takeIf { it.isNotEmpty() } ?: continue
                if (childId in workflowChildren || childId in runningSubagentIds || !seenEndedAgents.add(childId)) continue
                if (childId in dismissedSubagentIds && (agent.long("endedAt") ?: 0L) <= dismissedAt) continue
                val status = agent.str("status").orEmpty()
                val subagentType = agent.str("subagentType").orEmpty()
                endedSubagents.add(
                    EndedSubagentItem(
                        childSessionId = childId,
                        subagentType = subagentType,
                        title = agent.str("title")?.takeIf { it.isNotBlank() } ?: subagentType,
                        summary = agent.str("summary").orEmpty(),
                        status = status,
                        result = when (status) {
                            "failed" -> ActivityResult.FAILED
                            "cancelled" -> ActivityResult.STOPPED
                            else -> ActivityResult.COMPLETED
                        },
                        startedAt = agent.long("startedAt"),
                        endedAt = agent.long("endedAt"),
                    ),
                )
            }

            // 桌面 previewCompletedCount 里的 completed 计数不经过 dismissal 过滤（与上方可见 ended 行分开统计）。
            val previewWorkflowCompleted = workflowRuns.count { it.str("status") == "completed" }
            val previewSubagentCompleted = subagentsEnded.count { it.str("status") == "success" && it.str("childSessionId") !in workflowChildren }
            return StatusCapsuleModel(
                goal = goal,
                planItems = planItems,
                runningBashWorks = runningBashWorks,
                runningSubagents = runningSubagents,
                runningWorkflowRuns = runningWorkflowRuns,
                endedBashWorks = endedBashWorks,
                endedSubagents = endedSubagents,
                endedWorkflowRuns = endedWorkflowRuns,
                completedActivityCount = completedActivityCount,
                previewCompletedWorkflowCount = previewWorkflowCompleted,
                previewCompletedSubagentCount = previewSubagentCompleted,
            )
        }

        private fun workflowStop(work: JsonObject?, workId: String): CapsuleStopAction? {
            if (work == null || work.str("status") != "running" || work.bool("cancellable", true).not()) return null
            return CapsuleStopAction.CancelWork(workId)
        }

        private fun actorsOfRunId(workflowRuns: List<JsonObject>, runId: String): List<WorkflowActorItem> =
            workflowRuns.firstOrNull { it.str("runId") == runId }?.let { actorsOf(it) } ?: emptyList()

        /** 保留 actor 的 status / ordinal；排序按 running 优先、再按 ordinal 升序（ordinal 缺省排后，同键保持原顺序的稳定排序），不丢弃结束或 pending 的 actor。 */
        private fun actorsOf(run: JsonObject): List<WorkflowActorItem> =
            run.objects("actors").map { actor ->
                WorkflowActorItem(
                    sessionId = actor.str("sessionId")?.takeIf { it.isNotEmpty() },
                    label = actor.str("name")?.takeIf { it.isNotBlank() } ?: actor.str("siteId").orEmpty(),
                    status = actor.str("status"),
                    ordinal = actor["ordinal"].longOrNull(),
                )
            }.sortedWith(compareBy({ if (it.status == "running") 0 else 1 }, { it.ordinal ?: Long.MAX_VALUE }))
    }
}
