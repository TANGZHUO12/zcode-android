package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 连续的工具调用怎么折叠、折起来那一行写什么（用户 2026-12-07 提的：桌面端能收起，这边所有命令都摊开着）。
 *
 * 这里刻意**不测按工具名分类**：折叠不靠工具名（见 ToolCollapse.kt 的文件头），以后加什么工具都该自动纳入。
 */
class ToolCollapseTest {
    private fun row(kind: String, tool: String? = null, status: String = "success"): ConversationRow {
        val fields = buildList {
            add("\"rowId\": 1")
            add("\"kind\": \"$kind\"")
            if (tool != null) add("\"toolName\": \"$tool\"")
            add("\"status\": \"$status\"")
        }
        return ConversationRow(Json.parseToJsonElement("{${fields.joinToString(",")}}").jsonObject)
    }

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
    fun `a group with something still running stays open`() {
        for (status in listOf("running", "inputStreaming", "pendingApproval")) {
            val rows = listOf(row("toolCall", "Bash"), row("toolCall", "Bash", status = status))
            assertFalse("$status 时不该折叠", groupToolRows(rows).single().collapsible)
        }
    }

    @Test
    fun `anything that is not a tool call breaks the group`() {
        val groups = groupToolRows(
            listOf(
                row("toolCall", "Bash"),
                row("toolCall", "Bash"),
                row("reasoning"),
                row("toolCall", "Bash"),
                row("toolCall", "Bash"),
            ),
        )
        // 两组工具被思考行断开，各自两项。
        assertEquals(3, groups.size)
        assertTrue(groups[0].collapsible)
        assertFalse(groups[1].collapsible)
        assertTrue(groups[2].collapsible)
    }

    @Test
    fun `any tool name is grouped and counted the same way`() {
        // 以后加的工具（插件、MCP、智能体自己造的）都该一视同仁：没有白名单，也就没有漏掉的。
        val names = listOf("Bash", "mcp__zcode_git__git_status", "some_future_plugin_tool", "Read", "Write")
        val rows = names.mapIndexed { index, name -> row("toolCall", name).let { it } }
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
    }
}
