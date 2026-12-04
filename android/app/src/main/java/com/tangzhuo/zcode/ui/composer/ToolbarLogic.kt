package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.arr
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strOrNull
import com.tangzhuo.zcode.data.sub

/**
 * 输入框工具条的纯逻辑（不依赖 Compose，便于单元测试）：宽度不够时怎么收、思考档位的进度、上下文用量和套餐额度的换算。
 * 规则都照上游：`prompt-editor/useComposerToolbarFit.ts`、`chat-input-toolbar/ComposerModelMenu.tsx`、
 * `chat-input-toolbar/contextUsage.tsx`、`lib/codingPlanQuotaPresentation.ts`。
 */

// ── 工具条宽度 ──────────────────────────────────────────────────────────────

/**
 * 工具条收起的档位，先后照上游 fitComposerToolbar：先收模式按钮（只留图标），再收计划标记，
 * 再把模型按钮里的思考文字换成色条，最后模型按钮只留图标。
 */
enum class ToolbarLevel { Full, CompactMode, CompactPlan, CompactThought, ModelIconOnly }

/** 工具条上各块的宽度（像素）。[tail] 是右边不变的部分（发送、停止）。 */
class ToolbarWidths(
    val plus: Int,
    val modeFull: Int,
    val modeIcon: Int,
    val plan: Int,
    val planIcon: Int,
    val ring: Int,
    val modelFull: Int,
    val modelBar: Int,
    val modelIcon: Int,
    val tail: Int,
    val gap: Int,
)

/** 从完整状态开始逐级收，取第一个放得下的档位；都放不下就收到底。 */
fun fitToolbar(available: Int, widths: ToolbarWidths, hasPlan: Boolean, hasRing: Boolean): ToolbarLevel {
    fun total(level: ToolbarLevel): Int {
        val mode = if (level >= ToolbarLevel.CompactMode) widths.modeIcon else widths.modeFull
        val plan = when {
            !hasPlan -> 0
            level >= ToolbarLevel.CompactPlan -> widths.planIcon
            else -> widths.plan
        }
        val model = when {
            level >= ToolbarLevel.ModelIconOnly -> widths.modelIcon
            level >= ToolbarLevel.CompactThought -> widths.modelBar
            else -> widths.modelFull
        }
        val pieces = listOf(widths.plus, mode, plan, if (hasRing) widths.ring else 0, model, widths.tail)
        return pieces.sum() + widths.gap * (pieces.size - 1)
    }
    return ToolbarLevel.entries.firstOrNull { total(it) <= available } ?: ToolbarLevel.ModelIconOnly
}

// ── 思考档位 ────────────────────────────────────────────────────────────────

/** 表示「不思考」的档位值（上游 isNoThoughtLevel）。 */
private val NO_THOUGHT_LEVELS = setOf("", "disabled", "false", "no", "none", "nothink", "no-think", "no_think", "off")

/** 这个档位是不是「关闭」。 */
fun isNoThoughtLevel(level: String): Boolean = level.trim().lowercase() in NO_THOUGHT_LEVELS

/**
 * 思考档位的进度（上游 getComposerThoughtDisplay）：当前是几个可调档里的第几个；
 * 选的是「关闭」就填 0。
 */
fun thoughtProgress(levels: List<String>, value: String?): Float {
    val thinking = levels.filterNot(::isNoThoughtLevel)
    val index = thinking.indexOfFirst { it == value }
    return if (thinking.isEmpty() || index < 0) 0f else (index + 1f) / thinking.size
}

/** 推理强度的中文名（ZCode 语言包的 chat.toolbar.thoughtLevel.value.*）。 */
fun thoughtLabel(level: String?): String = when (level?.trim()?.lowercase()) {
    null, "", "disabled", "false", "no", "none", "nothink", "no-think", "no_think", "off" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_OFF
    "enable", "enabled", "on", "true" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_ON
    "minimal" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_MINIMAL
    "low" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_LOW
    "medium" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_MEDIUM
    "high" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_HIGH
    "extra-high", "extra_high", "xhigh" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_XHIGH
    "max" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_MAX
    "ultra" -> Zh.CHAT_TOOLBAR_THOUGHT_LEVEL_VALUE_ULTRA
    else -> level
}

// ── 上下文用量 ──────────────────────────────────────────────────────────────

/** 上下文来源的一段的占比（按字符数）。[tone] 是第几种深浅（0 最深）。 */
data class ContextSegment(val source: String, val share: Float, val tone: Int)

