package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.ui.StringsSettingsEn
import com.tangzhuo.zcode.ui.StringsSettingsTable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 美术风格和界面字体的偏好模型（1.7.6「国风简约」）：两个键各存各的，
 * 解析规则和「切风格不覆盖显式字体」全在纯模型里（不依赖 Android SharedPreferences，纯 JVM 可测）。
 */
class ArtStylePreferenceTest {

    private val artStyleKey = ArtStylePreference.KEY_ART_STYLE
    private val fontKey = ArtStylePreference.KEY_UI_FONT

    /** 模拟把纯写模型给出的一组键值落到存储里（SharedPreferences 写的就是这一对）。 */
    private fun apply(raw: Map<String, String?>, write: Pair<String, String>): Map<String, String?> = raw + write

    @Test
    fun `fresh install and old users without keys stay on doodle with no font override`() {
        val preference = ArtStylePreference.fromKeys(null, null)
        assertEquals(ArtStyle.Doodle, preference.artStyle)
        assertNull(preference.fontOverride)
        assertEquals(FontMode.Doodle, preference.effectiveFont)
        // 两个键名：风格是新键，字体沿用已有的 zcode-ui-font（老用户显式选过的不丢）。
        assertEquals("zcode-ui-art-style", artStyleKey)
        assertEquals("zcode-ui-font", fontKey)
    }

    @Test
    fun `unknown values are ignored instead of turning into an explicit choice`() {
        // 两个键都是认不出的值：风格回落时尚涂鸦，字体算没有覆盖。
        val unknownBoth = ArtStylePreference.fromKeys("nonsense", "serif")
        assertEquals(ArtStyle.Doodle, unknownBoth.artStyle)
        assertNull(unknownBoth.fontOverride)
        assertEquals(FontMode.Doodle, unknownBoth.effectiveFont)

        // 国风风格 + 认不出的字体值：不是覆盖，也不是回落涂鸦体，而是跟风格的默认字体。
        val guofengBadFont = ArtStylePreference.fromKeys(ArtStyle.Guofeng.key, "not-a-font")
        assertEquals(ArtStyle.Guofeng, guofengBadFont.artStyle)
        assertNull(guofengBadFont.fontOverride)
        assertEquals(FontMode.Guofeng, guofengBadFont.effectiveFont)
    }

