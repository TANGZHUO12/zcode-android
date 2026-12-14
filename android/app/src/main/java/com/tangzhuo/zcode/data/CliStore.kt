package com.tangzhuo.zcode.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import java.net.HttpURLConnection
import java.net.URL

/**
 * CLI 工具（1.6.7）：设置页里直接管安装、开关、使用方式、清除登录和删除。
 *
 * 全部请求走引擎进程里的管理接口（`engine/cli/http.mjs`），使用独立的内存管理令牌
 * （`EngineState.Ready.cliAdminToken`，经 Intent 传进引擎，绝不写盘；不再用状态文件里的模型令牌）：
 *   GET  /cli/list                     已装的（含坏记录）、能装的、正在进行的安装任务
 *   POST /cli/install { name }         发起异步安装（立刻返回，避免大包下载撞读超时）
 *   GET  /cli/install-status           轮询安装进度（阶段、已下字节、总字节、失败原因）
 *   POST /cli/remove { name }          真删（程序目录、注册表条目、它的家和随行技能）
 *   POST /cli/clear-home { name }      只清登录凭据和缓存（仅 hasAuth 工具，程序留着）
 *   POST /cli/set-enabled { name, enabled }  开关单个工具（同步增删随行技能）
 *   POST /cli/set-mode { name, mode }  切换使用方式（省着用 / 大活优先，免重启引擎）
 */
class CliStore {
    data class ModeOption(
        val id: String,
        val label: String,
        val shortDesc: String,
    )

    data class Tool(
        val name: String,
        val displayName: String,
        val version: String,
        val enabled: Boolean,
        val mode: String?,
        val modes: List<ModeOption>,
        val hasAuth: Boolean,
        val homeBytes: Long,
        /** 程序本体占的字节数（1.6.7 的 `installedBytes`）。 */
        val installedBytes: Long,
        val installedAt: String?,
        val broken: Boolean = false,
        /** 总占用字节数（程序 + 自身家目录；1.6.7 为 `installedBytes + homeBytes`，兼容 1.6.6 的 `bytes`）。 */
        val totalBytes: Long = installedBytes + homeBytes,
    )

    data class BrokenTool(
        val name: String,
        val displayName: String,
    )

    data class Available(
        val name: String,
        val displayName: String,
        val version: String,
        val description: String,
        val downloadBytes: Long,
        val installedBytes: Long,
        val hasAuth: Boolean,
        val license: String?,
        val upstream: String?,
        val memoryNote: String?,
    )

    data class InstallJob(
        val name: String,
        val phase: String,
        val received: Long,
        val total: Long,
        val error: String?,
    ) {
        val active: Boolean get() = phase != PHASE_DONE && phase != PHASE_FAILED
    }

    data class ListSnapshot(
        val tools: List<Tool>,
        val broken: List<BrokenTool>,
        val available: List<Available>,
        val job: InstallJob?,
    )

    data class State(
        val loading: Boolean = false,
        val tools: List<Tool> = emptyList(),
        val broken: List<BrokenTool> = emptyList(),
        val available: List<Available> = emptyList(),
        val job: InstallJob? = null,
        val error: String? = null,
        val notice: String? = null,
        /** 某工具最近一次切换使用方式的就地轻提示（免重启引擎）。 */
        val modeNotices: Map<String, String> = emptyMap(),
        /** 正在操作的工具名 → 动作类型（"remove" / "clear" / "toggle" / "mode" / "install"）。 */
        val busy: Map<String, String> = emptyMap(),
    )

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    /** 轮询安装在 Store 自己的作用域里跑：用户切出设置页再回来，进度不丢、装完照样刷新。 */
    private val pollScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val pollLock = Any()
    private var pollJob: Job? = null
    private var pollPort: Int = 0
    private var pollToken: String = ""

