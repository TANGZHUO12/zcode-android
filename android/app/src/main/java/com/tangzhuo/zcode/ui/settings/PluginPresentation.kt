package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strOrNull
import com.tangzhuo.zcode.data.sub
import kotlinx.serialization.json.JsonObject

/** 只做中文，所以多语言的字段一律取中文，取不到再退回默认那份。 */
private const val LOCALE = "zh-CN"

/**
 * 多语言字段（上游 resolveLocalizedText）：[i18n] 里先找完整匹配的，再找同一语言的；都没有用 [base]。
 * 文字是空的也算没有。
 */
fun localizedText(i18n: JsonObject?, base: String?): String? {
    i18n?.str(LOCALE)?.takeIf { it.isNotEmpty() }?.let { return it }
    val sameLanguage = i18n?.entries?.firstOrNull { it.key.startsWith("zh") }?.value?.strOrNull()?.takeIf { it.isNotEmpty() }
    if (sameLanguage != null) return sameLanguage
    return base?.takeIf { it.isNotEmpty() }
}

/** 把插件的标识写成名字（上游 formatCanonicalPluginName）：`zcode-mcp-server` → `ZCode MCP Server`。 */
fun canonicalPluginName(name: String): String =
    name.trim().split(Regex("[-_]+")).filter(String::isNotEmpty).joinToString(" ") { part ->
        when (part.lowercase()) {
            "aws" -> "AWS"
            "mcp" -> "MCP"
            "zcode" -> "ZCode"
            else -> part.replaceFirstChar { it.uppercase() }
        }
    }

/**
 * 插件在界面上显示的名字（上游 resolvePluginDisplayName）：只认市场目录里和它的完整 ID 对得上的那一条；
 * 没有就把标识写成名字。目录来自插件总览（可装的 + 已装的）。
 */
fun pluginDisplayName(pluginId: String, name: String, overview: JsonObject?): String {
    val listing = overview?.let { it.objects("availablePlugins") + it.objects("installedPlugins") }
        ?.firstOrNull { it.str("id") == pluginId }
        ?.sub("listing")
    return localizedText(listing?.sub("displayNameI18n"), listing?.str("displayName")) ?: canonicalPluginName(name)
}
