package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.jsonObj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 本轮审查修复的状态胶囊/工作流行为测试（全部直接调用纯函数与模型验证状态，不只对源码字符串）。
 */
class StatusCapsulePresentationLogicTest {

    private fun workflowWork(runId: String, status: String = "running", title: String = "巡检", cancellable: Boolean = true) =
        jsonObj("workId" to runId, "kind" to "workflow", "status" to status, "title" to title, "startedAt" to 1_000L, "cancellable" to cancellable)

    private fun workflowRun(runId: String, status: String, actors: List<Any> = emptyList<Any>()) =
        jsonObj("runId" to runId, "status" to status, "endedAt" to 9_000L, "actors" to actors)

    @Test
    fun `effectiveCapsuleOpen closes immediately when section disappears or key invalid`() {
        assertEquals("goal", effectiveCapsuleOpen("goal", hasGoal = true, hasTodo = true, hasActivity = true))
        assertNull("goal 分区消失时不能还开着 goal", effectiveCapsuleOpen("goal", hasGoal = false, hasTodo = true, hasActivity = true))
        assertNull(effectiveCapsuleOpen("todo", hasGoal = true, hasTodo = false, hasActivity = true))
        assertNull(effectiveCapsuleOpen("activity", hasGoal = true, hasTodo = true, hasActivity = false))
        assertNull(effectiveCapsuleOpen("unknown-section", true, true, true))
        assertNull(effectiveCapsuleOpen(null, true, true, true))
        assertEquals("activity", effectiveCapsuleOpen("activity", hasGoal = false, hasTodo = false, hasActivity = true))

        // 组合入口按 sessionId 记忆并在 activeOpen 变化时回写：切会话自然重置 open。
        val uiSrc = listOf(
            File("src/main/java/com/tangzhuo/zcode/ui/conversation/StatusCapsules.kt"),
            File("app/src/main/java/com/tangzhuo/zcode/ui/conversation/StatusCapsules.kt"),
        ).first { it.isFile }.readText()
        assertTrue(uiSrc.contains("remember(session.sessionId)"))
        assertTrue(uiSrc.contains("effectiveCapsuleOpen(open"))
    }

    @Test
    fun `terminal run plus still running work keeps single unique running row and transitions to ended once work settles`() {
        for (terminalStatus in listOf("completed", "errored", "stopped")) {
            val m = StatusCapsuleModel.build(
                backgroundWorks = listOf(
                    workflowWork("wf-1", status = "running"),
                    // 重复 backgroundWork 同 workId 也不能多出第二条 running 行。
                    workflowWork("wf-1", status = "running"),
                ),
                workflowRuns = listOf(workflowRun("wf-1", terminalStatus)),
            )
            assertEquals("$terminalStatus + running work 只能留唯一 running 行", 1, m.runningWorkflowRuns.size)
            assertEquals(1, m.runningEntries.size)
            assertEquals(1, m.runningCount)
            val row = m.runningWorkflowRuns.single()
            assertEquals("wf-1", row.runId)
            assertEquals("running", row.status)
            assertEquals(CapsuleStopAction.CancelWork("wf-1"), row.stop)
            assertTrue("尚未真正结算完 work 时不应同时出现 ended 行", m.endedWorkflowRuns.isEmpty())
            assertEquals("不能把同一 run 在面板里一跑一结出现两行", 1, m.runningEntries.size + m.endedEntries.count { it.key == "workflow:wf-1" })
            assertEquals(ActivityCapsuleState.RUNNING, m.state)

            // work 离开 running 后：唯一 running 行撤掉，转为唯一 ended 行（不丢记录也不残留 running）。
            val settled = StatusCapsuleModel.build(
                backgroundWorks = listOf(workflowWork("wf-1", status = "resultPending")),
                workflowRuns = listOf(workflowRun("wf-1", terminalStatus)),
            )
            assertTrue(settled.runningWorkflowRuns.isEmpty())
            assertEquals(1, settled.endedWorkflowRuns.size)
            assertEquals("wf-1", settled.endedWorkflowRuns.single().runId)
        }
    }

    @Test
    fun `active run plus running work still produces single running row`() {
        val m = StatusCapsuleModel.build(
            backgroundWorks = listOf(workflowWork("wf-a", "running")),
            workflowRuns = listOf(workflowRun("wf-a", "running")),
        )
        assertEquals(1, m.runningWorkflowRuns.size)
        assertEquals(0, m.endedWorkflowRuns.size)
        assertEquals("running", m.runningWorkflowRuns.single().status)
    }

