package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.DateFormat
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.formatCompactNumber
import com.tangzhuo.zcode.ui.formatDate
import com.tangzhuo.zcode.ui.formatDateTime
import com.tangzhuo.zcode.ui.languageRules
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max

/**
 * 「使用统计」的纯逻辑（上游 `settings/usage-stats/` 下各图表的 view model、`usageStatsUiParts.tsx` 的格式、
 * `UsageHeatmap.tsx` 的周序列重建、`codingPlanQuotaPresentation.ts`）。数字、时长、百分比的说法，热力图 / 折线 / 环形 / 明细的数据准备。
 */

// ── 数字和时长的说法 ───────────────────────────────────────────────────────────

/**
 * 紧凑数字（上游是 Intl 的紧凑记法，按语言的单位表写：中文只有「万」「亿」两档，英文 K / M / B，最多一位小数）：
 * 最小的一档不到就原样写。小数点前保留整数；负数不出现。单位和写法见 AppLanguageFormat.kt。
 */
fun compactNumber(value: Double?): String = formatCompactNumber(value ?: 0.0)

/** 摘要卡里的 Token 数：数字和单位之间按语言补空格（中文「12.4 万」，英文「12.4M」；上游只对中文这么做）。 */
fun compactTokens(value: Double?): String = formatCompactNumber(value ?: 0.0, spaced = true)

/**
 * 百分比的数字（不带 % 号），照上游 `formatPercent`：[ratio] 是 0–1 的比例；不小于 10% 时不带小数，否则最多一位小数
 * （5% 写「5」，不写「5.0」）。
 */
fun percentLabel(ratio: Double): String {
    val scaled = ratio * 100
    if (ratio >= 0.1) return Math.round(scaled).toString()
    val text = String.format(Locale.ROOT, "%.1f", scaled)
    return if (text.endsWith(".0")) text.dropLast(2) else text
}

/** 额度卡上的「剩余」：接口给的百分比是「已用」，反过来；夹在 0–100，不小于 10 取整，否则一位小数。 */
fun remainingPercent(limit: JsonObject?): String? {
    val used = limit?.get("percentage").primitiveOrNull()?.content?.toDoubleOrNull() ?: return null
    val remaining = (100 - used).coerceIn(0.0, 100.0)
    return (if (remaining >= 10) Math.round(remaining).toString() else String.format(Locale.ROOT, "%.1f", remaining)) + "%"
}

/** 时长：天 / 小时 / 分钟拼起来，为 0 的单位不显示；分钟总是保留（0 分钟也显示「0 分钟」）。 */
fun durationLabel(ms: Long?): String {
    val minutes = (ms ?: 0L).coerceAtLeast(0L) / 60_000
    val days = (minutes / 60 / 24).toInt()
    val hours = (minutes / 60 % 24).toInt()
    return listOf(
        if (days > 0) "$days ${Zh.SETTINGS_USAGE_DURATION_DAY}" else null,
        if (hours > 0) "$hours ${Zh.SETTINGS_USAGE_DURATION_HOUR}" else null,
        "${minutes % 60} ${Zh.SETTINGS_USAGE_DURATION_MINUTE}",
    ).filterNotNull().joinToString(" ")
}

/** 「N 天」。 */
fun daysLabel(days: Long?): String = "${days ?: 0L} ${Zh.SETTINGS_USAGE_DURATION_DAY}"

/** 日期 `YYYY-MM-DD` 按日历解析（不走时区）；解析不了返回 null。 */
fun parseDay(date: String?): LocalDate? = runCatching { LocalDate.parse(date.orEmpty().take(10)) }.getOrNull()

/** 图表 X 轴的日期标签：按语言的写法（中文 `M月d日`）。 */
fun dayLabel(date: String): String {
    val day = parseDay(date) ?: return date
    return formatDate(day, DateFormat.MONTH_DAY)
}

/** 热力图提示里的完整日期：按语言的写法（中文 `2026年12月4日`）。 */
fun fullDayLabel(date: String): String {
    val day = parseDay(date) ?: return date
    return formatDate(day, DateFormat.YEAR_MONTH_DAY)
}

// ── 应用用量 ─────────────────────────────────────────────────────────────────

