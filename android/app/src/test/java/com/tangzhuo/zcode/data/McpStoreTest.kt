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
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections

class McpStoreTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @After
    fun tearDown() {
        scope.cancel()
    }

    private class FakeTransport : RpcTransport {
        private var listener: RpcTransport.Listener? = null
        val sent = Collections.synchronizedList(ArrayList<Pair<List<*>, JsonElement>>())

        override fun connect(listener: RpcTransport.Listener) {
            this.listener = listener
            listener.onFrame(RpcCodec.encode(listOf(RpcClient.RESPONSE_INITIALIZE)))
        }

        override fun send(bytes: ByteArray) {
            val decoded = RpcCodec.decodeAll(bytes.copyOfRange(RPC_FRAME_HEADER_SIZE, bytes.size))
            sent += (decoded[0] as List<*>) to RpcCodec.toJson(decoded.getOrNull(1))
        }

        override fun close() = Unit

        fun succeed(id: Int) {
            listener!!.onFrame(RpcCodec.encode(listOf(RpcClient.RESPONSE_PROMISE_SUCCESS, id)) + RpcCodec.encode(null))
        }
    }

    private fun await(condition: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000L
        while (!condition()) {
            check(System.nanoTime() < deadline) { "等不到 MCP 请求" }
            Thread.sleep(1)
        }
    }

    private fun payload(transport: FakeTransport, index: Int) = (transport.sent[index].second as JsonArray).single().jsonObject

    @Test
    fun `writes fail explicitly when the engine is not bound`() = runBlocking {
        val store = McpStore()
        assertThrows(IllegalStateException::class.java) {
            runBlocking { store.upsert("nas", jsonObj("type" to "http"), null, false) }
        }
        assertThrows(IllegalStateException::class.java) { runBlocking { store.delete("nas", null) } }
        assertThrows(IllegalStateException::class.java) {
            runBlocking { store.setEnabled(jsonObj("name" to "nas", "scope" to "user"), false) }
        }
        Unit
    }

    @Test
    fun `upsert puts a disable flag inside config in the same request`() = runBlocking(Dispatchers.Default) {
        val transport = FakeTransport()
        val services = ZCodeServices(RpcClient(transport, scope), "4.0.0")
        val store = McpStore()
        store.bind(services)
        val pending = async {
            store.upsert("nas", jsonObj("type" to "http", "enable" to true, "enabled" to true), null, enabled = false)
        }
        await { transport.sent.isNotEmpty() }
        val payload = payload(transport, 0)
        assertEquals("upsert", payload.str("action"))
        assertEquals(false, payload.sub("config")?.bool("enabled"))
        assertFalse(payload.sub("config")!!.containsKey("enable"))
        transport.succeed(0)
        pending.await()
    }

    @Test
    fun `upsert enabled true removes legacy and redundant disable flags`() = runBlocking(Dispatchers.Default) {
        val transport = FakeTransport()
        val store = McpStore()
        store.bind(ZCodeServices(RpcClient(transport, scope), "4.0.0"))
        val pending = async {
            store.upsert("nas", jsonObj("type" to "http", "enable" to false, "enabled" to false), null, enabled = true)
        }
        await { transport.sent.isNotEmpty() }
        val config = payload(transport, 0).sub("config")!!
        assertFalse(config.containsKey("enable"))
        assertFalse(config.containsKey("enabled"))
        transport.succeed(0)
        pending.await()
    }

    @Test
    fun `forgetting NAS uses a real delete rather than an upsert or set-enabled`() = runBlocking(Dispatchers.Default) {
        val transport = FakeTransport()
        val store = McpStore()
        store.bind(ZCodeServices(RpcClient(transport, scope), "4.0.0"))
        val pending = async { store.delete("nas", null) }
        await { transport.sent.isNotEmpty() }
        assertEquals(listOf(RpcClient.REQUEST_PROMISE, 0, Channels.McpSync, "saveMcpToUserDirectory"), transport.sent[0].first)
        val payload = payload(transport, 0)
        assertEquals("delete", payload.str("action"))
        assertEquals("nas", payload.str("name"))
        assertFalse(payload.containsKey("config"))
        transport.succeed(0)
        pending.await()
        assertEquals(1, transport.sent.size)
        assertTrue(store.state.value.servers.isEmpty())
    }
}
