package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.rpc.RpcException
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonObject

/** 一个逻辑帧：主题帧里 `payload` 之前的部分加 `payload` 本身。 */
data class TopicFrame(val topic: String, val fromSeq: Long, val toSeq: Long, val payload: JsonObject)

/**
 * 一个主题的帧流（协议文档 §5.3.2）：订阅、跨过「帧比订阅应答先到」的缓冲、分片拼装、序号连续性检查。
 * 会话（`conversation/<会话ID>`）和任务实时状态（`sessions-index/<工作区>`）都用它。
 *
 * 流程照上游的「ACK 激活屏障」：先开始收帧并把属于本主题的帧缓存起来，再发订阅请求；
 * 拿到应答里的 subscriptionId 之后按它筛选并顺序回放。
 *
 * 收到帧之后的规矩照桌面端的 `conversationProjectionStore.ts`（2026-12-07 对齐；之前的做法在锁屏后
 * 会把对话卡在半截，见下面「断档」）：
 *
 *  1. 快照 → 整体替换；
 *  2. 增量只在区间衔接时应用（`fromSeq` 等于本地已应用到的序号）。迟到的、重复的帧静默丢弃；**断档不猜**；
 *  3. 断档时本地状态没有被碰过，仍然是断点那个时刻的一致状态，所以带着这个水位去重同步，
 *     由服务端裁决只补缺的那一段（resume）还是给整份快照（snapshot）。
 *
 * 断档之后的恢复同一时刻只跑一个（桌面端的 recovery flight）：一串一起到的断档只算一次；应答回来了但恢复的
 * 那一帧一直没到，先升级成要整份快照，再不行才报「订阅失败」；请求失败按退避重试，次数用完才报错。
 */
