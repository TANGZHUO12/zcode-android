package com.tangzhuo.zcode.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 消息被拒「找不到这个会话」之后的恢复（`sendWithSessionRecovery`）。
 *
 * 背景：页面停久了、App 在后台待久了，那个任务的后台进程被空闲回收；界面手里的订阅还是「成功过」的状态，
 * 发出去的命令到服务端就找不到会话（`proto.sessionNotFound`），用户看到的是「页面不动了、发消息报 Session not found」。
 * 现在的做法是：先重新订阅把任务拉起来，再发一次；重新订阅不成就如实说「把这个任务重新打开一次再发」。
 */
class SubmitRecoveryTest {
    private fun rejected(reason: String?) = CommandOutcome.Rejected(
        ack = kotlinx.serialization.json.JsonObject(emptyMap()),
        status = "rejected",
        reasonCode = reason,
        message = null,
    )

    private val accepted = CommandOutcome.Accepted(kotlinx.serialization.json.JsonObject(emptyMap()))

    @Test
    fun `找不到会话：重新订阅之后把消息再发一次`() = runBlocking {
        val sends = mutableListOf<String>()
        var resubscribed = 0
        val outcome = sendWithSessionRecovery(
            subscribeTimeoutMs = 1_000,
            send = { if (sends.isEmpty()) { sends.add("first"); rejected(SESSION_GONE) } else { sends.add("second"); accepted } },
            resubscribe = { resubscribed++ },
            awaitSubscribed = { },
            log = { _, _ -> },
        )
        assertTrue(outcome is CommandOutcome.Accepted)
        assertEquals(listOf("first", "second"), sends)
        assertEquals(1, resubscribed)
    }

    @Test
    fun `别的拒绝原因不重新订阅、不重发`() = runBlocking {
        var sends = 0
        var resubscribed = 0
        val outcome = sendWithSessionRecovery(
            subscribeTimeoutMs = 1_000,
            send = { sends++; rejected("guard.heldQueueConfirmationStale") },
            resubscribe = { resubscribed++ },
            awaitSubscribed = { },
            log = { _, _ -> },
        )
        assertTrue(outcome is CommandOutcome.Rejected)
        assertEquals(1, sends)
        assertEquals(0, resubscribed)
    }

    @Test
    fun `正常接受的消息什么都不多做`() = runBlocking {
        var resubscribed = 0
        val outcome = sendWithSessionRecovery(
            subscribeTimeoutMs = 1_000,
            send = { accepted },
            resubscribe = { resubscribed++ },
            awaitSubscribed = { },
            log = { _, _ -> },
        )
        assertTrue(outcome is CommandOutcome.Accepted)
        assertEquals(0, resubscribed)
    }

    @Test
    fun `重新订阅超时：说清楚让用户把这个任务重新打开一次，不再发`() = runBlocking {
        val first = CompletableDeferred<CommandOutcome>().apply { complete(rejected(SESSION_GONE)) }
        var sends = 0
        val outcome = sendWithSessionRecovery(
            subscribeTimeoutMs = 50,
            send = { sends++; if (sends == 1) first.await() else accepted },
            resubscribe = { },
            awaitSubscribed = { awaitCancellation() },
            log = { _, _ -> },
        )
        assertTrue(outcome is CommandOutcome.Failed)
        assertTrue((outcome as CommandOutcome.Failed).message.contains("重新打开"))
        assertEquals(1, sends)
    }

    @Test
    fun `重新订阅直接失败（连接断了）：同样给出可读的原因`() = runBlocking {
        var sends = 0
        val outcome = sendWithSessionRecovery(
            subscribeTimeoutMs = 1_000,
            send = { sends++; rejected(SESSION_GONE) },
            resubscribe = { throw IllegalStateException("connection closed") },
            awaitSubscribed = { },
            log = { _, _ -> },
        )
        assertTrue(outcome is CommandOutcome.Failed)
        assertEquals(1, sends)
    }

    @Test
    fun `恢复之后第二次还被拒：如实返回第二次的结果`() = runBlocking {
        var sends = 0
        val outcome = sendWithSessionRecovery(
            subscribeTimeoutMs = 1_000,
            send = { sends++; rejected(SESSION_GONE) },
            resubscribe = { },
            awaitSubscribed = { },
            log = { _, _ -> },
        )
        assertTrue(outcome is CommandOutcome.Rejected)
        assertEquals(2, sends)
    }
}
