package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 设置里「MCP 服务器」一页的数据：当前作用域里的服务器目录、它们在智能体那边的连接状态，
 * 以及新建、编辑、删除、启停、信任（上游 `store/mcpStore.ts`、`McpSettingsSection.tsx`）。
 *
 * 目录来自文件；状态要问智能体（`mcp/list`）。进页面和手动刷新时问一遍，打开一个服务器后再问一遍。
 */
class McpStore {
    private var services: ZCodeServices? = null
    private val gate = RequestGate()

    /** 最近一次读取对着的目标。 */
    private var target: Pair<String?, String>? = null

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    fun bind(services: ZCodeServices) {
        this.services = services
    }

    fun unbind() {
        services = null
        gate.invalidate()
        target = null
        _state.value = State()
    }

    /** 读一个作用域的目录。[workspacePath] 为 null 是用户级（不带目录）。 */
    suspend fun load(workspacePath: String?, key: String, keepCurrent: Boolean = false) {
        val s = services ?: return
        val ticket = gate.open()
        target = workspacePath to key
        if (keepCurrent) {
            _state.update { it.copy(loading = true, key = key) }
        } else {
            _state.value = State(loading = true, key = key)
        }
        try {
            val result = s.loadMcpServers(workspacePath)
            if (!gate.isCurrent(ticket)) return
            _state.update { State(key = key, servers = result.objects("servers")) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!gate.isCurrent(ticket)) return
            Log.w(TAG, "load mcp servers failed", error)
            _state.update { it.copy(loading = false, error = error.message ?: error.toString()) }
        }
    }

    /**
     * 问一遍连接状态并把结果并进手里的列表。[workspacePath] 是要问的那个工作区；
     * [connect] 为 true 让智能体真的去连（手动刷新、打开开关时），false 只看快照。失败返回原因。
     */
    suspend fun refreshStatuses(workspacePath: String, connect: Boolean): String? {
        val s = services ?: return null
        _state.update { it.copy(refreshing = true) }
        try {
            val result = s.mcpServerStatuses(workspacePath, connect)
            _state.update { it.copy(refreshing = false, statuses = result.sub("statuses") ?: jsonObj()) }
            return null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "mcp statuses failed", error)
            _state.update { it.copy(refreshing = false) }
            return error.message ?: error.toString()
        }
    }

    /** 新建一个服务器，或者把同名的整个换成这份配置。 */
    suspend fun upsert(name: String, config: JsonObject, projectPath: String?, enabled: Boolean? = null) {
        val s = services ?: throw IllegalStateException(StringsSettings.MCP_NOT_READY)
        // 上游 upsert 会丢掉顶层 enabled；启停状态必须随 config 一次原子写入，不能先 upsert 再补一条请求。
        val normalized = if (enabled == null) config else JsonObject(
            config.filterKeys { it != "enable" && it != "enabled" } + if (enabled) emptyMap() else mapOf("enabled" to JsonPrimitive(false)),
        )
        s.saveMcpServer("upsert", name, normalized, projectPath, enabled)
        reload()
    }

    suspend fun delete(name: String, projectPath: String?) {
        val s = services ?: throw IllegalStateException(StringsSettings.MCP_NOT_READY)
        s.saveMcpServer("delete", name, null, projectPath)
        reload()
    }

    /** 启用或停用一个服务器：写回它原来的文件，然后把手里那条改成新的状态。 */
    suspend fun setEnabled(record: JsonObject, enabled: Boolean) {
        val s = services ?: throw IllegalStateException(StringsSettings.MCP_NOT_READY)
        s.saveMcpServer("set-enabled", record.str("name").orEmpty(), null, record.str("projectPath"), enabled, record.sub("location"))
        _state.update { state ->
            state.copy(servers = state.servers.map { if (it.str("name") == record.str("name") && it.str("scope") == record.str("scope")) JsonObject(it + ("enabled" to JsonPrimitive(enabled))) else it })
        }
    }

    /** 信任（或撤销信任）工作区里的一个服务器。返回服务端收没收下。 */
    suspend fun setTrust(workspacePath: String, serverName: String, declarationDigest: String, trusted: Boolean): Boolean {
        val s = services ?: return false
        return try {
            s.setMcpWorkspaceTrust(workspacePath, serverName, declarationDigest, trusted)?.bool("accepted") == true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "set mcp trust failed", error)
            false
        }
    }

    /** NAS 在引擎内改完配置后，刷新已经打开的 MCP 页；尚未加载时是 no-op。 */
    suspend fun refresh() = reload()

    private suspend fun reload() {
        target?.let { (workspacePath, key) -> load(workspacePath, key, keepCurrent = true) }
    }

    /**
     * @property key 这份目录对着的作用域键；和页面当前的作用域不一致时页面先不画。
     * @property servers 目录里的记录，带着各自的配置。
     * @property statuses 智能体报上来的连接状态，按服务器名字索引；还没问过是空的。
     */
    data class State(
        val loading: Boolean = false,
        val refreshing: Boolean = false,
        val key: String? = null,
        val servers: List<JsonObject> = emptyList(),
        val statuses: JsonObject = jsonObj(),
        val error: String? = null,
    )

    companion object {
        private const val TAG = "McpStore"
    }
}
