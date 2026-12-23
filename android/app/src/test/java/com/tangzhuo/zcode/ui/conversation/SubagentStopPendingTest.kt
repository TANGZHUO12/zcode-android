package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.CommandOutcome
import com.tangzhuo.zcode.data.jsonObj
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * 子智能体停止 pending 对齐桌面投影的行为测试（纯 JVM，直接驱动协调器与纯状态机）：
 * 覆盖 ACK 先到/投影后到、投影先到/ACK 后到、重复点击、noop/duplicate ACK、拒绝、明确传输失败、
 * ACK 超时、投影等待超时、row 消失、executionId 改变、切会话。
 */
class SubagentStopPendingTest {
    private val target = SubagentStopTarget("sess-1", "child-1", "task-1", "exec-1")

    private fun row(childId: String, taskId: String = "task-1", execId: String): JsonObject = jsonObj(
        "childSessionId" to childId,
        "stopControl" to jsonObj("taskId" to taskId, "executionId" to execId),
    )

    private fun await(what: String, timeoutMs: Long = 3_000L, cond: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (!cond()) {
            if (System.nanoTime() >= deadline) throw AssertionError("等待超时：$what")
            Thread.sleep(5)
        }
    }

    private fun accepted(status: String = "accepted") = CommandOutcome.Accepted(jsonObj("status" to status))

