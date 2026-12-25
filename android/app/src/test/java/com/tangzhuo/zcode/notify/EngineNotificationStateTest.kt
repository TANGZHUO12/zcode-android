package com.tangzhuo.zcode.notify

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [EngineNotificationState] 与 [NotificationDisplayGate] 的纯 JVM 单测：全程用注入的假时钟，不 sleep、不碰 Android。
 */
class EngineNotificationStateTest {
    private class Clock(var ms: Long = 1_000_000L) {
        operator fun invoke(): Long = ms
        fun advance(deltaMs: Long) {
            ms += deltaMs
        }
    }

    private fun summary(sessionId: String, phase: Any? = "running", title: Any? = null): JsonObject =
        jsonObj("sessionId" to sessionId, "phase" to phase, "title" to title)

    private fun byId(list: List<JsonObject>): Map<String, JsonObject> = list.associateBy { it.str("sessionId")!! }

    private fun permission(id: String, text: String? = "允许执行？"): JsonObject =
        jsonObj("interactionId" to id, "payload" to jsonObj("kind" to "permission", "summary" to text))

    private fun question(id: String, prompt: String? = "选哪个？"): JsonObject =
        jsonObj("interactionId" to id, "payload" to jsonObj("kind" to "userInput", "prompt" to prompt))

    private fun hook(id: String): JsonObject =
        jsonObj("interactionId" to id, "payload" to jsonObj("kind" to "workspaceHookReview"))

    private fun upsert(session: JsonObject): JsonObject = jsonObj("op" to "session.upserted", "session" to session)

    private fun removed(sessionId: String): JsonObject = jsonObj("op" to "session.removed", "sessionId" to sessionId)

    private fun openState(clock: Clock, activeSessionId: String? = null): EngineNotificationState =
        EngineNotificationState(clock = clock::invoke).apply {
            syncUiState(taskNotifications = true, inForeground = false, activeSessionId = activeSessionId)
        }

    @Test
    fun `first snapshot per workspace only builds baseline and workspaces stay independent`() {
        val clock = Clock()
        val state = openState(clock)

        assertTrue(
            state.onSessionsSnapshot(
                "ws1",
                listOf(summary("a", "running", "A"), summary("done", "completedSuccess", "早已完成"), summary("err", "error", "早已出错")),
            ).isEmpty(),
        )
        // 第二个工作区的第一份快照同样只建基线（不是全局只有第一份才建基线）。
        assertTrue(
            state.onSessionsSnapshot(
                "ws2",
                listOf(summary("b", "running", "B"), summary("done2", "completedSuccess", "另一工作区早已完成")),
            ).isEmpty(),
        )

        val ws1Now = listOf(summary("a", "completedSuccess", "A"), summary("done", "completedSuccess"), summary("err", "error"))
        val ws1Notices = state.onSessionsSnapshot("ws1", ws1Now)
        assertEquals(listOf("a"), ws1Notices.map { it.taskId })
        assertEquals(listOf("completed:a"), ws1Notices.map { it.key })
        assertEquals(terminalNotices(byId(listOf(summary("a", "running", "A"), summary("done", "completedSuccess"), summary("err", "error"))), byId(ws1Now)), ws1Notices)

        // ws2 的基线没被 ws1 的更新带走；保持非终态不通知，变成完成才通知。
        assertTrue(state.onSessionsSnapshot("ws2", listOf(summary("b", "running", "B"), summary("done2", "completedSuccess"))).isEmpty())
        val ws2Notices = state.onSessionsSnapshot("ws2", listOf(summary("b", "completedInterrupted", "B"), summary("done2", "completedSuccess")))
        assertEquals(listOf("b"), ws2Notices.map { it.taskId })
        assertEquals("completed:b", ws2Notices.single().key)
    }

    @Test
    fun `same session id in two workspaces keeps separate baselines`() {
        val clock = Clock()
        val state = openState(clock)
        assertTrue(state.onSessionsSnapshot("ws1", listOf(summary("shared", "running"))).isEmpty())
        assertTrue(state.onSessionsSnapshot("ws2", listOf(summary("shared", "running"))).isEmpty())

        assertEquals(1, state.onSessionsSnapshot("ws1", listOf(summary("shared", "completedSuccess"))).size)
        clock.advance(5_000)
        val second = state.onSessionsSnapshot("ws2", listOf(summary("shared", "completedSuccess")))
        assertEquals(1, second.size)
        assertEquals("completed:shared", second.single().key)
    }

