package com.tangzhuo.zcode.ui.shell

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.DoodleImage
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.conversation.ConversationPane
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.panel.PanelBar
import com.tangzhuo.zcode.ui.panel.PanelContent
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.scaled
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.rememberSketchShape
import com.tangzhuo.zcode.ui.theme.selectionHighlight
import com.tangzhuo.zcode.ui.theme.sketchBorder

/** 一个标签页：哪一页、用什么图标、叫什么。 */
private class TabEntry(val tab: AppModel.ProjectTab, val icon: DoodleIcon, val label: String)

/**
 * 第二层的标签页：对话、预览、文件，顺序就是从左到右的顺序（用户 2026-12-05 定）；[terminalOn] 时最后再加一个终端
 * （1.5.8。设置里没开终端就没有这一个，用户定的：默认关）。
 * 标签名按当前语言取值，所以是函数、用到的时候现取（存成顶层的表切了语言就不变了）。
 */
private fun projectTabs(terminalOn: Boolean): List<TabEntry> = listOf(
    TabEntry(AppModel.ProjectTab.Conversation, DoodleIcon.TabChat, Texts.TAB_CONVERSATION),
    TabEntry(AppModel.ProjectTab.Preview, DoodleIcon.TabPreview, Zh.CHAT_PREVIEW_CARDS_PREVIEW_IN_SIDE_PANE),
    TabEntry(AppModel.ProjectTab.Files, DoodleIcon.TabFiles, Zh.FILE_MANAGER_TITLE),
) + if (terminalOn) listOf(TabEntry(AppModel.ProjectTab.Terminal, DoodleIcon.TabTerminal, Texts.TAB_TERMINAL)) else emptyList()

/**
 * 项目列表页（用户 2026-12-05 定）。屏幕只有 720×720，放不下侧栏，所以任务从这里进。
 *
 * ```
 * [项目文件夹 ▾] [这个项目里的某个任务 ▾] [⋯]     ← 第一层：两个下拉，加任务的「更多」菜单
 * [ 对话 ] [ 预览 ] [ 文件 ]                      ← 第二层：三个标签页
 * 选中标签页的内容
 * ```
 *
 * - 左边的下拉选项目（工作区），里面还有「新建工作区」；右边的下拉选这个项目里的任务。
 *   左边的下拉和新建任务页输入框上方的项目选择是同一个选择，两处互相跟着走。
 * - 「对话」标签页：打开着一个任务时是任务的主界面（对话加任务的信息流）；没打开任务时是这个项目的任务列表。
 * - 「预览」是浏览器和预览，「文件」是文件树和树图。三个标签页不同屏、只能切换，切换不影响引擎：
 *   会话的订阅一直连着，浏览器里打开的页面也留着，回到标签页上还是原样；关掉其中一个也不停别的。
 * - 「⋯」是任务的菜单：重命名、置顶、归档、删除、标记为未读、重启任务、复制路径、复制会话 ID（和原来顶栏上的一样）。
 */
