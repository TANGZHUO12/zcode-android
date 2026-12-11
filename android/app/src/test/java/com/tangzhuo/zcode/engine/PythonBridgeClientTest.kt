package com.tangzhuo.zcode.engine

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 引擎经 Python 的桥发来的「请把 Python 拉起来」：只认这一种，别的都不当回事（用户 2026-12-11 定：用到时才拉）。 */
class PythonBridgeClientTest {
    @Test
    fun `the engine's start request is recognized`() {
        assertTrue(PythonBridgeClient.isStartRequest("""{"kind":"start"}"""))
        assertTrue(PythonBridgeClient.isStartRequest(""" { "kind" : "start" } """))
    }

    @Test
    fun `nothing else triggers a restart`() {
        for (line in listOf(
            """{"kind":"welcome"}""", """{"kind":"cmd","id":"x"}""", """{"kind":"result"}""", """{"kind":"starter"}""",
            """{"id":"start"}""", """{"kind":["start"]}""", "", "not json", "[]",
        )) {
            assertFalse(line, PythonBridgeClient.isStartRequest(line))
        }
    }
}
