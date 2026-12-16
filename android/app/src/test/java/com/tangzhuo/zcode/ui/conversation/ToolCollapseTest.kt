package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 连续的思考和工具调用怎么折叠、折起来那一行写什么（用户 2026-12-07 提的工具折叠，2026-12-08 提的把思考也并进去）。
 *
 * 这里刻意**不测按工具名分类**：折叠不靠工具名（见 ToolCollapse.kt 的文件头），以后加什么工具都该自动纳入。
 */
class ToolCollapseTest {
    private fun row(kind: String, tool: String? = null, status: String? = "success", state: String? = null): ConversationRow {
        val fields = buildList {
            add("\"rowId\": 1")
            add("\"kind\": \"$kind\"")
            if (tool != null) add("\"toolName\": \"$tool\"")
            if (status != null) add("\"status\": \"$status\"")
            if (state != null) add("\"state\": \"$state\"")
        }
        return ConversationRow(Json.parseToJsonElement("{${fields.joinToString(",")}}").jsonObject)
    }

    private fun reasoning(state: String = "complete") = row("reasoning", status = null, state = state)

    @Test
    fun `consecutive finished tool calls collapse into one group`() {
        val rows = listOf(
            row("userInput"),
            row("toolCall", "Bash"),
            row("toolCall", "Bash"),
            row("toolCall", "Bash"),
            row("assistantText"),
        )
        val groups = groupToolRows(rows)
        // 用户消息、一组工具、正文：三组。
        assertEquals(3, groups.size)
        assertFalse(groups[0].collapsible)
        assertTrue(groups[1].collapsible)
        assertEquals(3, groups[1].rows.size)
        assertFalse(groups[2].collapsible)
    }

    @Test
    fun `a single tool call stays as it is`() {
        val groups = groupToolRows(listOf(row("toolCall", "Bash"), row("assistantText"), row("toolCall", "Read")))
        assertEquals(3, groups.size)
        assertTrue(groups.none { it.collapsible })
    }

    @Test
    fun `a group with something still running is still collapsed`() {
        // 用户 2026-12-08 定的：不止一项就折，不看跑没跑完（跑的时候组头显示活动项，见下面的活动项用例）。
        for (status in listOf("running", "inputStreaming")) {
            val rows = listOf(row("toolCall", "Bash"), row("toolCall", "Bash", status = status))
            assertTrue("$status 时也该折叠", groupToolRows(rows).single().collapsible)
        }
    }

    @Test
    fun `a tool call waiting for approval never joins a group`() {
        // 等用户确认的那一项必须单独摆着：不能把确认框藏进折叠条里（上游也是这么做的）。
        val waiting = row("toolCall", "Bash", status = "pendingApproval")
        val groups = groupToolRows(listOf(row("toolCall", "Read"), waiting, row("toolCall", "Read")))
        assertEquals(3, groups.size)
        assertTrue(groups.none { it.collapsible })
        assertSame(waiting, groups[1].rows.single())
        // 前后各只有一项时也折不起来，不会被并进去。
        val pair = listOf(waiting, row("toolCall", "Read"))
        assertTrue(groupToolRows(pair).none { it.collapsible })
    }

    @Test
    fun `reasoning and tool calls next to each other form one group`() {
        val groups = groupToolRows(
            listOf(
                row("toolCall", "Bash"),
                row("toolCall", "Bash"),
                reasoning(),
                row("toolCall", "Bash"),
                row("toolCall", "Bash"),
            ),
        )
        assertEquals("五项连成一组", 1, groups.size)
        assertTrue(groups[0].collapsible)
        assertEquals(5, groups[0].rows.size)
    }

    @Test
    fun `two reasoning rows collapse with a reasoning header`() {
        val groups = groupToolRows(listOf(reasoning(), reasoning()))
        assertTrue(groups.single().collapsible)
        assertEquals("思考", summarizeToolGroup(groups.single().rows))
    }

    @Test
    fun `assistant text breaks the group`() {
        val groups = groupToolRows(listOf(reasoning(), row("assistantText", status = null), row("toolCall", "Bash")))
        assertEquals(3, groups.size)
        assertTrue(groups.none { it.collapsible })
    }

    @Test
    fun `a single reasoning row stays as it is`() {
        assertTrue(groupToolRows(listOf(reasoning())).none { it.collapsible })
    }

