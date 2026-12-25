package com.tangzhuo.zcode.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.long
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections

/**
 * 主题帧流收到帧之后的规矩（照桌面端的 conversationProjectionStore）：快照整体替换、增量只在对得上时应用、
 * 迟到和重复的帧丢弃、断档只补一次并且带水位、恢复不来会升级、订阅作废了就重新订阅。
 * 背景是 2026-12-07 用户在小米上遇到的：锁屏期间任务跑完，解锁后对话停在半截（`docs/02`「与服务端的连接」）。
 *
 * 收帧和处理都在后台线程上（和 App 里一样），所以这里每发一批帧都要等到它真的落到 [frames] 上再断言。
 */
class TopicFeedTest {
    /** 默认的调度器：收帧、处理、计时器各走各的线程，和 App 里的情形一致。 */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val wire = Channel<JsonObject>(Channel.UNLIMITED)
    private val frames = Collections.synchronizedList(ArrayList<TopicFrame>())
    private val logs = Collections.synchronizedList(ArrayList<String>())

    @After
    fun tearDown() {
        scope.cancel()
        wire.close()
    }

    /** 一次重同步请求：带的水位、有没有强制要整份快照。 */
    private data class Resync(val base: JsonObject?, val forceSnapshot: Boolean)

    /** 建一个主题帧流并订阅好。[resync] 决定重同步怎么应答（默认回 resume）。第二个返回值是收到的重同步请求。 */
    private fun feed(
        resync: suspend (Resync) -> String = { "resume" },
        onLost: () -> Unit = {},
        retryDelays: List<Long> = listOf(1L, 1L),
        frameTimeout: Long = 60_000L,
    ): Pair<TopicFeed, MutableList<Resync>> {
        val calls = Collections.synchronizedList(ArrayList<Resync>())
        val feed = TopicFeed(
            TOPIC,
            scope,
            { frames += it },
            onSubscriptionLost = onLost,
            resyncRetryDelaysMs = retryDelays,
            recoveryFrameTimeoutMs = frameTimeout,
            log = { logs += it },
        )
        feed.start(
            TopicFeed.Plan(
                wire = wire.receiveAsFlow(),
                subscribe = { SUBSCRIPTION },
                resync = { _, base, forceSnapshot -> Resync(base, forceSnapshot).also { calls += it }.let { resync(it) } },
                unsubscribe = {},
            ),
        )
        // 订阅的协程和收帧的协程都在后台线程上：等到订阅真的建起来，再往里发帧。
        await("订阅建立") { feed.status.value is TopicFeed.Status.Subscribed }
        return feed to calls
    }

    /**
     * 等某个条件成立。按真实时间轮询、每次都让出线程：收帧、处理、计时器各在后台线程上，
     * 在测试线程上死等是等不到的（2026-12-07 测试就是这么卡住的）。
     */
    private fun await(what: String, timeoutMs: Long = 10_000L, condition: () -> Boolean) {
        val deadline = System.nanoTime() + timeoutMs * 1_000_000
        while (!condition()) {
            if (System.nanoTime() > deadline) throw AssertionError("等不到：$what（${timeoutMs} ms）")
            Thread.sleep(2)
        }
    }

    /** 给「不该发生的事」留一点发酵的时间，再断言。 */
    private fun settle(millis: Long = 150) = Thread.sleep(millis)

    /** 传输帧（服务端推下来的外壳），里面是一帧完整的主题帧。 */
    private fun frame(from: Long, to: Long, kind: String, delivery: String? = null): JsonObject = Json.parseToJsonElement(
        """
        {
          "kind": "complete",
          "topic": "$TOPIC",
          "subscriptionId": "$SUBSCRIPTION",
          ${delivery?.let { "\"deliveryKind\": \"$it\"," } ?: ""}
          "frame": {
            "topic": "$TOPIC",
            "fromSeq": $from,
            "toSeq": $to,
            "sentAt": 0,
            "payload": ${if (kind == TopicFeed.KIND_SNAPSHOT) """
              {"kind": "snapshot", "snapshot": {"seq": $to, "logEpoch": "$EPOCH", "rows": {"window": []}}}""" else """
              {"kind": "deltas", "deltas": []}"""}
          }
        }
        """.trimIndent(),
    ).jsonObject

    private fun applied() = frames.map { it.fromSeq to it.toSeq }

