package com.tangzhuo.zcode.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** 套餐权益的一次读取。[snapshot] 是服务端的快照（没读到是 null）；[fetchedAt] 是最近一次读成功的时刻。 */
data class EntitlementState(
    val snapshot: JsonObject? = null,
    val loading: Boolean = false,
    /** 最近一次刷新失败了（已有快照时旧快照保留着，只是标出来）。 */
    val failed: Boolean = false,
    val fetchedAt: Long = 0L,
)

/**
 * 模型与服务商设置（上游 `IProviderSettingsService` 的界面侧状态），外加当前套餐的权益快照。
 *
 * 服务商设置的每个写操作都直接返回最新的视图，收到后按版本号（`revision`）更新；别处改了配置
 * （登录、登出、另一台设备）会从 `onDidChange` 收到新视图。版本号不倒退，迟到的旧应答不会盖掉新的。
 * 配置变了模型目录就跟着变，所以每个写操作之后通知 [onChanged]（重读模型目录）。
 *
 * 权益快照（上游 `useUsageEntitlement.ts` + `useCodingPlanEntitlements.ts`）：查询身份由服务商目录
 * 和账号设置算出来（见 [usageEntitlementTarget]），身份一变就重新读；面板打开这类访问刷新共享一分钟窗口，
 * 免得反复打开面板把额度接口打爆。
 */
