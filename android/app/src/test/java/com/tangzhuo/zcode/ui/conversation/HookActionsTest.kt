package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 钩子按钮出不出、单独操作栏出不出（TurnCopy.kt 里的判定），期望值对着上游算：
 * hasHookActions（ConversationTurnGroup.tsx）、timelineOnly 和 resolveTurnRunning（conversationTurnRenderUnits.ts）。
 */
class HookActionsTest {
    private var nextId = 1L

    private fun row(kind: String, state: String? = null, status: String? = null): ConversationRow =
        ConversationRow(jsonObj("rowId" to nextId++, "kind" to kind, "state" to state, "status" to status))

    /** 轮头：state 是 running / completedSuccess / completedInterrupted / failed，executionKind 是 agent / controlOnly。 */
    private fun header(state: String, executionKind: String = "agent"): ConversationRow =
        ConversationRow(jsonObj("rowId" to nextId++, "kind" to "turnHeader", "state" to state, "executionKind" to executionKind))

    /** 一条真正执行过的钩子行（didExecute=true、已跑完）。 */
    private fun executedHook(): ConversationRow = ConversationRow(
        jsonObj(
            "rowId" to nextId++, "kind" to "hookInvocation", "entityId" to "ent_1", "hookEventName" to "SessionStart",
            "executions" to listOf(jsonObj("hookRunId" to "run_1", "hookIndex" to 0, "didExecute" to true, "state" to "completed", "sourceKind" to "user")),
        ),
    )

    private fun turn(vararg rows: ConversationRow): List<ConversationRow> = rows.toList()

    // ── 出不出按钮（R3）───────────────────────────────────────────────────────

    @Test
    fun `a running turn shows no hook button`() {
        // 轮在跑不出按钮；其余条件都满足时，「在跑」是唯一挡住它的那条。
        val rows = turn(header("running"), row("userInput"), executedHook())
        assertFalse(showHookAction(rows, running = true))
        assertTrue(showHookAction(rows, running = false))
    }

    @Test
    fun `a timeline-only turn shows no hook button`() {
        // /compact、切换模型这种只有时间线标记的轮不出按钮（上游注释：防止历史遗留的
        // didExecute=true 钩子把这种维护轮凭空挂出一个说不清的操作栏）。
        val rows = turn(header("completedSuccess"), row("timelineMarker"), executedHook())
        assertTrue(turnTimelineOnly(rows))
        assertFalse(showHookAction(rows, running = false))
    }

    @Test
    fun `timeline-only requires work rows`() {
        // 上游 timelineOnly 还有「工作行数 > 0」这条：只有钩子行的轮不算「只有时间线标记」，
        // 不在跑时按钮照出（上游 shouldKeepRenderUnit 也专门为这种轮留了保留条件）。
        val rows = turn(header("completedSuccess"), executedHook())
        assertFalse(turnTimelineOnly(rows))
        assertTrue(showHookAction(rows, running = false))
    }

    // ── 「在不在跑」按轮头判（R4）────────────────────────────────────────────

    @Test
    fun `turn running follows the turn header state`() {
        // 有轮头以轮头为准；会话整体还在跑也改变不了已经说完的轮。
        assertTrue(turnRunning(turn(header("running")), sessionRunning = true))
        assertFalse(turnRunning(turn(header("completedSuccess")), sessionRunning = true))
        assertFalse(turnRunning(turn(header("completedInterrupted")), sessionRunning = false))
        assertFalse(turnRunning(turn(header("failed")), sessionRunning = false))
    }

    @Test
    fun `controlOnly turns never count as running`() {
        // controlOnly 的维护轮不算在跑（哪怕轮头 state 还挂着 running）。
        assertFalse(turnRunning(turn(header("running", executionKind = "controlOnly")), sessionRunning = true))
    }

    @Test
    fun `without a header the session state decides`() {
        // 没轮头（旧会话记录的兜底）：会话已结束就不在跑；会话还在跑时看有没有还在干活的工作行。
        assertFalse(turnRunning(turn(row("userInput"), row("toolCall", status = "success")), sessionRunning = false))
        assertTrue(turnRunning(turn(row("userInput"), row("toolCall", status = "running")), sessionRunning = true))
        assertTrue(turnRunning(turn(row("reasoning", state = "streaming")), sessionRunning = true))
    }

    // ── 单独操作栏（R5-b）────────────────────────────────────────────────────

    @Test
    fun `standalone hook bar only shows without body actions`() {
        // 有正文操作栏时钩子按钮挂在里面，不再单独出一行；没有正文操作栏、该出按钮才单独出。
        val rows = turn(header("completedSuccess"), executedHook())
        assertTrue(showStandaloneHookAction(hasBodyActions = false, rows = rows, running = false))
        assertFalse(showStandaloneHookAction(hasBodyActions = true, rows = rows, running = false))
        // 不该出按钮的轮（在跑），单独一行也不出。
        assertFalse(showStandaloneHookAction(hasBodyActions = false, rows = rows, running = true))
    }
}
