package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** MCP 页的纯逻辑（对照上游 `mcpSettingsShared.ts`、`McpServerList.tsx`、`McpSettingsSection.tsx`）。 */
class McpLogicTest {
    private val userRecord = jsonObj("source" to "zcodeagentmcp", "scope" to "user", "name" to "mem")

    @Test
    fun `saving needs a name and a command or a url depending on the type`() {
        assertTrue(McpForm(name = "s", type = MCP_TYPE_STDIO, command = "npx").canSave())
        assertFalse(McpForm(name = "s", type = MCP_TYPE_STDIO).canSave())
        assertTrue(McpForm(name = "s", type = MCP_TYPE_HTTP, url = "https://x/mcp").canSave())
        assertTrue(McpForm(name = "s", type = MCP_TYPE_SSE, url = "https://x/sse").canSave())
        assertFalse(McpForm(name = "s", type = MCP_TYPE_HTTP).canSave())
        assertFalse(McpForm(name = "  ", type = MCP_TYPE_HTTP, url = "https://x").canSave())
    }

    @Test
    fun `a stdio config carries the command split arguments and env and drops what does not parse`() {
        val config = McpForm(
            name = "mem", type = MCP_TYPE_STDIO, command = " npx ", args = "  -y   @scope/server-memory ",
            env = """{"MY_API_KEY":"k"}""", headers = "not json", timeoutMs = "30000",
        ).toConfig()
        assertEquals("stdio", config.str("type"))
        assertEquals("npx", config.str("command"))
        assertEquals(listOf("-y", "@scope/server-memory"), config.strings("args"))
        assertEquals("k", config.sub("env")?.str("MY_API_KEY"))
        assertEquals(30000, (config["timeoutMs"] as JsonPrimitive).intOrNull)
        // 请求头不是合法的 JSON 对象、协议版本是「自动」：都不写。
        assertFalse("headers" in config)
        assertFalse("protocolVersion" in config)
        assertFalse("url" in config)
    }

    @Test
    fun `a remote config carries the url and headers and leaves out the command`() {
        val config = McpForm(name = "r", type = MCP_TYPE_SSE, url = " https://x/sse ", headers = """{"Authorization":"Bearer t"}""", timeoutMs = "0", protocolVersion = MCP_PROTOCOL_LEGACY).toConfig()
        assertEquals("sse", config.str("type"))
        assertEquals("https://x/sse", config.str("url"))
        assertEquals("Bearer t", config.sub("headers")?.str("Authorization"))
        assertEquals("legacy", config.str("protocolVersion"))
        assertFalse("command" in config)
        assertFalse("args" in config)
        // 超时不是正整数就不写。
        assertFalse("timeoutMs" in config)
        assertFalse("timeoutMs" in McpForm(name = "r", type = MCP_TYPE_HTTP, url = "u", timeoutMs = "-5").toConfig())
        assertFalse("timeoutMs" in McpForm(name = "r", type = MCP_TYPE_HTTP, url = "u", timeoutMs = "soon").toConfig())
    }

    @Test
    fun `fields the form does not show are carried over and the old disabled marker is not rewritten by the form`() {
        val record = jsonObj(
            "name" to "notion", "scope" to "user",
            "config" to jsonObj("type" to "http", "url" to "https://mcp.notion.com", "oauth" to jsonObj("clientId" to "abc"), "enable" to false),
        )
        val form = McpForm.fromRecord(record)
        assertEquals("notion", form.name)
        assertEquals(MCP_TYPE_HTTP, form.type)
        assertEquals("https://mcp.notion.com", form.url)
        val saved = form.toConfig()
        assertEquals("abc", saved.sub("oauth")?.str("clientId"))
    }

