package com.tangzhuo.zcode.engine

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.io.PrintWriter
import java.net.InetSocketAddress
import java.net.Socket

/**
 * 界面进程这一侧的媒体桥客户端（1.6.6）：连引擎里的 `engine/media-bridge.mjs`，角色是 ui。
 *
 * 和 Python 那条一样：`:media` 进程平时不跑（省内存），模型要用媒体工具、而媒体进程不在的时候，
 * 引擎经这条连接发 `{ kind: "start" }`，这里转给 [onStart]，由 AppModel 把 `:media` 服务绑起来。
 * 媒体进程连上桥之后，引擎把等着的命令发给它。
 *
 * [onStart] 带端口和令牌：这条连接自己就知道连的是哪个桥，调用方不用再另存一份地址。
 * （2026-12-13 真机实测的教训：AppModel 里原来另存了一个地址，而那个地址只在「启动服务」里才赋值，
 * 「启动服务」又只有地址有值时才调用——两边互相等，`:media` 永远起不来，媒体工具全部报 media_unreachable。）
 */
class MediaBridgeClient(private val scope: CoroutineScope, private val onStart: (port: Int, token: String) -> Unit) {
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
                output.println(JSONObject(mapOf("kind" to "hello", "role" to "ui", "token" to token)).toString())
                output.flush()
                val reader = BufferedReader(InputStreamReader(connection.getInputStream(), Charsets.UTF_8))
                while (true) {
                    val line = reader.readLine() ?: break
                    if (isStartRequest(line)) {
                        val bridgePort = port
                        val bridgeToken = token
                        scope.launch(Dispatchers.Main.immediate) { onStart(bridgePort, bridgeToken) }
                    }
                }
            }.onFailure { Log.w(TAG, "media bridge closed", it) }
            socket = null
        }
    }

    companion object {
        private const val TAG = "MediaBridge"
        private const val CONNECT_TIMEOUT_MS = 5_000

        internal fun isStartRequest(line: String): Boolean = runCatching {
            JSONObject(line).optString("kind") == "start"
        }.getOrDefault(false)
    }
}
