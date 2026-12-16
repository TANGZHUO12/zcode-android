package com.tangzhuo.zcode.ui.panel

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonObject

/**
 * Treemapping 面板的纯逻辑（对照上游 `lib/treemappingActivity.ts` 和 `TreemappingPane.tsx`）：
 * 从当前这一轮的工具调用里算出每个文件被怎么动过。规格见 `docs/design/Treemapping面板-实现规格.md`。
 */

/** 一个文件在这一轮里的变化。[label] 每次现取：词条按当前语言取值，写在构造参数里只会在类加载时取一次，切了语言就不变。 */
enum class FileChange {
    WRITTEN, MODIFIED, DELETED, VIEWED;

    val label: String
        get() = when (this) {
            WRITTEN -> Zh.TREEMAPPING_CHANGE_WRITTEN
            MODIFIED -> Zh.TREEMAPPING_CHANGE_MODIFIED
            DELETED -> Zh.TREEMAPPING_CHANGE_DELETED
            VIEWED -> Zh.TREEMAPPING_CHANGE_VIEWED
        }
}

class FileActivity(val path: String, val kind: FileChange, val added: Int, val removed: Int, val views: Int, val pending: Boolean) {
    /** 方块的面积意图（照上游）：有增删就是增删行数（至少 14）；只是看过的文件是 6。 */
    val weight: Double
        get() = if (added + removed > 0) maxOf(added + removed, MIN_CHANGE_WEIGHT).toDouble() else if (kind == FileChange.VIEWED) VIEWED_ONLY_WEIGHT.toDouble() else MIN_CHANGE_WEIGHT.toDouble()
}

class TreemapData(val files: List<FileActivity>, val runningWithoutPath: Int) {
    val added: Int get() = files.sumOf { it.added }
    val removed: Int get() = files.sumOf { it.removed }
    val views: Int get() = files.sumOf { it.views }
    /** 还有工具调用在跑：头部标「Live」。 */
    val live: Boolean get() = files.any { it.pending } || runningWithoutPath > 0

    companion object {
        val EMPTY = TreemapData(emptyList(), 0)
    }
}

private const val VIEWED_ONLY_WEIGHT = 6
private const val MIN_CHANGE_WEIGHT = 14

/** 工具的一次调用对文件做了什么。 */
internal enum class Action { VIEW, WRITE, MODIFY, DELETE }

/** 工具名到动作（上游按文件的改动摘要判，这里按工具名判，手机上拿不到那份摘要的逐个条目）。Bash 这类看不出动了哪个文件的不算。 */
internal fun actionOf(toolName: String?): Action? {
    val name = toolName?.trim()?.lowercase() ?: return null
    return when {
        name.isEmpty() -> null
        listOf("write").any { name == it } -> Action.WRITE
        listOf("edit", "multiedit", "notebookedit", "patch", "str_replace_editor").any { name == it } -> Action.MODIFY
        listOf("delete", "remove", "rm", "unlink").any { name.endsWith(it) } -> Action.DELETE
        listOf("read", "grep", "glob", "view", "search", "ls", "cat", "find", "notebookread").any { name.contains(it) } -> Action.VIEW
        else -> null
    }
}

/** 工具输入里放路径的键（顺序照上游）。 */
private val PATH_KEYS = listOf("file_path", "path", "filePath", "notebook_path", "filename")

/** 正在跑、还没出结果的调用（v4 的行状态）。 */
private val RUNNING_STATUSES = setOf("inputStreaming", "pendingApproval", "running")

/**
 * 从这一轮的工具调用行算出每个文件的活动。[workspacePath] 用来把绝对路径变成相对的；[rows] 是这一轮里的行。
 * 一个文件被改了几次就累加增删行；它的种类看最后一次不是「查看」的动作，只有查看就是「仅查看」。
 */
