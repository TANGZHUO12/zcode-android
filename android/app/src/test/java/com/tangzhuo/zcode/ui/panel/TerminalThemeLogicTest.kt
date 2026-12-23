package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * 浅色终端预载颜色的真实行为测试：验证预载 ARGB 与注入首屏 HTML 的 CSS，
 * 证明浅色终端在脚本跑起来之前就是浅底深字（不再预载深底反色闪屏），深色终端保持深底。
 * 直接读取真实打包资产 `assets/terminal/index.html` 和 `assets/terminal-en-US/index.html` 验证注入点与选择器级联。
 */
class TerminalThemeLogicTest {

    private fun asset(relative: String): String =
        listOf(
            File("src/main/assets/$relative"),
            File("app/src/main/assets/$relative"),
        ).firstOrNull { it.isFile }?.readText()
            ?: error("找不到终端资产 $relative")

    @Test
    fun `hex color parse and format round trip without android Color`() {
        assertEquals(0xFFFAFAFA.toInt(), parseTerminalHexColor("#fafafa"))
        assertEquals(0xFF0A0A0A.toInt(), parseTerminalHexColor("#0a0a0a"))
        assertEquals(0xFFFAFAFA.toInt(), parseTerminalHexColor("#FAFAFA"))
        assertNull(parseTerminalHexColor(null))
        assertNull(parseTerminalHexColor("fafafa"))
        assertNull(parseTerminalHexColor("#zzz"))
        assertEquals("#0a0a0a", formatTerminalHexColor(0xFF0A0A0A.toInt()))
        assertEquals("#fafafa", formatTerminalHexColor(0xFFFAFAFA.toInt()))
    }

    @Test
    fun `light terminal preload colors are light background with dark text never dark preload`() {
        val lightTheme = mapOf("background" to "#fafafa", "foreground" to "#0a0a0a")
        val light = terminalPreloadColors(lightTheme, isDarkTheme = false)
        assertEquals(0xFFFAFAFA.toInt(), light.backgroundArgb)
        assertEquals("#fafafa", light.backgroundHex)
        assertEquals("#0a0a0a", light.foregroundHex)
        // 预载背景绝不能是旧版硬编码的深底 0xFF171717 / 0xFF1C2931。
        assertTrue(light.backgroundArgb != 0xFF171717.toInt())

        val darkTheme = mapOf("background" to "#0a0a0a", "foreground" to "#fafafa")
        val dark = terminalPreloadColors(darkTheme, isDarkTheme = true)
        assertEquals(0xFF0A0A0A.toInt(), dark.backgroundArgb)
        assertEquals("#0a0a0a", dark.backgroundHex)
        assertEquals("#fafafa", dark.foregroundHex)

        // theme 缺字段时按 isDarkTheme 给对应浅/深默认，不乱套。
        assertEquals(0xFFFAFAFA.toInt(), terminalPreloadColors(emptyMap(), isDarkTheme = false).backgroundArgb)
        assertEquals(0xFF0A0A0A.toInt(), terminalPreloadColors(emptyMap(), isDarkTheme = true).backgroundArgb)
    }

    @Test
    fun `preload html overrides body and status bar after original css without touching banner or button palette`() {
        for (path in listOf("terminal/index.html", "terminal-en-US/index.html")) {
            val raw = asset(path)
            assertFalse("原始 asset 不应已被注入预载样式", raw.contains("zcode-preload-theme"))
            val light = terminalPreloadColors(mapOf("background" to "#fafafa", "foreground" to "#0a0a0a"), false)
            val rendered = renderTerminalPreloadHtml(raw, light)

            assertTrue(rendered.contains("id=\"zcode-preload-theme\""))
            assertTrue("注入的 style 必须出现在 </head> 之前", rendered.indexOf("zcode-preload-theme") < rendered.indexOf("</head>"))
            assertTrue("注入的 style 必须晚于原始 <style> 块才能按级联覆盖", rendered.indexOf("zcode-preload-theme") > rendered.lastIndexOf("<style>"))
            assertTrue(rendered.contains("html, body { background: #fafafa; color: #0a0a0a; }"))
            assertTrue(rendered.contains("#status { background: #fafafa; color: #0a0a0a; }"))
            // banner 的黄底深字和 overlay 按钮配色保持原样，不能被粗暴全局替换毁掉。
            assertTrue(rendered.contains("color: #171717; background: #eab308;"))
            assertTrue(rendered.contains("color: #171717; background: #e5e5e5;"))

            // 深色注入同理深底亮字。
            val dark = terminalPreloadColors(mapOf("background" to "#0a0a0a", "foreground" to "#fafafa"), true)
            val darkRendered = renderTerminalPreloadHtml(raw, dark)
            assertTrue(darkRendered.contains("html, body { background: #0a0a0a; color: #fafafa; }"))
            assertNotNull(darkRendered)
        }
    }

    private fun baseSpec() = TerminalLaunchSpec(
        port = 38001, token = "tok", cwd = "/w", fontSize = 14, fontFamily = "monospace",
        theme = TERMINAL_THEME_LIGHT, isDarkTheme = false, localeTag = "zh-CN",
    )

