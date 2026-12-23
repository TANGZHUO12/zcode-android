package com.tangzhuo.zcode.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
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
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.SavedWorkflowStore
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.projectRootPath
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZRadiusXl
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/**
 * 侧栏的「工作流」页（上游是 `AutomationsSection` 里「自动化 / 工作流」两个页标题切换中的工作流那一半：
 * `settings/saved-workflows/SavedWorkflowsSection` 加详情页）。定时任务那一半不做了（`docs/01` 第 47 条），所以这里只有工作流。
 *
 * 结构照上游：页头 → 工具行（分区标题、总数、工作流设置、刷新）→ 全局组（恒在顶部，空也显示）→ 每个已打开的项目一组 →
 * 页级空态。点卡片进详情（独占整页）。规格见 `docs/design/工作流-实现规格.md`。
 *
 * 和 Mac 版不一样的、手机上的改动：
 *  - 项目的坐标只用工作区路径，不合成 workspaceIdentity（独立服务器模式下了会被当成远程项目，那一组永远加载不出来）；
 *    「本地项目」就是本服务端的全部已打开项目。
 *  - 没有文件监听，改成进页面、回到前台、手动刷新时重读。
 *  - 「查看实例」只跳到发起它的会话（桌面那个实例侧栏手机上没有）；产物只读展示。
 *  - 卡片上的实参名最多显示 2 个。
 */
@Composable
fun WorkflowsPage(model: AppModel) {
    val scope = rememberCoroutineScope()
    val projects by rememberUpdatedState(workflowProjects(model))
    val groups = remember { mutableStateMapOf<String, GroupState>() }
    var refreshKey by remember { mutableIntStateOf(0) }
    val now = remember { mutableLongStateOf(System.currentTimeMillis()) }
    val actions = remember { WorkflowActions(model, scope) { refreshKey++ } }
    val inForeground by model.inForeground.collectAsStateWithLifecycle()
    var detail by remember { mutableStateOf<DetailTarget?>(null) }
    var launch by remember { mutableStateOf<LaunchRequest?>(null) }
    var deletion by remember { mutableStateOf<DetailTarget?>(null) }
    var moving by remember { mutableStateOf<JsonObject?>(null) }

    // 每个组各读一遍（清单和运行历史）。进页面、回到前台、手动刷新、改了什么东西之后重读。
    LaunchedEffect(projects, refreshKey, inForeground) {
        if (!inForeground) return@LaunchedEffect
        now.longValue = System.currentTimeMillis()
        // 各组同时读（全局档那组走的是另一个智能体进程，读一次要一秒上下，串行会拖慢整页）。
        (listOf<SavedWorkflowStore.Project?>(null) + projects).map { target ->
            async {
                val state = groups.getOrPut(target?.id ?: GLOBAL_KEY) { GroupState(target) }
                state.loading = true
                state.error = null
                try {
                    state.data = model.workflows.list(target)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    state.error = error.message ?: error.toString()
                } finally {
                    state.loading = false
                }
            }
        }.awaitAll()
    }

    val activeProjectId = activeProjectId(model)
    // 「运行」：项目档没有声明参数就直接启动；有参数、或者是全局档（要选「运行于」），先写实参。
    fun requestRun(project: SavedWorkflowStore.Project?, entry: JsonObject) {
        if (project != null && parseArgSpecs(entry.sub("args")).isEmpty()) actions.runNow(project, entry.str("name").orEmpty())
        else launch = LaunchRequest(project, entry)
    }

    BackHandler(enabled = detail != null) { detail = null }

    val target = detail
    if (target == null) {
        WorkflowListPage(
            model = model, projects = projects, groups = groups, actions = actions, now = now.longValue, activeProjectId = activeProjectId,
            onRefresh = { refreshKey++ },
            onOpen = { project, entry -> detail = DetailTarget(project, entry.str("name").orEmpty()) },
            onRun = ::requestRun,
            onMove = { entry -> moving = entry },
            onDelete = { project, entry -> deletion = DetailTarget(project, entry.str("name").orEmpty()) },
        )
    } else {
        WorkflowDetailPage(
            model = model, target = target, projects = projects, groups = groups, actions = actions, now = now.longValue,
            onBack = { detail = null },
            onRun = { entry -> requestRun(target.project, entry) },
            onMove = { entry -> moving = entry },
        )
    }

    launch?.let { request ->
        LaunchDialog(
            request = request, projects = projects, activeProjectId = activeProjectId,
            onDismiss = { launch = null },
            launch = { project, args -> actions.launch(project, request.name, global = request.project == null, args) },
        )
    }
    deletion?.let { request ->
        val path = entryOf(groups, request)?.str("path").orEmpty()
        ConfirmDialog(
            title = Zh.WORKFLOWS_HUB_DELETE_TITLE.replace("{name}", request.name),
            description = Zh.WORKFLOWS_HUB_DELETE_DESCRIPTION.replace("{path}", path),
            confirmLabel = Zh.WORKFLOWS_HUB_DELETE_CONFIRM,
            onDismiss = { deletion = null },
            onConfirm = {
                deletion = null
                if (detail == request) detail = null
                actions.delete(request.project, request.name)
            },
        )
    }
    moving?.let { entry ->
        MoveDialog(
            name = entry.str("name").orEmpty(), projects = projects, activeProjectId = activeProjectId,
            onDismiss = { moving = null },
            move = { project -> actions.move(project, entry.str("name").orEmpty()) },
        )
    }
}

