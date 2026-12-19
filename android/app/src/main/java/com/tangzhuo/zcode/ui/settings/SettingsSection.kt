package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.uiText

/** 设置的分组（上游 `settings/settingsPageConfig.ts` 的 `SETTINGS_SECTION_GROUPS`）。 */
enum class SettingsGroup {
    Basics, AgentCapabilities, DataAndStats;

    val title: String
        get() = when (this) {
            Basics -> Zh.SETTINGS_SIDEBAR_GROUP_BASICS
            AgentCapabilities -> Zh.SETTINGS_SIDEBAR_GROUP_AGENT_CAPABILITIES
            DataAndStats -> Zh.SETTINGS_SIDEBAR_GROUP_DATA_AND_STATS
        }
}

/**
 * 设置的分区，先后和分组照上游 `settings/settingsPageConfig.ts`（也就是 Mac 版设置页左栏的顺序）。
 * 去掉的只有用户明确说不做的：电脑控制、远程设备、键盘快捷键、分享管理，以及依附于远程设备的「数据同步」
 * （它是把本机配置推送到 SSH / WSL / Docker 远端设备，见 `docs/01` 的功能取舍）。
 * 多出来一个 Mac 版没有的「权限」：安卓平台自己的，照涂鸦版 DSH 的「设置 → 权限设置」，所有带系统权限开关的项都放那里
 * （`docs/01` 第 9、38 条）。
 * 其余每一页都照 Mac 版做，只做手机版的布局适配；每一项都要后端真有、连得通才做（`docs/01` 第 36 条）。
 *
 * 分区的名字是 [title]，每次现取：词条按当前语言取值，写在构造参数里只会在类加载时取一次，切了语言就不变。
 */
enum class SettingsSection(val key: String, val group: SettingsGroup, val doodle: DoodleIcon) {
    General("general", SettingsGroup.Basics, DoodleIcon.SetGeneral),
    Appearance("appearance", SettingsGroup.Basics, DoodleIcon.SetAppearance),
    ModelProvider("modelProvider", SettingsGroup.Basics, DoodleIcon.SetModel),
    Browser("browser", SettingsGroup.Basics, DoodleIcon.SetBrowser),
    Permissions("permissions", SettingsGroup.Basics, DoodleIcon.SetPermissions),
    /** 密码箱（1.7.4，用户 2026-12-19 定）：放在「权限」右边那一格，同属「常规」这一组。 */
    Vault("vault", SettingsGroup.Basics, DoodleIcon.SetVault),

    Personalization("personalization", SettingsGroup.AgentCapabilities, DoodleIcon.SetPersonalization),
    AgentBehavior("agentBehavior", SettingsGroup.AgentCapabilities, DoodleIcon.SetBehavior),
    Memory("memory", SettingsGroup.AgentCapabilities, DoodleIcon.SetMemory),
    Subagents("subagents", SettingsGroup.AgentCapabilities, DoodleIcon.SetSubagents),
    Plugin("plugin", SettingsGroup.AgentCapabilities, DoodleIcon.SetPlugin),
    Mcp("mcp", SettingsGroup.AgentCapabilities, DoodleIcon.SetMcp),
    Skill("skill", SettingsGroup.AgentCapabilities, DoodleIcon.SetSkill),
    Commands("commands", SettingsGroup.AgentCapabilities, DoodleIcon.SetCommands),
    Hooks("hooks", SettingsGroup.AgentCapabilities, DoodleIcon.SetHooks),

    /** 终端（1.5.8，用户 2026-12-08 定：放在钩子后面）。默认关；进页面先自查这台手机能不能开。 */
    Terminal("terminal", SettingsGroup.AgentCapabilities, DoodleIcon.SetTerminal),

    /** NAS 辅助（1.5.8，用户 2026-12-08 定：只做局域网）。 */
    Nas("nas", SettingsGroup.AgentCapabilities, DoodleIcon.SetNas),

    Usage("usage", SettingsGroup.DataAndStats, DoodleIcon.SetUsage),
    Projects("projects", SettingsGroup.DataAndStats, DoodleIcon.SetProjects),
    Archives("archives", SettingsGroup.DataAndStats, DoodleIcon.SetArchives),

