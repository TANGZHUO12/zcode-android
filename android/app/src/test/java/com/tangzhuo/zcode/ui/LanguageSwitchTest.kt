package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.CliStore
import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.composer.MentionSources
import com.tangzhuo.zcode.ui.composer.formatQuotaResetTime
import com.tangzhuo.zcode.ui.composer.formatTokens
import com.tangzhuo.zcode.ui.panel.FileChange
import com.tangzhuo.zcode.ui.panel.pluginUiHostContext
import com.tangzhuo.zcode.ui.settings.MemoryLogic
import com.tangzhuo.zcode.ui.settings.NasBoxVerdict
import com.tangzhuo.zcode.ui.settings.PluginTab
import com.tangzhuo.zcode.ui.settings.SettingsGroup
import com.tangzhuo.zcode.ui.settings.SettingsSection
import com.tangzhuo.zcode.ui.settings.StorePluginItem
import com.tangzhuo.zcode.ui.settings.apiFormats
import com.tangzhuo.zcode.ui.settings.cliModeShortName
import com.tangzhuo.zcode.ui.settings.compactNumber
import com.tangzhuo.zcode.ui.settings.compactTokens
import com.tangzhuo.zcode.ui.settings.countMessage
import com.tangzhuo.zcode.ui.settings.dayLabel
import com.tangzhuo.zcode.ui.settings.fullDayLabel
import com.tangzhuo.zcode.ui.settings.localizedList
import com.tangzhuo.zcode.ui.settings.localizedText
import com.tangzhuo.zcode.ui.settings.nasBoxVerdict
import com.tangzhuo.zcode.ui.settings.pluginExtensionNotice
import com.tangzhuo.zcode.ui.settings.presetFamilies
import com.tangzhuo.zcode.ui.settings.quotaResetLabel
import com.tangzhuo.zcode.ui.settings.relativeTime
import com.tangzhuo.zcode.ui.settings.subscriptionTimeLabel
import com.tangzhuo.zcode.ui.settings.templateLabel
import com.tangzhuo.zcode.ui.shell.TaskPresentation
import com.tangzhuo.zcode.ui.shell.dockEntries
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 「中文被当成协议或逻辑」的地方解开之后，切成英文走一遍：以前写死中文格式、按显示文案做判断、类加载时把文案存下来的那些地方，
 * 现在都跟着界面语言走。中文那一边的结果由原有单测断言着（一条没改）。
 */
class LanguageSwitchTest {
    private val en = AppLanguage.EN_US
    private val day = 86_400_000L
    private val zone: ZoneId = ZoneId.systemDefault()

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    private fun at(year: Int, month: Int, day: Int, hour: Int, minute: Int): Long =
        ZonedDateTime.of(year, month, day, hour, minute, 0, 0, zone).toInstant().toEpochMilli()

    // ── 界面语言那一行的四句（设置 → 外观的确认框从这里取）────────────────────

    @Test
    fun `the engine restart strings exist in both languages`() {
        assertEquals("重启引擎？", Texts.LOCALE_RESTART_TITLE)
        assertEquals("重启引擎", Texts.LOCALE_RESTART_CONFIRM)
        assertEquals("设置里 CLI 和无线调试的提示由引擎给出，重启引擎后才会换成新语言。", Texts.LOCALE_ENGINE_HINT)
        assertEquals("界面已经换成新语言。设置里 CLI 和无线调试的提示要重启引擎后才会跟着变，重启会中断正在运行的任务。", Texts.LOCALE_RESTART_DESC)
        AppLanguage.current = en
        assertEquals("Restart the engine?", Texts.LOCALE_RESTART_TITLE)
        assertEquals("Restart engine", Texts.LOCALE_RESTART_CONFIRM)
    }

    // ── 数字、日期、相对时间：原来写死中文格式的地方 ──────────────────────────

    @Test
    fun `usage statistics format numbers and dates in English`() {
        AppLanguage.current = en
        assertEquals("124K", compactTokens(124_074.0))
        assertEquals("6.4B", compactNumber(6_485_666_234.0))
        assertEquals("Dec 4", dayLabel("2026-12-04"))
        assertEquals("Dec 4, 2026", fullDayLabel("2026-12-04"))
    }

