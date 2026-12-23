package com.tangzhuo.zcode.ui.theme

import androidx.annotation.DrawableRes
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.R
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * 水彩极简的表面规则与绘制实现（1.7.7 审查修正版）。
 *
 * 关键约定：
 * 1. **表面绘制与内容透明度分离**：禁用时只把贴图 / 兜底底色的绘制 alpha 设为 [WatercolorSurfaces.DISABLED_ALPHA]，
 *    `drawContent()` 始终以 1f 画（不对子树套 `Modifier.alpha`），文字禁用透明度只由控件自己设一次，杜绝 0.4×0.4 双 alpha。
 * 2. **贴图缺失兜底**：任何非幽灵表面在贴图未解码完或解码失败时，都画不透明的语义底色 + 可见描边（颜色对比度经单测核对），
 *    绝不出现「透明深字 / 无边框 / 空白 loading」。
 * 3. **不被 4dp 小圆角裁切**：外框贴图本身带透明圆角与晕染边，绘制外框时不对外套小圆角 clip；
 *    内容裁剪到按九宫格映射出来的「内开窗」圆角矩形（[watercolorContentClipRect]），既不裁掉素材外圆角，
 *    也不让行底色 / 内容侵入外框晕染和圆角。输入框内容只裁外圆角（不竖向内缩），任何字号下都不会裁字，
 *    且输入框贴图永远画在内容下面（错误态贴图绝不盖输入文字）。
 * 4. **不做逐帧分配**：所有 `Paint` / `ArtGrid` / `Path` 都在 `drawWithCache` 缓存块里创建（读 [ArtTextureStore.revision]
 *    以便后台解码完成后自动重建），逐帧 `onDraw` 只做绘制调用。
 */

enum class ArtAccent { Blue, Green, Yellow, Pink, Purple }

enum class WatercolorTextureId(@DrawableRes val light: Int, @DrawableRes val dark: Int) {
    FrameCard(R.drawable.watercolor_frame_card, R.drawable.watercolor_frame_card_dark),
    FrameDialog(R.drawable.watercolor_frame_dialog, R.drawable.watercolor_frame_dialog_dark),
    FrameMenu(R.drawable.watercolor_frame_menu, R.drawable.watercolor_frame_menu_dark),
    FrameInput(R.drawable.watercolor_frame_input, R.drawable.watercolor_frame_input_dark),
    FrameInputFocus(R.drawable.watercolor_frame_input_focus, R.drawable.watercolor_frame_input_focus_dark),
    FrameInputError(R.drawable.watercolor_frame_input_error, R.drawable.watercolor_frame_input_error_dark),
    ButtonPrimary(R.drawable.watercolor_button_primary, R.drawable.watercolor_button_primary_dark),
    ButtonSecondary(R.drawable.watercolor_button_secondary, R.drawable.watercolor_button_secondary_dark),
    ButtonDanger(R.drawable.watercolor_button_danger, R.drawable.watercolor_button_danger_dark),
    Divider(R.drawable.watercolor_divider, R.drawable.watercolor_divider_dark),
    AccentBlue(R.drawable.watercolor_accent_blue, R.drawable.watercolor_accent_blue),
    AccentGreen(R.drawable.watercolor_accent_green, R.drawable.watercolor_accent_green),
    AccentYellow(R.drawable.watercolor_accent_yellow, R.drawable.watercolor_accent_yellow),
    AccentPink(R.drawable.watercolor_accent_pink, R.drawable.watercolor_accent_pink),
    AccentPurple(R.drawable.watercolor_accent_purple, R.drawable.watercolor_accent_purple),
    Loading(R.drawable.watercolor_loading, R.drawable.watercolor_loading);

    @DrawableRes
    fun res(isDark: Boolean): Int = if (isDark) dark else light

    val sharedAcrossBrightness: Boolean get() = light == dark
}

object WatercolorSurfaces {
    const val NOMINAL_LONG_SIDE_DP = 298f
    const val CORNER_FRACTION = 0.22f
    const val MAX_CORNER_DP = 30f
    const val CORNER_MAX_SHARE = 0.36f

    const val BUTTON_CAP_FRACTION = 0.2f
    const val ACCENT_CAP_FRACTION = 0.18f
    const val DIVIDER_CAP_LEFT_FRACTION = 0.10f
    const val DIVIDER_CAP_RIGHT_FRACTION = 0.16f

    val ACCENT_UNDERLINE_HEIGHT = 3.dp
    val ACCENT_UNDERLINE_SIDE_INSET = 6.dp
    val ACCENT_UNDERLINE_BOTTOM_INSET = 1.dp

    val DIVIDER_MIN_HEIGHT = 3.dp
    val DIVIDER_MAX_HEIGHT = 6.dp
    const val RULE_MAX_DP = 6f

    /** Material DropdownMenu 内容列自带的上下内边距（8dp）。 */
    val MENU_VERTICAL_PADDING = 8.dp

