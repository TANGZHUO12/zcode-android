package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.BuiltinMcp
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 密码箱的界面掩码（1.7.4）：vault_save 的 secret 在确认框 / 展开详情里不能显示明文，只显示 ••••••；
 * 别的工具不受影响。顺带钉住 zcode_vault 的内置服务名和对话里的中文 / 英文种类。
 */
class VaultMaskTest {
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    private fun json(text: String): JsonElement = Json.parseToJsonElement(text)

    @Test
    fun `vault save secret is masked in the confirmation detail`() {
        val raw = """{"name":"github","secret":"hunter2","kind":"login","username":"me"}"""
        val masked = maskedDetailText("mcp__zcode_vault__vault_save", json(raw))!!
        assertTrue(masked, masked.contains("••••••"))
        assertFalse(masked, masked.contains("hunter2"))
        assertTrue(masked, masked.contains("github"))
        assertTrue(masked, masked.contains("login"))
        assertTrue(masked, masked.contains("me"))
    }

    @Test
    fun `string detail also masks both plain and escaped json secret fields`() {
        val plain = """{"name":"github","secret":"hunter2"}"""
        val fromString = maskedDetailText("mcp__zcode_vault__vault_save", JsonPrimitive(plain))!!
        assertTrue(fromString, fromString.contains("••••••"))
        assertFalse(fromString, fromString.contains("hunter2"))

        val escaped = """{\"name\":\"github\",\"secret\":\"hunter2\"}"""
        val fromEscaped = maskedDetailText("vault_save", JsonPrimitive(escaped))!!
        assertTrue(fromEscaped, fromEscaped.contains("••••••"))
        assertFalse(fromEscaped, fromEscaped.contains("hunter2"))
    }

    @Test
    fun `other tools and non-secret fields are left alone`() {
        val raw = """{"command":"ls","secret":"not-a-vault-secret"}"""
        assertEquals(raw, maskedDetailText("Bash", json(raw)))
        val text = """secret=not-a-vault-secret"""
        assertEquals(text, maskVaultSecretInText("Bash", text))
        // 名字里带 secret 字样不是密钥字段，不动。
        val named = maskedDetailText("mcp__zcode_vault__vault_save", json("""{"name":"secret","secret":"x"}"""))!!
        assertTrue(named, named.contains("\"name\":\"secret\""))
        assertFalse(named, named.contains("\"x\""))
    }

    @Test
    fun `zcode vault has a kind and is a builtin server`() {
        assertTrue(BuiltinMcp.isBuiltin("zcode_vault"))
        assertEquals("密码箱", ToolDisplay.kind("mcp__zcode_vault__vault_save"))
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Password vault", ToolDisplay.kind("mcp__zcode_vault__vault_save"))
    }

    @Test
    fun `the tool row line for vault save shows only the entry name`() {
        val row = ConversationRow(
            jsonObj(
                "rowId" to 1L, "kind" to "toolCall", "toolName" to "mcp__zcode_vault__vault_save",
                "input" to jsonObj("name" to "github", "secret" to "hunter2", "description" to "hunter2"),
            ),
        )
        val intent = ToolDisplay.intent(row)
        assertEquals("github", intent)
        assertFalse(ToolDisplay.line(row).contains("hunter2"))
    }
}