    @Test
    fun `running and non terminal phases to terminal phases delegate to terminalNotices`() {
        val clock = Clock()
        val state = openState(clock)
        val before = listOf(
            summary("s1", "running", "写文档"),
            summary("s2", "prewarming", "改代码"),
            summary("s3", "draft"),
            summary("s4", "someFuturePhase"),
            jsonObj("sessionId" to "s5", "title" to "没有 phase 字段"),
            summary("t1", "error"),
        )
        val now = listOf(
            summary("s1", "completedSuccess", "写文档"),
            summary("s2", "completedInterrupted", "改代码"),
            summary("s3", "error", "崩了"),
            summary("s4", "completedInterrupted"),
            summary("s5", "completedSuccess"),
            summary("t1", "error"),
        )
        assertTrue(state.onSessionsSnapshot("ws", before).isEmpty())
        val actual = state.onSessionsSnapshot("ws", now)
        assertEquals(terminalNotices(byId(before), byId(now)), actual)
        assertEquals(listOf("s1", "s2", "s3", "s4", "s5"), actual.map { it.taskId })
        assertEquals(listOf("completed:s1", "completed:s2", "failed:s3", "completed:s4", "completed:s5"), actual.map { it.key })
        assertEquals(Zh.NOTIFICATION_COMPLETED, actual[0].title)
        assertEquals(Zh.NOTIFICATION_TASK_WITH_TITLE.replace("{title}", "写文档"), actual[0].body)
        assertEquals(Zh.NOTIFICATION_ERROR, actual[2].title)
        assertEquals(Zh.NOTIFICATION_TASK_WITH_TITLE.replace("{title}", "崩了"), actual[2].body)
        assertEquals(Zh.NOTIFICATION_COMPLETED_BODY, actual[3].body)
    }

    @Test
    fun `already terminal tasks are not resent and new turn completion follows terminal rules`() {
        val clock = Clock()
        val state = openState(clock)
        assertTrue(
            state.onSessionsSnapshot(
                "ws",
                listOf(summary("a", "completedSuccess"), summary("b", "error"), summary("c", "completedInterrupted"), summary("d", "running")),
            ).isEmpty(),
        )

        // completedInterrupted -> completedSuccess 同属 terminalNotices 的 "completed" 桶，不重发。
        val sameBucket = state.onSessionsSnapshot(
            "ws",
            listOf(summary("a", "completedSuccess"), summary("b", "error"), summary("c", "completedSuccess"), summary("d", "completedInterrupted")),
        )
        assertEquals(listOf("d"), sameBucket.map { it.taskId })

        clock.advance(4_000)
        assertTrue(
            state.onSessionsSnapshot(
                "ws",
                listOf(summary("a", "completedSuccess"), summary("b", "error"), summary("c", "completedInterrupted"), summary("d", "completedInterrupted")),
            ).isEmpty(),
        )

        // 回到运行态再出错：属于新一轮非终态 -> 终态，照常发。
        clock.advance(4_000)
        assertTrue(state.onSessionUpserted("ws", summary("d", "running")).isEmpty())
        clock.advance(4_000)
        val failed = state.onSessionUpserted("ws", summary("d", "error"))
        assertEquals(listOf(TaskNotice("d", "failed:d", Zh.NOTIFICATION_ERROR, Zh.NOTIFICATION_ERROR)), failed)
    }

    @Test
    fun `rapid re completion within three seconds is deduped by key and not queued`() {
        val clock = Clock(ms = 10_000L)
        val state = openState(clock)
        state.onSessionsSnapshot("ws", listOf(summary("x", "running")))

        assertEquals(1, state.onSessionsSnapshot("ws", listOf(summary("x", "completedSuccess"))).size)
        clock.advance(500)
        assertTrue(state.onSessionsSnapshot("ws", listOf(summary("x", "running"))).isEmpty())
        clock.advance(500) // 距上次发完成通知仅 1 秒，还在 3 秒窗口里
        assertTrue("same key within 3s is deduped", state.onSessionsSnapshot("ws", listOf(summary("x", "completedSuccess"))).isEmpty())

        // 窗口过后也不会补发被去重掉的那次边沿（基线已经推进）。
        clock.advance(5_000)
        assertTrue(state.onSessionsSnapshot("ws", listOf(summary("x", "completedSuccess"))).isEmpty())
    }

    @Test
    fun `reconnect preserves previous catches up missed completions and never resends old terminal tasks`() {
        val clock = Clock(ms = 100_000L)
        val state = openState(clock)
        val before = listOf(
            summary("a", "running"),
            summary("b", "completedSuccess"),
            summary("c", "running"),
            summary("d", "error"),
            summary("e", "completedInterrupted"),
            summary("f", "running"),
        )
        assertTrue(state.onSessionsSnapshot("ws", before).isEmpty())

        // 断线 2 分钟（远超 3 秒去重窗口，保证不是靠去重碰巧挡住重发）。期间不调任何 reset。
        clock.advance(120_000L)

        val afterReconnect = listOf(
            summary("b", "completedSuccess"), // 断线前就已完成：不重发
            summary("newDone", "completedSuccess"), // 没见过的新任务已完成：terminalNotices 规则不发
            summary("c", "completedSuccess"), // 断线期间完成：补发
            summary("a", "completedSuccess"), // 断线期间完成：补发
            summary("d", "error"), // 断线前已出错：不重发
            summary("e", "completedInterrupted"), // 断线前就终态：不重发
            summary("newErr", "error"), // 没见过的新任务已出错：不发
            summary("f", "error"), // 断线期间出错：补发 failed
            summary("stillRunning", "running"), // 仍在跑：不发
        )
        val notices = state.onSessionsSnapshot("ws", afterReconnect)
        assertEquals(listOf("c", "a", "f"), notices.map { it.taskId })
        assertEquals(listOf("completed:c", "completed:a", "failed:f"), notices.map { it.key })
        assertEquals(terminalNotices(byId(before), byId(afterReconnect)), notices)

        // 紧接着再推一份完全相同的快照（重订阅后常见）：一条都不重发。
        assertTrue(state.onSessionsSnapshot("ws", afterReconnect).isEmpty())
    }

