package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.WorkspaceCreator
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZCheckbox
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.plural
import com.tangzhuo.zcode.ui.shell.NewWorkspaceDialog
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** 列表每页 50；「已移除的项目」第一次 10 条，之后每次 +50（上游如此）。 */
private const val PAGE = 50
private const val REMOVED_FIRST = 10
private const val REMOVED_MORE = 50

/**
 * 设置里的「项目管理」（上游 `ProjectManagement.tsx`）：搜索、筛选、排序、每个项目一行，可以改名、移除、恢复；
 * 「+」新建工作区（一律建在 App 自己的目录下，`docs/01` 第 42 条）。
 *
 * 和 Mac 版不一样的：移除在这里是可用的——上游只认宿主是本机的项目，独立服务器模式下项目的宿主是 `remote:server:…`，
 * 那一页的移除整页不可达（见 `ProjectArchiveLogic.kt` 的文件头）。「同时删除它们的 ZCode 数据」不做：后端在这种模式下会拒
 * （`project.data-local-only`）。排序只有上游的三种；没有「设备」一列（没有远端设备）。
 */
@Composable
fun ProjectManagementSection(model: AppModel) {
    val store = model.projectTree
    val state by store.state.collectAsStateWithLifecycle()
    val coroutineScope = rememberCoroutineScope()
    var query by rememberSaveable { mutableStateOf("") }
    var filterName by rememberSaveable { mutableStateOf(ProjectFilter.All.name) }
    var sortName by rememberSaveable { mutableStateOf(ProjectSort.LastActive.name) }
    var shownCount by rememberSaveable { mutableIntStateOf(PAGE) }
    var selected by rememberSaveable { mutableStateOf(setOf<String>()) }
    var removing by remember { mutableStateOf<List<ProjectRow>?>(null) }
    var editing by remember { mutableStateOf<ProjectRow?>(null) }
    var creating by remember { mutableStateOf(false) }
    var removedOpen by rememberSaveable { mutableStateOf(false) }
    var removedShown by rememberSaveable { mutableIntStateOf(REMOVED_FIRST) }
    var failureDismissed by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) { store.load() }
    val now = System.currentTimeMillis()
    val tree = state.tree
    val rows = remember(tree) { tree?.let { buildProjectRows(it, now) }.orEmpty() }
    val unused = remember(rows) { summarizeUnused(rows) }
    val filter = ProjectFilter.valueOf(filterName)
    val visible = remember(rows, query, filterName, sortName) { selectProjectRows(rows, query, filter, ProjectSort.valueOf(sortName)) }
    // 依赖卡片要的行：每个项目一行（显示名 + 主目录）。没有主目录的跳过，路径去重。
    val dependencyRows = remember(rows) {
        rows.mapNotNull { row -> row.primaryRoot?.takeIf { it.isNotBlank() }?.let { DependencyProject(row.name, it) } }.distinctBy { it.path }
    }
    val removed = remember(tree) { tree?.let(::selectRemovedProjects).orEmpty() }
    // 选中的项目被删掉了就不再算选中。
    LaunchedEffect(rows) { selected = selected.intersect(rows.map { it.id }.toSet()) }

    fun remove(ids: List<String>) {
        removing = null
        selected = selected - ids.toSet()
        coroutineScope.launch {
            val names = rows.filter { it.id in ids }
            val failure = store.removeProjects(ids)
            model.store.notify(
                Notice.Message(
                    if (failure == null) countMessage(ids.size, Zh.PROJECT_MANAGEMENT_REMOVED_TOAST, Zh.PROJECT_MANAGEMENT_REMOVED_TOAST_ONE)
                    else failureMessage(Zh.PROJECT_MANAGEMENT_FAILURE_REMOVE, Zh.PROJECT_MANAGEMENT_FAILURE_REMOVE_ONE, ids.size, names.firstOrNull()?.name.orEmpty(), failure),
                ),
            )
        }
    }

    SettingsSectionFrame(model, Zh.PROJECT_MANAGEMENT_NAV, description = Zh.PROJECT_MANAGEMENT_INTRO, actions = {
        ZIconButton(ZIcons.RefreshCw, onClick = { coroutineScope.launch { store.load(keepCurrent = true) } }, contentDescription = Zh.SETTINGS_PLUGINS_REFRESH)
        ZIconButton(ZIcons.Plus, onClick = { creating = true }, contentDescription = Zh.PROJECT_NEW)
    }) {
        state.error?.takeIf { !failureDismissed }?.let { InlineNoticeBar(it, NoticeTone.Error, action = { ZButton(Zh.PROJECT_MANAGEMENT_RETRY, onClick = { failureDismissed = false; coroutineScope.launch { store.load(keepCurrent = true) } }) }) }

        // 建议卡片：有疑似不再使用的项目时提示，点「复核」切到那个筛选并把它们都选上。
        if (filter == ProjectFilter.All && unused.total > 0 && tree != null) {
            Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(ZCodeTheme.colors.card).padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(countMessage(unused.total, Zh.PROJECT_MANAGEMENT_SUGGESTION_TITLE, Zh.PROJECT_MANAGEMENT_SUGGESTION_TITLE_ONE), style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (unused.missing > 0) Text(countMessage(unused.missing, Zh.PROJECT_MANAGEMENT_SUGGESTION_MISSING, Zh.PROJECT_MANAGEMENT_SUGGESTION_MISSING_ONE), style = ZCodeType.uiSm, color = ZCodeTheme.colors.warning)
                    if (unused.empty > 0) Text(countMessage(unused.empty, Zh.PROJECT_MANAGEMENT_SUGGESTION_EMPTY, Zh.PROJECT_MANAGEMENT_SUGGESTION_EMPTY_ONE), style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
                    if (unused.idle > 0) Text(countMessage(unused.idle, Zh.PROJECT_MANAGEMENT_SUGGESTION_IDLE, Zh.PROJECT_MANAGEMENT_SUGGESTION_IDLE_ONE), style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
                }
                ZButton(Zh.PROJECT_MANAGEMENT_REVIEW.replace("{count}", unused.total.toString()), enabled = !state.changing, onClick = {
                    query = ""
                    filterName = ProjectFilter.Unused.name
                    shownCount = PAGE
                    selected = rows.filter { it.reason != null && it.removable }.map { it.id }.toSet()
                })
            }
        }

        // 项目依赖（用户 2026-12-07 要求）：依赖是项目级的，所以在项目管理这里看和清。
        // 归档、删除会话都不动它——同项目几个会话共用一个工作区，动一次会连累别人。
        DependencyCleanupCard(model, dependencyRows)

        SearchField(query = query, onQueryChange = { query = it; shownCount = PAGE; selected = emptySet() }, modifier = Modifier.fillMaxWidth(), placeholder = Zh.PROJECT_MANAGEMENT_SEARCH)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZSelect(
                value = filterName,
                options = listOf(ProjectFilter.All.name to Zh.PROJECT_MANAGEMENT_FILTER_ALL, ProjectFilter.Unused.name to Zh.PROJECT_MANAGEMENT_FILTER_UNUSED.replace("{count}", unused.total.toString())),
                onSelect = { filterName = it; shownCount = PAGE; selected = emptySet() },
                enabled = !state.changing,
                modifier = Modifier.weight(1f),
                placeholder = Zh.PROJECT_MANAGEMENT_FILTER_LABEL,
            )
            ZSelect(
                value = sortName,
                options = listOf(ProjectSort.LastActive.name to Zh.PROJECT_MANAGEMENT_SORT_LAST_ACTIVE, ProjectSort.Name.name to Zh.PROJECT_MANAGEMENT_SORT_NAME, ProjectSort.Sessions.name to Zh.PROJECT_MANAGEMENT_SORT_SESSIONS),
                onSelect = { sortName = it },
                enabled = !state.changing,
                modifier = Modifier.weight(1f),
                placeholder = Zh.PROJECT_MANAGEMENT_SORT_LABEL,
            )
        }

        when {
            tree == null && state.loading -> Text(Zh.PROJECT_MANAGEMENT_LOADING, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
            tree == null -> Text(Zh.PROJECT_MANAGEMENT_LOAD_FAILED, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
            visible.isEmpty() -> SettingsDashedNotice(
                when {
                    rows.isEmpty() -> Zh.PROJECT_MANAGEMENT_EMPTY
                    filter == ProjectFilter.Unused && query.isBlank() -> Zh.PROJECT_MANAGEMENT_NO_UNUSED
                    else -> Zh.PROJECT_MANAGEMENT_NO_RESULTS
                },
            )
            else -> Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                val selectable = rows.filter { it.removable }
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    ZCheckbox(
                        checked = selectable.isNotEmpty() && selectable.all { it.id in selected },
                        onCheckedChange = { checked -> selected = if (checked) selectable.map { it.id }.toSet() else emptySet() },
                        enabled = !state.changing && selectable.isNotEmpty(),
                    )
                    Text(Zh.PROJECT_MANAGEMENT_SELECT_ALL, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
                }
                visible.take(shownCount).forEach { row ->
                    ProjectRowView(
                        row = row,
                        now = now,
                        selected = row.id in selected,
                        busy = state.changing,
                        onToggle = { selected = if (row.id in selected) selected - row.id else selected + row.id },
                        onEdit = { editing = row },
                        onRemove = { removing = listOf(row) },
                    )
                }
                if (visible.size > shownCount) {
                    ZButton(Zh.PROJECT_MANAGEMENT_SHOW_MORE.replace("{count}", (visible.size - shownCount).coerceAtMost(PAGE).toString()), onClick = { shownCount += PAGE }, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
                }
            }
        }

        // 已移除的项目（默认收起）：每一行可以恢复。
        if (removed.isNotEmpty()) {
            val rounded = rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))
            Column(Modifier.fillMaxWidth().padding(top = 8.dp).clip(rounded).background(ZCodeTheme.colors.card)) {
                Row(Modifier.fillMaxWidth().zClickable(shape = rounded) { removedOpen = !removedOpen; if (!removedOpen) removedShown = REMOVED_FIRST }.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(ZIcons.FolderX, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                    Text(Zh.PROJECT_MANAGEMENT_REMOVED_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
                    Text(countMessage(removed.size, Zh.PROJECT_MANAGEMENT_PROJECTS_COUNT, Zh.PROJECT_MANAGEMENT_PROJECTS_COUNT_ONE), style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
                    Icon(ZIcons.ChevronRight, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(14.dp).rotate(if (removedOpen) 90f else 0f))
                }
                if (removedOpen) {
                    removed.take(removedShown).forEach { project ->
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(project.str("name").orEmpty(), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    (project.objects("roots").firstOrNull()?.str("rootPath").orEmpty()) + " · " + Zh.PROJECT_MANAGEMENT_REMOVED_WHEN.replace("{time}", relativeTime(now, project.long("updatedAt"))),
                                    style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                )
                            }
                            ZButton(Zh.PROJECT_MANAGEMENT_RESTORE, enabled = !state.changing, onClick = {
                                coroutineScope.launch {
                                    val failure = store.restoreProject(project.str("id").orEmpty())
                                    model.store.notify(
                                        Notice.Message(
                                            if (failure == null) Zh.PROJECT_MANAGEMENT_RESTORED_TOAST_ONE
                                            else Zh.PROJECT_MANAGEMENT_FAILURE_RESTORE.replace("{name}", project.str("name").orEmpty()).replace("{reason}", failure),
                                        ),
                                    )
                                }
                            })
                        }
                    }
                    if (removed.size > removedShown) {
                        ZButton(Zh.PROJECT_MANAGEMENT_SHOW_MORE.replace("{count}", (removed.size - removedShown).coerceAtMost(REMOVED_MORE).toString()), onClick = { removedShown += REMOVED_MORE }, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
                    }
                }
            }
        }

        // 底部的选择栏。
        if (selected.isNotEmpty()) {
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(Zh.PROJECT_MANAGEMENT_SELECTED.replace("{count}", selected.size.toString()), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
                ZButton(Zh.PROJECT_MANAGEMENT_CLEAR_SELECTION, enabled = !state.changing, onClick = { selected = emptySet() })
                ZButton(countMessage(selected.size, Zh.PROJECT_MANAGEMENT_REMOVE_SELECTED, Zh.PROJECT_MANAGEMENT_REMOVE_SELECTED_ONE), danger = true, enabled = !state.changing, onClick = {
                    removing = rows.filter { it.id in selected }
                })
            }
        }
    }

    // 移除的确认框。
    removing?.let { targets ->
        val sessions = targets.sumOf { it.sessions }
        ConfirmDialog(
            title = countMessage(targets.size, Zh.PROJECT_MANAGEMENT_CONFIRM_TITLE, Zh.PROJECT_MANAGEMENT_CONFIRM_TITLE_ONE),
            description = plural(targets.size, one = Zh.PROJECT_MANAGEMENT_CONFIRM_DESCRIPTION_ONE, other = Zh.PROJECT_MANAGEMENT_CONFIRM_DESCRIPTION)
                .replace("{sessions}", sessions.toString()) + "\n" + Zh.PROJECT_MANAGEMENT_CONFIRM_RESTORE_LOCAL,
            onDismiss = { removing = null },
            confirmLabel = countMessage(targets.size, Zh.PROJECT_MANAGEMENT_REMOVE_SELECTED, Zh.PROJECT_MANAGEMENT_REMOVE_SELECTED_ONE),
            onConfirm = { remove(targets.map { it.id }) },
        )
    }

    // 编辑项目：这里只能改名（独立服务器模式下每个项目只有一个目录，而且建后不能改）。
    editing?.let { row ->
        var name by remember(row.id) { mutableStateOf(row.name) }
        var failure by remember(row.id) { mutableStateOf<String?>(null) }
        ZDialog(onDismissRequest = { editing = null }, title = Zh.PROJECT_EDIT) {
            ZTextField(value = name, onValueChange = { name = it; failure = null }, modifier = Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_MCP_FORM_NAME, singleLine = true)
            failure?.let { Text(it, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.error) }
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Zh.PROJECT_MANAGEMENT_CONFIRM_CANCEL, onClick = { editing = null })
                ZButton(Zh.PROJECT_SAVE, primary = true, enabled = name.isNotBlank() && !state.changing, onClick = {
                    coroutineScope.launch {
                        val error = store.rename(row.id, WorkspaceCreator.projectName(name))
                        if (error == null) editing = null else failure = error
                    }
                })
            }
        }
    }

    if (creating) NewWorkspaceDialog(model, onDismiss = { creating = false })
}

