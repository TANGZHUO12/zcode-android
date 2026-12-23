package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.StringsSettingsEn
import com.tangzhuo.zcode.ui.StringsSettingsTable
import com.tangzhuo.zcode.ui.Texts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 美术风格与界面字体偏好模型（两风格：时尚涂鸦 / 水彩极简；新国风体为保留的独立字体）的纯行为测试。
 * 直接验证从存储键解析、写回键值、模拟持久化后重读、历史/异常风格键非破坏回退、字体菜单显式覆盖。
 */
class ArtStylePreferenceTest {

    private val artStyleKey = ArtStylePreference.KEY_ART_STYLE
    private val fontKey = ArtStylePreference.KEY_UI_FONT

    private fun apply(raw: Map<String, String?>, write: Pair<String, String>): Map<String, String?> = raw + write

    @Test
    fun `fresh install and old users without keys stay on doodle with no font override`() {
        val preference = ArtStylePreference.fromKeys(null, null)
        assertEquals(ArtStyle.Doodle, preference.artStyle)
        assertNull(preference.fontOverride)
        assertEquals(FontMode.Doodle, preference.effectiveFont)
        assertEquals("zcode-ui-art-style", artStyleKey)
        assertEquals("zcode-ui-font", fontKey)
    }

    @Test
    fun `retired ukiyoe and abnormal guofeng art keys fall back to Doodle without touching stored font or map`() {
        val table = mapOf(
            "ukiyoe, no font" to (mapOf(artStyleKey to "ukiyoe") to FontMode.Doodle),
            "ukiyoe + guofeng" to (mapOf(artStyleKey to "ukiyoe", fontKey to "guofeng") to FontMode.Guofeng),
            "ukiyoe + system" to (mapOf(artStyleKey to "ukiyoe", fontKey to "system") to FontMode.System),
            "ukiyoe + doodle" to (mapOf(artStyleKey to "ukiyoe", fontKey to "doodle") to FontMode.Doodle),
            "guofeng + system" to (mapOf(artStyleKey to "guofeng", fontKey to "system") to FontMode.System),
        )
        for ((label, entry) in table) {
            val raw = entry.first
            val snapshot = raw.toMap()
            val parsed = ArtStylePreference.fromKeys(raw[artStyleKey], raw[fontKey])
            assertEquals("$label 应回退涂鸦", ArtStyle.Doodle, parsed.artStyle)
            assertEquals("$label 字体规则", entry.second, parsed.effectiveFont)
            // 非破坏：纯解析不修改原 map，也不偷偷写入字体键或把风格键改写掉。
            assertEquals("$label 原存储不被改写", snapshot, raw)
            if (fontKey in raw) assertEquals(raw[fontKey], parsed.fontOverride?.key)
        }
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey("ukiyoe"))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey("guofeng"))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey(null))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey(""))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey("Guofeng"))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey("nonsense"))
    }

    @Test
    fun `only two selectable art styles exist and ArtStyle enum never exposes Guofeng`() {
        assertEquals(2, ArtStyle.entries.size)
        assertEquals(listOf("doodle", "watercolor"), ArtStyle.entries.map { it.key })
        assertFalse(ArtStyle.entries.any { it.name == "Guofeng" || it.key == "ukiyoe" })
    }

    @Test
    fun `invalid font values are not treated as explicit override`() {
        assertNull(FontMode.overrideFromKey(null))
        assertNull(FontMode.overrideFromKey(""))
        assertNull(FontMode.overrideFromKey("GUOFENG"))
        assertNull(FontMode.overrideFromKey(" serif "))
        assertEquals(FontMode.Doodle, FontMode.overrideFromKey("doodle"))
        assertEquals(FontMode.System, FontMode.overrideFromKey("system"))
        assertEquals(FontMode.Guofeng, FontMode.overrideFromKey("guofeng"))

        val badFontWatercolor = ArtStylePreference.fromKeys("watercolor", "serif")
        assertNull(badFontWatercolor.fontOverride)
        assertEquals(FontMode.System, badFontWatercolor.effectiveFont)
    }

    @Test
    fun `watercolor defaults to system font while explicit override survives style switches`() {
        assertEquals(3, FontMode.entries.size)
        assertEquals(FontMode.System, ArtStyle.Watercolor.defaultFont)
        assertEquals(FontMode.Doodle, ArtStyle.Doodle.defaultFont)

        val following = ArtStylePreference.fromKeys(null, null).withArtStyle(ArtStyle.Watercolor)
        assertEquals(FontMode.System, following.effectiveFont)
        assertNull(following.fontOverride)
        assertEquals(FontMode.Doodle, following.withArtStyle(ArtStyle.Doodle).effectiveFont)

        // 显式选过的三种字体在水彩和涂鸦之间切换都不被改写。
        for (font in FontMode.entries) {
            val explicit = ArtStylePreference.fromKeys("doodle", font.key).withArtStyle(ArtStyle.Watercolor)
            assertEquals(font, explicit.fontOverride)
            assertEquals(font, explicit.effectiveFont)
            assertEquals(font, explicit.withArtStyle(ArtStyle.Doodle).effectiveFont)
        }
    }

    @Test
    fun `tapping current default font item in menu still forms explicit override and persists font key`() {
        // 水彩默认是跟随系统：没选过字体时显示 System，用户点当前显示的「跟随系统」必须落显式 system。
        val watercolorFollowing = ArtStylePreference.fromKeys("watercolor", null)
        assertEquals(FontMode.System, watercolorFollowing.effectiveFont)
        assertNull(watercolorFollowing.fontOverride)

        val selectedSystem = watercolorFollowing.withMenuFontSelection("system")
        assertEquals(FontMode.System, selectedSystem.fontOverride)
        val write = ArtStylePreference.fontWrite(ArtStylePreference.fontFromMenuKey("system")!!)
        assertEquals(fontKey to "system", write)
        assertFalse(write.first == artStyleKey)

        // 模拟写入 SharedPreferences 后重读：显式 system 已存，之后切回涂鸦仍是跟随系统（不退回涂鸦体）。
        val stored = apply(mapOf(artStyleKey to "watercolor"), write)
        val reloaded = ArtStylePreference.fromKeys(stored[artStyleKey], stored[fontKey])
        assertEquals(FontMode.System, reloaded.fontOverride)
        val switchedBack = reloaded.withArtStyle(ArtStyle.Doodle)
        assertEquals(FontMode.System, switchedBack.effectiveFont)

        // 涂鸦默认涂鸦体：点当前默认项「涂鸦体」同样形成显式 doodle 覆盖，切到水彩后仍是涂鸦体。
        val doodleSelected = ArtStylePreference.fromKeys("doodle", null).withMenuFontSelection("doodle")
        assertEquals(FontMode.Doodle, doodleSelected.fontOverride)
        val doodlePersisted = apply(emptyMap(), ArtStylePreference.fontWrite(ArtStylePreference.fontFromMenuKey("doodle")!!))
        val afterSwitchToWc = ArtStylePreference.fromKeys("watercolor", doodlePersisted[fontKey])
        assertEquals(FontMode.Doodle, afterSwitchToWc.effectiveFont)

        // 新国风体显式选择同样保留；非法菜单 key 不产生覆盖。
        assertEquals(FontMode.Guofeng, ArtStylePreference.fromKeys("doodle", null).withMenuFontSelection("guofeng").fontOverride)
        val unchanged = watercolorFollowing.withMenuFontSelection("not-a-font")
        assertEquals(watercolorFollowing, unchanged)
        assertNull(ArtStylePreference.fontFromMenuKey(null))
        assertNull(ArtStylePreference.fontFromMenuKey("unknown"))
    }

    @Test
    fun `setArtStyle writes only art style key and never clears legacy ukiyoe or font key on read`() {
        val legacyStore = mutableMapOf<String, String?>(artStyleKey to "ukiyoe", fontKey to "guofeng")
        val before = legacyStore.toMap()
        val parsed = ArtStylePreference.fromKeys(legacyStore[artStyleKey], legacyStore[fontKey])
        assertEquals(before, legacyStore)
        assertEquals(ArtStyle.Doodle, parsed.artStyle)
        assertEquals(FontMode.Guofeng, parsed.effectiveFont)

        // 用户下一次主动选水彩：只写风格键为 watercolor，字体键 guofeng 原样保留。
        val (k, v) = ArtStylePreference.artStyleWrite(ArtStyle.Watercolor)
        assertEquals("zcode-ui-art-style", k)
        assertEquals("watercolor", v)
        legacyStore[k] = v
        assertEquals("guofeng", legacyStore[fontKey])
        val after = ArtStylePreference.fromKeys(legacyStore[artStyleKey], legacyStore[fontKey])
        assertEquals(ArtStyle.Watercolor, after.artStyle)
        assertEquals(FontMode.Guofeng, after.effectiveFont)
    }

    @Test
    fun `art style and font names are bilingual and Guofeng skin strings are gone while font strings remain`() {
        val cjk = Regex("[\\u3400-\\u9fff]")
        assertEquals("水彩极简", StringsSettingsTable.APPEARANCE_ART_STYLE_WATERCOLOR)
        assertEquals("Watercolor Minimal", StringsSettingsEn.APPEARANCE_ART_STYLE_WATERCOLOR)
        assertEquals(2, listOf(StringsSettingsTable.APPEARANCE_ART_STYLE_DOODLE, StringsSettingsTable.APPEARANCE_ART_STYLE_WATERCOLOR).distinct().size)
        assertEquals(2, listOf(StringsSettingsEn.APPEARANCE_ART_STYLE_DOODLE, StringsSettingsEn.APPEARANCE_ART_STYLE_WATERCOLOR).distinct().size)
        // 新国风体的字体文案保留中英文。
        assertEquals("新国风体", Texts.SETTINGS_UI_FONT_GUOFENG)

        try {
            AppLanguage.current = AppLanguage.ZH_CN
            assertEquals("水彩极简", StringsSettings.APPEARANCE_ART_STYLE_WATERCOLOR)
            assertEquals("时尚涂鸦", StringsSettings.APPEARANCE_ART_STYLE_DOODLE)
            AppLanguage.current = AppLanguage.EN_US
            for (value in listOf(
                StringsSettings.APPEARANCE_ART_STYLE,
                StringsSettings.APPEARANCE_ART_STYLE_DESCRIPTION,
                StringsSettings.APPEARANCE_ART_STYLE_DOODLE,
                StringsSettings.APPEARANCE_ART_STYLE_WATERCOLOR,
                Texts.SETTINGS_UI_FONT_GUOFENG,
            )) {
                assertTrue(value.isNotBlank())
                assertFalse("英文界面不应残留中文：$value", cjk.containsMatchIn(value))
            }
            assertEquals("Watercolor Minimal", StringsSettings.APPEARANCE_ART_STYLE_WATERCOLOR)
            assertEquals("New Guofeng", Texts.SETTINGS_UI_FONT_GUOFENG)
            assertNotEquals(StringsSettings.APPEARANCE_ART_STYLE_DOODLE, StringsSettings.APPEARANCE_ART_STYLE_WATERCOLOR)
        } finally {
            AppLanguage.current = AppLanguage.ZH_CN
        }
    }
}
