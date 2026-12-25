package com.tangzhuo.zcode.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject

/**
 * 设置里「技能」一页的数据：当前作用域能看到的技能（上游 `SkillsSection.tsx` 的加载和写操作）。
 *
 * 列表总是对着一个目标读的：要带给服务的目录，加上页面认作用域用的键。换了作用域之后，旧作用域的那次读取
 * 回来得再晚也不许覆盖新的。改完（启停、删除）按原来的目标重读一遍。
 */
class SkillStore {
    private var services: ZCodeServices? = null
    private val gate = RequestGate()

    /** 最近一次读取对着的目标：要带给服务的目录，和页面认作用域用的键。 */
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

    /**
     * 读一个作用域的技能。[keepCurrent] 为 true 时读取期间留着上一份列表（手动刷新）；否则先清空
     * （换了作用域，不能把旧作用域的显示出来）。
     */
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
            val result = s.listSkills(workspacePath)
            if (!gate.isCurrent(ticket)) return
            _state.value = State(
                key = key,
                skills = result.objects("skills"),
                userScopeAvailable = result.pathObj("capability")?.bool("userScopeAvailable") != false,
                diagnostics = result.objects("diagnostics"),
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!gate.isCurrent(ticket)) return
            Log.w(TAG, "list skills failed", error)
            _state.update { it.copy(loading = false, error = error.message ?: error.toString()) }
        }
    }

    /** 启用或停用一个技能。照上游：不做乐观更新，开关等重新读回来才变；失败把原因写进错误条。 */
    suspend fun setEnabled(skill: JsonObject, enabled: Boolean) {
        val s = services ?: return
        try {
            s.setSkillEnabled(target?.first, skill.str("id").orEmpty(), skill.str("scope"), enabled)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "set skill enabled failed", error)
            _state.update { it.copy(error = error.message ?: error.toString()) }
            return
        }
        reload()
    }

    /** 从磁盘上删掉一个技能的目录。 */
    suspend fun delete(skill: JsonObject) {
        val s = services ?: return
        try {
            s.deleteSkill(target?.first, skill.str("id").orEmpty())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "delete skill failed", error)
            _state.update { it.copy(error = error.message ?: error.toString()) }
            return
        }
        reload()
    }

    /** NAS 总开关在引擎里改完目录后，主动刷新已经打开的技能页；不影响尚未加载的其它作用域。 */
    suspend fun refresh() = reload()

    private suspend fun reload() {
        target?.let { (workspacePath, key) -> load(workspacePath, key, keepCurrent = true) }
    }

    /**
     * @property key 这份列表对着的作用域键；和页面当前的作用域不一致时页面先不画。
     * @property userScopeAvailable 后端让不让用用户级的技能（只支持桌面端时为 false，页面只剩一句提示）。手机上是 true。
     */
    data class State(
        val loading: Boolean = false,
        val key: String? = null,
        val skills: List<JsonObject> = emptyList(),
        val userScopeAvailable: Boolean = true,
        val diagnostics: List<JsonObject> = emptyList(),
        val error: String? = null,
    )

    companion object {
        private const val TAG = "SkillStore"
    }
}
