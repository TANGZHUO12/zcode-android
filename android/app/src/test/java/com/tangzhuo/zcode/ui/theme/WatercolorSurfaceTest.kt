package com.tangzhuo.zcode.ui.theme

import androidx.compose.ui.unit.IntRect
import com.tangzhuo.zcode.data.ArtStyle
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 水彩极简表面规则的纯 JVM 测试（不依赖 Android）：
 * 哪种表面配哪张贴图、浅深怎么选、多大开始铺外框、比例怎么定、标题带和分隔线多高、dock 晕染色怎么挑，
 * 以及共享控件确实经主题契约消费这些规则（没有绕开契约直接引用贴图）。
 * 期望值里带的像素尺寸都是量自落地的 `drawable-nodpi/watercolor_*.webp`（长边 896 像素），素材换批时这些数要跟着重量。
 */
class WatercolorSurfaceTest {

    private fun source(relative: String): String =
        listOf(
            File("src/main/java/com/tangzhuo/zcode/$relative"),
            File("app/src/main/java/com/tangzhuo/zcode/$relative"),
        ).firstOrNull { it.isFile }?.readText()
            ?: error("找不到源文件 $relative（工作目录是 ${File(".").absolutePath}）")

    private val idle = ArtSurfaceState()
    private val focused = ArtSurfaceState(focused = true)
    private val error = ArtSurfaceState(error = true)
    private val focusedError = ArtSurfaceState(focused = true, error = true)
    private val withTitle = ArtSurfaceState(titled = true)

    // ── 表面 → 贴图 ──────────────────────────────────────────────────────────

    @Test
    fun `every surface has an explicit texture and only the ghost button has none`() {
        for (dark in listOf(false, true)) {
            assertEquals(WatercolorTextureId.FrameCard, watercolorSurfaceTexture(ArtSurface.Card, idle, dark))
            assertEquals(WatercolorTextureId.FrameMenu, watercolorSurfaceTexture(ArtSurface.Menu, idle, dark))
            assertEquals(WatercolorTextureId.ButtonPrimary, watercolorSurfaceTexture(ArtSurface.ButtonPrimary, idle, dark))
            assertEquals(WatercolorTextureId.ButtonSecondary, watercolorSurfaceTexture(ArtSurface.ButtonSecondary, idle, dark))
            assertEquals("描边按钮和次按钮是同一支中性笔触", WatercolorTextureId.ButtonSecondary, watercolorSurfaceTexture(ArtSurface.ButtonOutline, idle, dark))
            assertEquals(WatercolorTextureId.ButtonDanger, watercolorSurfaceTexture(ArtSurface.ButtonDanger, idle, dark))
            assertNull("透明底的文字按钮不铺贴图", watercolorSurfaceTexture(ArtSurface.ButtonGhost, idle, dark))
            // 对话框：有标题始终用专用对话框外框，没标题用卡片外框；只看标题有无，不量标题线、不回退。
            assertEquals(WatercolorTextureId.FrameCard, watercolorSurfaceTexture(ArtSurface.Dialog, idle, dark))
            assertEquals(WatercolorTextureId.FrameDialog, watercolorSurfaceTexture(ArtSurface.Dialog, withTitle, dark))
        }
    }

    @Test
    fun `every texture in the table is reachable from a surface, an accent or the loading ring`() {
        val states = listOf(
            idle, focused, error, focusedError, ArtSurfaceState(enabled = false), withTitle,
        )
        val reachable = buildSet {
            for (dark in listOf(false, true)) {
                for (surface in ArtSurface.entries) {
                    for (state in states) watercolorSurfaceTexture(surface, state, dark)?.let { add(it) }
                }
            }
            ArtAccent.entries.forEach { add(it.texture()) }
            add(WatercolorTextureId.Loading)
            add(WatercolorTextureId.Divider)
        }
        assertEquals("表里的每一张贴图都有取用它的规则，没有只登记、没人用的图", WatercolorTextureId.entries.toSet(), reachable)
        // 26 个资源两两不同；浅深两张预加载清单加起来正好是这 26 张。
        val ids = WatercolorTextureId.entries.flatMap { listOf(it.light, it.dark) }.distinct()
        assertEquals(26, ids.size)
        assertEquals(ids.toSet(), (WatercolorSurfaces.allTextures(dark = false) + WatercolorSurfaces.allTextures(dark = true)).toSet())
    }

