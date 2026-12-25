package com.tangzhuo.zcode.notify

import android.content.Context
import android.os.IBinder
import android.os.Process
import android.util.Log
import com.tangzhuo.zcode.BuildConfig
import com.tangzhuo.zcode.data.Channels
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.TopicFeed
import com.tangzhuo.zcode.data.ZCodeServices
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strOrNull
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.engine.EnginePaths
import com.tangzhuo.zcode.rpc.OkHttpRpcTransport
import com.tangzhuo.zcode.rpc.RpcClient
import com.tangzhuo.zcode.rpc.RpcException
import com.tangzhuo.zcode.rpc.ZCodeConnection
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.Proxy
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal data class NotificationUiState(
    val taskNotifications: Boolean,
    val notificationSound: Boolean,
    val inForeground: Boolean,
    val activeSessionId: String?,
    val activeWorkspacePath: String?,
)

/**
 * :engine 进程里的任务通知控制器。只读订阅本进程 Node server；不写工作区、不拉起休眠 runtime、不改进程回收。
 * 任务完成看所有工作区的 sessions-index；交互只看 UI 当前绑定的同一个会话，UI 死亡立即退订。
 */
internal class EngineTaskNotifier(private val context: Context) {
    private val executor = Executors.newSingleThreadExecutor { task -> Thread(task, "engine-task-notices").apply { isDaemon = true } }
    private val dispatcher = executor.asCoroutineDispatcher()
    private val scope = CoroutineScope(
        SupervisorJob() + dispatcher + CoroutineExceptionHandler { _, error ->
            Log.w(TAG, "notification coroutine failed: ${error.javaClass.simpleName}")
        },
    )
    private val state = EngineNotificationState()
    private val sender = TaskNotificationSender(context)
    private val http = OkHttpClient.Builder()
        .proxy(Proxy.NO_PROXY)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()
    private val refreshMutex = Mutex()
    private val feeds = LinkedHashMap<String, WorkspaceFeed>()
    private val availableWorkspaces = HashSet<String>()
    @Volatile private var client: RpcClient? = null
    private var services: ZCodeServices? = null
    private var activeConversation: ActiveConversationFeed? = null
    private val conversationFailures = HashMap<String, Int>()
    private val conversationRetryAt = HashMap<String, Long>()
    private var conversationRetryJob: Job? = null
    @Volatile private var running = false
    private val closed = java.util.concurrent.atomic.AtomicBoolean(false)
    private var uiState = NotificationUiState(true, true, true, null, null)

    private val binderLock = Any()
    private var uiBinder: IBinder? = null
    @Volatile private var uiDeathObserved = false
    private val deathRecipient = IBinder.DeathRecipient {
        synchronized(binderLock) {
            uiBinder = null
            uiDeathObserved = true
        }
        // Binder 线程只投递一个轻量状态：UI 已死，不可能仍在前台；交互订阅立即撤掉，完成通知继续。
        // uiState 也在消费线程里读取，避免跨线程读到半更新的状态。
        runCatching {
            scope.launch {
                if (!closed.get()) applyUiState(uiState.copy(inForeground = false, activeSessionId = null, activeWorkspacePath = null))
            }
        }
    }

    /** 投递到通知自己的单线程 scope 启动；外部线程（服务主线程 / 安装线程）不直接改 feeds 或起订阅。 */
    fun start() {
        if (closed.get() || !scope.isActive) return
        runCatching {
            scope.launch {
                if (closed.get() || running || !scope.isActive) return@launch
                running = true
                maintain()
            }
        }.onFailure { Log.w(TAG, "failed to schedule notifier start", it) }
    }

    fun syncUiState(next: NotificationUiState, binder: IBinder?) {
        if (closed.get() || !scope.isActive) return
        runCatching {
            scope.launch {
                if (closed.get()) return@launch
                attachBinder(binder)
                applyUiState(next)
            }
        }.onFailure { Log.w(TAG, "failed to schedule notifier state sync", it) }
    }

