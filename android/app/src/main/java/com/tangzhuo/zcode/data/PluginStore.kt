package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/**
 * 插件管理的仓库（上游 `store/pluginManagementStore.ts` 及其 `…Loading` / `…Enabled` 两个伙伴）：
 * 已装的插件、市场目录，以及安装、卸载、更新、启停、配置、市场源的增删改。
 *
 * 技能、命令、钩子、MCP、子智能体几页也读它——取插件的显示名、图标和启用状态；所以插件一有变动，
 * [revision] 就加一，那些页看着它重读自己的列表。
 *
 * 事实源在智能体那边（`~/.zcode/cli/plugins/` 下的缓存和 `installed_plugins.json`），服务端只是转发。
 * 插件集在一个会话创建时定下来，已有会话不会热加载新插件——所以这些都是「新会话生效」。
 */
class PluginStore {
    private var services: ZCodeServices? = null
    private val gate = RequestGate()

    /** 最近一次读取对着的目标。 */
    private var target: Pair<String, String>? = null

    /** 上次「发起」刷新官方市场目录的时刻（成功失败都算）。和上游一样放在仓库里：页面关了再开、节流状态还在。 */
    private var marketplaceAttemptedAt = 0L

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private val _revision = MutableStateFlow(0)

    /** 每次插件有变动（启停、装、卸、更新）加一。 */
    val revision: StateFlow<Int> = _revision.asStateFlow()

    fun bind(services: ZCodeServices) {
        this.services = services
    }

    fun unbind() {
        services = null
        gate.invalidate()
        target = null
        marketplaceAttemptedAt = 0L
        _state.value = State()
    }