@Composable
fun ProjectsPage(model: AppModel) {
    val view by model.store.view.collectAsStateWithLifecycle()
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val projects by model.store.projects.collectAsStateWithLifecycle()
    val target by model.store.newTaskTarget.collectAsStateWithLifecycle()
    val chosenProject by model.listProjectId.collectAsStateWithLifecycle()
    val listShowing by model.projectListShowing.collectAsStateWithLifecycle()
    val tab by model.projectTab.collectAsStateWithLifecycle()
    val panel by model.panel.collectAsStateWithLifecycle()

    val currentTaskId = (view as? AppStore.View.Task)?.sessionId
    val currentTask = tasks.firstOrNull { it.str("taskId") == currentTaskId }
    // 左边的下拉选中的项目：用户选过的那个；没选过（或选过的已经不在了）就是当前任务所在的，再不然是将要新建任务的那个。
    val projectId = chosenProject?.takeIf { id -> projects.any { it.str("id") == id } }
        ?: currentTask?.str("projectId")?.takeIf { id -> projects.any { it.str("id") == id } }
        ?: target.projectId
    val project = projects.firstOrNull { it.str("id") == projectId }
    val showingTask = currentTaskId != null && !listShowing && currentTask?.str("projectId") == projectId

    // 返回键：在「预览」「文件」上先回「对话」；在打开的任务上回任务列表。再往上由界面入口接（去新建任务页）。
    // 两个都生效的时候后写的这个先接，所以先回「对话」，再按一次才回任务列表。
    BackHandler(enabled = showingTask) { model.showProjectList() }
    BackHandler(enabled = tab != AppModel.ProjectTab.Conversation) { model.selectProjectTab(AppModel.ProjectTab.Conversation) }

    // 每个标签页里的状态（列表滚到哪、输入了什么）各存一份，切走再切回来还在。
    val holder = rememberSaveableStateHolder()
    val contentKey = when {
        tab != AppModel.ProjectTab.Conversation -> tab.name
        showingTask -> "conversation-task"
        else -> "conversation-list"
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().height(40.dp.scaled()).padding(start = 6.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            ProjectPicker(model, project, projectId, Modifier.weight(0.42f))
            Spacer(Modifier.width(4.dp))
            TaskPicker(model, projectId, currentTask, showingTask, Modifier.weight(1f))
            if (showingTask) TaskMenuButton(model, currentTaskId.orEmpty())
        }
        ProjectTabs(model, tab, Modifier.padding(horizontal = 8.dp))
        Box(Modifier.weight(1f).fillMaxWidth()) {
            holder.SaveableStateProvider(contentKey) {
                when (tab) {
                    AppModel.ProjectTab.Conversation ->
                        if (showingTask) ConversationPane(model) else TaskListPanel(model, project, projectId, tasks)
                    AppModel.ProjectTab.Preview, AppModel.ProjectTab.Files -> PanelTab(model, tab, panel)
                    AppModel.ProjectTab.Terminal -> com.tangzhuo.zcode.ui.panel.TerminalPane(model)
                }
            }
        }
    }
}

