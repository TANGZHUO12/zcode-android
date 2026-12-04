package com.tangzhuo.zcode.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject

/** 动态工作流的三种模式（上游 DYNAMIC_WORKFLOW_MODES）：关闭 / 通过命令启用 / 始终开启。 */
object DynamicWorkflowMode {
    const val DISABLED = "disabled"
    const val ON_DEMAND = "onDemand"
    const val ALWAYS_ON = "alwaysOn"

    val ALL = listOf(DISABLED, ON_DEMAND, ALWAYS_ON)

    fun normalize(value: String?): String? = value?.trim()?.takeIf { it in ALL }
}

/**
 * 动态工作流的灰度快照，以及「用户的选择」同步给智能体（上游 `store/dynamicWorkflowAvailabilityStore.ts`
 * 和 Root 里的 `useDynamicWorkflowAvailabilityLoader`、`useDynamicWorkflowUserModeSync`）。
 *
 * 服务端是唯一的决策者，这里只缓存它给的那一份。用户的选择存在设置里（`dynamicWorkflowMode`），是唯一的事实源：
 * 选择变了就告诉智能体（`syncDynamicWorkflowUserMode`），然后重读生效的模式。重读不强制重取远端配置——
 * 服务端「提供」的没变，而且它把远端配置缓存一小时，界面单独强制重取会让界面和智能体拿到的策略对不上。
 */
class DynamicWorkflowStore(private val scope: CoroutineScope) {
    private var services: ZCodeServices? = null
    private var observer: Job? = null
    private val syncMutex = Mutex()

    private val _config = MutableStateFlow<JsonObject?>(null)

    /** 快照：`{ mode, enabled, source, offeredMode, userMode? }`。还没读到、或者读取失败时是 null（设置页里那一行不显示）。 */
    val config: StateFlow<JsonObject?> = _config.asStateFlow()

    private val _syncing = MutableStateFlow(false)

    /** 正在把用户的选择同步给智能体。 */
    val syncing: StateFlow<Boolean> = _syncing.asStateFlow()

    fun bind(services: ZCodeServices, settings: StateFlow<JsonObject?>) {
        this.services = services
        _config.value = null
        scope.launch { reload() }
        observer?.cancel()
        observer = scope.launch {
            // 设置还没读到时不发任何值：读到的第一份只是基线，智能体启动时自己会读设置文件，不用告诉它。
            var hasBaseline = false
            var previous: String? = null
            settings.filterNotNull().map { it.str("dynamicWorkflowMode") }.distinctUntilChanged().collect { mode ->
                val changed = hasBaseline && previous != mode
                hasBaseline = true
                previous = mode
                if (changed) syncUserMode(mode)
            }
        }
    }

    fun unbind() {
        services = null
        observer?.cancel()
        observer = null
        _config.value = null
    }

    /** 重读生效的模式（不强制重取远端配置）。读不到就当作没有快照。 */
    private suspend fun reload() {
        val s = services ?: return
        _config.value = try {
            s.dynamicWorkflowClientConfig()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "read dynamic workflow config failed", error)
            null
        }
    }

    /** 多次变化串行处理：上一轮「同步 → 重读」做完才开始下一轮，慢的那一轮不会盖掉新的结果。 */
    private suspend fun syncUserMode(mode: String?) {
        val s = services ?: return
        _syncing.value = true
        try {
            syncMutex.withLock {
                try {
                    s.syncDynamicWorkflowUserMode(mode)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    Log.w(TAG, "sync dynamic workflow user mode failed", error)
                }
                // 同步失败也重读：生效的模式以服务端算出来的为准。
                reload()
            }
        } finally {
            _syncing.value = false
        }
    }

    companion object {
        private const val TAG = "DynamicWorkflow"
    }
}
