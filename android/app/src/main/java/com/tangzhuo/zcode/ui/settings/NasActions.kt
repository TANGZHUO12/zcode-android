package com.tangzhuo.zcode.ui.settings

import androidx.lifecycle.viewModelScope
import com.tangzhuo.zcode.data.NasPrefs
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.isAppNasMcp
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.suspendCancellableCoroutine

/** 可独立单测的应用级串行调度：超时只计执行时间，调用方离开页面不取消内部事务。 */
internal class NasOperationDispatcher(
    private val scope: CoroutineScope,
    private val timeoutMs: Long = 45_000L,
    private val repair: suspend () -> Unit = {},
    private val onRepairFailure: (Throwable) -> Unit = {},
) {
    private val _busy = MutableStateFlow(0)
    val busy: StateFlow<Int> = _busy.asStateFlow()

    suspend fun <T> submit(repairOnFailure: Boolean = true, action: suspend () -> T): T = suspendCancellableCoroutine { continuation ->
        if (!scope.isActive) {
            continuation.resumeWith(Result.failure(CancellationException("NAS operation scope cancelled")))
            return@suspendCancellableCoroutine
        }
        scope.launch {
            _busy.update { it + 1 }
            val result = try {
                Result.success(mutex.withLock { withTimeout(timeoutMs) { action() } })
            } catch (timeout: TimeoutCancellationException) {
                // 超时是普通执行失败：要唤醒调用方并进入既有失败/repair 分支，不能冒充协程取消静默结束。
                Result.failure(timeout)
            } catch (cancelled: CancellationException) {
                // 事务内部取消也要先唤醒等待结果的调用方，再把取消传给作用域；否则 suspendCancellableCoroutine 永远挂着。
                if (continuation.isActive) continuation.resumeWith(Result.failure(cancelled))
                throw cancelled
            } catch (error: Throwable) {
                Result.failure(error)
            } finally {
                _busy.update { it - 1 }
            }
            if (result.isFailure && repairOnFailure) {
                scope.launch {
                    runCatching { submit(repairOnFailure = false) { repair() } }
                        .onFailure { onRepairFailure(it) }
                }
            }
            if (continuation.isActive) continuation.resumeWith(result)
        }
    }

    private val mutex = Mutex()
}

/** [NasActions] 用到的配对偏好边界；生产桥接 [NasPrefs]，键名与写入顺序保持不变，纯 JVM 测试用内存实现。 */
internal interface NasActionPrefs {
    val paired: Boolean
    var base: String
    var token: String
    var name: String
    var mode: String
    var enabled: Boolean
    fun forget()
}

private class NasPrefsBridge(private val prefs: NasPrefs) : NasActionPrefs {
    override val paired: Boolean get() = prefs.paired
    override var base: String
        get() = prefs.base
        set(value) { prefs.base = value }
    override var token: String
        get() = prefs.token
        set(value) { prefs.token = value }
    override var name: String
        get() = prefs.name
        set(value) { prefs.name = value }
    override var mode: String
        get() = prefs.mode
        set(value) { prefs.mode = value }
    override var enabled: Boolean
        get() = prefs.enabled
        set(value) { prefs.enabled = value }
    override fun forget() = prefs.forget()
}

/** [NasActions] 用到的引擎、列表刷新与 MCP 表单依赖；ready 检查、超时、repair 与 refresh 规则与原来完全一致。 */
internal interface NasActionBackend {
    val scope: CoroutineScope
    suspend fun syncNas(active: Boolean, expected: JsonObject?, next: JsonObject?): JsonObject
    fun refreshStores()
    fun notifyRepairFailure()
    suspend fun loadUserNasMcp(): JsonObject?
    suspend fun upsertMcp(name: String, config: JsonObject, projectPath: String?, enabled: Boolean)
}

private class AppModelNasActionBackend(private val model: AppModel) : NasActionBackend {
    override val scope: CoroutineScope get() = model.viewModelScope

    override suspend fun syncNas(active: Boolean, expected: JsonObject?, next: JsonObject?): JsonObject {
        val ready = model.engine.state.value as? EngineState.Ready
        if (ready == null || ready.cliPort <= 0 || ready.cliAdminToken.isBlank()) throw IllegalStateException(StringsSettings.MCP_NOT_READY)
        return model.cli.syncNasState(ready.cliPort, ready.cliAdminToken, active, expected, next)
    }

    override fun refreshStores() {
        model.viewModelScope.launch {
            runCatching {
                model.skills.refresh()
                model.mcp.refresh()
            }.onFailure { model.store.notify(Notice.Message(StringsSettings.NAS_REPAIR_FAILED)) }
        }
    }

    override fun notifyRepairFailure() {
        model.store.notify(Notice.Message(StringsSettings.NAS_REPAIR_FAILED))
    }

    override suspend fun loadUserNasMcp(): JsonObject? {
        val services = model.store.activeServices ?: throw IllegalStateException(StringsSettings.MCP_NOT_READY)
        return services.loadMcpServers(null).objects("servers").firstOrNull { it.str("name") == NasPrefs.MCP_NAME }
    }

