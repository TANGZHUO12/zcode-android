package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 内置浏览器的命令时限（1.5.8）。桥（engine/browser-bridge.mjs）那边超时以后只是让模型别等了，界面这边的操作还会继续；
 * 所以界面这边必须先到点、先取消。这些数钉的是「界面比桥短」这一条关系。
 */
class BrowserSessionTest {
    @Test
    fun `the ui gives up before the bridge does`() {
        // 右边是桥那边的数（COMMAND_TIMEOUT_MS，见 engine/browser-bridge.mjs）。桥改了的话这里跟着改，但关系不能反。
        val bridge = mapOf(
            BrowserTools.OPEN to 30_000L,
            BrowserTools.READ to 30_000L,
            BrowserTools.CLICK to 30_000L,
            BrowserTools.TYPE to 30_000L,
            BrowserTools.SCROLL to 30_000L,
            BrowserTools.STATE to 30_000L,
            BrowserTools.NAVIGATE to 30_000L,
            BrowserTools.PDF to 85_000L,
            BrowserTools.SCREENSHOT to 60_000L,
            BrowserTools.WAIT to 70_000L,
            BrowserTools.TABS to 30_000L,
        )
        for ((tool, bridgeTimeout) in bridge) {
            val ui = BrowserSession.timeoutFor(tool)
            assertTrue("$tool：界面这边的时限（$ui）要比桥（$bridgeTimeout）短，到点才来得及先取消", ui < bridgeTimeout)
            assertTrue("$tool：时限太短，正常的页面加载都赶不上", ui >= 20_000L)
        }
        // 没单独指定的用默认值；认不出的工具名也是。
        assertEquals(BrowserSession.timeoutFor("browser_read"), BrowserSession.timeoutFor("whatever_else"))
    }

    @Test
    fun `tab cap stays small`() {
        // 手机上一块屏：两三个 WebView 就到内存上限了。桌面版的 32 不照搬。
        assertEquals(2, BrowserSession.MAX_TABS)
    }

    @Test
    fun `when both slots are the model's the user tab falls back to the most recently used`() {
        val usedAt = mapOf("first" to 10L, "second" to 30L)
        val modelTabs = usedAt.keys.toList()
        // 还有空位：返回 null，调用方新建一个用户的标签。
        assertNull(BrowserSession.userTabOrRecent(modelTabs, isUser = { false }, canCreate = true) { usedAt.getValue(it) })
        // 两个槽都被模型占着：不新建、也不关模型的页面，显示最近用过的那个（"second" 活跃得最晚）。
        assertEquals("second", BrowserSession.userTabOrRecent(modelTabs, isUser = { false }, canCreate = false) { usedAt.getValue(it) })
        // 有用户的标签就一直用它，和有没有空位无关。
        val mixed = listOf("user", "second")
        assertEquals("user", BrowserSession.userTabOrRecent(mixed, isUser = { it == "user" }, canCreate = false) { usedAt[it] ?: 0L })
    }
}