/** 会话快照里 `usage.contextWindow` 里界面要用的部分。 */
data class ContextUsage(val usedTokens: Long, val maxTokens: Long, val segments: List<ContextSegment>, val hitRate: Float?) {
    val percent: Float get() = if (maxTokens > 0) (usedTokens.toFloat() / maxTokens).coerceIn(0f, 1f) else 0f
}

/** 来源的固定先后（上游 BREAKDOWN_SOURCE_ORDER）；占比相同的按它排。 */
private val BREAKDOWN_ORDER = listOf("messages", "system_prompt", "meta_user_context", "skills", "tool_prompt", "system_tool_schemas", "mcp_tool_schemas")

/** 缓存命中率不到这个数就不显示（上游 CACHE_HIT_RATE_DISPLAY_THRESHOLD）。 */
const val CACHE_HIT_RATE_DISPLAY_THRESHOLD = 0.78f

/**
 * 读出可以展示的任务用量（上游 getRenderableTaskUsage）：已用和总量都得是正数，否则当作没有（不画 0% 的圈误导人）。
 */
fun parseContextUsage(usage: JsonObject?): ContextUsage? {
    val window = usage?.sub("contextWindow") ?: return null
    val used = window.long("usedTokens") ?: return null
    val size = window.long("maxTokens") ?: return null
    if (used <= 0 || size <= 0) return null
    return ContextUsage(used, size, contextBreakdownSegments(window.objects("breakdown")), window.sub("cache")?.get("hitRate").strOrNull()?.toFloatOrNull())
}

/** 把来源明细按来源汇总，按占比从大到小排（上游 buildContextUsageBreakdownSegments）。 */
fun contextBreakdownSegments(breakdown: List<JsonObject>): List<ContextSegment> {
    val charsBySource = LinkedHashMap<String, Double>()
    for (item in breakdown) {
        val source = item["source"].strOrNull() ?: continue
        val chars = item["chars"].strOrNull()?.toDoubleOrNull() ?: continue
        if (chars <= 0) continue
        charsBySource[source] = (charsBySource[source] ?: 0.0) + chars
    }
    val total = charsBySource.values.sum()
    if (total <= 0) return emptyList()
    return charsBySource.entries
        .map { ContextSegment(it.key, (it.value / total).toFloat(), 0) }
        .sortedWith(compareByDescending<ContextSegment> { it.share }.thenBy { BREAKDOWN_ORDER.indexOf(it.source).takeIf { it >= 0 } ?: BREAKDOWN_ORDER.size })
        .mapIndexed { index, segment -> segment.copy(tone = index) }
}

/** 缓存命中率的文字；不到展示门槛时返回 null。 */
fun contextHitRatePercent(hitRate: Float?): Float? =
    hitRate?.takeIf { it.isFinite() && it >= CACHE_HIT_RATE_DISPLAY_THRESHOLD }?.coerceIn(0f, 1f)

/** 数字 compact 计数（上游 lib/tokenNumberFormat.ts 的中文写法）：一万以上写成「x.x万」，保留一位小数。 */
fun formatTokens(value: Long): String {
    if (value < 10_000) return value.toString()
    val wan = value / 10_000.0
    val text = String.format(java.util.Locale.US, "%.1f", wan).removeSuffix(".0")
    return "${text}万"
}

/** 百分比文字，默认保留一位小数、去掉末尾的 0。 */
fun formatPercent(fraction: Float, maximumFractionDigits: Int = 1): String {
    val pattern = if (maximumFractionDigits == 0) "%.0f" else "%.${maximumFractionDigits}f"
    val text = String.format(java.util.Locale.US, pattern, fraction * 100)
    val trimmed = if (maximumFractionDigits == 0) text else text.trimEnd('0').trimEnd('.')
    return "${trimmed}%"
}

// ── 套餐剩余额度 ────────────────────────────────────────────────────────────

/** 一条额度：还剩百分之多少、什么时候重置。 */
data class QuotaMeter(val key: String, val remainingPercent: Float?, val resetTime: Long?)

private val TOKEN_LIMIT_TYPES = setOf("TOKENS_LIMIT", "CREDIT_LIMIT")
private const val TOOL_LIMIT_TYPE = "TIME_LIMIT"

