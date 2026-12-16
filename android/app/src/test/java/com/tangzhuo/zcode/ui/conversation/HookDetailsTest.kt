package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.jsonObj
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 钩子浮窗的纯逻辑（HookDetails.kt），期望值逐条对着上游 ConversationHookDetailsAction.tsx 算：
 * 条目的过滤和排序（buildHookDetailItems）、五种状态判定（hookDetailStatus）、
 * 耗时三档和钳位（formatHookDuration）、来源文案、被阻止的原因。
 */
class HookDetailsTest {
    private var nextId = 1L

    /** 一条钩子行，executions 的字段照协议给（rows.ts hookExecutionProjectionSchema）。 */
    private fun hookRow(eventName: String = "PreToolUse", entityId: String = "ent_1", executions: List<JsonObject> = emptyList()): ConversationRow =
        ConversationRow(
            jsonObj(
                "rowId" to nextId++, "kind" to "hookInvocation", "entityId" to entityId,
                "hookEventName" to eventName, "executions" to executions,
            ),
        )

    /** 一条 execution。可空的字段缺省就不带（jsonObj 会省略 null 的键，和协议的可选字段一致）。 */
    private fun execution(
        hookRunId: String = "run_1",
        hookIndex: Int = 0,
        didExecute: Boolean = true,
        state: String = "completed",
        outcome: String? = null,
        blockReason: String? = null,
        durationMs: Any? = 1200L,
        sourceKind: String = "user",
    ): JsonObject = jsonObj(
        "hookRunId" to hookRunId, "hookIndex" to hookIndex, "didExecute" to didExecute,
        "state" to state, "outcome" to outcome, "blockReason" to blockReason,
        "durationMs" to durationMs, "sourceKind" to sourceKind,
    )

    // ── 哪些钩子进列表（R10）──────────────────────────────────────────────────

    @Test
    fun `executions that never ran are not listed`() {
        // 只是「被接纳」、没真正跑的（didExecute=false）不列（上游 buildHookDetailItems 里 continue）。
        val items = hookDetailItems(listOf(hookRow(executions = listOf(execution(didExecute = false)))))
        assertTrue(items.isEmpty())
        val mixed = hookDetailItems(
            listOf(hookRow(executions = listOf(execution(didExecute = false), execution(hookRunId = "run_2")))),
        )
        assertEquals(1, mixed.size)
        assertEquals("ent_1:run_2", mixed[0].key)
    }

    @Test
    fun `executions are ordered by hookIndex within a row`() {
        // 同一行里的 executions 按 hookIndex 从小到大（上游 toSorted），行和行之间保持先后。
        val items = hookDetailItems(
            listOf(
                hookRow(
                    entityId = "ent_a",
                    executions = listOf(
                        execution(hookRunId = "late", hookIndex = 2),
                        execution(hookRunId = "first", hookIndex = 0),
                        execution(hookRunId = "mid", hookIndex = 1),
                    ),
                ),
                hookRow(entityId = "ent_b", executions = listOf(execution(hookRunId = "next"))),
            ),
        )
        assertEquals(listOf("ent_a:first", "ent_a:mid", "ent_a:late", "ent_b:next"), items.map { it.key })
    }

    @Test
    fun `a turn without executed hooks yields no items`() {
        // 一条都没有 → 空列表（按钮整个不出）。
        assertTrue(hookDetailItems(emptyList()).isEmpty())
        assertTrue(hookDetailItems(listOf(hookRow())).isEmpty())
    }

    // ── 状态判定（R11）────────────────────────────────────────────────────────

    @Test
    fun `status resolution follows the upstream order`() {
        // 顺序不能换：running 最优先，然后超时 > 取消 > 阻止 > 失败；正常跑完是 null（「已完成」词条两边都不用）。
        assertEquals("running", hookDetailStatus("running", "blocked"))
        assertEquals("running", hookDetailStatus("running", null))
        assertEquals("timedOut", hookDetailStatus("completed", "timed_out"))
        assertEquals("cancelled", hookDetailStatus("completed", "cancelled"))
        assertEquals("blocked", hookDetailStatus("completed", "blocked"))
        assertEquals("failed", hookDetailStatus("failed", null))
        assertEquals("failed", hookDetailStatus("completed", "failed"))
        assertNull(hookDetailStatus("completed", "success"))
        assertNull(hookDetailStatus("completed", null))
    }

