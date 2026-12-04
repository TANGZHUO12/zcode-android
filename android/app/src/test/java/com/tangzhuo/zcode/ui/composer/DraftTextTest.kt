package com.tangzhuo.zcode.ui.composer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 输入框草稿里的提及节点：编辑之后落在哪、什么时候整块删除、光标能停在哪、发出去写成什么。 */
class DraftTextTest {
    private fun file(name: String, path: String = name) = MentionItem("file:$path", MentionCategory.Files, name, path, path, "[$name](./$path)")
    private val app = file("app.ts")
    private val goal = MentionItem("slash:goal", MentionCategory.Commands, "goal", "", "goal", "/goal")

    private fun node(item: MentionItem, start: Int) = MentionNode(item, start, start + item.displayText.length)

    private fun labels(nodes: List<MentionNode>) = nodes.map { it.label to it.start }

    @Test
    fun `the outgoing text replaces each mention with its markdown`() {
        assertEquals("看 [app.ts](./app.ts) 这个", DraftText.markdown("看 app.ts 这个", listOf(node(app, 2))))
        assertEquals("[app.ts](./app.ts) 然后 /goal", DraftText.markdown("app.ts 然后 goal", listOf(node(app, 0), node(goal, 10))))
        assertEquals("没有提及", DraftText.markdown("没有提及", emptyList()))
    }

    @Test
    fun `typing around a mention moves it but keeps it whole`() {
        // 在后面接着打字。
        var result = DraftText.applyEdit("app.ts 后来", listOf(node(app, 0)), "app.ts 后来x", 11, 11)
        assertEquals("app.ts 后来x", result.text)
        assertEquals(listOf("app.ts" to 0), labels(result.nodes))
        // 在最前面打字。
        result = DraftText.applyEdit("后来 app.ts", listOf(node(app, 3)), "x后来 app.ts", 1, 1)
        assertEquals(listOf("app.ts" to 4), labels(result.nodes))
        // 替换 Mention 后面的词。
        result = DraftText.applyEdit("app.ts abc", listOf(node(app, 0)), "app.ts xyz", 10, 10)
        assertEquals(listOf("app.ts" to 0), labels(result.nodes))
        // 输入法的组字状态紧贴着 Mention，也不会把它搅进去。
        result = DraftText.applyEdit("app.ts ", listOf(node(app, 0)), "app.ts n", 7, 7)
        assertEquals(listOf("app.ts" to 0), labels(result.nodes))
        result = DraftText.applyEdit("app.ts n", result.nodes, "app.ts 你", 8, 8)
        assertEquals(listOf("app.ts" to 0), labels(result.nodes))
    }

    @Test
    fun `a mention whose text was edited turns back into plain text`() {
        val result = DraftText.applyEdit("app.ts", listOf(node(app, 0)), "app.xts", 4, 4)
        assertEquals("app.xts", result.text)
        assertTrue(result.nodes.isEmpty())
    }

    @Test
    fun `backspace right after a mention removes the whole mention`() {
        // 先删掉后面的空格：Mention 还在。
        var result = DraftText.applyEdit("app.ts ", listOf(node(app, 0)), "app.ts", 6, 6)
        assertEquals(listOf("app.ts" to 0), labels(result.nodes))
        // 再退格：不会只删掉最后一个字母，而是整块删掉。
        result = DraftText.applyEdit("app.ts", result.nodes, "app.t", 5, 5)
        assertEquals("", result.text)
        assertTrue(result.nodes.isEmpty())
        assertEquals(0, result.selectionStart)
    }

    @Test
    fun `delete right before a mention removes the whole mention`() {
        val text = "xx app.ts yy"
        val result = DraftText.applyEdit(text, listOf(node(app, 3)), "xx pp.ts yy", 3, 3)
        assertEquals("xx  yy", result.text)
        assertTrue(result.nodes.isEmpty())
        assertEquals(3, result.selectionStart)
    }