    /** 禁用表面的贴图 / 兜底底色不透明度（只作用于表面自身绘制，不作用于文字；文字单独用同一值一次）。 */
    const val DISABLED_ALPHA = 0.4f
    const val DOCK_STROKE_ALPHA = 0.5f

    /** 水彩菜单外框（贴图或兜底）自身的圆角，保证菜单内容不压到外框晕染。 */
    val MENU_FRAME_CORNER = 22.dp

    fun allTextures(dark: Boolean): List<Int> = WatercolorTextureId.entries.map { it.res(dark) }.distinct()
}

/** 表面内容裁剪方式：外框内开窗内缩圆角（卡片 / 对话框 / 菜单），或只裁外圆角不内缩边（输入框，保护任意字号文字）。 */
enum class WatercolorContentClip { InnerPaper, RoundedCorners }

@Immutable
data class WatercolorFallbackStyle(
    val fill: Color?,
    val border: Color?,
    val borderWidth: Dp,
)

/**
 * 贴图不可用时的完整兜底样式（纯函数）。每个非幽灵表面都有不透明底色 + 可见描边；
 * 输入框兜底描边区分错误（珊瑚）/ 聚焦（水蓝）/ 静置（墨线角色），错误语义在贴图失败时也不丢。
 */
internal fun watercolorFallbackFor(surface: ArtSurface, state: ArtSurfaceState, dark: Boolean): WatercolorFallbackStyle {
    val c = watercolorColors(dark)
    return when (surface) {
        ArtSurface.Card -> WatercolorFallbackStyle(c.paperRaised, c.line, 1.1.dp)
        ArtSurface.Dialog -> WatercolorFallbackStyle(c.paperRaised, c.line, 1.1.dp)
        ArtSurface.Menu -> WatercolorFallbackStyle(c.menu, c.line, 1.1.dp)
        ArtSurface.Input -> WatercolorFallbackStyle(
            fill = c.paperRaised,
            border = when {
                state.error -> c.coralInk
                state.focused -> c.waterBlueInk
                else -> c.line
            },
            borderWidth = if (state.error || state.focused) 1.4.dp else 1.1.dp,
        )
        ArtSurface.ButtonPrimary -> WatercolorFallbackStyle(c.buttonPrimaryFace, c.line, 1.1.dp)
        ArtSurface.ButtonSecondary -> WatercolorFallbackStyle(c.buttonSecondaryFace, c.line, 1.1.dp)
        ArtSurface.ButtonOutline -> WatercolorFallbackStyle(c.buttonSecondaryFace, c.line, 1.2.dp)
        ArtSurface.ButtonGhost -> WatercolorFallbackStyle(null, null, 0.dp)
        ArtSurface.ButtonDanger -> WatercolorFallbackStyle(c.buttonDangerFace, c.coralInk, 1.1.dp)
    }
}

/** 表面贴图 / 兜底绘制的 alpha（仅作用于表面自身，不作用于内容子树）。 */
internal fun watercolorSurfaceAlpha(enabled: Boolean): Float = if (enabled) 1f else WatercolorSurfaces.DISABLED_ALPHA

/** 表面修饰符给内容的绘制 alpha：恒为 1，禁止在表面链路上再乘一次禁用 alpha。 */
internal fun watercolorContentLayerAlpha(): Float = 1f

/** 文字 / 图标的禁用 alpha（由控件在文字上应用且只应用一次，与表面绘制相互独立）。 */
internal fun watercolorTextDisabledAlpha(enabled: Boolean): Float = if (enabled) 1f else WatercolorSurfaces.DISABLED_ALPHA

/** 表面文字颜色覆盖（纯函数，不读任何 spec 上的全局浅深字段）。 */
internal fun watercolorSurfaceTextColor(surface: ArtSurface, dark: Boolean): Color? {
    val colors = watercolorColors(dark)
    return when (surface) {
        ArtSurface.ButtonPrimary -> colors.buttonPrimaryText
        ArtSurface.ButtonDanger -> colors.buttonDangerText
        else -> null
    }
}

internal fun watercolorSurfaceTexture(surface: ArtSurface, state: ArtSurfaceState, dark: Boolean): WatercolorTextureId? = when (surface) {
    ArtSurface.Card -> WatercolorTextureId.FrameCard
    ArtSurface.Dialog -> if (state.titled) WatercolorTextureId.FrameDialog else WatercolorTextureId.FrameCard
    ArtSurface.Menu -> WatercolorTextureId.FrameMenu
    ArtSurface.Input -> watercolorInputTexture(focused = state.focused, error = state.error)
    ArtSurface.ButtonPrimary -> WatercolorTextureId.ButtonPrimary
    ArtSurface.ButtonSecondary -> WatercolorTextureId.ButtonSecondary
    ArtSurface.ButtonOutline -> WatercolorTextureId.ButtonSecondary
    ArtSurface.ButtonGhost -> null
    ArtSurface.ButtonDanger -> WatercolorTextureId.ButtonDanger
}

