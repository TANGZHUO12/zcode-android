package com.tangzhuo.zcode.rpc

import android.util.Log
import com.tangzhuo.zcode.engine.EngineController
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * 界面与 ZCode 服务端之间的连接。引擎就绪后连接；断了按退避自动重连；引擎重启后重新连接。
 *
 * 走的是桌面版的通道 `/ws/host`（clientMode = desktop-continuous，带逐字的流式增量）。
 * 它需要一个一次性凭证：先用访问令牌向 `/api/rpc-host-capability` 换取（30 秒有效），
 * 再放在请求头 `x-zcode-rpc-host-capability` 里发起 WebSocket 升级。
 */
class ZCodeConnection(private val engine: EngineController, private val scope: CoroutineScope) {
    sealed interface State {
        data object Idle : State
        data class Connecting(val attempt: Int) : State
        data class Connected(val client: RpcClient) : State
        data class Failed(val reason: String) : State
    }

    private val _state = MutableStateFlow<State>(State.Idle)
    val state: StateFlow<State> = _state.asStateFlow()

    /** 当前可用的客户端；没连上时为 null。 */
    val client: RpcClient? get() = (_state.value as? State.Connected)?.client

    private var session: Job? = null
    private val http = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    init {
        scope.launch {
            engine.state.collect { ready ->
                session?.cancel()
                session = null
                if (ready is EngineState.Ready) session = launch { maintain(ready) } else _state.value = State.Idle
            }
        }
    }

    private suspend fun maintain(engine: EngineState.Ready) {
        var attempt = 0
        while (true) {
            attempt++
            _state.value = State.Connecting(attempt)
            try {
                val client = open(engine)
                Log.i(TAG, "connected (attempt $attempt)")
                _state.value = State.Connected(client)
                val cause = client.terminated.await()
                Log.w(TAG, "connection ended: ${cause?.message ?: "closed by server"}")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "connect failed (attempt $attempt): ${error.message}")
                _state.value = State.Failed(error.message ?: StringsSettings.RPC_CONNECT_FAILED)
            }
            delay(minOf(1_000L shl (attempt - 1).coerceAtMost(4), 15_000L))
        }
    }

    private suspend fun open(engine: EngineState.Ready): RpcClient {
        val capability = fetchCapability(engine)
        // 升级请求本身也要带访问令牌：鉴权中间件先于凭证检查执行。
        val request = Request.Builder()
            .url("ws://${engine.host}:${engine.port}/ws/host")
            .header("Authorization", "Bearer ${engine.token}")
            .header(HOST_CAPABILITY_HEADER, capability)
            .build()
        val transport = OkHttpRpcTransport(http, request)
        // 客户端一建出来就开始收（收下来的东西怎么排队、在哪条线程上处理见 RpcClient）。
        val client = RpcClient(transport, scope)
        try {
            withTimeout(HANDSHAKE_TIMEOUT_MS) { client.awaitReady() }
        } catch (timeout: TimeoutCancellationException) {
            // 握手超时**不是**「这次连接被取消」。`TimeoutCancellationException` 是 `CancellationException` 的子类，
            // 以前让它原样抛出去，maintain 里那句 `catch (CancellationException) { throw }` 就当成调用方取消、
            // 整条重连循环悄悄结束——之后界面一直连不上，只能重启 App（2026-12-11 查明）。
            // 换成一个普通的失败，让 maintain 记一行日志、按退避重连。
            client.close()
            throw RpcException("HandshakeTimeout", StringsSettings.RPC_HANDSHAKE_TIMEOUT.replace("{seconds}", (HANDSHAKE_TIMEOUT_MS / 1000).toString()))
        }
        return client
    }

    private suspend fun fetchCapability(engine: EngineState.Ready): String = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url("${engine.httpUrl}/api/rpc-host-capability")
            .header("Authorization", "Bearer ${engine.token}")
            .post(ByteArray(0).toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) throw RpcException("CapabilityRequestFailed", "HTTP ${response.code}: $text")
            Json.parseToJsonElement(text).jsonObject["capability"]?.jsonPrimitive?.content
                ?: throw RpcException("CapabilityRequestFailed", "no capability in response")
        }
    }

    companion object {
        private const val TAG = "ZCodeConnection"
        const val HOST_CAPABILITY_HEADER = "x-zcode-rpc-host-capability"

        /** 连上 WebSocket 之后等服务端初始化消息的上限。超时按一次失败的尝试处理，继续重连。 */
        private const val HANDSHAKE_TIMEOUT_MS = 15_000L
    }
}