    @Test
    fun `reconnect via upserts and deltas also retains previous`() {
        val clock = Clock()
        val state = openState(clock)
        state.onSessionsSnapshot("ws", listOf(summary("x", "running"), summary("y", "completedSuccess"), summary("z", "running")))

        clock.advance(60_000)
        val batch = state.onSessionsDeltas(
            "ws",
            listOf(upsert(summary("x", "completedSuccess")), upsert(summary("y", "completedSuccess")), upsert(summary("z", "error"))),
        )
        assertEquals(listOf("completed:x", "failed:z"), batch.map { it.key })

        clock.advance(60_000)
        assertTrue(state.onSessionUpserted("ws", summary("x", "completedSuccess")).isEmpty())
        // 基线里从未见过的任务即使单独 upsert 终态也不发（与 terminalNotices 一致）。
        assertTrue(state.onSessionUpserted("ws", summary("neverSeen", "completedSuccess")).isEmpty())
        assertTrue(state.onSessionUpserted("brandNewWorkspace", summary("brandNewDone", "completedSuccess")).isEmpty())
    }

    @Test
    fun `session removed is callable by outer layer and never notifies or wipes other tasks`() {
        val clock = Clock()
        val state = openState(clock)
        state.onSessionsSnapshot("ws", listOf(summary("a", "running"), summary("b", "running")))

        state.removeSession("ws", "a")
        // 重复移除、移除不存在的工作区/任务、空白参数都安全无操作。
        state.removeSession("ws", "a")
        state.removeSession("ws", "missing")
        state.removeSession("unknownWs", "a")
        state.removeSession("", "")
        state.removeSession("ws", " ")

        // a 的基线已被移除：之后同 id 以完成态再出现，按 before == null 处理，不发。
        assertTrue(state.onSessionUpserted("ws", summary("a", "completedSuccess")).isEmpty())
        // b 的基线仍在：running -> completedSuccess 正常发，证明移除 a 没清掉整个工作区的基线。
        assertEquals(listOf("b"), state.onSessionUpserted("ws", summary("b", "completedSuccess")).map { it.taskId })

        // 通过 delta 批处理移除也一样：不发完成通知，只清实时基线。
        val after = state.onSessionsDeltas(
            "ws",
            listOf(removed("b"), removed("nonexistent"), upsert(summary("c", "running"))),
        )
        assertTrue(after.isEmpty())
        assertEquals(1, state.onSessionUpserted("ws", summary("c", "completedSuccess")).size)
    }

    @Test
    fun `deltas batch applies atomically and ignores malformed entries`() {
        val clock = Clock()
        val state = openState(clock)

        // 工作区第一份数据即使来自 deltas 也只建基线。
        assertTrue(state.onSessionsDeltas("ws", listOf(upsert(summary("a", "running")), upsert(summary("pre", "completedSuccess")))).isEmpty())

        val notices = state.onSessionsDeltas(
            "ws",
            listOf(
                upsert(summary("a", "completedSuccess")),
                upsert(summary("b", "running")),
                upsert(summary("pre", "completedSuccess")),
                jsonObj("op" to "unknown.op", "session" to summary("ignored1", "error")),
                jsonObj("op" to "session.upserted"),
                upsert(jsonObj("title" to "缺 sessionId")),
                jsonObj("op" to "session.removed"),
                jsonObj("sessionId" to "a"),
            ),
        )
        assertEquals(listOf("a"), notices.map { it.taskId })

        assertTrue(state.onSessionsDeltas("ws", listOf(removed("b"), upsert(summary("c", "running")))).isEmpty())
        assertEquals(listOf("failed:c"), state.onSessionUpserted("ws", summary("c", "error")).map { it.key })
        // 被移除的 b 不再留在基线里：若之后出现完成态也不发（如同刚被索引收录）。
        assertTrue(state.onSessionUpserted("ws", summary("b", "completedSuccess")).isEmpty())
    }

    @Test
    fun `interaction notices only for ui synced active session and never for others`() {
        val clock = Clock()
        val state = EngineNotificationState(clock = clock::invoke)
        // 未收到 UI 同步前没有 activeSessionId，任何任务都不发交互通知。
        assertTrue(state.onPendingInteractions("A", listOf(permission("p0"))).isEmpty())
        assertFalse(state.isUiSynced)

        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A")
        assertEquals("A", state.activeSessionId)
        assertTrue(state.isUiSynced)

        // 别的任务 B 弹卡：绝不发，且不能污染 A 的 seen 基线。
        assertTrue(state.onPendingInteractions("B", listOf(permission("sharedId"))).isEmpty())
        assertTrue(state.onPendingInteractions("A", listOf(permission("p1"), permission("sharedId"))).isEmpty())

        assertTrue(state.onPendingInteractions("B", listOf(permission("sharedId"), permission("bOnly"))).isEmpty())

        // A 后来新增 p2：正常发；sharedId 在 A 的第一份基线里已见，不重发。
        val notices = state.onPendingInteractions("A", listOf(permission("p1"), permission("sharedId"), permission("p2")))
        assertEquals(listOf("interaction:A:p2"), notices.map { it.key })
        assertEquals(listOf("A"), notices.map { it.taskId })
    }

