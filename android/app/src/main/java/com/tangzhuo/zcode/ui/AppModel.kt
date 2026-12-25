package com.tangzhuo.zcode.ui

import android.app.Application
import android.util.Log
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModel
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import androidx.lifecycle.viewModelScope
import com.tangzhuo.zcode.data.AccountStore
import com.tangzhuo.zcode.build.ApkInstaller
import com.tangzhuo.zcode.build.InstallFailure
import com.tangzhuo.zcode.data.LoginFlow
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.data.CommandStore
import com.tangzhuo.zcode.data.DynamicWorkflowStore
import com.tangzhuo.zcode.data.McpStore
import com.tangzhuo.zcode.data.MemoryStore
import com.tangzhuo.zcode.data.HookStore
import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.ProjectTreeStore
import com.tangzhuo.zcode.data.ProviderStore
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.SettingsStore
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.ThemeMode
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.SkillStore
import com.tangzhuo.zcode.data.SubagentStore
import com.tangzhuo.zcode.data.UiPrefs
import com.tangzhuo.zcode.data.UserInstructionsStore
import com.tangzhuo.zcode.data.SavedWorkflowStore
import com.tangzhuo.zcode.data.UsageStatsStore
import com.tangzhuo.zcode.data.VaultAuthError
import com.tangzhuo.zcode.data.VaultBridge
import com.tangzhuo.zcode.data.VaultBridgeServer
import com.tangzhuo.zcode.data.VaultClosedError
import com.tangzhuo.zcode.data.VaultCorruptError
import com.tangzhuo.zcode.data.VaultDeviceKey
import com.tangzhuo.zcode.data.VaultDeviceKeyError
import com.tangzhuo.zcode.data.VaultDeviceKeyMissing
import com.tangzhuo.zcode.data.VaultError
import com.tangzhuo.zcode.data.VaultItemMeta
import com.tangzhuo.zcode.data.VaultItemPayload
import com.tangzhuo.zcode.data.VaultKeys
import com.tangzhuo.zcode.data.VaultLockedOut
import com.tangzhuo.zcode.data.VaultNotFound
import com.tangzhuo.zcode.data.VaultPinOutcome
import com.tangzhuo.zcode.data.VaultPromptRequest
import com.tangzhuo.zcode.data.VaultPutInput
import com.tangzhuo.zcode.data.VaultStore
import com.tangzhuo.zcode.data.VaultWrongPin
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.engine.EngineController
import com.tangzhuo.zcode.engine.EnginePrefs
import com.tangzhuo.zcode.engine.FileAccessScope
import com.tangzhuo.zcode.engine.EnginePaths
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.engine.PythonBridgeClient
import com.tangzhuo.zcode.notify.LoginNotifier
import com.tangzhuo.zcode.notify.NotificationUiState
import com.tangzhuo.zcode.notify.TaskNotifier
import android.os.Binder
import com.tangzhuo.zcode.notify.isRunning
import com.tangzhuo.zcode.rpc.ZCodeConnection
import com.tangzhuo.zcode.ui.composer.ComposerCatalog
import com.tangzhuo.zcode.ui.composer.ComposerStore
import com.tangzhuo.zcode.ui.composer.MentionItem
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.tangzhuo.zcode.ui.panel.BrowserSession
import com.tangzhuo.zcode.ui.panel.BrowserFailure
import com.tangzhuo.zcode.ui.panel.BrowserTools
import com.tangzhuo.zcode.ui.panel.SessionRef
import com.tangzhuo.zcode.ui.panel.PluginUiHost
import com.tangzhuo.zcode.ui.panel.pluginUiHostContext
import com.tangzhuo.zcode.data.PluginUiSession
import com.tangzhuo.zcode.data.PluginUiTarget
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.composer.MentionSources
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import com.tangzhuo.zcode.ui.panel.WhiteboardStore
import com.tangzhuo.zcode.ui.settings.AgentBehaviorSettings
import com.tangzhuo.zcode.ui.settings.SettingsSection
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * 整个应用共用的对象：引擎管理、与服务端的连接、数据仓库，以及少量界面状态。
 * 放在 ViewModel 里，这样旋转屏幕等配置变化重建界面时它们都还在。
 */
/** 终端自检的结果（设置 → 终端那一页；检查真的开一个伪终端跑一条命令）。 */
sealed interface TerminalCheck {
    data object Checking : TerminalCheck
    data object Ok : TerminalCheck
    data class Unavailable(val reason: String) : TerminalCheck
}

/** 密码箱界面层的结果；错误种类由界面映射成给用户看的话（StringsSettings.XXX）。 */
sealed interface VaultActionResult<out T> {
    data class Ok<T>(val value: T) : VaultActionResult<T>
    data class Failed(val kind: VaultErrorKind, val retryAfterSeconds: Long = 0L) : VaultActionResult<Nothing>
}

enum class VaultErrorKind { WrongPin, LockedOut, DeviceKeyMissing, DeviceKeyMismatch, Corrupt, Invalid, Io, Closed }

/**
 * 密码箱会话的界面层状态机（P0-6）。
 *
 * 规矩：
 *  - 一把只保护内存会话指针与 attempt epoch 的小锁 [lock]，锁内绝不做 IO、不等 `store.locked`；
 *  - 每次 create/unlock 取一个单调递增 epoch，lock 也让 epoch 加一：在途的旧解锁完成后发现 epoch 变了或协程已取消，
 *    新 session 在 IO 线程 close 清零，绝不发布复活，也不把旧代错误写回界面；
 *  - vaultLock 先同步摘 session、清界面状态并递增 epoch，立即返回；旧 session 的 close() 交给进程级后台串行执行器，
 *    因此慢写还在落盘时主线程不阻塞，已开始的写入完整做完再由 close 在 store 锁里清零 VMK；
 *  - create/unlock/save/delete 抛 CancellationException 原样重抛；save/delete 提交与提交后列表刷新分开：
 *    提交成功就是 Ok，后置刷新遇锁定/异常不再报保存失败，也不把旧会话的列表写进新会话。
 */
