package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 使用统计的纯逻辑（对照上游 `AppUsagePanel.tsx`、`UsageHeatmap.tsx`、`CodingPlanUsagePanel.tsx`、
 * `appUsageModelPieChartViewModel.ts`、`CodingPlanUsageBarChart.tsx`）。输入的形状照 2026-12-04 在手机上取到的真实返回。
 */
class UsageStatsLogicTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private fun weeks(text: String): List<JsonObject> = json(text)["weeks"]!!.jsonArray.map { it.jsonObject }

    // ── 数字和文字 ────────────────────────────────────────────────────────────

    @Test
    fun `numbers are compacted to one truncated decimal with 万 and 亿`() {
        assertEquals("9999", compactNumber(9999.0))
        assertEquals("12.4万", compactNumber(124_074.0))
        assertEquals("64.8亿", compactNumber(6_485_666_234.0))
        assertEquals("0", compactNumber(null))
        // 摘要卡上数字和「万 / 亿」之间补一个空格；没有数据是 `--`。
        assertEquals("12.4 万", compactTokens(124_074.0))
        assertEquals("--", tokensOrDash(null))
    }

    @Test
    fun `percentages take a ratio and drop the decimal from ten percent up`() {
        // 上游 formatPercent：给的是 0–1 的比例；不到 10% 最多留一位小数，整数的「5%」不带「.0」。
        assertEquals("5", percentLabel(0.05))
        assertEquals("37", percentLabel(0.37))
        assertEquals("0.6", percentLabel(0.0063))
        assertEquals("9.6", percentLabel(0.0955))
        assertEquals("12", percentLabel(0.1234))
        assertEquals("100", percentLabel(1.0))
        // 接口给的百分比是「已用」，卡片要反过来；不小于 10 取整，否则一位小数。
        assertEquals("37%", remainingPercent(json("""{"percentage": 63}""")))
        assertEquals("4.5%", remainingPercent(json("""{"percentage": 95.5}""")))
        assertNull(remainingPercent(json("""{}""")))
        assertNull(remainingPercent(null))
    }

    @Test
    fun `durations keep the minutes and skip units that are zero`() {
        assertEquals("5 天 6 小时 30 分钟", durationLabel(455_423_036L))
        assertEquals("2 小时 5 分钟", durationLabel(2 * 3_600_000L + 5 * 60_000L))
        assertEquals("0 分钟", durationLabel(null))
        assertEquals("22 天", daysLabel(22))
    }

    @Test
    fun `day labels follow the calendar and chart times keep hours as they are`() {
        assertEquals("12月4日", dayLabel("2026-12-04"))
        assertEquals("2026年12月4日", fullDayLabel("2026-12-04"))
        assertEquals("12月4日", chartTimeLabel("2026-12-04"))
        assertEquals("14:00", chartTimeLabel("14:00"))
        assertTrue(refreshTimeLabel(0L).startsWith("最近刷新时间："))
        assertNull(resetTimeLabel(null))
        assertTrue(resetTimeLabel(1_796_388_000_000L)!!.startsWith("重置 "))
    }

    // ── 应用用量 ──────────────────────────────────────────────────────────────

    @Test
    fun `the pie keeps five models and folds the rest into one slice whose shares add up to one`() {
        val models = (1..8).joinToString(",") { """{"modelId": "m$it", "totalTokens": ${it * 10}}""" }
        val slices = buildPie(json("""{"models": [$models]}"""))
        assertEquals(6, slices.size)
        assertEquals("m1", slices.first().label)
        assertEquals(Zh.SETTINGS_USAGE_MODEL_CHART_OTHER, slices.last().label)
        assertEquals(210.0, slices.last().tokens, 0.0)
        // 分母是所有模型的总量，所以每块的占比加起来正好是 1。
        assertEquals(1.0, slices.sumOf { it.share }, 1e-9)
        assertEquals(10.0 / 360.0, slices.first().share, 1e-9)
        assertTrue(buildPie(json("""{"models": [{"modelId": "m", "totalTokens": 0}]}""")).isEmpty())
        assertTrue(buildPie(null).isEmpty())
    }

    @Test
    fun `the trend chart tops out at the busiest single model not at the daily total`() {
        val snapshot = json(
            """{"models": [{"modelId": "a"}, {"modelId": "b"}], "dailyModelUsage": [
                {"date": "2026-12-03", "models": [{"modelId": "a", "totalTokens": 100}, {"modelId": "b", "totalTokens": 100}]},
                {"date": "2026-12-02", "models": [{"modelId": "a", "totalTokens": 150}]}]}""",
        )
        val trend = buildTrend(snapshot)!!
        assertEquals(listOf("a", "b"), trend.labels)
        // 按日期排好序。
        assertEquals(listOf("2026-12-02", "2026-12-03"), trend.points.map { it.date })
        assertEquals(150.0, trend.maxTokens, 0.0)
        assertEquals(listOf(150.0, 0.0), trend.points.first().values)
        assertEquals(200.0, trend.points.last().total, 0.0)
        assertNull(buildTrend(null))
    }

    @Test
    fun `the heatmap realigns weeks to sunday and always fills 52 columns`() {
        // 2026-12-04 是周五，2026-11-29 是周日；服务端给的周是按范围的起点切的，这里要按自然周重排。
        val daily = buildHeatmap(weeks("""{"weeks": [{"weekIndex": 0, "days": [
            null, {"date": "2026-11-30", "level": 2, "totalTokens": 100, "turnCount": 1}, null, null, null,
            {"date": "2026-12-04", "level": 4, "totalTokens": 300, "turnCount": 3}, null]}]}"""), HeatmapMode.Daily)!!
        assertEquals(52, daily.weeks.size)
        assertTrue(daily.weeks.all { it.size == 7 })
        val last = daily.weeks.last()
        assertNull(last[0].date)
        assertEquals("2026-11-30", last[1].date)
        assertEquals("2026-12-04", last[5].date)
        assertNull(last[6].date)
        // 每日模式直接用服务端的档位；没数据的格子是 0。
        assertEquals(4, last[5].level)
        assertEquals(300.0, last[5].tokens, 0.0)
        assertEquals(0, last[0].level)
        assertTrue(daily.weeks.first().all { it.date == null })
        // 网格从 2025-12-07（周日）开始，52 周跨了 13 个月：最早的那个标签空出来，所以第一个是第 3 列那一周的「1月」。
        assertEquals(3 to "1月", daily.monthLabels.first())
        assertEquals(12, daily.monthLabels.size)
        assertNull(buildHeatmap(emptyList(), HeatmapMode.Daily))
    }

    @Test
    fun `weekly and cumulative modes turn each week into a bar that fills from the bottom`() {
        // 两周：后一周（周五 12-04 所在的那周）的量是前一周（周日 11-22）的两倍。
        val list = weeks("""{"weeks": [{"days": [{"date": "2026-11-22", "level": 4, "totalTokens": 50}]}, {"days": [{"date": "2026-12-04", "level": 4, "totalTokens": 100}]}]}""")
        val weekly = buildHeatmap(list, HeatmapMode.Weekly)!!
        // 颜色档 = ceil(比值 × 4) = 2；填 4 行（ceil(0.5 × 7)），从最下面一行往上。
        assertEquals(listOf(0, 0, 0, 2, 2, 2, 2), weekly.weeks[50].map { it.level })
        assertEquals(50.0, weekly.weeks[50][3].tokens, 0.0)
        assertTrue(weekly.weeks[51].all { it.level == 4 })
        assertTrue(weekly.weeks.first().all { it.level == 0 })
        val cumulative = buildHeatmap(list, HeatmapMode.Cumulative)!!
        // 档位按「这一列的值 ÷ 单周的最大值」算：第 50 列累计 50 是 100 的一半 → 2 档；第 51 列累计 150 超过了 → 顶到 4 档。
        assertEquals(2, cumulative.weeks[50][3].level)
        assertEquals(50.0, cumulative.weeks[50][6].tokens, 0.0)
        assertEquals(4, cumulative.weeks[51][6].level)
        assertEquals(150.0, cumulative.weeks[51][6].tokens, 0.0)
    }

    @Test
    fun `the text for a picked heatmap column lists every day or one line for the week`() {
        val source = weeks("""{"weeks": [{"days": [
            {"date": "2026-11-30", "level": 2, "totalTokens": 100, "turnCount": 1},
            {"date": "2026-12-04", "level": 4, "totalTokens": 300, "turnCount": 3, "toolCallCount": 5}]}]}""")
        // 页面拿到的网格是按当前的模式建好的，这里也一样。
        val daily = buildHeatmap(source, HeatmapMode.Daily)!!
        assertEquals(listOf("2026年11月30日\n100 tokens · 1 轮消息", "2026年12月4日\n300 tokens · 3 轮消息"), heatColumnText(daily, 51, HeatmapMode.Daily, byTools = false))
        assertTrue(heatColumnText(daily, 0, HeatmapMode.Daily, byTools = false).isEmpty())
        assertTrue(heatColumnText(daily, 52, HeatmapMode.Daily, byTools = false).isEmpty())
        // 每周 / 累计：一列一行，日期取这一周最后有数据的一天，量和次数是这一周的总和。
        val weekly = buildHeatmap(source, HeatmapMode.Weekly)!!
        assertEquals(listOf("2026年12月4日 当周\n400 tokens · 4 轮消息"), heatColumnText(weekly, 51, HeatmapMode.Weekly, byTools = false))
        val cumulative = buildHeatmap(source, HeatmapMode.Cumulative)!!
        assertEquals(listOf("截至 2026年12月4日 当周累计\n400 tokens · 5 次工具"), heatColumnText(cumulative, 51, HeatmapMode.Cumulative, byTools = true))
        assertTrue(heatColumnText(weekly, 50, HeatmapMode.Weekly, byTools = false).isEmpty())
    }

    // ── 个人套餐 ──────────────────────────────────────────────────────────────

    @Test
    fun `quota cards come in a fixed order and prefer the entitlement snapshot`() {
        val usage = json("""{"quota": {"limits": [
            {"type": "CREDIT_LIMIT", "unit": 3, "number": 5, "usage": 40, "remaining": 60, "percentage": 40, "nextResetTime": 1796388000000}]}}""")
        val entitlement = json("""{"quota": {"limits": [
            {"type": "TIME_LIMIT", "unit": 5, "number": 1, "usage": 10, "remaining": 90, "percentage": 10},
            {"type": "CREDIT_LIMIT", "unit": 6, "usage": 70, "remaining": 30, "percentage": 70},
            {"type": "CREDIT_LIMIT", "unit": 3, "number": 5, "usage": 90, "remaining": 10, "percentage": 90}]},
            "mcpQuota": {"aggregate": {"usage": 5, "remaining": 95, "percentage": 5}}}""")
        val cards = buildQuotaCards(entitlement, usage)
        assertEquals(listOf(QuotaKind.FiveHour, QuotaKind.Weekly, QuotaKind.ToolCalls, QuotaKind.ZCodeMcp), cards.map { it.kind })
        assertEquals(listOf("10%", "30%", "90%", "95%"), cards.map { it.remaining })
        assertEquals(0.1f, cards[0].remainingRatio!!, 1e-6f)
        assertEquals(Zh.SETTINGS_USAGE_ENTITLEMENT_FIVE_HOUR_USAGE, cards[0].label)
        // 权益快照优先：用量快照里那条 5 小时额度的重置时刻不会被用到。
        assertNull(cards[0].resetAt)
        // 只有用量快照时用它：这时重置时刻和进度都来自它。
        val fromUsage = buildQuotaCards(null, usage)
        assertEquals(listOf(QuotaKind.FiveHour), fromUsage.map { it.kind })
        assertEquals("60%", fromUsage.single().remaining)
        assertEquals(0.6f, fromUsage.single().remainingRatio!!, 1e-6f)
        assertEquals(1_796_388_000_000L, fromUsage.single().resetAt)
        assertTrue(buildQuotaCards(null, null).isEmpty())
    }

    @Test
    fun `quota numbers take the used amount from currentValue and the total from the larger of currentValue plus remaining and usage`() {
        // 真机上取下来的原样（2026-12-17，智谱按积分计的个人套餐）：usage 是总额度、currentValue 是已用、percentage 是已用的百分比。
        val entitlement = json("""{"quota": {"limits": [
            {"type": "CREDIT_LIMIT", "unit": 3, "number": 5, "usage": 28000, "currentValue": 27, "remaining": 27972, "percentage": 1, "nextResetTime": 1797493553886},
            {"type": "CREDIT_LIMIT", "unit": 6, "number": 1, "usage": 140000, "currentValue": 57406, "remaining": 82593, "percentage": 41, "nextResetTime": 1797938814983}]},
            "mcpQuota": {"aggregate": {"type": "MCP_USAGE_LIMIT", "usage": 0, "currentValue": 0, "remaining": 1000, "percentage": 0}}}""")
        AppLanguage.current = AppLanguage.ZH_CN
        val cards = buildQuotaCards(entitlement, null).associateBy { it.kind }
        // 百分比照旧（接口的 percentage 是已用，反过来是剩余）。
        assertEquals("99%", cards.getValue(QuotaKind.FiveHour).remaining)
        assertEquals("59%", cards.getValue(QuotaKind.Weekly).remaining)
        // 卡片右上角跟大字、进度条一致，写剩余：剩余 = 总额 - 已用，不用接口自己的 remaining。
        // 5 小时那条接口给 remaining 27972，但总额 28000 - 已用 27 = 27973；每周那条总额 140000 - 已用 57406 = 82594。
        assertEquals("剩余 27,973 / 28,000 积分", cards.getValue(QuotaKind.FiveHour).remainingText)
        assertEquals("剩余 82,594 / 140,000 积分", cards.getValue(QuotaKind.Weekly).remainingText)
        assertEquals("剩余 1,000 / 1,000 次", cards.getValue(QuotaKind.ZCodeMcp).remainingText)
        assertEquals(27.0 to 28000.0, quotaUsageNumbers(json("""{"usage": 28000, "currentValue": 27, "remaining": 27972}""")))
        // 没有 currentValue 的（别的接口、旧写法）照旧：usage 当已用、usage + remaining 当总额度。
        assertEquals(40.0 to 100.0, quotaUsageNumbers(json("""{"usage": 40, "remaining": 60}""")))
        assertEquals("剩余 60 / 100 积分", remainingText(json("""{"type": "CREDIT_LIMIT", "usage": 40, "remaining": 60}""")))
        // 一个数都没有：不写。
        assertEquals("", remainingText(json("""{"type": "CREDIT_LIMIT", "percentage": 40}""")))
        // 只有 usage、没有 currentValue 也没有 remaining：总额未知，不显示（不能当成剩余 0）。
        assertEquals("", remainingText(json("""{"type": "CREDIT_LIMIT", "usage": 40}""")))
        assertNull(quotaUsageNumbers(json("""{"type": "CREDIT_LIMIT", "usage": 40}""")))
        // remaining 为 0 但存在时照旧算（不返回 null），显示剩余 0。
        assertEquals(40.0 to 40.0, quotaUsageNumbers(json("""{"usage": 40, "remaining": 0}""")))
        assertEquals("剩余 0 积分", remainingText(json("""{"type": "CREDIT_LIMIT", "usage": 40, "remaining": 0}""")))
        // 不到一千万写完整整数；总额度到了一千万，一张卡上的两个数都用紧凑记法；紧凑记法撞车（1.2亿 / 1.2亿）时改用完整整数。
        assertEquals("9,999,999", quotaInteger(9_999_999.0))
        assertEquals("剩余 123,074,000 / 124,074,000 tokens", remainingText(json("""{"type": "TOKENS_LIMIT", "usage": 124074000, "currentValue": 1000000, "remaining": 123074000}""")))
        // 紧凑记法不撞车时照旧紧凑（剩余 1亿、总额 1.2亿）。
        assertEquals("剩余 1亿 / 1.2亿 tokens", remainingText(json("""{"type": "TOKENS_LIMIT", "usage": 120000000, "currentValue": 20000000, "remaining": 100000000}""")))
        // 英文界面：单位换英文，「left」放在单位后面，大数用英文的紧凑记法。
        AppLanguage.current = AppLanguage.EN_US
        try {
            assertEquals("27,973 / 28,000 credits left", remainingText(json("""{"type": "CREDIT_LIMIT", "usage": 28000, "currentValue": 27, "remaining": 27972}""")))
            assertEquals("116.2M / 120M tokens left", remainingText(json("""{"type": "TOKENS_LIMIT", "usage": 120000000, "currentValue": 3800000, "remaining": 116200000}""")))
            assertEquals("90 / 95 calls left", remainingText(json("""{"type": "TIME_LIMIT", "usage": 5, "remaining": 90, "currentValue": 5}""")))
            assertEquals("", remainingText(json("""{"type": "CREDIT_LIMIT", "usage": 40}""")))
            assertEquals("0 credits left", remainingText(json("""{"type": "CREDIT_LIMIT", "usage": 40, "remaining": 0}""")))
            assertEquals("9,999,999", quotaInteger(9_999_999.0))
        } finally {
            AppLanguage.current = AppLanguage.ZH_CN
        }
    }

    @Test
    fun `detail summaries only appear for a subject that has credits and trends show a sign`() {
        val usage = json("""{"detail": {"model": {"cacheHitRate": 98.44, "cacheHitRateTrend": 0.0063, "totalCredits": 123195.56,
            "totalCreditsTrend": -0.2898, "averageDailyCredits": 17599.37, "averageDailyCreditsTrend": -0.2898}}}""")
        val summaries = buildDetailSummary(usage, UsageSubject.Model)
        assertEquals(listOf(Zh.SETTINGS_USAGE_CACHE_HIT_RATE, Zh.SETTINGS_USAGE_CREDITS_TOTAL, Zh.SETTINGS_USAGE_AVERAGE_DAILY_CREDITS), summaries.map { it.label })
        // 命中率大于 1 说明给的是百分数，先除以 100。
        assertEquals(listOf("98%", "12.3万", "1.7万"), summaries.map { it.value })
        assertTrue(buildDetailSummary(usage, UsageSubject.Tool).isEmpty())
        assertTrue(buildDetailSummary(null, UsageSubject.Model).isEmpty())
        assertEquals("+0.6%", trendLabel(0.0063))
        assertEquals("-29%", trendLabel(-0.2898))
        assertNull(trendLabel(null))
    }

    @Test
    fun `health has two lines on the same dates`() {
        val (times, lines) = buildHealth(json("""{"health": {"xTime": ["2026-12-03", "2026-12-04"], "proMaxDecodeSpeed": [120.3, 127.4], "liteDecodeSpeed": [104.5, 104.2]}}"""))!!
        assertEquals(listOf("2026-12-03", "2026-12-04"), times)
        assertEquals(listOf(120.3, 127.4), lines[0].values)
        assertEquals(listOf(104.5, 104.2), lines[1].values)
        assertEquals(Zh.SETTINGS_USAGE_HEALTH_PRO_MAX_DECODE, lines[0].label)
        assertNull(buildHealth(json("""{}""")))
        assertNull(buildHealth(null))
    }

    // ── 图上的小规矩 ──────────────────────────────────────────────────────────

    @Test
    fun `the detail legend keeps at most three series and at least one`() {
        // 已经选了 3 条再点新的：挤掉最早选中的那条。
        assertEquals(listOf(1, 2, 3), toggleSeries(listOf(0, 1, 2), 3))
        assertEquals(listOf(0, 2), toggleSeries(listOf(0, 1, 2), 1))
        assertEquals(listOf(1, 2), toggleSeries(listOf(0, 1, 2), 0))
        assertEquals(listOf(0, 2, 1), toggleSeries(listOf(0, 2), 1))
        // 最少留一条。
        assertEquals(listOf(0), toggleSeries(listOf(0), 0))
        assertEquals(listOf(0), toggleSeries(emptyList(), 0))
    }

    @Test
    fun `line chart ticks keep both ends and skip the ones that do not fit`() {
        assertEquals(listOf(0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30), tickIndices(List(31) { 30f }, 500f, 8f))
        assertEquals((0..7).toList(), tickIndices(List(8) { 30f }, 500f, 8f))
        assertEquals(listOf(0), tickIndices(listOf(30f), 500f, 8f))
        assertTrue(tickIndices(emptyList(), 500f, 8f).isEmpty())
    }

    @Test
    fun `bar chart ticks follow the upstream step rule and always show the last one`() {
        assertEquals((0..6).toList(), barTickIndices(7, List(7) { 30f }, 500f, 4f))
        assertEquals(listOf(0, 5, 10, 15, 20, 25, 29), barTickIndices(30, List(30) { 30f }, 500f, 4f))
        assertEquals(listOf(0, 7, 14, 21, 28, 35, 42, 49), barTickIndices(50, List(50) { 30f }, 500f, 4f))
        assertTrue(barTickIndices(0, emptyList(), 500f, 4f).isEmpty())
    }

    @Test
    fun `a tap maps to the column under it and outside the plot to nothing`() {
        assertEquals(5, columnAt(50f, 0f, 100f, 10))
        assertEquals(0, columnAt(0f, 0f, 100f, 10))
        assertEquals(9, columnAt(100f, 0f, 100f, 10))
        assertEquals(-1, columnAt(-1f, 0f, 100f, 10))
        assertEquals(-1, columnAt(150f, 0f, 100f, 10))
        assertEquals(-1, columnAt(50f, 0f, 100f, 0))
    }
}
