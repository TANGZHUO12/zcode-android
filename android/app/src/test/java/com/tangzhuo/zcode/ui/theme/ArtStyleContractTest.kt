package com.tangzhuo.zcode.ui.theme

import com.tangzhuo.zcode.data.ArtStyle
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.icons.watercolor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import androidx.compose.ui.unit.dp
import java.io.File
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch

/**
 * 两风格（时尚涂鸦 / 水彩极简）主题契约测试：优先直接调用 spec / 契约对象验证真实行为（含多线程并发解析），
 * 再辅以少量边界守门（防止退役符号、直调 ProgressIndicator、贴图主线程解码、子树禁用 alpha 回流）。
 */
class ArtStyleContractTest {

    private fun source(relative: String): String =
        listOf(
            File("src/main/java/com/tangzhuo/zcode/$relative"),
            File("app/src/main/java/com/tangzhuo/zcode/$relative"),
        ).firstOrNull { it.isFile }?.readText()
            ?: error("找不到源文件 $relative（工作目录是 ${File(".").absolutePath}）")

    private fun uiSources(): List<Pair<String, String>> {
        val uiRoot = listOf(
            File("src/main/java/com/tangzhuo/zcode/ui"),
            File("app/src/main/java/com/tangzhuo/zcode/ui"),
        ).firstOrNull { it.isDirectory } ?: error("找不到 UI 源目录")
        return uiRoot.walkTopDown()
            .filter { it.isFile && it.extension == "kt" }
            .map { file -> file.relativeTo(uiRoot).path.replace('\\', '/') to file.readText() }
            .sortedBy { it.first }
            .toList()
    }

    @Test
    fun `two art styles resolve complete distinct contracts for light and dark`() {
        val specs = ArtStyle.entries.associateWith { it.spec() }
        assertEquals(2, specs.size)
        assertEquals(listOf(ArtStyle.Doodle, ArtStyle.Watercolor), ArtStyle.entries)
        assertEquals(DoodleArtStyleSpec, ArtStyle.Doodle.spec())
        assertEquals(WatercolorArtStyleSpec, ArtStyle.Watercolor.spec())

        for ((style, spec) in specs) {
            assertEquals(style, spec.artStyle)
            for (dark in listOf(false, true)) {
                val r = spec.resolve(dark)
                assertEquals(dark, r.dark)
                assertEquals(style, r.artStyle)
                assertEquals(spec, r.spec)
                when (style) {
                    ArtStyle.Doodle -> assertTrue(r.nativeSkin is ArtNativeSkin.Doodle)
                    ArtStyle.Watercolor -> assertTrue(r.nativeSkin is ArtNativeSkin.Watercolor)
                }
            }
        }
        for (icon in DoodleIcon.values()) {
            assertEquals(icon.res, DoodleArtStyleSpec.icons.resolve(icon))
            assertEquals(icon.watercolor().res, WatercolorArtStyleSpec.icons.resolve(icon))
        }
    }

    @Test
    fun `spec has no global currentDark state even under concurrent interleaved resolves`() {
        val errors = ConcurrentLinkedQueue<String>()
        val start = CountDownLatch(1)
        val threads = (0 until 8).map { t ->
            Thread {
                start.await()
                repeat(300) { i ->
                    val dark = (i + t) % 2 == 0
                    val r = WatercolorArtStyleSpec.resolve(dark)
                    if (r.dark != dark || r.zcode.dark != dark) errors += "resolve dark mismatch: $dark vs ${r.dark}"
                    val expectedPrimary = watercolorSurfaceTextColor(ArtSurface.ButtonPrimary, dark)
                    val got = WatercolorArtStyleSpec.surfaceTextColor(ArtSurface.ButtonPrimary, dark)
                    if (got != expectedPrimary) errors += "surfaceTextColor leaked state: $got != $expectedPrimary"
                    // 故意交叉请求另一套浅深，再回来确认不受影响
                    WatercolorArtStyleSpec.resolve(!dark)
                    if (WatercolorArtStyleSpec.surfaceTextColor(ArtSurface.ButtonDanger, dark) != watercolorSurfaceTextColor(ArtSurface.ButtonDanger, dark)) {
                        errors += "danger text color changed after opposite resolve"
                    }
                }
            }.apply { start() }
        }
        start.countDown()
        threads.forEach { it.join(10_000) }
        assertTrue("并发解析出现全局浅深串扰: ${errors.take(5)}", errors.isEmpty())

        val sources = listOf("ui/theme/WatercolorTheme.kt", "ui/theme/WatercolorSurfaces.kt", "ui/theme/ArtTextures.kt").map(::source)
        for (s in sources) {
            assertFalse("spec 文件不得声明 currentDark 可变字段", Regex("""var\s+currentDark\b""").containsMatchIn(s))
        }
    }

