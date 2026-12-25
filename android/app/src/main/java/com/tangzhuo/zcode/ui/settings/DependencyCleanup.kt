package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.ProjectCaches
import com.tangzhuo.zcode.data.WorkspaceDependencies
import com.tangzhuo.zcode.data.formatBytes
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDivider
import com.tangzhuo.zcode.ui.plural
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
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
 * 1.5.9 起每个项目还有自己的**工具缓存**（Go、Rust 下载的依赖和编译的中间结果，[ProjectCaches]）——用户 2026-12-08 定：
 * 所有工具一致起来，缓存也是项目级的。它们不放在项目文件夹里，但和 `node_modules` 一起显示、一起清，一个项目一个按钮。
 * 项目删掉之后留下的缓存、不属于任何项目时产生的缓存，单独列在下面，同样由用户点。
 *
 * 只删能重装的东西（[WorkspaceDependencies.NAMES] 里的目录和 [ProjectCaches] 管的目录），会话记录、项目文件一律不碰。
 */
@Composable
internal fun DependencyCleanupCard(model: com.tangzhuo.zcode.ui.AppModel, projects: List<DependencyProject>) {
    val context = LocalContext.current
    val cacheRoot = remember(context) { ProjectCaches.root(context) }
    val scope = rememberCoroutineScope()
    /** 一次扫描的结果：各项目的依赖和缓存大小，加上不属于任何还在的项目的缓存。 */
    var usage by remember { mutableStateOf<Usage?>(null) }
    val scanning = mutableStateOf(false)
    var confirm by remember { mutableStateOf<Target?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    /** 上次扫描完成的时间（时:分:秒）。扫完一定要有看得见的变化，否则按钮看着像没反应。 */
    var scannedAt by remember { mutableStateOf<String?>(null) }

    /** 扫一遍（在 IO 线程上，项目多、文件多时要一会儿）。 */
    suspend fun scan() {
        scanning.value = true
        try {
            usage = withContext(Dispatchers.IO) {
                val paths = projects.map { it.path }
                Usage(
                    projects = projects.map { project ->
                        val entries = ProjectCaches.forProject(cacheRoot, project.path)
                        ProjectUsage(project.name, project.path, WorkspaceDependencies.size(File(project.path)).first, entries, entries.sumOf { ProjectCaches.size(it) })
                    },
                    orphans = ProjectCaches.orphans(cacheRoot, paths).map { it to ProjectCaches.size(it) },
                    stray = ProjectCaches.all(cacheRoot).filter { it.project == null }.map { it to ProjectCaches.size(it) },
                )
            }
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
        Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(ZCodeTheme.colors.card).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(StringsSettings.DEP_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(
                    StringsSettings.DEP_DESCRIPTION,
                    style = ZCodeType.uiSm,
                    color = ZCodeTheme.colors.foregroundSubtle,
                )
                Text(
                    when {
                        scanning.value -> StringsSettings.DEP_SCANNING
                        scannedAt != null ->
                            // 项目数是 1 时英文是单数（1 project），走单复数；中文两条写出来一样。
                            plural(
                                projects.size,
                                one = StringsSettings.DEP_LAST_SCAN_ONE,
                                other = StringsSettings.DEP_LAST_SCAN,
                            ).replace("{time}", scannedAt.orEmpty())

                        else -> StringsSettings.DEP_NOT_SCANNED
                    },
                    style = ZCodeType.uiXs,
                    color = ZCodeTheme.colors.foregroundSubtle,
                )
            }
            ZButton(
                if (scanning.value) StringsSettings.DEP_SCAN_BUSY else StringsSettings.DEP_RESCAN,
                onClick = { scope.launch { scan() } },
                enabled = !scanning.value,
            )
        }
        if (projects.isEmpty() && usage?.orphans.orEmpty().isEmpty() && usage?.stray.orEmpty().isEmpty()) {
            Text(StringsSettings.DEP_NO_PROJECTS, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        }
        for (project in usage?.projects.orEmpty()) {
            val bytes = project.deps + project.caches
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(project.name, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
                    Text(
                        when {
                            bytes == 0L -> StringsSettings.DEP_NONE
                            else -> listOfNotNull(
                                project.deps.takeIf { it > 0 }?.let { StringsSettings.DEP_SIZE_DEPS.replace("{size}", formatBytes(it)) },
                                project.caches.takeIf { it > 0 }?.let { StringsSettings.DEP_SIZE_CACHES.replace("{size}", formatBytes(it)) },
                            ).joinToString(" · ")
                        },
                        style = ZCodeType.uiSm,
                        color = ZCodeTheme.colors.foregroundSubtle,
                    )
                }
                // 只有确实占了地方才给清理按钮：没东西的点了也没意义。
                if (bytes > 0) {
                    ZButton(StringsSettings.DEP_CLEAN_UP, onClick = { confirm = Target.Project(project) }, danger = true, enabled = !scanning.value)
                }
            }
        }
        // 不属于任何还在的项目：项目删掉之后留下的，或者不在项目里时产生的。占了这个 App 的地方，得有地方清。
        val loose = buildList {
            usage?.orphans.orEmpty().forEach { (entry, bytes) -> add(Target.Orphan(entry, bytes)) }
            usage?.stray.orEmpty().forEach { (entry, bytes) -> add(Target.Stray(entry, bytes)) }
        }.filter { it.bytes > 0 }
        if (loose.isNotEmpty()) {
            ZDivider()
            Text(StringsSettings.DEP_ORPHANS_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        }
        for (item in loose) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        when (item) {
                            is Target.Orphan -> item.entry.project?.let { File(it).name.orIfBlank { it } } ?: StringsSettings.DEP_CACHE
                            is Target.Stray -> StringsSettings.DEP_STRAY_NAME
                            is Target.Project -> ""
                        },
                        style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1,
                    )
                    Text(
                        "${formatBytes(item.bytes)}" + when (item) {
                            is Target.Orphan -> " · " + StringsSettings.DEP_ORPHAN_NOTE
                            is Target.Stray -> " · " + StringsSettings.DEP_STRAY_NOTE
                            is Target.Project -> ""
                        },
                        style = ZCodeType.uiSm,
                        color = ZCodeTheme.colors.foregroundSubtle,
                    )
                }
                ZButton(StringsSettings.DEP_CLEAN_UP, onClick = { confirm = item }, danger = true, enabled = !scanning.value)
            }
        }
        notice?.let { Text(it, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface) }
    }

    when (val target = confirm) {
        null -> Unit
        is Target.Project -> {
            val parts = buildList {
                target.project.deps.takeIf { it > 0 }?.let { add(StringsSettings.DEP_PART_DEPS.replace("{size}", formatBytes(it))) }
                target.project.caches.takeIf { it > 0 }?.let { add(StringsSettings.DEP_PART_CACHES.replace("{size}", formatBytes(it))) }
            }
            ConfirmDialog(
                title = StringsSettings.DEP_CONFIRM_TITLE,
                description = StringsSettings.DEP_CONFIRM_BODY
                    .replace("{name}", target.project.name)
                    .replace("{parts}", parts.joinToString(StringsSettings.DEP_AND)),
                confirmLabel = StringsSettings.DEP_CLEAN_UP,
                onDismiss = { confirm = null },
                onConfirm = {
                    confirm = null
                    scope.launch {
                        val depsResult = withContext(Dispatchers.IO) { WorkspaceDependencies.cleanReport(File(target.project.path)) }
                        val cacheResults = withContext(Dispatchers.IO) { target.project.cachesEntries.map { ProjectCaches.cleanReport(it) } }
                        val freed = depsResult.freedBytes + cacheResults.sumOf { it.freedBytes }
                        val failed = depsResult.failed || cacheResults.any { it.failed }
                        // 部分失败（含 freed == 0）绝不能显示「没有可以清理的东西」：如实提示部分未清理并给出已腾出大小。
                        notice = when {
                            failed -> StringsSettings.DEP_PARTIAL.replace("{size}", formatBytes(freed))
                            freed > 0 -> StringsSettings.DEP_CLEANED_PROJECT.replace("{name}", target.project.name).replace("{size}", formatBytes(freed))
                            else -> StringsSettings.DEP_NOTHING_PROJECT
                        }
                        scan()
                    }
                },
            )
        }
        is Target.Orphan -> ConfirmDialog(
            title = StringsSettings.DEP_ORPHAN_CONFIRM_TITLE,
            description = StringsSettings.DEP_ORPHAN_CONFIRM_BODY
                .replace("{path}", target.entry.project ?: "")
                .replace("{size}", formatBytes(target.bytes)),
            confirmLabel = StringsSettings.DEP_CLEAN_UP,
            onDismiss = { confirm = null },
            onConfirm = {
                confirm = null
                scope.launch {
                    val result = withContext(Dispatchers.IO) { ProjectCaches.cleanReport(target.entry) }
                    notice = when {
                        result.failed -> StringsSettings.DEP_PARTIAL.replace("{size}", formatBytes(result.freedBytes))
                        result.freedBytes > 0 -> StringsSettings.DEP_CLEANED.replace("{size}", formatBytes(result.freedBytes))
                        else -> StringsSettings.DEP_NOTHING
                    }
                    scan()
                }
            },
        )
        is Target.Stray -> ConfirmDialog(
            title = StringsSettings.DEP_STRAY_CONFIRM_TITLE,
            description = StringsSettings.DEP_STRAY_CONFIRM_BODY.replace("{size}", formatBytes(target.bytes)),
            confirmLabel = StringsSettings.DEP_CLEAN_UP,
            onDismiss = { confirm = null },
            onConfirm = {
                confirm = null
                scope.launch {
                    val result = withContext(Dispatchers.IO) { ProjectCaches.cleanReport(target.entry) }
                    notice = when {
                        result.failed -> StringsSettings.DEP_PARTIAL.replace("{size}", formatBytes(result.freedBytes))
                        result.freedBytes > 0 -> StringsSettings.DEP_CLEANED.replace("{size}", formatBytes(result.freedBytes))
                        else -> StringsSettings.DEP_NOTHING
                    }
                    scan()
                }
            },
        )
    }
}