    @Test
    fun `actors keep status and ordinal sorted running first then ordinal and used on both running and ended rows`() {
        val actors = listOf(
            jsonObj("siteId" to "s-c", "name" to "C", "status" to "completed", "ordinal" to 3L),
            jsonObj("siteId" to "s-b2", "name" to "B2", "status" to "running", "ordinal" to 2L),
            jsonObj("siteId" to "s-b1", "name" to "B1", "status" to "running", "ordinal" to 1L),
            jsonObj("siteId" to "s-p", "name" to "P", "status" to "pending"),
            jsonObj("siteId" to "s-e", "name" to "E", "status" to "errored", "ordinal" to 0L),
            // 无 sessionId / 无 name 的 actor 也保留（不丢状态/ordinal，label 回落 siteId）。
            jsonObj("siteId" to "s-detached", "name" to "", "status" to "completed", "ordinal" to 4L),
        )
        val m = StatusCapsuleModel.build(workflowRuns = listOf(workflowRun("wf-r", "running", actors)))
        val list = m.runningWorkflowRuns.single().actors
        assertEquals(listOf("B1", "B2", "E", "C", "s-detached", "P"), list.map { it.label })
        assertEquals(listOf("running", "running", "errored", "completed", "completed", "pending"), list.map { it.status })
        assertEquals(listOf(1L, 2L, 0L, 3L, 4L, null), list.map { it.ordinal })
        // 全部 6 个 actor 保留（结束/pending 的 actor 不被过滤掉）。
        assertEquals(6, list.size)

        assertEquals("B1、B2、E…", workflowActorLabelsText(list, separator = "、", maxShown = 3))
        assertEquals("B1、B2…", workflowActorLabelsText(list, separator = "、", maxShown = 2))
        assertEquals("B1、B2", workflowActorLabelsText(list.take(2), separator = "、"))
        assertEquals("", workflowActorLabelsText(emptyList(), separator = "、"))

        // 已结束 workflow 的 actors 也完整保留在模型里，供结束行展示。
        val ended = StatusCapsuleModel.build(
            backgroundWorks = listOf(workflowWork("wf-e", status = "completed")),
            workflowRuns = listOf(workflowRun("wf-e", "completed", actors)),
        )
        assertEquals(1, ended.endedWorkflowRuns.size)
        val endedActors = ended.endedWorkflowRuns.single().actors
        assertEquals(6, endedActors.size)
        assertEquals(list, endedActors)
        assertTrue(workflowActorLabelsText(endedActors, separator = "、").isNotEmpty())

        val uiSrc = listOf(
            File("src/main/java/com/tangzhuo/zcode/ui/conversation/StatusCapsules.kt"),
            File("app/src/main/java/com/tangzhuo/zcode/ui/conversation/StatusCapsules.kt"),
        ).first { it.isFile }.readText()
        assertTrue("结束行渲染必须显示 workflow actors", uiSrc.contains("entry is EndedWorkflowItem && entry.actors.isNotEmpty()"))
    }

    @Test
    fun `pending workflow rows do not accumulate elapsed time while running rows do`() {
        val start = 10_000L
        assertNull("pending 开始时不计时", runningElapsedSeconds("pending", start, start + 1_000))
        assertNull("pending 过了一分钟也仍不计时", runningElapsedSeconds("pending", start, start + 60_000))
        assertNull("pending 过了十分钟仍不计时", runningElapsedSeconds("pending", start, start + 600_000))
        assertEquals(60L, runningElapsedSeconds("running", start, start + 60_000))
        assertEquals(1L, runningElapsedSeconds(null, start, start + 100))
        assertNull(runningElapsedSeconds("running", null, start + 100))

        val m = StatusCapsuleModel.build(workflowRuns = listOf(workflowRun("wf-p", "pending")))
        val entry = m.runningEntries.single() as RunningWorkflowItem
        assertEquals("pending", runningEntryStatus(entry))
        assertNull(runningElapsedSeconds(runningEntryStatus(entry), entry.startedAt, System.currentTimeMillis()))
    }