internal const val GLOBAL_KEY = "global"

/** 详情页要显示哪一个：哪个名字、在哪个组（null 是全局）。 */
internal class DetailTarget(val project: SavedWorkflowStore.Project?, val name: String)

/** 一个组读到的状态。[data] 和 [error] 都为空、又在读，就是第一次加载。 */
internal class GroupState(val project: SavedWorkflowStore.Project?) {
    var loading by mutableStateOf(false)
    var data by mutableStateOf<SavedWorkflowStore.Group?>(null)
    var error by mutableStateOf<String?>(null)

    /** 加载成功，一个工作流都没有，也没有坏文件。读出错的组不算空（上游把出错的组判成空，错误提示就被空态卡盖住了）。 */
    val isEmpty: Boolean get() = data != null && error == null && data?.workflows.isNullOrEmpty() && data?.invalid.isNullOrEmpty()
}

internal fun entryOf(groups: Map<String, GroupState>, target: DetailTarget): JsonObject? =
    groups[target.project?.id ?: GLOBAL_KEY]?.data?.workflows?.firstOrNull { it.str("name") == target.name }

/** 本服务端的全部已打开项目（有工作目录的那些），按侧栏的顺序。 */
@Composable
private fun workflowProjects(model: AppModel): List<SavedWorkflowStore.Project> {
    val raw by model.store.projects.collectAsStateWithLifecycle()
    // 只在侧栏的项目真的变了的时候重算。每次重组都造一份新的，下面那个「项目列表变了就重读」的监听就会被一直触发。
    return remember(raw) {
        raw.filter { it.bool("deleted") != true }.mapNotNull { project ->
            projectRootPath(project)?.let { root -> SavedWorkflowStore.Project(project.str("id").orEmpty(), project.str("name").orEmpty(), root) }
        }
    }
}

/** 活动项目：正开着某个任务就是它所在的项目，在新建任务页就是将要建进去的那个。 */
@Composable
private fun activeProjectId(model: AppModel): String? {
    val view by model.store.view.collectAsStateWithLifecycle()
    val tasks by model.store.tasks.collectAsStateWithLifecycle()
    val newTarget by model.store.newTaskTarget.collectAsStateWithLifecycle()
    return when (val current = view) {
        is AppStore.View.Task -> tasks.firstOrNull { it.str("taskId") == current.sessionId }?.str("projectId")
        AppStore.View.NewTask -> newTarget.projectId
    }
}