    private fun attachBinder(binder: IBinder?) {
        if (binder == null) return
        synchronized(binderLock) {
            if (uiBinder === binder && binder.isBinderAlive) return
            runCatching { uiBinder?.unlinkToDeath(deathRecipient, 0) }
            uiBinder = binder
            val linked = runCatching { binder.linkToDeath(deathRecipient, 0) }.isSuccess
            if (linked) {
                // 新 UI 进程 / 新 ViewModel 的有效绑定明确解除旧死亡标记。
                uiDeathObserved = false
            } else {
                uiBinder = null
                uiDeathObserved = true
                deathRecipient.binderDied()
            }
        }
    }

    private fun applyUiState(next: NotificationUiState) {
        try {
            val bound = synchronized(binderLock) { uiBinder }
            val dead = uiDeathObserved || (bound != null && !bound.isBinderAlive)
            val effective = if (dead) next.copy(inForeground = false, activeSessionId = null, activeWorkspacePath = null) else next
            uiState = effective
            state.syncUiState(effective.taskNotifications, effective.inForeground, effective.activeSessionId, effective.notificationSound)
            updateActiveConversation()
        } catch (error: Throwable) {
            Log.w(TAG, "cannot apply notification UI state: ${error.javaClass.simpleName}")
        }
    }

