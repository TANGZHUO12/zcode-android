package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.ProjectTreeStore.ApprovedDeletion
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonObject
import java.text.Collator
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 设置里「项目管理」「归档管理」的纯逻辑（上游 `project-sidebar/archive-view.ts`、`project-management-view.ts`、
 * `useArchiveManagement.ts` 里汇总预检的那一段）。两页的数据都来自同一份带已删除项的项目树。
 *
 * 和上游不一样的一处：没有远端设备。上游里「能在这里移除」只认 `hostId === "local"` 的项目（或带远端入口的），
 * 而独立服务器模式下项目的宿主是 `remote:server:…`，于是那一页的移除功能整页不可达（复选框全禁用、确认框永远打不开）。
 * 后端的移除和恢复都是好的，所以这里按「本服务端自己持有的项目就能移除」来判定（`docs/02`「项目管理和归档管理」）。
 */

private val collator: Collator = Collator.getInstance(Locale.SIMPLIFIED_CHINESE)
private val DAY = 86_400_000L

/** 空项目创建后的宽限期：刚建的项目还没来得及开会话，不算不再使用。 */
private const val EMPTY_GRACE_DAYS = 7L
private const val IDLE_DAYS = 90L

// ── 时间和数量的说法 ─────────────────────────────────────────────────────────

fun formatTimestamp(millis: Long?): String = millis?.let {
    DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").format(Instant.ofEpochMilli(it).atZone(ZoneId.systemDefault()))
} ?: ""

/** 相对时间：刚刚、几分钟前、几小时前、几天前、几周前、几个月前（上游用 Intl.RelativeTimeFormat，按单位取整）。 */
fun relativeTime(now: Long, then: Long?): String {
    if (then == null || then <= 0) return Zh.PROJECT_MANAGEMENT_NEVER
    val elapsed = (now - then).coerceAtLeast(0)
    fun ago(count: Long, text: String) = text.replace("{count}", count.toString())
    return when {
        elapsed < 60_000 -> Zh.COMMON_JUST_NOW
        elapsed < 3_600_000 -> ago(elapsed / 60_000, Zh.COMMON_MINUTES_AGO)
        elapsed < DAY -> ago(elapsed / 3_600_000, Zh.COMMON_HOURS_AGO)
        elapsed < 7 * DAY -> ago(elapsed / DAY, Texts.TIME_DAYS_AGO)
        elapsed < 30 * DAY -> ago(elapsed / (7 * DAY), Texts.TIME_WEEKS_AGO)
        else -> ago(elapsed / (30 * DAY), Texts.TIME_MONTHS_AGO)
    }
}

/** 「N 项」的说法：1 的时候上游用单独的 `<id>One` 词条，其余共用带 {count} 的那条。 */
fun countMessage(count: Int, many: String, one: String): String = if (count == 1) one else many.replace("{count}", count.toString())

// ── 归档管理 ─────────────────────────────────────────────────────────────────

enum class ArchiveSort { Updated, Created }

/** 一组已归档的会话：同一个项目（或没归到项目下的）放一组。 */
class ArchiveGroup(val key: String, val projectId: String?, val project: JsonObject?, val tasks: List<JsonObject>)

/** 去重和「这条还在不在树里」都靠它：宿主 + 工作区 + 任务 ID。 */
fun archiveTaskKey(task: JsonObject): String =
    "[${task.str("hostId")},${task.str("workspaceIdentity")?.trim()?.takeIf { it.isNotEmpty() } ?: task.str("workspacePath")},${task.str("taskId")}]"

private fun groupKey(hostId: String?, id: String?) = "[${hostId},${id}]"

/**
 * 已归档的会话按项目分组。[query] 只搜标题；[project] 是项目筛选（null 或 "all" 是全部）；排序都是新的在前。
 * 同一个目录可以属于好几个项目，所以不能按目录合并。
 */
fun buildArchiveGroups(tree: JsonObject, query: String = "", sort: ArchiveSort = ArchiveSort.Updated, project: String? = null): List<ArchiveGroup> {
    val keyword = query.trim().lowercase()
    val projects = tree.objects("projects").associateBy { groupKey(it.str("hostId"), it.str("id")) }
    val buckets = LinkedHashMap<String, MutableList<JsonObject>>()
    for (task in tree.objects("tasks")) {
        if (!task.bool("archived", false)) continue
        if (keyword.isNotEmpty() && !task.str("title").orEmpty().lowercase().contains(keyword)) continue
        val key = groupKey(task.str("hostId"), task.str("projectId"))
        if (project != null && project != "all" && key != project) continue
        buckets.getOrPut(key) { mutableListOf() }.add(task)
    }
    val time = if (sort == ArchiveSort.Created) "createdAt" else "updatedAt"
    return buckets.map { (key, tasks) ->
        val projectId = tasks.first().str("projectId")
        ArchiveGroup(key, projectId, projects[key], tasks.sortedWith(compareByDescending<JsonObject> { it.long(time) ?: 0 }.thenBy { archiveTaskKey(it) }))
    }
}