// ── 列表页 ──────────────────────────────────────────────────────────────────

@Composable
private fun WorkflowListPage(
    model: AppModel,
    projects: List<SavedWorkflowStore.Project>,
    groups: Map<String, GroupState>,
    actions: WorkflowActions,
    now: Long,
    activeProjectId: String?,
    onRefresh: () -> Unit,
    onOpen: (SavedWorkflowStore.Project?, JsonObject) -> Unit,
    onRun: (SavedWorkflowStore.Project?, JsonObject) -> Unit,
    onMove: (JsonObject) -> Unit,
    onDelete: (SavedWorkflowStore.Project?, JsonObject) -> Unit,
) {
    val config by model.dynamicWorkflow.config.collectAsStateWithLifecycle()
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val clipboard = LocalClipboardManager.current
    val totalCount = groups.values.sumOf { it.data?.workflows?.size ?: 0 }
    val anyLoading = groups.values.any { it.loading }

    Column(Modifier.fillMaxSize()) {
        PageBar(Zh.AUTOMATIONS_PAGE_TAB_WORKFLOW, onBack = null)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp, 12.dp, 16.dp, 32.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(Zh.WORKFLOWS_HUB_DESCRIPTION, style = ZCodeType.uiBase, color = colors.foregroundSubtlest)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.weight(1f)) {
                    Text(Zh.WORKFLOWS_HUB_SECTION_TITLE, style = ZCodeType.uiBaseMedium, color = colors.foregroundSubtle)
                    if (totalCount > 0) Text(totalCount.toString(), style = ZCodeType.uiBase, color = colors.foregroundSubtlest)
                }
                // 「工作流设置」后面是现在生效的模式；点了去设置里的「行为与工具」。
                val mode = config?.str("offeredMode")
                if (mode != null) {
                    ZButton("${Zh.WORKFLOWS_HUB_OPEN_SETTINGS} · ${workflowModeLabel(mode)}", onClick = { model.openSettings(SettingsSection.AgentBehavior) }, secondary = true, icon = ZIcons.Settings2)
                }
                SettingsRefreshButton(refreshing = anyLoading, label = Zh.WORKFLOWS_HUB_REFRESH, onClick = onRefresh)
            }

            // 全局组：恒在顶部，空也显示。
            val global = groups[GLOBAL_KEY]
            val globalState = global?.data
            val globalError = global?.error
            WorkflowGroupHeader(
                name = Zh.WORKFLOWS_HUB_GLOBAL_TITLE, hint = Zh.WORKFLOWS_HUB_GLOBAL_HINT, current = false,
                count = globalState?.workflows?.size ?: 0,
                createEnabled = projects.isNotEmpty(),
                onCreate = {
                    defaultTarget(activeProjectId, projects) { it.id }?.let { actions.createViaChat(it, global = true) }
                },
            )
            when {
                global == null || (globalState == null && globalError == null) -> Box(Modifier.fillMaxWidth().height(40.dp), contentAlignment = Alignment.Center) {
                    LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 16.dp, 1.5.dp)
                }
                globalError != null -> Text(
                    (if (globalError.contains("-32602")) Zh.WORKFLOWS_HUB_GLOBAL_UNSUPPORTED else Zh.WORKFLOWS_HUB_GLOBAL_NO_LOCAL_RUNTIME) + " $globalError",
                    style = ZCodeType.uiSm, color = material.error,
                )
                else -> {
                    if (globalState!!.workflows.isEmpty()) Text(Zh.WORKFLOWS_HUB_GLOBAL_EMPTY, style = ZCodeType.uiBase, color = colors.foregroundSubtlest)
                    for (entry in globalState.workflows) {
                        WorkflowCard(
                            entry = entry, lastRun = lastRunByName(globalState.runs)[entry.str("name").orEmpty()], now = now, busy = actions.isBusy(null, entry.str("name").orEmpty()),
                            onOpen = { onOpen(null, entry) }, onRun = { onRun(null, entry) },
                            menu = {
                                WorkflowMenu(entry, global = true, canMove = true, actions = actions,
                                    projectForChat = defaultTarget(activeProjectId, projects) { it.id }, onOpen = { onOpen(null, entry) },
                                    onCopyPath = { copyPath(clipboard, entry.str("path"), actions) },
                                    onMove = { onMove(entry) }, onDelete = { onDelete(null, entry) },
                                )
                            },
                        )
                    }
                    InvalidFiles(globalState.invalid)
                }
            }

            // 每个项目一组；加载中、空的组不占位。
            for (project in projects) {
                val state = groups[project.id]
                val data = state?.data
                val error = state?.error
                val hidden = state == null || (data == null && error == null) || (state.isEmpty && data?.invalid?.isEmpty() == true)
                if (!hidden) {
                    WorkflowGroupHeader(
                        name = project.name, hint = null, current = project.id == activeProjectId, count = data?.workflows?.size ?: 0,
                        createEnabled = true, onCreate = { actions.createViaChat(project, global = false) },
                    )
                    when {
                        error != null -> Text(Zh.WORKFLOWS_HUB_LOAD_ERROR.replace("{error}", error), style = ZCodeType.uiSm, color = material.error)
                        else -> {
                            for (entry in data!!.workflows) {
                                val name = entry.str("name").orEmpty()
                                WorkflowCard(
                                    entry = entry, lastRun = lastRunByName(data.runs)[name], now = now, busy = actions.isBusy(project, name),
                                    onOpen = { onOpen(project, entry) }, onRun = { onRun(project, entry) },
                                    menu = {
                                        WorkflowMenu(entry, global = false, canMove = true, actions = actions, projectForChat = project, onOpen = { onOpen(project, entry) },
                                            onCopyPath = { copyPath(clipboard, entry.str("path"), actions) },
                                            onMove = { onMove(entry) }, onDelete = { onDelete(project, entry) })
                                    },
                                )
                            }
                            data.invalid.takeIf { it.isNotEmpty() }?.let { InvalidFiles(it) }
                        }
                    }
                }
            }

            when {
                projects.isEmpty() -> Text(Zh.WORKFLOWS_HUB_NO_WORKSPACE, style = ZCodeType.uiBase, color = colors.foregroundSubtlest, modifier = Modifier.padding(top = 8.dp))
                // 所有项目都读过了、都是空的，才是页级的空态（读出错的组不算）。
                projects.all { groups[it.id]?.isEmpty == true } -> WorkflowEmptyCard(
                    onCreate = { defaultTarget(activeProjectId, projects) { it.id }?.let { actions.createViaChat(it, global = false) } },
                )
            }
        }
    }
}

