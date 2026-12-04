package com.tangzhuo.zcode.ui.composer

/**
 * 提及（输入框里 `@` / `$` / `#` / `/` 引出来的东西）的数据模型，以及它在正文里的书面形式。
 * 对应上游的 `packages/ui/src/mentions/`：`mentionTypes.ts`、`mentionMarkdown.ts`、`promptMentionLabel.ts`。
 *
 * 提及发出去时的形式是写在正文里的 Markdown：文件是 `[文件名](路径)`、技能是 `[$名字](路径)`、
 * 会话是 `[#标题](#会话ID)`、插件是 `[@名字](plugin://标识)`、子智能体是 `@名字`、命令是 `/命令`。
 * 智能体只对插件链接做严格解析，其余几种是给模型看的上下文提示。
 */
enum class MentionCategory { Files, Skills, Commands, Subagents, Whiteboards, Sessions, Plugins }

/** 候选项附带的定位信息（上游 MentionItemData）。 */
data class MentionData(
    /** file / directory / whiteboard */
    val kind: String? = null,
    val path: String? = null,
    val relativePath: String? = null,
    /** 候选来自项目的附加目录时，显示它所在根目录的名字。 */
    val rootName: String? = null,
    val boardId: String? = null,
    val scope: String? = null,
    val source: String? = null,
    val model: String? = null,
    /** 插件的稳定身份（`名字@来源`），写在链接目标里。 */
    val pluginId: String? = null,
    val icon: String? = null,
)

data class MentionItem(
    val id: String,
    val category: MentionCategory,
    val label: String,
    val description: String = "",
    val value: String,
    /** 发出去时写在正文里的 Markdown。 */
    val markdown: String,
    val keywords: List<String> = emptyList(),
    val data: MentionData? = null,
    /** 面板里显示的名字（插件按界面语言显示）；标签本身不随语言变。 */
    val displayLabel: String? = null,
    /** 可见但不可选（同名插件冲突）。 */
    val disabled: Boolean = false,
    val disabledReason: String? = null,
) {
    /** 插进输入框后显示的文字（上游 PromptMentionNode 的展示文字）。 */
    val displayText: String get() = MentionMarkdown.displayLabel(category, label, data?.path ?: data?.relativePath ?: value)
}

/** 上游正则里 `\s` 的口径。JavaScript 的 `\s` 比 Java 的宽（含不间断空格、全角空格等），移植时要用同一套。 */
const val JS_WHITESPACE_CLASS = """[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]"""

/** 提及的书面形式：构造与解析。规则逐条对应上游 `mentions/mentionMarkdown.ts`。 */
object MentionMarkdown {
    const val ELEMENT_MENTION_SCHEME = "zcode-element://"

    private val schemeLike = Regex("""^[a-zA-Z][a-zA-Z\d+.-]*:""")
    private val trailingSeparators = Regex("""[\\/]+\z""")
    // Markdown 链接：`[标签](目标)`，目标可以带尖括号；标签和目标里的反斜杠转义原样保留，解析后再还原。
    private const val MARKDOWN_LINK = """\[((?:\\.|[^\\\]])*)\]\((?:<((?:\\.|[^>])*?)>|((?:\\.|[^)])*))\)"""
    private const val INLINE_TOKEN =
        "(^|$JS_WHITESPACE_CLASS)(\\$[a-zA-Z0-9._-]+|/[a-zA-Z0-9._-]+|@[a-zA-Z0-9._-]+|#(?:sess|session)_[a-zA-Z0-9._-]+)(?=\\z|$JS_WHITESPACE_CLASS)"

    private val link = Regex(MARKDOWN_LINK)
    private val linkWhole = Regex("^$MARKDOWN_LINK\\z")
    private val inlineToken = Regex(INLINE_TOKEN)
    private val sessionDestination = Regex("""^#(?:sess|session)_[a-zA-Z0-9._-]+$""")
    private val pluginStableId = Regex("""^[A-Za-z0-9][A-zA-Z0-9._-]*@[A-Za-z0-9][A-zA-Z0-9._-]*$""")
    private val undoEscape = Regex("""\\(.)""")
    private val unescapeHref = Regex("""\\([\\()\[\]<>])""")

    private fun escapeLabel(label: String) = label.replace("\\", "\\\\").replace("[", "\\[").replace("]", "\\]")
    private fun escapeDestination(destination: String) = destination.replace("\\", "\\\\").replace(">", "\\>")

    private fun unescape(text: String): String = undoEscape.replace(text) { it.groupValues[1] }

    /**
     * 相对路径写成 `./` 开头的链接，免得被当成自定义协议（`foo/bar.ts` → `foo:`）。
     * 本来就是绝对路径、`./`、`../`、`#` 锚点或带协议名的保持原样。
     */
    private fun normalizeDestination(destination: String): String =
        if (destination.startsWith("/") || destination.startsWith("./") || destination.startsWith("../") || destination.startsWith("#") ||
            schemeLike.containsMatchIn(destination)
        ) destination else "./$destination"

    fun file(relativePath: String, label: String, kind: String = "file"): String {
        val trimmed = relativePath.trim()
        val normalized = if (kind == "directory") trimmed.replace(trailingSeparators, "") + "/" else trimmed
        return "[${escapeLabel(label)}](${escapeDestination(normalizeDestination(normalized))})"
    }

    fun skill(label: String, skillPath: String?): String =
        if (skillPath.isNullOrEmpty()) "\$$label" else "[${escapeLabel("\$$label")}](${escapeDestination(normalizeDestination(skillPath))})"

    fun subagent(label: String) = "@$label"