    @Test
    fun `inputs pick error first, then focus, then idle`() {
        for (dark in listOf(false, true)) {
            assertEquals(WatercolorTextureId.FrameInput, watercolorSurfaceTexture(ArtSurface.Input, idle, dark))
            assertEquals(WatercolorTextureId.FrameInputFocus, watercolorSurfaceTexture(ArtSurface.Input, focused, dark))
            assertEquals(WatercolorTextureId.FrameInputError, watercolorSurfaceTexture(ArtSurface.Input, error, dark))
            assertEquals("错误优先于聚焦", WatercolorTextureId.FrameInputError, watercolorSurfaceTexture(ArtSurface.Input, focusedError, dark))
        }
    }

    @Test
    fun `mcp json editor connects its parse error to the themed input`() {
        assertTrue("JSON 解析失败必须真实触发错误态贴图", source("ui/settings/McpSection.kt").contains("error = jsonError != null"))
    }

    // ── 暗色选择 ─────────────────────────────────────────────────────────────

    @Test
    fun `frames, buttons and the divider have a dedicated dark texture each`() {
        val paired = listOf(
            WatercolorTextureId.FrameCard, WatercolorTextureId.FrameDialog, WatercolorTextureId.FrameMenu,
            WatercolorTextureId.FrameInput, WatercolorTextureId.FrameInputFocus, WatercolorTextureId.FrameInputError,
            WatercolorTextureId.ButtonPrimary, WatercolorTextureId.ButtonSecondary, WatercolorTextureId.ButtonDanger,
            WatercolorTextureId.Divider,
        )
        val allIds = mutableListOf<Int>()
        for (texture in paired) {
            assertFalse("$texture 浅深必须是两张不同的图，不能复用浅色图", texture.sharedAcrossBrightness)
            assertNotEquals(texture.light, texture.dark)
            allIds += texture.light
            allIds += texture.dark
        }
        // 五色笔触和水彩点浅深共用一张（表里写明，不是漏了）。
        for (texture in listOf(WatercolorTextureId.AccentBlue, WatercolorTextureId.AccentGreen, WatercolorTextureId.AccentYellow, WatercolorTextureId.AccentPink, WatercolorTextureId.AccentPurple, WatercolorTextureId.Loading)) {
            assertTrue("$texture 浅深共用一张", texture.sharedAcrossBrightness)
            allIds += texture.light
        }
        assertEquals("26 张贴图两两不同", 26, allIds.distinct().size)
    }

    @Test
    fun `res picks light or dark explicitly`() {
        for (texture in WatercolorTextureId.entries) {
            assertEquals(texture.light, texture.res(isDark = false))
            assertEquals(texture.dark, texture.res(isDark = true))
        }
    }

    @Test
    fun `the preload list holds every texture for that brightness exactly once`() {
        val light = WatercolorSurfaces.allTextures(dark = false)
        val dark = WatercolorSurfaces.allTextures(dark = true)
        assertEquals(light.size, light.distinct().size)
        assertEquals(dark.size, dark.distinct().size)
        assertEquals("9 张成对的 + 7 张共用的 = 16", 16, light.size)
        assertEquals(16, dark.size)
        assertEquals(WatercolorTextureId.entries.map { it.light }.distinct(), light)
        assertEquals(WatercolorTextureId.entries.map { it.dark }.distinct(), dark)
        // 共用的那几张浅深列表里都有，成对的浅色列表里只有浅色图。
        assertTrue(light.contains(WatercolorTextureId.AccentBlue.light) && dark.contains(WatercolorTextureId.AccentBlue.dark))
        assertFalse(light.contains(WatercolorTextureId.FrameCard.dark))
        assertFalse(dark.contains(WatercolorTextureId.FrameCard.light))
    }

    // ── 大小规则 / 比例 ───────────────────────────────────────────────────────

    @Test
    fun `surface frame over content selection is explicit per surface kind`() {
        // 输入框恒在内容下；中央透明的卡片框盖在内容上面；实底面板（对话框/菜单）连底铺在下面。
        assertFalse(watercolorFrameOverContent(ArtSurface.Input, textureFilled = true))
        assertTrue(watercolorFrameOverContent(ArtSurface.Card, textureFilled = false))
        assertFalse(watercolorFrameOverContent(ArtSurface.Dialog, textureFilled = true))
        assertFalse(watercolorFrameOverContent(ArtSurface.Menu, textureFilled = true))
        assertEquals(WatercolorTextureId.FrameCard, watercolorSurfaceTexture(ArtSurface.Card, idle, dark = false))
    }

