package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.rpc.RPC_FRAME_HEADER_SIZE
import com.tangzhuo.zcode.rpc.RpcClient
import com.tangzhuo.zcode.rpc.RpcCodec
import com.tangzhuo.zcode.rpc.RpcTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 「项目管理」里移除 / 恢复项目发给服务端的参数形状（1.7.3 修的 bug）：上游的 `deleteProject(id, hostId?)`、
 * `restoreProject(id, hostId?)` 是位置参数，发出去的必须是一个字符串的数组，不能是 `[{id: …}]`。
 * 假的传输层照 `RpcClientTest` 的做法，只多记下每一帧的正文。
 */
class ZCodeServicesProjectArgsTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @After
    fun tearDown() {
        scope.cancel()
    }

    private class FakeTransport : RpcTransport {
        private var listener: RpcTransport.Listener? = null
        val sent = ArrayList<Pair<List<*>, JsonElement>>()

        override fun connect(listener: RpcTransport.Listener) {
            this.listener = listener
        }

        override fun send(bytes: ByteArray) {
            val decoded = RpcCodec.decodeAll(bytes.copyOfRange(RPC_FRAME_HEADER_SIZE, bytes.size))
            sent += (decoded[0] as List<*>) to RpcCodec.toJson(decoded.getOrNull(1))
        }

        override fun close() = Unit

        fun push(header: List<Any?>, body: Any?) {
            listener!!.onFrame(RpcCodec.encode(header) + RpcCodec.encode(body))
        }
    }

    private fun await(what: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000L
        while (!condition()) {
            check(System.nanoTime() < deadline) { "等不到：$what" }
            Thread.sleep(1)
        }
    }

    @Test
    fun `removing and restoring a project send the id as a positional string`() = runBlocking(Dispatchers.Default) {
        val transport = FakeTransport()
        val client = RpcClient(transport, scope)
        transport.push(listOf(RpcClient.RESPONSE_INITIALIZE), null)
        val services = ZCodeServices(client, "4.0.0")

        val removing = async { services.deleteProject("ws-demo") }
        await("deleteProject 发出去") { transport.sent.isNotEmpty() }
        assertEquals(listOf<Any?>(RpcClient.REQUEST_PROMISE, 0, "project", "deleteProject"), transport.sent[0].first)
        assertEquals(JsonArray(listOf(JsonPrimitive("ws-demo"))), transport.sent[0].second)
        transport.push(listOf(RpcClient.RESPONSE_PROMISE_SUCCESS, 0), null)
        removing.await()

        val restoring = async { services.restoreProject("ws-demo") }
        await("restoreProject 发出去") { transport.sent.size == 2 }
        assertEquals(listOf<Any?>(RpcClient.REQUEST_PROMISE, 1, "project", "restoreProject"), transport.sent[1].first)
        assertEquals(JsonArray(listOf(JsonPrimitive("ws-demo"))), transport.sent[1].second)
        transport.push(listOf(RpcClient.RESPONSE_PROMISE_SUCCESS, 1), JsonObject(emptyMap()))
        restoring.await()
        Unit
    }
}
