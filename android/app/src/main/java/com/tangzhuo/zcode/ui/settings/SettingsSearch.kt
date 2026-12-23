package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh

/**
 * 设置搜索的纯逻辑（上游 `settings-search/SettingsSearch.tsx`、`settingsNavigationSearch.ts`）。
 */

/** 可以被搜到的一条：一个分区本身，或者分区里的一项设置。 */
data class SettingsSearchEntry(
    val section: SettingsSection,
    /** 分区里那一项的名字；分区本身是 null。 */
    val item: String?,
    val label: String,
    val description: String? = null,
)

/** 搜索索引：每个分区自己一条，后面跟着分区里的设置项（各页做完后往 [settingsSearchItems] 里加）。 */
fun settingsSearchIndex(): List<SettingsSearchEntry> = SettingsSection.entries.flatMap { section ->
    listOf(SettingsSearchEntry(section, item = null, label = section.title)) + settingsSearchItems().filter { it.section == section }
}

/**
 * 各分区里可以被搜到的设置项（上游 `settings-search/settingsSearchIndex.ts`），只列已经做了的页。
 * [label] 是设置行的名字，[description] 是它的说明；名字和说明都能匹配。
 * 每次调用现取文案（Zh 的词条按当前语言取值）：索引是打开搜索时现查的，切了语言下回搜索就是新文案，
 * 所以这里必须是函数、不能存成顶层的表。
 */
private fun settingsSearchItems(): List<SettingsSearchEntry> = listOf(
    SettingsSearchEntry(SettingsSection.Appearance, "settings.themeMode", Zh.SETTINGS_THEME_MODE, Zh.SETTINGS_THEME_MODE_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Appearance, "settings.artStyle", StringsSettings.APPEARANCE_ART_STYLE, StringsSettings.APPEARANCE_ART_STYLE_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Appearance, "settings.uiFontSize", Zh.SETTINGS_UI_FONT_SIZE, Zh.SETTINGS_UI_FONT_SIZE_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Appearance, "settings.uiFont", Texts.SETTINGS_UI_FONT, Texts.SETTINGS_UI_FONT_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Appearance, "settings.locale", Zh.SETTINGS_LOCALE, Zh.SETTINGS_LOCALE_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Appearance, "settings.lightTheme", Zh.SETTINGS_LIGHT_THEME, Zh.SETTINGS_LIGHT_THEME_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Appearance, "settings.darkTheme", Zh.SETTINGS_DARK_THEME, Zh.SETTINGS_DARK_THEME_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Appearance, "settings.wrapLongLines", Zh.SETTINGS_WRAP_LONG_LINES, Zh.SETTINGS_WRAP_LONG_LINES_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Appearance, "settings.fontSize", Zh.SETTINGS_FONT_SIZE, Zh.SETTINGS_FONT_SIZE_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.General, "settings.httpProxy", Zh.SETTINGS_HTTP_PROXY, Zh.SETTINGS_HTTP_PROXY_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.General, "settings.httpProxyNoProxy", Zh.SETTINGS_HTTP_PROXY_NO_PROXY, Zh.SETTINGS_HTTP_PROXY_NO_PROXY_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.General, "settings.httpProxyCaCertPath", Zh.SETTINGS_HTTP_PROXY_CA_CERT_PATH, Zh.SETTINGS_HTTP_PROXY_CA_CERT_PATH_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Permissions, "settings.notification", Zh.SETTINGS_NOTIFICATION, Zh.SETTINGS_NOTIFICATION_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Permissions, "settings.notificationSound", Zh.SETTINGS_NOTIFICATION_SOUND, Zh.SETTINGS_NOTIFICATION_SOUND_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Permissions, "permissions.files", Texts.PERMISSION_FILES, Texts.PERMISSION_FILES_DESC),
    SettingsSearchEntry(SettingsSection.Permissions, "permissions.battery", Texts.PERMISSION_BATTERY, Texts.PERMISSION_BATTERY_DESC),
    // 「行为与工具」10 项（上游索引里还有「回复语言」，我们不做这一项）；「记忆」1 项。个性化页只有编辑器，上游索引里没有它。
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.toolSearch", Zh.SETTINGS_TOOL_SEARCH, Zh.SETTINGS_TOOL_SEARCH_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.nativeSearchEnhancements", Zh.SETTINGS_NATIVE_SEARCH_ENHANCEMENTS, Zh.SETTINGS_NATIVE_SEARCH_ENHANCEMENTS_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.totalTokensReminder", Zh.SETTINGS_TOTAL_TOKENS_REMINDER, Zh.SETTINGS_TOTAL_TOKENS_REMINDER_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.agentAlwaysBackground", Zh.SETTINGS_AGENT_ALWAYS_BACKGROUND, Zh.SETTINGS_AGENT_ALWAYS_BACKGROUND_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.zcodeInteractionBehavior", Zh.SETTINGS_ZCODE_INTERACTION_BEHAVIOR, BrandText.INTERACTION_BEHAVIOR_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.askUserQuestionAutoResolution", Zh.SETTINGS_ASK_USER_QUESTION_AUTO_RESOLUTION, Zh.SETTINGS_ASK_USER_QUESTION_AUTO_RESOLUTION_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.pluginAutoRecommendation", Zh.SETTINGS_PLUGIN_AUTO_RECOMMENDATION, Zh.SETTINGS_PLUGIN_AUTO_RECOMMENDATION_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.dynamicWorkflow", Zh.SETTINGS_DYNAMIC_WORKFLOW, Zh.SETTINGS_DYNAMIC_WORKFLOW_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.modelIoFullRetention", Zh.SETTINGS_MODEL_IO_FULL_RETENTION, Zh.SETTINGS_MODEL_IO_FULL_RETENTION_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.messageStreamShowReasoning", Zh.SETTINGS_MESSAGE_STREAM_SHOW_REASONING, Zh.SETTINGS_MESSAGE_STREAM_SHOW_REASONING_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.AgentBehavior, "settings.messageStreamShowTodos", Zh.SETTINGS_MESSAGE_STREAM_SHOW_TODOS, Zh.SETTINGS_MESSAGE_STREAM_SHOW_TODOS_DESCRIPTION),
    SettingsSearchEntry(SettingsSection.Memory, "settings.memory.workspaceMemory", Zh.SETTINGS_MEMORY_WORKSPACE_MEMORY, Zh.SETTINGS_MEMORY_DESCRIPTION),
)

