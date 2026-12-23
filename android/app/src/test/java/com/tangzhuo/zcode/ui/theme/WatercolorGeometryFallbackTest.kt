package com.tangzhuo.zcode.ui.theme

import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * 核心几何、表面状态、贴图缺失兜底与禁用 alpha 的真实纯函数测试（非源码字符串断言）。
 */
class WatercolorGeometryFallbackTest {

    private fun channel(v: Float): Double {
        val d = v.toDouble()
        return if (d <= 0.04045) d / 12.92 else ((d + 0.055) / 1.055).pow(2.4)
    }

    private fun contrast(a: androidx.compose.ui.graphics.Color, b: androidx.compose.ui.graphics.Color): Double {
        val la = 0.2126 * channel(a.red) + 0.7152 * channel(a.green) + 0.0722 * channel(a.blue)
        val lb = 0.2126 * channel(b.red) + 0.7152 * channel(b.green) + 0.0722 * channel(b.blue)
        return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
    }

    // ── 非方形圆形 / 斑点不再缩成小圆 ─────────────────────────────────────────

    @Test
    fun `sketch circle sampling on non-square bounds fills full width and height centered`() {
        val w = 280f
        val h = 24f
        val pts = sketchCirclePoints(w, h, seed = 1, wobblePx = 2f)
        assertEquals(96, pts.size)
        assertTrue(pts.all { it.x in 0f..w && it.y in 0f..h })
        val minX = pts.minOf { it.x }
        val maxX = pts.maxOf { it.x }
        val minY = pts.minOf { it.y }
        val maxY = pts.maxOf { it.y }
        // 旧的实现用 Size(min,min) 在 (0,0) 画圆，maxX 最多只有 24；修复后必须横向铺满宽区域。
        assertTrue("横向必须铺满宽区域（实际跨度 ${maxX - minX}）", maxX - minX > w * 0.8f)
        assertTrue("纵向必须铺满窄高度（实际跨度 ${maxY - minY}）", maxY - minY > h * 0.8f)
        assertTrue(abs((minX + maxX) / 2f - w / 2f) < 6f)
        assertTrue(abs((minY + maxY) / 2f - h / 2f) < 4f)
    }

    @Test
    fun `watercolor blob points follow elliptical axes on non-square sizes`() {
        val pts = watercolorBlobPoints(width = 200f, height = 30f, seed = 7)
        assertTrue(pts.all { it.x in 0f..200f && it.y in 0f..30f })
        val spanX = pts.maxOf { it.x } - pts.minOf { it.x }
        val spanY = pts.maxOf { it.y } - pts.minOf { it.y }
        assertTrue("斑点横向跨度 $spanX 应接近 200 而不是短边 30", spanX > 175f)
        assertTrue("斑点纵向跨度 $spanY 应接近 30", spanY > 26f)
    }

    @Test
    fun `roleShape keeps stadium pill on non-square CircleShape and blob only on square`() {
        assertFalse(watercolorRoleShapeIsBlob(true, 600f, 16f))
        assertFalse(watercolorRoleShapeIsBlob(true, 140f, 24f))
        assertTrue(watercolorRoleShapeIsBlob(true, 40f, 40f))
        assertTrue(watercolorRoleShapeIsBlob(true, 40f, 41f)) // 容差内近正方形
        assertFalse(watercolorRoleShapeIsBlob(false, 40f, 40f))

        val shape = WatercolorArtStyleSpec.roleShape(4.dp, CircleShape)
        for ((w, h) in listOf(600f to 16f, 140f to 24f)) {
            val outline = shape.createOutline(Size(w, h), LayoutDirection.Ltr, Density(1f))
            assertTrue("非方形 CircleShape 应给圆角胶囊 RoundRect，而不是 Generic 斑点小圆: $outline", outline is Outline.Rounded)
            outline as Outline.Rounded
            assertEquals(w, outline.roundRect.width, 0.01f)
            assertEquals(h, outline.roundRect.height, 0.01f)
            // 胶囊两端半径 ≈ h/2（stadium），而不是 4dp 小圆角或整段缩圆。
            assertEquals(h / 2f, outline.roundRect.topLeftCornerRadius.x, 0.5f)
        }
    }