/** 折线图里的一个点：某一天各条线的值，和当天所有模型的总量。 */
class TrendPoint(val date: String, val values: List<Double>, val total: Double)

/** 折线图的数据：前 6 个模型各一条线。Y 轴上限取单条线的峰值（不是总量），免得多条线被总量压扁。 */
class UsageTrend(val labels: List<String>, val points: List<TrendPoint>, val maxTokens: Double)

fun buildTrend(snapshot: JsonObject?): UsageTrend? {
    val models = snapshot?.objects("models") ?: return null
    val top = models.take(6)
    if (top.isEmpty()) return null
    val labelOf = { model: JsonObject -> model.str("modelId")?.trim()?.takeIf { it.isNotEmpty() } ?: Zh.SETTINGS_USAGE_UNKNOWN_MODEL }
    // 同一个模型 ID 可能出现多次（null 的那些都算一个「未知模型」）：按出现顺序对上序号。
    val slots = mutableMapOf<String, MutableList<Int>>()
    top.forEachIndexed { index, model -> slots.getOrPut(model.str("modelId") ?: "__unknown__") { mutableListOf() }.add(index) }
    val points = LinkedHashMap<String, TrendPoint>()
    for (row in snapshot.objects("dailyModelUsage")) {
        val date = row.str("date") ?: continue
        val values = MutableList(top.size) { 0.0 }
        var total = 0.0
        for (usage in row.objects("models")) {
            val tokens = usage.double("totalTokens")
            total += tokens
            val slot = slots[usage.str("modelId") ?: "__unknown__"]?.firstOrNull() ?: continue
            values[slot] += tokens
        }
        points[date] = TrendPoint(date, values, total)
    }
    val ordered = points.values.sortedBy { parseDay(it.date)?.toEpochDay() ?: Long.MAX_VALUE }
    val maxTokens = ordered.maxOfOrNull { point -> point.values.maxOrNull() ?: 0.0 } ?: 0.0
    return UsageTrend(top.map(labelOf), ordered, maxTokens)
}

/** 环形图的一块。分母是所有模型的总量（含被并进「其他模型」的），所以各块占比加起来是 100%。 */
class PieSlice(val label: String, val tokens: Double, val share: Double)

/** 模型用量：超过 6 个有用量的模型时，前 5 个各自一块，其余并成「其他模型」。 */
fun buildPie(snapshot: JsonObject?): List<PieSlice> {
    val positive = (snapshot?.objects("models") ?: emptyList()).filter { it.double("totalTokens") > 0 }
    val total = positive.sumOf { it.double("totalTokens") }
    if (positive.isEmpty() || total <= 0) return emptyList()
    val labelOf = { model: JsonObject -> model.str("modelId")?.trim()?.takeIf { it.isNotEmpty() } ?: Zh.SETTINGS_USAGE_UNKNOWN_MODEL }
    val slices = positive.take(if (positive.size > 6) 5 else 6).map { PieSlice(labelOf(it), it.double("totalTokens"), it.double("totalTokens") / total) }
    if (positive.size <= 6) return slices
    val rest = positive.drop(5).sumOf { it.double("totalTokens") }
    return slices + PieSlice(Zh.SETTINGS_USAGE_MODEL_CHART_OTHER, rest, rest / total)
}

// ── 热力图（52 周 × 7 天，周日到周六） ────────────────────────────────────────

enum class HeatmapMode { Daily, Weekly, Cumulative }

/** 一格：有日期就有数据；颜色分五档（0 是没有）。 */
class HeatCell(val date: String?, val tokens: Double, val turns: Int, val tools: Int, val level: Int)

/** 热力图的数据：52 列，每列 7 格（下标 0 是周日）；月份标签给的是「第几列起是这个月」。 */
class UsageHeatmap(val weeks: List<List<HeatCell>>, val monthLabels: List<Pair<Int, String>>) {
    /** 第 [column] 列的日期范围文字，和那一周每天的数值（手机上点一列时显示，代替悬浮提示）。 */
    fun column(column: Int): Pair<String, List<HeatCell>>? = weeks.getOrNull(column)?.let { cells ->
        val first = cells.firstOrNull { it.date != null }?.date
        val last = cells.lastOrNull { it.date != null }?.date
        (listOfNotNull(first, last).distinct().joinToString(" – ")) to cells
    }
}

