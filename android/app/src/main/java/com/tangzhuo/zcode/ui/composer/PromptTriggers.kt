package com.tangzhuo.zcode.ui.composer

/**
 * 输入框里的触发符：`/` 选能力、`@` 加上下文、`$` 选技能、`#` 插入会话。
 * 光标前的那段文字以「触发符 + 查询词」结尾时，输入框上方弹出对应的面板。
 */
enum class PromptTrigger(val char: Char) {
    Slash('/'),
    Mention('@'),
    Skill('$'),
    Session('#'),
    ;

    companion object {
        /** 部分输入法会把 `$` 打成 `¥` 或全角 `￥`：触发语义归一成 `$`，不改用户实际输入的字符。 */
        fun of(char: Char): PromptTrigger? = when (char) {
            '/' -> Slash
            '@' -> Mention
            '$', '¥', '￥' -> Skill
            '#' -> Session
            else -> null
        }
    }
}

data class ActiveTrigger(val trigger: PromptTrigger, val query: String) {
    /** 触发符或查询词变了，面板的选中项就要回到开头。 */
    val signature: String get() = "${trigger.char}:$query"
}

/** `/` 面板里的候选项（上游 PromptInputSuggestionItem）：命令、技能、子智能体。 */
data class PromptSuggestion(
    val id: String,
    val trigger: PromptTrigger,
    val value: String,
    val label: String,
    val description: String,
    val keywords: List<String> = emptyList(),
    /** 界面自己的命令：选中即执行一个界面动作（例如进入计划模式），不插入标签、不发送。 */
    val appCommand: Boolean = false,
    /** 技能的 SKILL.md 路径：插进输入框时写进链接目标，模型靠它找到技能。 */
    val path: String? = null,
)

/**
 * 触发符的识别和候选的筛选排序，逐条移植上游 `lib/promptInputTriggers.ts` 与 `mentions/mentionSearch.ts`。
 * 纯字符串逻辑，不依赖输入框控件，方便在开发机上用单元测试对照上游的行为。
 */
object PromptTriggers {
    const val MENTION_DISPLAY_CAP = 1000
    const val MENTION_DEFAULT_GROUP_PREVIEW_LIMIT = 3
    const val MENTION_FILES_ONLY_DEFAULT_PREVIEW_LIMIT = 10

    private const val S = JS_WHITESPACE_CLASS
    private val S_BODY = S.substring(1, S.length - 1)

    /** 「不是空白、也不是触发符」的字符集合。 */
    private val NOT_S_OR_TRIGGER = "[^${S_BODY}/@\$#¥￥]"
    private val TRIGGERS = "[/@\$#¥￥]"

    // `(^|\s)([/@$#¥￥])([^\s/@$#¥￥]*)$`：触发符前面是开头或空白。
    private val plainTrigger = Regex("(^|$S)($TRIGGERS)($NOT_S_OR_TRIGGER*)\\z")
    // `@` 放宽到可以紧跟在汉字和中文标点后面（中文不在句中加空格）。
    private val mentionTrigger = Regex("(^|[$S_BODY\\p{IsHan}\\u3000-\\u303F\\uFF00-\\uFFEF])(@)($NOT_S_OR_TRIGGER*)\\z")
    private val hanCharacter = Regex("""\p{IsHan}""")
    private val domainLikeQuery = Regex("$NOT_S_OR_TRIGGER\\.$NOT_S_OR_TRIGGER")
    private val leadingTriggers = Regex("^$TRIGGERS+")
    private val tokenTail = Regex("^$NOT_S_OR_TRIGGER*")

    private const val INFINITE = Int.MAX_VALUE

    /**
     * 光标前的文字以「触发符 + 查询词」结尾时返回它。
     * 汉字后面紧跟的 `@` 若查询词是域名形态（`联系邮箱@example.com`），不当作提及。
     */
    fun extract(textBeforeCursor: String): ActiveTrigger? {
        val match = mentionTrigger.find(textBeforeCursor) ?: plainTrigger.find(textBeforeCursor) ?: return null
        val prefix = match.groupValues[1]
        val query = match.groupValues[3]
        if (hanCharacter.containsMatchIn(prefix) && domainLikeQuery.containsMatchIn(query)) return null
        val trigger = PromptTrigger.of(match.groupValues[2][0]) ?: return null
        return ActiveTrigger(trigger, query)
    }

