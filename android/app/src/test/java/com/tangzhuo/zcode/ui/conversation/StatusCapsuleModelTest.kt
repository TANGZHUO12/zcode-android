package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationReducer
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 状态胶囊模型（[StatusCapsuleModel]）单测。对齐上游桌面 `conversationStatusPanelModel.ts` 与
 * `ConversationStatusPanel.tsx`：按 kind 去重、workflow actor 去重、stopControl 唯一子智能体停止来源、
 * ended 只保留合适 bash 并消费 activitySummaryDismissed、子智能体 resultPending 不残留。
 */
class StatusCapsuleModelTest {

    // ── 1. 单子智能体双投影 = 1 ────────────────────────────────────────────────

    @Test
    fun `single subagent projected in both backgroundWorks and subagents running counts once`() {
        val m = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "task-1", "kind" to "subagent", "status" to "running", "title" to "审查代码", "startedAt" to 100L, "childSessionId" to "child-1", "cancellable" to true),
            ),
            subagentsRunning = listOf(
                jsonObj("childSessionId" to "child-1", "subagentType" to "reviewer", "title" to "审查代码", "status" to "running", "startedAt" to 100L,
                    "stopControl" to jsonObj("taskId" to "task-1", "executionId" to "exec-1")),
            ),
        )
        assertEquals(1, m.runningCount)
        assertEquals(1, m.runningSubagents.size)
        assertTrue(m.runningBashWorks.isEmpty())
        assertTrue(m.runningWorkflowRuns.isEmpty())
        assertEquals(1, m.runningEntries.size)
        assertEquals("agent:child-1", m.runningEntries.single().key)
        assertEquals(ActivityCapsuleState.RUNNING, m.state)
        assertEquals(1, m.secondaryCount)
        assertTrue(m.hasActivity)
    }

    // ── 2. 混合 bash + 子智能体计数 ────────────────────────────────────────────

    @Test
    fun `mixed bash subagent and workflow backgroundWorks are counted by kind without double projection`() {
        val m = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "b1", "kind" to "bash", "status" to "running", "title" to "编译", "startedAt" to 10L),
                jsonObj("workId" to "b2", "kind" to "bash", "status" to "running", "title" to "测试", "startedAt" to 20L, "cancellable" to true),
                // 同一批子智能体在 backgroundWorks 里也各有一条 running 投影：
                jsonObj("workId" to "s-work-1", "kind" to "subagent", "status" to "running", "title" to "子任务1", "startedAt" to 15L),
                jsonObj("workId" to "s-work-2", "kind" to "subagent", "status" to "running", "title" to "子任务2", "startedAt" to 25L),
                // 已完成的 bash 不算 running：
                jsonObj("workId" to "b-done", "kind" to "bash", "status" to "resultPending", "title" to "已完成的命令", "startedAt" to 1L, "endedAt" to 5L),
                // 未知 kind 也不能混进 bash：
                jsonObj("workId" to "u1", "kind" to "unknownKind", "status" to "running", "title" to "未知", "startedAt" to 3L),
            ),
            subagentsRunning = listOf(
                jsonObj("childSessionId" to "c1", "subagentType" to "a", "title" to "子任务1", "startedAt" to 15L),
                jsonObj("childSessionId" to "c2", "subagentType" to "b", "title" to "子任务2", "startedAt" to 25L),
            ),
        )
        assertEquals(2, m.runningBashWorks.size)
        assertEquals(2, m.runningSubagents.size)
        assertEquals(0, m.runningWorkflowRuns.size)
        assertEquals(4, m.runningCount)
        assertEquals(4, m.secondaryCount)
        assertEquals(listOf("b1", "b2"), m.runningBashWorks.map { it.workId }.sorted())
        assertEquals(1, m.endedBashWorks.size) // 已完成的 bash 仍作为本轮结束摘要显示
        assertEquals(ActivityCapsuleState.RUNNING, m.state)
    }

    // ── 3. resultPending 不残留 ────────────────────────────────────────────────

    @Test
    fun `subagent and workflow resultPending rows in backgroundWorks never linger as ended items`() {
        val withoutEndedProjection = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "sub-w1", "kind" to "subagent", "status" to "resultPending", "title" to "子智能体A", "startedAt" to 10L, "endedAt" to 20L),
                jsonObj("workId" to "wf-w1", "kind" to "workflow", "status" to "resultPending", "title" to "工作流A", "startedAt" to 11L, "endedAt" to 21L),
            ),
        )
        assertTrue(withoutEndedProjection.endedBashWorks.isEmpty())
        assertTrue(withoutEndedProjection.endedSubagents.isEmpty())
        assertEquals(0, withoutEndedProjection.endedCount)
        assertEquals(0, withoutEndedProjection.runningCount)
        assertFalse(withoutEndedProjection.hasActivity)
        assertFalse(withoutEndedProjection.hasContent)

        // 即使 subagents.ended 已经有该子智能体的权威结束记录，backgroundWorks 里滞后的 resultPending 也不能再叠一条重复行。
        val withAuthoritativeEnded = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "sub-w1", "kind" to "subagent", "status" to "resultPending", "title" to "子智能体A", "startedAt" to 10L, "endedAt" to 20L),
            ),
            subagentsEnded = listOf(
                jsonObj("childSessionId" to "cA", "subagentType" to "explore", "title" to "子智能体A", "status" to "success", "summary" to "找到了 3 处问题", "startedAt" to 10L, "endedAt" to 20L),
            ),
        )
        assertEquals(1, withAuthoritativeEnded.endedSubagents.size)
        assertEquals("找到了 3 处问题", withAuthoritativeEnded.endedSubagents.single().summary)
        assertTrue(withAuthoritativeEnded.endedBashWorks.isEmpty())
        assertEquals(1, withAuthoritativeEnded.endedCount)
        assertEquals(ActivityCapsuleState.COMPLETED, withAuthoritativeEnded.state)

        // bash 自己的 resultPending 是正常本轮完成结果，保留到下次发送被 dismissal 收起为止。
        val bashPending = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "bash-rp", "kind" to "bash", "status" to "resultPending", "title" to "./gradlew build", "startedAt" to 10L, "endedAt" to 90L),
            ),
        )
        assertEquals(1, bashPending.endedBashWorks.size)
        assertTrue(bashPending.endedBashWorks.single().isResultPending)
        assertEquals(ActivityCapsuleState.COMPLETED, bashPending.state)
    }

    // ── 4. dismissal（activitySummaryDismissed） ────────────────────────────────

    @Test
    fun `activitySummaryDismissed consumes ended bash subagent and workflow lists with proper rules`() {
        val backgroundWorks = listOf(
            jsonObj("workId" to "b1", "kind" to "bash", "status" to "resultPending", "title" to "命令1", "startedAt" to 10L, "endedAt" to 50L),
            jsonObj("workId" to "b2", "kind" to "bash", "status" to "failed", "title" to "失败命令", "startedAt" to 12L, "endedAt" to 55L),
            jsonObj("workId" to "b-running", "kind" to "bash", "status" to "running", "title" to "新命令", "startedAt" to 300L),
            jsonObj("workId" to "sub-w1", "kind" to "subagent", "status" to "resultPending", "title" to "子任务", "startedAt" to 10L),
        )
        val subagentsEnded = listOf(
            jsonObj("childSessionId" to "old-child", "subagentType" to "x", "title" to "旧子智能体", "status" to "success", "startedAt" to 1L, "endedAt" to 100L),
            // 同一个 child 在 dismissal 之后又有新结束：endedAt > at，不能被旧清除标记误杀（与桌面一致）。
            jsonObj("childSessionId" to "resumed-child", "subagentType" to "x", "title" to "重新结束的子智能体", "status" to "success", "startedAt" to 150L, "endedAt" to 250L),
            jsonObj("childSessionId" to "other-child", "subagentType" to "x", "title" to "未列入清除名单", "status" to "failed", "startedAt" to 1L, "endedAt" to 20L),
        )
        val workflowRuns = listOf(
            jsonObj("runId" to "run-old", "status" to "completed", "actors" to emptyList<Any>()),
            jsonObj("runId" to "run-keep", "status" to "errored", "actors" to emptyList<Any>(), "error" to "节点失败"),
        )
        val dismissed = jsonObj(
            "at" to 200L,
            "workIds" to listOf("b1"),
            "subagentIds" to listOf("old-child", "resumed-child"),
            "workflowRunIds" to listOf("run-old"),
        )
        val m = StatusCapsuleModel.build(
            backgroundWorks = backgroundWorks,
            subagentsEnded = subagentsEnded,
            workflowRuns = workflowRuns,
            activitySummaryDismissed = dismissed,
        )
        assertEquals(listOf("b2"), m.endedBashWorks.map { it.workId })
        assertEquals(listOf("resumed-child", "other-child"), m.endedSubagents.map { it.childSessionId })
        assertEquals(listOf("run-keep"), m.endedWorkflowRuns.map { it.runId })
        assertEquals(1, m.runningCount)
        assertEquals(ActivityCapsuleState.RUNNING, m.state) // 还有运行中的 bash 时状态优先 RUNNING

        // 运行中的 bash 不在时，未 dismiss 的失败项让状态变 FAILED。
        val noRunning = StatusCapsuleModel.build(
            backgroundWorks = backgroundWorks.filter { it.str("status") != "running" },
            subagentsEnded = subagentsEnded,
            workflowRuns = workflowRuns,
            activitySummaryDismissed = dismissed,
        )
        assertEquals(ActivityCapsuleState.FAILED, noRunning.state)
        assertTrue(noRunning.hasActivity)

        // 连运行中的 bash 也结束后，再把剩余非 running 的 workIds 一起 dismiss，整个活动胶囊应当消失。
        val fullyDismissed = StatusCapsuleModel.build(
            backgroundWorks = backgroundWorks.map {
                if (it.get("workId")?.toString()?.contains("b-running") == true) {
                    jsonObj("workId" to "b-running", "kind" to "bash", "status" to "resultPending", "title" to "新命令", "startedAt" to 300L, "endedAt" to 400L)
                } else it
            },
            subagentsEnded = subagentsEnded,
            workflowRuns = workflowRuns,
            activitySummaryDismissed = jsonObj(
                "at" to 500L,
                "workIds" to listOf("b1", "b2", "b-running"),
                "subagentIds" to listOf("old-child", "resumed-child", "other-child"),
                "workflowRunIds" to listOf("run-old", "run-keep"),
            ),
        )
        assertEquals(0, fullyDismissed.runningCount)
        assertEquals(0, fullyDismissed.endedCount)
        assertFalse(fullyDismissed.hasActivity)
        assertFalse(fullyDismissed.hasContent)

        // 没有任何 dismissal 时全部显示。
        val noDismissal = StatusCapsuleModel.build(backgroundWorks = backgroundWorks, subagentsEnded = subagentsEnded, workflowRuns = workflowRuns)
        assertEquals(2, noDismissal.endedBashWorks.size)
        assertEquals(3, noDismissal.endedSubagents.size)
        assertEquals(2, noDismissal.endedWorkflowRuns.size)
    }

    // ── 5. workflow actor 去重 + workflow 联接去重 ─────────────────────────────

    @Test
    fun `workflow actors are deduplicated from standalone subagents and workflow works join by runId`() {
        val m = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "run-1", "kind" to "workflow", "status" to "running", "title" to "代码巡检", "startedAt" to 100L, "cancellable" to true),
                jsonObj("workId" to "run-dup", "kind" to "workflow", "status" to "running", "title" to "第二流程", "startedAt" to 90L),
                // run-dup 没有 workflowRuns 记录（老 CLI 降级路径），应作为降级行出现一次且不在 bash 里。
                jsonObj("workId" to "bash-1", "kind" to "bash", "status" to "running", "title" to "npm test", "startedAt" to 120L),
            ),
            subagentsRunning = listOf(
                jsonObj("childSessionId" to "actor-1", "subagentType" to "explore", "title" to "actor 1", "startedAt" to 101L,
                    "stopControl" to jsonObj("taskId" to "t-a1", "executionId" to "e-a1")),
                jsonObj("childSessionId" to "actor-2", "subagentType" to "review", "title" to "actor 2", "startedAt" to 102L),
                jsonObj("childSessionId" to "standalone-1", "subagentType" to "general", "title" to "独立子智能体", "startedAt" to 105L,
                    "stopControl" to jsonObj("taskId" to "t-s1", "executionId" to "e-s1")),
            ),
            subagentsEnded = listOf(
                // 已完成的 workflow actor（sessionId 出现在 run.actors 里）不该出现在独立子智能体结束列表里。
                jsonObj("childSessionId" to "actor-3", "subagentType" to "review", "title" to "完成的 actor 3", "status" to "success", "endedAt" to 130L),
                jsonObj("childSessionId" to "ended-solo", "subagentType" to "review", "title" to "独立结束子智能体", "status" to "success", "endedAt" to 131L),
            ),
            workflowRuns = listOf(
                jsonObj(
                    "runId" to "run-1", "status" to "running", "toolCallId" to "tc-1",
                    "actors" to listOf(
                        jsonObj("sessionId" to "actor-1", "name" to "探索者", "siteId" to "explore", "status" to "running"),
                        jsonObj("sessionId" to "actor-2", "name" to "", "siteId" to "reviewer", "status" to "running"),
                        jsonObj("sessionId" to null, "name" to "", "siteId" to "detached-site", "status" to "pending"),
                        jsonObj("sessionId" to "actor-3", "name" to "已完成审查员", "siteId" to "reviewer", "status" to "completed"),
                    ),
                ),
            ),
        )
        assertEquals(2, m.runningWorkflowRuns.size) // run-1（有 run 投影）+ run-dup（无 run 投影的降级行）
        val run1 = m.runningWorkflowRuns.first { it.runId == "run-1" }
        assertEquals("代码巡检", run1.title)
        assertEquals(CapsuleStopAction.CancelWork("run-1"), run1.stop)
        assertEquals(listOf("探索者", "reviewer", "detached-site", "已完成审查员"), run1.actors.map { it.label })

        // 降级行 run-dup 也在（runningWorkflowRuns 共 2 个：run-1 和降级 run-dup），且都不进 bash。
        assertEquals(2, m.runningWorkflowRuns.size)
        assertEquals(listOf("run-1", "run-dup"), m.runningWorkflowRuns.map { it.runId }.sorted())
        assertEquals(1, m.runningWorkflowRuns.count { it.status != null })
        assertEquals(1, m.runningBashWorks.size)

        // actor-1、actor-2 被 workflow 归属剔除，只剩 standalone-1。
        assertEquals(listOf("standalone-1"), m.runningSubagents.map { it.childSessionId })
                assertEquals(4, m.runningCount)
        assertEquals(listOf("ended-solo"), m.endedSubagents.map { it.childSessionId }) // actor-3 是 workflow actor 被去重

        // 去重：subagents.running 里同一个 childSessionId 重复也只算一个。
        val dup = StatusCapsuleModel.build(
            subagentsRunning = listOf(
                jsonObj("childSessionId" to "c1", "title" to "第一次", "subagentType" to "a"),
                jsonObj("childSessionId" to "c1", "title" to "第二次", "subagentType" to "a"),
            ),
        )
        assertEquals(1, dup.runningSubagents.size)
        assertEquals("第一次", dup.runningSubagents.single().title)
    }

    @Test
    fun `pending workflow run is active and stop is withheld when backing work already left running`() {
        val m = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                // run 还在 running，但 work 已到 resultPending：题名和 startedAt 仍取 work，Stop 必须收掉（桌面字段分簇规则）。
                jsonObj("workId" to "wf-p", "kind" to "workflow", "status" to "resultPending", "title" to "还在跑的工作流", "startedAt" to 50L, "cancellable" to true),
            ),
            workflowRuns = listOf(
                jsonObj("runId" to "wf-p", "status" to "running", "actors" to emptyList<Any>()),
                jsonObj("runId" to "wf-pending", "status" to "pending", "actors" to emptyList<Any>()),
                jsonObj("runId" to "wf-only-run", "status" to "running", "actors" to emptyList<Any>()),
            ),
        )
        assertEquals(3, m.runningWorkflowRuns.size)
        assertEquals(3, m.runningCount)
        val first = m.runningWorkflowRuns.first { it.runId == "wf-p" }
        assertEquals("还在跑的工作流", first.title)
        assertEquals(50L, first.startedAt)
        assertNull(first.stop)
        assertNull(m.runningWorkflowRuns.first { it.runId == "wf-only-run" }.stop) // 没有 work 就没有 workId / Stop
        assertNull(m.endedWorkflowRuns.singleOrNull { it.runId == "wf-p" })
        assertTrue(m.endedBashWorks.isEmpty()) // workflow 的 resultPending 不进 bash ended
    }

    // ── 6. 停止控制来源 ────────────────────────────────────────────────────────

    @Test
    fun `subagent stop comes only from stopControl and never falls back to background work id`() {
        val all = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "sub-task-9", "kind" to "subagent", "status" to "running", "title" to "子任务", "childSessionId" to "c-no-stop", "cancellable" to true),
            ),
            subagentsRunning = listOf(
                // 有完整 stopControl → StopSubagent
                jsonObj("childSessionId" to "c-full", "subagentType" to "a", "title" to "有控制句柄",
                    "stopControl" to jsonObj("taskId" to "task-9", "executionId" to "exec-9")),
                // 没有 stopControl，但 backgroundWorks 有 workId 且 cancellable → 依然不给停止按钮！
                jsonObj("childSessionId" to "c-no-stop", "subagentType" to "a", "title" to "无控制句柄"),
                // stopControl 缺 executionId → 不给
                jsonObj("childSessionId" to "c-partial", "subagentType" to "a", "title" to "缺字段",
                    "stopControl" to jsonObj("taskId" to "task-p")),
                // stopControl 空字符串 → 不给
                jsonObj("childSessionId" to "c-blank", "subagentType" to "a", "title" to "空字段",
                    "stopControl" to jsonObj("taskId" to "", "executionId" to "e")),
            ),
        )
        assertEquals(4, all.runningSubagents.size)
        val byId = all.runningSubagents.associateBy { it.childSessionId }
        assertEquals(CapsuleStopAction.StopSubagent("task-9", "exec-9"), byId.getValue("c-full").stop)
        assertNull(byId.getValue("c-no-stop").stop)
        assertNull(byId.getValue("c-partial").stop)
        assertNull(byId.getValue("c-blank").stop)
        // 所有子智能体停止动作类型都是 StopSubagent，绝不出现 CancelWork。
        assertTrue(all.runningSubagents.all { it.stop == null || it.stop is CapsuleStopAction.StopSubagent })

        // bash 与 workflow 的取消才走 CancelWork(workId)。
        val workStops = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "b1", "kind" to "bash", "status" to "running"),
                jsonObj("workId" to "b2", "kind" to "bash", "status" to "running", "cancellable" to false),
                jsonObj("workId" to "w1", "kind" to "workflow", "status" to "running", "cancellable" to false),
            ),
        )
        assertEquals(CapsuleStopAction.CancelWork("b1"), workStops.runningBashWorks.first { it.workId == "b1" }.stop)
        assertNull(workStops.runningBashWorks.first { it.workId == "b2" }.stop)
        assertNull(workStops.runningWorkflowRuns.first { it.runId == "w1" }.stop)
    }

    // ── 7. 从 ConversationModel 读取且不改上游 V4 / reducer 原始存储 ───────────

    @Test
    fun `from ConversationModel reads V4 keys without mutating reducer raw storage`() {
        val snapshot = jsonObj(
            "sessionId" to "sess-1",
            "logEpoch" to "ep-1",
            "seq" to 0,
            "revision" to 1,
            "control" to jsonObj("phase" to "running", "canStop" to true, "activeWorks" to emptyList<Any>()),
            "config" to jsonObj("mode" to "build", "planEnabled" to false),
            "meta" to jsonObj("title" to "测试会话"),
            "queue" to jsonObj("items" to emptyList<Any>()),
            "pendingInteractions" to emptyList<Any>(),
            "rows" to jsonObj("window" to emptyList<Any>(), "totalCount" to 0, "firstRowId" to null),
            "backgroundWorks" to listOf(
                jsonObj("workId" to "bw-sub", "kind" to "subagent", "status" to "running", "title" to "子任务", "childSessionId" to "child-1"),
                jsonObj("workId" to "bw-sub-rp", "kind" to "subagent", "status" to "resultPending", "title" to "已结束子任务", "endedAt" to 30L),
                jsonObj("workId" to "bw-bash", "kind" to "bash", "status" to "running", "title" to "ls", "startedAt" to 10L),
            ),
            "subagents" to jsonObj(
                "revision" to 2,
                "childSessionIds" to listOf("child-1"),
                "running" to listOf(
                    jsonObj("childSessionId" to "child-1", "subagentType" to "explore", "title" to "子任务", "status" to "running", "startedAt" to 12L,
                        "stopControl" to jsonObj("taskId" to "t1", "executionId" to "e1")),
                ),
                "ended" to listOf(
                    jsonObj("childSessionId" to "ended-c", "subagentType" to "plan", "title" to "规划", "status" to "success", "summary" to "计划好了", "startedAt" to 5L, "endedAt" to 30L),
                ),
                "endedTotal" to 1,
            ),
            "activitySummaryDismissed" to jsonObj("at" to 25L, "workIds" to emptyList<Any>(), "subagentIds" to emptyList<Any>(), "workflowRunIds" to emptyList<Any>()),
        )
        val reducer = ConversationReducer().apply { applySnapshot(snapshot) }
        val conversation = reducer.buildModel("sess-1")
        val rawBefore = conversation.rawState.toString()
        val worksBefore = conversation.backgroundWorks.toString()

        val m = StatusCapsuleModel.from(conversation)
        assertEquals(2, m.runningCount) // 1 bash + 1 subagent（backgroundWorks 的 subagent 行不重复计）
        assertEquals(1, m.runningBashWorks.size)
        assertEquals(1, m.runningSubagents.size)
        assertEquals(CapsuleStopAction.StopSubagent("t1", "e1"), m.runningSubagents.single().stop)
        assertEquals(1, m.endedSubagents.size)
        assertEquals("计划好了", m.endedSubagents.single().summary)
        assertTrue(m.endedBashWorks.isEmpty())

        // 原始存储逐字未变：子智能体行仍在 backgroundWorks 里，rawState 未被改写。
        assertEquals(rawBefore, conversation.rawState.toString())
        assertEquals(worksBefore, conversation.backgroundWorks.toString())
        assertEquals(3, conversation.backgroundWorks.size)
        assertEquals(conversation.rawState["subagents"].toString(), reducer.buildModel("sess-1").rawState["subagents"].toString())
    }

    // ── 8. 排序、目标/待办与标签状态 ──────────────────────────────────────────

    @Test
    fun `running entries sort by startedAt then key and state labels follow desktop rules`() {
        val m = StatusCapsuleModel.build(
            goal = jsonObj("status" to "active", "objective" to "完成发布"),
            planItems = listOf(jsonObj("id" to "t1", "status" to "pending", "content" to "一步")),
            backgroundWorks = listOf(
                jsonObj("workId" to "late", "kind" to "bash", "status" to "running", "startedAt" to 200L),
                jsonObj("workId" to "early", "kind" to "bash", "status" to "running", "startedAt" to 50L),
            ),
            subagentsRunning = listOf(
                jsonObj("childSessionId" to "z-agent", "subagentType" to "a", "title" to "无时间", "status" to "running"),
            ),
        )
        assertEquals(listOf("bash:early", "bash:late", "agent:z-agent"), m.runningEntries.map { it.key })
        assertTrue(m.hasGoal)
        assertTrue(m.hasTodo)
        assertTrue(m.hasContent)
        assertEquals(ActivityCapsuleState.RUNNING, m.state)

        // 只有取消的结束项 → STOPPED；有失败 → FAILED 优先。
        val stopped = StatusCapsuleModel.build(
            backgroundWorks = listOf(jsonObj("workId" to "b", "kind" to "bash", "status" to "cancelled", "title" to "被取消")),
        )
        assertEquals(ActivityCapsuleState.STOPPED, stopped.state)
        val failed = StatusCapsuleModel.build(
            backgroundWorks = listOf(
                jsonObj("workId" to "b1", "kind" to "bash", "status" to "cancelled", "title" to "被取消"),
                jsonObj("workId" to "b2", "kind" to "bash", "status" to "failed", "title" to "失败"),
            ),
        )
        assertEquals(ActivityCapsuleState.FAILED, failed.state)
        assertEquals(1, failed.failedCount)
        assertEquals("非运行有失败时副计数按 failedCount，而不是含取消项的 endedCount", 1, failed.secondaryCount)

        // goal/todo 还在时，即使活动清空整行仍有内容；活动为空且 goal/todo 都没有才不显示。
        val onlyTodo = StatusCapsuleModel.build(planItems = listOf(jsonObj("id" to "1", "status" to "completed")))
        assertFalse(onlyTodo.hasActivity)
        assertTrue(onlyTodo.hasContent)
        assertFalse(StatusCapsuleModel.build().hasContent)
    }
}
