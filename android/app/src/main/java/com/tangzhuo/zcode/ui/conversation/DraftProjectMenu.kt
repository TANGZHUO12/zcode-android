package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.shell.NewWorkspaceDialog
import com.tangzhuo.zcode.ui.shell.ProjectMenuContent
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.rememberSketchShape

/**
 * 新建任务页输入框卡片顶上的项目选择，照上游 ProjectComposerMenu：一个药丸按钮（文件夹图标、项目名、下拉箭头），
 * 点开向上弹菜单。选了之后新任务建在那个项目里。
 *
 * Q25 版（用户 2026-12-05 定）：这个药丸要「按得动」，并且和项目列表页左边的下拉对齐——
 * 两处用的是同一份菜单内容（[ProjectMenuContent]：搜索、新建工作区、项目列表），选了项目两处一起换。
 * 药丸整块是点按区，高 32、宽不小于 48。
 *
 * 和上游的两处不同：这个服务端在独立服务器模式下不允许没有项目的会话，所以没有「不在项目中工作」。
 */
@Composable
internal fun DraftProjectMenu(model: AppModel, projectId: String?, modifier: Modifier = Modifier) {
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val current = projects.firstOrNull { it.str("id") == projectId }
    var open by remember { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }
    val doodle = DoodleTheme.colors
    // 形状是胶囊（圆角 = 高度的一半）。不能用「手绘圆形」：那个按高度取直径，会把一行宽的药丸裁成一个圆，
    // 项目名就被裁掉了（2026-12-05 用户在 Q25 上实测到）。
    val shape = rememberSketchShape(16.dp, seed = 3, wobble = 0.5.dp)
    Box(modifier) {
        Row(
            Modifier
                .height(32.dp)
                .widthIn(min = 48.dp)
                .semantics { contentDescription = Zh.CHAT_EMPTY_WORKSPACE_MENU }
                .zClickable(shape = shape, onClick = { open = true })
                .padding(start = 10.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(ZIcons.Folder, contentDescription = null, tint = doodle.blue, modifier = Modifier.size(14.dp))
            Text(
                current?.str("name") ?: Zh.CHAT_EMPTY_SELECT_PROJECT,
                style = ZCodeType.uiBaseMedium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Icon(ZIcons.ChevronDown, contentDescription = null, tint = doodle.inkFaint, modifier = Modifier.size(12.dp))
        }
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            ProjectMenuContent(
                model,
                projectId,
                onPick = {
                    open = false
                    model.store.selectNewTaskProject(it)
                    model.onDraftProjectSelected(it)
                },
                onNewWorkspace = {
                    open = false
                    creating = true
                },
            )
        }
    }
    if (creating) NewWorkspaceDialog(model, onDismiss = { creating = false })
}
