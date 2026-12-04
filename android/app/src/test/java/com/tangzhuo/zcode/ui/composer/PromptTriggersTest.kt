package com.tangzhuo.zcode.ui.composer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 触发符的识别、候选的筛选排序和面板里的上下键（对照上游 `promptInputTriggers.ts`、`mentionSearch.ts`）。 */
class PromptTriggersTest {
    private fun extract(textBeforeCursor: String) = PromptTriggers.extract(textBeforeCursor)

    private fun trigger(kind: PromptTrigger, query: String) = ActiveTrigger(kind, query)

    @Test
    fun `a trigger at the end of the text opens its panel`() {
        assertEquals(trigger(PromptTrigger.Slash, ""), extract("/"))
        assertEquals(trigger(PromptTrigger.Slash, "comp"), extract("/comp"))
        assertEquals(trigger(PromptTrigger.Slash, "compact"), extract("please /compact"))
        assertEquals(trigger(PromptTrigger.Mention, ""), extract("@"))
        assertEquals(trigger(PromptTrigger.Mention, "src"), extract("hello @src"))
        assertEquals(trigger(PromptTrigger.Mention, "src"), extract("hello\n@src"))
        assertEquals(trigger(PromptTrigger.Skill, "ski"), extract("\$ski"))
        assertEquals(trigger(PromptTrigger.Skill, "ski"), extract("¥ski"))
        assertEquals(trigger(PromptTrigger.Skill, "x"), extract("￥x"))
        assertEquals(trigger(PromptTrigger.Session, "sess"), extract("#sess"))
        // 查询词到空白为止；光标越过了空白就不再是触发符词元。
        assertEquals(trigger(PromptTrigger.Mention, "ab"), extract("x @ab"))
        assertNull(extract("@a b"))
    }

    @Test
    fun `things that are not triggers`() {
        assertNull(extract(""))
        assertNull(extract("hello"))
        assertNull(extract("a@b"))
        assertNull(extract("@a@b"))
        assertNull(extract("\$a\$b"))
        assertNull(extract("/a#b"))
        assertNull(extract("foo bar@baz"))
        // `/`、`$`、`#` 前面必须是开头或空白，紧跟汉字不算。
        assertNull(extract("你好/g"))
        assertNull(extract("你好\$x"))
        assertNull(extract("你好#x"))
    }

    @Test
    fun `the mention trigger may follow Chinese text but not an email address`() {
        assertEquals(trigger(PromptTrigger.Mention, "文件"), extract("你好@文件"))
        assertEquals(trigger(PromptTrigger.Mention, "foo.bar"), extract("看看，@foo.bar"))
        assertEquals(trigger(PromptTrigger.Mention, "foo.bar"), extract("foo @foo.bar"))
        assertNull(extract("联系邮箱@example.com"))
    }

    @Test
    fun `the typed tail of a token is removed with it`() {
        val partial = trigger(PromptTrigger.Slash, "go")
        assertEquals(2, PromptTriggers.tokenTailLength(partial, "al and more", "goal"))
        // 只删「候选值去掉已输入部分」能对上的那一小段，后面的正文留着。
        assertEquals(2, PromptTriggers.tokenTailLength(partial, "al和后面", "goal"))
        assertEquals(2, PromptTriggers.tokenTailLength(partial, "alx", "goal"))
        assertEquals(0, PromptTriggers.tokenTailLength(partial, " and more", "goal"))
        // 候选和已经输入的查询词对不上：不算。
        assertEquals(0, PromptTriggers.tokenTailLength(partial, "al", "compact"))
        assertEquals(0, PromptTriggers.tokenTailLength(partial, "alx", "go"))
        // 只有裸触发符时，光标后面的正文不属于这个词元。
        assertEquals(0, PromptTriggers.tokenTailLength(trigger(PromptTrigger.Slash, ""), "al", "goal"))
        // 候选值开头的触发符先去掉再比。
        assertEquals(2, PromptTriggers.tokenTailLength(partial, "al.txt", "goal"))
        // 后半截里遇到路径分隔符就停：`/` 自己也是触发符，不属于这个词元。
        assertEquals(1, PromptTriggers.tokenTailLength(trigger(PromptTrigger.Mention, "sr"), "c/app.ts", "/src/app.ts"))
    }

    // 照上游 buildSlashSuggestions / buildSkillSuggestions 的字段：标签是输入提示，技能的标签带 `$`。
    private val goal = PromptSuggestion("slash:goal", PromptTrigger.Slash, "goal", "/goal [objective]", "Show or set the current session goal.")
    private val compact = PromptSuggestion("slash:compact", PromptTrigger.Slash, "compact", "/compact [instructions]", "Compact the current conversation.")
    private val init = PromptSuggestion("slash:init", PromptTrigger.Slash, "init", "/init [notes]", "Create or update workspace AGENTS.md instructions.")
    private val review = PromptSuggestion("skill:review", PromptTrigger.Slash, "code-review", "\$code-review", "Review code")
    private val suggestions = listOf(goal, compact, init, review)

