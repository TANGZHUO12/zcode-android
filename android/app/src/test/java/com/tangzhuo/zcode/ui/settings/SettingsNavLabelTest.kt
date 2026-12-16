package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.AppLanguage
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 设置页顶条入口格子里的分区名（[SettingsSection.navLabel]，1.6.9）：格子只有 60 宽，英文界面下每个分区用一个词的短名，
 * 中文照旧是原来的分区名；分区的全名（[SettingsSection.title]）不动，页面标题、面包屑、搜索仍用它。
 */
class SettingsNavLabelTest {
    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    @Test
    fun `every section has a one-word english label that is short and unique`() {
        val labels = SettingsSection.entries.associateWith { it.navLabelEn }
        for ((section, label) in labels) {
            assertFalse("${section.name} 没有英文短名", label.isBlank())
            // 12 个字符是硬上限（10sp 的字在 60 宽的格子里放得下）；一个词，不带空格。
            assertTrue("${section.name} 的英文短名太长：$label", label.length <= 12)
            assertTrue("${section.name} 的英文短名不是一个词：$label", label.none { it.isWhitespace() })
            assertFalse("${section.name} 的英文短名里有中文：$label", CJK.containsMatchIn(label))
        }
        // 一排格子里靠这个名字认分区，不许重名。
        assertEquals(labels.size, labels.values.toSet().size)
    }

    @Test
    fun `under the default language the grid shows the chinese titles`() {
        AppLanguage.current = AppLanguage.ZH_CN
        for (section in SettingsSection.entries) assertEquals(section.title, section.navLabel)
        assertEquals("项目管理", SettingsSection.Projects.navLabel)
        assertEquals("归档管理", SettingsSection.Archives.navLabel)
    }

    @Test
    fun `under english the grid shows the short labels while the titles stay full`() {
        AppLanguage.current = AppLanguage.EN_US
        for (section in SettingsSection.entries) assertEquals(section.navLabelEn, section.navLabel)
        assertEquals("Projects", SettingsSection.Projects.navLabel)
        assertEquals("Archives", SettingsSection.Archives.navLabel)
        assertEquals("Behavior", SettingsSection.AgentBehavior.navLabel)
        // 分区的全名不动：页面标题、面包屑、搜索仍用它。
        assertEquals("Project Management", SettingsSection.Projects.title)
        assertEquals("Archive management", SettingsSection.Archives.title)
    }

    private companion object {
        val CJK = Regex("[\u3400-\u9fff]")
    }
}