    fun session(sessionId: String, label: String?): String {
        val trimmed = label?.trim()
        if (trimmed.isNullOrEmpty() || trimmed == sessionId) return "#$sessionId"
        return "[${escapeLabel("#$trimmed")}](#${escapeDestination(sessionId)})"
    }

    /** 内置浏览器设计模式点选的页面元素：`[@名称](zcode-element://引用 id)`。 */
    fun element(label: String, referenceId: String) =
        "[${escapeLabel("@$label")}]($ELEMENT_MENTION_SCHEME${escapeDestination(referenceId)})"

    fun plugin(label: String, pluginId: String) = "[${escapeLabel("@$label")}](plugin://${escapeDestination(pluginId)})"

    /** 把气泡里的链接形式还原成给人看的文字：`[@名字](…)` → `名字`。 */
    fun plainText(content: String) = link.replace(content) { unescape(it.groupValues[1]).removePrefix("@") }

    /** 技能的名字从 `code-review` 变成 `Code Review`；已经是带空格的短语就原样返回。 */
    fun skillDisplayLabel(label: String): String {
        val text = label.trim()
        if (text.isEmpty()) return label
        if (text.contains(" ") && !text.contains("-") && !text.contains("_")) return text
        val words = text.split('-', '_').filter { it.isNotEmpty() }
        if (words.isEmpty()) return label
        return words.joinToString(" ") { word ->
            word.substring(0, 1).uppercase() + word.substring(1).lowercase()
        }
    }

    /** 输入框里标签上显示的文字（上游 normalizePromptMentionDisplayLabel）。 */
    fun displayLabel(category: MentionCategory, label: String, fallback: String): String {
        var display = extractMarkdownLabel(label) ?: label
        val dropAt = category == MentionCategory.Files || category == MentionCategory.Subagents ||
            category == MentionCategory.Whiteboards || category == MentionCategory.Plugins
        when {
            category == MentionCategory.Skills && display.startsWith("$") -> display = display.substring(1)
            category == MentionCategory.Sessions && display.startsWith("#") -> display = display.substring(1)
            dropAt && display.startsWith("@") -> display = display.substring(1)
        }
        return display.trim().ifEmpty { fallback }
    }

    private fun extractMarkdownLabel(text: String): String? {
        val label = linkWhole.find(text.trim())?.groupValues?.get(1) ?: return null
        return if (label.isEmpty()) null else unescape(label)
    }

    private fun parsePluginId(destination: String): String? {
        if (!destination.startsWith("plugin://")) return null
        val candidate = destination.substring("plugin://".length)
        return if (candidate.length <= 256 && pluginStableId.matches(candidate)) candidate else null
    }

    /** 把正文解析成一串片段：普通文字，以及各式提及。用于把用户消息里的提及画成标签。 */
    fun parse(content: String): List<MentionPart> {
        val parts = ArrayList<MentionPart>()
        var cursor = 0
        for (match in link.findAll(content)) {
            val label = unescape(match.groupValues[1])
            val destination = match.groupValues[2].ifEmpty { match.groupValues[3] }
            val start = match.range.first
            if (start > cursor) parts += parseInlineTokens(content.substring(cursor, start))
            val withoutAt = if (label.startsWith("@")) label.substring(1) else label
            when {
                sessionDestination.matches(destination) ->
                    parts += MentionPart.Session(if (label.startsWith("#")) label.substring(1) else label)

                destination.startsWith(ELEMENT_MENTION_SCHEME) -> parts += MentionPart.Element(withoutAt)

                destination.startsWith("plugin://") -> parts += MentionPart.Plugin(withoutAt, parsePluginId(destination))

                label.startsWith("$") -> parts += MentionPart.Skill(label.substring(1))

                destination.endsWith("/") || destination.endsWith("\\") -> parts += MentionPart.Directory(withoutAt)

                else -> parts += MentionPart.File(withoutAt, unescapeHref.replace(destination, "$1"))
            }
            cursor = start + match.value.length
        }
        if (cursor < content.length) parts += parseInlineTokens(content.substring(cursor))
        return parts
    }

    /** 没有链接载体、只有裸标记的旧写法：`$技能`、`/命令`、`@子智能体`、`#sess_…`。 */
    private fun parseInlineTokens(segment: String): List<MentionPart> {
        val parts = ArrayList<MentionPart>()
        var cursor = 0
        for (match in inlineToken.findAll(segment)) {
            val token = match.groupValues[2]
            val tokenStart = match.range.first + match.groupValues[1].length
            if (tokenStart > cursor) parts += MentionPart.Text(segment.substring(cursor, tokenStart))
            parts += when (token[0]) {
                '$' -> MentionPart.Skill(token.substring(1))
                '/' -> MentionPart.Command(token.substring(1))
                '@' -> MentionPart.Subagent(token.substring(1))
                '#' -> MentionPart.Session(token.substring(1))
                else -> MentionPart.Text(token)
            }
            cursor = tokenStart + token.length
        }
        if (cursor < segment.length) parts += MentionPart.Text(segment.substring(cursor))
        return parts
    }
}

/** 解析后的一个片段。 */
sealed interface MentionPart {
    data class Text(val text: String) : MentionPart
    data class File(val label: String, val href: String) : MentionPart
    data class Directory(val label: String) : MentionPart
    data class Skill(val label: String) : MentionPart
    data class Command(val label: String) : MentionPart
    data class Subagent(val label: String) : MentionPart
    data class Session(val label: String) : MentionPart
    data class Plugin(val label: String, val pluginId: String?) : MentionPart
    data class Element(val label: String) : MentionPart
}