    private suspend fun maintain() {
        var attempt = 0
        while (scope.isActive && running) {
            val status = readStatus()
            if (status == null) {
                attempt = 0
                delay(500)
                continue
            }
            attempt++
            try {
                val connected = connect(status)
                client = connected
                val services = ZCodeServices(connected, BuildConfig.VERSION_NAME)
                services.handshake()
                this.services = services
                // 已连上并完成握手：之后断线按首次重连处理，不把历史失败永久累积成 15 秒。
                attempt = 0
                runConnected(connected, services)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "notification connection attempt $attempt failed: ${error.javaClass.simpleName}")
            } finally {
                runCatching { closeConnection() }.onFailure { Log.w(TAG, "notification cleanup failed: ${it.javaClass.simpleName}") }
            }
            delay(if (attempt <= 1) 1_000L else minOf(1_000L shl (attempt - 1).coerceAtMost(4), 15_000L))
        }
    }

    private suspend fun runConnected(rpc: RpcClient, services: ZCodeServices) {
        runCatching { refreshWorkspaces(services) }
            .onFailure { Log.w(TAG, "initial workspace read failed: ${it.javaClass.simpleName}") }
        updateActiveConversation()
        val lifecycle = scope.launch {
            rpc.events(Channels.ZCodeAgent, "onAgentRuntimeLifecycle").collect { raw ->
                try {
                    val event = raw as? JsonObject ?: return@collect
                    val workspace = event.str("workspacePath") ?: return@collect
                    when (event.str("state")) {
                        "available" -> {
                            runCatching { refreshWorkspaces(services) }
                            feeds[workspace]?.restartNow()
                        }
                        "unavailable" -> onWorkspaceUnavailable(workspace)
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Throwable) {
                    Log.w(TAG, "runtime lifecycle event ignored: ${error.javaClass.simpleName}")
                }
            }
        }
        val periodic = scope.launch {
            while (isActive) {
                delay(15_000)
                try {
                    runCatching { refreshWorkspaces(services) }
                    feeds.values.forEach { it.restartIfNeeded() }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Throwable) {
                    Log.w(TAG, "notification periodic recovery failed: ${error.javaClass.simpleName}")
                }
            }
        }
        try {
            rpc.terminated.await()
        } finally {
            lifecycle.cancel()
            periodic.cancel()
        }
    }

    private suspend fun refreshWorkspaces(services: ZCodeServices) {
        refreshMutex.withLock {
            val wanted = services.readTree().objects("tasks").mapNotNull { it.str("workspacePath")?.takeIf(String::isNotBlank) }.toMutableSet()
            uiState.activeWorkspacePath?.let { wanted += it }
            for (stale in feeds.keys - wanted) {
                feeds.remove(stale)?.close()
                availableWorkspaces.remove(stale)
                state.clearWorkspace(stale)
            }
            for (workspace in wanted) feeds.getOrPut(workspace) {
                WorkspaceFeed(
                    workspace,
                    scope,
                    state,
                    services,
                    ::show,
                    onAvailable = { onWorkspaceAvailable(workspace) },
                    onUnavailable = { onWorkspaceUnavailable(workspace) },
                ).also { it.start() }
            }
        }
    }

    private fun onWorkspaceAvailable(workspace: String) {
        availableWorkspaces += workspace
        updateActiveConversation()
    }

    private fun onWorkspaceUnavailable(workspace: String) {
        availableWorkspaces.remove(workspace)
        clearConversationRetry(workspace)
        feeds[workspace]?.markUnavailable()
        if (activeConversation?.workspacePath == workspace) {
            // runtime 已没了：关闭交互订阅并等待 sessions-index 的可用快照，不在此处重新拉起它。
            activeConversation?.close()
            activeConversation = null
        }
    }

    private fun onActiveConversationFailed(workspace: String, failedFeed: ActiveConversationFeed) {
        if (activeConversation !== failedFeed) return
        activeConversation = null
        // 只退避审批订阅自己；绝不停掉健康的 sessions-index，也不把 runtime 标成不可用。
        val count = (conversationFailures[workspace] ?: 0) + 1
        conversationFailures[workspace] = count
        val delayMs = minOf(5_000L shl (count - 1).coerceAtMost(3), 30_000L)
        conversationRetryAt[workspace] = System.currentTimeMillis() + delayMs
        scheduleConversationRetry(workspace)
    }

    private fun scheduleConversationRetry(workspace: String) {
        if (conversationRetryJob?.isActive == true) return
        val at = conversationRetryAt[workspace] ?: return
        conversationRetryJob = scope.launch {
            try {
                delay((at - System.currentTimeMillis()).coerceAtLeast(0))
                if (uiState.activeWorkspacePath == workspace && workspace in availableWorkspaces) {
                    conversationRetryAt.remove(workspace)
                    updateActiveConversation()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                Log.w(TAG, "conversation retry failed: ${error.javaClass.simpleName}")
            }
        }
    }

    private fun clearConversationRetry(workspace: String) {
        conversationRetryAt.remove(workspace)
        conversationFailures.remove(workspace)
        conversationRetryJob?.cancel()
        conversationRetryJob = null
    }

    private fun clearConversationRetries() {
        conversationRetryAt.clear()
        conversationFailures.clear()
        conversationRetryJob?.cancel()
        conversationRetryJob = null
    }

    private fun updateActiveConversation() {
        val id = uiState.activeSessionId
        val workspace = uiState.activeWorkspacePath
        val currentServices = services
        if (id == null || workspace == null || currentServices == null || workspace !in availableWorkspaces) {
            activeConversation?.close()
            activeConversation = null
            clearConversationRetries()
            return
        }
        val current = activeConversation
        if (current != null && current.sessionId == id && current.workspacePath == workspace) return
        if (current != null) {
            current.close()
            activeConversation = null
            clearConversationRetries()
        }
        val nextAttempt = conversationRetryAt[workspace]
        if (nextAttempt != null && System.currentTimeMillis() < nextAttempt) {
            scheduleConversationRetry(workspace)
            return
        }
        conversationRetryAt.remove(workspace)
        activeConversation = ActiveConversationFeed(
            id,
            workspace,
            scope,
            state,
            currentServices,
            ::show,
            onFailed = { failed -> onActiveConversationFailed(workspace, failed) },
            onUnavailable = { unavailableFeed ->
                if (activeConversation === unavailableFeed) {
                    activeConversation = null
                    // 目标会话当前冷 / runtime 刚退出：不挂定时重试、不标工作区不可用；等 sessions-index 新帧或 UI 状态变化再按 existing-only 尝试。
                    conversationRetryAt.remove(workspace)
                    conversationFailures.remove(workspace)
                }
            },
            onResolved = { interactions -> interactions.forEach { sender.cancel("interaction:$id:$it") } },
        ).also { it.start() }
    }

    private fun show(notice: TaskNotice) {
        sender.show(notice, state.notificationSound)
    }

    private fun closeConnection() {
        runCatching { activeConversation?.close() }
        activeConversation = null
        feeds.values.forEach { runCatching { it.close() } }
        feeds.clear()
        availableWorkspaces.clear()
        clearConversationRetries()
        runCatching { client?.close() }
        client = null
        services = null
    }

    /** 统一幂等关闭：重复调用只执行一次；任何一步异常都不向外抛，绝不连累引擎进程。 */
    fun close() {
        if (!closed.compareAndSet(false, true)) return
        running = false
        runCatching { client?.close() }
        client = null
        synchronized(binderLock) {
            runCatching { uiBinder?.unlinkToDeath(deathRecipient, 0) }
            uiBinder = null
        }
        runCatching { scope.cancel() }
        runCatching { executor.shutdown() }
        runCatching { http.dispatcher.executorService.shutdown() }
        runCatching { http.connectionPool.evictAll() }
    }

    private fun readStatus(): Status? {
        return runCatching {
            val json = Json.parseToJsonElement(EnginePaths.statusFile(context).readText()).jsonObject
            val host = json.str("host")
            val port = json.long("port")?.toInt()
            if (json.long("pid")?.toLong() != Process.myPid().toLong() || host != "127.0.0.1" || port == null || port <= 0) return@runCatching null
            Status(host, port.toInt(), json.str("token")?.takeIf(String::isNotBlank) ?: return@runCatching null)
        }.getOrNull()
    }

    private suspend fun connect(status: Status): RpcClient {
        val capability = withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url("http://${status.host}:${status.port}/api/rpc-host-capability")
                .header("Authorization", "Bearer ${status.token}")
                .post(ByteArray(0).toRequestBody("application/json".toMediaType()))
                .build()
            http.newCall(request).execute().use { response ->
                if (!response.isSuccessful) throw RpcException("CapabilityRequestFailed", "HTTP ${response.code}")
                Json.parseToJsonElement(response.body?.string().orEmpty()).jsonObject["capability"]?.jsonPrimitive?.content
                    ?: throw RpcException("CapabilityRequestFailed", "no capability")
            }
        }
        val request = Request.Builder()
            .url("ws://${status.host}:${status.port}/ws/host")
            .header("Authorization", "Bearer ${status.token}")
            .header(ZCodeConnection.HOST_CAPABILITY_HEADER, capability)
            .build()
        val rpc = RpcClient(OkHttpRpcTransport(http, request), scope)
        try {
            withTimeout(15_000) { rpc.awaitReady() }
        } catch (error: Throwable) {
            runCatching { rpc.close() }
            throw error
        }
        return rpc
    }

    private data class Status(val host: String, val port: Int, val token: String)

    companion object {
        private const val TAG = "EngineTaskNotifier"
    }
}