/** 现在生效的模式的短标签。 */
private fun workflowModeLabel(mode: String): String = when (mode) {
    "disabled" -> Zh.SETTINGS_DYNAMIC_WORKFLOW_OPTION_DISABLED
    "alwaysOn" -> Zh.SETTINGS_DYNAMIC_WORKFLOW_OPTION_ALWAYS_ON
    else -> Zh.SETTINGS_DYNAMIC_WORKFLOW_OPTION_ON_DEMAND
}

/**
 * 页头。Q25 版的页面之间靠左边常驻的 dock 进出，所以这一页的最外层不要返回键（[onBack] 传 null），
 * 只在二级页上给一个回到上一层的箭头。
 */
@Composable
internal fun PageBar(title: String, onBack: (() -> Unit)?, subtitle: String? = null) {
    androidx.compose.material3.Surface(color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxWidth()) {
            Row(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (onBack != null) ZIconButton(ZIcons.ArrowLeft, onClick = onBack)
                Text(title, style = ZCodeType.uiBaseMedium, color = DoodleTheme.colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 8.dp))
            }
            subtitle?.let { Text(it, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtlest, modifier = Modifier.padding(horizontal = 16.dp)) }
        }
    }
}

@Composable
private fun WorkflowGroupHeader(name: String, hint: String?, current: Boolean, count: Int, createEnabled: Boolean, onCreate: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            hint?.let { OutlineTag(it) }
            if (current) OutlineTag(Zh.WORKFLOWS_HUB_GROUP_CURRENT)
            if (count > 0) Text(count.toString(), style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtlest)
        }
        ZButton(Zh.WORKFLOWS_HUB_CREATE_VIA_CHAT, onClick = onCreate, secondary = true, enabled = createEnabled, icon = ZIcons.Plus)
    }
}

