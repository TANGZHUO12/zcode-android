package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 子智能体页的纯逻辑（对照上游 `lib/subagentColors.ts`、`SubagentsSection.tsx`）。 */
class SubagentLogicTest {
    private val lengthError = Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_NAME_LENGTH.replace("{min}", "3").replace("{max}", "50")

    /** 两个服务商，各两个模型；第二个模型的第二个是停用的。 */
    private fun modelView() = jsonObj(
        "providers" to listOf(
            jsonObj(
                "providerId" to "p1", "providerName" to "One",
                "models" to listOf(
                    jsonObj("modelId" to "big", "config" to jsonObj("enabled" to "true", "optionSpecs" to jsonObj("reasoningLevel" to jsonObj("values" to listOf("low", "high", "max"))))),
                    jsonObj("modelId" to "off", "config" to jsonObj("enabled" to "false")),
                ),
            ),
            jsonObj(
                "providerId" to "p2", "providerName" to "Two",
                "models" to listOf(jsonObj("modelId" to "flat", "config" to jsonObj("enabled" to "true"))),
            ),
        ),
    )

    @Test
    fun `the color is read from the config and otherwise picked by hashing the name`() {
        assertEquals(AgentColor.Blue, agentColor("blue"))
        assertNull(agentColor("nope"))
        assertNull(agentColor(null))
        // 期望值是按上游的算法算出来的：hash = Σ(码元 × 31)，对 8 取余，色序是 yellow red orange green cyan blue purple pink。
        assertEquals(AgentColor.Red, agentColorFromName("general-purpose"))
        assertEquals(AgentColor.Green, agentColorFromName("Explore"))
        assertEquals(AgentColor.Blue, agentColorFromName("code-reviewer"))
        assertEquals(AgentColor.Yellow, agentColorFromName(""))
        assertEquals(
            listOf(0xFFF19D38, 0xFFEA4045, 0xFFED712E, 0xFF5BC67A, 0xFF54B9A6, 0xFF3C82F6, 0xFF885CF5, 0xFFEB4699),
            AgentColor.entries.map { it.argb },
        )
    }

    @Test
    fun `all tools means nothing listed empty or a star and the badge says so`() {
        assertTrue(allowsAllTools(null))
        assertTrue(allowsAllTools(emptyList()))
        assertTrue(allowsAllTools(listOf("*")))
        assertFalse(allowsAllTools(listOf("Read")))
        assertEquals(Zh.SETTINGS_SUBAGENTS_TOOLS_ALL, subagentToolsLabel(jsonObj()))
        assertEquals(Zh.SETTINGS_SUBAGENTS_TOOLS_COUNT.replace("{count}", "2"), subagentToolsLabel(jsonObj("tools" to listOf("Read", "Grep"))))
        assertEquals(9, SUBAGENT_TOOLS.size)
        assertEquals(setOf("Bash", "Edit", "Write"), MUTATING_SUBAGENT_TOOLS)
    }

    @Test
    fun `the name is 3 to 50 characters of letters digits and hyphens`() {
        assertNull(SubagentForm(name = "abc").nameError())
        assertNull(SubagentForm(name = "Code-Reviewer-2").nameError())
        assertEquals(lengthError, SubagentForm(name = "ab").nameError())
        assertEquals(lengthError, SubagentForm(name = "").nameError())
        assertEquals(lengthError, SubagentForm(name = "a".repeat(51)).nameError())
        assertNull(SubagentForm(name = "a".repeat(50)).nameError())
        // 下划线不行（命令名可以）。
        assertEquals(Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_NAME_CHARACTERS, SubagentForm(name = "code_reviewer").nameError())
        assertEquals(Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_NAME_CHARACTERS, SubagentForm(name = "code reviewer").nameError())
        assertEquals(Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_DESCRIPTION_REQUIRED, SubagentForm(description = " ").descriptionError())
        assertEquals(Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_PROMPT_REQUIRED, SubagentForm(systemPrompt = "\n").promptError())
    }

