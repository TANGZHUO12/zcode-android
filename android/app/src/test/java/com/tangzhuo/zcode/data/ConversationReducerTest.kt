package com.tangzhuo.zcode.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 会话投影的增量重放。规则见 `docs/协议/01-会话与任务协议.md` §5.5.3；
 * 最后一个用例把真实抓到的数据帧（`docs/协议/samples/`）从头回放一遍。
 */
class ConversationReducerTest {
    private fun row(id: Long, kind: String, vararg pairs: Pair<String, Any?>) =
        jsonObj("rowId" to id, "turnId" to "t1", "kind" to kind, *pairs)

    private fun snapshot(seq: Long = 0, vararg rows: JsonObject) = jsonObj(
        "sessionId" to "sess_1",
        "logEpoch" to "epoch-1",
        "seq" to seq,
        "revision" to 3,
        "control" to jsonObj("phase" to "running", "canStop" to true, "activeWorks" to emptyList<Any>(), "lastError" to null),
        "availability" to jsonObj("fork" to jsonObj("allowed" to true)),
        "config" to jsonObj("mode" to "build", "planEnabled" to false, "model" to "m1", "provider" to "p", "thought" to "low"),
        "meta" to jsonObj("title" to "标题"),
        "queue" to jsonObj("items" to emptyList<Any>(), "autoDrain" to true),
        "pendingInteractions" to emptyList<Any>(),
        "usage" to jsonObj("contextWindow" to jsonObj("usedTokens" to 10, "maxTokens" to 100)),
        "rows" to jsonObj("window" to rows.toList(), "totalCount" to rows.size, "firstRowId" to rows.firstOrNull()?.get("rowId")),
    )

    private fun reducerWith(vararg rows: JsonObject): ConversationReducer =
        ConversationReducer().apply { applySnapshot(snapshot(rows = rows)) }

    @Test
    fun `a snapshot becomes the initial model`() {
        val reducer = reducerWith(row(1, "userInput", "text" to "你好"), row(2, "assistantText", "text" to "收到", "state" to "complete"))
        val model = reducer.buildModel("sess_1")
        assertEquals(2, model.rows.size)
        assertEquals(1L, model.rows[0].rowId)
        assertEquals("running", model.phase)
        assertTrue(model.canStop)
        assertTrue(model.running)
        assertEquals("标题", model.title)
        assertEquals(3L, model.revision)
        assertEquals("epoch-1", reducer.logEpoch)
        assertEquals(0.1f, model.contextFraction)
        assertNull(model.pendingInteraction)
        assertEquals("startNow", model.inputRouting)
    }

    @Test
    fun `appended rows land at the end and upserts replace whole rows`() {
        val reducer = reducerWith(row(1, "userInput", "text" to "你好"))
        assertTrue(reducer.applyDeltas(0, 2, listOf(
            jsonObj("op" to "row.appended", "row" to row(2, "assistantText", "text" to "收", "state" to "streaming")),
            jsonObj("op" to "row.upserted", "row" to row(1, "userInput", "text" to "你好（已编辑）", "actions" to jsonObj("canEdit" to true))),
        )))
        assertEquals(listOf(1L, 2L), reducer.buildModel("sess_1").rows.map { it.rowId })
        assertEquals("你好（已编辑）", reducer.buildModel("sess_1").rows[0].text)
        assertEquals(2L, reducer.seq)
    }

    @Test
    fun `upserting a row outside the loaded window is ignored`() {
        val reducer = reducerWith(row(5, "userInput", "text" to "你好"))
        assertTrue(reducer.applyDeltas(0, 1, listOf(jsonObj("op" to "row.upserted", "row" to row(2, "assistantText", "text" to "更早的行")))))
        assertEquals(1, reducer.buildModel("sess_1").rows.size)
    }

