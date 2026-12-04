package com.tangzhuo.zcode.ui.shell

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 项目列表页的任务分组（[TaskGrouping]）：任务列表和右边的下拉用的是同一份，所以两处看到的次序一样。
 * 次序的规矩来自上游 `lib/taskListOrdering.ts`（[TaskPresentation.order]）：置顶的最前，运行中的其次，
 * 再按最近活动时间从新到旧。
 */
class TaskGroupingTest {
    private fun task(id: String, project: String? = "p1", pinned: Boolean = false, archived: Boolean = false, updatedAt: Long = 0L) = buildJsonObject {
        put("taskId", id)
        if (project != null) put("projectId", project)
        if (pinned) put("pinned", true)
        if (archived) put("archived", true)
        put("updatedAt", updatedAt)
    }

    private fun live(phase: String, lastActivityAt: Long? = null, createdAt: Long? = null) = buildJsonObject {
        put("phase", phase)
        if (lastActivityAt != null) put("lastActivityAt", lastActivityAt)
        if (createdAt != null) put("createdAt", createdAt)
    }

    private fun ids(tasks: List<kotlinx.serialization.json.JsonObject>) = tasks.map { it["taskId"].toString().trim('"') }

    @Test
    fun `pinned tasks lead, the rest follow by recency, archived ones are kept apart`() {
        val tasks = listOf(
            task("old", updatedAt = 100),
            task("pinned-b", pinned = true, updatedAt = 50),
            task("new", updatedAt = 300),
            task("pinned-a", pinned = true, updatedAt = 400),
            task("done", archived = true, updatedAt = 900),
            task("other", project = "p2", updatedAt = 950),
        )
        val groups = TaskGrouping.of(tasks, emptyMap(), "p1")
        assertEquals(listOf("pinned-a", "pinned-b"), ids(groups.pinned))
        assertEquals(listOf("new", "old"), ids(groups.recent))
        assertEquals(listOf("done"), ids(groups.archived))
        assertTrue(groups.loose.isEmpty())
        assertEquals(4, groups.activeCount)
    }

    @Test
    fun `running tasks lead the unpinned group regardless of recency`() {
        // old-run 很久没活动但在运行；idle 刚刚活动过。运行中的排前面，层内按创建时间从新到旧。
        val tasks = listOf(task("old-run", updatedAt = 10), task("idle", updatedAt = 9_000), task("new-run", updatedAt = 20))
        val activity = mapOf(
            "old-run" to live("running", lastActivityAt = 11, createdAt = 100),
            "new-run" to live("running", lastActivityAt = 21, createdAt = 200),
        )
        val groups = TaskGrouping.of(tasks, activity, "p1")
        assertEquals(listOf("new-run", "old-run", "idle"), ids(groups.recent))
    }

    @Test
    fun `tasks without a project show up at the end of every project, and only once when no project is chosen`() {
        val tasks = listOf(task("mine", project = "p1"), task("loose", project = null, updatedAt = 5))
        val inProject = TaskGrouping.of(tasks, emptyMap(), "p1")
        assertEquals(listOf("mine"), ids(inProject.recent))
        assertEquals(listOf("loose"), ids(inProject.loose))
        assertEquals(2, inProject.activeCount)

        val noProject = TaskGrouping.of(tasks, emptyMap(), null)
        assertEquals(listOf("loose"), ids(noProject.recent))
        assertTrue("选的就是「没有项目」那一组时不能再列一遍", noProject.loose.isEmpty())
    }

    @Test
    fun `archived tasks are newest first and never mixed into the active groups`() {
        val tasks = listOf(
            task("a1", archived = true, updatedAt = 10),
            task("a2", archived = true, updatedAt = 30),
            task("a3", archived = true, updatedAt = 20),
            task("live", updatedAt = 99),
        )
        val groups = TaskGrouping.of(tasks, emptyMap(), "p1")
        assertEquals(listOf("a2", "a3", "a1"), ids(groups.archived))
        assertEquals(listOf("live"), ids(groups.recent))
        assertEquals(1, groups.activeCount)
    }

    @Test
    fun `an empty project is empty`() {
        val groups = TaskGrouping.of(listOf(task("x", project = "p2")), emptyMap(), "p1")
        assertTrue(groups.isEmpty)
        assertEquals(0, groups.activeCount)
    }
}