private const val HEAT_WEEKS = 52

/**
 * 把服务端给的周序列重排成按周日对齐的 52 周（服务端是按范围的起点切 7 天一块的，直接画会错位）。
 * 每日模式：每格的颜色档直接用服务端的；每周 / 累计模式：按这一周的总量（累计是到这周为止的总量）定颜色，
 * 并从最下面一行往上填满相应的行数——每一周看起来是一根自下而上的竖条。没有数据的格子补 0。
 */
fun buildHeatmap(weeks: List<JsonObject>, mode: HeatmapMode): UsageHeatmap? {
    val byDate = LinkedHashMap<LocalDate, HeatCell>()
    for (week in weeks) for (cell in week.objects("days")) {
        val date = parseDay(cell.str("date")) ?: continue
        byDate[date] = HeatCell(cell.str("date"), cell.double("totalTokens"), cell.long("turnCount")?.toInt() ?: 0, cell.long("toolCallCount")?.toInt() ?: 0, cell.long("level")?.toInt() ?: 0)
    }
    if (byDate.isEmpty()) return null
    val lastDay = byDate.keys.max()
    val endWeekStart = lastDay.minusDays((lastDay.dayOfWeek.value % 7).toLong())
    val start = endWeekStart.minusDays(((HEAT_WEEKS - 1) * 7).toLong())
    // 每周的总量和累计。
    val weekly = DoubleArray(HEAT_WEEKS)
    val cells = Array(HEAT_WEEKS) { column ->
        Array(7) { row ->
            val date = start.plusDays((column * 7 + row).toLong())
            val cell = byDate[date]
            if (cell != null) weekly[column] += cell.tokens
            HeatCell(cell?.date, cell?.tokens ?: 0.0, cell?.turns ?: 0, cell?.tools ?: 0, cell?.level ?: 0)
        }
    }
    val maxWeekly = weekly.max()
    var cumulative = 0.0
    val result = cells.mapIndexed { column, days ->
        val value = if (mode == HeatmapMode.Cumulative) { cumulative += weekly[column]; cumulative } else weekly[column]
        val level = if (mode == HeatmapMode.Daily) 0 else if (value <= 0 || maxWeekly <= 0) 0 else ceil(value / maxWeekly * 4).toInt().coerceIn(1, 4)
        val filledRows = if (mode == HeatmapMode.Daily) 0 else if (value <= 0 || maxWeekly <= 0) 0 else ceil(value / maxWeekly * 7).toInt().coerceIn(1, 7)
        days.mapIndexed { row, cell ->
            when (mode) {
                HeatmapMode.Daily -> cell
                else -> HeatCell(cell.date, value, cell.turns, cell.tools, if (row >= 7 - filledRows) level else 0)
            }
        }
    }
    // 月份标签：每周取它里面第一个 1 号所在的月份，没有就是周日所在的月份；连续同一个月只标一次。
    val labels = mutableListOf<Pair<Int, String>>()
    var previousMonth = -1
    for (column in 0 until HEAT_WEEKS) {
        val weekStart = start.plusDays((column * 7).toLong())
        val firstOfMonth = (0 until 7).map { weekStart.plusDays(it.toLong()) }.firstOrNull { it.dayOfMonth == 1 } ?: weekStart
        if (firstOfMonth.monthValue != previousMonth) {
            labels += column to formatDate(firstOfMonth, DateFormat.MONTH)
            previousMonth = firstOfMonth.monthValue
        }
    }
    // 跨了 13 个月时把最早的那个标签空出来，免得和最后一个挤在一起（上游如此）。
    return UsageHeatmap(result, if (labels.size > 12) labels.drop(1) else labels)
}

// ── 个人套餐 ─────────────────────────────────────────────────────────────────

/** 额度卡的四项，顺序固定。 */
enum class QuotaKind { FiveHour, Weekly, ToolCalls, ZCodeMcp }

/** [remaining] 是卡片上的大字（比如「37%」）；[remainingRatio] 是同一个数的 0–1 写法，画进度条用；[remainingText] 是右上角「剩余 X / Y」那行小字。 */
class QuotaCard(val kind: QuotaKind, val label: String, val remaining: String, val remainingRatio: Float?, val remainingText: String, val resetAt: Long?)

