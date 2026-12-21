package com.tangzhuo.zcode.ui.panel

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppStore
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * 「文件」面板（上游右侧栏的文件树 `workspace-file-tree/`）：当前工作区的目录树，逐层展开。规格在 `docs/design/文件树面板-实现规格.md`。
 *
 * 和 Mac 版不一样的、手机上的：点文件是在预览面板里只读查看（上游是同一页的右半栏，手机上放不下）；
 * 没有右键，长按一行弹出能对它做的事（打开、复制绝对路径、复制相对路径）；没有 Git 状态和「仅显示变更」
 * （手机上没有 git 程序，后端给不出）；「打开方式 / 另存为 / 在文件管理器中打开 / 用内置浏览器打开」是桌面能力，不做；
 * 「添加到聊天」等对话那边的文件提及做好了再接；没有文件监听，进面板、回到前台、手动刷新时重读；
 * 搜索只在已经读出来的目录里按名字找（上游走单独的搜索索引）。
 */
@Composable
fun FilesPane(model: AppModel) {
    val workspace = activeWorkspace(model)
    val clipboard = LocalClipboardManager.current
    if (workspace == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(Zh.WORKSPACE_FILE_TREE_EMPTY, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
        }
        return
    }
    val (root, rootLabel) = workspace
    val scope = rememberCoroutineScope()
    val inForeground by model.inForeground.collectAsStateWithLifecycle()
    // 每个读过的目录下有什么（有键就是读过）、展开着哪些、正在读哪些、哪些读失败了。
    val children = remember(root) { mutableStateMapOf<String, List<FileNode>>() }
    var expanded by remember(root) { mutableStateOf<Set<String>>(emptySet()) }
    var loading by remember(root) { mutableStateOf<Set<String>>(emptySet()) }
    var failures by remember(root) { mutableStateOf<Map<String, String>>(emptyMap()) }
    var query by remember(root) { mutableStateOf("") }
    var refreshKey by remember(root) { mutableIntStateOf(0) }
    var menuFor by remember(root) { mutableStateOf<FileNode?>(null) }

    fun readDirectory(path: String) {
        scope.launch {
            loading = loading + path
            try {
                children[path] = model.store.activeServices?.fileReaddir(path)?.map { FileNode(it) }.orEmpty()
                failures = failures - path
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                failures = failures + (path to (error.message ?: error.toString()))
            } finally {
                loading = loading - path
            }
        }
    }

    // 根目录：进面板、回到前台、手动刷新时读。
    LaunchedEffect(root, refreshKey, inForeground) {
        if (inForeground) readDirectory(root)
    }

    fun open(node: FileNode) {
        if (node.directory) {
            expanded = if (node.path in expanded) expanded - node.path else expanded + node.path
            if (node.path !in children) readDirectory(node.path)
        } else {
            model.openPreview(node.path)
        }
    }

    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().height(32.dp).padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(rootLabel, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            ZIconButton(ZIcons.RefreshCw, onClick = { refreshKey++ }, size = 28.dp, iconSize = 16.dp, tint = material.onSurface, contentDescription = Zh.WORKSPACE_FILE_TREE_REFRESH)
        }
        ZTextField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 12.dp), placeholder = Zh.WORKSPACE_FILE_TREE_SEARCH_PLACEHOLDER)
        val rootLoaded = children.containsKey(root)
        val rootFailure = failures[root]
        when {
            !rootLoaded && rootFailure == null -> Box(Modifier.fillMaxWidth().height(48.dp), contentAlignment = Alignment.Center) {
                LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 16.dp, 1.5.dp)
            }
            rootFailure != null -> Text(StringsChat.FILES_READ_FAILED_DETAIL.replace("{message}", Zh.WORKSPACE_FILE_TREE_READ_FAILED).replace("{reason}", rootFailure), style = ZCodeType.uiSm, color = material.error, modifier = Modifier.padding(12.dp))
            else -> {
                val rows = fileTreeRows(root, { children[it] }, expanded, query.trim())
                if (rows.isEmpty() && children[root].orEmpty().isEmpty()) {
                    Text(Zh.WORKSPACE_FILE_TREE_EMPTY, style = ZCodeType.uiBase, color = colors.foregroundSubtle, modifier = Modifier.padding(12.dp))
                } else if (rows.isEmpty()) {
                    Text(Zh.WORKSPACE_FILE_TREE_NO_RESULTS, style = ZCodeType.uiBase, color = colors.foregroundSubtle, modifier = Modifier.padding(12.dp))
                } else {
                    LazyColumn(Modifier.fillMaxSize()) {
                        items(rows, key = { it.first.path }) { (node, depth) ->
                            FileRow(node, depth, node.path in loading, failures.containsKey(node.path), onOpen = { open(node) }, onMenu = { menuFor = node })
                        }
                    }
                }
            }
        }
    }

    menuFor?.let { node ->
        ZDialog(onDismissRequest = { menuFor = null }, title = node.name) {
            ZButton(Zh.COMMON_OPEN, onClick = { menuFor = null; open(node) }, modifier = Modifier.fillMaxWidth())
            ZButton(Zh.FILE_ACTIONS_COPY_ABSOLUTE_PATH, onClick = { clipboard.setText(AnnotatedString(node.path)); menuFor = null }, outline = true, modifier = Modifier.fillMaxWidth())
            ZButton(Zh.FILE_ACTIONS_COPY_RELATIVE_PATH, onClick = { clipboard.setText(AnnotatedString(node.path.removePrefix(root).trimStart('/'))); menuFor = null }, outline = true, modifier = Modifier.fillMaxWidth())
        }
    }
}

