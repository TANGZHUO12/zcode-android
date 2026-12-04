package com.tangzhuo.zcode.engine

import android.util.Log
import com.tangzhuo.zcode.data.jsonObj
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintWriter
import java.io.OutputStreamWriter
import java.net.InetSocketAddress
import java.net.Socket

/**
 * 界面进程这一侧的内置浏览器桥：连引擎里的 `engine/browser-bridge.mjs`（一条回环 TCP，一行一个 JSON），
 * 把模型经 MCP 发来的命令交给 [commands]，界面执行完用 [reply] 回。
 * 说明和消息形状见 browser-bridge.mjs 的文件头。
 */
class BrowserBridgeClient(private val scope: CoroutineScope) {
    private val json = Json { ignoreUnknownKeys = true }

    private val incoming = Channel<JsonObject>(Channel.UNLIMITED)

    /** 引擎转来的命令：`{ kind: "cmd", id, tool, args }`。没有界面能处理时桥不会转过来。 */
    val commands = incoming

    @Volatile
    private var writer: PrintWriter? = null
    private var socket: Socket? = null

    /** 连桥（只连一次；桥断了由引擎重启后重新连）。 */
    fun start(port: Int, token: String) {
        if (socket != null) return
        scope.launch(Dispatchers.IO) {
            runCatching {
                val connection = Socket()
                connection.connect(InetSocketAddress("127.0.0.1", port), 5_000)
                connection.tcpNoDelay = true
                socket = connection
                val output = PrintWriter(OutputStreamWriter(connection.getOutputStream(), Charsets.UTF_8))
                writer = output
                send(jsonObj("kind" to "hello", "role" to "ui", "token" to token))
                val reader = BufferedReader(InputStreamReader(connection.getInputStream(), Charsets.UTF_8))
                while (true) {
                    val line = reader.readLine() ?: break
                    val message = runCatching { Json.parseToJsonElement(line) as? JsonObject }.getOrNull() ?: continue
                    incoming.trySend(message)
                }
            }.onFailure { Log.w(TAG, "browser bridge closed", it) }
            writer = null
            socket = null
        }
    }

    fun reply(id: String, ok: Boolean, result: JsonObject? = null, error: JsonObject? = null) {
        val payload = jsonObj("kind" to "result", "id" to id, "ok" to ok, "result" to result, "error" to error)
        scope.launch(Dispatchers.IO) { send(payload) }
    }

    fun close() {
        socket?.close()
        socket = null
    }

    private fun send(message: JsonObject) {
        val output = writer ?: return
        val text = Json.encodeToString(JsonObject.serializer(), message)
        synchronized(output) {
            output.println(text)
            output.flush()
        }
    }

    private companion object {
        const val TAG = "BrowserBridge"
    }
}
