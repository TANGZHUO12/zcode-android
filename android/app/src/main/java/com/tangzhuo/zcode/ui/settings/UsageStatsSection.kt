package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.UsageRanges
import com.tangzhuo.zcode.data.UsageStatsStore
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZRadius
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import java.util.Locale

/** 使用统计的两个标签页。 */
enum class UsageTab { App, CodingPlan }

/** 图表的颜色：前五条用主题的图表色，第六条是主色（上游是 chart-1..6 按下标取，不按名字哈希）。 */
@Composable
private fun chartColors(): List<Color> = with(ZCodeTheme.colors) { listOf(usageChart1, usageChart2, usageChart3, usageChart4, usageChart5, accent) }

/**
 * 设置里的「使用统计」（上游 `settings/UsageStatsSection.tsx` 和 `settings/usage-stats/` 下的文件）：两个标签页。「应用用量」是本地智能体的统计，
 * 「个人套餐」是当前连接的套餐在官方接口上的额度和用量，只在连了套餐的账号下出现。规格见 ~/Desktop/规划C.md 的 A.7。
 *
 * 手机上的改动：五项摘要改两列网格；图都是 Canvas 画的（见 UsageCharts.kt），没有悬浮提示，点一下选中一列、在旁边显示数值；
 * 热力图 52 列每列约 10dp，点某一列在上方显示那一列的文字；额度卡上的「重置额度」入口不做（靠悬浮提示、倒计时和撒花特效）。
 */
@Composable
fun UsageStatsSection(model: AppModel) {
    val store = model.usageStats
    val state by store.state.collectAsStateWithLifecycle()
    val target by model.providers.target.collectAsStateWithLifecycle()
    val entitlement by model.providers.entitlement.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    // 从剩余额度的「更多」进来就直接落在「个人套餐」（问过一次就清掉）；没有套餐可问时那一页不出现，下面会退回「应用用量」。
    var savedTab by rememberSaveable { mutableStateOf(if (model.consumeUsageCodingPlanIntent()) UsageTab.CodingPlan else UsageTab.App) }
    // 没有套餐可问的时候没有「个人套餐」这一页。
    val tabs = if (target != null) listOf(UsageTab.App, UsageTab.CodingPlan) else listOf(UsageTab.App)
    val tab = if (savedTab == UsageTab.CodingPlan && target == null) UsageTab.App else savedTab

    LaunchedEffect(Unit) { store.loadApp() }
    // 切到「个人套餐」、或者换了连接方式：读套餐用量（一分钟之内同一个范围直接用缓存的）。
    LaunchedEffect(target, tab, state.codingPlanRange) { if (tab == UsageTab.CodingPlan) store.loadCodingPlan(state.codingPlanRange, target) }

    SettingsSectionFrame(
        model,
        Zh.SETTINGS_USAGE_TITLE,
        needsSettings = false,
        actions = {
            if (tabs.size > 1) {
                SettingsSegmentedTabs(
                    items = tabs, selected = tab,
                    label = { if (it == UsageTab.App) Zh.SETTINGS_USAGE_TAB_APP_USAGE else Zh.SETTINGS_USAGE_TAB_CODING_PLAN },
                    onSelect = { savedTab = it },
                )
            }
        },
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (tab == UsageTab.App) {
                AppUsagePanel(state, onLoad = { range -> scope.launch { store.loadApp(range, keepCurrent = true) } })
            } else {
                CodingPlanUsagePanel(state, entitlement.snapshot, onLoad = { range -> scope.launch { store.loadCodingPlan(range, target, force = true) } })
            }
        }
    }
}

// ── 应用用量 ─────────────────────────────────────────────────────────────────

