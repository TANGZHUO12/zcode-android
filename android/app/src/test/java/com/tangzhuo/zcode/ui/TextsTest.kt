package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

/** 安卓外壳的手写文案（Texts 的两张表 + 入口）：默认中文、按语言取值、缺英文回落中文。三处对不对得上见 UiStringsCompletenessTest。 */
class TextsTest {

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试（现有中文断言靠它）。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    @Test
    fun `under the default language Texts entries are the Chinese originals`() {
        assertEquals("新建任务", Texts.NEW_TASK)
        // 带占位符的原样保留 {count}，在用的地方替换。
        assertEquals("{count} 个任务", Texts.TASK_COUNT)
        assertEquals("下载完成。点「安装更新」后系统会弹确认框，点「安装」才会更新", Texts.UPDATE_DOWNLOADED)
        // 默认语言下入口和中文表取到同一份。
        assertEquals(TextsTable.NEW_TASK, Texts.NEW_TASK)
    }

    @Test
    fun `switching to English yields the English table without touching the Chinese table`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("New task", Texts.NEW_TASK)
        assertEquals("{count} tasks", Texts.TASK_COUNT)
        // 有上游词条的那批用的是上游 en-US.ts 的原句。
        assertEquals("Delete", Texts.DELETE)
        assertEquals("Ask when there’s risk", Texts.MODE_GUARDED_DESCRIPTION)
        // 中文表不受切换影响。
        assertEquals("新建任务", TextsTable.NEW_TASK)
        assertEquals("删除", TextsTable.DELETE)
    }

    @Test
    fun `a string read before the switch follows the language when it is read again`() {
        // 入口是每次取值才查语言：同一个调用点，切了语言再取就是新语言的文案（不是类加载时存下来的一份）。
        val before = Texts.SETTINGS
        AppLanguage.current = AppLanguage.EN_US
        val after = Texts.SETTINGS
        assertEquals("设置", before)
        assertEquals("Settings", after)
    }

    @Test
    fun `switching back restores Chinese`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("New task", Texts.NEW_TASK)
        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("新建任务", Texts.NEW_TASK)
    }

    @Test
    fun `an entry whose English is still blank falls back to Chinese even in English mode`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("中文", uiText(zh = "中文", en = ""))
        assertEquals("English", uiText(zh = "中文", en = "English"))
        // 中文语言下不看英文表。
        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("中文", uiText(zh = "中文", en = "English"))
    }

    @Test
    fun `the regional string files switch the same way`() {
        assertEquals("删除", StringsSettings.CLI_DELETE)
        assertEquals("工作区", StringsChat.SKILL_SOURCE_WORKSPACE)
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("Delete", StringsSettings.CLI_DELETE)
        assertEquals("Workspace", StringsChat.SKILL_SOURCE_WORKSPACE)
    }
}