    @Test
    fun `no retired guofeng skin files resources or executable symbols remain while font stays`() {
        val retired = Regex("""\b(?:UkiyoeTheme|UkiyoeIcons|UkiyoeIcon|LocalUkiyoeColors|UkiyoeColors|GuofengArtStyleSpec)\b|\bArtStyle\.Guofeng\b|\bArtNativeSkin\.(?:Guofeng|Ukiyoe)\b|R\.drawable\.ukiyoe_""")
        for ((rel, text) in uiSources()) {
            text.lines().forEachIndexed { idx, raw ->
                val stripped = raw.trim()
                if (stripped.startsWith("import ") || stripped.startsWith("//") || stripped.startsWith("*") || stripped.startsWith("/*")) return@forEachIndexed
                val code = raw.substringBefore("//")
                assertFalse("$rel:${idx + 1} 残留退役国风皮肤符号: ${retired.find(code)?.value}", retired.containsMatchIn(code))
            }
        }
        val root = listOf(File("."), File("..")).first { File(it, "src/main/java/com/tangzhuo/zcode/ui").isDirectory }
        assertFalse(File(root, "src/main/java/com/tangzhuo/zcode/ui/theme/UkiyoeTheme.kt").exists())
        assertFalse(File(root, "src/main/java/com/tangzhuo/zcode/ui/icons/UkiyoeIcons.kt").exists())
        assertFalse(File(root, "src/test/java/com/tangzhuo/zcode/ui/icons/UkiyoeIconsTest.kt").exists())
        val res = File(root, "src/main/res")
        val ukiyoe = res.walkTopDown().filter { it.isFile && it.name.startsWith("ukiyoe_") }.toList()
        assertEquals("ukiyoe 资源必须为 0", 0, ukiyoe.size)

        assertTrue(File(res, "font/zcode_guofeng_regular.ttf").isFile)
        assertTrue(File(res, "font/zcode_guofeng_medium.ttf").isFile)
        assertTrue(File(root, "src/main/assets/licenses/LXGWWenKaiGB-OFL.txt").isFile)
        val prefs = File(root, "src/main/java/com/tangzhuo/zcode/data/UiPrefs.kt").readText()
        assertTrue(prefs.contains("FontMode.Guofeng") || prefs.contains("Guofeng(\"guofeng\")"))
    }

    @Test
    fun `all loading and progress indicators in general UI go through ArtStyleSpec`() {
        val direct = Regex("""\b(?:Circular|Linear)ProgressIndicator\s*\(""")
        val offenders = mutableListOf<String>()
        for ((rel, text) in uiSources()) {
            if (rel.startsWith("theme/") || rel.startsWith("icons/")) continue
            text.lines().forEachIndexed { index, raw ->
                val stripped = raw.trim()
                if (stripped.startsWith("import ") || stripped.startsWith("//") || stripped.startsWith("*")) return@forEachIndexed
                if (direct.containsMatchIn(raw.substringBefore("//"))) offenders += "$rel:${index + 1}"
            }
        }
        assertTrue("普通页面不能直接调 Material 进度控件（含线性与附件上传环）: $offenders", offenders.isEmpty())
    }

