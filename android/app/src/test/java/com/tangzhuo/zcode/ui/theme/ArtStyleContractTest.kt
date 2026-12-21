package com.tangzhuo.zcode.ui.theme

import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.icons.ukiyoe
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 双主题并行契约的静态 + 单元检查：
 * - 两套主题各自提供完整 spec，新增第三种风格必须在穷尽 `when`/接口实现处编译期暴露；
 * - 共享 UI 不再按 ArtStyle 分支（也不再用「非 Doodle 当国风」的 else 兜底），DoodleImage 的图标解析穷尽；
 * - 根 ZCodeTheme 只消费契约，形状缓存键包含完整 artStyle + spec，LocalArtStyle/Spec 可跟踪重组。
 */
class ArtStyleContractTest {

    private fun source(relative: String): String =
        listOf(
            File("src/main/java/com/tangzhuo/zcode/$relative"),
            File("app/src/main/java/com/tangzhuo/zcode/$relative"),
        ).firstOrNull { it.isFile }?.readText()
            ?: error("找不到源文件 $relative（工作目录是 ${File(".").absolutePath}）")

    private val themeFiles = listOf(
        "ui/theme/ArtStyleSpec.kt",
        "ui/theme/ArtStylePalette.kt",
        "ui/theme/ArtStyleTheme.kt",
        "ui/theme/Theme.kt",
        "ui/theme/Doodle.kt",
        "ui/theme/UkiyoeTheme.kt",
    )

    /** 这些共享页面/外壳文件完全不按 ArtStyle 分支，只读契约里的角色/形状/loading。 */
    private val branchFreeSharedFiles = listOf(
        "ui/components/Controls.kt",
        "ui/settings/SettingsParts.kt",
        "ui/settings/SettingsPage.kt",
        "ui/shell/Dock.kt",
        "ui/shell/PrimaryBar.kt",
        "ui/shell/ProjectsPage.kt",
        "ui/MainActivity.kt",
    )

    @Test
    fun `both art styles map to distinct complete parallel specs and resolve completely in all four combinations`() {
        val specs = ArtStyle.entries.associateWith { it.spec() }
        assertEquals(2, specs.size)
        assertNotEquals(specs.getValue(ArtStyle.Doodle), specs.getValue(ArtStyle.Guofeng))
        for ((style, spec) in specs) {
            assertSame(spec, style.spec())
            assertEquals(style, spec.artStyle)
            for (dark in listOf(false, true)) {
                val resolved = spec.resolve(dark)
                assertSame(spec, resolved.spec)
                assertEquals(style, resolved.artStyle)
                assertEquals(dark, resolved.dark)
                when (style) {
                    ArtStyle.Doodle -> assertTrue(resolved.nativeSkin is ArtNativeSkin.Doodle)
                    ArtStyle.Guofeng -> assertTrue(resolved.nativeSkin is ArtNativeSkin.Guofeng)
                }
            }
        }
        // 每个语义图标的解析都由两套主题各自提供，且互不复用资源（新增图标若漏映射会在 ukiyoe() 的穷尽 when 处编译失败）。
        for (icon in DoodleIcon.values()) {
            val doodle = ArtStyle.Doodle.spec().icons.resolve(icon)
            val guofeng = ArtStyle.Guofeng.spec().icons.resolve(icon)
            assertEquals(icon.res, doodle)
            assertEquals(icon.ukiyoe().res, guofeng)
            assertNotEquals(doodle, guofeng)
        }
    }

    @Test
    fun `shared UI files never branch on ArtStyle or read guofeng tokens directly`() {
        val enumAccess = Regex("""\bArtStyle\.[A-Za-z]""")
        val directGuofeng = Regex("""\b(UkiyoeTheme|LocalUkiyoeColors)\b""")
        for (file in branchFreeSharedFiles) {
            val text = source(file)
            assertFalse("$file 不应 import ArtStyle", text.contains("com.tangzhuo.zcode.data.ArtStyle"))
            assertFalse("$file 不应直接比较/访问 ArtStyle 枚举", enumAccess.containsMatchIn(text))
            assertFalse("$file 不应直接读国风 token", directGuofeng.containsMatchIn(text))
            assertFalse("$file 不应有 if (…ArtStyle…)", Regex("""if\s*\([^)]*ArtStyle""").containsMatchIn(text))
        }
    }