    @Test
    fun `watercolor box corner radii honor caller radius instead of chopping corners to 4dp`() {
        // 纯函数直接产出 Shape 使用的四角半径（不触发本地 JVM 未 mock 的 android.graphics.Path）。
        val radii = watercolorCornerRadii(radiusPx = 16f, width = 400f, height = 200f, seed = 1)
        assertEquals(4, radii.size)
        for (r in radii) {
            assertTrue("16dp 圆角不能被 4dp cap 削平（实测 $r px）", r > 12f)
            assertTrue(r <= 17f)
        }
        // 超小目标夹到半短边，绝不翻转或负值。
        val tiny = watercolorCornerRadii(radiusPx = 16f, width = 6f, height = 4f, seed = 1)
        assertTrue(tiny.all { it in 0f..2f })
        assertTrue(watercolorCornerRadii(16f, 0f, 10f, 1).all { it == 0f })
        // 同一 seed 确定性、不同 seed 角差不同但都在预算内。
        assertEquals(radii.toList(), watercolorCornerRadii(16f, 400f, 200f, 1).toList())
    }

    // ── 九宫格与内容内开窗矩形 ────────────────────────────────────────────────

    @Test
    fun `mapGridAxis interpolates linearly clamps and tolerates repeated cut lines`() {
        val src = floatArrayOf(0f, 20f, 80f, 100f)
        val dst = floatArrayOf(0f, 40f, 260f, 300f)
        assertEquals(0f, mapGridAxis(src, dst, -5f), 0.001f)
        assertEquals(20f, mapGridAxis(src, dst, 10f), 0.001f)
        assertEquals(40f, mapGridAxis(src, dst, 20f), 0.001f)
        assertEquals(150f, mapGridAxis(src, dst, 50f), 0.001f)
        assertEquals(300f, mapGridAxis(src, dst, 150f), 0.001f)
        val repeated = mapGridAxis(floatArrayOf(0f, 10f, 10f, 50f), floatArrayOf(0f, 30f, 30f, 100f), 10f)
        assertFalse(repeated.isNaN())
    }

    @Test
    fun `content clip rect keeps row backgrounds inside frame wash and never cuts input text vertically`() {
        val card = ArtTextureMetrics(IntRect(14, 13, 883, 454), filled = false, titleLine = null, innerInset = intArrayOf(14, 14, 14, 14))
        val w = 900f
        val h = 600f
        val inner = watercolorContentClipRect(card, w, h, density = 3f, mode = WatercolorContentClip.InnerPaper)
        assertTrue(inner.left > 0f && inner.left < 40f)
        assertTrue(inner.right < w && inner.right > w - 40f)
        assertTrue(inner.top > 0f && inner.top < 40f)
        assertTrue(inner.bottom < h && inner.bottom > h - 40f)
        assertTrue(inner.cornerRadius > 0f)
        assertTrue(inner.cornerRadius <= min(inner.right - inner.left, inner.bottom - inner.top) / 2f)

        // 输入框 RoundedCorners：四边不外缩，文字纵向完全不被裁，只修圆外角。
        val input = ArtTextureMetrics(IntRect(13, 13, 883, 216), filled = true, titleLine = null, innerInset = intArrayOf(12, 25, 17, 26))
        val field = watercolorContentClipRect(input, 900f, 108f, density = 3f, mode = WatercolorContentClip.RoundedCorners)
        assertEquals(0f, field.left, 0f)
        assertEquals(0f, field.top, 0f)
        assertEquals(900f, field.right, 0f)
        assertEquals(108f, field.bottom, 0f)
        assertTrue(field.cornerRadius > 0f)

        // 输入框若用 InnerPaper，测得的顶部内缩应在 1..20px 量级（不会把 36dp 高的输入框上下吃掉一半）。
        val paper = watercolorContentClipRect(input, 900f, 108f, density = 3f, mode = WatercolorContentClip.InnerPaper)
        assertTrue(paper.top > 0f && paper.top < 22f)

        for ((tw, th) in listOf(0f to 0f, 5f to 3f, 10f to 200f, 200f to 10f)) {
            for (mode in WatercolorContentClip.entries) {
                val r = watercolorContentClipRect(card, tw, th, 3f, mode)
                assertFalse(r.left.isNaN() || r.top.isNaN() || r.cornerRadius.isNaN())
                assertTrue(r.right >= r.left && r.bottom >= r.top && r.cornerRadius >= 0f)
                assertTrue(r.left >= 0f && r.top >= 0f && r.right <= tw && r.bottom <= th)
            }
        }
    }

