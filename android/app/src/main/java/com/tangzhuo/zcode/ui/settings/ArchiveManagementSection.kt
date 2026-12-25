package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import com.tangzhuo.zcode.data.ProjectTreeStore
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** 自动归档的可选天数（上游只给这四个）。 */
private val AUTO_ARCHIVE_DAYS = listOf(3, 7, 14, 30)

/** 每个分组一页显示几条（上游 50）。 */
private const val PAGE = 50

/**
 * 设置里的「归档管理」（上游 `ArchiveManagement.tsx` + `TaskAutoArchiveSettings`）：上面是自动归档的两个设置，
 * 下面是已归档的会话——按项目分组（默认收起），可以搜索、排序、按项目筛选、取消归档、永久删除。
 * 永久删除先预检（每批 20 条，把要删的 / 保留的 / 这次删不了的列出来），确认了才真删。说明见 `docs/02`「项目管理和归档管理」。
 */
@Composable
fun ArchiveManagementSection(model: AppModel) {
    val store = model.projectTree
    val state by store.state.collectAsStateWithLifecycle()
    val settings by model.settings.settings.collectAsStateWithLifecycle()
    val coroutineScope = rememberCoroutineScope()
    var query by rememberSaveable { mutableStateOf("") }
    var sortName by rememberSaveable { mutableStateOf(ArchiveSort.Updated.name) }
    var projectFilter by rememberSaveable { mutableStateOf("all") }
    // 收起着的分组（上游默认全部收起）；每个分组先显示 50 条。
    var collapsed by rememberSaveable { mutableStateOf(setOf<String>()) }
    var shown by remember { mutableStateOf<Map<String, Int>>(emptyMap()) }
    // 永久删除的确认框：检查中（预检汇总）→ 清单 → 确认。
    var checking by remember { mutableStateOf<DeletionPreview?>(null) }
    var checkDone by remember { mutableStateOf(false) }
    var cancelled by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) { store.load() }
    val tree = state.tree
    val sort = ArchiveSort.valueOf(sortName)
    val groups = remember(tree, query, sortName, projectFilter) { tree?.let { buildArchiveGroups(it, query, sort, projectFilter) }.orEmpty() }
    val projectOptions = remember(tree) { tree?.let(::buildArchiveProjectOptions).orEmpty() }
    val allVisible = remember(groups) { groups.flatMap { it.tasks } }

    /** 永久删除一批：先一批一批预检，把清单摆出来，用户确认了才删。 */
    fun requestDelete(tasks: List<JsonObject>) {
        val candidates = tasks.filter { it.bool("archived", false) }.distinctBy(::archiveTaskKey)
        if (candidates.isEmpty() || state.archiving) return
        val preview = DeletionPreview(candidates.size)
        checking = preview
        checkDone = false
        cancelled = false
        coroutineScope.launch {
            try {
                // 一批一批来：智能体一批只扫一遍引用；用户取消后不发下一批，在途的结果丢弃。
                candidates.chunked(ProjectTreeStore.PREVIEW_BATCH_SIZE).forEach { batch ->
                    if (cancelled) return@launch
                    val result = runCatching { store.previewDeletions(batch) }.getOrNull()
                    val results = result?.objects("results").orEmpty()
                    batch.forEachIndexed { index, task ->
                        val item = results.getOrNull(index)
                        val previewResult = item?.sub("preview")
                        if (previewResult != null) preview.accept(task, previewResult) else preview.fail(task)
                    }
                    preview.advance(batch.size)
                }
                checkDone = true
            } catch (cancelledError: CancellationException) {
                throw cancelledError
            } finally {
                if (!checkDone) checking = null
            }
        }
    }

    fun unarchive(tasks: List<JsonObject>) {
        val candidates = tasks.filter { it.bool("archived", false) }.distinctBy(::archiveTaskKey)
        if (candidates.isEmpty()) return
        coroutineScope.launch { store.unarchive(candidates) }
    }

    SettingsSectionFrame(model, Zh.ARCHIVES_NAV, needsSettings = true) {
        // 自动归档（两个设置键，服务端每 5 分钟扫一轮）。
        SettingsCard {
            SettingsRow(Zh.SETTINGS_TASK_AUTO_ARCHIVE, description = Zh.SETTINGS_TASK_AUTO_ARCHIVE_DESCRIPTION) {
                ZSwitch(
                    checked = settings?.bool("taskAutoArchiveEnabled") == true,
                    onCheckedChange = { coroutineScope.saveSetting(model, jsonObj("taskAutoArchiveEnabled" to it)) },
                )
            }
            SettingsRow(Zh.SETTINGS_TASK_AUTO_ARCHIVE_DAYS, description = Zh.SETTINGS_TASK_AUTO_ARCHIVE_DAYS_DESCRIPTION, wide = true) {
                ZSelect(
                    value = (settings?.long("taskAutoArchiveOlderThanDays") ?: 30L).toString(),
                    options = AUTO_ARCHIVE_DAYS.map { days -> days.toString() to autoArchiveDaysLabel(days) },
                    onSelect = { coroutineScope.saveSetting(model, jsonObj("taskAutoArchiveOlderThanDays" to it.toInt())) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }

        // 已归档的会话。
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(Zh.ARCHIVES_TITLE, style = ZCodeType.uiLg.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
            ZButton(
                if (query.isNotBlank() || projectFilter != "all") Zh.ARCHIVES_DELETE_FILTERED else Zh.ARCHIVES_DELETE_ALL,
                onClick = { requestDelete(allVisible) },
                danger = true,
                enabled = !state.archiving && state.error == null && allVisible.isNotEmpty(),
            )
        }
        SearchField(query = query, onQueryChange = { query = it }, modifier = Modifier.fillMaxWidth(), placeholder = Zh.ARCHIVES_SEARCH)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZSelect(
                value = sortName,
                options = listOf(ArchiveSort.Updated.name to Zh.ARCHIVES_SORT_UPDATED, ArchiveSort.Created.name to Zh.ARCHIVES_SORT_CREATED),
                onSelect = { sortName = it },
                modifier = Modifier.weight(1f),
                placeholder = Zh.ARCHIVES_SORT_LABEL,
            )
            ZSelect(
                value = projectFilter,
                options = listOf("all" to Zh.ARCHIVES_ALL_PROJECTS) + projectOptions.map { it.key to archiveGroupName(it) },
                onSelect = { projectFilter = it },
                modifier = Modifier.weight(1f),
                placeholder = Zh.ARCHIVES_PROJECT_LABEL,
            )
        }
        state.error?.let { InlineNoticeBar(it, NoticeTone.Error) }
        if (state.archiving) {
            Text(Zh.ARCHIVES_WORKING, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        }
        state.outcome?.let { outcome ->
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    Zh.ARCHIVES_RESULT.replace("{succeeded}", outcome.succeeded.toString()).replace("{failed}", outcome.failed.toString()).replace("{skipped}", outcome.skipped.toString()),
                    style = ZCodeType.uiSm,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                outcome.details.forEach { Text(it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle) }
            }
        }
        when {
            tree == null && state.loading -> Text(Zh.ARCHIVES_LOADING, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
            tree == null && state.error != null -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(Zh.ARCHIVES_LOAD_FAILED, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                ZButton(Zh.ARCHIVES_RETRY, onClick = { coroutineScope.launch { store.load() } })
            }
            groups.isEmpty() -> SettingsDashedNotice(if (query.isNotBlank() || projectFilter != "all") Zh.ARCHIVES_NO_RESULTS else Zh.ARCHIVES_EMPTY)
            else -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                groups.forEach { group ->
                    ArchiveGroupCard(
                        group = group,
                        collapsed = group.key in collapsed,
                        sortByCreated = sort == ArchiveSort.Created,
                        onToggle = { collapsed = if (group.key in collapsed) collapsed - group.key else collapsed + group.key },
                        shownCount = shown[group.key] ?: PAGE,
                        onShowMore = { shown = shown + (group.key to ((shown[group.key] ?: PAGE) + PAGE)) },
                        busy = state.archiving,
                        onDelete = { requestDelete(listOf(it)) },
                        onUnarchive = { unarchive(listOf(it)) },
                        onDeleteAll = { requestDelete(group.tasks) },
                        onUnarchiveAll = { unarchive(group.tasks) },
                    )
                }
            }
        }
    }

    checking?.let { preview ->
        val finished = checkDone && !cancelled
        ZDialog(
            onDismissRequest = { if (!state.archiving) { cancelled = true; checking = null } },
            title = if (finished) Zh.ARCHIVES_DELETE_TITLE.replace("{count}", preview.approved.size.toString()) else Zh.ARCHIVES_DELETE_TITLE.replace("{count}", preview.total.toString()),
        ) {
            // 内容自己滚动，底部按钮固定在弹窗里：列表长时不会再把「删除」挤出小屏窗口。
            Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!finished) {
                    Text(Zh.ARCHIVES_CHECKING_PROGRESS.replace("{completed}", preview.completed.toString()).replace("{total}", preview.total.toString()), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                    Text(Zh.ARCHIVES_CHECKING_DESCRIPTION, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
                } else {
                    Text(Zh.ARCHIVES_DELETE_DESCRIPTION, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                    for ((heading, items) in listOf(Zh.ARCHIVES_WILL_DELETE to preview.willDelete, Zh.ARCHIVES_WILL_KEEP to preview.retained + listOf(Zh.ARCHIVES_KEEP_SHARES, Zh.ARCHIVES_KEEP_EXTERNAL), Zh.ARCHIVES_CANNOT_DELETE to preview.blocked)) {
                        Text(heading, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                        if (items.isEmpty()) Text(Zh.ARCHIVES_NONE, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle) else items.forEach { Text("• $it", style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle) }
                    }
                }
            }
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ZButton(Zh.PROJECT_MANAGEMENT_CONFIRM_CANCEL, onClick = { cancelled = true; checking = null }, enabled = !state.archiving)
                    if (finished) {
                        ZButton(
                            Zh.ARCHIVES_DELETE_COUNT.replace("{count}", preview.approved.size.toString()),
                            onClick = {
                                checking = null
                                coroutineScope.launch { store.deleteArchived(preview.approved) }
                            },
                            danger = true,
                            enabled = preview.approved.isNotEmpty() && !state.archiving,
                        )
                    } else {
                        ZButton(Zh.ARCHIVES_CHECKING, onClick = {}, enabled = false)
                    }
                }
        }
    }
}

private fun autoArchiveDaysLabel(days: Int): String = when (days) {
    3 -> Zh.SETTINGS_TASK_AUTO_ARCHIVE_DAYS_OPTION_3
    7 -> Zh.SETTINGS_TASK_AUTO_ARCHIVE_DAYS_OPTION_7
    14 -> Zh.SETTINGS_TASK_AUTO_ARCHIVE_DAYS_OPTION_14
    else -> Zh.SETTINGS_TASK_AUTO_ARCHIVE_DAYS_OPTION_30
}

/** 一组已归档的会话：头（文件夹图标、组名、数量、「…」菜单），展开后是会话行。 */
@Composable
private fun ArchiveGroupCard(
    group: ArchiveGroup,
    collapsed: Boolean,
    sortByCreated: Boolean,
    onToggle: () -> Unit,
    shownCount: Int,
    onShowMore: () -> Unit,
    busy: Boolean,
    onDelete: (JsonObject) -> Unit,
    onUnarchive: (JsonObject) -> Unit,
    onDeleteAll: () -> Unit,
    onUnarchiveAll: () -> Unit,
) {
    val colors = ZCodeTheme.colors
    val rounded = rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))
    Column(Modifier.fillMaxWidth().clip(rounded).background(colors.card)) {
        var menuOpen by remember { mutableStateOf(false) }
        Row(
            Modifier.fillMaxWidth().height(44.dp).zClickable(shape = rounded) { onToggle() }.padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(ZIcons.Folder, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
            Text(archiveGroupName(group), style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Text(Zh.ARCHIVES_COUNT.replace("{count}", group.tasks.size.toString()), style = ZCodeType.uiSm, color = colors.foregroundSubtle)
            Box {
                ZIconButton(ZIcons.MoreHorizontal, onClick = { menuOpen = true }, enabled = !busy, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.ARCHIVES_GROUP_ACTIONS.replace("{name}", archiveGroupName(group)))
                ZMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    ZMenuItem(text = Zh.ARCHIVES_UNARCHIVE_ALL, icon = ZIcons.ArchiveRestore, enabled = !busy) {
                        menuOpen = false
                        onUnarchiveAll()
                    }
                    ZMenuItem(text = Zh.ARCHIVES_DELETE_ALL, danger = true, icon = ZIcons.Trash2, enabled = !busy) {
                        menuOpen = false
                        onDeleteAll()
                    }
                }
            }
            Icon(ZIcons.ChevronRight, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp).rotate(if (collapsed) 0f else 90f))
        }
        if (!collapsed) {
            group.tasks.take(shownCount).forEach { task ->
                // 时间按当前的排序取：按创建时间排就显示创建时间。
                val time = formatTimestamp(if (sortByCreated) task.long("createdAt") else task.long("updatedAt"))
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(task.str("title")?.takeIf { it.isNotBlank() } ?: task.str("taskId").orEmpty(), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(time, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                    }
                    ZIconButton(ZIcons.Trash2, onClick = { onDelete(task) }, enabled = !busy, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.ARCHIVES_DELETE_TASK.replace("{title}", task.str("title").orEmpty()))
                    ZButton(Zh.ARCHIVES_UNARCHIVE, onClick = { onUnarchive(task) }, enabled = !busy)
                }
            }
            if (group.tasks.size > shownCount) {
                ZButton(Zh.ARCHIVES_SHOW_MORE, onClick = onShowMore, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
            }
        }
    }
}

