package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.AppLanguage
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

/** 界面语言机制（AppLanguage + Zh 的两张表）：默认中文、按语言取值、上游英文缺的回落中文。 */
class AppLanguageTest {

    // 全局语言是进程级状态，每个用例走完都恢复默认中文，别影响同一个 JVM 里先后的测试（现有 491 行中文断言靠它）。
    @After
    fun restoreDefault() {
        AppLanguage.current = AppLanguage.ZH_CN
    }

    @Test
    fun `the default language is Chinese even without an Android context`() {
        // 纯 JVM 单测没人恢复过语言，进程级状态就是默认值：老用户升级后什么都不变。
        assertEquals(AppLanguage.ZH_CN, AppLanguage.current)
        assertEquals("zh-CN", AppLanguage.current.tag)
    }

    @Test
    fun `fromTag knows both tags and falls back to Chinese on unknown ones`() {
        assertEquals(AppLanguage.ZH_CN, AppLanguage.fromTag("zh-CN"))
        assertEquals(AppLanguage.EN_US, AppLanguage.fromTag("en-US"))
        // 认不出的（坏数据、旧版本留下的）回落默认中文。
        assertEquals(AppLanguage.ZH_CN, AppLanguage.fromTag("ja-JP"))
        assertEquals(AppLanguage.ZH_CN, AppLanguage.fromTag(""))
        assertEquals(AppLanguage.ZH_CN, AppLanguage.fromTag(null))
    }

    @Test
    fun `the language menu shows each language in its own words`() {
        assertEquals("中文简体", AppLanguage.ZH_CN.nativeName)
        assertEquals("English", AppLanguage.EN_US.nativeName)
    }

    @Test
    fun `under the default language Zh entries are the Chinese originals`() {
        assertEquals("界面主题", Zh.SETTINGS_THEME_MODE)
        // 带占位符的词条原样保留 {current}，在用的地方替换。
        assertEquals("正在使用版本 {current}。", Zh.PREINSTALLED_TOOLS_CURRENT_INFO)
        // 默认语言下 Zh 和 ZhTable 取到同一份。
        assertEquals(ZhTable.SETTINGS_THEME_MODE, Zh.SETTINGS_THEME_MODE)
    }

    @Test
    fun `switching to English yields the English table without touching ZhTable`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("App theme", Zh.SETTINGS_THEME_MODE)
        assertEquals("Currently using version {current}.", Zh.PREINSTALLED_TOOLS_CURRENT_INFO)
        // 上游把这条写成 ICU 复数，生成器改成了不分单复数的 {count} 占位。
        assertEquals("Copied {count} logs", Zh.EXTENSIONS_LOGS_COPIED)
        // 中文表不受切换影响。
        assertEquals("界面主题", ZhTable.SETTINGS_THEME_MODE)
        assertEquals("正在使用版本 {current}。", ZhTable.PREINSTALLED_TOOLS_CURRENT_INFO)
    }

    @Test
    fun `the entry missing upstream English falls back to Chinese even in English mode`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("模型未返回任何内容。", Zh.ZCODE_ERROR_MODEL_SUSPICIOUS_EMPTY)
    }

    @Test
    fun `switching back restores Chinese`() {
        AppLanguage.current = AppLanguage.EN_US
        assertEquals("App theme", Zh.SETTINGS_THEME_MODE)
        AppLanguage.current = AppLanguage.ZH_CN
        assertEquals("界面主题", Zh.SETTINGS_THEME_MODE)
    }
}