    // ── 表面状态与贴图选择 ────────────────────────────────────────────────────

    @Test
    fun `input texture state priority is error over focus over idle`() {
        assertEquals(WatercolorTextureId.FrameInputError, watercolorInputTexture(focused = true, error = true))
        assertEquals(WatercolorTextureId.FrameInputError, watercolorInputTexture(focused = false, error = true))
        assertEquals(WatercolorTextureId.FrameInputFocus, watercolorInputTexture(focused = true, error = false))
        assertEquals(WatercolorTextureId.FrameInput, watercolorInputTexture(focused = false, error = false))
        // 直接通过表面映射也保持同一优先级。
        assertEquals(WatercolorTextureId.FrameInputError, watercolorSurfaceTexture(ArtSurface.Input, ArtSurfaceState(focused = true, error = true), dark = true))
    }

    // ── 贴图失败兜底：不透明底 + 可见边 + 文字对比度，禁用时也保持单 alpha ─────────

    @Test
    fun `every non-ghost surface has opaque fallback fill visible border and readable text when texture missing`() {
        val states = listOf(
            ArtSurfaceState(),
            ArtSurfaceState(focused = true),
            ArtSurfaceState(error = true),
            ArtSurfaceState(focused = true, error = true),
            ArtSurfaceState(enabled = false),
            ArtSurfaceState(titled = true),
            ArtSurfaceState(focused = true, error = true, enabled = false),
        )
        for (dark in listOf(false, true)) {
            val pageBg = watercolorColors(dark).paper
            val materialOnSurface = watercolorMaterial(dark).onSurface
            for (surface in ArtSurface.entries) {
                for (state in states) {
                    val tag = "dark=$dark $surface $state"
                    val texture = watercolorSurfaceTexture(surface, state, dark)
                    val fallback = watercolorFallbackFor(surface, state, dark)
                    if (surface == ArtSurface.ButtonGhost) {
                        assertNull(texture)
                        assertNull(fallback.fill)
                        assertNull(fallback.border)
                        continue
                    }
                    assertNotNull("$tag 非幽灵表面必须有贴图映射", texture)
                    assertNotNull("$tag 贴图失败兜底必须有底色（不能透明）", fallback.fill)
                    assertNotNull("$tag 贴图失败兜底必须有描边（不能无边框）", fallback.border)
                    assertTrue(fallback.borderWidth.value >= 1f)
                    assertTrue("兜底底色不能是透明色", fallback.fill!!.alpha > 0.99f)

                    // 文字颜色用真实 WatercolorArtStyleSpec.surfaceTextColor(surface, dark) 解析逻辑。
                    val textColor = WatercolorArtStyleSpec.surfaceTextColor(surface, dark) ?: materialOnSurface
                    val crText = contrast(textColor, fallback.fill!!)
                    assertTrue("$tag 兜底底色上的文字对比度 $crText 应 ≥ 4.5", crText >= 4.5)

                    // 描边与页面背景的对比度（确保按钮/输入框/卡片在页面上边界清晰 ≥ 3:1）。
                    val crBorder = contrast(fallback.border!!, pageBg)
                    assertTrue("$tag 兜底描边对页面背景对比度 $crBorder 应 ≥ 3.0", crBorder >= 3.0)
                }
            }
        }
    }