/**
 * 从权益快照和用量快照里挑出四张额度卡的数据。5 小时和每周的额度优先用权益快照里的，其次用量快照里的；
 * MCP 额度只在权益快照的 `mcpQuota.aggregate` 里；工具调用是按月的时限。哪一项没有就不出那张卡。
 */
fun buildQuotaCards(entitlement: JsonObject?, usage: JsonObject?): List<QuotaCard> {
    val limits = entitlement?.sub("quota")?.objects("limits")?.takeIf { it.isNotEmpty() } ?: usage?.sub("quota")?.objects("limits") ?: emptyList()
    fun limitWhere(predicate: (JsonObject) -> Boolean) = limits.firstOrNull(predicate)
    val fiveHour = limitWhere { it.str("type") in setOf("TOKENS_LIMIT", "CREDIT_LIMIT") && it.long("unit") == 3L && it.long("number") == 5L }
    val weekly = limitWhere { it.str("type") in setOf("TOKENS_LIMIT", "CREDIT_LIMIT") && it.long("unit") == 6L }
    val toolCalls = limitWhere { it.str("type") == "TIME_LIMIT" && it.long("unit") == 5L && it.long("number") == 1L }
    val mcp = entitlement?.sub("mcpQuota")?.sub("aggregate")
    fun card(kind: QuotaKind, label: String, limit: JsonObject?) = limit?.let {
        val used = it.num("percentage")
        QuotaCard(kind, label, remainingPercent(it) ?: "", used?.let { ((100 - it) / 100).toFloat().coerceIn(0f, 1f) }, remainingText(it), it.long("nextResetTime"))
    }
    return listOfNotNull(
        card(QuotaKind.FiveHour, Zh.SETTINGS_USAGE_ENTITLEMENT_FIVE_HOUR_USAGE, fiveHour),
        card(QuotaKind.Weekly, Zh.SETTINGS_USAGE_ENTITLEMENT_WEEKLY_USAGE, weekly),
        card(QuotaKind.ToolCalls, Zh.SETTINGS_USAGE_ENTITLEMENT_MONTHLY_MCP_USAGE, toolCalls),
        card(QuotaKind.ZCodeMcp, Zh.SETTINGS_USAGE_ENTITLEMENT_SERVER_MCP_USAGE, mcp),
    )
}

/**
 * 额度卡上「已用」和「总额度」两个数；接口里一个数都没给、或者只有 `usage` 连 `remaining` 都没有（总额未知）时返回 null。
 *
 * 套餐额度接口每一条的字段（2026-12-17 从真机上取下来的原样）：`usage` 是**总额度**、`currentValue` 是**已用**、`remaining`
 * 是还剩、`percentage` 是已用的百分比（5 小时那条：usage 28000、currentValue 27、remaining 27972、percentage 1）。
 * 1.7.0 之前把 `usage` 当成了「已用」，卡片上写成「2.8万 / 5.6万」——其实已用 27、总共 2.8万；百分比走的是 `percentage`，所以只有
 * 这两个数不对。现在有 `currentValue` 的以它为已用、总额度取 `currentValue + remaining` 和 `usage` 里大的那个（`currentValue` 和
 * `remaining` 各自取整，加起来可能比 `usage` 少 1：57406 + 82593 = 139999，实际是 140000）；没有 `currentValue` 的（别的接口、
 * 旧写法）照旧把 `usage` 当已用、`usage + remaining` 当总额度（`remaining` 是 0 也算存在）；两样都没有时总额未知，不能当成
 * 上限就是已用、显示成「剩余 0」。
 */
fun quotaUsageNumbers(limit: JsonObject): Pair<Double, Double>? {
    val current = limit.num("currentValue")
    val remaining = limit.num("remaining")
    val usage = limit.num("usage")
    val used = current ?: usage ?: return null
    if (current == null && remaining == null) return null
    val total = when {
        current != null && remaining != null -> max(current + remaining, usage ?: 0.0)
        current != null -> max(current, usage ?: 0.0)
        else -> usage!! + remaining!!
    }
    return used to total
}

/** 总额度到了这个数（一千万）就用紧凑记法，没到写完整的整数；一张卡上的两个数用同一种写法。 */
const val QUOTA_COMPACT_ABOVE = 10_000_000.0

