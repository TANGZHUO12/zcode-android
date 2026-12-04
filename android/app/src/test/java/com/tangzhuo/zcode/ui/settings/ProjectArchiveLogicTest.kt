package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.ProjectTreeStore
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 项目管理、归档管理的纯逻辑（对照上游 `archive-view.ts`、`project-management-view.ts`、`useArchiveManagement.ts`）。 */
class ProjectArchiveLogicTest {
    private val day = 86_400_000L
    private val now = 1_800_000_000_000L

    private fun project(id: String, name: String = id, vararg extra: Pair<String, Any?>) = jsonObj("id" to id, "name" to name, "hostId" to "remote:server:localhost", *extra)

    private fun task(id: String, projectId: String?, title: String, updatedAt: Long, archived: Boolean = false, createdAt: Long = updatedAt - day) =
        jsonObj("taskId" to id, "projectId" to projectId, "title" to title, "updatedAt" to updatedAt, "createdAt" to createdAt, "archived" to archived, "hostId" to "remote:server:localhost", "workspacePath" to "/w/$projectId")

    // ── 归档 ──────────────────────────────────────────────────────────────────

    @Test
    fun `archived sessions are grouped by project searched by title and sorted newest first`() {
        val tree = jsonObj(
            "projects" to listOf(project("a", "甲"), project("b", "乙"), jsonObj("id" to "gone", "name" to "丙", "deleted" to true, "hostId" to "remote:server:localhost")),
            "tasks" to listOf(
                task("t1", "a", "旧", now - 5 * day, archived = true, createdAt = now - day),
                task("t2", "a", "新", now - day, archived = true, createdAt = now - 9 * day),
                task("t3", null, "没归类", now - 2 * day, archived = true),
                task("t4", "b", "没归档的", now),
                task("t5", "gone", "已移除项目里的", now - day, archived = true),
            ),
        )
        val groups = buildArchiveGroups(tree)
        assertEquals(listOf("t2", "t1", "t3", "t5"), groups.flatMap { it.tasks.map { it.str("taskId") } })
        // 项目还在树里（只是移除了）：组名是「项目名 · 已移除」。
        assertEquals(listOf("甲", "未归类", "丙 · 已移除"), groups.map { archiveGroupName(it) })
        // 按创建时间排：t1（昨天建的）在前。
        assertEquals(listOf("t1", "t2"), buildArchiveGroups(tree, sort = ArchiveSort.Created).first().tasks.map { it.str("taskId") })
        // 只搜标题。
        assertEquals(listOf("t3"), buildArchiveGroups(tree, query = " 没归类 ").flatMap { it.tasks.map { it.str("taskId") } })
        assertTrue(buildArchiveGroups(tree, query = "/w/a").isEmpty())
        // 项目筛选。
        assertEquals(listOf("t5"), buildArchiveGroups(tree, project = "[remote:server:localhost,gone]").flatMap { it.tasks.map { it.str("taskId") } })
        assertEquals(3, buildArchiveGroups(tree, project = "all").size)
    }

    @Test
    fun `the project filter keeps projects that have no archived sessions yet and drops removed ones`() {
        val tree = jsonObj(
            "projects" to listOf(project("a", "甲"), project("b", "乙"), project("c", "丙", "deleted" to true)),
            "tasks" to listOf(task("t1", "c", "x", now, archived = true)),
        )
        val options = buildArchiveProjectOptions(tree)
        // 丙虽然有归档会话，但已经移除了：不进下拉（它的会话在「所有项目」里照样能看到）。
        assertEquals(listOf("丙 · 已移除", "甲", "乙"), options.map { archiveGroupName(it) })
        assertEquals(0, options[1].tasks.size)
    }

    @Test
    fun `the deletion preview sorts blocked sessions out and lists what will be deleted and kept`() {
        val preview = DeletionPreview(total = 2)
        val fine = task("t1", "a", "标题一", now, archived = true)
        preview.accept(
            fine,
            jsonObj(
                "revision" to "rev-7", "sessionIds" to listOf("t1", "t1-sub"), "deletedFiles" to 3,
                "forks" to listOf(jsonObj("sessionId" to "f", "title" to "分叉")),
                "retainedArtifacts" to listOf(jsonObj("fileName" to "a.png", "referrers" to emptyList<Any>())),
            ),
        )
        assertEquals(listOf("t1"), preview.approved.map { it.task.str("taskId") })
        assertEquals("rev-7", preview.approved.single().revision)
        assertEquals(1, preview.willDelete.size)
        assertTrue(preview.willDelete.single().contains("标题一"))
        assertEquals(listOf(Zh.ARCHIVES_KEEP_FORK.replace("{title}", "分叉"), Zh.ARCHIVES_KEEP_ATTACHMENT.replace("{name}", "a.png").replace("{referrers}", Zh.ARCHIVES_PREVIOUS_REFERENCE)), preview.retained)
        // 被挡下的不进「将删除」；检查失败的按「无法安全检查」说。
        preview.accept(task("t2", "a", "在跑", now, archived = true), jsonObj("blockedReason" to "running"))
        preview.fail(task("t3", "a", "读不了", now, archived = true))
        assertEquals(1, preview.approved.size)
        assertEquals(2, preview.blocked.size)
        assertTrue(preview.blocked[0].endsWith(Zh.ARCHIVES_REASON_RUNNING))
        assertTrue(preview.blocked[1].endsWith(Zh.ARCHIVES_REASON_UNAVAILABLE))
        assertEquals(Zh.ARCHIVES_REASON_CHANGED, deletionReason("changed"))
        assertEquals(Zh.ARCHIVES_REASON_UNAVAILABLE, deletionReason("whatever"))
    }