    @Test
    fun `DoodleImage uses an exhaustive when and has no else fallback`() {
        val text = source("ui/components/DoodleImage.kt")
        assertTrue(text.contains("when (LocalArtStyle.current)"))
        assertTrue(text.contains("ArtStyle.Doodle ->"))
        assertTrue(text.contains("ArtStyle.Guofeng ->"))
        assertFalse("DoodleImage 不能有 else 兜底", text.contains("else ->"))
        assertFalse("DoodleImage 不能比较枚举", Regex("""(==|!=)\s*ArtStyle\.|ArtStyle\.[A-Za-z]+\s*(==|!=)""").containsMatchIn(text))
    }

    @Test
    fun `theme dispatchers have no else fallback and spec mapping is exhaustive`() {
        for (file in themeFiles) {
            val text = source(file)
            assertFalse("$file 不能有 else -> 兜底分支", Regex("""\belse\s*->""").containsMatchIn(text))
        }
        val spec = source("ui/theme/ArtStyleSpec.kt")
        assertTrue(
            "ArtStyle.spec 必须是穷尽 when",
            spec.contains("fun ArtStyle.spec(): ArtStyleSpec = when (this)"),
        )
        assertTrue(spec.contains("ArtStyle.Doodle -> DoodleArtStyleSpec"))
        assertTrue(spec.contains("ArtStyle.Guofeng -> GuofengArtStyleSpec"))
        assertTrue(spec.contains("val LocalArtStyleSpec = compositionLocalOf"))
        assertTrue(spec.contains("val LocalResolvedArtStyle = compositionLocalOf"))
        assertTrue(source("ui/theme/Theme.kt").contains("val LocalArtStyle = compositionLocalOf"))
    }

    private fun uiSources(): List<Pair<String, String>> {
        val uiRoot = listOf(
            File("src/main/java/com/tangzhuo/zcode/ui"),
            File("app/src/main/java/com/tangzhuo/zcode/ui"),
        ).firstOrNull { it.isDirectory } ?: error("找不到 UI 源目录（工作目录是 ${File(".").absolutePath}）")
        return uiRoot.walkTopDown()
            .filter { it.isFile && it.extension == "kt" }
            .map { file -> file.relativeTo(uiRoot).path.replace('\\', '/') to file.readText() }
            .sortedBy { it.first }
            .toList()
    }

    @Test
    fun `ordinary UI uses the loading contract instead of direct CircularProgressIndicator`() {
        val offenders = mutableListOf<String>()
        var determinateProgressCalls = 0
        val call = Regex("""\bCircularProgressIndicator\s*\(""")
        for ((rel, text) in uiSources()) {
            if (rel.startsWith("theme/") || rel.startsWith("icons/")) continue
            text.lines().forEachIndexed { index, raw ->
                val stripped = raw.trim()
                if (stripped.startsWith("import ") || stripped.startsWith("//") || stripped.startsWith("*") || stripped.startsWith("/*")) return@forEachIndexed
                val code = raw.substringBefore("//")
                if (call.containsMatchIn(code)) {
                    if (rel == "conversation/Attachments.kt") determinateProgressCalls += 1
                    else offenders += "$rel:${index + 1}"
                }
            }
        }
        assertTrue("普通页面不能直接调用 CircularProgressIndicator: $offenders", offenders.isEmpty())
        assertEquals("只有图片附件的确定进度环可以保留直接调用", 1, determinateProgressCalls)
        val attachments = source("ui/conversation/Attachments.kt")
        assertTrue(attachments.contains("progress = { attachment.progress / 100f }"))
    }

