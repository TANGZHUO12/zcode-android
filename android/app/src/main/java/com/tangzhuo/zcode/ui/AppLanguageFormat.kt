package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.max

/**
 * 界面语言的书写规则，和按它格式化的几个函数（数字、日期、相对时间、星期、单复数）。
 *
 * 定位是「加一种语言」：规则是数据，每种语言一份（[RULES]），业务代码只调这里的函数，不写 `if (语言 == 英文)`。
 * 加语言 = 在 [RULES] 里再登记一项；清单（AppLanguage）里有、这里没给规则的语言，单测 AppLanguageFormatTest 会红。
 *
 * 放在 ui 包、不放 data 包（当前是哪种语言的状态 AppLanguage 在 data）：这里的规则全是「怎么写」——单位写「万」还是「K」、
 * 日期写「12月4日」还是「Dec 4」、星期写「周一」还是「Mon」，本质是文案，和 Zh、Texts 放在一起；相对时间的说法直接用上游
 * 语言包里现成的词条（common.* / taskList.*），放到 data 就引用不到。data、engine 里没有要格式化日期数字的地方；notify
 * 已经在用 ui 的 Zh，要用这里的函数也是同一个方向。
 *
 * 每个函数最后一个参数是语言，默认取当前语言。全是纯函数、不碰 Android，JVM 单测里直接跑。
 * 中文输出和改成调这里之前逐字一样（现有的 UsageStatsLogicTest、ToolbarLogicTest、MemoryLogicTest 断言着）。
 */

/** 复数的形式。现在两种语言都是：数量是 1 落在 one、其余落在 other（上游 project-management-view.ts 的规矩：简易 intl 不支持复数，数量为 1 时换用 `<id>One` 词条）。 */
enum class PluralForm { ONE, OTHER }

/** 数字的一档单位：数值到了 [scale] 这么大就用这一档，写成「数值 ÷ scale + suffix」。 */
class CompactUnit(val scale: Double, val suffix: String)

/** 日期的几种写法。前三种只有日期，最后一种带时刻。 */
enum class DateFormat { MONTH, MONTH_DAY, YEAR_MONTH_DAY, MONTH_DAY_TIME }

/** 日期每种写法的 pattern（java.time 的写法，当数据用：中文「M月d日」，英文「MMM d」）。 */
class DatePatterns(
    /** 只有月份：热力图的月份标签。 */
    val month: String,
    /** 月日：图表的横轴、重置时间。 */
    val monthDay: String,
    /** 年月日：热力图的完整日期。 */
    val yearMonthDay: String,
    /** 月日加时刻（时刻不补零的写法，「12月4日 9:30」）。要补零的时刻在用的地方自己拼：日期 + 空格 + HH:mm。 */
    val monthDayTime: String,
)

/** 相对时间落在哪一档（从短到长）。 */
enum class RelativeUnit { NOW, MINUTES, HOURS, DAYS, WEEKS, MONTHS }

/** 一种语言的书写规则（数据）。 */
class LanguageRules(
    /** 月份名这类文字按哪个区域写；数字不受它影响（两种语言都是阿拉伯数字）。 */
    val locale: Locale,
    /** 数字的单位档，从大到小；最小的档都不到就原样写。 */
    val compactUnits: List<CompactUnit>,
    /** 数字和单位之间要不要空一格（摘要卡上那种；上游只对中文这么做）。 */
    val spacedUnits: Boolean,
    val dates: DatePatterns,
    /** 星期名，下标 0 是周日（和 DayOfWeek.value % 7 对得上）。 */
    val weekdays: List<String>,
    /** 一个数量落在哪个复数形式里。 */
    val pluralForm: (Long) -> PluralForm,
) {
    /** pattern 编成格式器：每种写法编一次，反复用（DateTimeFormatter 线程安全）。 */
    private val formatters = HashMap<DateFormat, DateTimeFormatter>()

    fun formatter(format: DateFormat): DateTimeFormatter = formatters.getOrPut(format) {
        DateTimeFormatter.ofPattern(
            when (format) {
                DateFormat.MONTH -> dates.month
                DateFormat.MONTH_DAY -> dates.monthDay
                DateFormat.YEAR_MONTH_DAY -> dates.yearMonthDay
                DateFormat.MONTH_DAY_TIME -> dates.monthDayTime
            },
            locale,
        )
    }
}

