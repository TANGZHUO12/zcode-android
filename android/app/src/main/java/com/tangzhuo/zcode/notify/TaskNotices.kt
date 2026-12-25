package com.tangzhuo.zcode.notify

import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Zh

/** 要发的一条任务通知。[key] 用来去重：同一[key]短时间里只发一次。 */
data class TaskNotice(val taskId: String, val key: String, val title: String, val body: String)

/** 会话摘要是不是已经结束、算成功还是失败。还在跑的返回 null。 */
private fun terminalStatus(summary: JsonObject?): String? = when (summary?.str("phase")) {
    "completedSuccess", "completedInterrupted" -> "completed"
    "error" -> "failed"
    else -> null
}

/** 有标题写「任务：标题」，没有标题用给的那句话。 */
private fun bodyFor(title: String?, fallback: String): String =
    title?.trim()?.takeIf { it.isNotEmpty() }?.let { Zh.NOTIFICATION_TASK_WITH_TITLE.replace("{title}", it) } ?: fallback

/**
 * 任务结束时该发的通知（上游 `collectTerminalTaskNotificationPayloads`）：拿上一次和这一次的任务摘要逐个比，
 * 刚从别的状态变成「完成」或「出错」的才发。上一次没见过的任务不算（刚订阅上时它已经是这个状态了）。
 *
 * @param previous 上一次的「任务 ID → 摘要」。[current] 这一次的。
 */
fun terminalNotices(previous: Map<String, JsonObject>, current: Map<String, JsonObject>): List<TaskNotice> = current.mapNotNull { (taskId, summary) ->
    val status = terminalStatus(summary) ?: return@mapNotNull null
    val before = previous[taskId] ?: return@mapNotNull null
    if (terminalStatus(before) == status) return@mapNotNull null
    val title = summary.str("title")
    if (status == "completed") TaskNotice(taskId, "completed:$taskId", Zh.NOTIFICATION_COMPLETED, bodyFor(title, Zh.NOTIFICATION_COMPLETED_BODY))
    else TaskNotice(taskId, "failed:$taskId", Zh.NOTIFICATION_ERROR, bodyFor(title, Zh.NOTIFICATION_ERROR))
}

/** 「批准计划」这一类确认（上游 isPlanApprovalInteraction）。 */
private fun isPlanApproval(payload: JsonObject): Boolean {
    if (payload.str("toolName") == "ExitPlanMode") return true
    val schema = payload.sub("schema")
    return schema?.str("interaction") == "plan_approval" || schema?.str("toolName") == "ExitPlanMode"
}

/**
 * 当前任务在等人时该发的通知（上游 `collectPendingInteractionNotificationPayloads`）：只发新出现的交互
 * （[seen] 里没有的），已经在等的不重复发。工作区钩子的检查不通知（它唯一的入口是设置页）。
 *
 * @param taskId 这个任务的 ID。[taskTitle] 任务标题，交互自己没带说明时用它。
 */
fun interactionNotices(taskId: String, seen: Set<String>, pending: List<JsonObject>, taskTitle: String?): List<TaskNotice> = pending.mapNotNull { interaction ->
    val id = interaction.str("interactionId")?.takeIf { it.isNotBlank() && it !in seen } ?: return@mapNotNull null
    val payload = interaction.sub("payload") ?: jsonObj()
    // key 带上任务 ID：不同任务里的交互 ID 可能撞车，不能互相覆盖同一条系统通知。
    val key = "interaction:$taskId:$id"
    when (payload.str("kind")) {
        "workspaceHookReview" -> null

        "pluginInstall" -> payload.str("reason")?.trim()?.takeIf { it.isNotEmpty() }?.let {
            TaskNotice(taskId, key, Zh.PLUGIN_DISCOVERY_CONFIRM_TITLE, it)
        }

        "permission" -> TaskNotice(taskId, key, Zh.NOTIFICATION_PERMISSION_REQUIRED, payload.str("summary")?.trim()?.takeIf { it.isNotEmpty() } ?: bodyFor(taskTitle, Zh.NOTIFICATION_PERMISSION_REQUIRED))

        else -> if (isPlanApproval(payload)) {
            TaskNotice(taskId, key, Zh.NOTIFICATION_PLAN_APPROVAL_REQUIRED, Zh.NOTIFICATION_PLAN_APPROVAL_BODY)
        } else {
            TaskNotice(taskId, key, Zh.NOTIFICATION_INPUT_REQUIRED, payload.str("prompt")?.trim()?.takeIf { it.isNotEmpty() } ?: bodyFor(taskTitle, Zh.NOTIFICATION_INPUT_REQUIRED))
        }
    }
}

/** 会话摘要里的这个任务现在是不是在跑（含预热）。 */
fun isRunning(summary: JsonObject?): Boolean = summary?.str("phase") == "running" || summary?.str("phase") == "prewarming" || summary?.bool("hasBackgroundWork") == true