/** 额度列表里的一类。[unit]、[number] 是套餐接口对窗口的编码（unit 3 + number 5 是 5 小时，unit 6 是每周）。 */
private fun List<JsonObject>.limitOf(tokenOrTool: Boolean, unit: Int, number: Int? = null): JsonObject? = firstOrNull { limit ->
    val type = limit["type"].strOrNull() ?: return@firstOrNull false
    val sameCategory = if (tokenOrTool) type in TOKEN_LIMIT_TYPES else type == TOOL_LIMIT_TYPE
    sameCategory && limit["unit"].strOrNull()?.toIntOrNull() == unit && (number == null || limit["number"].strOrNull()?.toIntOrNull() == number)
}

/** 接口的 percentage 是「已用」，界面统一说「还剩」（上游 getQuotaRemainingPercentage）。 */
private fun remainingOf(limit: JsonObject?): Float? {
    val used = limit?.get("percentage").strOrNull()?.toFloatOrNull() ?: return null
    return (100f - used).coerceIn(0f, 100f)
}

private fun resetTimeOf(limit: JsonObject?): Long? = limit?.get("nextResetTime").strOrNull()?.toLongOrNull()?.takeIf { it > 0 }

/**
 * 套餐额度（上游 CodingPlanContextUsage 的四条）：5 小时、每周、工具调用、ZCode MCP。没有套餐（没登录、没配置）时返回空表。
 */
fun codingPlanQuotaMeters(snapshot: JsonObject?): List<QuotaMeter> {
    if (snapshot == null || snapshot["provider"] is JsonNull) return emptyList()
    val limits = snapshot.sub("quota")?.objects("limits").orEmpty()
    val meters = ArrayList<QuotaMeter>()
    limits.limitOf(tokenOrTool = true, unit = 3, number = 5)?.let { meters += QuotaMeter("fiveHour", remainingOf(it), resetTimeOf(it)) }
    limits.limitOf(tokenOrTool = true, unit = 6)?.let { meters += QuotaMeter("weekly", remainingOf(it), resetTimeOf(it)) }
    limits.limitOf(tokenOrTool = false, unit = 5, number = 1)?.let { meters += QuotaMeter("tool", remainingOf(it), resetTimeOf(it)) }
    snapshot.sub("mcpQuota")?.sub("aggregate")?.let { meters += QuotaMeter("mcp", remainingOf(it), resetTimeOf(it)) }
    return meters
}

/** 这份快照里没有任何可展示的额度：没有剩余额度、没有额度明细、也没有套餐等级（上游的 unavailable 判定）。 */
fun quotaUnavailable(snapshot: JsonObject): Boolean =
    snapshot.sub("remaining") == null && snapshot.sub("quota")?.arr("limits").orEmpty().isEmpty() && snapshot.sub("quota")?.str("level").isNullOrBlank()

/** 额度拿不到时给用户看的原因（上游的 unavailableMessage）。 */
fun quotaUnavailableMessage(snapshot: JsonObject): String = when (snapshot.str("unavailableReason")) {
    "not_configured" -> Zh.SIDEBAR_USAGE_PLAN_NOT_CONFIGURED
    "not_authenticated" -> Zh.SIDEBAR_USAGE_PLAN_LOGIN_REQUIRED
    "no_plan" -> Zh.SIDEBAR_USAGE_PLAN_NO_PLAN
    else -> Zh.SIDEBAR_USAGE_PLAN_UNAVAILABLE
}

/** 额度的重置时间：当天只写「HH:mm」，不是当天写「M月D日」（上游 formatQuotaResetTime 的 adaptive 写法）。 */
fun formatQuotaResetTime(resetTime: Long?, now: Long = System.currentTimeMillis()): String? {
    val time = resetTime?.takeIf { it > 0 } ?: return null
    val calendar = java.util.Calendar.getInstance().apply { timeInMillis = time }
    val nowCalendar = java.util.Calendar.getInstance().apply { timeInMillis = now }
    val sameDay = calendar.get(java.util.Calendar.YEAR) == nowCalendar.get(java.util.Calendar.YEAR) &&
        calendar.get(java.util.Calendar.DAY_OF_YEAR) == nowCalendar.get(java.util.Calendar.DAY_OF_YEAR)
    return if (sameDay) String.format(java.util.Locale.US, "%02d:%02d", calendar.get(java.util.Calendar.HOUR_OF_DAY), calendar.get(java.util.Calendar.MINUTE))
    else "${calendar.get(java.util.Calendar.MONTH) + 1}月${calendar.get(java.util.Calendar.DAY_OF_MONTH)}日"
}
