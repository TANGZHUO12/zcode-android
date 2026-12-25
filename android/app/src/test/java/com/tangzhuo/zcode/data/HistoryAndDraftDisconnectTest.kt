package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.rpc.RPC_FRAME_HEADER_SIZE
import com.tangzhuo.zcode.rpc.RpcClient
import com.tangzhuo.zcode.rpc.RpcCodec
import com.tangzhuo.zcode.rpc.RpcException
import com.tangzhuo.zcode.rpc.RpcTransport
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * P0-9 正向回归：prependRows 空窗口、loadOlder RPC 错误/假死/取消/Log 抛错、补偿删除有界不重试、
 * RpcClient pending 清理与迟到响应忽略、以及和更新3 TopicFeed 断流处理的集成。
 */
class HistoryAndDraftDisconnectTest {
    private val scopes = Collections.synchronizedList(mutableListOf<CoroutineScope>())

    private fun newScope(handler: CoroutineExceptionHandler? = null): CoroutineScope {
        val job = SupervisorJob()
        val scope = if (handler != null) CoroutineScope(job + Dispatchers.Default + handler) else CoroutineScope(job + Dispatchers.Default)
        scopes.add(scope)
        return scope
    }

    private fun cleanup() {
        synchronized(scopes) { scopes.toList() }.forEach { it.cancel() }
        scopes.clear()
    }

    @org.junit.After
    fun tearDown() {
        cleanup()
    }

    // ── prependRows ─────────────────────────────────────────────────────

    @Test
    fun `prependRows on empty snapshot deleted-all rows and reset returns false without changing atTop`() {
        val reducer = ConversationReducer()
        reducer.applySnapshot(reducerSnapshot(1L, null))
        assertTrue(reducer.hasSnapshot)
        assertTrue(reducer.atTop)
        assertFalse(reducer.prependRows(listOf(row(4)), hasMore = true))
        assertFalse(reducer.prependRows(listOf(row(4)), hasMore = false))
        assertFalse(reducer.prependRows(emptyList(), hasMore = false))
        assertTrue("空窗口 atTop 保持 true，不被前插失败改掉", reducer.atTop)
        assertTrue(reducer.buildModel("s").rows.isEmpty())

        val cleared = ConversationReducer()
        cleared.applySnapshot(reducerSnapshot(20L, 1L, row(5), row(6)))
        assertFalse(cleared.atTop)
        assertTrue(cleared.applyDeltas(20L, 21L, listOf(jsonObj("op" to ConversationReducer.OP_ROW_REMOVED, "fromRowId" to 1L))))
        assertTrue(cleared.hasSnapshot)
        assertTrue(cleared.buildModel("s").rows.isEmpty())
        assertFalse(cleared.prependRows(listOf(row(2)), hasMore = true))
        assertFalse(cleared.prependRows(emptyList(), hasMore = false))
        assertTrue(cleared.atTop)

        cleared.reset()
        assertFalse(cleared.prependRows(listOf(row(2)), hasMore = false))

        // 正常前插不受影响
        val normal = ConversationReducer()
        normal.applySnapshot(reducerSnapshot(10L, 1L, row(5), row(6)))
        assertTrue(normal.prependRows(listOf(row(3), row(4)), hasMore = true))
        assertEquals(listOf(3L, 4L, 5L, 6L), normal.buildModel("s").rows.map { it.rowId })
    }

    // ── loadOlder ───────────────────────────────────────────────────────

    @Test
    fun `loadOlder RPC error and connection close return false reset flag and never escape launch`() = runBlocking {
        for (mode in listOf("rpc-error", "connection-close")) {
            val uncaught = Collections.synchronizedList(mutableListOf<Throwable>())
            val scope = newScope(CoroutineExceptionHandler { _, t -> uncaught += t })
            val transport = FakeTransport()
            val services = ZCodeServices(RpcClient(transport, scope), "4.0.0")
            val session = ConversationSession(SESSION_ID, WORKSPACE, null, scope)
            session.start(services)
            openInitialSnapshot(transport, session)

            when (mode) {
                "rpc-error" -> transport.onHistoryRequest = { id -> transport.respondPromiseError(id, "boom"); true }
                "connection-close" -> transport.onHistoryRequest = { transport.dropConnection(IOException("socket closed")); true }
            }

            val deferred = scope.async { session.loadOlder() }
            val result = withTimeout(3_000) { deferred.await() }
            assertFalse("$mode should return false", result)
            assertFalse(session.loadingOlder.value)
            assertTrue("no exception may escape launch/async boundary: $uncaught", uncaught.isEmpty())
            if (mode == "connection-close") {
                // 连接断开后 feed 标记失效（更新3 TopicFeed 逻辑）
                withTimeout(3_000) { session.status.first { it is TopicFeed.Status.Failed } }
            }
        }
    }