@Composable
private fun AppUsagePanel(state: UsageStatsStore.State, onLoad: (String) -> Unit) {
    val lifetime = state.lifetime
    val ranged = state.ranged
    if (state.loadingApp && lifetime == null) {
        LoadingCard(Zh.SETTINGS_USAGE_LOADING_TITLE, Zh.SETTINGS_USAGE_APP_USAGE_LOADING_DESCRIPTION)
        return
    }
    val summary = lifetime?.sub("summary")
    val colors = chartColors()
    val trend = remember(ranged) { buildTrend(ranged) }
    val pie = remember(ranged) { buildPie(ranged) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SummaryGrid(
            listOf(
                SummaryItem(Zh.SETTINGS_USAGE_LIFETIME_TOTAL_TOKENS, tokensOrDash(summary?.num("totalTokens"))),
                SummaryItem(Zh.SETTINGS_USAGE_LIFETIME_PEAK_TOKENS, tokensOrDash(summary?.num("peakDayTokens"))),
                SummaryItem(Zh.SETTINGS_USAGE_LONGEST_SESSION, durationLabel(summary?.long("longestSessionMs"))),
                SummaryItem(Zh.SETTINGS_USAGE_CURRENT_STREAK, daysLabel(summary?.long("currentStreakDays"))),
                SummaryItem(Zh.SETTINGS_USAGE_LONGEST_STREAK, daysLabel(summary?.long("longestStreakDays"))),
            ),
        )
        HeatmapBlock(lifetime?.sub("heatmap")?.objects("weeks").orEmpty(), byTools = false)
        Row(Modifier.fillMaxWidth().padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(Zh.SETTINGS_USAGE_APP_USAGE_RANGE_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            SettingsSegmentedTabs(
                items = listOf(UsageRanges.D7, UsageRanges.D30), selected = state.range,
                label = { if (it == UsageRanges.D7) Zh.SETTINGS_USAGE_RANGE_7D else Zh.SETTINGS_USAGE_RANGE_30D },
                onSelect = onLoad,
            )
        }
        state.appError?.let { SettingsErrorCard(Zh.SETTINGS_USAGE_ERROR, onRetry = { onLoad(state.range) }) }
        if (trend == null || trend.maxTokens <= 0) {
            EmptyStateCard(Zh.SETTINGS_USAGE_EMPTY_TITLE, description = Zh.SETTINGS_USAGE_EMPTY_DESCRIPTION)
        } else {
            CardBlock {
                CardTitle(Zh.SETTINGS_USAGE_DAILY_CHART_TITLE)
                Legend(trend.labels.mapIndexed { index, label -> label to colors[index % colors.size] })
                // X 轴是日期；每条线是一个模型（[UsageTrend.labels] 是模型名）。
                UsageLineChart(
                    labels = trend.points.map { dayLabel(it.date) },
                    lines = trend.labels.mapIndexed { index, label -> label to trend.points.map { it.values[index] } },
                    colors = colors,
                )
            }
        }
        if (pie.isEmpty()) {
            EmptyStateCard(Zh.SETTINGS_USAGE_EMPTY_TITLE, description = Zh.SETTINGS_USAGE_EMPTY_DESCRIPTION)
        } else {
            CardBlock {
                CardTitle(Zh.SETTINGS_USAGE_MODEL_CHART_TITLE)
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { UsageDonutChart(pie, colors) }
                PieList(pie, colors)
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            SettingsRefreshButton(refreshing = state.loadingApp, label = Zh.SETTINGS_USAGE_REFRESH, onClick = { onLoad(state.range) })
        }
    }
}

/** 模型用量的列表：每行一个色块、模型名、右边的占比；下一行缩进放 Token 数。 */
@Composable
private fun PieList(slices: List<PieSlice>, colors: List<Color>) {
    val divider = MaterialTheme.colorScheme.outline
    Column(Modifier.padding(top = 4.dp)) {
        slices.forEachIndexed { index, slice ->
            val color = colors[index % colors.size]
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(Modifier.size(10.dp).background(color, CircleShape))
                    Text(slice.label, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    Text(percentLabel(slice.share) + "%", style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
                }
                Text(compactTokens(slice.tokens) + " " + Zh.SETTINGS_USAGE_TOKEN_UNIT, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.padding(start = 18.dp, top = 2.dp))
            }
            if (index < slices.lastIndex) Box(Modifier.fillMaxWidth().height(1.dp).background(divider.copy(alpha = 0.7f)))
        }
    }
}

// ── 个人套餐 ─────────────────────────────────────────────────────────────────

@Composable
private fun CodingPlanUsagePanel(state: UsageStatsStore.State, entitlement: JsonObject?, onLoad: (String) -> Unit) {
    val usage = state.codingPlan
    var subject by rememberSaveable { mutableStateOf(UsageSubject.Model) }
    var metric by rememberSaveable { mutableStateOf(UsageMetric.Credits) }
    // 图例里选中的序列（默认前 3 条）；换维度或指标就从默认重新开始。
    var picked by remember(subject, metric) { mutableStateOf(listOf(0, 1, 2)) }
    val colors = chartColors()
    when {
        state.loadingCodingPlan && usage == null -> {
            LoadingCard(Zh.SETTINGS_USAGE_LOADING_TITLE, Zh.SETTINGS_USAGE_CODING_PLAN_LOADING_DESCRIPTION)
            return
        }
        usage == null -> {
            EmptyStateCard(Zh.SETTINGS_USAGE_CODING_PLAN_CURRENT_CONNECTION_TITLE, description = Zh.SETTINGS_USAGE_CODING_PLAN_CURRENT_CONNECTION_DESCRIPTION)
            state.codingPlanError?.let { SettingsErrorCard(Zh.SETTINGS_USAGE_ERROR, onRetry = { onLoad(state.codingPlanRange) }) }
            return
        }
    }
    val activity = usage.sub("activity")
    val activitySummary = activity?.sub("summary")
    val quotaCards = remember(entitlement, usage) { buildQuotaCards(entitlement, usage) }
    val detail = remember(usage, subject, metric) { buildDetail(usage, subject, metric) }
    val detailSummaries = remember(usage, subject) { buildDetailSummary(usage, subject) }
    val health = remember(usage) { buildHealth(usage) }
    val hasCredits = remember(usage) { hasCreditData(usage) }
    val effectiveMetric = if (hasCredits) metric else UsageMetric.Tokens
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        state.codingPlanError?.let { SettingsErrorCard(Zh.SETTINGS_USAGE_ERROR, onRetry = { onLoad(state.codingPlanRange) }) }
        CardBlock {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                CardTitle(Zh.SETTINGS_USAGE_QUOTA_TITLE)
                Text(refreshTimeLabel(state.codingPlanFetchedAt), style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
            }
            // 四张卡的进度条颜色照上游依次是 chart-1 / 2 / 3 / 5。
            val barColors = listOf(ZCodeTheme.colors.usageChart1, ZCodeTheme.colors.usageChart2, ZCodeTheme.colors.usageChart3, ZCodeTheme.colors.usageChart5)
            quotaCards.forEachIndexed { index, card -> QuotaCardView(card, barColors[index % barColors.size]) }
        }
        CardBlock {
            CardTitle(Zh.SETTINGS_USAGE_ACTIVITY_TITLE)
            SummaryGrid(
                listOf(
                    SummaryItem(Zh.SETTINGS_USAGE_LIFETIME_TOTAL_TOKENS, tokensOrDash(activitySummary?.num("totalTokens"))),
                    SummaryItem(Zh.SETTINGS_USAGE_LIFETIME_PEAK_TOKENS, tokensOrDash(activitySummary?.num("peakDailyTokens")), activitySummary?.str("peakDailyTokensDate")?.let { fullDayLabel(it) }),
                    SummaryItem(Zh.SETTINGS_USAGE_TOTAL_USAGE_DURATION, durationLabel(activitySummary?.long("totalUsageDurationMs"))),
                    SummaryItem(Zh.SETTINGS_USAGE_CURRENT_STREAK, daysLabel(activitySummary?.long("currentStreakDays"))),
                    SummaryItem(Zh.SETTINGS_USAGE_LONGEST_STREAK, daysLabel(activitySummary?.long("longestStreakDays"))),
                ),
                insideCard = true,
            )
            Spacer(Modifier.height(8.dp))
            HeatmapBlock(activity?.sub("heatmap")?.objects("weeks").orEmpty(), byTools = true)
        }
        Row(Modifier.fillMaxWidth().padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(Zh.SETTINGS_USAGE_TRENDS_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            SettingsSegmentedTabs(
                items = listOf(UsageRanges.D7, UsageRanges.D30), selected = state.codingPlanRange,
                label = { if (it == UsageRanges.D7) Zh.SETTINGS_USAGE_CODING_PLAN_RANGE_7D else Zh.SETTINGS_USAGE_CODING_PLAN_RANGE_30D },
                onSelect = onLoad,
            )
        }
        if (detailSummaries.isNotEmpty()) SummaryGrid(detailSummaries.map { SummaryItem(it.label, it.value, trendLabel(it.trend)) })
        CardBlock {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (hasCredits) {
                    SettingsSegmentedTabs(
                        items = listOf(UsageMetric.Credits, UsageMetric.Tokens), selected = effectiveMetric,
                        label = { if (it == UsageMetric.Credits) Zh.SETTINGS_USAGE_CODING_PLAN_METRIC_CREDITS else Zh.SETTINGS_USAGE_CODING_PLAN_METRIC_USAGE },
                        onSelect = { metric = it },
                    )
                    Box(Modifier.width(1.dp).height(18.dp).background(MaterialTheme.colorScheme.outline))
                }
                SettingsSegmentedTabs(
                    items = listOf(UsageSubject.Model, UsageSubject.Tool), selected = subject,
                    label = { if (it == UsageSubject.Model) Zh.SETTINGS_USAGE_CODING_PLAN_SUBJECT_MODEL else Zh.SETTINGS_USAGE_CODING_PLAN_SUBJECT_TOOL },
                    onSelect = { subject = it },
                )
            }
            if (detail != null) DetailLegend(detail, picked, colors, effectiveMetric, subject, onReset = { picked = listOf(0, 1, 2) }) { picked = toggleSeries(picked, it) }
            val shown = detail?.series?.filterIndexed { index, _ -> index in picked }.orEmpty()
            val barMax = shown.maxOfOrNull { series -> series.values.maxOrNull() ?: 0.0 } ?: 0.0
            if (detail == null || detail.xTimes.isEmpty() || barMax <= 0.0) {
                InlineEmpty()
            } else {
                UsageBarChart(xTimes = detail.xTimes, series = shown, colors = colors, metric = effectiveMetric, subject = subject)
            }
        }
        CardBlock {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                CardTitle(Zh.SETTINGS_USAGE_HEALTH_TITLE)
                Text(Zh.SETTINGS_USAGE_HEALTH_RANGE_7D, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
            }
            val (healthTimes, healthLines) = health ?: (emptyList<String>() to emptyList())
            val hasHealth = healthLines.any { line -> line.values.any { it > 0 } }
            if (!hasHealth) {
                InlineEmpty()
            } else {
                Legend(healthLines.mapIndexed { index, line -> line.label to colors[index % colors.size] })
                UsageLineChart(
                    labels = healthTimes,
                    lines = healthLines.map { it.label to it.values },
                    colors = colors,
                    format = { String.format(Locale.ROOT, "%.1f", it) },
                    unit = "tokens/s",
                )
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            SettingsRefreshButton(refreshing = state.loadingCodingPlan, label = Zh.SETTINGS_USAGE_REFRESH, onClick = { onLoad(state.codingPlanRange) })
        }
    }
}

@Composable
private fun QuotaCardView(card: QuotaCard, barColor: Color) {
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(card.label, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(
                card.remainingText, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle,
                maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End,
                modifier = Modifier.weight(1f, fill = false),
            )
        }
        Text(
            card.remaining.ifEmpty { "--" }, style = ZCodeType.uiBase.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurface,
        )
        LinearProgressIndicator(
            progress = { card.remainingRatio ?: 0f }, color = barColor, trackColor = MaterialTheme.colorScheme.background,
            modifier = Modifier.fillMaxWidth().height(8.dp).clip(rememberArtStyleShape(4.dp, CircleShape)),
        )
        resetTimeLabel(card.resetAt)?.let { Text(it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle) }
    }
}

/** 明细图的图例：「消耗总量」恢复默认的前 3 条；后面每条序列一个带色块的按钮。 */
@Composable
private fun DetailLegend(
    detail: UsageDetail,
    picked: List<Int>,
    colors: List<Color>,
    metric: UsageMetric,
    subject: UsageSubject,
    onReset: () -> Unit,
    onToggle: (Int) -> Unit,
) {
    val countMetric = subject == UsageSubject.Tool && metric == UsageMetric.Tokens
    val format: (Double) -> String = if (metric == UsageMetric.Credits || countMetric) ::compactNumber else ::compactTokens
    val unit = when {
        metric == UsageMetric.Credits -> Zh.SETTINGS_USAGE_CREDIT_UNIT
        countMetric -> Zh.SETTINGS_USAGE_TOOL_CALLS_UNIT
        else -> Zh.SETTINGS_USAGE_TOKEN_UNIT
    }
    val total = detail.series.sumOf { it.total }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        LegendChip(text = "${Zh.SETTINGS_USAGE_CODING_PLAN_LEGEND_TOTAL}: ${format(total)} $unit", color = null, selected = false, onClick = onReset)
        detail.series.forEachIndexed { index, series ->
            LegendChip(
                text = "${series.name} ${format(series.total)}", color = colors[index % colors.size], selected = index in picked,
                onClick = { onToggle(index) },
            )
        }
    }
}