    @Test
    fun `terminalConfigAction reloads only for connection cwd locale and updates appearance in place`() {
        val base = baseSpec()
        assertEquals(TerminalConfigAction.INITIAL_LOAD, terminalConfigAction(null, base, loaded = false))
        assertEquals(TerminalConfigAction.INITIAL_LOAD, terminalConfigAction(base, base, loaded = false))
        assertEquals(TerminalConfigAction.NONE, terminalConfigAction(base, base, loaded = true))

        val dark = base.copy(theme = TERMINAL_THEME_DARK, isDarkTheme = true)
        assertEquals("浅深切换只走原地更新，绝不 reload", TerminalConfigAction.UPDATE_IN_PLACE, terminalConfigAction(base, dark, loaded = true))
        assertEquals(TerminalConfigAction.UPDATE_IN_PLACE, terminalConfigAction(dark, base, loaded = true))
        assertEquals(TerminalConfigAction.UPDATE_IN_PLACE, terminalConfigAction(base, base.copy(fontSize = 18), loaded = true))
        assertEquals(TerminalConfigAction.UPDATE_IN_PLACE, terminalConfigAction(base, base.copy(fontFamily = "JetBrains Mono"), loaded = true))

        assertEquals(TerminalConfigAction.RELOAD_CONNECTION, terminalConfigAction(base, base.copy(port = 38002), loaded = true))
        assertEquals(TerminalConfigAction.RELOAD_CONNECTION, terminalConfigAction(base, base.copy(token = "new-token"), loaded = true))
        assertEquals(TerminalConfigAction.RELOAD_CONNECTION, terminalConfigAction(base, base.copy(cwd = "/w/sub"), loaded = true))
        assertEquals(TerminalConfigAction.RELOAD_CONNECTION, terminalConfigAction(base, base.copy(localeTag = "en-US"), loaded = true))
        // 连接变化和外观变化同时发生时优先 reload 让新连接按新配置重建。
        assertEquals(TerminalConfigAction.RELOAD_CONNECTION, terminalConfigAction(base, dark.copy(port = 39000), loaded = true))
    }

    @Test
    fun `terminalConfigJson is valid JSON with exact fields and escapes shared with hook argument`() {
        val spec = baseSpec().copy(token = "a\"b\\c\nd", cwd = "/tmp/中文 dir", fontSize = 15, theme = TERMINAL_THEME_DARK)
        val json = terminalConfigJson(spec)
        val obj = Json.parseToJsonElement(json) as JsonObject
        assertEquals(38001, obj["port"]!!.jsonPrimitive.content.toInt())
        assertEquals("a\"b\\c\nd", obj["token"]!!.jsonPrimitive.content)
        assertEquals("/tmp/中文 dir", obj["cwd"]!!.jsonPrimitive.content)
        assertEquals(15, obj["fontSize"]!!.jsonPrimitive.content.toInt())
        assertEquals("monospace", obj["fontFamily"]!!.jsonPrimitive.content)
        assertEquals("#0a0a0a", (obj["theme"] as JsonObject)["background"]!!.jsonPrimitive.content)
    }

    @Test
    fun `both terminal htmls expose same ZcodeTerminalUpdate hook skeleton without reload or socket close`() {
        val zh = asset("terminal/index.html")
        val en = asset("terminal-en-US/index.html")
        for ((name, html) in listOf("zh" to zh, "en" to en)) {
            assertTrue("$name 缺少 ZcodeTerminalUpdate", html.contains("window.ZcodeTerminalUpdate = function"))
            assertTrue("$name boot 应同步状态条背景", html.contains("statusEl.style.background = initialBg"))
        }
        val blockRegex = Regex("""window\.ZcodeTerminalUpdate = function \(next\) \{[\s\S]*?\n  \}""")
        val bzh = blockRegex.find(zh)!!.value
        val ben = blockRegex.find(en)!!.value
        val stripStrings = { text: String -> text.replace(Regex("'[^']*'"), "'S'") }
        assertEquals("中英文热更新 hook 代码骨架必须一致", stripStrings(bzh), stripStrings(ben))
        assertFalse("hook 内不许关闭 socket", bzh.contains("socket.close"))
        assertFalse("hook 内不许 location.reload", bzh.contains("reload("))
        for (token in listOf("term.options.theme", "term.options.fontSize", "term.options.fontFamily", "statusEl.style.background", "statusEl.style.color", "document.body.style.background", "dimensions()")) {
            assertTrue("hook 缺少 $token", bzh.contains(token))
        }

        // 预载注入的 status 背景/字色与热更新后（theme.background / theme.foreground）完全一致。
        val pre = terminalPreloadColors(TERMINAL_THEME_LIGHT, isDarkTheme = false)
        assertEquals(TERMINAL_THEME_LIGHT["background"], pre.backgroundHex)
        assertEquals(TERMINAL_THEME_LIGHT["foreground"], pre.statusForegroundHex)
        val injected = renderTerminalPreloadHtml(zh, pre)
        assertTrue(injected.contains("#status { background: #fafafa; color: #0a0a0a; }"))

        val paneKt = listOf(
            File("src/main/java/com/tangzhuo/zcode/ui/panel/TerminalPane.kt"),
            File("app/src/main/java/com/tangzhuo/zcode/ui/panel/TerminalPane.kt"),
        ).first { it.isFile }.readText()
        assertFalse("TerminalHost 不得再调用不存在的 ZcodeTerminalReload", paneKt.contains("ZcodeTerminalReload"))
        assertTrue(paneKt.contains("window.ZcodeTerminalUpdate"))
        assertTrue(paneKt.contains("terminalConfigAction(lastSpec, nextSpec, loaded)"))
        // 只有 RELOAD_CONNECTION 分支允许调用 view.reload()
        val whenBody = paneKt.substringAfter("when (action) {").substringBefore("\n        }")
        assertEquals(1, Regex("""view\.reload\(\)""").findAll(whenBody).count())
        assertTrue(whenBody.contains("TerminalConfigAction.RELOAD_CONNECTION -> view.reload()"))
    }

}