    suspend fun load(port: Int, token: String, clearError: Boolean = true) {
        if (port <= 0 || token.isEmpty()) {
            stopPolling()
            _state.update {
                it.copy(
                    loading = false,
                    job = null,
                    error = SERVICE_UNAVAILABLE,
                )
            }
            return
        }
        // 引擎端口或管理令牌换了（比如重启引擎），停掉旧端口的轮询。
        synchronized(pollLock) {
            if (pollJob?.isActive == true && (pollPort != port || pollToken != token)) {
                pollJob?.cancel()
                pollJob = null
            }
        }
        _state.update { it.copy(loading = true, error = if (clearError) null else it.error) }
        val outcome = withContext(Dispatchers.IO) {
            runCatching { fetchList(port, token) }
        }
        outcome.fold(
            onSuccess = { snapshot ->
                val activeJob = snapshot.job?.takeIf { it.active }
                _state.update { current ->
                    current.copy(
                        loading = false,
                        tools = snapshot.tools,
                        broken = snapshot.broken,
                        available = snapshot.available,
                        job = activeJob,
                    )
                }
                if (activeJob != null) {
                    ensurePolling(port, token, activeJob.name)
                } else {
                    stopPolling()
                }
            },
            onFailure = { failure ->
                _state.update {
                    it.copy(
                        loading = false,
                        error = friendlyError(failure.message, LOAD_FAILED),
                    )
                }
            },
        )
    }

    /** 发起异步安装，立刻返回 true 表示任务已接下并开始轮询进度；返回 false 表示被拒绝或出错。 */
    suspend fun install(port: Int, token: String, name: String): Boolean {
        if (port <= 0 || token.isEmpty()) {
            _state.update { it.copy(error = SERVICE_UNAVAILABLE) }
            return false
        }
        val expectedBytes = _state.value.available.firstOrNull { it.name == name }?.downloadBytes ?: 0L
        _state.update { it.copy(busy = it.busy + (name to ACTION_INSTALL), error = null, notice = null) }
        val outcome = withContext(Dispatchers.IO) {
            runCatching {
                val reply = parseJsonObject(request(port, token, "POST", "/cli/install", jsonObj("name" to name).toString()))
                if (reply.bool("ok") != true) {
                    throw IllegalStateException(reply.str("error")?.takeIf { it.isNotBlank() } ?: INSTALL_FAILED_FALLBACK)
                }
                parseJob(reply.sub("job")) ?: InstallJob(name = name, phase = PHASE_DOWNLOAD, received = 0L, total = expectedBytes, error = null)
            }
        }
        return outcome.fold(
            onSuccess = { initialJob ->
                _state.update { it.copy(busy = it.busy - name, job = initialJob, error = null) }
                if (initialJob.active) {
                    ensurePolling(port, token, initialJob.name)
                } else if (initialJob.phase == PHASE_DONE) {
                    load(port, token)
                    val installed = _state.value.tools.firstOrNull { it.name == name }
                    _state.update {
                        it.copy(
                            job = null,
                            notice = installed?.let(::installSuccessNotice)
                                ?: installSuccessNoticeFallback(name, it.available.firstOrNull { a -> a.name == name }),
                        )
                    }
                } else {
                    _state.update { it.copy(job = null, error = installFailureMessage(initialJob.error)) }
                    load(port, token, clearError = false)
                }
                true
            },
            onFailure = { failure ->
                _state.update {
                    it.copy(
                        busy = it.busy - name,
                        error = installFailureMessage(failure.message),
                    )
                }
                // 可能是互斥拒绝（正在装另一个工具）：顺手拉一次列表同步当前活跃任务，但不冲掉上面的错误条。
                load(port, token, clearError = false)
                false
            },
        )
    }

    /** 删一个已装工具或清除一条坏记录。返回 true 表示真的删掉了。 */
    suspend fun remove(port: Int, token: String, name: String, broken: Boolean = false): Boolean {
        if (port <= 0 || token.isEmpty()) {
            _state.update { it.copy(error = SERVICE_UNAVAILABLE) }
            return false
        }
        val displayName = _state.value.tools.firstOrNull { it.name == name }?.displayName
            ?: _state.value.broken.firstOrNull { it.name == name }?.displayName
            ?: defaultDisplayName(name, null)
        _state.update { it.copy(busy = it.busy + (name to ACTION_REMOVE), error = null) }
        val outcome = withContext(Dispatchers.IO) {
            runCatching {
                val reply = parseJsonObject(request(port, token, "POST", "/cli/remove", jsonObj("name" to name).toString()))
                if (reply.bool("ok") != true) {
                    throw IllegalStateException(reply.str("error")?.takeIf { it.isNotBlank() } ?: REMOVE_FAILED)
                }
                true
            }
        }
        return outcome.fold(
            onSuccess = {
                _state.update { current ->
                    current.copy(
                        busy = current.busy - name,
                        tools = current.tools.filterNot { it.name == name },
                        broken = current.broken.filterNot { it.name == name },
                        modeNotices = current.modeNotices - name,
                        notice = removeSuccessNotice(name, displayName, broken),
                    )
                }
                load(port, token)
                true
            },
            onFailure = { failure ->
                _state.update {
                    it.copy(
                        busy = it.busy - name,
                        error = friendlyError(failure.message, REMOVE_FAILED),
                    )
                }
                false
            },
        )
    }