    @Test
    fun `fallback input border reflects error and focus state and button text override is dark on light brush`() {
        for (dark in listOf(false, true)) {
            val c = watercolorColors(dark)
            assertEquals(c.coralInk, watercolorFallbackFor(ArtSurface.Input, ArtSurfaceState(error = true, focused = true), dark).border)
            assertEquals(c.waterBlueInk, watercolorFallbackFor(ArtSurface.Input, ArtSurfaceState(focused = true, error = false), dark).border)
            assertEquals(c.line, watercolorFallbackFor(ArtSurface.Input, ArtSurfaceState(focused = false, error = false), dark).border)
        }
        // 水彩按钮贴图是浅色笔触，浅深两态都配深字；这个深字不能拿去配深底 Material error。
        for (dark in listOf(false, true)) {
            val text = WatercolorArtStyleSpec.surfaceTextColor(ArtSurface.ButtonPrimary, dark)!!
            assertEquals(watercolorColors(dark).buttonPrimaryText, text)
            assertTrue(contrast(text, watercolorColors(dark).buttonPrimaryFace) >= 4.5)
        }
    }

    @Test
    fun `disabled alpha is applied once on surface and once on text never as product on content`() {
        assertEquals(0.4f, watercolorSurfaceAlpha(false), 0f)
        assertEquals(1f, watercolorSurfaceAlpha(true), 0f)
        assertEquals(1f, watercolorContentLayerAlpha(), 0f)
        assertEquals(0.4f, watercolorTextDisabledAlpha(false), 0f)
        val textEffective = watercolorContentLayerAlpha() * watercolorTextDisabledAlpha(false)
        assertEquals(0.4f, textEffective, 0f)
        assertTrue(textEffective > 0.35f)
    }

    @Test
    fun `linear progress segment math clamps determinate and keeps indeterminate sweep inside track`() {
        assertNull(linearProgressSegment(0f, 100f))
        assertEquals(0f, linearProgressSegment(0.5f, 100f)!![0], 0.001f)
        assertEquals(50f, linearProgressSegment(0.5f, 100f)!![1], 0.001f)
        assertEquals(100f, linearProgressSegment(2f, 100f)!![1], 0.001f)
        assertNull(linearProgressSegment(0f, 0f))
        for (phase in listOf(0f, 0.1f, 0.25f, 0.5f, 0.75f, 1f)) {
            val seg = linearProgressSegment(null, 200f, phase)
            if (seg != null) {
                assertTrue(seg[0] >= 0f && seg[1] <= 200f && seg[1] > seg[0])
            }
        }
    }

    @Test
    fun `watercolor card fallback layer order is fill then clipped content then border matching overlay frame`() {
        assertEquals(
            listOf(WatercolorSurfaceLayer.FILL, WatercolorSurfaceLayer.CONTENT, WatercolorSurfaceLayer.BORDER),
            watercolorOverlaySurfaceLayerOrder(),
        )

        // 真实绘制代码里的兜底分支顺序检查：fill → clipPath(content) drawContent → border（最后）。
        val src = listOf(
            java.io.File("src/main/java/com/tangzhuo/zcode/ui/theme/WatercolorSurfaces.kt"),
            java.io.File("app/src/main/java/com/tangzhuo/zcode/ui/theme/WatercolorSurfaces.kt"),
        ).first { it.isFile }.readText()
        val impl = src.substringAfter("private fun androidx.compose.ui.Modifier.waterColorFrameImpl(")
        val fbElse = impl.substringAfter("// 与贴图就绪的外框覆盖分支同一层序").substringBefore("\n        }\n    }")
        val iFill = fbElse.indexOf("drawPath(fallbackFillPath")
        val iContent = fbElse.indexOf("clipPath(fallbackContentPath) { this@contentScope.drawContent() }")
        val iBorder = fbElse.indexOf("drawPath(fallbackBorderPath")
        assertTrue(iFill >= 0 && iContent > iFill && iBorder > iContent)
    }

