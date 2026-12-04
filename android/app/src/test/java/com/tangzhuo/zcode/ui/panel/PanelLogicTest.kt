package com.tangzhuo.zcode.ui.panel

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 面板里的纯逻辑：树图的排布、文件树该显示哪些行、这一轮的文件活动怎么从工具调用里算。 */
class PanelLogicTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private fun row(text: String): ConversationRow = ConversationRow(json(text))

    // ── 树图的排布 ──────────────────────────────────────────────────────────────

    @Test
    fun `the treemap fills the area without gaps or overlaps and keeps the input order`() {
        val weights = listOf(50.0, 30.0, 15.0, 5.0)
        val boxes = squarifyLayout(weights, TreeMapBox(10f, 20f, 200f, 100f))
        assertEquals(weights.size, boxes.size)
        assertEquals(20_000f, boxes.sumOf { it.area.toDouble() }.toFloat(), 1f)
        for (box in boxes) {
            assertTrue(box.left >= 10f - 0.01f && box.top >= 20f - 0.01f)
            assertTrue(box.left + box.width <= 210f + 0.01f && box.top + box.height <= 120f + 0.01f)
        }
        for (i in boxes.indices) for (j in i + 1 until boxes.size) {
            val (a, b) = boxes[i] to boxes[j]
            val overlaps = a.left < b.left + b.width - 0.01f && b.left < a.left + a.width - 0.01f && a.top < b.top + b.height - 0.01f && b.top < a.top + a.height - 0.01f
            assertTrue("方块 $i 和 $j 重叠了", !overlaps)
        }
        // 面积和权重成正比：最大的一块差不多是最小一块的十倍。
        val areas = boxes.map { it.area }
        assertEquals(10f, areas[0] / areas[3], 0.5f)
    }

    @Test
    fun `the treemap gives zero weight entries no space and survives odd input`() {
        val boxes = squarifyLayout(listOf(0.0, -1.0, 8.0, 0.0), TreeMapBox(0f, 0f, 100f, 50f))
        assertEquals(0f, boxes[0].width, 0f)
        assertEquals(0f, boxes[1].height, 0f)
        assertEquals(5_000f, boxes[2].area, 0.5f)
        assertEquals(0f, boxes[3].width, 0f)
        assertTrue(squarifyLayout(emptyList(), TreeMapBox(0f, 0f, 10f, 10f)).isEmpty())
        // 区域是扁的、全是 0：都不崩。
        squarifyLayout(listOf(0.0, 0.0), TreeMapBox(0f, 0f, 0f, 10f))
        squarifyLayout(listOf(3.0, 3.0), TreeMapBox(0f, 0f, 10f, 0f))
    }

    // ── 文件树的行 ─────────────────────────────────────────────────────────────

    private fun node(name: String, dir: Boolean) = FileNode(json("""{"name": "$name", "path": "/w/$name", "type": "${if (dir) "directory" else "file"}"}"""))

    @Test
    fun `the file tree only walks into expanded folders and searching looks in every loaded folder`() {
        val tree = mapOf(
            "/w" to listOf(node("src", true), node("a.ts", false)),
            "/w/src" to listOf(node("b.ts", false), node("lib", true)),
            "/w/lib" to listOf(node("c.ts", false)),
        )
        val names = { rows: List<Pair<FileNode, Int>> -> rows.map { it.first.name } }
        // 都收着：只有根下面那两项。
        assertEquals(listOf("src", "a.ts"), names(fileTreeRows("/w", { tree[it] }, emptySet(), "")))
        // 展开 src：它的孩子缩进一级，没展开的 lib 不往里走。
        val expanded = fileTreeRows("/w", { tree[it] }, setOf("/w/src"), "")
        assertEquals(listOf("src", "b.ts", "lib", "a.ts"), names(expanded))
        assertEquals(listOf(0, 1, 1, 0), expanded.map { it.second })
        // 搜索：已经读出来的目录里按名字找，大小写不分，收着的目录里的也找得到。
        assertEquals(listOf("a.ts", "b.ts", "c.ts"), names(fileTreeRows("/w", { tree[it] }, emptySet(), "T")))
        assertTrue(fileTreeRows("/w", { tree[it] }, emptySet(), "zzz").isEmpty())
        assertTrue(fileTreeRows("/w", { null }, emptySet(), "").isEmpty())
    }

    // ── 这一路的文件活动 ───────────────────────────────────────────────────────

    /** 一行工具调用：[input] 是输入里除路径以外的字段（不带两边的花括号），[display] 是输出里的 display。 */
    private fun call(tool: String, path: String?, status: String = "success", input: String = "", display: String = ""): ConversationRow {
        val fields = listOfNotNull(path?.let { """"file_path": "$path"""" }, input.takeIf { it.isNotBlank() })
        val output = if (display.isBlank()) "" else ", \"output\": {$display}"
        return row("""{"kind": "toolCall", "toolName": "$tool", "status": "$status", "input": {${fields.joinToString(",")}}$output}""")
    }

    private fun turn(vararg rows: ConversationRow): List<ConversationRow> = listOf(row("""{"kind": "turnHeader", "turnId": "t2"}""")) + rows + listOf(row("""{"kind": "assistantText", "turnId": "t2", "text": "done"}"""))

    @Test
    fun `file activity is added up per file and its kind is the last change`() {
        val rows = turn(
            call("Read", "/w/a.ts"),
            call("Edit", "/w/a.ts", input = """"old_string": "x", "new_string": "y"""", display = """"display": {"kind": "file_diff", "additions": 2, "deletions": 1}"""),
            call("Write", "/w/b.ts", input = """"content": "one\ntwo\n""""),
            call("Grep", "/w/src"),
            call("Bash", null, input = """"command": "ls""""),
            call("Read", null, status = "running"),
        )
        val data = buildTreemapData(rows, "/w")
        assertEquals(1, data.runningWithoutPath)
        // a.ts 的 2 行新增（工具带了 diff）加 b.ts 新建的两行。
        assertEquals(4, data.added)
        assertEquals(1, data.removed)
        assertEquals(2, data.views)
        assertTrue(data.live)
        val a = data.files.first { it.path == "a.ts" }
        assertEquals(FileChange.MODIFIED, a.kind)
        assertEquals(2 to 1, a.added to a.removed)
        assertEquals(1, a.views)
        // 没带 diff 的新建文件：内容的行数都算新增。
        val b = data.files.first { it.path == "b.ts" }
        assertEquals(FileChange.WRITTEN, b.kind)
        assertEquals(2, b.added)
        // 目录也算一个条目，只看过。
        assertEquals(FileChange.VIEWED, data.files.first { it.path == "src" }.kind)
        // 权重：有增删的至少 14，只看过的是 6；按权重从大到小排。
        assertEquals(listOf(14.0, 14.0, 6.0), data.files.map { it.weight })
    }

    @Test
    fun `only the last turn counts and a turn without file work is empty`() {
        val older = row("""{"kind": "turnHeader", "turnId": "t1"}""")
        val oldCall = row("""{"kind": "toolCall", "turnId": "t1", "toolName": "Write", "status": "success", "input": {"file_path": "/w/old.ts", "content": "a"}}""")
        val latest = row("""{"kind": "turnHeader", "turnId": "t2"}""")
        val newCall = row("""{"kind": "toolCall", "turnId": "t2", "toolName": "Read", "status": "success", "input": {"file_path": "/w/new.ts"}}""")
        val rows = listOf(older, oldCall, latest, newCall)
        assertEquals(listOf("t2"), lastTurnRows(rows).map { it.turnId })
        val data = buildTreemapData(lastTurnRows(rows), "/w")
        assertEquals(listOf("new.ts"), data.files.map { it.path })
        assertTrue(lastTurnRows(listOf(oldCall)).isEmpty())
        assertEquals(TreemapData.EMPTY.files, buildTreemapData(emptyList(), "/w").files)
    }

    @Test
    fun `line changes are counted against what the two texts have in common`() {
        assertEquals(0 to 0, lineChanges("a\nb", "a\nb"))
        assertEquals(2 to 1, lineChanges("a\nb\nc", "a\nc\nd\ne"))
        assertEquals(3 to 0, lineChanges("", "x\ny\nz"))
        assertEquals(0 to 2, lineChanges("x\ny", ""))
        // 工具没带 diff 时的估法：修改按新旧文本比，删除算一行。
        val edit = call("Edit", "/w/c.ts", input = """"old_string": "keep\nold", "new_string": "keep\nnew\nmore"""")
        val data = buildTreemapData(listOf(edit), "/w")
        assertEquals(2 to 1, data.added to data.removed)
        assertEquals(FileChange.MODIFIED, data.files.single().kind)
        val removed = buildTreemapData(listOf(call("rm", "/w/d.ts")), "/w")
        assertEquals(FileChange.DELETED, removed.files.single().kind)
        assertEquals(0 to 1, removed.added to removed.removed)
    }

    @Test
    fun `paths are shown relative to the workspace`() {
        assertEquals("src/a.ts", relativePath("/w/src/a.ts", "/w/"))
        assertEquals("w/x.ts", relativePath("/w/x.ts", "/other"))
        assertEquals("y.ts", relativePath("./y.ts", "/w"))
        assertEquals(Zh.TREEMAPPING_CHANGE_WRITTEN, FileChange.WRITTEN.label)
    }
}