    /** 应用文档（安卓自有，用户 2026-12-08 提的）：管 App 自己的工作区里的文件。归在「数据与统计」，排在归档管理后面。 */
    Documents("documents", SettingsGroup.DataAndStats, DoodleIcon.SetDocuments),

    /**
     * CLI 工具（1.6.6，用户 2026-12-13 定）：已装的、能删。**装不在这里**——在对话里让模型装。
     * 图标是素材流水线生成的 `set-cli`（终端窗口加一把小扳手），与其余分区同一批。
     */
    Cli("cli", SettingsGroup.DataAndStats, DoodleIcon.SetCli);

    /** 分区的名字（「常规」「外观」……）。 */
    val title: String
        get() = when (this) {
            General -> Zh.SETTINGS_SYSTEM_TITLE
            Appearance -> Zh.SETTINGS_APPEARANCE_TITLE
            ModelProvider -> Zh.SETTINGS_MODEL_PROVIDER_TITLE
            Browser -> Zh.SETTINGS_BROWSER_TITLE
            Permissions -> Texts.PERMISSIONS
            Vault -> com.tangzhuo.zcode.ui.StringsSettings.VAULT_TITLE
            Personalization -> Zh.SETTINGS_PERSONALIZATION_TITLE
            AgentBehavior -> Zh.SETTINGS_AGENT_BEHAVIOR_TITLE
            Memory -> Zh.SETTINGS_MEMORY
            Subagents -> Zh.SETTINGS_SUBAGENTS_TITLE
            Plugin -> Zh.SETTINGS_PLUGINS_TITLE
            Mcp -> Zh.SETTINGS_MCP_TITLE
            Skill -> Zh.SETTINGS_SKILLS_TITLE
            Commands -> Zh.SETTINGS_COMMANDS_TITLE
            Hooks -> Zh.SETTINGS_HOOKS_TITLE
            Terminal -> Texts.SETTINGS_TERMINAL_TITLE
            Nas -> Texts.SETTINGS_NAS_TITLE
            Usage -> Zh.SETTINGS_USAGE_TITLE
            Projects -> Zh.PROJECT_MANAGEMENT_NAV
            Archives -> Zh.ARCHIVES_NAV
            Documents -> Texts.SETTINGS_DOCUMENTS_TITLE
            Cli -> "CLI"
        }

    /**
     * 设置页顶条上入口格子里的名字（1.6.9，`SettingsPage.kt` 的 `SettingsNav`）：格子只有 60 宽，英文的分区名放不下（"Project Management"、
     * "Archive management"），英文界面下换成 [navLabelEn] 的一个词；中文的分区名本来就短，还是 [title]。
     * 只管那一排格子——分区页的标题、面包屑、搜索里仍是 [title]。短名上游没有，不进 Zh.kt，就写在这里。
     */
    val navLabel: String
        get() = uiText(title, navLabelEn)

    /** 分区在入口格子里的英文短名，一个词。加了分区这里必须跟着给一个，不然 `when` 编不过。 */
    val navLabelEn: String
        get() = when (this) {
            General -> "General"
            Appearance -> "Appearance"
            ModelProvider -> "Models"
            Browser -> "Browser"
            Permissions -> "Permissions"
            Vault -> "Vault"
            Personalization -> "Profile"
            AgentBehavior -> "Behavior"
            Memory -> "Memory"
            Subagents -> "Subagents"
            Plugin -> "Plugins"
            Mcp -> "MCP"
            Skill -> "Skills"
            Commands -> "Commands"
            Hooks -> "Hooks"
            Terminal -> "Terminal"
            Nas -> "NAS"
            Usage -> "Usage"
            Projects -> "Projects"
            Archives -> "Archives"
            Documents -> "Docs"
            Cli -> "CLI"
        }

    companion object {
        /** 上游打开设置页落在上次看的分区，没有记录就是「常规」。认不出的值也回到「常规」。 */
        fun fromKey(key: String?): SettingsSection = entries.firstOrNull { it.key == key } ?: General
    }
}
