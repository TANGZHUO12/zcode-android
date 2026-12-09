package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import org.junit.Assert.assertEquals
import org.junit.Test

/** 时间线上一轮一组的分法，和每一组在列表里的 key（key 重复会让 LazyColumn 直接崩）。 */
class TurnGroupsTest {
    private var next = 1

    private fun row(kind: String, turn: String? = null): ConversationRow =
        ConversationRow(jsonObj("rowId" to next++, "kind" to kind, "productTurnId" to turn))

    @Test
    fun `a user message with a new turn id starts a new group`() {
        val groups = groupByTurn(
            listOf(
                row("userInput", "u1"), row("assistantText", "a1"), row("toolCall", "a1"), row("assistantText", "a1"),
                row("userInput", "u2"), row("assistantText", "a2"),
            ),
        )
        assertEquals(listOf("u1", "u2"), groups.map { it.key })
        assertEquals(listOf(4, 2), groups.map { it.rows.size })
    }

    @Test
    fun `a turn header always starts a group and gives it its key`() {
        val groups = groupByTurn(listOf(row("turnHeader", "t9"), row("assistantText", "t9"), row("turnHeader", "t10"), row("userInput", "t10")))
        assertEquals(listOf("t9", "t10"), groups.map { it.key })
        assertEquals(listOf("turnHeader", "turnHeader"), groups.map { it.rows.first().kind })
    }

    @Test
    fun `rows without a turn id fall back to the row id`() {
        val groups = groupByTurn(listOf(row("userInput"), row("assistantText")))
        assertEquals("row-1", groups.single().key)
    }

    @Test
    fun `one turn split into several pieces gets unique keys instead of crashing the list`() {
        // 2026-12-09 真机：模型用 read_document 读图，工具结果里的图在对话记录里是一条插进来的「用户消息」，它的轮次 ID（msg_x）
        // 和用户原来那条相同；模型的回复各行带着自己的轮次 ID（a1、a2）。于是列表里有两个组的第一行都是 msg_x，
        // LazyColumn 当场抛「Key "msg_x" was already used」，连着崩了四次。
        val rows = listOf(
            row("userInput", "msg_x"), row("assistantText", "a1"), row("toolCall", "a1"),
            // 插进来的那条：轮次 ID 又回到了 msg_x，和上一行（a1）不同，所以另起一组。
            row("userInput", "msg_x"), row("assistantText", "a2"),
        )
        val groups = groupByTurn(rows)
        assertEquals(2, groups.size)
        assertEquals(listOf(3, 2), groups.map { it.rows.size })
        assertEquals("第一段照旧用轮次 ID", "msg_x", groups[0].key)
        assertEquals("第二段加上第一行的行号", "msg_x#4", groups[1].key)
        assertEquals("key 必须个个不同：${groups.map { it.key }}", groups.size, groups.map { it.key }.toSet().size)
    }

    @Test
    fun `keys stay unique even when the first rows are identical twins`() {
        // 极端情况：三段的第一行连行号都一样（重复的行）。列表仍然不能拿到重复的 key。
        fun twin() = ConversationRow(jsonObj("rowId" to 7, "kind" to "userInput", "productTurnId" to "same"))
        val groups = groupByTurn(listOf(twin(), row("assistantText", "a"), twin(), row("assistantText", "b"), twin()))
        assertEquals(3, groups.size)
        assertEquals(groups.size, groups.map { it.key }.toSet().size)
    }
}
