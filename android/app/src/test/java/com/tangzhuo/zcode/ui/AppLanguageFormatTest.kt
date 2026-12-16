package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime

/**
 * 界面语言的书写规则和格式化函数：中文的结果和改成调这里之前逐字一样（「1.2万」「12月4日」「周一」这些），
 * 英文按英文的写法（1.2K、Dec 4、Mon）。带 [language] 参数的用例不用切全局语言；另有一组走默认的当前语言。
 */
class AppLanguageFormatTest {
    private val zh = AppLanguage.ZH_CN
    private val en = AppLanguage.EN_US

    private val day = 86_400_000L
    private val decemberFourth = LocalDate.of(2026, 12, 4)

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    // ── 规则表 ────────────────────────────────────────────────────────────────

    @Test
    fun `every registered language has its rules and the current one is the default`() {
        // 加语言忘了加规则：这里红。
        for (language in AppLanguage.entries) {
            val rules = languageRules(language)
            assertEquals("${language.tag} 的星期名要够一周七天", 7, rules.weekdays.size)
            assertTrue("${language.tag} 没给数字单位", rules.compactUnits.isNotEmpty())
        }
        // 不给语言就是当前语言：默认中文。
        assertEquals(languageRules(zh).weekdays, languageRules().weekdays)
        AppLanguage.current = en
        assertEquals(languageRules(en).weekdays, languageRules().weekdays)
    }

    // ── 数字 ──────────────────────────────────────────────────────────────────

    @Test
    fun `compact numbers in Chinese keep wan and yi`() {
        assertEquals("9999", formatCompactNumber(9999.0, language = zh))
        assertEquals("12.4万", formatCompactNumber(124_074.0, language = zh))
        assertEquals("64.8亿", formatCompactNumber(6_485_666_234.0, language = zh))
        assertEquals("0", formatCompactNumber(-5.0, language = zh))
        // 四舍五入的那一种（输入框的上下文用量）。
        assertEquals("1万", formatCompactNumber(10_000.0, roundHalfUp = true, language = zh))
        assertEquals("1.2万", formatCompactNumber(12_345.0, roundHalfUp = true, language = zh))
        assertEquals("1.3万", formatCompactNumber(12_500.0, roundHalfUp = true, language = zh))
        assertEquals("100万", formatCompactNumber(1_000_000.0, roundHalfUp = true, language = zh))
        // 摘要卡那种数字和单位之间空一格；没用到单位的原样。
        assertEquals("12.4 万", formatCompactNumber(124_074.0, spaced = true, language = zh))
        assertEquals("9999", formatCompactNumber(9999.0, spaced = true, language = zh))
    }

    @Test
    fun `compact numbers in English use K M and B`() {
        assertEquals("999", formatCompactNumber(999.0, language = en))
        assertEquals("9.9K", formatCompactNumber(9999.0, language = en))
        assertEquals("12.3K", formatCompactNumber(12_345.0, roundHalfUp = true, language = en))
        assertEquals("12.5K", formatCompactNumber(12_500.0, roundHalfUp = true, language = en))
        assertEquals("1M", formatCompactNumber(1_000_000.0, roundHalfUp = true, language = en))
        // 去掉尾数的那一种：6.485… 写 6.4；四舍五入的那一种写 6.5。
        assertEquals("6.4B", formatCompactNumber(6_485_666_234.0, language = en))
        assertEquals("6.5B", formatCompactNumber(6_485_666_234.0, roundHalfUp = true, language = en))
        // 英文的规则是不空格，spaced 也不空；124.074 去掉尾数是整的 124。
        assertEquals("124K", formatCompactNumber(124_074.0, spaced = true, language = en))
    }

    @Test
    fun `the unit to use is picked from the language's table`() {
        assertNull(compactUnitFor(9999.0, zh))
        assertEquals("万", compactUnitFor(10_000.0, zh)?.suffix)
        assertEquals("亿", compactUnitFor(100_000_000.0, zh)?.suffix)
        assertNull(compactUnitFor(999.0, en))
        assertEquals("K", compactUnitFor(1_000.0, en)?.suffix)
        assertEquals("M", compactUnitFor(1_000_000.0, en)?.suffix)
    }

