package com.tangzhuo.zcode.ui.conversation

import androidx.compose.ui.text.TextStyle
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.min
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.delay
import java.util.Calendar
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

/** 顶部留白占可用高度的比例（上游 `before:basis-[29dvh]`）。 */
private const val TOP_SPACE_FRACTION = 0.29f
private val MIN_TOP_SPACE = 52.dp
private val MIN_BOTTOM_SPACE = 16.dp
private const val GREETING_MARGIN = 32
private const val DOCK_GAP = 12

/** 标志的中心比问候语的中心高多少（上游 `-mt-10`）。 */
private const val LOGO_LIFT = 40
private val LOGO_SIDE_INSET = 16.dp
private val LOGO_TOP_INSET = 8.dp

private val GREETING_MIN_FONT = 20.sp
private val GREETING_MAX_FONT = 30.sp
/** 问候语的样式。界面字体是运行时能换的（外观页的「界面字体」），所以每次取现算，不能在加载时定死。 */
@Composable
private fun greetingStyle(): TextStyle = ZCodeType.uiBase.copy(fontWeight = FontWeight.Medium)

/** 问候语换档的时刻（上游 GREETING_BOUNDARY_HOURS）。 */
private val GREETING_BOUNDARY_HOURS = listOf(5, 9, 12, 14, 18, 23)

/** Z 标志的线框（上游 ConversationDraftEmptyState 里的浅色资源，画布 400×320）。 */
private const val Z_LOGO_WIDTH = 400f
private const val Z_LOGO_HEIGHT = 320f
private const val Z_LOGO_PATH =
    "M398.97 0.5L147.576 319.5H1.03027L37.5996 273.081L120.167 169.603L120.171 169.598L215.342 47.5605L215.343 47.5615" +
        "L252.424 0.5H398.97ZM264.544 273.271H372.527L336.082 319.498H189.886L202.642 303.307" +
        "C217.584 284.34 240.398 273.271 264.544 273.271ZM209.164 0.5L202.786 8.58887C183.782 32.6885 154.782 46.752 124.091 46.752" +
        "H25.9805L62.4268 0.5H209.164Z"
private val Z_LOGO_MAX_WIDTH = 400.dp

/**
 * 新建任务的空白页，照上游的两处：整体排布是 ConversationTimeline 里「空状态和输入区一起排」（centeredEmptyLayout），
 * 问候语是 ConversationDraftEmptyState。
 *
 * ```
 * 顶部留白    可用高度的 29%，最小 52dp；输入框变高（多行、候选面板、输入法顶起）时先让这里
 * 问候语      20–30sp、中等字重，一行放不下就按比例缩小；背后是淡淡的大 Z 标志
 * 12dp
 * 输入框
 * 余下的空白
 * ```
 */
@Composable
fun DraftPane(model: AppModel, modifier: Modifier = Modifier) {
    Layout(
        content = {
            // 标志排在最前面：画在问候语和输入框的下面。
            ZCodeLogo()
            DraftGreeting(Modifier.fillMaxWidth())
            Composer(model, onOpenWhiteboard = model::openWhiteboard)
        },
        modifier = modifier.fillMaxSize().clipToBounds(),
    ) { measurables, constraints ->
        val width = constraints.maxWidth
        val minTop = MIN_TOP_SPACE.roundToPx()
        val minBottom = MIN_BOTTOM_SPACE.roundToPx()
        val gap = DOCK_GAP.dp.roundToPx()
        val room = if (constraints.hasBoundedHeight) constraints.maxHeight else Constraints.Infinity
        // 标志最宽 400dp，两侧至少各留 16dp。
        val logoWidth = min(Z_LOGO_MAX_WIDTH.roundToPx(), width - 2 * LOGO_SIDE_INSET.roundToPx()).coerceAtLeast(0)
        val logo = measurables[0].measure(Constraints.fixed(logoWidth, (logoWidth * Z_LOGO_HEIGHT / Z_LOGO_WIDTH).roundToInt()))
        // 输入框再高也不能把顶部那点留白挤没；问候语自己不设上限，放不下的话由下面决定要不要显示。
        val greeting = measurables[1].measure(Constraints(maxWidth = width, maxHeight = if (room == Constraints.Infinity) room else room - gap))
        val composer = measurables[2].measure(
            Constraints(maxWidth = width, maxHeight = if (room == Constraints.Infinity) room else (room - minTop - gap).coerceAtLeast(0)),
        )
        val height = if (room == Constraints.Infinity) minTop + greeting.height + gap + composer.height + minBottom else room
        val rest = height - greeting.height - gap - composer.height
        val showGreeting = rest >= 0
        // 顶部留白：平时是高度的 29%；空间紧时让位，最少给底部留 16dp，再紧就贴着问候语。
        val top = if (!showGreeting) minTop else min((height * TOP_SPACE_FRACTION).roundToInt(), max(minTop, rest - minBottom)).coerceAtMost(rest)
        layout(width, height) {
            if (showGreeting) {
                greeting.placeRelative(0, top)
                // 标志的中心在问候语中心上方 40dp。这块屏幕矮，照这个位置往上会顶出界，所以压回来：顶上至少留 8dp。
                val wanted = top + (greeting.height - GREETING_MARGIN.dp.roundToPx()) / 2 - LOGO_LIFT.dp.roundToPx()
                val center = max(wanted, logo.height / 2 + LOGO_TOP_INSET.roundToPx())
                logo.placeRelative((width - logo.width) / 2, center - logo.height / 2)
            }
            composer.placeRelative(0, if (showGreeting) top + greeting.height + gap else top)
        }
    }
}

