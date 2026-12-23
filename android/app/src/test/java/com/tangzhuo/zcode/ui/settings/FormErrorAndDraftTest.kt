package com.tangzhuo.zcode.ui.settings

import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 错误态输入的真实状态测试：
 * 1. 表单字段错误只标记对应出错的输入框（不整行误伤，也不改输入值）；
 * 2. 表单 ↔ JSON 切换既不把表单内容冲成空白，也绝不在用户改过 JSON（含解析错误态）时用表单序列化覆盖草稿；
 * 3. MCP 错误态只改变错误标记与描边状态，不改动用户输入文本。
 */
class FormErrorAndDraftTest {

    @Test
    fun `argRowInputErrors maps each ArgRowError to the single offending field only`() {
        assertEquals(false to false, argRowInputErrors(null))
        assertEquals(true to false, argRowInputErrors(ArgRowError.EMPTY_NAME))
        assertEquals(true to false, argRowInputErrors(ArgRowError.DUPLICATE_NAME))
        assertEquals(false to true, argRowInputErrors(ArgRowError.INVALID_DEFAULT))
    }

    @Test
    fun `entering JSON mode seeds current form values and round trips through parseMcpJson`() {
        val form = McpForm(
            name = "memory",
            type = MCP_TYPE_STDIO,
            command = "npx",
            args = "-y @modelcontextprotocol/server-memory",
            timeoutMs = "30000",
        )
        val seeded = mcpJsonDraftOnEnterJson(McpJsonDraft("", dirty = false), form)
        assertFalse("首次从表单切到 JSON 不应是空白", seeded.text.isBlank())
        assertFalse(seeded.dirty)
        val parsed = parseMcpJson(seeded.text, form.name).getOrThrow()
        assertEquals("memory", parsed.name)
        assertEquals(JsonPrimitive("npx"), parsed.config["command"])
        assertEquals(form.toConfig()["args"], parsed.config["args"])

        // 未改 JSON 时再次进入：内容幂等，且若表单在 JSON 关闭期间改了，重新同步表单新值。
        val again = mcpJsonDraftOnEnterJson(McpJsonDraft(seeded.text, false), form)
        assertEquals(seeded.text, again.text)
        val editedForm = form.copy(command = "node")
        val resynced = mcpJsonDraftOnEnterJson(McpJsonDraft("", false), editedForm)
        assertEquals(JsonPrimitive("node"), parseMcpJson(resynced.text, editedForm.name).getOrThrow().config["command"])
    }

    @Test
    fun `user JSON draft in error state is never overwritten when toggling modes`() {
        val form = McpForm(name = "memory", command = "form-command")
        val invalidDraft = "{ \"memory\": { \"command\": broken json... "
        val dirty = McpJsonDraft(invalidDraft, dirty = true)
        val result = mcpJsonDraftOnEnterJson(dirty, form)
        assertEquals("错误态草稿原样保留，不能被表单序列化覆盖", invalidDraft, result.text)
        assertTrue(result.dirty)
        // 文本本身仍处于解析错误态（错误标记由视图持有，不被清掉或篡改输入）。
        assertTrue(parseMcpJson(result.text, form.name).isFailure)

        // 用户改过且合法的自定义 JSON 同样保留，不被表单值冲掉。
        val customJson = "{\"custom-server\":{\"command\":\"python3\",\"args\":[\"-m\",\"srv\"]}}"
        val customResult = mcpJsonDraftOnEnterJson(McpJsonDraft(customJson, dirty = true), form)
        assertEquals(customJson, customResult.text)
        assertEquals("python3", parseMcpJson(customResult.text, form.name).getOrThrow().config["command"]?.let { (it as JsonPrimitive).content })
    }
}
