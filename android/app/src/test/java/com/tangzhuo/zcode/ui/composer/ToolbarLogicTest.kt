package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.data.jsonObj
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar

/** 输入框工具条的纯逻辑（对照上游 useComposerToolbarFit、ComposerModelMenu、contextUsage、codingPlanQuotaPresentation）。 */
class ToolbarLogicTest {
    @Test
    fun `the toolbar collapses in the upstream order`() {
        // 「+」28、模式完整 120 / 只留图标 28、计划标记 80 / 只留图标 33、用量圈 28、模型三种状态 200 / 170 / 60、尾部 32、间距 4。
        val widths = ToolbarWidths(plus = 28, modeFull = 120, modeIcon = 28, plan = 80, planIcon = 33, ring = 28, modelFull = 200, modelBar = 170, modelIcon = 60, tail = 32, gap = 4)
        // 全都放着、计划和用量圈都有：完整状态 28+120+80+28+200+32 + 5×4 = 508。
        assertEquals(ToolbarLevel.Full, fitToolbar(508, widths, hasPlan = true, hasRing = true))
        // 差一点：先收模式（省 92）。
        assertEquals(ToolbarLevel.CompactMode, fitToolbar(416, widths, hasPlan = true, hasRing = true))
        // 再收计划标记（省 47）。
        assertEquals(ToolbarLevel.CompactPlan, fitToolbar(369, widths, hasPlan = true, hasRing = true))
        // 再把思考文字换成色条（省 30）。
        assertEquals(ToolbarLevel.CompactThought, fitToolbar(339, widths, hasPlan = true, hasRing = true))
        // 最后模型只留图标。
        assertEquals(ToolbarLevel.ModelIconOnly, fitToolbar(229, widths, hasPlan = true, hasRing = true))
        assertEquals(ToolbarLevel.ModelIconOnly, fitToolbar(100, widths, hasPlan = true, hasRing = true))
        // 没有计划标记和用量圈时不占宽度。
        assertEquals(ToolbarLevel.Full, fitToolbar(400, widths, hasPlan = false, hasRing = false))
        assertEquals(ToolbarLevel.Full, fitToolbar(508, widths, hasPlan = true, hasRing = true))
    }

    @Test
    fun `the thought meter fills by the position among adjustable levels`() {
        assertEquals(2f / 3f, thoughtProgress(listOf("low", "medium", "high"), "medium"), 0.0001f)
        assertEquals(1f, thoughtProgress(listOf("low", "medium", "high"), "high"))
        // 「关闭」不算档位：选它填 0，别的档按去掉它之后的序号算。
        assertEquals(0f, thoughtProgress(listOf("", "low", "high"), ""))
        assertEquals(1f, thoughtProgress(listOf("", "low", "high"), "high"))
        assertEquals(0f, thoughtProgress(listOf("", "low", "high"), null))
        assertEquals(0f, thoughtProgress(emptyList(), "high"))
        assertEquals("关闭", thoughtLabel(null))
        assertEquals("极高", thoughtLabel("extra-high"))
        assertEquals("自定义", thoughtLabel("自定义"))
    }

    @Test
    fun `task usage is only shown for positive numbers`() {
        assertNull(parseContextUsage(null))
        assertNull(parseContextUsage(jsonObj("contextWindow" to jsonObj("usedTokens" to 0, "maxTokens" to 1000))))
        assertNull(parseContextUsage(jsonObj("contextWindow" to jsonObj("usedTokens" to 10, "maxTokens" to 0))))
        // 手机上实测的形状。
        val usage = parseContextUsage(
            jsonObj("contextWindow" to jsonObj("usedTokens" to 150, "maxTokens" to 1_000_000, "cache" to jsonObj("hitRate" to 0))),
        )!!
        assertEquals(150L, usage.usedTokens)
        assertEquals(1_000_000L, usage.maxTokens)
        assertEquals(0.00015f, usage.percent, 0.00001f)
        assertEquals(0f, usage.hitRate!!, 0f)
    }

    @Test
    fun `breakdown segments are merged sorted and toned`() {
        val segments = contextBreakdownSegments(
            listOf(
                jsonObj("source" to "messages", "chars" to 300),
                jsonObj("source" to "tool_prompt", "chars" to 200),
                jsonObj("source" to "messages", "chars" to 100),
                jsonObj("source" to "skills", "chars" to 0),
                jsonObj("source" to "system_prompt", "chars" to -5),
            ),
        )
        assertEquals(listOf("messages", "tool_prompt"), segments.map { it.source })
        assertEquals(400f / 600f, segments[0].share, 0.0001f)
        assertEquals(200f / 600f, segments[1].share, 0.0001f)
        assertEquals(listOf(0, 1), segments.map { it.tone })
        // 占比相同时按固定先后排。
        val tie = contextBreakdownSegments(listOf(jsonObj("source" to "tool_prompt", "chars" to 1), jsonObj("source" to "system_prompt", "chars" to 1)))
        assertEquals(listOf("system_prompt", "tool_prompt"), tie.map { it.source })
        assertEquals(0, contextBreakdownSegments(emptyList()).size)
    }

    @Test
    fun `the cache hit rate is only shown when it is clearly useful`() {
        assertNull(contextHitRatePercent(null))
        assertNull(contextHitRatePercent(0.5f))
        assertNull(contextHitRatePercent(Float.NaN))
        assertEquals(0.78f, contextHitRatePercent(0.78f)!!, 0f)
        assertEquals(1f, contextHitRatePercent(1.5f)!!, 0f)
    }