/** 卡片：名字、两行说明、上次运行、实参名；右上是「运行」和菜单。整卡可点，进详情。 */
@Composable
private fun WorkflowCard(entry: JsonObject, lastRun: JsonObject?, now: Long, busy: Boolean, onOpen: () -> Unit, onRun: () -> Unit, menu: @Composable () -> Unit) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, ZRadiusXl)).background(colors.card).border(1.dp, material.outline, rememberArtStyleShape(12.dp, ZRadiusXl)).zClickable(onClick = onOpen).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(entry.str("name").orEmpty(), style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            ZButton(Zh.WORKFLOWS_HUB_CARD_RUN, onClick = onRun, outline = true, enabled = !busy, icon = ZIcons.Play)
            menu()
        }
        Text(entry.str("description").orEmpty(), style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.height(40.dp))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.weight(1f)) { RunBadgeView(lastRun, now, colors.success, material.error, colors.warning, colors.foregroundSubtle) }
            // 手机上比 Mac 版少放一个：最多 2 个实参名，多的折成 +N。
            val argNames = entry.sub("args")?.keys?.toList().orEmpty()
            androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (name in argNames.take(2)) NameChip(name)
                if (argNames.size > 2) NameChip(Zh.WORKFLOWS_HUB_CARD_ARGS_MORE.replace("{count}", (argNames.size - 2).toString()))
            }
        }
    }
}

/** 卡片右上角的「⋯」：查看详情、修订、复制路径、提升或移动、删除。 */
@Composable
private fun WorkflowMenu(
    entry: JsonObject,
    global: Boolean,
    canMove: Boolean,
    actions: WorkflowActions,
    projectForChat: SavedWorkflowStore.Project?,
    onOpen: () -> Unit,
    onCopyPath: () -> Unit,
    onMove: () -> Unit,
    onDelete: () -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val name = entry.str("name").orEmpty()
    val path = entry.str("path").orEmpty()
    Box {
        ZIconButton(ZIcons.Ellipsis, onClick = { open = true }, contentDescription = Zh.WORKFLOWS_HUB_CARD_MENU)
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            ZMenuItem(text = Zh.WORKFLOWS_HUB_CARD_OPEN) { open = false; onOpen() }
            ZMenuItem(text = Zh.WORKFLOWS_HUB_CARD_REVISE, enabled = projectForChat != null) {
                open = false
                projectForChat?.let { actions.revise(it, name, path, global) }
            }
            ZMenuItem(text = Zh.WORKFLOWS_HUB_CARD_COPY_PATH) { open = false; onCopyPath() }
            if (canMove) {
                ZMenuItem(
                    text = if (global) Zh.WORKFLOWS_HUB_CARD_MOVE_TO_PROJECT else Zh.WORKFLOWS_HUB_CARD_PROMOTE_TO_GLOBAL,
                    enabled = if (global) true else projectForChat != null,
                ) {
                    open = false
                    if (global) onMove()
                    else projectForChat?.let { actions.promote(it, name, path) }
                }
            }
            ZMenuDivider()
            ZMenuItem(text = Zh.WORKFLOWS_HUB_CARD_DELETE, danger = true, icon = ZIcons.Trash2) { open = false; onDelete() }
        }
    }
}