/** 输入框：错误优先于聚焦，再是常态。 */
internal fun watercolorInputTexture(focused: Boolean, error: Boolean): WatercolorTextureId = when {
    error -> WatercolorTextureId.FrameInputError
    focused -> WatercolorTextureId.FrameInputFocus
    else -> WatercolorTextureId.FrameInput
}

internal fun ArtAccent.texture(): WatercolorTextureId = when (this) {
    ArtAccent.Blue -> WatercolorTextureId.AccentBlue
    ArtAccent.Green -> WatercolorTextureId.AccentGreen
    ArtAccent.Yellow -> WatercolorTextureId.AccentYellow
    ArtAccent.Pink -> WatercolorTextureId.AccentPink
    ArtAccent.Purple -> WatercolorTextureId.AccentPurple
}

private val DOCK_PAGE_ACCENTS = listOf(ArtAccent.Blue, ArtAccent.Green, ArtAccent.Yellow, ArtAccent.Purple, ArtAccent.Pink, ArtAccent.Pink)

internal fun watercolorDockAccent(seed: Int): ArtAccent =
    if (seed in 1..DOCK_PAGE_ACCENTS.size) DOCK_PAGE_ACCENTS[seed - 1] else ArtAccent.Blue

/** 透明中心外框（卡片 / 无标题对话框）把框线盖在内容上面；实底面板与输入框把贴图铺在内容下面（输入框永远在其下，绝不盖字）。 */
internal fun watercolorFrameOverContent(surface: ArtSurface, textureFilled: Boolean): Boolean =
    surface != ArtSurface.Input && !textureFilled

// ── 角色形状与晕染斑点几何（纯函数） ──────────────────────────────────────────

/**
 * `CircleShape` 在 Compose 里语义是「圆形 / 胶囊（stadium）」：进度条、图例胶囊、作用域胶囊常把它当胶囊用。
 * 只有宽高接近相等（正方形圆钮）时才换成水彩斑点团；非方形一律保留胶囊几何，避免整条进度条被裁成中间一个小圆点。
 */
internal fun watercolorRoleShapeIsBlob(fallbackIsCircle: Boolean, width: Float, height: Float): Boolean {
    if (!fallbackIsCircle || width <= 0f || height <= 0f) return false
    return abs(width - height) <= maxOf(width, height) * 0.08f
}

/**
 * 水彩斑点的轮廓采样点（椭圆双轴：rx = w/2、ry = h/2，围绕区域中心，非方形也铺满整个区域而不是缩成中心小圆）。
 * 纯 Kotlin 数据，不构造 Path，JVM 直接断言包围盒与中心。
 */
internal fun watercolorBlobPoints(width: Float, height: Float, seed: Int, steps: Int = 16): List<Offset> {
    if (width <= 0f || height <= 0f || steps < 4) return emptyList()
    val rx = width / 2f
    val ry = height / 2f
    val cx = width / 2f
    val cy = height / 2f
    return List(steps) { i ->
        val angle = 2.0 * PI * i / steps
        val k = 0.93f + 0.07f * noise(i + 31, seed)
        Offset((cx + rx * k * cos(angle).toFloat()).coerceIn(0f, width), (cy + ry * k * sin(angle).toFloat()).coerceIn(0f, height))
    }
}

/** 由采样点生成闭合平滑多边形 Path（只在绘制修饰符的缓存块里调用一次，逐帧复用）。 */
private fun closedSmoothPath(points: List<Offset>): Path {
    val path = Path()
    if (points.size < 3) return path
    fun midway(a: Offset, b: Offset) = Offset((a.x + b.x) / 2f, (a.y + b.y) / 2f)
    val first = points[0]
    val second = points[1]
    path.moveTo(midway(first, second).x, midway(first, second).y)
    for (i in 1..points.size) {
        val p = points[i % points.size]
        val m = midway(p, points[(i + 1) % points.size])
        path.quadraticTo(p.x, p.y, m.x, m.y)
    }
    path.close()
    return path
}

internal fun watercolorBlobOutline(size: Size, seed: Int): Outline =
    Outline.Generic(closedSmoothPath(watercolorBlobPoints(size.width, size.height, seed)))

// ── 尺寸映射与内容内开窗矩形（纯函数） ────────────────────────────────────────

internal fun frameScale(metrics: ArtTextureMetrics): Float =
    WatercolorSurfaces.NOMINAL_LONG_SIDE_DP / max(metrics.content.width, metrics.content.height).coerceAtLeast(1)

