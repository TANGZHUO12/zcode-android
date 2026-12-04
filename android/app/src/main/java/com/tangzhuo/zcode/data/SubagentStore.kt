package com.tangzhuo.zcode.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 设置里「子智能体」一页的数据：当前作用域里的子智能体，和它们的增删改（上游 `SubagentsSection.tsx` 的加载和写操作）。
 *
 * 用户页只看用户级的（服务端按 `settingsUserOnly` 过滤）；项目页带项目的目录看全部。
 * 写操作失败把服务端的原因原样抛出，页面提示；成功后按原来的目标重读一遍。
 */
class SubagentStore {
    private var services: ZCodeServices? = null
    private val gate = RequestGate()

    /** 最近一次读取对着的目标：目录、页面认作用域用的键、是不是只看用户级的。 */
    private var target: Target? = null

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

    /** 读一个作用域的子智能体。[keepCurrent] 为 true 时读取期间留着上一份列表（手动刷新）。 */
    suspend fun load(workspacePath: String, key: String, userOnly: Boolean, keepCurrent: Boolean = false) {
        val s = services ?: return
        val ticket = gate.open()
        val next = Target(workspacePath, key, userOnly)
        target = next
        if (keepCurrent) {
            _state.update { it.copy(loading = true, key = key) }
        } else {
            _state.value = State(loading = true, key = key)
        }
        try {
            val result = s.listSubagentSettings(workspacePath, userOnly)
            if (!gate.isCurrent(ticket)) return
            _state.value = State(
                key = key,
                agents = result.objects("agents"),
                userScopeAvailable = result.pathObj("capability")?.bool("userScopeAvailable") != false,
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!gate.isCurrent(ticket)) return
            Log.w(TAG, "list subagents failed", error)
            _state.update { it.copy(loading = false, error = error.message ?: error.toString()) }
        }
    }

    /** 新建一个用户级的子智能体。[config] 见 `SubagentForm.toConfig`。 */
    suspend fun create(config: JsonObject) {
        val s = services ?: return
        val target = target ?: return
        s.createSubagent(config, if (target.userOnly) SCOPE_USER else SCOPE_WORKSPACE, target.workspacePath.takeIf { it.isNotEmpty() && !target.userOnly })
        load(target.workspacePath, target.key, target.userOnly, keepCurrent = true)
    }

    /** 保存对一个子智能体的修改。 */
    suspend fun update(agent: JsonObject, config: JsonObject) {
        val s = services ?: return
        val target = target ?: return
        val projectLevel = agent.str("scope") == "workspace"
        s.updateSubagent(
            agentId = agent.str("id").orEmpty(),
            config = config,
            oldFilePath = agent.str("path").orEmpty(),
            scope = if (projectLevel) SCOPE_WORKSPACE else SCOPE_USER,
            workspacePath = agent.str("projectPath") ?: target.workspacePath.takeIf { !target.userOnly },
        )
        load(target.workspacePath, target.key, target.userOnly, keepCurrent = true)
    }

    /** 删除一个用户自己建的子智能体。 */
    suspend fun delete(agent: JsonObject) {
        val s = services ?: return
        s.deleteSubagent(agent.str("id").orEmpty(), agent.str("path").orEmpty())
        _state.update { state -> state.copy(agents = state.agents.filterNot { it.str("id") == agent.str("id") }) }
    }

    /** 启用或停用一个用户级的子智能体；只对新会话生效。 */
    suspend fun setEnabled(agent: JsonObject, enabled: Boolean) {
        val s = services ?: return
        s.setSubagentEnabled(agent.str("id").orEmpty(), enabled)
        _state.update { state ->
            state.copy(agents = state.agents.map { if (it.str("id") == agent.str("id")) JsonObject(it + ("enabled" to JsonPrimitive(enabled))) else it })
        }
    }

    /** 内置的两个子智能体（general-purpose、Explore）单独指定模型；传空表示跟随默认。 */
    suspend fun setBuiltInModelOverride(agentName: String, modelSelection: JsonObject?) {
        val s = services ?: return
        s.setBuiltInSubagentModelOverride(agentName, modelSelection)
        _state.update { state -> state.copy(agents = state.agents.map { if (it.str("name") == agentName) withModelOverride(it, modelSelection) else it }) }
    }

    /** 插件带来的子智能体只能改模型和推理档位。 */
    suspend fun setPluginAgentModelOverride(agentId: String, modelSelection: JsonObject?) {
        val s = services ?: return
        s.setPluginSubagentModelOverride(agentId, modelSelection)
        _state.update { state -> state.copy(agents = state.agents.map { if (it.str("id") == agentId) withModelOverride(it, modelSelection) else it }) }
    }

    /** 换完模型把列表里这一行的模型覆盖换成新的（空值是跟随默认，把这个键去掉）。
     *  之前只调了接口、没改本地的列表，界面上一直是旧的——2026-12-04 用户实测「换了模型没变化」。 */
    private fun withModelOverride(agent: JsonObject, selection: JsonObject?): JsonObject =
        if (selection == null) JsonObject(agent - "modelSelectionOverride") else JsonObject(agent + ("modelSelectionOverride" to selection))

    private class Target(val workspacePath: String, val key: String, val userOnly: Boolean)

    /**
     * @property key 这份列表对着的作用域键；和页面当前的作用域不一致时页面先不画。
     * @property agents 用户自己建的、插件带来的、内置的，都在里面，按 `source` 区分。
     */
    data class State(
        val loading: Boolean = false,
        val key: String? = null,
        val agents: List<JsonObject> = emptyList(),
        val userScopeAvailable: Boolean = true,
        val error: String? = null,
    )

    companion object {
        private const val TAG = "SubagentStore"

        const val SCOPE_USER = "user"
        const val SCOPE_WORKSPACE = "workspace"
    }
}
