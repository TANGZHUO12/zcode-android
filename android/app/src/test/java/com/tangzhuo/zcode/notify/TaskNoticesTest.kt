package com.tangzhuo.zcode.notify

import com.tangzhuo.zcode.data.jsonObj
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 任务通知的判断（对照上游 lib/taskNotificationOrchestrator.ts）。 */
class TaskNoticesTest {
    private fun task(phase: String, title: String? = null): JsonObject = jsonObj("phase" to phase, "title" to title)

    @Test
    fun `a task is announced when it just finished or failed`() {
        val before = mapOf("a" to task("running", "写文档"), "b" to task("running"), "c" to task("completedSuccess", "早就好了"), "d" to task("error", "早就错了"))
        val now = mapOf("a" to task("completedSuccess", "写文档"), "b" to task("error"), "c" to task("completedSuccess", "早就好了"), "d" to task("error", "早就错了"))
        val notices = terminalNotices(before, now)
        assertEquals(listOf("a", "b"), notices.map { it.taskId })
        assertEquals("任务已完成", notices[0].title)
        assertEquals("任务：写文档", notices[0].body)
        // 出错但没有标题：正文就是那句提示本身。
        assertEquals("任务出错", notices[1].title)
        assertEquals("任务出错", notices[1].body)
        assertEquals("completed:a", notices[0].key)
        assertEquals("failed:b", notices[1].key)
    }

    @Test
    fun `tasks that were not seen before or did not change are not announced`() {
        val before = mapOf("a" to task("running"), "b" to task("completedInterrupted"))
        val now = mapOf("a" to task("running"), "b" to task("completedInterrupted"), "new" to task("completedSuccess", "刚订阅上就是完成的"), "e" to task("error"))
        // 刚订阅上时已经结束的不算「刚结束」；被用户停下的算完成。
        assertTrue(terminalNotices(before, now).none { it.taskId == "new" })
        assertEquals(listOf(TaskNotice("e", "failed:e", "任务出错", "任务出错")), terminalNotices(before + ("e" to task("running")), now))
        assertTrue(terminalNotices(emptyMap(), now).isEmpty())
    }

    @Test
    fun `waiting interactions are announced once each`() {
        val permission = jsonObj("interactionId" to "p1", "payload" to jsonObj("kind" to "permission", "summary" to "要运行 rm -rf"))
        val question = jsonObj("interactionId" to "q1", "payload" to jsonObj("kind" to "userInput", "prompt" to "用哪个版本？"))
        val plan = jsonObj("interactionId" to "pl1", "payload" to jsonObj("kind" to "userInput", "toolName" to "ExitPlanMode"))
        val hook = jsonObj("interactionId" to "h1", "payload" to jsonObj("kind" to "workspaceHookReview"))
        val notices = interactionNotices("t", seen = emptySet(), pending = listOf(permission, question, plan, hook), taskTitle = "重构")
        assertEquals(listOf("需要你的确认", "需要你的回复", "计划等待确认"), notices.map { it.title })
        assertEquals(listOf("要运行 rm -rf", "用哪个版本？", "请确认计划后继续执行"), notices.map { it.body })
        assertTrue(notices.all { it.taskId == "t" })
        assertEquals(listOf("interaction:t:p1", "interaction:t:q1", "interaction:t:pl1"), notices.map { it.key })
        // 已经通知过的不再发。
        assertTrue(interactionNotices("t", seen = setOf("p1", "q1", "pl1", "h1"), pending = listOf(permission, question, plan, hook), taskTitle = "重构").isEmpty())
    }

    @Test
    fun `a waiting interaction without its own text falls back to the task title`() {
        val bare = jsonObj("interactionId" to "x", "payload" to jsonObj("kind" to "permission"))
        assertEquals("任务：重构", interactionNotices("t", emptySet(), listOf(bare), "重构").single().body)
        assertEquals("需要你的确认", interactionNotices("t", emptySet(), listOf(bare), "  ").single().body)
        assertEquals("官方插件推荐", interactionNotices("t", emptySet(), listOf(jsonObj("interactionId" to "i", "payload" to jsonObj("kind" to "pluginInstall", "reason" to "推荐安装"))), null).single().title)
        // 插件安装没有给原因时不发（上游：标题或正文缺了就不展示）。
        assertTrue(interactionNotices("t", emptySet(), listOf(jsonObj("interactionId" to "i", "payload" to jsonObj("kind" to "pluginInstall"))), null).isEmpty())
    }

    @Test
    fun `running means warming up or running or with background work`() {
        assertTrue(isRunning(jsonObj("phase" to "running")))
        assertTrue(isRunning(jsonObj("phase" to "prewarming")))
        assertTrue(isRunning(jsonObj("phase" to "completedSuccess", "hasBackgroundWork" to true)))
        assertTrue(!isRunning(jsonObj("phase" to "completedSuccess")))
        assertTrue(!isRunning(null))
    }

    @Test
    fun `interaction keys include the task id so two tasks never overwrite each other`() {
        val interaction = jsonObj("interactionId" to "same", "payload" to jsonObj("kind" to "permission"))
        val first = interactionNotices("task-a", emptySet(), listOf(interaction), null).single()
        val second = interactionNotices("task-b", emptySet(), listOf(interaction), null).single()
        assertEquals("interaction:task-a:same", first.key)
        assertEquals("interaction:task-b:same", second.key)
        assertTrue(first.key != second.key)
    }
}
