package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.DoodleSpinner
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.scaled
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/** 项目菜单的宽：放得下比较长的项目名，又不超出屏幕。 */
private val MENU_WIDTH = 272.dp

/**
 * 选项目的菜单，三处共用同一份内容：项目列表页顶条上左边的下拉、新建任务页输入框上方那个项目选择
 * （用户 2026-12-05 定：这两处要「对齐」，选了同一个项目就都跟着走）。
 * 照上游 ProjectComposerMenu：搜索框、项目列表（当前项目打勾）。这里比上游多一项「新建工作区」
 * （工作区一律建在 App 自己的目录下，`docs/01` 第 42 条）。
 *
 * [onPick] 选中了一个项目；[onNewWorkspace] 点了「新建工作区」（对话框由调用方弹）。
 */
@Composable
fun ProjectMenuContent(model: AppModel, selectedId: String?, onPick: (String) -> Unit, onNewWorkspace: () -> Unit) {
    val projects by model.store.projects.collectAsStateWithLifecycle()
    var query by remember { mutableStateOf("") }
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    // 项目多的时候菜单自己滚动（下拉菜单里不能放惰性列表，这里是普通的纵向滚动）。
    Column(Modifier.width(MENU_WIDTH).heightIn(max = 340.dp).verticalScroll(rememberScrollState())) {
        // 按项目名或目录路径搜。
        Row(Modifier.padding(start = 4.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier.weight(1f),
                placeholder = Zh.CHAT_EMPTY_WORKSPACE_SEARCH_PLACEHOLDER,
            )
            Icon(ZIcons.Search, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(ZSizes.icon))
        }
        ZMenuItem(Texts.NEW_WORKSPACE, icon = ZIcons.Plus, onClick = onNewWorkspace)
        ZMenuDivider()
        val needle = query.trim().lowercase()
        val visible = projects.filter { project ->
            (listOfNotNull(project.str("name")) + project.objects("roots").mapNotNull { it.str("rootPath") })
                .any { it.lowercase().contains(needle) }
        }
        if (visible.isEmpty()) {
            Text(
                Zh.CHAT_EMPTY_WORKSPACE_SEARCH_EMPTY,
                style = ZCodeType.uiBase,
                color = colors.foregroundSubtlest,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 8.dp),
            )
        }
        visible.forEach { project ->
            ProjectMenuRow(project, selected = project.str("id") == selectedId) { onPick(project.str("id").orEmpty()) }
        }
    }
}

/** 菜单里的一个项目：勾选位、文件夹图标、名字。排布和 ZMenuItem 一致。 */
@Composable
private fun ProjectMenuRow(project: JsonObject, selected: Boolean, onClick: () -> Unit) {
    val material = MaterialTheme.colorScheme
    val colors = ZCodeTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .height(ZSizes.control)
            .zClickable(shape = rememberArtStyleShape(6.dp, ZRadiusMd), onClick = onClick)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(ZSizes.icon), contentAlignment = Alignment.Center) {
            if (selected) Icon(ZIcons.Check, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(ZSizes.iconSm))
        }
        Spacer(Modifier.width(6.dp))
        Icon(ZIcons.Folder, contentDescription = null, tint = DoodleTheme.colors.blue, modifier = Modifier.size(ZSizes.icon))
        Text(
            project.str("name").orEmpty(),
            style = ZCodeType.uiBase,
            color = material.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).padding(start = 8.dp),
        )
    }
}

/**
 * 顶条上下拉的小按钮（项目列表页的两个下拉用）：左边一个小图标，中间是文字，右边一个向下的小箭头。
 * 整块都能点，高 32、宽不小于 48——比原来侧栏里的小按钮好按。
 *
 * [leading] 画在文字前面的东西（项目图标，或者任务的状态点）；[placeholder] 为 true 时文字用淡墨。
 */
@Composable
fun PickerTrigger(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    placeholder: Boolean = false,
    contentDescription: String? = null,
    leading: (@Composable () -> Unit)? = null,
) {
    val doodle = DoodleTheme.colors
    val shape = rememberArtStyleShape(10.dp, RoundedCornerShape(10.dp))
    Row(
        modifier
            .height(32.dp.scaled())
            .widthIn(min = 48.dp.scaled())
            .semantics { if (contentDescription != null) this.contentDescription = contentDescription }
            .zClickable(shape = shape, onClick = onClick)
            .padding(start = 8.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        leading?.invoke()
        Text(
            text,
            style = ZCodeType.uiBaseMedium,
            color = if (placeholder) doodle.inkFaint else MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        Icon(ZIcons.ChevronDown, contentDescription = null, tint = doodle.inkFaint, modifier = Modifier.size(ZSizes.iconSm))
    }
}

/** 任务行首 16dp 的状态位：出错红点 > 未读蓝点 > 运行中（涂鸦的转圈）> 什么都没有。 */
@Composable
fun TaskMarker(marker: TaskPresentation.Marker) {
    val colors = ZCodeTheme.colors
    val doodle = DoodleTheme.colors
    Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
        when (marker) {
            TaskPresentation.Marker.Error -> Box(Modifier.size(7.dp).clip(CircleShape).background(doodle.red))
            TaskPresentation.Marker.Unread -> Box(Modifier.size(7.dp).clip(CircleShape).background(doodle.blue))
            TaskPresentation.Marker.Running -> DoodleSpinner(size = 14.dp, color = doodle.inkFaint)
            TaskPresentation.Marker.None -> Unit
        }
    }
}

/** 「等待确认」胶囊：单条用交互确认色，多条用成功色并带计数。 */
@Composable
fun WaitingBadge(count: Int) {
    val colors = ZCodeTheme.colors
    val single = count == 1
    Text(
        if (count > 1) "${Zh.TASK_LIST_PERMISSION_TAG} · $count" else Zh.TASK_LIST_PERMISSION_TAG,
        style = ZCodeType.uiXs,
        color = if (single) colors.interactionConfirmationForeground else colors.success,
        maxLines = 1,
        modifier = Modifier
            .clip(rememberArtStyleShape(10.dp, RoundedCornerShape(10.dp)))
            .background(if (single) colors.interactionConfirmationSurface else colors.success.copy(alpha = 0.14f))
            .padding(horizontal = 8.dp, vertical = 1.dp),
    )
}

/** 一行里改动的统计（+几 -几）和相对时间：列表的第二行、下拉里每一项的右边用的都是它。 */
@Composable
fun TaskMeta(task: JsonObject, activity: Map<String, JsonObject>, showChanges: Boolean) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val waiting = TaskPresentation.waitingCount(task, activity)
    val changes = TaskPresentation.changeSummary(task)
    val timeLabel = TaskPresentation.timeLabel(TaskPresentation.updatedAt(task, activity), System.currentTimeMillis())
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        when {
            // 在等用户确认：只显示胶囊，时间和改动统计都让位。
            waiting > 0 -> WaitingBadge(waiting)
            showChanges && changes != null -> {
                Text("+${changes.first}", style = ZCodeType.uiXs, color = colors.success)
                Text("-${changes.second}", style = ZCodeType.uiXs, color = material.error)
                Text(timeLabel, style = ZCodeType.uiXs, color = colors.foregroundSubtlest, maxLines = 1)
            }
            else -> Text(timeLabel, style = ZCodeType.uiXs, color = colors.foregroundSubtlest, maxLines = 1)
        }
    }
}