class TopicFeed(
    val topic: String,
    private val scope: CoroutineScope,
    private val onFrame: (TopicFrame) -> Unit,
    private val onFailed: (() -> Unit)? = null,
    /** 服务端已经不认这份订阅了（比如连接换代时被挤掉）：只能整个重新订阅。 */
    private val onSubscriptionLost: (() -> Unit)? = null,
    /** 重同步失败后重试的间隔（毫秒）；测试时可以调小。 */
    private val resyncRetryDelaysMs: List<Long> = DEFAULT_RESYNC_RETRY_DELAYS_MS,
    /** 重同步应答回来之后，等恢复帧最多等多久（毫秒）。上游的逻辑帧拼装超时是 30 秒，这里是本地回环，用不了那么久。 */
    private val recoveryFrameTimeoutMs: Long = DEFAULT_RECOVERY_FRAME_TIMEOUT_MS,
    /** 记一行日志（都是「出了状况」才会记）。测试时换成不碰安卓的。 */
    private val log: (String) -> Unit = { Log.w(TAG, it) },
) {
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
    private var plan: Plan? = null
    /** 主动 close 与 listenJob 代次：只有「不是主动关掉的结束」才需要把订阅标成失效。 */
    @Volatile private var closing = false
    @Volatile private var generation = 0L
    private var subscribed: CompletableDeferred<Unit> = CompletableDeferred()

    /** 一次没有收尾的断档：补齐之前，手里的是半截的数据。 */
    val recovering: Boolean get() = recovery != null

    /** 这次订阅是否已经得到服务端确认。 */
    suspend fun awaitSubscribed() = subscribed.await()

    /** 订阅操作：怎么收这个主题的传输帧、怎么发订阅请求（返回应答里的 subscriptionId）、断档后怎么重新同步。 */
    class Plan(
        val wire: Flow<JsonObject>,
        val subscribe: suspend () -> String,
        /**
         * 断档后的恢复（上游的 `resyncConversationV4`）：带着自己手里的水位 [base]（`{logEpoch, seq}`；手里还没有
         * 一致的状态就是 null）请服务端补，[forceSnapshot] 为 true 时不要增量、要整份快照。返回应答里的模式
         * （`resume` / `snapshot`）。服务端不认这份订阅时抛出的错误信息里带 `fault.subscription.notOwned`。
         */
        val resync: suspend (subscriptionId: String, base: JsonObject?, forceSnapshot: Boolean) -> String,
        val unsubscribe: suspend (subscriptionId: String) -> Unit,
    )

    /**
     * 断档后的恢复。字段的意思照桌面端的 recovery 对象。
     *
     * **字段必须是 `@Volatile`**：收帧（[process]/[apply]）和重同步请求（[issueRecovery] 里那条协程）跑在
     * 不同线程上，普通 var 跨线程可能读到旧值——表现是「恢复帧已经到了，但另一侧还在等应答」，恢复卡在半路，
     * 界面从此不再更新（2026-12-07 单测偶发抓到，真实 App 里就是界面卡住）。
     */
    private class Recovery {
        @Volatile var requestInFlight = false
        @Volatile var ackReceived = false
        @Volatile var ackMode: String? = null
        /** 这一轮里已经有接得上的帧应用上了。 */
        @Volatile var validFrameSeen = false
        /** 恢复帧自己又断了：等应答回来就升级成要整份快照。 */
        @Volatile var upgradePending = false
        @Volatile var forceSnapshot = false
        /** 恢复帧之后在线的流又断了：这一轮收尾后再补一轮。 */
        @Volatile var postGapPending = false
        @Volatile var deadline: Job? = null
    }

    @Volatile
    private var recovery: Recovery? = null
    private var resyncFailures = 0

    /** 开始（或在新连接上重新开始）收帧并订阅。之前的本地状态清空。 */
    fun start(plan: Plan) {
        listenJob?.cancel()
        clearRecovery()
        val myGeneration = ++generation
        closing = false
        subscriptionId = null
        this.plan = plan
        assembler.reset()
        buffered.clear()
        seq = -1
        logEpoch = ""
        resyncFailures = 0
        subscribed = CompletableDeferred()
        _status.value = Status.Subscribing
        listenJob = scope.launch {
            var sinceYield = 0
            try {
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
                    // 解锁之后积压的帧会一口气涌进来：隔一阵就让一下，界面的其它事情插得进来（处理本身在订阅方给的调度器上）。
                    if (++sinceYield >= YIELD_EVERY_FRAMES) {
                        sinceYield = 0
                        yield()
                    }
                }
            } finally {
                // 连接换代会让 Flow「正常结束」，协程就这样悄悄退出。以前这里什么都不做，
                // SessionsIndex 会永远停在 Ready，重连时永远不再重订，任务摘要也就永久断流。
                // 只有被动结束才标失效；主动 close 或新一代 start 都不能被误判。
                if (myGeneration == generation && !closing && (_status.value is Status.Subscribing || _status.value is Status.Subscribed)) {
                    log("wire ended for $topic; subscription is stale and must be restarted")
                    _status.value = Status.Failed("连接已断开，需要重新订阅")
                    onFailed?.invoke()
                }
            }
        }
        scope.launch { subscribe(plan, myGeneration) }
    }

    fun close(plan: Plan?) {
        closing = true
        generation++
        listenJob?.cancel()
        subscribed.completeExceptionally(CancellationException("主题已关闭"))
        clearRecovery()
        val current = subscriptionId ?: return
        subscriptionId = null
        if (plan != null) scope.launch { runCatching { plan.unsubscribe(current) } }
    }

    private suspend fun subscribe(plan: Plan, myGeneration: Long) {
        val id = try {
            plan.subscribe()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            // 旧代失败同样不能污染新代：不能改状态、不能完成新一代的 Deferred、不能触发它的重订回调。
            if (closing || myGeneration != generation) return
            // 智能体还没起来的工作区订不上任务实时状态是常态（上游把它当作休眠，等运行时可用再订），只记一行。
            if ((error as? RpcException)?.code?.strOrNull() == CODE_RUNTIME_UNAVAILABLE) {
                log("subscribe $topic postponed: agent runtime is not running")
            } else {
                log("subscribe $topic failed: ${error.message}")
            }
            _status.value = Status.Failed(error.message ?: StringsSettings.TOPIC_SUBSCRIBE_FAILED)
            subscribed.completeExceptionally(error)
            onFailed?.invoke()
            return
        }
        // ACK 晚于 close / restart 时，服务端可能已登记成功。先补偿退订，再退出，绝不能写入新一代状态。
        if (closing || myGeneration != generation) {
            runCatching { plan.unsubscribe(id) }
            return
        }
        if (id.isEmpty()) {
            val message = StringsSettings.TOPIC_NO_SUBSCRIPTION_ID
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
        val delivery = wire.str("deliveryKind") ?: DELIVERY_ONLINE
        val flight = recovery
        when (payload.str("kind")) {
            KIND_SNAPSHOT -> apply(payload, fromSeq, toSeq)

            KIND_DELTAS -> when {
                // 手里还没有快照，增量无从对起：没有基准，只能要全量（桌面端的 deltasWithoutBase）。
                seq < 0 -> requestRecovery(plan, forceSnapshot = true, fromRecovery = delivery == DELIVERY_RECOVERY, reason = "deltasWithoutBase")

                // 迟到的、重复的帧：静默丢弃。例外：重同步补回来的那一帧可以什么都没多（本地已经是最新的），它也算数。
                toSeq <= seq -> if (delivery == DELIVERY_RECOVERY && toSeq == seq) recovery?.let { markRecoveryFrameSeen(it) } else Unit

                // 恢复进行中：在线的增量先不碰（它和恢复帧是同一段的两种投递，等恢复帧来对齐）。
                flight != null && delivery != DELIVERY_RECOVERY -> if (flight.validFrameSeen) flight.postGapPending = true

                // 断档不猜：本地状态没被这一帧碰过，带着水位去补。
                fromSeq != seq -> requestRecovery(plan, forceSnapshot = false, fromRecovery = delivery == DELIVERY_RECOVERY, reason = "applyGap")

                else -> apply(payload, fromSeq, toSeq)
            }
        }
    }

    private fun apply(payload: JsonObject, fromSeq: Long, toSeq: Long) {
        seq = toSeq
        logEpoch = payload.sub("snapshot")?.str("logEpoch") ?: logEpoch
        onFrame(TopicFrame(topic, fromSeq, toSeq, payload))
        // 这一帧接上了：恢复进行中的话，它就是等的那一帧。
        recovery?.let(::markRecoveryFrameSeen)
    }

    private fun markRecoveryFrameSeen(flight: Recovery) {
        flight.validFrameSeen = true
        settle(flight)
    }

    // ── 断档后的恢复 ────────────────────────────────────────────────────────

    /**
     * 投影层发现手里的增量应用不了（认不出的操作等）：本地状态不再可信，不要增量了，直接要一份整快照。
     * 断档的恢复不走这里，由 [process] 自己发起。
     */
    fun requestSnapshot(reason: String) {
        val current = plan ?: return
        requestRecovery(current, forceSnapshot = true, fromRecovery = false, reason)
    }

    private fun requestRecovery(plan: Plan, forceSnapshot: Boolean, fromRecovery: Boolean, reason: String) {
        val subscription = subscriptionId
        if (subscription == null) {
            // 订阅还没被确认（或者已经没了）：没有可以重同步的东西，只能整个重新订阅。
            onSubscriptionLost?.invoke()
            return
        }
        val existing = recovery
        if (existing != null) {
            if (!fromRecovery) {
                // 普通的断档（在线的流）：同一时刻只跑一个恢复，这里只记下「恢复之后又断了」。
                if (existing.validFrameSeen) existing.postGapPending = true
                return
            }
            // 恢复帧自己又断了：等应答回来就升级成要整份快照；已经在要整份快照了还断，那是补不回来了。
            if (existing.forceSnapshot) {
                failRecovery(existing, "fault.subscription.recoveryFailed")
                return
            }
            if (existing.requestInFlight || !existing.ackReceived) {
                existing.upgradePending = true
                return
            }
            if (existing.ackMode == "resume") issueRecovery(plan, existing, forceSnapshot = true)
            else failRecovery(existing, "fault.subscription.recoveryFailed")
            return
        }
        val flight = Recovery()
        recovery = flight
        log("gap on $topic at seq $seq ($reason); recovering")
        issueRecovery(plan, flight, forceSnapshot)
    }

    private fun issueRecovery(plan: Plan, flight: Recovery, forceSnapshot: Boolean) {
        flight.deadline?.cancel()
        flight.deadline = null
        flight.requestInFlight = true
        flight.ackReceived = false
        flight.ackMode = null
        flight.upgradePending = false
        flight.validFrameSeen = false
        flight.postGapPending = false
        // 手里还没有可用的快照时就对不上增量，只能要全量。
        val forced = forceSnapshot || seq < 0
        flight.forceSnapshot = forced
        val subscription = subscriptionId ?: return failRecovery(flight, "fault.subscription.notOwned")
        // 水位不变量：只有真持有那个时刻的一致状态才带 base。断掉的帧没有碰过本地状态，所以 seq 是一致的。
        val base = if (seq >= 0 && logEpoch.isNotEmpty() && !forced) jsonObj("logEpoch" to logEpoch, "seq" to seq) else null
        scope.launch {
            try {
                flight.ackMode = plan.resync(subscription, base, forced)
                if (recovery !== flight) return@launch
                flight.requestInFlight = false
                flight.ackReceived = true
                resyncFailures = 0
                settle(flight)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (recovery !== flight) return@launch
                flight.deadline?.cancel()
                flight.deadline = null
                recovery = null
                val message = error.message ?: error.toString()
                log("resync $topic failed ($message)")
                // 某一层已经不认这份订阅（连接换代时被悄悄挤掉、状态分歧）：重新订阅，由新订阅的初帧原子替换整个投影。
                if (message.contains(CODE_NOT_OWNED)) {
                    onSubscriptionLost?.invoke()
                    return@launch
                }
                // 瞬态失败：按退避再试；次数用完才报「订阅失败」，让界面上出现重新连接的按钮。
                val delayMs = resyncRetryDelaysMs.getOrNull(resyncFailures)
                resyncFailures++
                if (delayMs == null) {
                    _status.value = Status.Failed(message)
                    onFailed?.invoke()
                } else {
                    scope.launch {
                        delay(delayMs)
                        if (recovery == null && subscriptionId != null) requestRecovery(plan, forceSnapshot = forced, fromRecovery = false, reason = "resyncFailed")
                    }
                }
            }
        }
    }

    private fun settle(flight: Recovery) {
        if (recovery !== flight || !flight.ackReceived || flight.requestInFlight) return
        if (flight.upgradePending) {
            flight.deadline?.cancel()
            flight.deadline = null
            if (!flight.forceSnapshot && flight.ackMode == "resume") issueRecovery(plan ?: return, flight, forceSnapshot = true)
            else failRecovery(flight, "fault.subscription.recoveryFailed")
            return
        }
        if (flight.validFrameSeen) {
            flight.deadline?.cancel()
            flight.deadline = null
            if (flight.postGapPending) issueRecovery(plan ?: return, flight, forceSnapshot = false) else recovery = null
            return
        }
        if (flight.deadline != null) return
        // 应答回来了，但恢复的那一帧一直没到：到点先升级成要整份快照，再不行才报错。
        val current = plan ?: return
        flight.deadline = scope.launch {
            delay(recoveryFrameTimeoutMs)
            flight.deadline = null
            if (recovery !== flight || flight.validFrameSeen) return@launch
            log("recovery frame for $topic did not arrive in $recoveryFrameTimeoutMs ms")
            if (!flight.forceSnapshot) issueRecovery(current, flight, forceSnapshot = true)
            else failRecovery(flight, "fault.subscription.recoveryFrameTimedOut")
        }
    }

    private fun failRecovery(flight: Recovery, code: String) {
        if (recovery === flight) recovery = null
        flight.deadline?.cancel()
        flight.deadline = null
        log("recovery on $topic failed: $code")
        _status.value = Status.Failed(code)
        onFailed?.invoke()
    }

    private fun clearRecovery() {
        recovery?.deadline?.cancel()
        recovery = null
    }

    companion object {
        private const val TAG = "TopicFeed"
        const val KIND_SNAPSHOT = "snapshot"
        const val KIND_DELTAS = "deltas"
        /** 服务端给帧的标记：订阅后的初帧、在线的流、重同步补回来的那一帧。 */
        const val DELIVERY_INITIAL = "initial"
        const val DELIVERY_ONLINE = "online"
        const val DELIVERY_RECOVERY = "recovery"
        private const val MAX_BUFFERED_FRAMES = 1024
        /** 每处理这么多帧让一次调度器。 */
        private const val YIELD_EVERY_FRAMES = 32

        /** 服务端用来说「这个工作区的智能体还没起来」的错误码（ZCODE_AGENT_RUNTIME_UNAVAILABLE）。 */
        private const val CODE_RUNTIME_UNAVAILABLE = "ZCODE_AGENT_RUNTIME_UNAVAILABLE"

        /** 服务端用来说「不认这份订阅」的错误码。 */
        private const val CODE_NOT_OWNED = "fault.subscription.notOwned"

        val DEFAULT_RESYNC_RETRY_DELAYS_MS: List<Long> = listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L)
        const val DEFAULT_RECOVERY_FRAME_TIMEOUT_MS: Long = 15_000L
    }
}
