package com.tangzhuo.zcode.ui.vault

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.VaultPromptRequest
import com.tangzhuo.zcode.ui.StringsSettings
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 密码输入窗的纯逻辑（自带数字键盘的 6 位状态、开启时输两遍的状态机）和给模型请求显示的说明文字。 */
class VaultPinInputTest {
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    @Test
    fun `pin input accepts only digits up to six and shows dots through backspace`() {
        val input = VaultPinInput()
        assertFalse(input.isComplete)
        assertFalse(input.appendDigit('a'))
        assertFalse(input.appendDigit('-'))
        assertFalse(input.appendDigit(' '))
        assertFalse(input.appendDigit('密'))
        assertEquals("", input.digits)

        for (digit in "012345") {
            assertTrue(input.appendDigit(digit))
        }
        assertEquals("012345", input.digits)
        assertTrue(input.isComplete)
        // 第 7 位收不下。
        assertFalse(input.appendDigit('6'))
        assertEquals("012345", input.digits)

        assertTrue(input.backspace())
        assertEquals("01234", input.digits)
        assertFalse(input.isComplete)
        assertTrue(input.appendDigit('9'))
        assertEquals("012349", input.digits)

        input.clear()
        assertEquals("", input.digits)
        assertFalse(input.backspace())
        assertFalse(input.isComplete)
        // 拨号盘之外没有别的输入入口：一次只能加一个 0–9 的字符。
        assertTrue(input.appendDigit('1'))
        assertEquals("1", input.digits)
    }

    @Test
    fun `setup state requires the same six-digit pin twice`() {
        val state = VaultPinSetupState()
        assertFalse(state.isRepeat)
        assertEquals(VaultPinSetupResult.Invalid, state.submit("12345"))
        assertEquals(VaultPinSetupResult.Invalid, state.submit("abcdef"))
        assertFalse(state.isRepeat)

        assertEquals(VaultPinSetupResult.Next, state.submit("123456"))
        assertTrue(state.isRepeat)
        assertEquals(VaultPinSetupResult.Invalid, state.submit("12345"))
        assertTrue("无效输入不清掉第一遍", state.isRepeat)

        assertEquals(VaultPinSetupResult.Mismatch, state.submit("654321"))
        assertFalse("不一致以后要从第一遍重来", state.isRepeat)

        assertEquals(VaultPinSetupResult.Next, state.submit("111111"))
        assertTrue(state.isRepeat)
        val complete = state.submit("111111")
        assertTrue(complete is VaultPinSetupResult.Complete)
        assertEquals("111111", (complete as VaultPinSetupResult.Complete).pin)

        state.reset()
        assertFalse(state.isRepeat)
    }

    @Test
    fun `prompt messages name the operation and never include any secret`() {
        AppLanguage.current = AppLanguage.ZH_CN
        val save = vaultPromptMessage(VaultPromptRequest("save", "NAS 登录"))
        assertTrue(save, save.contains("NAS 登录"))
        assertTrue(save, save.contains(StringsSettings.VAULT_ENTER_PIN_DESC).not())
        val delete = vaultPromptMessage(VaultPromptRequest("delete", "GitHub 令牌"))
        assertTrue(delete, delete.contains("GitHub 令牌"))
        val list = vaultPromptMessage(VaultPromptRequest("list"))
        assertEquals(StringsSettings.VAULT_PROMPT_LIST, list)

        AppLanguage.current = AppLanguage.EN_US
        val english = vaultPromptMessage(VaultPromptRequest("save", "NAS login"))
        assertTrue(english, english.contains("NAS login"))
        assertTrue(english, english.contains("vault password"))
    }
}
