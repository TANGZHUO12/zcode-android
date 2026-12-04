package com.tangzhuo.zcode.ui.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.border
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AccountState
import com.tangzhuo.zcode.data.ThemeMode
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZDivider
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZRow
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

private val RowIcon = 16.dp

/**
 * 左侧栏，照 ZCode 桌面版的 ProjectSidebar：上面是导航（新建任务、自动化、插件市场），
 * 中间是任务列表（置顶任务在前，然后按项目分组；标题行右边是全部展开 / 收起和「+ 新建工作区」），下面是账户和设置。
 */
@Composable
fun Sidebar(model: AppModel, onOpenSettings: () -> Unit, modifier: Modifier = Modifier) {
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val activity by model.store.activity.collectAsStateWithLifecycle()
    val view by model.store.view.collectAsStateWithLifecycle()

    var collapsedProjects by rememberSaveable { mutableStateOf(setOf<String>()) }
    var archivedExpanded by rememberSaveable { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }

    // 运行中的排前面，其余按最近活动时间（上游 lib/taskListOrdering.ts）。
    val visible = tasks.filter { !it.bool("archived", false) }.sortedWith(TaskPresentation.order(activity))
    val pinned = visible.filter { it.bool("pinned", false) }
    val byProject = visible.filter { !it.bool("pinned", false) }.groupBy { it.str("projectId") }
    val archived = tasks.filter { it.bool("archived", false) }.sortedByDescending { it.long("updatedAt") ?: 0 }

    Column(modifier.fillMaxHeight().background(MaterialTheme.colorScheme.surfaceVariant)) {
        Column(
            Modifier.padding(start = 8.dp, end = 8.dp, top = 12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            ZRow(Texts.NEW_TASK, icon = ZIcons.Plus, selected = view is AppStore.View.NewTask, onClick = model.store::newTask)
            ZRow(Zh.AUTOMATIONS_PAGE_TAB_WORKFLOW, icon = ZIcons.Workflow, onClick = model::openWorkflows)
            ZRow(Texts.PLUGIN_MARKET, icon = ZIcons.Blocks, onClick = { model.openPluginStore() })
        }

        Column(Modifier.padding(top = 12.dp)) {
            ZDivider(Modifier.padding(horizontal = 8.dp))
            Row(Modifier.padding(horizontal = 8.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    Texts.TASK_LIST,
                    style = ZCodeType.uiBaseMedium,
                    color = ZCodeTheme.colors.foregroundSubtle,
                    modifier = Modifier.weight(1f).padding(start = 8.dp),
                )
                // 右边两个按钮照上游项目区标题行的：全部展开 / 收起、「+」新建工作区（工作区一律建在 App 自己的目录下，docs/01 第 42 条）。
                val anyExpanded = projects.any { (it.str("id") ?: "") !in collapsedProjects }
                ZIconButton(
                    if (anyExpanded) ZIcons.ListChevronsDownUp else ZIcons.ListChevronsUpDown,
                    onClick = { collapsedProjects = if (anyExpanded) projects.mapNotNull { it.str("id") }.toSet() else emptySet() },
                    enabled = projects.isNotEmpty(),
                    contentDescription = if (anyExpanded) Zh.PROJECT_COLLAPSE_ALL else Zh.PROJECT_EXPAND_ALL,
                )
                ZIconButton(ZIcons.Plus, onClick = { creating = true }, contentDescription = Zh.PROJECT_NEW)
            }
        }

        LazyColumn(
            Modifier.weight(1f).padding(horizontal = 8.dp),
            contentPadding = PaddingValues(top = 4.dp, bottom = 12.dp),
        ) {
            if (pinned.isNotEmpty()) {
                item(key = "pinned-header") { SectionLabel(Zh.TASK_LIST_PINNED_SECTION) }
                items(pinned, key = { "pinned-" + it.str("taskId") }) { task -> TaskRow(model, task, 8.dp, activity) }
                item(key = "pinned-divider") { ZDivider(Modifier.padding(vertical = 8.dp)) }
            }

            projects.forEach { project ->
                val id = project.str("id") ?: return@forEach
                // 没有任务的项目也列出来（和上游一致）：刚添加的项目、默认工作区一开始都是空的。
                val list = byProject[id].orEmpty()
                item(key = "project-$id") {
                    ProjectRow(
                        project,
                        count = list.size,
                        expanded = id !in collapsedProjects,
                        onToggle = {
                            collapsedProjects = if (id in collapsedProjects) collapsedProjects - id else collapsedProjects + id
                        },
                    )
                }
                if (id !in collapsedProjects) {
                    items(list, key = { it.str("taskId").orEmpty() }) { task -> TaskRow(model, task, 28.dp, activity) }
                }
            }
            (byProject[null] ?: emptyList()).let { loose ->
                items(loose, key = { it.str("taskId").orEmpty() }) { task -> TaskRow(model, task, 8.dp, activity) }
            }

            if (archived.isNotEmpty()) {
                item(key = "archived-header") {
                    ZRow(
                        "${Texts.ARCHIVED_TASKS}（${archived.size}）",
                        icon = ZIcons.Archive,
                        onClick = { archivedExpanded = !archivedExpanded },
                        trailing = {
                            Chevron(expanded = archivedExpanded)
                        },
                    )
                }
                if (archivedExpanded) {
                    items(archived, key = { "archived-" + it.str("taskId") }) { task -> TaskRow(model, task, 28.dp, activity) }
                }
            }
        }

        ZDivider()
        Row(
            Modifier.padding(start = 12.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AccountButton(model, Modifier.weight(1f))
            ZIconButton(ZIcons.Settings, onClick = onOpenSettings)
        }
    }
    if (creating) NewWorkspaceDialog(model, onDismiss = { creating = false })
}

@Composable
private fun Chevron(expanded: Boolean) {
    Icon(
        ZIcons.ChevronRight,
        contentDescription = null,
        tint = ZCodeTheme.colors.foregroundSubtle,
        modifier = Modifier.size(RowIcon).rotate(if (expanded) 90f else 0f),
    )
}

/** 项目行：展开箭头、文件夹图标、名称、任务数。点一下展开或收起。 */
@Composable
private fun ProjectRow(project: JsonObject, count: Int, expanded: Boolean, onToggle: () -> Unit) {
    val colors = ZCodeTheme.colors
    Row(
        Modifier.fillMaxWidth().height(28.dp).zClickable(onClick = onToggle).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Chevron(expanded)
        Icon(ZIcons.Folder, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(RowIcon))
        Text(
            project.str("name") ?: "",
            style = ZCodeType.uiBaseMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Text(count.toString(), style = ZCodeType.uiXs, color = colors.foregroundSubtlest)
    }
}

/** 列表里一个小标题（「已置顶」这样的分区名）。 */
@Composable
private fun SectionLabel(text: String) {
    Text(
        text,
        style = ZCodeType.uiXs,
        color = ZCodeTheme.colors.foregroundSubtlest,
        modifier = Modifier.padding(start = 12.dp, top = 4.dp, bottom = 2.dp),
    )
}

/**
 * 任务行，照上游 TaskListItem：行首 16dp 的状态位（出错红点 > 未读蓝点 > 运行中转圈），
 * 然后是标题（没标题显示「新任务」），右边是「等待确认」胶囊，或者这一轮的改动统计加相对时间。
 * 点一下打开，长按弹出任务菜单。
 */
@Composable
private fun TaskRow(model: AppModel, task: JsonObject, indent: Dp, activity: Map<String, JsonObject>) {
    val view by model.store.view.collectAsStateWithLifecycle()
    val taskId = task.str("taskId").orEmpty()
    var menuOpen by rememberSaveable(taskId) { mutableStateOf(false) }
    val title = task.str("title")?.takeIf { it.isNotBlank() } ?: Zh.TASK_LIST_UNTITLED
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val marker = TaskPresentation.marker(task, activity)
    val waiting = TaskPresentation.waitingCount(task, activity)
    val changes = TaskPresentation.changeSummary(task)
    val timeLabel = TaskPresentation.timeLabel(TaskPresentation.updatedAt(task, activity), System.currentTimeMillis())
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .height(ZSizes.control)
                .padding(start = indent)
                .zClickable(
                    selected = taskId == (view as? AppStore.View.Task)?.sessionId,
                    onLongClick = { menuOpen = true },
                    onClick = { model.store.openTask(taskId, task.str("workspacePath").orEmpty(), task.str("projectId")) },
                )
                .padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
                when (marker) {
                    TaskPresentation.Marker.Error -> Box(Modifier.size(6.dp).clip(CircleShape).background(material.error))
                    TaskPresentation.Marker.Unread -> Box(Modifier.size(7.dp).clip(CircleShape).background(colors.iconBlue))
                    TaskPresentation.Marker.Running -> CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 1.5.dp, color = colors.foregroundSubtle)
                    TaskPresentation.Marker.None -> Unit
                }
            }
            Text(title, style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 6.dp))
            when {
                // 在等用户确认：只显示胶囊，时间和改动统计都让位。
                waiting > 0 -> WaitingBadge(waiting)

                changes != null -> {
                    Text("+${changes.first}", style = ZCodeType.uiXs, color = colors.success, modifier = Modifier.padding(start = 4.dp))
                    Text("-${changes.second}", style = ZCodeType.uiXs, color = material.error, modifier = Modifier.padding(start = 2.dp))
                    TimeLabel(timeLabel)
                }

                else -> TimeLabel(timeLabel)
            }
        }
        TaskMenu(model, taskId, expanded = menuOpen, onDismissRequest = { menuOpen = false })
    }
}