    @Test
    fun `only enabled models are offered with their reasoning levels`() {
        val choices = availableModels(modelView())
        assertEquals(listOf("p1", "p2"), choices.map { it.providerId })
        assertEquals(listOf("big", "flat"), choices.map { it.modelId })
        assertEquals(listOf("low", "high", "max"), choices[0].levels)
        assertTrue(choices[1].levels.isEmpty())
        assertEquals("One/big", choices[0].label)
        assertEquals("p1\u0000big", choices[0].key)
        assertTrue(availableModels(null).isEmpty())
        assertEquals("max", highestReasoningLevel(listOf("low", "high", "max")))
        assertEquals("enabled", highestReasoningLevel(listOf("disabled", "enabled")))
        assertNull(highestReasoningLevel(emptyList()))
    }

    @Test
    fun `a model must still be in the catalog unless the catalog has not loaded`() {
        val picked = SubagentForm(providerId = "p1", modelId = "big", thoughtLevel = "high")
        assertNull(picked.modelError(modelView()))
        assertNull(SubagentForm().modelError(modelView()))
        assertNull(picked.modelError(null))
        assertEquals(Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_MODEL_UNAVAILABLE, picked.copy(modelId = "gone").modelError(modelView()))
        assertEquals(Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_MODEL_UNAVAILABLE, picked.copy(modelId = "off").modelError(modelView()))
    }

    @Test
    fun `the reasoning level must be one the model has`() {
        val picked = SubagentForm(providerId = "p1", modelId = "big", thoughtLevel = "high")
        assertNull(picked.thoughtLevelError(modelView()))
        assertEquals(Zh.SETTINGS_SUBAGENTS_FORM_VALIDATION_THOUGHT_LEVEL_UNAVAILABLE, picked.copy(thoughtLevel = "ultra").thoughtLevelError(modelView()))
        // 模型根本没有档位，或者目录还没读到：不挑毛病。
        assertNull(SubagentForm(providerId = "p2", modelId = "flat").thoughtLevelError(modelView()))
        assertNull(picked.copy(thoughtLevel = "ultra").thoughtLevelError(null))
    }

    @Test
    fun `saving needs every field to be right`() {
        val good = SubagentForm(name = "reviewer", description = "审查", systemPrompt = "你是审查员", providerId = "p1", modelId = "big", thoughtLevel = "high")
        assertTrue(good.canSave(modelView()))
        assertFalse(good.copy(name = "x").canSave(modelView()))
        assertFalse(good.copy(description = "").canSave(modelView()))
        assertFalse(good.copy(systemPrompt = "").canSave(modelView()))
        assertFalse(good.copy(modelId = "gone").canSave(modelView()))
        assertFalse(good.copy(thoughtLevel = "ultra").canSave(modelView()))
        assertTrue(good.copy(thoughtLevel = null).canSave(modelView()))
    }

    @Test
    fun `the config omits tools when everything is allowed and lists them when customized`() {
        val base = SubagentForm(name = " reviewer ", description = "审查", systemPrompt = "提示", color = AgentColor.Pink, injectAgentsMd = false)
        val all = base.toConfig()
        assertEquals("reviewer", all.str("name"))
        assertEquals("pink", all.str("color"))
        assertEquals(JsonPrimitive(false), all["injectAgentsMd"])
        assertFalse("tools" in all)
        assertFalse("modelSelection" in all)

        val custom = base.copy(inheritAllTools = false, selectedTools = setOf("Read", "Bash")).toConfig(carried = jsonObj("tools" to listOf("mcp__x__y"), "maxTurns" to 5))
        // 九个之内的按固定顺序写，九个之外的原样带在后面；表单里看不见的其它字段也原样带回。
        assertEquals(JsonArray(listOf("Read", "Bash", "mcp__x__y").map(::JsonPrimitive)), custom["tools"])
        assertEquals(5, (custom["maxTurns"] as JsonPrimitive).content.toInt())

        val picked = base.copy(providerId = "p1", modelId = "big", thoughtLevel = "high").toConfig()
        assertEquals(jsonObj("providerId" to "p1", "modelId" to "big", "options" to jsonObj("reasoningLevel" to "high")), picked["modelSelection"])
    }