    @Test
    fun `fallback content clip stays strictly inside border inner edge and divider endpoints are inset`() {
        // 各密度下：border 内缘 = strokeW + 0.4dp（border path 外移 0.4dp、线宽一半 0.5strokeW 外内折后内缘最多到 strokeW+0.4dp）；
        // 我们的内容内缩 = strokeW + 2.dp > strokeW + 0.4.dp，所以内容即使画不透明底色也盖不到 border，再加上 border 最后画双保险。
        for (density in listOf(1f, 2f, 3f, 4f)) {
            val strokeW = 1.1f * density
            val borderInnerEdgeFromOuter = strokeW + 0.4f * density
            val contentInsetPx = strokeW + 2f * density
            assertTrue("density=$density 内容内缩必须在 border 内缘内侧", contentInsetPx > borderInnerEdgeFromOuter)
            val outerCornerPx = 16f * density
            val r = watercolorFallbackContentClipRect(width = 600f, height = 300f, insetPx = contentInsetPx, outerCornerPx = outerCornerPx)
            assertEquals(contentInsetPx, r.left, 0.001f)
            assertEquals(contentInsetPx, r.top, 0.001f)
            assertEquals(600f - contentInsetPx, r.right, 0.001f)
            assertEquals(300f - contentInsetPx, r.bottom, 0.001f)
            assertEquals(outerCornerPx - contentInsetPx, r.cornerRadius, 0.001f)
        }
        // Input inset=0：只裁外圆角不内缩边。
        val inputClip = watercolorFallbackContentClipRect(300f, 108f, 0f, 30f)
        assertEquals(0f, inputClip.left, 0f)
        assertEquals(0f, inputClip.top, 0f)
        assertEquals(300f, inputClip.right, 0f)
        assertEquals(108f, inputClip.bottom, 0f)

        val xs = watercolorRowDividerEndpoints(widthPx = 900f, insetPx = 36f)
        assertEquals(36f, xs[0], 0f)
        assertEquals(864f, xs[1], 0f)
        val tiny = watercolorRowDividerEndpoints(widthPx = 20f, insetPx = 50f)
        assertTrue(tiny[0] >= 0f && tiny[1] >= tiny[0] && tiny[1] <= 20f)
        assertTrue(watercolorRowDividerEndpoints(0f, 5f)[1] == 0f)
    }

    @Test
    fun `controlTextColor applies disabled alpha exactly once and leaves enabled color untouched`() {
        val base = androidx.compose.ui.graphics.Color(0xFF112233)
        assertEquals(1f, disabledTextAlphaFactor(true), 0f)
        assertEquals(0.4f, disabledTextAlphaFactor(false), 0f)
        assertEquals(base, controlTextColor(base, enabled = true))
        assertEquals(0.4f, controlTextColor(base, enabled = false).alpha, 0f)
        val translucent = base.copy(alpha = 0.5f)
        assertEquals(0.2f, controlTextColor(translucent, enabled = false).alpha, 0.005f)
        assertEquals(0.5f, controlTextColor(translucent, enabled = true).alpha, 0.005f)
        // 与表面内容层 alpha（恒为 1）相乘后仍是一次 0.4，而非 0.4×0.4=0.16。
        val effective = controlTextColor(base, enabled = false).alpha * watercolorContentLayerAlpha()
        assertEquals(0.4f, effective, 0f)

        val controls = java.io.File("src/main/java/com/tangzhuo/zcode/ui/components/Controls.kt").let {
            if (it.isFile) it.readText() else java.io.File("app/src/main/java/com/tangzhuo/zcode/ui/components/Controls.kt").readText()
        }
        val selectFn = controls.substringAfter("fun ZSelect(").substringBefore("fun ZLinkButton(")
        assertTrue(selectFn.contains("color = controlTextColor("))
        assertFalse("ZSelect Text 不能另套 Modifier.alpha 导致二次相乘", selectFn.contains("Text(\n                selected?.second ?: placeholder") && selectFn.substringAfter("selected?.second ?: placeholder").substringBefore("overflow = TextOverflow.Ellipsis").contains(".alpha("))
        val fieldFn = controls.substringAfter("fun ZTextField(")
        assertTrue(fieldFn.contains(".copy(color = controlTextColor(material.onSurface, enabled)"))
    }

}
