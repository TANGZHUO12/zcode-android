package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

/** 设置里「记忆」一页的纯逻辑（对照上游 memoryUpdatedAt.ts 和 MemorySettingsSection.tsx 的 displayWorkspaces）。 */
class MemoryLogicTest {
    private fun workspace(id: String, label: String) = jsonObj("id" to id, "label" to label, "updatedAt" to 0L, "files" to emptyList<Any>())

    private fun file(name: String) = jsonObj("name" to name, "path" to "/memories/$name", "kind" to "item", "size" to 10, "updatedAt" to 0L)

    @Test
    fun `workspace slugs follow the upstream normalization`() {
        assertEquals("my-project", MemoryLogic.workspaceSlug("My Project!"))
        assertEquals("default", MemoryLogic.workspaceSlug("  --default--  "))
        assertEquals("a.b_c-d", MemoryLogic.workspaceSlug("A.B_c-D"))
        // 中文的项目名规范化之后什么都不剩。
        assertEquals("project", MemoryLogic.workspaceSlug("默认工作区"))
        assertEquals(48, MemoryLogic.workspaceSlug("x".repeat(80)).length)
    }

    @Test
    fun `workspaces take their project's name and order`() {
        val catalog = listOf(workspace("w3", "notes"), workspace("w1", "demo-app"), workspace("w2", "scratch-pad"))
        val projects = listOf("Scratch Pad", "演示应用", "Demo App")
        val shown = MemoryLogic.displayWorkspaces(catalog, projects)
        // 对得上项目的换成项目名、按项目的先后排；对不上的（notes）保持目录的名字排在后面。
        assertEquals(listOf("Scratch Pad", "Demo App", "notes"), shown.map { it.str("label") })
        assertEquals(listOf("w2", "w1", "w3"), shown.map { it.str("id") })
    }

    @Test
    fun `workspaces without a matching project keep the catalog order after the matched ones`() {
        val catalog = listOf(workspace("w9", "zzz"), workspace("w1", "alpha"), workspace("w5", "mmm"))
        val shown = MemoryLogic.displayWorkspaces(catalog, listOf("MMM", "Alpha"))
        assertEquals(listOf("MMM", "Alpha", "zzz"), shown.map { it.str("label") })
        assertEquals(listOf("w5", "w1", "w9"), shown.map { it.str("id") })
    }

    @Test
    fun `ambiguous project names are not used as display names`() {
        val shown = MemoryLogic.displayWorkspaces(listOf(workspace("w1", "app")), listOf("App", "APP"))
        // 两个项目名规范化之后一样，分不清是哪一个：保持目录给的名字。
        assertEquals("app", shown[0].str("label"))
    }

    @Test
    fun `files are filtered by name ignoring case and surrounding spaces`() {
        val files = listOf(file("MEMORY.md"), file("user-profile.md"), file("Release-Notes.md"))
        assertEquals(files, MemoryLogic.filterFiles(files, "   "))
        assertEquals(listOf(files[1]), MemoryLogic.filterFiles(files, " PROFILE "))
        assertEquals(listOf(files[2]), MemoryLogic.filterFiles(files, "notes"))
        assertEquals(emptyList<JsonObject>(), MemoryLogic.filterFiles(files, "nothing"))
    }

    private val zone: ZoneId = ZoneId.systemDefault()

    /** 2026-12-04 是周五。 */
    private val now = ZonedDateTime.of(2026, 12, 4, 10, 0, 0, 0, zone)

    private val nowMs = now.toInstant().toEpochMilli()

    private fun at(year: Int, month: Int, day: Int, hour: Int, minute: Int): Long =
        ZonedDateTime.of(year, month, day, hour, minute, 0, 0, zone).toInstant().toEpochMilli()

    @Test
    fun `updated time says just now under a minute and minutes ago under thirty`() {
        assertEquals("刚刚", MemoryLogic.formatUpdatedAt(nowMs, nowMs - 30_000))
        assertEquals("刚刚", MemoryLogic.formatUpdatedAt(nowMs, nowMs))
        assertEquals("5 分钟前", MemoryLogic.formatUpdatedAt(nowMs, nowMs - 5 * 60_000))
        assertEquals("29 分钟前", MemoryLogic.formatUpdatedAt(nowMs, nowMs - 29 * 60_000 - 59_000))
        // 整 30 分钟前是今天 09:30。
        assertEquals("今天 09:30", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 12, 4, 9, 30)))
    }

    @Test
    fun `updated time names today yesterday and the rest of this week`() {
        assertEquals("今天 08:05", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 12, 4, 8, 5)))
        assertEquals("昨天 23:59", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 12, 3, 23, 59)))
        assertEquals("周二 09:30", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 12, 1, 9, 30)))
        // 本周从周一起算：周一还算本周，周日不算。
        assertEquals("周一 18:00", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 11, 30, 18, 0)))
        assertEquals("11 月 29 日 18:00", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 11, 29, 18, 0)))
    }

    @Test
    fun `updated time falls back to a date with the year only across years`() {
        assertEquals("2 月 3 日 07:08", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 2, 3, 7, 8)))
        assertEquals("2025 年 12 月 31 日 07:08", MemoryLogic.formatUpdatedAt(nowMs, at(2025, 12, 31, 7, 8)))
    }
}
