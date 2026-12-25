package com.tangzhuo.zcode.data

import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NasOwnershipTest {
    private val expected = NasPrefs.mcpConfig("http://192.168.1.5:8787", "token", NasPrefs.MODE_NECESSARY)
    private val record = jsonObj(
        "name" to "nas",
        "scope" to "user",
        "config" to expected,
        "location" to jsonObj("source" to "zcode", "scope" to "user"),
    )

    @Test
    fun `only the exact user-level App pairing is owned`() {
        assertTrue(isAppNasMcp(record, expected))
        for (flag in listOf("enabled", "enable")) {
            val disabled = JsonObject(record + jsonObj("config" to JsonObject(expected + jsonObj(flag to false))))
            assertTrue("启停字段不改变 App 所有权", isAppNasMcp(disabled, expected))
        }
    }

    @Test
    fun `manual agents workspace modified and unpaired records are never claimed`() {
        assertFalse(isAppNasMcp(record, null))
        assertFalse(isAppNasMcp(JsonObject(record + jsonObj("name" to "other")), expected))
        assertFalse(isAppNasMcp(JsonObject(record + jsonObj("scope" to "workspace", "projectPath" to "/ws")), expected))
        val agents = JsonObject(record + jsonObj("location" to jsonObj("source" to "agents", "scope" to "user")))
        assertFalse(isAppNasMcp(agents, expected))
        val otherUrl = JsonObject(record + jsonObj("config" to NasPrefs.mcpConfig("http://192.168.1.6:8787", "token", "necessary")))
        assertFalse(isAppNasMcp(otherUrl, expected))
        val otherToken = JsonObject(record + jsonObj("config" to NasPrefs.mcpConfig("http://192.168.1.5:8787", "other", "necessary")))
        assertFalse(isAppNasMcp(otherToken, expected))
        val strong = JsonObject(record + jsonObj("config" to NasPrefs.mcpConfig("http://192.168.1.5:8787", "token", "strong")))
        assertFalse(isAppNasMcp(strong, expected))
        val timeout = JsonObject(record + jsonObj("config" to JsonObject(expected + jsonObj("timeoutMs" to 1))))
        assertFalse(isAppNasMcp(timeout, expected))
    }
}
