package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.ui.StringsSettings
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
 *
 * 回给界面的文案（离线的默认名、两档的名字和说明、各类提示）在 ui/StringsSettings（`StringsSettings.CLI_*`），按当前界面语言取。
 * 引擎给了的直接用引擎的（显示名、简介、许可、内存提醒、报错），引擎那边按它启动时的界面语言给，所以要重启引擎才换。
 */
class CliStore {
    /**
     * 使用方式的一档。[name] 是档位自己的名字，不带「默认」标记；是不是默认档按数据判断（[isDefault]），
     * 显示用的 [label] 才把标记加上——界面上要判断「是不是默认档」看 [isDefault]，别去切 [label] 的后缀。
     */
    data class ModeOption(
        val id: String,
        val name: String,
        val shortDesc: String,
    ) {
        val isDefault: Boolean get() = id == MODE_NECESSARY

        val label: String get() = if (isDefault) name + DEFAULT_MODE_MARK else name
    }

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
        /** 依赖的另一个工具（清单里的 `requires`，如 sqlline 依赖 jdk）；没有就是 null。 */
        val requires: String? = null,
        /** 借哪个工具的程序运行（清单里的 `runtime`，如 sqlline 借 jdk）；没有就是 null。 */
        val runtime: String? = null,
        /** 清单里这一个工具的下载总时限（毫秒）；没报时为 null，由界面按离线映射兜底。 */
        val downloadTimeoutMs: Long? = null,
        /** 兼容旧接口字段：所有 CLI 版本/附件钉死，设置页不提供“更新”，此值不参与任何界面判断。 */
        val updateAvailable: Boolean = false,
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
        /** 依赖的另一个工具（清单里的 `requires`，如 sqlline 依赖 jdk）；没有就是 null。 */
        val requires: String? = null,
        /** 借哪个工具的程序运行（清单里的 `runtime`，如 sqlline 借 jdk）；没有就是 null。 */
        val runtime: String? = null,
        /** 清单里这一个工具的下载总时限（毫秒）；没报时为 null，由界面按离线映射兜底。 */
        val downloadTimeoutMs: Long? = null,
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
        // 引擎给了这一档就用它的，没给（或者是个不认识的档位）用默认表里的。
        val option = tool?.modes?.firstOrNull { it.id == mode } ?: defaultModeOption(mode)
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
                        modeNotices = current.modeNotices + (name to modeChangedNotice(option)),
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

