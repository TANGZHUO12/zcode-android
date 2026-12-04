package com.tangzhuo.zcode.ui.composer

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 服务端返回的目录 → 面板候选。数据形状取自真机上实际返回的样本。 */
class MentionSourcesTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text) as JsonObject
    private fun list(text: String): List<JsonObject> = (Json.parseToJsonElement(text) as JsonArray).map { it as JsonObject }

    @Test
    fun `only zcode's own skills are offered`() {
        assertTrue(MentionSources.isZcodeSkill("glm:x", "/h/.zcode/skills/x/SKILL.md", "user"))
        assertTrue(MentionSources.isZcodeSkill(null, "/h/.zcode/cli/plugins/cache/p/s/SKILL.md", "user"))
        assertTrue(MentionSources.isZcodeSkill("p:9", "/elsewhere/SKILL.md", "plugin"))
        assertTrue(MentionSources.isZcodeSkill("glm:9", "\\h\\.zcode\\skills\\x\\SKILL.md", null))
        assertFalse(MentionSources.isZcodeSkill("other:9", "/elsewhere/SKILL.md", "user"))
    }

    @Test
    fun `same named skills collapse with workspace first`() {
        val skills = list(
            """
            [
              {"id":"u:review","name":"Review","description":"用户写的","path":"/h/.zcode/skills/review/SKILL.md","scope":"user"},
              {"id":"p:review","name":"review","description":"插件带的","path":"/h/.zcode/cli/plugins/cache/p/skills/review/SKILL.md","scope":"plugin"},
              {"id":"w:deploy","name":"deploy","description":"","path":"/w/.zcode/skills/deploy/SKILL.md","scope":"workspace"}
            ]
            """.trimIndent(),
        )
        val items = MentionSources.skillItems(skills)
        // 同名只留一个，插件来源的排在用户来源前面；没有描述的只显示来源。
        assertEquals(listOf("p:review", "w:deploy"), items.map { it.id.removePrefix("skill:") })
        assertEquals("插件 · 插件带的", items[0].description)
        assertEquals("工作区", items[1].description)
        assertEquals("[\$review](/h/.zcode/cli/plugins/cache/p/skills/review/SKILL.md)", items[0].markdown)
        assertEquals("[\$deploy](/w/.zcode/skills/deploy/SKILL.md)", items[1].markdown)
        assertEquals(MentionCategory.Skills, items[0].category)
    }

    @Test
    fun `official builtin skills show the bundled chinese description`() {
        val skills = listOf(
            json("""{"id":"a","name":"design","description":"Design workflow for workspace deliverables…","path":"/h/.zcode/cli/plugins/cache/zcode-plugins-official/design-plugin/0.1.0/skills/design/SKILL.md","scope":"plugin"}"""),
            json("""{"id":"b","name":"other-skill","description":"Something else","path":"/h/.zcode/cli/plugins/cache/someone-else/tools-plugin/0.1.0/skills/other-skill/SKILL.md","scope":"plugin","pluginName":"someone-else"}"""),
            json("""{"id":"c","name":"brainstorming","description":"Use before any creative work","path":"/x/skills/brainstorming/SKILL.md","scope":"plugin","pluginName":"superpowers"}"""),
        )
        val descriptions = MentionSources.skillItems(skills).map { it.description }
        assertTrue(descriptions[0].startsWith("插件 · 设计工作流"))
        assertEquals("插件 · Something else", descriptions[1])
        assertTrue(descriptions[2].startsWith("插件 · 在任何创造性工作前使用"))
    }

    @Test
    fun `slash skills carry the dollar sign`() {
        val suggestions = MentionSources.skillSuggestions(listOf(json("""{"id":"u:code-review","name":"code-review","description":"审查代码","path":"/h/.zcode/skills/cr/SKILL.md","scope":"user"}""")))
        assertEquals(PromptSuggestion("skill:u:code-review", PromptTrigger.Slash, "code-review", "\$code-review", "用户 · 审查代码", listOf("code-review", "审查代码", "user", "skill", "skills"), path = "/h/.zcode/skills/cr/SKILL.md"), suggestions.single())
    }

    @Test
    fun `plugins are enabled only and conflicts are visible but disabled`() {
        val plugins = list(
            """
            [
              {"pluginId":"browser-use@zcode-plugins-official","name":"browser-use","marketplace":"zcode-plugins-official","enabled":true,"conflictingPluginIds":[],"skillQualifiedNames":[],"mcpServerNames":[],"subagentNames":[],"displayName":"Browser Use","displayNameI18n":{"zh-CN":"浏览器使用"},"description":"Control the built-in browser","descriptionI18n":{"zh-CN":"控制内置浏览器"}},
              {"pluginId":"old@mine","name":"old-plugin","marketplace":"mine","enabled":false,"conflictingPluginIds":[],"skillQualifiedNames":[],"mcpServerNames":[],"subagentNames":[]},
              {"pluginId":"a@x","name":"zcode-mcp-server","marketplace":"x","enabled":true,"conflictingPluginIds":["a@y"],"skillQualifiedNames":[],"mcpServerNames":[],"subagentNames":[]}
            ]
            """.trimIndent(),
        )
        val items = MentionSources.pluginItems(plugins)
        assertEquals(listOf("browser-use@zcode-plugins-official", "a@x"), items.map { it.value })
        assertEquals("浏览器使用", items[0].displayLabel)
        assertEquals("browser-use", items[0].label)
        assertEquals("控制内置浏览器", items[0].description)
        assertEquals("[@browser-use](plugin://browser-use@zcode-plugins-official)", items[0].markdown)
        assertEquals("ZCode MCP Server", items[1].displayLabel)
        assertTrue(items[1].disabled)
        assertEquals("同名插件冲突，暂不可引用", items[1].disabledReason)
        assertFalse(items[0].disabled)
    }

    @Test
    fun `localized text falls back from exact language to language prefix to the base`() {
        assertEquals("中文", MentionSources.localizedText("English", json("""{"zh-CN":"中文","en-US":"English"}""")))
        assertEquals("中文", MentionSources.localizedText("English", json("""{"zh-TW":"中文"}""")))
        assertEquals("English", MentionSources.localizedText("English", json("""{"ja-JP":"日本語"}""")))
        assertNull(MentionSources.localizedText(null, null))
    }

    @Test
    fun `slash commands come from the catalog with their input hint as the label`() {
        val commands = list(
            """
            [
              {"name":"goal","description":"Show or set the current session goal.","inputHint":"/goal [pause|resume|clear|replace <objective>|<objective>]","source":"builtin"},
              {"name":"/workflow","description":"Design and launch a dynamic workflow for a task.","inputHint":"/workflow [what the workflow should accomplish]","source":"builtin"},
              {"name":"plan","description":"Old entry","inputHint":"/plan"},
              {"name":"compact","description":"Compact the current conversation with optional instructions.","inputHint":"/compact [instructions]","source":"builtin"}
            ]
            """.trimIndent(),
        )
        val suggestions = MentionSources.commandSuggestions(commands)
        assertEquals(listOf("slash:goal", "slash:workflow", "slash:compact"), suggestions.map { it.id })
        // 智能体有时会把命令名连斜杠一起报回来；前导斜杠要去掉，不然插进去会变成两个。
        assertEquals("workflow", suggestions[1].value)
        assertEquals("/goal [pause|resume|clear|replace <objective>|<objective>]", suggestions[0].label)
        assertEquals(listOf("compact", "Compact the current conversation with optional instructions.", "/compact [instructions]"), suggestions[2].keywords)
        assertEquals(PromptTrigger.Slash, suggestions[0].trigger)
    }

    @Test
    fun `subagents are enabled only and sources are labelled`() {
        val agents = list(
            """
            [
              {"id":"built-in:built-in:general-purpose","name":"general-purpose","description":"General-purpose agent for researching complex questions.","path":"built-in:general-purpose","scope":"built-in","source":"built-in","enabled":true},
              {"id":"built-in:built-in:explore","name":"Explore","description":"Read-only search agent for broad fan-out searches.","path":"built-in:Explore","scope":"built-in","source":"built-in","enabled":true},
              {"id":"u:off","name":"off","description":"","path":"/h/.zcode/agents/off.md","scope":"user","source":"user","enabled":false},
              {"id":"u:reviewer","name":"reviewer","description":"Looks at diffs.","path":"/h/.zcode/agents/reviewer.md","scope":"user","source":"user","enabled":true,"modelSelection":{"providerId":"p","modelId":"m"}}
            ]
            """.trimIndent(),
        )
        val suggestions = MentionSources.subagentSuggestions(agents)
        assertEquals(listOf("general-purpose", "Explore", "reviewer"), suggestions.map { it.value })
        assertEquals("Built-in · General-purpose agent for researching complex questions.", suggestions[0].description)
        assertEquals("User · Looks at diffs.", suggestions[2].description)
        assertTrue(suggestions[2].keywords.contains("p/m"))
        assertEquals("subagent:u:reviewer", suggestions[2].id)
    }

    @Test
    fun `files in the workspace use relative paths and files elsewhere use absolute paths`() {
        val entries = list(
            """
            [
              {"name":"app.ts","path":"/w/src/app.ts","relativePath":"src/app.ts","type":"file"},
              {"name":"src","path":"/w/src","relativePath":"src","type":"directory"}
            ]
            """.trimIndent(),
        )
        val inWorkspace = MentionSources.fileItems(entries, "/w", "/w")
        assertEquals("[app.ts](./src/app.ts)", inWorkspace[0].markdown)
        assertEquals("[src](./src/)", inWorkspace[1].markdown)
        assertEquals("directory", inWorkspace[1].data?.kind)
        assertEquals("src/app.ts", inWorkspace[0].value)
        assertEquals(listOf("src/app.ts", "/w/src/app.ts"), inWorkspace[0].keywords)

        val inAdditionalRoot = MentionSources.fileItems(entries, "/w", "/other")
        assertEquals("[app.ts](/w/src/app.ts)", inAdditionalRoot[0].markdown)
        assertEquals("/w/src/app.ts", inAdditionalRoot[0].value)
        assertEquals("w", inAdditionalRoot[0].data?.rootName)
    }

    @Test
    fun `the same file found in two roots appears once`() {
        val a = MentionSources.fileItems(listOf(json("""{"name":"a.ts","path":"/w/a.ts","relativePath":"a.ts","type":"file"}""")), "/w", "/w").single()
        val items = MentionSources.uniqueFiles(listOf(a, a))
        assertEquals(1, items.size)
    }

    @Test
    fun `sessions come from the task list with the current workspace first`() {
        val tasks = list(
            """
            [
              {"taskId":"sess_old","title":"旧任务","workspacePath":"/other","createdAt":1,"updatedAt":2,"projectId":"p"},
              {"taskId":"sess_new","title":"#sess_new","workspacePath":"/home","createdAt":5,"updatedAt":4,"projectId":"p","model":"m","provider":"glm"},
              {"taskId":"sess_moved","title":"迁移来的","workspacePath":"/home","createdAt":9,"updatedAt":9,"migrationSource":"claudeCode"},
              {"taskId":"sess_dup","title":"重复的新","workspacePath":"/home","createdAt":3,"updatedAt":8},
              {"taskId":"sess_dup","title":"重复的旧","workspacePath":"/home","createdAt":3,"updatedAt":1}
            ]
            """.trimIndent(),
        )
        val items = MentionSources.sessionItems(tasks, "/home")
        // 当前工作区的排前面（其中按最近更新）；从别处迁移来的不列。
        assertEquals(listOf("sess_dup", "sess_new", "sess_old"), items.map { it.value })
        assertEquals("重复的新", items[0].label)
        // 标题只是会话 ID 时退回兜底名。
        assertEquals("Untitled session", items[1].label)
        assertEquals("[#Untitled session](#sess_new)", items[1].markdown)
        assertEquals("[#旧任务](#sess_old)", items[2].markdown)
        assertEquals("home", items[1].description)
        assertEquals(MentionCategory.Sessions, items[0].category)
    }
}