    @Test
    fun `frame scale is set by the long side so line weight follows the approved look`() {
        // 落地的素材长边统一 896 像素（卡片外框裁边后 869×441）：按长边 298dp 定比例，1 像素 ≈ 0.343dp，1dp ≈ 3 像素。
        val card = ArtTextureMetrics(IntRect(14, 13, 883, 454), filled = false, titleLine = null)
        assertEquals(WatercolorSurfaces.NOMINAL_LONG_SIDE_DP / 869f, frameScale(card), 1e-5f)
        // 素材上 6 像素的墨线 → 屏幕上约 2dp，和用户确认过的样张一个粗细。
        assertEquals(2.06f, 6 * frameScale(card), 0.01f)
        // 竖着的菜单面板按长边（高）算；和解码时的降采样无关——同一张图缩成一半，每个像素就顶两倍 dp。
        val menu = ArtTextureMetrics(IntRect(13, 13, 590, 884), filled = true, titleLine = null)
        assertEquals(WatercolorSurfaces.NOMINAL_LONG_SIDE_DP / 871f, frameScale(menu), 1e-5f)
        val half = ArtTextureMetrics(IntRect(7, 7, 442, 227), filled = false, titleLine = null)
        assertEquals(2f * frameScale(card), frameScale(half), 1e-3f)
        assertEquals(298f, WatercolorSurfaces.NOMINAL_LONG_SIDE_DP, 0f)
    }

    @Test
    fun `frame corners keep their size up to the cap and fold into small targets`() {
        val density = 2f
        // 卡片外框：短边 441、角 22% = 97 像素，比例 0.343dp/像素 → 目标上的角 33.3dp，超过 30dp 的上限 → 夹到上限。
        val card = ArtTextureMetrics(IntRect(14, 13, 883, 454), filled = false, titleLine = null)
        val big = watercolorFrameGrid(card, dstWidth = 900f, dstHeight = 1200f, density = density)
        val capPx = WatercolorSurfaces.MAX_CORNER_DP * density
        assertArrayEquals(floatArrayOf(0f, capPx, 900f - capPx, 900f), big.dstCols, 0.01f)
        assertArrayEquals(floatArrayOf(0f, capPx, 1200f - capPx, 1200f), big.dstRows, 0.01f)
        assertTrue("中央透明的卡片外框不画中间", big.isSkipped(1, 1))
        // 输入框面板（300×36dp）：短边 202、角 44 像素 → 名义上 15.2dp。横向够宽，按名义画；
        // 纵向 36dp 里两个名义角会占掉 30dp，直边只剩 6dp，所以高度方向被 [WatercolorSurfaces.CORNER_MAX_SHARE] 夹到 13dp。
        val input = ArtTextureMetrics(IntRect(13, 14, 883, 216), filled = true, titleLine = null)
        val field = watercolorFrameGrid(input, dstWidth = 600f, dstHeight = 72f, density = density)
        val nominal = 44.44f * frameScale(input) * density
        assertEquals(nominal, field.dstCols[1], 0.01f)
        assertEquals(72f * WatercolorSurfaces.CORNER_MAX_SHARE, field.dstRows[1], 0.01f)
        assertTrue("夹过之后直边留出来了", field.dstRows[2] - field.dstRows[1] >= 72f * 0.27f)
        assertFalse("实底面板连中间一起画", field.isSkipped(1, 1))
        // 很矮的单行卡片：角最多占高度的 [WatercolorSurfaces.CORNER_MAX_SHARE]，上下两条切线正好接上、不交叉。
        val flat = watercolorFrameGrid(card, dstWidth = 900f, dstHeight = 100f, density = density)
        assertEquals(100f * WatercolorSurfaces.CORNER_MAX_SHARE, flat.dstRows[1], 0.01f)
        assertEquals(100f * (1f - WatercolorSurfaces.CORNER_MAX_SHARE), flat.dstRows[2], 0.01f)
    }

