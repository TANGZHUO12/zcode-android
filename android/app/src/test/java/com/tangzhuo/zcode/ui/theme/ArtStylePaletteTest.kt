package com.tangzhuo.zcode.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.ui.graphics.Color
import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.data.FontMode
import com.tangzhuo.zcode.ui.icons.watercolor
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
 * 两套美术风格（时尚涂鸦 + 水彩极简）的色板与并行主题契约测试。
 * 两套主题都是完整的 [ArtStyleSpec] 实现，四个「风格 × 浅深」组合逐个核对 ZCodeColors / Material /
 * 皮肤色 / 角色色 / 选区 / 导航条 scrim / 默认字体 / 图标解析；涂鸦配色与改造前逐项一致；
 * 正文与关键非正文对比度按 WCAG 计算（含选中高亮底与当前段文字的真实叠色承托）。
 */
class ArtStylePaletteTest {

    private fun hex(value: Long): Color = Color(value.toInt())
    private fun rgba(value: Long, alpha: Float): Color = Color(value.toInt()).copy(alpha = alpha)

    private fun channel(value: Float): Double {
        val v = value.toDouble()
        return if (v <= 0.04045) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
    }

    private fun luminance(color: Color): Double =
        0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue)

    private fun contrast(foreground: Color, background: Color): Double {
        val a = luminance(foreground)
        val b = luminance(background)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    private fun assertContrast(label: String, foreground: Color, background: Color, minimum: Double) {
        val actual = contrast(foreground, background)
        assertTrue("$label 对比度 $actual 低于 $minimum", actual + 1e-9 >= minimum)
    }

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
            Triple("onTertiary", expected.tertiary, actual.tertiary),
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
            "progressTrack" to roles.progressTrack,
            "rowSeparator" to roles.rowSeparator,
            "dockActiveFill" to roles.dockActiveFill,
            "dockActiveStroke" to roles.dockActiveStroke,
            "dockActiveText" to roles.dockActiveText,
            "dockInactiveText" to roles.dockInactiveText,
            "activeTabFill" to roles.activeTabFill,
            "activeTabText" to roles.activeTabText,
            "navDivider" to roles.navDivider,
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
            ArtStyle.Watercolor -> assertWatercolorResolved(dark, resolved)
        }
    }

    private fun assertWatercolorResolved(dark: Boolean, resolved: ResolvedArtStyle) {
        val tag = "Watercolor/${if (dark) "dark" else "light"}"
        val c = watercolorColors(dark)
        val z = resolved.zcode
        val m = resolved.material
        assertEquals("$tag zcode", watercolorZCodeColors(dark), z)
        assertEquals("$tag skin", watercolorDoodleColors(dark), resolved.skin)
        assertTrue("$tag nativeSkin 应是 WatercolorColors", resolved.nativeSkin is ArtNativeSkin.Watercolor)
        assertEquals("$tag nativeSkin.colors", c, (resolved.nativeSkin as ArtNativeSkin.Watercolor).colors)
        assertNotEquals("$tag 不能复用涂鸦浅色 ZCode", LightZCode, z)
        assertNotEquals("$tag 不能复用涂鸦深色 ZCode", DarkZCode, z)
        assertMaterialMatches(tag, watercolorMaterial(dark), m)

        assertEquals("$tag brand", c.waterBlueInk, z.brand)
        assertEquals("$tag background", c.paper, m.background)
        assertEquals("$tag surface", c.paperRaised, m.surface)
        assertEquals("$tag onSurface", c.ink, m.onSurface)
        assertEquals("$tag outline", c.line, m.outline)
        assertEquals("$tag skin.ink", c.ink, resolved.skin.ink)
        assertEquals("$tag skin.paper", c.paperRaised, resolved.skin.paper)
        assertEquals("$tag skin.blue", c.waterBlueInk, resolved.skin.blue)
        assertEquals("$tag skin.red", c.coralInk, resolved.skin.red)
        assertEquals("$tag zcode.terminal", c.terminal, z.terminal)

        val roles = resolved.roles
        assertEquals("$tag menuSelectedCheck", c.waterBlueInk, roles.menuSelectedCheck)
        assertEquals("$tag fieldBorderIdle", c.line, roles.fieldBorderIdle)
        assertEquals("$tag fieldBorderFocused", c.waterBlueInk, roles.fieldBorderFocused)
        assertEquals("$tag checkboxCheckedFill", c.waterBlueInk, roles.checkboxCheckedFill)
        assertEquals("$tag checkboxCheckTint", c.onWaterBlueInk, roles.checkboxCheckTint)
        assertEquals("$tag switchTrackOn", if (dark) c.waterBlueInk else c.waterBlue, roles.switchTrackOn)
        assertEquals("$tag progressTrack", c.paperDeep, roles.progressTrack)
        assertEquals("$tag rowSeparator", c.hairline, roles.rowSeparator)
        assertNull("$tag dockActiveEcho 水彩不应有补笔", roles.dockActiveEcho)
        assertNull("$tag activeTabBorder 水彩的当前标签是下划线，不加印框", roles.activeTabBorder)
        assertEquals("$tag activeTabText", c.waterBlueInk, roles.activeTabText)
        assertEquals("$tag activeTabFill", c.waterBlueWash, roles.activeTabFill)
        assertEquals("$tag selection.handle", c.waterBlueInk, resolved.selectionColors.handleColor)
        assertEquals("$tag navigationBarScrim", if (dark) Color(0xFF172229).copy(alpha = 0.50f) else Color(0xFFFBFAF6).copy(alpha = 0.90f), resolved.navigationBarScrim)
        assertEquals("$tag dark", dark, z.isDark)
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
        assertEquals("$tag checkboxCheckedBorder", d.ink, roles.checkboxUncheckedBorder)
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
        assertEquals("$tag rowSeparator", m.outline, roles.rowSeparator)
        assertEquals("$tag selection.handle", expectedZ.iconBlue, resolved.selectionColors.handleColor)
        assertEquals("$tag selection.background", expectedZ.iconBlue.copy(alpha = if (dark) 0.30f else 0.22f), resolved.selectionColors.backgroundColor)
        assertEquals("$tag navigationBarScrim", if (dark) Color(0x801B1B1B) else Color(0xE6FFFFFF), resolved.navigationBarScrim)
    }

    @Test
    fun `two art styles map to distinct parallel specs with their own defaults and icons`() {
        assertEquals(2, ArtStyle.entries.size)
        val doodle = ArtStyle.Doodle.spec()
        val watercolor = ArtStyle.Watercolor.spec()
        assertNotEquals(doodle, watercolor)
        assertEquals(ArtStyle.Doodle, doodle.artStyle)
        assertEquals(ArtStyle.Watercolor, watercolor.artStyle)
        assertEquals(DoodleDisplay, doodle.defaultFont)
        assertEquals(androidx.compose.ui.text.font.FontFamily.Default, watercolor.defaultFont)
        assertEquals(FontMode.System, ArtStyle.Watercolor.defaultFont)
        assertEquals(FontMode.Doodle, ArtStyle.Doodle.defaultFont)
        // 独立新国风体字体仍可显式解析，不依赖 Guofeng 皮肤枚举。
        assertEquals(GuofengDisplay, FontMode.Guofeng.fontFamily())

        for (icon in com.tangzhuo.zcode.ui.icons.DoodleIcon.values()) {
            val doodleRes = doodle.icons.resolve(icon)
            val watercolorRes = watercolor.icons.resolve(icon)
            assertEquals("涂鸦图标资源 $icon", icon.res, doodleRes)
            assertEquals("水彩图标资源 $icon", icon.watercolor().res, watercolorRes)
            assertNotEquals("水彩和涂鸦不能共用资源 $icon", watercolorRes, doodleRes)
        }
        for (style in ArtStyle.entries) {
            when (style) {
                ArtStyle.Doodle -> assertSame(doodle, style.spec())
                ArtStyle.Watercolor -> assertSame(watercolor, style.spec())
            }
        }
    }

    @Test
    fun `watercolor is distinct from doodle in both brightness modes`() {
        val watercolor = ArtStyle.Watercolor.spec()
        for (dark in listOf(false, true)) {
            val w = watercolor.resolve(dark)
            val other = ArtStyle.Doodle.spec().resolve(dark)
            val tag = "watercolor/doodle/${if (dark) "dark" else "light"}"
            assertNotEquals("$tag ZCode 色板不能相同", other.zcode, w.zcode)
            assertNotEquals("$tag Material 背景不能相同", other.material.background, w.material.background)
            assertNotEquals("$tag 皮肤色不能相同", other.skin, w.skin)
            assertNotEquals("$tag 角色色不能相同", other.roles, w.roles)
            assertNotEquals("$tag 原生皮肤不能相同", other.nativeSkin, w.nativeSkin)
            assertNotEquals("$tag 选区手柄不能相同", other.selectionColors.handleColor, w.selectionColors.handleColor)
            assertNotEquals("$tag 导航条 scrim 不能相同", other.navigationBarScrim, w.navigationBarScrim)
        }
        assertNotEquals("水彩浅深两套色板不能相同", watercolor.resolve(false).zcode, watercolor.resolve(true).zcode)
        assertNotEquals(watercolor.resolve(false).material.background, watercolor.resolve(true).material.background)
    }

    @Test
    fun `all four style and brightness combinations resolve consistently`() {
        for (style in ArtStyle.entries) {
            for (dark in listOf(false, true)) {
                assertComplete(style, dark, style.spec().resolve(dark))
            }
        }
        for (dark in listOf(false, true)) {
            val doodle = ArtStyle.Doodle.spec().resolve(dark)
            val watercolor = ArtStyle.Watercolor.spec().resolve(dark)
            assertNotEquals(doodle.zcode, watercolor.zcode)
            assertNotEquals(doodle.material.background, watercolor.material.background)
            assertNotEquals(doodle.skin, watercolor.skin)
        }
    }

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

        val light = ArtStyle.Doodle.spec().resolve(false).zcode
        val dark = ArtStyle.Doodle.spec().resolve(true).zcode
        assertEquals(LightZCode, light)
        assertEquals(DarkZCode, dark)
        assertEquals(hex(0xFF000000), light.brand)
        assertEquals(hex(0xFFFFFFFF), dark.brand)
        assertEquals(hex(0xFFFFFFFF), light.card)
        assertEquals(hex(0xFF2B2B2B), dark.card)
        assertFalse(light.isDark)
        assertTrue(dark.isDark)

        assertMaterialMatches("doodle/light", material(false), ArtStyle.Doodle.spec().resolve(false).material)
        assertMaterialMatches("doodle/dark", material(true), ArtStyle.Doodle.spec().resolve(true).material)
    }

    @Test
    fun `isDark uses the explicit dark flag instead of the brand color`() {
        for (style in ArtStyle.entries) {
            val light = style.spec().resolve(false).zcode
            val dark = style.spec().resolve(true).zcode
            assertFalse(light.isDark)
            assertTrue(dark.isDark)
            assertFalse(light.copy(brand = Color.White).isDark)
            assertTrue(dark.copy(brand = Color.Black).isDark)
        }
    }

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
                assertContrast("$tag material onError/error", m.onError, m.error, 3.0)
                assertContrast("$tag skin ink/background", composite(r.skin.ink, m.background), m.background, 4.5)
                assertContrast("$tag skin ink/card", composite(r.skin.ink, m.surface), m.surface, 4.5)
                assertContrast("$tag activeTabText/background", r.roles.activeTabText, m.background, 4.5)
                assertContrast("$tag activeTabText/activeTabFill", r.roles.activeTabText, composite(r.roles.activeTabFill, m.background), 4.5)
                assertContrast("$tag dockActiveText/card", r.roles.dockActiveText, m.surface, 4.5)
                assertContrast("$tag fieldBorderFocused/card", r.roles.fieldBorderFocused, m.surface, 3.0)
                assertContrast("$tag switchTrackOn/background", r.roles.switchTrackOn, m.background, 3.0)
                val checkedFill = composite(r.roles.checkboxCheckedFill, m.background)
                assertContrast("$tag checkboxCheckTint/checkedFill", r.roles.checkboxCheckTint, checkedFill, 3.0)
            }
        }
    }
}
