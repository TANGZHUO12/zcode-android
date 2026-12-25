package com.tangzhuo.zcode.ui

/**
 * 「涂鸦打工人」品牌文案（手写，不进生成式 Zh.kt）。
 *
 * 与 Texts / StringsChat / StringsSettings 一样分三段、常量名一一对应：
 * - BrandTextTable：中文表；
 * - BrandTextEn：英文表（品牌名「涂鸦打工人」在英文里也照写，与 res/values-en 的 app_name 一致）；
 * - BrandText：调用点入口，按 AppLanguage.current 取表。
 *
 * 刻意保留：登录页的 Z.AI、登录页页脚的上游版权归属（Zh.LOGIN_COPYRIGHT）、套餐里的「ZCode MCP」名称与说明、
 * 协议名 / MCP server ID / 技能内部目录与 name（那些在代码与存储里原样不动，界面展示走 [BrandDisplay] 映射）。
 */
object BrandTextTable {
    const val APP_NAME = "涂鸦打工人"

    // 登录 / 个人中心
    const val LOGIN_TITLE = "欢迎来到涂鸦打工人"
    const val LOGIN_DESCRIPTION = "登录 Z.AI，开始使用涂鸦打工人"
    const val LOGOUT_CONFIRM_TITLE = "断开连接并重启涂鸦打工人？"

    // 设置与权限说明（替代上游 Zh 里带 ZCode 的句子）
    const val INTERACTION_BEHAVIOR_DESCRIPTION = "在涂鸦打工人运行时将后续操作加入队列，或引导至下一轮工具调用后运行。"
    const val MCP_IMPORT_IMPORTING = "正在导入 MCP 服务器到涂鸦打工人"
    const val SKILLS_IMPORT_IMPORTING = "正在导入技能到涂鸦打工人"
    const val COMMANDS_IMPORT_IMPORTING = "正在导入命令到涂鸦打工人"
    const val MODEL_HELP_CONTEXT_WINDOW = "模型一次可处理的上下文容量，单位为 Token。涂鸦打工人会据此管理上下文。\n请勿超过模型的实际上限。"
    const val MODEL_HELP_FOLLOW_RECOMMENDED = "根据模型 ID、Base URL 和 API 格式，为您智能匹配推荐配置。涂鸦打工人会持续更新推荐配置，并自动同步给您。\n如果手动修改某项配置，该项将转为手动管理，不再跟随推荐更新；其他配置仍由智能配置管理。"
    const val PLUGIN_REQUIRES_UPDATE = "需要更新涂鸦打工人"
    const val PLUGIN_INCOMPATIBLE_HINT = "这个插件需要更新版本的涂鸦打工人。更新涂鸦打工人后再安装。"
    const val PLUGIN_EXTENSION_DESC = "启用后，插件的扩展代码在涂鸦打工人里常驻运行。"

    // 工作流页的提示
    const val WORKFLOW_HUB_EMPTY_HINT = "在对话里让涂鸦打工人设计工作流，跑通之后再让它保存到项目里。未打开的项目不会出现在这里。"
    const val WORKFLOW_WHEN_TO_USE_HELP = "给涂鸦打工人的路由提示：什么场景该选这个工作流。"
    const val WORKFLOW_SCRIPT_NOTE = "脚本只读。要改脚本，在对话里让涂鸦打工人修订后另存一版。"

    // 内置技能与内置 MCP 的界面展示名（内部 name / server ID 不改，只换屏幕上的字）
    const val SKILL_NAME_GUIDE = "涂鸦打工人使用引导"
    const val MCP_NAME_BROWSER = "内置浏览器"
    const val MCP_NAME_DOCUMENTS = "文档"
    const val MCP_NAME_PYTHON = "Python"
    const val MCP_NAME_ADBW = "无线调试"
    const val MCP_NAME_CLI = "命令行工具"
    const val MCP_NAME_MEDIA = "媒体"
    const val MCP_NAME_VAULT = "密码箱"
    const val MCP_NAME_GDB = "GDB 调试"
    const val MCP_NAME_PDB = "PDB 调试"
    const val MCP_NAME_JDB = "JDB 调试"
    const val MCP_NAME_JS = "JS 调试"
    const val MCP_NAME_GIT = "版本管理"
}

