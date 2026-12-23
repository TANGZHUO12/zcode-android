package com.tangzhuo.zcode.ui.theme

import androidx.compose.ui.graphics.Color
import com.tangzhuo.zcode.data.ArtStyle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * 水彩极简色板的纯 JVM 测试：浅 / 深两套 token 的关键值、它们和 ZCodeColors / Material 的映射，
 * 以及对比度——正文 ≥ 4.5:1，功能性非正文（墨线、图标、状态、图表）≥ 3:1。
 * 通用的那几条（所有风格一起跑）在 [ArtStylePaletteTest]，这里管水彩自己的组合。
 */
class WatercolorPaletteTest {

    private fun hex(value: Long): Color = Color(value.toInt())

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

    private val watercolor: ArtStyle = ArtStyle.entries.first { it.key == "watercolor" }

    // ── 设计 token ───────────────────────────────────────────────────────────

    @Test
    fun `core tokens follow the approved light and dark palette`() {
        val light = watercolorColors(dark = false)
        assertEquals(hex(0xFFFBFAF6), light.paper)
        assertEquals(hex(0xFFFFFFFF), light.paperRaised)
        assertEquals(hex(0xFFF1F7FA), light.paperWash)
        assertEquals(hex(0xFF24323A), light.ink)
        assertEquals(hex(0xFF4F8FB9), light.waterBlue)
        assertEquals(hex(0xFF2F6A90), light.waterBlueInk)
        assertEquals(hex(0xFF7FB069), light.accentGreen)
        assertEquals(hex(0xFFE3B04B), light.accentYellow)
        assertEquals(hex(0xFFE8A09A), light.accentPink)
        assertFalse(light.dark)

        val dark = watercolorColors(dark = true)
        assertEquals(hex(0xFF172229), dark.paper)
        assertEquals(hex(0xFF213038), dark.paperRaised)
        assertEquals(hex(0xFF283C47), dark.paperWash)
        assertEquals(hex(0xFFF1F0E9), dark.ink)
        assertEquals(hex(0xFF9CCDE8), dark.waterBlue)
        assertEquals(hex(0xFF9CCDE8), dark.waterBlueInk)
        assertEquals(hex(0xFFA8CF9D), dark.accentGreen)
        assertEquals(hex(0xFFE2BD7C), dark.accentYellow)
        assertEquals(hex(0xFFE8B4B0), dark.accentPink)
        assertTrue(dark.dark)
    }

    @Test
    fun `light and dark are two separate palettes, not an inversion`() {
        val light = watercolorColors(dark = false)
        val dark = watercolorColors(dark = true)
        assertTrue("浅色是暖纸白", luminance(light.paper) > 0.9)
        assertTrue("深色是墨蓝灰，不是纯黑", luminance(dark.paper) in 0.005..0.05)
        assertTrue("浅色墨线是深墨", luminance(light.ink) < 0.05)
        assertTrue("深色墨线是米白", luminance(dark.ink) > 0.8)
        // 按钮（面量自落地的素材）：主按钮浅深都是浅水蓝面配深字；危险按钮浅深都是珊瑚面配深字；
        // 次按钮浅色是浅面配深字、深色是深面配米白字（它走 Material 的 onSurface）。
        assertTrue(luminance(light.buttonPrimaryFace) > 0.5f && luminance(dark.buttonPrimaryFace) > 0.5f)
        assertTrue(luminance(light.buttonPrimaryText) < 0.05f && luminance(dark.buttonPrimaryText) < 0.05f)
        assertTrue(luminance(light.buttonDangerFace) in 0.3f..0.5f && luminance(dark.buttonDangerFace) in 0.3f..0.5f)
        assertTrue(luminance(light.buttonDangerText) < 0.05f && luminance(dark.buttonDangerText) < 0.05f)
        assertTrue(luminance(light.buttonSecondaryFace) > 0.7f && luminance(dark.buttonSecondaryFace) < 0.1f)
        // 每一类颜色浅深都各调过（没有哪一项是抄过来的）。
        for ((name, a, b) in listOf(
            Triple("paper", light.paper, dark.paper), Triple("ink", light.ink, dark.ink), Triple("line", light.line, dark.line),
            Triple("leaf", light.leaf, dark.leaf), Triple("amber", light.amber, dark.amber),
            Triple("rose", light.rose, dark.rose), Triple("violet", light.violet, dark.violet), Triple("terminal", light.terminal, dark.terminal),
            Triple("buttonPrimaryFace", light.buttonPrimaryFace, dark.buttonPrimaryFace), Triple("buttonDangerFace", light.buttonDangerFace, dark.buttonDangerFace),
        )) {
            assertNotEquals("$name 浅深不该是同一个值", a, b)
        }
    }

