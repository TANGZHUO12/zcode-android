package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow

/**
 * 对话时间线里一轮之内哪些行要显示，对照上游 `v4/conversationAssistantWorkItems.ts` 的
 * `buildAssistantWorkRenderItems` 里和两个显示开关有关的规则。
 *
 * 这两个开关是「行为与工具」设置里的「显示思考过程」「显示待办」，只管界面怎么画，服务端照常下发所有行。
 */

/** 待办、计划类的工具（上游 shared/tool-plan-adapter.ts 的 TODO_TOOL_NAME_PATTERN）：TodoWrite、TodoRead、update_plan 这些。 */
private val TODO_TOOL_NAME = Regex("""(?:^|[_\s-])(?:todo[_\s-]*(?:read|write)|update[_\s-]*plan)(?:$|[_\s-])""", RegexOption.IGNORE_CASE)

fun isTodoPlanToolName(name: String?): Boolean = name != null && TODO_TOOL_NAME.containsMatchIn(name.trim())

/**
 * [rows] 是一轮里的行（含用户消息和轮头），返回其中要画的行：
 *  - 思考行：关掉「显示思考过程」只隐藏每一轮里第二条以后的，第一条保留——它是这一轮最小的「思考过」的提示；
 *  - 工具行：关掉「显示待办」时待办类的工具调用整行不画。
 */
fun visibleStreamRows(rows: List<ConversationRow>, showReasoning: Boolean, showTodos: Boolean): List<ConversationRow> {
    val firstReasoningRowId = rows.firstOrNull { it.kind == "reasoning" }?.rowId
    return rows.filter { row ->
        when (row.kind) {
            "reasoning" -> showReasoning || row.rowId == firstReasoningRowId
            "toolCall" -> showTodos || !isTodoPlanToolName(row.toolName)
            else -> true
        }
    }
}
