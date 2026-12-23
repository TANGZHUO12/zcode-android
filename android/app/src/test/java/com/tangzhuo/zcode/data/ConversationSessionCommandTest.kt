package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.rpc.RPC_FRAME_HEADER_SIZE
import com.tangzhuo.zcode.rpc.RpcClient
import com.tangzhuo.zcode.rpc.RpcCodec
import com.tangzhuo.zcode.rpc.RpcTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * 会话命令的回执（`ConversationSession.dispatch`）。除了最底下的连接，走的都是真的：RPC 客户端、服务封装、会话对象。
 *
 * 背景：发消息时等回执没有时限，一次提交要是卡住，「正在提交」就一直是真，发送按钮点不动，
 * 直到输入框离开屏幕才复位（长任务里偶发的「按了发送没反应，切个页面回来才能发」）。
 */
class ConversationSessionCommandTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** 假的连接：连上就发初始化帧；每条请求按方法名查应答，没登记的不应答（就是「回执不来」）。 */
    private class FakeTransport : RpcTransport {
        // RPC 客户端在它自己的线程上发请求，应答是从那个线程回调回去的：这个变量跨线程读写，要保证看得见最新的值。
        @Volatile
        private var listener: RpcTransport.Listener? = null

        /** 收到的请求，按先后。 */
        val requested = Collections.synchronizedList(ArrayList<String>())

        /** 方法名 → 怎么回（参数是请求号）。 */
        val replies = ConcurrentHashMap<String, (Int) -> ByteArray>()

        // 回调给 RPC 客户端的是去掉传输帧头的载荷（真的传输层在 FrameDecoder 里就把头剥掉了）。
        override fun connect(listener: RpcTransport.Listener) {
            this.listener = listener
            listener.onFrame(RpcCodec.encode(listOf(RpcClient.RESPONSE_INITIALIZE)))
        }

        // 客户端发来的是带 13 字节帧头的整帧。
        override fun send(bytes: ByteArray) {
            val values = RpcCodec.decodeAll(bytes.copyOfRange(RPC_FRAME_HEADER_SIZE, bytes.size))
            val header = values.firstOrNull() as? List<*> ?: return
            if (header[0] != RpcClient.REQUEST_PROMISE) return
            val id = header[1] as Int
            val method = header[3] as String
            requested += method
            replies[method]?.invoke(id)?.let { listener?.onFrame(it) }
        }

        override fun close() = Unit
    }

    private fun reply(id: Int, body: JsonObject) =
        RpcCodec.encode(listOf(RpcClient.RESPONSE_PROMISE_SUCCESS, id)) + RpcCodec.encode(body)

    /** 建一个已经订阅好的会话。[timeoutMs] 是等回执的时限。 */
    private fun subscribedSession(timeoutMs: Long): Pair<FakeTransport, ConversationSession> {
        val transport = FakeTransport()
        transport.replies["subscribeConversationV4"] = { id -> reply(id, jsonObj("ack" to jsonObj("subscriptionId" to "sub-1"))) }
        val services = ZCodeServices(RpcClient(transport, scope), "4.0.0")
        val session = ConversationSession("sess-1", "/ws", "project-1", scope, commandTimeoutMs = timeoutMs)
        session.start(services)
        awaitSubscribed(session)
        return transport to session
    }

    /** 等某个条件成立（按真实时间轮询，最多十秒）。订阅和收帧都在后台线程上。 */
    private fun await(what: String, until: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (!until()) {
            check(System.nanoTime() < deadline) { "等了十秒还没好：$what" }
            Thread.sleep(10)
        }
    }

    /** 等订阅建立。[until] 自己也得带上限：不然订阅建不起来的时候它会永远等下去，整个测试挂死。 */
    private fun awaitSubscribed(session: ConversationSession) = await("订阅建立") {
        runBlocking { withTimeoutOrNull(500) { session.awaitSubscribed(); true } ?: false }
    }

    @After
    fun tearDown() {
        scope.cancel()
    }

    @Test
    fun `a command whose acknowledgement never comes fails within the limit instead of waiting forever`() {
        val (_, session) = subscribedSession(timeoutMs = 300L)
        val started = System.nanoTime()
        val outcome = runBlocking { session.sendText("hello") }
        val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)
        assertTrue("应当在时限之后不久就返回，实际 $elapsedMs 毫秒", elapsedMs >= 300 && elapsedMs < 5_000)
        assertTrue("$outcome", outcome is CommandOutcome.Failed)
        assertTrue((outcome as CommandOutcome.Failed).message, outcome.message.contains("没有确认"))
    }

    @Test
    fun `an acknowledged command is accepted`() {
        val (transport, session) = subscribedSession(timeoutMs = 5_000L)
        transport.replies["sendConversationCommandV4"] = { id -> reply(id, jsonObj("status" to "accepted")) }
        val outcome = runBlocking { session.sendText("hello") }
        assertTrue("$outcome", outcome is CommandOutcome.Accepted)
    }

    @Test
    fun `a rejected command carries the reason the server gave`() {
        val (transport, session) = subscribedSession(timeoutMs = 5_000L)
        transport.replies["sendConversationCommandV4"] = { id ->
            reply(id, jsonObj("status" to "rejected", "reasonCode" to "guard.demo", "message" to "现在不能发"))
        }
        val outcome = runBlocking { session.sendText("hello") }
        assertTrue("$outcome", outcome is CommandOutcome.Rejected)
        outcome as CommandOutcome.Rejected
        assertEquals("guard.demo", outcome.reasonCode)
        assertEquals("现在不能发", outcome.userMessage)
    }

    @Test
    fun `the connection still works after a command timed out`() {
        val (transport, session) = subscribedSession(timeoutMs = 200L)
        val first = runBlocking { session.sendText("first") }
        assertTrue("$first", first is CommandOutcome.Failed)
        transport.replies["sendConversationCommandV4"] = { id -> reply(id, jsonObj("status" to "accepted")) }
        val second = runBlocking { session.sendText("second") }
        assertTrue("$second", second is CommandOutcome.Accepted)
    }

    @Test
    fun `stopSubagent maps accepted noop duplicate to Accepted and rejection to Rejected`() {
        val (transport, session) = subscribedSession(timeoutMs = 5_000L)
        for (status in listOf("accepted", "noop", "duplicate")) {
            transport.replies["sendConversationCommandV4"] = { id -> reply(id, jsonObj("status" to status)) }
            val outcome = runBlocking { session.stopSubagent("task-1", "exec-1") }
            assertTrue("status=$status 应为 Accepted: $outcome", outcome is CommandOutcome.Accepted)
            assertTrue("method 记录应包含 sendConversationCommandV4", transport.requested.contains("sendConversationCommandV4"))
        }
        transport.replies["sendConversationCommandV4"] = { id ->
            reply(id, jsonObj("status" to "rejected", "reasonCode" to "guard.stopControl", "message" to "目标不在运行"))
        }
        val rejected = runBlocking { session.stopSubagent("task-1", "exec-1") }
        assertTrue("$rejected", rejected is CommandOutcome.Rejected)
        assertEquals("guard.stopControl", (rejected as CommandOutcome.Rejected).reasonCode)
    }

    @Test
    fun `stopSubagent ack timeout is flagged timedOut and never emits a resend prompt to session errors`() {
        val (_, session) = subscribedSession(timeoutMs = 200L)
        val errors = java.util.Collections.synchronizedList(ArrayList<String>())
        val job = scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
            session.errors.collect { errors += it }
        }
        try {
            Thread.sleep(50)
            val outcome = runBlocking { session.stopSubagent("task-1", "exec-1") }
            assertTrue("$outcome", outcome is CommandOutcome.Failed)
            assertTrue("回执超时必须带 timedOut=true: $outcome", (outcome as CommandOutcome.Failed).timedOut)
            Thread.sleep(150)
            assertTrue("stopSubagent 超时不得往 session.errors 发含“再发一次”的重发提示: $errors", errors.isEmpty())

            // 走 sendAndReport 的 cancelBackgroundWork 超时仍照常往 errors 提示（正向对照，证明收集器确实在工作）。
            assertFalse(runBlocking { session.cancelBackgroundWork("work-1") })
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2)
            while (errors.isEmpty() && System.nanoTime() < deadline) Thread.sleep(10)
            assertTrue("cancelBackgroundWork 超时对照应发出提示以证明收集器工作: $errors", errors.any { it.contains("再发一次") })
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `stopSubagent explicit transport failure is not marked timedOut`() {
        val (_, session) = subscribedSession(timeoutMs = 5_000L)
        // 服务端返回业务失败（非 accepted/noop/duplicate）属于 Rejected；传输层断开走 services.sendCommand 异常。
        // 这里验证未连接状态下的明确失败也不标记 timedOut（可立即恢复重试）。
        val freshScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val unconnected = ConversationSession("sess-2", "/ws", "project-1", freshScope)
            val outcome = runBlocking { unconnected.stopSubagent("task-1", "exec-1") }
            assertTrue("$outcome", outcome is CommandOutcome.Failed)
            assertTrue("未连接属明确失败而非超时: $outcome", !(outcome as CommandOutcome.Failed).timedOut)
        } finally {
            freshScope.cancel()
        }
    }
}
