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

    @Test
    fun `only skills installed in a builtin folder of the user scope count as builtin`() {
        val builtin = setOf("documents", "git", "python-run")
        val home = "/data/user/0/app/files/home/.zcode/skills"
        // 装在用户的技能目录里、文件夹是内置的那几个：内置（只能开关）。
        assertTrue(isBuiltinSkill(skill("$home/documents/SKILL.md", "user", "documents"), builtin))
        assertTrue(isBuiltinSkill(skill("$home/涂鸦zcode使用引导/SKILL.md", "user", "x"), setOf("涂鸦zcode使用引导")))
        // 用户自己建的：名字不同，不是内置；名字碰巧和内置一样、但不是直接放在技能目录下面的，也不算。
        assertFalse(isBuiltinSkill(skill("$home/my-review/SKILL.md", "user", "my-review"), builtin))
        assertFalse(isBuiltinSkill(skill("$home/elsewhere/git/SKILL.md", "user", "git"), builtin))
        assertFalse(isBuiltinSkill(skill("/sdcard/Download/skills/git/SKILL.md", "user", "git"), builtin))
        // 工作区里的、插件自带的：名字一样也不算（它们不归引擎还原）。
        assertFalse(isBuiltinSkill(skill("/proj/.zcode/skills/git/SKILL.md", "workspace", "git"), builtin))
        assertFalse(isBuiltinSkill(skill("/cache/pdf/0.2.11/skills/git/SKILL.md", "plugin", "git"), builtin))
        // 软链导入的技能看 sourcePath（它在用户技能目录里的那个文件夹）。
        val linked = jsonObj("path" to "/sdcard/Download/skills/git/SKILL.md", "sourcePath" to "$home/git/SKILL.md", "scope" to "user", "name" to "git")
        assertTrue(isBuiltinSkill(linked, builtin))
        // 安装包里一份内置技能都没带（老版本）：全都当用户自己的。
        assertFalse(isBuiltinSkill(skill("$home/documents/SKILL.md", "user", "documents"), emptySet()))
    }
}