/** 要清理的三种目标：某个项目（依赖 + 它的缓存）、项目已经删掉后留下的缓存、不属于任何项目时产生的缓存。 */
private sealed interface Target {
    val bytes: Long

    data class Project(val project: ProjectUsage) : Target {
        override val bytes get() = project.deps + project.caches
    }

    data class Orphan(val entry: ProjectCaches.Entry, override val bytes: Long) : Target

    data class Stray(val entry: ProjectCaches.Entry, override val bytes: Long) : Target
}

/**
 * 一个项目的依赖和缓存各占多大。[name] 是项目在界面上显示的名字（不是工作区目录名：目录名是 ws-… / default，
 * 用户看到的是「默认工作区」「我的项目」这种）。[cachesEntries] 是它的缓存目录（清理时用）。
 */
private class ProjectUsage(val name: String, val path: String, val deps: Long, val cachesEntries: List<ProjectCaches.Entry>, val caches: Long)

/** 一次扫描的结果。 */
private class Usage(
    val projects: List<ProjectUsage>,
    val orphans: List<Pair<ProjectCaches.Entry, Long>>,
    val stray: List<Pair<ProjectCaches.Entry, Long>>,
)

/** 一个项目在「项目依赖」里的一行：显示名和主目录（工作区）。 */
internal class DependencyProject(val name: String, val path: String)

private fun String.orIfBlank(fallback: () -> String): String = if (isBlank()) fallback() else this
