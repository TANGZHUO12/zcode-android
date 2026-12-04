package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.DynamicWorkflowMode
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.str
import kotlinx.serialization.json.JsonObject

/**
 * 「行为与工具」页各项设置的读法。默认值对照上游 `validationAppSettings.ts`
 * （没写过的键在设置文件里不存在，按默认值算）。
 */
object AgentBehaviorSettings {
    /** 工具搜索：auto / local / off。 */
    fun toolSearchMode(settings: JsonObject?): String = settings?.str("toolSearchMode") ?: TOOL_SEARCH_OFF

    fun nativeSearchEnhancementsEnabled(settings: JsonObject?): Boolean = settings.boolOr("nativeSearchEnhancementsEnabled", true)

    fun totalTokensReminderEnabled(settings: JsonObject?): Boolean = settings.boolOr("totalTokensReminderEnabled", false)

    fun agentAlwaysBackgroundEnabled(settings: JsonObject?): Boolean = settings.boolOr("agentAlwaysBackgroundEnabled", true)

    /**
     * 用户选的交互行为（上游 resolveAppFollowupMode）：queue 排队 / guide 引导。只有明确选了「引导」才是 guide，其余都按队列。
     * 设置还没读到时是 null。
     */
    fun followupMode(settings: JsonObject?): String? = settings?.let { if (it.str("zcodeInteractionBehavior") == FOLLOWUP_GUIDE) FOLLOWUP_GUIDE else FOLLOWUP_QUEUE }

    fun askUserQuestionAutoResolutionEnabled(settings: JsonObject?): Boolean = settings.boolOr("askUserQuestionAutoResolutionEnabled", true)

    /** 默认关：只有明确写着开才算开。 */
    fun pluginAutoRecommendationEnabled(settings: JsonObject?): Boolean = settings?.bool("pluginAutoRecommendationEnabled") == true

    fun modelIoFullRetentionEnabled(settings: JsonObject?): Boolean = settings.boolOr("modelIoFullRetentionEnabled", false)

    fun showReasoning(settings: JsonObject?): Boolean = settings.boolOr("messageStreamShowReasoning", true)

    fun showTodos(settings: JsonObject?): Boolean = settings.boolOr("messageStreamShowTodos", false)

    private fun JsonObject?.boolOr(key: String, default: Boolean): Boolean = this?.bool(key) ?: default

    const val TOOL_SEARCH_AUTO = "auto"
    const val TOOL_SEARCH_LOCAL = "local"
    const val TOOL_SEARCH_OFF = "off"

    const val FOLLOWUP_QUEUE = "queue"
    const val FOLLOWUP_GUIDE = "guide"
}

/** 「动态工作流」那一行要显示的：当前生效的模式，和服务端提供的默认模式（「默认」标在哪一项上）。 */
data class DynamicWorkflowSettingView(val mode: String, val offeredMode: String)

/**
 * 快照读到了、并且服务端给出了默认模式时这一行才显示（上游 resolveDynamicWorkflowSettingView）。
 * 不认用户选择的旧服务端不写 `offeredMode`：摆出来只会把选择写进一个不生效的设置。
 */
fun dynamicWorkflowSettingView(config: JsonObject?): DynamicWorkflowSettingView? {
    val offered = DynamicWorkflowMode.normalize(config?.str("offeredMode")) ?: return null
    return DynamicWorkflowSettingView(mode = DynamicWorkflowMode.normalize(config?.str("mode")) ?: offered, offeredMode = offered)
}

/**
 * 写进设置的值（上游 buildDynamicWorkflowModePatch）：选回服务端提供的模式，等于删掉自己的选择——写空串，服务端把它归一成删除，
 * 之后继续跟着服务端走。
 */
fun dynamicWorkflowModePatch(next: String, offeredMode: String): String = if (next == offeredMode) "" else next