    // ── 项目管理 ──────────────────────────────────────────────────────────────

    @Test
    fun `every project gets its session count and last activity and unused ones get a reason`() {
        val tree = jsonObj(
            "projects" to listOf(
                project("used", "在用", "createdAt" to now - 200 * day, "roots" to listOf(jsonObj("rootPath" to "/w/used", "isPrimary" to true))),
                project("missing", "目录没了", "createdAt" to now - 200 * day, "primaryRootStatus" to "missing", "pinned" to true),
                project("empty", "空的", "createdAt" to now - 30 * day),
                project("fresh", "刚建", "createdAt" to now - 2 * day),
                project("idle", "很久没用", "createdAt" to now - 400 * day),
                project("legacy", "旧的", "legacySingleRoot" to true, "createdAt" to now - 400 * day),
                jsonObj("id" to "gone", "name" to "移除了", "deleted" to true, "hostId" to "remote:server:localhost"),
            ),
            "tasks" to listOf(
                task("t1", "used", "a", now - 3 * day),
                task("t2", "used", "b", now - 10 * day),
                task("t3", "idle", "c", now - 120 * day),
            ),
        )
        val rows = buildProjectRows(tree, now).associateBy { it.id }
        assertEquals(setOf("used", "missing", "empty", "fresh", "idle", "legacy"), rows.keys)
        assertEquals(2, rows.getValue("used").sessions)
        assertEquals(now - 3 * day, rows.getValue("used").lastActiveAt)
        assertNull(rows.getValue("used").reason)
        // 置顶的不算疑似不再使用，哪怕目录没了。
        assertNull(rows.getValue("missing").reason)
        assertEquals(ProjectUnusedReason.Empty, rows.getValue("empty").reason)
        assertNull(rows.getValue("fresh").reason)
        assertEquals(ProjectUnusedReason.Idle, rows.getValue("idle").reason)
        assertEquals(4, rows.getValue("idle").idleMonths)
        assertNull(rows.getValue("legacy").reason)
        assertEquals("/w/used", rows.getValue("used").primaryRoot)
    }

    @Test
    fun `rows are searched by name and folder filtered and sorted`() {
        val rows = listOf(
            ProjectRow(project("a", "乙", "roots" to listOf(jsonObj("rootPath" to "/sdcard/alpha", "isPrimary" to true))), 1, now),
            ProjectRow(project("b", "甲"), 3, now - day, ProjectUnusedReason.Empty),
            ProjectRow(project("c", "丙"), 0, null),
        )
        // 中文按读音排：丙、甲、乙。
        assertEquals(listOf("c", "b", "a"), selectProjectRows(rows, "", ProjectFilter.All, ProjectSort.Name).map { it.id })
        assertEquals(listOf("b", "a", "c"), selectProjectRows(rows, "", ProjectFilter.All, ProjectSort.Sessions).map { it.id })
        assertEquals(listOf("b"), selectProjectRows(rows, "", ProjectFilter.Unused, ProjectSort.Name).map { it.id })
        assertEquals(listOf("a"), selectProjectRows(rows, "ALPHA", ProjectFilter.All, ProjectSort.Name).map { it.id })
        // 最近有活动的在前，从没用过的排在最后。
        assertEquals(listOf("a", "b", "c"), selectProjectRows(rows, "", ProjectFilter.All, ProjectSort.LastActive).map { it.id })
        assertEquals(UnusedSummary(0, 1, 0), summarizeUnused(rows))
        assertEquals("1 个会话", sessionsLabel(1))
        assertEquals("2 个会话", sessionsLabel(2))
        assertEquals("1 个项目疑似不再使用", countMessage(1, Zh.PROJECT_MANAGEMENT_SUGGESTION_TITLE, Zh.PROJECT_MANAGEMENT_SUGGESTION_TITLE_ONE))
    }

    @Test
    fun `removed projects are the soft deleted ones this server owns newest removal first`() {
        val removed = project("old", "旧", "deleted" to true, "updatedAt" to now - day)
        val tree = jsonObj(
            "projects" to listOf(
                project("alive"), removed,
                project("recent", "近", "deleted" to true, "updatedAt" to now),
                jsonObj("id" to "foreign", "name" to "别的宿主", "deleted" to true, "hostId" to "remote:ssh:box"),
            ),
        )
        assertEquals(listOf("recent", "old"), selectRemovedProjects(tree).map { it.str("id") })
    }

    @Test
    fun `relative time rounds to the biggest unit that is not zero`() {
        assertEquals(Zh.PROJECT_MANAGEMENT_NEVER, relativeTime(now, null))
        assertEquals(Zh.COMMON_JUST_NOW, relativeTime(now, now - 30_000))
        assertEquals("5 分钟前", relativeTime(now, now - 5 * 60_000))
        assertEquals("3 小时前", relativeTime(now, now - 3 * 3_600_000))
        assertEquals("2 天前", relativeTime(now, now - 2 * day))
        assertEquals("2 周前", relativeTime(now, now - 15 * day))
        assertEquals("4 个月前", relativeTime(now, now - 125 * day))
        assertEquals("1970-01-01", formatTimestamp(0).take(10))
        assertEquals("", formatTimestamp(null))
    }
}