    /**
     * 选中候选项时要一并删掉的「已经打出来的后半截」。
     * 例如输入 `/go`、光标后还有 `al`：选中 goal 时把 `al` 也删掉（候选值去掉已输入部分后正好对得上）。
     * 只有裸触发符（查询词为空）时后面正文的任何部分都不属于当前这个词元。
     */
    fun tokenTailLength(trigger: ActiveTrigger, textAfterCursor: String, vararg candidates: String): Int {
        if (trigger.query.isEmpty()) return 0
        val tail = tokenTail.find(textAfterCursor)?.value.orEmpty()
        if (tail.isEmpty()) return 0
        val normalizedQuery = trigger.query.lowercase()
        var matched = 0
        for (raw in candidates) {
            val candidate = raw.trim().replace(leadingTriggers, "")
            if (candidate.isEmpty() || !candidate.lowercase().startsWith(normalizedQuery)) continue
            val expectedTail = candidate.substring(trigger.query.length)
            if (expectedTail.isEmpty()) continue
            val comparable = minOf(tail.length, expectedTail.length)
            val typedTail = tail.substring(0, comparable)
            if (expectedTail.lowercase().startsWith(typedTail.lowercase())) matched = maxOf(matched, comparable)
        }
        return matched
    }

    // ── `/` 面板：命令、技能、子智能体 ───────────────────────────────────────

    /** 查询词为 null 表示面板没开，不给候选；空查询词给全部。 */
    fun filterSuggestions(suggestions: List<PromptSuggestion>, query: String?): List<PromptSuggestion> {
        if (query == null) return emptyList()
        val normalized = query.trim().lowercase()
        if (normalized.isEmpty()) return suggestions
        return ranked(suggestions) { scoreSuggestion(it, normalized) }
    }

    /** 分组展示要保持「命令、技能、子智能体」的顺序，但键盘默认选中的是全局评分最好的那一项。 */
    fun bestSuggestionIndex(suggestions: List<PromptSuggestion>, query: String?): Int {
        val normalized = query?.trim()?.lowercase().orEmpty()
        if (normalized.isEmpty()) return 0
        var bestIndex = 0
        var bestScore = INFINITE
        suggestions.forEachIndexed { index, suggestion ->
            val score = scoreSuggestion(suggestion, normalized) ?: return@forEachIndexed
            if (score < bestScore) {
                bestScore = score
                bestIndex = index
            }
        }
        return bestIndex
    }

    private fun scoreSuggestion(suggestion: PromptSuggestion, query: String): Int? {
        val value = fuzzyScore(suggestion.value, query, hanOnlySubstring = false)
        val label = fuzzyScore(suggestion.label, query, hanOnlySubstring = false)?.let { it + 50 }
        val description = fuzzyScore(suggestion.description, query, hanOnlySubstring = false)?.let { it + 250 }
        val keyword = suggestion.keywords.mapNotNull { fuzzyScore(it, query, hanOnlySubstring = false)?.let { s -> s + 450 } }.minOrNull()
        val best = minOf(value ?: INFINITE, label ?: INFINITE, description ?: INFINITE, keyword ?: INFINITE)
        return if (best == INFINITE) null else best
    }

    // ── `@` / `$` / `#` 面板：文件、会话、插件、技能、子智能体、画板 ───────────

    /**
     * 按查询词筛选并排序。[limit] 为空表示不限；[requireQuery] 为 true 时必须先输入查询词才给候选
     * （技能通常很多，一打开面板就全量展示会刷屏）。
     */
    fun filterMentionItems(items: List<MentionItem>, query: String, limit: Int? = null, requireQuery: Boolean = false): List<MentionItem> {
        val normalized = query.trim()
        if (normalized.isEmpty()) return if (requireQuery) emptyList() else defaultOrder(items).take(limit ?: Int.MAX_VALUE)
        return ranked(items) { scoreMention(it, normalized) }.take(limit ?: Int.MAX_VALUE)
    }

