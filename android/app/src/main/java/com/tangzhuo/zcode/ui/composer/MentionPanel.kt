package com.tangzhuo.zcode.ui.composer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.ui.components.zClickable

enum class PanelStatusKind { Loading, Error, Notice, Empty }

/** 面板里的一个候选项。[content] 是这一行怎么画。 */
class PanelOption(val id: String, val disabled: Boolean = false, val content: @Composable () -> Unit)

/** 面板里的一个分组。 */
class PanelSection(
    val id: String,
    val title: String,
    val options: List<PanelOption>,
    val emptyText: String,
    val loading: Boolean = false,
    val loadingText: String? = null,
    val errorText: String? = null,
    val noticeText: String? = null,
    /** 只有一个分组时也显示组名。 */
    val showHeader: Boolean = false,
)

/** 面板展开后的一行。 */
sealed interface PanelRow {
    val sectionId: String

    data class Header(override val sectionId: String, val title: String) : PanelRow
    data class Status(override val sectionId: String, val kind: PanelStatusKind, val text: String) : PanelRow
    class Option(override val sectionId: String, val option: PanelOption, val index: Int) : PanelRow
}

/** 还在加载、出了错、或者有内容的分组才显示（上游 buildVisibleMentionGroups）。 */
fun isVisibleSection(section: PanelSection): Boolean =
    section.loading || section.errorText != null || section.noticeText != null || section.options.isNotEmpty()

fun visibleSections(sections: List<PanelSection>): List<PanelSection> = sections.filter(::isVisibleSection)

/** 把分组展开成行：组名，然后是出错 / 提示 / 加载中 / 空状态 / 候选（上游 buildVirtualRows）。 */
fun buildPanelRows(sections: List<PanelSection>): List<PanelRow> {
    val rows = ArrayList<PanelRow>()
    var index = 0
    val showHeaders = sections.size > 1
    for (section in sections) {
        if ((showHeaders || section.showHeader) && section.title.isNotBlank()) rows += PanelRow.Header(section.id, section.title)
        when {
            section.errorText != null -> rows += PanelRow.Status(section.id, PanelStatusKind.Error, section.errorText)
            section.noticeText != null -> rows += PanelRow.Status(section.id, PanelStatusKind.Notice, section.noticeText)
            section.loading -> rows += PanelRow.Status(section.id, PanelStatusKind.Loading, section.loadingText ?: section.emptyText)
            section.options.isEmpty() -> rows += PanelRow.Status(section.id, PanelStatusKind.Empty, section.emptyText)
            else -> for (option in section.options) rows += PanelRow.Option(section.id, option, index++)
        }
    }
    return rows
}

private fun rowKey(row: PanelRow): String = when (row) {
    is PanelRow.Header -> "${row.sectionId}:header"
    is PanelRow.Status -> "${row.sectionId}:status:${row.kind}"
    is PanelRow.Option -> "${row.sectionId}:option:${row.option.id}"
}

/**
 * 候选面板。「+」号菜单和 `/` `@` `$` `#` 的面板共用它（上游 MentionPanel）：
 * 一列分组，每组一个组名；选中项高亮；没有查询词时下面带一行提示和 `@` `/` `$` 的快捷键说明。
 */
@Composable
fun MentionPanel(
    rows: List<PanelRow>,
    selectedIndex: Int,
    hasActiveQuery: Boolean,
    emptyText: String,
    description: String,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val shape = rememberArtStyleShape(ZSizes.radius2xl, RoundedCornerShape(ZSizes.radius2xl))
    val listState = rememberLazyListState()
    val selectedRow = rows.indexOfFirst { it is PanelRow.Option && it.index == selectedIndex }
    // 键盘上下选的时候，把选中项滚到可见范围内。
    LaunchedEffect(selectedRow) {
        if (selectedRow >= 0 && listState.layoutInfo.visibleItemsInfo.none { it.index == selectedRow }) listState.animateScrollToItem(selectedRow)
    }
    Column(modifier.widthIn(max = 560.dp).clip(shape).background(colors.menu).border(1.dp, material.outline, shape)) {
        if (rows.isNotEmpty()) {
            // 列表最多 224dp；空间不够（输入法顶起、屏幕矮）时让位给输入框，列表自己滚动。
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = 224.dp),
                contentPadding = PaddingValues(start = 4.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
            ) {
                items(rows.size, key = { rowKey(rows[it]) }) { index ->
                    when (val row = rows[index]) {
                        is PanelRow.Header -> PanelHeaderRow(row.title)
                        is PanelRow.Status -> PanelStatusRow(row.kind, row.text)
                        is PanelRow.Option -> PanelOptionRow(
                            selected = row.index == selectedIndex,
                            disabled = row.option.disabled,
                            onClick = { onSelect(row.index) },
                            content = row.option.content,
                        )
                    }
                }
            }
        } else if (hasActiveQuery && emptyText.isNotEmpty()) {
            Text(emptyText, style = ZCodeType.uiBase, color = colors.foregroundSubtlest, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
        }
        if (!hasActiveQuery) {
            if (description.isNotEmpty()) {
                Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(ZIcons.Info, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(16.dp))
                    Text(description, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
                }
            }
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    ShortcutHint("@", Texts.SHORTCUT_CONTEXT)
                    ShortcutHint("/", Texts.SHORTCUT_CAPABILITY)
                    ShortcutHint("$", Texts.SHORTCUT_SKILL)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(ZIcons.Info, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(16.dp))
                    Text(Texts.CONTEXT_SEARCH_HINT, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                }
            }
        }
    }
}

