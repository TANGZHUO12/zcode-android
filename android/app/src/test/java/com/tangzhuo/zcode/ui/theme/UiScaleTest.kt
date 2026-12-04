package com.tangzhuo.zcode.ui.theme

import org.junit.Assert.assertEquals
import org.junit.Test

/** 两档尺寸怎么分（一个 APK 同时适配 Q25 和 P26）。 */
class UiScaleTest {
    @Test
    fun `q25 sized windows use the base tier and p26 sized windows are scaled up`() {
        assertEquals(1f, uiScaleFor(497f), 0.0001f)
        assertEquals(1f, uiScaleFor(470f), 0.0001f)
        assertEquals(1.1f, uiScaleFor(554f), 0.0001f)
        assertEquals(1.1f, uiScaleFor(600f), 0.0001f)
    }

    @Test
    fun `the boundary belongs to the larger tier`() {
        assertEquals(1f, uiScaleFor(519.9f), 0.0001f)
        assertEquals(1.1f, uiScaleFor(520f), 0.0001f)
    }
}