/** 图例里的一个按钮：可选的色块、文字；选中的是实心。 */
@Composable
private fun LegendChip(text: String, color: Color?, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.clip(rememberArtStyleShape(8.dp, CircleShape)).background(if (selected) MaterialTheme.colorScheme.background else Color.Transparent)
            .zClickable(shape = rememberArtStyleShape(8.dp, CircleShape), onClick = onClick).padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        color?.let { Box(Modifier.size(10.dp).background(it, CircleShape)) }
        Text(text, style = ZCodeType.uiSm, color = if (selected) MaterialTheme.colorScheme.onSurface else ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

// ── 两页共用的小块 ───────────────────────────────────────────────────────────

/** 卡片里的一块：卡片底色、统一的留白（外层 SettingsCard 的底色是描边色，内容要自己铺底）。 */
@Composable
private fun CardBlock(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    SettingsCard(modifier) {
        Column(Modifier.fillMaxWidth().background(ZCodeTheme.colors.card).padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    }
}

@Composable
private fun CardTitle(text: String) {
    Text(text, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
}

/** 折线图的图例：小色块加名字，放不下就换行。 */
@Composable
private fun Legend(items: List<Pair<String, Color>>) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for ((name, color) in items) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.size(10.dp).background(color, CircleShape))
                Text(name, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

private class SummaryItem(val label: String, val value: String, val hint: String? = null)

/** 摘要条：上游在窄屏上是竖排的 5 行，这里改成两列的网格。[insideCard] 为 true 时不另起一张卡片（已经在卡片里了）。 */
@Composable
private fun SummaryGrid(items: List<SummaryItem>, insideCard: Boolean = false) {
    val grid: @Composable () -> Unit = {
        Column(Modifier.fillMaxWidth().background(ZCodeTheme.colors.card).padding(horizontal = 12.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            for (row in items.chunked(2)) {
                Row(Modifier.fillMaxWidth()) {
                    for (item in row) {
                        Column(Modifier.weight(1f).padding(horizontal = 4.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                            Text(item.value, style = ZCodeType.uiBase.copy(fontSize = 16.sp, fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
                            Text(item.label, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            item.hint?.let { Text(it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtlest, maxLines = 1) }
                        }
                    }
                    if (row.size == 1) Spacer(Modifier.weight(1f))
                }
            }
        }
    }
    if (insideCard) grid() else SettingsCard { grid() }
}

/** 「Token 活动」：标题、三个模式、52 周的格子；点一列，上面显示这一列的文字。没有周数据时整块不出。 */
@Composable
private fun HeatmapBlock(weeks: List<JsonObject>, byTools: Boolean) {
    var mode by rememberSaveable { mutableStateOf(HeatmapMode.Daily) }
    var picked by remember { mutableIntStateOf(-1) }
    val heatmap = remember(weeks, mode) { buildHeatmap(weeks, mode) }
    if (heatmap == null) return
    val lines = if (picked >= 0) heatColumnText(heatmap, picked, mode, byTools) else emptyList()
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            CardTitle(Zh.SETTINGS_USAGE_HEATMAP_TITLE)
            SettingsSegmentedTabs(
                items = listOf(HeatmapMode.Daily, HeatmapMode.Weekly, HeatmapMode.Cumulative), selected = mode,
                label = {
                    when (it) {
                        HeatmapMode.Daily -> Zh.SETTINGS_USAGE_HEATMAP_RANGE_DAILY
                        HeatmapMode.Weekly -> Zh.SETTINGS_USAGE_HEATMAP_RANGE_WEEKLY
                        else -> Zh.SETTINGS_USAGE_HEATMAP_RANGE_CUMULATIVE
                    }
                },
                onSelect = { mode = it; picked = -1 },
            )
        }
        if (lines.isNotEmpty()) {
            Text(lines.joinToString("\n"), style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.padding(start = 4.dp))
        }
        UsageHeatmapChart(heatmap, picked, onPick = { picked = it })
    }
}

/** 还在读的时候的卡片。 */
@Composable
private fun LoadingCard(title: String, description: String) {
    Row(
        Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, ZRadius)).background(ZCodeTheme.colors.surface).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(8.dp, ZRadius)).padding(16.dp, 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        LocalArtStyleSpec.current.progressIndicator(Modifier, ZCodeTheme.colors.foregroundSubtle, 16.dp, 1.5.dp)
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(description, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
        }
    }
}

/** 卡片里的空态：两行居中的字（上游的空态在卡片里面）。 */
@Composable
private fun InlineEmpty() {
    Column(Modifier.fillMaxWidth().padding(vertical = 20.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(Zh.SETTINGS_USAGE_EMPTY_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        Text(Zh.SETTINGS_USAGE_EMPTY_DESCRIPTION, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
    }
}