    @Test
    fun `the composer toolbar formats tokens and reset times in English`() {
        AppLanguage.current = en
        assertEquals("12.3K", formatTokens(12_345))
        assertEquals("1M", formatTokens(1_000_000))
        val now = at(2026, 12, 4, 8, 0)
        // 当天只写时刻（和语言无关），不是当天写当前语言的月日。
        assertEquals("21:05", formatQuotaResetTime(at(2026, 12, 4, 21, 5), now))
        assertEquals("Jan 9", formatQuotaResetTime(at(2027, 1, 9, 21, 5), now))
    }

    @Test
    fun `task rows and project management say relative time in English`() {
        AppLanguage.current = en
        assertEquals("now", TaskPresentation.timeLabel(0, 30_000))
        assertEquals("5m", TaskPresentation.timeLabel(0, 5 * 60_000L))
        assertEquals("2d", TaskPresentation.timeLabel(0, 2 * day))
        val now = 1_800_000_000_000L
        assertEquals("5m ago", relativeTime(now, now - 5 * 60_000))
        assertEquals("2w ago", relativeTime(now, now - 15 * day))
        assertEquals("Never", relativeTime(now, null))
    }

    @Test
    fun `memory timestamps name the weekday in English`() {
        AppLanguage.current = en
        val nowMs = at(2026, 12, 4, 10, 0)
        assertEquals("Today 09:30", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 12, 4, 9, 30)))
        assertEquals("Tue 09:30", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 12, 1, 9, 30)))
        // 本周之前的写月日（英文的语言包是 11/29），跨年带年份。
        assertEquals("11/29 18:00", MemoryLogic.formatUpdatedAt(nowMs, at(2026, 11, 29, 18, 0)))
        assertEquals("2025/12/31 07:08", MemoryLogic.formatUpdatedAt(nowMs, at(2025, 12, 31, 7, 8)))
    }

    @Test
    fun `plan dates follow the language`() {
        AppLanguage.current = en
        val now = ZonedDateTime.of(2026, 12, 10, 0, 0, 0, 0, java.time.ZoneOffset.UTC)
        assertEquals("Renews Dec 19", subscriptionTimeLabel("2026-12-19T00:00:00.000Z", null, now))
        assertEquals("Expires Jan 19, 2027", subscriptionTimeLabel(null, "2027-01-19T02:00:00.000Z", now))
        val resetAt = Instant.ofEpochMilli(1_796_358_066_244L).atZone(zone)
        assertEquals(resetAt.format(DateTimeFormatter.ofPattern("MMM d", Locale.US)), quotaResetLabel(1_796_358_066_244L, "date", now = 1_796_358_066_244L - day))
    }

    // ── 单复数：原来 count == 1 选词条的地方 ──────────────────────────────────

    @Test
    fun `count messages use one and other in English`() {
        AppLanguage.current = en
        assertEquals("1 session", countMessage(1, Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT, Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT_ONE))
        assertEquals("2 sessions", countMessage(2, Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT, Zh.PROJECT_MANAGEMENT_SESSIONS_COUNT_ONE))
        assertEquals("1 project looks unused", countMessage(1, Zh.PROJECT_MANAGEMENT_SUGGESTION_TITLE, Zh.PROJECT_MANAGEMENT_SUGGESTION_TITLE_ONE))
        assertEquals("3 projects look unused", countMessage(3, Zh.PROJECT_MANAGEMENT_SUGGESTION_TITLE, Zh.PROJECT_MANAGEMENT_SUGGESTION_TITLE_ONE))
    }

    // ── 写死 zh-CN 的地方 ─────────────────────────────────────────────────────

    @Test
    fun `localized plugin fields follow the interface language`() {
        val both = jsonObj("zh-CN" to "中文", "en-US" to "English")
        assertEquals("中文", MentionSources.localizedText("base", both))
        assertEquals("智谱", templateLabel(jsonObj("templateNameMap" to jsonObj("zh-CN" to "智谱", "en-US" to "Z.ai"), "templateId" to "zai")))
        AppLanguage.current = en
        assertEquals("English", MentionSources.localizedText("base", both))
        // 精确匹配不上，退到同一语言的；再没有，用默认那份。
        assertEquals("British", MentionSources.localizedText("base", jsonObj("en-GB" to "British")))
        assertEquals("base", MentionSources.localizedText("base", jsonObj("ja-JP" to "日本語")))
        assertEquals("PDF", localizedText(jsonObj("en-US" to "PDF"), "base"))
        assertEquals("base", localizedText(jsonObj("zh-CN" to "PDF 文档"), "base"))
        assertEquals(listOf("One"), localizedList(jsonObj("examplePrompts" to listOf("Design one"), "examplePromptsI18n" to jsonObj("en-US" to listOf("One"))), "examplePrompts", "examplePromptsI18n"))
        assertEquals(listOf("Design one"), localizedList(jsonObj("examplePrompts" to listOf("Design one"), "examplePromptsI18n" to jsonObj("zh-CN" to listOf("给记账 App 设计"))), "examplePrompts", "examplePromptsI18n"))
        // 模板的名字：上游 templateNameMap 按语言分。
        assertEquals("Z.ai", templateLabel(jsonObj("templateNameMap" to jsonObj("zh-CN" to "智谱", "en-US" to "Z.ai"), "templateId" to "zai")))
    }

    @Test
    fun `the plugin page host context reports the interface language`() {
        assertEquals("zh-CN", pluginUiHostContext(false, 100, 200).str("locale"))
        AppLanguage.current = en
        assertEquals("en-US", pluginUiHostContext(false, 100, 200).str("locale"))
    }

    // ── 类加载时把文案存下来的地方 ───────────────────────────────────────────

    @Test
    fun `settings section titles group titles and plugin tabs follow the language`() {
        // 先在中文下读一次：改之前这些是写在枚举构造参数里的，读过一次之后就不再变。
        assertEquals("权限", SettingsSection.Permissions.title)
        assertEquals(ZhTable.SETTINGS_SYSTEM_TITLE, SettingsSection.General.title)
        assertEquals(ZhTable.SETTINGS_SIDEBAR_GROUP_BASICS, SettingsGroup.Basics.title)
        AppLanguage.current = en
        assertEquals("Permissions", SettingsSection.Permissions.title)
        assertEquals(EnTable.SETTINGS_SYSTEM_TITLE, SettingsSection.General.title)
        assertEquals("Basics", SettingsGroup.Basics.title)
        assertEquals(EnTable.SETTINGS_PLUGIN_TAB_SKILLS, PluginTab.Skills.label)
    }

    @Test
    fun `the dock the api formats and the preset families are read when used`() {
        fun dockLabels() = dockEntries().let { listOf(it[0].label, it[2].label) }
        assertEquals(listOf("新建任务", "插件市场"), dockLabels())
        assertEquals(ZhTable.SETTINGS_MODEL_PROVIDER_API_FORMAT_ANTHROPIC_MESSAGES, apiFormats().first().second)
        assertEquals(listOf("zai" to ZhTable.LOGIN_API_KEY_PROVIDER_ZAI, "bigmodel" to ZhTable.LOGIN_API_KEY_PROVIDER_BIGMODEL), presetFamilies())
        AppLanguage.current = en
        assertEquals(listOf("New task", "Plugin Marketplace"), dockLabels())
        assertEquals(EnTable.SETTINGS_MODEL_PROVIDER_API_FORMAT_ANTHROPIC_MESSAGES, apiFormats().first().second)
        assertEquals(listOf("zai" to EnTable.LOGIN_API_KEY_PROVIDER_ZAI, "bigmodel" to EnTable.LOGIN_API_KEY_PROVIDER_BIGMODEL), presetFamilies())
    }

    @Test
    fun `treemap labels and extension grant labels follow the language`() {
        assertEquals(ZhTable.TREEMAPPING_CHANGE_WRITTEN, FileChange.WRITTEN.label)
        AppLanguage.current = en
        assertEquals("Written", FileChange.WRITTEN.label)
        assertEquals("Deleted", FileChange.DELETED.label)
        val item = StorePluginItem(
            id = "a@${PluginStore.OFFICIAL_MARKETPLACE}", name = "a", marketplace = PluginStore.OFFICIAL_MARKETPLACE,
            installed = false, restorable = false, orphaned = false,
            listing = jsonObj("extensionSummary" to jsonObj("grants" to listOf("sessions.read", "notifications", "future.grant"))),
            summary = null, info = null, installedMeta = null,
        )
        assertEquals(listOf("Read sessions", "Send system notifications", "future.grant"), pluginExtensionNotice(item)!!.grants)
    }

    // ── 默认档的标记：按数据判断，不切显示名的后缀 ────────────────────────────

    @Test
    fun `the default cli mode is told by data and marked once`() {
        val necessary = CliStore.defaultModeOption(CliStore.MODE_NECESSARY)
        val heavy = CliStore.defaultModeOption(CliStore.MODE_HEAVY)
        assertTrue(necessary.isDefault)
        assertFalse(heavy.isDefault)
        // 档位名不带标记，显示名带、且只带一次。
        assertEquals("省着用", necessary.name)
        assertEquals("省着用（默认）", necessary.label)
        assertEquals("大活优先", heavy.label)
        assertEquals("省着用", cliModeShortName(necessary))
        assertEquals("已切到「省着用」。已经开着的任务可查工具列表，新建任务自动按新方式用。", CliStore.modeChangedNotice(necessary))
        assertEquals("已切到「大活优先」。已经开着的任务可查工具列表，新建任务自动按新方式用。", CliStore.modeChangedNotice(heavy))
    }

    @Test
    fun `a mode list sent as objects keeps a single default mark`() {
        // 对象形态里服务端给的 label 已经带着「（默认）」：解析时还原成档位名，显示名不再重复加。
        val objects = CliStore.parseList(
            """
            {
              "ok": true,
              "installed": [
                { "name": "python", "version": "3.13", "enabled": true, "mode": "heavy", "hasAuth": false, "homeBytes": 0, "installedBytes": 1,
                  "modes": [
                    { "id": "necessary", "label": "省着用（默认）", "shortDesc": "平时用内置 Python，做不了再找外置。" },
                    { "id": "heavy", "label": "大活优先", "shortDesc": "装包直接走外置。" }
                  ] }
              ],
              "available": []
            }
            """.trimIndent(),
        )
        val modes = objects.tools.single().modes
        assertEquals(listOf(true, false), modes.map { it.isDefault })
        assertEquals(listOf("省着用（默认）", "大活优先"), modes.map { it.label })
        assertEquals(listOf("省着用", "大活优先"), modes.map(::cliModeShortName))
        // 字符串形态照旧。
        val ids = CliStore.parseList("""{"ok":true,"installed":[{"name":"ffmpeg","version":"9.1","enabled":true,"mode":"necessary","modes":["necessary","heavy"],"hasAuth":false,"homeBytes":0,"installedBytes":1}],"available":[]}""")
        assertEquals(listOf("省着用（默认）", "大活优先"), ids.tools.single().modes.map { it.label })
    }

    // ── NAS 体检结论：按句子对回是哪一种，不拿界面文案做判断 ──────────────────

    @Test
    fun `the nas box verdict is mapped from the server sentence`() {
        assertEquals(NasBoxVerdict.OK, nasBoxVerdict("好"))
        assertEquals(NasBoxVerdict.MINOR, nasBoxVerdict("有小毛病"))
        assertEquals(NasBoxVerdict.RESET, nasBoxVerdict("需要重置"))
        assertEquals(NasBoxVerdict.REBUILD, nasBoxVerdict("需要重建盒子"))
        assertNull(nasBoxVerdict(null))
        assertNull(nasBoxVerdict(""))
        // 工具站以后加了新结论：认不出就是认不出，不乱归。
        assertNull(nasBoxVerdict("以后新加的结论"))
    }
}
