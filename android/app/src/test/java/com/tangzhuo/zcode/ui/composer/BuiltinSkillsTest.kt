package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.jsonObj
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 官方内置技能的描述（BuiltinSkills，tools/gen-builtin-skills.mjs 生成的中文、英文两张表 + 入口）：默认中文是原文，
 * 切成英文取英文表，两张表的技能名对得上；/ 和 $ 面板里官方技能那一行跟着界面语言变。中文那一边见 MentionSourcesTest（一条没改）。
 */
class BuiltinSkillsTest {

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    /** 官方插件 design 里的一个技能（路径按官方插件安装后的样子写，表里有它的描述）。 */
    private val officialDesign = listOf(
        jsonObj(
            "id" to "a", "name" to "design", "description" to "Design workflow for workspace deliverables…",
            "path" to "/h/.zcode/cli/plugins/cache/zcode-plugins-official/design-plugin/0.1.0/skills/design/SKILL.md", "scope" to "plugin",
        ),
    )

    @Test
    fun `under the default language the entry is the Chinese table`() {
        // 入口每次取值才查语言：默认语言下拿到的就是中文表那一份。
        assertSame(BuiltinSkills.descriptionsTable, BuiltinSkills.descriptions)
        assertEquals("通过 android-emulator MCP 工具构建、运行、检查并轻量自动化 Android 应用。", BuiltinSkills.descriptions["android-dev"])
        assertNull(BuiltinSkills.descriptions["not-a-builtin-skill"])
    }

    @Test
    fun `switching to English yields the English table without touching the Chinese table`() {
        AppLanguage.current = AppLanguage.EN_US
        assertSame(BuiltinSkills.descriptionsEn, BuiltinSkills.descriptions)
        assertEquals("Build, run, inspect, and lightly automate Android apps through the android-emulator MCP tools.", BuiltinSkills.descriptions["android-dev"])
        // 中文表不受切换影响。
        assertEquals("通过 android-emulator MCP 工具构建、运行、检查并轻量自动化 Android 应用。", BuiltinSkills.descriptionsTable["android-dev"])
        assertNull(BuiltinSkills.descriptions["not-a-builtin-skill"])
    }

    @Test
    fun `switching back restores Chinese`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Build, run, inspect, and lightly automate Android apps through the android-emulator MCP tools.", BuiltinSkills.descriptions["android-dev"])
        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("通过 android-emulator MCP 工具构建、运行、检查并轻量自动化 Android 应用。", BuiltinSkills.descriptions["android-dev"])
    }

    @Test
    fun `the two tables carry the same skill names and every skill has its own English`() {
        assertTrue(BuiltinSkills.descriptionsTable.isNotEmpty())
        // 英文表是照着中文表这一份清单生成的，技能名（和先后）一一对应。
        assertEquals(BuiltinSkills.descriptionsTable.keys, BuiltinSkills.descriptionsEn.keys)
        // 上游每条都给了英文（builtinSkillI18n.ts 里 zh-CN 和 en-US 一一对应）。生成器对缺英文的会回落成中文原文并在行尾注明，
        // 所以「英文表里有照抄中文的」就说明上游少了英文：这条会红，去上游补（确认回落是有意的，再改这条断言）。
        for ((name, text) in BuiltinSkills.descriptionsEn) {
            assertFalse("$name 的英文描述是空的", text.isBlank())
            assertFalse("$name 的英文表里照抄了中文（上游少了 en-US？）", text == BuiltinSkills.descriptionsTable[name])
        }
    }

    @Test
    fun `the slash and mention panels describe official skills in the interface language`() {
        // 官方插件里的技能：面板里显示的是这张表里的描述，不是技能自带的那一句。
        assertTrue(MentionSources.skillItems(officialDesign).single().description.startsWith("插件 · 设计工作流"))
        AppLanguage.current = AppLanguage.EN_US
        val design = BuiltinSkills.descriptionsEn.getValue("design")
        // @ 面板（技能那一组）和 $ 面板（斜杠命令那一组）用的都是同一份英文。
        assertEquals("Plugin · $design", MentionSources.skillItems(officialDesign).single().description)
        assertEquals("Plugin · $design", MentionSources.skillSuggestions(officialDesign).single().description)
    }
}