object BrandTextEn {
    const val APP_NAME = "涂鸦打工人"

    const val LOGIN_TITLE = "Welcome to 涂鸦打工人"
    const val LOGIN_DESCRIPTION = "Log in to Z.AI to start using 涂鸦打工人"
    const val LOGOUT_CONFIRM_TITLE = "Disconnect and restart 涂鸦打工人?"

    const val INTERACTION_BEHAVIOR_DESCRIPTION = "While 涂鸦打工人 is running, add follow-up actions to the queue or guide them to run after the next tool call."
    const val MCP_IMPORT_IMPORTING = "Importing MCP servers into 涂鸦打工人"
    const val SKILLS_IMPORT_IMPORTING = "Importing skills into 涂鸦打工人"
    const val COMMANDS_IMPORT_IMPORTING = "Importing commands into 涂鸦打工人"
    const val MODEL_HELP_CONTEXT_WINDOW = "The context capacity the model can process at once, in tokens. 涂鸦打工人 uses this to manage context.\nDo not exceed the model's actual limit."
    const val MODEL_HELP_FOLLOW_RECOMMENDED = "Matches recommended configuration using the model ID, Base URL, and API format. 涂鸦打工人 continually updates recommendations and automatically syncs them to you.\nWhen you manually change a setting, that setting becomes manually managed and stops following recommendation updates; other settings remain managed by smart configuration."
    const val PLUGIN_REQUIRES_UPDATE = "Requires newer 涂鸦打工人"
    const val PLUGIN_INCOMPATIBLE_HINT = "This plugin needs a newer version of 涂鸦打工人. Update 涂鸦打工人, then install it."
    const val PLUGIN_EXTENSION_DESC = "When enabled, the plugin's extension code keeps running inside 涂鸦打工人."

    const val WORKFLOW_HUB_EMPTY_HINT = "Design a workflow with 涂鸦打工人 in chat, then have it save the workflow to a project once it works. Projects that aren't open don't appear here."
    const val WORKFLOW_WHEN_TO_USE_HELP = "A routing hint for 涂鸦打工人: when this workflow is the right pick."
    const val WORKFLOW_SCRIPT_NOTE = "The script is read-only. To change it, revise it with 涂鸦打工人 in chat and save a new version."

    const val SKILL_NAME_GUIDE = "涂鸦打工人 Guide"
    const val MCP_NAME_BROWSER = "Built-in browser"
    const val MCP_NAME_DOCUMENTS = "Documents"
    const val MCP_NAME_PYTHON = "Python"
    const val MCP_NAME_ADBW = "Wireless debugging"
    const val MCP_NAME_CLI = "CLI tools"
    const val MCP_NAME_MEDIA = "Media"
    const val MCP_NAME_VAULT = "Password vault"
    const val MCP_NAME_GDB = "GDB debugging"
    const val MCP_NAME_PDB = "PDB debugging"
    const val MCP_NAME_JDB = "JDB debugging"
    const val MCP_NAME_JS = "JS debugging"
    const val MCP_NAME_GIT = "Version control"
}

