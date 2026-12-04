package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonObject

/** 命令名允许的长度（上游 CommandForm 的校验）。 */
const val COMMAND_NAME_MIN_LENGTH = 1
const val COMMAND_NAME_MAX_LENGTH = 50

private val COMMAND_NAME = Regex("^[a-zA-Z0-9_-]+$")

/** 「新建 / 编辑命令」表单里的四个字段（上游 `CommandForm.tsx` 的 state）。 */
data class CommandForm(val name: String = "", val description: String = "", val argumentHint: String = "", val prompt: String = "") {
    /** 名字哪里不对；没问题返回 null。先看长度，再看字符。 */
    fun nameError(): String? {
        val trimmed = name.trim()
        if (trimmed.length !in COMMAND_NAME_MIN_LENGTH..COMMAND_NAME_MAX_LENGTH) {
            return Zh.SETTINGS_COMMANDS_FORM_VALIDATION_NAME_LENGTH.replace("{min}", COMMAND_NAME_MIN_LENGTH.toString()).replace("{max}", COMMAND_NAME_MAX_LENGTH.toString())
        }
        if (!COMMAND_NAME.matches(trimmed)) return Zh.SETTINGS_COMMANDS_FORM_VALIDATION_NAME_CHARACTERS
        return null
    }

    fun promptError(): String? = if (prompt.trim().isEmpty()) Zh.SETTINGS_COMMANDS_FORM_VALIDATION_PROMPT_REQUIRED else null

    /** 能不能保存：提示词必须填；名字只在新建时要对（编辑时名字不能改）。 */
    fun canSave(isNew: Boolean): Boolean = promptError() == null && (!isNew || nameError() == null)

    /** 发给服务端的配置：空的可选项不传。名字前面带上斜杠是服务端的事，这里给不带斜杠的。 */
    fun toConfig(): JsonObject = jsonObj(
        "name" to name.trim(),
        "prompt" to prompt.trim(),
        "description" to description.trim().ifEmpty { null },
        "argumentHint" to argumentHint.trim().ifEmpty { null },
    )

    companion object {
        /** 从一个已有的命令装进表单。名字去掉前面的斜杠。 */
        fun fromCommand(command: JsonObject): CommandForm = CommandForm(
            name = command.str("name").orEmpty().trimStart('/'),
            description = command.str("description").orEmpty(),
            argumentHint = command.str("argumentHint").orEmpty(),
            prompt = command.str("prompt").orEmpty(),
        )
    }
}
