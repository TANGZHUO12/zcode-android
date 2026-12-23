package com.tangzhuo.zcode.ui.icons

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 水彩极简图标映射的语义覆盖测试：51 个语义 ID 必须与涂鸦图标一一对应（名称与顺序一致），
 * 每个水彩图标都有唯一资源，不静默复用 doodle_* 资源（国风 ukiyoe_* 资源已退役，数量应为 0）。
 * 资源文件三档齐全、尺寸、透明底、语义色与哈希由 素材/watercolor/scripts/validate_assets.py 校验。
 */
class WatercolorIconsTest {

    @Test
    fun `doodle and watercolor icon sets contain the same 51 semantic ids in the same order`() {
        assertEquals(51, DoodleIcon.values().size)
        assertEquals(51, WatercolorIcon.values().size)
        assertEquals(
            DoodleIcon.values().map { it.name },
            WatercolorIcon.values().map { it.name },
        )
    }

    @Test
    fun `watercolor mapping is exhaustive bijective and never aliases a doodle resource`() {
        val mapped = DoodleIcon.values().map { it.watercolor() }
        assertEquals(51, mapped.toSet().size)
        assertEquals(WatercolorIcon.values().toSet(), mapped.toSet())
        for (icon in DoodleIcon.values()) {
            val wc = icon.watercolor()
            assertEquals("枚举名应一致", icon.name, wc.name)
            assertNotEquals("水彩资源不能复用涂鸦资源", icon.res, wc.res)
            assertTrue(wc.res != 0)
        }
    }
}
