package com.tangzhuo.zcode.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 个性化指令草稿的状态（对照上游 PersonalizationSection.tsx 里的 canSave、overLimit、formatKb）。 */
class UserInstructionsStateTest {
    @Test
    fun `sizes are shown as whole kilobytes rounded up`() {
        assertEquals("0 KB", UserInstructionsStore.formatKb(0))
        assertEquals("1 KB", UserInstructionsStore.formatKb(1))
        assertEquals("1 KB", UserInstructionsStore.formatKb(1024))
        assertEquals("2 KB", UserInstructionsStore.formatKb(1025))
        assertEquals("100 KB", UserInstructionsStore.formatKb(USER_INSTRUCTIONS_MAX_BYTES))
    }

    @Test
    fun `the draft is counted in utf-8 bytes`() {
        assertEquals(0, UserInstructionsStore.State(draft = "").draftBytes)
        assertEquals(3, UserInstructionsStore.State(draft = "abc").draftBytes)
        assertEquals(6, UserInstructionsStore.State(draft = "中文").draftBytes)
    }

    @Test
    fun `saving needs a change that is within the limit and no save in flight`() {
        // 文件还没读到：不能编辑，也谈不上有没有修改。
        val loading = UserInstructionsStore.State()
        assertFalse(loading.dirty)
        assertFalse(loading.canEdit)
        assertFalse(loading.canSave)

        val clean = UserInstructionsStore.State(readState = InstructionsReadState.Ready, baseline = "a", draft = "a")
        assertFalse(clean.dirty)
        assertTrue(clean.canEdit)
        assertFalse(clean.canSave)

        val changed = clean.copy(draft = "ab")
        assertTrue(changed.dirty)
        assertTrue(changed.canSave)

        assertFalse(changed.copy(saving = true).canSave)
        assertFalse(changed.copy(saving = true).canEdit)

        val over = clean.copy(draft = "x".repeat(USER_INSTRUCTIONS_MAX_BYTES + 1))
        assertTrue(over.overLimit)
        assertTrue(over.dirty)
        assertFalse(over.canSave)
        // 正好 100 KB 不算超。
        assertFalse(clean.copy(draft = "x".repeat(USER_INSTRUCTIONS_MAX_BYTES)).overLimit)

        val failed = UserInstructionsStore.State(readState = InstructionsReadState.Error, draft = "ab")
        assertFalse(failed.dirty)
        assertFalse(failed.canEdit)
    }
}
