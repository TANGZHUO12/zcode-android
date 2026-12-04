package com.tangzhuo.zcode.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 设置搜索（对照上游 settingsNavigationSearch.ts、SettingsSearch.tsx）。 */
class SettingsSearchTest {
    private fun entry(label: String, description: String? = null) = SettingsSearchEntry(SettingsSection.General, item = label, label = label, description = description)

    @Test
    fun `names match as an ordered subsequence after normalizing`() {
        assertTrue(matchesSubsequence("", "模型设置"))
        assertTrue(matchesSubsequence("模型", "模型设置"))
        assertTrue(matchesSubsequence("模置", "模型设置"))
        assertTrue(matchesSubsequence(" ＭＯＤＥＬ ", "Model Provider"))
        assertEquals("model", normalizeSearchText(" ＭＯＤＥＬ "))
        assertEquals("模型设置", normalizeSearchText(" 模 型\n设 置 "))
        assertTrue(!matchesSubsequence("置模", "模型设置"))
        assertTrue(!matchesSubsequence("模型x", "模型设置"))
    }

    @Test
    fun `name matches rank before description matches`() {
        val entries = listOf(entry("外观"), entry("常规", "界面模式和语言"), entry("模型设置", "常规的模型"))
        assertEquals(listOf("模型设置"), searchSettings("模型", entries).map { it.label })
        // 说明只做片段匹配：「常规模型」在说明里不是连续的一段，不算；「常规的模型」才算。
        assertEquals(listOf("模型设置"), searchSettings("常规的模型", entries).map { it.label })
        // 名字命中（常规）排在说明命中（模型设置）前面。
        assertEquals(listOf("常规", "模型设置"), searchSettings("常规", entries).map { it.label })
        // 空关键词全都列出来。
        assertEquals(entries, searchSettings("  ", entries))
    }

    @Test
    fun `the index lists every section in the Mac order with its items right after it`() {
        val index = settingsSearchIndex()
        assertEquals(SettingsSection.entries.map { it.title }, index.filter { it.item == null }.map { it.label })
        // 每个设置项都排在自己分区的后面。
        index.forEachIndexed { position, entry ->
            if (entry.item != null) assertTrue(index.take(position).any { it.section == entry.section && it.item == null })
        }
        assertEquals("模型设置", searchSettings("型设").first().label)
        // 分区里的设置项也搜得到；只在说明里出现的词也算，排在名字命中的后面（「动态工作流」的说明里有「子代理」）。
        val proxy = searchSettings("代理", index)
        assertEquals(listOf("HTTP 代理", "不使用代理的地址"), proxy.take(2).map { it.label })
        assertEquals(listOf("动态工作流"), proxy.drop(2).map { it.label })
        assertEquals(listOf("HTTP 代理", "不使用代理的地址"), searchSettings("直连", index).map { it.label })
        assertTrue(proxy.take(2).all { it.section == SettingsSection.General })
        assertTrue(searchSettings("不存在的设置").isEmpty())
    }
}
