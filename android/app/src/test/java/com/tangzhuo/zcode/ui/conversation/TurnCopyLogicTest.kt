package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 整轮助手复制、底部区出什么、跟底状态机的纯逻辑（对应 TurnCopy.kt 和 Timeline.kt 里的 followingAfter / SelectionRegistry）。
 */
class TurnCopyLogicTest {
    private var nextId = 1L

    private fun row(
        kind: String,
        text: String = "",
        state: String? = "complete",
        canFork: Boolean = false,
        entityId: String? = null,
    ): ConversationRow = ConversationRow(
        jsonObj(
            "rowId" to nextId++, "kind" to kind, "text" to text, "state" to state,
            "actions" to jsonObj("canFork" to canFork), "entityId" to entityId,
        ),
    )

    // ── 一轮底下挂不挂操作栏、出哪些按钮 ─────────────────────────────────────────

    @Test
    fun `only the last completed assistantText shows turn actions`() {
        val user = row("userInput", "帮我查一下")
        val first = row("assistantText", "我先查查看", state = "complete")
        val tool = row("toolCall")
        val last = row("assistantText", "查完了", state = "complete")
        val rows = listOf(user, first, tool, last)

        val lastId = lastAssistantRowId(rows)
        assertEquals(last.rowId, lastId)
        assertFalse(shouldShowAssistantActions(first, lastId, "我先查查看\n\n查完了"))
        assertTrue(shouldShowAssistantActions(last, lastId, "我先查查看\n\n查完了"))
    }

    @Test
    fun `streaming or failed tail does not show turn actions`() {
        val streaming = row("assistantText", "正在写…", state = "streaming")
        val failed = row("assistantText", "写了一半", state = "failed")
        assertFalse(shouldShowAssistantActions(streaming, streaming.rowId, "正在写…"))
        assertFalse(shouldShowAssistantActions(failed, failed.rowId, "写了一半"))
        assertNull(lastAssistantRowId(listOf(row("userInput", "你好"), row("toolCall"))))
        // 没有助手正文：谁都不挂。
        assertFalse(shouldShowAssistantActions(row("userInput", "你好"), null, ""))
    }

    @Test
    fun `interrupted turn gets copy but never fork or artifact cards`() {
        // 1.6.8（A128）：点了停止的那一轮，底下也出「复制」；分叉只从说完的那条分，产物卡片也只跟着说完的那一轮。
        val interrupted = row("assistantText", "写了一半", state = "interrupted", canFork = true, entityId = "msg_1")
        assertTrue(shouldShowAssistantActions(interrupted, interrupted.rowId, "写了一半"))
        assertFalse(turnFinished(interrupted))
        assertFalse(canForkAssistant(interrupted))
    }

    @Test
    fun `interrupted turn with nothing to copy shows no turn actions`() {
        // 一个字都没出来就停了：底下不该孤零零一个点不动的灰按钮（复制按钮的可用与否看的就是这段正文）。
        val interrupted = row("assistantText", "", state = "interrupted")
        val rows = listOf(row("userInput", "你好"), interrupted)
        assertFalse(shouldShowAssistantActions(interrupted, lastAssistantRowId(rows), turnCopyableAssistantText(rows)))
        // 正文只剩产物引用指令时同样没东西可复制。
        val onlyCitation = row("assistantText", """::zcode-file-citation{path="a.pdf" purpose="output"}""", state = "interrupted")
        assertFalse(shouldShowAssistantActions(onlyCitation, onlyCitation.rowId, turnCopyableAssistantText(listOf(onlyCitation))))
    }

    @Test
    fun `fork needs a finished turn, permission and a message id`() {
        assertTrue(canForkAssistant(row("assistantText", state = "complete", canFork = true, entityId = "msg_1")))
        assertFalse(canForkAssistant(row("assistantText", state = "complete", canFork = false, entityId = "msg_1")))
        assertFalse(canForkAssistant(row("assistantText", state = "complete", canFork = true)))
        assertTrue(turnFinished(row("assistantText", state = "complete")))
        assertFalse(turnFinished(row("assistantText", state = "streaming")))
    }

    // ── 整轮「复制」的正文 ─────────────────────────────────────────────────────