internal fun watercolorFrameGrid(metrics: ArtTextureMetrics, dstWidth: Float, dstHeight: Float, density: Float, titleBandEnd: Float? = null): ArtGrid {
    val content = metrics.content
    val srcW = content.width.toFloat()
    val srcH = content.height.toFloat()
    val cornerSrc = WatercolorSurfaces.CORNER_FRACTION * min(srcW, srcH)
    val scale = frameScale(metrics) * density
    val cornerX = min(min(cornerSrc * scale, WatercolorSurfaces.MAX_CORNER_DP * density), dstWidth * WatercolorSurfaces.CORNER_MAX_SHARE)
    val cornerY = min(min(cornerSrc * scale, WatercolorSurfaces.MAX_CORNER_DP * density), dstHeight * WatercolorSurfaces.CORNER_MAX_SHARE)
    val line = metrics.titleLine
    val title = if (titleBandEnd != null && line != null) {
        ArtTitleBand((line.first - content.top).toFloat(), (line.last + 1 - content.top).toFloat(), titleBandEnd, scale)
    } else {
        null
    }
    return frameGrid(srcW, srcH, dstWidth, dstHeight, cornerSrc, cornerX, cornerY, title, skipCenter = !metrics.filled)
}

internal fun watercolorDividerHeight(metrics: ArtTextureMetrics): Dp =
    (metrics.content.height * frameScale(metrics)).coerceIn(WatercolorSurfaces.DIVIDER_MIN_HEIGHT.value, WatercolorSurfaces.DIVIDER_MAX_HEIGHT.value).dp

internal data class WatercolorClipRect(val left: Float, val top: Float, val right: Float, val bottom: Float, val cornerRadius: Float)

/** 表面绘制层级（外框覆盖模式与兜底模式共用同一层序，保证边框永远不被内容盖住）。 */
enum class WatercolorSurfaceLayer { FILL, CONTENT, BORDER }

/** 外框覆盖（贴图就绪且框在内容上）与兜底外框的统一层序：底色 →（内缩裁剪的）内容 → 最上面描边。 */
internal fun watercolorOverlaySurfaceLayerOrder(): List<WatercolorSurfaceLayer> =
    listOf(WatercolorSurfaceLayer.FILL, WatercolorSurfaceLayer.CONTENT, WatercolorSurfaceLayer.BORDER)

/**
 * 贴图失败兜底时的内容裁剪矩形（纯函数）：
 * - [insetPx] > 0（InnerPaper 面）：内容裁在边框内侧的内缩矩形里，行自带的 card 底色不会盖住外圈 border；
 * - [insetPx] = 0（Input）：只裁外圆角，纵向不内缩，任何字号下不裁字。
 * 圆角与外框同心内缩，任意尺寸下不交叉、不 NaN。
 */
internal fun watercolorFallbackContentClipRect(width: Float, height: Float, insetPx: Float, outerCornerPx: Float): WatercolorClipRect {
    val w = width.coerceAtLeast(0f)
    val h = height.coerceAtLeast(0f)
    val ins = insetPx.coerceIn(0f, min(w, h) * 0.4f)
    val left = ins
    val top = ins
    val right = (w - ins).coerceAtLeast(left)
    val bottom = (h - ins).coerceAtLeast(top)
    val maxR = min(right - left, bottom - top).coerceAtLeast(0f) / 2f
    val corner = (outerCornerPx - ins).coerceIn(0f, maxR)
    return WatercolorClipRect(left, top, right, bottom, corner)
}

/** 卡片行分隔线的两端 x 坐标（两端内缩，不与外框边线撞在一起）；始终满足 startX <= endX 且在 [0, width] 内。 */
internal fun watercolorRowDividerEndpoints(widthPx: Float, insetPx: Float): FloatArray {
    val w = widthPx.coerceAtLeast(0f)
    val left = insetPx.coerceIn(0f, w * 0.45f)
    val right = (w - left).coerceAtLeast(left)
    return floatArrayOf(left, right)
}

/**
 * 由贴图九宫格与解码时量到的内开窗（[ArtTextureMetrics.innerInset]）算出目标上的内容裁剪矩形：
 * - [WatercolorContentClip.InnerPaper]：四边内缩到外框墨线与晕染带内侧，圆角与外角同心（内圆角 = 外角 - 内缩量），
 *   内容背景永远不会盖住边框或溢出到外角水彩上；
 * - [WatercolorContentClip.RoundedCorners]：四边不内缩，只按外角半径裁圆角（输入框专用：任意字号下都不裁字）。
 * 纯数学函数，处理任意宽高都不会产生反向或 NaN 矩形。
 */
