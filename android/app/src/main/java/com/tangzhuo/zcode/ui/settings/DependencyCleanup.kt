package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.background
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.WorkspaceDependencies
import com.tangzhuo.zcode.data.formatBytes
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 「项目管理」里的「项目依赖」一块（用户 2026-12-07 定：依赖是项目级的，所以归项目管理；不做单独的存储页）。
 *
 * 手机上空间会被跑任务撑爆，主要来源之一是各项目装过的包（`node_modules`，`pnpm add` 一装就是几十上百 MB）。
 * 依赖是**项目级**的：一个项目里几个会话共用一个工作区，所以
 *  - **归档会话时不自动清**（会连累同项目还在用的会话）；
 *  - **删除会话时也不清**（同理，而且项目本身的文件根本不该动）；
 *  - 只能在这里，用户看着每个项目的大小自己点。清之前要再确认一次，说明「这个项目下的所有会话下次运行都要重新装依赖」。
 *
 * 只删 `node_modules` 这类能重装的目录（[WorkspaceDependencies.NAMES]），会话记录、项目文件一律不碰。
 */
@Composable
internal fun DependencyCleanupCard(model: com.tangzhuo.zcode.ui.AppModel, projects: List<DependencyProject>) {
    val scope = rememberCoroutineScope()
    // 路径 → 依赖大小（还没扫到时没有这个键）；扫到 0 的也记下来，好显示「没有」。
    val sizes = remember { mutableStateMapOf<String, Long>() }
    val scanning = mutableStateOf(false)
    var confirm by remember { mutableStateOf<DependencyProject?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    /** 上次扫描完成的时间（时:分:秒）。扫完一定要有看得见的变化，否则按钮看着像没反应。 */
    var scannedAt by remember { mutableStateOf<String?>(null) }

    /** 扫一遍各项目的依赖大小（在 IO 线程上，项目多、文件多时要一会儿）。 */
    suspend fun scan() {
        scanning.value = true
        try {
            val result = withContext(Dispatchers.IO) {
                projects.associate { it.path to WorkspaceDependencies.size(File(it.path)).first }
            }
            sizes.clear()
            sizes.putAll(result)
            scannedAt = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.ROOT).format(java.util.Date())
        } finally {
            scanning.value = false
        }
    }

    LaunchedEffect(projects.map { it.path }) { if (projects.isNotEmpty()) scan() }

    // 用普通 Column，不用 SettingsCard：SettingsCard 是给 SettingsRow 用的容器（行距只有 1dp、
    // 靠每行自己的卡片底色做分隔线），塞自定义内容会没有底色、全挤在一起（2026-12-07 用户截图里就是叠成一团）。
    // 这一页的「建议卡片」也是这么写的。
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(ZCodeTheme.colors.card).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("项目依赖", style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(
                    "各项目装过的包（node_modules）。归档和删除会话都不会动它；清掉之后这个项目下的所有会话下次运行都要重新装依赖（需要联网）。",
                    style = ZCodeType.uiSm,
                    color = ZCodeTheme.colors.foregroundSubtle,
                )
                Text(
                    when {
                        scanning.value -> "正在扫描…"
                        scannedAt != null -> "上次扫描：${scannedAt}（共 ${projects.size} 个项目）"
                        else -> "还没扫描"
                    },
                    style = ZCodeType.uiXs,
                    color = ZCodeTheme.colors.foregroundSubtle,
                )
            }
            ZButton(
                if (scanning.value) "扫描中…" else "重新扫描",
                onClick = { scope.launch { scan() } },
                enabled = !scanning.value && projects.isNotEmpty(),
            )
        }
        if (projects.isEmpty()) {
            Text("还没有项目。", style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        }
        for (project in projects) {
            val bytes = sizes[project.path]
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(project.name, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
                    Text(
                        when {
                            bytes == null -> "大小还没算出来"
                            bytes == 0L -> "没有依赖"
                            else -> "依赖 ${formatBytes(bytes)}"
                        },
                        style = ZCodeType.uiSm,
                        color = ZCodeTheme.colors.foregroundSubtle,
                    )
                }
                // 只有确实占了地方才给清理按钮：没依赖的点了也没意义。
                if (bytes != null && bytes > 0) {
                    ZButton("清理", onClick = { confirm = project }, danger = true, enabled = !scanning.value)
                }
            }
        }
        notice?.let { Text(it, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface) }
    }

    confirm?.let { project ->
        ConfirmDialog(
            title = "清理这个项目的依赖？",
            description = "「${project.name}」的依赖会被删掉（${sizes[project.path]?.let(::formatBytes) ?: "若干"}）。" +
                "这个项目下的所有会话下次运行都要重新装依赖，需要联网。会话记录和项目文件不受影响。",
            confirmLabel = "清理",
            onDismiss = { confirm = null },
            onConfirm = {
                confirm = null
                scope.launch {
                    val freed = withContext(Dispatchers.IO) { WorkspaceDependencies.clean(File(project.path)) }
                    notice = if (freed > 0) "已清理「${project.name}」的依赖，腾出 ${formatBytes(freed)}。" else "这个项目没有可以清理的依赖。"
                    scan()
                }
            },
        )
    }
}

/** 一个项目在「项目依赖」里的一行：显示名和主目录（工作区）。 */
internal class DependencyProject(val name: String, val path: String)