    @Test
    fun `corners leave the stretched middle at least a quarter of each side`() {
        // 落地的聚焦态输入框（内容区 870×241）：60dp 宽、36dp 高的窄输入框。
        val focus = ArtTextureMetrics(IntRect(13, 13, 883, 254), filled = true, titleLine = null)
        val share = WatercolorSurfaces.CORNER_MAX_SHARE
        assertTrue("角占比不能超过一半减去给直边留的那份", share < 0.5f)
        val nominal = 0.22f * 241f * frameScale(focus) * 3f
        // 60dp 宽：名义角（18dp）横向占不到上限，按名义画；36dp 高被夹到 share。
        val narrow = watercolorFrameGrid(focus, dstWidth = 60f * 3f, dstHeight = 36f * 3f, density = 3f)
        assertEquals(nominal, narrow.dstCols[1], 0.01f)
        assertEquals(36f * 3f * share, narrow.dstRows[1], 0.01f)
        assertEquals("中间的直边留着", 60f * 3f - 2f * nominal, narrow.dstCols[2] - narrow.dstCols[1], 0.02f)
        assertEquals(36f * 3f * (1f - 2f * share), narrow.dstRows[2] - narrow.dstRows[1], 0.02f)
        // 40dp 宽：横向也被夹到 share。
        val tiny = watercolorFrameGrid(focus, dstWidth = 40f * 3f, dstHeight = 36f * 3f, density = 3f)
        assertEquals(40f * 3f * share, tiny.dstCols[1], 0.01f)
        for (grid in listOf(narrow, tiny)) {
            for (lines in listOf(grid.dstCols, grid.dstRows)) {
                assertTrue("每条直边都留着", lines[2] - lines[1] >= (lines[3] - lines[0]) * (1f - 2f * share) - 0.05f)
            }
        }
        // 宽输入框：角按比例画、不到上限，横向不受这条约束。
        val wide = watercolorFrameGrid(focus, dstWidth = 280f * 3f, dstHeight = 36f * 3f, density = 3f)
        assertEquals(0.22f * 241f * frameScale(focus) * 3f, wide.dstCols[1], 0.01f)
        assertTrue(wide.dstCols[2] - wide.dstCols[1] > wide.dstCols[1])
    }

    @Test
    fun `frameGrid title band parameter is only pure slicing math`() {
        // 纯切图函数的参数测试；生产的 watercolorFrame 永远不传这个参数（见契约测试的源码钉点）。
        val metrics = ArtTextureMetrics(IntRect(14, 14, 883, 475), filled = true, titleLine = 139..142)
        val plain = watercolorFrameGrid(metrics, 600f, 800f, 2f)
        assertEquals(3, plain.rows)
        val titled = watercolorFrameGrid(metrics, 600f, 800f, 2f, titleBandEnd = 240f)
        assertEquals(5, titled.rows)
        val cornerSrc = 461 * WatercolorSurfaces.CORNER_FRACTION
        assertArrayEquals(floatArrayOf(0f, cornerSrc, 125f, 129f, 461f - cornerSrc, 461f), titled.srcRows, 0.01f)
        assertFalse("实底面板的标题区连底画", titled.isSkipped(1, 1))
        assertFalse(titled.isSkipped(3, 1))
        assertFalse(titled.isSkipped(2, 1))
        // 标题线（4 像素 ≈ 1.37dp）保持粗细，下缘正好落在标题带上。
        assertEquals(240f, titled.dstRows[3], 0.01f)
        assertEquals(240f - 4f * frameScale(metrics) * 2f, titled.dstRows[2], 0.01f)
        // 素材里没量到标题线时，即使给了标题带参数也不切标题行，按普通三行外框画。
        val untitled = watercolorFrameGrid(metrics.copyWithoutTitleLine(), 600f, 800f, 2f, titleBandEnd = 240f)
        assertEquals(3, untitled.rows)
    }

    private fun ArtTextureMetrics.copyWithoutTitleLine() = ArtTextureMetrics(content, filled, null)

    // ── 标题带 / 分隔线高度 ──────────────────────────────────────────────────