/** 规范化（上游 normalizeSearchText）：NFKC、小写、去掉所有空白。 */
fun normalizeSearchText(text: String): String = java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFKC).lowercase().filterNot { it.isWhitespace() }

/**
 * 名称匹配是「按顺序的子序列」（上游 matchesSettingsNavigation）：关键词的每个字符按先后出现在名称里就算命中。
 * 两边都先规范化；空关键词全都命中。
 */
fun matchesSubsequence(query: String, key: String): Boolean {
    val keyword = normalizeSearchText(query)
    if (keyword.isEmpty()) return true
    val target = normalizeSearchText(key)
    var offset = 0
    for (character in keyword) {
        val index = target.indexOf(character, offset)
        if (index < 0) return false
        offset = index + 1
    }
    return true
}

/**
 * 搜索：名称命中、或者说明里包含关键词的条目；名称命中的排前面，组内保持索引里的先后。
 * 说明比较长，只做片段匹配（顺序字符在整段说明里会命中大量无关的结果）。
 */
fun searchSettings(query: String, entries: List<SettingsSearchEntry> = settingsSearchIndex()): List<SettingsSearchEntry> {
    val keyword = normalizeSearchText(query)
    return entries
        .mapNotNull { entry ->
            val byName = matchesSubsequence(keyword, normalizeSearchText(entry.label))
            val byDescription = keyword.isNotEmpty() && entry.description?.let { normalizeSearchText(it).contains(keyword) } == true
            if (byName || byDescription) entry to (if (byName) 0 else 1) else null
        }
        .sortedBy { it.second }
        .map { it.first }
}