    @Test
    fun `text deltas append to the named field`() {
        val reducer = reducerWith(
            row(1, "assistantText", "text" to "", "state" to "streaming"),
            row(2, "toolCall", "toolName" to "Bash", "inputText" to "", "output" to jsonObj("text" to "")),
            row(3, "subagent", "summaryText" to ""),
        )
        assertTrue(reducer.applyDeltas(0, 1, listOf(
            jsonObj("op" to "row.delta", "rowId" to 1, "path" to "text", "append" to "你"),
            jsonObj("op" to "row.delta", "rowId" to 1, "path" to "text", "append" to "好"),
            jsonObj("op" to "row.delta", "rowId" to 2, "path" to "inputText", "append" to "{\"command\":"),
            jsonObj("op" to "row.delta", "rowId" to 2, "path" to "output.text", "append" to "ok"),
            jsonObj("op" to "row.delta", "rowId" to 3, "path" to "summaryText", "append" to "查找中"),
            // 行不在窗口里、或者字段还没有出现：忽略，不算错误。
            jsonObj("op" to "row.delta", "rowId" to 9, "path" to "text", "append" to "x"),
            jsonObj("op" to "row.delta", "rowId" to 1, "path" to "output.text", "append" to "x"),
        )))
        val model = reducer.buildModel("sess_1")
        assertEquals("你好", model.rows[0].text)
        assertEquals("{\"command\":", model.rows[1].inputText)
        assertEquals("ok", model.rows[1].outputText)
        assertEquals("查找中", model.rows[2].summaryText)
    }

    @Test
    fun `a text delta with an unknown path asks for a snapshot`() {
        val reducer = reducerWith(row(1, "assistantText", "text" to ""))
        assertFalse(reducer.applyDeltas(0, 1, listOf(jsonObj("op" to "row.delta", "rowId" to 1, "path" to "title", "append" to "x"))))
    }

    @Test
    fun `state patches replace whole top level keys without deep merging`() {
        val reducer = reducerWith(row(1, "userInput", "text" to "你好"))
        assertTrue(reducer.applyDeltas(0, 1, listOf(
            jsonObj("op" to "state.updated", "patch" to jsonObj(
                "control" to jsonObj("phase" to "completedSuccess", "canStop" to false),
                "revision" to 4,
            )),
        )))
        val model = reducer.buildModel("sess_1")
        assertEquals("completedSuccess", model.phase)
        assertFalse(model.canStop)
        // control 被整体替换：旧 control 里的 lastError 不复存在；没被点名的键保持不变。
        assertNull(model.lastError)
        assertTrue(model.activeWorks.isEmpty())
        assertNotNull(model.availability)
        assertEquals(4L, model.revision)
        assertFalse(model.running)
    }

    @Test
    fun `a gap in sequence numbers is reported instead of applied`() {
        val reducer = reducerWith(row(1, "userInput", "text" to "你好"))
        assertFalse(reducer.applyDeltas(2, 3, listOf(jsonObj("op" to "row.appended", "row" to row(2, "assistantText")))))
        // 被拒之后本地状态原样保留，等重新拿到快照。
        assertEquals(0L, reducer.seq)
        assertEquals(1, reducer.buildModel("sess_1").rows.size)
    }

    @Test
    fun `deltas without a snapshot are rejected`() {
        val reducer = ConversationReducer()
        assertFalse(reducer.applyDeltas(0, 1, emptyList()))
        assertFalse(reducer.hasSnapshot)
    }

    @Test
    fun `removing rows truncates from the given row`() {
        val reducer = reducerWith(row(1, "userInput", "text" to "你好"), row(2, "assistantText", "text" to "a"), row(3, "userInput", "text" to "再来"), row(4, "assistantText", "text" to "b"))
        assertTrue(reducer.applyDeltas(0, 1, listOf(jsonObj("op" to "row.removed", "fromRowId" to 3))))
        assertEquals(listOf(1L, 2L), reducer.buildModel("sess_1").rows.map { it.rowId })
        // 截到比已加载窗口的第一行还靠前的位置：窗口清空。
        assertTrue(reducer.applyDeltas(1, 2, listOf(jsonObj("op" to "row.removed", "fromRowId" to 1))))
        assertEquals(0, reducer.buildModel("sess_1").rows.size)
    }