    @Test
    fun `turn copy strips output citations while raw text keeps them for artifact extraction`() {
        val rows = listOf(
            row("userInput", "生成报告"),
            row("assistantText", "第一段结论。"),
            row("toolCall"),
            row("assistantText", """报告已生成。::zcode-file-citation{path="report.docx" purpose="output"}"""),
        )
        assertEquals(
            "第一段结论。\n\n报告已生成。::zcode-file-citation{path=\"report.docx\" purpose=\"output\"}",
            turnRawAssistantText(rows),
        )
        assertEquals("第一段结论。\n\n报告已生成。", turnCopyableAssistantText(rows))
    }

    @Test
    fun `segments containing only output citations are skipped in copied text`() {
        val rows = listOf(
            row("assistantText", "正文内容"),
            row("assistantText", """  ::zcode-file-citation{path="out.pdf" purpose="output"}  """),
            row("assistantText", """参考了 ::zcode-file-citation{path="in.pdf" purpose="input"}"""),
        )
        assertEquals(
            "正文内容\n\n参考了 ::zcode-file-citation{path=\"in.pdf\" purpose=\"input\"}",
            turnCopyableAssistantText(rows),
        )
    }

    @Test
    fun `nothing left to copy gives an empty string`() {
        // 全部段落清完都是空的：返回空串（复制按钮据此置灰；中途停下的那一轮据此不出操作栏）。
        val rows = listOf(
            row("userInput", "生成报告"),
            row("assistantText", """::zcode-file-citation{path="a.pdf" purpose="output"}"""),
            row("toolCall", "工具输出不算正文"),
            row("assistantText", """::zcode-file-citation{path="b.pdf" purpose="output"}"""),
        )
        assertEquals("", turnCopyableAssistantText(rows))
        assertEquals("", turnCopyableAssistantText(listOf(row("userInput", "你好"), row("toolCall"))))
    }

    @Test
    fun `whitespace-only segments are skipped`() {
        val rows = listOf(
            row("assistantText", "第一段"),
            row("assistantText", "   \n\t "),
            row("assistantText", ""),
            row("assistantText", "第三段\n"),
        )
        assertEquals("第一段\n\n第三段", turnCopyableAssistantText(rows))
        // 空白段夹在中间不留连续的空行。
        assertEquals("第一段\n\n第三段", turnCopyableAssistantText(listOf(row("assistantText", "  第一段  "), row("assistantText", "\n\n"), row("assistantText", "  第三段  "))))
    }

    @Test
    fun `unquoted output citations are removed too`() {
        // 模型不一定给属性加引号。清不掉的话那句内部指令会原样进剪贴板。
        val rows = listOf(
            row("assistantText", """做完了。::zcode-file-citation{path=/tmp/a.pdf purpose=output}"""),
        )
        assertEquals("做完了。", turnCopyableAssistantText(rows))
        val spaced = listOf(row("assistantText", """做完了。::zcode-file-citation{path="/tmp/a b.pdf" purpose = output}"""))
        assertEquals("做完了。", turnCopyableAssistantText(spaced))
        // 不加引号的 input 照样留着。
        val input = listOf(row("assistantText", """参考了 ::zcode-file-citation{path=/tmp/in.pdf purpose=input}"""))
        assertEquals("参考了 ::zcode-file-citation{path=/tmp/in.pdf purpose=input}", turnCopyableAssistantText(input))
    }

    @Test
    fun `several citations in one sentence are all removed`() {
        val rows = listOf(
            row(
                "assistantText",
                """甲::zcode-file-citation{path="a.pdf" purpose="output"}乙::zcode-file-citation{path="b.pdf" purpose="output"}丙""",
            ),
        )
        assertEquals("甲乙丙", turnCopyableAssistantText(rows))
        // 和 input 的混在一起：只去掉 output 的。
        val mixed = listOf(
            row("assistantText", """甲::zcode-file-citation{path="a.pdf" purpose="output"}乙::zcode-file-citation{path="in.pdf" purpose="input"}丙"""),
        )
        assertEquals("""甲乙::zcode-file-citation{path="in.pdf" purpose="input"}丙""", turnCopyableAssistantText(mixed))
    }

    @Test
    fun `citations with a purpose other than output are kept, same as on screen`() {
        // 清的规则和显示正文是同一个 ArtifactReferences.clean：它只去 purpose="output"，别的用途原样留着（和屏幕上一致）。
        val rows = listOf(
            row(
                "assistantText",
                """读了 ::zcode-file-citation{path="x.pdf" purpose="read"}；没写用途的 ::zcode-file-citation{path="y.pdf"}；"""
                    + """ 大小写不同的 ::zcode-file-citation{path="z.pdf" purpose="OUTPUT"}""",
            ),
        )
        val text = turnCopyableAssistantText(rows)
        assertEquals(rows[0].text, text)
        assertEquals(ArtifactReferences.clean(rows[0].text), text)
    }