@Composable
private fun InvalidFiles(invalid: List<JsonObject>) {
    val colors = ZCodeTheme.colors
    Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(6.dp, ZRadiusMd)).border(1.dp, colors.warning.copy(alpha = 0.4f), rememberArtStyleShape(6.dp, ZRadiusMd)).padding(10.dp, 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(Zh.WORKFLOWS_HUB_INVALID.replace("{count}", invalid.size.toString()), style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        for (file in invalid) {
            Text("${file.str("path").orEmpty()} — ${file.str("reason").orEmpty()}", style = ZCodeType.uiXs.copy(fontFamily = ZCodeType.mono), color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun WorkflowEmptyCard(onCreate: () -> Unit) {
    val material = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth().height(226.dp).clip(rememberArtStyleShape(12.dp, ZRadiusXl)).border(1.dp, material.outline, rememberArtStyleShape(12.dp, ZRadiusXl)).padding(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
    ) {
        Text(Zh.WORKFLOWS_HUB_EMPTY_TITLE, style = ZCodeType.uiBaseMedium, color = material.onSurface, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        Text(BrandText.WORKFLOW_HUB_EMPTY_HINT, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        ZButton(Zh.WORKFLOWS_HUB_CREATE_VIA_CHAT, onClick = onCreate, icon = ZIcons.Plus)
    }
}

/** 「移到项目」：选一个项目，把全局工作流挪进去。 */
@Composable
private fun MoveDialog(name: String, projects: List<SavedWorkflowStore.Project>, activeProjectId: String?, onDismiss: () -> Unit, move: suspend (SavedWorkflowStore.Project) -> String?) {
    val scope = rememberCoroutineScope()
    var target by remember { mutableStateOf(defaultTarget(activeProjectId, projects) { it.id }) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    ZDialog(onDismissRequest = { if (!busy) onDismiss() }, title = Zh.WORKFLOWS_HUB_MOVE_DIALOG_TITLE) {
        Text(name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        if (projects.isEmpty()) {
            Text(Zh.WORKFLOWS_HUB_MOVE_DIALOG_NO_LOCAL_PROJECT, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
        } else {
            Text(Zh.WORKFLOWS_HUB_DETAIL_PROJECT_COLUMN, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
            ZSelect(value = target?.id, options = projects.map { it.id to it.name }, onSelect = { id -> target = projects.firstOrNull { it.id == id } }, modifier = Modifier.fillMaxWidth())
        }
        error?.let { Text(it, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.error) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Spacer(Modifier.weight(1f))
            ZButton(Zh.COMMON_CANCEL, onClick = onDismiss, outline = true, enabled = !busy)
            ZButton(Zh.WORKFLOWS_HUB_MOVE_DIALOG_SUBMIT, onClick = {
                val project = target ?: return@ZButton
                scope.launch {
                    busy = true
                    error = move(project)
                    busy = false
                }
            }, primary = true, enabled = target != null && !busy)
        }
    }
}

private fun copyPath(clipboard: androidx.compose.ui.platform.ClipboardManager, path: String?, actions: WorkflowActions) {
    clipboard.setText(AnnotatedString(path.orEmpty()))
    actions.notify(Zh.WORKFLOWS_HUB_COPIED)
}

// ── 动作 ───────────────────────────────────────────────────────────────────

/** 工作流页上的那些动作，列表和详情共用。[refresh] 在改动之后让页面重读。 */
internal class WorkflowActions(private val model: AppModel, private val scope: CoroutineScope, private val onChanged: () -> Unit) {
    private val busy = mutableStateMapOf<String, Boolean>()

    /** 改了什么东西之后让页面重读。 */
    fun refresh() = onChanged()

    private fun key(project: SavedWorkflowStore.Project?, name: String) = "${project?.id ?: GLOBAL_KEY}:$name"

    fun isBusy(project: SavedWorkflowStore.Project?, name: String): Boolean = busy[key(project, name)] == true

    fun notify(text: String) = model.store.notify(Notice.Message(text))

    /**
     * 启动。成了就切到新会话、返回 null；被拒把原因返回给实参窗。
     * 这个页面的协程在切走时会被取消，所以先用页面的协程发命令、切页面的那一步放在最后。
     */
    suspend fun launch(project: SavedWorkflowStore.Project, name: String, global: Boolean, args: JsonObject?): SavedWorkflowStore.Launch.Rejected? {
        val id = key(if (global) null else project, name)
        busy[id] = true
        try {
            return when (val result = model.workflows.launch(project, name, global, args)) {
                is SavedWorkflowStore.Launch.Started -> {
                    model.openWorkflowSession(result.sessionId, project.workspacePath, project.id)
                    null
                }
                is SavedWorkflowStore.Launch.Rejected -> result
            }
        } finally {
            busy[id] = false
        }
    }

    /** 没有实参的工作流：直接启动，被拒用一条提示说明原因。 */
    fun runNow(project: SavedWorkflowStore.Project, name: String) {
        scope.launch { launch(project, name, global = false, args = null)?.let { notify(launchErrorText(it.reason)) } }
    }

    fun delete(project: SavedWorkflowStore.Project?, name: String) {
        scope.launch {
            val result = runCatching { model.workflows.delete(project, name) }
            notify(
                when {
                    result.isFailure -> Zh.WORKFLOWS_HUB_DELETE_FAILED.replace("{reason}", result.exceptionOrNull()?.message.orEmpty())
                    result.getOrNull()?.bool("ok") == true -> Zh.WORKFLOWS_HUB_DELETED.replace("{name}", name)
                    else -> Zh.WORKFLOWS_HUB_DELETE_FAILED.replace("{reason}", reasonText(result.getOrNull()?.str("reason")))
                },
            )
            refresh()
        }
    }

    /** 把一个全局工作流移进项目：成了重读并返回 null，没成返回给窗里显示的原因。 */
    suspend fun move(project: SavedWorkflowStore.Project, name: String): String? {
        val result = runCatching { model.workflows.move(project, name) }
        val body = result.getOrNull()
        return when {
            result.isFailure -> Zh.WORKFLOWS_HUB_MOVE_FAILED.replace("{reason}", result.exceptionOrNull()?.message.orEmpty())
            body?.bool("ok") == true -> {
                notify(Zh.WORKFLOWS_HUB_MOVE_TOAST_PROJECT.replace("{project}", project.name))
                refresh()
                null
            }
            body?.str("reason") == "target_exists" -> Zh.WORKFLOWS_HUB_MOVE_TARGET_EXISTS
            else -> Zh.WORKFLOWS_HUB_MOVE_FAILED.replace("{reason}", body?.str("reason").orEmpty())
        }
    }

    /** 「提升为全局」：新会话里自动发那条完整的指令。 */
    fun promote(project: SavedWorkflowStore.Project, name: String, path: String) {
        scope.launch {
            val sessionId = runCatching { model.workflows.promote(project, promotePrompt(name, path)) }.getOrNull()
            if (sessionId != null) model.openWorkflowSession(sessionId, project.workspacePath, project.id)
            else notify(Zh.WORKFLOWS_HUB_PROMOTE_FAILED.replace("{reason}", ""))
        }
    }

    fun createViaChat(project: SavedWorkflowStore.Project, global: Boolean) = model.newTaskWithPrefill(project.id, createPrompt(global))

    fun revise(project: SavedWorkflowStore.Project, name: String, path: String, global: Boolean) =
        model.newTaskWithPrefill(project.id, revisePrompt(name, path, global))
}