    @Test
    fun `compact numbers follow the current language when it is not given`() {
        assertEquals("1.2万", formatCompactNumber(12_345.0, roundHalfUp = true))
        AppLanguage.current = en
        assertEquals("12.3K", formatCompactNumber(12_345.0, roundHalfUp = true))
    }

    // ── 日期 ──────────────────────────────────────────────────────────────────

    @Test
    fun `dates in Chinese keep the month and day characters`() {
        assertEquals("12月4日", formatDate(decemberFourth, DateFormat.MONTH_DAY, zh))
        assertEquals("1月9日", formatDate(LocalDate.of(2026, 1, 9), DateFormat.MONTH_DAY, zh))
        assertEquals("2026年12月4日", formatDate(decemberFourth, DateFormat.YEAR_MONTH_DAY, zh))
        assertEquals("12月", formatDate(decemberFourth, DateFormat.MONTH, zh))
        assertEquals("12月4日 9:30", formatDateTime(LocalDateTime.of(2026, 12, 4, 9, 30), language = zh))
    }

    @Test
    fun `dates in English use short month names`() {
        assertEquals("Dec 4", formatDate(decemberFourth, DateFormat.MONTH_DAY, en))
        assertEquals("Jan 9", formatDate(LocalDate.of(2026, 1, 9), DateFormat.MONTH_DAY, en))
        assertEquals("Dec 4, 2026", formatDate(decemberFourth, DateFormat.YEAR_MONTH_DAY, en))
        assertEquals("Dec", formatDate(decemberFourth, DateFormat.MONTH, en))
        assertEquals("Dec 4, 09:30", formatDateTime(LocalDateTime.of(2026, 12, 4, 9, 30), language = en))
    }

    @Test
    fun `dates follow the current language when it is not given`() {
        assertEquals("12月4日", formatDate(decemberFourth, DateFormat.MONTH_DAY))
        AppLanguage.current = en
        assertEquals("Dec 4", formatDate(decemberFourth, DateFormat.MONTH_DAY))
    }

    @Test
    fun `a date-only pattern cannot be used with a time and the other way round`() {
        assertThrows(IllegalArgumentException::class.java) { formatDateTime(LocalDateTime.of(2026, 12, 4, 9, 30), DateFormat.MONTH_DAY) }
        assertThrows(IllegalArgumentException::class.java) { formatDate(decemberFourth, DateFormat.MONTH_DAY_TIME) }
    }

    // ── 相对时间 ──────────────────────────────────────────────────────────────

    @Test
    fun `relative time picks its unit at the upstream boundaries`() {
        assertEquals(RelativeUnit.NOW to 0L, relativeUnit(59_999))
        assertEquals(RelativeUnit.MINUTES to 1L, relativeUnit(60_000))
        assertEquals(RelativeUnit.MINUTES to 59L, relativeUnit(3_599_999))
        assertEquals(RelativeUnit.HOURS to 1L, relativeUnit(3_600_000))
        assertEquals(RelativeUnit.HOURS to 23L, relativeUnit(day - 1))
        assertEquals(RelativeUnit.DAYS to 1L, relativeUnit(day))
        assertEquals(RelativeUnit.DAYS to 6L, relativeUnit(7 * day - 1))
        assertEquals(RelativeUnit.WEEKS to 1L, relativeUnit(7 * day))
        assertEquals(RelativeUnit.WEEKS to 4L, relativeUnit(30 * day - 1))
        assertEquals(RelativeUnit.MONTHS to 1L, relativeUnit(30 * day))
        // 还没到的时间（将来）当「现在」。
        assertEquals(RelativeUnit.NOW to 0L, relativeUnit(-5_000))
        // 只说到天：再久也还是天。
        assertEquals(RelativeUnit.DAYS to 45L, relativeUnit(45 * day, longest = RelativeUnit.DAYS))
    }

    @Test
    fun `short relative time in Chinese is what the task rows showed before`() {
        assertEquals("刚刚", relativeTimeShort(59_999))
        assertEquals("5分", relativeTimeShort(5 * 60_000))
        assertEquals("3小时", relativeTimeShort(3 * 3_600_000))
        assertEquals("2天", relativeTimeShort(2 * day))
        assertEquals("刚刚", relativeTimeShort(-1000))
    }

