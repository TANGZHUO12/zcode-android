package com.tangzhuo.zcode.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject

/**
 * 设置里「钩子」一页的数据：当前作用域里的钩子（上游 `store/hooksStore.ts`、`HooksSection.tsx`）。
 *
 * 新建、编辑、删除、启停、导入都是「改手里的完整列表，再整份保存」。用户作用域保存和读取都强制只看用户级的；
 * 项目作用域带项目的目录。保存失败时抛出，手里的列表不动（页面提示原因）。
 */
class HookStore {
    private var services: ZCodeServices? = null
    private val gate = RequestGate()

    /** 最近一次读取对着的目标：页面认作用域用的键、要带给服务的目录、是不是只看用户级的。 */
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

    /** 读「用户」作用域的钩子（只看用户级的，目录只是给服务当锚点）。 */
    suspend fun loadUser(workspacePath: String, keepCurrent: Boolean = false) = load(Target(USER_KEY, workspacePath, userOnly = true), keepCurrent)

    /** 读某个项目里的钩子（项目级的要先信任才会执行）。 */
    suspend fun loadProject(key: String, workspacePath: String, keepCurrent: Boolean = false) = load(Target(key, workspacePath, userOnly = false), keepCurrent)

    private suspend fun load(target: Target, keepCurrent: Boolean) {
        val s = services ?: return
        val ticket = gate.open()
        this.target = target
        if (keepCurrent) {
            _state.update { it.copy(loading = true, key = target.key) }
        } else {
            _state.value = State(loading = true, key = target.key)
        }
        try {
            val result = s.loadHooks(target.workspacePath, if (target.userOnly) SCOPE_USER else null)
            if (!gate.isCurrent(ticket)) return
            _state.value = State(key = target.key, hooks = result.objects("hooks"))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!gate.isCurrent(ticket)) return
            Log.w(TAG, "load hooks failed", error)
            _state.update { it.copy(loading = false, error = error.message ?: error.toString()) }
        }
    }

    /** 把列表改成 [next] 并整份保存；保存后重读一遍。失败抛出，手里的列表不动。 */
    suspend fun save(next: List<JsonObject>) {
        val s = services ?: return
        val target = target ?: return
        s.saveHooks(target.workspacePath, if (target.userOnly) SCOPE_USER else null, next)
        load(target, keepCurrent = true)
    }

    /** 信任一个项目级的钩子。返回服务端收没收下；没收下时带着原因码。 */
    suspend fun grantTrust(hook: JsonObject, workspacePath: String): Pair<Boolean, String?> {
        val s = services ?: return false to null
        val meta = hook.sub("workspaceHook") ?: return false to null
        val result = s.grantWorkspaceHookTrust(
            workspacePath = workspacePath,
            workspaceIdentity = meta.str("workspaceIdentity"),
            bundleDigest = meta.str("bundleDigest").orEmpty(),
            hookDeclarationDigest = meta.str("hookDeclarationDigest").orEmpty(),
        )
        return (result?.bool("accepted") == true) to result?.str("reasonCode")
    }

    private class Target(val key: String, val workspacePath: String, val userOnly: Boolean)

    /**
     * @property key 这份列表对着的作用域键；和页面当前的作用域不一致时页面先不画。
     * @property hooks 这个作用域里的钩子：可编辑的、只读的、旧版的（`.claude` / `.agents` 里带来的）都在里面，各有各的标记。
     */
    data class State(
        val loading: Boolean = false,
        val key: String? = null,
        val hooks: List<JsonObject> = emptyList(),
        val error: String? = null,
    )

    companion object {
        private const val TAG = "HookStore"

        /** 「用户」作用域的键（项目作用域用项目 ID）。 */
        const val USER_KEY = "user"

        /** 服务端「只看用户级」的取值。 */
        const val SCOPE_USER = "user"
    }
}