    @Test
    fun `deleting a selection drops the mentions it covers and shifts the rest`() {
        val text = "xx app.ts yy"
        assertEquals("xx yy", DraftText.applyEdit(text, listOf(node(app, 3)), "xx yy", 3, 3).text)
        assertTrue(DraftText.applyEdit(text, listOf(node(app, 3)), "xx yy", 3, 3).nodes.isEmpty())

        // 删掉 Mention 前面的几个字：后面的 Mention 往前挪。
        val result = DraftText.applyEdit("xx app.ts yygoal", listOf(node(app, 3), node(goal, 12)), "app.ts yygoal", 0, 0)
        assertEquals(listOf("app.ts" to 0, "goal" to 9), labels(result.nodes))
    }

    @Test
    fun `the caret never rests inside a mention`() {
        val nodes = listOf(node(app, 3))
        assertEquals(3, DraftText.normalizeCaret(nodes, 3))
        assertEquals(3, DraftText.normalizeCaret(nodes, 5))
        assertEquals(9, DraftText.normalizeCaret(nodes, 7))
        assertEquals(9, DraftText.normalizeCaret(nodes, 9))
        assertEquals(0, DraftText.normalizeCaret(nodes, 0))
        // 选区端点落在节点里：向外扩到节点边缘。
        assertEquals(3 to 3, DraftText.normalizeSelection(nodes, 5, 5))
        assertEquals(3 to 12, DraftText.normalizeSelection(nodes, 5, 12))
        assertEquals(0 to 9, DraftText.normalizeSelection(nodes, 0, 5))
        assertEquals(3 to 12, DraftText.normalizeSelection(nodes, 7, 12))
    }

    @Test
    fun `a selection-only change keeps the text and the mentions`() {
        val nodes = listOf(node(app, 3))
        val result = DraftText.applyEdit("xx app.ts yy", nodes, "xx app.ts yy", 6, 6)
        assertEquals("xx app.ts yy", result.text)
        assertEquals(nodes, result.nodes)
        assertEquals(3, result.selectionStart)
    }

    @Test
    fun `inserting a mention adds a space after it and moves the caret there`() {
        val result = DraftText.insertMention("请看 ", emptyList(), 3, 3, app)
        assertEquals("请看 app.ts ", result.text)
        assertEquals(listOf("app.ts" to 3), labels(result.nodes))
        assertEquals(10, result.selectionStart)
        assertEquals(10, result.selectionEnd)
    }

    @Test
    fun `inserting replaces the selection and whatever mentions overlap it`() {
        // 选区里有一个 Mention：整个被换掉。
        val result = DraftText.insertMention("xx app.ts", listOf(node(app, 3)), 0, 5, goal)
        assertEquals("goal p.ts", result.text)
        assertEquals(listOf("goal" to 0), labels(result.nodes))
        // 选区正好是一个 Mention 的范围。
        val exact = DraftText.insertMention("xx app.ts", listOf(node(app, 3)), 3, 9, goal)
        assertEquals("xx goal ", exact.text)
        assertEquals(listOf("goal" to 3), labels(exact.nodes))
    }

    @Test
    fun `inserting shifts the mentions that follow`() {
        val result = DraftText.insertMention("a goal", listOf(node(goal, 2)), 0, 0, app)
        assertEquals("app.ts a goal", result.text)
        assertEquals(listOf("app.ts" to 0, "goal" to 9), labels(result.nodes))
        // 插在两个东西之间、正好贴着一个 Mention 的边界。
        val edge = DraftText.insertMention("app.ts", listOf(node(app, 0)), 6, 6, goal)
        // 紧贴着一个提及插入另一个：中间不会自动加空格（上游 insertNodes 也是这样）。
        assertEquals("app.tsgoal ", edge.text)
        assertEquals(listOf("app.ts" to 0, "goal" to 6), labels(edge.nodes))
        assertEquals(11, edge.selectionStart)
    }

