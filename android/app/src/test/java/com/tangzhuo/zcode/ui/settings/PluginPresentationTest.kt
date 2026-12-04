package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.key
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.settingsScopeProject
import com.tangzhuo.zcode.data.settingsScopeWorkspacePath
import com.tangzhuo.zcode.data.str
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 插件的显示名（对照上游 `packages/shared/src/plugin-display-name.ts`）和设置页的作用域（`data/SettingsScope.kt`）。 */
class PluginPresentationTest {
    @Test
    fun `localized text prefers the exact locale then the same language then the base`() {
        val i18n = jsonObj("en-US" to "PDF", "zh-CN" to "PDF 文档", "zh-TW" to "PDF 文件")
        assertEquals("PDF 文档", localizedText(i18n, "base"))
        assertEquals("PDF 文件", localizedText(jsonObj("zh-TW" to "PDF 文件"), "base"))
        assertEquals("base", localizedText(jsonObj("en-US" to "PDF"), "base"))
        assertEquals("base", localizedText(null, "base"))
        assertNull(localizedText(null, null))
        // 空的文字算没有。
        assertNull(localizedText(jsonObj("zh-CN" to ""), ""))
        assertEquals("base", localizedText(jsonObj("zh-CN" to ""), "base"))
        // 照上游：同语言兜底只看第一个同语言的键，它是空的就不再往下找。
        assertNull(localizedText(jsonObj("zh-CN" to "", "zh-TW" to "PDF 文件"), null))
    }

    @Test
    fun `a plugin id is written as a name with a few well known acronyms kept`() {
        assertEquals("ZCode MCP Server", canonicalPluginName("zcode-mcp-server"))
        assertEquals("AWS Deploy Tool", canonicalPluginName("aws_deploy__tool"))
        assertEquals("Pdf", canonicalPluginName("  pdf "))
        assertEquals("Cloudbase Skills", canonicalPluginName("cloudbase-skills"))
        assertEquals("", canonicalPluginName("-"))
    }

    @Test
    fun `the display name comes from the listing whose id matches the whole plugin id`() {
        val overview = jsonObj(
            "availablePlugins" to listOf(
                jsonObj("id" to "pdf@zcode-plugins-official", "listing" to jsonObj("displayName" to "PDF", "displayNameI18n" to jsonObj("zh-CN" to "PDF 文档"))),
                jsonObj("id" to "other@zcode-plugins-official", "listing" to jsonObj("displayName" to "Other")),
            ),
            "installedPlugins" to listOf(
                jsonObj("id" to "mine@market", "listing" to jsonObj("displayName" to "Mine Plugin")),
            ),
        )
        assertEquals("PDF 文档", pluginDisplayName("pdf@zcode-plugins-official", "pdf", overview))
        assertEquals("Other", pluginDisplayName("other@zcode-plugins-official", "other", overview))
        assertEquals("Mine Plugin", pluginDisplayName("mine@market", "mine", overview))
        // 目录里没有对得上的那一条（或者没有目录）：把标识写成名字，不按裸名字去猜。
        assertEquals("Pdf Tools", pluginDisplayName("pdf-tools@zcode-plugins-official", "pdf-tools", overview))
        assertEquals("ZCode MCP Server", pluginDisplayName("zcode-mcp-server", "zcode-mcp-server", null))
    }

    @Test
    fun `a scope is either the user or one project`() {
        assertEquals("user", SettingsScope.User.key())
        assertEquals("project:p1", SettingsScope.Project("p1").key())
    }

    @Test
    fun `a project scope resolves to its project and the primary root`() {
        val projects = listOf(
            jsonObj("id" to "p1", "name" to "甲", "roots" to listOf(jsonObj("rootPath" to "/a", "isPrimary" to true), jsonObj("rootPath" to "/a-sub"))),
            jsonObj("id" to "p2", "name" to "乙", "roots" to listOf(jsonObj("rootPath" to "/b"))),
        )
        assertEquals("/a", projectRootPath(projects[0]))
        assertNull(projectRootPath(projects[1]))
        assertNull(projectRootPath(jsonObj()))
        assertEquals("p2", settingsScopeProject(SettingsScope.Project("p2"), projects)?.str("id"))
        assertEquals("/a", settingsScopeWorkspacePath(SettingsScope.Project("p1"), projects))
        assertNull(settingsScopeProject(SettingsScope.User, projects))
        // 项目已经不在了。
        assertNull(settingsScopeProject(SettingsScope.Project("gone"), projects))
        assertNull(settingsScopeWorkspacePath(SettingsScope.Project("gone"), projects))
    }
}
