package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.rpc.RpcException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** 一个逻辑帧：主题帧里 `payload` 之前的部分加 `payload` 本身。 */
data class TopicFrame(val topic: String, val fromSeq: Long, val toSeq: Long, val payload: JsonObject)

/**
 * 一个主题的帧流（协议文档 §5.3.2）：订阅、跨过「帧比订阅应答先到」的缓冲、分片拼装、序号连续性检查。
 * 会话（`conversation/<会话ID>`）和任务实时状态（`sessions-index/<工作区>`）都用它。
 *
 * 流程照上游的「ACK 激活屏障」：先开始收帧并把属于本主题的帧缓存起来，再发订阅请求；
 * 拿到应答里的 subscriptionId 之后按它筛选并顺序回放。增量帧的 fromSeq 必须等于本地已应用到的序号，
 * 出现断档就向服务端重新要一份快照。拼好的逻辑帧通过 [onFrame] 交给使用方。
 */
class TopicFeed(val topic: String, private val scope: CoroutineScope, private val onFrame: (TopicFrame) -> Unit, private val onFailed: (() -> Unit)? = null) {
    sealed interface Status {
        data object Idle : Status
        data object Subscribing : Status
        data object Subscribed : Status
        data class Failed(val message: String) : Status
    }

    private val assembler = WireAssembler()
    private val buffered = ArrayList<JsonObject>()
    private val _status = MutableStateFlow<Status>(Status.Idle)
    val status: StateFlow<Status> = _status.asStateFlow()

    /** 已应用到的序号，等于上一帧的 toSeq；-1 表示还没有快照。 */
    var seq: Long = -1
        private set

    var logEpoch: String = ""
        private set

    private var subscriptionId: String? = null
    private var listenJob: Job? = null
    private var subscribed: CompletableDeferred<Unit> = CompletableDeferred()

    /** 这次订阅是否已经得到服务端确认。 */
    suspend fun awaitSubscribed() = subscribed.await()

    /** 订阅操作：怎么收这个主题的传输帧、怎么发订阅请求（返回应答里的 subscriptionId）、断档后怎么重新同步。 */
    class Plan(
        val wire: kotlinx.coroutines.flow.Flow<JsonObject>,
        val subscribe: suspend () -> String,
        val resync: suspend (subscriptionId: String) -> Unit,
        val unsubscribe: suspend (subscriptionId: String) -> Unit,
    )

    /** 开始（或在新连接上重新开始）收帧并订阅。之前的本地状态清空。 */
    fun start(plan: Plan) {
        listenJob?.cancel()
        subscriptionId = null
        assembler.reset()
        buffered.clear()
        seq = -1
        logEpoch = ""
        subscribed = CompletableDeferred()
        _status.value = Status.Subscribing
        listenJob = scope.launch {
            plan.wire.collect { wire ->
                if (wire.str("topic") != topic) return@collect
                val frameSubscription = wire.str("subscriptionId") ?: return@collect
                val mine = subscriptionId
                if (mine == null) {
                    if (buffered.size < MAX_BUFFERED_FRAMES) buffered.add(wire)
                    return@collect
                }
                if (frameSubscription != mine) return@collect
                process(wire, plan)
            }
        }
        scope.launch { subscribe(plan) }
    }

    fun close(plan: Plan?) {
        listenJob?.cancel()
        subscribed.completeExceptionally(CancellationException("主题已关闭"))
        val current = subscriptionId ?: return
        subscriptionId = null
        if (plan != null) scope.launch { runCatching { plan.unsubscribe(current) } }
    }

    private suspend fun subscribe(plan: Plan) {
        val id = try {
            plan.subscribe()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            // 智能体还没起来的工作区订不上任务实时状态是常态（上游把它当作休眠，等运行时可用再订），只记一行。
            if ((error as? RpcException)?.code?.strOrNull() == CODE_RUNTIME_UNAVAILABLE) {
                Log.d(TAG, "subscribe $topic postponed: agent runtime is not running")
            } else {
                Log.w(TAG, "subscribe $topic failed", error)
            }
            _status.value = Status.Failed(error.message ?: "订阅失败")
            subscribed.completeExceptionally(error)
            onFailed?.invoke()
            return
        }
        if (id.isEmpty()) {
            val message = "服务端没有返回订阅标识"
            _status.value = Status.Failed(message)
            subscribed.completeExceptionally(IllegalStateException(message))
            onFailed?.invoke()
            return
        }
        subscriptionId = id
        val pending = buffered.toList()
        buffered.clear()
        pending.forEach { process(it, plan) }
        _status.value = Status.Subscribed
        subscribed.complete(Unit)
    }

    private fun process(wire: JsonObject, plan: Plan) {
        val frame = assembler.accept(wire) ?: return
        val payload = frame.sub("payload") ?: return
        val fromSeq = frame.long("fromSeq") ?: return
        val toSeq = frame.long("toSeq") ?: return
        when (payload.str("kind")) {
            KIND_SNAPSHOT -> {
                seq = toSeq
                logEpoch = payload.sub("snapshot")?.str("logEpoch") ?: logEpoch
                onFrame(TopicFrame(topic, fromSeq, toSeq, payload))
            }

            KIND_DELTAS -> {
                if (seq < 0 || fromSeq != seq) {
                    Log.w(TAG, "frame gap on $topic at $fromSeq (local $seq); requesting a snapshot")
                    requestSnapshot(plan)
                    return
                }
                seq = toSeq
                onFrame(TopicFrame(topic, fromSeq, toSeq, payload))
            }
        }
    }

    /** 向服务端重新要一份快照（投影层发现增量应用不了的时候用）。 */
    fun requestSnapshot(plan: Plan) {
        val subscription = subscriptionId ?: return
        scope.launch {
            runCatching { plan.resync(subscription) }
                .onFailure { Log.w(TAG, "resync $topic failed", it) }
        }
    }

    companion object {
        private const val TAG = "TopicFeed"
        const val KIND_SNAPSHOT = "snapshot"
        const val KIND_DELTAS = "deltas"
        private const val MAX_BUFFERED_FRAMES = 1024

        /** 服务端用来说「这个工作区的智能体还没起来」的错误码（ZCODE_AGENT_RUNTIME_UNAVAILABLE）。 */
        private const val CODE_RUNTIME_UNAVAILABLE = "ZCODE_AGENT_RUNTIME_UNAVAILABLE"
    }
}