    @Test
    fun `ACK先到后投影才到 accepted noop duplicate 都保持 pending 直到投影推进且 row 消失`() {
        for (status in listOf("accepted", "noop", "duplicate")) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            try {
                val sends = AtomicInteger(0)
                val notices = AtomicInteger(0)
                val c = SubagentStopCoordinator(
                    sessionId = "sess-1",
                    parentScope = scope,
                    timeoutMs = 5_000L,
                    sendStop = { _, _ -> sends.incrementAndGet(); accepted(status) },
                    onFailureNotice = { notices.incrementAndGet() },
                )
                c.onProjection(revision = 4L, running = listOf(row("child-1", execId = "exec-1")))
                assertTrue(c.requestStop("child-1", "task-1", "exec-1", subagentsRevision = 4L))
                // ACK 立即成功，但投影尚未推进：必须仍然 pending，不能在 ACK 返回后解锁。
                await("$status ACK 已被处理") { c.state.value.entries[target]?.ackAccepted == true }
                assertTrue("[$status] ACK 后投影未推进必须仍 pending", c.isPending("child-1", "task-1", "exec-1"))
                assertEquals(0, notices.get())

                // ACK 后连点多次都必须被拦下，只发出一条命令。
                assertFalse(c.requestStop("child-1", "task-1", "exec-1", subagentsRevision = 4L))
                assertFalse(c.requestStop("child-1", "task-1", "exec-1", subagentsRevision = 4L))
                assertEquals(1, sends.get())

                // revision 未推进（同版本重复帧）仍 pending。
                c.onProjection(revision = 4L, running = listOf(row("child-1", execId = "exec-1")))
                assertTrue(c.isPending("child-1", "task-1", "exec-1"))

                // revision 推进但该行仍是同一 executionId 在 running：仍未收口，继续 pending（与上游一致）。
                c.onProjection(revision = 5L, running = listOf(row("child-1", execId = "exec-1")))
                assertTrue("同 executionId 仍在 running 时即使无关 revision 推进也不能提前解锁", c.isPending("child-1", "task-1", "exec-1"))
                assertEquals(1, sends.get())

                // revision 推进且目标 childSessionId 消失：解锁。
                c.onProjection(revision = 6L, running = emptyList())
                assertFalse("row 消失且投影推进后必须解锁", c.isPending("child-1", "task-1", "exec-1"))
                assertEquals(0, notices.get())
                c.close()
            } finally {
                scope.cancel()
            }
        }
    }

    @Test
    fun `投影先到 ACK 后到 与 点击连点只发一次`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val gate = CompletableDeferred<CommandOutcome>()
            val sends = AtomicInteger(0)
            val c = SubagentStopCoordinator(
                sessionId = "sess-1",
                parentScope = scope,
                timeoutMs = 5_000L,
                sendStop = { _, _ -> sends.incrementAndGet(); gate.await() },
                onFailureNotice = { error("不应有失败通知") },
            )
            c.onProjection(10L, listOf(row("child-1", execId = "exec-1")))
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", subagentsRevision = 10L))
            assertFalse("pending 中连点必须返回 false", c.requestStop("child-1", "task-1", "exec-1", subagentsRevision = 10L))
            assertFalse(c.requestStop("child-1", "task-1", "exec-1", subagentsRevision = 10L))
            await("命令已发出") { sends.get() == 1 }

            // ACK 还没回来，投影已先推进并移除 row：可以解锁；之后迟到的 ACK 也不得把它重新加回 pending。
            c.onProjection(11L, running = emptyList())
            assertFalse(c.isPending("child-1", "task-1", "exec-1"))
            gate.complete(accepted())
            Thread.sleep(60)
            assertFalse(c.isPending("child-1", "task-1", "exec-1"))
            assertEquals(1, sends.get())
            c.close()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `拒绝与明确传输失败立即解锁允许恢复重试并各提示一次`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val outcomes = ArrayDeque<Any>(
                listOf(
                    CommandOutcome.Rejected(jsonObj("status" to "rejected"), "rejected", "guard.no", "拒绝"),
                    CommandOutcome.Failed("socket closed", timedOut = false),
                    java.io.IOException("connection reset"),
                    accepted(),
                ),
            )
            val sends = AtomicInteger(0)
            val notices = Collections.synchronizedList(ArrayList<String>())
            val c = SubagentStopCoordinator(
                sessionId = "sess-1",
                parentScope = scope,
                timeoutMs = 5_000L,
                sendStop = { _, _ ->
                    val next = synchronized(outcomes) { outcomes.removeFirst() }
                    sends.incrementAndGet()
                    if (next is Throwable) throw next else next as CommandOutcome
                },
                onFailureNotice = { notices += "未能停止智能体，请重试。" },
            )
            c.onProjection(1L, listOf(row("child-1", execId = "exec-1")))

            // 1) 服务端拒绝 -> 立即解锁 + 提示一次 + 可再次点击。
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", 1L))
            await("拒绝后解锁") { !c.isPending("child-1", "task-1", "exec-1") }
            await("拒绝提示") { notices.size == 1 }

            // 2) 明确传输失败 Failed(timedOut=false) -> 立即解锁 + 提示一次 + 可再次点击。
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", 1L))
            await("明确传输失败后解锁") { !c.isPending("child-1", "task-1", "exec-1") }
            await("第二次提示") { notices.size == 2 }

            // 3) sendStop 抛异常（真实连接异常）-> 同样按明确传输失败解锁并恢复。
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", 1L))
            await("异常后解锁") { !c.isPending("child-1", "task-1", "exec-1") }
            await("第三次提示") { notices.size == 3 }

            // 4) 恢复后再点击正常发送，仍能等投影收口。
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", 1L))
            await("第四次命令发出并收到 ACK") { sends.get() == 4 }
            await("第四次 ACK accepted 后仍 pending 等投影") { c.state.value.entries[target]?.ackAccepted == true }
            assertTrue(c.isPending("child-1", "task-1", "exec-1"))
            assertEquals(3, notices.size)
            c.close()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `ACK超时保留 pending 不提示重发 投影推进后即解锁`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val ackDone = AtomicInteger(0)
            val notices = AtomicInteger(0)
            val c = SubagentStopCoordinator(
                sessionId = "sess-1",
                parentScope = scope,
                timeoutMs = 3_000L,
                sendStop = { _, _ ->
                    ackDone.incrementAndGet()
                    // dispatch 回执超时返回的正是 Failed(COMMAND_NO_ACK...再发一次, timedOut=true)
                    CommandOutcome.Failed("服务端 15 秒内没有确认这条命令……没有的话再发一次。", timedOut = true)
                },
                onFailureNotice = { notices.incrementAndGet() },
            )
            c.onProjection(20L, listOf(row("child-1", execId = "exec-1")))
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", 20L))
            await("ACK 超时已返回") { ackDone.get() == 1 }
            Thread.sleep(120)
            assertTrue("ACK 超时不能立刻解锁让用户误重发（命令可能已生效）", c.isPending("child-1", "task-1", "exec-1"))
            assertEquals("超时绝不能提示用户立即重发", 0, notices.get())

            // 投影随后推进且 row 消失：正常解锁且不弹任何提示。
            c.onProjection(21L, emptyList())
            assertFalse(c.isPending("child-1", "task-1", "exec-1"))
            assertEquals(0, notices.get())
            c.close()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `超时不能永久卡死 投影不推进与 ACK 不回都在有界时间内解锁且不提示重发`() {
        for (mode in listOf("ackTimeout", "projectionStuck")) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            try {
                val notices = AtomicInteger(0)
                val never = CompletableDeferred<CommandOutcome>()
                val c = SubagentStopCoordinator(
                    sessionId = "sess-1",
                    parentScope = scope,
                    timeoutMs = 180L,
                    sendStop = { _, _ ->
                        when (mode) {
                            "ackTimeout" -> CommandOutcome.Failed("no ack 再发一次", timedOut = true)
                            "projectionStuck" -> accepted()
                            else -> never.await()
                        }
                    },
                    onFailureNotice = { notices.incrementAndGet() },
                )
                c.onProjection(30L, listOf(row("child-1", execId = "exec-1")))
                val t0 = System.nanoTime()
                assertTrue(c.requestStop("child-1", "task-1", "exec-1", 30L))
                await("[$mode] 有界时间内自动解锁") { !c.isPending("child-1", "task-1", "exec-1") }
                val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0)
                assertTrue("[$mode] 不能在超时前过早解锁（实际 ${elapsedMs}ms）", elapsedMs >= 150L)
                assertEquals("[$mode] 超时全程不得提示重发", 0, notices.get())
                c.close()
            } finally {
                scope.cancel()
            }
        }
        // 极端情况：连 sendStop 协程本身都永不返回（如测试桩卡死），看门狗同样按 deadline 解锁。
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val notices = AtomicInteger(0)
            val c = SubagentStopCoordinator(
                sessionId = "sess-1",
                parentScope = scope,
                timeoutMs = 150L,
                sendStop = { _, _ -> CompletableDeferred<CommandOutcome>().await() },
                onFailureNotice = { notices.incrementAndGet() },
            )
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", 0L))
            await("sendStop 挂死也必须解锁") { !c.isPending("child-1", "task-1", "exec-1") }
            assertEquals(0, notices.get())
            c.close()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `row 的 stopControl 变空且投影推进也解锁 row 消失但投影未推进保持 pending`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val c = SubagentStopCoordinator(
                sessionId = "sess-1",
                parentScope = scope,
                timeoutMs = 5_000L,
                sendStop = { _, _ -> accepted() },
                onFailureNotice = { error("不应提示") },
            )
            c.onProjection(7L, listOf(row("child-1", execId = "exec-1")))
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", 7L))
            await("第一次 ACK accepted") { c.state.value.entries[target]?.ackAccepted == true }

            // row 消失但 subagents.revision 没有推进（不是权威推进）：按上游规则继续等，直到 revision 推进或超时。
            c.onProjection(7L, emptyList())
            assertTrue(c.isPending("child-1", "task-1", "exec-1"))
            c.onProjection(8L, emptyList())
            assertFalse(c.isPending("child-1", "task-1", "exec-1"))

            // row 还在但 stopControl 变 null 且 revision 推进：上游 `!row.stopControl || ...` 同样解锁。
            assertTrue(c.requestStop("child-1", "task-1", "exec-1", 8L))
            val noControl = jsonObj("childSessionId" to "child-1")
            c.onProjection(9L, listOf(noControl))
            assertFalse(c.isPending("child-1", "task-1", "exec-1"))
            c.close()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `executionId 改变与 stop 目标变化后旧 pending 不锁新执行`() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val sentExecutions = Collections.synchronizedList(ArrayList<String>())
            val c = SubagentStopCoordinator(
                sessionId = "sess-1",
                parentScope = scope,
                timeoutMs = 5_000L,
                sendStop = { _, executionId -> sentExecutions += executionId; accepted() },
                onFailureNotice = { error("不应提示") },
            )
            c.onProjection(3L, listOf(row("child-1", taskId = "task-1", execId = "exec-old")))
            assertTrue(c.requestStop("child-1", "task-1", "exec-old", 3L))
            await("旧执行 ACK accepted") {
                c.state.value.entries[SubagentStopTarget("sess-1", "child-1", "task-1", "exec-old")]?.ackAccepted == true
            }
            assertTrue(c.isPending("child-1", "task-1", "exec-old"))

            // 同一 childSessionId 经 SendMessage 恢复为新 executionId 且 revision 推进：旧 pending 清掉，新执行按钮不锁。
            c.onProjection(4L, listOf(row("child-1", taskId = "task-1", execId = "exec-new")))
            assertFalse(c.isPending("child-1", "task-1", "exec-old"))
            assertFalse(c.isPending("child-1", "task-1", "exec-new"))
            assertTrue("新 executionId 可立即发起停止", c.requestStop("child-1", "task-1", "exec-new", 4L))
            await("新执行命令已发出") { sentExecutions.size == 2 }
            assertEquals(listOf("exec-old", "exec-new"), sentExecutions.toList())
            assertTrue(c.isPending("child-1", "task-1", "exec-new"))
            c.close()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `切会话清掉旧会话 pending 关闭后迟到的拒绝不回弹也不提示`() {
        // 纯函数层面：非当前 sessionId 的条目被清掉，属于当前会话且未超时的条目保留。
        val now = 1_000L
        val (sA, _) = beginSubagentStop(SubagentStopPendingState(), target, subagentsRevision = 1L, nowMs = now, timeoutMs = 10_000L)
        val targetB = target.copy(sessionId = "sess-B")
        val (sAB, _) = beginSubagentStop(sA, targetB, subagentsRevision = 1L, nowMs = now, timeoutMs = 10_000L)
        val onlyB = reconcileSubagentStops(sAB, sessionId = "sess-B", subagentsRevision = 1L, running = emptyList(), nowMs = now)
        assertEquals(setOf(targetB), onlyB.entries.keys)

        // 协调器层面：remember(session.sessionId) 在切会话时新建协调器并 close 旧协调器。
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val lateAck = CompletableDeferred<CommandOutcome>()
            val noticesA = AtomicInteger(0)
            val noticesB = AtomicInteger(0)
            val cA = SubagentStopCoordinator(
                sessionId = "sess-A",
                parentScope = scope,
                timeoutMs = 5_000L,
                sendStop = { _, _ -> lateAck.await() },
                onFailureNotice = { noticesA.incrementAndGet() },
            )
            cA.onProjection(5L, listOf(row("child-1", execId = "exec-1")))
            assertTrue(cA.requestStop("child-1", "task-1", "exec-1", 5L))
            assertTrue(cA.isPending("child-1", "task-1", "exec-1"))

            // 切到 sess-B：新协调器全新空状态，不受 sess-A 影响。
            val cB = SubagentStopCoordinator(
                sessionId = "sess-B",
                parentScope = scope,
                timeoutMs = 5_000L,
                sendStop = { _, _ -> accepted() },
                onFailureNotice = { noticesB.incrementAndGet() },
            )
            assertFalse(cB.isPending("child-1", "task-1", "exec-1"))

            // 关闭旧会话协调器后迟到返回拒绝：不抛异常、不回弹 pending、也不弹失败提示。
            cA.close()
            lateAck.complete(CommandOutcome.Rejected(jsonObj("status" to "rejected"), "rejected", "gone", null))
            Thread.sleep(100)
            assertTrue(cA.state.value.isEmpty)
            assertEquals(0, noticesA.get())
            assertFalse(cB.isPending("child-1", "task-1", "exec-1"))
            cB.close()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `纯状态机明确传输失败才提示重试 超时与 accepted 均不提示`() {
        assertFalse(subagentStopNeedsFailureNotice(accepted("accepted")))
        assertFalse(subagentStopNeedsFailureNotice(accepted("noop")))
        assertFalse(subagentStopNeedsFailureNotice(accepted("duplicate")))
        assertTrue(subagentStopNeedsFailureNotice(CommandOutcome.Rejected(jsonObj(), "rejected", null, null)))
        assertTrue(subagentStopNeedsFailureNotice(CommandOutcome.Failed("broken pipe", timedOut = false)))
        assertFalse(subagentStopNeedsFailureNotice(CommandOutcome.Failed("timeout 再发一次", timedOut = true)))
    }
}