@Composable
private fun TimeLabel(text: String) {
    Text(text, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtlest, maxLines = 1, modifier = Modifier.padding(start = 6.dp))
}

/** 「等待确认」胶囊：单条用交互确认色，多条用成功色并带计数。 */
@Composable
private fun WaitingBadge(count: Int) {
    val colors = ZCodeTheme.colors
    val single = count == 1
    Text(
        if (count > 1) "${Zh.TASK_LIST_PERMISSION_TAG} · $count" else Zh.TASK_LIST_PERMISSION_TAG,
        style = ZCodeType.uiSm,
        color = if (single) colors.interactionConfirmationForeground else colors.success,
        maxLines = 1,
        modifier = Modifier
            .padding(start = 4.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (single) colors.interactionConfirmationSurface else colors.success.copy(alpha = 0.14f))
            .padding(horizontal = 8.dp, vertical = 1.dp),
    )
}

/**
 * 侧栏底部的账户区（上游 WorkspaceSidebarFooter）：头像和名字。点开是账户菜单：
 * 登录后有账户头（名字、套餐、用户 ID 和复制）、「界面主题」、「升级 / 续期」、「断开连接」；
 * 没登录时是「界面主题」和「连接使用」。头像图片暂时不加载（还没接图片库），先显示名字首字母。
 */
