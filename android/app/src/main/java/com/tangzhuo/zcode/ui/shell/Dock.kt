package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.DoodleImage
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.theme.DoodleColors
import com.tangzhuo.zcode.ui.theme.LocalUiFont
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.scaled
import com.tangzhuo.zcode.ui.theme.rememberSketchCircle
import com.tangzhuo.zcode.ui.theme.sketchBorder
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.sin


/** dock 上的一项：进哪个页面、用哪个图标、叫什么。顺序就是从上到下的顺序（用户 2026-12-05 定）；
 *  竖屏手机上横过来排在顶上，从左到右还是这个顺序（PrimaryBar.kt 复用它）。 */
internal class DockEntry(val page: AppModel.Page, val icon: DoodleIcon, val label: String)

/** dock 上的六项。小字按当前语言取值，所以是函数、用到的时候现取（存成顶层的表切了语言就不变了）。 */
internal fun dockEntries(): List<DockEntry> = listOf(
    DockEntry(AppModel.Page.NewTask, DoodleIcon.DockNewTask, Texts.NEW_TASK),
    DockEntry(AppModel.Page.Workflows, DoodleIcon.DockWorkflow, Zh.AUTOMATIONS_PAGE_TAB_WORKFLOW),
    DockEntry(AppModel.Page.Plugins, DoodleIcon.DockMarket, Texts.PLUGIN_MARKET),
    DockEntry(AppModel.Page.Projects, DoodleIcon.DockProjects, Texts.PROJECT_LIST),
    DockEntry(AppModel.Page.Settings, DoodleIcon.DockSettings, Texts.SETTINGS),
    DockEntry(AppModel.Page.Account, DoodleIcon.DockAccount, Texts.ACCOUNT_CENTER),
)

/** 带小字的时候一项的基准高度（Q25 那一档）；整屏不到六项这么高（输入法弹起来了）就只留图标。 */
private val ITEM_HEIGHT = 60.dp

/**
 * 左侧的 dock（用户 2026-12-05 定，像 Ubuntu 的那种）：只有图标和一行小字，六项从上到上是
 * 新建任务、工作流、插件市场、项目列表、设置、个人中心。图标是 LibTV 按文字生成的涂鸦贴纸。
 * 现在所在的页面，图标背后用马克笔圈了一圈；别的页面上的文字是淡墨。
 * 「项目列表」的图标右上角有一个小点：有任务出错了是红的，有任务没看或者等着确认是蓝的。
 */
@Composable
fun Dock(model: AppModel, modifier: Modifier = Modifier) {
    val page by model.page.collectAsStateWithLifecycle()
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val activity by model.store.activity.collectAsStateWithLifecycle()
    val doodle = DoodleTheme.colors
    // 宽度和图标大小按两档尺寸走（P26 那一档放大一成），见 UiScale.kt。
    val dockWidth = 58.dp.scaled()
    val itemHeight = ITEM_HEIGHT.scaled()
    // 小字跟着界面语言变：语言一变这个 remember 的键就变，列表跟着重取；平时不重新分配。
    val entries = remember(AppLanguage.current) { dockEntries() }
    BoxWithConstraints(modifier.width(dockWidth).fillMaxHeight()) {
        val showLabel = maxHeight >= itemHeight * entries.size
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Spacer(Modifier.height(6.dp))
            entries.forEach { entry ->
                val active = page == entry.page
                val badge = if (entry.page == AppModel.Page.Projects) attentionBadge(doodle, tasks, activity) else null
                DockItem(entry, active = active, badge = badge, showLabel = showLabel) { model.open(entry.page) }
            }
        }
    }
}

/**
 * 「项目列表」图标上的小点。只看没归档的任务：出错的红点最要紧；其次是有没看过的（未读）或者在等用户确认的。
 * 都没有就不画。
 */
internal fun attentionBadge(doodle: DoodleColors, tasks: List<JsonObject>, activity: Map<String, JsonObject>): Color? {
    var unread = false
    for (task in tasks) {
        if (task.bool("archived", false)) continue
        when (TaskPresentation.marker(task, activity)) {
            TaskPresentation.Marker.Error -> return doodle.red
            TaskPresentation.Marker.Unread -> unread = true
            else -> Unit
        }
        if (TaskPresentation.waitingCount(task, activity) > 0) unread = true
    }
    return if (unread) doodle.blue else null
}

@Composable
internal fun DockItem(entry: DockEntry, active: Boolean, badge: Color?, showLabel: Boolean, onClick: () -> Unit) {
    val doodle = DoodleTheme.colors
    val circle = rememberSketchCircle(seed = entry.page.ordinal + 1, wobble = 0.8.dp)
    val pressedShape = RoundedCornerShape(14.dp)
    val iconSize = (if (showLabel) 32.dp else 28.dp).scaled()
    Column(
        Modifier
            .fillMaxWidth()
            .zClickable(shape = pressedShape, onClick = onClick)
            .padding(top = if (showLabel) 5.dp else 3.dp, bottom = if (showLabel) 5.dp else 3.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.size(iconSize + 10.dp), contentAlignment = Alignment.Center) {
            if (active) {
                // 马克笔圈的一圈：淡底，加一道雾霭蓝的墨线。
                Box(Modifier.fillMaxSize().background(doodle.selectedInk, circle).sketchBorder(circle, doodle.blue, width = 1.4.dp, echo = doodle.inkEcho))
            }
            DoodleImage(entry.icon, size = iconSize)
            badge?.let {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(1.dp)
                        .size(8.dp)
                        .background(it, CircleShape)
                        .border(1.5.dp, MaterialTheme.colorScheme.background, CircleShape),
                )
            }
        }
        if (showLabel) {
            Text(
                entry.label,
                style = TextStyle(fontFamily = LocalUiFont.current, fontSize = 11.sp.scaled(), lineHeight = 14.sp.scaled()),
                color = if (active) doodle.ink else doodle.inkFaint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * dock 和内容之间那道分隔：不是直尺画的线，是一笔略有起伏的竖线。
 */
@Composable
fun SquiggleDivider(modifier: Modifier = Modifier, color: Color = DoodleTheme.colors.inkSoft) {
    Canvas(modifier.width(2.dp).fillMaxHeight()) {
        val wavelength = 26.dp.toPx()
        val amplitude = 0.7.dp.toPx()
        val steps = max(8, (size.height / (wavelength / 8)).toInt())
        val path = Path()
        for (i in 0..steps) {
            val t = i.toFloat() / steps
            val y = size.height * t
            val x = size.width / 2f + amplitude * sin(2.0 * PI * y / wavelength).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(path, color, style = Stroke(1.1.dp.toPx(), cap = StrokeCap.Round))
    }
}

/**
 * 竖屏布局里第一栏和下面内容之间那道分隔：和 [SquiggleDivider] 是同一笔，只是横着画。
 */
@Composable
fun HorizontalSquiggleDivider(modifier: Modifier = Modifier, color: Color = DoodleTheme.colors.inkSoft) {
    Canvas(modifier.fillMaxWidth().height(2.dp)) {
        val wavelength = 26.dp.toPx()
        val amplitude = 0.7.dp.toPx()
        val steps = max(8, (size.width / (wavelength / 8)).toInt())
        val path = Path()
        for (i in 0..steps) {
            val t = i.toFloat() / steps
            val x = size.width * t
            val y = size.height / 2f + amplitude * sin(2.0 * PI * x / wavelength).toFloat()
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(path, color, style = Stroke(1.1.dp.toPx(), cap = StrokeCap.Round))
    }
}