    @Test
    fun `loadOlder hang times out to false resets flag and logs without infinite wait`() = runBlocking {
        val scope = newScope()
        val transport = FakeTransport()
        val session = ConversationSession(SESSION_ID, WORKSPACE, null, scope, commandTimeoutMs = 5_000, olderPageTimeoutMs = 250)
        session.start(ZCodeServices(RpcClient(transport, scope), "4.0.0"))
        openInitialSnapshot(transport, session)
        transport.onHistoryRequest = { true /* never answer */ }

        val began = System.currentTimeMillis()
        val returned = withTimeout(2_000) { session.loadOlder() }
        val elapsed = System.currentTimeMillis() - began
        assertFalse(returned)
        assertTrue("should stop waiting near 250ms timeout, took ${elapsed}ms", elapsed in 150..1800)
        assertFalse(session.loadingOlder.value)
        assertNull(transport.closed.get())
    }

    @Test
    fun `loadOlder Log throwing stub cannot kill coroutine on timeout or RPC error`() = runBlocking {
        val throwingLog: (String, Throwable?) -> Unit = { _, _ -> throw IllegalStateException("android.util.Log stub threw not-mocked") }
        // 超时路径 + Log 抛错
        run {
            val scope = newScope()
            val transport = FakeTransport()
            val session = ConversationSession(
                SESSION_ID, WORKSPACE, null, scope,
                olderPageTimeoutMs = 200,
                logWarn = throwingLog,
            )
            session.start(ZCodeServices(RpcClient(transport, scope), "4.0.0"))
            openInitialSnapshot(transport, session)
            transport.onHistoryRequest = { true }
            assertFalse(withTimeout(2_000) { session.loadOlder() })
            assertFalse(session.loadingOlder.value)
        }
        // RPC 异常路径 + Log 抛错
        run {
            val scope = newScope()
            val transport = FakeTransport()
            val session = ConversationSession(
                SESSION_ID, WORKSPACE, null, scope,
                olderPageTimeoutMs = 5_000,
                logWarn = throwingLog,
            )
            session.start(ZCodeServices(RpcClient(transport, scope), "4.0.0"))
            openInitialSnapshot(transport, session)
            transport.onHistoryRequest = { id -> transport.respondPromiseError(id, "rpc boom"); true }
            assertFalse(withTimeout(2_000) { session.loadOlder() })
            assertFalse(session.loadingOlder.value)
        }
    }

    @Test
    fun `loadOlder external cancellation is rethrown unchanged and finally resets flag`() = runBlocking {
        val scope = newScope()
        val transport = FakeTransport()
        val session = ConversationSession(SESSION_ID, WORKSPACE, null, scope, olderPageTimeoutMs = 15_000L)
        session.start(ZCodeServices(RpcClient(transport, scope), "4.0.0"))
        openInitialSnapshot(transport, session)
        transport.onHistoryRequest = { true }

        val caught = AtomicReference<Throwable?>(null)
        val job = scope.launch {
            try {
                session.loadOlder()
            } catch (ce: CancellationException) {
                caught.set(ce)
                throw ce
            }
        }
        withTimeout(2_000) { session.loadingOlder.first { it } }
        assertNotNull(transport.historyRequestIds.poll(2, TimeUnit.SECONDS))
        job.cancelAndJoin()
        assertTrue(job.isCancelled)
        assertTrue("外部 CancellationException 必须原样抛出", caught.get() is CancellationException)
        assertFalse(session.loadingOlder.value)
    }

