package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.plural

/**
 * 对话里连续的「思考 + 工具调用」折叠成一条（用户 2026-12-07 提的工具折叠，2026-12-08 提的把思考也并进去）。
 *
 * 规矩照桌面端 `groupConsecutiveAssistantSummaries`、`ConversationTurnGroup` 和 `ConsecutiveSummaryGroup`：
 *  - 挨着的思考行和工具调用连成一组，中间夹着正文、用户消息、子智能体、时间线标记这些就断开；
 *  - 一组不止一项就折叠，**不管跑没跑完**；只有一项照原来的样子平铺；
 *  - **等用户确认的工具调用不进组**：它是组的边界，永远单独摆着。上游也是这么做的（`getAssistantSummaryToolCategory`
 *    对 pendingApproval 返回 null）——确认框不能被藏进一个折叠条里；
 *  - 一组「还在跑」只有一种情况：整轮还没结束，而且它是这一轮的最后一组。前面的组一律算结束，
 *    这样工具之间有间隙时，组头不会在「统计」和「活动文字」之间来回闪；
 *  - 还在跑的组，组头显示当前活动项（从组尾往前找第一个还在动的）；整轮结束才换成统计。
 *
 * **不按工具名猜它是「执行命令」还是「查文件」**：工具随时会加（插件、MCP 都是现加现用），
 * 写一张名字表迟早漏，猜错比不猜更糟。组头只报个数，有出错的额外标出来——这两样都来自行自己的状态，不靠猜。
 * 要分「执行 / 查阅 / 修改」的话，得等上游在行里给出结构化的分类，到那时只改这一处。
 *
 * 纯逻辑，单测在 `android/app/src/test/.../ToolCollapseTest.kt`。
 */
internal class ToolGroup(val rows: List<ConversationRow>, val collapsible: Boolean)

/** 哪些行属于「连续的思考和工具调用」。等用户确认的工具调用不算：它必须让用户看见，是组的边界。 */
private fun isCollapsibleRow(row: ConversationRow): Boolean = when (row.kind) {
    "reasoning" -> true
    "toolCall" -> row.status != "pendingApproval"
    else -> false
}

/**
 * 这一行是不是「当前活动项」：思考还在往外冒字，或者工具正在收输入、正在跑。
 * 等用户确认的不算活动（上游同）：那时候轮到用户动手，不是模型在干活。
 */
internal fun isActiveWorkRow(row: ConversationRow): Boolean = when (row.kind) {
    "reasoning" -> row.isStreaming
    "toolCall" -> row.status == "running" || row.status == "inputStreaming"
    else -> false
}

/**
 * 折叠用的行：去掉钩子行。钩子收进一轮底部的按钮里（上游 conversationTurnRenderUnits.ts 的
 * isVisibleConversationRow 明确钩子行不可见），既不显示，也不该把挨着的思考和工具切断。
 * 分组和「组尾是不是这一轮最后一行」都按这份算；思考耗时的「紧跟在后面的那一行」仍用完整的行，不然耗时数字会变。
 */
internal fun foldableRows(rows: List<ConversationRow>): List<ConversationRow> =
    rows.filterNot { it.kind == "hookInvocation" }

/**
 * 把一轮里的可见行分成组：连续的思考和工具调用一组（[ToolGroup.collapsible] 表示要不要折起来），其余每行自己一组。
 * 折叠的条件照桌面端：这一组不止一项。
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
        current?.let { groups += ToolGroup(it, collapsible = it.size > 1) }
        current = null
        groups += ToolGroup(listOf(row), collapsible = false)
    }
    current?.let { groups += ToolGroup(it, collapsible = it.size > 1) }
    return groups
}

/** 组里的当前活动项：从组尾往前找第一个还在动的；都停了就是 null（工具之间的间隙）。 */
internal fun activeWorkRow(rows: List<ConversationRow>): ConversationRow? = rows.lastOrNull(::isActiveWorkRow)

/** 折叠的组头在跑的时候显示谁的活动：有活动项就是它，没有就是组里的最后一项（和桌面端的 `active ?? last` 一致）。 */
internal fun currentWorkRow(rows: List<ConversationRow>): ConversationRow = activeWorkRow(rows) ?: rows.last()

/** 组里的工具调用有没有出错或被取消的（组头的图标用）。 */
internal fun groupHasFailure(rows: List<ConversationRow>): Boolean =
    rows.any { it.kind == "toolCall" && (it.status == "error" || it.status == "cancelled") }

/**
 * 折叠起来那一行的文字。不看工具名（见文件头），只数个数：
 *  - 只有工具：「已执行 5 项」；有出错、被取消的补一句「，2 个出错」；
 *  - 思考和工具都有：「思考 + 已执行 5 项」；
 *  - 只有思考：「思考」。
 * 文案跟着界面语言走；带数量的那两句英文要分单复数（one / other 两条），中文两条一样。
 */
internal fun summarizeToolGroup(rows: List<ConversationRow>): String {
    val tools = rows.filter { it.kind == "toolCall" }
    val failed = tools.count { it.status == "error" || it.status == "cancelled" }
    val head = when {
        tools.isEmpty() -> Zh.CHAT_SUMMARY_GROUP_REASONING
        rows.any { it.kind == "reasoning" } -> plural(tools.size, StringsChat.TOOL_GROUP_REASONING_EXECUTED_ONE, StringsChat.TOOL_GROUP_REASONING_EXECUTED_OTHER)
        else -> plural(tools.size, StringsChat.TOOL_GROUP_EXECUTED_ONE, StringsChat.TOOL_GROUP_EXECUTED_OTHER)
    }
    return if (failed > 0) head + StringsChat.TOOL_GROUP_FAILED_SUFFIX.replace("{count}", failed.toString()) else head
}