/** 带千分位的整数（「28,000」），按语言的区域写。 */
fun quotaInteger(value: Double, language: AppLanguage = AppLanguage.current): String =
    NumberFormat.getIntegerInstance(languageRules(language).locale).format(value.toLong())

/** 额度按什么计：积分（CREDIT_LIMIT）、token（TOKENS_LIMIT）、次数（每月工具调用、MCP 额度）。 */
fun quotaUnit(type: String?): String = when (type) {
    "CREDIT_LIMIT" -> StringsSettings.USAGE_QUOTA_UNIT_CREDITS
    "TOKENS_LIMIT" -> StringsSettings.USAGE_QUOTA_UNIT_TOKENS
    else -> StringsSettings.USAGE_QUOTA_UNIT_CALLS
}

/**
 * 额度卡右上角那行「剩余 {numbers} {unit}」（中文如「剩余 27,973 / 28,000 积分」，英文如「27,973 / 28,000 credits left」）：
 * 已用和总额见 [quotaUsageNumbers]，剩余用总额减已用（不用接口自己的 `remaining`，它和总额、已用可能差 1）；接口没给数
 * （或只有 usage、总额未知）就不写，算不出总额（总额不大于已用）时只写剩余那一个数。
 * 积分这种不到一千万的写完整的整数（剩余 27 就是 27，不是「不到 0.1万」）；token 动辄上亿，总额度到了一千万就用紧凑记法
 * （「剩余 100万 / 1.2亿」「116.2M / 120M tokens left」）；紧凑记法把剩余和总额写成了同一个字符串时，两个数都改用带千分位的
 * 完整整数（「剩余 123,074,000 / 124,074,000 tokens」），免得看不出用掉了。
 */
internal fun remainingText(limit: JsonObject): String {
    val (used, total) = quotaUsageNumbers(limit) ?: return ""
    val remaining = (total - used).coerceAtLeast(0.0)
    val compact = total >= QUOTA_COMPACT_ABOVE
    val show: (Double) -> String = if (compact) { value -> compactNumber(value) } else { value -> quotaInteger(value) }
    val numbers = if (total > used) {
        if (compact && remaining != total && show(remaining) == show(total)) {
            "${quotaInteger(remaining)} / ${quotaInteger(total)}"
        } else {
            "${show(remaining)} / ${show(total)}"
        }
    } else {
        show(remaining)
    }
    return StringsSettings.USAGE_QUOTA_REMAINING.replace("{numbers}", numbers).replace("{unit}", quotaUnit(limit.str("type")))
}

/** 明细用哪种数：有积分数据时才有「积分消耗」可选。 */
enum class UsageMetric { Credits, Tokens }

enum class UsageSubject { Model, Tool }

/** 明细图里的一条序列（一个模型或一个工具）。[breakdown] 是输入 / 缓存输入 / 输出三段的拆分（工具没有）。 */
class UsageSeries(val name: String, val values: List<Double>, val cached: List<Double>, val uncached: List<Double>, val output: List<Double>, val total: Double)

/** 明细图的数据：X 轴的时间点和最多 8 条序列（面板默认选前 3）。 */
class UsageDetail(val xTimes: List<String>, val series: List<UsageSeries>, val hasCredits: Boolean)

/**
 * 明细图的数据。模型维度带三段拆分；完全没有积分数据时退回 Token 数和调用次数（这时没有「积分消耗」这个选项）。
 */