    @Test
    fun `zcode colors, material scheme and legacy skin all come from the same tokens`() {
        for (dark in listOf(false, true)) {
            val c = watercolorColors(dark)
            val z = watercolorZCodeColors(dark)
            val m = watercolorMaterial(dark)
            val skin = watercolorDoodleColors(dark)
            val tag = if (dark) "dark" else "light"
            assertEquals("$tag isDark", dark, z.isDark)
            assertEquals("$tag dark flag survives a brand swap", dark, z.copy(brand = if (dark) Color.Black else Color.White).isDark)
            assertEquals(c.waterBlueInk, z.brand)
            assertEquals(c.waterBlueWash, z.accent)
            assertEquals(c.paper, m.background)
            assertEquals(c.paperRaised, m.surface)
            assertEquals(c.waterBlueInk, m.primary)
            assertEquals(c.leaf, m.secondary)
            assertEquals(c.amber, m.tertiary)
            assertEquals(c.coralInk, m.error)
            assertEquals(c.line, m.outline)
            assertEquals(c.hairline, m.outlineVariant)
            assertEquals(Color.Transparent, m.surfaceTint)
            assertEquals(c.chart1 to c.chart5, z.usageChart1 to z.usageChart5)
            assertEquals(c.ink, skin.ink)
            assertEquals(c.line, skin.inkSoft)
            assertEquals(c.inkMuted, skin.inkFaint)
            assertEquals(c.waterBlueInk, skin.blue)
            assertEquals(c.coralInk, skin.red)
            assertEquals(c.amber, skin.yellow)
            assertEquals(c.leaf, skin.green)
            // 旧页面的淡墨和补笔是带不透明度的，压在纸面上才对。
            assertTrue("$tag inkEcho 带不透明度", skin.inkEcho.alpha in 0.1f..0.6f)
            assertTrue("$tag highlight 带不透明度", skin.highlight.alpha < 1f)
            assertTrue("$tag selectedInk 带不透明度", skin.selectedInk.alpha < 1f)
        }
    }

    // ── 对比度：正文 ≥ 4.5 ───────────────────────────────────────────────────

    @Test
    fun `watercolor body text contrast is at least 4_5 in both brightness modes`() {
        for (dark in listOf(false, true)) {
            val c = watercolorColors(dark)
            val tag = if (dark) "dark" else "light"
            // 页面、卡片、面板、承托上的主 / 次文字
            for ((surfaceName, surface) in listOf("paper" to c.paper, "paperRaised" to c.paperRaised, "panel" to c.panel, "paperWash" to c.paperWash)) {
                assertContrast("$tag ink/$surfaceName", c.ink, surface, 4.5)
                assertContrast("$tag inkMuted/$surfaceName", c.inkMuted, surface, 4.5)
            }
            // 行动面 / 状态面当底色时的内容
            assertContrast("$tag onWaterBlueInk/waterBlueInk", c.onWaterBlueInk, c.waterBlueInk, 4.5)
            assertContrast("$tag onCoralInk/coralInk", c.onCoralInk, c.coralInk, 4.5)
            // 按钮贴图上的字，对着量自素材的按钮面：主按钮、危险按钮是主题给的字色；次按钮沿用 Material 的 onSurface（墨色）。
            assertContrast("$tag buttonPrimaryText/buttonPrimaryFace", c.buttonPrimaryText, c.buttonPrimaryFace, 4.5)
            assertContrast("$tag buttonDangerText/buttonDangerFace", c.buttonDangerText, c.buttonDangerFace, 4.5)
            assertContrast("$tag onSurface/buttonSecondaryFace", watercolorMaterial(dark).onSurface, c.buttonSecondaryFace, 4.5)
            // 落地的按钮面和它们的字色：浅深都是浅面深字（次按钮在深色下是深面浅字）。
            assertEquals("$tag 主按钮的字是深墨", hex(0xFF12232B), c.buttonPrimaryText)
            assertTrue(luminance(c.buttonPrimaryFace) > 0.5f)
            assertTrue(luminance(c.buttonDangerFace) in 0.3f..0.5f)
            // 有色文字当文字时
            assertContrast("$tag waterBlueInk/paper", c.waterBlueInk, c.paper, 4.5)
            assertContrast("$tag waterBlueInk/paperRaised", c.waterBlueInk, c.paperRaised, 4.5)
            assertContrast("$tag leaf/paper", c.leaf, c.paper, 4.5)
            assertContrast("$tag amber/paper", c.amber, c.paper, 4.5)
            assertContrast("$tag coralInk/paper", c.coralInk, c.paper, 4.5)
            assertContrast("$tag coralInk/paperRaised", c.coralInk, c.paperRaised, 4.5)
            assertContrast("$tag violet/paper", c.violet, c.paper, 4.5)
            // 浅底上的状态文字 / 提示
            assertContrast("$tag leaf/leafWash", c.leaf, c.leafWash, 4.5)
            assertContrast("$tag amber/amberWash", c.amber, c.amberWash, 4.5)
            assertContrast("$tag coralInk/coralWash", c.coralInk, c.coralWash, 4.5)
            assertContrast("$tag rose/roseWash", c.rose, c.roseWash, 4.5)
            assertContrast("$tag violet/violetWash", c.violet, c.violetWash, 4.5)
            assertContrast("$tag waterBlueInk/waterBlueWash", c.waterBlueInk, c.waterBlueWash, 4.5)
            assertContrast("$tag inkMuted/paperWashStrong", c.inkMuted, c.paperWashStrong, 4.5)
            assertContrast("$tag leaf/paperWash", c.leaf, c.paperWash, 4.5)
            assertContrast("$tag tooltipForeground/tooltip", c.tooltipForeground, c.tooltip, 4.5)
            assertContrast("$tag ink/markdownInlineCode", c.ink, c.paperWashStrong, 4.5)
            // 提及标签前景（小字）
            for ((name, fg, bg) in listOf(
                Triple("fileNode", c.leaf, c.leafWash),
                Triple("skillNode", c.amber, c.amberWash),
                Triple("commandNode", c.inkMuted, c.paperWashStrong),
                Triple("subagentNode", c.violet, c.violetWash),
                Triple("sessionNode", c.rose, c.roseWash),
                Triple("pluginNode", c.waterBlueInk, c.waterBlueWash),
            )) {
                assertContrast("$tag $name", fg, bg, 4.5)
            }
        }
    }