    @Test
    fun `loadOlder empty window cleared in flight triggers at most one snapshot and no loop`() = runBlocking {
        val scope = newScope()
        val transport = FakeTransport()
        val session = ConversationSession(SESSION_ID, WORKSPACE, null, scope, olderPageTimeoutMs = 5_000)
        session.start(ZCodeServices(RpcClient(transport, scope), "4.0.0"))
        openInitialSnapshot(transport, session)

        transport.autoSnapshotOnResync = true
        val pendingHistoryId = AtomicInteger(-1)
        val answerGate = CountDownLatch(1)
        transport.onHistoryRequest = { id ->
            pendingHistoryId.set(id)
            check(answerGate.await(3, TimeUnit.SECONDS))
            false // 由 FakeTransport 在回调返回后统一发送 historyReply
        }

        val result = scope.async { session.loadOlder() }
        assertTrue(transport.historyRequestIds.poll(3, TimeUnit.SECONDS) != null)
        withTimeout(2_000) { session.loadingOlder.first { it } }
        // 在途分页时把行全部删光：reducer 有快照但 rows 为空
        transport.pushTopicFrame(10L, 11L, TopicFeed.DELIVERY_ONLINE, deltasPayload(listOf(
            jsonObj("op" to ConversationReducer.OP_ROW_REMOVED, "fromRowId" to 1L),
        )))
        withTimeout(3_000) { session.model.first { it != null && it.rows.isEmpty() } }

        transport.historyReply = jsonObj("atLogEpoch" to EPOCH, "rows" to listOf(row(3)), "hasMore" to true)
        answerGate.countDown()
        assertFalse(withTimeout(3_000) { result.await() })
        assertFalse(session.loadingOlder.value)

        // 强制快照已请求（forceSnapshot=true），恢复快照帧也已应用并 settle：后续不再无限重拉。
        val firstResync = transport.resyncCalls.firstOrNull() ?: transport.awaitFirstResync()
        assertNotNull(firstResync)
        delay(500)
        assertEquals("只能发起一次强制快照恢复，不能循环重拉", 1, transport.resyncCalls.size)
        assertTrue(transport.resyncForceFlags.all { it })
    }

    @Test
    fun `loadOlder epoch mismatch and overlapping prepend mismatch request snapshot once`() = runBlocking {
        val scope = newScope()
        val transport = FakeTransport()
        val session = ConversationSession(SESSION_ID, WORKSPACE, null, scope)
        session.start(ZCodeServices(RpcClient(transport, scope), "4.0.0"))
        openInitialSnapshot(transport, session)
        transport.autoSnapshotOnResync = true

        transport.historyReply = jsonObj("atLogEpoch" to "other-epoch", "rows" to listOf(row(3)), "hasMore" to true)
        assertFalse(withTimeout(3_000) { session.loadOlder() })
        assertFalse(session.loadingOlder.value)
        withTimeout(2_000) { while (transport.resyncCalls.size < 1) delay(20) }
        delay(300)
        assertEquals(1, transport.resyncCalls.size)
    }

    @Test
    fun `TopicFeed stream ending marks subscription failed and loadOlder after disconnect recovers cleanly`() = runBlocking {
        val scope = newScope()
        val transport = FakeTransport()
        val rpc = RpcClient(transport, scope)
        val session = ConversationSession(SESSION_ID, WORKSPACE, null, scope, olderPageTimeoutMs = 1_000)
        session.start(ZCodeServices(rpc, "4.0.0"))
        openInitialSnapshot(transport, session)
        assertTrue(session.status.value is TopicFeed.Status.Subscribed)

        // 模拟更新3 断流场景：RPC 连接断开，events Flow 正常结束，TopicFeed 不能把状态一直留在 Subscribed。
        transport.dropConnection(IOException("wifi switched"))
        withTimeout(3_000) { session.status.first { it is TopicFeed.Status.Failed } }
        assertFalse(session.loadOlder())
        assertFalse(session.loadingOlder.value)
        Unit
    }

    // ── 预热补偿删除 + RpcClient pending 清理 ───────────────────────────