class ProviderStore(
    private val scope: CoroutineScope,
    /** 服务商配置变了：模型目录要重读。 */
    private val onChanged: () -> Unit,
) {
    private var services: ZCodeServices? = null
    private val jobs = ArrayList<Job>()
    private var entitlementJob: Job? = null

    private val _view = MutableStateFlow<JsonObject?>(null)

    /** 服务商设置的完整视图：`{ revision, providerTemplates, providerOrder, providers }`；null 表示还没读到。 */
    val view: StateFlow<JsonObject?> = _view.asStateFlow()

    private val _entitlement = MutableStateFlow(EntitlementState())

    /** 当前连接的套餐的权益快照。没连接套餐时一直是初始状态。 */
    val entitlement: StateFlow<EntitlementState> = _entitlement.asStateFlow()

    private val _target = MutableStateFlow<EntitlementTarget?>(null)

    /** 当前连接的套餐对应的查询身份；没连接套餐是 null。 */
    val target: StateFlow<EntitlementTarget?> = _target.asStateFlow()

    private val _families = MutableStateFlow<List<String>>(emptyList())

    /** 当前账号能用的服务商区域（zai / bigmodel）。模型设置页决定「体验套餐」列不列出来时要用。 */
    val families: StateFlow<List<String>> = _families.asStateFlow()

    /** 连上服务端：读视图、监听变化。[settings] 是账号相关的设置（区域、连接方式），它决定权益问哪一家。 */
    fun bind(services: ZCodeServices, settings: StateFlow<JsonObject?>) {
        unbind()
        this.services = services
        jobs += scope.launch { _view.value = runCatching { services.providerSettingsView() }.getOrNull() }
        jobs += scope.launch {
            services.providerSettingsChanges().collect { change -> (change as? JsonObject)?.let(::publish) }
        }
        // 账号能用的区域跟着服务商目录走：登录、登出之后目录会刷新（版本号变），那时重读一次。
        jobs += scope.launch {
            view.map { it?.long("revision") }.distinctUntilChanged().collect {
                _families.value = runCatching { services.accountAvailability() }.getOrNull()?.strings("families").orEmpty()
            }
        }
        jobs += scope.launch {
            combine(view, settings) { current, account -> usageEntitlementTarget(current, account) }
                // JsonObject 按内容比较；身份（含服务商目录里那家账号服务商的访问状态）变了才往下走。
                .distinctUntilChanged()
                .collect { target ->
                    _target.value = target
                    if (target == null) {
                        entitlementJob?.cancel()
                        _entitlement.value = EntitlementState()
                    } else {
                        refreshEntitlement(force = true)
                    }
                }
        }
    }

    fun unbind() {
        jobs.forEach { it.cancel() }
        jobs.clear()
        entitlementJob?.cancel()
        services = null
        _view.value = null
        _target.value = null
        _families.value = emptyList()
        _entitlement.value = EntitlementState()
    }

    private fun publish(view: JsonObject) {
        val revision = view.long("revision") ?: Long.MIN_VALUE
        val current = _view.value?.long("revision")
        if (current == null || revision >= current) _view.value = view
    }

    /** 强制重读配置、重建服务商目录，等到读完。 */
    suspend fun refreshNow(reason: String = "model-provider-refresh") {
        val s = services ?: return
        runCatching { s.refreshProviderSettings(reason) }.onSuccess(::publish).onFailure { Log.w(TAG, "refresh providers failed", it) }
    }

    /** 同上，不等结果。 */
    fun refresh(reason: String = "model-provider-refresh") {
        scope.launch { refreshNow(reason) }
    }

    /**
     * 读一次当前套餐的权益。[force] 为 false 时，已经有一次读取在进行、或者一分钟内读成功过，就直接沿用。
     */
    fun refreshEntitlement(force: Boolean = false) {
        val s = services
        val target = _target.value
        if (s == null || target == null) {
            _entitlement.value = EntitlementState()
            return
        }
        if (!force && entitlementJob?.isActive == true) return
        if (!force && !_entitlement.value.failed && System.currentTimeMillis() - _entitlement.value.fetchedAt < ACCESS_REFRESH_MS) return
        entitlementJob?.cancel()
        entitlementJob = scope.launch {
            _entitlement.update { it.copy(loading = true) }
            try {
                val snapshot = s.entitlementSnapshot(target.providerId, target.accountAccess)
                _entitlement.value = EntitlementState(snapshot = snapshot, fetchedAt = System.currentTimeMillis())
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "entitlement refresh failed", error)
                _entitlement.update { it.copy(loading = false, failed = true) }
            }
        }
    }

    // ── 写操作 ──────────────────────────────────────────────────────────────
    // 都挂起到服务端应答为止：成功就发布返回的视图并通知模型目录重读，失败原样抛出（RpcException 的 message 可以直接给用户看）。

    private suspend fun mutate(block: suspend (ZCodeServices) -> JsonObject?) {
        val s = services ?: error("还没有连上服务端")
        val result = block(s)
        // 新建服务商返回的是 `{ providerId, view }`，其余直接是视图。
        (result?.sub("view") ?: result)?.let(::publish)
        onChanged()
    }

    /** 新建自定义服务商，可以带模板、名字和初始配置。返回新服务商的 ID。 */
    suspend fun createProvider(templateId: String? = null, name: String? = null, initialConfig: JsonObject? = null): String {
        var createdId = ""
        mutate { s ->
            val result = s.createPersonalProvider(jsonObj("templateId" to templateId, "providerName" to name, "initialConfig" to initialConfig))
            createdId = result.str("providerId").orEmpty()
            result
        }
        return createdId
    }

    /** 保存一家服务商的配置；名字和是否启用只在传了的时候改。 */
    suspend fun saveProvider(providerId: String, config: JsonObject, name: String? = null, enabled: Boolean? = null) = mutate {
        it.savePersonalProviderOverlay(providerId, config, jsonObj("providerName" to name, "enabled" to enabled))
    }

    suspend fun deleteProvider(providerId: String) = mutate { it.deletePersonalProvider(providerId) }

    /** 在一家服务商下加一个模型。[useRecommendedConfig]：没填的参数用内置的推荐值。 */
    suspend fun addModel(providerId: String, modelId: String, config: JsonObject, useRecommendedConfig: Boolean) =
        mutate { it.addPersonalModel(providerId, modelId, config, useRecommendedConfig) }

    /** 保存「添加 / 编辑模型」弹窗（上游 savePersonalModelDraft）。[input] 的形状见 [ZCodeServices.savePersonalModelDraft]。 */
    suspend fun saveModelDraft(input: JsonObject) = mutate { it.savePersonalModelDraft(input) }

    /** 解析一个模型最终的配置（个人填的值合上内置的推荐值）。 */
    suspend fun resolveModelConfig(input: JsonObject): JsonObject =
        services?.resolveModelConfig(input) ?: error("还没有连上服务端")

    suspend fun setModelEnabled(providerId: String, modelId: String, enabled: Boolean) = mutate { it.setPersonalModelEnabled(providerId, modelId, enabled) }

    suspend fun deleteModel(providerId: String, modelId: String) = mutate { it.deletePersonalModel(providerId, modelId) }

    /** 测一个已经保存的模型能不能连通：`{ success }` 或 `{ success: false, error: { message, code? } }`。 */
    suspend fun testConnectivity(workspacePath: String, providerId: String, modelId: String): JsonObject =
        services?.testModelConnectivity(workspacePath, providerId, modelId) ?: error("还没有连上服务端")

    companion object {
        private const val TAG = "ProviderStore"

        /** 上游 USAGE_ENTITLEMENT_ACCESS_REFRESH_MS：面板打开这类访问刷新共享一分钟窗口。 */
        private const val ACCESS_REFRESH_MS = 60_000L
    }
}