    // ── 对比度：功能性非正文 ≥ 3 ─────────────────────────────────────────────

    @Test
    fun `watercolor non-body contrast is at least 3 in both brightness modes`() {
        for (dark in listOf(false, true)) {
            val c = watercolorColors(dark)
            val tag = if (dark) "dark" else "light"
            // 功能性墨线 / 控件边界：所有主要表面都 ≥ 3:1
            for ((surfaceName, surface) in listOf(
                "paper" to c.paper, "paperRaised" to c.paperRaised, "panel" to c.panel, "paperWash" to c.paperWash,
                "paperWashStrong" to c.paperWashStrong, "paperDeep" to c.paperDeep, "menu" to c.menu,
            )) {
                assertContrast("$tag line/$surfaceName", c.line, surface, 3.0)
            }
            // 更淡的说明字、占位字
            for ((surfaceName, surface) in listOf("paper" to c.paper, "paperRaised" to c.paperRaised, "paperWash" to c.paperWash, "paperWashStrong" to c.paperWashStrong, "menu" to c.menu)) {
                assertContrast("$tag inkFaint/$surfaceName", c.inkFaint, surface, 3.0)
            }
            // 勾选框 / 开关
            assertContrast("$tag check tint/checkedFill", c.onWaterBlueInk, c.waterBlueInk, 3.0)
            val track = if (dark) c.waterBlueInk else c.waterBlue
            val thumb = if (dark) c.onWaterBlueInk else c.onWaterBlue
            assertContrast("$tag switchTrackOn/paper", track, c.paper, 3.0)
            assertContrast("$tag thumb/switchTrackOn", thumb, track, 3.0)
            assertContrast("$tag thumb/switchTrackOff", thumb, c.line, 3.0)
            // 图表分段色：卡片底上 ≥ 3:1
            listOf(c.chart1, c.chart2, c.chart3, c.chart4, c.chart5).forEachIndexed { index, color ->
                assertContrast("$tag chart${index + 1}/paperRaised", color, c.paperRaised, 3.0)
            }
            // Material 的描边
            assertContrast("$tag material outline/background", c.line, c.paper, 3.0)
            assertContrast("$tag material outline/surface", c.line, c.paperRaised, 3.0)
        }
    }

    // ── 晕染色 ───────────────────────────────────────────────────────────────

    @Test
    fun `each accent maps to its own flat color and its own stroke texture`() {
        val colors = listOf(ArtAccent.Blue, ArtAccent.Green, ArtAccent.Yellow, ArtAccent.Pink, ArtAccent.Purple).map { watercolorColors(dark = false).accentColor(it) }
        assertEquals("五种晕染色互不相同", 5, colors.distinct().size)
        val textures = ArtAccent.entries.map { it.texture() }
        assertEquals("五种晕染各有一张笔触贴图", 5, textures.distinct().size)
        for (dark in listOf(false, true)) {
            val c = watercolorColors(dark)
            for (accent in ArtAccent.entries) {
                val wash = c.accentWash(accent)
                assertTrue("$accent 的淡底带不透明度", wash.alpha in 0.1f..0.6f)
                assertEquals("$accent 的淡底是主色带不透明度", c.accentColor(accent).copy(alpha = if (dark) 0.26f else 0.22f), wash)
            }
        }
        // 水彩点的贴图浅深共用一张。
        assertTrue(WatercolorTextureId.Loading.sharedAcrossBrightness)
    }

    @Test
    fun `surface text colors are only given for textured solid buttons`() {
        val spec = watercolor.spec()
        for (dark in listOf(false, true)) {
            val c = watercolorColors(dark)
            assertEquals(c.buttonPrimaryText, spec.surfaceTextColor(ArtSurface.ButtonPrimary, dark))
            assertEquals(c.buttonDangerText, spec.surfaceTextColor(ArtSurface.ButtonDanger, dark))
            for (surface in listOf(ArtSurface.Card, ArtSurface.Dialog, ArtSurface.Menu, ArtSurface.Input, ArtSurface.ButtonSecondary, ArtSurface.ButtonOutline, ArtSurface.ButtonGhost)) {
                assertNull("$surface 沿用调用方的 Material 颜色", spec.surfaceTextColor(surface, dark))
            }
        }
    }
}