@Composable
private fun AccountButton(model: AppModel, modifier: Modifier = Modifier) {
    val account by model.account.state.collectAsStateWithLifecycle()
    val themeMode by model.themeMode.collectAsStateWithLifecycle()
    val activity by model.store.activity.collectAsStateWithLifecycle()
    val signedIn = account as? AccountState.SignedIn
    var menuOpen by remember { mutableStateOf(false) }
    var confirmLogout by remember { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    val name = when (val state = account) {
        is AccountState.SignedIn -> state.displayName
        AccountState.Unknown -> Zh.COMMON_LOADING
        else -> Zh.SIDEBAR_PROFILE_NOT_LOGGED_IN
    }
    // 打开菜单时读一次套餐（上游只在展开后的菜单头上显示套餐徽标）；快照由 ProviderStore 取和缓存。
    val entitlement by model.providers.entitlement.collectAsStateWithLifecycle()
    LaunchedEffect(menuOpen, signedIn?.id) {
        if (menuOpen && signedIn != null) model.providers.refreshEntitlement()
    }
    val planText = if (signedIn != null) planBadgeText(entitlement.snapshot) else null
    Box(modifier) {
        Row(
            modifier
                .height(32.dp)
                .clip(ZRadiusMd)
                .zClickable { menuOpen = true }
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Avatar(signedIn, Modifier.size(20.dp))
            Text(name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        ZMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            if (signedIn != null) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Avatar(signedIn, Modifier.size(32.dp))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(signedIn.displayName, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                            val plan = planText
                            if (plan != null) {
                                Text(
                                    plan,
                                    style = ZCodeType.uiXs,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 1,
                                    modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(colors.surface).border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp)).padding(horizontal = 4.dp, vertical = 1.dp),
                                )
                            }
                        }
                        // 用户 ID：点一下复制。
                        val id = signedIn.id
                        if (id != null) {
                            Row(
                                Modifier.clip(RoundedCornerShape(4.dp)).zClickable(shape = RoundedCornerShape(4.dp)) { clipboard.setText(AnnotatedString(id)) }.padding(vertical = 1.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(Zh.SIDEBAR_PROFILE_ACCOUNT_ID.replace("{id}", id), style = ZCodeType.uiXs, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                Icon(ZIcons.Copy, contentDescription = Zh.SIDEBAR_PROFILE_COPY_USER_ID, tint = colors.foregroundSubtlest, modifier = Modifier.size(12.dp))
                            }
                        }
                    }
                }
                ZMenuDivider()
            }
            // 界面主题（上游存在本地，三个值）。
            Text(Zh.SETTINGS_THEME_MODE, style = ZCodeType.uiXs, color = colors.foregroundSubtlest, modifier = Modifier.padding(start = 8.dp, top = 4.dp, bottom = 2.dp))
            listOf(
                ThemeMode.System to Zh.SIDEBAR_SETTINGS_SYSTEM_DEFAULT,
                ThemeMode.Dark to Zh.SIDEBAR_SETTINGS_THEME_ZAI_DARK,
                ThemeMode.Light to Zh.SIDEBAR_SETTINGS_THEME_ZAI_LIGHT,
            ).forEach { (mode, label) ->
                ZMenuItem(label, selected = themeMode == mode) {
                    menuOpen = false
                    model.setThemeMode(mode)
                }
            }
            ZMenuDivider()
            if (signedIn != null) {
                // 升级 / 续期：不做内嵌的购买网页，直接用系统浏览器打开购买页（用户 2026-12-04 定）。
                val domain = model.account.providerFamilyDomain ?: "bigmodel"
                ZMenuItem(Zh.SIDEBAR_USAGE_PLAN_UPGRADE) {
                    menuOpen = false
                    model.account.openExternal("https://zcode.z.ai/coding-plan?provider=$domain&lang=cn")
                }
                ZMenuItem(Zh.APP_LOGOUT) {
                    menuOpen = false
                    confirmLogout = true
                }
            } else {
                ZMenuItem(Zh.APP_LOGIN) {
                    menuOpen = false
                    model.openLoginPage()
                }
            }
        }
    }
    if (confirmLogout) {
        val running = activity.values.count { it.str("phase") in setOf("prewarming", "running") }
        ZDialog(onDismissRequest = { confirmLogout = false }, title = Zh.LOGOUT_CONFIRM_TITLE) {
            Text(
                if (running > 0) Zh.LOGOUT_CONFIRM_DESCRIPTION_WITH_RUNNING_SESSIONS.replace("{count}", running.toString()) else Zh.LOGOUT_CONFIRM_DESCRIPTION_DEFAULT,
                style = ZCodeType.uiBase,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Zh.LOGOUT_CONFIRM_CANCEL, onClick = { confirmLogout = false })
                ZButton(Zh.LOGOUT_CONFIRM_OK, primary = true, onClick = {
                    confirmLogout = false
                    // 上游登出后会重启 App；这里重启引擎，正在运行的任务同样会被中断。
                    model.account.logout { model.restartEngine() }
                })
            }
        }
    }
}