internal fun watercolorContentClipRect(
    metrics: ArtTextureMetrics,
    dstWidth: Float,
    dstHeight: Float,
    density: Float,
    mode: WatercolorContentClip,
): WatercolorClipRect {
    val w = dstWidth.coerceAtLeast(0f)
    val h = dstHeight.coerceAtLeast(0f)
    if (w <= 0f || h <= 0f) return WatercolorClipRect(0f, 0f, w, h, 0f)
    val grid = watercolorFrameGrid(metrics, w, h, density)
    val srcW = metrics.content.width.toFloat()
    val srcH = metrics.content.height.toFloat()
    val cornerX = (grid.dstCols.getOrElse(1) { 0f }).coerceIn(0f, w / 2f)
    val cornerY = (grid.dstRows.getOrElse(1) { 0f }).coerceIn(0f, h / 2f)
    if (mode == WatercolorContentClip.RoundedCorners) {
        val r = min(cornerX, cornerY).coerceIn(0f, min(w, h) / 2f)
        return WatercolorClipRect(0f, 0f, w, h, r)
    }
    val inset = metrics.innerInset
    val il = if (inset != null && inset.size == 4) inset[0].toFloat() else srcW * 0.03f
    val it = if (inset != null && inset.size == 4) inset[1].toFloat() else srcH * 0.03f
    val ir = if (inset != null && inset.size == 4) inset[2].toFloat() else srcW * 0.03f
    val ib = if (inset != null && inset.size == 4) inset[3].toFloat() else srcH * 0.03f

    // 即使某侧量到 0（素材外缘水彩毛刺贴近裁边），也至少留 min(源宽,源高) 1% 的内缩，保证内开窗四角与外角同心且不相接。
    val floorSrc = min(srcW, srcH) * 0.012f
    val left = mapGridAxis(grid.srcCols, grid.dstCols, max(il, floorSrc)).coerceIn(0f, w * 0.35f)
    val right = mapGridAxis(grid.srcCols, grid.dstCols, (srcW - max(ir, floorSrc)).coerceAtLeast(0f)).coerceIn(left, w)
    val top = mapGridAxis(grid.srcRows, grid.dstRows, max(it, floorSrc)).coerceIn(0f, h * 0.35f)
    val bottom = mapGridAxis(grid.srcRows, grid.dstRows, (srcH - max(ib, floorSrc)).coerceAtLeast(0f)).coerceIn(top, h)

    val innerR = max(0f, min(cornerX - left, cornerY - top))
    val maxR = min((right - left) / 2f, (bottom - top) / 2f).coerceAtLeast(0f)
    return WatercolorClipRect(left, top, right, bottom, min(innerR, maxR))
}

private fun roundRectPath(left: Float, top: Float, right: Float, bottom: Float, radius: Float): Path {
    val r = radius.coerceIn(0f, min((right - left).coerceAtLeast(0f), (bottom - top).coerceAtLeast(0f)) / 2f)
    val cr = CornerRadius(r)
    return Path().apply {
        addRoundRect(RoundRect(rect = Rect(left, top, right, bottom), topLeft = cr, topRight = cr, bottomRight = cr, bottomLeft = cr))
    }
}

// ── 绘制修饰符（全部 drawWithCache，缓存块外零对象分配） ─────────────────────────

/**
 * 外框贴图 + 内容内开窗裁剪 + 贴图失败兜底。
 * 外框贴图绘制不套调用方的小圆角 clip（素材自带透明外角与晕染边）；内容在 InnerPaper 下裁进内开窗，不压住框线晕染。
 */
internal fun watercolorContentClipMode(surface: ArtSurface): WatercolorContentClip =
    if (surface == ArtSurface.Input) WatercolorContentClip.RoundedCorners else WatercolorContentClip.InnerPaper

internal fun watercolorFrameBaseFill(surface: ArtSurface, dark: Boolean): Color? =
    if (surface == ArtSurface.Card || (surface == ArtSurface.Dialog)) watercolorColors(dark).paperRaised else null

internal fun watercolorFrameFallbackCorner(surface: ArtSurface): Dp = when (surface) {
    ArtSurface.Card -> 16.dp
    ArtSurface.Dialog -> 18.dp
    ArtSurface.Menu -> WatercolorSurfaces.MENU_FRAME_CORNER
    else -> 10.dp
}

internal fun Modifier.watercolorFrame(
    surface: ArtSurface,
    @DrawableRes res: Int,
    dark: Boolean,
    state: ArtSurfaceState,
    surfaceAlpha: Float,
): Modifier {
    val fallback = watercolorFallbackFor(surface, state, dark)
    val baseFill = if (surface == ArtSurface.Card || (surface == ArtSurface.Dialog && !state.titled)) watercolorColors(dark).paperRaised else null
    return waterColorFrameImpl(
        surface, res, fallback, baseFill, watercolorFrameFallbackCorner(surface), surfaceAlpha, watercolorContentClipMode(surface),
    )
}

