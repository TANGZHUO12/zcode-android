package com.tangzhuo.zcode.engine

import android.util.Log
import com.tangzhuo.zcode.data.jsonObj
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.io.PrintWriter
import java.net.InetSocketAddress
import java.net.Socket

/**
 * 界面进程这一侧的内置 Python 桥客户端：连引擎里的 `engine/python-bridge.mjs`（一条回环 TCP，一行一个 JSON），角色是 ui。
 *
 * 为什么要有它（用户 2026-12-11 定：平时不管，用到时才拉）：`:python` 进程被系统清内存清掉之后我们不自己保活；
 * 模型要用 Python、而 Python 没连着的时候，引擎经这条连接发来 `{ kind: "start" }，这里转给 [onStart]，
 * 由 AppModel 把 `:python` 服务重新拉起来。Python 连上桥之后，引擎把等着的命令发给它。模型那边只是多等一两秒。
 *
 * 引擎每次启动桥的端口和令牌都会变：[start] 发现和上次不一样就换一条连接。
 */
class PythonBridgeClient(private val scope: CoroutineScope, private val onStart: () -> Unit) {
    private var port = 0
    private var token = ""

    @Volatile
    private var socket: Socket? = null

    fun start(port: Int, token: String) {
        if (port <= 0) return
        if (this.port == port && this.token == token && socket != null) return
        socket?.close()
        socket = null
        this.port = port
        this.token = token
        scope.launch(Dispatchers.IO) {
            runCatching {
                val connection = Socket()
                connection.connect(InetSocketAddress("127.0.0.1", port), CONNECT_TIMEOUT_MS)
                connection.tcpNoDelay = true
                connection.keepAlive = true
                socket = connection
                val output = PrintWriter(OutputStreamWriter(connection.getOutputStream(), Charsets.UTF_8))
                output.println(Json.encodeToString(JsonObject.serializer(), jsonObj("kind" to "hello", "role" to "ui", "token" to token)))
                output.flush()
                val reader = BufferedReader(InputStreamReader(connection.getInputStream(), Charsets.UTF_8))
                while (true) {
                    val line = reader.readLine() ?: break
                    if (isStartRequest(line)) scope.launch(Dispatchers.Main.immediate) { onStart() }
                }
            }.onFailure { Log.w(TAG, "python bridge closed", it) }
            // 断了（引擎重启、被杀）：下次引擎就绪时会用新的地址再调 start。
            socket = null
        }
    }

    companion object {
        private const val TAG = "PythonBridge"
        private const val CONNECT_TIMEOUT_MS = 5_000

        /** 引擎发来的这一行是不是「请把 Python 拉起来」。别的消息（欢迎、以后可能加的）都不认。 */
        internal fun isStartRequest(line: String): Boolean = runCatching {
            (Json.parseToJsonElement(line) as? JsonObject)?.get("kind")?.jsonPrimitive?.content == "start"
        }.getOrDefault(false)
    }
}