    @Test
    fun `the token under the caret is what the trigger panel replaces`() {
        val text = "请 /goal 好的"
        val caret = 5
        assertEquals("请 /go", text.substring(0, caret))
        val token = DraftText.token(text, emptyList(), caret)
        assertEquals(TokenSnapshot(PromptTrigger.Slash, "go", 2, 5, "/go"), token)
        // 已经打出来的 `al` 也一起换掉；原文里 `goal` 后面那个空格保留（和上游一样，会出现两个空格）。
        val replaced = DraftText.replaceToken(text, emptyList(), token!!, goal)
        assertEquals("请 goal  好的", replaced.text)
        assertEquals(listOf("goal" to 2), labels(replaced.nodes))
        assertEquals(7, replaced.selectionStart)
    }

    @Test
    fun `a token reaches across the typed tail when the candidate matches it`() {
        val text = "@app.ts and more"
        val token = DraftText.token(text, emptyList(), 3)!!
        assertEquals(TokenSnapshot(PromptTrigger.Mention, "ap", 0, 3, "@ap"), token)
        val replaced = DraftText.replaceToken(text, emptyList(), token, app)
        assertEquals("app.ts  and more", replaced.text)
        assertEquals(listOf("app.ts" to 0), labels(replaced.nodes))
        assertEquals(7, replaced.selectionStart)
    }

    @Test
    fun `a token stops at a slash in what was typed`() {
        // 路径里的斜杠本身也是触发符：查询词和后半截到它为止，后面的路径原样留着。
        val text = "@src/app"
        val token = DraftText.token(text, emptyList(), 3)!!
        assertEquals(TokenSnapshot(PromptTrigger.Mention, "sr", 0, 3, "@sr"), token)
        val replaced = DraftText.replaceToken(text, emptyList(), token, file("app.ts", "src/app.ts"))
        assertEquals("app.ts /app", replaced.text)
        assertEquals(listOf("app.ts" to 0), labels(replaced.nodes))
    }

    @Test
    fun `the token does not change while the caret moves inside it`() {
        val text = "看 /goal"
        val first = DraftText.token(text, emptyList(), 7)
        assertEquals("goal", first?.query)
        assertEquals(first, DraftText.reconcileToken(first, text, emptyList(), 4, textChanged = false))
        assertNull(DraftText.reconcileToken(first, text, emptyList(), 1, textChanged = false))
        assertNull(DraftText.reconcileToken(first, text, emptyList(), 8, textChanged = false))
        // 文字变了就重新识别。
        val next = DraftText.reconcileToken(first, "看 /goalx", emptyList(), 8, textChanged = true)
        assertEquals("goalx", next?.query)
        assertEquals("goal", DraftText.reconcileToken(null, text, emptyList(), 7, textChanged = false)?.query)
    }

    @Test
    fun `a token cannot reach into a mention or across lines`() {
        val text = "@" + app.displayText
        assertNull(DraftText.token(text, listOf(node(app, 1)), text.length))
        assertEquals(ActiveTrigger(PromptTrigger.Slash, "comp"), DraftText.token("第一行\n/comp", emptyList(), 9)?.active)
        assertNull(DraftText.token("看看/\n", emptyList(), 3))
        assertNull(DraftText.token("", emptyList(), 0))
    }

    @Test
    fun `an app command only removes its token`() {
        val text = "请 /plan 然后"
        val token = DraftText.token(text, emptyList(), 7)!!
        val result = DraftText.removeToken(text, emptyList(), token, "plan")
        assertEquals("请  然后", result.text)
        assertEquals(2, result.selectionStart)
    }

    @Test
    fun `delete removes overlapping mentions and shifts later ones`() {
        val result = DraftText.delete("xx app.ts yygoal", listOf(node(app, 3), node(goal, 12)), 2, 10)
        assertEquals("xxyygoal", result.text)
        assertEquals(listOf("goal" to 4), labels(result.nodes))
    }
}
