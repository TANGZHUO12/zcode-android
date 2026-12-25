package com.tangzhuo.zcode.notify

import com.tangzhuo.zcode.data.ZCodeServices
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.rpc.RPC_FRAME_HEADER_SIZE
import com.tangzhuo.zcode.rpc.RpcCodec
import com.tangzhuo.zcode.rpc.RpcClient
import com.tangzhuo.zcode.rpc.RpcTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

/**
 * EngineTaskNotifier 的审批交互订阅严格走 existing-only：RPC 参数在 subscribe/resync/unsubscribe 三处都带
 * runtimePolicy=existing-only；上游拒绝 runtime_unavailable 时不进入重试回调、不反复发订阅；普通 UI 订阅不受影响。
 */
class EngineTaskNotifierExistingOnlyTest {
    private data class Recorded(val method: String, val params: JsonObject)

    private data class Reply(val isError: Boolean, val body: JsonElement)

    private class FakeServerTransport : RpcTransport {
        private var listener: RpcTransport.Listener? = null
        val recorded = Collections.synchronizedList(ArrayList<Recorded>())
        var responder: (String, JsonObject) -> Reply = { method, _ -> defaultReply(method) }

        override fun connect(listener: RpcTransport.Listener) {
            this.listener = listener
        }

        fun deliverInitialize() {
            listener!!.onFrame(RpcCodec.encode(listOf(RpcClient.RESPONSE_INITIALIZE)) + RpcCodec.encode(null))
        }

        override fun send(bytes: ByteArray) {
            val values = RpcCodec.decodeAll(bytes.copyOfRange(RPC_FRAME_HEADER_SIZE, bytes.size))
            val header = values[0] as List<*>
            val type = (header[0] as Number).toInt()
            val id = (header[1] as Number).toInt()
            if (type != RpcClient.REQUEST_PROMISE) return
            val method = header[3] as String
            val body = RpcCodec.toJson(values.getOrNull(1))
            val params = ((body as? kotlinx.serialization.json.JsonArray)?.firstOrNull() as? JsonObject) ?: JsonObject(emptyMap())
            recorded.add(Recorded(method, params))
            val reply = responder(method, params)
            val responseType = if (reply.isError) RpcClient.RESPONSE_PROMISE_ERROR else RpcClient.RESPONSE_PROMISE_SUCCESS
            listener?.onFrame(RpcCodec.encode(listOf(responseType, id)) + RpcCodec.encode(reply.body))
        }

        override fun close() {}

        fun count(method: String): Int = recorded.count { it.method == method }

        fun lastParams(method: String): JsonObject = recorded.last { it.method == method }.params

        companion object {
            fun defaultReply(method: String): Reply = when (method) {
                "subscribeConversationV4" -> Reply(
                    false,
                    kotlinx.serialization.json.buildJsonObject {
                        put("ack", kotlinx.serialization.json.buildJsonObject {
                            put("subscriptionId", JsonPrimitive("sub-test"))
                            put("mode", JsonPrimitive("snapshot"))
                            put("logEpoch", JsonPrimitive("epoch-test"))
                        })
                    },
                )
                "resyncConversationV4" -> Reply(
                    false,
                    kotlinx.serialization.json.buildJsonObject {
                        put("ack", kotlinx.serialization.json.buildJsonObject { put("mode", JsonPrimitive("resume")) })
                    },
                )
                else -> Reply(false, JsonObject(emptyMap()))
            }

            fun runtimeUnavailableReply(): Reply = Reply(
                true,
                kotlinx.serialization.json.buildJsonObject {
                    put("name", JsonPrimitive("Error"))
                    put("message", JsonPrimitive("ZCode Agent runtime is not running."))
                    put("code", JsonPrimitive("ZCODE_AGENT_RUNTIME_UNAVAILABLE"))
                },
            )
        }
    }

    private suspend fun awaitUntil(timeoutMs: Long = 3_000L, condition: () -> Boolean) {
        withTimeout(timeoutMs) {
            while (!condition()) delay(15)
        }
    }