    @Test
    fun `the type is read from the record the way the upstream form does`() {
        fun typeOf(vararg pairs: Pair<String, Any?>) = McpForm.fromRecord(jsonObj("name" to "x", "config" to jsonObj(*pairs))).type
        assertEquals(MCP_TYPE_SSE, typeOf("type" to "sse", "url" to "u"))
        assertEquals(MCP_TYPE_STDIO, typeOf("command" to "npx"))
        assertEquals(MCP_TYPE_STDIO, typeOf("type" to "http", "command" to "npx"))
        assertEquals(MCP_TYPE_HTTP, typeOf("url" to "u"))
        assertEquals(MCP_TYPE_HTTP, typeOf("type" to "streamableHttp", "url" to "u"))
        assertEquals(MCP_PROTOCOL_MODERN, McpForm.fromRecord(jsonObj("name" to "x", "config" to jsonObj("url" to "u", "protocolVersion" to "2026-07-28"))).protocolVersion)
        assertEquals(MCP_PROTOCOL_AUTO, McpForm.fromRecord(jsonObj("name" to "x", "config" to jsonObj("url" to "u", "protocolVersion" to "bogus"))).protocolVersion)
    }

    @Test
    fun `a JSON object text is parsed or ignored`() {
        assertEquals(jsonObj("a" to 1), jsonObjectOrNull(""" {"a":1} """))
        assertNull(jsonObjectOrNull(""))
        assertNull(jsonObjectOrNull("   "))
        assertNull(jsonObjectOrNull("[1]"))
        assertNull(jsonObjectOrNull("null"))
        assertNull(jsonObjectOrNull("{oops"))
    }

    @Test
    fun `the JSON mode accepts three shapes of text`() {
        val wrapped = parseMcpJson("""{"mcpServers": {"mem": {"command": "npx"}}}""", "fallback")
        assertEquals("mem", wrapped.getOrThrow().name)
        assertEquals("npx", wrapped.getOrThrow().config.str("command"))

        val single = parseMcpJson("""{"mem": {"url": "https://x"}}""", "fallback")
        assertEquals("mem", single.getOrThrow().name)

        val bare = parseMcpJson("""{"command": "npx", "args": ["-y", "x"]}""", "fallback")
        assertEquals("fallback", bare.getOrThrow().name)
        assertEquals("npx", bare.getOrThrow().config.str("command"))
        // 贴进来的配置原样保存，不经表单。
        assertEquals(listOf("-y", "x"), bare.getOrThrow().config.strings("args"))
    }

    @Test
    fun `the JSON mode explains what is wrong with the text`() {
        fun error(text: String, fallback: String = "fallback") = parseMcpJson(text, fallback).exceptionOrNull()?.message
        assertEquals(Texts.MCP_JSON_ONE_SERVER, error("""{"mcpServers": {"a": {"command": "x"}, "b": {"command": "y"}}}"""))
        assertEquals(Texts.MCP_JSON_ONE_SERVER, error("""{"mcpServers": {}}"""))
        assertEquals(Texts.MCP_JSON_NOT_SERVER, error("[1, 2]"))
        assertEquals(Texts.MCP_JSON_NOT_SERVER, error("\"just text\""))
        assertEquals(Texts.MCP_JSON_NEED_NAME, error("""{"command": "npx"}""", ""))
        assertEquals(Zh.SETTINGS_MCP_FORM_JSON_PARSE_ERROR, error("{oops"))
    }

    @Test
    fun `the transport is inferred and the description depends on the scope`() {
        assertEquals(MCP_TYPE_STDIO, mcpTransport(jsonObj("command" to "npx")))
        assertEquals(MCP_TYPE_SSE, mcpTransport(jsonObj("type" to "sse", "url" to "u")))
        assertEquals(MCP_TYPE_HTTP, mcpTransport(jsonObj("url" to "u")))
        assertEquals("?", mcpTransport(jsonObj()))

        val stdio = jsonObj("scope" to "user", "config" to jsonObj("command" to "npx", "args" to listOf("-y", "pkg")))
        assertEquals("stdio · npx -y pkg", mcpDescription(stdio))
        assertEquals("http · https://x/mcp", mcpDescription(jsonObj("scope" to "user", "config" to jsonObj("url" to "https://x/mcp"))))
        assertEquals("stdio", mcpDescription(jsonObj("scope" to "workspace", "config" to jsonObj("command" to "npx", "args" to listOf("-y")))))
        assertEquals("http", mcpDescription(jsonObj("scope" to "user", "config" to jsonObj("type" to "http"))))
    }