internal class VaultSessionController(
    private val store: VaultStore,
    private val deviceKeyProvider: () -> VaultDeviceKey = { VaultKeys },
    private val closeExecutor: Executor = PROCESS_CLOSE_EXECUTOR,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val maxEntries: Int = VaultBridge.MAX_ENTRIES,
    /** 测试切面：list 完成之后、installVaultSession 发布之前调用（可挂起/抛错），生产为空实现。 */
    private val beforePublish: suspend (session: VaultStore.VaultSession, epoch: Long) -> Unit = { _, _ -> },
    /** 测试切面：put/update/delete 已提交之后、刷新列表之前调用，生产为空实现。 */
    private val afterCommit: suspend (session: VaultStore.VaultSession) -> Unit = {},
) {
    private val lock = Any()

    private var vaultSession: VaultStore.VaultSession? = null

    private var vaultEpoch = 0L

    private val _enabled = MutableStateFlow(store.exists())
    val enabled: StateFlow<Boolean> = _enabled.asStateFlow()
    private val _unlocked = MutableStateFlow(false)
    val unlocked: StateFlow<Boolean> = _unlocked.asStateFlow()
    private val _items = MutableStateFlow<List<VaultItemMeta>>(emptyList())
    val items: StateFlow<List<VaultItemMeta>> = _items.asStateFlow()
    private val _failures = MutableStateFlow(0)
    val failures: StateFlow<Int> = _failures.asStateFlow()
    private val _lockedUntilMs = MutableStateFlow(0L)
    val lockedUntilMs: StateFlow<Long> = _lockedUntilMs.asStateFlow()

    suspend fun refresh() = withContext(ioDispatcher) {
        val enabled = store.exists()
        _enabled.value = enabled
        if (!enabled) {
            _failures.value = 0
            _lockedUntilMs.value = 0L
            return@withContext
        }
        runCatching { store.lockoutStatus(deviceKeyProvider()) }.onSuccess { status ->
            _failures.value = status.failures
            _lockedUntilMs.value = status.lockedUntilMs
        }
    }

    /** 主线程同步清 UI、摘 session 并递增 epoch；close 投到进程级串行执行器，本方法不等待 store.locked。 */
    fun lock() {
        val previous: VaultStore.VaultSession?
        synchronized(lock) {
            vaultEpoch += 1
            previous = vaultSession
            vaultSession = null
            _unlocked.value = false
            _items.value = emptyList()
        }
        previous?.let { session -> closeExecutor.execute { runCatching { session.close() } } }
    }

    suspend fun create(pin: String): VaultActionResult<Unit> {
        val epoch = beginAttempt()
        return openSession(epoch) { store.createAndOpen(pin, deviceKeyProvider()) }
    }

    suspend fun unlock(pin: String): VaultActionResult<Unit> {
        val epoch = beginAttempt()
        return openSession(epoch) { store.unlockWithPin(pin, deviceKeyProvider()) }
    }

    suspend fun reveal(id: String): VaultActionResult<String> = withContext(ioDispatcher) {
        val session = currentSession() ?: return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
        try {
            VaultActionResult.Ok(session.reveal(id))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            vaultMapError(error, updateCounters = false)
        }
    }

    suspend fun entry(id: String): VaultActionResult<VaultItemPayload> = withContext(ioDispatcher) {
        val session = currentSession() ?: return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
        try {
            VaultActionResult.Ok(session.item(id))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            vaultMapError(error, updateCounters = false)
        }
    }

    suspend fun save(id: String?, input: VaultPutInput): VaultActionResult<VaultItemMeta> = withContext(ioDispatcher) {
        val clean = input.name.trim()
        if (clean.isEmpty() || clean.length > VaultBridge.MAX_NAME_CHARS) return@withContext VaultActionResult.Failed(VaultErrorKind.Invalid)
        if (input.secret.isEmpty() || input.secret.length > VaultBridge.MAX_SECRET_CHARS) return@withContext VaultActionResult.Failed(VaultErrorKind.Invalid)
        if (listOf(input.kind, input.username, input.url, input.notes).any { it.length > VaultBridge.MAX_FIELD_CHARS }) {
            return@withContext VaultActionResult.Failed(VaultErrorKind.Invalid)
        }
        val (session, epoch) = synchronized(lock) {
            val current = vaultSession ?: return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
            current to vaultEpoch
        }
        val normalized = input.copy(name = clean)
        val meta = try {
            if (id != null) {
                session.update(id, normalized)
            } else {
                val before = session.list()
                val existing = before.any { it.name.trim().lowercase() == clean.lowercase() }
                if (!existing && before.size >= maxEntries) return@withContext VaultActionResult.Failed(VaultErrorKind.Invalid)
                session.put(normalized, "upsert").meta
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!isSessionCurrent(session, epoch)) return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
            return@withContext vaultMapError(error, updateCounters = false)
        }
        refreshItemsAfterCommit(session, epoch)
        VaultActionResult.Ok(meta)
    }

    suspend fun delete(id: String): VaultActionResult<Unit> = withContext(ioDispatcher) {
        val (session, epoch) = synchronized(lock) {
            val current = vaultSession ?: return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
            current to vaultEpoch
        }
        try {
            session.delete(id)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!isSessionCurrent(session, epoch)) return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
            return@withContext vaultMapError(error, updateCounters = false)
        }
        refreshItemsAfterCommit(session, epoch)
        VaultActionResult.Ok(Unit)
    }

    private fun currentSession(): VaultStore.VaultSession? = synchronized(lock) { vaultSession }

    internal fun currentSessionSnapshot(): VaultStore.VaultSession? = currentSession()

    private fun beginAttempt(): Long = synchronized(lock) {
        vaultEpoch += 1
        vaultEpoch
    }

    private fun isAttemptActive(epoch: Long, active: Boolean): Boolean =
        active && synchronized(lock) { epoch == vaultEpoch }

    private fun isSessionCurrent(session: VaultStore.VaultSession, epoch: Long): Boolean = synchronized(lock) {
        vaultSession === session && epoch == vaultEpoch
    }

    private suspend fun openSession(epoch: Long, open: () -> VaultStore.VaultSession): VaultActionResult<Unit> = withContext(ioDispatcher) {
        val session = try {
            open()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!isAttemptActive(epoch, currentCoroutineContext().isActive)) {
                return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
            }
            return@withContext vaultMapError(error, updateCounters = true)
        }
        try {
            coroutineContext.ensureActive()
            val items = session.list()
            beforePublish(session, epoch)
            coroutineContext.ensureActive()
            if (!installVaultSession(session, items, epoch)) {
                // 已过期（锁定或更新的解锁已取代）：不发布，在 IO 线程同步 close 清零 VMK。
                runCatching { session.close() }
                return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
            }
        } catch (cancelled: CancellationException) {
            runCatching { session.close() }
            throw cancelled
        } catch (error: Exception) {
            runCatching { session.close() }
            if (!isAttemptActive(epoch, currentCoroutineContext().isActive)) {
                return@withContext VaultActionResult.Failed(VaultErrorKind.Closed)
            }
            return@withContext vaultMapError(error, updateCounters = false)
        }
        VaultActionResult.Ok(Unit)
    }

    /** 发布前同时核对协程仍 active 且 epoch 未变；检查和替换在同一个小锁里，与 lock() 互斥。 */
    private suspend fun installVaultSession(session: VaultStore.VaultSession, items: List<VaultItemMeta>, epoch: Long): Boolean {
        val active = currentCoroutineContext().isActive
        var previous: VaultStore.VaultSession? = null
        var installed = false
        synchronized(lock) {
            if (active && epoch == vaultEpoch) {
                previous = vaultSession
                vaultSession = session
                _items.value = items
                _unlocked.value = true
                _enabled.value = true
                _failures.value = 0
                _lockedUntilMs.value = 0L
                installed = true
            }
        }
        previous?.let { old -> closeExecutor.execute { runCatching { old.close() } } }
        return installed
    }

    /** 提交成功后的列表刷新：失败忽略；仅当会话和 epoch 都还是当前代时才写 _items。 */
    private suspend fun refreshItemsAfterCommit(session: VaultStore.VaultSession, epoch: Long) {
        val fresh = try {
            afterCommit(session)
            session.list()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return
        }
        synchronized(lock) {
            if (vaultSession === session && vaultEpoch == epoch) {
                _items.value = fresh
            }
        }
    }

    private fun vaultMapError(error: Throwable, updateCounters: Boolean): VaultActionResult.Failed = when (error) {
        is VaultClosedError -> VaultActionResult.Failed(VaultErrorKind.Closed)
        is VaultWrongPin -> {
            if (updateCounters) {
                _failures.value = error.failures
                _lockedUntilMs.value = 0L
            }
            VaultActionResult.Failed(VaultErrorKind.WrongPin)
        }
        is VaultLockedOut -> {
            if (updateCounters) {
                _failures.value = error.failures
                _lockedUntilMs.value = error.lockedUntilMs
            }
            VaultActionResult.Failed(VaultErrorKind.LockedOut, error.retryAfterSeconds)
        }
        is VaultDeviceKeyMissing -> VaultActionResult.Failed(VaultErrorKind.DeviceKeyMissing)
        is VaultDeviceKeyError -> VaultActionResult.Failed(VaultErrorKind.DeviceKeyMismatch)
        is VaultCorruptError -> VaultActionResult.Failed(VaultErrorKind.Corrupt)
        is VaultAuthError -> VaultActionResult.Failed(VaultErrorKind.WrongPin)
        is VaultNotFound -> VaultActionResult.Failed(VaultErrorKind.Invalid)
        is VaultError -> {
            val message = error.message.orEmpty()
            val invalid = listOf("不能为空", "已经有", "没有这条", "6 位数字", "level").any { message.contains(it) }
            VaultActionResult.Failed(if (invalid) VaultErrorKind.Invalid else VaultErrorKind.Io)
        }
        else -> VaultActionResult.Failed(VaultErrorKind.Io)
    }

    companion object {
        /** 进程级后台串行执行器：不随 viewModelScope / 页面协程取消，也不因 onCleared 关闭而丢弃已排队的 close。 */
        val PROCESS_CLOSE_EXECUTOR: Executor = Executors.newSingleThreadExecutor { task ->
            Thread(task, "vault-session-close").apply { isDaemon = true }
        }
    }
}

/** 一条正等着用户在输入窗里输密码的模型请求；密码只经对话框回调，不经这里。 */
class PendingVaultPrompt(val request: VaultPromptRequest, val result: CompletableDeferred<VaultPinOutcome>) {
    private val answered = java.util.concurrent.atomic.AtomicBoolean(false)

    fun answer(outcome: VaultPinOutcome): Boolean {
        if (!answered.compareAndSet(false, true)) return false
        result.complete(outcome)
        return true
    }
}

class AppModel(private val application: Application) : ViewModel() {
    /** 升级前的历史轮次不做新的过滤；水位只补一次，后续覆盖升级与读取失败都不能反向误伤旧卡片。 */
    internal val artifactMtimeFilterSince: Long by lazy {
        val baseline = com.tangzhuo.zcode.ui.conversation.resolveArtifactMtimeFilterBaseline(
            prefs.getLong(com.tangzhuo.zcode.ui.conversation.ARTIFACT_MTIME_FILTER_BASELINE_KEY, 0L),
            runCatching { application.packageManager.getPackageInfo(application.packageName, 0).lastUpdateTime }.getOrNull(),
        )
        if (baseline.persist && !prefs.edit().putLong(com.tangzhuo.zcode.ui.conversation.ARTIFACT_MTIME_FILTER_BASELINE_KEY, baseline.value).commit()) {
            return@lazy Long.MAX_VALUE
        }
        baseline.value
    }

    /**
     * 左侧 dock 上的六个页面（用户 2026-12-05 定）。登录页不在这里：它是盖在整屏上的（见 [loginPageOpen]）。
     * 新建任务和项目列表是主界面的两页：前者的内容是 `AppStore.view` 的新建任务页，后者是一个打开的任务或任务列表。
     */
    enum class Page { NewTask, Projects, Workflows, Plugins, Settings, Account }