private fun androidx.compose.ui.Modifier.waterColorFrameImpl(
    surface: ArtSurface,
    @DrawableRes res: Int,
    fallback: WatercolorFallbackStyle,
    baseFillUnderFrame: Color?,
    fallbackCornerRadius: Dp,
    surfaceAlpha: Float,
    clipMode: WatercolorContentClip,
): Modifier = drawWithCache {
    ArtTextureStore.revision.intValue // 后台解码完成后缓存块重跑，拿到新贴图
    val texture = ArtTextureStore.get(res)
    val paint = artTexturePaint()
    val w = size.width
    val h = size.height
    val cornerPx = min(fallbackCornerRadius.toPx(), min(w, h) / 2f).coerceAtLeast(0f)

    val grid = texture?.let { watercolorFrameGrid(it.metrics, w, h, density) }
    val clipRect = texture?.let { watercolorContentClipRect(it.metrics, w, h, density, clipMode) }
    val contentPath = clipRect?.let { roundRectPath(it.left, it.top, it.right, it.bottom, it.cornerRadius) }

    val fallbackFillPath = roundRectPath(0f, 0f, w, h, cornerPx)
    val strokeW = fallback.borderWidth.toPx()
    val inset = strokeW / 2f + 0.4.dp.toPx()
    val strokeStyle = Stroke(strokeW, cap = StrokeCap.Round, join = StrokeJoin.Round)
    val fallbackBorderPath = if (w > inset * 2f && h > inset * 2f && fallback.border != null) {
        roundRectPath(inset, inset, w - inset, h - inset, (cornerPx - inset).coerceAtLeast(0f))
    } else {
        null
    }
    // 兜底内容裁剪区：InnerPaper 内缩到描边内侧（描边再加 2dp 余量），Input 不内缩边只裁外角。
    val contentInsetPx = if (clipMode == WatercolorContentClip.InnerPaper) strokeW + 2.dp.toPx() else 0f
    val fallbackContentClip = watercolorFallbackContentClipRect(w, h, contentInsetPx, cornerPx)
    val fallbackContentPath = roundRectPath(
        fallbackContentClip.left, fallbackContentClip.top, fallbackContentClip.right, fallbackContentClip.bottom, fallbackContentClip.cornerRadius,
    )

    onDrawWithContent contentScope@{
        if (texture != null && grid != null) {
            val a = surfaceAlpha
            if (!watercolorFrameOverContent(surface, texture.metrics.filled)) {
                drawArtGrid(texture, grid, paint, alpha = a)
                if (contentPath != null) clipPath(contentPath) { this@contentScope.drawContent() } else this@contentScope.drawContent()
            } else {
                if (baseFillUnderFrame != null) {
                    if (contentPath != null) drawPath(contentPath, baseFillUnderFrame, alpha = a) else drawRect(baseFillUnderFrame, alpha = a)
                }
                if (contentPath != null) clipPath(contentPath) { this@contentScope.drawContent() } else this@contentScope.drawContent()
                drawArtGrid(texture, grid, paint, alpha = a)
            }
        } else {
            // 与贴图就绪的外框覆盖分支同一层序（watercolorOverlaySurfaceLayerOrder）：底色 fill → 内缩裁剪内容 → 最后描边 border。
            // 旧写法先画 border 再 drawContent，SettingsRow 的不透明 card 底色会把 border 整圈盖住。
            if (fallback.fill != null) drawPath(fallbackFillPath, fallback.fill, alpha = surfaceAlpha)
            clipPath(fallbackContentPath) { this@contentScope.drawContent() }
            if (fallback.border != null && fallbackBorderPath != null) drawPath(fallbackBorderPath, fallback.border, alpha = surfaceAlpha, style = strokeStyle)
        }
    }
}

/** 按钮笔触，铺在内容下面（不对外套小圆角 clip，保留笔触两端自然水彩边）；贴图缺失时画兜底实底 + 描边。 */
internal fun Modifier.watercolorButtonUnderlay(
    @DrawableRes res: Int,
    fallback: WatercolorFallbackStyle,
    surfaceAlpha: Float,
    fallbackCornerRadius: Dp,
): Modifier = drawWithCache {
    ArtTextureStore.revision.intValue
    val texture = ArtTextureStore.get(res)
    val paint = artTexturePaint()
    val w = size.width
    val h = size.height
    val grid = texture?.let { t ->
        val band = size.height
        val srcH = t.content.height.coerceAtLeast(1).toFloat()
        bandGrid(t.content.width.toFloat(), srcH, w, band, WatercolorSurfaces.BUTTON_CAP_FRACTION * t.content.width, WatercolorSurfaces.BUTTON_CAP_FRACTION * t.content.width, band / srcH)
    }
    val cornerPx = min(fallbackCornerRadius.toPx(), min(w, h) / 2f).coerceAtLeast(0f)
    val fillPath = roundRectPath(0f, 0f, w, h, cornerPx)
    val strokeW = fallback.borderWidth.toPx()
    val inset = strokeW / 2f + 0.4.dp.toPx()
    val strokeStyle = Stroke(strokeW, cap = StrokeCap.Round, join = StrokeJoin.Round)
    val borderPath = if (w > inset * 2f && h > inset * 2f) roundRectPath(inset, inset, w - inset, h - inset, (cornerPx - inset).coerceAtLeast(0f)) else null

    onDrawWithContent contentScope@{
        if (texture != null && grid != null) {
            drawArtGrid(texture, grid, paint, alpha = surfaceAlpha)
        } else {
            if (fallback.fill != null) drawPath(fillPath, fallback.fill, alpha = surfaceAlpha)
            if (fallback.border != null && borderPath != null) drawPath(borderPath, fallback.border, alpha = surfaceAlpha, style = strokeStyle)
        }
        drawContent()
    }
}

