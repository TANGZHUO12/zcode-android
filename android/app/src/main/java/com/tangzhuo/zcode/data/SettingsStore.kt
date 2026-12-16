package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * 服务端的设置（上游 `hooks/useSettingService.ts` 的 `useSettings`）：一份快照，改完即存。
 *
 * 读：连上服务端读一次，打开设置页时再重读（别处也会改设置，比如最近打开的项目）。读失败时保留旧快照，只记下原因。
 * 写：`setting.update(改动)`，然后重读快照。账号相关的三个键（服务商区域、连接方式）要带旧值做并发校验，
 * 那部分在 [AccountStore]；这里是不带校验的普通设置。
 *
 * 改到三项运行时偏好（自动回答提问、模型输入输出全量留存、插件自动推荐）时，上游还会把它们同步给
 * 已经在跑的智能体，并广播给别的窗口（`syncAppRuntimePreferences`）——照做。
 */
class SettingsStore(private val scope: CoroutineScope) {
    private var services: ZCodeServices? = null

    private val _settings = MutableStateFlow<JsonObject?>(null)

    /** 服务端的全部设置；null 表示还没读到。 */
    val settings: StateFlow<JsonObject?> = _settings.asStateFlow()

    private val _loading = MutableStateFlow(false)
    val loading: StateFlow<Boolean> = _loading.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)

    /** 最近一次读取失败的原因；读成功后清掉。 */
    val error: StateFlow<String?> = _error.asStateFlow()

    fun bind(services: ZCodeServices) {
        this.services = services
        scope.launch { reload() }
    }

    fun unbind() {
        services = null
        _settings.value = null
        _error.value = null
    }

    /** 重读快照。 */
    suspend fun reload() {
        val s = services ?: return
        _loading.value = true
        try {
            _settings.value = s.getSettings()
            _error.value = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "read settings failed", error)
            _error.value = error.message ?: error.toString()
        } finally {
            _loading.value = false
        }
    }

    /** 重读快照，不等结果。 */
    fun refresh() {
        scope.launch { reload() }
    }

    /**
     * 改几项设置：[patch] 里只放要改的键。服务端收下后重读快照；失败原样抛出（`RpcException` 的原因可以直接给用户看）。
     */
    suspend fun update(patch: JsonObject) {
        val s = services ?: error(StringsSettings.SERVER_NOT_CONNECTED)
        s.updateSettings(patch)
        if (RUNTIME_PREFERENCE_KEYS.any { patch[it] != null }) {
            val current = s.getSettings()
            val preferences = jsonObj(
                "pluginAutoRecommendationEnabled" to (patch["pluginAutoRecommendationEnabled"] ?: current["pluginAutoRecommendationEnabled"] ?: JsonPrimitive(false)),
                // 自动回答提问默认是开的：没写过也算开。
                "askUserQuestionAutoResolutionEnabled" to (patch["askUserQuestionAutoResolutionEnabled"] ?: JsonPrimitive((current["askUserQuestionAutoResolutionEnabled"] as? JsonPrimitive)?.booleanOrNull != false)),
                "modelIoFullRetentionEnabled" to (patch["modelIoFullRetentionEnabled"] ?: current["modelIoFullRetentionEnabled"] ?: JsonPrimitive(false)),
            )
            s.syncRuntimePreferences(Channels.ZCodeAgent, preferences)
            s.syncRuntimePreferences(Channels.Bots, preferences)
            s.broadcast(APP_RUNTIME_PREFERENCES_CHANGED_BROADCAST_CHANNEL, preferences)
        }
        reload()
    }

    companion object {
        private const val TAG = "SettingsStore"

        /** 改了这几项偏好之后要同步给智能体的（上游 useSettings 的 update）。 */
        private val RUNTIME_PREFERENCE_KEYS = setOf("askUserQuestionAutoResolutionEnabled", "modelIoFullRetentionEnabled", "pluginAutoRecommendationEnabled")

        /** 上游 APP_RUNTIME_PREFERENCES_CHANGED_BROADCAST_CHANNEL。 */
        const val APP_RUNTIME_PREFERENCES_CHANGED_BROADCAST_CHANNEL = "settings:app-runtime-preferences"
    }
}
