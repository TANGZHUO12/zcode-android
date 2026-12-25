package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.BuiltinMcp
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.StringsChatEn
import com.tangzhuo.zcode.ui.StringsChatTable
import com.tangzhuo.zcode.ui.composer.MentionSources
import com.tangzhuo.zcode.ui.uiText
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * 对话页这一片的文案（StringsChat）和原来写死中文的几处纯逻辑，切成英文走一遍：入口按语言取表、缺英文回落中文，
 * 工具调用的种类、折叠组头、技能的来源标签跟着语言变。中文那一边的结果由 ToolDisplayTest、ToolCollapseTest、
 * MentionSourcesTest 断言着（一条没改）；三张表对不对得上见 UiStringsCompletenessTest。
 */
class StringsChatEnglishTest {
    private val en = AppLanguage.EN_US

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    private fun toolRow(id: Long, status: String = "success"): ConversationRow =
        ConversationRow(jsonObj("rowId" to id, "kind" to "toolCall", "toolName" to "Bash", "status" to status))

    private fun reasoningRow(): ConversationRow = ConversationRow(jsonObj("rowId" to 100L, "kind" to "reasoning"))

    // ── 入口 ──────────────────────────────────────────────────────────────────

    @Test
    fun `entries are the Chinese originals by default and the English table under English`() {
        // 中文逐字照搬原来写死的那句；带数量的保留 {count}，在用的地方替换。
        assertEquals("调用工具", StringsChat.TOOL_KIND_FALLBACK)
        assertEquals("已执行 {count} 项", StringsChat.TOOL_GROUP_EXECUTED_OTHER)
        assertEquals("，{count} 个出错", StringsChat.TOOL_GROUP_FAILED_SUFFIX)
        assertEquals("切换模型：{model}", StringsChat.TIMELINE_MARKER_MODEL_CHANGE)
        // 默认语言下入口和中文表取到同一份。
        assertEquals(StringsChatTable.TOOL_KIND_FALLBACK, StringsChat.TOOL_KIND_FALLBACK)
        AppLanguage.current = en
        assertEquals("Tool call", StringsChat.TOOL_KIND_FALLBACK)
        assertEquals("Ran {count} steps", StringsChat.TOOL_GROUP_EXECUTED_OTHER)
        assertEquals(", {count} failed", StringsChat.TOOL_GROUP_FAILED_SUFFIX)
        assertEquals("Switched model: {model}", StringsChat.TIMELINE_MARKER_MODEL_CHANGE)
        // 中文表不受切换影响。
        assertEquals("调用工具", StringsChatTable.TOOL_KIND_FALLBACK)
    }

    @Test
    fun `a string read before the switch follows the language when it is read again`() {
        val before = StringsChat.TIMELINE_MARKER_FORK_NOTICE
        AppLanguage.current = en
        assertEquals("由另一个任务分叉而来", before)
        assertEquals("Forked from another task", StringsChat.TIMELINE_MARKER_FORK_NOTICE)
    }

    @Test
    fun `an entry whose English is still blank falls back to Chinese even in English mode`() {
        AppLanguage.current = en
        // 入口走的就是 uiText：英文表里那条是空的就用中文（新加词条还没翻的时候不露空的）。
        assertEquals(StringsChatTable.TIMELINE_MARKER_GOAL, uiText(StringsChatTable.TIMELINE_MARKER_GOAL, ""))
        assertEquals(StringsChatEn.TIMELINE_MARKER_GOAL, uiText(StringsChatTable.TIMELINE_MARKER_GOAL, StringsChatEn.TIMELINE_MARKER_GOAL))
    }

    // ── 工具调用的种类 ────────────────────────────────────────────────────────