    /**
     * 读一个作用域的插件（已装的、内置的）和市场目录。[configScope] 是 user 或 workspace。
     * 两个请求并行；[keepCurrent] 为 true 时读取期间留着上一份（手动刷新）。
     */
    suspend fun load(workspacePath: String, configScope: String = SCOPE_USER, keepCurrent: Boolean = false) {
        val s = services ?: return
        val ticket = gate.open()
        val key = "$configScope:$workspacePath"
        target = workspacePath to configScope
        if (keepCurrent) {
            _state.update { it.copy(loading = true, key = key) }
        } else {
            _state.value = State(loading = true, key = key)
        }
        try {
            // 市场目录拿不到不算整个页面失败（已装的插件照样能列出来）；列表读不到才算。
            val list = s.listPlugins(workspacePath, configScope)
            val overview = try {
                s.pluginsOverview(workspacePath, configScope)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "load plugin overview failed", error)
                null
            }
            if (!gate.isCurrent(ticket)) return
            _state.value = State(
                key = key,
                plugins = list.objects("plugins"),
                diagnostics = list.objects("diagnostics") + overview?.objects("diagnostics").orEmpty(),
                overview = overview,
                // 手动刷新时保留已经读到的详情；换了一个目标就把它们丢掉。
                describe = if (keepCurrent) _state.value.describe else emptyMap(),
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!gate.isCurrent(ticket)) return
            Log.w(TAG, "load plugins failed", error)
            _state.update { it.copy(loading = false, error = error.message ?: error.toString()) }
        }
    }

    /**
     * 启用或停用一个插件。乐观更新：先把开关翻过来，服务端收下后重读；没收下就翻回去、把原因记下，返回 false。
     * 成功的 toast 文案由页面按「已启用 / 已停用 {plugin}」给。
     */
    suspend fun setEnabled(pluginId: String, enabled: Boolean): Boolean {
        val s = services ?: return false
        val scope = target?.second ?: SCOPE_USER
        _state.update { it.copy(pendingEnabled = it.pendingEnabled + (pluginId to enabled), error = null) }
        val failure = runCatching { s.setPluginEnabled(target?.first.orEmpty(), pluginId, enabled, scope) }.exceptionOrNull()
        if (failure is CancellationException) {
            _state.update { it.copy(pendingEnabled = it.pendingEnabled - pluginId) }
            throw failure
        }
        if (failure != null) {
            Log.w(TAG, "set plugin enabled failed", failure)
            _state.update { it.copy(pendingEnabled = it.pendingEnabled - pluginId, error = failure.message ?: failure.toString()) }
            return false
        }
        _state.update { it.copy(pendingEnabled = it.pendingEnabled - pluginId) }
        changed()
        return true
    }

    /** 从市场装一个插件（连它依赖的插件一起装）。失败返回给用户看的原因，成功返回 null。 */
    suspend fun install(name: String, marketplace: String): String? = mutate("install:$name@$marketplace") { s ->
        val result = s.installPlugin(target?.first.orEmpty(), name, marketplace, SCOPE_USER)
        blockingDiagnostic(result)
    }

    /** 恢复一个被卸掉的内置插件。 */
    suspend fun restore(pluginId: String): String? = mutate("restore:$pluginId") { s ->
        val result = s.restoreBuiltinPlugin(target?.first.orEmpty(), pluginId)
        blockingDiagnostic(result)
    }

    /** 卸载一个插件，连缓存一起删。 */
    suspend fun uninstall(pluginId: String): String? = mutate("uninstall:$pluginId") { s ->
        val result = s.uninstallPlugin(target?.first.orEmpty(), pluginId, removeCache = true)
        blockingDiagnostic(result)
    }

    /** 把一个插件更新到市场里的最新版。 */
    suspend fun update(pluginId: String): String? = mutate("update:$pluginId") { s ->
        val result = s.updatePlugin(target?.first.orEmpty(), pluginId)
        blockingDiagnostic(result)
    }

    /** 保存一个插件的配置：[options] 是这次改了的键，[clearOptionKeys] 是要清掉、恢复继承的键。 */
    suspend fun configure(pluginId: String, options: JsonObject, clearOptionKeys: List<String>, scope: String): String? = mutate("configure:$pluginId", affectsDependents = false) { s ->
        val result = s.configurePlugin(target?.first.orEmpty(), pluginId, options, scope, clearOptionKeys)
        blockingDiagnostic(result)
    }

    /** 把一个插件在工作区里的配置恢复成用户级的默认。 */
    suspend fun resetConfig(pluginId: String, scope: String): String? = mutate("reset:$pluginId", affectsDependents = false) { s ->
        val result = s.resetPluginConfig(target?.first.orEmpty(), pluginId, scope)
        blockingDiagnostic(result)
    }

    /** 添加一个市场源（GitHub 仓库、Git 地址、文件或目录）。 */
    suspend fun addMarketplace(source: String): String? = mutate("marketplace:add:$source", affectsDependents = false) { s ->
        val result = s.addPluginMarketplace(target?.first.orEmpty(), source)
        acceptMarketplaces(result)
        blockingDiagnostic(result)
    }

    suspend fun removeMarketplace(marketplace: String): String? = mutate("marketplace:remove:$marketplace", affectsDependents = false) { s ->
        val result = s.removePluginMarketplace(target?.first.orEmpty(), marketplace)
        acceptMarketplaces(result)
        blockingDiagnostic(result)
    }

    /**
     * 重新拉市场的目录。[marketplace] 为 null 是全部市场（市场页顶栏的刷新）。
     * Claude 官方市场（GitHub 源）拉不下来不算错——手机上没有 git，它总是拉不下来（上游也不为它提示）。
     */
    suspend fun updateMarketplace(marketplace: String?): String? {
        val s = services ?: return StringsSettings.SERVER_NOT_CONNECTED
        val label = marketplaceOperationKey(marketplace)
        _state.update { it.copy(busy = it.busy + label, error = null) }
        try {
            val result = s.updatePluginMarketplace(target?.first.orEmpty(), marketplace)
            acceptMarketplaces(result)
            val failure = blockingDiagnostic(result, ignoreClaudeMarketplace = marketplace == null)
            if (failure != null) _state.update { it.copy(error = failure) }
            reload()
            return failure
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "update marketplace failed", error)
            val message = error.message ?: error.toString()
            _state.update { it.copy(error = message) }
            return message
        } finally {
            _state.update { it.copy(busy = it.busy - label) }
        }
    }

    /**
     * 进插件市场页时刷新官方市场的目录（上游每次进商店页都刷）。节流判据照上游 `officialMarketplaceAutoRefresh`：
     * 距离「上次成功刷新」（市场源自己的 `lastUpdated`，重启后仍然算数）和「上次发起」（成功失败都算）里较晚的那个
     * 满 10 分钟才刷；这样离线时不会每进一次页面就重试一次长超时的请求。
     * 返回 true 表示这次真的去刷了。
     */
    suspend fun autoRefreshOfficialMarketplace(): Boolean {
        val official = _state.value.marketplaces.firstOrNull { it.str("id") == OFFICIAL_MARKETPLACE }
        if (official == null || _state.value.isBusyWith(MARKETPLACE_UPDATE_PREFIX)) return false
        val now = System.currentTimeMillis()
        if (!shouldAutoRefreshMarketplace(official.str("lastUpdated")?.let(::parseTime), marketplaceAttemptedAt, now)) return false
        marketplaceAttemptedAt = now
        updateMarketplace(OFFICIAL_MARKETPLACE)
        return true
    }

    /**
     * 还没装的插件的详情：它带哪些组件（MCP、技能、命令、子智能体、钩子）。结果按插件 ID 缓存，
     * 已加载或正在加载的不重复请求；[force] 用来重试。
     */
    suspend fun describe(pluginId: String, name: String, marketplace: String, force: Boolean = false) {
        val s = services ?: return
        val workspacePath = target?.first ?: return
        val cached = _state.value.describe[pluginId]
        if (!force && cached != null && cached !is DescribeEntry.Error) return
        _state.update { it.copy(describe = it.describe + (pluginId to DescribeEntry.Loading)) }
        val entry = try {
            val data = s.describePlugin(workspacePath, name, marketplace)
            val blocking = data.objects("diagnostics").firstOrNull { it.str("severity") == "error" }
            // 来源解析不了时服务端不报错，而是回一份没有组件、带一条 error 的结果：当成可以重试的失败。
            if (data.objects("components").isEmpty() && blocking != null) DescribeEntry.Error(blocking.str("message").orEmpty()) else DescribeEntry.Loaded(data)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "describe plugin failed", error)
            DescribeEntry.Error(error.message ?: error.toString())
        }
        _state.update { it.copy(describe = it.describe + (pluginId to entry)) }
    }

    /** 官方下发的客户端配置（插件商店的分类排序、界面插件的推荐名单）。读不到返回 null，页面按默认顺序排。 */
    suspend fun clientConfig(): JsonObject? {
        val s = services ?: return null
        return try {
            s.clientConfigSnapshot()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "read client config failed", error)
            null
        }
    }

    /**
     * 信任项目目录里声明的插件（信任之前智能体强制停用它）。返回 [TRUST_ACCEPTED]、[TRUST_DECLARATION_CHANGED]
     * （声明变了，要重新确认）或 [TRUST_FAILED]。成败都重读一遍：声明变了时要显示新的待信任内容。
     */
    suspend fun trustWorkspace(pluginId: String): String {
        val s = services ?: return TRUST_FAILED
        val trust = _state.value.plugins.firstOrNull { it.str("id") == pluginId }?.sub("workspaceTrust")
        val (workspacePath, configScope) = target ?: return TRUST_FAILED
        if (trust == null) return TRUST_FAILED
        val label = "trust:$pluginId"
        _state.update { it.copy(busy = it.busy + label, error = null) }
        val outcome = try {
            val result = s.setWorkspacePluginTrust(workspacePath, trust.str("pluginRoot").orEmpty(), trust.str("declarationDigest").orEmpty())
            when {
                result.bool("accepted") == true -> TRUST_ACCEPTED
                result.str("reasonCode") == "workspace_plugin_declaration_changed" -> TRUST_DECLARATION_CHANGED
                else -> TRUST_FAILED
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "trust workspace plugin failed", error)
            _state.update { it.copy(error = error.message ?: error.toString()) }
            TRUST_FAILED
        } finally {
            _state.update { it.copy(busy = it.busy - label) }
        }
        load(workspacePath, configScope, keepCurrent = true)
        if (outcome == TRUST_ACCEPTED) changed()
        return outcome
    }

    /** 一个写操作：期间记下谁在忙，做完重读列表；失败的原因交给调用方去提示。 */
    private suspend fun mutate(label: String, affectsDependents: Boolean = true, action: suspend (ZCodeServices) -> String?): String? {
        val s = services ?: return StringsSettings.SERVER_NOT_CONNECTED
        _state.update { it.copy(busy = it.busy + label, error = null) }
        try {
            val failure = action(s)
            if (failure != null) _state.update { it.copy(error = failure) }
            reload()
            return failure
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "$label failed", error)
            val message = error.message ?: error.toString()
            _state.update { it.copy(error = message) }
            return message
        } finally {
            _state.update { it.copy(busy = it.busy - label) }
            if (affectsDependents) changed()
        }
    }

    /** 服务端收下了、但诊断里有 error 的也算失败（上游把第一条 error 当异常抛）。 */
    private fun blockingDiagnostic(result: JsonObject, ignoreClaudeMarketplace: Boolean = false): String? =
        result.objects("diagnostics")
            .firstOrNull { it.str("severity") == "error" && !(ignoreClaudeMarketplace && it.str("pluginId") == CLAUDE_MARKETPLACE) }
            ?.str("message")

    private fun acceptMarketplaces(result: JsonObject) {
        val marketplaces = result.objects("marketplaces")
        if (marketplaces.isEmpty()) return
        _state.update { state ->
            state.copy(overview = JsonObject((state.overview ?: jsonObj()) + ("marketplaces" to JsonArray(marketplaces))))
        }
    }

    private suspend fun reload() {
        target?.let { (workspacePath, configScope) -> load(workspacePath, configScope, keepCurrent = true) }
    }

    private fun changed() {
        _revision.value = _revision.value + 1
    }

    /** 还没装的插件的详情在一次读取里的状态。 */
    sealed interface DescribeEntry {
        data object Loading : DescribeEntry
        data class Loaded(val data: JsonObject) : DescribeEntry
        data class Error(val message: String) : DescribeEntry
    }

    /**
     * @property key 这份列表对着的作用域键；和页面当前的作用域不一致时页面先不画。
     * @property plugins 已装的（source = cache）和内置的（source = official）插件，服务端已按当前作用域算好。
     * @property overview 市场目录：可装的、已装的、可恢复的内置插件和市场源。
     * @property describe 还没装的插件的详情（按插件 ID）。
     * @property pendingEnabled 乐观开关在途的插件：id → 用户刚点的值。服务端收下之前开关先显示这个值。
     * @property busy 正在安装 / 卸载 / 更新 / 配置 / 刷新市场的操作（`动作:对象`）。
     * @property error 最近一次操作失败的原因；下一次操作开始时清掉。
     */
    data class State(
        val loading: Boolean = false,
        val key: String? = null,
        val plugins: List<JsonObject> = emptyList(),
        val diagnostics: List<JsonObject> = emptyList(),
        val overview: JsonObject? = null,
        val describe: Map<String, DescribeEntry> = emptyMap(),
        val pendingEnabled: Map<String, Boolean> = emptyMap(),
        val busy: Set<String> = emptySet(),
        val error: String? = null,
    ) {
        val marketplaces: List<JsonObject> get() = overview?.objects("marketplaces").orEmpty()
        val availablePlugins: List<JsonObject> get() = overview?.objects("availablePlugins").orEmpty()
        val installedPlugins: List<JsonObject> get() = overview?.objects("installedPlugins").orEmpty()
        val restorableBuiltins: List<JsonObject> get() = overview?.objects("restorableBuiltins").orEmpty()

        /** 市场目录有没有读到。没读到时来源是未知的，不能把仍在工作的插件判成「市场来源已缺失」。 */
        val marketplaceAvailabilityKnown: Boolean get() = overview != null

        /** 一个插件当前的开关：乐观值优先，其次是服务端给的。 */
        fun isEnabled(plugin: JsonObject): Boolean = pendingEnabled[plugin.str("id").orEmpty()] ?: (plugin.bool("enabled") ?: false)

        /** 有没有操作正忙着（前缀匹配，比如 `marketplace:update:`）。 */
        fun isBusyWith(prefix: String): Boolean = busy.any { it.startsWith(prefix) }

        /** [pluginId] 这个插件身上有没有正在进行的操作（安装、恢复、卸载、更新、配置、信任、启停）。 */
        fun isPluginBusy(pluginId: String, name: String? = null, marketplace: String? = null): Boolean =
            pluginId in pendingEnabled ||
                listOf("restore:$pluginId", "uninstall:$pluginId", "update:$pluginId", "configure:$pluginId", "reset:$pluginId", "trust:$pluginId").any { it in busy } ||
                (name != null && marketplace != null && "install:$name@$marketplace" in busy)
    }

    companion object {
        private const val TAG = "PluginStore"

        const val SCOPE_USER = "user"
        const val SCOPE_WORKSPACE = "workspace"

        /** ZCode 官方市场的 id。 */
        const val OFFICIAL_MARKETPLACE = "zcode-plugins-official"

        /** Claude 官方市场（GitHub 源）。 */
        const val CLAUDE_MARKETPLACE = "claude-plugins-official"

        /** 进市场页自动刷新官方目录的节流窗口。 */
        const val MARKETPLACE_AUTO_REFRESH_MS = 10 * 60_000L

        /** 「刷新市场」这个操作在 [State.busy] 里的键的前缀。 */
        const val MARKETPLACE_UPDATE_PREFIX = "marketplace:update:"

        const val TRUST_ACCEPTED = "accepted"
        const val TRUST_DECLARATION_CHANGED = "declaration_changed"
        const val TRUST_FAILED = "failed"

        /** 「刷新市场」在 [State.busy] 里的键：全部市场是 `marketplace:update:all`，单个是 `marketplace:update:<id>`。 */
        fun marketplaceOperationKey(marketplace: String?): String = MARKETPLACE_UPDATE_PREFIX + (marketplace ?: "all")

        /** ISO 时间串 → 毫秒；解析不了返回 null。 */
        fun parseTime(value: String): Long? = runCatching { java.time.Instant.parse(value).toEpochMilli() }.getOrNull()

        /**
         * 进市场页要不要自动刷新官方目录：距离「上次成功刷新」（[lastUpdated]，没有就是负无穷）和
         * 「上次发起」（[lastAttemptAt]，没有就是负无穷）里较晚的那个满了节流窗口才刷。
         */
        fun shouldAutoRefreshMarketplace(lastUpdated: Long?, lastAttemptAt: Long, now: Long): Boolean =
            now - maxOf(lastUpdated ?: Long.MIN_VALUE, lastAttemptAt) >= MARKETPLACE_AUTO_REFRESH_MS
    }
}