fun buildDetail(usage: JsonObject?, subject: UsageSubject, metric: UsageMetric): UsageDetail? {
    usage ?: return null
    val hasCredits = hasCreditData(usage)
    val effective = if (hasCredits) metric else UsageMetric.Tokens
    return when (subject) {
        UsageSubject.Model -> {
            val block = usage.sub("modelUsage") ?: return null
            UsageDetail(
                block.strings("xTime"),
                block.objects("modelDataList").map { m ->
                    UsageSeries(
                        m.str("modelName").orEmpty(),
                        m.numbers(if (effective == UsageMetric.Credits) "creditsUsage" else "tokensUsage"),
                        m.numbers(if (effective == UsageMetric.Credits) "cachedInputCreditsUsage" else "cachedInputTokensUsage"),
                        m.numbers(if (effective == UsageMetric.Credits) "uncachedInputCreditsUsage" else "uncachedInputTokensUsage"),
                        m.numbers(if (effective == UsageMetric.Credits) "outputCreditsUsage" else "outputTokensUsage"),
                        m.double(if (effective == UsageMetric.Credits) "totalCredits" else "totalTokens"),
                    )
                },
                hasCredits,
            )
        }
        UsageSubject.Tool -> {
            val block = usage.sub("toolUsage") ?: return null
            UsageDetail(
                block.strings("xTime"),
                block.objects("toolDataList").map { t ->
                    val values = t.numbers(if (effective == UsageMetric.Credits) "creditsUsage" else "usageCount")
                    UsageSeries(t.str("toolName").orEmpty(), values, emptyList(), emptyList(), emptyList(), values.sum())
                },
                hasCredits,
            )
        }
    }
}

/** 有没有积分数据：模型和工具两个列表都要看（上游如此，所以可能出现能选「积分消耗」但当前这一维的积分曲线是空的）。 */
fun hasCreditData(usage: JsonObject): Boolean {
    fun positive(list: List<JsonObject>, totalKey: String, seriesKeys: List<String>) =
        list.any { it.double(totalKey) > 0 || seriesKeys.any { key -> it.numbers(key).any { v -> v > 0 } } }
    val model = usage.sub("modelUsage")?.objects("modelDataList") ?: emptyList()
    val tool = usage.sub("toolUsage")?.objects("toolDataList") ?: emptyList()
    return positive(model, "totalCredits", listOf("creditsUsage")) || positive(tool, "totalCredits", listOf("creditsUsage"))
}

/** 明细摘要的三张卡（只有当前这一维有积分数据才显示）：标签、数值、趋势（正绿负红）。 */
class DetailSummary(val label: String, val value: String, val trend: Double?)

fun buildDetailSummary(usage: JsonObject?, subject: UsageSubject): List<DetailSummary> {
    val block = usage?.sub("detail")?.sub(if (subject == UsageSubject.Model) "model" else "tool") ?: return emptyList()
    val hasCredits = block.double("totalCredits") > 0 || block.double("averageDailyCredits") > 0
    if (!hasCredits) return emptyList()
    fun trend(key: String): Double? = block[key].primitiveOrNull()?.content?.toDoubleOrNull()
    val hitRate = block.double("cacheHitRate").let { if (it > 1) it / 100 else it }
    return listOf(
        DetailSummary(Zh.SETTINGS_USAGE_CACHE_HIT_RATE, if (hitRate > 0) percentLabel(hitRate) + "%" else "--", trend("cacheHitRateTrend")),
        DetailSummary(Zh.SETTINGS_USAGE_CREDITS_TOTAL, compactNumber(block.double("totalCredits")), trend("totalCreditsTrend")),
        DetailSummary(Zh.SETTINGS_USAGE_AVERAGE_DAILY_CREDITS, compactNumber(block.double("averageDailyCredits")), trend("averageDailyCreditsTrend")),
    )
}

/** 趋势的文字：+12% / -12%。 */
fun trendLabel(trend: Double?): String? = trend?.let { (if (it >= 0) "+" else "-") + percentLabel(abs(it)) + "%" }

/** 系统健康度的两条线。 */
class HealthLine(val label: String, val values: List<Double>)

fun buildHealth(usage: JsonObject?): Pair<List<String>, List<HealthLine>>? {
    val health = usage?.sub("health") ?: return null
    val xTimes = health.strings("xTime")
    if (xTimes.isEmpty()) return null
    return xTimes to listOf(
        HealthLine(Zh.SETTINGS_USAGE_HEALTH_PRO_MAX_DECODE, health.numbers("proMaxDecodeSpeed")),
        HealthLine(Zh.SETTINGS_USAGE_HEALTH_LITE_DECODE, health.numbers("liteDecodeSpeed")),
    )
}

// ── 取值的小工具 ─────────────────────────────────────────────────────────────

private fun JsonObject.double(key: String): Double = this[key].primitiveOrNull()?.content?.toDoubleOrNull() ?: 0.0