    // ── 错误横幅的「复制」 ─────────────────────────────────────────────────────

    @Test
    fun `error banner copy joins non-blank fields in order`() {
        assertEquals(
            "请求失败\n\nTraceID: tr-123\n\nstack trace",
            errorBannerCopyText("请求失败", "tr-123", "stack trace"),
        )
        assertEquals(
            "请求失败",
            errorBannerCopyText("请求失败", "  ", null),
        )
        assertEquals(
            "TraceID: tr-9\n\n详情",
            errorBannerCopyText("", "tr-9", "详情"),
        )
        assertEquals("", errorBannerCopyText(" ", null, ""))
    }

    // ── 跟底状态机（Timeline.kt：followingAfter / SelectionRegistry） ─────────────

    @Test
    fun `a starting scroll or selection stops following, a stopped scroll or a vanished selection resumes only at the bottom`() {
        // 开始：先停止跟随，不等它停下（用户正要离开底部，或者正在选字）。
        assertFalse(followingAfter(FollowEvent.ScrollStarted, canScrollForward = true))
        assertFalse(followingAfter(FollowEvent.ScrollStarted, canScrollForward = false))
        assertFalse(followingAfter(FollowEvent.SelectionStarted, canScrollForward = true))
        assertFalse(followingAfter(FollowEvent.SelectionStarted, canScrollForward = false))
        // 停下 / 消失：往下已经滚不动（贴着底部）才恢复，不在就不打扰。
        assertTrue(followingAfter(FollowEvent.ScrollStopped, canScrollForward = false))
        assertFalse(followingAfter(FollowEvent.ScrollStopped, canScrollForward = true))
        assertTrue(followingAfter(FollowEvent.SelectionEnded, canScrollForward = false))
        assertFalse(followingAfter(FollowEvent.SelectionEnded, canScrollForward = true))
    }

    @Test
    fun `selection registry reports a start once and an end only when the last selection is gone`() {
        val registry = SelectionRegistry()
        val block = Any()
        // 块刚画出来时报的「没有选区」不算事。
        assertNull(registry.update(block, false))
        assertEquals(FollowEvent.SelectionStarted, registry.update(block, true))
        assertNull(registry.update(block, true))
        assertEquals(FollowEvent.SelectionEnded, registry.update(block, false))
        // 消失时注销一次、块没了又注销一次：第二次不重复报。
        assertNull(registry.update(block, false))
    }

    @Test
    fun `moving a selection to another block is not an end in between`() {
        val registry = SelectionRegistry()
        val first = Any()
        val second = Any()
        registry.update(first, true)
        // 在 A 里选着字又去长按 B：B 的选区先出现、A 的要等失焦之后才自己消失，中间没有「结束」。
        assertNull(registry.update(second, true))
        assertNull(registry.update(first, false))
        assertEquals(FollowEvent.SelectionEnded, registry.update(second, false))
        // 顺序反过来（A 先消失、B 再出现）：中间报一次结束、再一次开始，按顺序处理之后停在「有选区」。
        assertEquals(FollowEvent.SelectionStarted, registry.update(first, true))
        assertEquals(FollowEvent.SelectionEnded, registry.update(first, false))
        assertEquals(FollowEvent.SelectionStarted, registry.update(second, true))
    }

    @Test
    fun `following resumes after a selection made at the bottom is dismissed`() {
        // 1.6.8（A128）的回归：选过一次字之后，发新消息不再自动跟底、只冒「滚动到底部」按钮。
        // 照 Timeline 里的接法把登记处和状态机连起来走一遍。
        var following = true
        val registry = SelectionRegistry()
        val block = Any()
        fun step(selecting: Boolean, canScrollForward: Boolean) {
            registry.update(block, selecting)?.let { following = followingAfter(it, canScrollForward) }
        }
        // 贴着底部选字：停止跟随。
        step(true, canScrollForward = false)
        assertFalse(following)
        // 选区消失、还在底部：恢复。
        step(false, canScrollForward = false)
        assertTrue(following)
        // 选着字的这段时间里新内容已经冒出视口：选区消失后不恢复（等按钮或下一次滚动），和滚动停下的规矩一样。
        step(true, canScrollForward = false)
        step(false, canScrollForward = true)
        assertFalse(following)
    }
}
