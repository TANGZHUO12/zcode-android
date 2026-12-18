package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject
import java.util.UUID

/**
 * 设置里「项目管理」「归档管理」共用的仓库（上游 `useProjectTree` + `useProjectManagement` + `useArchiveManagement`）：
 * 读一份带已删除项的项目树，以及在它上面的写操作——移除 / 恢复 / 改名 / 置顶项目，取消归档、永久删除已归档的会话。
 * 侧栏用的是 [AppStore] 里那份不要已删除项的树；这里改完之后要让那边重读（绑定时给的 [onChange]）。
 */
class ProjectTreeStore {
    private var services: ZCodeServices? = null
    private var onChange: (() -> Unit)? = null
    private val gate = RequestGate()

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    fun bind(services: ZCodeServices, onChange: () -> Unit) {
        this.services = services
        this.onChange = onChange
    }

    fun unbind() {
        services = null
        onChange = null
        gate.invalidate()
        _state.value = State()
    }

    /** 读整个项目树（连已删除的）。[keepCurrent] 为 true 时读取期间留着上一份（刷新、改完之后重读）。 */
    suspend fun load(keepCurrent: Boolean = false) {
        val s = services ?: return
        val ticket = gate.open()
        if (keepCurrent) _state.update { it.copy(loading = true, error = null) } else _state.value = State(loading = true)
        try {
            val tree = s.readProjectTree(includeDeleted = true)
            if (!gate.isCurrent(ticket)) return
            _state.value = State(tree = tree)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!gate.isCurrent(ticket)) return
            Log.w(TAG, "read the project tree failed", error)
            // 已经有一份的话留着它（上游的兜底路径），只报错。
            _state.update { it.copy(loading = false, error = error.message ?: error.toString()) }
        }
    }

    /** 清掉上一批的结果和错误（换筛选、再点一次之前）。 */
    fun clearOutcome() = _state.update { it.copy(outcome = null, error = null) }

    // ── 项目 ─────────────────────────────────────────────────────────────────

    /** 移除项目（软删除）：一批串行，单个失败不中断后面的，返回第一条失败的原因。 */
    suspend fun removeProjects(ids: List<String>): String? = mutate("remove") { s ->
        var first: String? = null
        for (id in ids) {
            val failure = runCatching { s.deleteProject(id) }.exceptionOrNull()
            if (failure is CancellationException) throw failure
            if (failure != null) {
                // 失败原因只靠界面上一闪而过的提示是留不下来的：写一行日志，真机上 logcat -s ProjectTreeStore 就能看到。
                Log.w(TAG, "deleteProject $id failed: ${failure.message}", failure)
                if (first == null) first = failure.message ?: failure.toString()
            }
        }
        first
    }

    suspend fun restoreProject(id: String): String? = mutate("restore") { s ->
        runCatching { s.restoreProject(id) }.exceptionOrNull()?.let { it.message ?: it.toString() }
    }

    suspend fun rename(id: String, name: String): String? = mutate("rename") { s ->
        runCatching { s.updateProject(id, name = name) }.exceptionOrNull()?.let { it.message ?: it.toString() }
    }

    suspend fun setPinned(id: String, pinned: Boolean): String? = mutate("pin") { s ->
        runCatching { s.updateProject(id, pinned = pinned) }.exceptionOrNull()?.let { it.message ?: it.toString() }
    }

    /** 一个项目的写操作：期间记「忙」，做完重读树、通知侧栏；失败的原因交给调用方去提示。 */
    private suspend fun mutate(label: String, action: suspend (ZCodeServices) -> String?): String? {
        val s = services ?: return StringsSettings.SERVER_NOT_CONNECTED
        _state.update { it.copy(busy = it.busy + (label to ((it.busy[label] ?: 0) + 1)), error = null) }
        try {
            val failure = action(s)
            if (failure != null) _state.update { it.copy(error = failure) }
            load(keepCurrent = true)
            onChange?.invoke()
            return failure
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "$label failed", error)
            val message = error.message ?: error.toString()
            _state.update { it.copy(error = message) }
            return message
        } finally {
            // 归零就把这个键删掉（和下面归档操作的写法一致）。1.7.3 之前是减一：可上面 load() 成功时已经把整个状态换成新的，
            // busy 是空的，减完会留下一个值为 0 的键；界面判断「有没有操作在进行」（State.changing）只看键在不在，于是移除 /
            // 恢复 / 改名 / 置顶做完一次之后，页面上的按钮一直是灰的，直到刷新或离开重进。
            _state.update { current ->
                val running = (current.busy[label] ?: 0) - 1
                current.copy(busy = if (running > 0) current.busy + (label to running) else current.busy - label)
            }
        }
    }

    // ── 已归档的会话 ──────────────────────────────────────────────────────────

    /** 取消归档：没有确认，直接做；失败不中断，做完记下结果并重读。 */
    suspend fun unarchive(tasks: List<JsonObject>) {
        var failed = 0
        runArchiveOperation("unarchive") { s ->
            for (task in tasks) {
                val failure = runCatching { s.unarchiveTask(task.str("workspacePath").orEmpty(), task.str("taskId").orEmpty()) }.exceptionOrNull()
                if (failure is CancellationException) throw failure
                if (failure != null) failed++
            }
        }
        _state.update { it.copy(outcome = ArchiveOutcome(tasks.size - failed, failed, 0, emptyList())) }
    }

    /**
     * 永久删除已归档的会话（[approved] 是预检通过、用户确认过的那几条）。逐条执行、逐条计数：
     * 被挡下（`status: blocked`）的算跳过，其余不是 `deleted` 的和抛错的算失败，不中断、不回滚。
     */
    suspend fun deleteArchived(approved: List<ApprovedDeletion>) {
        var succeeded = 0
        val failed = mutableListOf<String>()
        val skipped = mutableListOf<String>()
        val details = mutableListOf<String>()
        runArchiveOperation("delete") { s ->
            for (item in approved) {
                val task = item.task
                val title = task.str("title")?.takeIf { it.isNotBlank() } ?: task.str("taskId").orEmpty()
                val result = runCatching {
                    s.permanentlyDeleteArchivedTask(
                        task.str("taskId").orEmpty(), task.str("workspacePath").orEmpty(), item.revision, UUID.randomUUID().toString(),
                    )
                }.getOrElse { error -> if (error is CancellationException) throw error else null }
                when {
                    result?.str("status") == "deleted" -> succeeded++
                    result?.str("status") == "blocked" -> { skipped += title; details += "$title — ${result.str("reason").orEmpty()}" }
                    else -> { failed += title; details += "$title — ${result?.str("status") ?: StringsSettings.PROJECT_TREE_NO_RESULT}" }
                }
            }
        }
        _state.update { it.copy(outcome = ArchiveOutcome(succeeded, failed.size, skipped.size, details)) }
    }

    /** 预检一批已归档的会话（一批最多 20 条）。读不到返回 null。 */
    suspend fun previewDeletions(tasks: List<JsonObject>): JsonObject? {
        val s = services ?: return null
        return runCatching { s.previewArchivedTaskDeletions(tasks.take(PREVIEW_BATCH_SIZE)) }
            .onFailure { Log.w(TAG, "preview deletions failed", it) }
            .getOrNull()
    }

    /** 归档上的一个批次：同一时刻只允许一个（上游如此），做完无条件重读树、通知侧栏。 */
    private suspend fun runArchiveOperation(label: String, action: suspend (ZCodeServices) -> Unit) {
        val s = services ?: return
        if (_state.value.archiving) return
        _state.update { it.copy(busy = it.busy + (label to 1), error = null, outcome = null) }
        try {
            action(s)
        } finally {
            load(keepCurrent = true)
            onChange?.invoke()
            _state.update { it.copy(busy = it.busy - label) }
        }
    }

    /** 用户确认过要删的一条：任务和预检给出的版本号。 */
    class ApprovedDeletion(val task: JsonObject, val revision: String)

    /** 一批归档操作的结果：成功、失败、跳过各几条，和失败 / 跳过的说明。 */
    data class ArchiveOutcome(val succeeded: Int, val failed: Int, val skipped: Int, val details: List<String>)

    /**
     * @property tree 整个项目树（连已删除的项目和已删除的任务）；读不到时为 null
     * @property busy 正在进行的写操作（标签 → 个数）
     * @property error 最近一次失败的原因
     * @property outcome 最近一批归档操作的结果
     */
    data class State(
        val loading: Boolean = false,
        val tree: JsonObject? = null,
        val busy: Map<String, Int> = emptyMap(),
        val error: String? = null,
        val outcome: ArchiveOutcome? = null,
    ) {
        /** 归档上有批次在进行（取消归档、永久删除）。 */
        val archiving: Boolean get() = ("delete" in busy) || ("unarchive" in busy)

        /** 项目上有操作在进行（移除、恢复、改名、置顶）。 */
        val changing: Boolean get() = busy.keys.any { it in setOf("remove", "restore", "rename", "pin") }
    }

    companion object {
        private const val TAG = "ProjectTreeStore"

        /** 每次批量预检的会话数（智能体一批只做一次引用扫描，进度按批前进；协议一次最多 100 条）。 */
        const val PREVIEW_BATCH_SIZE = 20
    }
}
