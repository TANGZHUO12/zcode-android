package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.WorkspaceCreator
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZCheckbox
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.settings.readSystemGrants
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

/**
 * 「新建工作区」对话框（用户 2026-12-04 定，`docs/01` 第 42 条）：起个名字，建一个空的工作区；
 * 开了「所有文件访问」的话还可以挑一个外部文件夹，把它的内容导进来。
 * 工作区一律建在 App 自己的目录下（`data/WorkspaceCreator.kt`）。建好后切到这个项目的新建任务页。
 */
@Composable
fun NewWorkspaceDialog(model: AppModel, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var importFrom by remember { mutableStateOf<File?>(null) }
    var importing by remember { mutableStateOf(false) }
    var browserOpen by remember { mutableStateOf(false) }
    // 进行中的说明（创建中 / 导入中）；不为空时按钮点不了、对话框关不掉。
    var busy by remember { mutableStateOf<String?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    val fileScope by model.fileAccessScope.collectAsStateWithLifecycle()
    val inForeground by model.inForeground.collectAsStateWithLifecycle()
    val grants = remember(inForeground) { readSystemGrants(context) }
    // 能不能导入、从哪里开始选，跟着文件访问权限走。
    val importRoot = WorkspaceCreator.importRoot(grants.allFiles, fileScope)
    val importRowShape = rememberArtStyleShape(8.dp, MaterialTheme.shapes.small)

    fun create() {
        busy = Texts.NEW_WORKSPACE_CREATING
        val chosen = if (importing) importFrom else null
        scope.launch {
            // 建了一半的目录：失败了就删掉，别在 App 里留空壳。
            var created: File? = null
            try {
                val dir = withContext(Dispatchers.IO) {
                    val parent = WorkspaceCreator.workspacesDir(context).apply { mkdirs() }
                    val existing = parent.list()?.toSet().orEmpty()
                    val target = File(parent, WorkspaceCreator.newWorkspaceName(existing, WorkspaceCreator::randomWorkspaceName))
                    if (!target.mkdirs()) throw IOException("cannot create ${target.path}")
                    created = target
                    if (chosen != null) WorkspaceCreator.copyInto(chosen, target) { copied -> busy = Texts.NEW_WORKSPACE_IMPORTING.replace("{count}", copied.toString()) }
                    target
                }
                val project = model.store.createProject(dir.path, WorkspaceCreator.projectName(name))
                if (project == null) throw IOException(Texts.NEW_WORKSPACE_CREATE_FAILED)
                created = null
                val createdId = project.str("id").orEmpty()
                model.store.newTaskIn(createdId)
                model.onWorkspaceCreated(createdId)
                onDismiss()
            } catch (cancelled: CancellationException) {
                created?.deleteRecursively()
                throw cancelled
            } catch (error: Exception) {
                created?.deleteRecursively()
                failure = error.message ?: error.toString()
            } finally {
                busy = null
            }
        }
    }

    ZDialog(onDismissRequest = { if (busy == null) onDismiss() }, title = Zh.PROJECT_NEW) {
        Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(Texts.NEW_WORKSPACE_LOCATION, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
            ZTextField(
                value = name,
                onValueChange = { name = it },
                modifier = Modifier.fillMaxWidth(),
                placeholder = Zh.PROJECT_NEW,
                enabled = busy == null,
            )
        }
        if (importRoot != null) {
            Row(Modifier.fillMaxWidth().zClickable(shape = importRowShape) { if (busy == null) importing = !importing }, verticalAlignment = Alignment.CenterVertically) {
                ZCheckbox(checked = importing, onCheckedChange = { importing = it }, enabled = busy == null)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(Texts.NEW_WORKSPACE_IMPORT, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                    Text(
                        importFrom?.let { Texts.NEW_WORKSPACE_IMPORT_PICKED.replace("{path}", it.path) }
                            ?: if (fileScope == com.tangzhuo.zcode.engine.FileAccessScope.Downloads) Texts.NEW_WORKSPACE_IMPORT_LIMITED else Texts.NEW_WORKSPACE_IMPORT_DESC,
                        style = ZCodeType.uiSm,
                        color = ZCodeTheme.colors.foregroundSubtle,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (importing && busy == null) {
                ZButton(importFrom?.let { Texts.NEW_WORKSPACE_IMPORT_REPICK } ?: Zh.PROJECT_BROWSE, onClick = { browserOpen = true }, icon = ZIcons.FolderInput)
            }
        } else {
            Text(Texts.NEW_WORKSPACE_IMPORT_NONE, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        }
        failure?.let { Text(Texts.NEW_WORKSPACE_FAILED.replace("{reason}", it), style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.error) }
        busy?.let { Text(it, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle) }
        }
        Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZButton(Zh.COMMON_CANCEL, onClick = onDismiss, enabled = busy == null)
            ZButton(Zh.SETTINGS_PLUGINS_STORE_CREATE, onClick = ::create, primary = true, enabled = busy == null && !(importing && importFrom == null), loading = busy != null)
        }
    }

    if (browserOpen) {
        importRoot?.let { root ->
            FolderPickerDialog(root = root, onDismiss = { browserOpen = false }, onPick = { importFrom = it; browserOpen = false })
        }
    }
}

/** 极简的文件夹选择器：从 [root] 往下翻，到根为止（「仅 Download 文件夹」时根就是 Download，出不去）。 */
@Composable
private fun FolderPickerDialog(root: File, onDismiss: () -> Unit, onPick: (File) -> Unit) {
    var current by remember { mutableStateOf(root) }
    var folders by remember { mutableStateOf<List<File>>(emptyList()) }
    LaunchedEffect(current) { folders = withContext(Dispatchers.IO) { WorkspaceCreator.listFolders(current) } }
    ZDialog(onDismissRequest = onDismiss, title = Zh.PROJECT_BROWSE) {
        Text(current.path, style = ZCodeType.monoSm, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 2, overflow = TextOverflow.Ellipsis)
        LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false)) {
            if (current != root) {
                item {
                    Row(
                        Modifier.fillMaxWidth().zClickable { current = current.parentFile ?: root }.padding(vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(ZIcons.ArrowUp, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                        Text(Texts.NEW_WORKSPACE_UP, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
                    }
                }
            }
            if (folders.isEmpty()) {
                item { Text(Texts.NEW_WORKSPACE_NO_FOLDERS, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.padding(vertical = 10.dp)) }
            }
            items(folders, key = { it.path }) { folder ->
                Row(
                    Modifier.fillMaxWidth().zClickable { if (WorkspaceCreator.isWithin(root, folder)) current = folder }.padding(vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(ZIcons.Folder, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                    Text(folder.name, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZButton(Zh.COMMON_CANCEL, onClick = onDismiss)
            ZButton(Texts.NEW_WORKSPACE_CHOOSE, onClick = { onPick(current) }, primary = true)
        }
    }
}