/**
 * 菜单外框：纯绘制地往上下各外扩 Material 自带的 8dp 内边距；外框贴图未就绪时画菜单纸面圆角底 + 描边。
 * 不记组合状态、不读窗口、不挂布局回调。
 */
internal fun Modifier.watercolorMenuFrame(@DrawableRes res: Int, fallback: WatercolorFallbackStyle, dark: Boolean): Modifier = drawWithCache {
    ArtTextureStore.revision.intValue
    val texture = ArtTextureStore.get(res)
    val paint = artTexturePaint()
    val pad = WatercolorSurfaces.MENU_VERTICAL_PADDING.toPx()
    val fullH = size.height + 2 * pad
    val w = size.width
    val cornerPx = min(WatercolorSurfaces.MENU_FRAME_CORNER.toPx(), min(w, fullH) / 2f)
    val fillPath = roundRectPath(0f, -pad, w, size.height + pad, cornerPx)
    val strokeW = fallback.borderWidth.toPx()
    val inset = strokeW / 2f + 0.4.dp.toPx()
    val strokeStyle = Stroke(strokeW, cap = StrokeCap.Round, join = StrokeJoin.Round)
    val borderPath = roundRectPath(inset, -pad + inset, w - inset, size.height + pad - inset, (cornerPx - inset).coerceAtLeast(0f))
    val grid = texture?.let { watercolorFrameGrid(it.metrics, w, fullH, density) }
    val fallbackFillColor = fallback.fill ?: watercolorColors(dark).menu
    val baseFillPath = roundRectPath(0f, -pad, w, fullH, cornerPx)

    onDrawWithContent contentScope@{
        if (texture != null && grid != null) {
            if (texture.metrics.filled) {
                drawArtGrid(texture, grid, paint, originY = -pad)
                drawContent()
            } else {
                drawPath(fillPath, fallbackFillColor)
                drawContent()
                drawArtGrid(texture, grid, paint, originY = -pad)
            }
        } else {
            drawPath(baseFillPath, fallbackFillColor)
            drawPath(borderPath, fallback.border ?: watercolorColors(dark).line, style = strokeStyle)
            drawContent()
        }
    }
}

/** 细分隔线：1dp 占位不改，贴图裁在 1dp 占位内不溢出污染相邻行；贴图缺失画 hairline 平涂线。 */
internal fun Modifier.watercolorDivider(@DrawableRes res: Int, fallbackColor: Color): Modifier = drawWithCache {
    ArtTextureStore.revision.intValue
    val texture = ArtTextureStore.get(res)
    val paint = artTexturePaint()
    val linePx = min(1.dp.toPx(), size.height).coerceAtLeast(0f)
    val top = ((size.height - linePx) / 2f).coerceAtLeast(0f)
    val band = texture?.let { min(watercolorDividerHeight(it.metrics).toPx(), linePx) } ?: linePx
    val bandTop = ((size.height - band) / 2f).coerceAtLeast(0f)
    val grid = texture?.let {
        bandGridFor(it.metrics, size.width, band, WatercolorSurfaces.DIVIDER_CAP_LEFT_FRACTION, WatercolorSurfaces.DIVIDER_CAP_RIGHT_FRACTION, band / it.content.height.coerceAtLeast(1))
    }
    onDrawBehind {
        if (texture != null && grid != null) {
            drawArtGrid(texture, grid, paint, originY = bandTop)
        } else {
            drawRect(fallbackColor, topLeft = Offset(0f, top), size = Size(size.width, linePx))
        }
    }
}

/** 选中标签 / 导航底部那段水彩笔触（缺失时画水蓝平涂短条兜底，选中态不消失）。 */
internal fun Modifier.watercolorUnderline(accent: ArtAccent, fallbackColor: Color): Modifier = drawWithCache {
    ArtTextureStore.revision.intValue
    val texture = ArtTextureStore.get(accent.texture().res(isDark = false))
    val paint = artTexturePaint()
    val band = WatercolorSurfaces.ACCENT_UNDERLINE_HEIGHT.toPx()
    val side = min(WatercolorSurfaces.ACCENT_UNDERLINE_SIDE_INSET.toPx(), size.width / 2f)
    val width = (size.width - 2 * side).coerceAtLeast(0f)
    val left = (size.width - width) / 2f
    val top = size.height - WatercolorSurfaces.ACCENT_UNDERLINE_BOTTOM_INSET.toPx() - band
    val grid = texture?.let { strokeGridFor(it, width, band) }
    onDrawBehind {
        if (texture != null && grid != null) {
            drawArtGrid(texture, grid, paint, originX = left, originY = top)
        } else if (width > 0f) {
            drawRect(fallbackColor, topLeft = Offset(left, top), size = Size(width, band))
        }
    }
}