    /** 清除一个需要登录的工具的凭据和缓存（程序留着）。返回 true 表示真的清掉了。 */
    suspend fun clearHome(port: Int, token: String, name: String): Boolean {
        if (port <= 0 || token.isEmpty()) {
            _state.update { it.copy(error = SERVICE_UNAVAILABLE) }
            return false
        }
        val displayName = _state.value.tools.firstOrNull { it.name == name }?.displayName
            ?: defaultDisplayName(name, null)
        _state.update { it.copy(busy = it.busy + (name to ACTION_CLEAR), error = null) }
        val outcome = withContext(Dispatchers.IO) {
            runCatching {
                val reply = parseJsonObject(request(port, token, "POST", "/cli/clear-home", jsonObj("name" to name).toString()))
                if (reply.bool("ok") != true) {
                    throw IllegalStateException(reply.str("error")?.takeIf { it.isNotBlank() } ?: CLEAR_HOME_FAILED)
                }
                true
            }
        }
        return outcome.fold(
            onSuccess = {
                _state.update { current ->
                    current.copy(
                        busy = current.busy - name,
                        tools = current.tools.map { if (it.name == name) it.copy(homeBytes = 0L, totalBytes = it.installedBytes) else it },
                        notice = clearHomeSuccessNotice(displayName),
                    )
                }
                load(port, token)
                true
            },
            onFailure = { failure ->
                _state.update {
                    it.copy(
                        busy = it.busy - name,
                        error = friendlyError(failure.message, CLEAR_HOME_FAILED),
                    )
                }
                false
            },
        )
    }

    /** 开关一个已装工具。返回 true 表示切换成功。 */
    suspend fun setEnabled(port: Int, token: String, name: String, enabled: Boolean): Boolean {
        if (port <= 0 || token.isEmpty()) {
            _state.update { it.copy(error = SERVICE_UNAVAILABLE) }
            return false
        }
        _state.update { it.copy(busy = it.busy + (name to ACTION_TOGGLE), error = null) }
        val outcome = withContext(Dispatchers.IO) {
            runCatching {
                val reply = parseJsonObject(
                    request(port, token, "POST", "/cli/set-enabled", jsonObj("name" to name, "enabled" to enabled).toString()),
                )
                if (reply.bool("ok") != true) {
                    throw IllegalStateException(reply.str("error")?.takeIf { it.isNotBlank() } ?: SET_ENABLED_FAILED)
                }
                true
            }
        }
        return outcome.fold(
            onSuccess = {
                _state.update { current ->
                    current.copy(
                        busy = current.busy - name,
                        tools = current.tools.map { if (it.name == name) it.copy(enabled = enabled) else it },
                        modeNotices = if (enabled) current.modeNotices else current.modeNotices - name,
                    )
                }
                load(port, token)
                true
            },
            onFailure = { failure ->
                _state.update {
                    it.copy(
                        busy = it.busy - name,
                        error = friendlyError(failure.message, SET_ENABLED_FAILED),
                    )
                }
                false
            },
        )
    }

    /** 切换一个已装工具的使用方式（省着用 / 大活优先），免重启引擎。 */
    suspend fun setMode(port: Int, token: String, name: String, mode: String): Boolean {
        if (port <= 0 || token.isEmpty()) {
            _state.update { it.copy(error = SERVICE_UNAVAILABLE) }
            return false
        }
        val tool = _state.value.tools.firstOrNull { it.name == name }
        if (tool?.mode == mode) return true
        val modeLabel = tool?.modes?.firstOrNull { it.id == mode }?.label ?: defaultModeLabel(mode)
        _state.update { it.copy(busy = it.busy + (name to ACTION_MODE), error = null) }
        val outcome = withContext(Dispatchers.IO) {
            runCatching {
                val reply = parseJsonObject(
                    request(port, token, "POST", "/cli/set-mode", jsonObj("name" to name, "mode" to mode).toString()),
                )
                if (reply.bool("ok") != true) {
                    throw IllegalStateException(reply.str("error")?.takeIf { it.isNotBlank() } ?: SET_MODE_FAILED)
                }
                true
            }
        }
        return outcome.fold(
            onSuccess = {
                _state.update { current ->
                    current.copy(
                        busy = current.busy - name,
                        tools = current.tools.map { if (it.name == name) it.copy(mode = mode) else it },
                        modeNotices = current.modeNotices + (name to modeChangedNotice(modeLabel)),
                    )
                }
                load(port, token)
                true
            },
            onFailure = { failure ->
                _state.update {
                    it.copy(
                        busy = it.busy - name,
                        error = friendlyError(failure.message, SET_MODE_FAILED),
                    )
                }
                false
            },
        )
    }

