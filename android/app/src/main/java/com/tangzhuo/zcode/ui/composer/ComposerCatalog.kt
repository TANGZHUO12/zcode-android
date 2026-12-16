package com.tangzhuo.zcode.ui.composer

import android.util.Log
import com.tangzhuo.zcode.data.AppStore
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.ui.Zh
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * 输入框面板要用的候选数据：技能、插件、子智能体的目录，以及按查询词搜文件。
 * 会话和命令直接来自 [AppStore]（任务列表、斜杠命令目录），不在这里另存。
 *
 * 目录按上游的做法：面板每打开一次就重新查一遍；查询期间继续显示上一份结果，查失败在面板里显示原因，
 * 不拿别处的数据顶替。智能体重启之后目录会变，所以不长期缓存。
 */
class ComposerCatalog(private val store: AppStore, private val scope: CoroutineScope) {
    /** 一份目录的当前状态：[items] 是最近一次成功的结果（查询期间照样显示）。 */
    data class Snapshot<T>(val items: T, val loading: Boolean = false, val error: String? = null)

    private val _skills = MutableStateFlow<Catalog>(emptyMap())
    val skills: StateFlow<Catalog> = _skills.asStateFlow()

    private val _plugins = MutableStateFlow<Catalog>(emptyMap())
    val plugins: StateFlow<Catalog> = _plugins.asStateFlow()

    private val _subagents = MutableStateFlow<Catalog>(emptyMap())
    val subagents: StateFlow<Catalog> = _subagents.asStateFlow()

    private val jobs = HashMap<String, Job>()

    /** 某个「工作区 + 会话」下的一份目录；还没查过时显示为加载中。 */
    fun skillsFor(workspacePath: String, sessionId: String?): Snapshot<List<JsonObject>> =
        skills.value[sessionKey(workspacePath, sessionId)] ?: Snapshot(emptyList(), loading = true)

    fun pluginsFor(workspacePath: String, sessionId: String?): Snapshot<List<JsonObject>> =
        plugins.value[sessionKey(workspacePath, sessionId)] ?: Snapshot(emptyList(), loading = true)

    fun subagentsFor(workspacePath: String): Snapshot<List<JsonObject>> =
        subagents.value[workspacePath] ?: Snapshot(emptyList(), loading = true)

    /** 技能和插件的目录是按会话冻结的，所以键里要带会话 ID。 */
    private fun sessionKey(workspacePath: String, sessionId: String?) = "$workspacePath\u0000${sessionId.orEmpty()}"

    fun loadSkills(workspacePath: String, sessionId: String?) =
        load(_skills, "skills:${sessionKey(workspacePath, sessionId)}", sessionKey(workspacePath, sessionId)) {
            store.activeServices?.skillReferenceCatalog(workspacePath, sessionId)
                ?.filter { MentionSources.isZcodeSkill(it.str("id"), it.str("path").orEmpty(), it.str("scope")) }
                ?: emptyList()
        }

    fun loadPlugins(workspacePath: String, sessionId: String?) =
        load(_plugins, "plugins:${sessionKey(workspacePath, sessionId)}", sessionKey(workspacePath, sessionId)) {
            store.activeServices?.pluginReferenceCatalog(workspacePath, sessionId) ?: emptyList()
        }

    fun loadSubagents(workspacePath: String) =
        load(_subagents, "subagents:$workspacePath", workspacePath) { store.activeServices?.listSubagents(workspacePath) ?: emptyList() }

    /** 查一份目录：先标成「查询中」（旧结果留着），完成后整体替换；失败只记原因，不动旧结果。 */
    private fun load(
        state: MutableStateFlow<Catalog>,
        jobKey: String,
        stateKey: String,
        fetch: suspend () -> List<JsonObject>,
    ) {
        if (store.activeServices == null) return
        jobs.remove(jobKey)?.cancel()
        state.update { it + (stateKey to (it[stateKey] ?: Snapshot(emptyList())).copy(loading = true, error = null)) }
        jobs[jobKey] = scope.launch {
            try {
                val items = fetch()
                state.update { it + (stateKey to Snapshot(items)) }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                Log.w(TAG, "loading $stateKey failed", error)
                // 异常没带原因时用上游那句「加载失败」（fileTree.error）。
                state.update { it + (stateKey to (it[stateKey] ?: Snapshot(emptyList())).copy(loading = false, error = error.message ?: Zh.FILE_TREE_ERROR)) }
            }
        }
    }

    /**
     * 在任务的全部目录里搜文件（主目录加项目的附加目录）。查询词非空却一个都没搜到时，
     * 绕过服务端的索引缓存强制重搜一次——外部新建的文件在缓存有效期内否则看不见。
     */
    suspend fun searchFiles(workspacePath: String, sessionId: String?, projectId: String?, query: String, limit: Int): List<MentionItem> {
        val services = store.activeServices ?: return emptyList()
        val additional = when {
            sessionId != null -> services.resolveSessionDirectories(workspacePath, sessionId).strings("additionalDirectories")
            projectId != null -> services.readProjects().firstOrNull { it.str("id") == projectId }?.objects("roots")?.mapNotNull { it.str("rootPath") }.orEmpty()
            else -> emptyList()
        }
        val roots = (listOf(workspacePath) + additional).distinct()
        suspend fun read(refresh: Boolean): List<MentionItem> = MentionSources.uniqueFiles(
            roots.flatMap { root ->
                MentionSources.fileItems(services.searchWorkspaceFiles(root, query, limit, refresh), root, workspacePath)
            },
        ).take(limit)
        var found = read(false)
        if (found.isEmpty() && query.isNotBlank()) found = read(true)
        return found
    }

    private companion object {
        const val TAG = "ComposerCatalog"
    }
}

/** 键是「工作区 + 会话」或者工作区；值是这个键下最近一次查到的目录。 */
private typealias Catalog = Map<String, ComposerCatalog.Snapshot<List<JsonObject>>>
