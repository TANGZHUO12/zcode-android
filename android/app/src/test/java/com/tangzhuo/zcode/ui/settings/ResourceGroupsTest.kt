package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 资源页的搜索匹配和分组（对照上游 `settings/pluginManagedResourceGroups.ts`）。 */
class ResourceGroupsTest {
    private fun skill(path: String, scope: String, name: String, description: String = "", pluginName: String? = null) =
        jsonObj("path" to path, "scope" to scope, "name" to name, "description" to description, "pluginName" to pluginName)

    @Test
    fun `the query is trimmed and matched ignoring case in any field`() {
        assertTrue(matchesResourceQuery("  Ab ", "abc"))
        assertTrue(matchesResourceQuery("ab", null, "x", "AB"))
        assertTrue(matchesResourceQuery("", null))
        assertTrue(matchesResourceQuery("   "))
        assertFalse(matchesResourceQuery("x", null, "y"))
        assertFalse(matchesResourceQuery("abc", "ab"))
    }

    @Test
    fun `skills are split into local and plugin groups and deduped by path`() {
        val local = skill("/home/.zcode/skills/review/SKILL.md", "user", "review")
        val workspace = skill("/proj/.zcode/skills/deploy/SKILL.md", "workspace", "deploy")
        val fromPlugin = skill("/cache/pdf/0.2.11/skills/pdf/SKILL.md", "plugin", "pdf", pluginName = "pdf")
        // 同一个文件在两个目录里都读得到：路径不分大小写、反斜杠当斜杠，只留先看到的那个。
        val sameAgain = skill("/HOME/.ZCODE/skills/REVIEW/sKILL.md", "user", "review-duplicate")
        val groups = groupSkills(listOf(local, fromPlugin, sameAgain, workspace), "")
        assertEquals(listOf("review", "deploy"), groups.local.map { it.str("name") })
        assertEquals(listOf("pdf"), groups.plugin.map { it.str("name") })
    }

    @Test
    fun `skills are searched by name description and plugin name`() {
        val skills = listOf(
            skill("/a/SKILL.md", "user", "review", description = "审查代码"),
            skill("/b/SKILL.md", "plugin", "deploy", pluginName = "zcode-site"),
        )
        assertEquals(listOf("review"), groupSkills(skills, "审查").local.map { it.str("name") })
        assertEquals(listOf("deploy"), groupSkills(skills, "zcode-site").plugin.map { it.str("name") })
        assertTrue(groupSkills(skills, "nothing").local.isEmpty() && groupSkills(skills, "nothing").plugin.isEmpty())
    }

    @Test
    fun `commands the user wrote are searched by name description and prompt and the rest by plugin`() {
        val mine = jsonObj("source" to "user", "name" to "/review", "description" to "审查", "prompt" to "Review the diff", "path" to "/home/.zcode/commands/review.md")
        val fromPlugin = jsonObj("source" to "plugin", "name" to "/site-deploy", "pluginName" to "zcode-site")
        assertEquals(listOf("/review"), groupCommands(listOf(mine, fromPlugin), "diff").local.map { it.str("name") })
        assertEquals(listOf("/site-deploy"), groupCommands(listOf(mine, fromPlugin), "site").plugin.map { it.str("name") })
        assertTrue(groupCommands(listOf(mine, fromPlugin), "").local.size == 1)
        assertTrue(isUserCommand(mine))
        assertFalse(isUserCommand(fromPlugin))
    }

    @Test
    fun `items are grouped by plugin and named with the display name`() {
        val overview = jsonObj(
            "availablePlugins" to listOf(jsonObj("id" to "b@market", "listing" to jsonObj("displayName" to "B 插件", "displayNameI18n" to jsonObj("zh-CN" to "PDF")))),
        )
        val items = listOf("b@market" to "b", "a@market" to "a", "b@market" to "b2")
        val groups = groupByPlugin(items, { it.first }, { it.first.substringBefore('@') }, overview)
        // 没有 listing 的按标识写成名字；有的用 listing 的中文名；按名字排序。
        assertEquals(listOf("A", "PDF"), groups.map { it.second })
        assertEquals(listOf("a"), groups[0].third.map { it.second })
        assertEquals(listOf("b", "b2"), groups[1].third.map { it.second })
    }

    @Test
    fun `an item without an enabled flag counts as enabled`() {
        assertTrue(enabledOrDefault(jsonObj()))
        assertTrue(enabledOrDefault(jsonObj("enabled" to true)))
        assertFalse(enabledOrDefault(jsonObj("enabled" to false)))
        assertNull(jsonObj().str("enabled"))
    }
}
