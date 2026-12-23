package com.tangzhuo.zcode.ui.panel

import java.util.Locale

/**
 * 终端预载底色与首屏 HTML 着色的纯逻辑（不依赖 Android，纯 JVM 单测直接测）。
 * 解决「浅色终端预载反色」：xterm 配色是浅色（#fafafa 底、#0a0a0a 字）时，WebView 预载底色和
 * 页面脚本执行前的 `body` / `#status` 背景不能先用深色 `#171717`，否则浅色主题会闪一块反相深底。
 */
internal data class TerminalPreloadColors(
    val backgroundArgb: Int,
    val foregroundArgb: Int,
    val backgroundHex: String,
    val foregroundHex: String,
    val statusForegroundHex: String,
)

internal fun parseTerminalHexColor(hex: String?): Int? {
    if (hex == null) return null
    val trimmed = hex.trim()
    if (!trimmed.startsWith("#")) return null
    val s = trimmed.substring(1)
    if (s.length != 6) return null
    val rgb = s.toLongOrNull(16) ?: return null
    return (0xFF000000L or rgb).toInt()
}

internal fun formatTerminalHexColor(argb: Int): String =
    String.format(Locale.ROOT, "#%06x", argb and 0xFFFFFF)

/**
 * 根据 xterm theme 表算出预载色：背景、前景优先取 theme["background"] / theme["foreground"]；
 * 状态条文字在浅底上用深字、深底上用浅字，保证 JS 加载完之前也读得清。
 */
internal fun terminalPreloadColors(theme: Map<String, String>, isDarkTheme: Boolean): TerminalPreloadColors {
    val bg = parseTerminalHexColor(theme["background"]) ?: if (isDarkTheme) 0xFF0A0A0A.toInt() else 0xFFFAFAFA.toInt()
    val fg = parseTerminalHexColor(theme["foreground"]) ?: if (isDarkTheme) 0xFFFAFAFA.toInt() else 0xFF0A0A0A.toInt()
    // 状态条文字色与页面/JS 热更新保持同一来源（xterm foreground），避免预载与热更新后文字色不一致。
    val statusFg = formatTerminalHexColor(fg)
    return TerminalPreloadColors(
        backgroundArgb = bg,
        foregroundArgb = fg,
        backgroundHex = formatTerminalHexColor(bg),
        foregroundHex = formatTerminalHexColor(fg),
        statusForegroundHex = statusFg,
    )
}

/**
 * 在给终端 HTML 时注入一段位置靠后的 `<style>` 覆盖首屏底色与状态条颜色：
 * 不改 asset 文件本身（保留资产哈希 / i18n 校验），不碰 banner / overlay 按钮配色，
 * 等脚本跑起来后 xterm 自己接管 canvas 与 body 背景。
 */
internal fun renderTerminalPreloadHtml(rawHtml: String, colors: TerminalPreloadColors): String {
    val style = buildString {
        append("<style id=\"zcode-preload-theme\">")
        append("html, body { background: ").append(colors.backgroundHex).append("; color: ").append(colors.foregroundHex).append("; }\n")
        append("#status { background: ").append(colors.backgroundHex).append("; color: ").append(colors.statusForegroundHex).append("; }\n")
        append("</style>\n")
    }
    val headEnd = rawHtml.indexOf("</head>")
    return if (headEnd >= 0) {
        rawHtml.substring(0, headEnd) + style + rawHtml.substring(headEnd)
    } else {
        style + rawHtml
    }
}

/** 终端一次完整启动配置（纯数据，供判定重载还是原地更新，不依赖 Android）。 */
internal data class TerminalLaunchSpec(
    val port: Int,
    val token: String,
    val cwd: String,
    val fontSize: Int,
    val fontFamily: String,
    val theme: Map<String, String>,
    val isDarkTheme: Boolean,
    val localeTag: String,
)

internal enum class TerminalConfigAction {
    /** 还没加载过页面：loadUrl 首次加载。 */
    INITIAL_LOAD,
    /** 连接身份（port/token）或工作目录 cwd、页面语言目录变了：必须 reload 让页面用新参数重建会话。 */
    RELOAD_CONNECTION,
    /** 只有配色/字体字号等外观变了：通过 window.ZcodeTerminalUpdate 原地更新，绝不 reload（避免网关 pty.kill）。 */
    UPDATE_IN_PLACE,
    /** 什么都没变：不加载也不执行 JS。 */
    NONE,
}

/**
 * 终端配置变化动作纯判定：浅深切换、主题配色、字体/字号都属于外观，一律原地 UPDATE_IN_PLACE；
 * 只有连接（port/token）、cwd 或决定 HTML 语言包的 localeTag 变化才 RELOAD_CONNECTION。
 */
internal fun terminalConfigAction(previous: TerminalLaunchSpec?, next: TerminalLaunchSpec, loaded: Boolean): TerminalConfigAction {
    if (!loaded || previous == null) return TerminalConfigAction.INITIAL_LOAD
    if (previous.port != next.port || previous.token != next.token || previous.cwd != next.cwd || previous.localeTag != next.localeTag) {
        return TerminalConfigAction.RELOAD_CONNECTION
    }
    val appearanceSame = previous.fontSize == next.fontSize &&
        previous.fontFamily.equals(next.fontFamily) &&
        previous.theme == next.theme &&
        previous.isDarkTheme == next.isDarkTheme
    return if (appearanceSame) TerminalConfigAction.NONE else TerminalConfigAction.UPDATE_IN_PLACE
}

internal fun quoteTerminalJsonString(text: String): String = buildString {
    append('"')
    for (char in text) when (char) {
        '"' -> append("\\\"")
        '\\' -> append("\\\\")
        '\n' -> append("\\n")
        '\r' -> append("\\r")
        '\t' -> append("\\t")
        else -> if (char < ' ') append(String.format(Locale.ROOT, "\\u%04x", char.code)) else append(char)
    }
    append('"')
}

/** 构造传给 Bridge.config() 与 window.ZcodeTerminalUpdate(json) 的完整 JSON 对象（同一来源保证两端配置一致）。 */
internal fun terminalConfigJson(spec: TerminalLaunchSpec): String = buildString {
    append("{\"port\":").append(spec.port)
    append(",\"token\":").append(quoteTerminalJsonString(spec.token))
    append(",\"cwd\":").append(quoteTerminalJsonString(spec.cwd))
    append(",\"fontSize\":").append(spec.fontSize)
    append(",\"fontFamily\":").append(quoteTerminalJsonString(spec.fontFamily))
    append(",\"theme\":{")
    spec.theme.entries.forEachIndexed { index, (key, value) ->
        if (index > 0) append(',')
        append(quoteTerminalJsonString(key)).append(':').append(quoteTerminalJsonString(value))
    }
    append("}}")
}