    @Test
    fun `late and duplicate frames are dropped without asking for a resync`() {
        val (feed, calls) = feed()
        wire.trySend(frame(0, 5, TopicFeed.KIND_SNAPSHOT, TopicFeed.DELIVERY_INITIAL))
        wire.trySend(frame(5, 7, TopicFeed.KIND_DELTAS))
        await("两帧应用上") { applied().size == 2 }
        // 迟到的一帧、重复的一帧：都丢掉，不去要快照。
        wire.trySend(frame(3, 6, TopicFeed.KIND_DELTAS))
        wire.trySend(frame(5, 7, TopicFeed.KIND_DELTAS))
        settle()
        assertEquals(listOf(0L to 5L, 5L to 7L), applied())
        assertEquals(0, calls.size)
        assertEquals(7L, feed.seq)
        assertFalse(feed.recovering)
    }

    @Test
    fun `a gap is recovered once, carrying the local watermark`() {
        val (feed, calls) = feed()
        wire.trySend(frame(0, 5, TopicFeed.KIND_SNAPSHOT, TopicFeed.DELIVERY_INITIAL))
        await("快照应用上") { applied().size == 1 }
        // 7 开始：6 那一段没收到，是断档。
        wire.trySend(frame(7, 9, TopicFeed.KIND_DELTAS))
        await("发出了重同步请求") { calls.size == 1 }
        assertEquals(EPOCH, calls[0].base?.str("logEpoch"))
        assertEquals(5L, calls[0].base?.long("seq"))
        assertFalse(calls[0].forceSnapshot)
        assertTrue(feed.recovering)
        // 恢复还没回来，又来了对不上的在线帧：不再发请求。
        wire.trySend(frame(12, 14, TopicFeed.KIND_DELTAS))
        settle()
        assertEquals(1, calls.size)
        // 服务端从水位 5 续传：这一帧接上了。
        wire.trySend(frame(5, 9, TopicFeed.KIND_DELTAS, TopicFeed.DELIVERY_RECOVERY))
        // 序号先变、恢复的标记后清（中间要先更新界面数据）：两样都到位才算收尾，不能只等序号。
        await("恢复帧应用上、恢复收尾") { feed.seq == 9L && !feed.recovering }
        assertEquals(1, calls.size)
        // 之后在线的流又断了（10、11 没收到）：再补一轮，水位是现在的 9。
        wire.trySend(frame(12, 14, TopicFeed.KIND_DELTAS))
        await("第二轮重同步") { calls.size == 2 }
        assertEquals(9L, calls[1].base?.long("seq"))
        wire.trySend(frame(9, 14, TopicFeed.KIND_DELTAS, TopicFeed.DELIVERY_RECOVERY))
        // 序号先变、恢复的标记后清（中间要先更新界面数据）：两样都到位才算收尾，不能只等序号。
        await("第二轮恢复上、恢复收尾") { feed.seq == 14L && !feed.recovering }
    }

    @Test
    fun `a burst of gapped frames is one recovery`() {
        val (feed, calls) = feed()
        wire.trySend(frame(0, 5, TopicFeed.KIND_SNAPSHOT, TopicFeed.DELIVERY_INITIAL))
        await("快照应用上") { applied().size == 1 }
        repeat(200) { index -> wire.trySend(frame(10L + index, 11L + index, TopicFeed.KIND_DELTAS)) }
        await("发出了重同步请求") { calls.size >= 1 }
        settle()
        assertEquals(1, calls.size)
        wire.trySend(frame(5, 210, TopicFeed.KIND_DELTAS, TopicFeed.DELIVERY_RECOVERY))
        // 序号先变、恢复的标记后清（中间要先更新界面数据）：两样都到位才算收尾，不能只等序号。
        await("恢复帧应用上、恢复收尾") { feed.seq == 210L && !feed.recovering }
        assertEquals(1, calls.size)
    }

    @Test
    fun `deltas before any snapshot ask for a full snapshot`() {
        val (feed, calls) = feed()
        wire.trySend(frame(0, 3, TopicFeed.KIND_DELTAS))
        await("发出了重同步请求") { calls.size == 1 }
        assertNull(calls[0].base)
        assertTrue(calls[0].forceSnapshot)
        wire.trySend(frame(0, 3, TopicFeed.KIND_SNAPSHOT, TopicFeed.DELIVERY_RECOVERY))
        // 序号先变、恢复的标记后清（中间要先更新界面数据）：两样都到位才算收尾，不能只等序号。
        await("快照应用上、恢复收尾") { feed.seq == 3L && !feed.recovering }
    }