    @Test
    fun `compensation delete normal reject and exception paths send at most once and never throw`() = runBlocking {
        // 正常 accepted
        run {
            val sent = mutableListOf<String>()
            val logs = mutableListOf<String>()
            deleteStaleDraftWithTimeout("draft-1", 1_000, { id -> sent += id; jsonObj("status" to "accepted") }, { m, _ -> logs += m })
            assertEquals(listOf("draft-1"), sent)
            assertTrue(logs.isEmpty())
        }
        // 业务拒绝 ACK
        run {
            val sent = mutableListOf<String>()
            val logs = mutableListOf<String>()
            deleteStaleDraftWithTimeout("draft-2", 1_000, { id -> sent += id; jsonObj("status" to "rejected", "reasonCode" to "busy") }, { m, _ -> logs += m })
            assertEquals(listOf("draft-2"), sent)
            assertEquals(1, logs.size)
        }
        // RPC 异常
        run {
            val sent = mutableListOf<String>()
            val logs = mutableListOf<String>()
            deleteStaleDraftWithTimeout("draft-3", 1_000, { id -> sent += id; throw RpcException("ConnectionClosed", "closed") }, { m, _ -> logs += m })
            assertEquals(listOf("draft-3"), sent)
            assertEquals(1, logs.size)
        }
        // 内部 CE（不重试、不向外抛）
        run {
            val sent = AtomicInteger(0)
            deleteStaleDraftWithTimeout("draft-4", 1_000, { _ -> sent.incrementAndGet(); throw CancellationException("inner cancel") })
            assertEquals(1, sent.get())
        }
    }