/** 上游失败横幅的说法：「N 个项目未能移除：{name}（{reason}）」，1 个的时候用单独的那条（按语言的复数规则选，见 [countMessage]）。 */
private fun failureMessage(many: String, one: String, count: Int, name: String, reason: String): String =
    countMessage(count, many, one).replace("{name}", name).replace("{reason}", reason)

/** 一行一个项目：复选框、图标、名字（置顶标记、疑似原因）、主目录、会话数和最近活动、「…」菜单。 */
@Composable
private fun ProjectRowView(row: ProjectRow, now: Long, selected: Boolean, busy: Boolean, onToggle: () -> Unit, onEdit: () -> Unit, onRemove: () -> Unit) {
    val colors = ZCodeTheme.colors
    Column(Modifier.fillMaxWidth().background(colors.card)) {
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            ZCheckbox(checked = selected, onCheckedChange = { onToggle() }, enabled = !busy && row.removable)
            Icon(
                if (row.reason == ProjectUnusedReason.Missing) ZIcons.FolderX else ZIcons.Folder,
                contentDescription = null,
                tint = if (row.reason == ProjectUnusedReason.Missing) colors.warning else colors.foregroundSubtle,
                modifier = Modifier.size(16.dp),
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(row.name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (row.pinned) Icon(ZIcons.Pin, contentDescription = Zh.PROJECT_MANAGEMENT_PINNED, tint = colors.foregroundSubtle, modifier = Modifier.size(12.dp))
                    unusedReasonLabel(row)?.let { label ->
                        Text(
                            label,
                            style = ZCodeType.uiSm,
                            color = if (row.reason == ProjectUnusedReason.Missing) colors.warning else colors.foregroundSubtle,
                            modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).padding(horizontal = 6.dp, vertical = 1.dp),
                        )
                    }
                }
                Text(row.primaryRoot.orEmpty(), style = ZCodeType.monoSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    sessionsLabel(row.sessions) + " · " + if (row.lastActiveAt == null) Zh.PROJECT_MANAGEMENT_NEVER else relativeTime(now, row.lastActiveAt),
                    style = ZCodeType.uiSm,
                    color = colors.foregroundSubtle,
                    maxLines = 1,
                )
            }
            var menuOpen by remember { mutableStateOf(false) }
            Box {
                ZIconButton(ZIcons.MoreHorizontal, onClick = { menuOpen = true }, enabled = !busy, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.PROJECT_MANAGEMENT_ROW_ACTIONS.replace("{name}", row.name))
                ZMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    ZMenuItem(text = Zh.PROJECT_EDIT, icon = ZIcons.Pencil, enabled = !busy) {
                        menuOpen = false
                        onEdit()
                    }
                    if (row.removable) {
                        ZMenuItem(text = Zh.PROJECT_MANAGEMENT_REMOVE_ONE, danger = true, icon = ZIcons.Trash2, enabled = !busy) {
                            menuOpen = false
                            onRemove()
                        }
                    }
                }
            }
        }
    }
}