object BrandText {
    val APP_NAME get() = uiText(BrandTextTable.APP_NAME, BrandTextEn.APP_NAME)
    val LOGIN_TITLE get() = uiText(BrandTextTable.LOGIN_TITLE, BrandTextEn.LOGIN_TITLE)
    val LOGIN_DESCRIPTION get() = uiText(BrandTextTable.LOGIN_DESCRIPTION, BrandTextEn.LOGIN_DESCRIPTION)
    val LOGOUT_CONFIRM_TITLE get() = uiText(BrandTextTable.LOGOUT_CONFIRM_TITLE, BrandTextEn.LOGOUT_CONFIRM_TITLE)
    val INTERACTION_BEHAVIOR_DESCRIPTION get() = uiText(BrandTextTable.INTERACTION_BEHAVIOR_DESCRIPTION, BrandTextEn.INTERACTION_BEHAVIOR_DESCRIPTION)
    val MCP_IMPORT_IMPORTING get() = uiText(BrandTextTable.MCP_IMPORT_IMPORTING, BrandTextEn.MCP_IMPORT_IMPORTING)
    val SKILLS_IMPORT_IMPORTING get() = uiText(BrandTextTable.SKILLS_IMPORT_IMPORTING, BrandTextEn.SKILLS_IMPORT_IMPORTING)
    val COMMANDS_IMPORT_IMPORTING get() = uiText(BrandTextTable.COMMANDS_IMPORT_IMPORTING, BrandTextEn.COMMANDS_IMPORT_IMPORTING)
    val MODEL_HELP_CONTEXT_WINDOW get() = uiText(BrandTextTable.MODEL_HELP_CONTEXT_WINDOW, BrandTextEn.MODEL_HELP_CONTEXT_WINDOW)
    val MODEL_HELP_FOLLOW_RECOMMENDED get() = uiText(BrandTextTable.MODEL_HELP_FOLLOW_RECOMMENDED, BrandTextEn.MODEL_HELP_FOLLOW_RECOMMENDED)
    val PLUGIN_REQUIRES_UPDATE get() = uiText(BrandTextTable.PLUGIN_REQUIRES_UPDATE, BrandTextEn.PLUGIN_REQUIRES_UPDATE)
    val PLUGIN_INCOMPATIBLE_HINT get() = uiText(BrandTextTable.PLUGIN_INCOMPATIBLE_HINT, BrandTextEn.PLUGIN_INCOMPATIBLE_HINT)
    val PLUGIN_EXTENSION_DESC get() = uiText(BrandTextTable.PLUGIN_EXTENSION_DESC, BrandTextEn.PLUGIN_EXTENSION_DESC)
    val WORKFLOW_HUB_EMPTY_HINT get() = uiText(BrandTextTable.WORKFLOW_HUB_EMPTY_HINT, BrandTextEn.WORKFLOW_HUB_EMPTY_HINT)
    val WORKFLOW_WHEN_TO_USE_HELP get() = uiText(BrandTextTable.WORKFLOW_WHEN_TO_USE_HELP, BrandTextEn.WORKFLOW_WHEN_TO_USE_HELP)
    val WORKFLOW_SCRIPT_NOTE get() = uiText(BrandTextTable.WORKFLOW_SCRIPT_NOTE, BrandTextEn.WORKFLOW_SCRIPT_NOTE)
    val SKILL_NAME_GUIDE get() = uiText(BrandTextTable.SKILL_NAME_GUIDE, BrandTextEn.SKILL_NAME_GUIDE)
    val MCP_NAME_BROWSER get() = uiText(BrandTextTable.MCP_NAME_BROWSER, BrandTextEn.MCP_NAME_BROWSER)
    val MCP_NAME_DOCUMENTS get() = uiText(BrandTextTable.MCP_NAME_DOCUMENTS, BrandTextEn.MCP_NAME_DOCUMENTS)
    val MCP_NAME_PYTHON get() = uiText(BrandTextTable.MCP_NAME_PYTHON, BrandTextEn.MCP_NAME_PYTHON)
    val MCP_NAME_ADBW get() = uiText(BrandTextTable.MCP_NAME_ADBW, BrandTextEn.MCP_NAME_ADBW)
    val MCP_NAME_CLI get() = uiText(BrandTextTable.MCP_NAME_CLI, BrandTextEn.MCP_NAME_CLI)
    val MCP_NAME_MEDIA get() = uiText(BrandTextTable.MCP_NAME_MEDIA, BrandTextEn.MCP_NAME_MEDIA)
    val MCP_NAME_VAULT get() = uiText(BrandTextTable.MCP_NAME_VAULT, BrandTextEn.MCP_NAME_VAULT)
    val MCP_NAME_GDB get() = uiText(BrandTextTable.MCP_NAME_GDB, BrandTextEn.MCP_NAME_GDB)
    val MCP_NAME_PDB get() = uiText(BrandTextTable.MCP_NAME_PDB, BrandTextEn.MCP_NAME_PDB)
    val MCP_NAME_JDB get() = uiText(BrandTextTable.MCP_NAME_JDB, BrandTextEn.MCP_NAME_JDB)
    val MCP_NAME_JS get() = uiText(BrandTextTable.MCP_NAME_JS, BrandTextEn.MCP_NAME_JS)
    val MCP_NAME_GIT get() = uiText(BrandTextTable.MCP_NAME_GIT, BrandTextEn.MCP_NAME_GIT)
}
