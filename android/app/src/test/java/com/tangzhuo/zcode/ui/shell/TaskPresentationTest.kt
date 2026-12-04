package com.tangzhuo.zcode.ui.shell

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 任务行的呈现规则（对照上游 lib/taskListItemPresentation.ts、lib/taskListOrdering.ts）。 */
class TaskPresentationTest {
    private fun task(id: String, vararg pairs: Pair<String, Any?>) = jsonObj("taskId" to id, "createdAt" to 100, "updatedAt" to 200, *pairs)
    private fun live(phase: String, vararg pairs: Pair<String, Any?>) = jsonObj("sessionId" to "a", "phase" to phase, "lastActivityAt" to 300, "createdAt" to 50, *pairs)

    @Test
    fun `the leading marker prefers error then unread then running`() {
        assertEquals(TaskPresentation.Marker.Error, TaskPresentation.marker(task("a"), mapOf("a" to live("error"))))
        // 没有实时状态时才看任务行自己记录的终态。
        assertEquals(TaskPresentation.Marker.Error, TaskPresentation.marker(task("a", "status" to "error"), emptyMap()))
        assertEquals(TaskPresentation.Marker.Unread, TaskPresentation.marker(task("a", "unreadAt" to 5), mapOf("a" to live("running"))))
        assertEquals(TaskPresentation.Marker.Running, TaskPresentation.marker(task("a"), mapOf("a" to live("running"))))
        assertEquals(TaskPresentation.Marker.Running, TaskPresentation.marker(task("a"), mapOf("a" to live("prewarming"))))
        // 任务行自带的 running 不算；生成完了（哪怕还有后台任务）也不转圈。
        assertEquals(TaskPresentation.Marker.None, TaskPresentation.marker(task("a", "status" to "running"), emptyMap()))
        assertEquals(TaskPresentation.Marker.None, TaskPresentation.marker(task("a"), mapOf("a" to live("completedSuccess"))))
        assertEquals(TaskPresentation.Marker.None, TaskPresentation.marker(task("a"), mapOf("a" to live("completedSuccess", "hasBackgroundWork" to true))))
    }

    @Test
    fun `background work counts as running for ordering and archiving`() {
        val activity = mapOf("a" to live("completedSuccess", "hasBackgroundWork" to true))
        assertTrue(TaskPresentation.isRunning(task("a"), activity))
        assertFalse(TaskPresentation.isRunning(task("b"), activity))
    }

    @Test
    fun `waiting for the user`() {
        assertEquals(0, TaskPresentation.waitingCount(task("a"), emptyMap()))
        assertEquals(1, TaskPresentation.waitingCount(task("a", "pendingInteraction" to jsonObj("kind" to "permission")), emptyMap()))
        assertEquals(1, TaskPresentation.waitingCount(task("a"), mapOf("a" to live("running", "pendingInteraction" to jsonObj("kind" to "userInput")))))
        val summary = live("running", "pendingInteractions" to jsonObj("permissionCount" to 2, "userInputCount" to 1))
        assertEquals(3, TaskPresentation.waitingCount(task("a"), mapOf("a" to summary)))
    }

    @Test
    fun `change summary only when files changed`() {
        assertNull(TaskPresentation.changeSummary(task("a")))
        assertNull(TaskPresentation.changeSummary(task("a", "changeSummary" to jsonObj("added" to 3, "removed" to 1, "files" to emptyList<Any>()))))
        assertEquals(3L to 1L, TaskPresentation.changeSummary(task("a", "changeSummary" to jsonObj("added" to 3, "removed" to 1, "files" to listOf(jsonObj("path" to "x"))))))
    }

    @Test
    fun `running tasks float to the top and keep their order while running`() {
        val a = task("a", "createdAt" to 100, "updatedAt" to 900)
        val b = task("b", "createdAt" to 400, "updatedAt" to 100)
        val c = task("c", "createdAt" to 700, "updatedAt" to 800)
        val activity = mapOf("b" to live("running"))
        // b 在运行，排最前（哪怕它更新时间最旧）；其余按更新时间：a（900）在 c（800）前面。
        assertEquals(listOf("b", "a", "c"), listOf(a, c, b).sortedWith(TaskPresentation.order(activity)).map { it.str("taskId") })
        // 运行中刷新更新时间不会让它和别的运行中任务换位：层内看创建时间。
        val two = mapOf("b" to live("running"), "c" to live("running", "createdAt" to 700))
        assertEquals(listOf("c", "b"), listOf(b, c).sortedWith(TaskPresentation.order(two)).map { it.str("taskId") })
    }

    @Test
    fun `relative time labels`() {
        assertEquals("刚刚", TaskPresentation.timeLabel(1_000_000, 1_000_999))
        assertEquals("刚刚", TaskPresentation.timeLabel(1_000_000, 1_000_000))
        assertEquals("5分", TaskPresentation.timeLabel(0, 5 * 60_000L))
        assertEquals("3小时", TaskPresentation.timeLabel(0, 3 * 3_600_000L))
        assertEquals("2天", TaskPresentation.timeLabel(0, 2 * 86_400_000L))
    }
}
