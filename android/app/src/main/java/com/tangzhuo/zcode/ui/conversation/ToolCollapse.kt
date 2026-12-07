package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow

/**
 * 对话里连续的工具调用折叠成一条（用户 2026-12-07 提的：桌面端能收起，这边所有命令都摊开着）。
 *
 * 规矩照桌面端 `groupConsecutiveAssistantSummaries` 和 `ConsecutiveSummaryGroup`：
 *  - 挨着的工具调用连成一组，中间夹着正文、用户消息、思考、子智能体、时间线标记这些就断开；
 *  - 一组不止一个、而且都跑完了，才折叠成一行「已执行 5 项」，点开逐条展开、再点收起；
 *  - 组里还有在跑、在收输入、在等确认的，或者只有一个，就照原来的样子平铺（用户要看得见正在做什么）。
 *
 * **不按工具名猜它是「执行命令」还是「查文件」**：工具随时会加（插件、MCP 都是现加现用），
 * 写一张名字表迟早漏，猜错比不猜更糟。组头只报个数，有出错的额外标出来——这两样都来自行自己的状态，不靠猜。
 * 要分「执行 / 查阅 / 修改」的话，得等上游在行里给出结构化的分类，到那时只改这一处。
 *
 * 纯逻辑，单测在 `android/app/src/test/.../ToolCollapseTest.kt`。
 */
internal class ToolGroup(val rows: List<ConversationRow>, val collapsible: Boolean)

/** 哪些行属于「连续的工具调用」。只有工具调用行才算：思考行有自己的展开和耗时，不往里收。 */
private fun isCollapsibleRow(row: ConversationRow): Boolean = row.kind == "toolCall"

/** 这一行是不是还在进行中：在跑、在收输入、在等用户确认。 */
private fun isActive(row: ConversationRow): Boolean = when (row.status) {
    "running", "inputStreaming", "pendingApproval" -> true
    else -> false
}

/**
 * 把一轮里的可见行分成组：连续的工具调用一组（[ToolGroup.collapsible] 表示要不要折起来），其余每行自己一组。
 * 折叠的条件照桌面端：这一组不止一行，而且已经全部结束。
 */
internal fun groupToolRows(rows: List<ConversationRow>): List<ToolGroup> {
    val groups = ArrayList<ToolGroup>(rows.size)
    var current: ArrayList<ConversationRow>? = null
    for (row in rows) {
        if (isCollapsibleRow(row)) {
            val open = current
            if (open != null) open.add(row) else current = arrayListOf(row)
            continue
        }
        current?.let { groups += ToolGroup(it, collapsible = it.size > 1 && it.none(::isActive)) }
        current = null
        groups += ToolGroup(listOf(row), collapsible = false)
    }
    current?.let { groups += ToolGroup(it, collapsible = it.size > 1 && it.none(::isActive)) }
    return groups
}

/**
 * 折叠起来那一行的文字：「已执行 5 项」；其中有出错的、被取消的，再补一句「2 个出错」。
 * 不说具体干了什么——那要靠工具名去猜，新加的工具就猜不准（见文件头）。
 */
internal fun summarizeToolGroup(rows: List<ConversationRow>): String {
    val failed = rows.count { it.status == "error" || it.status == "cancelled" }
    val head = "已执行 ${rows.size} 项"
    return if (failed > 0) "$head，$failed 个出错" else head
}