    @Test
    fun `tool kinds follow the language`() {
        assertEquals("运行命令", ToolDisplay.kind("Bash"))
        AppLanguage.current = en
        assertEquals("Run command", ToolDisplay.kind("Bash"))
        assertEquals("Read file", ToolDisplay.kind("Read"))
        assertEquals("Write file", ToolDisplay.kind("Write"))
        assertEquals("Edit file", ToolDisplay.kind("Edit"))
        assertEquals("Fetch page", ToolDisplay.kind("WebFetch"))
        assertEquals("Search web", ToolDisplay.kind("WebSearch"))
        assertEquals("Send message", ToolDisplay.kind("SendMessage"))
        assertEquals("Ask", ToolDisplay.kind("AskUserQuestion"))
        assertEquals("Task", ToolDisplay.kind("TaskStop"))
        // 上游语言包里有同样一句的几个词用的是上游的英文。
        assertEquals("Search", ToolDisplay.kind("Grep"))
        assertEquals("SubAgent", ToolDisplay.kind("Agent"))
        assertEquals("Skill", ToolDisplay.kind("Skill"))
        assertEquals("Todos", ToolDisplay.kind("TodoWrite"))
        assertEquals("Plan", ToolDisplay.kind("EnterPlanMode"))
        assertEquals("Workflow", ToolDisplay.kind("CreateWorkflow"))
        // MCP 工具按服务名说人话；认不出的回退成「Tool call」，不把英文工具名糊上去。
        assertEquals("Documents", ToolDisplay.kind("mcp__zcode_documents__read_document"))
        assertEquals("Browser", ToolDisplay.kind("mcp__zcode_browser__document_screenshot"))
        assertEquals("Version control", ToolDisplay.kind("mcp__zcode_git__git_status"))
        assertEquals("Wireless debugging", ToolDisplay.kind("mcp__zcode_adbw__adbw_shell"))
        assertEquals("Media", ToolDisplay.kind("mcp__zcode_media__video_edit"))
        assertEquals("CLI tools", ToolDisplay.kind("mcp__zcode_cli__cli_run"))
        assertEquals("PDB debugging", ToolDisplay.kind("mcp__zcode_pdb__pdb_start"))
        assertEquals("JDB debugging", ToolDisplay.kind("mcp__zcode_jdb__jdb_start"))
        assertEquals("JS debugging", ToolDisplay.kind("mcp__zcode_js__js_start"))
        assertEquals("Tool call", ToolDisplay.kind("some_future_tool"))
        assertEquals("Tool call", ToolDisplay.kind(null))
        assertEquals("Tool call: zcode_plugin_x", ToolDisplay.kind("mcp__zcode_plugin_x__do_it"))
    }

    @Test
    fun `every builtin MCP server has a kind in English too`() {
        // 和 ToolDisplayTest 里中文的那条对称：以后往 data/BuiltinMcp.kt 加服务时，英文也得说人话，不能落回「Tool call」。
        AppLanguage.current = en
        for (server in BuiltinMcp.SERVER_NAMES) {
            val kind = ToolDisplay.kind("mcp__${server}__whatever")
            assertFalse("$server 的工具在英文界面里显示成了「$kind」，ToolDisplay.kind 里要补上它的名字", kind.startsWith("Tool call"))
        }
    }

    @Test
    fun `the one-line summary joins the kind and the model's intent in English`() {
        val bash = ConversationRow(
            jsonObj(
                "rowId" to 1L, "kind" to "toolCall", "toolName" to "Bash",
                "input" to jsonObj("command" to "ls", "description" to "跑一遍测试"),
            ),
        )
        assertEquals("运行命令 · 跑一遍测试", ToolDisplay.line(bash))
        AppLanguage.current = en
        // 简介是模型自己写的话，不翻。
        assertEquals("Run command · 跑一遍测试", ToolDisplay.line(bash))
    }

    // ── 折叠组头 ──────────────────────────────────────────────────────────────

    @Test
    fun `the collapsed group header counts steps in English with singular and plural`() {
        AppLanguage.current = en
        assertEquals("Reasoning", summarizeToolGroup(listOf(reasoningRow(), reasoningRow())))
        assertEquals("Ran 5 steps", summarizeToolGroup(List(5) { toolRow(it.toLong()) }))
        // 数量是 1 用 one 那条，其余用 other。
        assertEquals("Ran 1 step", summarizeToolGroup(listOf(toolRow(1))))
        assertEquals(
            "Ran 3 steps, 2 failed",
            summarizeToolGroup(listOf(toolRow(1), toolRow(2, status = "error"), toolRow(3, status = "cancelled"))),
        )
        assertEquals("Reasoning + ran 1 step", summarizeToolGroup(listOf(reasoningRow(), toolRow(1))))
    }

    // ── 提及面板里技能的来源标签 ──────────────────────────────────────────────

    @Test
    fun `skill source labels follow the language`() {
        assertEquals("工作区", MentionSources.skillSourceLabel("workspace"))
        AppLanguage.current = en
        assertEquals("Workspace", MentionSources.skillSourceLabel("workspace"))
        assertEquals("Plugin", MentionSources.skillSourceLabel("plugin"))
        assertEquals("User", MentionSources.skillSourceLabel(null))
        // 面板里的一行是「来源 · 描述」：来源换了语言，描述是技能自带的，不翻。
        val skills = listOf(jsonObj("id" to "p:review", "name" to "review", "description" to "Something else", "path" to "/h/.zcode/skills/review/SKILL.md", "scope" to "plugin"))
        assertEquals("Plugin · Something else", MentionSources.skillItems(skills).single().description)
    }
}
