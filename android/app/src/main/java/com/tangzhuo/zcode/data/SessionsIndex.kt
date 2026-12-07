package com.tangzhuo.zcode.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonObject

/**
 * 一个工作区里全部会话的实时状态（`sessions-index/<工作区>`）：谁在运行、谁在等确认、最后一句的预览。
 *
 * 任务是否存在以项目树为准，这个索引只回答「现在是不是在运行」（协议文档 §4.1）。
 * 上游订阅时用 `existing-only`：只观察已经在跑的智能体，不为列表拉起进程——所以智能体还没起来时
 * 订阅会失败，等它起来（比如用户发了第一条消息）之后再订一次。
 */
class SessionsIndex(val workspacePath: String, private val scope: CoroutineScope) {
    sealed interface Status {
        /** 还没订上（智能体没起来，或者连接断了）。 */
        data object Unavailable : Status
        data object Loading : Status
        data class Ready(val sessions: List<JsonObject>) : Status
    }

    private val _status = MutableStateFlow<Status>(Status.Unavailable)
    val status: StateFlow<Status> = _status.asStateFlow()

    private var plan: TopicFeed.Plan? = null
    private var services: ZCodeServices? = null

    private val feed = TopicFeed(
        TOPIC_PREFIX + workspacePath,
        scope,
        ::apply,
        onFailed = { _status.value = Status.Unavailable },
        // 服务端不认这份订阅了：整个重新订阅。
        onSubscriptionLost = { services?.let(::start) },
    )

    val isReady: Boolean get() = _status.value is Status.Ready

    fun start(services: ZCodeServices) {
        val workspace = workspacePath
        this.services = services
        val newPlan = TopicFeed.Plan(
            wire = services.sessionsIndexFrames(workspace),
            subscribe = { services.subscribeSessionsIndex(workspace).sub("ack")?.str("subscriptionId").orEmpty() },
            resync = { subscription, base, forceSnapshot -> services.resyncSessionsIndex(workspace, subscription, base, forceSnapshot) },
            unsubscribe = { subscription -> services.unsubscribeSessionsIndex(workspace, subscription) },
        )
        plan = newPlan
        _status.value = Status.Loading
        feed.start(newPlan)
    }

    fun close() {
        feed.close(plan)
        _status.value = Status.Unavailable
    }

    private fun apply(frame: TopicFrame) {
        val payload = frame.payload
        when (payload.str("kind")) {
            TopicFeed.KIND_SNAPSHOT -> payload.sub("snapshot")?.let { snapshot ->
                _status.value = Status.Ready(snapshot.objects("sessions"))
            }

            TopicFeed.KIND_DELTAS -> {
                val current = (_status.value as? Status.Ready)?.sessions ?: emptyList()
                _status.value = Status.Ready(applySessionDeltas(current, payload.objects("deltas")))
            }
        }
    }

    companion object {
        private const val TAG = "SessionsIndex"
        const val TOPIC_PREFIX = "sessions-index/"

        /**
         * 把一批增量应用到会话列表上：`session.upserted` 整条替换，`session.removed` 只是去掉实时状态
         * （不等于任务被删了）。保持原有顺序，新会话加在末尾。
         */
        fun applySessionDeltas(sessions: List<JsonObject>, deltas: List<JsonObject>): List<JsonObject> {
            val result = ArrayList(sessions)
            for (delta in deltas) {
                when (delta.str("op")) {
                    "session.upserted" -> {
                        val session = delta.sub("session") ?: continue
                        val id = session.str("sessionId") ?: continue
                        val index = result.indexOfFirst { it.str("sessionId") == id }
                        if (index >= 0) result[index] = session else result += session
                    }

                    "session.removed" -> {
                        val id = delta.str("sessionId") ?: continue
                        result.removeAll { it.str("sessionId") == id }
                    }
                }
            }
            return result
        }
    }
}