/** 第二层的三个标签页。涂鸦选中时背后划一道马克笔；国风选中时是一方干净的朱砂印框。 */
@Composable
private fun ProjectTabs(model: AppModel, selected: AppModel.ProjectTab, modifier: Modifier = Modifier) {
    val roles = LocalResolvedArtStyle.current.roles
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        val terminalOn by model.terminalEnabled.collectAsStateWithLifecycle()
        // 标签名跟着界面语言变：语言（或者终端开没开）一变，这个 remember 的键就变，列表跟着重取；平时不重新分配。
        val tabs = remember(AppLanguage.current, terminalOn) { projectTabs(terminalOn) }
        tabs.forEach { entry ->
            val active = entry.tab == selected
            val shape = rememberSketchShape(10.dp, seed = 30 + entry.tab.ordinal, wobble = 0.6.dp)
            Row(
                Modifier
                    .weight(1f)
                    .height(32.dp.scaled())
                    .then(
                        if (active) {
                            Modifier.selectionHighlight(roles.activeTabFill, seed = 30 + entry.tab.ordinal, corner = 10.dp)
                        } else Modifier,
                    )
                    .then(
                        if (active) {
                            roles.activeTabBorder?.let { Modifier.sketchBorder(shape, it, width = 1.dp) } ?: Modifier
                        } else Modifier,
                    )
                    .zClickable(shape = shape) { model.selectProjectTab(entry.tab) }
                    .padding(horizontal = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                DoodleImage(entry.icon, size = 20.dp.scaled())
                Text(
                    entry.label,
                    style = ZCodeType.uiBaseMedium,
                    color = if (active) roles.activeTabText else ZCodeTheme.colors.foregroundSubtle,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** 「预览」「文件」标签页的内容：这个标签页下该显示的那个面板，上面一条在几个面板之间切换的条。 */
@Composable
private fun PanelTab(model: AppModel, tab: AppModel.ProjectTab, panelState: AppModel.Panel?) {
    // panelState 只是为了让面板换了的时候这里重算一次；真正显示哪个由 model.panelFor 决定。
    val panel = remember(panelState, tab) { model.panelFor(tab) } ?: return
    Column(Modifier.fillMaxSize()) {
        PanelBar(model, panel)
        Box(Modifier.weight(1f)) { PanelContent(model, panel) }
    }
}

/** 第一层左边的下拉：选项目。 */
@Composable
private fun ProjectPicker(model: AppModel, project: JsonObject?, projectId: String?, modifier: Modifier) {
    var open by remember { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }
    Box(modifier) {
        PickerTrigger(
            text = project?.str("name") ?: Zh.CHAT_EMPTY_SELECT_PROJECT,
            placeholder = project == null,
            contentDescription = Zh.CHAT_EMPTY_WORKSPACE_MENU,
            leading = { Icon(ZIcons.Folder, contentDescription = null, tint = DoodleTheme.colors.blue, modifier = Modifier.size(14.dp)) },
            onClick = { open = true },
            modifier = Modifier.fillMaxWidth(),
        )
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            ProjectMenuContent(
                model,
                projectId,
                onPick = {
                    open = false
                    model.selectListProject(it)
                },
                onNewWorkspace = {
                    open = false
                    creating = true
                },
            )
        }
    }
    if (creating) NewWorkspaceDialog(model, onDismiss = { creating = false })
}

/** 第一层右边的下拉：选这个项目里的任务。已置顶的在前，然后是最近的，末尾是没归入项目的和已归档的（收着）。 */
@Composable
private fun TaskPicker(model: AppModel, projectId: String?, currentTask: JsonObject?, showing: Boolean, modifier: Modifier) {
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val activity by model.store.activity.collectAsStateWithLifecycle()
    var open by remember { mutableStateOf(false) }
    var archivedOpen by rememberSaveable { mutableStateOf(false) }
    val groups = remember(tasks, activity, projectId) { TaskGrouping.of(tasks, activity, projectId) }
    val current = if (showing) currentTask else null
    val currentId = currentTask?.str("taskId")
    val colors = ZCodeTheme.colors

    /** 选了下拉里的一个任务：收起菜单，打开它。 */
    fun pick(task: JsonObject) {
        open = false
        model.openTask(task.str("taskId").orEmpty(), task.str("workspacePath").orEmpty(), task.str("projectId"))
    }

    Box(modifier) {
        PickerTrigger(
            text = current?.str("title")?.takeIf { it.isNotBlank() } ?: if (current != null) Zh.TASK_LIST_UNTITLED else Texts.PICK_TASK,
            placeholder = current == null,
            leading = if (current == null) null else ({ TaskMarker(TaskPresentation.marker(current, activity)) }),
            onClick = { open = true },
            modifier = Modifier.fillMaxWidth(),
        )
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            Column(Modifier.width(264.dp).heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                if (groups.isEmpty) {
                    Text(Texts.PROJECT_EMPTY_TASKS, style = ZCodeType.uiBase, color = colors.foregroundSubtlest, modifier = Modifier.padding(horizontal = 8.dp, vertical = 8.dp))
                }
                if (groups.pinned.isNotEmpty()) MenuLabel(Zh.TASK_LIST_PINNED_SECTION)
                groups.pinned.forEach { TaskMenuRow(it, activity, selected = it.str("taskId") == currentId) { pick(it) } }
                if (groups.pinned.isNotEmpty() && groups.recent.isNotEmpty()) ZMenuDivider()
                groups.recent.forEach { TaskMenuRow(it, activity, selected = it.str("taskId") == currentId) { pick(it) } }
                if (groups.loose.isNotEmpty()) {
                    ZMenuDivider()
                    MenuLabel(Texts.UNGROUPED_TASKS)
                    groups.loose.forEach { TaskMenuRow(it, activity, selected = it.str("taskId") == currentId) { pick(it) } }
                }
                if (groups.archived.isNotEmpty()) {
                    ZMenuDivider()
                    Row(
                        Modifier.fillMaxWidth().height(28.dp).zClickable { archivedOpen = !archivedOpen }.padding(horizontal = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            StringsChat.SHELL_ARCHIVED_COUNT.replace("{label}", Texts.ARCHIVED_TASKS).replace("{count}", groups.archived.size.toString()),
                            style = ZCodeType.uiBaseMedium,
                            color = colors.foregroundSubtle,
                            modifier = Modifier.weight(1f),
                        )
                        Icon(ZIcons.ChevronRight, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp).rotate(if (archivedOpen) 90f else 0f))
                    }
                    if (archivedOpen) groups.archived.forEach { TaskMenuRow(it, activity, selected = it.str("taskId") == currentId) { pick(it) } }
                }
            }
        }
    }
}

/** 下拉菜单里的一行任务：状态位、名字，右边是相对时间（或者在等确认的胶囊）。 */
@Composable
private fun TaskMenuRow(task: JsonObject, activity: Map<String, JsonObject>, selected: Boolean, onClick: () -> Unit) {
    val itemShape = rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))
    Row(
        Modifier
            .fillMaxWidth()
            .height(34.dp.scaled())
            .zClickable(shape = itemShape, selected = selected, onClick = onClick)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TaskMarker(TaskPresentation.marker(task, activity))
        Text(
            task.str("title")?.takeIf { it.isNotBlank() } ?: Zh.TASK_LIST_UNTITLED,
            style = ZCodeType.uiBase,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).padding(start = 8.dp),
        )
        TaskMeta(task, activity, showChanges = false)
    }
}