    @Test
    fun activeConversationSendsExistingOnlyOnSubscribeResyncUnsubscribeButUiDefaultUnchanged() = runBlocking(Dispatchers.Default) {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val transport = FakeServerTransport()
        val rpc = RpcClient(transport, scope)
        transport.deliverInitialize()
        withTimeout(3_000L) { rpc.awaitReady() }
        val services = ZCodeServices(rpc, "1.7.8")
        val feed = ActiveConversationFeed(
            sessionId = "sess-notify",
            workspacePath = "/ws/notify",
            scope = scope,
            state = EngineNotificationState(),
            services = services,
            show = {},
            onFailed = {},
            onResolved = {},
        )
        try {
            feed.start()
            awaitUntil { transport.count("subscribeConversationV4") == 1 }
            assertEquals("existing-only", transport.lastParams("subscribeConversationV4").str("runtimePolicy"))

            withTimeout(3_000L) { feed.plan().resync("sub-test", null, true) }
            awaitUntil { transport.count("resyncConversationV4") == 1 }
            assertEquals("existing-only", transport.lastParams("resyncConversationV4").str("runtimePolicy"))

            withTimeout(3_000L) { feed.plan().unsubscribe("sub-test") }
            awaitUntil { transport.count("unsubscribeConversationV4") == 1 }
            assertEquals("existing-only", transport.lastParams("unsubscribeConversationV4").str("runtimePolicy"))

            // 普通界面会话入口不带 runtimePolicy，缺省 start-if-needed 语义完全不变。
            services.subscribeConversation("/ws/ui", "sess-ui")
            val uiSubscribe = transport.lastParams("subscribeConversationV4")
            assertEquals("/ws/ui", uiSubscribe.str("workspacePath"))
            assertFalse("UI 默认 subscribeConversation 不得改带 runtimePolicy: $uiSubscribe", uiSubscribe.containsKey("runtimePolicy"))
        } finally {
            feed.close()
            rpc.close()
            scope.cancel()
        }
    }

    @Test
    fun runtimeUnavailableSubscribeFailureDoesNotEnterRetryCallbackOrLoop() = runBlocking(Dispatchers.Default) {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val transport = FakeServerTransport()
        transport.responder = { method, params ->
            if (method == "subscribeConversationV4") FakeServerTransport.runtimeUnavailableReply()
            else FakeServerTransport.defaultReply(method)
        }
        val rpc = RpcClient(transport, scope)
        transport.deliverInitialize()
        withTimeout(3_000L) { rpc.awaitReady() }
        val services = ZCodeServices(rpc, "1.7.8")
        val failedCallbacks = AtomicInteger(0)
        val feed = ActiveConversationFeed(
            sessionId = "sess-cold-observe",
            workspacePath = "/ws/cold-observe",
            scope = scope,
            state = EngineNotificationState(),
            services = services,
            show = {},
            onFailed = { failedCallbacks.incrementAndGet() },
            onResolved = {},
        )
        try {
            feed.start()
            awaitUntil { transport.count("subscribeConversationV4") >= 1 }
            delay(350)
            assertEquals(
                "runtime_unavailable 属于目标当前不可观察，不应回调 onFailed 进入定时重试",
                0,
                failedCallbacks.get(),
            )
            assertEquals("runtime_unavailable 后不得反复重发 subscribeConversationV4", 1, transport.count("subscribeConversationV4"))
        } finally {
            feed.close()
            rpc.close()
            scope.cancel()
        }
    }

    @Test
    fun ordinarySubscribeFailureStillUsesOnFailedRetryEntry() = runBlocking(Dispatchers.Default) {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val transport = FakeServerTransport()
        transport.responder = { method, _ ->
            if (method == "subscribeConversationV4") {
                Reply(
                    true,
                    kotlinx.serialization.json.buildJsonObject {
                        put("name", JsonPrimitive("Error"))
                        put("message", JsonPrimitive("transient rpc hiccup"))
                    },
                )
            } else {
                FakeServerTransport.defaultReply(method)
            }
        }
        val rpc = RpcClient(transport, scope)
        transport.deliverInitialize()
        withTimeout(3_000L) { rpc.awaitReady() }
        val services = ZCodeServices(rpc, "1.7.8")
        val failedCallbacks = AtomicInteger(0)
        val feed = ActiveConversationFeed(
            sessionId = "sess-transient-observe",
            workspacePath = "/ws/transient-observe",
            scope = scope,
            state = EngineNotificationState(),
            services = services,
            show = {},
            onFailed = { failedCallbacks.incrementAndGet() },
            onResolved = {},
        )
        try {
            feed.start()
            awaitUntil { failedCallbacks.get() >= 1 }
            assertEquals(1, failedCallbacks.get())
            assertEquals(1, transport.count("subscribeConversationV4"))
        } finally {
            feed.close()
            rpc.close()
            scope.cancel()
        }
    }
}