    @Test
    fun `stop button pending gate blocks double taps and recovers after finish`() {
        val s0 = StopRequestState()
        val (s1, start1) = beginStopRequest(s0, actionAvailable = true)
        assertTrue(start1)
        assertTrue(s1.pending)

        val (s2, start2) = beginStopRequest(s1, actionAvailable = true)
        assertFalse("pending 中连点第二次必须被拦下", start2)
        assertEquals(s1, s2)
        assertFalse(beginStopRequest(s2, actionAvailable = true).second)

        val sDone = finishStopRequest(s2)
        assertFalse(sDone.pending)
        assertTrue("请求结束后允许再次发起", beginStopRequest(sDone, actionAvailable = true).second)

        // 不可用时不进入 pending，不会卡死后续操作。
        val (unavailable, startBad) = beginStopRequest(s0, actionAvailable = false)
        assertFalse(startBad)
        assertFalse(unavailable.pending)

        val uiSrc = listOf(
            File("src/main/java/com/tangzhuo/zcode/ui/conversation/StatusCapsules.kt"),
            File("app/src/main/java/com/tangzhuo/zcode/ui/conversation/StatusCapsules.kt"),
        ).first { it.isFile }.readText()
        assertTrue(uiSrc.contains("beginStopRequest(") && uiSrc.contains("finishStopRequest("))
        assertTrue("StopButton 必须按 pending 禁用点击", uiSrc.contains(".zClickable(enabled = !pending, onClick = onClick)"))
        // 子智能体停止改由 SubagentStopCoordinator 持有 pending 并等权威投影收口，不再在 stopSubagent ACK 的 finally 里立即解锁。
        assertTrue(uiSrc.contains("subagentStopState.isPending(target)"))
        assertTrue(uiSrc.contains("subagentStops.requestStop("))
        assertFalse("StopSubagent 分支不得在 finally 里直接 finishStopRequest 立即解锁", uiSrc.contains("is CapsuleStopAction.StopSubagent -> session.stopSubagent("))
        // 停止按钮作为 trailing 传给 ActivityRow（在行外层 Row，不在详情/折叠 Column 内）。
        assertTrue(uiSrc.contains("ActivityRow(icon, title, metaText) {\n                StopActionButton(entry, session, subagentStopState, subagentStops, subagentsRevision)\n            }"))
        val rowFn = uiSrc.substringAfter("private fun ActivityRow(").substringBefore("private fun StopButton(")
        assertFalse("ActivityRow 内部不应引入折叠子层把 trailing 藏进去", rowFn.contains("AnimatedVisibility") || rowFn.contains("if (expanded)"))
    }

    @Test
    fun `non-running capsule icon and secondaryCount follow failedCount and completedCount`() {
        val bash = { id: String, st: String ->
            jsonObj("workId" to id, "kind" to "bash", "status" to st, "title" to id, "startedAt" to 1L, "endedAt" to 2L)
        }
        // 运行中优先。
        val running = StatusCapsuleModel.build(
            backgroundWorks = listOf(jsonObj("workId" to "r", "kind" to "bash", "status" to "running"), bash("f", "failed")),
        )
        assertEquals(ActivityCapsuleIcon.RUNNING, activityCapsuleIconFor(running))
        assertEquals(running.runningCount, running.secondaryCount)

        // 非运行有失败：图标按失败，副计数 = failedCount（2）而不是 endedCount（4）。
        val failed = StatusCapsuleModel.build(
            backgroundWorks = listOf(bash("f1", "failed"), bash("f2", "failed"), bash("s1", "cancelled"), bash("c1", "completed")),
            completedActivityCount = 1L,
        )
        assertEquals(2, failed.failedCount)
        assertEquals(1, failed.completedCount)
        assertEquals(4, failed.endedCount)
        assertEquals(ActivityCapsuleState.FAILED, failed.state)
        assertEquals(ActivityCapsuleIcon.FAILED, activityCapsuleIconFor(failed))
        assertEquals(2, failed.secondaryCount)

        // 无失败有完成：图标 COMPLETED，副计数 = completedCount（3）而不是 endedCount（4）。
        val completed = StatusCapsuleModel.build(
            backgroundWorks = listOf(bash("c1", "completed"), bash("c2", "completed"), bash("c3", "completed"), bash("s1", "cancelled")),
            completedActivityCount = 3L,
        )
        assertEquals(3, completed.completedCount)
        assertEquals(ActivityCapsuleState.COMPLETED, completed.state)
        assertEquals(ActivityCapsuleIcon.COMPLETED, activityCapsuleIconFor(completed))
        assertEquals(3, completed.secondaryCount)

        // 只有取消项：STOPPED 图标，副计数不拿 failedCount/completedCount 之外的 endedCount 凑数。
        val stopped = StatusCapsuleModel.build(backgroundWorks = listOf(bash("s1", "cancelled")))
        assertEquals(ActivityCapsuleState.STOPPED, stopped.state)
        assertEquals(ActivityCapsuleIcon.STOPPED, activityCapsuleIconFor(stopped))
        assertNull(stopped.secondaryCount)
    }
}
