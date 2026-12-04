package com.tangzhuo.zcode.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 往前插历史（A7）和任务实时状态的归约（A8）。 */
class HistoryAndIndexTest {
    private fun row(id: Long, kind: String = "assistantText") = jsonObj("rowId" to id, "turnId" to "t", "kind" to kind, "text" to "行$id")

    private fun snapshot(firstRowId: Long?, vararg rows: JsonObject) = jsonObj(
        "sessionId" to "s", "logEpoch" to "e1", "seq" to 10, "revision" to 1,
        "control" to jsonObj("phase" to "completedSuccess"),
        "rows" to jsonObj("window" to rows.toList(), "totalCount" to 10, "firstRowId" to firstRowId),
    )

    @Test
    fun `a snapshot that already reaches the first row is at the top`() {
        val reducer = ConversationReducer().apply { applySnapshot(snapshot(1, row(1), row(2))) }
        assertTrue(reducer.buildModel("s").atTop)
    }

    @Test
    fun `a tail window is not at the top until the older rows are loaded`() {
        val reducer = ConversationReducer().apply { applySnapshot(snapshot(1, row(5), row(6))) }
        assertFalse(reducer.buildModel("s").atTop)
        assertTrue(reducer.prependRows(listOf(row(1, "userInput"), row(2)), hasMore = false))
        val model = reducer.buildModel("s")
        assertTrue(model.atTop)
        assertEquals(listOf(1L, 2L, 5L, 6L), model.rows.map { it.rowId })
        // 插在前面不影响已应用到的序号。
        assertEquals(10L, reducer.seq)
    }

    @Test
    fun `still more older rows keeps loading open`() {
        val reducer = ConversationReducer().apply { applySnapshot(snapshot(1, row(5))) }
        assertTrue(reducer.prependRows(listOf(row(3)), hasMore = true))
        assertFalse(reducer.buildModel("s").atTop)
    }

    @Test
    fun `rows that do not sit before the loaded window are refused`() {
        val reducer = ConversationReducer().apply { applySnapshot(snapshot(1, row(5))) }
        assertFalse(reducer.prependRows(listOf(row(5)), hasMore = false))
        assertFalse(reducer.prependRows(listOf(row(6)), hasMore = false))
        assertEquals(1, reducer.buildModel("s").rows.size)
    }

    @Test
    fun `an empty conversation is at the top`() {
        val reducer = ConversationReducer().apply { applySnapshot(snapshot(null)) }
        assertTrue(reducer.buildModel("s").atTop)
    }

    @Test
    fun `the model carries plan goal and background work`() {
        val reducer = ConversationReducer().apply {
            applySnapshot(
                jsonObj(
                    "sessionId" to "s", "logEpoch" to "e1", "seq" to 1, "revision" to 2,
                    "control" to jsonObj("phase" to "running", "canStop" to true, "activeWorks" to listOf(jsonObj("foregroundExecutionId" to "exec-1"))),
                    "plan" to jsonObj("items" to listOf(jsonObj("content" to "写测试", "status" to "inProgress"))),
                    "goal" to jsonObj("objective" to "做完", "status" to "active", "iteration" to 3),
                    "backgroundWorks" to listOf(jsonObj("workId" to "w", "kind" to "bash", "status" to "running")),
                ),
            )
        }
        val model = reducer.buildModel("s")
        assertEquals(1, model.planItems.size)
        assertEquals("active", model.goal?.str("status"))
        assertEquals(3L, model.goalIterations)
        assertEquals(1, model.backgroundWorks.size)
        assertEquals("exec-1", model.foregroundExecutionId)
        assertEquals("e1", model.logEpoch)
    }

    @Test
    fun `session index deltas upsert and remove sessions`() {
        val a = jsonObj("sessionId" to "a", "phase" to "running")
        val b = jsonObj("sessionId" to "b", "phase" to "completedSuccess")
        var sessions = listOf(a, b)
        sessions = SessionsIndex.applySessionDeltas(
            sessions,
            listOf(
                jsonObj("op" to "session.upserted", "session" to jsonObj("sessionId" to "a", "phase" to "error")),
                jsonObj("op" to "session.upserted", "session" to jsonObj("sessionId" to "c", "phase" to "running")),
            ),
        )
        assertEquals(listOf("a", "b", "c"), sessions.map { it.str("sessionId") })
        assertEquals("error", sessions[0].str("phase"))
        sessions = SessionsIndex.applySessionDeltas(sessions, listOf(jsonObj("op" to "session.removed", "sessionId" to "b")))
        assertEquals(listOf("a", "c"), sessions.map { it.str("sessionId") })
        // 认不出的操作和缺字段的增量：原样跳过。
        sessions = SessionsIndex.applySessionDeltas(sessions, listOf(jsonObj("op" to "something.else"), jsonObj("op" to "session.removed")))
        assertEquals(listOf("a", "c"), sessions.map { it.str("sessionId") })
    }
}
