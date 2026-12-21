package com.tangzhuo.zcode.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.ui.graphics.Color
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.ui.icons.ukiyoe
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * 美术风格色板与并行主题契约的纯 JVM 测试（不依赖 Android / Robolectric）：
 * - 时尚涂鸦、国风简约两套主题都是完整的 [ArtStyleSpec] 实现，四个「风格 × 浅深」组合都逐个核对
 *   ZCodeColors / Material / 皮肤色 / 角色色 / 选区 / 导航条 scrim / 默认字体 / 图标解析，没有任何一套借用另一套兜底；
 * - 时尚涂鸦的 DoodleColors / ZCodeColors / Material 配色和角色值保持原样；
 * - 国风清雅 token 保持原样，正文对比度 ≥ 4.5、功能性非正文对比度 ≥ 3；
 * - 两套主题各自的对比度要求和四种组合都在这里覆盖。
 */
class ArtStylePaletteTest {

    /** 不依赖第二个枚举常量的写法（存的值固定是 ukiyoe）；无论它叫 Guofeng 还是 Ukiyoe 都能测到。 */
    private val ukiyoeStyle: ArtStyle = ArtStyle.entries.first { it.key == "ukiyoe" }

    private fun hex(value: Long): Color = Color(value.toInt())
    private fun rgba(value: Long, alpha: Float): Color = Color(value.toInt()).copy(alpha = alpha)

    private fun channel(value: Float): Double {
        val v = value.toDouble()
        return if (v <= 0.04045) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
    }