/** 一个工作区的只读 sessions-index 订阅。重连保留通知基线，重订阅和退订均 existing-only。 */
private class WorkspaceFeed(
    private val workspace: String,
    private val scope: CoroutineScope,
    private val state: EngineNotificationState,
    private val services: ZCodeServices,
    private val show: (TaskNotice) -> Unit,
    private val onAvailable: () -> Unit,
    private val onUnavailable: () -> Unit,
) {
    private val feed = TopicFeed(
        "sessions-index/$workspace",
        scope,
        ::apply,
        onFailed = { scheduleRestart() },
        onSubscriptionLost = { scheduleRestart() },
    )
    private var plan: TopicFeed.Plan? = null
    private var failed = false
    private var closed = false
    private var retry = 0
    private var restartJob: Job? = null

    fun start() {
        if (closed) return
        plan = plan()
        failed = false
        feed.start(plan!!)
    }

    fun restartIfNeeded() {
        if (failed) scheduleRestart()
    }

    fun restartNow() {
        // available 也可能只是首次 subscribe 的启动通知；健康或 Subscribing 的 feed 绝不能被重开。
        if (closed || !failed) return
        retry = 0
        restart()
    }

    fun markUnavailable() {
        failed = true
        restartJob?.cancel()
        restartJob = null
        feed.close(plan)
    }

    private fun scheduleRestart() {
        if (closed) return
        failed = true
        onUnavailable()
        if (restartJob?.isActive == true) return
        val wait = minOf(2_000L shl retry.coerceAtMost(4), 15_000L)
        retry++
        restartJob = scope.launch {
            try {
                delay(wait)
                restart()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                logFeedError("workspace restart", error)
            }
        }
    }

    private fun restart() {
        if (closed) return
        restartJob?.cancel()
        restartJob = null
        feed.close(plan)
        start()
    }

    fun close() {
        closed = true
        restartJob?.cancel()
        restartJob = null
        feed.close(plan)
    }

    private fun plan() = TopicFeed.Plan(
        wire = services.sessionsIndexFrames(workspace),
        subscribe = { services.rpc.call(Channels.ZCodeAgent, "subscribeSessionsIndexV4", jsonObj("workspacePath" to workspace, "runtimePolicy" to "existing-only")).objectAck() },
        resync = { id, base, force ->
            (services.rpc.call(Channels.ZCodeAgent, "resyncSessionsIndexV4", jsonObj(
                "workspacePath" to workspace, "subscriptionId" to id, "base" to (base ?: JsonNull),
                "forceSnapshot" to if (force) JsonPrimitive(true) else null, "runtimePolicy" to "existing-only",
            )) as? JsonObject)?.sub("ack")?.str("mode") ?: "snapshot"
        },
        unsubscribe = { id ->
            services.rpc.call(Channels.ZCodeAgent, "unsubscribeSessionsIndexV4", jsonObj("workspacePath" to workspace, "subscriptionId" to id, "runtimePolicy" to "existing-only"))
        },
    )

    private fun apply(frame: com.tangzhuo.zcode.data.TopicFrame) {
        try {
            val payload = frame.payload
            val notices = when (payload.str("kind")) {
                TopicFeed.KIND_SNAPSHOT -> payload.sub("snapshot")?.let { state.onSessionsSnapshot(workspace, it.objects("sessions")) }.orEmpty()
                TopicFeed.KIND_DELTAS -> state.onSessionsDeltas(workspace, payload.objects("deltas"))
                else -> emptyList()
            }
            notices.forEach(show)
            retry = 0
            failed = false
            onAvailable()
        } catch (error: Throwable) {
            logFeedError("workspace frame", error)
        }
    }
}

