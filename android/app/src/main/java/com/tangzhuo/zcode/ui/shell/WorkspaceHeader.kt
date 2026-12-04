package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.shell.TaskPresentation
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.PanelBottomIcon
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 主内容区顶栏，照 ZCode 桌面版的 WorkspaceHeader（高 48）：左边是标题，右边是操作。
 * 打开了任务时带一条底边线，新任务的空白页不带（官方的 task / draft 两种形态）。
 */
@Composable
fun WorkspaceHeader(model: AppModel, modifier: Modifier = Modifier) {
    val view by model.store.view.collectAsStateWithLifecycle()
    val session by model.store.session.collectAsStateWithLifecycle()
    val conversation = session?.model?.collectAsStateWithLifecycle()?.value
    val sidebarVisible by model.sidebarVisible.collectAsStateWithLifecycle()
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val isDraft = view is AppStore.View.NewTask
    val taskTitle = tasks.firstOrNull { it.str("taskId") == session?.sessionId }?.str("title").orEmpty()
    val title = when {
        isDraft -> Texts.NEW_TASK
        else -> conversation?.title?.takeIf { it.isNotBlank() } ?: taskTitle.takeIf { it.isNotBlank() } ?: Texts.NEW_TASK
    }
    val outline = MaterialTheme.colorScheme.outline
    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (!sidebarVisible) {
                ZIconButton(ZIcons.PanelLeft, onClick = model::toggleSidebar, modifier = Modifier.padding(end = 4.dp))
            }
            Text(
                title,
                style = ZCodeType.uiBaseMedium,
                color = MaterialTheme.colorScheme.onBackground,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = 8.dp),
            )
            // 下半部分面板的开关键（用户 2026-12-04 定，docs/01 第 42 条）：放在「…」的左边；现在只有内置浏览器一个面板，
            // 点开就是它，再点一下收起。
            val panel by model.panel.collectAsStateWithLifecycle()
            ZIconButton(
                PanelBottomIcon,
                onClick = model::togglePanel,
                selected = panel != null,
                modifier = Modifier.padding(end = 4.dp),
                contentDescription = Texts.PANEL_TOGGLE,
            )
            session?.let { TaskMenuButton(model, it.sessionId) }
        }
        if (!isDraft) Box(Modifier.fillMaxWidth().height(1.dp).background(outline.copy(alpha = outline.alpha * 0.5f)))
    }
}

/** 顶栏上的「更多」按钮，点开是任务菜单。 */
@Composable
fun TaskMenuButton(model: AppModel, taskId: String) {
    var open by rememberSaveable(taskId) { mutableStateOf(false) }
    Box {
        ZIconButton(ZIcons.Ellipsis, onClick = { open = true })
        TaskMenu(model, taskId, expanded = open, onDismissRequest = { open = false }, inHeader = true)
    }
}

/**
 * 任务菜单：置顶、重命名、归档、删除、标记为未读、（只在顶栏里）重启任务、复制路径、复制会话 ID、查看调用轨迹。
 * 顶栏的「更多」按钮和任务行的长按用的都是它；菜单锚在调用方给它安排的位置上，所以要用在和触发它的控件同一个父布局里。
 */
@Composable
fun TaskMenu(model: AppModel, taskId: String, expanded: Boolean, onDismissRequest: () -> Unit, inHeader: Boolean = false) {
    var renaming by rememberSaveable(taskId) { mutableStateOf(false) }
    ZMenu(expanded = expanded, onDismissRequest = onDismissRequest) {
        TaskMenuItems(
            model,
            taskId,
            inHeader = inHeader,
            onRename = {
                onDismissRequest()
                renaming = true
            },
            onDone = onDismissRequest,
        )
    }
    if (renaming) RenameTaskDialog(model, taskId, onDismiss = { renaming = false })
}

/** 菜单的各项，照上游 TaskActionMenuContent。「在文件管理器中打开」「前往配置」手机上不做，「反馈问题」按用户决定不做。 */
@Composable
fun TaskMenuItems(model: AppModel, taskId: String, onRename: () -> Unit, onDone: () -> Unit, inHeader: Boolean = false) {
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val activity by model.store.activity.collectAsStateWithLifecycle()
    val task = tasks.firstOrNull { it.str("taskId") == taskId }
    val pinned = task?.bool("pinned", false) ?: false
    val archived = task?.bool("archived", false) ?: false
    // 运行中的任务不能归档（上游：任务运行中，请先停止后再归档）。
    val running = task?.let { TaskPresentation.isRunning(it, activity) } ?: false
    var restarting by rememberSaveable(taskId) { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    ZMenuItem(Texts.RENAME_TASK, onClick = onRename)
    ZMenuItem(if (pinned) Texts.UNPIN_TASK else Texts.PIN_TASK) {
        model.store.setTaskPinned(taskId, !pinned)
        onDone()
    }
    if (archived) {
        ZMenuItem(Texts.UNARCHIVE_TASK) {
            model.store.unarchiveTask(taskId)
            onDone()
        }
    } else {
        ZMenuItem(Texts.ARCHIVE_TASK, enabled = !running) {
            model.store.archiveTask(taskId)
            onDone()
        }
    }
    ZMenuItem(Texts.DELETE, danger = true) {
        model.store.deleteTask(taskId)
        onDone()
    }
    ZMenuItem(Texts.MARK_UNREAD) {
        model.store.markUnread(taskId)
        onDone()
    }
    // 上游只在顶栏的菜单里提供重启任务（重启它的后台进程），侧栏行的菜单里没有。
    if (inHeader) {
        ZMenuDivider()
        ZMenuItem(if (restarting) Zh.TASK_LIST_RESTARTING else Zh.TASK_LIST_RESTART, enabled = !restarting) {
            restarting = true
            model.store.restartTask(taskId)
            onDone()
        }
    }
    ZMenuDivider()
    ZMenuItem(Zh.APP_HEADER_COPY_PATH, enabled = task?.str("workspacePath") != null) {
        clipboard.setText(AnnotatedString(task?.str("workspacePath").orEmpty()))
        onDone()
    }
    ZMenuItem(Zh.APP_HEADER_COPY_SESSION_ID) {
        clipboard.setText(AnnotatedString(taskId))
        onDone()
    }
}

@Composable
internal fun RenameTaskDialog(model: AppModel, taskId: String, onDismiss: () -> Unit) {
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val current = tasks.firstOrNull { it.str("taskId") == taskId }?.str("title").orEmpty()
    var title by rememberSaveable(taskId) { mutableStateOf(current) }
    ZDialog(onDismissRequest = onDismiss, title = Texts.RENAME_TASK) {
        ZTextField(value = title, onValueChange = { title = it }, placeholder = Texts.NEW_TASK, modifier = Modifier.fillMaxWidth())
        Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZButton(Texts.CANCEL, onClick = onDismiss)
            ZButton(
                Texts.SAVE,
                primary = true,
                enabled = title.isNotBlank() && title.trim() != current.trim(),
                onClick = {
                    model.store.renameTask(taskId, title.trim())
                    onDismiss()
                },
            )
        }
    }
}