    @Test
    fun `the form is filled from an existing agent and unknown tools are carried over`() {
        val agent = jsonObj(
            "name" to "reviewer", "description" to "审查", "systemPrompt" to "提示", "color" to "cyan", "injectAgentsMd" to false,
            "modelSelection" to jsonObj("providerId" to "p1", "modelId" to "big", "options" to jsonObj("reasoningLevel" to "low")),
            "tools" to listOf("Read", "mcp__x__y"), "disallowedTools" to listOf("Write"), "skills" to emptyList<String>(), "permissionMode" to "default",
        )
        val form = SubagentForm.fromAgent(agent)
        assertEquals(
            SubagentForm(
                name = "reviewer", description = "审查", systemPrompt = "提示", color = AgentColor.Cyan, injectAgentsMd = false,
                providerId = "p1", modelId = "big", thoughtLevel = "low", inheritAllTools = false, selectedTools = setOf("Read"),
            ),
            form,
        )
        // 颜色不认识时退回黄色；没写的是注入。
        assertEquals(AgentColor.Yellow, SubagentForm.fromAgent(jsonObj("tools" to listOf("*"))).color)
        assertTrue(SubagentForm.fromAgent(jsonObj("tools" to listOf("*"))).inheritAllTools)
        assertTrue(SubagentForm.fromAgent(jsonObj()).injectAgentsMd)

        val carried = carriedSubagentFields(agent)
        assertEquals(JsonArray(listOf(JsonPrimitive("mcp__x__y"))), carried["tools"])
        assertEquals(JsonArray(listOf(JsonPrimitive("Write"))), carried["disallowedTools"])
        // 空的列表不带；本来就没有的键也不带。
        assertFalse("skills" in carried)
        assertFalse("maxTurns" in carried)
        assertFalse("tools" in carriedSubagentFields(jsonObj()))
    }

    @Test
    fun `plugin agents show their bare name and an explicit model override wins`() {
        assertEquals("reviewer", subagentDisplayName(jsonObj("name" to "demo:reviewer")))
        assertEquals("reviewer", subagentDisplayName(jsonObj("name" to "reviewer")))
        assertEquals("built-in", subagentSource(jsonObj("source" to "built-in")))
        assertEquals("user", subagentSource(jsonObj()))
        val override = jsonObj("modelId" to "big")
        assertEquals("big", subagentModelSelection(jsonObj("modelSelection" to jsonObj("modelId" to "small"), "modelSelectionOverride" to override))?.str("modelId"))
        assertEquals("small", subagentModelSelection(jsonObj("modelSelection" to jsonObj("modelId" to "small")))?.str("modelId"))
        assertNull(subagentModelSelection(jsonObj()))
    }

    @Test
    fun `search looks at names descriptions the model the path and the tools`() {
        val agent = jsonObj(
            "name" to "reviewer", "description" to "审查", "path" to "/home/.zcode/agents/reviewer.md", "scope" to "user", "source" to "user",
            "modelSelection" to jsonObj("providerId" to "p1", "modelId" to "big"), "tools" to listOf("Read", "Grep"),
        )
        assertTrue(matchesSubagentQuery("REVIEW", agent))
        assertTrue(matchesSubagentQuery("审查", agent))
        assertTrue(matchesSubagentQuery("p1/big", agent))
        assertTrue(matchesSubagentQuery(".zcode/agents", agent))
        assertTrue(matchesSubagentQuery("grep", agent))
        assertTrue(matchesSubagentQuery("", agent))
        assertFalse(matchesSubagentQuery("deploy", agent))
    }
}