    /** 没有查询词时的顺序：原样，只是文件组里目录排在文件后面。 */
    private fun defaultOrder(items: List<MentionItem>): List<MentionItem> =
        items.withIndex()
            .sortedWith(
                compareBy(
                    { if (it.value.category == MentionCategory.Files && it.value.data?.kind == "directory") 1 else 0 },
                    { it.index },
                ),
            )
            .map { it.value }

    private fun scoreMention(item: MentionItem, query: String): Int? {
        val label = fuzzyScore(item.label, query, hanOnlySubstring = true)
        // 插件的描述很长，只用来展示；按描述做子序列匹配会把无关的插件带进来。
        val description = if (item.category == MentionCategory.Plugins) null else fuzzyScore(item.description, query, hanOnlySubstring = true)
        val value = fuzzyScore(item.value, query, hanOnlySubstring = true)?.let { it + 25 }
        val keyword = item.keywords.mapNotNull { fuzzyScore(it, query, hanOnlySubstring = true)?.let { s -> s + 300 } }.minOrNull()
        val best = minOf(label ?: INFINITE, value ?: INFINITE, description?.let { it + 100 } ?: INFINITE, keyword ?: INFINITE)
        return if (best == INFINITE) null else best
    }

    /** 按评分升序；同分保持原有顺序（上游在索引不同时不会再比标签）。 */
    private fun <T> ranked(items: List<T>, score: (T) -> Int?): List<T> =
        items.mapIndexed { index, item -> index to item }
            .mapNotNull { (index, item) -> score(item)?.let { Triple(index, item, it) } }
            .sortedWith(compareBy({ it.third }, { it.first }))
            .map { it.second }

    /**
     * 模糊匹配的评分，越小越好。[hanOnlySubstring]：查询词含汉字时只认前缀和连续子串
     * （逐字符的子序列匹配对中文太宽，「浏器」会命中「浏览器操作」）。
     */
    private fun fuzzyScore(text: String, query: String, hanOnlySubstring: Boolean): Int? {
        val normalizedText = text.trim().lowercase()
        val normalizedQuery = query.trim().lowercase()
        if (normalizedText.isEmpty()) return null
        if (normalizedQuery.isEmpty()) return 0
        if (normalizedText.startsWith(normalizedQuery)) return normalizedText.length - normalizedQuery.length
        val substringIndex = normalizedText.indexOf(normalizedQuery)
        if (substringIndex != -1) return 100 + substringIndex
        if (hanOnlySubstring && hanCharacter.containsMatchIn(normalizedQuery)) return null

        var score = 200
        var searchStart = 0
        for (codePoint in normalizedQuery.codePoints().toArray()) {
            val foundIndex = normalizedText.indexOf(String(Character.toChars(codePoint)), searchStart)
            if (foundIndex == -1) return null
            score += foundIndex - searchStart
            searchStart = foundIndex + 1
        }
        return score + (normalizedText.length - normalizedQuery.length)
    }

    // ── 面板里的上下键 ───────────────────────────────────────────────────

    /** `@` 面板的上下键是循环的：从第一项按上到最后一项，并跳过不可选的项。 */
    fun nextEnabledMentionIndex(currentIndex: Int, delta: Int, items: List<MentionItem>): Int {
        if (items.isEmpty()) return 0
        var next = wrappedIndex(currentIndex, delta, items.size)
        repeat(items.size) {
            if (!items[next].disabled) return next
            next = wrappedIndex(next, if (delta >= 0) 1 else -1, items.size)
        }
        return currentIndex
    }

    /** 候选首次出现或异步更新时，把选中项收敛到可选的条目上。 */
    fun coerceEnabledMentionIndex(currentIndex: Int, items: List<MentionItem>): Int {
        if (items.isEmpty()) return 0
        val bounded = currentIndex.coerceIn(0, items.size - 1)
        if (!items[bounded].disabled) return bounded
        val firstEnabled = items.indexOfFirst { !it.disabled }
        return if (firstEnabled >= 0) firstEnabled else bounded
    }

    private fun wrappedIndex(currentIndex: Int, delta: Int, count: Int): Int {
        if (count <= 0) return 0
        return ((currentIndex + delta) % count + count) % count
    }
}