/** 快捷键帽加说明：`@ 添加上下文`。 */
@Composable
private fun ShortcutHint(key: String, label: String) {
    val colors = ZCodeTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(20.dp).clip(rememberArtStyleShape(ZSizes.radiusSm, RoundedCornerShape(ZSizes.radiusSm))).background(colors.tag), contentAlignment = Alignment.Center) {
            Text(key, style = ZCodeType.uiSm.copy(fontFamily = ZCodeType.mono), color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
        }
        Text(label, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
    }
}

@Composable
private fun PanelHeaderRow(title: String) {
    Row(Modifier.fillMaxWidth().height(32.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        // 上游是 capitalize：只对拉丁字母生效。
        Text(title.uppercase(), style = ZCodeType.uiBaseSemiBold, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun PanelStatusRow(kind: PanelStatusKind, text: String) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    when (kind) {
        PanelStatusKind.Loading -> repeat(4) {
            Row(Modifier.height(32.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(20.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).background(colors.surfaceHover))
                Box(Modifier.width(112.dp).height(12.dp).clip(rememberArtStyleShape(2.dp, RoundedCornerShape(2.dp))).background(colors.surfaceHover))
            }
        }

        PanelStatusKind.Error -> Box(
            Modifier.fillMaxWidth().padding(vertical = 1.dp).clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(material.error).padding(horizontal = 20.dp, vertical = 8.dp),
        ) { Text(text, style = ZCodeType.uiBase, color = material.onError) }

        PanelStatusKind.Notice -> Row(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(ZIcons.CircleAlert, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(14.dp))
            Text(text, style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }

        PanelStatusKind.Empty -> Text(text, style = ZCodeType.uiBase, color = colors.foregroundSubtlest, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
    }
}

@Composable
private fun PanelOptionRow(selected: Boolean, disabled: Boolean, onClick: () -> Unit, content: @Composable () -> Unit) {
    val colors = ZCodeTheme.colors
    val shape = rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))
    Row(
        Modifier
            .fillMaxWidth()
            .height(32.dp)
            .clip(shape)
            .background(if (selected && !disabled) colors.selected else Color.Transparent)
            .zClickable(enabled = !disabled, shape = shape, onClick = onClick)
            .alpha(if (disabled) 0.5f else 1f)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f)) { content() }
    }
}

// ── 各类候选行长什么样 ─────────────────────────────────────────────────────

/**
 * 文件：图标、文件名、它所在的目录（相对工作区，带结尾的斜杠）。目录用文件夹图标。
 * 来自项目附加目录的文件，右侧标出它所在根目录的名字。
 */
@Composable
fun FileOptionContent(item: MentionItem) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val directory = item.data?.kind == "directory"
    val relative = item.data?.relativePath?.takeIf { it.isNotBlank() } ?: item.value
    val slash = relative.lastIndexOf('/')
    val shownDirectory = if (slash <= 0) "" else relative.substring(0, slash + 1)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Icon(if (directory) ZIcons.Folder else ZIcons.File, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp))
        Text(item.label, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        if (!directory && shownDirectory.isNotEmpty()) {
            Text(shownDirectory, style = ZCodeType.uiBase, color = colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
        item.data?.rootName?.let {
            Text(it, style = ZCodeType.uiXs, color = colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 128.dp))
        }
    }
}

/** 会话：对话图标、标题、所在目录的名字。 */
@Composable
fun SessionOptionContent(item: MentionItem) {
    IconLabelDetail(icon = ZIcons.MessagesSquare, iconSize = 14.dp, label = item.label, detail = item.description)
}

/** 技能：星星棒图标、名字、来源和描述。 */
@Composable
fun SkillOptionContent(item: MentionItem) = IconLabelDetail(icon = ZIcons.WandSparkles, iconSize = 14.dp, label = item.displayLabel ?: item.label, detail = item.description)

/** 插件：插件图标、按界面语言显示的名字、描述。 */
@Composable
fun PluginOptionContent(item: MentionItem) {
    val colors = ZCodeTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.size(20.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).background(colors.pluginNodeBackground), contentAlignment = Alignment.Center) {
            Icon(ZIcons.Cable, contentDescription = null, tint = colors.pluginNode, modifier = Modifier.size(12.dp))
        }
        Text(item.displayLabel ?: item.label, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
        Text(
            item.description,
            style = ZCodeType.uiXs,
            color = colors.foregroundSubtlest,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
    }
}

/** `/` 面板里的命令、技能、子智能体：[label] 不超过四成宽，描述占其余。 */
@Composable
fun SlashOptionContent(label: String, suggestion: PromptSuggestion) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 160.dp))
        Text(suggestion.description, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun IconLabelDetail(icon: ImageVector, iconSize: androidx.compose.ui.unit.Dp, label: String, detail: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(iconSize))
        Text(label, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        if (detail.isNotEmpty()) {
            Text(detail, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
    }
}
