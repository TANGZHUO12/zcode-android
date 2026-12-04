package com.tangzhuo.zcode.ui.composer

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 附件的元信息规则（对照上游 lib/chatAttachmentMetadata.ts）。 */
class AttachmentMetadataTest {
    @Test
    fun `mime types are inferred from the file name`() {
        assertEquals("text/markdown", AttachmentMetadata.inferMime("README.md"))
        assertEquals("application/json", AttachmentMetadata.inferMime("a.JSON"))
        assertEquals("text/plain", AttachmentMetadata.inferMime("run.log"))
        assertEquals("image/png", AttachmentMetadata.inferMime("截图.png"))
        assertEquals("image/jpeg", AttachmentMetadata.inferMime("a.jpeg"))
        assertEquals("video/quicktime", AttachmentMetadata.inferMime("a.mov"))
        assertEquals("application/pdf", AttachmentMetadata.inferMime("a.pdf"))
        assertEquals("application/octet-stream", AttachmentMetadata.inferMime("noext"))
        assertEquals("application/octet-stream", AttachmentMetadata.inferMime(".hidden"))
    }

    @Test
    fun `the declared type wins and pdf is normalised`() {
        assertEquals("application/pdf", AttachmentMetadata.resolveMime("Application/PDF; charset=binary", "a.bin"))
        assertEquals("image/webp", AttachmentMetadata.resolveMime("image/webp", "a.dat"))
        assertEquals("text/csv", AttachmentMetadata.resolveMime(null, "a.csv"))
        assertEquals("text/csv", AttachmentMetadata.resolveMime("", "a.csv"))
    }

    @Test
    fun `sizes are shown the way the desktop app shows them`() {
        assertEquals("1 KB", AttachmentMetadata.formatSize(1))
        assertEquals("4 KB", AttachmentMetadata.formatSize(3_500))
        assertEquals("1.0 MB", AttachmentMetadata.formatSize(1_048_576))
        assertEquals("1.5 MB", AttachmentMetadata.formatSize(1_572_864))
        assertEquals("12 MB", AttachmentMetadata.formatSize(12_582_912))
    }

    @Test
    fun `file names come from the last path segment`() {
        assertEquals("a.ts", AttachmentMetadata.fileName("/w/src/a.ts"))
        assertEquals("a.ts", AttachmentMetadata.fileName("C:\\w\\a.ts"))
        assertEquals("w", AttachmentMetadata.fileName("/w/"))
        assertEquals("", AttachmentMetadata.fileName(""))
    }
}

/** 输入框的草稿：文字和提及节点怎么随编辑变化，面板什么时候开。 */
class ComposerDraftTest {
    private val file = MentionItem("file:/w/src/app.ts", MentionCategory.Files, "app.ts", "src/app.ts", "src/app.ts", "[app.ts](./src/app.ts)")
    private val goal = MentionItem("slash:goal", MentionCategory.Commands, "goal", "", "goal", "/goal")

    private fun type(draft: ComposerDraft, text: String, caret: Int = text.length) =
        draft.onValueChange(TextFieldValue(text, TextRange(caret)))

    @Test
    fun `typing a trigger opens the panel and esc keeps it closed for the same token`() {
        val draft = ComposerDraft()
        assertNull(draft.token)
        type(draft, "/go")
        assertEquals(ActiveTrigger(PromptTrigger.Slash, "go"), draft.token?.active)
        // 按关之后，同一个词元不弹；写法变了才再弹。
        draft.dismissToken()
        assertNull(draft.token)
        type(draft, "/go")
        assertNull(draft.token)
        type(draft, "/goa")
        assertEquals("goa", draft.token?.query)
        draft.dismissToken()
        type(draft, "/go")
        assertEquals("go", draft.token?.query)
    }

    @Test
    fun `a selection is not a token and neither is a mention under the caret`() {
        val draft = ComposerDraft()
        type(draft, "看 /goal 和 @src")
        draft.onValueChange(TextFieldValue(draft.text, TextRange(3, 9)))
        assertNull(draft.token)
        // 光标重新落回词元里，面板再开。
        draft.onValueChange(TextFieldValue(draft.text, TextRange(13, 13)))
        assertEquals(ActiveTrigger(PromptTrigger.Mention, "sr"), draft.token?.active)
        // 光标落在提及节点里：被挪到离它近的那一端，也不算在输入词元里。
        val withMention = ComposerDraft()
        withMention.insertMention(file)
        type(withMention, withMention.text, 5)
        assertNull(withMention.token)
        assertEquals(TextRange(6, 6), withMention.value.selection)
    }

    @Test
    fun `selecting an item replaces the token and puts the caret after the space`() {
        val draft = ComposerDraft()
        type(draft, "请 /go|al 好的".replace("|", ""), 5)
        assertTrue(draft.replaceToken(goal))
        assertEquals("请 goal  好的", draft.text)
        assertEquals(listOf("/goal"), draft.nodes.map { it.item.markdown })
        assertEquals(TextRange(7, 7), draft.value.selection)
        assertNull(draft.token)
        // 面板没开着的时候选不了。
        assertFalse(draft.replaceToken(goal))
    }

    @Test
    fun `backspace next to a mention removes it whole`() {
        val draft = ComposerDraft()
        draft.insertMention(file)
        assertEquals("app.ts ", draft.text)
        type(draft, "app.ts", 6)
        type(draft, "app.t", 5)
        assertEquals("", draft.text)
        assertTrue(draft.nodes.isEmpty())
        assertEquals(TextRange(0, 0), draft.value.selection)
    }

    @Test
    fun `the plus menu inserts where the selection was when it opened`() {
        val draft = ComposerDraft("请看 这里")
        draft.onValueChange(TextFieldValue(draft.text, TextRange(3, 5)))
        draft.anchor()
        // 菜单打开期间光标挪到了别处：仍然插回原来的选区。
        draft.onValueChange(TextFieldValue(draft.text, TextRange(5, 5)))
        draft.insertMention(file)
        assertEquals("请看 app.ts ", draft.text)
        assertEquals(TextRange(10, 10), draft.value.selection)
    }

    @Test
    fun `the outgoing text is markdown and clearing empties everything`() {
        val draft = ComposerDraft()
        type(draft, "解释 ")
        draft.anchor()
        draft.insertMention(file)
        type(draft, "${draft.text}这个文件", draft.caret)
        assertEquals("解释 app.ts 这个文件", draft.text)
        assertEquals("解释 [app.ts](./src/app.ts) 这个文件", draft.markdown)
        draft.clear()
        assertTrue(draft.isEmpty)
        assertEquals("", draft.markdown)
        assertEquals(TextRange(0, 0), draft.value.selection)
    }

    @Test
    fun `an app command only removes its token`() {
        val draft = ComposerDraft()
        // 光标要停在命令后面（再往后就出了这个词元，面板不会开）。
        type(draft, "请 /plan 然后", 7)
        assertTrue(draft.removeToken("plan"))
        assertEquals("请  然后", draft.text)
        assertEquals(TextRange(2, 2), draft.value.selection)
    }
}
