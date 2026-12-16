package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.int
import com.tangzhuo.zcode.data.longOrNull
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import java.util.Locale

/**
 * 钩子浮窗里的纯逻辑（单测在 HookDetailsTest），照上游 `v4/ConversationHookDetailsAction.tsx`：
 * 把一轮的钩子行取出来，其中真正执行过的 execution 摆成条目，每条带上来源、耗时和异常状态。
 *
 * 钩子行照常下发、照常保存在会话记录里，只是不画进对话流（R1）。这里读的是这一轮完整的行，
 * 不经过「显示思考过程 / 显示待办」那层过滤——SessionStart / UserPromptSubmit 这类钩子挂在
 * 用户消息旁边，用过滤后的行会漏。
 */

/** 浮窗里的一条。状态只有异常才有（[hookDetailStatus]），running 没有耗时。 */
internal class HookDetailItem(
    val key: String,          // "${entityId}:${hookRunId}"，列表项的 key
    val eventName: String,    // 钩子事件名（SessionStart / PreToolUse 这些）
    val sourceKind: String,   // user / project / plugin
    val status: String?,      // running / timedOut / cancelled / blocked / failed；正常跑完是 null
    val blockReason: String?, // 只有被阻止（blocked）才带
    val durationMs: Long?,    // running 时为 null
)

/** 一轮里的钩子行。[rows] 用这一轮完整的行（见文件头）。 */
internal fun turnHookRows(rows: List<ConversationRow>): List<ConversationRow> =
    rows.filter { it.kind == "hookInvocation" }

/**
 * 照上游 buildHookDetailItems：每个 execution 一条，同一行里按 hookIndex 从小到大；
 * 只是「被接纳」、没真正跑的（didExecute=false）不列，一条都没有时列表为空（按钮整个不出）。
 */
internal fun hookDetailItems(rows: List<ConversationRow>): List<HookDetailItem> {
    val items = ArrayList<HookDetailItem>()
    for (row in rows) {
        val executions = row.json.objects("executions")
            .filter { it.bool("didExecute") == true }
            .sortedBy { it.int("hookIndex") ?: 0 }
        for (execution in executions) {
            val state = execution.str("state")
            val outcome = execution.str("outcome")
            items += HookDetailItem(
                key = "${row.entityId}:${execution.str("hookRunId")}",
                eventName = row.json.str("hookEventName") ?: "Hook",
                sourceKind = execution.str("sourceKind") ?: "user",
                status = hookDetailStatus(state, outcome),
                // 原因只跟着「被阻止」走（上游一样：outcome == "blocked" 时才收 blockReason）。
                blockReason = if (outcome == "blocked") execution.str("blockReason") else null,
                // running 不取耗时；其余按毫秒四舍五入（上游读进来先 Math.round，字段可能带小数）。
                durationMs = if (state != "running") execution.roundedLong("durationMs") else null,
            )
        }
    }
    return items
}

/** 状态判定，顺序不能换（上游 hookDetailStatus）：正常跑完的不显示任何状态，「已完成」那条词条两边都不用。 */
internal fun hookDetailStatus(state: String?, outcome: String?): String? = when {
    state == "running" -> "running"
    outcome == "timed_out" -> "timedOut"
    outcome == "cancelled" -> "cancelled"
    outcome == "blocked" -> "blocked"
    state == "failed" || outcome == "failed" -> "failed"
    else -> null
}

/** 耗时三档（上游 formatHookDuration）：「120ms」「1.20s」「12.3s」；上游有 Math.max(0, …)，负数钳到 0。 */
internal fun hookDurationText(durationMs: Long): String {
    val rounded = durationMs.coerceAtLeast(0L)
    if (rounded < 1000) return "${rounded}ms"
    return String.format(Locale.US, if (rounded < 10_000) "%.2f" else "%.1f", rounded / 1000.0) + "s"
}

/** 来源文案（上游词条 chat.hooks.source.*）。 */
internal fun hookSourceLabel(sourceKind: String): String = when (sourceKind) {
    "user" -> Zh.CHAT_HOOKS_SOURCE_USER
    "project" -> Zh.CHAT_HOOKS_SOURCE_PROJECT
    "plugin" -> Zh.CHAT_HOOKS_SOURCE_PLUGIN
    else -> sourceKind
}

/** 状态文案（上游词条 chat.hooks.state.*）。 */
internal fun hookStatusLabel(status: String): String = when (status) {
    "running" -> Zh.CHAT_HOOKS_STATE_RUNNING
    "timedOut" -> Zh.CHAT_HOOKS_STATE_TIMED_OUT
    "cancelled" -> Zh.CHAT_HOOKS_STATE_CANCELLED
    "blocked" -> Zh.CHAT_HOOKS_STATE_BLOCKED
    else -> Zh.CHAT_HOOKS_STATE_FAILED
}

/** 数值字段读成毫秒：先按整数读，读不出再按小数四舍五入（上游 Math.round）。 */
private fun JsonObject.roundedLong(key: String): Long? {
    val value = this[key] as? JsonPrimitive ?: return null
    return value.longOrNull() ?: value.doubleOrNull?.let { Math.round(it) }
}
