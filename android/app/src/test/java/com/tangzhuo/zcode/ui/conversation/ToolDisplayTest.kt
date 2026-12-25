package com.tangzhuo.zcode.ui.conversation

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.tangzhuo.zcode.data.BuiltinMcp
import com.tangzhuo.zcode.data.ConversationRow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 工具调用显示成人话（`ToolDisplay`，1.5.9）：种类是中文、简介优先用模型写的意图、原始命令只当次要小字。
 * 说法照桌面端 `ToolCallBlocks/renderers/execute.tsx`。
 */
class ToolDisplayTest {
    private fun row(tool: String?, input: JsonObject? = null, inputText: String? = null): ConversationRow {
        val json = buildJsonObject {
            put("rowId", "r1")
            put("kind", "toolCall")
            if (tool != null) put("toolName", tool)
            if (inputText != null) put("inputText", inputText)
            if (input != null) put("input", input)
        }
        return ConversationRow(json)
    }

    @Test
    fun `the kind is a short Chinese word, never the English tool name`() {
        assertEquals("运行命令", ToolDisplay.kind("Bash"))
        assertEquals("读取文件", ToolDisplay.kind("Read"))
        assertEquals("写入文件", ToolDisplay.kind("Write"))
        assertEquals("修改文件", ToolDisplay.kind("Edit"))
        assertEquals("搜索", ToolDisplay.kind("Grep"))
        assertEquals("抓取网页", ToolDisplay.kind("WebFetch"))
        assertEquals("子智能体", ToolDisplay.kind("Agent"))
        // MCP 工具按服务名说人话。
        assertEquals("文档", ToolDisplay.kind("mcp__zcode_documents__read_document"))
        assertEquals("浏览器", ToolDisplay.kind("mcp__zcode_browser__document_screenshot"))
        assertEquals("版本管理", ToolDisplay.kind("mcp__zcode_git__git_status"))
        assertEquals("Python", ToolDisplay.kind("mcp__zcode_python__python_run"))
        assertEquals("NAS", ToolDisplay.kind("mcp__nas__nas_run"))
        // 1.6.8：1.6.5 的无线调试、1.6.6 的 CLI 和媒体三个内置服务补上中文名（以前显示成「调用 zcode_adbw」）。
        assertEquals("无线调试", ToolDisplay.kind("mcp__zcode_adbw__adbw_shell"))
        assertEquals("媒体", ToolDisplay.kind("mcp__zcode_media__video_edit"))
        assertEquals("命令行工具", ToolDisplay.kind("mcp__zcode_cli__cli_run"))
        assertEquals("PDB 调试", ToolDisplay.kind("mcp__zcode_pdb__pdb_start"))
        assertEquals("JDB 调试", ToolDisplay.kind("mcp__zcode_jdb__jdb_start"))
        assertEquals("JS 调试", ToolDisplay.kind("mcp__zcode_js__js_start"))
        // 认不出的（插件、以后新加的工具）回退成一句中文，不把英文工具名糊上去。
        assertEquals("调用工具", ToolDisplay.kind("some_future_tool"))
        assertEquals("调用工具", ToolDisplay.kind(null))
        assertEquals("调用 zcode_plugin_x", ToolDisplay.kind("mcp__zcode_plugin_x__do_it"))
    }

    @Test
    fun `every builtin MCP server has a Chinese kind`() {
        // 名单以 data/BuiltinMcp.kt 为准：以后往那里加服务时，这里必须有对应的中文名，否则新服务的工具在对话里又显示成「调用 zcode_xxx」。
        for (server in BuiltinMcp.SERVER_NAMES) {
            val kind = ToolDisplay.kind("mcp__${server}__whatever")
            assertFalse("$server 的工具在对话里显示成了「$kind」，ToolDisplay.kind 里要补上它的中文名", kind.startsWith("调用"))
        }
    }

    @Test
    fun `debug tools show their expression main class or breakpoint class`() {
        val pdb = row("mcp__zcode_pdb__pdb_print", buildJsonObject { put("expression", "items[0]") })
        assertEquals("PDB 调试 · items[0]", ToolDisplay.line(pdb))
        val jdb = row("mcp__zcode_jdb__jdb_start", buildJsonObject { put("mainClass", "demo.Main") })
        assertEquals("JDB 调试 · demo.Main", ToolDisplay.line(jdb))
        val point = row("mcp__zcode_jdb__jdb_break", buildJsonObject { put("className", "demo.Main") })
        assertEquals("JDB 调试 · demo.Main", ToolDisplay.line(point))
    }

    @Test
    fun `the intent is what the model said it was doing, not the command`() {
        val bash = row("Bash", buildJsonObject {
            put("command", "cd /w && pnpm test --reporter=dot 2>&1 | tail -20")
            put("description", "跑一遍测试，看刚才改的地方有没有弄坏别的")
        })
        assertEquals("跑一遍测试，看刚才改的地方有没有弄坏别的", ToolDisplay.intent(bash))
        // 原始命令另外取，仍然是完整的（只是显示时截一行）。
        assertEquals("cd /w && pnpm test --reporter=dot 2>&1 | tail -20", ToolDisplay.command(bash))
        // 组头用的一行：种类 · 简介。
        assertEquals("运行命令 · 跑一遍测试，看刚才改的地方有没有弄坏别的", ToolDisplay.line(bash))
    }

    @Test
    fun `the intent falls back to the target of the tool`() {
        assertEquals("报告.docx", ToolDisplay.intent(row("Read", buildJsonObject { put("file_path", "/w/报告.docx") })))
        assertEquals("TODO", ToolDisplay.intent(row("Grep", buildJsonObject { put("pattern", "TODO") })))
        assertEquals("https://example.com/a", ToolDisplay.intent(row("WebFetch", buildJsonObject { put("url", "https://example.com/a") })))
        assertEquals("go-projects", ToolDisplay.intent(row("Skill", buildJsonObject { put("skill", "go-projects") })))
        assertNull(ToolDisplay.intent(row("TodoWrite", buildJsonObject { put("todos", "[]") })))
    }

    @Test
    fun `old rows without a structured input use the command line for command tools only`() {
        // 只有 inputText 的老数据：命令类工具的第一行当简介和命令都行；别的工具不猜。
        val bash = row("Bash", inputText = "ls -la\ncd /w")
        assertEquals("ls -la", ToolDisplay.intent(bash))
        assertEquals("ls -la", ToolDisplay.command(bash))
        assertNull(ToolDisplay.intent(row("Read", inputText = "/w/a.txt")))
        assertNull(ToolDisplay.command(row("Read", inputText = "/w/a.txt")))
    }

    @Test
    fun `long text is clipped to one line`() {
        val long = "字".repeat(200)
        val intent = ToolDisplay.intent(row("Write", buildJsonObject { put("description", long) }))!!
        assertEquals(80, intent.length)
        assertEquals("…", intent.takeLast(1))
        // 多行的简介只留第一行。
        assertEquals("第一行", ToolDisplay.intent(row("Bash", buildJsonObject { put("description", "第一行\n第二行") })))
    }

    @Test
    fun `a file path as the target shows just the file name`() {
        assertEquals("b.xlsx", ToolDisplay.intent(row("Write", buildJsonObject { put("file_path", "/w/deep/dir/b.xlsx") })))
        assertEquals("a.pptx", ToolDisplay.intent(row("Read", buildJsonObject { put("path", "/w/a.pptx") })))
    }
}