/** 每种语言一份规则。加语言在这里加一项。 */
private val RULES: Map<AppLanguage, LanguageRules> = mapOf(
    AppLanguage.ZH_CN to LanguageRules(
        locale = Locale.SIMPLIFIED_CHINESE,
        compactUnits = listOf(CompactUnit(100_000_000.0, "亿"), CompactUnit(10_000.0, "万")),
        spacedUnits = true,
        dates = DatePatterns(
            month = "M月",
            monthDay = "M月d日",
            yearMonthDay = "yyyy年M月d日",
            monthDayTime = "M月d日 H:mm",
        ),
        weekdays = listOf("周日", "周一", "周二", "周三", "周四", "周五", "周六"),
        pluralForm = { if (it == 1L) PluralForm.ONE else PluralForm.OTHER },
    ),
    AppLanguage.EN_US to LanguageRules(
        locale = Locale.US,
        compactUnits = listOf(CompactUnit(1_000_000_000.0, "B"), CompactUnit(1_000_000.0, "M"), CompactUnit(1_000.0, "K")),
        spacedUnits = false,
        dates = DatePatterns(
            month = "MMM",
            monthDay = "MMM d",
            yearMonthDay = "MMM d, yyyy",
            monthDayTime = "MMM d, HH:mm",
        ),
        weekdays = listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"),
        pluralForm = { if (it == 1L) PluralForm.ONE else PluralForm.OTHER },
    ),
)

private val DATE_ONLY = setOf(DateFormat.MONTH, DateFormat.MONTH_DAY, DateFormat.YEAR_MONTH_DAY)

private const val MINUTE_MS = 60_000L
private const val HOUR_MS = 60 * MINUTE_MS
private const val DAY_MS = 24 * HOUR_MS

// ── 取规则 ───────────────────────────────────────────────────────────────────

/** 一种语言的书写规则，默认当前语言。清单里登记了却没给规则的是编程错误，直接抛。 */
fun languageRules(language: AppLanguage = AppLanguage.current): LanguageRules =
    RULES[language] ?: error("AppLanguage.${language.name} 没有书写规则：到 ui/AppLanguageFormat.kt 的规则表里补一份")

// ── 数字 ─────────────────────────────────────────────────────────────────────

/** 这个数该用哪一档单位；最小的档都不到返回 null（原样写）。 */
fun compactUnitFor(value: Double, language: AppLanguage = AppLanguage.current): CompactUnit? =
    languageRules(language).compactUnits.firstOrNull { value >= it.scale }

/**
 * 紧凑数字：到了单位档就除过去、带上单位（1.2万 / 1.2K、12.4亿 / 12.4B），最多一位小数；负数当 0。
 * [roundHalfUp]：false 是直接去掉第二位起的小数（使用统计那样），true 是四舍五入（输入框的上下文用量那样）。
 * [spaced]：数字和单位之间空一格，只对规则里要空格的语言生效（[LanguageRules.spacedUnits]）。
 */
fun formatCompactNumber(
    value: Double,
    roundHalfUp: Boolean = false,
    spaced: Boolean = false,
    language: AppLanguage = AppLanguage.current,
): String {
    val number = max(0.0, value)
    val unit = compactUnitFor(number, language) ?: return oneDecimal(number, roundHalfUp)
    val separator = if (spaced && languageRules(language).spacedUnits) " " else ""
    return oneDecimal(number / unit.scale, roundHalfUp) + separator + unit.suffix
}

/** 最多一位小数。[roundHalfUp] 为 false 时直接去掉第二位起的小数；那一位是 0 就不写。 */
private fun oneDecimal(value: Double, roundHalfUp: Boolean): String {
    if (roundHalfUp) return String.format(Locale.ROOT, "%.1f", value).removeSuffix(".0")
    val rounded = (value * 10).toLong() / 10.0
    return if (rounded == rounded.toLong().toDouble()) rounded.toLong().toString() else String.format(Locale.ROOT, "%.1f", rounded)
}

// ── 日期 ─────────────────────────────────────────────────────────────────────

/** 按当前语言的写法格式化日期，[format] 只能是不带时刻的三种。 */
fun formatDate(date: LocalDate, format: DateFormat, language: AppLanguage = AppLanguage.current): String {
    require(format in DATE_ONLY) { "$format 带时刻，用 formatDateTime" }
    return languageRules(language).formatter(format).format(date)
}

/** 按当前语言的写法格式化日期和时间，只能用 [DateFormat.MONTH_DAY_TIME]（其它写法要带时刻的话，日期 + 空格 + 时刻自己拼）。 */
fun formatDateTime(time: LocalDateTime, format: DateFormat = DateFormat.MONTH_DAY_TIME, language: AppLanguage = AppLanguage.current): String {
    require(format == DateFormat.MONTH_DAY_TIME) { "$format 不带时刻，用 formatDate" }
    return languageRules(language).formatter(format).format(time)
}

