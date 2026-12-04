package com.tangzhuo.zcode.data

/**
 * 用户在输入框里敲的「可见斜杠命令」的解析，对应上游 `packages/ui/src/v4/slashCommands.ts`。
 *
 * 只有少数命令由界面自己消费成专门的会话命令（压缩上下文、目标）；其余 `/xxx` 都作为普通正文发给智能体，
 * 由它自己的命令目录展开。带了附件时一律按普通消息发——这些专门命令没有附件语义。
 */
sealed interface VisibleSlashCommand {
    val displayText: String

    data class Compact(override val displayText: String) : VisibleSlashCommand
    data class SendGoal(override val displayText: String, val objective: String) : VisibleSlashCommand
    data class ResumeGoal(override val displayText: String) : VisibleSlashCommand
    data class EmptyGoal(override val displayText: String) : VisibleSlashCommand
    data class UnsupportedGoal(override val displayText: String, val action: String) : VisibleSlashCommand
}

object VisibleSlashCommands {
    private val goalCommandRe = Regex("""^/(?:goal|target)(?:\s|$)""", RegexOption.IGNORE_CASE)
    private val commandRe = Regex("""^/([^\s]+)(?:\s+([\s\S]*))?\z""")
    private val replacePrefixRe = Regex("""^replace\s*""", RegexOption.IGNORE_CASE)
    private val whitespace = Regex("""\s+""")

    fun parse(content: String, attachmentCount: Int = 0): VisibleSlashCommand? {
        val displayText = content.trim()
        if (!displayText.startsWith("/")) return null
        val match = commandRe.find(displayText) ?: return null
        val commandName = match.groupValues[1].lowercase()
        val args = match.groupValues[2].trim()
        if (attachmentCount > 0) return null

        if (commandName == "compact" || commandName == "compress") return VisibleSlashCommand.Compact(displayText)
        if (commandName != "goal" && commandName != "target") return null
        if (args.isEmpty()) return VisibleSlashCommand.EmptyGoal(displayText)

        val action = args.split(whitespace, limit = 2).first().lowercase()
        if (action == "resume") return VisibleSlashCommand.ResumeGoal(displayText)
        if (action == "pause" || action == "clear" || action == "show") return VisibleSlashCommand.UnsupportedGoal(displayText, action)
        val objective = if (action == "replace") args.replace(replacePrefixRe, "") else args
        if (objective.isEmpty()) return VisibleSlashCommand.EmptyGoal(displayText)
        return VisibleSlashCommand.SendGoal(displayText, objective)
    }

    /** 队列里的目标命令显示成 `/goal …`（已经带前缀的原样返回）。 */
    fun queuedCommandText(kind: String, text: String): String {
        if (kind != "sendGoalCommand") return text
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return text
        return if (goalCommandRe.containsMatchIn(trimmed)) text else "/goal $trimmed"
    }

    /** 从目标命令的文本里取出目标本身。 */
    fun goalObjective(text: String): String =
        (parse(queuedCommandText("sendGoalCommand", text)) as? VisibleSlashCommand.SendGoal)?.objective ?: text.trim()
}
