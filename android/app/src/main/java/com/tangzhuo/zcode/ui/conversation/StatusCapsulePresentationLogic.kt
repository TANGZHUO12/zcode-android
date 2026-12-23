package com.tangzhuo.zcode.ui.conversation

/**
 * 状态胶囊展示层的纯 Kotlin 规则（不依赖 Compose / Android，JVM 单测直接测）：
 * - 展开中的分区（open）必须在当前分区仍存在时才有效，切会话或分区消失时自动收起；
 * - 停止按钮的 pending 防连点状态机；
 * - running 行耗时计算（pending 阶段不计时）；
 * - workflow actors 展示文案与活动胶囊图标语义。
 */

internal fun effectiveCapsuleOpen(open: String?, hasGoal: Boolean, hasTodo: Boolean, hasActivity: Boolean): String? =
    open?.takeIf { key ->
        when (key) {
            "goal" -> hasGoal
            "todo" -> hasTodo
            "activity" -> hasActivity
            else -> false
        }
    }

/** 停止请求的纯状态：pending=true 表示上一次停止命令尚未完成，禁止重复触发。 */
data class StopRequestState(val pending: Boolean = false)

/** 尝试开始一次停止请求：返回 (新状态, 是否应当真正发起调用)。pending 或不可用时返回 false 且不改变 pending 状态。 */
internal fun beginStopRequest(state: StopRequestState, actionAvailable: Boolean): Pair<StopRequestState, Boolean> =
    if (state.pending || !actionAvailable) state to false else state.copy(pending = true) to true

/** 停止请求结束（成功或失败/取消都走这里复位，避免一次失败后永久点不动）。 */
internal fun finishStopRequest(state: StopRequestState): StopRequestState = state.copy(pending = false)

/**
 * running 行的已运行秒数：只有真正开跑（非 pending 且有 startedAt）才计时；
 * pending 阶段返回 null（界面改显示「等待开始」文案，绝不显示不断增长的耗时）。
 */
internal fun runningElapsedSeconds(status: String?, startedAt: Long?, now: Long): Long? {
    if (status == "pending" || startedAt == null) return null
    return ((now - startedAt) / 1000).coerceAtLeast(1L)
}

internal fun runningEntryStatus(entry: RunningEntry): String? =
    if (entry is RunningWorkflowItem) entry.status else null

/** workflow actors 标签串（模型已按 running 优先 + ordinal 排好序）：最多取 [maxShown] 个，超出加 [overflowSuffix]。 */
internal fun workflowActorLabelsText(
    actors: List<WorkflowActorItem>,
    separator: String,
    maxShown: Int = 3,
    overflowSuffix: String = "…",
): String {
    if (actors.isEmpty() || maxShown <= 0) return ""
    val shown = actors.take(maxShown).joinToString(separator) { it.label }
    return shown + if (actors.size > maxShown) overflowSuffix else ""
}

enum class ActivityCapsuleIcon { RUNNING, FAILED, STOPPED, COMPLETED }

/** 活动胶囊图标语义：运行中看 runningCount/state，非运行严格按失败（failedCount）/停止/完成（completedCount）映射。 */
internal fun activityCapsuleIconFor(capsule: StatusCapsuleModel): ActivityCapsuleIcon = when (capsule.state) {
    ActivityCapsuleState.RUNNING -> ActivityCapsuleIcon.RUNNING
    ActivityCapsuleState.FAILED -> ActivityCapsuleIcon.FAILED
    ActivityCapsuleState.STOPPED -> ActivityCapsuleIcon.STOPPED
    ActivityCapsuleState.COMPLETED -> ActivityCapsuleIcon.COMPLETED
}