    @Test
    fun `an empty recovery frame still counts as recovered`() {
        val (feed, calls) = feed()
        wire.trySend(frame(0, 5, TopicFeed.KIND_SNAPSHOT, TopicFeed.DELIVERY_INITIAL))
        await("快照应用上") { applied().size == 1 }
        wire.trySend(frame(7, 9, TopicFeed.KIND_DELTAS))
        await("发出了重同步请求") { calls.size == 1 }
        // 服务端补回来的这一帧什么都没有多：本地已经是最新的，也算恢复了。
        wire.trySend(frame(5, 5, TopicFeed.KIND_DELTAS, TopicFeed.DELIVERY_RECOVERY))
        await("恢复收尾") { !feed.recovering }
        assertEquals(1, calls.size)
    }

    @Test
    fun `a failed resync is retried with backoff and then reported`() {
        var attempts = 0
        val (feed, calls) = feed(resync = { attempts++; throw IllegalStateException("boom $attempts") })
        wire.trySend(frame(0, 5, TopicFeed.KIND_SNAPSHOT, TopicFeed.DELIVERY_INITIAL))
        await("快照应用上") { applied().size == 1 }
        wire.trySend(frame(7, 9, TopicFeed.KIND_DELTAS))
        await("重试用完、报订阅失败") { feed.status.value is TopicFeed.Status.Failed }
        // 头一次加两次重试。
        assertEquals(3, calls.size)
        assertEquals("boom 3", (feed.status.value as TopicFeed.Status.Failed).message)
        assertFalse(feed.recovering)
    }

    @Test
    fun `a subscription the server no longer owns is resubscribed`() {
        var lost = 0
        val (feed, calls) = feed(resync = { throw IllegalStateException("fault.subscription.notOwned") }, onLost = { lost++ })
        wire.trySend(frame(0, 5, TopicFeed.KIND_SNAPSHOT, TopicFeed.DELIVERY_INITIAL))
        await("快照应用上") { applied().size == 1 }
        wire.trySend(frame(7, 9, TopicFeed.KIND_DELTAS))
        await("重新订阅") { lost == 1 }
        assertEquals(1, calls.size)
        assertFalse(feed.recovering)
        // 报错之后不能停在「订阅失败」上：它是靠重新订阅解决的。
        assertTrue(feed.status.value is TopicFeed.Status.Subscribed)
    }

    @Test
    fun `a recovery frame that never comes escalates to a full snapshot and then fails`() {
        val (feed, calls) = feed(frameTimeout = 30L)
        wire.trySend(frame(0, 5, TopicFeed.KIND_SNAPSHOT, TopicFeed.DELIVERY_INITIAL))
        await("快照应用上") { applied().size == 1 }
        wire.trySend(frame(7, 9, TopicFeed.KIND_DELTAS))
        await("升级成要整份快照") { calls.size == 2 }
        assertTrue(calls[1].forceSnapshot)
        assertNull(calls[1].base)
        // 整份快照也没来：报失败。
        await("等不到恢复帧、报订阅失败") { feed.status.value is TopicFeed.Status.Failed }
        assertEquals("fault.subscription.recoveryFrameTimedOut", (feed.status.value as TopicFeed.Status.Failed).message)
        assertFalse(feed.recovering)
    }

    @Test
    fun `a wire that ends normally marks the subscription as failed instead of staying subscribed`() {
        // 断线重连的根因回归：RpcClient 会把事件管道「正常关闭」，以前 collect 一结束就什么都不做，
        // SessionsIndex 永远停在 Ready，重连时永远不再重订，任务摘要永久断流。
        var failed = 0
        val feed = TopicFeed(
            TOPIC,
            scope,
            { frames += it },
            onFailed = { failed++ },
            onSubscriptionLost = {},
            resyncRetryDelaysMs = listOf(1L, 1L),
            log = { logs += it },
        )
        feed.start(
            TopicFeed.Plan(
                wire = wire.receiveAsFlow(),
                subscribe = { SUBSCRIPTION },
                resync = { _, _, _ -> "resume" },
                unsubscribe = {},
            ),
        )
        await("订阅建立") { feed.status.value is TopicFeed.Status.Subscribed }
        // 不是调用方主动 feed.close：模拟连接换代时 wire 被正常关闭。
        wire.close()
        await("静默结束被标为失效") { feed.status.value is TopicFeed.Status.Failed && failed == 1 }
    }

