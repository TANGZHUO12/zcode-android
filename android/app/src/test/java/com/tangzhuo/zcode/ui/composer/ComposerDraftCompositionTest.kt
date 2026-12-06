package com.tangzhuo.zcode.ui.composer

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 输入框草稿对输入法「组合区」的处理。
 *
 * 用拼音之类的输入法打中文时，正在拼的那几个字母处在「组合中」：输入法通过 setComposingText 把它们发给输入框，
 * 输入框要把 composition（组合区）原样写回 `TextFieldValue`，否则控件会认为组合区没了、重启输入法，
 * 正在拼的拼音被当成英文提交掉（用户反馈「小企鹅输入法只能打英文」）。
 *
 * 这里直接按输入法会发的那一串值去调 onValueChange，断言每一步组合区都还在。
 */
class ComposerDraftCompositionTest {
    /** 输入法逐键 setComposingText 时发出来的值。 */
    private fun composing(text: String) = TextFieldValue(text, TextRange(text.length), TextRange(0, text.length))

    @Test
    fun `拼音逐个字母拼的时候组合区一直保留`() {
        val draft = ComposerDraft()
        var word = ""
        for (letter in listOf("n", "i", "h", "a", "o")) {
            word += letter
            draft.onValueChange(composing(word))
            assertEquals("拼到「$word」时正文", word, draft.text)
            assertEquals("拼到「$word」时组合区", TextRange(0, word.length), draft.value.composition)
        }
    }

    @Test
    fun `选词上屏之后组合区清掉 正文是中文`() {
        val draft = ComposerDraft()
        draft.onValueChange(composing("nihao"))
        // 输入法选词：把「你好」提交进去，组合区清空。
        draft.onValueChange(TextFieldValue("你好", TextRange(2)))
        assertEquals("你好", draft.text)
        assertNull(draft.value.composition)
    }

    @Test
    fun `组合区越界时被钳进正文 不会卡坏光标`() {
        val draft = ComposerDraft("abc")
        // TextFieldValue 在构造时就会把越界的组合区钳进正文范围（Compose 自己的行为），这里确认结果仍然可用。
        draft.onValueChange(TextFieldValue("abcd", TextRange(4), TextRange(0, 9)))
        val composition = draft.value.composition
        assertTrue("组合区应当落在正文范围里：$composition", composition == null || composition.max <= 4)
        assertEquals("abcd", draft.text)
    }

    @Test
    fun `只动光标时组合区不受影响`() {
        val draft = ComposerDraft()
        draft.onValueChange(composing("ni"))
        // 输入法把光标从末尾挪到中间（选候选时的常见动作），正文不变。
        draft.onValueChange(TextFieldValue("ni", TextRange(1), TextRange(0, 2)))
        assertEquals(TextRange(0, 2), draft.value.composition)
        assertEquals(1, draft.value.selection.start)
    }

    @Test
    fun `组合区在已有文字后面时也保留`() {
        val draft = ComposerDraft("前缀")
        draft.onValueChange(composing("nihao"))
        draft.onValueChange(TextFieldValue("前缀abc", TextRange(5), TextRange(2, 5)))
        assertEquals(TextRange(2, 5), draft.value.composition)
    }
}
