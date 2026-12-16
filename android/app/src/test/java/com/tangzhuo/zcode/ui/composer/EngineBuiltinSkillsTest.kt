package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.jsonObj
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

/**
 * 安装包自带的内置技能（engine/skills 下那十二份）在界面上的英文介绍（EngineBuiltinSkills，1.6.9）：介绍是从 SKILL.md 读来的中文，
 * 英文界面下换成表里的英文（设置 → 技能的列表行和详情、/、$、@ 面板里的技能）；中文界面下、不在表里的技能都照旧用服务端给的。
 */
class EngineBuiltinSkillsTest {
    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    /** 引擎目录里现有的十二份内置技能，也就是表里的键（名单以 tools/test-builtin-skills.cjs 为准）。 */
    private val names = listOf("c-go-projects", "cli", "documents", "dynamic-workflows", "git", "java-projects", "media", "nas", "npm-packages", "python-run", "zcode-browser", "涂鸦zcode使用引导")

    /** engine/skills/ 下带着 SKILL.md 的目录（测试的工作目录是 android/app，从别处跑时再往上一级找一次）。 */
    private val engineSkills: Set<String> =
        listOf(File("../../engine/skills"), File("../engine/skills")).firstOrNull { it.isDirectory }
            ?.listFiles { file -> file.isDirectory && File(file, "SKILL.md").isFile }
            ?.map { it.name }
            ?.toSet()
            ?: error("找不到 engine/skills（工作目录是 ${File(".").absolutePath}）")

    /** 一份技能，照真机上 Skills.list 返回的样子写（[folder] 是它在 [home]/.zcode/skills/ 下的文件夹）。 */
    private fun skill(folder: String, scope: String = "user", description: String = "服务端给的介绍", home: String = "/data/user/0/app/files/home") =
        jsonObj("id" to "u:$folder", "name" to folder.substringAfter('/'), "description" to description, "path" to "$home/.zcode/skills/$folder/SKILL.md", "scope" to scope)

    @Test
    fun `the twelve builtin skills each have an english description`() {
        // 名单先和引擎目录对上：引擎加了一份内置技能、这里没跟着补，先红在这条。
        assertEquals(names.toSet(), engineSkills)
        assertEquals(names, EngineBuiltinSkills.descriptionsEn.keys.toList())
        for (name in names) {
            val text = EngineBuiltinSkills.descriptionsEn.getValue(name)
            assertFalse("$name 的英文介绍是空的", text.isBlank())
            // 是英文，没把中文原文照抄进来：只有 App 的名字「涂鸦zcode」不翻。
            assertFalse("$name 的英文介绍里有中文：$text", CJK.containsMatchIn(text.replace("涂鸦zcode", "")))
        }
    }

    @Test
    fun `under the default language nothing is replaced`() {
        for (name in names) assertEquals("服务端给的介绍", EngineBuiltinSkills.description(skill(name)))
        assertEquals("用户自己写的", EngineBuiltinSkills.description(skill("my-review", description = "用户自己写的")))
    }

    @Test
    fun `under english only skills in the table show the table`() {
        AppLanguage.current = AppLanguage.EN_US
        for (name in names) {
            assertEquals(EngineBuiltinSkills.descriptionsEn.getValue(name), EngineBuiltinSkills.description(skill(name, description = "中文介绍")))
        }
        // 不在表里的照旧显示服务端给的：用户自己建的；名字和内置的一样、但不是直接放在用户技能目录下的；
        // 工作区里的、插件带来的（名字一样也不算，它们的介绍是插件作者写的）。
        assertEquals("用户自己写的", EngineBuiltinSkills.description(skill("my-review", description = "用户自己写的")))
        assertEquals("我自己写的 git", EngineBuiltinSkills.description(skill("elsewhere/git", description = "我自己写的 git")))
        assertEquals("工作区的", EngineBuiltinSkills.description(skill("git", scope = "workspace", description = "工作区的", home = "/proj")))
        assertEquals("插件带的", EngineBuiltinSkills.description(skill("git", scope = "plugin", description = "插件带的", home = "/cache/pdf/0.2.11/skills")))
        // 服务端没给介绍的不凭空造一条。
        assertNull(EngineBuiltinSkills.description(skill("my-review", description = "")))
    }

    @Test
    fun `the slash and mention panels describe builtin skills in the interface language`() {
        val skills = listOf(skill("git", description = "在这台手机上用真正的 git 命令做版本管理"), skill("my-review", description = "审查代码"))
        assertEquals(listOf("用户 · 在这台手机上用真正的 git 命令做版本管理", "用户 · 审查代码"), MentionSources.skillItems(skills).map { it.description })
        AppLanguage.current = AppLanguage.EN_US
        val git = EngineBuiltinSkills.descriptionsEn.getValue("git")
        // @ 面板（技能那一组）和 $ 面板（斜杠命令那一组）用的是同一份英文；用户自己建的照旧。
        assertEquals(listOf("User · $git", "User · 审查代码"), MentionSources.skillItems(skills).map { it.description })
        assertEquals(listOf("User · $git", "User · 审查代码"), MentionSources.skillSuggestions(skills).map { it.description })
    }

    private companion object {
        val CJK = Regex("[\u3400-\u9fff]")
    }
}
