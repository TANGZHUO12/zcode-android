package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * 设置里「记忆」一页的纯逻辑：记忆文件的时间文案、工作区目录怎么换成项目名、搜索过滤。
 * 对照上游 `settings/memoryUpdatedAt.ts` 和 `MemorySettingsSection.tsx` 的 `displayWorkspaces`。
 */
object MemoryLogic {
    private const val MINUTE_MS = 60_000L

    /** 不满这个分钟数显示「N 分钟前」，再往上就显示时刻。 */
    private const val RELATIVE_MINUTES_LIMIT = 30

    private val NON_SLUG = Regex("[^a-z0-9._-]+")
    private val EDGE_DASHES = Regex("^-+|-+$")

    /** 目录名的规范化（上游 normalizeWorkspaceDisplayName）：小写，其余连续的字符换成「-」，去掉首尾的「-」，截到 48 个字符；空的是 "project"。 */
    fun workspaceSlug(value: String): String =
        value.lowercase().replace(NON_SLUG, "-").replace(EDGE_DASHES, "").take(48).ifEmpty { "project" }

    /**
     * 把目录里的工作区按用户的项目来显示：名字对得上项目的换成项目名，并按项目的先后排序；
     * 对不上的保持目录给的顺序，排在后面。两个项目的名字规范化之后一样（分不清是哪一个）就都不换。
     */
    fun displayWorkspaces(workspaces: List<JsonObject>, projectNames: List<String>): List<JsonObject> {
        val names = projectNames.map(String::trim)
        val displayNameBySlug = HashMap<String, String>()
        val ambiguous = HashSet<String>()
        for (name in names) {
            val slug = workspaceSlug(name)
            if (name.isEmpty() || ambiguous.contains(slug)) continue
            val existing = displayNameBySlug[slug]
            if (existing != null && existing != name) {
                displayNameBySlug.remove(slug)
                ambiguous += slug
                continue
            }
            displayNameBySlug[slug] = name
        }
        val orderBySlug = HashMap<String, Int>()
        names.forEachIndexed { index, name -> orderBySlug.putIfAbsent(workspaceSlug(name), index) }
        return workspaces
            .mapIndexed { index, workspace ->
                val slug = workspaceSlug(workspace.str("label").orEmpty())
                val displayName = displayNameBySlug[slug]
                val shown = if (displayName != null) JsonObject(workspace + ("label" to JsonPrimitive(displayName))) else workspace
                Entry(order = orderBySlug[slug] ?: Int.MAX_VALUE, catalogIndex = index, workspace = shown)
            }
            .sortedWith(compareBy({ it.order }, { it.catalogIndex }))
            .map { it.workspace }
    }

    private class Entry(val order: Int, val catalogIndex: Int, val workspace: JsonObject)

    /** 按文件名搜记忆文件：关键词两头的空白去掉，不分大小写。 */
    fun filterFiles(files: List<JsonObject>, query: String): List<JsonObject> {
        val keyword = query.trim().lowercase()
        if (keyword.isEmpty()) return files
        return files.filter { (it.str("name") ?: "").lowercase().contains(keyword) }
    }

    /**
     * 记忆文件「什么时候更新的」（上游 formatMemoryUpdatedAt）：不满一分钟「刚刚」；不满 30 分钟「N 分钟前」；
     * 今天「今天 HH:mm」、昨天「昨天 HH:mm」、本周「周X HH:mm」，再往前是「M 月 D 日 HH:mm」（跨年带年份）。
     * 都按本机时区算。
     */
    fun formatUpdatedAt(now: Long, updatedAt: Long): String {
        val elapsed = now - updatedAt
        if (elapsed < MINUTE_MS) return Zh.SETTINGS_MEMORY_VIEWER_UPDATED_JUST_NOW
        val minutes = elapsed / MINUTE_MS
        if (minutes < RELATIVE_MINUTES_LIMIT) return Zh.SETTINGS_MEMORY_VIEWER_UPDATED_MINUTES_AGO.replace("{count}", minutes.toString())

        val zone = ZoneId.systemDefault()
        val nowDate = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        val updated = Instant.ofEpochMilli(updatedAt).atZone(zone)
        val updatedDate = updated.toLocalDate()
        val time = String.format(Locale.ROOT, "%02d:%02d", updated.hour, updated.minute)
        // 本周从周一起算。
        val weekStart = nowDate.minusDays((nowDate.dayOfWeek.value - 1).toLong())
        val weekday = Zh.SETTINGS_MEMORY_VIEWER_UPDATED_WEEKDAY_ZH.replace("{weekday}", "日一二三四五六"[updated.dayOfWeek.value % 7].toString())
        when {
            updatedDate == nowDate -> return Zh.SETTINGS_MEMORY_VIEWER_UPDATED_TODAY.replace("{time}", time)
            updatedDate == nowDate.minusDays(1) -> return Zh.SETTINGS_MEMORY_VIEWER_UPDATED_YESTERDAY.replace("{time}", time)
            !updatedDate.isBefore(weekStart) -> return Zh.SETTINGS_MEMORY_VIEWER_UPDATED_WEEKDAY.replace("{weekday}", weekday).replace("{time}", time)
        }
        val date = if (updated.year == nowDate.year) {
            Zh.SETTINGS_MEMORY_VIEWER_UPDATED_DATE_MONTH_DAY
        } else {
            Zh.SETTINGS_MEMORY_VIEWER_UPDATED_DATE_YEAR_MONTH_DAY.replace("{year}", updated.year.toString())
        }
        return Zh.SETTINGS_MEMORY_VIEWER_UPDATED_DATE
            .replace("{date}", date.replace("{month}", updated.monthValue.toString()).replace("{day}", updated.dayOfMonth.toString()))
            .replace("{time}", time)
    }
}
