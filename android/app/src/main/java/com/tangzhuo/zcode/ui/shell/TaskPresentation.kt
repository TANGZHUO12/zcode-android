package com.tangzhuo.zcode.ui.shell

import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.arr
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub

/**
 * 任务行的呈现规则，照上游 `lib/taskListItemPresentation.ts`、`v4/taskListRowActivity.ts`、`lib/taskListOrdering.ts`。
 * 纯函数：输入是项目树给的任务行和任务实时状态（任务 ID → 会话摘要），输出是画一行要用的东西。
 *
 * 两条原则：任务**有没有**以项目树为准；任务**是不是在运行、在不在等确认**以实时状态为准
 * （任务行自己带的 status 只记录终态，服务端从不写 running）。
 */
object TaskPresentation {
    enum class Marker { None, Error, Unread, Running }

    /** 这个任务的实时状态；智能体没起来时为 null。 */
    fun live(task: JsonObject, activity: Map<String, JsonObject>): JsonObject? = activity[task.str("taskId")]

    /** 正在运行，或者虽然当前没有在生成、但还有后台任务没做完。 */
    fun isRunning(task: JsonObject, activity: Map<String, JsonObject>): Boolean {
        val live = live(task, activity)
        return live?.str("phase") in setOf("prewarming", "running") || live?.bool("hasBackgroundWork") == true
    }

    /** 行首 16dp 状态位显示什么。出错 > 未读 > 运行中；都没有就空着。 */
    fun marker(task: JsonObject, activity: Map<String, JsonObject>): Marker {
        val live = live(task, activity)
        return when {
            live?.str("phase") == "error" || (live == null && task.str("status") == "error") -> Marker.Error
            task.long("unreadAt") != null -> Marker.Unread
            live?.str("phase") in setOf("prewarming", "running") -> Marker.Running
            else -> Marker.None
        }
    }

    /**
     * 在等用户确认的交互有几个（0 表示不在等）。单条的待处理交互算 1；
     * 没有单条时把实时状态里的「权限审批数 + 提问数」加起来。
     */
    fun waitingCount(task: JsonObject, activity: Map<String, JsonObject>): Int {
        val live = live(task, activity)
        if (live?.sub("pendingInteraction") != null || task.sub("pendingInteraction") != null) return 1
        val summary = live?.sub("pendingInteractions") ?: return 0
        return (summary.long("permissionCount") ?: 0L).let { it + (summary.long("userInputCount") ?: 0L) }.toInt()
    }

    /** 这一轮改了多少文件（+新增 -删除）；没改文件时为 null。 */
    fun changeSummary(task: JsonObject): Pair<Long, Long>? {
        val summary = task.sub("changeSummary") ?: return null
        if (summary.arr("files").size == 0) return null
        return (summary.long("added") ?: 0L) to (summary.long("removed") ?: 0L)
    }

    /** 最近活动时间：有实时状态用它的，否则用任务行自己的更新时间。 */
    fun updatedAt(task: JsonObject, activity: Map<String, JsonObject>): Long =
        live(task, activity)?.long("lastActivityAt") ?: task.long("updatedAt") ?: 0L

    private fun createdAt(task: JsonObject, activity: Map<String, JsonObject>): Long =
        live(task, activity)?.long("createdAt") ?: task.long("createdAt") ?: 0L

    /**
     * 任务行的顺序：运行中的排前面，层内按创建时间降序（不看更新时间，免得运行中的任务每刷新一次就跳位）；
     * 其余按最近活动时间降序；同时间按任务 ID 降序。
     */
    fun order(activity: Map<String, JsonObject>): Comparator<JsonObject> = Comparator { a, b ->
        val runningA = isRunning(a, activity)
        val runningB = isRunning(b, activity)
        if (runningA != runningB) return@Comparator if (runningA) -1 else 1
        val keyA = if (runningA) createdAt(a, activity) else updatedAt(a, activity)
        val keyB = if (runningB) createdAt(b, activity) else updatedAt(b, activity)
        if (keyA != keyB) return@Comparator keyB.compareTo(keyA)
        (b.str("taskId") ?: "").compareTo(a.str("taskId") ?: "")
    }

    /** 相对时间：不到一分钟「刚刚」，不到一小时「{n}分」，不到一天「{n}小时」，否则「{n}天」。 */
    fun timeLabel(updatedAt: Long, now: Long): String {
        val minutes = ((now - updatedAt).coerceAtLeast(0)) / 60_000
        return when {
            minutes < 1 -> "刚刚"
            minutes < 60 -> "${minutes}分"
            minutes < 24 * 60 -> "${minutes / 60}小时"
            else -> "${minutes / (24 * 60)}天"
        }
    }
}