/** 项目筛选的下拉选项：有归档会话的项目，加上还没有归档会话的未移除项目（不随搜索或最后一次取消归档消失）。 */
fun buildArchiveProjectOptions(tree: JsonObject): List<ArchiveGroup> {
    val byKey = buildArchiveGroups(tree).associateByTo(LinkedHashMap()) { it.key }
    for (project in tree.objects("projects")) {
        val key = groupKey(project.str("hostId"), project.str("id"))
        if (!project.bool("deleted", false)) byKey.getOrPut(key) { ArchiveGroup(key, project.str("id"), project, emptyList()) }
    }
    return byKey.values.toList()
}

/** 组名：项目名（已移除的加上「 · 已移除」）；没归到项目下是「未归类」，项目找不到了是「已移除项目」。 */
fun archiveGroupName(group: ArchiveGroup): String {
    val project = group.project ?: return if (group.projectId == null) Zh.ARCHIVES_UNCLASSIFIED else Zh.ARCHIVES_REMOVED_PROJECT
    val name = project.str("name")?.takeIf { it.isNotBlank() } ?: Zh.ARCHIVES_REMOVED_PROJECT
    return if (project.bool("deleted", false)) "$name · ${Zh.ARCHIVES_REMOVED}" else name
}

/** 永久删除之前预检的汇总（上游 useArchiveManagement 里 willDelete / retained / blocked 三个列表）。 */
class DeletionPreview(val total: Int) {
    val approved = mutableListOf<ApprovedDeletion>()
    val willDelete = mutableListOf<String>()
    val retained = mutableListOf<String>()
    val blocked = mutableListOf<String>()

    /** 已检查完的个数（一批一批往前走）。 */
    var completed = 0
        private set

    fun accept(task: JsonObject, preview: JsonObject) {
        val title = task.str("title")?.takeIf { it.isNotBlank() } ?: task.str("taskId").orEmpty()
        val reason = preview.str("blockedReason")
        if (reason != null) {
            blocked += "$title — ${deletionReason(reason)}"
            return
        }
        val revision = preview.str("revision") ?: return
        approved += ApprovedDeletion(task, revision)
        willDelete += Zh.ARCHIVES_DELETE_ITEM.replace("{title}", title).replace("{children}", ((preview.objects("sessionIds").size) - 1).coerceAtLeast(0).toString())
            .replace("{files}", (preview.long("deletedFiles") ?: 0L).toString())
        for (fork in preview.objects("forks")) retained += Zh.ARCHIVES_KEEP_FORK.replace("{title}", fork.str("title")?.takeIf { it.isNotBlank() } ?: fork.str("sessionId").orEmpty())
        for (file in preview.objects("retainedArtifacts")) {
            val referrers = file.objects("referrers").joinToString(", ") { it.str("title")?.takeIf(String::isNotBlank) ?: it.str("sessionId").orEmpty() }
            retained += Zh.ARCHIVES_KEEP_ATTACHMENT.replace("{name}", file.str("fileName").orEmpty()).replace("{referrers}", referrers.ifEmpty { Zh.ARCHIVES_PREVIOUS_REFERENCE })
        }
        if (preview.bool("incomplete") == true) willDelete += Zh.ARCHIVES_RESUME_DELETION.replace("{title}", title)
    }

    fun fail(task: JsonObject) {
        val title = task.str("title")?.takeIf { it.isNotBlank() } ?: task.str("taskId").orEmpty()
        blocked += "$title — ${Zh.ARCHIVES_REASON_UNAVAILABLE}"
    }

    fun advance(count: Int) {
        completed += count
    }
}

/** 预检给出的「为什么挡下」的说法（上游只认五个原因，别的都按「无法安全检查」说）。 */
fun deletionReason(reason: String?): String = when (reason) {
    "running" -> Zh.ARCHIVES_REASON_RUNNING
    "in-use" -> Zh.ARCHIVES_REASON_IN_USE
    "not-found" -> Zh.ARCHIVES_REASON_NOT_FOUND
    "not-archived" -> Zh.ARCHIVES_REASON_NOT_ARCHIVED
    "changed" -> Zh.ARCHIVES_REASON_CHANGED
    else -> Zh.ARCHIVES_REASON_UNAVAILABLE
}

// ── 项目管理 ─────────────────────────────────────────────────────────────────

/** 一个项目疑似不再使用的原因。 */
enum class ProjectUnusedReason { Missing, Empty, Idle }

enum class ProjectFilter { All, Unused }

enum class ProjectSort { LastActive, Name, Sessions }

/** 项目管理列表里的一行。 */
class ProjectRow(
    val project: JsonObject,
    /** 这个项目下的会话数；项目刚建、还没有会话是 0。 */
    val sessions: Int,
    val lastActiveAt: Long?,
    val reason: ProjectUnusedReason? = null,
    val idleMonths: Int = 0,
) {
    val id: String get() = project.str("id").orEmpty()
    val name: String get() = project.str("name").orEmpty()
    val removable: Boolean get() = !project.bool("legacySingleRoot", false)
    val pinned: Boolean get() = project.bool("pinned", false)
    val primaryRoot: String? get() = project.objects("roots").firstOrNull { it.bool("isPrimary", false) }?.str("rootPath") ?: project.objects("roots").firstOrNull()?.str("rootPath")
}