/** 目录树里的一个条目（`file.readdir` 返回的一项）。 */
class FileNode(val entry: JsonObject) {
    val name: String get() = entry.str("name").orEmpty()
    val path: String get() = entry.str("path").orEmpty()
    val directory: Boolean get() = entry.str("type") == "directory"
}

/**
 * 现在该显示哪些行、各缩进几级：从根开始，只走进展开着的目录。
 * 有搜索词时改成在所有已经读出来的目录里按名字找（目录和文件都算），排成一列。
 */
internal fun fileTreeRows(root: String, children: (String) -> List<FileNode>?, expanded: Set<String>, query: String): List<Pair<FileNode, Int>> {
    val rootChildren = children(root) ?: return emptyList()
    if (query.isNotEmpty()) {
        val seen = mutableSetOf<String>()
        val hits = mutableListOf<Pair<FileNode, Int>>()
        val queue = ArrayDeque<Pair<String, Int>>()
        queue += root to 0
        while (queue.isNotEmpty()) {
            val (dir, depth) = queue.removeFirst()
            for (node in children(dir).orEmpty()) {
                if (seen.add(node.path)) {
                    if (node.name.contains(query, ignoreCase = true)) hits += node to depth
                    if (node.directory && dir != node.path) queue += node.path to depth + 1
                }
            }
        }
        return hits
    }
    val rows = mutableListOf<Pair<FileNode, Int>>()
    fun walk(dir: String, depth: Int) {
        for (node in children(dir).orEmpty()) {
            rows += node to depth
            if (node.directory && dir != node.path && node.path in expanded) walk(node.path, depth + 1)
        }
    }
    walk(root, 0)
    return rows
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FileRow(node: FileNode, depth: Int, loading: Boolean, failed: Boolean, onOpen: () -> Unit, onMenu: () -> Unit) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().height(28.dp).clip(rememberArtStyleShape(6.dp, ZRadiusMd)).combinedClickable(onClick = onOpen, onLongClick = onMenu)
            .padding(start = 12.dp + 12.dp * depth, end = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(if (node.directory) ZIcons.ChevronRight else ZIcons.FileText, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(12.dp))
        Text(node.name, style = ZCodeType.uiSm, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        when {
            loading -> LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 12.dp, 1.5.dp)
            failed -> Icon(ZIcons.TriangleAlert, contentDescription = Zh.WORKSPACE_FILE_TREE_READ_FAILED, tint = material.error, modifier = Modifier.size(12.dp))
        }
    }
}

/** 文件面板看的是哪个工作区：当前任务所在的，没有任务就是将要新建任务的那个。 */
@Composable
internal fun activeWorkspace(model: AppModel): Pair<String, String>? {
    val view by model.store.view.collectAsStateWithLifecycle()
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val target by model.store.newTaskTarget.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val task = (view as? AppStore.View.Task)?.let { current -> tasks.firstOrNull { it.str("taskId") == current.sessionId } }
    val path = task?.str("workspacePath") ?: target.workspacePath
    val projectId = task?.str("projectId") ?: target.projectId
    val name = projects.firstOrNull { it.str("id") == projectId }?.str("name") ?: path.substringAfterLast('/')
    return path.takeIf { it.isNotBlank() }?.let { it to name }
}
