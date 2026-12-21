package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppDocDeleteResult
import com.tangzhuo.zcode.data.AppDocEntry
import com.tangzhuo.zcode.data.AppDocProtection
import com.tangzhuo.zcode.data.AppDocSort
import com.tangzhuo.zcode.data.AppWorkspace
import com.tangzhuo.zcode.data.AppWorkspaceState
import com.tangzhuo.zcode.data.WorkspaceCreator
import com.tangzhuo.zcode.data.appDocFootprint
import com.tangzhuo.zcode.data.deleteAppDoc
import com.tangzhuo.zcode.data.directorySize
import com.tangzhuo.zcode.data.formatBytes
import com.tangzhuo.zcode.data.listAppDocs
import com.tangzhuo.zcode.data.scanWorkspaces
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZCheckbox
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.shell.TaskPresentation
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** 文件列表一次显示这么多条，之后每点一次「显示更多」再加这么多。 */
private const val PAGE = 100

/**
 * 设置里的「应用文档」（用户 2026-12-08 提的，放在「归档管理」后面）：管 App 自己的工作区里的文件。
 *
 * 两层：先是工作区列表（默认工作区置顶），点进去是那个工作区里的文件，可以一层层进文件夹、搜索、排序、删除。
 * 每次删除都要确认。工作区本身、项目配置、版本记录、依赖在界面上就没有删除入口，真正删的函数自己还会再拒绝一遍
 * （见 `data/AppDocuments.kt`）。有任务在这个工作区里跑的时候不能删。
 *
 * 用普通的 Column 加分页，不用 LazyColumn：这一页的外壳（[SettingsSectionFrame]）自己带滚动，套进去会打架。
 */
@Composable
fun AppDocumentsSection(model: AppModel) {
    val context = LocalContext.current
    val workspacesDir = remember { WorkspaceCreator.workspacesDir(context) }
    val treeState by model.projectTree.state.collectAsStateWithLifecycle()
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val activity by model.store.activity.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { model.projectTree.load() }

    val tree = treeState.tree
    // 还在的项目（名字 → 主目录）和各自的会话数；被移除的项目留下的主目录。
    val projectInfo = remember(tree) {
        val rows = tree?.let { buildProjectRows(it, System.currentTimeMillis()) }.orEmpty()
        val active = rows.mapNotNull { row -> row.primaryRoot?.let { row.name to it } }
        val sessions = rows.mapNotNull { row -> row.primaryRoot?.let { it to row.sessions } }.toMap()
        val removed = tree?.let(::selectRemovedProjects).orEmpty().flatMap { project -> project.objects("roots").mapNotNull { it.str("rootPath") } }.toSet()
        Triple(active, sessions, removed)
    }
    // 正在跑的任务所在的工作区（按规范路径比：/data/user/0/… 和 /data/data/… 是同一处）。
    val busyRoots by produceState(emptySet<String>(), tasks, activity) {
        value = withContext(Dispatchers.IO) {
            tasks.filter { TaskPresentation.isRunning(it, activity) }.mapNotNull { it.str("workspacePath") }.mapNotNull { runCatching { File(it).canonicalPath }.getOrNull() }.toSet()
        }
    }
    var refresh by remember { mutableIntStateOf(0) }
    val workspaces by produceState(emptyList<AppWorkspace>(), projectInfo, refresh) {
        value = withContext(Dispatchers.IO) { scanWorkspaces(workspacesDir, projectInfo.first, projectInfo.third, projectInfo.second) }
    }

    /** 正在看的工作区（目录名）；null 是在工作区列表。 */
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    /** 工作区里正在看的文件夹（相对工作区根）。 */
    var folder by rememberSaveable { mutableStateOf("") }
    val workspace = workspaces.firstOrNull { it.dir.name == open }
    // 工作区目录没了（别处删掉了）就退回列表。
    if (open != null && workspaces.isNotEmpty() && workspace == null) LaunchedEffect(open) { open = null; folder = "" }

    SettingsSectionFrame(
        model,
        Texts.SETTINGS_DOCUMENTS_TITLE,
        description = if (workspace == null) Texts.APP_DOCS_INTRO else null,
        needsSettings = false,
    ) {
        if (workspace == null) {
            WorkspaceList(workspaces) { open = it; folder = "" }
        } else {
            WorkspaceFiles(
                model = model,
                workspacesDir = workspacesDir,
                workspace = workspace,
                folder = folder,
                busy = busyRoots.any { root -> runCatching { File(root) == workspace.dir.canonicalFile }.getOrDefault(false) },
                revision = refresh,
                onFolder = { folder = it },
                onLeave = { open = null; folder = "" },
                onChanged = { refresh++ },
            )
        }
    }
}