/** 头像：先显示名字的首字母（大写），没有名字显示 Z（上游 AvatarFallback），暂时不加载头像图片。 */
@Composable
private fun Avatar(account: AccountState.SignedIn?, modifier: Modifier = Modifier) {
    val letter = account?.displayName?.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar() ?: 'Z'
    Box(modifier.clip(CircleShape).background(ZCodeTheme.colors.tag), contentAlignment = Alignment.Center) {
        Text(letter.toString(), style = ZCodeType.uiSm.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface)
    }
}

/** 套餐徽标的文字（上游 WorkspaceSidebarFooterPlanBadgeHelpers）：取 quota.level，去掉「GLM Coding」这样的前缀，词首大写。 */
internal fun planBadgeText(snapshot: JsonObject?): String? {
    if (snapshot?.str("unavailableReason") == "no_plan") return null
    val level = snapshot?.sub("quota")?.str("level")
        ?: snapshot?.sub("subscription")?.sub("details")?.let { it as? JsonArray }?.firstOrNull()?.let { it as? JsonObject }?.str("productName")
        ?: return null
    val cleaned = level.replace(Regex("^glm\\s+coding\\s+", RegexOption.IGNORE_CASE), "").trim()
    if (cleaned.isEmpty()) return null
    return cleaned.replaceFirst(cleaned.first().toString(), cleaned.first().uppercase().toString())
}
