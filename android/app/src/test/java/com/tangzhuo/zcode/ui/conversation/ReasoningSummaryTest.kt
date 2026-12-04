package com.tangzhuo.zcode.ui.conversation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 思考行的流式摘要和耗时（对照上游 components/ai-elements/reasoning.tsx）。 */
class ReasoningSummaryTest {
    @Test
    fun `the streaming summary is the last non-empty line`() {
        assertEquals("用户想看长文本", reasoningStreamingSummary("先想一想\n用户想看长文本\n"))
        assertEquals("第三行", reasoningStreamingSummary("第一行\r\n第二行\r\n\r\n  第三行  \n\n"))
        assertEquals("", reasoningStreamingSummary(""))
        assertEquals("", reasoningStreamingSummary("\n \n"))
        // 还没有换行的整段文字原样给。
        assertEquals("用户要求简短回复，我直接回答。", reasoningStreamingSummary("用户要求简短回复，我直接回答。"))
    }

    @Test
    fun `the duration comes from the next row and needs at least one second`() {
        // 手机上的真实数据：思考行和正文行相差 85 毫秒，当作没有数据。
        assertNull(reasoningDurationSeconds(1796336473228, 1796336473313))
        assertNull(reasoningDurationSeconds(1000, null))
        assertNull(reasoningDurationSeconds(0, 5000))
        assertNull(reasoningDurationSeconds(5000, 1000))
        assertEquals(1, reasoningDurationSeconds(1000, 2000))
        assertEquals(4, reasoningDurationSeconds(1000, 4300))
    }
}
