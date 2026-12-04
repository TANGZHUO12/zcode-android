package com.tangzhuo.zcode.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject

/**
 * 设置里「记忆」一页用的数据：工作区记忆的开关、有记忆的工作区目录（上游 `MemorySettingsSection.tsx`）。
 *
 * 开关写的是服务端的设置 `memoryEnabled`，新建会话时才下发给智能体（决定记忆工具和上下文注入）。
 * 写完顺手回写引导记录——那只是引导用的记录，失败不影响开关。
 * 目录只读 `memoryService.listProjectMemories`，记忆开关关着时不读。
 */
class MemoryStore(private val scope: CoroutineScope, private val settings: SettingsStore) {
    private var services: ZCodeServices? = null

    /** 最近一次读取的编号：迟到的读取结果不许覆盖新的。 */
    private var requestId = 0

    private val _catalog = MutableStateFlow(Catalog())
    val catalog: StateFlow<Catalog> = _catalog.asStateFlow()

    private val _saving = MutableStateFlow(false)

    /** 正在写开关。 */
    val saving: StateFlow<Boolean> = _saving.asStateFlow()

    fun bind(services: ZCodeServices) {
        this.services = services
        requestId++
        _catalog.value = Catalog()
        _saving.value = false
    }

    fun unbind() {
        services = null
        requestId++
        _catalog.value = Catalog()
        _saving.value = false
    }

    suspend fun setEnabled(enabled: Boolean) {
        _saving.value = true
        try {
            settings.update(jsonObj("memoryEnabled" to enabled))
            try {
                services?.updateOnboardingRecordPreferences(enabled)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "write onboarding record preferences failed", error)
            }
        } finally {
            _saving.value = false
        }
    }

    /** 重读目录。读取期间保留上一份的工作区列表（刷新按钮转圈）；读失败了列表清空、记下原因。 */
    suspend fun refresh() {
        val s = services ?: return
        val request = ++requestId
        _catalog.update { it.copy(loading = true, error = null) }
        try {
            val workspaces = s.listProjectMemories()
            if (request != requestId) return
            _catalog.value = Catalog(workspaces = workspaces)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (request != requestId) return
            Log.w(TAG, "list project memories failed", error)
            _catalog.value = Catalog(error = error.message ?: error.toString())
        }
    }

    /** `[{ id, label, updatedAt, files: [{ name, path, kind, size, updatedAt }] }]` */
    data class Catalog(
        val loading: Boolean = false,
        val workspaces: List<JsonObject> = emptyList(),
        val error: String? = null,
    )

    companion object {
        private const val TAG = "MemoryStore"
    }
}
