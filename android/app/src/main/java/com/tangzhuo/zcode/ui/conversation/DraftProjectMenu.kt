package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextOverflow
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.serialization.json.JsonObject
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.components.zClickable

/**
 * 新建任务页输入框卡片顶上的项目选择，照上游 ProjectComposerMenu：一个药丸按钮（文件夹图标、项目名、下拉箭头），
 * 点开向上弹菜单：搜索框、项目列表（当前项目打勾）。选了之后新任务建在那个项目里。
 *
 * 和上游的两处不同：这个服务端在独立服务器模式下不允许没有项目的会话，所以没有「不在项目中工作」；
 * 「创建项目」在阶段 C 和侧栏的「添加项目」一起做。
 */
@Composable
internal fun DraftProjectMenu(store: AppStore, projects: List<JsonObject>, projectId: String?, modifier: Modifier = Modifier) {
    val current = projects.firstOrNull { it.str("id") == projectId }
    var open by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    Box(modifier) {
        Row(
            Modifier
                .height(ZSizes.control)
                .widthIn(max = 240.dp)
                .semantics { contentDescription = Zh.CHAT_EMPTY_WORKSPACE_MENU }
                .zClickable(shape = CircleShape, onClick = { open = true })
                .padding(start = 12.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(ZIcons.Folder, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(ZSizes.icon))
            Text(
                current?.str("name") ?: Zh.CHAT_EMPTY_SELECT_PROJECT,
                style = ZCodeType.uiBase,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Icon(ZIcons.ChevronDown, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(ZSizes.iconSm))
        }
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            Column(Modifier.width(288.dp)) {
                // 按项目名或目录路径搜。
                Row(Modifier.padding(start = 4.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ZTextField(
                        value = query,
                        onValueChange = { query = it },
                        modifier = Modifier.weight(1f),
                        placeholder = Zh.CHAT_EMPTY_WORKSPACE_SEARCH_PLACEHOLDER,
                    )
                    Icon(ZIcons.Search, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtlest, modifier = Modifier.size(ZSizes.icon))
                }
                val needle = query.trim().lowercase()
                val visible = projects.filter { project ->
                    (listOfNotNull(project.str("name")) + project.objects("roots").mapNotNull { it.str("rootPath") })
                        .any { it.lowercase().contains(needle) }
                }
                if (visible.isEmpty()) {
                    Text(
                        Zh.CHAT_EMPTY_WORKSPACE_SEARCH_EMPTY,
                        style = ZCodeType.uiBase,
                        color = ZCodeTheme.colors.foregroundSubtlest,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 8.dp),
                    )
                }
                visible.forEach { project ->
                    ProjectMenuRow(project, selected = project.str("id") == projectId) {
                        open = false
                        query = ""
                        store.selectNewTaskProject(project.str("id").orEmpty())
                    }
                }
            }
        }
    }
}

/** 菜单里的一个项目：勾选位、文件夹图标、名字。排布和 ZMenuItem 一致。 */
@Composable
private fun ProjectMenuRow(project: JsonObject, selected: Boolean, onClick: () -> Unit) {
    val material = MaterialTheme.colorScheme
    Row(
        Modifier
            .fillMaxWidth()
            .height(ZSizes.control)
            .zClickable(shape = ZRadiusMd, onClick = onClick)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(ZSizes.icon), contentAlignment = Alignment.Center) {
            if (selected) Icon(ZIcons.Check, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(ZSizes.iconSm))
        }
        Spacer(Modifier.width(6.dp))
        Icon(ZIcons.Folder, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(ZSizes.icon))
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