// ── 相对时间 ─────────────────────────────────────────────────────────────────

/**
 * 相对时间落在哪一档、数量是多少：不到一分钟 NOW，不到一小时分钟，不到一天小时，不到一周天，不到 30 天周，再往上都是月
 * （上游 Intl.RelativeTimeFormat 按单位取整）。[longest] 是说到哪一档为止——任务列表只说到天，再久也还是「N天」。
 */
fun relativeUnit(elapsedMs: Long, longest: RelativeUnit = RelativeUnit.MONTHS): Pair<RelativeUnit, Long> {
    val elapsed = max(0L, elapsedMs)
    val days = elapsed / DAY_MS
    return when {
        elapsed < MINUTE_MS -> RelativeUnit.NOW to 0L
        elapsed < HOUR_MS -> RelativeUnit.MINUTES to elapsed / MINUTE_MS
        elapsed < DAY_MS -> RelativeUnit.HOURS to elapsed / HOUR_MS
        longest < RelativeUnit.WEEKS || days < 7 -> RelativeUnit.DAYS to days
        longest < RelativeUnit.MONTHS || days < 30 -> RelativeUnit.WEEKS to days / 7
        else -> RelativeUnit.MONTHS to days / 30
    }
}

/** 相对时间的短说法（任务列表那一行）：刚刚 / 5分 / 3小时 / 2天，英文 now / 5m / 3h / 2d。词条是上游的 taskList.*。 */
fun relativeTimeShort(elapsedMs: Long): String {
    val (unit, count) = relativeUnit(elapsedMs, longest = RelativeUnit.DAYS)
    return when (unit) {
        RelativeUnit.NOW -> Zh.TASK_LIST_JUST_NOW
        RelativeUnit.MINUTES -> Zh.TASK_LIST_MINUTES_AGO.replace("{minutes}", count.toString())
        RelativeUnit.HOURS -> Zh.TASK_LIST_HOURS_AGO.replace("{hours}", count.toString())
        else -> Zh.TASK_LIST_DAYS_AGO.replace("{days}", count.toString())
    }
}

/**
 * 相对时间的完整说法（项目管理里的「最近活动」）：刚刚 / 5 分钟前 / 3 小时前 / 2 天前 / 2 周前 / 4 个月前。
 * 分钟和小时是上游的词条（common.*）；天以上上游是用运行库现拼的、没进语言包，用 Texts 里的那三条。
 */
fun relativeTimeLong(elapsedMs: Long): String {
    val (unit, count) = relativeUnit(elapsedMs)
    val template = when (unit) {
        RelativeUnit.NOW -> return Zh.COMMON_JUST_NOW
        RelativeUnit.MINUTES -> Zh.COMMON_MINUTES_AGO
        RelativeUnit.HOURS -> Zh.COMMON_HOURS_AGO
        RelativeUnit.DAYS -> Texts.TIME_DAYS_AGO
        RelativeUnit.WEEKS -> Texts.TIME_WEEKS_AGO
        RelativeUnit.MONTHS -> Texts.TIME_MONTHS_AGO
    }
    return template.replace("{count}", count.toString())
}

// ── 星期 ─────────────────────────────────────────────────────────────────────

/** 星期几的名字（周一 / Mon）。下标按「周日是 0」，和 DayOfWeek.value % 7 一致。 */
fun weekdayName(dayOfWeek: DayOfWeek, language: AppLanguage = AppLanguage.current): String =
    languageRules(language).weekdays[dayOfWeek.value % 7]

/** [date] 是星期几（周一 / Mon）。 */
fun weekdayName(date: LocalDate, language: AppLanguage = AppLanguage.current): String = weekdayName(date.dayOfWeek, language)

// ── 单复数 ───────────────────────────────────────────────────────────────────

/** 一个数量在当前语言里落在哪个复数形式里。 */
fun pluralForm(count: Long, language: AppLanguage = AppLanguage.current): PluralForm = languageRules(language).pluralForm(count)

/**
 * 按数量选词条并把数量填进去：落在 one 用 [one]（上游的 `<id>One` 词条），落在 other 用 [other]（带 {count} 的那条）；
 * 选中的那条里的 {count} 换成数量。`<id>One` 词条通常直接写死了「1」，不带 {count}，换了也不影响。
 */
fun plural(count: Long, one: String, other: String, language: AppLanguage = AppLanguage.current): String =
    (if (pluralForm(count, language) == PluralForm.ONE) one else other).replace("{count}", count.toString())

/** [plural] 的 Int 版。 */
fun plural(count: Int, one: String, other: String, language: AppLanguage = AppLanguage.current): String = plural(count.toLong(), one, other, language)
