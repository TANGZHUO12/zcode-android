package com.tangzhuo.zcode.ui.icons

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 国风简约图标映射的语义覆盖测试：51 个语义 ID 必须与涂鸦图标一一对应，
 * 每个国风图标都有唯一资源，不允许静默复用到 doodle_* 资源。
 * 资源文件三档齐全、尺寸、透明底与哈希由 素材/ukiyoe/scripts/validate_assets.py 校验。
 */
class UkiyoeIconsTest {

    @Test
    fun `both icon sets contain the same 51 semantic ids in the same order`() {
        assertEquals(51, DoodleIcon.values().size)
        assertEquals(51, UkiyoeIcon.values().size)
        assertEquals(
            DoodleIcon.values().map { it.name },
            UkiyoeIcon.values().map { it.name },
        )
    }

    @Test
    fun `ukiyoe mapping is exhaustive bijective and never aliases a doodle resource`() {
        val mapped = DoodleIcon.values().associateWith { it.ukiyoe() }
        assertEquals(51, mapped.values.toSet().size)
        for ((doodle, ukiyoe) in mapped) {
            assertEquals(doodle.name, ukiyoe.name)
            assertTrue("资源 ID 不能为 0: $doodle", ukiyoe.res != 0)
            assertNotEquals("不能复用涂鸦资源: $doodle", doodle.res, ukiyoe.res)
        }
        // 所有 ukiyoe_* 资源互不相同，避免两个语义共用一个 drawable。
        assertEquals(51, UkiyoeIcon.values().map { it.res }.toSet().size)
    }
}
