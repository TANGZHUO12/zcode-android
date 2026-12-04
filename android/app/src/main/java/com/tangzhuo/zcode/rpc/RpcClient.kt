package com.tangzhuo.zcode.rpc

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.launch
import com.tangzhuo.zcode.data.toJsonElement
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** 服务端调用失败。字段与 ZCode `ChannelClient` 从错误对象里透传的一致。 */
class RpcException(
    val errorName: String?,
    message: String,
    val code: JsonElement? = null,
    val data: JsonElement? = null,
    val traceId: String? = null,
) : RuntimeException(if (errorName != null) "$errorName: $message" else message)

/**
 * `@zcode/rpc` 的客户端（对应 `packages/rpc/src/channelClient.ts` 的 ChannelClient）。
 *
 * 一条消息 = 序列化后的头部 + 序列化后的正文：
 *  - 请求：头部 `[请求类型, 序号, 服务名, 方法名]`，正文是参数数组（没有参数就是「未定义」）
 *  - 应答：头部 `[应答类型, 序号]`，正文是数据
 */
class RpcClient(private val transport: RpcTransport, private val scope: CoroutineScope) {
    private val nextId = AtomicInteger()
    private val pending = ConcurrentHashMap<Int, CompletableDeferred<JsonElement>>()
    private val listeners = ConcurrentHashMap<Int, SendChannel<JsonElement>>()
    private val ready = CompletableDeferred<Unit>()

    /** 连接结束时完成，参数是原因（正常关闭为 null）。连接管理器据此重连。 */
    val terminated = CompletableDeferred<Throwable?>()

    @Volatile
    private var ended = false

    init {
        scope.launch { transport.incoming.collect { onMessage(it) } }
        scope.launch { transport.closed.collect { onClosed(it) } }
    }

    /** 服务端发来初始化消息后才能发请求。 */
    suspend fun awaitReady() = ready.await()

    val isReady: Boolean get() = ready.isCompleted && !ended

    /** 调用服务方法：`channel.call(method, args)`。参数按方法签名的顺序排列；null 表示「未定义」。 */
    suspend fun call(channel: String, method: String, vararg args: JsonElement?): JsonElement {
        ready.await()
        val id = nextId.getAndIncrement()
        val waiter = CompletableDeferred<JsonElement>()
        pending[id] = waiter
        send(listOf(REQUEST_PROMISE, id, channel, method), args.toList().toJsonElement())
        return waiter.await()
    }

    /**
     * 订阅服务事件：`channel.listen(event, arg)`。取消收集时自动退订。
     * [onListen] 在订阅请求发出之后被调用——调用方如果要在这之后立刻发起别的请求（比如订阅某个主题），
     * 用它可以保证两条请求在连接上的先后顺序。
     */
    fun events(
        channel: String,
        event: String,
        arg: JsonElement? = null,
        onListen: (() -> Unit)? = null,
    ): Flow<JsonElement> = callbackFlow {
        val id = nextId.getAndIncrement()
        listeners[id] = this
        ready.await()
        send(listOf(REQUEST_EVENT_LISTEN, id, channel, event), arg)
        onListen?.invoke()
        awaitClose {
            listeners.remove(id)
            if (ready.isCompleted && !ended) send(listOf(REQUEST_EVENT_DISPOSE, id), null)
        }
    }

    private fun send(header: List<Any?>, body: JsonElement?) {
        transport.send(OkHttpRpcTransport.frame(RpcCodec.encode(header) + RpcCodec.encode(body)))
    }

    private fun onMessage(frame: ByteArray) {
        val values = RpcCodec.decodeAll(frame)
        val header = values.firstOrNull() as? List<*> ?: throw RpcProtocolException("malformed message header")
        val type = header.getOrNull(0) as? Int ?: throw RpcProtocolException("malformed message type")
        val id = header.getOrNull(1) as? Int ?: -1
        val body = RpcCodec.toJson(values.getOrNull(1))
        when (type) {
            RESPONSE_INITIALIZE -> ready.complete(Unit)

            RESPONSE_PROMISE_SUCCESS -> pending.remove(id)?.complete(body)

            RESPONSE_PROMISE_ERROR -> {
                val error = body as? JsonObject
                fun text(key: String) = error?.get(key)?.let { it as? kotlinx.serialization.json.JsonPrimitive }?.contentOrNull
                pending.remove(id)?.completeExceptionally(
                    RpcException(
                        errorName = text("name"),
                        message = text("message") ?: "RPC call failed",
                        code = error?.get("code"),
                        data = error?.get("data"),
                        traceId = text("traceId"),
                    ),
                )
            }

            RESPONSE_PROMISE_ERROR_OBJ -> pending.remove(id)?.completeExceptionally(RpcException(null, body.toString(), data = body))

            RESPONSE_EVENT_FIRE -> listeners[id]?.trySend(body)

            RESPONSE_EVENT_ERROR -> {
                val error = body as? JsonObject
                val message = error?.get("message")?.jsonPrimitive?.contentOrNull ?: "event failed"
                listeners.remove(id)?.close(RpcException(error?.get("name")?.jsonPrimitive?.contentOrNull, message))
            }

            else -> throw RpcProtocolException("unknown response type $type")
        }
    }

    private fun onClosed(cause: Throwable?) {
        if (ended) return
        ended = true
        val error = RpcException("ConnectionClosed", cause?.message ?: "connection closed")
        ready.completeExceptionally(error)
        terminated.complete(cause)
        pending.values.forEach { it.completeExceptionally(error) }
        listeners.values.forEach { it.close(error) }
        pending.clear()
        listeners.clear()
    }

    fun close() = transport.close()

    companion object {
        /** 请求类型（`RequestType`）。 */
        const val REQUEST_PROMISE = 100
        const val REQUEST_PROMISE_CANCEL = 101
        const val REQUEST_EVENT_LISTEN = 102
        const val REQUEST_EVENT_DISPOSE = 103

        /** 应答类型（`ResponseType`）。 */
        const val RESPONSE_INITIALIZE = 200
        const val RESPONSE_PROMISE_SUCCESS = 201
        const val RESPONSE_PROMISE_ERROR = 202
        const val RESPONSE_PROMISE_ERROR_OBJ = 203
        const val RESPONSE_EVENT_FIRE = 204
        const val RESPONSE_EVENT_ERROR = 205
    }
}