    @Test
    fun `invalid keys and values parse as no override or the default style`() {
        assertNull(FontMode.overrideFromKey(null))
        assertNull(FontMode.overrideFromKey(""))
        assertNull(FontMode.overrideFromKey("GUOFENG"))
        assertNull(FontMode.overrideFromKey(" serif "))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey(null))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey(""))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey("ukiyoe2"))
        // 已知值能认出来。
        assertEquals(FontMode.Doodle, FontMode.overrideFromKey("doodle"))
        assertEquals(FontMode.System, FontMode.overrideFromKey("system"))
        assertEquals(FontMode.Guofeng, FontMode.overrideFromKey("guofeng"))
        assertEquals(ArtStyle.Doodle, ArtStyle.fromKey("doodle"))
        assertEquals(ArtStyle.Guofeng, ArtStyle.fromKey("ukiyoe"))
    }

    @Test
    fun `each art style has its own default font`() {
        assertEquals(FontMode.Doodle, ArtStyle.Doodle.defaultFont)
        assertEquals(FontMode.Guofeng, ArtStyle.Guofeng.defaultFont)
        // 没有字体键时实际字体 = 风格默认字体。
        assertEquals(FontMode.Doodle, ArtStylePreference.fromKeys(ArtStyle.Doodle.key, null).effectiveFont)
        assertEquals(FontMode.Guofeng, ArtStylePreference.fromKeys(ArtStyle.Guofeng.key, null).effectiveFont)
    }

    @Test
    fun `no override follows the art style, an explicit override survives switching art style`() {
        // 没选过字体：换风格，实际字体跟着风格默认走。
        val following = ArtStylePreference.fromKeys(null, null).withArtStyle(ArtStyle.Guofeng)
        assertEquals(FontMode.Guofeng, following.effectiveFont)
        assertEquals(FontMode.Doodle, following.withArtStyle(ArtStyle.Doodle).effectiveFont)

        // 显式选了跟随系统：切到国风也不变成新国风体，切回涂鸦也不变成涂鸦体。
        val system = ArtStylePreference.fromKeys(ArtStyle.Doodle.key, "system")
        assertEquals(FontMode.System, system.effectiveFont)
        val switched = system.withArtStyle(ArtStyle.Guofeng)
        assertEquals(ArtStyle.Guofeng, switched.artStyle)
        assertEquals(FontMode.System, switched.fontOverride)
        assertEquals(FontMode.System, switched.effectiveFont)

        // 在时尚涂鸦下显式选新国风体、在国风下显式选涂鸦体，都不被风格切换覆盖。
        assertEquals(FontMode.Guofeng, ArtStylePreference.fromKeys(ArtStyle.Doodle.key, "guofeng").effectiveFont)
        assertEquals(FontMode.Doodle, ArtStylePreference.fromKeys(ArtStyle.Guofeng.key, "doodle").effectiveFont)
    }

    @Test
    fun `old doodle and system font keys count as explicit choices`() {
        // 升级前只有 zcode-ui-font、没有风格键：键里存的 doodle/system 就是用户显式选过的，切风格不被覆盖。
        val oldDoodle = ArtStylePreference.fromKeys(null, "doodle")
        assertEquals(ArtStyle.Doodle, oldDoodle.artStyle)
        assertEquals(FontMode.Doodle, oldDoodle.fontOverride)
        assertEquals(FontMode.Doodle, oldDoodle.withArtStyle(ArtStyle.Guofeng).effectiveFont)

        val oldSystem = ArtStylePreference.fromKeys(null, "system")
        assertEquals(ArtStyle.Doodle, oldSystem.artStyle)
        assertEquals(FontMode.System, oldSystem.fontOverride)
        assertEquals(FontMode.System, oldSystem.withArtStyle(ArtStyle.Guofeng).effectiveFont)
    }

    @Test
    fun `setArtStyle writes only the art style key and never the font key`() {
        // 换风格时纯写模型只给出一个键值，而且不是字体键。
        val write = ArtStylePreference.artStyleWrite(ArtStyle.Guofeng)
        assertEquals(artStyleKey, write.first)
        assertEquals("ukiyoe", write.second)
        assertFalse(write.first == fontKey)

        // 模拟落盘后重新解析：原来显式选的 system 还在，切风格后仍是 system。
        val oldSystem = mapOf<String, String?>(fontKey to "system")
        val afterSwitch = apply(oldSystem, write)
        assertTrue(afterSwitch.containsKey(artStyleKey))
        assertEquals("system", afterSwitch[fontKey])
        assertEquals(FontMode.System, ArtStylePreference.fromKeys(afterSwitch[artStyleKey], afterSwitch[fontKey]).effectiveFont)

        // 原来没存字体键：切风格只多出风格键，字体键仍然不存在（不会顺手写成 doodle），实际字体跟新风格默认。
        val noFont = emptyMap<String, String?>()
        val afterSwitchNoFont = apply(noFont, write)
        assertFalse(afterSwitchNoFont.containsKey(fontKey))
        val parsed = ArtStylePreference.fromKeys(afterSwitchNoFont[artStyleKey], afterSwitchNoFont[fontKey])
        assertEquals(ArtStyle.Guofeng, parsed.artStyle)
        assertNull(parsed.fontOverride)
        assertEquals(FontMode.Guofeng, parsed.effectiveFont)
    }

    @Test
    fun `setFont writes only the font key and leaves the art style untouched`() {
        val write = ArtStylePreference.fontWrite(FontMode.Guofeng)
        assertEquals(fontKey, write.first)
        assertEquals("guofeng", write.second)
        assertFalse(write.first == artStyleKey)

        // 模拟落盘后重新解析：风格键原样保留，只有字体覆盖变了。
        val raw = mapOf<String, String?>(artStyleKey to "ukiyoe")
        val afterFont = apply(raw, write)
        assertEquals("ukiyoe", afterFont[artStyleKey])
        assertEquals("guofeng", afterFont[fontKey])

        // 模型上换字体也只改覆盖，不改风格。
        val state = ArtStylePreference.fromKeys(ArtStyle.Guofeng.key, null)
        val after = state.withFont(FontMode.System)
        assertEquals(ArtStyle.Guofeng, after.artStyle)
        assertEquals(FontMode.System, after.fontOverride)
        assertEquals(FontMode.System, after.effectiveFont)
    }

    @Test
    fun `guofeng display name is renamed consistently in Chinese and English`() {
        assertEquals("国风简约", StringsSettingsTable.APPEARANCE_ART_STYLE_GUOFENG)
        assertEquals("Guofeng Minimal", StringsSettingsEn.APPEARANCE_ART_STYLE_GUOFENG)
    }
}