    fun clearNotice() {
        _state.update { it.copy(notice = null, error = null, modeNotices = emptyMap()) }
    }

    private fun fetchList(port: Int, token: String): ListSnapshot =
        parseList(request(port, token, "GET", "/cli/list", null))

    private fun ensurePolling(port: Int, token: String, targetName: String) {
        synchronized(pollLock) {
            if (pollJob?.isActive == true && pollPort == port && pollToken == token) return
            pollJob?.cancel()
            pollPort = port
            pollToken = token
            pollJob = pollScope.launch {
                var consecutiveErrors = 0
                var lastName = targetName
                while (isActive) {
                    delay(POLL_INTERVAL_MS)
                    val outcome = runCatching {
                        parseInstallStatus(request(port, token, "GET", "/cli/install-status", null))
                    }
                    if (outcome.isFailure) {
                        consecutiveErrors++
                        if (consecutiveErrors >= MAX_POLL_ERRORS) {
                            _state.update {
                                it.copy(
                                    job = null,
                                    error = friendlyError(outcome.exceptionOrNull()?.message, POLL_FAILED),
                                )
                            }
                            break
                        }
                        continue
                    }
                    consecutiveErrors = 0
                    val job = outcome.getOrNull()
                    if (job != null && job.name.isNotBlank()) lastName = job.name
                    when {
                        job == null -> {
                            val snapshot = runCatching { fetchList(port, token) }.getOrNull()
                            val installed = snapshot?.tools?.firstOrNull { it.name == lastName }
                            _state.update { current ->
                                current.copy(
                                    loading = false,
                                    tools = snapshot?.tools ?: current.tools,
                                    broken = snapshot?.broken ?: current.broken,
                                    available = snapshot?.available ?: current.available,
                                    job = null,
                                    notice = installed?.let(::installSuccessNotice) ?: current.notice,
                                )
                            }
                            break
                        }

                        job.phase == PHASE_DONE -> {
                            val snapshot = runCatching { fetchList(port, token) }.getOrNull()
                            val installed = snapshot?.tools?.firstOrNull { it.name == job.name }
                            _state.update { current ->
                                current.copy(
                                    loading = false,
                                    tools = snapshot?.tools ?: current.tools,
                                    broken = snapshot?.broken ?: current.broken,
                                    available = snapshot?.available ?: current.available,
                                    job = null,
                                    error = null,
                                    notice = installed?.let(::installSuccessNotice)
                                        ?: installSuccessNoticeFallback(job.name, current.available.firstOrNull { it.name == job.name }),
                                )
                            }
                            break
                        }

                        job.phase == PHASE_FAILED -> {
                            val failureText = installFailureMessage(job.error)
                            val snapshot = runCatching { fetchList(port, token) }.getOrNull()
                            _state.update { current ->
                                current.copy(
                                    loading = false,
                                    tools = snapshot?.tools ?: current.tools,
                                    broken = snapshot?.broken ?: current.broken,
                                    available = snapshot?.available ?: current.available,
                                    job = null,
                                    error = failureText,
                                )
                            }
                            break
                        }

                        else -> {
                            _state.update { it.copy(job = job) }
                        }
                    }
                }
            }
        }
    }

    private fun stopPolling() {
        synchronized(pollLock) {
            pollJob?.cancel()
            pollJob = null
        }
    }

