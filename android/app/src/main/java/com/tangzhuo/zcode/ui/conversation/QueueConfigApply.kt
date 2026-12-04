package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonObject

/**
 * 编辑了一条消息之后，要不要把这次用的模型、模式也用到其它排队中的消息上（上游 `composer-edit-mode/queueConfigApply.ts`）。
 * 别的排队项可能是用别的模型或模式排进去的；这次编辑提交成功后，只要有哪一项和这次提交的不一样，就问用户一句。
 */

/** 要改的排队项和要改成的配置：哪一项和这次提交不同，就带哪个字段。 */
class QueueConfigApplyPlan(val queueItemIds: List<String>, val modelSelection: JsonObject?, val mode: String?)

private fun sameModelSelection(a: JsonObject?, b: JsonObject): Boolean =
    a?.str("providerId") == b.str("providerId") && a?.str("modelId") == b.str("modelId") && a?.pathStr("options", "reasoningLevel") == b.pathStr("options", "reasoningLevel")

/**
 * 候选项：还在排队（`dispatch.state == "queued"`）、没被别的设备锁着编辑、不是压缩消息、也不是这次编辑的那条。
 * 模型比较看服务商、模型和思考档位；只改文字不会触发（文字不参与比较）。
 * @param modelSelection 这次提交用的模型；为 null（用会话默认的）时不比较模型。
 * @param excludeQueueItemId 这次编辑的排队项。
 */
fun planQueueConfigApply(items: List<JsonObject>, modelSelection: JsonObject?, mode: String?, excludeQueueItemId: String?): QueueConfigApplyPlan? {
    val eligible = items.filter { item ->
        item.str("queueItemId") != excludeQueueItemId && item.pathStr("dispatch", "state") == "queued" && item["editLock"] == null && item.str("kind") != "compact"
    }
    val modelDiffers: (JsonObject) -> Boolean = { modelSelection != null && !sameModelSelection(itemModel(it), modelSelection) }
    val modeDiffers: (JsonObject) -> Boolean = { mode != null && it.str("mode") != mode }
    val targets = eligible.filter { modelDiffers(it) || modeDiffers(it) }
    if (targets.isEmpty()) return null
    return QueueConfigApplyPlan(
        queueItemIds = targets.mapNotNull { it.str("queueItemId") }.takeIf { ids -> ids.size == targets.size } ?: return null,
        modelSelection = modelSelection.takeIf { targets.any(modelDiffers) },
        mode = mode.takeIf { targets.any(modeDiffers) },
    )
}

private fun itemModel(item: JsonObject): JsonObject = item["modelSelection"] as? JsonObject ?: JsonObject(emptyMap())

/** 对话框里的话：只写实际变了的部分（模型、模式，或都变了）。 */
fun queueApplyDescription(plan: QueueConfigApplyPlan): String {
    val mode = plan.mode
    val level = plan.modelSelection?.pathStr("options", "reasoningLevel")?.let { " · $it" }.orEmpty()
    val model = plan.modelSelection?.str("modelId").orEmpty() + level
    return when {
        mode != null && plan.modelSelection != null -> Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_MODEL_AND_MODE.replace("{mode}", modeLabel(mode)).replace("{model}", model)
        mode != null -> Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_MODE.replace("{mode}", modeLabel(mode))
        else -> Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_MODEL.replace("{model}", model)
    }
}
