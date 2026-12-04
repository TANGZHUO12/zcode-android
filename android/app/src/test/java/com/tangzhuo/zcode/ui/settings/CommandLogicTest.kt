package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 「新建 / 编辑命令」表单的校验和保存时的配置（对照上游 `CommandForm.tsx`、`CommandsSection.tsx`）。 */
class CommandLogicTest {
    private val lengthError = Zh.SETTINGS_COMMANDS_FORM_VALIDATION_NAME_LENGTH.replace("{min}", "1").replace("{max}", "50")
    private val charactersError = Zh.SETTINGS_COMMANDS_FORM_VALIDATION_NAME_CHARACTERS
    private val promptRequired = Zh.SETTINGS_COMMANDS_FORM_VALIDATION_PROMPT_REQUIRED

    @Test
    fun `the name is 1 to 50 characters of letters digits hyphens and underscores`() {
        assertNull(CommandForm(name = "a", prompt = "x").nameError())
        assertNull(CommandForm(name = "my_command-2", prompt = "x").nameError())
        assertEquals(lengthError, CommandForm(name = "", prompt = "x").nameError())
        assertEquals(lengthError, CommandForm(name = "   ", prompt = "x").nameError())
        assertEquals(lengthError, CommandForm(name = "a".repeat(51), prompt = "x").nameError())
        assertNull(CommandForm(name = "a".repeat(50), prompt = "x").nameError())
        // 先看长度，再看字符：长度不对时报的是长度。
        assertEquals(charactersError, CommandForm(name = "a b", prompt = "x").nameError())
        assertEquals(charactersError, CommandForm(name = "审查", prompt = "x").nameError())
        assertEquals(charactersError, CommandForm(name = "/review", prompt = "x").nameError())
    }

    @Test
    fun `the prompt is required`() {
        assertEquals(promptRequired, CommandForm(name = "a").promptError())
        assertEquals(promptRequired, CommandForm(name = "a", prompt = "  \n ").promptError())
        assertNull(CommandForm(name = "a", prompt = "Review it").promptError())
    }

    @Test
    fun `a new command needs both the name and the prompt while editing only needs the prompt`() {
        val badName = CommandForm(name = "a b", prompt = "x")
        assertFalse(badName.canSave(isNew = true))
        assertTrue(badName.canSave(isNew = false))
        assertFalse(CommandForm(name = "ok", prompt = "").canSave(isNew = false))
        assertTrue(CommandForm(name = "ok", prompt = "x").canSave(isNew = true))
    }

    @Test
    fun `the config is trimmed and empty optional fields are left out`() {
        val full = CommandForm(name = " /deploy ", description = " 描述 ", argumentHint = "<env>", prompt = "  Do it  ").toConfig()
        assertEquals("/deploy", full.str("name"))
        assertEquals("描述", full.str("description"))
        assertEquals("<env>", full.str("argumentHint"))
        assertEquals("Do it", full.str("prompt"))

        val bare = CommandForm(name = "deploy", prompt = "Do it").toConfig()
        assertEquals(setOf("name", "prompt"), bare.keys)
    }

    @Test
    fun `the form is filled from an existing command and the name loses its slash`() {
        val form = CommandForm.fromCommand(jsonObj("name" to "/review", "description" to "审查", "argumentHint" to "[path]", "prompt" to "Review", "filePath" to "/x/review.md"))
        assertEquals(CommandForm(name = "review", description = "审查", argumentHint = "[path]", prompt = "Review"), form)
    }
}