/** 选中段背后的一道水彩笔触（荧光笔效果）；缺失时画半透明水蓝圆角底兜底。 */
internal fun Modifier.watercolorMarkerStroke(accent: ArtAccent, fallbackColor: Color): Modifier = drawWithCache {
    ArtTextureStore.revision.intValue
    val texture = ArtTextureStore.get(accent.texture().res(isDark = false))
    val paint = artTexturePaint()
    val grid = texture?.let { strokeGridFor(it, size.width, size.height) }
    onDrawBehind {
        if (texture != null && grid != null) {
            drawArtGrid(texture, grid, paint)
        } else {
            drawRect(fallbackColor)
        }
    }
}

private fun bandGridFor(metrics: ArtTextureMetrics, dstWidth: Float, dstHeight: Float, capLeftFraction: Float, capRightFraction: Float, scale: Float): ArtGrid {
    val w = metrics.content.width.toFloat()
    val h = metrics.content.height.toFloat()
    return bandGrid(w, h, dstWidth, dstHeight, capLeftFraction * w, capRightFraction * w, scale)
}

private fun strokeGridFor(texture: ArtTexture, dstWidth: Float, dstHeight: Float): ArtGrid =
    bandGridFor(texture.metrics, dstWidth, dstHeight, WatercolorSurfaces.ACCENT_CAP_FRACTION, WatercolorSurfaces.ACCENT_CAP_FRACTION, dstHeight / texture.content.height.coerceAtLeast(1))

/** 小控件的墨线描边：贴着形状内侧画，线头与转角圆润；全部路径在 drawWithCache 缓存块预建。 */
internal fun Modifier.watercolorInkBorder(shape: Shape, color: Color, width: Dp, echo: Color?): Modifier = drawWithCache {
    val path = shape.outlinePath(size, layoutDirection, this)
    val w = width.toPx()
    val inset = w / 2f + 0.6.dp.toPx()
    val sx = if (size.width > 0f) (size.width - 2 * inset) / size.width else 1f
    val sy = if (size.height > 0f) (size.height - 2 * inset) / size.height else 1f
    val stroke = Stroke(w, cap = StrokeCap.Round, join = StrokeJoin.Round)
    val echoStroke = Stroke(w * 0.6f, cap = StrokeCap.Round, join = StrokeJoin.Round)
    val echoColor = echo?.copy(alpha = echo.alpha * 0.55f)
    val dx = 0.5.dp.toPx()
    val dy = -0.4.dp.toPx()
    onDrawBehind {
        if (size.width <= inset * 2f || size.height <= inset * 2f) return@onDrawBehind
        translate(inset, inset) {
            scale(sx, sy, Offset.Zero) {
                drawPath(path, color, style = stroke)
                if (echoColor != null) {
                    translate(dx, dy) { drawPath(path, echoColor, style = echoStroke) }
                }
            }
        }
    }
}

/** dock 当前项晕染：淡底 + 笔触贴图 + 墨线圈（外框路径在缓存块建一次）。 */
internal fun Modifier.watercolorDockWash(shape: Shape, accent: ArtAccent, wash: Color, ring: Color): Modifier = drawWithCache {
    ArtTextureStore.revision.intValue
    val path = shape.outlinePath(size, layoutDirection, this)
    val texture = ArtTextureStore.get(accent.texture().res(isDark = false))
    val paint = artTexturePaint()
    val ringW = 1.2.dp.toPx()
    val ringInset = ringW / 2f + 0.6.dp.toPx()
    val sx = if (size.width > 0f) (size.width - 2 * ringInset) / size.width else 1f
    val sy = if (size.height > 0f) (size.height - 2 * ringInset) / size.height else 1f
    val ringStroke = Stroke(ringW, cap = StrokeCap.Round, join = StrokeJoin.Round)
    onDrawBehind {
        drawPath(path, wash)
        if (texture != null) {
            clipPath(path) {
                drawArtStretch(texture, 0f, 0f, size.width, size.height, paint, alpha = WatercolorSurfaces.DOCK_STROKE_ALPHA)
            }
        }
        if (size.width > ringInset * 2f && size.height > ringInset * 2f) {
            translate(ringInset, ringInset) {
                scale(sx, sy, Offset.Zero) {
                    drawPath(path, ring, style = ringStroke)
                }
            }
        }
    }
}
