package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 插件界面的外壳页面和下发给插件网页的两处统一处理（2026-12-05 在 P26 上实测后加的）。 */
class PluginSandboxTest {
    private val identity = "abc123"

    @Test
    fun `the shell page sizes the iframe from the window height instead of percentages or vh`() {
        val html = PluginSandbox.shellHtml(identity, "sb1", emptyList())
        assertTrue(html.contains("sandbox=\"${PluginSandbox.IFRAME_SANDBOX}\""))
        // 有的系统 WebView 把根元素的百分比高度和视口高度单位算成 0，iframe 会被压成 0 高：高度必须由脚本按窗口高度写成像素。
        assertTrue(html.contains("document.documentElement.style.height = h + 'px'"))
        assertTrue(html.contains("window.addEventListener('resize', fit)"))
        assertTrue(html.contains("window.innerHeight"))
        assertFalse("iframe 的高度不能靠 100%", html.contains("height:100%;background:transparent;overflow:hidden}iframe"))
        assertTrue(html.contains(PluginSandbox.pluginUrl(identity, "sb1")))
        assertFalse("没有声明权限时不加 allow", html.contains("allow=\""))
    }

    @Test
    fun `the shell only grants the permissions the resource declared`() {
        assertEquals("", PluginSandbox.iframeAllow(emptyList()))
        assertEquals("camera; clipboard-write", PluginSandbox.iframeAllow(listOf("camera", "clipboardWrite", "made-up")))
        assertTrue(PluginSandbox.shellHtml(identity, "sb1", listOf("microphone")).contains("sandbox=\"${PluginSandbox.IFRAME_SANDBOX}\" allow=\"microphone\""))
    }

    @Test
    fun `the two sandbox origins are different https hosts under the appassets domain`() {
        assertEquals("https://shell-$identity.${PluginSandbox.SANDBOX_DOMAIN}", PluginSandbox.shellOrigin(identity))
        assertEquals("https://plugin-$identity.${PluginSandbox.SANDBOX_DOMAIN}", PluginSandbox.pluginOrigin(identity))
        assertTrue(PluginSandbox.buildShellCsp(PluginSandbox.pluginOrigin(identity)).contains("frame-src ${PluginSandbox.pluginOrigin(identity)}"))
    }

    @Test
    fun `the graphics limits shim is injected before any plugin script can run`() {
        val html = "<!doctype html><html><head><meta charset=\"utf-8\"><script>window.first = true;</script></head><body></body></html>"
        val out = PluginSandbox.withGraphicsLimitsShim(html)
        val head = out.indexOf("<head>")
        val shim = out.indexOf("<script>(function () {")
        assertTrue(shim > head && shim < out.indexOf("window.first = true"))
        // 四项上限和它们的数都在脚本里；脚本自己兜了错，不会连累插件网页。
        assertTrue(out.contains("0x0D33: 8192"))
        assertTrue(out.contains("0x84E8: 8192"))
        assertTrue(out.contains("0x8073: 2048"))
        assertTrue(out.contains("0x88FF: 256"))
        assertTrue(out.contains("} catch (e) {}"))
    }

    @Test
    fun `the shim falls back to the html tag and leaves pages without either alone`() {
        val noHead = "<html lang=\"en\"><body>x</body></html>"
        assertTrue(PluginSandbox.withGraphicsLimitsShim(noHead).startsWith("<html lang=\"en\"><script>(function"))
        assertEquals("<plain>no tags</plain>", PluginSandbox.withGraphicsLimitsShim("<plain>no tags</plain>"))
    }

    @Test
    fun `theme is marked on the root element unless the page already did it`() {
        assertEquals("<html data-theme=\"dark\">", PluginSandbox.withTheme("<html>", dark = true))
        assertEquals("<html lang=\"en\" data-theme=\"light\">", PluginSandbox.withTheme("<html lang=\"en\">", dark = false))
        assertEquals("<html data-theme=\"auto\">", PluginSandbox.withTheme("<html data-theme=\"auto\">", dark = true))
    }
}
