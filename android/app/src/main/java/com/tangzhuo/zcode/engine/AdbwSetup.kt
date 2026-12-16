package com.tangzhuo.zcode.engine

import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Texts
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * 「设置 → 权限 → 对外调试 → 无线调试」的表单校验和结果文案（纯逻辑，单元测试测这一份）。
 * 用户 2026-12-11 定：不是开关，是「配一次以后一直用」；只连一台；两个输入框——「IP 地址和端口」一个、「6 位配对码」一个。
 */
object AdbwForm {
    data class Target(val host: String, val port: Int)

    /** 「IP 地址和端口」一栏 → 主机和端口。只认 IPv4（对方设备配对窗口上显示的就是这个），比如 192.168.1.5:37215。 */
    fun parseAddress(input: String): Target? {
        val text = input.trim()
        val colon = text.lastIndexOf(':')
        if (colon <= 0 || colon == text.length - 1) return null
        // 只认 ASCII 数字：全角的「１２３」看着像数字，引擎那边不认，这里就先拦下。
        fun number(part: String): Int? = part.toIntOrNull()?.takeIf { part.isNotEmpty() && part.all { it in '0'..'9' } }
        val octets = text.substring(0, colon).trim().split('.').map { part -> number(part)?.takeIf { it in 0..255 } }
        val port = number(text.substring(colon + 1).trim())?.takeIf { it in 1..65535 } ?: return null
        if (octets.size != 4 || octets.any { it == null }) return null
        return Target(octets.joinToString(".") { it.toString() }, port)
    }

    /** 配对码：6 位数字（中间的空格忽略）。**留空是允许的**——表示「这台设备已经配过对了，只连接/更新地址」。 */
    fun normalizeCode(input: String): String? {
        val text = input.filterNot { it.isWhitespace() }
        if (text.isEmpty()) return ""
        return text.takeIf { it.length == 6 && it.all { it in '0'..'9' } }
    }

    /** 配对结束之后给用户看的一句话。[ok] 是引擎那边的结论；[connected] 表示已经连上并认出了设备。文案在 ui/StringsSettings。 */
    fun pairNotice(ok: Boolean, error: String, warning: String, model: String, connected: Boolean): String = when {
        !ok -> error.ifBlank { StringsSettings.ADBW_PAIR_FAILED }
        connected ->
            if (model.isNotBlank()) StringsSettings.ADBW_PAIR_CONNECTED_MODEL.replace("{model}", model)
            else StringsSettings.ADBW_PAIR_CONNECTED

        else ->
            buildString {
                append(StringsSettings.ADBW_PAIR_OK_NOT_CONNECTED)
                if (warning.isNotBlank()) append("\n").append(warning.trim())
                append(StringsSettings.ADBW_PAIR_OK_NOT_CONNECTED_HINT)
            }
    }
}

/**
 * 和引擎里的无线调试接口说话（`engine/adbwifi/http.mjs` 上给设置页的三条路由）：看状态、配对、忘记。都要带令牌。
 */
internal object AdbwAdmin {
    private val http = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(180, TimeUnit.SECONDS) // 配对之后要在对方 IP 上找调试端口（最多约两分钟）
        .writeTimeout(20, TimeUnit.SECONDS)
        .build()

    private suspend fun call(port: Int, token: String, path: String, body: String? = null): JSONObject = withContext(Dispatchers.IO) {
        val builder = Request.Builder().url("http://127.0.0.1:$port$path").header("Authorization", "Bearer $token")
        if (body != null) builder.post(body.toRequestBody("application/json".toMediaType())) else builder.get()
        http.newCall(builder.build()).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) throw AdbwUnavailable(StringsSettings.ADBW_NO_REPLY.replace("{code}", response.code.toString()))
            runCatching { JSONObject(text) }.getOrElse { throw AdbwUnavailable(StringsSettings.ADBW_BAD_REPLY) }
        }
    }

    class AdbwUnavailable(message: String) : Exception(message)

    suspend fun status(port: Int, token: String): JSONObject = call(port, token, "/adbw/status")

    suspend fun pair(port: Int, token: String, target: AdbwForm.Target, code: String): JSONObject =
        call(
            port, token, "/adbw/pair",
            buildJsonObject { put("host", target.host); put("port", target.port); put("code", code) }.toString(),
        )

    suspend fun forget(port: Int, token: String): JSONObject = call(port, token, "/adbw/forget", "{}")
}