/** 按时间段的问候语（`chat.empty.greeting.*`），到了下一个换档时刻自动换。 */
@Composable
private fun greetingText(): String {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(now) {
        delay(millisUntilNextBoundary(now))
        now = System.currentTimeMillis()
    }
    val hour = Calendar.getInstance().apply { timeInMillis = now }.get(Calendar.HOUR_OF_DAY)
    return when (hour) {
        in 5..8 -> Zh.CHAT_EMPTY_GREETING_MORNING_EARLY
        in 9..11 -> Zh.CHAT_EMPTY_GREETING_MORNING
        in 12..13 -> Zh.CHAT_EMPTY_GREETING_NOON
        in 14..17 -> Zh.CHAT_EMPTY_GREETING_AFTERNOON
        in 18..22 -> Zh.CHAT_EMPTY_GREETING_EVENING
        else -> Zh.CHAT_EMPTY_GREETING_LATE_NIGHT
    }
}

private fun millisUntilNextBoundary(now: Long): Long {
    val startOfToday = Calendar.getInstance().apply {
        timeInMillis = now
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }
    for (hour in GREETING_BOUNDARY_HOURS) {
        val boundary = (startOfToday.clone() as Calendar).apply { add(Calendar.HOUR_OF_DAY, hour) }
        if (boundary.timeInMillis > now) return boundary.timeInMillis - now
    }
    val tomorrowFirst = (startOfToday.clone() as Calendar).apply { add(Calendar.HOUR_OF_DAY, 24 + GREETING_BOUNDARY_HOURS.first()) }
    return tomorrowFirst.timeInMillis - now
}

/** 问候语。大小和位置由 DraftPane 的布局决定；下面留 32dp 再接输入框。 */
@Composable
private fun DraftGreeting(modifier: Modifier) {
    val text = greetingText()
    val measurer = rememberTextMeasurer()
    BoxWithConstraints(modifier.padding(bottom = GREETING_MARGIN.dp), contentAlignment = Alignment.Center) {
        val natural = measurer.measure(AnnotatedString(text), style = greetingStyle().copy(fontSize = GREETING_MAX_FONT), maxLines = 1, softWrap = false).size.width
        val available = with(LocalDensity.current) { (maxWidth - 32.dp).roundToPx() }
        // 上游 resolveGreetingFontSizePx：30px 的文案一行放得下就用 30，否则按比例缩小，最小 20。
        val scaled = floor(GREETING_MAX_FONT.value * available / natural).sp
        val fontSize = if (available <= 0 || natural <= 0 || available >= natural) GREETING_MAX_FONT else if (scaled < GREETING_MIN_FONT) GREETING_MIN_FONT else scaled
        Text(
            text,
            style = greetingStyle().copy(fontSize = fontSize, lineHeight = fontSize * 1.2f, color = MaterialTheme.colorScheme.onBackground),
            textAlign = TextAlign.Center,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        )
    }
}

/**
 * 背后的大 Z 标志，大小和位置由 DraftPane 的布局给。浅色主题：线框，整体 70% 不透明，并用渐变把下半部分擦掉（70% 往下淡出）；
 * 深色主题（上游 `assets/Z.svg`）：同一副渐变的描边，加一层 15% 不透明的填充。
 */
@Composable
private fun ZCodeLogo() {
    val colors = ZCodeTheme.colors
    val path = remember { PathParser().parsePathString(Z_LOGO_PATH).toPath() }
    val strokeGradient = remember(colors.isDark) {
        if (colors.isDark) Brush.verticalGradient(0f to Color(0x99444444), 0.5f to Color(0x4D2A2A2A), 1f to Color(0x1A1A1A1A)) else null
    }
    Canvas(Modifier) {
        val outline = Paint()
        if (!colors.isDark) {
            // 先画进单独一层，再用「只保留目标」的混合擦掉下半部分，实现从上往下的渐隐。
            outline.alpha = 0.7f
            drawContext.canvas.saveLayer(Rect(Offset.Zero, size), outline)
        }
        // 把 400×320 的路径坐标缩放到画布大小（绕左上角缩放）。
        withTransform({ scale(size.width / Z_LOGO_WIDTH, size.height / Z_LOGO_HEIGHT, pivot = Offset.Zero) }) {
            val brush = strokeGradient
            if (brush != null) {
                drawPath(path, brush, alpha = 0.15f)
                drawPath(path, brush, style = Stroke(width = 1f))
            } else {
                drawPath(path, colors.foregroundSubtlest, style = Stroke(width = 1f))
            }
        }
        if (!colors.isDark) {
            drawRect(
                brush = Brush.verticalGradient(0f to Color.Black, 0.7f to Color.Black, 1f to Color.Transparent, startY = 0f, endY = size.height),
                blendMode = BlendMode.DstIn,
            )
            drawContext.canvas.restore()
        }
    }
}
