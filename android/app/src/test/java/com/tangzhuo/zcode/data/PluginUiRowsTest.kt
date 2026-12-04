package com.tangzhuo.zcode.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 带界面的插件：工具行里和插件界面有关的判定（[PluginUiRows]，上游 `pluginUiToolFeed.ts` 的移植）。
 * 什么时候自动开面板、哪些行归这个面板、要喂给页面的内容怎么取。
 */
class PluginUiRowsTest {
    private val resource = "ui://deckcraft/panel.html"

    /** 一行带界面的工具调用。[surface] 为空就是「一次调用的那一页」。 */
    private fun call(id: Int, status: String = "success", mode: String = "fullscreen", surface: String? = "deckcraft.panel", isError: Boolean = false, content: String? = null, uri: String = resource): ConversationRow =
        ConversationRow(
            buildJsonObject {
                put("rowId", id.toLong())
                put("kind", "toolCall")
                put("toolCallId", "call-$id")
                put("status", status)
                put("output", buildJsonObject { put("text", "done") })
                put("input", buildJsonObject { put("deck", "a") })
                put("productTurnId", "t1")
                put("display", buildJsonObject {
                    put("kind", "mcp_tool")
                    put("serverName", "deckcraft")
                    put("ui", buildJsonObject {
                        put("pluginId", "deckcraft")
                        put("resourceUri", uri)
                        if (surface != null) put("surface", surface)
                        put("preferredDisplayMode", mode)
                        if (isError) put("isError", true)
                        if (content != null) put("content", content)
                    })
                })
            },
        )

    private fun textOf(content: JsonArray, index: Int = 0): String = content[index].jsonObject["text"]!!.jsonPrimitive.content

    @Test
    fun `presentation only matches tool calls that show a plugin ui`() {
        val user = ConversationRow(buildJsonObject { put("rowId", 1); put("kind", "userInput"); put("text", "hi") })
        assertNull(PluginUiRows.presentation(user))
        val other = ConversationRow(buildJsonObject { put("rowId", 1); put("kind", "toolCall"); put("display", buildJsonObject { put("kind", "other") }) })
        assertNull(PluginUiRows.presentation(other))
        val noDisplay = ConversationRow(JsonObject(call(1).json - "display"))
        assertNull(PluginUiRows.presentation(noDisplay))
        val shown = PluginUiRows.presentation(call(1))
        assertNotNull(shown)
        assertEquals("deckcraft", shown!!.pluginId)
        assertEquals("deckcraft", shown.serverName)
        assertEquals(resource, shown.resourceUri)
    }

    @Test
    fun `a successful fullscreen call opens the panel for its own session and surface`() {
        val target = PluginUiRows.openRequest(call(7), "sess-1", "/ws/a")
        assertNotNull(target)
        assertEquals("sess-1", target!!.sessionId)
        assertEquals("/ws/a", target.workspacePath)
        assertEquals("deckcraft", target.pluginId)
        assertEquals("deckcraft.panel", target.surfaceId)
        assertEquals("call-7", target.toolCallId)
    }

    @Test
    fun `running, failed, inline or plugin-reported-error calls do not open the panel`() {
        assertNull("还在运行", PluginUiRows.openRequest(call(1, status = "running"), "s", "w"))
        assertNull("出错", PluginUiRows.openRequest(call(1, status = "error"), "s", "w"))
        assertNull("被停止", PluginUiRows.openRequest(call(1, status = "cancelled"), "s", "w"))
        assertNull("没声明全屏", PluginUiRows.openRequest(call(1, mode = "inline"), "s", "w"))
        assertNull("插件自己报错", PluginUiRows.openRequest(call(1, isError = true), "s", "w"))
    }

    @Test
    fun `the feed follows the latest row of the surface and keeps the last good result`() {
        val target = PluginUiRows.openRequest(call(1), "s", "w")!!
        val content = "[{\"type\":\"text\",\"text\":\"fifth\"}]"
        val rows = listOf(
            call(1, content = "[{\"type\":\"text\",\"text\":\"first\"}]"),
            // 同一个插件、另一个界面的调用，不归这个面板。
            call(2, surface = "other.panel"),
            call(3, status = "running"),
            call(4, status = "error"),
            call(5, content = content),
        )
        val feed = PluginUiRows.feed(rows, target)
        // 最新的一行是 5（入参给页面）；最后一次成功的结果也是它，内容取 display.ui.content 里那段 JSON。
        assertEquals(5L, feed.latest?.rowId)
        assertEquals("success", feed.latest?.status)
        assertEquals("a", feed.latest?.input?.get("deck")!!.jsonPrimitive.content)
        assertEquals(5L, feed.result?.rowId)
        assertEquals("fifth", textOf(feed.result!!.toolResult!!["content"] as JsonArray))
    }

    @Test
    fun `a bad row after a good result does not replace the result`() {
        val target = PluginUiRows.openRequest(call(1), "s", "w")!!
        val feed = PluginUiRows.feed(listOf(call(1), call(2, status = "error")), target)
        assertEquals(2L, feed.latest?.rowId)
        assertEquals("error", feed.latest?.status)
        assertEquals(1L, feed.result?.rowId)
        // 没有结构化内容时，给页面的内容是这一行的输出文字。
        assertEquals("done", textOf(feed.result!!.toolResult!!["content"] as JsonArray))
    }

    @Test
    fun `a once-per-call panel only sees its own call`() {
        // 没有 surface 的面板是一次调用的那一页：只认 toolCallId 相同的行。
        val once = "ui://deckcraft/once"
        val target = PluginUiRows.openRequest(call(1, surface = null, uri = once), "s", "w")!!
        assertNull(target.surfaceId)
        assertNotNull(PluginUiRows.belongsTo(call(1, surface = null, uri = once), target))
        assertNull("同一个界面的另一次调用不算", PluginUiRows.belongsTo(call(9, surface = null, uri = once), target))
        assertNull("别的界面也不算", PluginUiRows.belongsTo(call(1, surface = "deckcraft.panel"), target))
    }

    @Test
    fun `the document picks the html content for its uri`() {
        val html = JsonObject(buildJsonObject { put("uri", resource); put("mimeType", "text/html; charset=utf-8"); put("text", "<html></html>") })
        val other = JsonObject(buildJsonObject { put("uri", "ui://deckcraft/other"); put("mimeType", "text/html"); put("text", "nope") })
        val (picked, meta) = PluginUiSession.pickHtml(JsonObject(buildJsonObject { put("contents", JsonArray(listOf(html, other))) }), resource)
        assertEquals("<html></html>", picked)
        assertNull(meta)
        assertEquals("nope", PluginUiSession.pickHtml(JsonObject(buildJsonObject { put("contents", JsonArray(listOf(other))) }), resource).first)
    }
}