    /**
     * 项目列表页的标签页（用户 2026-12-05 定；1.5.8 加了终端）：第一个是任务进行中的主界面（对话，加任务的信息流），
     * 第二个是原来从旁边弹出来的浏览器和插件界面，第三个是文件、树图和查看（1.5.9 起看文件都在这里）。
     * 各页不同屏、只能切换；切换只换显示的内容，引擎、会话的订阅、浏览器里打开的页面都不受影响，
     * 关掉其中一个也不停别的。
     */
    enum class ProjectTab { Conversation, Preview, Files, Terminal }

    /**
     * 项目列表页第二、三个标签页里的面板（桌面版是右侧栏上的一排标签）。[tab] 是它在哪个标签页下面，面板栏按这里的顺序列出。
     * 右侧终端栏和模型调用轨迹不做了（`docs/01` 第 50 条），变更对比也不做了（第 51 条）。
     *
     * 「查看」（1.5.9，用户 2026-12-08 定）：看一个文件的面板，文本、图片和文档（PDF、Word、Excel、PPT）都在这里看。
     * 它原来叫「预览」、排在「预览」标签页里，只认文本和图片；现在挪到「文件」标签页下排在最后——在文件树里点一个文件
     * 就留在这一页看，文档也能画出来了（assets/viewer 里的一套网页库，见 ViewerPane.kt）。
     */
    enum class Panel(val tab: ProjectTab) {
        Browser(ProjectTab.Preview),
        Files(ProjectTab.Files),
        Treemapping(ProjectTab.Files),
        Viewer(ProjectTab.Files),

        /** 插件自己的界面（带界面的插件，比如 DeckCraft 的演示文稿编辑器）。当前会话里开着的每一面是「预览」标签页里的一个面板。 */
        PluginUi(ProjectTab.Preview),
    }

    val engine = EngineController(application)

    /** 终端页的宿主（1.5.8）：WebView 和配置。切标签只是从窗口上摘下来，不放掉（和内置浏览器一样）。 */
    val terminal = com.tangzhuo.zcode.ui.panel.TerminalHost()
    val connection = ZCodeConnection(engine, viewModelScope)
    val store = AppStore(engine, connection, EnginePaths.homeDir(application).path, viewModelScope)

    /** 「设置 → 权限 → 对外调试 → 无线调试」（1.6.5）：配对那一台设备、看状态。引擎就绪后由 init 里接上。 */
    val adbw = com.tangzhuo.zcode.engine.AdbwSetup(viewModelScope)

    /** 「设置 → CLI」（1.6.6）：看已装的、删。1.6.7 起装、删、开关、换档全在这里由用户做（用户 2026-12-14 定）。 */
    val cli = com.tangzhuo.zcode.data.CliStore()

    /** NAS 页 / MCP 页共用的应用级事务（离开设置页不取消，内部 Mutex 串行）。 */
    internal val nas = com.tangzhuo.zcode.ui.settings.NasActions(this, com.tangzhuo.zcode.data.NasPrefs(application))

    /** 输入框面板要用的候选数据（技能、插件、子智能体目录，文件搜索）。 */
    val catalog = ComposerCatalog(store, viewModelScope)

    /** 每个输入框的草稿和附件：新建任务页一份，每个任务一份。 */
    val composers = ComposerStore(viewModelScope)

    /** 各个工作区的画板。 */
    val whiteboards = WhiteboardStore()

    /** 服务端设置的读写。设置页各页都用它；账号相关的几项（服务商区域、连接方式）也在这一份里。 */
    val settings = SettingsStore(viewModelScope)

    /** 检查更新（设置 → 通用最底下）：读 COS 上的清单、下载、交给系统安装器。和引擎无关，纯界面这一侧的事。 */
    val updates = com.tangzhuo.zcode.data.UpdateStore(application)

    /**
     * 媒体（1.6.6）：和 Python 一样，平时不跑（省内存），模型要用媒体工具时引擎经桥发「start」，
     * 这里才把 :media 服务绑起来。所有会话共用一个进程，同一时刻只跑一个重活（在 MediaHost 里管）。
     *
     * 桥的地址由 [MediaBridgeClient] 自己带着（它连的是哪个桥它知道），这里不再另存一份——
     * 另存的那一版两边互相等，`:media` 永远起不来（2026-12-13 真机实测）。
     */
    private var mediaBound = false
    private val mediaBridge = com.tangzhuo.zcode.engine.MediaBridgeClient(viewModelScope) { port, token -> startMediaService(port, token) }
    private val mediaConnection = object : android.content.ServiceConnection {
        override fun onServiceConnected(name: android.content.ComponentName?, service: android.os.IBinder?) = Unit
        override fun onServiceDisconnected(name: android.content.ComponentName?) {
            mediaBound = false
            runCatching { application.unbindService(this) }
        }
    }

    private fun startMediaService(port: Int, token: String) {
        if (port <= 0) return
        val intent = android.content.Intent(application, com.tangzhuo.zcode.engine.MediaService::class.java)
            .putExtra(com.tangzhuo.zcode.engine.MediaService.EXTRA_PORT, port)
            .putExtra(com.tangzhuo.zcode.engine.MediaService.EXTRA_TOKEN, token)
        runCatching { application.startService(intent) }
            .onFailure { Log.w("AppModel", "cannot start the media service", it) }
        if (!mediaBound) {
            mediaBound = runCatching { application.bindService(intent, mediaConnection, Application.BIND_AUTO_CREATE) }
                .onFailure { Log.w("AppModel", "cannot bind the media service", it) }
                .getOrDefault(false)
        }
    }

    /**
     * 内置 Python 的服务（:python 进程）：引擎就绪后绑上，桥的地址随 Intent 带过去。
     *
     * 这个进程被系统清掉之后**不自己保活**（用户 2026-12-11 定：平时不管，用到时才拉）。小米的系统清内存时会把
     * 「退到后台的应用」的这个进程清掉（2026-12-11 平板实测），以前赌「界面进程绑着它、系统会帮忙拉起来」，
     * 那种清法并不会——之后一个多小时里 Python 都报「没有在运行」。现在：模型要用 Python 时，引擎经 [pythonBridge]
     * 发来「start」，这里才把它重新拉起来。
     */
    private var pythonBound = false
    private val pythonBridge = PythonBridgeClient(viewModelScope) { req ->
        // start 消息在已认证的 ui 通道里直接带上了该 worker 专属 token、端口与 broker 验证过的 workspace（调试）；绝不拿 uiToken 去喂 worker。
        startPythonService(req.port, req.token, req.role, req.requestKey, req.workspace)
    }
    private val pythonConnection = object : android.content.ServiceConnection {
        override fun onServiceConnected(name: android.content.ComponentName?, service: android.os.IBinder?) = Unit
        override fun onServiceDisconnected(name: android.content.ComponentName?) {
            // :python 进程没了。把这份已经断掉的绑定收掉；要不要重新拉由引擎说了算（用到时才拉）。
            pythonBound = false
            runCatching { application.unbindService(this) }
        }
    }

    /**
     * 拉起 :python 服务并把桥的地址带过去（BIND_AUTO_CREATE：进程没起来就拉起来）。引擎重启后桥的端口变了，用新地址再来一次。
     * 两步分开保护：App 退到后台时 startService 会被系统拒绝，但 bindService 照样能把它拉起来（onBind 也会带地址）。
     */
    private fun startPythonService(port: Int, token: String, role: String = "python", requestKey: String = "", workspace: String = "") {
        if (port <= 0) return
        val intent = android.content.Intent(application, com.tangzhuo.zcode.engine.PythonService::class.java)
            .putExtra(com.tangzhuo.zcode.engine.PythonService.EXTRA_PORT, port)
            .putExtra(com.tangzhuo.zcode.engine.PythonService.EXTRA_TOKEN, token)
            .putExtra(com.tangzhuo.zcode.engine.PythonService.EXTRA_ROLE, role)
            .putExtra(com.tangzhuo.zcode.engine.PythonService.EXTRA_REQUEST_KEY, requestKey)
        if (role == com.tangzhuo.zcode.engine.PythonService.ROLE_DEBUG && workspace.isNotEmpty()) {
            intent.putExtra(com.tangzhuo.zcode.engine.PythonService.EXTRA_WORKSPACE, workspace)
        }
        // 已经绑着就再 startService 一次把地址送过去（服务那边的 start() 发现端口变了会重连桥）。
        runCatching { application.startService(intent) }
            .onFailure { Log.w("AppModel", "cannot start the python service", it) }
        if (!pythonBound) {
            pythonBound = runCatching { application.bindService(intent, pythonConnection, Application.BIND_AUTO_CREATE) }
                .onFailure { Log.w("AppModel", "cannot bind the python service", it) }
                .getOrDefault(false)
        }
    }

    /** 账号：登录态和登录流程。登录地址用系统浏览器打开；账号变了之后重读模型目录。 */
    val account = AccountStore(
        viewModelScope,
        openUrl = ::openInSystemBrowser,
        openAuthorize = { _oauthPage.value = it },
        onProvidersChanged = { store.refreshModelView() },
        settingsStore = settings,
    )

