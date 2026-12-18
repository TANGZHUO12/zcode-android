package com.tangzhuo.zcode.ui.conversation

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 「提问 / 计划确认」卡片回给服务端的答案形状（1.7.3 修的 bug）：服务端只读 answers / answer_<序号> / answer，
 * 以前安卓把答案放在顶层「{题目: [选项]}」，计划确认点批准会被当成拒绝、普通提问的答案到不了模型手里。
 * 期望的形状照上游 packages/ui/src/ElicitationDialog.tsx 的 buildElicitationResponseContent。
 */
class InteractionAnswersTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private fun question(text: String, vararg options: String): JsonObject = buildQuestion(text, multi = false, options = options)

    private fun multiQuestion(text: String, vararg options: String): JsonObject = buildQuestion(text, multi = true, options = options)

    private fun buildQuestion(text: String, multi: Boolean, options: Array<out String>): JsonObject = JsonObject(
        buildMap {
            put("question", JsonPrimitive(text))
            put("header", JsonPrimitive("Plan"))
            if (multi) put("multiSelect", JsonPrimitive(true))
            put("options", JsonArray(options.map { JsonObject(mapOf("value" to JsonPrimitive(it), "label" to JsonPrimitive(it))) }))
        },
    )

    private fun expect(expected: String, actual: JsonObject) {
        assertEquals(Json.parseToJsonElement(expected), actual as JsonElement)
    }

    @Test
    fun `a plan approval is recognised by schema or tool name and its plan comes from input`() {
        val bySchema = json("""{"schema":{"interaction":"plan_approval","toolName":"ExitPlanMode"},"input":{"plan":"# 计划\n\n1. 第一步"},"questions":[]}""")
        val byTool = json("""{"toolName":"ExitPlanMode","questions":[]}""")
        assertTrue(isPlanApproval(bySchema))
        assertTrue(isPlanApproval(byTool))
        assertEquals("# 计划\n\n1. 第一步", planApprovalMarkdown(bySchema))
        assertNull(planApprovalMarkdown(byTool))
        val ask = json("""{"questions":[{"question":"用哪个？"}]}""")
        assertFalse(isPlanApproval(ask))
    }

    @Test
    fun `approving a plan sends approve under answers, answer_0 and answer`() {
        val questions = listOf(question("Review this implementation plan.", "approve"))
        val content = interactionAnswerContent(questions, mapOf(questionKey(0, questions[0]) to listOf("approve")), "")
        expect("""{"answers":{"Review this implementation plan.":"approve"},"answer_0":"approve","answer":"approve"}""", content)
    }

    @Test
    fun `typed feedback without a choice becomes the answer`() {
        val questions = listOf(question("Review this implementation plan.", "approve"))
        val content = interactionAnswerContent(questions, emptyMap(), "  第二步先别做  ")
        expect("""{"answers":{"Review this implementation plan.":"第二步先别做"},"answer_0":"第二步先别做","answer":"第二步先别做"}""", content)
    }

    @Test
    fun `a plan approval with nothing chosen defaults to approve but an ordinary question does not`() {
        val plan = listOf(question("Review this implementation plan.", "approve"))
        expect("""{"answers":{"Review this implementation plan.":"approve"},"answer_0":"approve","answer":"approve"}""", interactionAnswerContent(plan, emptyMap(), "", defaultApprove = true))
        val ask = listOf(question("用哪个？", "a", "b"))
        expect("""{"answers":{}}""", interactionAnswerContent(ask, emptyMap(), ""))
    }

    @Test
    fun `multi select answers are joined in answers and kept as a list in answer_0`() {
        val questions = listOf(multiQuestion("要哪些？", "a", "b", "c"))
        val content = interactionAnswerContent(questions, mapOf(questionKey(0, questions[0]) to listOf("a", "c")), "")
        expect("""{"answers":{"要哪些？":"a, c"},"answer_0":["a","c"],"answer":["a","c"]}""", content)
    }

    @Test
    fun `answers of two questions stay separate and the typed text goes to the unanswered one`() {
        val questions = listOf(question("用哪个？", "a", "b"), question("几成新？", "x", "y"))
        val picks = mapOf(questionKey(0, questions[0]) to listOf("a"))
        val content = interactionAnswerContent(questions, picks, "随便")
        expect("""{"answers":{"用哪个？":"a","几成新？":"随便"},"answer_0":"a","answer_1":"随便"}""", content)
    }
}
