package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.Socket

/** 引擎经 Python 的桥发来的「请把 Python 拉起来」及连接代际保护。 */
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

    @Test
    fun `start role whitelist and request key validation`() {
        assertEquals("python", PythonBridgeClient.startRole("""{"kind":"start"}"""))
        assertEquals("python-debug", PythonBridgeClient.startRole("""{"kind":"start","role":"python-debug","requestKey":"k1"}"""))
        assertEquals("python", PythonBridgeClient.startRole("""{"kind":"start","role":"evil"}"""))
        assertEquals("python", PythonBridgeClient.startRole("""{"kind":"start","role":"Python-Debug"}"""))
        assertEquals("python", PythonBridgeClient.startRole("""{"kind":"start","role":["python-debug"]}"""))
        assertEquals("python", PythonBridgeClient.startRole("""{"kind":"cmd","role":"python-debug"}"""))
        assertEquals("python", PythonBridgeClient.startRole("not json"))

        assertEquals("k1", PythonBridgeClient.startRequestKey("""{"kind":"start","requestKey":"k1"}"""))
        assertEquals("", PythonBridgeClient.startRequestKey("""{"kind":"start","requestKey":""}"""))
        assertEquals("", PythonBridgeClient.startRequestKey("""{"kind":"start","requestKey":123}"""))
        assertEquals("", PythonBridgeClient.startRequestKey("""{"kind":"start","requestKey":"a\nb"}"""))
        assertEquals("", PythonBridgeClient.startRequestKey("""{"kind":"start","requestKey":"${"x".repeat(129)}"}"""))
    }

    @Test
    fun `parseStart requires dedicated worker token debug requestKey and broker workspace`() {
        val debugLine = """{"kind":"start","role":"python-debug","requestKey":"key-123","workspace":"/data/data/p/files/home/.zcode/workspace/proj-a","workerToken":"worker-tok","workerPort":54321}"""
        val d = PythonBridgeClient.parseStart(debugLine, 42002)!!
        assertEquals(54321, d.port)
        assertEquals("python-debug", d.role)
        assertEquals("worker-tok", d.token)
        assertEquals("key-123", d.requestKey)
        assertEquals("/data/data/p/files/home/.zcode/workspace/proj-a", d.workspace)

        val normal = PythonBridgeClient.parseStart("""{"kind":"start","role":"python","workerToken":"w-normal","workspace":"/forged/ignored"}""", 42002)!!
        assertEquals(42002, normal.port)
        assertEquals("python", normal.role)
        assertEquals("w-normal", normal.token)
        assertEquals("普通 worker start 不携带调试 workspace", "", normal.workspace)

        assertNull("调试 start 缺 workspace 必须拒绝", PythonBridgeClient.parseStart("""{"kind":"start","role":"python-debug","requestKey":"key-123","workerToken":"w"}""", 42002))
        assertNull("相对 workspace 必须拒绝", PythonBridgeClient.parseStart("""{"kind":"start","role":"python-debug","requestKey":"key-123","workspace":"proj-a","workerToken":"w"}""", 42002))
        assertNull("控制字符 workspace 必须拒绝", PythonBridgeClient.parseStart("""{"kind":"start","role":"python-debug","requestKey":"key-123","workspace":"/ws/a\nb","workerToken":"w"}""", 42002))
        assertNull(PythonBridgeClient.parseStart("""{"kind":"start","workerToken":""}""", 42002))
        assertNull(PythonBridgeClient.parseStart("""{"kind":"start","workerToken":12345}""", 42002))
        assertNull(PythonBridgeClient.parseStart("""{"kind":"start","workerToken":null}""", 42002))
        assertNull(PythonBridgeClient.parseStart("""{"kind":"start","token":"ui-token","requestKey":"key-123","role":"python-debug","workspace":"/ws/a"}""", 42002))
        assertNull(PythonBridgeClient.parseStart("""{"kind":"start","role":"python-debug","workerToken":"w","workspace":"/ws/a"}""", 42002))
        assertEquals(42002, PythonBridgeClient.parseStart("""{"kind":"start","workerToken":"w","workerPort":"12345"}""", 42002)!!.port)
        assertEquals(42002, PythonBridgeClient.parseStart("""{"kind":"start","workerToken":"w","workerPort":0}""", 42002)!!.port)
        assertEquals(42002, PythonBridgeClient.parseStart("""{"kind":"start","workerToken":"w","workerPort":70000}""", 42002)!!.port)
        assertNull(PythonBridgeClient.parseStart("""{"kind":"start","workerToken":"w"}""", 0))
        assertNull(PythonBridgeClient.parseStart("""{"kind":"welcome","workerToken":"w"}""", 42002))
        assertNull(PythonBridgeClient.parseStart("not json", 42002))
    }

    @Test
    fun `old socket close or late attach never clobbers a newer socket`() {
        val slot = PythonBridgeSocketSlot()
        val s1 = Socket()
        val s2 = Socket()
        try {
            val (g1, none) = slot.begin()
            assertNull(none)
            assertTrue(slot.attach(g1, s1))

            val (g2, replaced) = slot.begin()
            assertSame(s1, replaced)
            assertNull(slot.current())

            // 新连接先 attach；随后旧代际才结束 cleanup，不能清掉新 socket。
            assertTrue(slot.attach(g2, s2))
            slot.detach(g1, s1)
            assertSame(s2, slot.current())

            // 旧代际迟到的 attach 也不能覆盖新 socket。
            assertFalse(slot.attach(g1, s1))
            assertSame(s2, slot.current())

            // 同一代际但不同实例的 detach 也不清。
            slot.detach(g2, s1)
            assertSame(s2, slot.current())

            slot.detach(g2, s2)
            assertNull(slot.current())
        } finally {
            s1.close()
            s2.close()
        }
    }
}
