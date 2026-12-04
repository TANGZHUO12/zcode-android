package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.pathStrings
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** 子智能体的八种颜色（上游 `lib/subagentColors.ts`，色值和 workflow 的小脸共用一套）。 */
enum class AgentColor(val key: String, val argb: Long) {
    Yellow("yellow", 0xFFF19D38),
    Red("red", 0xFFEA4045),
    Orange("orange", 0xFFED712E),
    Green("green", 0xFF5BC67A),
    Cyan("cyan", 0xFF54B9A6),
    Blue("blue", 0xFF3C82F6),
    Purple("purple", 0xFF885CF5),
    Pink("pink", 0xFFEB4699),
}

/** 配置里写的颜色名；没写或不认识的当没有，由调用方决定兜底。 */
fun agentColor(key: String?): AgentColor? = AgentColor.entries.firstOrNull { it.key == key }

/** 没写颜色时按名字挑一个：名字的 31 进制哈希对 8 取余（上游 resolveSubagentColorFromName）。 */
fun agentColorFromName(name: String): AgentColor {
    var hash = 0L
    for (character in name) hash = (hash * 31 + character.code) and 0xFFFFFFFFL
    return AgentColor.entries[(hash % AgentColor.entries.size).toInt()]
}

/** 名字允许的长度（上游 SubagentsSection 的校验）。 */
const val SUBAGENT_NAME_MIN_LENGTH = 3
const val SUBAGENT_NAME_MAX_LENGTH = 50

private val SUBAGENT_NAME = Regex("^[a-zA-Z0-9-]+$")

/** 表单里能勾的九个工具（上游 `SUBAGENT_FORM_TOOLS`）。 */
val SUBAGENT_TOOLS: List<String> = listOf("Read", "Grep", "Glob", "Bash", "Edit", "Write", "WebFetch", "WebSearch", "TodoWrite")

/** 会改动东西的三个工具，行尾标一个红点提醒。 */
val MUTATING_SUBAGENT_TOOLS: Set<String> = setOf("Bash", "Edit", "Write")

/** 内置的两个子智能体，不能编辑，只能单独指定模型。 */
val BUILT_IN_SUBAGENTS: Set<String> = setOf("general-purpose", "Explore")

/** 这个子智能体是不是能用所有工具：没写、空的、或带 `*` 都算。 */
fun allowsAllTools(tools: List<String>?): Boolean = tools.isNullOrEmpty() || "*" in tools

/** 工具徽标的文字：「全部工具」或「N 个工具」。 */
fun subagentToolsLabel(agent: JsonObject): String =
    if (allowsAllTools(agent.strings("tools"))) Zh.SETTINGS_SUBAGENTS_TOOLS_ALL else Zh.SETTINGS_SUBAGENTS_TOOLS_COUNT.replace("{count}", agent.strings("tools").size.toString())

/** 模型目录里一个能选的模型。 */
data class ModelChoice(val providerId: String, val providerName: String, val modelId: String, val levels: List<String>) {
    /** 菜单里显示的名字。 */
    val label: String get() = "$providerName/$modelId"

    /** 下拉选项用的值；服务商和模型之间用不可能出现的字符隔开。 */
    val key: String get() = "$providerId\u0000$modelId"
}

/** 模型目录里启用了的模型，按服务商的先后。 */
fun availableModels(modelView: JsonObject?): List<ModelChoice> =
    modelView?.objects("providers").orEmpty().flatMap { provider ->
        provider.objects("models").filter { it.pathStr("config", "enabled") == "true" }.map { model ->
            ModelChoice(
                providerId = provider.str("providerId").orEmpty(),
                providerName = provider.str("providerName").orEmpty(),
                modelId = model.str("modelId").orEmpty(),
                levels = model.pathStrings("config", "optionSpecs", "reasoningLevel", "values"),
            )
        }
    }

/** 一个模型的最高推理档位：档位列表的最后一个（列表是从低到高排的）。 */
fun highestReasoningLevel(levels: List<String>): String? = levels.lastOrNull()

/**
 * 「新建 / 编辑子智能体」表单（上游 `createSubagentFormInitialState` 和 `SubagentFormInitialState`）。
 *
 * @property inheritAllTools true 是「默认所有权限」；false 是「自定义可用工具」，这时看 [selectedTools]
 * @property thoughtLevel 所选模型的推理档位；没选模型时为 null
 */