    @Test
    fun `the active item is the last one still streaming or running`() {
        val streaming = reasoning("streaming")
        var group = listOf(row("toolCall", "Bash", status = "success"), streaming)
        assertSame("只有思考还在冒字", streaming, activeWorkRow(group))
        assertSame(streaming, currentWorkRow(group))

        val running = row("toolCall", "Bash", status = "running")
        group = listOf(streaming, running, row("toolCall", "Read", status = "success"))
        assertSame("从组尾往前找第一个还在动的", running, activeWorkRow(group))
        assertSame(running, currentWorkRow(group))

        val idle = listOf(row("toolCall", "Bash", status = "success"), reasoning())
        assertNull("都停了就没有活动项", activeWorkRow(idle))
        assertSame("没有活动项时看最后一项", idle.last(), currentWorkRow(idle))
    }

    @Test
    fun `a tool waiting for approval is not an active item`() {
        assertNull(activeWorkRow(listOf(row("toolCall", "Bash", status = "pendingApproval"))))
    }

    @Test
    fun `any tool name is grouped and counted the same way`() {
        // 以后加的工具（插件、MCP、智能体自己造的）都该一视同仁：没有白名单，也就没有漏掉的。
        val names = listOf("Bash", "mcp__zcode_git__git_status", "some_future_plugin_tool", "Read", "Write")
        val rows = names.map { row("toolCall", it) }
        assertTrue(groupToolRows(rows).single().collapsible)
        assertEquals("已执行 5 项", summarizeToolGroup(rows))
    }

    @Test
    fun `the summary counts failures separately`() {
        val rows = listOf(
            row("toolCall", "Bash"),
            row("toolCall", "Bash", status = "error"),
            row("toolCall", "Bash", status = "cancelled"),
        )
        assertEquals("已执行 3 项，2 个出错", summarizeToolGroup(rows))
        assertTrue(groupHasFailure(rows))
    }

    @Test
    fun `the summary mentions reasoning when the group has both`() {
        val rows = listOf(reasoning("streaming"), row("toolCall", "Bash"), reasoning(), row("toolCall", "Read", status = "error"))
        assertEquals("思考 + 已执行 2 项，1 个出错", summarizeToolGroup(rows))
        // 思考行自己没有「出错」可言：只数工具的。
        assertFalse(groupHasFailure(listOf(reasoning(), reasoning())))
    }

    // ── 钩子行不进对话流（收进一轮底部的按钮，R1）────────────────────────────────

    @Test
    fun `a hook row between reasoning and tools does not break the group`() {
        // 折叠用的行先去掉钩子行（上游 isVisibleConversationRow：钩子行不可见），挨着的思考和工具才能连成一组。
        val rows = listOf(reasoning(), row("hookInvocation", status = null), row("toolCall", "Bash"))
        val foldable = foldableRows(rows)
        assertEquals(listOf("reasoning", "toolCall"), foldable.map { it.kind })
        val groups = groupToolRows(foldable)
        assertEquals("去掉后连成一组", 1, groups.size)
        assertTrue(groups.single().collapsible)
    }

    @Test
    fun `a turn with only hook rows folds to nothing`() {
        // 一轮只有钩子行：去掉之后没有可折叠的行，分组为空、不崩。
        val rows = listOf(row("hookInvocation", status = null), row("hookInvocation", status = null))
        assertTrue(foldableRows(rows).isEmpty())
        assertTrue(groupToolRows(foldableRows(rows)).isEmpty())
    }

    @Test
    fun `a turn ending with a hook row can still match the group tail`() {
        // tailRowId 也按去掉钩子行之后的行取：一轮以钩子行收尾时，最后一组的组尾能对上 tailRowId
        // （改之前 tailRowId 落在钩子行上、组尾永远对不上，组头的「还在跑」恒为 false）。
        // 思考耗时的「紧跟在后面的那一行」不受影响：那一处仍用完整的行（Timeline.kt 里另一处）。
        var id = 0L
        fun make(kind: String): ConversationRow = ConversationRow(jsonObj("rowId" to ++id, "kind" to kind))
        val rows = listOf(make("reasoning"), make("toolCall"), make("hookInvocation"))
        val foldable = foldableRows(rows)
        val groups = groupToolRows(foldable)
        assertEquals(foldable.last().rowId, groups.last().rows.last().rowId)
    }
}