    /** NAS MCP + 技能 + 配置的同一引擎事务；期望配置经带鉴权的回环通道传输，不写日志、不进环境变量。 */
    suspend fun syncNasState(port: Int, token: String, active: Boolean, expectedMcp: JsonObject?, nextMcp: JsonObject? = expectedMcp): JsonObject {
        if (port <= 0 || token.isBlank()) throw IllegalStateException(StringsSettings.MCP_NOT_READY)
        return withContext(Dispatchers.IO) {
            val reply = parseJsonObject(
                request(port, token, "POST", "/nas/state", jsonObj("active" to active, "expectedMcp" to expectedMcp, "nextMcp" to nextMcp).toString()),
            )
            if (reply.bool("ok") != true) {
                throw IllegalStateException(reply.str("error")?.takeIf { it.isNotBlank() } ?: SET_ENABLED_FAILED)
            }
            reply
        }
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
                    code == 401 -> StringsSettings.CLI_ERROR_UNAUTHORIZED
                    code == 404 -> StringsSettings.CLI_ERROR_UNSUPPORTED
                    parsedError != null && !parsedError.equals("unauthorized", ignoreCase = true) && !parsedError.equals("not found", ignoreCase = true) -> parsedError
                    else -> StringsSettings.CLI_ERROR_BAD_STATUS.replace("{code}", code.toString())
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

        /** 默认档的名字后面带的标记（[ModeOption.label]）。按界面语言取（中文「（默认）」、英文「 (default)」），所以不是常量。 */
        val DEFAULT_MODE_MARK: String get() = StringsSettings.CLI_DEFAULT_MODE_MARK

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

        // 报错条上的几句话：文案在 ui/StringsSettings，按界面语言取，每次用的时候现取。
        val SERVICE_UNAVAILABLE: String get() = StringsSettings.CLI_SERVICE_UNAVAILABLE
        val LOAD_FAILED: String get() = StringsSettings.CLI_LOAD_FAILED
        val INSTALL_FAILED_FALLBACK: String get() = StringsSettings.CLI_INSTALL_FAILED_FALLBACK
        val POLL_FAILED: String get() = StringsSettings.CLI_POLL_FAILED
        val REMOVE_FAILED: String get() = StringsSettings.CLI_REMOVE_FAILED
        val CLEAR_HOME_FAILED: String get() = StringsSettings.CLI_CLEAR_HOME_FAILED
        val SET_ENABLED_FAILED: String get() = StringsSettings.CLI_SET_ENABLED_FAILED
        val SET_MODE_FAILED: String get() = StringsSettings.CLI_SET_MODE_FAILED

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
                    requires = item.str("requires")?.trim()?.takeIf { it.isNotEmpty() } ?: defaultRequires(name),
                    runtime = item.str("runtime")?.trim()?.takeIf { it.isNotEmpty() } ?: defaultRuntime(name),
                    downloadTimeoutMs = item.long("downloadTimeoutMs")?.takeIf { it > 0L },
                    updateAvailable = item.bool("updateAvailable") == true,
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
                    license = item.str("license")?.takeIf { it.isNotBlank() } ?: defaultLicense(name),
                    upstream = item.str("upstream")?.takeIf { it.isNotBlank() } ?: defaultUpstream(name),
                    memoryNote = item.str("memoryNote")?.takeIf { it.isNotBlank() } ?: defaultMemoryNote(name),
                    requires = item.str("requires")?.trim()?.takeIf { it.isNotEmpty() } ?: defaultRequires(name),
                    runtime = item.str("runtime")?.trim()?.takeIf { it.isNotEmpty() } ?: defaultRuntime(name),
                    downloadTimeoutMs = item.long("downloadTimeoutMs")?.takeIf { it > 0L },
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

        // 下面这几张离线默认表：引擎没报、或者报的是空的时用。文案在 ui/StringsSettings，按当前界面语言取。
        fun defaultDisplayName(name: String, raw: String?): String =
            raw?.trim()?.takeIf { it.isNotEmpty() } ?: when (name) {
                "python" -> StringsSettings.CLI_NAME_PYTHON
                "libtv" -> "libtv"
                "ffmpeg" -> StringsSettings.CLI_NAME_FFMPEG
                "curl" -> StringsSettings.CLI_NAME_CURL
                "jdk" -> StringsSettings.CLI_NAME_JDK
                "dart" -> StringsSettings.CLI_NAME_DART
                "r" -> StringsSettings.CLI_NAME_R
                "octave" -> StringsSettings.CLI_NAME_OCTAVE
                "php" -> StringsSettings.CLI_NAME_PHP
                "imagemagick" -> StringsSettings.CLI_NAME_IMAGEMAGICK
                "dotnet" -> StringsSettings.CLI_NAME_DOTNET
                "sqlline" -> StringsSettings.CLI_NAME_SQLINE
                "ssh" -> StringsSettings.CLI_NAME_SSH
                "ocr" -> StringsSettings.CLI_NAME_OCR
                "latex" -> StringsSettings.CLI_NAME_LATEX
                "pandoc" -> StringsSettings.CLI_NAME_PANDOC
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

        /** 引擎没报这一档的说明时用的：只有名字，显示的时候默认档自己会带上「（默认）」。 */
        fun defaultModeOption(id: String): ModeOption = ModeOption(id = id, name = defaultModeName(id), shortDesc = "")

        fun defaultModeName(id: String): String = when (id) {
            MODE_NECESSARY -> StringsSettings.CLI_MODE_NECESSARY_NAME
            MODE_HEAVY -> StringsSettings.CLI_MODE_HEAVY_NAME
            else -> id
        }

        fun defaultModeShortDesc(toolName: String, id: String): String = when (toolName) {
            "python" -> when (id) {
                MODE_NECESSARY -> StringsSettings.CLI_MODE_DESC_PYTHON_NECESSARY
                MODE_HEAVY -> StringsSettings.CLI_MODE_DESC_PYTHON_HEAVY
                else -> ""
            }

            "ffmpeg" -> when (id) {
                MODE_NECESSARY -> StringsSettings.CLI_MODE_DESC_FFMPEG_NECESSARY
                MODE_HEAVY -> StringsSettings.CLI_MODE_DESC_FFMPEG_HEAVY
                else -> ""
            }

            "jdk" -> when (id) {
                MODE_NECESSARY -> StringsSettings.CLI_MODE_DESC_JDK_NECESSARY
                MODE_HEAVY -> StringsSettings.CLI_MODE_DESC_JDK_HEAVY
                else -> ""
            }

            "imagemagick" -> when (id) {
                MODE_NECESSARY -> StringsSettings.CLI_MODE_DESC_IMAGEMAGICK_NECESSARY
                MODE_HEAVY -> StringsSettings.CLI_MODE_DESC_IMAGEMAGICK_HEAVY
                else -> ""
            }

            "sqlline" -> when (id) {
                MODE_NECESSARY -> StringsSettings.CLI_MODE_DESC_SQLINE_NECESSARY
                MODE_HEAVY -> StringsSettings.CLI_MODE_DESC_SQLINE_HEAVY
                else -> ""
            }

            "ocr" -> when (id) {
                MODE_NECESSARY -> StringsSettings.CLI_MODE_DESC_OCR_NECESSARY
                MODE_HEAVY -> StringsSettings.CLI_MODE_DESC_OCR_HEAVY
                else -> ""
            }

            else -> when (id) {
                MODE_NECESSARY -> StringsSettings.CLI_MODE_DESC_NECESSARY
                MODE_HEAVY -> StringsSettings.CLI_MODE_DESC_HEAVY
                else -> ""
            }
        }

        fun defaultSummary(name: String): String = when (name) {
            "libtv" -> StringsSettings.CLI_SUMMARY_LIBTV
            "python" -> StringsSettings.CLI_SUMMARY_PYTHON
            "ffmpeg" -> StringsSettings.CLI_SUMMARY_FFMPEG
            "rust" -> StringsSettings.CLI_SUMMARY_RUST
            "curl" -> StringsSettings.CLI_SUMMARY_CURL
            "jdk" -> StringsSettings.CLI_SUMMARY_JDK
            "dart" -> StringsSettings.CLI_SUMMARY_DART
            "r" -> StringsSettings.CLI_SUMMARY_R
            "octave" -> StringsSettings.CLI_SUMMARY_OCTAVE
            "php" -> StringsSettings.CLI_SUMMARY_PHP
            "imagemagick" -> StringsSettings.CLI_SUMMARY_IMAGEMAGICK
            "dotnet" -> StringsSettings.CLI_SUMMARY_DOTNET
            "sqlline" -> StringsSettings.CLI_SUMMARY_SQLINE
            "ssh" -> StringsSettings.CLI_SUMMARY_SSH
            "ocr" -> StringsSettings.CLI_SUMMARY_OCR
            "latex" -> StringsSettings.CLI_SUMMARY_LATEX
            "pandoc" -> StringsSettings.CLI_SUMMARY_PANDOC
            else -> ""
        }

        /**
         * 离线默认的子项归属（父工具 → 挂在它底下的子项）：清单没报 `requires` 时按这张表补。
         * 以后新增子项只需把工具名挂到对应父工具名下，不用再加分支。
         */
        private val OFFLINE_SUBTOOLS_BY_PARENT: Map<String, List<String>> = mapOf(
            "jdk" to listOf("sqlline"),
            "python" to listOf("ocr", "latex"),
        )

        /** 由上面的父工具分组展开出来的「子项 → 父工具」表。 */
        private val OFFLINE_PARENT_BY_SUBTOOL: Map<String, String> =
            OFFLINE_SUBTOOLS_BY_PARENT.flatMap { (parent, children) -> children.map { it to parent } }.toMap()

        /** 离线默认的 `runtime` 覆盖表：默认跟 `requires` 同一个父工具，哪个子项借的不是父工具的程序在这里覆盖。 */
        private val OFFLINE_RUNTIME_OVERRIDES: Map<String, String> = emptyMap()

        /** 清单里没报 `requires` 时的离线默认：按父工具分组表查，子项挂在对应父工具卡片底下。 */
        fun defaultRequires(name: String): String? = OFFLINE_PARENT_BY_SUBTOOL[name]

        /** 清单里没报 `runtime` 时的离线默认：和 `requires` 一样默认借父工具运行，可在覆盖表里单独指定。 */
        fun defaultRuntime(name: String): String? = OFFLINE_RUNTIME_OVERRIDES[name] ?: OFFLINE_PARENT_BY_SUBTOOL[name]

        /** 清单里没报 `license` 时的离线默认：只有 sqlline 给了兜底，其它工具照旧是 null。 */
        fun defaultLicense(name: String): String? = when (name) {
            "sqlline" -> StringsSettings.CLI_LICENSE_SQLINE
            "ssh" -> StringsSettings.CLI_LICENSE_SSH
            "ocr" -> StringsSettings.CLI_LICENSE_OCR
            "latex" -> StringsSettings.CLI_LICENSE_LATEX
            "pandoc" -> StringsSettings.CLI_LICENSE_PANDOC
            else -> null
        }

        /** 清单里没报 `upstream` 时的离线默认：只有 sqlline 给了兜底，其它工具照旧是 null。 */
        fun defaultUpstream(name: String): String? = when (name) {
            "sqlline" -> "https://github.com/julianhyde/sqlline"
            "ssh" -> "https://www.openssh.com/"
            "ocr" -> "https://github.com/RapidAI/RapidOCRLite"
            "latex" -> "https://tug.org/texlive/"
            "pandoc" -> "https://pandoc.org/"
            else -> null
        }

        /** 清单里没报 `memoryNote` 时的离线默认：sqlline 离不开 JDK，和 JDK 一样建议 12 GB 及以上。 */
        fun defaultMemoryNote(name: String): String? = when (name) {
            "sqlline" -> StringsSettings.CLI_MEMORY_ADVICE_SQLINE
            "ssh" -> StringsSettings.CLI_MEMORY_ADVICE_SSH
            "ocr" -> StringsSettings.CLI_MEMORY_ADVICE_OCR
            "latex" -> StringsSettings.CLI_MEMORY_ADVICE_LATEX
            "pandoc" -> StringsSettings.CLI_MEMORY_ADVICE_PANDOC
            else -> null
        }

        // 下面两张字节数表照引擎清单（engine/cli/state.mjs 各条目的 downloadBytes / installedBytes）抄：清单换了版本，这两张表要跟着改，
        // CliLogicTest 会拿清单逐个核对（1.6.9 盘点时发现 curl 的下载和 rust 的装好两处早就和清单对不上了）。
        fun defaultDownloadBytes(name: String): Long = when (name) {
            "libtv" -> 27_907_178L
            "python" -> 27_394_787L
            "ffmpeg" -> 54_513_760L
            "rust" -> 189_056_720L
            "curl" -> 7_598_696L
            "jdk" -> 206_031_041L
            "dart" -> 236_443_245L
            "r" -> 89_226_950L
            // octave 的两个数在清单里是生成器算出来的常量（engine/cli/octave-packages.mjs 的 OCTAVE_DOWNLOAD_BYTES / OCTAVE_INSTALLED_BYTES）。
            "octave" -> 41_898_946L
            // php 的两个数同样是生成器算出来的常量（engine/cli/php-packages.mjs 的 PHP_DOWNLOAD_BYTES / PHP_INSTALLED_BYTES）。
            "php" -> 35_862_236L
            // imagemagick 的两个数也是生成器算出来的常量（engine/cli/imagemagick-packages.mjs 的 IMAGEMAGICK_DOWNLOAD_BYTES / IMAGEMAGICK_INSTALLED_BYTES）。
            "imagemagick" -> 53_730_088L
            // dotnet 的下载字节在清单里是 DOTNET_BYTES + DOTNET_EXTRA_BYTES（主包 235,455,556 + 两个附加 .deb）。
            "dotnet" -> 247_754_596L
            // sqlline 的两个数同样是生成器算出来的常量（engine/cli/sqlline-packages.mjs 的 SQLLINE_DOWNLOAD_BYTES / SQLLINE_INSTALLED_BYTES）。
            "sqlline" -> 19_276_275L
            // ssh 的两个数同样是生成器算出来的常量（engine/cli/ssh-packages.mjs 的 SSH_DOWNLOAD_BYTES / SSH_INSTALLED_BYTES）。
            "ssh" -> 5_505_680L
            "ocr" -> 96_993_731L
            "latex" -> 127_336_340L
            // 1.7.7 的 pandoc：清单里是生成器常量（engine/cli/pandoc-packages.mjs 的 PANDOC_DOWNLOAD_BYTES）。照 7 个包的官方字节数加出来的：
            // pandoc 26,212,992 + pandoc-data 458,988 + 五个依赖库（libffi8 / libgmp10 / liblua5.4-0 / libnuma1 / libyaml-0-2）760,992。
            "pandoc" -> 27_432_972L
            else -> 0L
        }

        fun defaultInstalledBytes(name: String): Long = when (name) {
            "libtv" -> 69L * 1024L * 1024L
            "python" -> 75L * 1024L * 1024L
            "ffmpeg" -> 130L * 1024L * 1024L
            "rust" -> 506L * 1024L * 1024L
            "curl" -> 15L * 1024L * 1024L
            "jdk" -> 362_366_641L
            "dart" -> 675_146_306L
            "r" -> 152_279_441L
            "octave" -> 116_549_412L
            "php" -> 115_845_805L
            "imagemagick" -> 153_526_362L
            "dotnet" -> 722_463_382L
            "sqlline" -> 20_569_863L
            "ssh" -> 15_933_391L
            "ocr" -> 97_807_232L
            "latex" -> 147_734_115L
            // pandoc：生成器常量 PANDOC_INSTALLED_BYTES（取件 190 个文件 214,620,934 + 附件 10 个 615,613，附件含完整对应源码清单 SOURCES.txt）。
            "pandoc" -> 215_236_547L
            else -> 0L
        }

        fun installSuccessNotice(tool: Tool): String {
            val ver = if (tool.version.isNotBlank()) StringsSettings.CLI_VERSION_SUFFIX.replace("{version}", tool.version) else ""
            return when {
                tool.hasAuth -> StringsSettings.CLI_INSTALLED_NOTICE_AUTH
                tool.modes.isNotEmpty() || tool.name == "python" || tool.name == "ffmpeg" || tool.name == "jdk" || tool.name == "imagemagick" || tool.name == "sqlline" || tool.name == "ocr" ->
                    StringsSettings.CLI_INSTALLED_NOTICE_MODES
                else -> StringsSettings.CLI_INSTALLED_NOTICE
            }.withName(tool.displayName).replace("{version}", ver)
        }

        fun installSuccessNoticeFallback(name: String, available: Available?): String {
            val displayName = available?.displayName ?: defaultDisplayName(name, null)
            val version = available?.version.orEmpty()
            val ver = if (version.isNotBlank()) StringsSettings.CLI_VERSION_SUFFIX.replace("{version}", version) else ""
            val hasAuth = available?.hasAuth ?: (name == "libtv")
            return when {
                hasAuth -> StringsSettings.CLI_INSTALLED_NOTICE_AUTH
                name == "python" || name == "ffmpeg" || name == "jdk" || name == "imagemagick" || name == "sqlline" || name == "ocr" -> StringsSettings.CLI_INSTALLED_NOTICE_MODES
                else -> StringsSettings.CLI_INSTALLED_NOTICE
            }.withName(displayName).replace("{version}", ver)
        }

        fun installFailureMessage(raw: String?): String = friendlyError(raw, INSTALL_FAILED_FALLBACK)

        fun removeSuccessNotice(name: String, displayName: String, broken: Boolean): String = when {
            broken -> StringsSettings.CLI_REMOVED_NOTICE_BROKEN
            name == "libtv" -> StringsSettings.CLI_REMOVED_NOTICE_LIBTV
            name == "python" -> StringsSettings.CLI_REMOVED_NOTICE_PYTHON
            name == "ffmpeg" -> StringsSettings.CLI_REMOVED_NOTICE_FFMPEG
            name == "jdk" -> StringsSettings.CLI_REMOVED_NOTICE_JDK
            name == "sqlline" -> StringsSettings.CLI_REMOVED_NOTICE_SQLINE
            name == "ssh" -> StringsSettings.CLI_REMOVED_NOTICE_SSH
            name == "ocr" -> StringsSettings.CLI_REMOVED_NOTICE_OCR
            name == "latex" -> StringsSettings.CLI_REMOVED_NOTICE_LATEX
            else -> StringsSettings.CLI_REMOVED_NOTICE
        }.withName(displayName)

        fun clearHomeSuccessNotice(displayName: String): String = StringsSettings.CLI_CLEAR_LOGIN_NOTICE.withName(displayName)

        /** 切换使用方式后的轻提示：说的是档位自己的名字（不带「默认」标记），是哪一档按数据来，不看文案。 */
        fun modeChangedNotice(option: ModeOption): String = modeChangedText(option.name)

        /**
         * 按显示名生成的旧入口：[modeLabel] 是显示用的名字（默认档带「默认」标记），按同一个标记还原成档位名。
         * 现有单测（CliLogicTest）直接拿显示名调用它，所以留着；新的代码用上面按档位数据的那一个。
         */
        fun modeChangedNotice(modeLabel: String): String = modeChangedText(modeLabel.removeSuffix(DEFAULT_MODE_MARK))

        private fun modeChangedText(name: String): String = StringsSettings.CLI_MODE_CHANGED.withName(name)

        /** 把词条里的 {name} 换成工具的显示名。 */
        private fun String.withName(name: String): String = replace("{name}", name)

        /** 把异常或引擎返回整理成人话，绝不把裸堆栈、Java 异常类名露给用户。 */
        fun friendlyError(raw: String?, fallback: String): String {
            val cleaned = raw?.trim().orEmpty()
            if (cleaned.isEmpty()) return fallback
            val firstLine = cleaned.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() } ?: return fallback
            val lower = firstLine.lowercase()
            if ("econnrefused" in lower || "connectexception" in lower || "failed to connect" in lower) {
                return StringsSettings.CLI_ERROR_CONNECT
            }
            if ("sockettimeoutexception" in lower || "timed out" in lower || "timeoutexception" in lower) {
                return StringsSettings.CLI_ERROR_TIMEOUT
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

        /**
         * 支持两种后端形态：对象数组 `[{id, label, shortDesc}]` 或字符串数组 `["necessary", "heavy"]`。
         * 对象形态里的 `label` 是显示名，默认档已经带着「（默认）」：这里还原成档位名，显示的时候由 [ModeOption.label] 统一加回去（只加一次）。
         */
        private fun parseModes(toolName: String, element: JsonElement?): List<ModeOption> {
            val array = element as? JsonArray ?: return emptyList()
            val result = ArrayList<ModeOption>(array.size)
            for (entry in array) {
                when (entry) {
                    is JsonObject -> {
                        val id = entry.str("id")?.trim().orEmpty()
                        if (id.isEmpty()) continue
                        val name = entry.str("label")?.trim()?.takeIf { it.isNotEmpty() }
                            ?.let { if (id == MODE_NECESSARY) it.removeSuffix(DEFAULT_MODE_MARK) else it }
                            ?: defaultModeName(id)
                        val shortDesc = entry.str("shortDesc")?.trim()?.takeIf { it.isNotEmpty() }
                            ?: entry.str("description")?.trim()?.takeIf { it.isNotEmpty() }
                            ?: defaultModeShortDesc(toolName, id)
                        result += ModeOption(id = id, name = name, shortDesc = shortDesc)
                    }

                    is JsonPrimitive -> {
                        val id = entry.strOrNull()?.trim().orEmpty()
                        if (id.isEmpty()) continue
                        result += ModeOption(
                            id = id,
                            name = defaultModeName(id),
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
