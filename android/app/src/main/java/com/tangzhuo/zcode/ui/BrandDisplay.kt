package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.str
import kotlinx.serialization.json.JsonObject

/**
 * 用户可见名称的界面展示映射（纯 Kotlin，无 Compose 依赖，方便单测）。
 *
 * 只改「屏幕上显示的那串字」，绝不改传给引擎/存储/命令的值：
 * - 内置技能目录与 `name`（如 `涂鸦zcode使用引导`、`zcode-browser`）在磁盘、协议、Skill 工具参数、
 *   提及链接 `[$name](path)` 里全部保持原名；列表、详情标题、面板 label 通过 [skillDisplayName] 换展示名。
 * - 内置 MCP server ID（如 `zcode_browser`、`zcode_documents`）在配置、开关、删除、信任、MCP 工具名
 *   `mcp__<server>__<tool>` 里全部保持原 ID；MCP 列表行、确认弹窗标题通过 [mcpDisplayName] 换展示名。
 * - [polishDescription] 只替换 App 自己的旧品牌写法「涂鸦zcode / 涂鸦ZCode」，绝不替换上游归属或协议名里的 `ZCode`、
 *   也不碰 `Z.AI` 或 `ZCode MCP` 套餐名。不要把路径传给它。
 */
object BrandDisplay {

    fun skillDisplayName(name: String?): String = when (name) {
        "涂鸦zcode使用引导" -> BrandText.SKILL_NAME_GUIDE
        "zcode-browser" -> BrandText.MCP_NAME_BROWSER
        else -> name.orEmpty()
    }

    fun skillDisplayName(skill: JsonObject): String = skillDisplayName(skill.str("name"))

    /** 内置 MCP server ID → 界面友好名称；非内置（用户自己配的第三方 MCP）原样显示。 */
    fun mcpDisplayName(serverId: String?): String = when (serverId) {
        "zcode_browser" -> BrandText.MCP_NAME_BROWSER
        "zcode_documents" -> BrandText.MCP_NAME_DOCUMENTS
        "zcode_python" -> BrandText.MCP_NAME_PYTHON
        "zcode_adbw" -> BrandText.MCP_NAME_ADBW
        "zcode_cli" -> BrandText.MCP_NAME_CLI
        "zcode_media" -> BrandText.MCP_NAME_MEDIA
        "zcode_vault" -> BrandText.MCP_NAME_VAULT
        "zcode_gdb" -> BrandText.MCP_NAME_GDB
        "zcode_pdb" -> BrandText.MCP_NAME_PDB
        "zcode_jdb" -> BrandText.MCP_NAME_JDB
        "zcode_js" -> BrandText.MCP_NAME_JS
        "zcode_git" -> BrandText.MCP_NAME_GIT // 1.6.1 及之前的退役条目，老会话里仍能按友好名显示
        else -> serverId.orEmpty()
    }

    fun mcpDisplayName(record: JsonObject): String = mcpDisplayName(record.str("name"))

    /**
     * FileSummary 撤销预检说明：只把英文版开头的 `ZCode` 换成当前品牌名（[BrandText.APP_NAME]），
     * 中文版原文一字不动（不改 Zh / 中文表）。纯函数便于单测。
     */
    fun isEnglishUi(): Boolean = AppLanguage.current == AppLanguage.EN_US

    fun fileSummaryRewindDialogDescription(zhText: String, enText: String, english: Boolean, brandName: String): String =
        if (english) enText.replace("ZCode", brandName) else zhText

    /** 描述文本里的 App 旧品牌写法换成新品牌；上游 ZCode 归属/协议名与 Z.AI 不动。 */
    fun polishDescription(text: String?): String? =
        text?.replace("涂鸦zcode", BrandText.APP_NAME)?.replace("涂鸦ZCode", BrandText.APP_NAME)
}
