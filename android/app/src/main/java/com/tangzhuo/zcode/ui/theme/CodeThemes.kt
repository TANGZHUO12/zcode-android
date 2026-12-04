package com.tangzhuo.zcode.ui.theme

// 由 tools/gen-code-themes.mjs 从 shiki 的主题数据生成，不要手改；要换主题就改脚本顶部的清单再重新生成。

import dev.snipme.highlights.model.SyntaxTheme

/**
 * ZCode 的十套代码主题，颜色取自 shiki 的同名主题（上游  CODE_PREVIEW_THEME_OPTIONS ）。
 * 渲染库只分九种语法类别，每个类别的颜色是按几个代表性的 TextMate scope 从主题规则里取的。
 */
object CodeThemes {
    private val themes: Map<String, SyntaxTheme> = mapOf(
        "github-light" to SyntaxTheme(
            key = "github-light",
            code = 0xFF24292E.toInt(),
            keyword = 0xFFD73A49.toInt(),
            string = 0xFF032F62.toInt(),
            literal = 0xFF005CC5.toInt(),
            comment = 0xFF6A737D.toInt(),
            multilineComment = 0xFF6A737D.toInt(),
            metadata = 0xFF6F42C1.toInt(),
            punctuation = 0xFFD73A49.toInt(),
            mark = 0xFF22863A.toInt(),
        ),
        "github-dark" to SyntaxTheme(
            key = "github-dark",
            code = 0xFFE1E4E8.toInt(),
            keyword = 0xFFF97583.toInt(),
            string = 0xFF9ECBFF.toInt(),
            literal = 0xFF79B8FF.toInt(),
            comment = 0xFF6A737D.toInt(),
            multilineComment = 0xFF6A737D.toInt(),
            metadata = 0xFFB392F0.toInt(),
            punctuation = 0xFFF97583.toInt(),
            mark = 0xFF85E89D.toInt(),
        ),
        "vitesse-light" to SyntaxTheme(
            key = "vitesse-light",
            code = 0xFF393A34.toInt(),
            keyword = 0xFF1E754F.toInt(),
            string = 0xFFB56959.toInt(),
            literal = 0xFF2F798A.toInt(),
            comment = 0xFFA0ADA0.toInt(),
            multilineComment = 0xFFA0ADA0.toInt(),
            metadata = 0xFF59873A.toInt(),
            punctuation = 0xFF999999.toInt(),
            mark = 0xFF1E754F.toInt(),
        ),
        "vitesse-dark" to SyntaxTheme(
            key = "vitesse-dark",
            code = 0xFFDBD7CA.toInt(),
            keyword = 0xFF4D9375.toInt(),
            string = 0xFFC98A7D.toInt(),
            literal = 0xFF4C9A91.toInt(),
            comment = 0xFF758575.toInt(),
            multilineComment = 0xFF758575.toInt(),
            metadata = 0xFF80A665.toInt(),
            punctuation = 0xFF666666.toInt(),
            mark = 0xFF4D9375.toInt(),
        ),
        "min-light" to SyntaxTheme(
            key = "min-light",
            code = 0xFF212121.toInt(),
            keyword = 0xFFD32F2F.toInt(),
            string = 0xFF22863A.toInt(),
            literal = 0xFF1976D2.toInt(),
            comment = 0xFFC2C3C5.toInt(),
            multilineComment = 0xFFC2C3C5.toInt(),
            metadata = 0xFF6F42C1.toInt(),
            punctuation = 0xFFD32F2F.toInt(),
            mark = 0xFF22863A.toInt(),
        ),
        "min-dark" to SyntaxTheme(
            key = "min-dark",
            code = 0xFFB392F0.toInt(),
            keyword = 0xFFF97583.toInt(),
            string = 0xFFFFAB70.toInt(),
            literal = 0xFFF8F8F8.toInt(),
            comment = 0xFF6B737C.toInt(),
            multilineComment = 0xFF6B737C.toInt(),
            metadata = 0xFFB392F0.toInt(),
            punctuation = 0xFFF97583.toInt(),
            mark = 0xFFFFAB70.toInt(),
        ),
        "github-light-high-contrast" to SyntaxTheme(
            key = "github-light-high-contrast",
            code = 0xFF0E1116.toInt(),
            keyword = 0xFFA0111F.toInt(),
            string = 0xFF032563.toInt(),
            literal = 0xFF023B95.toInt(),
            comment = 0xFF66707B.toInt(),
            multilineComment = 0xFF66707B.toInt(),
            metadata = 0xFF622CBC.toInt(),
            punctuation = 0xFFA0111F.toInt(),
            mark = 0xFF024C1A.toInt(),
        ),
        "github-dark-high-contrast" to SyntaxTheme(
            key = "github-dark-high-contrast",
            code = 0xFFF0F3F6.toInt(),
            keyword = 0xFFFF9492.toInt(),
            string = 0xFFADDCFF.toInt(),
            literal = 0xFF91CBFF.toInt(),
            comment = 0xFFBDC4CC.toInt(),
            multilineComment = 0xFFBDC4CC.toInt(),
            metadata = 0xFFDBB7FF.toInt(),
            punctuation = 0xFFFF9492.toInt(),
            mark = 0xFF72F088.toInt(),
        ),
        "catppuccin-latte" to SyntaxTheme(
            key = "catppuccin-latte",
            code = 0xFF4C4F69.toInt(),
            keyword = 0xFF8839EF.toInt(),
            string = 0xFF40A02B.toInt(),
            literal = 0xFFFE640B.toInt(),
            comment = 0xFF7C7F93.toInt(),
            multilineComment = 0xFF7C7F93.toInt(),
            metadata = 0xFF1E66F5.toInt(),
            punctuation = 0xFF7C7F93.toInt(),
            mark = 0xFF1E66F5.toInt(),
        ),
        "catppuccin-mocha" to SyntaxTheme(
            key = "catppuccin-mocha",
            code = 0xFFCDD6F4.toInt(),
            keyword = 0xFFCBA6F7.toInt(),
            string = 0xFFA6E3A1.toInt(),
            literal = 0xFFFAB387.toInt(),
            comment = 0xFF9399B2.toInt(),
            multilineComment = 0xFF9399B2.toInt(),
            metadata = 0xFF89B4FA.toInt(),
            punctuation = 0xFF9399B2.toInt(),
            mark = 0xFF89B4FA.toInt(),
        ),
    )

    /** 按 shiki 的主题 ID 取；不认识的 ID 退回 GitHub Light。 */
    fun get(id: String): SyntaxTheme = themes[id] ?: themes.getValue("github-light")
}
