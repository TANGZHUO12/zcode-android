package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.CommandOutcome
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 子智能体停止 pending 对齐上游桌面 `SessionPane.tsx` 的 `pendingSubagentStops`：
 * - ACK 返回 accepted/noop/duplicate（[CommandOutcome.Accepted]）只表示服务端收下了，**不等于执行已结束**；
 *   必须继续禁用按钮，直到 `subagents` 权威投影推进（`revision > 点击时 revision`）且对应
 *   `childSessionId` 从 `subagents.running` 消失、或该行的 `stopControl.executionId` 已改变（上游对 stopControl 变空同样解锁）。
 * - 服务端拒绝（Rejected）或明确传输失败（Failed 且 timedOut=false）：立即解除 pending，允许用户重试，并给一次失败提示。
 * - 超时（Failed 且 timedOut=true，或等投影超过有界期限）：
 *   命令可能已生效，绝不提示用户立即重发；继续保持 pending 到投影收口，并由 `deadlineAtMs` 兜底自动解锁，绝不永久卡死。
 * - key 包含 `sessionId + childSessionId + taskId + executionId`：stop 目标（executionId）变化或切会话天然不匹配旧 pending。
 */

/** 与上游 `subagent-capsule-stop.ts` 的 30s 收口上界一致：单次停止从点击起最多锁定这么久。 */
const val SUBAGENT_STOP_PENDING_TIMEOUT_MS: Long = 30_000L

data class SubagentStopTarget(
    val sessionId: String,
    val childSessionId: String,
    val taskId: String,
    val executionId: String,
)

data class PendingSubagentStop(
    val target: SubagentStopTarget,
    /** 点击时的 subagents.revision（上游 `subagents?.revision ?? 0`）。 */
    val revisionAtStart: Long,
    val startedAtMs: Long,
    /** 硬上界：超过即强制解除 pending（不弹重发提示），保证不永久卡死。 */
    val deadlineAtMs: Long,
    val ackAccepted: Boolean = false,
)

data class SubagentStopPendingState(
    val entries: Map<SubagentStopTarget, PendingSubagentStop> = emptyMap(),
) {
    fun isPending(target: SubagentStopTarget): Boolean = entries.containsKey(target)

    val isEmpty: Boolean get() = entries.isEmpty()
}

/** 纯函数：尝试进入 pending。已在 pending 中（同一 key 重复点击）返回 shouldStart=false。 */
internal fun beginSubagentStop(
    state: SubagentStopPendingState,
    target: SubagentStopTarget,
    subagentsRevision: Long,
    nowMs: Long,
    timeoutMs: Long = SUBAGENT_STOP_PENDING_TIMEOUT_MS,
): Pair<SubagentStopPendingState, Boolean> {
    if (target.childSessionId.isBlank() || target.taskId.isBlank() || target.executionId.isBlank()) return state to false
    if (state.entries.containsKey(target)) return state to false
    val entry = PendingSubagentStop(
        target = target,
        revisionAtStart = subagentsRevision,
        startedAtMs = nowMs,
        deadlineAtMs = nowMs + timeoutMs.coerceAtLeast(1L),
    )
    return state.copy(entries = state.entries + (target to entry)) to true
}

/** 纯函数：按 ACK 结果推进 pending。accepted/noop/duplicate 保持 pending；拒绝/明确传输失败立即解除；超时保持等投影或兜底期限。 */
internal fun ackSubagentStop(
    state: SubagentStopPendingState,
    target: SubagentStopTarget,
    outcome: CommandOutcome,
): SubagentStopPendingState = when (outcome) {
    is CommandOutcome.Accepted -> {
        val entry = state.entries[target] ?: return state
        state.copy(entries = state.entries + (target to entry.copy(ackAccepted = true)))
    }
    is CommandOutcome.Rejected -> state.without(target)
    is CommandOutcome.Failed -> if (outcome.timedOut) state else state.without(target)
}

private fun SubagentStopPendingState.without(target: SubagentStopTarget): SubagentStopPendingState =
    if (target !in entries) this else copy(entries = entries - target)

/**
 * 纯函数：按最新权威投影与当前时间 reconcile（对齐上游 SessionPane 的 pendingSubagentStops effect，外加有界超时兜底）。
 * 释放条件：
 *  1. 不属于当前 `sessionId`（切会话）；
 *  2. 超过 `deadlineAtMs`（有界兜底，不弹重发提示）；
 *  3. `subagentsRevision > revisionAtStart` 且目标 `childSessionId` 已不在 `running`，或其 `stopControl.executionId` 不再等于目标 executionId。
 */
