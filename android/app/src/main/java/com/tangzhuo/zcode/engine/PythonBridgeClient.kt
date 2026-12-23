package com.tangzhuo.zcode.engine

import android.util.Log
import com.tangzhuo.zcode.data.jsonObj
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.io.PrintWriter
import java.net.InetSocketAddress
import java.net.Socket

/** 桥在已认证的 ui 通道里发来的拉起请求：携带目标 worker 专属 token（绝非 uiToken）、worker 端口、requestKey 与 broker 验证过的 workspace（仅调试）。 */
data class PythonBridgeStart(val port: Int, val role: String, val token: String, val requestKey: String, val workspace: String = "")

/**
 * 界面进程这一侧的内置 Python 桥客户端：连引擎里的 `engine/python-bridge.mjs`（一条回环 TCP），以 role = ui 认证。
 * 换连接用 [PythonBridgeSocketSlot] 的代际号保护：旧连接的读循环结束/cleanup 晚到时只能清它自己那条 socket。
 */
class PythonBridgeClient(private val scope: CoroutineScope, private val onStart: (PythonBridgeStart) -> Unit) {
    private var port = 0
    private var token = ""
    private val slot = PythonBridgeSocketSlot()

    fun start(port: Int, token: String) {
        if (port <= 0) return
        synchronized(this) {
            if (this.port == port && this.token == token && slot.current() != null) return
            this.port = port
            this.token = token
        }
        val (generation, previous) = slot.begin()
        previous?.let { runCatching { it.close() } }
        scope.launch(Dispatchers.IO) {
            var connection: Socket? = null
            try {
                val candidate = Socket()
                connection = candidate
                candidate.connect(InetSocketAddress("127.0.0.1", port), CONNECT_TIMEOUT_MS)
                candidate.tcpNoDelay = true
                candidate.keepAlive = true
                if (!slot.attach(generation, candidate)) {
                    runCatching { candidate.close() }
                    return@launch
                }
                val output = PrintWriter(OutputStreamWriter(candidate.getOutputStream(), Charsets.UTF_8))
                output.println(Json.encodeToString(JsonObject.serializer(), jsonObj("kind" to "hello", "role" to "ui", "token" to token)))
                output.flush()
                val reader = BufferedReader(InputStreamReader(candidate.getInputStream(), Charsets.UTF_8))
                while (slot.isCurrent(generation)) {
                    val line = reader.readLine() ?: break
                    if (isStartRequest(line)) {
                        val parsed = parseStart(line, port)
                        if (parsed != null) {
                            scope.launch(Dispatchers.Main.immediate) {
                                if (slot.isCurrent(generation)) onStart(parsed)
                            }
                        } else {
                            Log.w(TAG, "ignoring malformed start line from bridge")
                        }
                    }
                }
            } catch (error: Throwable) {
                if (slot.isCurrent(generation)) Log.w(TAG, "python bridge closed", error)
            } finally {
                slot.detach(generation, connection)
                connection?.let { runCatching { it.close() } }
            }
        }
    }

    companion object {
        private const val TAG = "PythonBridge"
        private const val CONNECT_TIMEOUT_MS = 5_000

        private fun stringField(line: String, key: String): String? = runCatching {
            val primitive = (Json.parseToJsonElement(line) as? JsonObject)?.get(key) as? JsonPrimitive
            if (primitive != null && primitive.isString) primitive.content else null
        }.getOrNull()

        private fun intField(line: String, key: String): Int? = runCatching {
            val primitive = (Json.parseToJsonElement(line) as? JsonObject)?.get(key) as? JsonPrimitive
            if (primitive != null && !primitive.isString) primitive.content.toIntOrNull() else null
        }.getOrNull()

        internal fun isStartRequest(line: String): Boolean = stringField(line, "kind") == "start"

        internal fun startRole(line: String): String {
            if (!isStartRequest(line)) return "python"
            return if (stringField(line, "role") == "python-debug") "python-debug" else "python"
        }

        internal fun startRequestKey(line: String): String {
            if (!isStartRequest(line)) return ""
            val raw = stringField(line, "requestKey") ?: return ""
            if (raw.length !in 1..128 || raw.any { it.isISOControl() }) return ""
            return raw
        }

        /** 调试 start 必须带 broker 已验证后由桥转交的绝对工作区路径（非控制字符、非空）；普通 start 不取也不带。 */
        internal fun startWorkspace(line: String): String {
            if (!isStartRequest(line)) return ""
            val raw = stringField(line, "workspace") ?: return ""
            if (raw.length !in 2..4096 || !raw.startsWith("/") || raw.any { it.isISOControl() }) return ""
            return raw
        }

        /**
         * 解析完整 start 请求（纯函数，JVM 单测直接测）：
         * - workerToken 必须是合法非空字符串（绝不回退成 uiToken）；
         * - workerPort 须在 1–65535，缺省/非法数值才回退 defaultPort；
         * - 调试角色必须有非空合法 requestKey 与绝对路径 workspace；普通角色 workspace 恒为空。
         */
        internal fun parseStart(line: String, defaultPort: Int): PythonBridgeStart? {
            if (!isStartRequest(line)) return null
            val role = startRole(line)
            val wp = intField(line, "workerPort")
            val port = if (wp != null && wp in 1..65535) wp else (if (defaultPort in 1..65535) defaultPort else return null)
            val token = stringField(line, "workerToken")
                ?.takeIf { it.isNotEmpty() && it.length <= 256 && it.none { ch -> ch.isISOControl() } }
                ?: return null
            val requestKey = startRequestKey(line)
            val workspace = if (role == "python-debug") startWorkspace(line) else ""
            if (role == "python-debug" && (requestKey.isEmpty() || workspace.isEmpty())) return null
            return PythonBridgeStart(port, role, token, requestKey, workspace)
        }
    }
}

/** 纯 JVM 可测的连接槽位：代际 + 实例双重判断，旧代际 attach/detach 一律无效。 */
internal class PythonBridgeSocketSlot {
    private var socket: Socket? = null
    private var generation: Int = 0

    @Synchronized
    fun begin(): Pair<Int, Socket?> {
        generation += 1
        val old = socket
        socket = null
        return generation to old
    }

    @Synchronized
    fun attach(gen: Int, candidate: Socket): Boolean {
        if (gen != generation) return false
        socket = candidate
        return true
    }

    @Synchronized
    fun detach(gen: Int, candidate: Socket?) {
        if (gen == generation && socket === candidate) socket = null
    }

    @Synchronized
    fun current(): Socket? = socket

    @Synchronized
    fun isCurrent(gen: Int): Boolean = gen == generation
}