    /** WCAG 相对亮度（sRGB）。 */
    private fun luminance(color: Color): Double =
        0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue)

    private fun contrast(foreground: Color, background: Color): Double {
        val a = luminance(foreground)
        val b = luminance(background)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    private fun assertContrast(label: String, foreground: Color, background: Color, minimum: Double) {
        val actual = contrast(foreground, background)
        assertTrue(
            "$label 对比度 $actual 低于 $minimum",
            actual + 1e-9 >= minimum,
        )
    }

    /** 把带透明度的前景色叠在不透明背景色上，再算对比度（Doodle 的墨线/高亮带 alpha）。 */
    private fun composite(foreground: Color, background: Color): Color {
        val a = foreground.alpha
        return Color(
            red = foreground.red * a + background.red * (1f - a),
            green = foreground.green * a + background.green * (1f - a),
            blue = foreground.blue * a + background.blue * (1f - a),
            alpha = 1f,
        )
    }

    private fun assertDefined(label: String, color: Color) {
        assertTrue("$label 未定义", color != Color.Unspecified)
    }

    private fun assertMaterialMatches(label: String, expected: ColorScheme, actual: ColorScheme) {
        val pairs = listOf(
            Triple("primary", expected.primary, actual.primary),
            Triple("onPrimary", expected.onPrimary, actual.onPrimary),
            Triple("primaryContainer", expected.primaryContainer, actual.primaryContainer),
            Triple("onPrimaryContainer", expected.onPrimaryContainer, actual.onPrimaryContainer),
            Triple("secondary", expected.secondary, actual.secondary),
            Triple("onSecondary", expected.onSecondary, actual.onSecondary),
            Triple("secondaryContainer", expected.secondaryContainer, actual.secondaryContainer),
            Triple("onSecondaryContainer", expected.onSecondaryContainer, actual.onSecondaryContainer),
            Triple("tertiary", expected.tertiary, actual.tertiary),
            Triple("onTertiary", expected.onTertiary, actual.onTertiary),
            Triple("tertiaryContainer", expected.tertiaryContainer, actual.tertiaryContainer),
            Triple("onTertiaryContainer", expected.onTertiaryContainer, actual.onTertiaryContainer),
            Triple("error", expected.error, actual.error),
            Triple("onError", expected.onError, actual.onError),
            Triple("errorContainer", expected.errorContainer, actual.errorContainer),
            Triple("onErrorContainer", expected.onErrorContainer, actual.onErrorContainer),
            Triple("background", expected.background, actual.background),
            Triple("onBackground", expected.onBackground, actual.onBackground),
            Triple("surface", expected.surface, actual.surface),
            Triple("onSurface", expected.onSurface, actual.onSurface),
            Triple("surfaceVariant", expected.surfaceVariant, actual.surfaceVariant),
            Triple("onSurfaceVariant", expected.onSurfaceVariant, actual.onSurfaceVariant),
            Triple("outline", expected.outline, actual.outline),
            Triple("outlineVariant", expected.outlineVariant, actual.outlineVariant),
            Triple("inverseSurface", expected.inverseSurface, actual.inverseSurface),
            Triple("inverseOnSurface", expected.inverseOnSurface, actual.inverseOnSurface),
            Triple("surfaceTint", expected.surfaceTint, actual.surfaceTint),
            Triple("surfaceBright", expected.surfaceBright, actual.surfaceBright),
            Triple("surfaceDim", expected.surfaceDim, actual.surfaceDim),
            Triple("surfaceContainerLowest", expected.surfaceContainerLowest, actual.surfaceContainerLowest),
            Triple("surfaceContainerLow", expected.surfaceContainerLow, actual.surfaceContainerLow),
            Triple("surfaceContainer", expected.surfaceContainer, actual.surfaceContainer),
            Triple("surfaceContainerHigh", expected.surfaceContainerHigh, actual.surfaceContainerHigh),
            Triple("surfaceContainerHighest", expected.surfaceContainerHighest, actual.surfaceContainerHighest),
        )
        for ((name, exp, act) in pairs) {
            assertEquals("$label material.$name", exp, act)
        }
    }

    private fun assertRolesDefined(tag: String, roles: ArtStyleRoles) {
        val required = listOf(
            "menuBorder" to roles.menuBorder,
            "menuSelectedCheck" to roles.menuSelectedCheck,
            "fieldBorderIdle" to roles.fieldBorderIdle,
            "fieldBorderFocused" to roles.fieldBorderFocused,
            "checkboxCheckedFill" to roles.checkboxCheckedFill,
            "checkboxUncheckedFill" to roles.checkboxUncheckedFill,
            "checkboxCheckedBorder" to roles.checkboxCheckedBorder,
            "checkboxUncheckedBorder" to roles.checkboxUncheckedBorder,
            "checkboxCheckTint" to roles.checkboxCheckTint,
            "switchTrackOn" to roles.switchTrackOn,
            "switchTrackOff" to roles.switchTrackOff,
            "switchThumb" to roles.switchThumb,
            "dockActiveFill" to roles.dockActiveFill,
            "dockActiveStroke" to roles.dockActiveStroke,
            "dockActiveText" to roles.dockActiveText,
            "dockInactiveText" to roles.dockInactiveText,
            "activeTabFill" to roles.activeTabFill,
            "activeTabText" to roles.activeTabText,
            "navDivider" to roles.navDivider,
            "dividerLine" to roles.dividerLine,
            "dividerAccent" to roles.dividerAccent,
        )
        for ((name, color) in required) assertDefined("$tag roles.$name", color)
        roles.dockActiveEcho?.let { assertDefined("$tag roles.dockActiveEcho", it) }
        roles.activeTabBorder?.let { assertDefined("$tag roles.activeTabBorder", it) }
    }

    private fun assertComplete(style: ArtStyle, dark: Boolean, resolved: ResolvedArtStyle) {
        val tag = "${style.name}/${if (dark) "dark" else "light"}"
        val spec = style.spec()
        assertEquals(tag, style, resolved.artStyle)
        assertSame("$tag resolved.spec", spec, resolved.spec)
        assertEquals(tag, dark, resolved.dark)
        assertEquals(tag, style, spec.artStyle)
        assertDefined("$tag zcode.brand", resolved.zcode.brand)
        assertDefined("$tag zcode.card", resolved.zcode.card)
        assertDefined("$tag selection.handle", resolved.selectionColors.handleColor)
        assertDefined("$tag selection.background", resolved.selectionColors.backgroundColor)
        assertDefined("$tag navigationBarScrim", resolved.navigationBarScrim)
        assertRolesDefined(tag, resolved.roles)
        when (style) {
            ArtStyle.Doodle -> assertDoodleResolved(dark, resolved)
            ArtStyle.Guofeng -> assertGuofengResolved(dark, resolved)
        }
    }

    private fun assertDoodleResolved(dark: Boolean, resolved: ResolvedArtStyle) {
        val tag = "Doodle/${if (dark) "dark" else "light"}"
        val expectedZ = if (dark) DarkZCode else LightZCode
        val expectedDoodle = if (dark) DarkDoodle else LightDoodle
        val expectedMaterial = material(dark)
        val m = resolved.material
        assertEquals("$tag zcode", expectedZ, resolved.zcode)
        assertEquals("$tag skin", expectedDoodle, resolved.skin)
        assertTrue("$tag nativeSkin 应是 DoodleColors", resolved.nativeSkin is ArtNativeSkin.Doodle)
        assertEquals("$tag nativeSkin.colors", expectedDoodle, (resolved.nativeSkin as ArtNativeSkin.Doodle).colors)
        assertMaterialMatches(tag, expectedMaterial, m)

        val d = expectedDoodle
        val ink = d.ink
        val roles = resolved.roles
        assertEquals("$tag menuBorder", ink.copy(alpha = ink.alpha * 0.55f), roles.menuBorder)
        assertEquals("$tag menuSelectedCheck", m.onSurface, roles.menuSelectedCheck)
        assertEquals("$tag fieldBorderIdle", d.inkSoft, roles.fieldBorderIdle)
        assertEquals("$tag fieldBorderFocused", d.ink, roles.fieldBorderFocused)
        assertEquals("$tag checkboxCheckedFill", d.ink, roles.checkboxCheckedFill)
        assertEquals("$tag checkboxUncheckedFill", m.background, roles.checkboxUncheckedFill)
        assertEquals("$tag checkboxCheckedBorder", d.ink, roles.checkboxCheckedBorder)
        assertEquals("$tag checkboxUncheckedBorder", d.ink, roles.checkboxUncheckedBorder)
        assertEquals("$tag checkboxCheckTint", if (d.isDark) Color(0xFF1F2A44) else d.paper, roles.checkboxCheckTint)
        assertEquals("$tag switchTrackOn", d.blue, roles.switchTrackOn)
        assertEquals("$tag switchTrackOff", d.inkFaint.copy(alpha = d.inkFaint.alpha * 0.45f), roles.switchTrackOff)
        assertEquals("$tag switchThumb", d.paper, roles.switchThumb)
        assertEquals("$tag dockActiveFill", d.selectedInk, roles.dockActiveFill)
        assertEquals("$tag dockActiveStroke", d.blue, roles.dockActiveStroke)
        assertEquals("$tag dockActiveEcho", d.inkEcho, roles.dockActiveEcho)
        assertEquals("$tag dockActiveText", d.ink, roles.dockActiveText)
        assertEquals("$tag dockInactiveText", d.inkFaint, roles.dockInactiveText)
        assertEquals("$tag activeTabFill", d.highlight, roles.activeTabFill)
        assertNull("$tag activeTabBorder 涂鸦不应有印框", roles.activeTabBorder)
        assertEquals("$tag activeTabText", m.onSurface, roles.activeTabText)
        assertEquals("$tag navDivider", d.inkSoft, roles.navDivider)
        assertEquals("$tag dividerLine", d.inkSoft, roles.dividerLine)
        assertEquals("$tag dividerAccent", d.red, roles.dividerAccent)
        assertEquals("$tag selection.handle", expectedZ.iconBlue, resolved.selectionColors.handleColor)
        assertEquals("$tag selection.background", expectedZ.iconBlue.copy(alpha = if (dark) 0.30f else 0.22f), resolved.selectionColors.backgroundColor)
        assertEquals("$tag navigationBarScrim", if (dark) Color(0x801B1B1B) else Color(0xE6FFFFFF), resolved.navigationBarScrim)
    }

    private fun assertGuofengResolved(dark: Boolean, resolved: ResolvedArtStyle) {
        val tag = "Guofeng/${if (dark) "dark" else "light"}"
        val u = ukiyoeColors(dark)
        val expectedZ = ukiyoeZCodeColors(dark)
        val expectedMaterial = ukiyoeMaterial(dark)
        val z = resolved.zcode
        val m = resolved.material
        val d = resolved.skin
        assertEquals("$tag zcode", expectedZ, z)
        assertEquals("$tag skin", ukiyoeDoodleColors(dark), d)
        assertTrue("$tag nativeSkin 应是 UkiyoeColors", resolved.nativeSkin is ArtNativeSkin.Guofeng)
        assertEquals("$tag nativeSkin.colors", u, (resolved.nativeSkin as ArtNativeSkin.Guofeng).colors)
        assertNotEquals("$tag 不能复用涂鸦浅色 ZCode", LightZCode, z)
        assertNotEquals("$tag 不能复用涂鸦深色 ZCode", DarkZCode, z)
        assertMaterialMatches(tag, expectedMaterial, m)

        assertEquals("$tag brand", u.cinnabar, z.brand)
        assertEquals("$tag accent", u.jade, z.accent)
        assertEquals("$tag background", u.paper, m.background)
        assertEquals("$tag surface", u.paperRaised, m.surface)
        assertEquals("$tag onSurface", u.ink, m.onSurface)
        assertEquals("$tag onSurfaceVariant", u.inkMuted, m.onSurfaceVariant)
        assertEquals("$tag outline", u.line, m.outline)
        assertEquals("$tag surface", u.paperWash, z.surface)
        assertEquals("$tag selected", u.selected, z.selected)
        assertEquals("$tag card", u.paperRaised, z.card)
        assertEquals("$tag menu", u.menu, z.menu)
        assertEquals("$tag skin.ink", u.ink, d.ink)
        assertEquals("$tag skin.inkSoft", u.line, d.inkSoft)
        assertEquals("$tag skin.inkFaint", u.inkMuted, d.inkFaint)
        assertEquals("$tag skin.paper", u.paper, d.paper)
        assertEquals("$tag skin.blue", u.jade, d.blue)
        assertEquals("$tag skin.red", u.cinnabar, d.red)
        assertEquals("$tag skin.highlight", u.selectionFill, d.highlight)
        assertEquals("$tag skin.selectedInk", u.selected, d.selectedInk)

        val roles = resolved.roles
        assertEquals("$tag menuBorder", u.line, roles.menuBorder)
        assertEquals("$tag menuSelectedCheck", u.cinnabar, roles.menuSelectedCheck)
        assertEquals("$tag fieldBorderIdle", u.line, roles.fieldBorderIdle)
        assertEquals("$tag fieldBorderFocused", u.jade, roles.fieldBorderFocused)
        assertEquals("$tag checkboxCheckedFill", u.cinnabar, roles.checkboxCheckedFill)
        assertEquals("$tag checkboxUncheckedFill", m.surface, roles.checkboxUncheckedFill)
        assertEquals("$tag checkboxCheckedBorder", u.cinnabar, roles.checkboxCheckedBorder)
        assertEquals("$tag checkboxUncheckedBorder", u.line, roles.checkboxUncheckedBorder)
        assertEquals("$tag checkboxCheckTint", u.onCinnabar, roles.checkboxCheckTint)
        assertEquals("$tag switchTrackOn", u.jade, roles.switchTrackOn)
        assertEquals("$tag switchTrackOff", u.line, roles.switchTrackOff)
        assertEquals("$tag switchThumb", u.onJade, roles.switchThumb)
        assertEquals("$tag dockActiveFill", u.selectionFill, roles.dockActiveFill)
        assertEquals("$tag dockActiveStroke", u.cinnabar, roles.dockActiveStroke)
        assertNull("$tag dockActiveEcho 国风不应有补笔", roles.dockActiveEcho)
        assertEquals("$tag dockActiveText", u.cinnabar, roles.dockActiveText)
        assertEquals("$tag dockInactiveText", u.inkMuted, roles.dockInactiveText)
        assertEquals("$tag activeTabFill", u.selectionFill, roles.activeTabFill)
        assertEquals("$tag activeTabBorder", u.cinnabar, roles.activeTabBorder)
        assertEquals("$tag activeTabText", u.cinnabar, roles.activeTabText)
        assertEquals("$tag navDivider", u.hairline, roles.navDivider)
        assertEquals("$tag dividerLine", u.hairline, roles.dividerLine)
        assertEquals("$tag dividerAccent", u.cinnabar, roles.dividerAccent)
        assertEquals("$tag selection.handle", u.cinnabar, resolved.selectionColors.handleColor)
        assertEquals("$tag selection.background", u.cinnabar.copy(alpha = if (dark) 0.30f else 0.22f), resolved.selectionColors.backgroundColor)
        assertEquals("$tag navigationBarScrim", u.paper, resolved.navigationBarScrim)
    }

    // ── 设计 token：核心色值按 docs/01 对齐 ────────────────────────────────

    @Test
    fun `ukiyoe core tokens follow the approved light and dark palette`() {
        val light = ukiyoeColors(dark = false)
        assertEquals(hex(0xFFF4EDDC), light.paper)
        assertEquals(hex(0xFFFFF9EB), light.paperRaised)
        assertEquals(hex(0xFF171914), light.ink)
        assertEquals(hex(0xFF5D6155), light.inkMuted)
        assertEquals(hex(0xFFB63A2D), light.cinnabar)
        assertEquals(hex(0xFF2F6654), light.jade)
        assertEquals(hex(0xFF66704B), light.bamboo)
        assertEquals(hex(0xFFA77B36), light.antiqueGold)
        assertEquals(hex(0xFFCDBFA6), light.hairline)
        assertFalse(light.dark)

        val dark = ukiyoeColors(dark = true)
        assertEquals(hex(0xFF0D1210), dark.paper)
        assertEquals(hex(0xFF18221D), dark.paperRaised)
        assertEquals(hex(0xFFF1E7D0), dark.ink)
        assertEquals(hex(0xFFB8B09D), dark.inkMuted)
        assertEquals(hex(0xFFE16B56), dark.cinnabar)
        assertEquals(hex(0xFF83B89A), dark.jade)
        assertEquals(hex(0xFFD3B579), dark.antiqueGold)
        assertTrue(dark.dark)
    }

    // ── 两套主题对等、四种组合 ─────────────────────────────────────────────

    @Test
    fun `both art styles are distinct parallel specs with their own defaults and icons`() {
        assertEquals(2, ArtStyle.entries.size)
        val doodle = ArtStyle.Doodle.spec()
        val guofeng = ArtStyle.Guofeng.spec()
        assertNotEquals(doodle, guofeng)
        assertEquals(ArtStyle.Doodle, doodle.artStyle)
        assertEquals(ArtStyle.Guofeng, guofeng.artStyle)
        assertNotEquals("默认字体必须各自由主题提供", doodle.defaultFont, guofeng.defaultFont)
        // 图标解析各自完整提供：涂鸦走 doodle_*，国风走一一对应的 ukiyoe_*，互不复用。
        for (icon in com.tangzhuo.zcode.ui.icons.DoodleIcon.values()) {
            val doodleRes = doodle.icons.resolve(icon)
            val guofengRes = guofeng.icons.resolve(icon)
            assertEquals("涂鸦图标资源 $icon", icon.res, doodleRes)
            assertEquals("国风图标资源 $icon", icon.ukiyoe().res, guofengRes)
            assertNotEquals("两套图标不能共用资源 $icon", doodleRes, guofengRes)
        }
        // 只有两个已知枚举值；未来新增风格必须补 spec，下面的穷尽 when 会在测试里也暴露遗漏。
        for (style in ArtStyle.entries) {
            when (style) {
                ArtStyle.Doodle -> assertSame(doodle, style.spec())
                ArtStyle.Guofeng -> assertSame(guofeng, style.spec())
            }
        }
    }

    @Test
    fun `all four art style and brightness combinations resolve consistently`() {
        for (style in ArtStyle.entries) {
            for (dark in listOf(false, true)) {
                val resolved = style.spec().resolve(dark)
                assertComplete(style, dark, resolved)
            }
        }
        for (dark in listOf(false, true)) {
            val doodle = ArtStyle.Doodle.spec().resolve(dark)
            val guofeng = ArtStyle.Guofeng.spec().resolve(dark)
            assertNotEquals("四种组合里两套 ZCode 色板不能相同", doodle.zcode, guofeng.zcode)
            assertNotEquals("四种组合里两套 Material 背景不能相同", doodle.material.background, guofeng.material.background)
            assertNotEquals("四种组合里两套皮肤色不能相同", doodle.skin, guofeng.skin)
            assertNotEquals("四种组合里两套角色色不能相同", doodle.roles, guofeng.roles)
            assertNotEquals("四种组合里两套原生皮肤不能相同", doodle.nativeSkin, guofeng.nativeSkin)
            assertNotEquals("四种组合里两套选区手柄不能相同", doodle.selectionColors.handleColor, guofeng.selectionColors.handleColor)
            assertNotEquals("四种组合里两套导航条 scrim 不能相同", doodle.navigationBarScrim, guofeng.navigationBarScrim)
        }
        assertNotEquals(zCodeColorsFor(ukiyoeStyle, false), zCodeColorsFor(ukiyoeStyle, true))
        assertNotEquals(materialSchemeFor(ukiyoeStyle, false).background, materialSchemeFor(ukiyoeStyle, true).background)
    }

    // ── 时尚涂鸦保持原样 ───────────────────────────────────────────────────

    @Test
    fun `doodle colors and material scheme are unchanged`() {
        assertEquals(rgba(0xFF1F2A44, 0.88f), LightDoodle.ink)
        assertEquals(rgba(0xFF1F2A44, 0.30f), LightDoodle.inkEcho)
        assertEquals(rgba(0xFF1F2A44, 0.22f), LightDoodle.inkSoft)
        assertEquals(rgba(0xFF1F2A44, 0.48f), LightDoodle.inkFaint)
        assertEquals(hex(0xFFFCFBF8), LightDoodle.paper)
        assertEquals(hex(0xFF5F82AA), LightDoodle.blue)
        assertEquals(hex(0xFFBE6247), LightDoodle.red)
        assertEquals(hex(0xFFD9A441), LightDoodle.yellow)
        assertEquals(hex(0xFF6F8F7B), LightDoodle.green)
        assertEquals(rgba(0xFFE2B457, 0.42f), LightDoodle.highlight)
        assertEquals(rgba(0xFF1F2A44, 0.08f), LightDoodle.selectedInk)
        assertFalse(LightDoodle.isDark)

        assertEquals(hex(0xFFE6E4DC), DarkDoodle.ink)
        assertEquals(rgba(0xFFE6E4DC, 0.26f), DarkDoodle.inkEcho)
        assertEquals(rgba(0xFFE6E4DC, 0.16f), DarkDoodle.inkSoft)
        assertEquals(rgba(0xFFD4D4D4, 0.55f), DarkDoodle.inkFaint)
        assertEquals(hex(0xFFF4F2EC), DarkDoodle.paper)
        assertEquals(hex(0xFF8AA9C9), DarkDoodle.blue)
        assertEquals(hex(0xFFD2866C), DarkDoodle.red)
        assertEquals(hex(0xFFE0B45E), DarkDoodle.yellow)
        assertEquals(hex(0xFF93B09C), DarkDoodle.green)
        assertEquals(rgba(0xFFC79A3E, 0.30f), DarkDoodle.highlight)
        assertEquals(rgba(0xFFE6E4DC, 0.10f), DarkDoodle.selectedInk)
        assertTrue(DarkDoodle.isDark)

        // ZCode 色板、Material 配色和改造前逐项一致（只补了显式 dark 标记）。
        val light = zCodeColorsFor(ArtStyle.Doodle, false)
        val dark = zCodeColorsFor(ArtStyle.Doodle, true)
        assertEquals(LightZCode, light)
        assertEquals(DarkZCode, dark)
        assertEquals(hex(0xFF000000), light.brand)
        assertEquals(hex(0xFFFFFFFF), dark.brand)
        assertEquals(hex(0xFFFFFFFF), light.card)
        assertEquals(hex(0xFF2B2B2B), dark.card)
        assertFalse(light.isDark)
        assertTrue(dark.isDark)

        assertMaterialMatches("doodle/light", material(false), materialSchemeFor(ArtStyle.Doodle, false))
        assertMaterialMatches("doodle/dark", material(true), materialSchemeFor(ArtStyle.Doodle, true))
    }

    // ── 显式 dark ──────────────────────────────────────────────────────────

    @Test
    fun `isDark uses the explicit dark flag instead of the brand color`() {
        val light = zCodeColorsFor(ArtStyle.Doodle, false)
        val dark = zCodeColorsFor(ArtStyle.Doodle, true)
        assertFalse(light.isDark)
        assertTrue(dark.isDark)
        // 浅色实例把 brand 改成白色，仍然是浅色；深色实例把 brand 改成黑色，仍然是深色。
        assertFalse(light.copy(brand = Color.White).isDark)
        assertTrue(dark.copy(brand = Color.Black).isDark)

        val ukiyoeLight = zCodeColorsFor(ukiyoeStyle, false)
        val ukiyoeDark = zCodeColorsFor(ukiyoeStyle, true)
        assertFalse(ukiyoeLight.isDark)
        assertTrue(ukiyoeDark.isDark)
        assertFalse(ukiyoeLight.copy(brand = Color.White).isDark)
        assertTrue(ukiyoeDark.copy(brand = Color.Black).isDark)
        assertFalse(ukiyoeLight.copy(brand = Color.White).dark)
        assertTrue(ukiyoeDark.copy(brand = Color.Black).dark)
        // 国风的 brand 本来就不是白色/黑色，也仍然正确区分浅深。
        assertNotEquals(Color.White, ukiyoeLight.brand)
        assertNotEquals(Color.White, ukiyoeDark.brand)
    }

    // ── 对比度：四种组合都要覆盖 ────────────────────────────────────────────

    @Test
    fun `all four style and brightness combinations keep readable contrast`() {
        for (style in ArtStyle.entries) {
            for (dark in listOf(false, true)) {
                val r = style.spec().resolve(dark)
                val m = r.material
                val tag = "${style.key}/${if (dark) "dark" else "light"}"
                assertContrast("$tag material onBackground/background", m.onBackground, m.background, 4.5)
                assertContrast("$tag material onSurface/surface", m.onSurface, m.surface, 4.5)
                assertContrast("$tag material onSurfaceVariant/surfaceVariant", m.onSurfaceVariant, m.surfaceVariant, 4.5)
                assertContrast("$tag material onPrimary/primary", m.onPrimary, m.primary, 4.5)
                assertContrast("$tag material onSecondary/secondary", m.onSecondary, m.secondary, 4.5)
                assertContrast("$tag material onTertiary/tertiary", m.onTertiary, m.tertiary, 4.5)
                // 错误按钮文字作为非正文状态，两套主题都达到 3:1 以上（涂鸦深色保持原设计）。
                assertContrast("$tag material onError/error", m.onError, m.error, 3.0)
                // paper 是贴纸边/贴纸底，不是皮肤正文的背景；涂鸦深色的 ink 与 paper 都是浅色属于原设计。
                // 正文实际落在页面和卡片上，所以检查这两个真实组合，不为改变旧视觉而制造错误的 ink/paper 约束。
                assertContrast("$tag skin ink/background", composite(r.skin.ink, m.background), m.background, 4.5)
                assertContrast("$tag skin ink/card", composite(r.skin.ink, m.surface), m.surface, 4.5)
                assertContrast("$tag activeTabText/background", r.roles.activeTabText, m.background, 4.5)
                assertContrast("$tag dockActiveStroke/background", r.roles.dockActiveStroke, m.background, 3.0)
                assertContrast("$tag fieldBorderFocused/card", r.roles.fieldBorderFocused, m.surface, 3.0)
                assertContrast("$tag switchTrackOn/background", r.roles.switchTrackOn, m.background, 3.0)
                val checkedFill = composite(r.roles.checkboxCheckedFill, m.background)
                assertContrast("$tag checkboxCheckTint/checkedFill", r.roles.checkboxCheckTint, checkedFill, 3.0)
            }
        }
    }

    // ── 国风对比度 ─────────────────────────────────────────────────────────

    @Test
    fun `ukiyoe body text contrast is at least 4_5 in both brightness modes`() {
        for (dark in listOf(false, true)) {
            val u = ukiyoeColors(dark)
            val tag = if (dark) "dark" else "light"
            // 页面、卡片、浮层、次级底上的主/次文字
            for ((surfaceName, surface) in listOf(
                "paper" to u.paper,
                "paperRaised" to u.paperRaised,
                "panel" to u.panel,
                "paperWash" to u.paperWash,
            )) {
                assertContrast("$tag ink/$surfaceName", u.ink, surface, 4.5)
                assertContrast("$tag inkMuted/$surfaceName", u.inkMuted, surface, 4.5)
            }
            // 按钮文字（朱红 / 玉绿 / 金）
            assertContrast("$tag onCinnabar/cinnabar", u.onCinnabar, u.cinnabar, 4.5)
            assertContrast("$tag onJade/jade", u.onJade, u.jade, 4.5)
            assertContrast("$tag onGold/antiqueGold", u.onGold, u.antiqueGold, 4.5)
            // 朱红 / 玉绿 / 金作为文字时
            assertContrast("$tag cinnabar/paper", u.cinnabar, u.paper, 4.5)
            assertContrast("$tag cinnabar/paperRaised", u.cinnabar, u.paperRaised, 4.5)
            assertContrast("$tag jade/paper", u.jade, u.paper, 4.5)
            assertContrast("$tag jade/paperRaised", u.jade, u.paperRaised, 4.5)
            assertContrast("$tag goldInk/paper", u.goldInk, u.paper, 4.5)
            assertContrast("$tag goldInk/paperRaised", u.goldInk, u.paperRaised, 4.5)
            assertContrast("$tag bambooInk/paper", u.bambooInk, u.paper, 4.5)
            assertContrast("$tag bambooInk/paperRaised", u.bambooInk, u.paperRaised, 4.5)
            // 状态色作为文字
            assertContrast("$tag success/paper", u.success, u.paper, 4.5)
            assertContrast("$tag success/paperRaised", u.success, u.paperRaised, 4.5)
            assertContrast("$tag warning/paper", u.warning, u.paper, 4.5)
            assertContrast("$tag warning/paperRaised", u.warning, u.paperRaised, 4.5)
            assertContrast("$tag error/paper", u.error, u.paper, 4.5)
            assertContrast("$tag error/paperRaised", u.error, u.paperRaised, 4.5)
            // 浅底上的状态文字 / 描述文字
            assertContrast("$tag onErrorContainer/errorContainer", u.onErrorContainer, u.errorContainer, 4.5)
            assertContrast("$tag jade/successSurface", u.jade, u.successSurface, 4.5)
            assertContrast("$tag warningSurfaceForeground/warningSurface", u.warningSurfaceForeground, u.warningSurface, 4.5)
            assertContrast("$tag destructiveSurfaceForeground/destructiveSurface", u.destructiveSurfaceForeground, u.destructiveSurface, 4.5)
            assertContrast("$tag confirmationForeground/confirmationSurface", u.confirmationForeground, u.confirmationSurface, 4.5)
            assertContrast("$tag askForeground/askSurface", u.askForeground, u.askSurface, 4.5)
            assertContrast("$tag ink/selected", u.ink, u.selected, 4.5)
            assertContrast("$tag ink/hover", u.ink, u.hover, 4.5)
            assertContrast("$tag tooltipForeground/tooltip", u.tooltipForeground, u.tooltip, 4.5)
            assertContrast("$tag ink/markdownInlineCode", u.ink, u.markdownInlineCode, 4.5)
            // 提及标签前景（小字）
            for ((name, fg, bg) in listOf(
                Triple("fileNode", u.jade, u.jadeWash),
                Triple("skillNode", u.bambooInk, u.bambooWash),
                Triple("commandNode", u.inkMuted, u.commandWash),
                Triple("subagentNode", u.goldInk, u.goldWash),
                Triple("sessionNode", u.cinnabar, u.cinnabarWash),
                Triple("pluginNode", u.pluginInk, u.pluginWash),
            )) {
                assertContrast("$tag $name", fg, bg, 4.5)
            }
        }
    }

    @Test
    fun `ukiyoe non-body contrast is at least 3 in both brightness modes`() {
        for (dark in listOf(false, true)) {
            val u = ukiyoeColors(dark)
            val z = zCodeColorsFor(ukiyoeStyle, dark)
            val tag = if (dark) "dark" else "light"
            // 功能性墨线 / 控件边界：所有主要表面都 ≥ 3:1
            for ((surfaceName, surface) in listOf(
                "paper" to u.paper,
                "paperRaised" to u.paperRaised,
                "panel" to u.panel,
                "paperWash" to u.paperWash,
                "paperWashStrong" to u.paperWashStrong,
                "menu" to u.menu,
            )) {
                assertContrast("$tag line/$surfaceName", u.line, surface, 3.0)
                assertContrast("$tag foregroundSubtle/$surfaceName", z.foregroundSubtle, surface, 3.0)
                assertContrast("$tag foregroundSubtlest/$surfaceName", z.foregroundSubtlest, surface, 3.0)
            }
            // 图标 / 状态点 / 当前项标记
            assertContrast("$tag cinnabar/paper", u.cinnabar, u.paper, 3.0)
            assertContrast("$tag cinnabar/paperRaised", u.cinnabar, u.paperRaised, 3.0)
            assertContrast("$tag jade/paper", u.jade, u.paper, 3.0)
            assertContrast("$tag jade/paperRaised", u.jade, u.paperRaised, 3.0)
            assertContrast("$tag antiqueGold/paper", u.antiqueGold, u.paper, 3.0)
            assertContrast("$tag antiqueGold/paperRaised", u.antiqueGold, u.paperRaised, 3.0)
            assertContrast("$tag bamboo/paper", u.bamboo, u.paper, 3.0)
            assertContrast("$tag bamboo/paperRaised", u.bamboo, u.paperRaised, 3.0)
            // 图表色（非正文分段条）：卡片底上 ≥ 3:1
            val charts = listOf(z.usageChart1, z.usageChart2, z.usageChart3, z.usageChart4, z.usageChart5)
            charts.forEachIndexed { index, color ->
                assertContrast("$tag usageChart${index + 1}/card", color, z.card, 3.0)
            }
            // 开关 / 勾选框的轨道与滑块
            assertContrast("$tag switch onJade/jade", u.onJade, u.jade, 3.0)
            assertContrast("$tag switch onJade/line", u.onJade, u.line, 3.0)
            assertContrast("$tag checkbox onCinnabar/cinnabar", u.onCinnabar, u.cinnabar, 3.0)
        }
    }

    @Test
    fun `ukiyoe material scheme keeps text and outline contrast`() {
        for (dark in listOf(false, true)) {
            val m = materialSchemeFor(ukiyoeStyle, dark)
            val tag = if (dark) "dark" else "light"
            assertContrast("$tag material onBackground/background", m.onBackground, m.background, 4.5)
            assertContrast("$tag material onSurface/surface", m.onSurface, m.surface, 4.5)
            assertContrast("$tag material onSurfaceVariant/surfaceVariant", m.onSurfaceVariant, m.surfaceVariant, 4.5)
            assertContrast("$tag material onPrimary/primary", m.onPrimary, m.primary, 4.5)
            assertContrast("$tag material onSecondary/secondary", m.onSecondary, m.secondary, 4.5)
            assertContrast("$tag material onTertiary/tertiary", m.onTertiary, m.tertiary, 4.5)
            assertContrast("$tag material onError/error", m.onError, m.error, 4.5)
            assertContrast("$tag material onPrimaryContainer/primaryContainer", m.onPrimaryContainer, m.primaryContainer, 4.5)
            assertContrast("$tag material onSecondaryContainer/secondaryContainer", m.onSecondaryContainer, m.secondaryContainer, 4.5)
            assertContrast("$tag material onTertiaryContainer/tertiaryContainer", m.onTertiaryContainer, m.tertiaryContainer, 4.5)
            assertContrast("$tag material onErrorContainer/errorContainer", m.onErrorContainer, m.errorContainer, 4.5)
            assertContrast("$tag material inverseOnSurface/inverseSurface", m.inverseOnSurface, m.inverseSurface, 4.5)
            assertContrast("$tag material outline/background", m.outline, m.background, 3.0)
            assertContrast("$tag material outline/surface", m.outline, m.surface, 3.0)
        }
    }
}
