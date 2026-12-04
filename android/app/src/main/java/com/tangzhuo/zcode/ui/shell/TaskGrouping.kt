package com.tangzhuo.zcode.ui.shell

import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str

/**
 * 一个项目里的任务怎么分组。项目列表页的任务列表、右边那个下拉用的都是这一份，所以两处看到的次序一样。
 *
 * - 已置顶的排最前；
 * - 其余照上游 `lib/taskListOrdering.ts` 的次序（[TaskPresentation.order]：运行中的在前，再按最近活动时间）；
 * - 没归到任何项目里的任务单独一组，在每个项目的末尾都列出来（独立服务器模式下新会话必须带项目，
 *   但早先留下的会话可能没有项目；不在每个项目里都列一遍，它们就在哪儿都看不到了）；
 * - 已归档的单独一组，按更新时间从新到旧。
 */
data class TaskGroups(
    val pinned: List<JsonObject>,
    val recent: List<JsonObject>,
    val loose: List<JsonObject>,
    val archived: List<JsonObject>,
) {
    /** 没归档的任务总数（置顶的、最近的、未归入项目的）。 */
    val activeCount: Int get() = pinned.size + recent.size + loose.size

    val isEmpty: Boolean get() = pinned.isEmpty() && recent.isEmpty() && loose.isEmpty() && archived.isEmpty()
}

object TaskGrouping {
    fun of(tasks: List<JsonObject>, activity: Map<String, JsonObject>, projectId: String?): TaskGroups {
        val order = TaskPresentation.order(activity)
        val live = tasks.filter { !it.bool("archived", false) }
        val mine = live.filter { it.str("projectId") == projectId }.sortedWith(order)
        // 选的就是「没有项目」那一组时，它们已经在 mine 里了，不再重复列一遍。
        val loose = if (projectId == null) emptyList() else live.filter { it.str("projectId") == null }.sortedWith(order)
        val archived = tasks.filter { it.bool("archived", false) && it.str("projectId") == projectId }.sortedByDescending { it.long("updatedAt") ?: 0 }
        return TaskGroups(pinned = mine.filter { it.bool("pinned", false) }, recent = mine.filter { !it.bool("pinned", false) }, loose = loose, archived = archived)
    }
}