/** 菜单里的一个小标题（「已置顶」「未分组任务」这样的分组名）。 */
@Composable
private fun MenuLabel(text: String) {
    Text(
        text,
        style = ZCodeType.uiXs,
        color = ZCodeTheme.colors.foregroundSubtlest,
        modifier = Modifier.padding(start = 8.dp, top = 4.dp, bottom = 2.dp),
    )
}

/**
 * 没打开任务时「对话」标签页上的内容：这个项目的任务列表（原来在左侧栏里）。
 * 点一行打开任务；行尾的「⋯」（或者长按这一行）是任务菜单：重命名、置顶、归档、删除、标记为未读、复制路径、复制会话 ID。
 */
@Composable
private fun TaskListPanel(model: AppModel, project: JsonObject?, projectId: String?, tasks: List<JsonObject>) {
    val activity by model.store.activity.collectAsStateWithLifecycle()
    val groups = remember(tasks, activity, projectId) { TaskGrouping.of(tasks, activity, projectId) }
    var archivedExpanded by rememberSaveable { mutableStateOf(false) }
    val doodle = DoodleTheme.colors
    val material = MaterialTheme.colorScheme
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(project?.str("name") ?: Zh.CHAT_EMPTY_SELECT_PROJECT, style = ZCodeType.uiLg, color = doodle.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(Texts.TASK_COUNT.replace("{count}", groups.activeCount.toString()), style = ZCodeType.uiSm, color = material.onSurfaceVariant)
            }
            ZButton(Texts.NEW_TASK, icon = ZIcons.Plus, onClick = model::openNewTask)
        }
        if (groups.isEmpty) {
            // weight 只能在 Column 里用，所以占位的修饰由调用方传进去。
            Box(Modifier.weight(1f)) { EmptyTaskList(model) }
        } else {
            TaskList(model, groups, activity, archivedExpanded, onToggleArchived = { archivedExpanded = !archivedExpanded }, modifier = Modifier.weight(1f))
        }
    }
}

/** 这个项目里一个任务都没有的时候：一张小图、一句话、一个「新建任务」。 */
@Composable
private fun EmptyTaskList(model: AppModel) {
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        DoodleImage(DoodleIcon.TabChat, size = 56.dp)
        Text(Texts.PROJECT_EMPTY_TASKS, style = ZCodeType.uiLg, color = DoodleTheme.colors.ink)
        ZButton(Texts.NEW_TASK, icon = ZIcons.Plus, primary = true, large = true, onClick = model::openNewTask, modifier = Modifier.padding(top = 4.dp))
    }
}

