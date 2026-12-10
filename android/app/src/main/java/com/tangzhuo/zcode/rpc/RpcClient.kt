package com.tangzhuo.zcode.rpc

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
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
 *
 * 收到的消息排成一条不限长度的队，由一条后台线程上的协程按顺序处理（照桌面端的做法：事件按到达的顺序
 * 一条不落地交给监听者）。2026-12-07 之前这里是「缓冲 256 条、满了就悄悄丢」的通道，处理还在界面线程上：
 * 锁屏期间界面进程被系统冻住，解锁后几千条一齐涌进来，界面线程处理不过来，多出来的就被丢了，
 * 对话停在半截（`docs/02`「与服务端的连接」）。
 */
class RpcClient(private val transport: RpcTransport, private val scope: CoroutineScope) {
    private val nextId = AtomicInteger()
    private val pending = ConcurrentHashMap<Int, CompletableDeferred<JsonElement>>()
    private val listeners = ConcurrentHashMap<Int, Channel<JsonElement>>()
    private val ready = CompletableDeferred<Unit>()

    /** 连接结束时完成，参数是原因（正常关闭为 null）。连接管理器据此重连。 */
    val terminated = CompletableDeferred<Throwable?>()

    @Volatile
    private var ended = false

    /** 排队用的事件：一帧，或者连接结束。 */
    private sealed interface Event {
        class Frame(val bytes: ByteArray) : Event
        class Closed(val cause: Throwable?) : Event
    }

    /** 网络线程往里放、后台线程往外取。不限长度：宁可多占一点内存，也不丢。 */
    private val events = Channel<Event>(Channel.UNLIMITED)

    init {
        scope.launch(Dispatchers.Default) {
            for (event in events) {
                when (event) {
                    is Event.Frame -> runCatching { onMessage(event.bytes) }
                    is Event.Closed -> onClosed(event.cause)
                }
            }
        }
        transport.connect(object : RpcTransport.Listener {
            override fun onFrame(bytes: ByteArray) {
                events.trySend(Event.Frame(bytes))
            }

            override fun onClosed(cause: Throwable?) {
                // 连接结束排在已经收到的帧后面：先把它们处理完，再收尾。
                events.trySend(Event.Closed(cause))
                events.close()
            }
        })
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
        try {
            send(listOf(REQUEST_PROMISE, id, channel, method), args.toList().toJsonElement())
        } catch (error: Exception) {
            pending.remove(id)
            throw error
        }
        // 发出去的那一刻连接正好结束：应答不会来了，别让调用方干等。
        if (ended) pending.remove(id)?.completeExceptionally(RpcException("ConnectionClosed", "connection closed"))
        try {
            return waiter.await()
        } finally {
            // 调用方不等了（比如等回执超时）：把自己从待应答的表里摘掉，不留一条永远没人收的记录。
            pending.remove(id)
        }
    }

    /**
     * 订阅服务事件：`channel.listen(event, arg)`。取消收集时自动退订。
     * [onListen] 在订阅请求发出之后被调用——调用方如果要在这之后立刻发起别的请求（比如订阅某个主题），
     * 用它可以保证两条请求在连接上的先后顺序。
     *
     * 事件排在不限长度的队里，消费得再慢也不丢；连接结束时这个事件源正常结束（不带着异常结束，
     * 否则收集它的那一侧会崩），订阅方会在新连接上重新订阅。
     */
    fun events(
        channel: String,
        event: String,
        arg: JsonElement? = null,
        onListen: (() -> Unit)? = null,
    ): Flow<JsonElement> = flow {
        val id = nextId.getAndIncrement()
        val pipe = Channel<JsonElement>(Channel.UNLIMITED)
        listeners[id] = pipe
        try {
            try {
                ready.await()
            } catch (closed: RpcException) {
                // 还没连上就结束了：什么都不发，正常结束。
                return@flow
            }
            send(listOf(REQUEST_EVENT_LISTEN, id, channel, event), arg)
            onListen?.invoke()
            for (body in pipe) emit(body)
        } finally {
            listeners.remove(id)
            pipe.close()
            if (ready.isCompleted && !ended) runCatching { send(listOf(REQUEST_EVENT_DISPOSE, id), null) }
        }
    }

    private fun send(header: List<Any?>, body: JsonElement?) {
        transport.send(rpcFrame(RpcCodec.encode(header) + RpcCodec.encode(body)))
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

            RESPONSE_EVENT_ERROR -> listeners.remove(id)?.close()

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
        pending.clear()
        listeners.values.forEach { it.close() }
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