    @Test
    fun `unknown operations ask for a snapshot but negotiated notifications are ignored`() {
        val reducer = reducerWith(row(1, "userInput", "text" to "你好"))
        assertTrue(reducer.applyDeltas(0, 1, listOf(
            jsonObj("op" to "workflowRun.updated", "runId" to "r"),
            jsonObj("op" to "pluginUi.appToolCall", "x" to 1),
        )))
        assertFalse(reducer.applyDeltas(1, 2, listOf(jsonObj("op" to "something.new", "x" to 1))))
    }

    @Test
    fun `reset returns to the state before any snapshot`() {
        val reducer = reducerWith(row(1, "userInput"))
        reducer.reset()
        assertFalse(reducer.hasSnapshot)
        assertEquals("", reducer.logEpoch)
        assertEquals(0, reducer.buildModel("sess_1").rows.size)
    }

    /** 单元测试的工作目录是 android/app；向上找到项目根，再取真实样本。 */
    private fun sample(name: String): File {
        var dir: File? = File(System.getProperty("user.dir"))
        while (dir != null) {
            val file = File(dir, "docs/协议/samples/$name")
            if (file.isFile) return file
            dir = dir.parentFile
        }
        error("找不到样本 $name")
    }

    @Test
    fun `replaying the recorded tool call conversation gives the recorded end state`() {
        val recorded = Json.parseToJsonElement(sample("probe-2026-12-03T19-02-21-737Z.json").readText()).jsonObject
        val assembler = WireAssembler()
        val reducer = ConversationReducer()
        for (entry in recorded["frames"]!!.jsonArray) {
            val wire = entry.jsonObject["frame"]!!.jsonObject
            val assembled = assembler.accept(wire)
            assertNotNull("样本里的每一帧都应该能拼出来", assembled)
            val frame = assembled!!
            val payload = frame["payload"]!!.jsonObject
            when (payload["kind"]!!.jsonPrimitive.content) {
                "snapshot" -> reducer.applySnapshot(payload["snapshot"]!!.jsonObject)
                "deltas" -> {
                    val from = frame["fromSeq"]!!.jsonPrimitive.content.toLong()
                    val to = frame["toSeq"]!!.jsonPrimitive.content.toLong()
                    assertTrue("帧 $from→$to 应该连续", reducer.applyDeltas(from, to, payload["deltas"]!!.jsonArray.map { it.jsonObject }))
                }
            }
        }
        val model = reducer.buildModel(recorded["sessionId"]!!.jsonPrimitive.content)
        assertEquals(42L, reducer.seq)
        assertEquals(listOf(1L, 2L, 3L, 4L, 5L, 6L), model.rows.map { it.rowId })
        assertEquals(listOf("turnHeader", "userInput", "reasoning", "toolCall", "reasoning", "assistantText"), model.rows.map { it.kind })
        assertEquals("命令执行完成，输出里可以看到安卓的机器架构。", model.rows[5].text)
        assertEquals("completedSuccess", model.phase)
        assertFalse(model.running)
        val tool = model.rows[3]
        assertEquals("Bash", tool.toolName)
        assertEquals("success", tool.status)
        assertEquals("hello-from-android\n/data/data/com.tangzhuo.zcode/files/home", tool.outputText)
        assertTrue(model.rows[1].canEdit)
        assertFalse(model.rows[1].canRetry)
        assertTrue(model.rows[5].canFork)
        assertTrue(model.rows[5].canRetry)
        assertEquals("[tool] 请运行一下命令", model.title)
        assertEquals("p26-mock", model.provider)
        assertEquals(listOf("disabled", "enabled"), model.thoughtLevels)
    }
}