    @Test
    fun `shared controls use surface contract for primary card dialog input button divider and menu`() {
        val controls = source("ui/components/Controls.kt")
        for (pin in listOf(
            "surface = surfaceKind",
            "ArtSurface.ButtonDanger",
            "ArtSurface.ButtonPrimary",
            "ArtSurface.ButtonSecondary",
            "ArtSurface.ButtonOutline",
            "ArtSurface.ButtonGhost",
            "surface = ArtSurface.Input",
            "surface = ArtSurface.Dialog",
            "state = ArtSurfaceState(focused = isFocused, error = error, enabled = enabled)",
            "border = spec.menuStroke(resolved.roles)",
            "Column(Modifier.menuSkin().padding(ZMenuPadding)",
            "Box(modifier.fillMaxWidth().height(1.dp).themedDivider())",
            "Box(Modifier.fillMaxWidth().padding(vertical = 3.dp).height(1.dp).themedDivider())",
        )) {
            assertTrue("Controls.kt 缺少契约消费：$pin", controls.contains(pin))
        }
        assertFalse(controls.contains("R.drawable."))
        assertFalse(controls.contains("ArtTextureStore"))

        // 布局占位与内边距不变量：不拿表面皮肤改排版。
        val dialog = controls.substringAfter("fun ZDialog(").substringBefore("fun ZTextField(")
        assertTrue(dialog.contains(".padding(20.dp)"))
        assertTrue(dialog.contains("ArtSurfaceState(titled = title != null)"))
        assertFalse(dialog.contains("onSizeChanged"))

        val settings = source("ui/settings/SettingsParts.kt")
        val cardFn = settings.substringAfter("fun SettingsCard(").substringBefore("fun SettingsRow(")
        assertTrue("SettingsCard 必须走 artSurface(ArtSurface.Card)", cardFn.contains("ArtSurface.Card") && cardFn.contains(".artSurface("))
        assertTrue("SettingsCard 必须画真分隔线", cardFn.contains("drawRowDivider"))
        assertFalse("SettingsCard 不能再用 outline 铺满背景靠行距露色", cardFn.contains(".background(outline)"))
    }

    @Test
    fun `texture store never decodes on caller thread and root preloads off main thread`() {
        val storeSource = source("ui/theme/ArtTextures.kt")
        val getBody = storeSource.substringAfter("operator fun get(@DrawableRes id: Int): ArtTexture?").substringBefore("\n    }")
        assertFalse("绘制期 get 不能同步调用 decodeSampled", getBody.contains("decodeSampled"))
        assertFalse("绘制期 get 不能调 BitmapFactory", getBody.contains("BitmapFactory"))
        assertTrue("get 只查缓存并登记后台请求", getBody.contains("cache.peek") && getBody.contains("cache.request"))
        assertTrue(storeSource.contains("Executors.newSingleThreadExecutor"))

        val root = source("ui/theme/Theme.kt").substringAfter("fun ZCodeTheme(")
        assertTrue(root.contains("ArtTextureStore.preload(textures)"))
        assertTrue(root.contains("LaunchedEffect(context, textures)"))
        assertFalse("根主题组合期不能直接取贴图", root.contains("ArtTextureStore["))

        val themeWc = source("ui/theme/WatercolorTheme.kt").substringAfter("override fun surface(").substringBefore("override fun surfaceTextColor")
        assertFalse("水彩 surface 不能对整条子树套 .alpha(", themeWc.contains(".alpha("))
        assertFalse(themeWc.contains("currentDark"))
    }

    @Test
    fun `texture preload lists and surface textures are wired per style and brightness`() {
        assertTrue(DoodleArtStyleSpec.surfaceTextures(DoodleArtStyleSpec.resolve(false)).isEmpty())
        assertTrue(DoodleArtStyleSpec.surfaceTextures(DoodleArtStyleSpec.resolve(true)).isEmpty())
        assertEquals(WatercolorSurfaces.allTextures(false), WatercolorArtStyleSpec.surfaceTextures(WatercolorArtStyleSpec.resolve(false)))
        assertEquals(WatercolorSurfaces.allTextures(true), WatercolorArtStyleSpec.surfaceTextures(WatercolorArtStyleSpec.resolve(true)))
        assertEquals(16, WatercolorSurfaces.allTextures(false).size)
        assertEquals(26, (WatercolorSurfaces.allTextures(false) + WatercolorSurfaces.allTextures(true)).distinct().size)
        assertEquals(1.dp, WatercolorArtStyleSpec.menuStroke(WatercolorArtStyleSpec.resolve(false).roles)?.width)
    }
}