    @Test
    fun `the status dot has five shades`() {
        val record = userRecord
        assertEquals(McpStatusTone.Idle, mcpStatusTone(record, null))
        assertEquals(McpStatusTone.Connected, mcpStatusTone(record, jsonObj("status" to "connected")))
        assertEquals(McpStatusTone.Connecting, mcpStatusTone(record, jsonObj("status" to "connecting")))
        assertEquals(McpStatusTone.Error, mcpStatusTone(record, jsonObj("status" to "error")))
        assertEquals(McpStatusTone.Attention, mcpStatusTone(record, jsonObj("status" to "attention")))
        assertEquals(McpStatusTone.Attention, mcpStatusTone(record, jsonObj("status" to "untrusted")))
        assertEquals(McpStatusTone.Attention, mcpStatusTone(record, jsonObj("status" to "disconnected", "workspaceTrust" to jsonObj("trusted" to false))))
        assertEquals(McpStatusTone.Idle, mcpStatusTone(record, jsonObj("status" to "disconnected", "workspaceTrust" to jsonObj("trusted" to true))))
        assertEquals(McpStatusTone.Idle, mcpStatusTone(record, jsonObj("status" to "disabled")))
    }

    @Test
    fun `each failure kind has its line and unknown ones use the generic one`() {
        assertEquals(Zh.SETTINGS_MCP_FAILURE_RUNTIME_UNAVAILABLE, mcpFailureLabel("runtime_unavailable"))
        assertEquals(Zh.SETTINGS_MCP_FAILURE_PROCESS_START_FAILED, mcpFailureLabel("process_start_failed"))
        assertEquals(Zh.SETTINGS_MCP_FAILURE_TOOL_LIST_FAILED, mcpFailureLabel("tool_list_failed"))
        assertEquals(Zh.SETTINGS_MCP_FAILURE_STATUS_UNAVAILABLE, mcpFailureLabel("status_unavailable"))
        assertEquals(Zh.SETTINGS_MCP_STATUS_ERROR_REASON, mcpFailureLabel("timeout"))
        assertEquals(Zh.SETTINGS_MCP_STATUS_ERROR_REASON, mcpFailureLabel(null))
    }

    @Test
    fun `enabled is read from the record then the config in both spellings`() {
        fun with(vararg extra: Pair<String, Any?>) = JsonObject(userRecord + jsonObj(*extra))
        assertTrue(mcpEnabled(userRecord))
        assertTrue(mcpEnabled(with("enabled" to true)))
        assertFalse(mcpEnabled(with("enabled" to false)))
        assertTrue(mcpEnabled(jsonObj("name" to "x", "config" to jsonObj("enabled" to true))))
        assertFalse(mcpEnabled(jsonObj("name" to "x", "config" to jsonObj("enabled" to false))))
        assertTrue(mcpEnabled(jsonObj("name" to "x", "config" to jsonObj("enable" to true))))
        assertFalse(mcpEnabled(jsonObj("name" to "x", "config" to jsonObj("enable" to false))))
        // 记录自己的说法优先于配置里的。
        assertTrue(mcpEnabled(jsonObj("enabled" to true, "config" to jsonObj("enable" to false))))
    }

    @Test
    fun `records belong to the user page or to their own project page`() {
        assertTrue(mcpInScope(jsonObj("scope" to "user"), userScope = true, projectPath = null))
        assertTrue(mcpInScope(jsonObj("scope" to "common"), userScope = true, projectPath = null))
        assertFalse(mcpInScope(jsonObj("scope" to "workspace"), userScope = true, projectPath = null))
        assertTrue(mcpInScope(jsonObj("scope" to "workspace", "projectPath" to "/p"), userScope = false, projectPath = "/p"))
        assertTrue(mcpInScope(jsonObj("scope" to "workspace"), userScope = false, projectPath = "/p"))
        assertFalse(mcpInScope(jsonObj("scope" to "workspace", "projectPath" to "/other"), userScope = false, projectPath = "/p"))
        assertFalse(mcpInScope(jsonObj("scope" to "user"), userScope = false, projectPath = "/p"))
    }
}