/** 第一层：工作区列表。每行是项目名（对不上就是目录名）、几句说明，右边可以算一下它占多大。 */
@Composable
private fun WorkspaceList(workspaces: List<AppWorkspace>, onOpen: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    // 工作区目录 → 大小（还没算的没有这个键）。大小按需算：工作区大的时候要几秒。
    val sizes = remember { mutableStateMapOf<String, Long>() }
    var computing by remember { mutableStateOf<String?>(null) }

    if (workspaces.isEmpty()) {
        SettingsDashedNotice(Texts.APP_DOCS_NO_WORKSPACES)
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (workspace in workspaces) {
            Column(
                Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(ZCodeTheme.colors.card).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth().zClickable { onOpen(workspace.dir.name) },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(if (workspace.state == AppWorkspaceState.Active) ZIcons.FolderOpen else ZIcons.Folder, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            Texts.APP_DOCS_OPEN_WORKSPACE.replace("{name}", workspace.projectName ?: workspace.dir.name),
                            style = ZCodeType.uiBaseMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(workspaceSummary(workspace), style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    Icon(ZIcons.ChevronRight, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val bytes = sizes[workspace.dir.name]
                    Text(
                        when {
                            computing == workspace.dir.name -> Texts.APP_DOCS_COMPUTING
                            bytes != null -> Texts.APP_DOCS_SIZE.replace("{size}", formatBytes(bytes))
                            else -> Texts.APP_DOCS_SIZE_UNKNOWN
                        },
                        style = ZCodeType.uiSm,
                        color = ZCodeTheme.colors.foregroundSubtle,
                        modifier = Modifier.weight(1f),
                    )
                    ZButton(
                        Texts.APP_DOCS_COMPUTE_SIZE,
                        enabled = computing == null,
                        loading = computing == workspace.dir.name,
                        onClick = {
                            val name = workspace.dir.name
                            computing = name
                            scope.launch {
                                val bytes = withContext(Dispatchers.IO) { directorySize(workspace.dir).first }
                                sizes[name] = bytes
                                computing = null
                            }
                        },
                    )
                }
            }
        }
    }
}

/** 工作区那一行的说明：默认工作区 / 项目还在不在 / 几个会话 / 什么时候改的。 */
private fun workspaceSummary(workspace: AppWorkspace): String = buildList {
    when (workspace.state) {
        com.tangzhuo.zcode.data.AppWorkspaceState.Active -> if (workspace.isDefault) add(Texts.APP_DOCS_DEFAULT)
        com.tangzhuo.zcode.data.AppWorkspaceState.Removed -> add(Texts.APP_DOCS_REMOVED_PROJECT)
        com.tangzhuo.zcode.data.AppWorkspaceState.Orphan -> add(Texts.APP_DOCS_NO_PROJECT)
    }
    if (workspace.sessions > 0) add(sessionsLabel(workspace.sessions))
    if (workspace.lastModified > 0) add(Texts.APP_DOCS_MODIFIED_AT.replace("{time}", formatTimestamp(workspace.lastModified)))
}.joinToString(" · ")

/** 第二层：一个工作区里的文件。 */
@Composable
private fun WorkspaceFiles(
    model: AppModel,
    workspacesDir: File,
    workspace: AppWorkspace,
    folder: String,
    busy: Boolean,
    /** 父级的刷新号：删掉东西之后它会变，列表跟着重读。 */
    revision: Int,
    onFolder: (String) -> Unit,
    onLeave: () -> Unit,
    onChanged: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var query by rememberSaveable(folder) { mutableStateOf("") }
    var sortName by rememberSaveable { mutableStateOf(AppDocSort.Name.name) }
    var showHidden by rememberSaveable { mutableStateOf(false) }
    var shownCount by rememberSaveable(folder) { mutableIntStateOf(PAGE) }
    var pending by remember { mutableStateOf<AppDocEntry?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }

    val dir = File(workspace.dir, folder)
    val entries by produceState(emptyList<AppDocEntry>(), workspace.dir.name, folder, query, sortName, showHidden, revision) {
        val sort = AppDocSort.valueOf(sortName)
        value = withContext(Dispatchers.IO) { listAppDocs(dir, showHidden, query, sort) }
    }
    // 点「上级」：回到上一级文件夹；已经在根上就退回工作区列表。
    fun back() {
        if (folder.isEmpty()) onLeave() else onFolder(folder.substringBeforeLast('/', ""))
        notice = null
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // 面包屑：‹ 工作区名 / 子文件夹 / …，每一段都能点。
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            ZIconButton(ZIcons.ArrowLeft, onClick = ::back, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Texts.APP_DOCS_BACK)
            val crumbs = listOf((workspace.projectName ?: workspace.dir.name) to "") + folder.split('/').filter { it.isNotEmpty() }.runningFold("") { acc, part -> if (acc.isEmpty()) part else "$acc/$part" }.map { it.substringAfterLast('/') to it }
            for ((index, pair) in crumbs.withIndex()) {
                val (label, path) = pair
                key(path) {
                    Text(
                        label,
                        style = ZCodeType.uiBaseMedium,
                        color = if (index == crumbs.lastIndex) MaterialTheme.colorScheme.onSurface else ZCodeTheme.colors.brand,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        // 只有最后一段占满剩下的宽度；前面的段不设权重（weight 传 0 会直接抛异常，20 分钟前就是这样崩的）。
                        modifier = (if (index == crumbs.lastIndex) Modifier.weight(1f) else Modifier).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { notice = null; shownCount = PAGE; onFolder(path) }.padding(horizontal = 4.dp, vertical = 4.dp),
                    )
                }
                if (index < crumbs.lastIndex) Text("/", style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtlest)
            }
        }
        if (busy) InlineNoticeBar(Texts.APP_DOCS_BUSY, NoticeTone.Warning)

        SearchField(query = query, onQueryChange = { query = it; shownCount = PAGE }, modifier = Modifier.fillMaxWidth(), placeholder = Texts.APP_DOCS_SEARCH)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZSelect(
                value = sortName,
                options = listOf(AppDocSort.Name.name to Texts.APP_DOCS_SORT_NAME, AppDocSort.Size.name to Texts.APP_DOCS_SORT_SIZE, AppDocSort.Time.name to Texts.APP_DOCS_SORT_TIME),
                onSelect = { sortName = it },
                modifier = Modifier.weight(1f),
                placeholder = Texts.APP_DOCS_SORT_LABEL,
            )
            ZCheckbox(checked = showHidden, onCheckedChange = { showHidden = it })
            Text(Texts.APP_DOCS_SHOW_HIDDEN, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        notice?.let { InlineNoticeBar(it, NoticeTone.Warning) }

        when {
            entries.isEmpty() && query.isNotBlank() -> SettingsDashedNotice(Texts.APP_DOCS_NO_MATCH)
            entries.isEmpty() -> SettingsDashedNotice(Texts.APP_DOCS_EMPTY_FOLDER)
            else -> Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(ZCodeTheme.colors.card)) {
                entries.take(shownCount).forEach { entry ->
                    FileRowView(
                        entry = entry,
                        busy = busy,
                        onOpen = { if (entry.directory) { notice = null; onFolder(entry.relative) } },
                        onDelete = { pending = entry },
                    )
                }
                if (entries.size > shownCount) {
                    ZButton(Zh.ARCHIVES_SHOW_MORE, onClick = { shownCount += PAGE }, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
                }
            }
        }
    }

    pending?.let { entry ->
        // 确认框里的大小和文件数现算（文件夹要递归）。
        val footprint by produceState(null as Pair<Long, Int>?, entry.file.path, entry.relative) {
            value = withContext(Dispatchers.IO) { appDocFootprint(entry) }
        }
        val size = footprint?.first?.let(::formatBytes) ?: "…"
        val where = entry.relative
        ConfirmDialog(
            title = Texts.APP_DOCS_DELETE_TITLE.replace("{name}", entry.name),
            onDismiss = { pending = null },
            confirmLabel = Texts.APP_DOCS_DELETE,
            description = if (entry.directory) {
                Texts.APP_DOCS_DELETE_DIR.replace("{count}", (footprint?.second ?: 0).toString()).replace("{size}", size).replace("{path}", where)
            } else {
                Texts.APP_DOCS_DELETE_FILE.replace("{size}", size).replace("{path}", where)
            },
            onConfirm = {
                pending = null
                scope.launch {
                    val result: AppDocDeleteResult = withContext(Dispatchers.IO) { deleteAppDoc(workspacesDir, workspace.dir, entry.relative) { busy } }
                    notice = if (result.ok) {
                        Texts.APP_DOCS_DELETED.replace("{name}", entry.name).replace("{size}", formatBytes(result.freed))
                    } else {
                        Texts.APP_DOCS_DELETE_FAILED.replace("{reason}", result.error.orEmpty())
                    }
                    onChanged()
                }
            },
        )
    }
}

/** 文件列表里的一行：图标、名字，右边是大小、受保护的说明或者删除键。 */
@Composable
private fun FileRowView(entry: AppDocEntry, busy: Boolean, onOpen: () -> Unit, onDelete: () -> Unit) {
    val colors = ZCodeTheme.colors
    Row(
        Modifier.fillMaxWidth().zClickable(enabled = entry.directory, onClick = onOpen).padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(fileIcon(entry), contentDescription = null, tint = if (entry.protection == null) colors.foregroundSubtle else colors.foregroundSubtlest, modifier = Modifier.size(16.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                entry.name + if (entry.symlink) "  " + Texts.APP_DOCS_SYMLINK else "",
                style = ZCodeType.uiSm,
                color = if (entry.protection == null) MaterialTheme.colorScheme.onSurface else colors.foregroundSubtle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val note = entry.protection?.let(::protectionLabel) ?: if (entry.directory) "" else formatBytes(entry.size)
            if (note.isNotEmpty()) Text(note, style = ZCodeType.uiXs, color = colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        // 受保护的东西没有删除键（不是「点了再提示」）；有任务在跑的时候也都没有。
        if (entry.deletable && !busy) {
            ZIconButton(ZIcons.Trash2, onClick = onDelete, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Texts.APP_DOCS_DELETE_ONE.replace("{name}", entry.name))
        }
    }
}

private fun protectionLabel(protection: AppDocProtection): String = when (protection) {
    AppDocProtection.Root -> Texts.APP_DOCS_PROTECTED_ROOT
    AppDocProtection.ProjectConfig -> Texts.APP_DOCS_PROTECTED_CONFIG
    AppDocProtection.Git -> Texts.APP_DOCS_PROTECTED_GIT
    AppDocProtection.Dependency -> Texts.APP_DOCS_PROTECTED_DEPENDENCY
}

/** 按扩展名挑图标：图片、JSON、代码各有各的，其余是普通的文件。 */
internal fun fileIcon(entry: AppDocEntry): ImageVector {
    if (entry.directory) return ZIcons.Folder
    val extension = entry.name.substringAfterLast('.', "").lowercase()
    return when (extension) {
        "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg" -> ZIcons.Image
        "json", "jsonc", "yaml", "yml", "toml", "xml" -> ZIcons.FileJson
        "c", "h", "cpp", "hpp", "js", "mjs", "ts", "tsx", "jsx", "kt", "java", "py", "sh", "html", "css", "rs", "go" -> ZIcons.FileCode
        else -> ZIcons.FileText
    }
}
