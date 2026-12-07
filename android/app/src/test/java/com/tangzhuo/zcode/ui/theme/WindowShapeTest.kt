package com.tangzhuo.zcode.ui.theme

import org.junit.Assert.assertEquals
import org.junit.Test

/** 窗口形状怎么分：竖屏手机用顶上两栏，方屏机保持左侧 dock。 */
class WindowShapeTest {
    @Test
    fun `square screens keep the left dock and tall phones get the top bars`() {
        // 两台方屏机
        assertEquals(WindowShape.LeftDock, windowShapeFor(497f, 497f))
        assertEquals(WindowShape.LeftDock, windowShapeFor(554f, 554f))
        // 常见的竖屏手机（1080p 到 1440p 的屏，扣掉系统栏之前和之后）
        assertEquals(WindowShape.TopBars, windowShapeFor(384f, 852f))
        assertEquals(WindowShape.TopBars, windowShapeFor(360f, 800f))
        assertEquals(WindowShape.TopBars, windowShapeFor(412f, 915f))
        assertEquals(WindowShape.TopBars, windowShapeFor(384f, 794f))
    }

    @Test
    fun `the boundary belongs to the top bars`() {
        assertEquals(WindowShape.LeftDock, windowShapeFor(400f, 479f))
        // 正好 1.2 倍的算竖屏
        assertEquals(WindowShape.TopBars, windowShapeFor(400f, 480f))
        assertEquals(WindowShape.TopBars, windowShapeFor(360f, 432f))
    }

    @Test
    fun `a phone turned sideways and a wide window keep the left dock`() {
        assertEquals(WindowShape.LeftDock, windowShapeFor(852f, 384f))
        assertEquals(WindowShape.LeftDock, windowShapeFor(800f, 600f))
    }
}