    @Test
    fun `both art styles provide loading implementations and pages dispatch through the contract`() {
        val spec = source("ui/theme/ArtStyleSpec.kt")
        assertTrue(spec.contains("val progressIndicator: @Composable"))
        assertTrue(spec.contains("val spinner: @Composable"))
        val doodleSpec = source("ui/theme/Doodle.kt").substringAfter("internal object DoodleArtStyleSpec")
        assertTrue(doodleSpec.contains("override val progressIndicator"))
        assertTrue(doodleSpec.contains("CircularProgressIndicator"))
        val guofengSpec = source("ui/theme/UkiyoeTheme.kt").substringAfter("internal object GuofengArtStyleSpec")
        assertTrue(guofengSpec.contains("override val progressIndicator"))
        assertTrue(guofengSpec.contains("GuofengInkSpinner"))
        for (rel in listOf(
            "ui/conversation/ConversationPane.kt",
            "ui/conversation/Timeline.kt",
            "ui/panel/FilesPane.kt",
            "ui/settings/PlanCards.kt",
            "ui/settings/WorkflowsPage.kt",
        )) {
            val text = source(rel)
            assertTrue("$rel 应通过 LocalArtStyleSpec 契约渲染 loading", text.contains("LocalArtStyleSpec.current.progressIndicator"))
        }
    }

    @Test
    fun `TerminalPane passes resolved shell background into WebView creation and rebuild`() {
        val text = source("ui/panel/TerminalPane.kt")
        assertTrue(text.contains("val shellBackground = when (LocalResolvedArtStyle.current.nativeSkin)"))
        assertTrue(text.contains("is ArtNativeSkin.Doodle -> 0xFF171717.toInt()"))
        assertTrue(text.contains("is ArtNativeSkin.Guofeng -> LocalResolvedArtStyle.current.zcode.terminal.toArgb()"))
        assertTrue(text.contains("val webView = host.webView(context, shellBackground)"))
        assertFalse(
            "TerminalPane 不能在构造 WebView 时硬编码底色",
            Regex("""setBackgroundColor\(\s*(?:0x|android\.graphics\.Color|Color\.)""").containsMatchIn(text),
        )
        assertTrue(text.contains("setBackgroundColor(background)"))
        assertTrue(text.contains("private var background: Int? = null"))
        assertTrue(text.contains("ensureWebView(context)"))
    }

    @Test
    fun `root theme consumes resolved contract and shape caches key on full spec`() {
        val theme = source("ui/theme/Theme.kt")
        val root = theme.substring(theme.indexOf("fun ZCodeTheme("))
        assertTrue(root.contains("val spec = artStyle.spec()"))
        assertTrue(root.contains("val resolved = remember(spec, darkTheme) { spec.resolve(darkTheme) }"))
        assertTrue(root.contains("colorScheme = resolved.material"))
        assertTrue(root.contains("LocalResolvedArtStyle provides resolved"))
        assertFalse("根主题不能自己按风格取色板", root.contains("zCodeColorsFor("))
        assertFalse("根主题不能自己按风格取色板", root.contains("materialSchemeFor("))
        assertFalse("根主题不能自己按风格取色板", root.contains("doodleColorsFor("))
        assertFalse("根主题不能自己按风格取色板", root.contains("ukiyoeColors("))
        assertFalse("根主题不能按 ArtStyle 分支", Regex("""(if|when)\s*\([^)]*artStyle""").containsMatchIn(root))

        val doodle = source("ui/theme/Doodle.kt")
        assertTrue(doodle.contains("remember(artStyle, spec, radius, seed, wobble)"))
        assertTrue(doodle.contains("remember(artStyle, spec, seed, wobble)"))
        val shape = source("ui/theme/ArtStyleTheme.kt")
        assertTrue(shape.contains("remember(artStyle, spec, radius, fallback)"))
    }
}