    @Test
    fun `switching active session and active null reset seen so first pending only builds baseline`() {
        val clock = Clock()
        val state = openState(clock, activeSessionId = "A")

        assertTrue(state.onPendingInteractions("A", listOf(permission("p1"))).isEmpty())
        assertEquals(listOf("interaction:A:p2"), state.onPendingInteractions("A", listOf(permission("p1"), permission("p2"))).map { it.key })

        // 直接切到 B：B 的第一份 pending 只建 seen，不通知 p3/p4。
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "B")
        assertTrue(state.onPendingInteractions("B", listOf(permission("p3"), permission("p4"))).isEmpty())
        assertEquals(listOf("interaction:B:p5"), state.onPendingInteractions("B", listOf(permission("p3"), permission("p5"))).map { it.key })

        // 不经过 null 直接从 B 切回 A：A 也算「切会话后的第一份」，只建基线，p6 不重发。
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A")
        assertTrue(state.onPendingInteractions("A", listOf(permission("p1"), permission("p2"), permission("p6"))).isEmpty())
        assertEquals(listOf("interaction:A:p7"), state.onPendingInteractions("A", listOf(permission("p1"), permission("p6"), permission("p7"))).map { it.key })

        // active = null 清空 seen：期间任何任务都不发；再切回 A 后第一份 pending 重新只建基线（p8 不因不在旧 seen 里而补发）。
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = null)
        assertNull(state.activeSessionId)
        assertTrue(state.onPendingInteractions("A", listOf(permission("p8"))).isEmpty())
        assertTrue(state.onPendingInteractions("B", listOf(permission("p9"))).isEmpty())

        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A")
        assertTrue(state.onPendingInteractions("A", listOf(permission("p1"), permission("p7"), permission("p8"))).isEmpty())
        assertEquals(listOf("interaction:A:p9"), state.onPendingInteractions("A", listOf(permission("p1"), permission("p7"), permission("p8"), permission("p9"))).map { it.key })
    }

    @Test
    fun `seen only grows never shrinks and survives same session foreground and setting syncs`() {
        val clock = Clock()
        val state = openState(clock, activeSessionId = "A")

        assertTrue(state.onPendingInteractions("A", emptyList()).isEmpty())
        assertEquals(1, state.onPendingInteractions("A", listOf(permission("p1"))).size)
        // 回答后从 pending 消失，再出现同 id：seen 没有减小，所以不再通知。
        assertTrue(state.onPendingInteractions("A", emptyList()).isEmpty())
        assertTrue(state.onPendingInteractions("A", listOf(permission("p1"))).isEmpty())

        // 同一活跃会话切到前台（不改 activeSessionId）：seen 保留；前台期间出现的 p2 被门拦下但也记入 seen。
        state.syncUiState(taskNotifications = true, inForeground = true, activeSessionId = "A")
        assertTrue(state.onPendingInteractions("A", listOf(permission("p1"), permission("p2"))).isEmpty())
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A")
        val backToBackground = state.onPendingInteractions("A", listOf(permission("p1"), permission("p2"), permission("p3")))
        assertEquals(listOf("interaction:A:p3"), backToBackground.map { it.key })

        // 关闭「任务通知」总开关：同样不重置 seen，关开关期间出现的 p4 不攒着补发。
        state.syncUiState(taskNotifications = false, inForeground = false, activeSessionId = "A")
        assertTrue(state.onPendingInteractions("A", listOf(permission("p3"), permission("p4"))).isEmpty())
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A")
        val onlyP5 = state.onPendingInteractions("A", listOf(permission("p3"), permission("p4"), permission("p5")))
        assertEquals(listOf("interaction:A:p5"), onlyP5.map { it.key })
    }

    @Test
    fun `interaction content rules delegate to interactionNotices and fallback title comes from summary`() {
        val clock = Clock()
        val state = openState(clock)
        state.onSessionsSnapshot("ws", listOf(summary("A", "running", "A的标题"), summary("B", "running", "摘要兜底标题")))
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A")

        assertTrue(state.onPendingInteractions("A", emptyList(), taskTitle = "显式标题").isEmpty())
        val planTool = jsonObj("interactionId" to "pl1", "payload" to jsonObj("kind" to "userInput", "toolName" to "ExitPlanMode"))
        val planSchema = jsonObj("interactionId" to "pl2", "payload" to jsonObj("kind" to "userInput", "schema" to jsonObj("interaction" to "plan_approval")))
        val plugin = jsonObj("interactionId" to "pi1", "payload" to jsonObj("kind" to "pluginInstall", "reason" to "推荐安装"))
        val pluginNoReason = jsonObj("interactionId" to "pi2", "payload" to jsonObj("kind" to "pluginInstall"))
        val pending = listOf(
            permission("p1", "要运行 ls"),
            question("q1", "用哪个版本？"),
            planTool,
            planSchema,
            plugin,
            hook("h1"),
            pluginNoReason,
            permission(" ", "空白 id 不发"),
            jsonObj("payload" to jsonObj("kind" to "permission")),
        )
        val actual = state.onPendingInteractions("A", pending, taskTitle = "显式标题")
        assertEquals(interactionNotices("A", emptySet(), pending, "显式标题"), actual)
        assertEquals(
            listOf("interaction:A:p1", "interaction:A:q1", "interaction:A:pl1", "interaction:A:pl2", "interaction:A:pi1"),
            actual.map { it.key },
        )
        assertEquals(
            listOf(
                Zh.NOTIFICATION_PERMISSION_REQUIRED,
                Zh.NOTIFICATION_INPUT_REQUIRED,
                Zh.NOTIFICATION_PLAN_APPROVAL_REQUIRED,
                Zh.NOTIFICATION_PLAN_APPROVAL_REQUIRED,
                Zh.PLUGIN_DISCOVERY_CONFIRM_TITLE,
            ),
            actual.map { it.title },
        )
        assertEquals(Zh.NOTIFICATION_PLAN_APPROVAL_BODY, actual[2].body)

        // 不传 taskTitle 时回退到 sessions-index 摘要里保存的标题。
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "B")
        assertTrue(state.onPendingInteractions("B", emptyList()).isEmpty())
        val bare = permission("bare", text = null)
        val fallbackNotices = state.onPendingInteractions("B", listOf(bare), taskTitle = null)
        assertEquals(1, fallbackNotices.size)
        assertEquals(Zh.NOTIFICATION_TASK_WITH_TITLE.replace("{title}", "摘要兜底标题"), fallbackNotices.single().body)
    }

    @Test
    fun `cross task same interactionId has independent keys and never dedupes each other`() {
        val clock = Clock(ms = 100_000L)
        val gate = NotificationDisplayGate(clock = clock::invoke)
        gate.onUiSync(taskNotifications = true, inForeground = false)

        val same = permission("same")
        val fromA = interactionNotices("task-a", emptySet(), listOf(same), null).single()
        val fromB = interactionNotices("task-b", emptySet(), listOf(same), null).single()
        assertEquals("interaction:task-a:same", fromA.key)
        assertEquals("interaction:task-b:same", fromB.key)

        assertTrue(gate.shouldShow(fromA))
        assertTrue("another task with same interactionId must pass immediately", gate.shouldShow(fromB))
        assertFalse("same task key is still deduped", gate.shouldShow(fromA))
        clock.advance(2_999)
        assertFalse(gate.shouldShow(fromA))
        clock.advance(1)
        assertTrue(gate.shouldShow(fromA))

        // 状态机端到端：A 刚发过 interactionId="same"，200ms 后切到 B 再发同 id，key 不同所以不被 3 秒去重挡住。
        val stateClock = Clock(ms = 500_000L)
        val state = openState(stateClock, activeSessionId = "task-a")
        state.onPendingInteractions("task-a", emptyList())
        assertEquals(listOf("interaction:task-a:same"), state.onPendingInteractions("task-a", listOf(same)).map { it.key })

        stateClock.advance(200)
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "task-b")
        state.onPendingInteractions("task-b", emptyList())
        val fromBByState = state.onPendingInteractions("task-b", listOf(same))
        assertEquals(listOf("interaction:task-b:same"), fromBByState.map { it.key })
        assertEquals(listOf("task-b"), fromBByState.map { it.taskId })
        assertTrue(state.onPendingInteractions("task-b", listOf(same)).isEmpty())
    }

    @Test
    fun `duplicate interactionId inside one frame only passes gate once`() {
        val clock = Clock()
        val state = openState(clock, activeSessionId = "A")
        state.onPendingInteractions("A", emptyList())
        val out = state.onPendingInteractions("A", listOf(permission("dup", "第一条"), permission("dup", "第二条")))
        assertEquals(1, out.size)
        assertEquals("interaction:A:dup", out.single().key)
        assertEquals("第一条", out.single().body)
        assertTrue(state.onPendingInteractions("A", listOf(permission("dup"))).isEmpty())
    }

    @Test
    fun `display gate requires ui sync taskNotifications true inForeground false and non blank text`() {
        val clock = Clock(ms = 1_000L)
        val gate = NotificationDisplayGate(clock = clock::invoke)

        assertFalse(gate.uiSynced)
        assertFalse(gate.shouldShow(TaskNotice("t", "k-before-sync", "标题", "正文")))
        assertEquals(0, gate.recentCount)

        // taskNotifications 关：即使已同步、不在前台也拒。
        gate.onUiSync(taskNotifications = false, inForeground = false)
        assertTrue(gate.uiSynced)
        assertFalse(gate.shouldShow(TaskNotice("t", "k-switch-off", "标题", "正文")))

        // 前台：taskNotifications 开也拒。
        gate.onUiSync(taskNotifications = true, inForeground = true)
        assertFalse(gate.shouldShow(TaskNotice("t", "k-foreground", "标题", "正文")))
        assertEquals("rejected notices do not pollute dedupe map", 0, gate.recentCount)

        // 门拒绝时不写去重表：同一 key 切回后台后立即可发（不被自己 10ms 前的拒绝挡住）。
        assertFalse(gate.shouldShow(TaskNotice("t", "k-foreground", "标题", "正文")))
        gate.onUiSync(taskNotifications = true, inForeground = false)
        assertTrue(gate.shouldShow(TaskNotice("t", "k-foreground", "标题", "正文")))
        assertEquals(1, gate.recentCount)

        // 空白标题/正文拒绝。
        assertFalse(gate.shouldShow(TaskNotice("t", "blank1", "  ", "正文")))
        assertFalse(gate.shouldShow(TaskNotice("t", "blank2", "标题", "\n")))
        assertEquals(1, gate.recentCount)
    }

    @Test
    fun `notification sound never participates in whether a notice is emitted`() {
        val clock = Clock(ms = 50_000L)
        val state = openState(clock, activeSessionId = "A")
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A", notificationSound = false)
        assertFalse(state.notificationSound)

        state.onSessionsSnapshot("ws", listOf(summary("s1", "running")))
        state.onPendingInteractions("A", emptyList())

        clock.advance(10)
        assertEquals(1, state.onSessionsSnapshot("ws", listOf(summary("s1", "completedSuccess"))).size)
        assertEquals(1, state.onPendingInteractions("A", listOf(permission("p1"))).size)
        assertFalse("sound still off for outer layer silent flag", state.notificationSound)

        // 声音打开后照常发；sound 字段如实更新供外层设置 setSilent。
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A", notificationSound = true)
        assertTrue(state.notificationSound)
        clock.advance(4_000)
        assertTrue(state.onSessionUpserted("ws", summary("s2", "running")).isEmpty())
        assertEquals(1, state.onSessionUpserted("ws", summary("s2", "error")).size)
        assertEquals(1, state.onPendingInteractions("A", listOf(permission("p1"), permission("p2"))).size)
    }

    @Test
    fun `same key dedupes for exactly three seconds and filter handles batches`() {
        val clock = Clock(ms = 50_000L)
        val gate = NotificationDisplayGate(clock = clock::invoke)
        gate.onUiSync(taskNotifications = true, inForeground = false)
        val n1 = TaskNotice("t", "same", "标题", "正文")
        val n2 = TaskNotice("t", "other", "标题", "正文")

        assertTrue(gate.shouldShow(n1))
        clock.advance(2_999)
        assertFalse(gate.shouldShow(n1))
        assertTrue(gate.shouldShow(n2))
        clock.advance(1) // 正好 3 秒：窗口结束，可以再放行
        assertTrue(gate.shouldShow(n1))

        // filter 同一批共用同一时刻：重复 key 只留第一条，不同 key 不受影响。先把窗口推进过去避免上一行的残留去重。
        clock.advance(3_000)
        val batch = listOf(n1, n1.copy(body = "同批重复 key"), n2)
        assertEquals(listOf(n1, n2), gate.filter(batch))
        clock.advance(3_000)
        assertEquals(listOf(n1, n2), gate.filter(listOf(n1, n2, n1)))
    }

    @Test
    fun `long time recent map is pruned on checks and explicit prune and stays bounded`() {
        val gate = NotificationDisplayGate()
        gate.onUiSync(taskNotifications = true, inForeground = false)
        // 1) 突发大量 key 后长时间没有新通知：手动 prune 一次全部清掉。
        repeat(2_000) { i ->
            assertTrue(gate.shouldShow(TaskNotice("t", "burst-$i", "标题", "正文"), now = 10_000L))
        }
        assertEquals(2_000, gate.recentCount)
        assertEquals(2_000, gate.pruneExpired(now = 10_000L + 3_600_000L))
        assertEquals(0, gate.recentCount)
        assertEquals(0, gate.pruneExpired(now = 10_000L))

        // 2) 部分过期只清过期的项。
        gate.shouldShow(TaskNotice("t", "old", "标题", "正文"), now = 1_000_000L)
        gate.shouldShow(TaskNotice("t", "fresh", "标题", "正文"), now = 1_001_500L)
        assertEquals(1, gate.pruneExpired(now = 1_003_000L))
        assertEquals(1, gate.recentCount)

        // 3) 模拟一周高频不同 key 的通知流（每次推进 4 秒），依靠 shouldShow / filter 自动清理，recent 永远不膨胀。
        var now = 2_000_000L
        repeat(30_000) { i ->
            now += 4_000L
            assertTrue(gate.shouldShow(TaskNotice("t", "stream-$i", "标题", "正文"), now = now))
            assertEquals(1, gate.recentCount)
        }
        now += 4_000L
        assertEquals(1, gate.filter(listOf(TaskNotice("t", "via-filter", "标题", "正文")), now = now).size)
        assertEquals(1, gate.recentCount)
    }

    @Test
    fun `events before first ui sync build baselines and never queue replay`() {
        val clock = Clock(ms = 1_000L)
        val state = EngineNotificationState(clock = clock::invoke)
        assertFalse(state.isUiSynced)

        // 首同步前：快照、upsert、deltas 都能建立并推进基线，交互事件返回空，全部不排队。
        assertTrue(state.onSessionsSnapshot("ws1", listOf(summary("a", "running"), summary("b", "running"), summary("oldDone", "completedSuccess"))).isEmpty())
        clock.advance(1_000)
        assertTrue(state.onSessionsSnapshot("ws1", listOf(summary("a", "completedSuccess"), summary("b", "error"), summary("oldDone", "completedSuccess"))).isEmpty())

        assertTrue(state.onSessionUpserted("ws2", summary("w2a", "running")).isEmpty())
        clock.advance(1_000)
        assertTrue(state.onSessionsDeltas("ws2", listOf(upsert(summary("w2a", "completedSuccess")))).isEmpty())
        assertTrue(state.onPendingInteractions("A", listOf(permission("preInteraction"))).isEmpty())

        // 首次收到 UI 同步：打开开关、退到后台，也不会有任何补发涌出。
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A")
        assertTrue(state.isUiSynced)
        clock.advance(10_000)

        assertTrue(state.onSessionsSnapshot("ws1", listOf(summary("a", "completedSuccess"), summary("b", "error"), summary("oldDone", "completedSuccess"))).isEmpty())
        assertTrue(state.onSessionsSnapshot("ws2", listOf(summary("w2a", "completedSuccess"))).isEmpty())

        // 首同步后的新边沿立即正常发（说明首同步前的推进不是把状态机锁死）。
        assertTrue(state.onSessionUpserted("ws1", summary("afterSync", "running")).isEmpty())
        assertEquals(listOf("completed:afterSync"), state.onSessionUpserted("ws1", summary("afterSync", "completedSuccess")).map { it.key })

        // 首同步前到达过的 pending 不算 seen（因为首同步前没有同步的 activeSessionId）；切到 A 后第一份 pending 只建 seen 基线。
        assertTrue(state.onPendingInteractions("A", listOf(permission("preInteraction"))).isEmpty())
        assertEquals(listOf("interaction:A:fresh"), state.onPendingInteractions("A", listOf(permission("preInteraction"), permission("fresh"))).map { it.key })
    }

    @Test
    fun `malformed null and wrong typed json never crash and behave like terminalNotices and interactionNotices`() {
        val clock = Clock()
        val state = openState(clock)

        val weirdSessions = listOf(
            jsonObj(),
            jsonObj("sessionId" to " ", "phase" to "running"),
            jsonObj("sessionId" to JsonNull, "phase" to "completedSuccess"),
            jsonObj("sessionId" to jsonObj("x" to 1), "phase" to "completedSuccess"),
            jsonObj("sessionId" to JsonPrimitive(12345), "phase" to JsonNull),
            jsonObj("sessionId" to "badPhase", "phase" to jsonObj("p" to "completedSuccess")),
            jsonObj("sessionId" to "badTitle", "phase" to "completedSuccess", "title" to jsonObj("nested" to "标题")),
        )
        // 第一份基线只收录能取出非空字符串 sessionId 的条目，不抛异常。
        assertTrue(state.onSessionsSnapshot("weirdWs", weirdSessions).isEmpty())

        val nextWeird = weirdSessions + listOf(
            jsonObj("sessionId" to "badTitle", "phase" to "error", "title" to JsonNull),
            jsonObj("sessionId" to "badPhase", "phase" to "completedSuccess", "title" to "恢复字符串标题"),
            jsonObj("sessionId" to "12345", "phase" to "error"),
        )
        val terminalOut = state.onSessionsSnapshot("weirdWs", nextWeird)
        assertEquals(terminalNotices(byIdWeird(weirdSessions), byIdWeird(nextWeird)), terminalOut)
        assertTrue(terminalOut.all { it.title.isNotBlank() && it.body.isNotBlank() })

        // 异常 interactions：payload 是 JsonNull / 字符串、schema 非对象、interactionId 非字符串等。
        state.onSessionsSnapshot("ws", listOf(summary("A", "running")))
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "A")
        assertTrue(state.onPendingInteractions("A", emptyList()).isEmpty())
        val weirdPending = listOf(
            jsonObj(),
            jsonObj("interactionId" to JsonNull, "payload" to jsonObj("kind" to "permission")),
            jsonObj("interactionId" to jsonObj("id" to 1), "payload" to jsonObj("kind" to "permission")),
            jsonObj("interactionId" to "nullPayload", "payload" to JsonNull),
            jsonObj("interactionId" to "strPayload", "payload" to JsonPrimitive("oops")),
            jsonObj("interactionId" to "badSchema", "payload" to jsonObj("kind" to "userInput", "toolName" to "Other", "schema" to JsonPrimitive(123))),
            jsonObj("interactionId" to "blankSummary", "payload" to jsonObj("kind" to "permission", "summary" to "   ")),
            permission("okPerm", "正常权限"),
        )
        val interactionOut = state.onPendingInteractions("A", weirdPending, taskTitle = "异常兜底标题")
        assertEquals(interactionNotices("A", emptySet(), weirdPending, "异常兜底标题"), interactionOut)
        assertTrue(interactionOut.all { it.taskId == "A" && it.title.isNotBlank() && it.body.isNotBlank() })
        assertTrue(state.onPendingInteractions("A", weirdPending, taskTitle = "异常兜底标题").isEmpty())

        // 异常 deltas 与空白参数。
        val deltaOut = state.onSessionsDeltas(
            "deltaWs",
            listOf(
                jsonObj(),
                jsonObj("op" to JsonNull),
                jsonObj("op" to 123),
                jsonObj("op" to "session.upserted", "session" to JsonNull),
                jsonObj("op" to "session.upserted", "session" to JsonPrimitive("not-obj")),
                jsonObj("op" to "session.removed", "sessionId" to JsonNull),
                removed(" "),
                upsert(summary("ok", "running")),
            ),
        )
        assertTrue(deltaOut.isEmpty())
        assertEquals(1, state.onSessionUpserted("deltaWs", summary("ok", "completedSuccess")).size)

        assertTrue(state.onSessionsSnapshot("", emptyList<JsonObject>()).isEmpty())
        assertTrue(state.onSessionsSnapshot("", mapOf("x" to summary("x", "completedSuccess"))).isEmpty())
        assertTrue(state.onSessionsSnapshot("   ", listOf(summary("y", "completedSuccess"))).isEmpty())
        assertTrue(state.onSessionsDeltas("", listOf(upsert(summary("x", "completedSuccess")))).isEmpty())
        assertTrue(state.onSessionUpserted("ws", jsonObj("phase" to "completedSuccess")).isEmpty())
        state.removeSession("", "")
        state.clearWorkspace("")
        state.clearWorkspace("neverExisted")
        assertTrue(state.gate.filter(emptyList()).isEmpty())
    }

    @Test
    fun `map snapshot overload clearWorkspace and blank active normalization work as documented`() {
        val clock = Clock()
        val state = openState(clock)
        assertTrue(state.onSessionsSnapshot("ws1", mapOf("a" to summary("a", "running"), " " to summary("bad"))).isEmpty())
        assertEquals(listOf("a"), state.onSessionsSnapshot("ws1", mapOf("a" to summary("a", "error"))).map { it.taskId })

        state.onSessionsSnapshot("ws2", mapOf("b" to summary("b", "running")))
        state.clearWorkspace("ws1")
        assertTrue(state.isUiSynced)

        // ws2 不受影响：照常发完成。
        assertEquals(1, state.onSessionsSnapshot("ws2", mapOf("b" to summary("b", "completedSuccess"))).size)
        // ws1 基线已被 clearWorkspace 清掉：下一次快照重新只建基线，即使相对旧基线有完成变化也不发。
        clock.advance(4_000)
        assertTrue(state.onSessionsSnapshot("ws1", mapOf("c" to summary("c", "completedSuccess"))).isEmpty())
        assertTrue(state.onSessionsSnapshot("ws1", mapOf("c" to summary("c", "running"))).isEmpty()) // 终态 -> 非终态本身不发
        clock.advance(4_000)
        assertEquals(1, state.onSessionsSnapshot("ws1", mapOf("c" to summary("c", "completedSuccess"))).size) // 新基线后的新一轮完成正常发

        // 空白 activeSessionId 归一化为 null：清空 seen 且不发交互通知。
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = "  ")
        assertNull(state.activeSessionId)
        assertTrue(state.onPendingInteractions("A", listOf(permission("p"))).isEmpty())
        assertTrue(state.onPendingInteractions("", listOf(permission("p"))).isEmpty())
    }

    @Test
    fun `un-gated baseline advances even while foreground and does not fire after returning to background`() {
        val clock = Clock()
        val state = openState(clock)
        state.syncUiState(taskNotifications = true, inForeground = true, activeSessionId = null)
        state.onSessionsSnapshot("ws", listOf(summary("fgTask", "running")))

        clock.advance(1_000)
        // 前台时完成：与 TaskNotifier 一样基线推进、通知被门拦下，不排队。
        assertTrue(state.onSessionsSnapshot("ws", listOf(summary("fgTask", "completedSuccess"))).isEmpty())

        clock.advance(10_000)
        // 用户锁屏/退后台后，不会补发刚才前台已完成的那条；但后台新完成的另一条会发。
        assertTrue(state.onSessionsSnapshot("ws", listOf(summary("fgTask", "completedSuccess"))).isEmpty())
        state.syncUiState(taskNotifications = true, inForeground = false, activeSessionId = null)
        assertTrue(state.onSessionsSnapshot("ws", listOf(summary("fgTask", "completedSuccess"), summary("bgTask", "running"))).isEmpty())
        assertEquals(listOf("bgTask"), state.onSessionUpserted("ws", summary("bgTask", "completedSuccess")).map { it.taskId })
    }

    private fun byIdWeird(list: List<JsonObject>): Map<String, JsonObject> =
        list.mapNotNull { s -> s.str("sessionId")?.takeIf { it.isNotBlank() }?.let { it to s } }.toMap()
}