    @Test
    fun `the slash panel lists everything until something is typed`() {
        assertEquals(emptyList<PromptSuggestion>(), PromptTriggers.filterSuggestions(suggestions, null))
        assertEquals(suggestions, PromptTriggers.filterSuggestions(suggestions, ""))
        // 英文查询词允许跳字母匹配，但要按顺序都找得到：init 的描述里有 c…o…m 但后面没有 p，不命中。
        assertEquals(listOf(compact), PromptTriggers.filterSuggestions(suggestions, "comp"))
        // 单个字母子串命中：goal、compact、code-review 的 `o` 都在第 2 位，同分时保持原顺序；
        // init 的值里没有 o，靠输入提示里的 o 命中，加分之后排在最后。
        assertEquals(listOf(goal, compact, review, init), PromptTriggers.filterSuggestions(suggestions, "o"))
    }

    @Test
    fun `the keyboard starts on the best match across groups`() {
        assertEquals(0, PromptTriggers.bestSuggestionIndex(suggestions, ""))
        assertEquals(0, PromptTriggers.bestSuggestionIndex(suggestions, null))
        assertEquals(1, PromptTriggers.bestSuggestionIndex(suggestions, "compact"))
        assertEquals(3, PromptTriggers.bestSuggestionIndex(suggestions, "code"))
        assertEquals(0, PromptTriggers.bestSuggestionIndex(suggestions, "goal"))
    }

    private fun item(id: String, label: String, description: String = "", value: String = label, category: MentionCategory = MentionCategory.Files, directory: Boolean = false, disabled: Boolean = false) =
        MentionItem(id, category, label, description, value, "[$label](x)", disabled = disabled, data = if (directory) MentionData(kind = "directory") else null)

    @Test
    fun `prefix beats substring beats loose letter matching`() {
        val items = listOf(item("loose", "a purple pencil"), item("substring", "my-app.ts"), item("prefix", "app.ts"))
        assertEquals(listOf(items[2], items[1], items[0]), PromptTriggers.filterMentionItems(items, "app"))
    }

    @Test
    fun `chinese queries only match whole substrings`() {
        val items = listOf(
            item("file", "app.ts", "src/app.ts"),
            item("plugin", "Browser", "浏览器操作", category = MentionCategory.Plugins),
            item("doc", "浏览器操作.md"),
        )
        assertEquals(listOf(items[2]), PromptTriggers.filterMentionItems(items, "浏览器"))
        // 「浏器」少了一个字：不命中（英文才允许跳字匹配）。
        assertEquals(emptyList<MentionItem>(), PromptTriggers.filterMentionItems(items, "浏器"))
        // 插件的长描述只用来展示，不参与匹配；按名字能搜到。
        assertEquals(listOf(items[1]), PromptTriggers.filterMentionItems(items, "browser"))
        assertEquals(listOf(items[2]), PromptTriggers.filterMentionItems(items, "浏览器操作"))
    }

    @Test
    fun `limits and the query requirement`() {
        val items = listOf(item("a", "a"), item("b", "b"), item("c", "c"))
        assertEquals(items, PromptTriggers.filterMentionItems(items, ""))
        assertEquals(items.take(2), PromptTriggers.filterMentionItems(items, "", limit = 2))
        assertEquals(emptyList<MentionItem>(), PromptTriggers.filterMentionItems(items, "", requireQuery = true))
        assertEquals(listOf(items[1]), PromptTriggers.filterMentionItems(items, "b", requireQuery = true))
        assertEquals(emptyList<MentionItem>(), PromptTriggers.filterMentionItems(items, "", limit = 0))
    }

    @Test
    fun `directories sort after files when nothing is typed`() {
        val items = listOf(item("src", "src", directory = true), item("file", "a.ts"), item("lib", "lib", directory = true))
        assertEquals(listOf(items[1], items[0], items[2]), PromptTriggers.filterMentionItems(items, ""))
    }

    @Test
    fun `arrow keys in the mention panel wrap around and skip disabled entries`() {
        val items = listOf(item("a", "a"), item("b", "b", disabled = true), item("c", "c"))
        assertEquals(2, PromptTriggers.nextEnabledMentionIndex(0, 1, items))
        assertEquals(2, PromptTriggers.nextEnabledMentionIndex(0, -1, items))
        assertEquals(0, PromptTriggers.nextEnabledMentionIndex(2, 1, items))
        assertEquals(0, PromptTriggers.nextEnabledMentionIndex(2, -1, items))
        // 全部不可选时停在原地，回车的选择守卫会拒绝插入。
        val locked = listOf(item("a", "a", disabled = true), item("b", "b", disabled = true))
        assertEquals(1, PromptTriggers.nextEnabledMentionIndex(1, 1, locked))
        assertEquals(0, PromptTriggers.nextEnabledMentionIndex(1, 1, emptyList()))
    }

    @Test
    fun `the selection is pulled onto an enabled entry when the list changes`() {
        val items = listOf(item("a", "a", disabled = true), item("b", "b"), item("c", "c"))
        assertEquals(1, PromptTriggers.coerceEnabledMentionIndex(0, items))
        assertEquals(2, PromptTriggers.coerceEnabledMentionIndex(9, items))
        assertEquals(0, PromptTriggers.coerceEnabledMentionIndex(9, items.take(1)))
        assertEquals(0, PromptTriggers.coerceEnabledMentionIndex(1, emptyList()))
    }
}