@Composable
private fun TaskList(model: AppModel, groups: TaskGroups, activity: Map<String, JsonObject>, archivedExpanded: Boolean, onToggleArchived: () -> Unit, modifier: Modifier) {
    val doodle = DoodleTheme.colors
    LazyColumn(modifier, contentPadding = PaddingValues(start = 4.dp, end = 4.dp, bottom = 12.dp)) {
        if (groups.pinned.isNotEmpty()) {
            item(key = "pinned-header") { ListLabel(Zh.TASK_LIST_PINNED_SECTION) }
            items(groups.pinned, key = { "pinned-" + it.str("taskId") }) { ListTaskRow(model, it, activity) }
        }
        if (groups.pinned.isNotEmpty() && groups.recent.isNotEmpty()) item(key = "pinned-divider") { ZMenuDivider() }
        items(groups.recent, key = { it.str("taskId").orEmpty() }) { ListTaskRow(model, it, activity) }
        if (groups.loose.isNotEmpty()) {
            item(key = "loose-header") { ListLabel(Texts.UNGROUPED_TASKS) }
            items(groups.loose, key = { "loose-" + it.str("taskId") }) { ListTaskRow(model, it, activity) }
        }
        if (groups.archived.isNotEmpty()) {
            item(key = "archived-header") {
                Row(
                    Modifier.fillMaxWidth().height(32.dp.scaled()).zClickable(onClick = onToggleArchived).padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(ZIcons.Archive, contentDescription = null, tint = doodle.inkFaint, modifier = Modifier.size(16.dp))
                    Text(
                        StringsChat.SHELL_ARCHIVED_COUNT.replace("{label}", Texts.ARCHIVED_TASKS).replace("{count}", groups.archived.size.toString()),
                        style = ZCodeType.uiBaseMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f).padding(start = 8.dp),
                    )
                    Icon(ZIcons.ChevronRight, contentDescription = null, tint = doodle.inkFaint, modifier = Modifier.size(16.dp).rotate(if (archivedExpanded) 90f else 0f))
                }
            }
            if (archivedExpanded) items(groups.archived, key = { "archived-" + it.str("taskId") }) { ListTaskRow(model, it, activity) }
        }
    }
}

/**
 * 任务列表里的一行：状态位、名字，下面一行是相对时间和这一轮的改动统计（或者在等确认的胶囊）；
 * 行尾的「⋯」是任务菜单。打开的任务那一行用选中的底色。
 */
@Composable
private fun ListTaskRow(model: AppModel, task: JsonObject, activity: Map<String, JsonObject>) {
    val taskId = task.str("taskId").orEmpty()
    val view by model.store.view.collectAsStateWithLifecycle()
    var menuOpen by rememberSaveable(taskId) { mutableStateOf(false) }
    val material = MaterialTheme.colorScheme
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 46.dp.scaled())
                .zClickable(
                    selected = taskId == (view as? AppStore.View.Task)?.sessionId,
                    onLongClick = { menuOpen = true },
                    onClick = { model.openTask(taskId, task.str("workspacePath").orEmpty(), task.str("projectId")) },
                )
                .padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TaskMarker(TaskPresentation.marker(task, activity))
            Column(Modifier.weight(1f).padding(start = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    task.str("title")?.takeIf { it.isNotBlank() } ?: Zh.TASK_LIST_UNTITLED,
                    style = ZCodeType.uiBaseMedium,
                    color = material.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                TaskMeta(task, activity, showChanges = true)
            }
            ZIconButton(ZIcons.Ellipsis, onClick = { menuOpen = true }, contentDescription = Texts.MORE)
        }
        TaskMenu(model, taskId, expanded = menuOpen, onDismissRequest = { menuOpen = false })
    }
}

/** 列表里一个小标题（「已置顶」这样的分组名）。 */
@Composable
private fun ListLabel(text: String) {
    Text(
        text,
        style = ZCodeType.uiXs,
        color = ZCodeTheme.colors.foregroundSubtlest,
        modifier = Modifier.padding(start = 12.dp, top = 6.dp, bottom = 2.dp),
    )
}