    @Test
    fun `compensation delete timeout and outer cancellation stay bounded send once log errors swallowed`() = runBlocking {
        // 超时路径（sendDelete 永不返回）
        run {
            val sent = AtomicInteger(0)
            val logs = mutableListOf<String>()
            val began = System.currentTimeMillis()
            deleteStaleDraftWithTimeout("draft-hang", 200, { _ -> sent.incrementAndGet(); CompletableDeferred<JsonObject>().await() }, { m, _ -> logs += m })
            assertTrue(System.currentTimeMillis() - began < 1_500)
            assertEquals(1, sent.get())
            assertEquals(1, logs.size)
        }
        // 外层取消（页面 scope 取消）不冒泡到 CoroutineExceptionHandler，且 send 仍最多一次
        run {
            val uncaught = AtomicInteger(0)
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, _ -> uncaught.incrementAndGet() })
            try {
                val sent = AtomicInteger(0)
                val started = CompletableDeferred<Unit>()
                val job = scope.launch {
                    deleteStaleDraftWithTimeout("draft-cancel", 500, { _ ->
                        sent.incrementAndGet()
                        started.complete(Unit)
                        CompletableDeferred<JsonObject>().await()
                    })
                }
                withTimeout(2_000) { started.await() }
                job.cancel() // 外层取消
                withTimeout(2_000) { job.join() }
                assertEquals(1, sent.get())
                assertEquals(0, uncaught.get())
            } finally {
                scope.cancel()
            }
        }
        // Log 抛错也不反杀
        run {
            val logs = AtomicInteger(0)
            deleteStaleDraftWithTimeout("draft-log-throw", 100, { _ -> throw RuntimeException("network down") }, { _, _ ->
                logs.incrementAndGet()
                throw IllegalStateException("Log.w threw")
            })
            assertEquals(1, logs.get())
        }
    }

    @Test
    fun `compensation delete over real RpcClient cleans pending ignores late reply and never deletes new draft`() = runBlocking {
        val scope = newScope()
        val transport = FakeTransport()
        val rpc = RpcClient(transport, scope)
        val services = ZCodeServices(rpc, "4.0.0")
        val target = AppStore.Target(WORKSPACE, "proj-synthetic")

        val deletedIds = Collections.synchronizedList(mutableListOf<String>())
        val sentDeleteSessionId = AtomicReference<String?>(null)
        transport.onCommand = { id, envelope ->
            if (envelope.str("type") == "deleteSession") {
                val sid = envelope.str("sessionId").orEmpty()
                deletedIds += sid
                sentDeleteSessionId.set(sid)
                // 不回复：模拟服务端假死
            } else {
                transport.respondPromiseSuccess(id, jsonObj("status" to "accepted", "result" to jsonObj()))
            }
        }

        val staleId = "stale-draft-created-before-leaving"
        val newDraftId = "brand-new-draft-that-must-not-be-deleted"
        val outerJob = scope.launch {
            // 模拟 prewarmDraft 在发现 myDraft != draftGeneration 后只删旧 id
            withTimeout(3_000) {
                deleteStaleDraftWithTimeout(
                    staleSessionId = staleId,
                    timeoutMs = 300,
                    sendDelete = { stale ->
                        services.sendCommand(target.workspacePath, services.envelope("deleteSession", jsonObj(), stale), target.projectId)
                    },
                )
            }
        }
        outerJob.join()
        assertEquals(listOf(staleId), deletedIds.toList())
        assertFalse("绝不能误删新草稿 id", deletedIds.contains(newDraftId))

        // RpcClient 本地 pending 表已清理
        @Suppress("UNCHECKED_CAST")
        val pending = RpcClient::class.java.getDeclaredField("pending").apply { isAccessible = true }.get(rpc) as Map<Int, Any>
        assertTrue("超时取消后 pending 表必须清空: $pending", pending.isEmpty())

        // 迟到响应到达：被忽略，不会报错，也不会污染后续 RPC
        val lateRequestId = transport.lastPromiseId.get()
        assertTrue(lateRequestId >= 0)
        transport.respondPromiseSuccess(lateRequestId, jsonObj("status" to "accepted"))
        delay(150)
        assertTrue(pending.isEmpty())

        // 后续正常 RPC 照常工作
        transport.onCommand = { id, _ ->
            transport.respondPromiseSuccess(id, jsonObj("status" to "accepted", "result" to jsonObj("sessionId" to newDraftId)))
        }
        val ack = withTimeout(2_000) {
            services.sendCommand(target.workspacePath, services.envelope("createSession", jsonObj(), sessionId = null), target.projectId)
        }
        assertEquals("accepted", ack.str("status"))
        assertEquals(1, deletedIds.size)
        Unit
    }

    // ── Test doubles & helpers ──────────────────────────────────────────

    private suspend fun openInitialSnapshot(transport: FakeTransport, session: ConversationSession) {
        assertTrue("event listen must be sent", transport.listenLatch.await(3, TimeUnit.SECONDS))
        withTimeout(3_000) { session.awaitSubscribed() }
        transport.pushTopicFrame(0L, 10L, TopicFeed.DELIVERY_INITIAL, snapshotPayload(10L, 1L, row(5), row(6)))
        withTimeout(3_000) { session.model.first { it != null && it.rows.size == 2 && !it.atTop } }
    }

    private class FakeTransport : RpcTransport {
        @Volatile
        private var listener: RpcTransport.Listener? = null

        @Volatile
        var listenId: Int? = null
            private set

        val listenLatch = CountDownLatch(1)
        val historyRequestIds = LinkedBlockingQueue<Int>()
        val resyncCalls = Collections.synchronizedList(mutableListOf<Long>())
        private val resyncGate = CountDownLatch(1)
        val resyncForceFlags = Collections.synchronizedList(mutableListOf<Boolean>())
        val lastPromiseId = AtomicInteger(-1)
        val closed = AtomicReference<Throwable?>(null)

        /** 返回 true 表示已自行应答/断连/挂起；返回 false 表示由 FakeTransport 统一发送 historyReply。 */
        @Volatile
        var onHistoryRequest: (Int) -> Boolean = { false }

        @Volatile
        var historyReply: JsonObject? = null

        @Volatile
        var autoSnapshotOnResync: Boolean = false

        @Volatile
        var onCommand: ((Int, JsonObject) -> Unit)? = null

        private var lastSeq = 10L

        fun awaitFirstResync(): Long? {
            resyncGate.await(3, TimeUnit.SECONDS)
            return resyncCalls.firstOrNull()
        }

        override fun connect(listener: RpcTransport.Listener) {
            this.listener = listener
            listener.onFrame(RpcCodec.encode(listOf(RpcClient.RESPONSE_INITIALIZE)))
        }

        override fun send(bytes: ByteArray) {
            val values = RpcCodec.decodeAll(bytes.copyOfRange(RPC_FRAME_HEADER_SIZE, bytes.size))
            val header = values.firstOrNull() as? List<*> ?: return
            val id = header.getOrNull(1) as? Int ?: return
            when (header[0] as? Int) {
                RpcClient.REQUEST_EVENT_LISTEN -> {
                    val event = header.getOrNull(3) as? String
                    if (event == "onDynamicConversationFrame") {
                        listenId = id
                        listenLatch.countDown()
                    }
                }
                RpcClient.REQUEST_PROMISE -> {
                    lastPromiseId.set(id)
                    val method = header.getOrNull(3) as? String
                    val args = RpcCodec.toJson(values.getOrNull(1)) as? JsonArray ?: JsonArray(emptyList())
                    when (method) {
                        "subscribeConversationV4" -> respond(promiseSuccess(id, jsonObj("ack" to jsonObj("subscriptionId" to SUBSCRIPTION))))
                        "unsubscribeConversationV4" -> respond(promiseSuccess(id, jsonObj()))
                        "resyncConversationV4" -> {
                            resyncCalls.add(System.nanoTime())
                            val opts = args.getOrNull(0) as? JsonObject
                            val force = (opts?.get("forceSnapshot") as? JsonPrimitive)?.content == "true"
                            resyncForceFlags.add(force)
                            respond(promiseSuccess(id, jsonObj("ack" to jsonObj("mode" to "snapshot"))))
                            resyncGate.countDown()
                            if (autoSnapshotOnResync) {
                                lastSeq += 1
                                pushTopicFrame(lastSeq - 1, lastSeq, TopicFeed.DELIVERY_RECOVERY, snapshotPayload(lastSeq, 1L, row(1), row(2)))
                            }
                        }
                        "conversationRowsRangeV4" -> {
                            historyRequestIds.offer(id)
                            val handled = onHistoryRequest(id)
                            if (!handled) {
                                historyReply?.let { reply -> respond(promiseSuccess(id, reply)) }
                            }
                        }
                        "sendConversationCommandV4" -> {
                            val opts = args.getOrNull(0) as? JsonObject
                            val envelope = opts?.get("envelope") as? JsonObject ?: jsonObj()
                            onCommand?.invoke(id, envelope) ?: respondPromiseSuccess(id, jsonObj("status" to "accepted", "result" to jsonObj()))
                        }
                    }
                }
            }
        }

        fun dropConnection(cause: Throwable) {
            closed.set(cause)
            listener?.onClosed(cause)
        }

        fun respondPromiseSuccess(id: Int, body: JsonObject) {
            respond(promiseSuccess(id, body))
        }

        fun respondPromiseError(id: Int, message: String) {
            val error = jsonObj("name" to "RpcError", "message" to message)
            respond(RpcCodec.encode(listOf(RpcClient.RESPONSE_PROMISE_ERROR, id)) + RpcCodec.encode(error))
        }

        fun pushTopicFrame(fromSeq: Long, toSeq: Long, deliveryKind: String, payload: JsonObject) {
            val id = listenId ?: return
            val wire = jsonObj(
                "kind" to "complete",
                "topic" to TOPIC,
                "subscriptionId" to SUBSCRIPTION,
                "deliveryKind" to deliveryKind,
                "frame" to jsonObj(
                    "topic" to TOPIC,
                    "fromSeq" to fromSeq,
                    "toSeq" to toSeq,
                    "sentAt" to 0L,
                    "payload" to payload,
                ),
            )
            respond(RpcCodec.encode(listOf(RpcClient.RESPONSE_EVENT_FIRE, id)) + RpcCodec.encode(wire))
        }

        private fun respond(bytes: ByteArray) {
            listener?.onFrame(bytes)
        }

        override fun close() {
            closed.set(IOException("closed"))
        }
    }

    companion object {
        private const val SESSION_ID = "sess-p09-regression"
        private const val TOPIC = "conversation/sess-p09-regression"
        private const val SUBSCRIPTION = "sub-p09-regression"
        private const val EPOCH = "epoch-p09"
        private const val WORKSPACE = "/synthetic/p09-regression"

        private fun promiseSuccess(id: Int, body: JsonObject): ByteArray =
            RpcCodec.encode(listOf(RpcClient.RESPONSE_PROMISE_SUCCESS, id)) + RpcCodec.encode(body)

        private fun row(id: Long): JsonObject = jsonObj(
            "rowId" to id,
            "turnId" to "turn-$id",
            "kind" to "userInput",
            "text" to "synthetic row $id",
        )

        private fun reducerSnapshot(seq: Long, firstRowId: Long?, vararg rows: JsonObject): JsonObject = jsonObj(
            "seq" to seq,
            "logEpoch" to EPOCH,
            "rows" to jsonObj(
                "window" to rows.toList(),
                "totalCount" to rows.size,
                "firstRowId" to firstRowId,
            ),
        )

        private fun snapshotPayload(seq: Long, firstRowId: Long?, vararg rows: JsonObject): JsonObject = jsonObj(
            "kind" to TopicFeed.KIND_SNAPSHOT,
            "snapshot" to reducerSnapshot(seq, firstRowId, *rows),
        )

        private fun deltasPayload(deltas: List<JsonObject>): JsonObject = jsonObj(
            "kind" to TopicFeed.KIND_DELTAS,
            "deltas" to deltas,
        )
    }
}