    private fun request(port: Int, token: String, method: String, path: String, body: String?): String {
        val connection = URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (code !in 200..299) {
                val parsedError = runCatching { parseJsonObject(text).str("error") }.getOrNull()?.takeIf { it.isNotBlank() }
                val message = when {
                    code == 401 -> "CLI 管理凭证已失效，请重启引擎后再试。"
                    code == 404 -> "当前引擎版本不支持这项操作。"
                    parsedError != null && !parsedError.equals("unauthorized", ignoreCase = true) && !parsedError.equals("not found", ignoreCase = true) -> parsedError
                    else -> "引擎暂时没有正常响应（状态 $code），请稍后重试。"
                }
                throw IllegalStateException(message)
            }
            return text
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        const val MODE_NECESSARY = "necessary"
        const val MODE_HEAVY = "heavy"

        const val PHASE_DOWNLOAD = "download"
        const val PHASE_VERIFY = "verify"
        const val PHASE_UNPACK = "unpack"
        const val PHASE_SWAP = "swap"
        const val PHASE_DONE = "done"
        const val PHASE_FAILED = "failed"

        const val ACTION_INSTALL = "install"
        const val ACTION_REMOVE = "remove"
        const val ACTION_CLEAR = "clear"
        const val ACTION_TOGGLE = "toggle"
        const val ACTION_MODE = "mode"

        const val SERVICE_UNAVAILABLE = "CLI 服务没起来（引擎刚启动，或者这一版没带）"
        const val LOAD_FAILED = "读不到命令行工具列表"
        const val INSTALL_FAILED_FALLBACK = "没装成，已清掉半截文件，请检查网络或空间后重试。"
        const val POLL_FAILED = "查询安装进度中断，请稍后刷新查看安装结果。"
        const val REMOVE_FAILED = "没删掉，请稍后重试。"
        const val CLEAR_HOME_FAILED = "没清掉，请稍后重试。"
        const val SET_ENABLED_FAILED = "切换开关失败，请稍后重试。"
        const val SET_MODE_FAILED = "切换使用方式失败，请稍后重试。"

        private const val CONNECT_TIMEOUT_MS = 5_000
        private const val READ_TIMEOUT_MS = 30_000
        private const val POLL_INTERVAL_MS = 500L
        private const val MAX_POLL_ERRORS = 5

        private val FFMPEG_VERSION_REGEX = Regex("^n(\\d+(?:\\.\\d+)*)(?:-.*)?$", RegexOption.IGNORE_CASE)

        /** 解析 GET /cli/list 的 JSON 文本。纯函数，不依赖 Android SDK，便于单测直接覆盖。 */
        fun parseList(text: String): ListSnapshot = parseList(parseJsonObject(text))

        /** 解析 GET /cli/list 的 JSON 对象。 */
        fun parseList(json: JsonObject): ListSnapshot {
            if (json.bool("ok") == false) {
                throw IllegalStateException(friendlyError(json.str("error"), LOAD_FAILED))
            }
            val tools = ArrayList<Tool>()
            val broken = ArrayList<BrokenTool>()
            val brokenNames = HashSet<String>()

            for (item in json.objects("installed")) {
                val name = item.str("name")?.trim().orEmpty()
                if (name.isEmpty()) continue
                val displayName = defaultDisplayName(name, item.str("displayName"))
                val isBroken = item.bool("broken") == true
                if (isBroken) {
                    if (brokenNames.add(name)) broken += BrokenTool(name = name, displayName = displayName)
                    continue
                }
                // 老用户不丢：1.6.6 的 libtv 注册表里没有 enabled 字段，只有严格的 false 才算停用，缺字段一律当 true。
                val enabled = strictEnabledOrTrue(item)
                val hasAuth = item.bool("hasAuth") ?: (name == "libtv")
                val modes = parseModes(name, item["modes"])
                val rawMode = item.str("mode")?.trim()?.takeIf { it.isNotEmpty() }
                val mode = when {
                    modes.isEmpty() -> null
                    rawMode != null && modes.any { it.id == rawMode } -> rawMode
                    else -> modes.firstOrNull { it.id == MODE_NECESSARY }?.id ?: modes.first().id
                }
                val homeBytes = item.long("homeBytes", 0L).coerceAtLeast(0L)
                val rawInstalledBytes = item.long("installedBytes")?.coerceAtLeast(0L)
                val rawLegacyBytes = item.long("bytes")?.coerceAtLeast(0L)
                val installedBytes = rawInstalledBytes ?: ((rawLegacyBytes ?: 0L) - homeBytes).coerceAtLeast(0L)
                val totalBytes = when {
                    rawLegacyBytes != null && rawInstalledBytes == null -> rawLegacyBytes
                    else -> installedBytes + homeBytes
                }
                tools += Tool(
                    name = name,
                    displayName = displayName,
                    version = normalizeDisplayVersion(name, item.str("version").orEmpty()),
                    enabled = enabled,
                    mode = mode,
                    modes = modes,
                    hasAuth = hasAuth,
                    homeBytes = homeBytes,
                    installedBytes = installedBytes,
                    installedAt = item.str("installedAt")?.takeIf { it.isNotBlank() },
                    broken = false,
                    totalBytes = totalBytes,
                )
            }

            // 兼容 1.6.6 顶层 broken 数组（字符串或对象都认）。
            for (element in json.arr("broken")) {
                when (element) {
                    is JsonPrimitive -> {
                        val name = element.strOrNull()?.trim().orEmpty()
                        if (name.isNotEmpty() && brokenNames.add(name)) {
                            broken += BrokenTool(name = name, displayName = defaultDisplayName(name, null))
                        }
                    }

                    is JsonObject -> {
                        val name = element.str("name")?.trim().orEmpty()
                        if (name.isNotEmpty() && brokenNames.add(name)) {
                            broken += BrokenTool(name = name, displayName = defaultDisplayName(name, element.str("displayName")))
                        }
                    }

                    else -> Unit
                }
            }

            // 1.6.7 用 available，兼容 1.6.6 的 installable。
            val rawAvailable = if ("available" in json) json.objects("available") else json.objects("installable")
            val available = ArrayList<Available>()
            for (item in rawAvailable) {
                val name = item.str("name")?.trim().orEmpty()
                if (name.isEmpty()) continue
                available += Available(
                    name = name,
                    displayName = defaultDisplayName(name, item.str("displayName")),
                    version = normalizeDisplayVersion(name, item.str("version").orEmpty()),
                    description = item.str("description")?.takeIf { it.isNotBlank() } ?: defaultSummary(name),
                    downloadBytes = (item.long("downloadBytes") ?: item.long("bytes") ?: defaultDownloadBytes(name)).coerceAtLeast(0L),
                    installedBytes = (item.long("installedBytes") ?: defaultInstalledBytes(name)).coerceAtLeast(0L),
                    hasAuth = item.bool("hasAuth") ?: (name == "libtv"),
                    license = item.str("license")?.takeIf { it.isNotBlank() },
                    upstream = item.str("upstream")?.takeIf { it.isNotBlank() },
                    memoryNote = item.str("memoryNote")?.takeIf { it.isNotBlank() },
                )
            }

            return ListSnapshot(
                tools = tools,
                broken = broken,
                available = available,
                job = parseJob(json.sub("job")),
            )
        }

        /** 解析 GET /cli/install-status 的 JSON 文本。 */
        fun parseInstallStatus(text: String): InstallJob? = parseInstallStatus(parseJsonObject(text))

        /** 解析 GET /cli/install-status 的 JSON 对象。 */
        fun parseInstallStatus(json: JsonObject): InstallJob? {
            if (json.bool("ok") == false) {
                throw IllegalStateException(friendlyError(json.str("error"), POLL_FAILED))
            }
            return parseJob(json.sub("job"))
        }

        fun parseJob(obj: JsonObject?): InstallJob? {
            if (obj == null) return null
            val name = obj.str("name")?.trim().orEmpty()
            if (name.isEmpty()) return null
            val phase = obj.str("phase")?.trim()?.lowercase().orEmpty().ifEmpty { PHASE_DOWNLOAD }
            return InstallJob(
                name = name,
                phase = phase,
                received = obj.long("received", 0L).coerceAtLeast(0L),
                total = obj.long("total", 0L).coerceAtLeast(0L),
                error = obj.str("error")?.takeIf { it.isNotBlank() },
            )
        }

        fun defaultDisplayName(name: String, raw: String?): String =
            raw?.trim()?.takeIf { it.isNotEmpty() } ?: when (name) {
                "python" -> "Python（外置）"
                "libtv" -> "libtv"
                "ffmpeg" -> "ffmpeg"
                else -> name
            }

        /** 界面版本号归一化：去掉前缀 v；ffmpeg 的 n9.1-7-gb19b76de55 按规格显示为 9.1。 */
        fun normalizeDisplayVersion(name: String, rawVersion: String): String {
            val trimmed = rawVersion.trim().removePrefix("v").removePrefix("V")
            if (trimmed.isEmpty()) return ""
            if (name == "ffmpeg") {
                val match = FFMPEG_VERSION_REGEX.matchEntire(trimmed)
                if (match != null) return match.groupValues[1]
            }
            return trimmed
        }

        fun defaultModeLabel(id: String): String = when (id) {
            MODE_NECESSARY -> "省着用（默认）"
            MODE_HEAVY -> "大活优先"
            else -> id
        }

        fun defaultModeShortDesc(toolName: String, id: String): String = when (toolName) {
            "python" -> when (id) {
                MODE_NECESSARY -> "平时用内置 Python，做不了再找外置。"
                MODE_HEAVY -> "装包、跑几分钟的数据处理和长脚本直接走外置，小活仍走内置。"
                else -> ""
            }

            "ffmpeg" -> when (id) {
                MODE_NECESSARY -> "平时用内置媒体工具，做不了再找 ffmpeg。"
                MODE_HEAVY -> "长视频、批量处理和复杂滤镜直接走 ffmpeg，看帧和常规小活仍走内置。"
                else -> ""
            }

            else -> when (id) {
                MODE_NECESSARY -> "平时用内置工具，做不了再找外置。"
                MODE_HEAVY -> "重活和批量处理优先走外置，常规小活仍走内置。"
                else -> ""
            }
        }

        fun defaultSummary(name: String): String = when (name) {
            "libtv" -> "LibTV 命令行：操作画布、生成图片和视频、下载产物。"
            "python" -> "独立的命令行 Python 3.13，自带 pip，可按项目装第三方包。"
            "ffmpeg" -> "专业音视频命令行工具：无损快剪、MP3、GIF、软字幕、4K 与批量处理。"
            "rust" -> "官方 Rust 工具链（rustc / cargo / 标准库）：写、编、跑 Rust 工程。"
            "curl" -> "完整的命令行 HTTP / HTTPS 客户端：上传、断点续传、cookie、看响应头。"
            else -> ""
        }

        fun defaultDownloadBytes(name: String): Long = when (name) {
            "libtv" -> 27_907_178L
            "python" -> 27_394_787L
            "ffmpeg" -> 54_513_760L
            "rust" -> 189_056_720L
            "curl" -> 6_219_334L
            else -> 0L
        }

        fun defaultInstalledBytes(name: String): Long = when (name) {
            "libtv" -> 69L * 1024L * 1024L
            "python" -> 75L * 1024L * 1024L
            "ffmpeg" -> 130L * 1024L * 1024L
            "rust" -> 490L * 1024L * 1024L
            "curl" -> 15L * 1024L * 1024L
            else -> 0L
        }

        fun installSuccessNotice(tool: Tool): String {
            val ver = if (tool.version.isNotBlank()) "（v${tool.version}）" else ""
            return when {
                tool.hasAuth -> "已装好「${tool.displayName}」$ver，对应的使用技能也已出现。现在就能用，第一次用先让模型帮你发起登录。"
                tool.modes.isNotEmpty() || tool.name == "python" || tool.name == "ffmpeg" ->
                    "已装好「${tool.displayName}」$ver，对应的使用技能也已出现。默认「省着用」，现在就能用。"
                else -> "已装好「${tool.displayName}」$ver，对应的使用技能也已出现。现在就能用。"
            }
        }

        fun installSuccessNoticeFallback(name: String, available: Available?): String {
            val displayName = available?.displayName ?: defaultDisplayName(name, null)
            val version = available?.version.orEmpty()
            val ver = if (version.isNotBlank()) "（v$version）" else ""
            val hasAuth = available?.hasAuth ?: (name == "libtv")
            return when {
                hasAuth -> "已装好「$displayName」$ver，对应的使用技能也已出现。现在就能用，第一次用先让模型帮你发起登录。"
                name == "python" || name == "ffmpeg" ->
                    "已装好「$displayName」$ver，对应的使用技能也已出现。默认「省着用」，现在就能用。"
                else -> "已装好「$displayName」$ver，对应的使用技能也已出现。现在就能用。"
            }
        }

        fun installFailureMessage(raw: String?): String = friendlyError(raw, INSTALL_FAILED_FALLBACK)

        fun removeSuccessNotice(name: String, displayName: String, broken: Boolean): String = when {
            broken -> "已清除「$displayName」的失效记录。"
            name == "libtv" -> "已删除「$displayName」：程序、登录凭据、缓存和对应技能都清掉了。要用可以随时在这里重新装。"
            name == "python" -> "已删除「$displayName」：程序和对应技能都清掉了。内置 Python 不受影响，以后要用可以随时重装。"
            name == "ffmpeg" -> "已删除「$displayName」：程序和对应技能都清掉了。内置媒体工具不受影响，以后要用可以随时重装。"
            else -> "已删除「$displayName」：程序和对应技能都清掉了。以后要用可以随时重装。"
        }

        fun clearHomeSuccessNotice(displayName: String): String =
            "已清除「$displayName」的登录凭据和缓存：程序还在，不用重装，下次用要重新登录。"

        fun modeChangedNotice(modeLabel: String): String {
            val shortName = modeLabel.removeSuffix("（默认）")
            return "已切到「$shortName」。已经开着的任务可查工具列表，新建任务自动按新方式用。"
        }

        /** 把异常或引擎返回整理成人话，绝不把裸堆栈、Java 异常类名露给用户。 */
        fun friendlyError(raw: String?, fallback: String): String {
            val cleaned = raw?.trim().orEmpty()
            if (cleaned.isEmpty()) return fallback
            val firstLine = cleaned.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() } ?: return fallback
            val lower = firstLine.lowercase()
            if ("econnrefused" in lower || "connectexception" in lower || "failed to connect" in lower) {
                return "连不上引擎的 CLI 服务，请稍后重试。"
            }
            if ("sockettimeoutexception" in lower || "timed out" in lower || "timeoutexception" in lower) {
                return "等待引擎响应超时，请稍后重试。"
            }
            val hasStack = "\n\tat " in cleaned || "\n    at " in cleaned
            val looksTechnical =
                firstLine.startsWith("java.") ||
                    firstLine.startsWith("javax.") ||
                    firstLine.startsWith("kotlin.") ||
                    firstLine.startsWith("kotlinx.") ||
                    firstLine.startsWith("android.") ||
                    firstLine.startsWith("org.json.") ||
                    firstLine.startsWith("Error:") ||
                    firstLine.startsWith("TypeError:") ||
                    firstLine.startsWith("SyntaxError:") ||
                    "Exception:" in firstLine ||
                    "Unexpected JSON token" in firstLine ||
                    (firstLine.startsWith("{") && firstLine.endsWith("}"))
            if (looksTechnical) return fallback
            return if (hasStack) firstLine else cleaned
        }

