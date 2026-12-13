package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.icons.DoodleIcon

/** 设置的分组（上游 `settings/settingsPageConfig.ts` 的 `SETTINGS_SECTION_GROUPS`）。 */
enum class SettingsGroup(val title: String) {
    Basics(Zh.SETTINGS_SIDEBAR_GROUP_BASICS),
    AgentCapabilities(Zh.SETTINGS_SIDEBAR_GROUP_AGENT_CAPABILITIES),
    DataAndStats(Zh.SETTINGS_SIDEBAR_GROUP_DATA_AND_STATS),
}

/**
 * 设置的分区，先后和分组照上游 `settings/settingsPageConfig.ts`（也就是 Mac 版设置页左栏的顺序）。
 * 去掉的只有用户明确说不做的：电脑控制、远程设备、键盘快捷键、分享管理，以及依附于远程设备的「数据同步」
 * （它是把本机配置推送到 SSH / WSL / Docker 远端设备，见 `docs/01` 的功能取舍）。
 * 多出来一个 Mac 版没有的「权限」：安卓平台自己的，照涂鸦版 DSH 的「设置 → 权限设置」，所有带系统权限开关的项都放那里
 * （`docs/01` 第 9、38 条）。
 * 其余每一页都照 Mac 版做，只做手机版的布局适配；每一项都要后端真有、连得通才做（`docs/01` 第 36 条）。
 */
enum class SettingsSection(val key: String, val group: SettingsGroup, val title: String, val doodle: DoodleIcon) {
    General("general", SettingsGroup.Basics, Zh.SETTINGS_SYSTEM_TITLE, DoodleIcon.SetGeneral),
    Appearance("appearance", SettingsGroup.Basics, Zh.SETTINGS_APPEARANCE_TITLE, DoodleIcon.SetAppearance),
    ModelProvider("modelProvider", SettingsGroup.Basics, Zh.SETTINGS_MODEL_PROVIDER_TITLE, DoodleIcon.SetModel),
    Browser("browser", SettingsGroup.Basics, Zh.SETTINGS_BROWSER_TITLE, DoodleIcon.SetBrowser),
    Permissions("permissions", SettingsGroup.Basics, Texts.PERMISSIONS, DoodleIcon.SetPermissions),

    Personalization("personalization", SettingsGroup.AgentCapabilities, Zh.SETTINGS_PERSONALIZATION_TITLE, DoodleIcon.SetPersonalization),
    AgentBehavior("agentBehavior", SettingsGroup.AgentCapabilities, Zh.SETTINGS_AGENT_BEHAVIOR_TITLE, DoodleIcon.SetBehavior),
    Memory("memory", SettingsGroup.AgentCapabilities, Zh.SETTINGS_MEMORY, DoodleIcon.SetMemory),
    Subagents("subagents", SettingsGroup.AgentCapabilities, Zh.SETTINGS_SUBAGENTS_TITLE, DoodleIcon.SetSubagents),
    Plugin("plugin", SettingsGroup.AgentCapabilities, Zh.SETTINGS_PLUGINS_TITLE, DoodleIcon.SetPlugin),
    Mcp("mcp", SettingsGroup.AgentCapabilities, Zh.SETTINGS_MCP_TITLE, DoodleIcon.SetMcp),
    Skill("skill", SettingsGroup.AgentCapabilities, Zh.SETTINGS_SKILLS_TITLE, DoodleIcon.SetSkill),
    Commands("commands", SettingsGroup.AgentCapabilities, Zh.SETTINGS_COMMANDS_TITLE, DoodleIcon.SetCommands),
    Hooks("hooks", SettingsGroup.AgentCapabilities, Zh.SETTINGS_HOOKS_TITLE, DoodleIcon.SetHooks),

    /** 终端（1.5.8，用户 2026-12-08 定：放在钩子后面）。默认关；进页面先自查这台手机能不能开。 */
    Terminal("terminal", SettingsGroup.AgentCapabilities, Texts.SETTINGS_TERMINAL_TITLE, DoodleIcon.SetTerminal),

    /** NAS 辅助（1.5.8，用户 2026-12-08 定：只做局域网）。 */
    Nas("nas", SettingsGroup.AgentCapabilities, Texts.SETTINGS_NAS_TITLE, DoodleIcon.SetNas),

    Usage("usage", SettingsGroup.DataAndStats, Zh.SETTINGS_USAGE_TITLE, DoodleIcon.SetUsage),
    Projects("projects", SettingsGroup.DataAndStats, Zh.PROJECT_MANAGEMENT_NAV, DoodleIcon.SetProjects),
    Archives("archives", SettingsGroup.DataAndStats, Zh.ARCHIVES_NAV, DoodleIcon.SetArchives),

    /** 应用文档（安卓自有，用户 2026-12-08 提的）：管 App 自己的工作区里的文件。归在「数据与统计」，排在归档管理后面。 */
    Documents("documents", SettingsGroup.DataAndStats, Texts.SETTINGS_DOCUMENTS_TITLE, DoodleIcon.SetDocuments),

    /**
     * CLI 工具（1.6.6，用户 2026-12-13 定）：已装的、能删。**装不在这里**——在对话里让模型装。
     * 图标是素材流水线生成的 `set-cli`（终端窗口加一把小扳手），与其余分区同一批。
     */
    Cli("cli", SettingsGroup.DataAndStats, "CLI", DoodleIcon.SetCli);

    companion object {
        /** 上游打开设置页落在上次看的分区，没有记录就是「常规」。认不出的值也回到「常规」。 */
        fun fromKey(key: String?): SettingsSection = entries.firstOrNull { it.key == key } ?: General
    }
}
