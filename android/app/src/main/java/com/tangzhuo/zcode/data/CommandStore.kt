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
 * 设置里「命令」一页的数据：当前作用域能用的命令，和命令文件的增删改（上游 `store/commandsStore.ts`、`CommandsSection.tsx`）。
 *
 * 用户作用域读的时候不带目录（上游的规矩：带了会把项目级的也读出来）；项目作用域带项目的目录。
 * 命令文件是 `~/.zcode/commands/<名字>.md` 或 `<工作区>/.zcode/commands/<名字>.md`。
 */
class CommandStore {
    private var services: ZCodeServices? = null
    private val gate = RequestGate()

    /** 最近一次读取对着的目标：页面认作用域用的键，和项目的目录（用户作用域是 null）。 */
    private var target: Pair<String, String?>? = null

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
     * 读一个作用域的命令。[key] 是页面认作用域用的键；[workspacePath] 是项目作用域要带的目录。
     * [keepCurrent] 为 true 时读取期间留着上一份列表（手动刷新）。
     */
    suspend fun load(key: String, workspacePath: String?, keepCurrent: Boolean = false) {
        val s = services ?: return
        val ticket = gate.open()
        target = key to workspacePath
        if (keepCurrent) {
            _state.update { it.copy(loading = true, key = key) }
        } else {
            _state.value = State(loading = true, key = key)
        }
        try {
            val result = s.listCommands(workspacePath)
            if (!gate.isCurrent(ticket)) return
            _state.value = State(
                key = key,
                commands = result.objects("commands"),
                userScopeAvailable = result.pathObj("capability")?.bool("userScopeAvailable") != false,
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!gate.isCurrent(ticket)) return
            Log.w(TAG, "list commands failed", error)
            _state.update { it.copy(loading = false, error = error.message ?: error.toString()) }
        }
    }

    /**
     * 新建一个命令。[config] 是 `{ name, prompt, description?, argumentHint? }`；[project] 为 null 是用户级。
     * 失败把服务端的原因原样抛出（页面提示「文件 x.md 已存在」或原文）。
     */
    suspend fun create(config: JsonObject, project: String?) {
        val s = services ?: return
        s.writeCommandFile(config, if (project == null) STORAGE_USER else STORAGE_PROJECT, project)
        if (project == null || project == target?.second) reload()
    }

    /** 保存对一个命令的修改。页面不让改名，所以 [oldFilePath] 就是它现在的文件。 */
    suspend fun update(command: JsonObject, config: JsonObject) {
        val s = services ?: return
        val project = command.str("projectPath")
        s.updateCommandFile(command.str("id").orEmpty(), command.str("filePath").orEmpty(), config, if (project == null) STORAGE_USER else STORAGE_PROJECT, project)
        if (project == null || project == target?.second) reload()
    }

    /** 删除一个命令文件。文件已经不在了也算成功。 */
    suspend fun delete(command: JsonObject) {
        val s = services ?: return
        val filePath = command.str("filePath") ?: return
        s.deleteCommandFile(command.str("id").orEmpty(), filePath)
        _state.update { it.copy(commands = it.commands.filterNot { item -> item.str("id") == command.str("id") }) }
    }

    /** 启用或停用一个命令；成功后先改手里的那一份，再重读一遍。 */
    suspend fun setEnabled(command: JsonObject, enabled: Boolean) {
        val s = services ?: return
        val filePath = command.str("filePath") ?: return
        s.setCommandEnabled(command.str("id").orEmpty(), filePath, enabled)
        _state.update { state ->
            state.copy(commands = state.commands.map { item -> if (item.str("id") == command.str("id")) JsonObject(item + ("enabled" to JsonPrimitive(enabled))) else item })
        }
        reload()
    }

    private suspend fun reload() {
        target?.let { (key, workspacePath) -> load(key, workspacePath, keepCurrent = true) }
    }

    /**
     * @property key 这份列表对着的作用域键；和页面当前的作用域不一致时页面先不画。
     * @property commands 用户自己建的、还有启用着的插件自带的命令。
     */
    data class State(
        val loading: Boolean = false,
        val key: String? = null,
        val commands: List<JsonObject> = emptyList(),
        val userScopeAvailable: Boolean = true,
        val error: String? = null,
    )

    companion object {
        private const val TAG = "CommandStore"

        /** 服务端的两个存储层级。 */
        const val STORAGE_USER = "user"
        const val STORAGE_PROJECT = "project"
    }
}