        private fun parseJsonObject(text: String): JsonObject {
            val parsed = runCatching { Json.parseToJsonElement(text) }.getOrNull()
            return parsed as? JsonObject ?: throw IllegalStateException(LOAD_FAILED)
        }

        /** 只有严格的布尔 false 才算关；缺字段、null 或其它值一律视为 true（老用户不丢）。 */
        private fun strictEnabledOrTrue(item: JsonObject): Boolean {
            val primitive = item["enabled"] as? JsonPrimitive ?: return true
            if (primitive.isString) return true
            return primitive.booleanOrNull ?: true
        }

        /** 支持两种后端形态：对象数组 `[{id, label, shortDesc}]` 或字符串数组 `["necessary", "heavy"]`。 */
        private fun parseModes(toolName: String, element: JsonElement?): List<ModeOption> {
            val array = element as? JsonArray ?: return emptyList()
            val result = ArrayList<ModeOption>(array.size)
            for (entry in array) {
                when (entry) {
                    is JsonObject -> {
                        val id = entry.str("id")?.trim().orEmpty()
                        if (id.isEmpty()) continue
                        val label = entry.str("label")?.trim()?.takeIf { it.isNotEmpty() } ?: defaultModeLabel(id)
                        val shortDesc = entry.str("shortDesc")?.trim()?.takeIf { it.isNotEmpty() }
                            ?: entry.str("description")?.trim()?.takeIf { it.isNotEmpty() }
                            ?: defaultModeShortDesc(toolName, id)
                        result += ModeOption(id = id, label = label, shortDesc = shortDesc)
                    }

                    is JsonPrimitive -> {
                        val id = entry.strOrNull()?.trim().orEmpty()
                        if (id.isEmpty()) continue
                        result += ModeOption(
                            id = id,
                            label = defaultModeLabel(id),
                            shortDesc = defaultModeShortDesc(toolName, id),
                        )
                    }

                    else -> Unit
                }
            }
            return result
        }
    }
}
