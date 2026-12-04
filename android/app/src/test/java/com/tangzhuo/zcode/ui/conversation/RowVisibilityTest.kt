package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 时间线一轮里哪些行要显示（对照上游 conversationAssistantWorkItems.ts 的 buildAssistantWorkRenderItems）。 */
class RowVisibilityTest {
    private var nextRowId = 1L

    private fun row(kind: String, toolName: String? = null): ConversationRow =
        ConversationRow(jsonObj("rowId" to nextRowId++, "kind" to kind, "toolName" to toolName))

    private fun ids(rows: List<ConversationRow>) = rows.map { it.rowId }

    @Test
    fun `todo and plan tools are recognized by name`() {
        for (name in listOf("TodoWrite", "TodoRead", "todo_write", "todo-read", "update_plan", "Update-Plan", "mcp__server__todo_write")) {
            assertTrue(name, isTodoPlanToolName(name))
        }
        for (name in listOf("Write", "Bash", "Todo", "todos", "mytodos", "Update")) {
            assertFalse(name, isTodoPlanToolName(name))
        }
        assertFalse(isTodoPlanToolName(null))
    }

    @Test
    fun `everything shows when both switches are on`() {
        val rows = listOf(row("userInput"), row("reasoning"), row("toolCall", "Bash"), row("reasoning"), row("toolCall", "TodoWrite"), row("assistantText"))
        assertEquals(ids(rows), ids(visibleStreamRows(rows, showReasoning = true, showTodos = true)))
    }

    @Test
    fun `hiding reasoning keeps the first one of the turn`() {
        val user = row("userInput")
        val first = row("reasoning")
        val second = row("reasoning")
        val text = row("assistantText")
        val rows = listOf(user, first, row("toolCall", "Bash"), second, text)
        // 只有第二条思考不见了，别的行都在。
        assertEquals(ids(rows) - ids(listOf(second)), ids(visibleStreamRows(rows, showReasoning = false, showTodos = true)))
    }

    @Test
    fun `hiding todos drops todo tool calls and keeps the other tools`() {
        val bash = row("toolCall", "Bash")
        val todo = row("toolCall", "TodoWrite")
        val read = row("toolCall", "Read")
        val rows = listOf(bash, todo, read, row("toolCall", "update_plan"))
        assertEquals(ids(listOf(bash, read)), ids(visibleStreamRows(rows, showReasoning = true, showTodos = false)))
    }

    @Test
    fun `the defaults keep only the first reasoning and no todo rows`() {
        val user = row("userInput")
        val first = row("reasoning")
        val todo = row("toolCall", "TodoWrite")
        val bash = row("toolCall", "Bash")
        val second = row("reasoning")
        val rows = listOf(user, first, todo, bash, second)
        assertEquals(ids(listOf(user, first, bash)), ids(visibleStreamRows(rows, showReasoning = false, showTodos = false)))
    }
}