/**
 * 设置页那一栏的状态：配没配、配的哪台、连没连着，以及配对 / 忘记这两个操作。
 * 真正的事都在引擎进程里做（`engine/adbwifi/`，私钥不离开那里）；这里只是发请求、显示结果。
 * 引擎就绪后由 [AppModel] 调 [attach]；引擎停了调 [detach]。
 */
class AdbwSetup(private val scope: CoroutineScope) {
    data class Device(val model: String, val host: String, val port: Int)

    sealed interface State {
        /** 引擎没在运行：配不了。 */
        data object EngineDown : State

        /** [device] 为 null 是还没配对。 */
        data class Ready(val device: Device?, val connected: Boolean) : State

        data class Failed(val message: String) : State
    }

    private val _state = MutableStateFlow<State>(State.EngineDown)
    val state: StateFlow<State> = _state.asStateFlow()

    /** 正在配对并连接（最长要一分钟左右）。 */
    private val _working = MutableStateFlow(false)
    val working: StateFlow<Boolean> = _working.asStateFlow()

    /** 上一次配对 / 忘记的结果，给用户看。看完由界面清掉。 */
    private val _notice = MutableStateFlow<String?>(null)
    val notice: StateFlow<String?> = _notice.asStateFlow()

    @Volatile
    private var endpoint: Pair<Int, String>? = null
    private var job: Job? = null

    /** 引擎就绪：记下接口的端口和令牌，读一遍状态。 */
    fun attach(port: Int, token: String) {
        if (port <= 0 || token.isBlank()) {
            detach()
            _state.value = State.Failed(StringsSettings.ADBW_NOT_UP)
            return
        }
        endpoint = port to token
        refresh()
    }

    fun detach() {
        endpoint = null
        job?.cancel()
        _working.value = false
        _state.value = State.EngineDown
    }

    fun clearNotice() {
        _notice.value = null
    }

    fun refresh() {
        val (port, token) = endpoint ?: return
        job?.cancel()
        job = scope.launch {
            _state.value = try {
                val json = AdbwAdmin.status(port, token)
                val device = json.optJSONObject("device")?.let { Device(it.optString("model"), it.optString("host"), it.optInt("port")) }
                State.Ready(device, json.optBoolean("connected"))
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                State.Failed(error.message ?: StringsSettings.ADBW_STATUS_FAILED)
            }
        }
    }

    /**
     * 设置页那个「连接」按钮。[address] 是「IP 地址和端口」那一栏的原文，[code] 是配对码那一栏的原文。
     * **配对码留空 = 只连接**（这台设备已经配过对，比如重开了无线调试端口变了，地址填主页上那个调试端口就行）。
     */
    fun pair(address: String, code: String) {
        if (_working.value) return
        val target = AdbwForm.parseAddress(address)
        val digits = AdbwForm.normalizeCode(code)
        if (target == null) {
            _notice.value = BAD_ADDRESS
            return
        }
        if (digits == null) {
            _notice.value = BAD_CODE
            return
        }
        val (port, token) = endpoint ?: run {
            _notice.value = ENGINE_DOWN
            return
        }
        _working.value = true
        _notice.value = null
        job = scope.launch {
            try {
                val json = AdbwAdmin.pair(port, token, target, digits)
                val device = json.optJSONObject("device")
                _notice.value = AdbwForm.pairNotice(
                    ok = json.optBoolean("ok"),
                    error = json.optString("error"),
                    warning = json.optString("warning"),
                    model = device?.optString("model").orEmpty(),
                    connected = json.optBoolean("connected"),
                )
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                _notice.value = error.message ?: StringsSettings.ADBW_PAIR_FAILED
            } finally {
                _working.value = false
            }
            refresh()
        }
    }

    /** 忘掉那台设备（之后要重新配对才能再用）。 */
    fun forget() {
        val (port, token) = endpoint ?: return
        job = scope.launch {
            _notice.value = try {
                AdbwAdmin.forget(port, token)
                StringsSettings.ADBW_FORGOTTEN
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                error.message ?: StringsSettings.ADBW_FORGET_FAILED
            }
            refresh()
        }
    }

    /** 给用户看的几句话：文案在 ui/StringsSettings，按当前界面语言取，所以写成取值时才查的属性、不是常量。 */
    private companion object {
        val BAD_ADDRESS: String get() = StringsSettings.ADBW_BAD_ADDRESS
        val BAD_CODE: String get() = StringsSettings.ADBW_BAD_CODE
        val ENGINE_DOWN: String get() = Texts.ADBW_ENGINE_DOWN
    }
}
