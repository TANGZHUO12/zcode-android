package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 编辑消息后「要不要把模型 / 模式应用到其它排队消息」的判定（对照上游 `composer-edit-mode/queueConfigApply.ts`）。 */
class QueueConfigApplyTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private val model = json("""{"providerId": "p", "modelId": "m", "options": {"reasoningLevel": "high"}}""")
    private val sameModel = """{"providerId": "p", "modelId": "m", "options": {"reasoningLevel": "high"}}"""

    /** 一条排队项：[modelJson] 是它自己的模型选择，为 null 就和 [model] 一样。 */
    private fun item(id: String, mode: String = "build", modelJson: String? = null, state: String = "queued", locked: Boolean = false, kind: String = "text"): JsonObject = json(
        """{"queueItemId": "$id", "dispatch": {"state": "$state"}, "kind": "$kind", "text": "hi", "mode": "$mode",
            ${if (locked) """"editLock": {"editorId": "x"}, """ else ""}"modelSelection": ${modelJson ?: sameModel}}""",
    )

    @Test
    fun `nothing is asked when every other queued item already uses the same model and mode`() {
        assertNull(planQueueConfigApply(listOf(item("a"), item("b")), model, "build", null))
        // 被编辑的那条不算在里面。
        assertNull(planQueueConfigApply(listOf(item("a"), item("b", mode = "yolo")), model, "build", "b"))
        // 这次提交没带模型和模式（用会话默认的）：没有可比较的。
        assertNull(planQueueConfigApply(listOf(item("a", mode = "yolo")), null, null, null))
    }

    @Test
    fun `items that differ in model level or mode are listed with only the fields that differ`() {
        // 思考档位不同也算模型不同。
        val level = planQueueConfigApply(
            listOf(item("a"), item("b", modelJson = """{"providerId": "p", "modelId": "m", "options": {"reasoningLevel": "low"}}""")),
            model, "build", null,
        )!!
        assertEquals(listOf("b"), level.queueItemIds)
        assertEquals(model, level.modelSelection)
        assertNull(level.mode)
        val onlyMode = planQueueConfigApply(listOf(item("a", mode = "yolo"), item("b", mode = "guarded")), model, "build", null)!!
        assertEquals(listOf("a", "b"), onlyMode.queueItemIds)
        assertNull(onlyMode.modelSelection)
        assertEquals("build", onlyMode.mode)
        val both = planQueueConfigApply(listOf(item("a", mode = "yolo"), item("b", modelJson = """{"providerId": "q", "modelId": "n"}""")), model, "build", null)!!
        assertEquals(listOf("a", "b"), both.queueItemIds)
        assertEquals(model, both.modelSelection)
        assertEquals("build", both.mode)
    }

    @Test
    fun `items that are no longer waiting locked compact or the edited one are left alone`() {
        val items = listOf(item("gone", state = "steering"), item("locked", mode = "yolo", locked = true), item("compact", mode = "yolo", kind = "compact"), item("kept", mode = "yolo"))
        assertEquals(listOf("kept"), planQueueConfigApply(items, model, "build", null)!!.queueItemIds)
    }

    @Test
    fun `the question only mentions what changed`() {
        val modeText = queueApplyDescription(QueueConfigApplyPlan(listOf("a"), null, "build"))
        assertEquals(Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_MODE.replace("{mode}", modeLabel("build")), modeText)
        val modelText = queueApplyDescription(QueueConfigApplyPlan(listOf("a"), model, null))
        assertEquals(Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_MODEL.replace("{model}", "m · high"), modelText)
        val bothText = queueApplyDescription(QueueConfigApplyPlan(listOf("a"), model, "yolo"))
        assertEquals(Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_MODEL_AND_MODE.replace("{mode}", modeLabel("yolo")).replace("{model}", "m · high"), bothText)
    }
}