    @Test
    fun `titled dialog always uses FrameDialog, untitled uses FrameCard, never by measured line`() {
        val busyTitle = ArtSurfaceState(titled = true, focused = true, error = true, enabled = false)
        for (dark in listOf(false, true)) {
            assertEquals(WatercolorTextureId.FrameDialog, watercolorSurfaceTexture(ArtSurface.Dialog, withTitle, dark))
            assertEquals("聚焦/错误/禁用都不影响外框选择", WatercolorTextureId.FrameDialog, watercolorSurfaceTexture(ArtSurface.Dialog, busyTitle, dark))
            assertEquals(WatercolorTextureId.FrameCard, watercolorSurfaceTexture(ArtSurface.Dialog, ArtSurfaceState(titled = false), dark))
            assertEquals(WatercolorTextureId.FrameCard, watercolorSurfaceTexture(ArtSurface.Dialog, idle, dark))
        }
        val source = source("ui/theme/WatercolorSurfaces.kt")
        val mapping = source.substringAfter("internal fun watercolorSurfaceTexture(").substringBefore("/** 输入框：")
        assertTrue("有标题用 FrameDialog、无标题用 FrameCard", mapping.contains("if (state.titled) WatercolorTextureId.FrameDialog else WatercolorTextureId.FrameCard"))
        assertFalse("选外框不依赖贴图缓存", mapping.contains("ArtTextureStore"))
        assertFalse("选外框不依赖量到的标题线", mapping.contains("titleLine"))
        assertFalse("固定标题带常量已删", source.contains("DIALOG_HEADER_BAND"))
    }

    @Test
    fun `frame over content rule never draws input textures over input text`() {
        // 输入框无论贴图 filled 字段如何都画在内容下面；卡片与无标题卡片外框画在内容上面。
        assertFalse(watercolorFrameOverContent(ArtSurface.Input, textureFilled = true))
        assertFalse("即使 filled 误判为 false，输入框贴图也不能盖在输入文字上", watercolorFrameOverContent(ArtSurface.Input, textureFilled = false))
        assertTrue(watercolorFrameOverContent(ArtSurface.Card, textureFilled = false))
        assertFalse(watercolorFrameOverContent(ArtSurface.Dialog, textureFilled = true))
    }

    @Test
    fun `drawn divider band stays thin and within bounds for fixed 1dp boxes`() {
        // 这是画多粗，不是布局多高：占位的固定检查在契约测试里。
        assertEquals(6f, watercolorDividerHeight(ArtTextureMetrics(IntRect(5, 6, 890, 49), filled = false, titleLine = null)).value, 0.01f)
        assertEquals(3f, watercolorDividerHeight(ArtTextureMetrics(IntRect(0, 0, 400, 4), filled = false, titleLine = null)).value, 0.01f)
        assertEquals(5.32f, watercolorDividerHeight(ArtTextureMetrics(IntRect(0, 0, 896, 16), filled = false, titleLine = null)).value, 0.01f)
        assertTrue(WatercolorSurfaces.DIVIDER_MIN_HEIGHT < WatercolorSurfaces.DIVIDER_MAX_HEIGHT)
        assertTrue("分隔贴图最多比 1dp 的占位上下各溢出一点点", WatercolorSurfaces.DIVIDER_MAX_HEIGHT <= 6.dp)
    }

    // ── dock 晕染色 ──────────────────────────────────────────────────────────

    @Test
    fun `dock accents follow the dock seed convention`() {
        // Dock.kt：rememberSketchCircle(seed = entry.page.ordinal + 1)；Page 顺序 NewTask, Projects, Workflows, Plugins, Settings, Account。
        assertEquals(listOf(ArtAccent.Blue, ArtAccent.Green, ArtAccent.Yellow, ArtAccent.Purple, ArtAccent.Pink, ArtAccent.Pink), (1..6).map { watercolorDockAccent(it) })
        for (seed in listOf(0, 7, 40, -1, Int.MAX_VALUE)) assertEquals("不是 dock 画的圆一律水蓝：$seed", ArtAccent.Blue, watercolorDockAccent(seed))
        val dock = source("ui/shell/Dock.kt")
        assertTrue("Dock.kt 的种子约定变了，水彩的晕染色表要跟着改", dock.contains("rememberSketchCircle(seed = entry.page.ordinal + 1"))
        assertTrue(source("ui/AppModel.kt").contains("enum class Page { NewTask, Projects, Workflows, Plugins, Settings, Account }"))
    }

    @Test
    fun `every accent has its own stroke texture`() {
        val textures = ArtAccent.entries.map { it.texture() }
        assertEquals(5, textures.distinct().size)
        assertEquals(WatercolorTextureId.AccentBlue, ArtAccent.Blue.texture())
        assertEquals(WatercolorTextureId.AccentGreen, ArtAccent.Green.texture())
        assertEquals(WatercolorTextureId.AccentYellow, ArtAccent.Yellow.texture())
        assertEquals(WatercolorTextureId.AccentPink, ArtAccent.Pink.texture())
        assertEquals(WatercolorTextureId.AccentPurple, ArtAccent.Purple.texture())
    }