/** 当前 UI 会话的完整 pendingInteractions；其它会话一律不订。 */
internal class ActiveConversationFeed(
    val sessionId: String,
    val workspacePath: String,
    scope: CoroutineScope,
    private val state: EngineNotificationState,
    private val services: ZCodeServices,
    private val show: (TaskNotice) -> Unit,
    private val onFailed: (ActiveConversationFeed) -> Unit,
    private val onResolved: (Set<String>) -> Unit,
    private val onUnavailable: (ActiveConversationFeed) -> Unit = {},
) {
    private val feed = TopicFeed(
        "conversation/$sessionId",
        scope,
        ::apply,
        onFailed = { fail() },
        onSubscriptionLost = { fail() },
        log = { message -> runCatching { Log.w("EngineTaskNotifier", message) } },
    )
    private var plan: TopicFeed.Plan? = null
    private var closed = false
    private var unavailableFailure = false
    private var pending = emptyList<JsonObject>()
    private var title: String? = null
    private val notifiedInteractions = linkedSetOf<String>()

    fun start() {
        if (closed) return
        plan = plan()
        feed.start(plan!!)
    }

    private fun fail() {
        if (closed) return
        val wasUnavailable = unavailableFailure
        close()
        // unavailable 只退出现有订阅等下次可用证明；其余异常沿用 onFailed 的退避恢复入口。
        if (wasUnavailable) onUnavailable(this) else onFailed(this)
    }

    fun close() {
        if (closed) return
        // 切任务、UI 死亡或连接关闭后，旧的审批通知不能继续留在通知栏。
        if (notifiedInteractions.isNotEmpty()) {
            onResolved(notifiedInteractions.toSet())
            notifiedInteractions.clear()
        }
        closed = true
        feed.close(plan)
    }

    internal fun plan() = TopicFeed.Plan(
        wire = services.conversationFrames(workspacePath),
        subscribe = {
            try {
                services.rpc.call(Channels.ZCodeAgent, "subscribeConversationV4", jsonObj(
                    "workspacePath" to workspacePath, "sessionId" to sessionId, "runtimePolicy" to "existing-only",
                )).objectAck()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if ((error as? RpcException)?.code.strOrNull() == RUNTIME_UNAVAILABLE_CODE) {
                    unavailableFailure = true
                }
                throw error
            }
        },
        resync = { id, base, force ->
            (services.rpc.call(Channels.ZCodeAgent, "resyncConversationV4", jsonObj(
                "workspacePath" to workspacePath, "sessionId" to sessionId, "subscriptionId" to id,
                "base" to (base ?: JsonNull), "forceSnapshot" to if (force) JsonPrimitive(true) else null,
                "runtimePolicy" to "existing-only",
            )) as? JsonObject)?.sub("ack")?.str("mode") ?: "snapshot"
        },
        unsubscribe = { id ->
            services.rpc.call(Channels.ZCodeAgent, "unsubscribeConversationV4", jsonObj(
                "workspacePath" to workspacePath, "subscriptionId" to id, "runtimePolicy" to "existing-only",
            ))
        },
    )

    private fun apply(frame: com.tangzhuo.zcode.data.TopicFrame) {
        try {
            val previousIds = pending.mapNotNull { it.str("interactionId") }.toSet()
            val payload = frame.payload
            val notices = when (payload.str("kind")) {
                TopicFeed.KIND_SNAPSHOT -> payload.sub("snapshot")?.let { snapshot ->
                    pending = snapshot.objects("pendingInteractions")
                    title = snapshot.sub("meta")?.str("title")
                    state.onPendingInteractions(sessionId, pending, title)
                }.orEmpty()
                TopicFeed.KIND_DELTAS -> {
                    var changed = false
                    for (delta in payload.objects("deltas")) {
                        if (delta.str("op") != "state.updated") continue
                        val patch = delta.sub("patch") ?: continue
                        if (patch.containsKey("pendingInteractions")) {
                            pending = patch.objects("pendingInteractions")
                            changed = true
                        }
                        if (patch.containsKey("meta")) {
                            title = patch.sub("meta")?.str("title")
                            changed = true
                        }
                    }
                    if (changed) state.onPendingInteractions(sessionId, pending, title) else emptyList()
                }
                else -> emptyList()
            }
            val prefix = "interaction:$sessionId:"
            notifiedInteractions += notices.mapNotNull { it.key.takeIf { key -> key.startsWith(prefix) }?.removePrefix(prefix) }
            val resolved = previousIds - pending.mapNotNull { it.str("interactionId") }.toSet()
            val cancelled = resolved.intersect(notifiedInteractions)
            if (cancelled.isNotEmpty()) {
                notifiedInteractions.removeAll(cancelled)
                onResolved(cancelled)
            }
            notices.forEach(show)
        } catch (error: Throwable) {
            logFeedError("conversation frame", error)
        }
    }
}

private const val RUNTIME_UNAVAILABLE_CODE = "ZCODE_AGENT_RUNTIME_UNAVAILABLE"

private fun Any?.objectAck(): String = (this as? JsonObject)?.sub("ack")?.str("subscriptionId").orEmpty()

private fun logFeedError(where: String, error: Throwable) {
    runCatching { Log.w("EngineTaskNotifier", "$where failed: ${error.javaClass.simpleName}") }
}
