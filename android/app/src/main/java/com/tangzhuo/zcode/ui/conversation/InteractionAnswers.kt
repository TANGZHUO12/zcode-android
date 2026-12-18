package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 「提问 / 计划确认」卡片里和答案有关的纯逻辑（1.7.3 加；单测在 `InteractionAnswersTest`）。
 *
 * 为什么要有它：1.7.2 及之前，卡片回给服务端的答案写成了顶层的「{题目原文: [选项]}」，而服务端只认
 * `answers` / `answer_<序号>` / `answer` 这三个键（上游 `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/`
 * `interaction-broker.ts` 的 `normalizePlanApprovalAnswer` 和 `normalizeAskUserQuestionAnswers`）。结果是：
 * 计划确认点「批准」被当成拒绝；普通提问里用户选的答案也到不了模型手里，模型只能按自己的判断继续。
 * 这里照上游网页端的拼法（`packages/ui/src/ElicitationDialog.tsx` 的 `buildElicitationResponseContent`）来。
 */

/** 模型调 ExitPlanMode 之后那张卡上「批准」选项的值（服务端拿它和常量比对，见 interaction-broker.ts）。 */
internal const val PLAN_APPROVAL_VALUE = "approve"

/** 这是不是计划确认（模型调了 ExitPlanMode，等用户看过计划后点头）。 */
internal fun isPlanApproval(payload: JsonObject): Boolean =
    payload.pathStr("schema", "interaction") == "plan_approval" || payload.str("toolName") == "ExitPlanMode"

/** 计划正文：模型放在 `input.plan` 里的完整计划（Markdown）。没有就返回 null。 */
internal fun planApprovalMarkdown(payload: JsonObject): String? =
    (payload.sub("input")?.str("plan") ?: payload.pathStr("schema", "plan"))?.trim()?.takeIf { it.isNotEmpty() }

/** 一道题在选项表里的键：题目在卡里的序号 + 题目原文。同一张卡里两道题原文一样也不会互相覆盖。 */
internal fun questionKey(index: Int, question: JsonObject): String = "$index:${question.str("question").orEmpty()}"

/** 选项的值：新写法是 `value`，只有 `optionId` 的旧写法退回 `optionId`。 */
internal fun optionValue(option: JsonObject): String? = option.str("value") ?: option.str("optionId")

/**
 * 拼回给服务端的 content：
 * - `answers`：题目原文 → 「选项, 选项, 自己填的字」（总是带着，哪怕是空对象——服务端把空对象当成「用户确认了、没有偏好」，
 *   和「没给 content」的旧客户端区分开）；
 * - `answer_<序号>`：同一道题的答案，多选给数组、单选给第一个；
 * - 只有一道题时再加一份 `answer`（兼容只读 `answer` 的旧路径）。
 *
 * [picks] 的键是 [questionKey]，值是选中的选项。[text] 是用户在文字框里填的字：只有一道题时和选中的选项拼在一起；
 * 多道题时给没有选任何选项的那道。[defaultApprove] 为 true（计划确认）时，第一道题什么都没有就替用户选第一个选项
 * （上游的规矩：计划确认里空答案等于拒绝，主按钮没有反馈时必须明确提交批准）。
 */
internal fun interactionAnswerContent(
    questions: List<JsonObject>,
    picks: Map<String, List<String>>,
    text: String,
    defaultApprove: Boolean = false,
): JsonObject {
    val typed = text.trim()
    val answers = LinkedHashMap<String, JsonElement>()
    val byIndex = ArrayList<JsonElement?>(questions.size)
    questions.forEachIndexed { index, question ->
        val picked = picks[questionKey(index, question)].orEmpty()
        val multi = question.bool("multiSelect") == true
        val values = ArrayList<String>(picked)
        if (typed.isNotEmpty() && (questions.size == 1 || picked.isEmpty())) values += typed
        if (values.isEmpty() && defaultApprove && index == 0) {
            question.objects("options").firstNotNullOfOrNull { optionValue(it) }?.let { values += it }
        }
        if (values.isEmpty()) {
            byIndex += null
            return@forEachIndexed
        }
        question.str("question")?.takeIf { it.isNotEmpty() }?.let { answers[it] = JsonPrimitive(values.joinToString(", ")) }
        byIndex += if (multi) JsonArray(values.map { JsonPrimitive(it) }) else JsonPrimitive(values.first())
    }
    val fields = ArrayList<Pair<String, JsonElement?>>()
    fields += "answers" to JsonObject(answers)
    byIndex.forEachIndexed { index, value -> fields += "answer_$index" to value }
    if (questions.size == 1) fields += "answer" to byIndex[0]
    return jsonObj(*fields.filter { it.second != null }.toTypedArray())
}