private fun JsonObject.numbers(key: String): List<Double> = (this[key] as? JsonArray)?.map { it.primitiveOrNull()?.content?.toDoubleOrNull() ?: 0.0 } ?: emptyList()

private fun JsonElement?.primitiveOrNull(): JsonPrimitive? = this as? JsonPrimitive

// ── 页面用的几个小东西（手机上没有悬浮提示，改成点一下、在旁边显示）──────────

/** JSON 里的一个数；没有或者不是数就是 null。 */
internal fun JsonObject.num(key: String): Double? = this[key].primitiveOrNull()?.content?.toDoubleOrNull()

/** 摘要卡上的 Token 数：没有数据时是 `--`。 */
fun tokensOrDash(value: Double?): String = value?.let { compactTokens(it) } ?: "--"

/** 「最近刷新时间：H:mm」，本地时区。 */
fun refreshTimeLabel(epochMs: Long): String =
    Zh.SETTINGS_USAGE_LAST_REFRESH_TIME.replace("{time}", Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault()).toLocalTime().format(DateTimeFormatter.ofPattern("H:mm")))

/**
 * 热力图点了一列要显示的行。每日模式一行一格（只列有数据的）；每周 / 累计一列只有一行，
 * 日期取这一周最后有数据的一天，次数是这一周的总和。
 */
fun heatColumnText(heatmap: UsageHeatmap, column: Int, mode: HeatmapMode, byTools: Boolean): List<String> {
    val cells = heatmap.weeks.getOrNull(column)?.filter { it.date != null } ?: return emptyList()
    // 补出来的空列（52 周里还没有数据的那部分）没有任何一行。
    if (cells.isEmpty()) return emptyList()
    if (mode == HeatmapMode.Daily) {
        return cells.map { cell -> heatLine(cell.date.orEmpty(), cell.tokens, cell.turns, cell.tools, weekly = false, cumulative = false, byTools = byTools) }
    }
    // 每周 / 累计的网格里，一列中每一格的值都是这一周的量（[buildHeatmap] 已经算好）。
    return listOf(
        heatLine(
            cells.last().date.orEmpty(), cells.maxOf { it.tokens }, cells.sumOf { it.turns }, cells.sumOf { it.tools },
            weekly = true, cumulative = mode == HeatmapMode.Cumulative, byTools = byTools,
        ),
    )
}

private fun heatLine(date: String, tokens: Double, turns: Int, tools: Int, weekly: Boolean, cumulative: Boolean, byTools: Boolean): String {
    val template = when {
        byTools && cumulative -> Zh.SETTINGS_USAGE_HEATMAP_CUMULATIVE_TOOL_CELL
        byTools && weekly -> Zh.SETTINGS_USAGE_HEATMAP_WEEKLY_TOOL_CELL
        byTools -> Zh.SETTINGS_USAGE_HEATMAP_TOOL_CELL
        cumulative -> Zh.SETTINGS_USAGE_HEATMAP_CUMULATIVE_CELL
        weekly -> Zh.SETTINGS_USAGE_HEATMAP_WEEKLY_CELL
        else -> Zh.SETTINGS_USAGE_HEATMAP_CELL
    }
    return template.replace("{date}", fullDayLabel(date)).replace("{tokens}", compactTokens(tokens))
        .replace("{turns}", turns.toString()).replace("{tools}", tools.toString())
}
/** 额度卡的「重置 + 月日和时刻」（中文「重置 12月4日 9:30」）。 */
fun resetTimeLabel(epochMs: Long?): String? = epochMs?.takeIf { it > 0 }?.let {
    Zh.SETTINGS_USAGE_ENTITLEMENT_RESET_AT.replace("{time}", formatDateTime(Instant.ofEpochMilli(it).atZone(ZoneId.systemDefault()).toLocalDateTime()))
}

/**
 * 明细图的图例里点了一条序列（上游的规矩）：选中的最多 3 条、最少留 1 条；已经选了 3 条再点新的，就挤掉最早选中的那条。
 * @param picked 现在选中的序列的下标，按选中的先后排。
 */
fun toggleSeries(picked: List<Int>, index: Int): List<Int> = when {
    index in picked -> if (picked.size > 1) picked - index else picked
    picked.size >= 3 -> picked.drop(1) + index
    else -> picked + index
}
