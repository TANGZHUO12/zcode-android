package com.tangzhuo.zcode.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 会话状态里「工作流运行」的增量合并（对照上游 `zcode-protocol-v4/workflow-runs-delta.ts`；形状照 `docs/design/对话零头-实现规格.md` 第 4 节）。 */
class WorkflowRunsDeltaTest {
    private fun json(text: String): JsonElement = Json.parseToJsonElement(text)

    private fun state(text: String = """{"revision": 3, "runs": []}"""): JsonElement? = json(text)

    @Test
    fun `an unknown run is born only when the patch carries its required keys`() {
        val born = applyWorkflowRunUpdated(
            state(),
            json("""{"op": "workflowRun.updated", "runId": "r1", "revision": 5, "run": {"runId": "r1", "status": "running", "currentPhase": "plan"},
                "actors": [{"siteId": "a", "ordinal": 0, "name": "Reviewer"}]}""").jsonObject,
        )
        assertEquals(
            json("""{"revision": 5, "runs": [{"runId": "r1", "status": "running", "currentPhase": "plan", "actors": [{"siteId": "a", "ordinal": 0, "name": "Reviewer"}], "nodes": []}]}"""),
            born,
        )
        // 残缺的头部：运行不出生，只有版本号往前走。
        assertEquals(state("""{"revision": 9, "runs": []}"""), applyWorkflowRunUpdated(state(), json("""{"runId": "r2", "revision": 9, "run": {"status": "running"}}""").jsonObject))
        // 版本号只往前走：靠后的更新不会把它拉回去。
        assertEquals(state("""{"revision": 3, "runs": []}"""), applyWorkflowRunUpdated(state(), json("""{"runId": "r2", "revision": 1, "run": {"status": "running"}}""").jsonObject))
    }

    @Test
    fun `a known run gets header keys replaced entries removed then upserted`() {
        val before = state(
            """{"revision": 1, "runs": [
                {"runId": "r1", "status": "running", "reports": [{"x": 1}], "artifacts": [{"n": "old"}], "error": null,
                 "actors": [{"siteId": "a", "ordinal": 0, "name": "Old"}, {"siteId": "b", "ordinal": 1, "name": "Keep"}],
                 "nodes": [{"siteId": "a", "ordinal": 0, "phase": "run"}]},
                {"runId": "other", "status": "pending"}]}""",
        )
        val after = applyWorkflowRunUpdated(
            before,
            json("""{"runId": "r1", "revision": 4, "run": {"status": "completed", "artifacts": [{"n": "new"}]},
                "cleared": ["reports"], "removedActors": [{"siteId": "a", "ordinal": 0}],
                "actors": [{"siteId": "a", "ordinal": 0, "name": "New"}, {"siteId": "c", "ordinal": 2, "name": "Extra"}],
                "nodes": [{"siteId": "a", "ordinal": 0, "phase": "done"}]}""").jsonObject,
        ) as JsonObject
        assertEquals(4L, after.long("revision"))
        val runs = (after["runs"] as JsonArray).map { it.jsonObject }
        assertEquals(2, runs.size)
        // 没提到的运行原样不动。
        assertEquals(json("""{"runId": "other", "status": "pending"}"""), runs[1])
        assertEquals(
            json(
                """{"runId": "r1", "status": "completed", "artifacts": [{"n": "new"}], "error": null,
                    "actors": [{"siteId": "b", "ordinal": 1, "name": "Keep"}, {"siteId": "a", "ordinal": 0, "name": "New"}, {"siteId": "c", "ordinal": 2, "name": "Extra"}],
                    "nodes": [{"siteId": "a", "ordinal": 0, "phase": "done"}]}""",
            ),
            runs[0],
        )
    }

    @Test
    fun `removing a run takes it out and still moves the revision`() {
        val before = state("""{"revision": 7, "runs": [{"runId": "r1", "status": "running"}, {"runId": "r2", "status": "pending"}]}""")
        assertEquals(state("""{"revision": 8, "runs": [{"runId": "r2", "status": "pending"}]}"""), applyWorkflowRunRemoved(before, json("""{"runId": "r1", "revision": 8}""").jsonObject))
        // 已经不在表里：只动版本号。
        assertEquals(state("""{"revision": 8, "runs": [{"runId": "r2", "status": "pending"}]}"""), applyWorkflowRunRemoved(state("""{"revision": 7, "runs": [{"runId": "r2", "status": "pending"}]}"""), json("""{"runId": "r1", "revision": 8}""").jsonObject))
    }

    @Test
    fun `odd input leaves things alone`() {
        assertNull(applyWorkflowRunRemoved(null, json("""{"runId": "r1", "revision": 8}""").jsonObject))
        // 状态里根本没有这个键、更新又不够完整：还是没有这个键。
        assertNull(applyWorkflowRunUpdated(JsonNull, json("""{"runId": "r1", "revision": 2}""").jsonObject))
        assertEquals(state(), applyWorkflowRunUpdated(state(), json("""{"revision": 2}""").jsonObject))
    }
}