fun buildTreemapData(rows: List<ConversationRow>, workspacePath: String): TreemapData {
    // 路径 → 各项累计
    val order = mutableListOf<String>()
    val actions = LinkedHashMap<String, MutableList<Pair<Action, Int>>>() // 动作、事件序号
    val added = HashMap<String, Int>()
    val removed = HashMap<String, Int>()
    val views = HashMap<String, Int>()
    val pending = HashSet<String>()
    var runningWithoutPath = 0
    var sequence = 0
    for (row in rows) {
        if (row.kind != "toolCall") continue
        val action = actionOf(row.toolName) ?: continue
        val input = row.json["input"] as? JsonObject
        val path = PATH_KEYS.firstNotNullOfOrNull { key -> input?.str(key)?.trim()?.takeIf { it.isNotEmpty() && !it.contains('\n') } }
        val running = row.status in RUNNING_STATUSES
        if (path == null) {
            if (running) runningWithoutPath++
            continue
        }
        if (actions.putIfAbsent(path, mutableListOf()) == null) order += path
        actions.getValue(path) += action to sequence++
        if (running) pending += path
        if (action == Action.VIEW) {
            views[path] = (views[path] ?: 0) + 1
            continue
        }
        val (add, del) = changeCounts(row, action)
        added[path] = (added[path] ?: 0) + add
        removed[path] = (removed[path] ?: 0) + del
    }
    val files = order.map { path ->
        val last = actions.getValue(path).filter { it.first != Action.VIEW }.maxByOrNull { it.second }?.first
        val kind = when {
            last == Action.WRITE -> FileChange.WRITTEN
            last == Action.MODIFY -> FileChange.MODIFIED
            last == Action.DELETE -> FileChange.DELETED
            else -> FileChange.VIEWED
        }
        FileActivity(relativePath(path, workspacePath), kind, added[path] ?: 0, removed[path] ?: 0, views[path] ?: 0, path in pending)
    }
    return TreemapData(files.sortedByDescending { it.weight }, runningWithoutPath)
}

/** 这一轮的行：最后一个 turnHeader 之后的那些；还没有 turnHeader 的草稿状态就什么都算不上。 */
fun lastTurnRows(rows: List<ConversationRow>): List<ConversationRow> {
    val header = rows.lastOrNull { it.kind == "turnHeader" } ?: return emptyList()
    val turnId = header.turnId
    val start = rows.indexOf(header)
    return rows.drop(start + 1).filter { turnId == null || it.turnId == turnId }
}

/**
 * 一次写操作的增删行数：工具输出里带了 diff（`output.display`，kind 是 `file_diff`）就用它；
 * 没带就估——新建的文件整个算新增（内容的行数），修改按新旧文本逐行比，删除算 1。
 */
private fun changeCounts(row: ConversationRow, action: Action): Pair<Int, Int> {
    val display = row.json.sub("output")?.sub("display")
    if (display?.str("kind") == "file_diff") {
        val add = display.str("additions")?.toIntOrNull()
        val del = display.str("deletions")?.toIntOrNull()
        if (add != null || del != null) return (add ?: 0).coerceAtLeast(0) to (del ?: 0).coerceAtLeast(0)
    }
    val input = row.json["input"] as? JsonObject
    return when (action) {
        Action.WRITE -> lineCount(input?.str("content")) to 0
        Action.MODIFY -> lineChanges(input?.str("old_string").orEmpty(), input?.str("new_string").orEmpty())
        Action.DELETE -> 0 to 1
        Action.VIEW -> 0 to 0
    }
}

private fun lineCount(text: String?): Int {
    if (text.isNullOrEmpty()) return 0
    val lines = text.lineSequence().count()
    return if (text.endsWith("\n")) lines - 1 else lines
}

/** 新旧文本逐行比：不在公共部分里的新行算新增、旧行算删除（最长公共子序列）。行数很小，直接算。 */
internal fun lineChanges(old: String, new: String): Pair<Int, Int> {
    // 空文本是零行（lines() 会把空串算成一行）。
    val a = if (old.isEmpty()) emptyList() else old.lines()
    val b = if (new.isEmpty()) emptyList() else new.lines()
    val common = LongArray(a.size + 1)
    for (i in 1..b.size) {
        var previous = 0L
        for (j in 1..a.size) {
            val up = common[j]
            common[j] = if (b[i - 1] == a[j - 1]) previous + 1 else maxOf(common[j], common[j - 1])
            previous = up
        }
    }
    val kept = common[a.size].toInt()
    return (b.size - kept) to (a.size - kept)
}

/** 绝对路径去掉工作区前缀；不是绝对路径就去掉开头的「./」。 */
internal fun relativePath(path: String, workspacePath: String): String {
    val base = workspacePath.trimEnd('/')
    val trimmed = path.replace('\\', '/')
    return when {
        base.isNotEmpty() && trimmed.startsWith("$base/") -> trimmed.removePrefix("$base/")
        trimmed.startsWith("/") -> trimmed.trimStart('/')
        else -> trimmed.removePrefix("./")
    }
}