    @Test
    fun `numbers are formatted the compact Chinese way`() {
        assertEquals("999", formatTokens(999))
        assertEquals("1万", formatTokens(10_000))
        assertEquals("1.2万", formatTokens(12_345))
        assertEquals("100万", formatTokens(1_000_000))
        assertEquals("0%", formatPercent(0f))
        assertEquals("12.3%", formatPercent(0.1234f))
        assertEquals("50%", formatPercent(0.5f))
        assertEquals("16%", formatPercent(0.156f, 0))
    }

    @Test
    fun `plan quota meters are read from the entitlement snapshot`() {
        // 没有套餐（没登录、没配置）：接口返回 provider 为空。
        assertEquals(0, codingPlanQuotaMeters(jsonObj("provider" to null, "quota" to null)).size)
        assertEquals(0, codingPlanQuotaMeters(null).size)
        val snapshot = jsonObj(
            "provider" to jsonObj("providerId" to "zai"),
            "quota" to jsonObj(
                "limits" to listOf(
                    // 接口的 percentage 是「已用」；界面说「还剩」。
                    jsonObj("type" to "TOKENS_LIMIT", "unit" to 3, "number" to 5, "percentage" to 25.0, "nextResetTime" to 1_800_000_000_000),
                    jsonObj("type" to "CREDIT_LIMIT", "unit" to 6, "percentage" to 130.0, "nextResetTime" to 1_800_000_000_000),
                    jsonObj("type" to "TIME_LIMIT", "unit" to 5, "number" to 1, "percentage" to 4.5),
                    jsonObj("type" to "SOMETHING_ELSE", "unit" to 3, "number" to 5, "percentage" to 90.0),
                ),
            ),
            "mcpQuota" to jsonObj("aggregate" to jsonObj("percentage" to 60.0)),
        )
        val meters = codingPlanQuotaMeters(snapshot)
        assertEquals(listOf("fiveHour", "weekly", "tool", "mcp"), meters.map { it.key })
        assertEquals(75f, meters[0].remainingPercent!!, 0f)
        assertEquals(1_800_000_000_000, meters[0].resetTime)
        // 超出 0–100 的夹回来。
        assertEquals(0f, meters[1].remainingPercent!!, 0f)
        assertEquals(95.5f, meters[2].remainingPercent!!, 0.001f)
        assertNull(meters[2].resetTime)
        assertEquals(40f, meters[3].remainingPercent!!, 0f)
    }

    @Test
    fun `a real entitlement snapshot yields the meters the panel shows`() {
        // 手机上 2026-12-04 实测的返回（GLM Coding Max）：两条额度加官方 MCP 的额度，没有工具调用那一条。
        val snapshot = kotlinx.serialization.json.Json.parseToJsonElement(
            """
            {"authenticated": true,"provider": {"id": "account:bigmodel-individual-coding-plan", "name": "BigModel - Coding Plan"},
             "remaining": {"count": 21495, "isShow": true, "percentage": 23, "nextResetTime": 1796358066244},
             "quota": {"level": "max", "limits": [
               {"type": "CREDIT_LIMIT", "unit": 3, "number": 5, "usage": 28000, "currentValue": 6504, "remaining": 21495, "percentage": 23, "nextResetTime": 1796358066244, "usageDetails": []},
               {"type": "CREDIT_LIMIT", "unit": 6, "number": 1, "usage": 140000, "currentValue": 40721, "remaining": 99278, "percentage": 29, "nextResetTime": 1796908788983, "usageDetails": []}]},
             "mcpQuota": {"aggregate": {"type": "MCP_USAGE_LIMIT", "currentValue": 0, "usage": 0, "remaining": 1000, "percentage": 0, "nextResetTime": 1796400000000, "usageDetails": []}}}
            """.trimIndent(),
        ) as kotlinx.serialization.json.JsonObject
        val meters = codingPlanQuotaMeters(snapshot)
        assertEquals(listOf("fiveHour", "weekly", "mcp"), meters.map { it.key })
        assertEquals(listOf(77f, 71f, 100f), meters.map { it.remainingPercent })
        assertEquals(1796358066244L, meters[0].resetTime)
        assertTrue(!quotaUnavailable(snapshot))
        // 没带身份时的返回：没有可展示的额度，原因是「未找到已连接的编程套餐账号」。
        val none = kotlinx.serialization.json.Json.parseToJsonElement(
            """{"authenticated": true, "unavailableReason": "not_configured", "provider": null, "remaining": null, "subscription": null, "quota": null}""",
        ) as kotlinx.serialization.json.JsonObject
        assertTrue(codingPlanQuotaMeters(none).isEmpty())
        assertTrue(quotaUnavailable(none))
        assertEquals("未找到已连接的编程套餐账号。", quotaUnavailableMessage(none))
        assertEquals("登录后查看剩余额度。", quotaUnavailableMessage(kotlinx.serialization.json.JsonObject(mapOf("unavailableReason" to kotlinx.serialization.json.JsonPrimitive("not_authenticated")))))
    }

    @Test
    fun `quota reset time shows the clock only on the same day`() {
        val now = Calendar.getInstance().apply {
            set(2026, Calendar.DECEMBER, 4, 8, 0, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
        val laterToday = Calendar.getInstance().apply {
            set(2026, Calendar.DECEMBER, 4, 21, 5, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
        val nextYear = Calendar.getInstance().apply {
            set(2027, Calendar.JANUARY, 9, 21, 5, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
        assertEquals("21:05", formatQuotaResetTime(laterToday, now))
        assertEquals("1月9日", formatQuotaResetTime(nextYear, now))
        assertNull(formatQuotaResetTime(null, now))
    }
}