    @Test
    fun `a wire ending before the subscribe ack also marks the feed failed`() {
        var failed = 0
        val never = CompletableDeferred<String>()
        val feed = TopicFeed(TOPIC, scope, {}, onFailed = { failed++ }, log = { logs += it })
        feed.start(TopicFeed.Plan(wire = wire.receiveAsFlow(), subscribe = { never.await() }, resync = { _, _, _ -> "resume" }, unsubscribe = {}))
        wire.close()
        await("订阅前就断流") { feed.status.value is TopicFeed.Status.Failed && failed == 1 }
        never.cancel()
    }

    @Test
    fun `a late subscribe ack is unsubscribed after close and cannot revive the feed`() {
        val ack = CompletableDeferred<String>()
        val started = CompletableDeferred<Unit>()
        val unsubscribed = Collections.synchronizedList(ArrayList<String>())
        val feed = TopicFeed(TOPIC, scope, {}, log = { logs += it })
        val plan = TopicFeed.Plan(
            wire = wire.receiveAsFlow(),
            subscribe = { started.complete(Unit); ack.await() },
            resync = { _, _, _ -> "resume" },
            unsubscribe = { unsubscribed += it },
        )
        feed.start(plan)
        await("订阅请求已发出") { started.isCompleted }
        feed.close(plan)
        ack.complete("late-subscription")
        await("晚到 ACK 补偿退订") { unsubscribed == listOf("late-subscription") }
        assertFalse(feed.status.value is TopicFeed.Status.Subscribed)
    }

    @Test
    fun `an old subscribe ack cannot overwrite a restarted generation`() {
        val firstAck = CompletableDeferred<String>()
        val secondAck = CompletableDeferred<String>()
        val firstStarted = CompletableDeferred<Unit>()
        val secondStarted = CompletableDeferred<Unit>()
        val unsubscribed = Collections.synchronizedList(ArrayList<String>())
        val feed = TopicFeed(TOPIC, scope, {}, log = { logs += it })
        val first = TopicFeed.Plan(wire = wire.receiveAsFlow(), subscribe = { firstStarted.complete(Unit); firstAck.await() }, resync = { _, _, _ -> "resume" }, unsubscribe = { unsubscribed += it })
        val second = TopicFeed.Plan(wire = wire.receiveAsFlow(), subscribe = { secondStarted.complete(Unit); secondAck.await() }, resync = { _, _, _ -> "resume" }, unsubscribe = { unsubscribed += it })
        feed.start(first)
        await("第一代开始") { firstStarted.isCompleted }
        feed.start(second)
        await("第二代开始") { secondStarted.isCompleted }
        firstAck.complete("old")
        await("旧代退订") { unsubscribed == listOf("old") }
        secondAck.complete("new")
        await("新代才许就绪") { feed.status.value is TopicFeed.Status.Subscribed }
        assertEquals(listOf("old"), unsubscribed)
    }

    @Test
    fun `an old subscribe failure cannot fail a newer generation`() {
        val oldAck = CompletableDeferred<String>()
        val newAck = CompletableDeferred<String>()
        val oldStarted = CompletableDeferred<Unit>()
        val newStarted = CompletableDeferred<Unit>()
        var failed = 0
        val feed = TopicFeed(TOPIC, scope, {}, onFailed = { failed++ }, log = { logs += it })
        val oldPlan = TopicFeed.Plan(wire = wire.receiveAsFlow(), subscribe = { oldStarted.complete(Unit); oldAck.await() }, resync = { _, _, _ -> "resume" }, unsubscribe = {})
        val newPlan = TopicFeed.Plan(wire = wire.receiveAsFlow(), subscribe = { newStarted.complete(Unit); newAck.await() }, resync = { _, _, _ -> "resume" }, unsubscribe = {})
        feed.start(oldPlan)
        await("旧代开始") { oldStarted.isCompleted }
        feed.start(newPlan)
        await("新代开始") { newStarted.isCompleted }
        oldAck.completeExceptionally(IllegalStateException("old failure"))
        newAck.complete("new")
        await("新代正常就绪") { feed.status.value is TopicFeed.Status.Subscribed }
        assertEquals(0, failed)
    }

    companion object {
        private const val TOPIC = "conversation/s1"
        private const val SUBSCRIPTION = "sub-1"
        private const val EPOCH = "epoch-1"
    }
}