data class SubagentForm(
    val name: String = "",
    val description: String = "",
    val systemPrompt: String = "",
    val color: AgentColor = AgentColor.Yellow,
    val providerId: String? = null,
    val modelId: String? = null,
    val thoughtLevel: String? = null,
    val inheritAllTools: Boolean = true,
    val selectedTools: Set<String> = emptySet(),
    val injectAgentsMd: Boolean = true,
) {
    fun nameError(): String? {
        val trimmed = name.trim()
        if (trimmed.length !in SUBAGENT_NAME_MIN_LENGTH..SUBAGENT_NAME_MAX_LENGTH) {
            return Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_NAME_LENGTH.replace("{min}", SUBAGENT_NAME_MIN_LENGTH.toString()).replace("{max}", SUBAGENT_NAME_MAX_LENGTH.toString())
        }
        if (!SUBAGENT_NAME.matches(trimmed)) return Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_NAME_CHARACTERS
        return null
    }

    fun descriptionError(): String? = if (description.trim().isEmpty()) Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_DESCRIPTION_REQUIRED else null

    fun promptError(): String? = if (systemPrompt.trim().isEmpty()) Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_PROMPT_REQUIRED else null

    /**
     * 选的模型还在不在目录里、还能不能用。目录还没读到时算能用（上游如此：没有依据就不拦着）；
     * 没选模型（跟随默认）也算能用。
     */
    fun modelError(modelView: JsonObject?): String? {
        val provider = providerId ?: return null
        val model = modelId ?: return null
        if (modelView == null) return null
        return if (availableModels(modelView).any { it.providerId == provider && it.modelId == model }) null else Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_MODEL_UNAVAILABLE
    }

    /** 选的推理档位是不是这个模型有的。没选档位，或者模型根本没有档位时不算错（上游如此）。 */
    fun thoughtLevelError(modelView: JsonObject?): String? {
        if (modelError(modelView) != null) return null
        val level = thoughtLevel ?: return null
        val choice = availableModels(modelView).firstOrNull { it.providerId == providerId && it.modelId == modelId } ?: return null
        if (choice.levels.isEmpty() || level in choice.levels) return null
        return Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_THOUGHT_LEVEL_UNAVAILABLE
    }

    fun canSave(modelView: JsonObject?): Boolean =
        nameError() == null && descriptionError() == null && promptError() == null && modelError(modelView) == null && thoughtLevelError(modelView) == null

    /** 传给服务端的模型选择；没选模型是 null（跟随会话的默认模型）。 */
    fun modelSelection(): JsonObject? {
        val provider = providerId ?: return null
        val model = modelId ?: return null
        return jsonObj("providerId" to provider, "modelId" to model, "options" to jsonObj("reasoningLevel" to thoughtLevel))
    }

    /**
     * 拼成服务端要的配置。[carried] 是编辑时要原样带回的其它字段（`carriedSubagentFields`）：表单里看不见的
     * 禁用工具、技能、权限模式、最大轮数等，还有工具清单里九项之外的那些工具名，不能因为表单没显示就把它们丢了。
     */
    fun toConfig(carried: JsonObject = jsonObj()): JsonObject = jsonObj(
        "name" to name.trim(),
        "description" to description.trim(),
        "systemPrompt" to systemPrompt.trim(),
        "color" to color.key,
        "modelSelection" to modelSelection(),
        // 「默认所有权限」时不写 tools（等于删掉原来的限制）。
        "tools" to if (inheritAllTools) null else SUBAGENT_TOOLS.filter { it in selectedTools } + carried.strings("tools"),
        "injectAgentsMd" to injectAgentsMd,
        "disallowedTools" to carried["disallowedTools"],
        "skills" to carried["skills"],
        "permissionMode" to carried["permissionMode"],
        "maxTurns" to carried["maxTurns"],
        "background" to carried["background"],
        "mcpServers" to carried["mcpServers"],
    )

    companion object {
        /** 从一个已有的子智能体装进表单。 */
        fun fromAgent(agent: JsonObject): SubagentForm {
            val selection = agent.sub("modelSelection")
            val tools = agent.strings("tools")
            return SubagentForm(
                name = agent.str("name").orEmpty(),
                description = agent.str("description").orEmpty(),
                systemPrompt = agent.str("systemPrompt").orEmpty(),
                color = agentColor(agent.str("color")) ?: AgentColor.Yellow,
                providerId = selection?.str("providerId"),
                modelId = selection?.str("modelId"),
                thoughtLevel = selection?.pathStr("options", "reasoningLevel"),
                inheritAllTools = allowsAllTools(tools),
                selectedTools = tools.filter { it in SUBAGENT_TOOLS }.toSet(),
                injectAgentsMd = agent.bool("injectAgentsMd") ?: true,
            )
        }
    }
}

/**
 * 编辑时要原样带回的字段：表单里没显示的那些，外加工具清单里九项之外的工具名
 * （比如 `mcp__x__y`，界面不显示，但保存时得写回去，否则会悄悄丢掉）。
 */
fun carriedSubagentFields(agent: JsonObject): JsonObject {
    val unknownTools = agent.strings("tools").filter { it !in SUBAGENT_TOOLS }
    return JsonObject(
        listOf("disallowedTools", "skills", "permissionMode", "maxTurns", "background", "mcpServers")
            .mapNotNull { key -> agent[key]?.let { key to it } }
            .filter { (_, value) -> value !is JsonArray || value.isNotEmpty() }
            .toMap() + if (unknownTools.isEmpty()) emptyMap() else mapOf("tools" to JsonArray(unknownTools.map(::JsonPrimitive))),
    )
}

/** 这一条属于哪一组：用户自己建的、插件带来的、内置的。 */
fun subagentSource(agent: JsonObject): String = agent.str("source") ?: "user"

/** 插件带来的子智能体名字是「插件名:裸名」，界面上只显示裸名。 */
fun subagentDisplayName(agent: JsonObject): String = agent.str("name").orEmpty().substringAfterLast(':').ifEmpty { agent.str("name").orEmpty() }

/** 一个子智能体现在生效的模型和档位：自己指定的优先，没有就是「继承默认」。 */
fun subagentModelSelection(agent: JsonObject): JsonObject? = agent.sub("modelSelectionOverride") ?: agent.sub("modelSelection")

/** 搜索（上游 SubagentsSection 的 matchesQuery）：名字、描述、模型、路径、层级、来源、工具都能搜到。 */
fun matchesSubagentQuery(query: String, agent: JsonObject): Boolean {
    val selection = subagentModelSelection(agent)
    return matchesResourceQuery(
        query,
        agent.str("name"), agent.str("description"),
        selection?.let { "${it.str("providerId")}/${it.str("modelId")}" },
        agent.str("path"), agent.str("scope"), agent.str("source"),
        agent.strings("tools").joinToString(" "), agent.strings("disallowedTools").joinToString(" "), agent.strings("skills").joinToString(" "),
    )
}