    override suspend fun upsertMcp(name: String, config: JsonObject, projectPath: String?, enabled: Boolean) {
        model.mcp.upsert(name, config, projectPath, enabled)
    }
}

/** NAS 页与 MCP 页共用的应用级事务入口：离开一个设置页不会取消已提交的引擎事务。 */
internal class NasActions(
    private val backend: NasActionBackend,
    private val store: NasActionPrefs,
) {
    constructor(model: AppModel, prefs: NasPrefs) : this(AppModelNasActionBackend(model), NasPrefsBridge(prefs))

    private val dispatcher = NasOperationDispatcher(
        scope = backend.scope,
        repair = { reconcileNow() },
        onRepairFailure = { backend.notifyRepairFailure() },
    )
    val busy: StateFlow<Int> = dispatcher.busy

    fun expectedMcp(): JsonObject? = if (store.paired) NasPrefs.mcpConfig(store.base, store.token, store.mode) else null

    /** 真正执行都在 viewModelScope；调用它的 Compose scope 被取消时，只丢弃回调，不取消引擎事务。 */
    private suspend fun <T> submit(repairOnFailure: Boolean = true, action: suspend () -> T): T =
        dispatcher.submit(repairOnFailure = repairOnFailure, action = action)

    /** 引擎事务结果与后置刷新分开：提交成功后刷新失败不得回滚已经生效的开关。 */
    private suspend fun sync(active: Boolean, expected: JsonObject?, next: JsonObject? = expected): JsonObject =
        backend.syncNas(active, expected, next)

    private fun refreshStores() {
        backend.refreshStores()
    }

    suspend fun setEnabled(next: Boolean): JsonObject = submit {
        if (!store.paired) throw IllegalStateException(StringsSettings.MCP_NOT_READY)
        val expected = expectedMcp()!!
        val result = sync(next, expected)
        if (!next && result.sub("mcp")?.bool("keptManual") == true) {
            // 与 forget 同一口径：服务端没确认删掉目标 nas MCP 时，不得把本地总开关写成关。
            throw IllegalStateException(StringsSettings.NAS_MCP_CONFLICT)
        }
        store.enabled = next
        refreshStores()
        result
    }

    suspend fun setMode(next: String): JsonObject? = submit {
        if (!store.paired || !store.enabled) {
            store.mode = next
            return@submit null
        }
        val expected = expectedMcp()!!
        val desired = NasPrefs.mcpConfig(store.base, store.token, next)
        sync(active = true, expected = expected, next = desired).also {
            store.mode = next
            refreshStores()
        }
    }

    suspend fun pair(base: String, token: String, mode: String, hostName: String): JsonObject = submit {
        val root = base.trimEnd('/')
        val config = NasPrefs.mcpConfig(root, token, mode)
        // 所有权判据必须是当前旧配对；新配置只作为 next，不能拿它去认领现有条目。
        sync(active = true, expected = expectedMcp(), next = config).also {
            store.base = root
            store.token = token
            store.mode = mode
            store.name = hostName.ifBlank { root.substringAfter("://").substringBefore(':') }
            store.enabled = true
            refreshStores()
        }
    }

    suspend fun forget(): JsonObject = submit(repairOnFailure = false) {
        val expected = expectedMcp()
        val result = sync(active = false, expected = expected)
        val mcp = result.sub("mcp")
        if (mcp?.bool("keptManual") == true) {
            // 服务端没确认删掉目标条目时绝不清钥匙，避免留下带旧 token 的半残配置。
            throw IllegalStateException(StringsSettings.NAS_MCP_CONFLICT)
        }
        store.forget()
        refreshStores()
        result
    }

    /** MCP 表单保存也走同一互斥与所有权检查；新建同名不能覆盖 App 当前配对。 */
    suspend fun saveMcp(name: String, config: JsonObject, projectPath: String?, enabled: Boolean) = submit {
        val expected = expectedMcp()
        val existing = if (name == NasPrefs.MCP_NAME && projectPath == null) backend.loadUserNasMcp() else null
        if (existing != null && isAppNasMcp(existing, expected)) {
            val comparable = JsonObject(config.filterKeys { it != "enabled" && it != "enable" })
            if (comparable != expected) throw IllegalStateException(StringsSettings.NAS_EDIT_IN_SETTINGS)
            // 表单保存只修内容，不改变总开关；启停仍只由行上的开关负责。
            if (store.enabled) {
                sync(active = true, expected = expected)
                refreshStores()
            } else JsonObject(emptyMap())
        } else {
            backend.upsertMcp(name, config, projectPath, enabled)
        }
    }

    suspend fun reconcile() = submit(repairOnFailure = false) { reconcileNow() }

    private suspend fun reconcileNow(): JsonObject {
        val expected = expectedMcp()
        return sync(active = expected != null && store.enabled, expected = expected)
    }

}