    @Test
    fun `short relative time in English is now and the number with a unit letter`() {
        AppLanguage.current = en
        assertEquals("now", relativeTimeShort(59_999))
        assertEquals("5m", relativeTimeShort(5 * 60_000))
        assertEquals("3h", relativeTimeShort(3 * 3_600_000))
        assertEquals("2d", relativeTimeShort(2 * day))
    }

    @Test
    fun `long relative time in Chinese is what project management showed before`() {
        assertEquals("刚刚", relativeTimeLong(30_000))
        assertEquals("5 分钟前", relativeTimeLong(5 * 60_000))
        assertEquals("3 小时前", relativeTimeLong(3 * 3_600_000))
        assertEquals("2 天前", relativeTimeLong(2 * day))
        assertEquals("2 周前", relativeTimeLong(15 * day))
        assertEquals("4 个月前", relativeTimeLong(125 * day))
    }

    @Test
    fun `long relative time in English ends with ago`() {
        AppLanguage.current = en
        assertEquals("just now", relativeTimeLong(30_000))
        assertEquals("5m ago", relativeTimeLong(5 * 60_000))
        assertEquals("3h ago", relativeTimeLong(3 * 3_600_000))
        assertEquals("2d ago", relativeTimeLong(2 * day))
        assertEquals("2w ago", relativeTimeLong(15 * day))
        assertEquals("4mo ago", relativeTimeLong(125 * day))
    }

    // ── 星期 ──────────────────────────────────────────────────────────────────

    @Test
    fun `weekday names come from the language table with Sunday first`() {
        assertEquals("周日", weekdayName(DayOfWeek.SUNDAY, zh))
        assertEquals("周一", weekdayName(DayOfWeek.MONDAY, zh))
        assertEquals("周二", weekdayName(LocalDate.of(2026, 12, 1), zh))
        assertEquals("Sat", weekdayName(DayOfWeek.SATURDAY, en))
        assertEquals("Mon", weekdayName(DayOfWeek.MONDAY, en))
        assertEquals("Tue", weekdayName(LocalDate.of(2026, 12, 1), en))
    }

    // ── 单复数 ────────────────────────────────────────────────────────────────

    @Test
    fun `one is used for exactly one and other for everything else in both languages`() {
        for (language in AppLanguage.entries) {
            assertEquals(PluralForm.ONE, pluralForm(1, language))
            assertEquals(PluralForm.OTHER, pluralForm(0, language))
            assertEquals(PluralForm.OTHER, pluralForm(2, language))
            assertEquals(PluralForm.OTHER, pluralForm(-1, language))
        }
    }

    @Test
    fun `plural picks the entry by count and fills the count in`() {
        val zhMany = "{count} 个项目疑似不再使用"
        val zhOne = "1 个项目疑似不再使用"
        assertEquals(zhOne, plural(1, one = zhOne, other = zhMany, language = zh))
        assertEquals("2 个项目疑似不再使用", plural(2, one = zhOne, other = zhMany, language = zh))
        assertEquals("1 project looks unused", plural(1, one = "1 project looks unused", other = "{count} projects look unused", language = en))
        assertEquals("3 projects look unused", plural(3, one = "1 project looks unused", other = "{count} projects look unused", language = en))
        // one 那条自己也带 {count} 的（上游有些 `<id>One` 词条这么写），照样填上。
        assertEquals("1 item", plural(1L, one = "{count} item", other = "{count} items", language = en))
    }

    @Test
    fun `plural follows the current language when it is not given`() {
        // 词条要在切了语言之后再取：取早了手里是切换前那一份。
        assertEquals("1 个会话", plural(1, one = Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT_ONE, other = Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT))
        assertEquals("2 个会话", plural(2, one = Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT_ONE, other = Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT))
        AppLanguage.current = en
        assertEquals("1 session", plural(1, one = Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT_ONE, other = Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT))
        assertEquals("2 sessions", plural(2, one = Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT_ONE, other = Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT))
    }
}
