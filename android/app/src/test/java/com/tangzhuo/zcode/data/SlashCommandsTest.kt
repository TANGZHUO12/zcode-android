package com.tangzhuo.zcode.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 可见斜杠命令的解析（对照上游 `packages/ui/src/v4/slashCommands.ts`）。 */
class SlashCommandsTest {
    private fun parse(text: String, attachments: Int = 0) = VisibleSlashCommands.parse(text, attachments)

    @Test
    fun `ordinary messages are not commands`() {
        assertNull(parse("你好"))
        assertNull(parse("请解释 /goal 的用法"))
        assertNull(parse("/"))
    }

    @Test
    fun `commands handled by the agent itself are left alone`() {
        assertNull(parse("/init 加上测试约定"))
        assertNull(parse("/workflow 做一次重构"))
    }

    @Test
    fun `compact is consumed with or without instructions`() {
        assertEquals(VisibleSlashCommand.Compact("/compact"), parse("/compact"))
        assertEquals(VisibleSlashCommand.Compact("/compress 保留要点"), parse("  /compress 保留要点  "))
    }

    @Test
    fun `goal with an objective becomes a goal command`() {
        assertEquals(VisibleSlashCommand.SendGoal("/goal 修复登录", "修复登录"), parse("/goal 修复登录"))
        assertEquals(VisibleSlashCommand.SendGoal("/target 做个页面", "做个页面"), parse("/target 做个页面"))
        assertEquals(VisibleSlashCommand.SendGoal("/goal replace 新目标", "新目标"), parse("/goal replace 新目标"))
        assertEquals(VisibleSlashCommand.SendGoal("/goal 多个   空格 也要保留", "多个   空格 也要保留"), parse("/goal 多个   空格 也要保留"))
    }

    @Test
    fun `goal subcommands`() {
        assertEquals(VisibleSlashCommand.EmptyGoal("/goal"), parse("/goal"))
        assertEquals(VisibleSlashCommand.EmptyGoal("/goal"), parse("/goal   "))
        assertEquals(VisibleSlashCommand.ResumeGoal("/goal resume"), parse("/goal resume"))
        assertEquals(VisibleSlashCommand.ResumeGoal("/GOAL RESUME"), parse("/GOAL RESUME"))
        for (action in listOf("pause", "clear", "show")) {
            assertEquals(VisibleSlashCommand.UnsupportedGoal("/goal $action", action), parse("/goal $action"))
        }
        assertEquals(VisibleSlashCommand.EmptyGoal("/goal replace"), parse("/goal replace"))
    }

    @Test
    fun `with attachments everything is sent as a normal message`() {
        assertNull(parse("/compact", attachments = 1))
        assertNull(parse("/goal 修复登录", attachments = 2))
    }

    @Test
    fun `queued goal commands are shown with the slash prefix`() {
        assertEquals("/goal 修复登录", VisibleSlashCommands.queuedCommandText("sendGoalCommand", "修复登录"))
        assertEquals("/goal 修复登录", VisibleSlashCommands.queuedCommandText("sendGoalCommand", "/goal 修复登录"))
        assertEquals("修复登录", VisibleSlashCommands.queuedCommandText("sendText", "修复登录"))
        assertEquals("  ", VisibleSlashCommands.queuedCommandText("sendGoalCommand", "  "))
    }

    @Test
    fun `the objective is the text without the goal command`() {
        assertEquals("修复登录", VisibleSlashCommands.goalObjective("/goal 修复登录"))
        assertEquals("修复登录", VisibleSlashCommands.goalObjective("修复登录"))
        assertEquals("/goal resume", VisibleSlashCommands.goalObjective("/goal resume"))
    }
}