    /** 用系统浏览器打开一个链接（和下面内置浏览器那个 [openInBrowser] 不是一回事）。打不开返回 false。 */
    private fun openInSystemBrowser(url: String): Boolean =
        runCatching { application.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            .onFailure { android.util.Log.w("AppModel", "cannot open browser", it) }
            .isSuccess

    /** App 内的授权页（`ui/account/OAuthPage.kt`）正在打开的地址；没开的时候是 null。 */
    private val _oauthPage = MutableStateFlow<String?>(null)
    val oauthPage: StateFlow<String?> = _oauthPage.asStateFlow()

    /** 关掉授权页就是放弃这次登录。 */
    fun closeOauthPage() {
        _oauthPage.value = null
        account.cancelLogin()
    }

    /**
     * 授权页上点了「在浏览器中打开」：剩下的交给系统浏览器（那边存着密码，或者网页在 App 里打不开）。
     * 登录流程不停，回到 App 后由深链或轮询收尾，和原来一样。
     */
    fun openOauthInBrowser(url: String) {
        _oauthPage.value = null
        openInSystemBrowser(url)
    }

    /** 模型与服务商设置，外加当前套餐的权益快照（输入框的用量面板、侧栏的套餐徽标都用它）。配置变了之后重读模型目录。 */
    val providers = ProviderStore(viewModelScope) { store.refreshModelView() }

    /** 个性化的用户指令（`~/.zcode/AGENTS.md`）的草稿。放在应用级的对象里：保存的中途切走分区，草稿也不丢。 */
    val instructions = UserInstructionsStore(viewModelScope)

    /** 动态工作流的灰度快照；用户在设置里改了模式，由它同步给智能体。 */
    val dynamicWorkflow = DynamicWorkflowStore(viewModelScope)

    /** 工作区记忆的开关和有记忆的工作区目录（设置里「记忆」一页用）。 */
    val memory = MemoryStore(viewModelScope, settings)

    /** 设置 → 使用统计（应用用量、个人套餐）。 */
    val usageStats = UsageStatsStore()

    /** 侧栏「工作流」那个页面的接口（已保存的工作流）。 */
    val workflows = SavedWorkflowStore()

    /** 插件管理（已装的插件、市场目录、装卸更启停），外加当前作用域（插件、MCP、技能、命令、钩子、子智能体共用）。 */
    val plugins = PluginStore()

    /** 设置里「技能」「命令」「钩子」三页各自的数据。 */
    val skills = SkillStore()
    val commands = CommandStore()
    val hooks = HookStore()
    val subagents = SubagentStore()
    val mcp = McpStore()

    /** 设置里「项目管理」「归档管理」的数据：一份带已删除项的项目树和它上面的写操作。 */
    val projectTree = ProjectTreeStore()

    /** 用户从账户菜单点了「连接使用」：打开登录页。登录成功后自动关。 */
    private val _loginPageOpen = MutableStateFlow(false)
    val loginPageOpen: StateFlow<Boolean> = _loginPageOpen.asStateFlow()

    private val prefs = application.getSharedPreferences("zcode-ui", Context.MODE_PRIVATE)

    /** 只属于这台设备的界面偏好：界面主题、界面字号、代码主题和显示方式、任务通知。 */
    val uiPrefs = UiPrefs(application)

    init {
        // :engine 只使用既有渠道。全新安装由 UI 进程按 1.7.7 原参数补建；已有渠道不会被重置。
        runCatching { TaskNotifier.ensureChannel(application) }
            .onFailure { Log.w("AppModel", "cannot ensure task notification channel", it) }
    }

    /** 界面主题（上游存在本地的 `zcode-theme`：system / zai-dark / zai-light）。 */
    val themeMode: StateFlow<ThemeMode> get() = uiPrefs.theme

    private val _inForeground = MutableStateFlow(false)

    /** 界面现在是不是在用户眼前（Activity 已开始、还没停止）。任务通知只在它为 false 时发。 */
    val inForeground: StateFlow<Boolean> = _inForeground.asStateFlow()

    /** UI 进程的固定 token：:engine 只用它感知 UI 死亡，不在其中保存数据。 */
    private val notificationUiBinder = Binder()

    private val _settingsSection = MutableStateFlow(SettingsSection.fromKey(prefs.getString("settings-section", null)))

    /** 设置页当前看的分区。上次看的是哪个记在本地，下次打开设置还落在那里（上游记在 localStorage）。 */
    val settingsSection: StateFlow<SettingsSection> = _settingsSection.asStateFlow()

    /** 本端的编辑身份：编辑排队消息时用它加锁，别的设备就知道是谁在改。 */
    val editorId: String = java.util.UUID.randomUUID().toString()

    private val _resourceScope = MutableStateFlow<SettingsScope>(SettingsScope.User)

    /**
     * 设置页里「用户级 / 项目级」资源的当前作用域：插件、MCP、技能、命令、钩子、子智能体共用。
     * 默认是「用户」（上游的规矩：打开页面先看到用户级的）。
     */
    val resourceScope: StateFlow<SettingsScope> = _resourceScope.asStateFlow()

    fun selectResourceScope(scope: SettingsScope) {
        _resourceScope.value = scope
    }

    /**
     * 「用户」作用域下各页要一个目录当锚点时用它（上游的「本机 = 基础服务 + 锚点项目」）：
     * 当前任务所在的目录；不在任务里就是新建任务页选定的项目。
     */
    fun anchorWorkspacePath(): String? = store.session.value?.workspacePath ?: store.newTaskTarget.value.workspacePath

    /** 现在有没有任务在跑。 */
    private val _taskRunning = MutableStateFlow(false)
    val taskRunning: StateFlow<Boolean> = _taskRunning.asStateFlow()

    /** 文件访问范围（`docs/01` 第 41 条）。它在引擎启动时定下，由护栏在每个智能体进程里强制执行。 */
    private val _fileAccessScope = MutableStateFlow(EnginePrefs.fileAccessScope(application))
    val fileAccessScope: StateFlow<FileAccessScope> = _fileAccessScope.asStateFlow()

    /** 「设置 → 权限 → 命令行增强保护」（1.5.8）。引擎启动时定下，所以换了要重启引擎。 */
    private val _nativeGuard = MutableStateFlow(EnginePrefs.nativeGuardEnabled(application))
    val nativeGuard: StateFlow<Boolean> = _nativeGuard.asStateFlow()

    /** 终端开着没有（设置 → 终端；默认关）。项目页的第四个标签只在开着时出现。 */
    private val _terminalEnabled = MutableStateFlow(EnginePrefs.terminalEnabled(application))
    val terminalEnabled: StateFlow<Boolean> = _terminalEnabled.asStateFlow()

    // ── 密码箱（1.7.4，用户 2026-12-19 定）──────────────────────────────────
    // 箱子文件在 App 自己的 files/vault/（秘密目录，模型读写都不许）；只在界面进程里读写。
    private val vaultStore = VaultStore(application)
    private val vaultSessions = VaultSessionController(vaultStore)
    val vaultEnabled: StateFlow<Boolean> get() = vaultSessions.enabled
    val vaultUnlocked: StateFlow<Boolean> get() = vaultSessions.unlocked
    val vaultItems: StateFlow<List<VaultItemMeta>> get() = vaultSessions.items

    /** 连续输错次数和等待到什么时候（记在箱子里，重启 App 不清零）。 */
    val vaultFailures: StateFlow<Int> get() = vaultSessions.failures
    val vaultLockedUntilMs: StateFlow<Long> get() = vaultSessions.lockedUntilMs

    /** 模型经桥发来、正等着用户输密码的请求；VaultSection 里的 VaultPinDialogHost 显示它。 */
    private val _vaultPrompt = MutableStateFlow<PendingVaultPrompt?>(null)
    val vaultPrompt: StateFlow<PendingVaultPrompt?> = _vaultPrompt.asStateFlow()

    /** 给引擎（:engine 进程）的桥：抽象套接字 zcode_vault，每个请求都由界面自己弹输入窗。 */
    private val vaultBridge = VaultBridge(
        store = vaultStore,
        deviceKey = VaultKeys,
        prompt = { request -> requestVaultPin(request) },
    )
    private val vaultBridgeServer = VaultBridgeServer(
        bridge = vaultBridge,
        engineProcessName = application.packageName + ":engine",
    )

    private val _page = MutableStateFlow(Page.NewTask)
    val page: StateFlow<Page> = _page.asStateFlow()

    /** 从别的页面回来时回到哪一页：离开前在新建任务页还是项目列表页。 */
    private var returnPage: Page = Page.NewTask

    /** 项目列表页现在停在哪个标签页上。 */
    private val _projectTab = MutableStateFlow(ProjectTab.Conversation)
    val projectTab: StateFlow<ProjectTab> = _projectTab.asStateFlow()

    private val _panel = MutableStateFlow<Panel?>(null)
    val panel: StateFlow<Panel?> = _panel.asStateFlow()

    /**
     * 项目列表页左边的下拉选中的项目（工作区）。打开的任务在哪个项目里，它就跟着是哪个；
     * 和新建任务页输入框上方的项目选择是同一个选择（两处互相跟着走，用户 2026-12-05 定）。
     */
    private val _listProjectId = MutableStateFlow<String?>(null)
    val listProjectId: StateFlow<String?> = _listProjectId.asStateFlow()

    /**
     * 项目列表页的「对话」标签页上现在是任务列表（true）还是打开的那个任务（false）。
     * 没有打开的任务时一律是任务列表。
     */
    private val _projectListShowing = MutableStateFlow(true)
    val projectListShowing: StateFlow<Boolean> = _projectListShowing.asStateFlow()

    /** 画板弹窗是否开着。画板不占下面的面板位，是一个盖在整屏约 70% 区域上的弹窗（用户 2026-12-04 定）。 */
    private val _whiteboardOpen = MutableStateFlow(false)
    val whiteboardOpen: StateFlow<Boolean> = _whiteboardOpen.asStateFlow()

    /** 用户关掉过的错误横幅（会话 + 错误码 + 时间 + 原话）。同一个错误不再弹，新错误照样弹。 */
    private val _dismissedErrors = MutableStateFlow<Set<String>>(emptySet())
    val dismissedErrors: StateFlow<Set<String>> = _dismissedErrors.asStateFlow()

    private val _yoloAcknowledged = MutableStateFlow(false)
    val yoloAcknowledged: StateFlow<Boolean> = _yoloAcknowledged.asStateFlow()

    /**
     * 内置浏览器的常驻部分（WebView、和引擎里那条桥的连接、模型发来的命令）。模型打开新页面而面板没开时
     * 自动把浏览器面板展开（照上游打开网址时展开右侧面板），用户可以再关上。
     */
    val browser = BrowserSession(
        viewModelScope,
        context = application,
        reveal = { openPanel(Panel.Browser) },
        // 工具生成的中间产物（截图、录屏、PDF、文档截图）写进当前会话工作区的 `.zcode/artifacts/<会话ID>/`。
        // store.session 在任务页上是打开的任务，在新建任务页上是预热好的草稿会话；两边都没有（还没建好草稿）就是 null，
        // 由 BrowserCapture 退回 App 专属的外部目录。这里现问，用户切了任务，下一次截图就跟着换文件夹。
        sessionTarget = { store.session.value?.let { SessionRef(it.workspacePath, it.sessionId) } },
        // 文档截图能读的目录：当前打开的任务/项目的工作区，加下载文件夹（和「查看」面板同一个范围）。
        // 这里不能借 FilesPane 里那个 activeWorkspace：它是 @Composable（读的是界面状态），在普通 lambda 里调不了。
        documentRoots = {
            val current = store.view.value
            val task = (current as? AppStore.View.Task)?.let { view -> store.tasks.value.firstOrNull { it.str("taskId") == view.sessionId } }
            val workspace = task?.str("workspacePath") ?: store.newTaskTarget.value.workspacePath
            com.tangzhuo.zcode.ui.panel.DocumentViewer.roots(application, workspace)
        },
        installApk = { args -> installApk(args) },
    )

    /**
     * 引擎里的 `zc install` 经桥请求安装一个 APK（这台手机上自己编出来的）。真的去开系统的安装会话，
     * 系统随后弹确认框，由用户点「安装」（见 [com.tangzhuo.zcode.build.ApkInstaller]）。
     * 没有权限时不算出错，原样告诉引擎那边（`zc install` 退出码 3，提示去哪里开）。
     */
    private suspend fun installApk(args: JsonObject): JsonObject {
        val path = args.str("path") ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "install_apk: missing path")
        val launch = args["launch"] == JsonPrimitive(true)
        try {
            ApkInstaller(application).request(path, launch)
        } catch (failure: InstallFailure) {
            if (failure.code == "permission_required") return jsonObj("status" to "permission_required", "message" to failure.message)
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "install_apk: ${failure.message}")
        }
        return jsonObj("status" to "awaiting_user_confirmation")
    }

    /**
     * 插件界面（「带界面的插件」的宿主，见 [PluginUiHost]）：模型调了插件的带界面工具（DeckCraft 的 open_editor 这种）之后，
     * 插件自己的网页开在下屏面板里。面板收起也不关页面：插件其余的工具要面板开着才干活。
     */
    val pluginUi: PluginUiHost = PluginUiHost(
        scope = viewModelScope,
        api = { store.activeServices },
        hostContext = { target ->
            // 尺寸取这一面 WebView 现在的视口；WebView 还没建出来时先给 0。
            val viewport = pluginUi.viewport(target)
            pluginUiHostContext(isDarkTheme(), viewport.first, viewport.second)
        },
        callbacks = object : PluginUiSession.Callbacks {
            override fun openLink(url: String): Boolean = openInSystemBrowser(url)

            override suspend fun saveFile(name: String, mimeType: String, base64: String): Boolean = pluginUi.saveFile(name, mimeType, base64)
        },
        isDark = { isDarkTheme() },
        titleOf = { target -> pluginUiTitle(target) },
        reveal = { openPanel(Panel.PluginUi) },
    )

    /** 上一次给会话补发 setFollowupMode 的时刻。 */
    private var followupSyncSentAt = 0L

    init {
        engine.start()
        // 密码箱的桥在界面进程里监听抽象套接字 zcode_vault（只认本 App 的 :engine 进程）。
        vaultBridgeServer.start()
        // 插件装了、卸了、启停了：新建任务页上干净的草稿会话换成新的，让新的插件、技能马上能用（上游 invalidateDraftRuntime）。
        viewModelScope.launch { plugins.revision.drop(1).debounce(300).collect { store.rebuildPristineDraft() } }
        // 引擎就绪了就去连内置浏览器的那条桥；面板关着也连着（见 BrowserSession）。
        // Python 的服务、无线调试的接口同理；引擎不在了（启动中、停了）就把无线调试那一栏置回「配不了」。
        viewModelScope.launch {
            engine.state.collect { state ->
                val ready = state as? EngineState.Ready
                if (ready != null) {
                    syncNotificationState()
                    if (ready.browserPort > 0) browser.connect(ready.browserPort, ready.browserToken)
                    if (ready.pythonPort > 0) {
                        if (ready.pythonWorkerToken.isNotBlank()) {
                            startPythonService(ready.pythonPort, ready.pythonWorkerToken)
                        }
                        pythonBridge.start(ready.pythonPort, ready.pythonToken)
                    }
                    if (ready.mediaPort > 0) mediaBridge.start(ready.mediaPort, ready.mediaToken)
                    if (ready.adbwPort > 0) adbw.attach(ready.adbwPort, ready.adbwToken) else adbw.detach()
                } else {
                    adbw.detach()
                }
            }
        }
        // 前台 / 两个通知开关 / 当前会话的变化都同步给 :engine；Ready 时还会全量重发一次。
        viewModelScope.launch {
            combine(inForeground, uiPrefs.taskNotifications, uiPrefs.notificationSound, store.session) { foreground, enabled, sound, session ->
                NotificationUiState(enabled, sound, foreground, session?.sessionId, session?.workspacePath)
            }.distinctUntilChanged().collect { engine.syncNotifications(it, notificationUiBinder) }
        }
        // 连上服务端就读设置、恢复登录态、读服务商设置，断了就作废。
        viewModelScope.launch {
            store.ready.collect { ready ->
                if (ready) store.activeServices?.let { s ->
                    settings.bind(s)
                    account.bind(s)
                    providers.bind(s, settings.settings)
                    instructions.bind(s)
                    dynamicWorkflow.bind(s, settings.settings)
                    memory.bind(s)
                    plugins.bind(s)
                    skills.bind(s)
                    commands.bind(s)
                    hooks.bind(s)
                    subagents.bind(s)
                    mcp.bind(s)
                    usageStats.bind(s)
                    workflows.bind(s)
                    projectTree.bind(s) { store.refreshTasks() }
                    // 启动一次性文件若缺失/损坏，或上次响应丢失：连接就绪后按完整偏好自愈，不认领手动配置。
                    viewModelScope.launch { runCatching { nas.reconcile() } }
                } else {
                    settings.unbind()
                    account.unbind()
                    providers.unbind()
                    instructions.unbind()
                    dynamicWorkflow.unbind()
                    memory.unbind()
                    plugins.unbind()
                    skills.unbind()
                    commands.unbind()
                    hooks.unbind()
                    subagents.unbind()
                    mcp.unbind()
                    usageStats.unbind()
                    workflows.unbind()
                    projectTree.unbind()
                }
            }
        }
        // 启动时的登录守卫（上游 useProviderAvailabilityLoginEntryGuard，1.7.1）：登录态、设置、模型目录读到了之后判，
        // 其中哪个有变化就再判一次；用户过过登录页（跳过 / 存好 API Key / 登录成功）之后不会再弹回来，见 data/StartupLoginGuard.kt。
        viewModelScope.launch {
            combine(account.restored, account.state, account.settings, store.modelView) { restored, _, accountSettings, models ->
                if (restored && accountSettings != null && models != null) {
                    Triple(account.signedIn, store.hasUsableModel, account.providerFamilyDomain)
                } else {
                    null
                }
            }.collect { inputs ->
                inputs?.let { (signedIn, hasUsableModel, domain) -> account.startupLoginGuard.check(signedIn, hasUsableModel, domain) }
            }
        }
        // 在新建任务页上发出了第一条消息：草稿会话成了任务，而任务的主界面在项目列表页的「对话」标签页上，
        // 所以跟着转过去（打开的任务在哪个项目里，左边的下拉就是哪个）。
        viewModelScope.launch {
            store.view.collect { current ->
                if (current is AppStore.View.Task && _page.value == Page.NewTask) {
                    showTask(store.session.value?.projectId)
                    returnPage = Page.Projects
                    _page.value = Page.Projects
                }
            }
        }
        syncFollowupModeToSession()
        watchPluginUiRows()
        // 登录可能是在后台完成的（授权网页在系统浏览器里，登录靠每秒问一次服务端收尾）：完成了而用户还在别处，
        // 就发一条通知，点一下回到 App，不用去最近任务里翻。
        viewModelScope.launch {
            var wasWaiting = false
            account.login.collect { flow ->
                if (flow is LoginFlow.Waiting) {
                    wasWaiting = true
                } else if (flow is LoginFlow.Idle && wasWaiting) {
                    wasWaiting = false
                    // 和任务通知同一个开关（权限页的「任务通知」）：关了就不发。原来只看了系统的通知总开关，关了这个还会弹。
                    if (account.signedIn && !_inForeground.value && uiPrefs.taskNotifications.value) {
                        LoginNotifier.notifySignedIn(
                            application,
                            Intent(application, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                        )
                    }
                }
            }
        }
        // 换会话：别的会话的插件页面收掉；面板正停在插件界面上而没有可显示的了，就收起。
        viewModelScope.launch {
            store.session.collect { current ->
                pluginUi.onSessionChanged(current?.sessionId)
                // 面板正停在插件界面上而没有可显示的了：「预览」标签页回到上一次看过的浏览器或者预览。
                if (pluginUi.current() == null && _panel.value == Panel.PluginUi) _panel.value = lastPreviewPanel
            }
        }
        // 服务端断开过（引擎重启、登出）：之前签发的实例都作废了，插件页面重来。
        viewModelScope.launch { store.ready.collect { ready -> if (!ready) pluginUi.reset() } }
        // 有任务在跑就让引擎进程保持设备唤醒：安卓一休眠，跑着的任务就被挂起了。这是安卓上必须处理的事，不是设置项。
        // 权限页换「文件访问范围」时要重启引擎，也看这个状态决定要不要先问一句。
        viewModelScope.launch {
            combine(store.ready, store.activity) { ready, activity -> ready && activity.values.any(::isRunning) }
                .distinctUntilChanged()
                .collect { running ->
                    _taskRunning.value = running
                    if (store.ready.value) engine.setTaskRunning(running)
                }
        }
    }

    /**
     * 插件界面：看着当前会话的行（上游 usePluginUiSidePaneModel 的 feed 和工具卡片的自动打开）。
     * 带界面的工具调用出了成功的结果就自动开面板；开着的页面按最新的行更新要喂给它的内容。
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun watchPluginUiRows() = viewModelScope.launch {
        store.session.flatMapLatest { current -> current?.model?.map { model -> if (model == null) null else Triple(current.sessionId, current.workspacePath, model.rows) } ?: flowOf(null) }
            .collect { update -> update?.let { (sessionId, workspacePath, rows) -> pluginUi.onRows(sessionId, workspacePath, rows) } }
    }

    /**
     * 「交互行为」：设置是用户的事实源，会话里的 followupMode 只是智能体同步的结果。设置变了、或者换到一个
     * 还不是这个模式的会话，就补发一条 setFollowupMode（上游 SessionPane 的 followupModeSyncKey 那一段）。
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun syncFollowupModeToSession() = viewModelScope.launch {
        store.session
            .flatMapLatest { current -> if (current == null) flowOf<ConversationSession?>(null) else current.model.map { model -> if (model == null) null else current } }
            .combine(settings.settings) { current, s -> current to AgentBehaviorSettings.followupMode(s) }
            .collectLatest { (current, wanted) ->
                if (current == null || wanted == null) return@collectLatest
                while (true) {
                    val model = current.model.value ?: return@collectLatest
                    if (model.followupMode == wanted) return@collectLatest
                    val now = System.currentTimeMillis()
                    // 运行中版本号变得很快，会话一次没改过来时别每个版本号都发一遍：两次之间留够间隔。
                    if (now - followupSyncSentAt >= FOLLOWUP_SYNC_INTERVAL_MS) {
                        followupSyncSentAt = now
                        current.setFollowupMode(wanted)
                        return@collectLatest
                    }
                    delay(FOLLOWUP_SYNC_INTERVAL_MS - (now - followupSyncSentAt))
                }
            }
    }

    private fun syncNotificationState() {
        val session = store.session.value
        engine.syncNotifications(
            NotificationUiState(
                taskNotifications = uiPrefs.taskNotifications.value,
                notificationSound = uiPrefs.notificationSound.value,
                inForeground = inForeground.value,
                activeSessionId = session?.sessionId,
                activeWorkspacePath = session?.workspacePath,
            ),
            notificationUiBinder,
        )
    }

    fun setInForeground(value: Boolean) {
        _inForeground.value = value
        // 前台开着任务时，告诉服务端「有人在看」：那个工作的后台不会被空闲回收（见 AppStore.syncWatch）。
        store.setForeground(value)
    }

    /** 点了任务通知：回到项目列表页，三个标签页停在那个任务的对话上。 */
    fun openTaskFromNotification(taskId: String) {
        val task = store.tasks.value.firstOrNull { it.str("taskId") == taskId }
        _page.value = Page.Projects
        returnPage = Page.Projects
        showTask(task?.str("projectId"))
        store.openTaskById(taskId)
    }

    fun openLoginPage() {
        _loginPageOpen.value = true
    }

    fun closeLoginPage() {
        _loginPageOpen.value = false
        // 登录页关掉就是用户过了这一关（跳过、存好 API Key、登录成功）：启动守卫这次不再拦（见 data/StartupLoginGuard.kt）。
        account.startupLoginGuard.dismiss()
    }

    /** 登出之后重启引擎（上游是重启整个 App）：正在运行的任务会被中断，账号相关的进程全部重来。 */
    fun restartEngine() = engine.restart()

    /** 「开启内置浏览器控制」：引擎启动时读它决定要不要把浏览器工具登记成启用，所以换了要重启引擎。 */
    private val _browserControlEnabled = MutableStateFlow(EnginePrefs.browserControlEnabled(application))
    val browserControlEnabled: StateFlow<Boolean> = _browserControlEnabled.asStateFlow()

    fun setBrowserControlEnabled(enabled: Boolean) {
        if (_browserControlEnabled.value == enabled) return
        EnginePrefs.setBrowserControlEnabled(application, enabled)
        _browserControlEnabled.value = enabled
        engine.restart()
    }

    /** 换文件访问范围：存下来并重启引擎让它生效。调用方先确认过（有任务在跑时会中断）。 */
    fun setFileAccessScope(scope: FileAccessScope) {
        if (_fileAccessScope.value == scope) return
        EnginePrefs.setFileAccessScope(application, scope)
        _fileAccessScope.value = scope
        engine.restart()
    }

    fun setNativeGuard(enabled: Boolean) {
        if (_nativeGuard.value == enabled) return
        EnginePrefs.setNativeGuardEnabled(application, enabled)
        _nativeGuard.value = enabled
        engine.restart()
    }

    /**
     * 终端自检：连上引擎里的终端网关，让它开一个伪终端、跑一条命令（引擎那边真的开，不是猜的）。
     * 引擎没起来、网关没起、护栏不齐、这台手机开不了伪终端——都如实把原因带回来。
     * 原因是给用户看的界面文案（显示在设置 → 终端的开关下面），跟着界面语言走，在 StringsChat。
     */
    suspend fun probeTerminal(state: EngineState?): TerminalCheck = withContext(Dispatchers.IO) {
        val current = state as? EngineState.Ready
        if (current == null || current.terminalPort <= 0) return@withContext TerminalCheck.Unavailable(StringsChat.TERMINAL_SERVICE_DOWN)
        val answer = CompletableDeferred<String?>()
        val client = OkHttpClient.Builder().build()
        val socket = client.newWebSocket(
            Request.Builder().url("ws://127.0.0.1:${current.terminalPort}/terminal?token=${current.terminalToken}").build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send("""{"t":"probe"}""")
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (text.contains("\"probed\"")) {
                        answer.complete(text)
                        webSocket.close(1000, null)
                    }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    answer.complete(null)
                }
            },
        )
        val message = withTimeoutOrNull(15_000) { answer.await() }
        runCatching { socket.cancel() }
        runCatching { client.dispatcher.executorService.shutdown() }
        when {
            message == null -> TerminalCheck.Unavailable(StringsChat.TERMINAL_SERVICE_NO_ANSWER)
            else -> runCatching {
                val json = kotlinx.serialization.json.Json.parseToJsonElement(message).jsonObject
                if (json["ok"]?.jsonPrimitive?.content == "true") TerminalCheck.Ok
                else {
                    val reason = json["reason"]?.jsonPrimitive?.content.orEmpty()
                    TerminalCheck.Unavailable(
                        when {
                            reason == "guard" -> StringsChat.TERMINAL_GUARD_MISSING
                            reason.isBlank() -> StringsChat.TERMINAL_PHONE_UNSUPPORTED
                            else -> StringsChat.TERMINAL_PHONE_UNSUPPORTED_REASON.replace("{reason}", reason)
                        },
                    )
                }
            // 异常没带原因时写「null」，和原来字符串模板的写法一样。
            }.getOrElse { TerminalCheck.Unavailable(StringsChat.TERMINAL_SERVICE_UNREADABLE_ANSWER.replace("{reason}", it.message.toString())) }
        }
    }

    fun setTerminalEnabled(enabled: Boolean) {
        if (_terminalEnabled.value == enabled) return
        EnginePrefs.setTerminalEnabled(application, enabled)
        _terminalEnabled.value = enabled
        if (!enabled && projectTab.value == ProjectTab.Terminal) selectProjectTab(ProjectTab.Conversation)
        // 引擎那边按开关决定终端网关开不开终端，所以要重启引擎让新的开关生效。
        engine.restart()
    }

    fun setThemeMode(mode: ThemeMode) = uiPrefs.setTheme(mode)

    /** 点了 dock 上的一项。 */
    fun open(page: Page) {
        when (page) {
            Page.NewTask -> openNewTask()
            Page.Projects -> openProjects()
            Page.Workflows, Page.Plugins, Page.Settings, Page.Account -> _page.value = page
        }
    }

    /**
     * 去新建任务页。已经在这一页上、项目也没换过，就什么都不动（输入框里的草稿和预热好的会话都留着）。
     * 在项目列表的下拉里另选过别的项目的话，新任务建在那个项目里；否则照旧继承当前任务所在的项目。
     */
    fun openNewTask() {
        goToNewTask()
        _page.value = Page.NewTask
        returnPage = Page.NewTask
    }

    private fun currentTaskProjectId(): String? {
        val current = (store.view.value as? AppStore.View.Task)?.sessionId
        return store.tasks.value.firstOrNull { it.str("taskId") == current }?.str("projectId")
    }

    /** 把内容换成新建任务的草稿页（项目按下面的规矩定），停在哪个页面上由调用方决定。 */
    private fun goToNewTask() {
        val chosen = _listProjectId.value
        val target = store.newTaskTarget.value.projectId
        when {
            // 已经是新建任务的草稿页，项目也对得上：预热好的草稿会话留着不动。
            store.view.value is AppStore.View.NewTask && chosen == target -> Unit
            // 在项目列表的下拉里另选过项目：新任务建在那个项目里。
            chosen != null && chosen != currentTaskProjectId() && store.projects.value.any { it.str("id") == chosen } -> store.newTaskIn(chosen)
            // 否则照旧：继承当前任务所在的项目，不在任务里就沿用上次选的。
            else -> store.newTask()
        }
        _listProjectId.value = store.newTaskTarget.value.projectId
    }

    /** 在项目列表页上从任务回到任务列表（返回键，或者在这一页上再点一次 dock）。 */
    fun showProjectList() {
        _projectListShowing.value = true
        _projectTab.value = ProjectTab.Conversation
    }

    /**
     * 去项目列表页。打开着的任务所在的项目就是左边下拉里选中的项目，并且直接停在任务上；
     * 已经在这一页上再点一下 dock，回到任务列表。
     */
    fun openProjects() {
        if (_page.value == Page.Projects) {
            showProjectList()
            return
        }
        _page.value = Page.Projects
        returnPage = Page.Projects
    }

    /**
     * 系统返回键（各页面里的二级页都没接住的时候）：之前在项目列表页上看着一个任务就回到它，否则去新建任务页。
     * 已经该回到的那一页上（比如停在任务列表上），就去新建任务页，不让返回键按不动。
     */
    fun back() {
        val target = if (returnPage == Page.Projects && store.view.value is AppStore.View.Task) Page.Projects else Page.NewTask
        if (_page.value == target) goToNewTask() else _page.value = target
    }

    /** 在项目列表页上打开一个任务：「对话」标签页停在它上面，左边的下拉跟着换到它所在的项目。 */
    fun openTask(taskId: String, workspacePath: String, projectId: String?) {
        showTask(projectId)
        store.openTask(taskId, workspacePath, projectId)
    }

    /** 内容现在是一个打开的任务：项目列表页的「对话」标签页停在它上面。 */
    private fun showTask(projectId: String?) {
        _projectListShowing.value = false
        _projectTab.value = ProjectTab.Conversation
        projectId?.let { _listProjectId.value = it }
    }

    /**
     * 项目列表页左边的下拉选了一个项目：任务列表换成这个项目的，新任务也建在这个项目里
     * （和新建任务页输入框上方的项目选择对齐：那边选了这边也跟着换）。
     */
    fun selectListProject(projectId: String) {
        _listProjectId.value = projectId
        _projectListShowing.value = true
        store.selectNewTaskProject(projectId)
    }

    /** 新建任务页上换了项目（输入框上方那个）：项目列表页左边的下拉跟着换。 */
    fun onDraftProjectSelected(projectId: String) {
        _listProjectId.value = projectId
    }

    /** 新建工作区建好了（两个下拉里都有这一项）：新任务建在它里面，并回到新建任务页。 */
    fun onWorkspaceCreated(projectId: String) {
        _listProjectId.value = projectId
        _projectListShowing.value = true
        _page.value = Page.NewTask
        returnPage = Page.NewTask
    }

    private val _previewPath = MutableStateFlow<String?>(null)
    /** 预览面板正在看的文件的绝对路径；还没看过任何文件时是 null。 */
    val previewPath: StateFlow<String?> = _previewPath.asStateFlow()

    private val _recentPreviews = MutableStateFlow<List<String>>(emptyList())
    /** 最近在预览面板里看过的文件（新的在前，最多 8 个）。 */
    val recentPreviews: StateFlow<List<String>> = _recentPreviews.asStateFlow()

    private val usageCodingPlanIntent = MutableStateFlow(false)

    /** 剩余额度的「更多」：打开设置的使用统计，并且直接落在「个人套餐」那一页（上游 setPendingSettingsUsageCodingPlanIntent）。 */
    fun openUsageStats(codingPlan: Boolean) {
        usageCodingPlanIntent.value = codingPlan
        openSettings(SettingsSection.Usage)
    }

    /** 使用统计页进来时问一次：是不是要直接落在「个人套餐」；问过就清掉。 */
    fun consumeUsageCodingPlanIntent(): Boolean = usageCodingPlanIntent.value.also { usageCodingPlanIntent.value = false }

    /** 在内置浏览器里打开一个地址（预览面板的「用内置浏览器打开」用）。 */
    fun openInBrowser(url: String) = browser.load(url)

    /** 在「查看」面板里看一个文件（文件面板里点文件、对话里的文件改动摘要和产物卡片都走这里）。 */
    fun openPreview(path: String) {
        _recentPreviews.value = (listOf(path) + _recentPreviews.value).distinct().take(8)
        _previewPath.value = path
        openPanel(Panel.Viewer)
    }

    /** 「预览」「文件」两个标签页各自上一次看过的面板。 */
    private var lastPreviewPanel: Panel = Panel.Browser
    private var lastFilesPanel: Panel = Panel.Files

    /**
     * 某个标签页下现在该显示哪个面板：这个标签页下最近打开的那个，没有就是它默认的那个（浏览器 / 文件）。
     * 「预览」下正停着一面还开着的插件界面时还是它。
     */
    fun panelFor(tab: ProjectTab): Panel? = when (tab) {
        ProjectTab.Conversation -> null
        ProjectTab.Preview -> when {
            _panel.value == Panel.PluginUi && pluginUi.current() != null -> Panel.PluginUi
            else -> _panel.value?.takeIf { it.tab == tab && it != Panel.PluginUi } ?: lastPreviewPanel
        }
        ProjectTab.Files -> _panel.value?.takeIf { it.tab == tab } ?: lastFilesPanel
        ProjectTab.Terminal -> null
    }

    /**
     * 打开一个面板，并记住它是那个标签页下最近看过的。在项目列表页上就切到它所在的标签页；
     * 在别的页面上不换页（回到项目列表页再看得到）。只是换显示的内容：不动任务，也不动会话。
     *
     * 插件界面例外：它是模型正要干活的时候打开的（DeckCraft 其余的工具都要面板开着才动），所以直接把用户带到
     * 项目列表页的「预览」标签页上（P26 版也是这样，上游对这类全屏展示的工具也是自动展开）。它也不算「上一次看过的预览面板」。
     */
    fun openPanel(panel: Panel) {
        // 插件界面那一页要有开着的插件页面才切得过去。
        if (panel == Panel.PluginUi && pluginUi.current() == null) return
        _panel.value = panel
        when (panel.tab) {
            ProjectTab.Preview -> if (panel != Panel.PluginUi) lastPreviewPanel = panel
            ProjectTab.Files -> lastFilesPanel = panel
            ProjectTab.Conversation, ProjectTab.Terminal -> Unit
        }
        if (panel == Panel.PluginUi) {
            _projectListShowing.value = false
            _page.value = Page.Projects
            returnPage = Page.Projects
        }
        if (_page.value == Page.Projects) _projectTab.value = panel.tab
    }

    /** 点了项目列表页的一个标签页。 */
    fun selectProjectTab(tab: ProjectTab) {
        _projectTab.value = tab
        panelFor(tab)?.let { openPanel(it) }
    }

    /** 面板的关闭键：回到「对话」标签页。只是不看了，浏览器里打开的页面和任务都照常。 */
    fun closePanel() {
        _panel.value = null
        _projectTab.value = ProjectTab.Conversation
    }

    /** 打开设置页。[section] 不为空时先切到这个分区（比如没有可用模型时的「配置」按钮直奔模型设置）。 */
    fun openSettings(section: SettingsSection? = null) {
        if (section != null) selectSettingsSection(section)
        _page.value = Page.Settings
    }

    /** 在设置页里换一个分区（搜索结果跳转也走这里）。 */
    fun selectSettingsSection(section: SettingsSection) {
        prefs.edit().putString("settings-section", section.key).apply()
        _settingsSection.value = section
    }

    /** 市场页打开时要不要直接弹出「添加插件市场」（设置页「添加 ▾」菜单里的那一项是跳到市场页再弹）。 */
    private val _pluginStoreAddMarketplace = MutableStateFlow(false)
    val pluginStoreAddMarketplace: StateFlow<Boolean> = _pluginStoreAddMarketplace.asStateFlow()

    /** 打开插件市场页。[addMarketplace] 为 true 时进去就弹出「添加插件市场」。 */
    /** 侧栏的「工作流」页。 */
    fun openWorkflows() {
        _page.value = Page.Workflows
    }

    /**
     * 在某个项目里新建任务，并把一段话预填进输入框（不自动发送）：工作流页的「通过对话创建」「在对话里修订」用。
     * 输入框的草稿是各项目共用的，所以先把原来的内容换掉。
     */
    fun newTaskWithPrefill(projectId: String, text: String) {
        _listProjectId.value = projectId
        store.newTaskIn(projectId)
        closePanel()
        _page.value = Page.NewTask
        returnPage = Page.NewTask
        composers.scope(ComposerStore.DRAFT).draft.onValueChange(TextFieldValue(text, TextRange(text.length)))
    }

    /** 工作流在新会话里启动成功了：回到主界面并切到那个会话（启动卡在会话顶部，切过去它才活起来）。 */
    fun openWorkflowSession(sessionId: String, workspacePath: String, projectId: String?) {
        showTask(projectId)
        _page.value = Page.Projects
        returnPage = Page.Projects
        store.openTask(sessionId, workspacePath, projectId)
        store.refreshTasks()
    }

    fun openPluginStore(addMarketplace: Boolean = false) {
        _pluginStoreAddMarketplace.value = addMarketplace
        _page.value = Page.Plugins
    }

    fun consumePluginStoreAddMarketplace() {
        _pluginStoreAddMarketplace.value = false
    }

    /** 新建一个任务，把一个技能作为提及放进输入框——技能页的「新建技能」用（上游是新建会话并带上 initialPrompt）。 */
    fun newTaskWithMention(item: MentionItem) {
        _page.value = Page.NewTask
        returnPage = Page.NewTask
        store.newTask()
        _listProjectId.value = store.newTaskTarget.value.projectId
        val draft = composers.scope(ComposerStore.DRAFT).draft
        draft.anchor()
        draft.insertMention(item)
    }

    /**
     * 新建一个任务，输入框里先放进一个插件的提及、后面跟着一段示例提示词——插件市场页的「立即试用」用。
     * 只是预填，不自动发送（上游是新建会话并带上 initialPrompt 和 initialPromptMention）。
     */
    fun newTaskWithPluginTry(item: MentionItem, prompt: String) {
        _page.value = Page.NewTask
        returnPage = Page.NewTask
        store.newTask()
        _listProjectId.value = store.newTaskTarget.value.projectId
        val draft = composers.scope(ComposerStore.DRAFT).draft
        draft.anchor()
        draft.insertMention(item)
        val text = prompt.trim()
        if (text.isNotEmpty()) {
            // 提及后面已经带了一个空格，光标就在空格后面。
            val next = draft.text + text
            draft.onValueChange(TextFieldValue(next, TextRange(next.length)))
        }
    }

    /** 「+」号菜单里的「画板」：打开画板弹窗。 */
    fun openWhiteboard() {
        _whiteboardOpen.value = true
    }

    fun closeWhiteboard() {
        _whiteboardOpen.value = false
    }

    /** 当前输入框的作用域名（新建任务页是 draft，任务页是会话 ID）。 */
    fun activeComposerKey(): String = (store.view.value as? AppStore.View.Task)?.sessionId ?: ComposerStore.DRAFT

    fun acknowledgeYolo() {
        _yoloAcknowledged.value = true
    }

    fun dismissError(fingerprint: String) {
        // 只留最近二十条，免得越攒越多。
        _dismissedErrors.value = (_dismissedErrors.value + fingerprint).let { all -> all.drop((all.size - 20).coerceAtLeast(0)).toSet() }
    }

    // ── 密码箱（1.7.4）──────────────────────────────────────────────────────

    /** 重新读箱子状态和退避计数（进入设置页时调；不动箱子文件）。 */
    suspend fun vaultRefresh() = vaultSessions.refresh()

    /** 锁上设置页里的会话（离开密码箱页 / 点「锁定」时调）；close 在进程级后台串行执行器清零 VMK，主线程不阻塞。 */
    fun vaultLock() = vaultSessions.lock()

    /** 开启密码箱（输两遍 6 位数字密码一致之后才调）；建好后直接进入已解锁状态。 */
    suspend fun vaultCreate(pin: String): VaultActionResult<Unit> = vaultSessions.create(pin)

    /** 设置页里输 6 位密码解锁。 */
    suspend fun vaultUnlock(pin: String): VaultActionResult<Unit> = vaultSessions.unlock(pin)

    suspend fun vaultReveal(id: String): VaultActionResult<String> = vaultSessions.reveal(id)

    suspend fun vaultEntry(id: String): VaultActionResult<VaultItemPayload> = vaultSessions.entry(id)

    /** UI 里新增（[id] 为空）或修改（[id] 是原条目 id）一条。 */
    suspend fun vaultSave(id: String?, input: VaultPutInput): VaultActionResult<VaultItemMeta> = vaultSessions.save(id, input)

    suspend fun vaultDelete(id: String): VaultActionResult<Unit> = vaultSessions.delete(id)

    /** 桥发来的请求：把界面切到「设置 → 密码箱」并等用户在输入窗里输完 / 取消。 */
    private suspend fun requestVaultPin(request: VaultPromptRequest): VaultPinOutcome {
        val pending = PendingVaultPrompt(request, CompletableDeferred())
        withContext(Dispatchers.Main.immediate) {
            _vaultPrompt.value = pending
            _page.value = Page.Settings
            selectSettingsSection(SettingsSection.Vault)
            if (!_inForeground.value) {
                runCatching {
                    application.startActivity(
                        Intent(application, MainActivity::class.java)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
                    )
                }
            }
        }
        return try {
            pending.result.await()
        } finally {
            withContext(Dispatchers.Main.immediate) {
                if (_vaultPrompt.value === pending) _vaultPrompt.value = null
            }
        }
    }

    /** 输入窗的结果（密码只在界面进程里传给等待的桥，不发给引擎）。 */
    fun answerVaultPrompt(outcome: VaultPinOutcome) {
        val pending = _vaultPrompt.value ?: return
        if (pending.answer(outcome)) _vaultPrompt.value = null
    }

    override fun onCleared() {
        vaultBridgeServer.close()
        _vaultPrompt.value?.answer(VaultPinOutcome.Cancelled)
        _vaultPrompt.value = null
        vaultLock()
        terminal.destroy()
        connection.client?.close()
        engine.close()
        browser.destroy()
        pluginUi.destroy()
    }

    /** 界面现在是不是深色：设置里选的「跟随系统」看系统的夜间模式。 */
    private fun isDarkTheme(): Boolean = when (uiPrefs.theme.value) {
        ThemeMode.System ->
            (application.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        ThemeMode.Dark -> true
        ThemeMode.Light -> false
    }

    /**
     * 一面插件界面的标题：清单里这一面的名字（按语言取），没有就取插件的名字。读不到返回空，面板栏先用插件 id。
     * 上游 resolvePluginUiSurfaceTitle / resolvePluginDisplayName。
     */
    private suspend fun pluginUiTitle(target: PluginUiTarget): String? {
        val services = store.activeServices ?: return null
        val plugins = runCatching { services.listPlugins(target.workspacePath).objects("plugins") }.getOrNull() ?: return null
        val plugin = plugins.firstOrNull { it.str("id") == target.pluginId } ?: return null
        val surface = target.surfaceId?.let { id -> plugin.objects("uiSurfaces").firstOrNull { it.str("id") == id }?.get("title") }
        if (surface is JsonObject) return MentionSources.localizedText(null, surface)
        if (surface is JsonPrimitive) surface.contentOrNull?.let { return it }
        return MentionSources.localizedText(plugin.str("displayName"), plugin.sub("displayNameI18n")) ?: plugin.str("name") ?: target.pluginId
    }

    companion object {
        /** 两次补发 setFollowupMode 之间至少隔这么久。 */
        private const val FOLLOWUP_SYNC_INTERVAL_MS = 2_000L
    }
}