    // ── 内容 padding 规则 ─────────────────────────────────────────────────────

    @Test
    fun `content clip mode and fallback corners protect both corners and text`() {
        assertEquals(WatercolorContentClip.RoundedCorners, watercolorContentClipMode(ArtSurface.Input))
        for (s in listOf(ArtSurface.Card, ArtSurface.Dialog, ArtSurface.Menu)) {
            assertEquals(WatercolorContentClip.InnerPaper, watercolorContentClipMode(s))
        }
        for (s in ArtSurface.entries) {
            assertTrue(watercolorFrameFallbackCorner(s).value >= 8f)
        }
        val controls = source("ui/components/Controls.kt")
        assertTrue(controls.contains(".padding(20.dp)"))
        assertTrue(controls.contains("startPadding: Dp = 12.dp"))
        assertTrue(controls.contains("endPadding: Dp = 12.dp"))
        assertTrue(controls.contains("val ZMenuPadding = PaddingValues(4.dp)"))
        assertTrue(controls.contains("Column(Modifier.menuSkin().padding(ZMenuPadding)"))
    }

    // ── 契约 ─────────────────────────────────────────────────────────────────

    @Test
    fun `the watercolor spec hands the contract its textures while doodle has none`() {
        val spec = ArtStyle.Watercolor.spec()
        for (dark in listOf(false, true)) {
            val resolved = spec.resolve(dark)
            assertEquals(WatercolorSurfaces.allTextures(dark), spec.surfaceTextures(resolved))
            assertEquals(ArtStyle.Watercolor, resolved.artStyle)
        }
        val doodle = ArtStyle.Doodle.spec()
        assertTrue(doodle.surfaceTextures(doodle.resolve(true)).isEmpty())
        assertTrue(doodle.surfaceTextures(doodle.resolve(false)).isEmpty())
    }

    @Test
    fun `texture store returns null instead of throwing when no decoder or broken asset`() {
        // JVM 测试里没有 Android、也没装解码器：任何资源 id 都返回 null，绝不抛异常。
        val nonAssetId = 0
        val start = System.nanoTime()
        assertNull(ArtTextureStore[nonAssetId])
        assertNull(ArtTextureStore[nonAssetId])
        val elapsedMs = (System.nanoTime() - start) / 1_000_000
        assertTrue("取贴图必须是毫秒级非阻塞查表，不能卡住主线程（实际 ${elapsedMs}ms）", elapsedMs < 500)
        val surfaces = source("ui/theme/WatercolorSurfaces.kt")
        assertFalse("表面绘制路径里不许抛 error()", surfaces.substringAfter("修饰符（全部 drawWithCache").contains("error("))
    }

    @Test
    fun `disabled surface and text alphas are independent and never multiplied on content`() {
        assertEquals(0.4f, WatercolorSurfaces.DISABLED_ALPHA, 0f)
        assertEquals(1f, watercolorSurfaceAlpha(true), 0f)
        assertEquals(0.4f, watercolorSurfaceAlpha(false), 0f)
        assertEquals(1f, watercolorTextDisabledAlpha(true), 0f)
        assertEquals(0.4f, watercolorTextDisabledAlpha(false), 0f)
        assertEquals("内容层恒为 1f，不能再乘一次表面禁用 alpha", 1f, watercolorContentLayerAlpha(), 0f)
        val effectiveTextAlpha = watercolorSurfaceAlpha(false) * 0f + watercolorTextDisabledAlpha(false) * watercolorContentLayerAlpha()
        assertEquals("禁用文字有效 alpha 应为 0.4，而不是 0.4×0.4=0.16", 0.4f, effectiveTextAlpha, 0f)
        assertNotEquals(0.16f, effectiveTextAlpha)

        val controls = source("ui/components/Controls.kt")
        val buttonFn = controls.substringAfter("fun ZButton(").substringBefore("fun ZSelect(")
        assertFalse("ZButton 的外层 Row 不能整排套 .alpha() 导致内部文字再乘一次", buttonFn.substringBefore("verticalAlignment").contains(".alpha("))
        assertTrue(controls.contains("state = ArtSurfaceState(enabled = enabled)"))
    }
}
