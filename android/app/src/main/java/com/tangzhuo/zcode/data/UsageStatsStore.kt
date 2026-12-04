package com.tangzhuo.zcode.data

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject
import java.util.TimeZone

/** 两个用量接口的范围取值：累计、近 7 日、近 30 日（应用用量的「近 7 日」实际是今天在内的 8 个自然日）。 */
object UsageRanges {
    const val ALL = "all"
    const val D7 = "7d"
    const val D30 = "30d"
}

/**
 * 设置里「使用统计」的数据（上游 `hooks/useUsageStats.ts`）：应用用量（本地智能体的 SQLite 统计）和套餐用量（官方接口）。
 *
 * 应用用量没有缓存：进页面或换范围就请求（累计 + 当前范围），换范围时留着上一份。
 * 套餐用量按范围缓存一分钟（上游如此），失败就清掉快照。权益快照走 [ProviderStore]（它有一分钟共享窗口）。
 */
class UsageStatsStore {
    private var services: ZCodeServices? = null
    private val gate = RequestGate()

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    /** 套餐用量上次取到的时刻（按范围），用来做一分钟的缓存。 */
    private val codingPlanFetchedAt = mutableMapOf<String, Long>()

    fun bind(services: ZCodeServices) {
        this.services = services
    }

    fun unbind() {
        services = null
        gate.invalidate()
        codingPlanFetchedAt.clear()
        _state.value = State()
    }

    /** 设备的时区标识，两个接口都要带。 */
    fun timeZone(): String = TimeZone.getDefault().id

    /** 读应用用量：累计和当前范围两个快照。[keepCurrent] 为 true 时读取期间留着上一份（刷新、换范围）。 */
    suspend fun loadApp(range: String = _state.value.range, keepCurrent: Boolean = false) {
        val s = services ?: return
        val ticket = gate.open()
        _state.update { current ->
            if (keepCurrent) current.copy(loadingApp = true, range = range, appError = null) else State(loadingApp = true, range = range)
        }
        val zone = timeZone()
        val lifetime = runCatching { s.appUsageSnapshot(UsageRanges.ALL, zone) }
        val ranged = runCatching { s.appUsageSnapshot(range, zone) }
        for (result in listOf(lifetime, ranged)) result.exceptionOrNull()?.let { if (it is CancellationException) throw it }
        if (!gate.isCurrent(ticket)) return
        val failure = (lifetime.exceptionOrNull() ?: ranged.exceptionOrNull())?.let { it.message ?: it.toString() }
        _state.update { current ->
            current.copy(
                loadingApp = false,
                lifetime = lifetime.getOrNull() ?: current.lifetime,
                ranged = ranged.getOrNull() ?: current.ranged,
                appError = failure,
            )
        }
    }

    /**
     * 读套餐用量：要先有查询身份（`usageEntitlementTarget`）。身份变了（换连接方式、登出）就当没取过。
     * 一分钟内重复要同一个范围直接用缓存的；[force] 绕过。失败清空快照。
     */
    suspend fun loadCodingPlan(range: String, target: EntitlementTarget?, force: Boolean = false) {
        val s = services ?: return
        if (target == null) {
            // 这家账号现在没有套餐可问：清掉，页面据此显示「当前连接方式未使用编程套餐」。
            _state.update { it.copy(codingPlan = null, codingPlanError = null, codingPlanTarget = null, codingPlanRange = range, codingPlanFetchedAt = 0L) }
            return
        }
        if (_state.value.codingPlanTarget != target) codingPlanFetchedAt.clear()
        val now = System.currentTimeMillis()
        val fresh = !force && now - (codingPlanFetchedAt[range] ?: 0L) < CODING_PLAN_TTL_MS && _state.value.codingPlan?.str("range") == range
        if (fresh && _state.value.codingPlan != null) {
            _state.update { it.copy(codingPlanTarget = target, codingPlanRange = range) }
            return
        }
        val ticket = gate.open()
        _state.update { it.copy(loadingCodingPlan = true, codingPlanError = null, codingPlanTarget = target, codingPlanRange = range) }
        try {
            val snapshot = s.codingPlanUsageSnapshot(range, target, timeZone())
            if (!gate.isCurrent(ticket)) return
            codingPlanFetchedAt[range] = now
            _state.update { it.copy(loadingCodingPlan = false, codingPlan = snapshot, codingPlanFetchedAt = now) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (!gate.isCurrent(ticket)) return
            Log.w(TAG, "read the coding plan usage failed", error)
            codingPlanFetchedAt.remove(range)
            // 失败清空快照，只剩错误条（上游如此）。
            _state.update { it.copy(loadingCodingPlan = false, codingPlan = null, codingPlanError = error.message ?: error.toString(), codingPlanFetchedAt = 0L) }
        }
    }

    /**
     * @property range 应用用量当前的范围（7d 或 30d；默认 7d）
     * @property lifetime 累计的应用用量（五项摘要和热力图挂在这上面，不受范围影响）
     * @property ranged 当前范围的应用用量（每日趋势、模型用量）
     * @property appError 应用用量最近一次失败的原因
     * @property codingPlan 套餐用量；没取到时为 null
     * @property codingPlanRange 套餐用量当前的范围
     * @property codingPlanTarget 上次取套餐用量时的身份；null 表示这家账号现在没有套餐可问
     * @property codingPlanError 套餐用量最近一次失败的原因
     */
    data class State(
        val loadingApp: Boolean = false,
        val range: String = UsageRanges.D7,
        val lifetime: JsonObject? = null,
        val ranged: JsonObject? = null,
        val appError: String? = null,
        val loadingCodingPlan: Boolean = false,
        val codingPlan: JsonObject? = null,
        val codingPlanRange: String = UsageRanges.D7,
        val codingPlanTarget: EntitlementTarget? = null,
        val codingPlanError: String? = null,
        /** 套餐用量最近一次读成功的时刻（0 = 还没读到过）。 */
        val codingPlanFetchedAt: Long = 0L,
    )

    companion object {
        private const val TAG = "UsageStatsStore"

        /** 套餐用量的缓存时长（上游 WeakMap 缓存的 TTL）。 */
        const val CODING_PLAN_TTL_MS = 60_000L
    }
}