internal fun reconcileSubagentStops(
    state: SubagentStopPendingState,
    sessionId: String,
    subagentsRevision: Long,
    running: List<JsonObject>,
    nowMs: Long,
): SubagentStopPendingState {
    if (state.entries.isEmpty()) return state
    val executionByChild = HashMap<String, String?>()
    for (row in running) {
        val childId = row.str("childSessionId")?.takeIf { it.isNotEmpty() } ?: continue
        executionByChild[childId] = row.sub("stopControl")?.str("executionId")
    }
    val next = LinkedHashMap<SubagentStopTarget, PendingSubagentStop>()
    for ((key, pending) in state.entries) {
        val keep = when {
            pending.target.sessionId != sessionId -> false
            nowMs >= pending.deadlineAtMs -> false
            subagentsRevision <= pending.revisionAtStart -> true
            pending.target.childSessionId !in executionByChild -> false
            else -> executionByChild[pending.target.childSessionId] == pending.target.executionId
        }
        if (keep) next[key] = pending
    }
    return if (next.size == state.entries.size) state else SubagentStopPendingState(next)
}

internal fun subagentStopNeedsFailureNotice(outcome: CommandOutcome): Boolean = when (outcome) {
    is CommandOutcome.Accepted -> false
    is CommandOutcome.Rejected -> true
    is CommandOutcome.Failed -> !outcome.timedOut
}

/**
 * 无 Android / Compose 依赖的停止协调器：按钮点击调用 [requestStop]，会话投影变化调用 [onProjection]。
 * 与上游一样按 `[sessionId, childSessionId, taskId, executionId]` 做集合去重，因此重组、ACK 先到或投影先到都不会丢状态。
 */
class SubagentStopCoordinator(
    private val sessionId: String,
    parentScope: CoroutineScope,
    private val timeoutMs: Long = SUBAGENT_STOP_PENDING_TIMEOUT_MS,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val sendStop: suspend (taskId: String, executionId: String) -> CommandOutcome,
    private val onFailureNotice: () -> Unit,
) {
    private val lock = Any()
    private val job = SupervisorJob(parentScope.coroutineContext[Job])
    private val workScope = CoroutineScope(parentScope.coroutineContext + job)

    private val _state = MutableStateFlow(SubagentStopPendingState())
    val state: StateFlow<SubagentStopPendingState> = _state.asStateFlow()

    private var closed = false
    private var latestRevision: Long = 0L
    private var latestRunning: List<JsonObject> = emptyList()

    fun isPending(childSessionId: String, taskId: String, executionId: String): Boolean = synchronized(lock) {
        _state.value.isPending(SubagentStopTarget(sessionId, childSessionId, taskId, executionId))
    }

    fun onProjection(revision: Long, running: List<JsonObject>) {
        synchronized(lock) {
            latestRevision = revision
            latestRunning = running
            reconcileLocked()
        }
    }

    /** 返回 true 表示本次点击真正发起了 stopSubagent；pending 中重复点击、目标非法或已关闭返回 false。 */
    fun requestStop(childSessionId: String, taskId: String, executionId: String, subagentsRevision: Long): Boolean {
        val target = SubagentStopTarget(sessionId, childSessionId, taskId, executionId)
        val entry: PendingSubagentStop
        synchronized(lock) {
            if (closed) return false
            val (next, shouldStart) = beginSubagentStop(_state.value, target, subagentsRevision, clockMs(), timeoutMs)
            if (!shouldStart) return false
            _state.value = next
            entry = next.entries.getValue(target)
            if (subagentsRevision > latestRevision) latestRevision = subagentsRevision
        }
        // 每个 target 一个独立看门狗：从点击时刻起 timeoutMs 后必定释放，即使 sendStop 永远不返回也不会卡死。
        workScope.launch {
            var remaining = entry.deadlineAtMs - clockMs()
            while (remaining > 0L) {
                delay(remaining)
                remaining = entry.deadlineAtMs - clockMs()
            }
            synchronized(lock) { reconcileLocked() }
        }
        workScope.launch {
            val outcome = try {
                sendStop(taskId, executionId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                CommandOutcome.Failed(error.message ?: "transport failure", timedOut = false)
            }
            val shouldNotify = synchronized(lock) {
                if (closed || target !in _state.value.entries) {
                    false
                } else {
                    _state.value = ackSubagentStop(_state.value, target, outcome)
                    reconcileLocked()
                    subagentStopNeedsFailureNotice(outcome)
                }
            }
            if (shouldNotify) notifyFailureIfActive()
        }
        return true
    }

    fun close() {
        synchronized(lock) {
            if (closed) return
            closed = true
            _state.value = SubagentStopPendingState()
        }
        job.cancel()
    }

    private fun reconcileLocked() {
        _state.value = reconcileSubagentStops(_state.value, sessionId, latestRevision, latestRunning, clockMs())
    }

    private fun notifyFailureIfActive() {
        val callback = synchronized(lock) { if (closed) null else onFailureNotice }
        callback?.invoke()
    }
}
