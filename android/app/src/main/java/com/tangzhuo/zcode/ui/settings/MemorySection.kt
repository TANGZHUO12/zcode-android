package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.plural
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 设置里的「记忆」（上游 `MemorySettingsSection.tsx`、`MemorySettingsViewer.tsx`）：一个开关，开着时下面是有记忆的工作区目录。
 *
 * 开关是服务端的设置 `memoryEnabled`，智能体在新建会话时才拿到，所以是「新会话生效」；关掉之后记忆工具不再注册，
 * 已有的记忆也不再注入上下文。目录是 `memoryService.listProjectMemories` 读出来的：哪些工作区有记忆、各有哪些文件、什么时候更新的。
 * Mac 版只在桌面本机才给目录（网页远控连的可能是别的机器）；这里是 App 自己的服务端，读的就是本机，所以放开。
 * 文件行上的「在编辑器中打开」不做——手机上没有编辑器（上游找不到编辑器时也不显示）。
 */
@Composable
fun MemorySection(model: AppModel) {
    val settings by model.settings.settings.collectAsStateWithLifecycle()
    val loading by model.settings.loading.collectAsStateWithLifecycle()
    val readError by model.settings.error.collectAsStateWithLifecycle()
    val saving by model.memory.saving.collectAsStateWithLifecycle()
    var saveError by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val memoryEnabled = settings?.bool("memoryEnabled") == true

    SettingsSectionFrame(model, Zh.SETTINGS_MEMORY) {
        Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
            saveError?.let { SettingsErrorCard(it) }
            SettingsCard {
                SettingsRow(Zh.SETTINGS_MEMORY_WORKSPACE_MEMORY, description = Zh.SETTINGS_MEMORY_DESCRIPTION) {
                    ZSwitch(
                        checked = memoryEnabled,
                        enabled = !loading && !saving && readError == null,
                        onCheckedChange = { enabled ->
                            saveError = null
                            scope.launch {
                                try {
                                    model.memory.setEnabled(enabled)
                                } catch (cancelled: CancellationException) {
                                    throw cancelled
                                } catch (error: Exception) {
                                    saveError = error.message ?: error.toString()
                                }
                            }
                        },
                    )
                }
            }
            if (memoryEnabled) MemoryViewer(model)
        }
    }
}

/**
 * 记忆目录（上游 MemorySettingsViewer）：工作区下拉、「N 条记忆」、搜索框，下面是「文件」标题（带刷新）和文件列表。
 * 工作区的名字能对上项目的换成项目名、按项目的先后排（`MemoryLogic.displayWorkspaces`）。
 */
@Composable
private fun MemoryViewer(model: AppModel) {
    val catalog by model.memory.catalog.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    // 开着记忆进来时读一遍目录。
    LaunchedEffect(Unit) { model.memory.refresh() }
    val workspaces = remember(catalog.workspaces, projects) {
        MemoryLogic.displayWorkspaces(catalog.workspaces, projects.map { it.str("name").orEmpty() })
    }
    var selectedId by remember { mutableStateOf<String?>(null) }
    // 选中的工作区不在列表里了（刷新之后变了）：落到第一个。
    val selected = workspaces.firstOrNull { it.str("id") == selectedId } ?: workspaces.firstOrNull()
    var query by rememberSaveable { mutableStateOf("") }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    // 时间文案每分钟刷新一次（上游如此）。
    LaunchedEffect(Unit) {
        while (true) {
            delay(60_000)
            now = System.currentTimeMillis()
        }
    }

    when {
        catalog.error != null -> SettingsErrorCard(catalog.error!!)
        catalog.loading && catalog.workspaces.isEmpty() -> SettingsDashedNotice(Zh.SETTINGS_MEMORY_VIEWER_LOADING)
        selected == null -> SettingsDashedNotice(Zh.SETTINGS_MEMORY_VIEWER_EMPTY)
        else -> {
            val allFiles = selected.objects("files")
            val files = remember(allFiles, query) { MemoryLogic.filterFiles(allFiles, query) }
            val material = MaterialTheme.colorScheme
            val colors = ZCodeTheme.colors
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                // 窄屏上搜索框单独占一行（上游 w-full sm:w-64）。
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    ZSelect(
                        value = selected.str("id"),
                        options = workspaces.map { it.str("id").orEmpty() to it.str("label").orEmpty() },
                        onSelect = { selectedId = it },
                        modifier = Modifier.weight(1f),
                        icon = { ZIcons.Folder },
                    )
                    Box(Modifier.width(1.dp).height(16.dp).background(material.outline))
                    Text(
                        plural(allFiles.size, one = Zh.SETTINGS_MEMORY_VIEWER_MEMORY_COUNT_ONE, other = Zh.SETTINGS_MEMORY_VIEWER_MEMORY_COUNT_OTHER),
                        style = ZCodeType.uiSm,
                        color = colors.foregroundSubtle,
                    )
                }
                SearchField(query, onQueryChange = { query = it }, placeholder = Zh.SETTINGS_MEMORY_VIEWER_SEARCH_PLACEHOLDER)
                // 搜索没有结果时只有一句提示，没有「文件」标题和列表（上游如此）。
                if (query.isNotBlank() && files.isEmpty()) {
                    SettingsDashedNotice(Zh.SETTINGS_MEMORY_VIEWER_SEARCH_EMPTY)
                } else {
                    Row(Modifier.fillMaxWidth().height(28.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(Zh.SETTINGS_MEMORY_VIEWER_FILES, style = ZCodeType.uiBaseMedium, color = material.onSurface, modifier = Modifier.weight(1f))
                        SettingsRefreshButton(refreshing = catalog.loading, label = Zh.SETTINGS_MEMORY_VIEWER_REFRESH) { scope.launch { model.memory.refresh() } }
                    }
                    Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(colors.surface)) {
                        files.forEachIndexed { index, file ->
                            if (index > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(material.outline.copy(alpha = 0.5f)))
                            MemoryFileRow(file, now)
                        }
                    }
                }
            }
        }
    }
}

/** 一个记忆文件：图标、文件名、上次更新的时间。 */
@Composable
private fun MemoryFileRow(file: JsonObject, now: Long) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(
            Modifier.padding(start = 16.dp, top = 12.dp, bottom = 12.dp).size(36.dp).clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(material.background),
            contentAlignment = Alignment.Center,
        ) {
            Icon(ZIcons.FileText, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
        }
        Column(Modifier.weight(1f).padding(top = 12.dp, end = 16.dp, bottom = 12.dp)) {
            Text(file.str("name").orEmpty(), style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                MemoryLogic.formatUpdatedAt(now, file.long("updatedAt") ?: 0L),
                style = ZCodeType.uiSm,
                color = colors.foregroundSubtle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
    }
}