/** 独立服务器模式下项目都是本服务端自己持有的（宿主是 `remote:server:…`）；只排除早期那种单个目录写死的旧项目。 */
private fun isOwnedHere(project: JsonObject): Boolean = project.str("hostId").orEmpty().let { it == "local" || it.startsWith("remote:server:") }

/**
 * 每个项目的会话数和最近活动（树里的全部会话，含已归档的），顺便标出疑似不再使用的。
 * 「疑似不再使用」只针对能移除的、没置顶的（置顶说明用户明确要留着）。
 */
fun buildProjectRows(tree: JsonObject, now: Long): List<ProjectRow> {
    val stats = LinkedHashMap<String, Pair<Int, Long?>>()
    for (task in tree.objects("tasks")) {
        val projectId = task.str("projectId") ?: continue
        val (count, last) = stats[projectId] ?: (0 to null)
        stats[projectId] = (count + 1) to maxOf(last ?: 0L, task.long("updatedAt") ?: 0L).takeIf { it > 0 }
    }
    return tree.objects("projects").filter { !it.bool("deleted", false) }.map { project ->
        val (sessions, lastActiveAt) = stats[project.str("id").orEmpty()] ?: (0 to null)
        var row = ProjectRow(project, sessions, lastActiveAt)
        if (row.removable && !row.pinned) {
            val createdAt = project.long("createdAt") ?: 0L
            val reason = when {
                project.str("primaryRootStatus") == "missing" -> ProjectUnusedReason.Missing
                sessions == 0 && createdAt > 0 && now - createdAt > EMPTY_GRACE_DAYS * DAY -> ProjectUnusedReason.Empty
                else -> {
                    val idleDays = (now - (lastActiveAt ?: now)) / DAY
                    if (idleDays > IDLE_DAYS) ProjectUnusedReason.Idle else null
                }
            }
            if (reason != null) row = ProjectRow(project, sessions, lastActiveAt, reason, ((now - (lastActiveAt ?: now)) / DAY / 30).toInt())
        }
        row
    }
}

/** 按关键词（名字或任一目录）、筛选、排序挑出要显示的行。 */
fun selectProjectRows(rows: List<ProjectRow>, query: String, filter: ProjectFilter, sort: ProjectSort): List<ProjectRow> {
    val keyword = query.trim().lowercase()
    val byName = compareBy<ProjectRow, String>(collator) { it.name }.thenBy { it.id }
    return rows
        .filter { filter == ProjectFilter.All || it.reason != null }
        .filter { keyword.isEmpty() || it.name.lowercase().contains(keyword) || it.project.objects("roots").any { dir -> dir.str("rootPath").orEmpty().lowercase().contains(keyword) } }
        .sortedWith(
            when (sort) {
                ProjectSort.Sessions -> compareByDescending<ProjectRow> { it.sessions }.then(byName)
                ProjectSort.LastActive -> compareByDescending<ProjectRow> { it.lastActiveAt ?: -1L }.then(byName)
                ProjectSort.Name -> byName
            },
        )
}

data class UnusedSummary(val missing: Int, val empty: Int, val idle: Int) {
    val total: Int get() = missing + empty + idle
}

fun summarizeUnused(rows: List<ProjectRow>): UnusedSummary {
    fun count(reason: ProjectUnusedReason) = rows.count { it.reason == reason }
    return UnusedSummary(count(ProjectUnusedReason.Missing), count(ProjectUnusedReason.Empty), count(ProjectUnusedReason.Idle))
}

/** 已移除的项目（本服务端持有的软删除项目），最近移除的在前。 */
fun selectRemovedProjects(tree: JsonObject): List<JsonObject> =
    tree.objects("projects").filter { it.bool("deleted", false) && isOwnedHere(it) && !it.bool("legacySingleRoot", false) }
        .sortedWith(compareByDescending<JsonObject> { it.long("updatedAt") ?: 0L }.thenBy(collator) { it.str("id").orEmpty() })

/** 「N 个会话」的说法。 */
fun sessionsLabel(count: Int): String = countMessage(count, Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT, Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT_ONE)

/** 疑似原因标签的文字。 */
fun unusedReasonLabel(row: ProjectRow): String? = when (row.reason) {
    ProjectUnusedReason.Missing -> Zh.PROJECT_MANAGEMENT_REASON_MISSING
    ProjectUnusedReason.Empty -> Zh.PROJECT_MANAGEMENT_REASON_EMPTY
    ProjectUnusedReason.Idle -> Zh.PROJECT_MANAGEMENT_REASON_IDLE.replace("{months}", row.idleMonths.coerceAtLeast(1).toString())
    null -> null
}
