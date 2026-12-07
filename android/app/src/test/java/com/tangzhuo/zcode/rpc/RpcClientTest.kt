package com.tangzhuo.zcode.rpc

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * RPC 客户端收发消息的规矩。2026-12-07 之前，服务端推来的消息排在一条「缓冲 256 条、满了就悄悄丢」的通道里，
 * 锁屏后解锁时一齐涌进来的帧被丢掉，对话停在半截（`docs/02`「与服务端的连接」）。这里钉住：不丢、按顺序、
 * 连接结束时调用有结果、事件源正常结束。
 */
class RpcClientTest {
    /**
     * 客户端用它自己的 scope：内部那条「一直收消息」的协程要活到 [tearDown] 才停。
     * 放进测试的 runBlocking 里的话，runBlocking 会一直等它（它永远不结束），整个测试就卡住了。
     */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @After
    fun tearDown() {
        scope.cancel()
    }

    /** 假的传输层：记下发出去的请求，按需往里塞应答。 */
    private class FakeTransport : RpcTransport {
        private var listener: RpcTransport.Listener? = null
        val sent = ArrayList<List<*>>()

        override fun connect(listener: RpcTransport.Listener) {
            this.listener = listener
        }

        override fun send(bytes: ByteArray) {
            // 客户端交过来的是整帧（13 字节的头 + 载荷），这里只看载荷。
            sent += RpcCodec.decodeAll(bytes.copyOfRange(RPC_FRAME_HEADER_SIZE, bytes.size)).firstOrNull() as List<*>
        }

        override fun close() = Unit

        /** 服务端发来一条消息：头部加正文。交给监听者的是剥掉传输帧头之后的载荷（真传输层就是这么做的）。 */
        fun push(header: List<Any?>, body: Any?) {
            listener!!.onFrame(RpcCodec.encode(header) + RpcCodec.encode(body))
        }

        fun drop(cause: Throwable?) = listener!!.onClosed(cause)
    }

    /**
     * 等某个条件成立：按真实时间轮询。这里在测试线程上 sleep，所以测试里的协程必须跑在后台调度器上
     * （`runBlocking(Dispatchers.Default)`）——`runBlocking` 默认是单线程事件循环，一堵就什么都推不动。
     */
    private fun until(what: String, timeoutMs: Long = 10_000L, condition: () -> Boolean) {
        val deadline = System.nanoTime() + timeoutMs * 1_000_000
        while (!condition()) {
            if (System.nanoTime() > deadline) throw AssertionError("等不到：$what（${timeoutMs} ms）")
            Thread.sleep(1)
        }
    }

    @Test
    fun `a burst of events is delivered in full and in order`() = runBlocking(Dispatchers.Default) {
        val transport = FakeTransport()
        val client = RpcClient(transport, scope)
        transport.push(listOf(RpcClient.RESPONSE_INITIALIZE), null)
        val received = ArrayList<String>()
        val source = launch { client.events("agent", "frame").collect { received += it.jsonPrimitive.content } }
        until("监听请求发出去") { transport.sent.size == 1 }
        // 一口气推 5000 条事件：比原来的缓冲（256 条）多得多。
        repeat(5_000) { index -> transport.push(listOf(RpcClient.RESPONSE_EVENT_FIRE, 0), JsonPrimitive(index)) }
        until("事件全部收到") { received.size == 5_000 }
        assertEquals((0 until 5_000).map(Int::toString), received)
        source.cancel()
    }

    @Test
    fun `a call sends a request and returns the response body`() = runBlocking(Dispatchers.Default) {
        val transport = FakeTransport()
        val client = RpcClient(transport, scope)
        transport.push(listOf(RpcClient.RESPONSE_INITIALIZE), null)
        val call = async { client.call("agent", "ping", JsonPrimitive(1)) }
        until("请求发出去") { transport.sent.size == 1 }
        assertEquals(listOf<Any?>(RpcClient.REQUEST_PROMISE, 0, "agent", "ping"), transport.sent[0])
        transport.push(listOf(RpcClient.RESPONSE_PROMISE_SUCCESS, 0), JsonPrimitive("pong"))
        assertEquals("pong", call.await().jsonPrimitive.content)
    }

    @Test
    fun `ending the connection fails pending calls and ends event sources without an error`() = runBlocking(Dispatchers.Default) {
        val transport = FakeTransport()
        val client = RpcClient(transport, scope)
        transport.push(listOf(RpcClient.RESPONSE_INITIALIZE), null)
        var sourceError: Throwable? = null
        val source = launch { client.events("agent", "frame").collect { } }
        source.invokeOnCompletion { sourceError = it }
        until("监听请求发出去") { transport.sent.size == 1 }
        val call = async { runCatching { client.call("agent", "slow") } }
        until("请求发出去") { transport.sent.size == 2 }
        transport.drop(IOException("socket closed"))
        val outcome = call.await()
        val error = outcome.exceptionOrNull()
        assertTrue("调用应该以连接结束失败，实际是 $outcome", error is RpcException && error.errorName == "ConnectionClosed")
        source.join()
        // 事件源要正常结束：带着异常结束的话，收集它的那一侧（界面里的订阅）会崩。
        assertNull("事件源带着异常结束了", sourceError)
        assertTrue(client.terminated.isCompleted)
        assertFalse(client.isReady)
    }
}