    // ── 耗时（R13）────────────────────────────────────────────────────────────

    @Test
    fun `duration formats in three tiers with the clamp`() {
        // 三档：毫秒 / 两位小数（一万毫秒以内）/ 一位小数；上游 Math.max(0, …)——负数钳到 0。
        assertEquals("120ms", hookDurationText(120))
        assertEquals("0ms", hookDurationText(0))
        assertEquals("0ms", hookDurationText(-50))
        assertEquals("1.20s", hookDurationText(1200))
        assertEquals("9.50s", hookDurationText(9500))
        assertEquals("12.3s", hookDurationText(12300))
    }

    @Test
    fun `running execution carries no duration`() {
        // running 时不取 durationMs（上游 state !== "running" 才收）——哪怕行里给了也当没有。
        val items = hookDetailItems(listOf(hookRow(executions = listOf(execution(state = "running", durationMs = 500L)))))
        assertEquals(1, items.size)
        assertNull(items[0].durationMs)
        assertEquals("running", items[0].status)
    }

    @Test
    fun `fractional duration is rounded like the upstream Math round`() {
        // durationMs 可能带小数：读进来先四舍五入（上游 Math.round）。
        val items = hookDetailItems(listOf(hookRow(executions = listOf(execution(durationMs = 1234.5)))))
        assertEquals(1235L, items[0].durationMs)
    }

    // ── 被阻止的原因（R9）─────────────────────────────────────────────────────

    @Test
    fun `blocked carries its reason, others do not`() {
        // 只有 outcome == blocked 才收 blockReason（上游一样），后面的「：原因」由界面拼。
        val blocked = hookDetailItems(listOf(hookRow(executions = listOf(execution(outcome = "blocked", blockReason = "不许删文件")))))
        assertEquals("不许删文件", blocked[0].blockReason)
        val blockedWithoutReason = hookDetailItems(listOf(hookRow(executions = listOf(execution(outcome = "blocked")))))
        assertNull(blockedWithoutReason[0].blockReason)
        val failed = hookDetailItems(listOf(hookRow(executions = listOf(execution(outcome = "failed", blockReason = "不许删文件")))))
        assertNull("不是 blocked 就不带原因", failed[0].blockReason)
    }

    // ── 来源（R14）和取行（R2）────────────────────────────────────────────────

    @Test
    fun `source kinds map to the official labels`() {
        assertEquals("用户", hookSourceLabel("user"))
        assertEquals("工作区", hookSourceLabel("project"))
        assertEquals("插件", hookSourceLabel("plugin"))
    }

    @Test
    fun `hook rows are collected from the complete turn rows`() {
        // 按钮按「一轮」收集钩子（上游 DraftTurnRenderUnit.hookInvocations），取行用完整的 rows、
        // 不经过显示开关那层过滤——思考、待办被藏掉也不影响钩子（Timeline 里必须传完整的行）。
        val rows = listOf(
            ConversationRow(jsonObj("rowId" to nextId++, "kind" to "userInput", "text" to "开始")),
            ConversationRow(jsonObj("rowId" to nextId++, "kind" to "reasoning", "text" to "想一想")),
            hookRow(eventName = "SessionStart", entityId = "ent_s", executions = listOf(execution(durationMs = 3L))),
            hookRow(eventName = "PreToolUse", entityId = "ent_p", executions = listOf(execution(hookRunId = "run_9"))),
            ConversationRow(jsonObj("rowId" to nextId++, "kind" to "toolCall", "toolName" to "TodoWrite", "status" to "success")),
        )
        assertEquals(listOf("ent_s", "ent_p"), turnHookRows(rows).map { it.entityId })
        val items = hookDetailItems(rows)
        assertEquals("SessionStart", items[0].eventName)
        assertEquals(3L, items[0].durationMs)
        assertEquals("PreToolUse", items[1].eventName)
    }
}
