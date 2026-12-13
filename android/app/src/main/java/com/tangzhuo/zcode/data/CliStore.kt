package com.tangzhuo.zcode.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * CLI 工具（1.6.6）：设置页里「看已装的、删、清除登录凭据」。
 *
 * **设置页没有安装动作**（用户 2026-12-13 定：装由模型在对话里发起，设置里只有看和删）。装的动作在引擎进程里跑
 * （`files/cli` 是护栏的受保护目录，界面进程也写不进去），所以这里只调引擎的三条接口：
 *   GET  /cli/list                 已装的、装坏的、能装的
 *   POST /cli/remove { name }      真删（目录、注册表条目、它的家）
 *   POST /cli/clear-home { name }  只清登录凭据和缓存（删它的家，程序留着）
 *
 * 端口和令牌来自引擎状态文件（`EngineState.Ready.cliPort` / `cliToken`）；服务没起来就显示「没起来」。
 * 用同步的 HttpURLConnection，放在 IO 线程上——只有三条请求，不值得再引一层。
 */
class CliStore {
    data class Tool(
        val name: String,
        val version: String,
        val kind: String,
        val bytes: Long,
        /** 家目录占多少字节（登录凭据和缓存）；0 说明还没登录过。 */
        val homeBytes: Long,
        val installedAt: String?,
    )

    data class Available(val name: String, val version: String, val description: String)

    data class State(
        val loading: Boolean = false,
        val tools: List<Tool> = emptyList(),
        val broken: List<String> = emptyList(),
        val available: List<Available> = emptyList(),
        val error: String? = null,
        val notice: String? = null,
        val busy: Set<String> = emptySet(),
    )

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    suspend fun load(port: Int, token: String) {
        if (port <= 0 || token.isEmpty()) {
            _state.value = _state.value.copy(loading = false, error = "CLI 服务没起来（引擎刚启动或者这一版没带）")
            return
        }
        _state.value = _state.value.copy(loading = true, error = null)
        val outcome = withContext(Dispatchers.IO) {
            runCatching { parse(JSONObject(request(port, token, "GET", "/cli/list", null))) }
        }
        _state.value = outcome.fold(
            onSuccess = { _state.value.copy(loading = false, tools = it.first, broken = it.second, available = it.third) },
            onFailure = { _state.value.copy(loading = false, error = it.message ?: "读不到已装的 CLI") },
        )
    }

    /** 删一个。返回 true 表示真的删掉了。 */
    suspend fun remove(port: Int, token: String, name: String): Boolean {
        _state.value = _state.value.copy(busy = _state.value.busy + name)
        val outcome = withContext(Dispatchers.IO) {
            runCatching {
                val reply = JSONObject(request(port, token, "POST", "/cli/remove", JSONObject().put("name", name).toString()))
                if (reply.optBoolean("ok") != true) throw IllegalStateException(reply.optString("error").ifBlank { "没删掉" })
                true
            }
        }
        return outcome.fold(
            onSuccess = {
                // 先从本地列表里拿掉（用户马上能看到它没了），再重新拉一次对账。
                _state.value = _state.value.copy(
                    busy = _state.value.busy - name,
                    tools = _state.value.tools.filterNot { it.name == name },
                    broken = _state.value.broken - name,
                    notice = "已删除「$name」：程序和它的登录凭据都清掉了。要再用就让模型重新装。",
                )
                load(port, token)
                true
            },
            onFailure = {
                _state.value = _state.value.copy(busy = _state.value.busy - name, error = it.message ?: "没删掉")
                false
            },
        )
    }

    /** 清除一个工具的登录凭据和缓存（程序留着）。返回 true 表示真的清掉了。 */
    suspend fun clearHome(port: Int, token: String, name: String): Boolean {
        _state.value = _state.value.copy(busy = _state.value.busy + name)
        val outcome = withContext(Dispatchers.IO) {
            runCatching {
                val reply = JSONObject(request(port, token, "POST", "/cli/clear-home", JSONObject().put("name", name).toString()))
                if (reply.optBoolean("ok") != true) throw IllegalStateException(reply.optString("error").ifBlank { "没清掉" })
                true
            }
        }
        return outcome.fold(
            onSuccess = {
                // 家目录已经删了：先把本地显示改对，再重新拉一次确认（homeBytes 会变成 0）。
                _state.value = _state.value.copy(
                    busy = _state.value.busy - name,
                    tools = _state.value.tools.map { if (it.name == name) it.copy(homeBytes = 0) else it },
                    notice = "已清除「$name」的登录凭据和缓存：程序还在，不用重装，下次用要重新登录。",
                )
                load(port, token)
                true
            },
            onFailure = {
                _state.value = _state.value.copy(busy = _state.value.busy - name, error = it.message ?: "没清掉")
                false
            },
        )
    }

    fun clearNotice() {
        _state.value = _state.value.copy(notice = null, error = null)
    }

    private fun parse(json: JSONObject): Triple<List<Tool>, List<String>, List<Available>> {
        val tools = mutableListOf<Tool>()
        val installed = json.optJSONArray("installed")
        for (index in 0 until (installed?.length() ?: 0)) {
            val item = installed!!.optJSONObject(index) ?: continue
            tools += Tool(
                name = item.optString("name"),
                version = item.optString("version"),
                kind = item.optString("kind"),
                bytes = item.optLong("bytes"),
                homeBytes = item.optLong("homeBytes"),
                installedAt = item.optString("installedAt").takeIf { it.isNotBlank() },
            )
        }
        val broken = mutableListOf<String>()
        val brokenList = json.optJSONArray("broken")
        for (index in 0 until (brokenList?.length() ?: 0)) broken += brokenList!!.optString(index)
        val available = mutableListOf<Available>()
        val installable = json.optJSONArray("installable")
        for (index in 0 until (installable?.length() ?: 0)) {
            val item = installable!!.optJSONObject(index) ?: continue
            available += Available(item.optString("name"), item.optString("version"), item.optString("description"))
        }
        return Triple(tools, broken, available)
    }

    private fun request(port: Int, token: String, method: String, path: String, body: String?): String {
        val connection = URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.connectTimeout = 5_000
            connection.readTimeout = 30_000
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code !in 200..299) throw IllegalStateException("引擎返回 $code：${text.take(200)}")
            return text
        } finally {
            connection.disconnect()
        }
    }
}
