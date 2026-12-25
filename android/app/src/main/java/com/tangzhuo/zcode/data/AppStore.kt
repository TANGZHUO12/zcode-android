package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.engine.EngineController
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.rpc.RpcClient
import com.tangzhuo.zcode.rpc.ZCodeConnection
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject

/**
 * 应用级的数据仓库：跟着与服务端的连接走，管项目、任务列表和当前打开的会话。
 * 界面只读它的状态、调用它的方法。
 *
 * 首次启动的流程照官方界面（协议文档 §3.5）：握手 → 准备对话工作区 → 进入可聊天的新建任务页。
 *
 * 另外有一条是服务端的规矩：我们用的是它的 HTTP 入口（独立服务器），项目库的宿主身份是 `remote:server:…` 而不是 `local`。
 * 这种模式下每个项目恰好一个目录、目录建后不能改，**会话必须属于某个项目**（没有项目的会话报 `project.remote-project-required`），
 * 桌面端「打开文件夹」用的 `reuseExistingRoot` 也被拒绝（`project.invalid-directory-open`）。
 * 所以新建任务总是落在某个项目里：默认是给对话工作区（`~/.zcode/workspace/default`）配的那个项目，
 * 从一个任务里点「新建任务」则继承那个任务所在的项目（上游 startNewTaskFromActiveWorkspace 的组织意图）。
 *
 * 新建任务的页面上，后台会先建好一个空的「草稿会话」（上游叫预热）：附件要挂在已存在的会话上才能上传，
 * 首条消息也不用等建会话。它不会出现在任务列表里；离开这个页面时如果还没发过消息，就把它删掉。
 */
class AppStore(
    private val engine: EngineController,
    private val connection: ZCodeConnection,
    private val fallbackWorkspace: String,
    private val scope: CoroutineScope,
) {
    /** 新建任务时使用的工作区和项目。 */
    data class Target(val workspacePath: String, val projectId: String?)

    /** 主内容区当前显示什么。 */
    sealed interface View {
        /** 新建任务的页面：还没有任务，只有后台预热着的草稿会话。 */
        data object NewTask : View

        /** 一个已经打开的任务。 */
        data class Task(val sessionId: String) : View
    }

    /** 一次提交（发消息）的内容。 */
    data class Submission(
        /** 正文：提及已经换成它们的 Markdown。 */
        val text: String,
        /** 附件的引用，必须都是已经上传完的。 */
        val attachments: List<JsonObject>,
        /** startNow / queue / guide。为空表示由服务端按当前状态决定（运行中就是排队）。 */
        val requestedDelivery: String? = null,
        /** 队列里停着消息时，用户选的是清空还是保留。 */
        val heldQueueDisposition: String? = null,
        val expectedHeldQueueItemIds: List<String>? = null,
    )

    /** 一次提交的结果。 */
    sealed interface SubmitResult {
        /** 服务端收下了。输入框可以清空。 */
        data object Sent : SubmitResult

        /** 队列里停着消息：要先让用户选「清空队列」还是「保留」，然后带着选择再提交一次。草稿保留。 */
        data object NeedsQueueChoice : SubmitResult

        /** 没发出去。草稿保留在输入框里；[notice] 是给用户看的原因。 */
        data class Blocked(val notice: Notice?) : SubmitResult
    }

    private var services: ZCodeServices? = null

    /** 每次重新连接加一；旧连接上启动的异步流程据此知道自己已经过时。 */
    private var generation = 0
    private var eventsJob: Job? = null
    private var eventsWorkspace: String? = null
    private var broadcastJob: Job? = null
    private var modelEventsJob: Job? = null
    private var sessionErrorsJob: Job? = null
    private var configJob: Job? = null

    private val _ready = MutableStateFlow(false)

    /** 已连上服务端，并完成了握手和首次准备。 */
    val ready: StateFlow<Boolean> = _ready.asStateFlow()

    private val _initError = MutableStateFlow<String?>(null)

    /** 连上了但首次准备一直失败的原因（会自动重试）；成功后清空。界面把它显示出来，不然用户只看到一直在连接。 */
    val initError: StateFlow<String?> = _initError.asStateFlow()

    private val _projects = MutableStateFlow<List<JsonObject>>(emptyList())
    val projects: StateFlow<List<JsonObject>> = _projects.asStateFlow()

    private val _tasks = MutableStateFlow<List<JsonObject>>(emptyList())
    val tasks: StateFlow<List<JsonObject>> = _tasks.asStateFlow()

    private val _newTaskTarget = MutableStateFlow(Target(fallbackWorkspace, null))
    val newTaskTarget: StateFlow<Target> = _newTaskTarget.asStateFlow()

    /** 新建任务默认落在的项目（见类注释）；每次连上服务端时重新确定。 */
    private var defaultTarget = Target(fallbackWorkspace, null)

    private val _modelView = MutableStateFlow<JsonObject?>(null)

    /** 可选的模型目录（服务商 → 模型 → 推理强度档位），来自 `model-selection.getView`。 */
    val modelView: StateFlow<JsonObject?> = _modelView.asStateFlow()

    private val _slashCommands = MutableStateFlow<Map<String, List<JsonObject>>>(emptyMap())

    /** 各个工作区的斜杠命令目录（工作区路径 → 命令）。来自 `readWorkspacePresentation` 和工作区事件。 */
    val slashCommands: StateFlow<Map<String, List<JsonObject>>> = _slashCommands.asStateFlow()

    private val _view = MutableStateFlow<View>(View.NewTask)
    val view: StateFlow<View> = _view.asStateFlow()

    private val _session = MutableStateFlow<ConversationSession?>(null)

    /** 输入框当前对应的会话：新建任务页上是草稿会话（还没建好时为 null），任务页上是那个任务。 */
    val session: StateFlow<ConversationSession?> = _session.asStateFlow()

    private val _config = MutableStateFlow(SubmissionConfig(selection = null, mode = MODE_BUILD, planEnabled = false))

    /** 下一次提交要用的模型和模式。 */
    val config: StateFlow<SubmissionConfig> = _config.asStateFlow()

    private val _submitting = MutableStateFlow(false)

    /** 有一次提交正在等回执。 */
    val submitting: StateFlow<Boolean> = _submitting.asStateFlow()

    private val _notices = MutableSharedFlow<Notice>(extraBufferCapacity = 16)

    /** 给界面显示的提示：命令被拒、打开会话失败等。文案在界面层（`ui/NoticeText.kt`）。 */
    val notices: SharedFlow<Notice> = _notices.asSharedFlow()

    private val _activity = MutableStateFlow<Map<String, JsonObject>>(emptyMap())

    /**
     * 各个任务的实时状态（任务 ID → sessions-index 里的会话摘要：phase、pendingInteraction、lastActivityAt…）。
     * 任务是否存在以 [tasks] 为准，这里只回答「现在是不是在运行、在不在等确认」。
     */
    val activity: StateFlow<Map<String, JsonObject>> = _activity.asStateFlow()

    private val _runtimeExit = MutableStateFlow<String?>(null)

    /** 智能体进程意外退出了（值是原因）；被用户关掉之后为 null。 */
    val runtimeExit: StateFlow<String?> = _runtimeExit.asStateFlow()

    private val indexes = HashMap<String, SessionsIndex>()
    private val summaries = HashMap<String, List<JsonObject>>()
    private val lastIndexAttempt = HashMap<String, Long>()
    private var runtimeExitJob: Job? = null

    /** 会话快照到了之后，用它初始化用户还没改过的选择。 */
    private var selectionTouched = false
    private var modeTouched = false

    private var draftJob: Job? = null
    private var draftGeneration = 0L
    private var draftSession: ConversationSession? = null
    private var draftPromoted = false

    /** 服务端是否支持「计划模式」作为独立开关（握手能力里的 independentPlanState）。 */
    val supportsIndependentPlan: Boolean get() = services?.capabilities?.bool("independentPlanState") == true

    /** 模型目录里有没有任何一个可用模型。没有的话智能体起不来。 */
    val hasUsableModel: Boolean get() = _modelView.value?.objects("providers")?.any { it.arr("models").size > 0 } == true

    /** 当前连接上的服务封装；没连上时为 null。界面层的加载器（ComposerCatalog）通过它调服务。 */
    val activeServices: ZCodeServices? get() = services

    init {
        scope.launch {
            connection.state.collect { state ->
                if (state is ZCodeConnection.State.Connected) {
                    initialize(state.client)
                } else {
                    services = null
                    _ready.value = false
                    _initError.value = null
                }
            }
        }
    }

    private suspend fun initialize(client: RpcClient) {
        val myGeneration = ++generation
        // 服务封装和握手每条连接只做一次：后面步骤失败重试时沿用同一个客户端身份。
        val version = (engine.state.value as? EngineState.Ready)?.version?.takeIf { it.isNotBlank() } ?: "4.0.0"
        val s = ZCodeServices(client, version)
        while (generation == myGeneration && connection.client === client) {
            try {
                s.handshake()
                _newTaskTarget.value = resolveNewTaskTarget(s)
                _initError.value = null
                services = s
                _ready.value = true
                refreshTasks()
                listenToBroadcast(myGeneration)
                listenToRuntimeExit(s, myGeneration)
                refreshModelView()
                listenToModelEvents(s, myGeneration)
                when (val view = _view.value) {
                    // 重新连接之后，打开着的会话要在新连接上重新订阅；草稿会话已经不在了，重新预热一个。
                    is View.Task -> _session.value?.let { reopen(it, view) }
                    View.NewTask -> startNewTask()
                }
                // 「有人在看」的标记也在新连接上重报一次（服务端那边可能什么都没记）。
                reapplyWatch()
                return
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "initialization failed; retrying in 2 s", error)
                _initError.value = error.message ?: error.toString()
                delay(2_000)
            }
        }
    }

    /**
     * 连上服务端后确定新建任务的目标（项目列表也在这里先读出来一份，输入框上的项目菜单要用）。
     *
     * 默认项目是「主目录就是对话工作区」的那个项目；没有就新建一个——包括被用户删掉的情况
     * （桌面端的对话工作区删不掉，这里删了下次启动再建一个；旧的那个仍在「已删除项目」里可恢复）。
     * 新建走 `saveProject({ roots, name })`，这个模式下不能带 `reuseExistingRoot`（见类注释）。
     * 上次在新建任务页选的项目还在就沿用，不在了就回到默认项目。
     */
    private suspend fun resolveNewTaskTarget(s: ZCodeServices): Target {
        val conversationWorkspace = s.ensureConversationWorkspace().str("path")?.takeIf { it.isNotBlank() } ?: fallbackWorkspace
        val projects = s.readTree().objects("projects").filter { !it.bool("deleted", false) }.sortedBy { it.long("position") ?: 0 }.toMutableList()
        val defaultProject = projects.firstOrNull { projectRootPath(it) == conversationWorkspace }
            ?: s.saveProject(listOf(conversationWorkspace), name = DEFAULT_PROJECT_NAME).also { projects.add(0, it) }
        _projects.value = projects
        val fallback = Target(projectRootPath(defaultProject) ?: conversationWorkspace, defaultProject.str("id"))
        defaultTarget = fallback
        val chosen = projects.firstOrNull { it.str("id") == _newTaskTarget.value.projectId }
        return chosen?.let { Target(projectRootPath(it) ?: fallback.workspacePath, it.str("id")) } ?: fallback
    }

    /** 新任务继承当前任务所在的项目（上游 startNewTaskFromActiveWorkspace）。不在任务里，或项目已经不在了，就用默认的。 */
    private fun targetForNewTask(): Target {
        val currentTask = (_view.value as? View.Task)?.sessionId
        val projectId = _tasks.value.firstOrNull { it.str("taskId") == currentTask }?.str("projectId") ?: return defaultTarget
        val project = _projects.value.firstOrNull { it.str("id") == projectId } ?: return defaultTarget
        return Target(projectRootPath(project) ?: return defaultTarget, projectId)
    }

    /**
     * 新建一个项目（用户在侧栏点「+ 新建工作区」）。目录一定在 App 自己的目录下，而且已经建好了（`data/WorkspaceCreator.kt`）。
     * 这里只走 `saveProject({ roots, name })`——独立服务器模式下的规矩（见类注释）。
     */
    suspend fun createProject(path: String, name: String): JsonObject? {
        val s = services ?: return null
        val saved = runCatching { s.saveProject(listOf(path), name = name) }
            .onFailure { Log.w(TAG, "createProject failed", it) }
            .getOrNull() ?: return null
        _projects.value = (_projects.value.filter { it.str("id") != saved.str("id") } + saved).sortedBy { it.long("position") ?: 0 }
        refreshTasks()
        return saved
    }

    /** 切到「新建任务」的页面，项目选成给的这个（新建工作区之后用）。输入框里的草稿不保留。 */
    fun newTaskIn(projectId: String) {
        val project = _projects.value.firstOrNull { it.str("id") == projectId } ?: return
        _newTaskTarget.value = Target(projectRootPath(project) ?: return, projectId)
        releaseCurrent()
        startNewTask()
    }

    /** 在新建任务的页面上换一个项目：之后的新任务建在这个项目里（上游 createProjectTask({ projectId })）。输入框里的草稿留着。 */
    fun selectNewTaskProject(projectId: String) {
        val project = _projects.value.firstOrNull { it.str("id") == projectId } ?: return
        val target = Target(projectRootPath(project) ?: return, projectId)
        if (_newTaskTarget.value == target) return
        _newTaskTarget.value = target
        if (_view.value == View.NewTask) startNewTask()
    }

    // ── 工作区事件 ──────────────────────────────────────────────────────────

    /** 订阅一个工作区的变化事件；已经是这个工作区就不重复订阅。 */
    private fun listenToWorkspaceEvents(workspacePath: String, myGeneration: Int) {
        val s = services ?: return
        if (eventsJob?.isActive == true && eventsWorkspace == workspacePath) return
        eventsWorkspace = workspacePath
        eventsJob?.cancel()
        eventsJob = scope.launch {
            s.workspaceEvents(workspacePath).collect { event ->
                if (generation != myGeneration) return@collect
                when (event.str("type")) {
                    "workspace_task_list_changed" -> {
                        // 后台跑完了（成功或出错）：用户没在看这个任务的话标成未读。
                        val meta = event.sub("taskMeta")
                        val taskId = meta?.str("taskId")
                        if (event.str("unreadSignal") == "background_terminal" && taskId != null && meta.str("status") in setOf("completed", "error") &&
                            (_view.value as? View.Task)?.sessionId != taskId
                        ) {
                            markUnread(taskId, meta.str("workspacePath") ?: workspacePath)
                        }
                        refreshTasks()
                    }

                    "workspace_slash_commands_update" -> _slashCommands.update { it + (workspacePath to event.objects("commands")) }
                }
            }
        }
    }

    /** 项目或任务的组织关系变了（任何工作区的）都要刷新左侧栏。 */
    private fun listenToBroadcast(myGeneration: Int) {
        val s = services ?: return
        broadcastJob?.cancel()
        broadcastJob = scope.launch {
            s.broadcastMessages().collect { message ->
                if (generation == myGeneration && message.str("channel") == "state:projects") refreshTasks()
            }
        }
    }

    private fun listenToRuntimeExit(s: ZCodeServices, myGeneration: Int) {
        runtimeExitJob?.cancel()
        runtimeExitJob = scope.launch {
            s.runtimeExited().collect { payload ->
                if (generation == myGeneration) _runtimeExit.value = (payload as? JsonObject)?.str("cause") ?: ""
            }
        }
    }

    fun dismissRuntimeExit() {
        _runtimeExit.value = null
    }

    /**
     * 给有任务的工作区各订阅一份实时状态。上游用的是 `existing-only`：智能体没起来的工作区订阅会失败，
     * 那就等它起来（用户发了消息、任务有了活动）之后再订，这里隔一段时间重试一次。
     */
    private fun ensureTaskActivity() {
        val s = services ?: return
        val workspaces = (_tasks.value.mapNotNull { it.str("workspacePath") } + listOfNotNull(_session.value?.workspacePath, _newTaskTarget.value.workspacePath)).distinct()
        val now = System.currentTimeMillis()
        for (workspace in workspaces) {
            val index = indexes[workspace]
            if (index == null) {
                val created = SessionsIndex(workspace, scope)
                indexes[workspace] = created
                scope.launch {
                    created.status.collect { status ->
                        summaries[workspace] = (status as? SessionsIndex.Status.Ready)?.sessions.orEmpty()
                        publishActivity()
                    }
                }
                created.start(s)
            } else if (!index.isReady && index.status.value !is SessionsIndex.Status.Loading) {
                if (now - (lastIndexAttempt[workspace] ?: 0) < INDEX_RETRY_INTERVAL) continue
                index.start(s)
            }
            lastIndexAttempt[workspace] = now
        }
        publishActivity()
    }

    private fun publishActivity() {
        _activity.value = summaries.values.flatten().associateBy { it.str("sessionId").orEmpty() }
    }

    /** 会话开始运行、结束运行都会走到这里：刷新列表，也给还没订上的工作区再订一次。 */
    private fun onSessionActivity() {
        refreshTasks()
        ensureTaskActivity()
    }

    /** 读一个工作区的斜杠命令目录（官方界面进入工作区时读的那份）。 */
    private fun refreshSlashCommands(workspacePath: String, myGeneration: Int) {
        val s = services ?: return
        scope.launch {
            runCatching { s.readWorkspacePresentation(workspacePath) }
                .onSuccess { presentation -> if (generation == myGeneration) _slashCommands.update { it + (workspacePath to presentation.objects("slashCommands")) } }
                .onFailure { Log.w(TAG, "readWorkspacePresentation failed", it) }
        }
    }

    fun slashCommandsFor(workspacePath: String): List<JsonObject> = _slashCommands.value[workspacePath] ?: emptyList()

    /** 界面自己产生的一条提示（比如附件读不出来），走和服务端提示同一个出口。 */
    fun notify(notice: Notice) {
        _notices.tryEmit(notice)
    }

    // ── 模型与模式 ──────────────────────────────────────────────────────────

    fun refreshModelView() {
        val s = services ?: return
        scope.launch {
            runCatching { s.modelSelectionView() }
                .onSuccess { _modelView.value = it }
                .onFailure { Log.w(TAG, "model-selection getView failed", it) }
        }
    }

    private fun listenToModelEvents(s: ZCodeServices, myGeneration: Int) {
        modelEventsJob?.cancel()
        modelEventsJob = scope.launch {
            s.modelSelectionChanges().collect { if (generation == myGeneration) refreshModelView() }
        }
    }

    /**
     * 在输入框里选了模型或推理强度。新建任务页上只记下来，随首条消息发出；
     * 已打开的会话里先发切换命令，服务端收下了才改输入框的显示（上游 handleSelectModel）。
     */
    fun selectModel(providerId: String, modelId: String, thought: String) {
        val selection = jsonObj("providerId" to providerId, "modelId" to modelId, "options" to jsonObj("reasoningLevel" to thought))
        selectionTouched = true
        val session = _session.value
        if (_view.value == View.NewTask || session == null) {
            _config.update { it.copy(selection = selection) }
            return
        }
        scope.launch {
            val revision = session.model.value?.revision ?: return@launch
            when (val outcome = session.switchModelConfig(providerId, modelId, thought, revision)) {
                is CommandOutcome.Accepted -> if (_session.value === session) _config.update { it.copy(selection = selection) }
                is CommandOutcome.Rejected -> _notices.emit(Notice.Message(outcome.userMessage))
                is CommandOutcome.Failed -> _notices.emit(Notice.SwitchFailed)
            }
        }
    }

    /**
     * 在输入框里切换协作模式或计划开关。只改下一次提交的意图，不向服务端发命令：
     * 模式和模型一样是随消息一起提交的（上游 V4ComposerModeControls）。
     */
    fun selectMode(mode: String, planEnabled: Boolean) {
        modeTouched = true
        _config.update { it.copy(mode = mode, planEnabled = planEnabled) }
    }

    // ── 会话 ────────────────────────────────────────────────────────────────

    /** 点通知要打开的任务：列表还没加载出来时先挂起，等 readTree 成功后再试，不再静默丢掉。 */
    private var pendingOpenTaskId: String? = null
    private var pendingOpenAttempts = 0

    /** 点通知进来时只知道任务 ID：找出它的工作区和项目再打开；初次及三次重刷后仍不存在就明确提示。 */
    fun openTaskById(taskId: String) {
        val task = _tasks.value.firstOrNull { it.str("taskId") == taskId }
        if (task == null) {
            if (pendingOpenTaskId != taskId) pendingOpenAttempts = 0
            pendingOpenTaskId = taskId
            // refreshTasks() 每次成功只在下方计数分支再调一次；达到上限后清 pending，不会无限刷新。
            refreshTasks()
            return
        }
        pendingOpenTaskId = null
        pendingOpenAttempts = 0
        openTask(taskId, task.str("workspacePath").orEmpty(), task.str("projectId"))
    }

    /** 打开一个已有任务。 */
    fun openTask(taskId: String, workspacePath: String, projectId: String?) {
        if ((_view.value as? View.Task)?.sessionId == taskId) return
        releaseCurrent()
        val session = ConversationSession(taskId, workspacePath, projectId, scope, ::onSessionActivity)
        bind(session, View.Task(taskId))
        _tasks.value.firstOrNull { it.str("taskId") == taskId }?.let(::markRead)
        services?.let { session.start(it) }
    }

    /**
     * 打开一个任务就算看过了：清掉它的未读标记。先把蓝点去掉，再把「打开那一刻看到的 unreadAt」带给服务端——
     * 只有未读标记还是那一个才清，打开之后才到达的新未读不会被一起清掉。
     */
    private fun markRead(task: JsonObject) {
        val unreadAt = task.long("unreadAt") ?: return
        val s = services ?: return
        val workspace = task.str("workspacePath") ?: return
        val taskId = task.str("taskId") ?: return
        _tasks.update { list -> list.map { if (it.str("taskId") == taskId) JsonObject(it - "unreadAt") else it } }
        scope.launch {
            runCatching { s.setTaskUnread(workspace, taskId, unread = false, expectedUnreadAt = unreadAt) }
                .onFailure { Log.w(TAG, "mark read failed", it) }
        }
    }

    /** 标记为未读（任务菜单里的一项）。 */
    fun markUnread(taskId: String, workspacePath: String? = null) {
        val s = services ?: return
        val workspace = workspacePath ?: _tasks.value.firstOrNull { it.str("taskId") == taskId }?.str("workspacePath") ?: return
        scope.launch {
            runCatching { s.setTaskUnread(workspace, taskId, unread = true) }
                .onSuccess { refreshTasks() }
                .onFailure { Log.w(TAG, "mark unread failed", it) }
        }
    }

    /** 重启任务的后台进程（任务菜单里的「重启任务」）。 */
    fun restartTask(taskId: String) {
        val s = services ?: return
        val workspace = _tasks.value.firstOrNull { it.str("taskId") == taskId }?.str("workspacePath") ?: _newTaskTarget.value.workspacePath
        scope.launch {
            runCatching { s.restartSessionRuntime(workspace, taskId) }
                .onFailure { error -> _notices.emit(Notice.Message(error.message ?: StringsSettings.APP_RESTART_FAILED)) }
        }
    }

    /** 回到「新建任务」的页面。会话在后台预热，真正成为任务要等第一条消息发出。 */
    fun newTask() {
        if (_view.value == View.NewTask) return
        _newTaskTarget.value = targetForNewTask()
        releaseCurrent()
        startNewTask()
    }

    /** 重新连接之后，把打开着的会话在新连接上重新订阅。 */
    private fun reopen(session: ConversationSession, view: View) {
        bind(session, view)
        services?.let { session.start(it) }
    }

    /** 把输入框绑定到一个会话：显示它的配置，收它的提示，订阅它所在工作区的事件。 */
    private fun bind(session: ConversationSession, view: View) {
        _session.value = session
        _view.value = view
        selectionTouched = false
        modeTouched = false
        _config.value = SubmissionConfig(selection = null, mode = MODE_BUILD, planEnabled = false)
        sessionErrorsJob?.cancel()
        sessionErrorsJob = scope.launch { session.errors.collect { _notices.emit(Notice.Message(it)) } }
        syncWatch()
        listenToWorkspaceEvents(session.workspacePath, generation)
        refreshSlashCommands(session.workspacePath, generation)
        configJob?.cancel()
        configJob = scope.launch {
            val model = checkNotNull(session.model.first { it != null })
            if (_session.value !== session) return@launch
            // 快照里的配置是服务端给这个会话定的；用户在这期间已经改过的部分不覆盖。
            val selection = model.rawState.sub("config")?.get("modelSelection") as? JsonObject
            _config.value = SubmissionConfig(
                selection = if (selectionTouched) _config.value.selection else selection,
                mode = if (modeTouched) _config.value.mode else if (model.mode == MODE_PLAN) MODE_BUILD else model.mode,
                planEnabled = if (modeTouched) _config.value.planEnabled else model.planEnabled || model.mode == MODE_PLAN,
            )
        }
    }

    /** 离开当前内容之前：退订会话；如果是个从没发过消息的草稿会话，把它删掉。 */
    private fun releaseCurrent() {
        draftGeneration++
        draftJob?.cancel()
        draftJob = null
        configJob?.cancel()
        val current = _session.value ?: return
        _session.value = null
        syncWatch()
        val isUnusedDraft = current === draftSession && !draftPromoted
        current.close()
        if (isUnusedDraft) scope.launch { current.dispatch("deleteSession", jsonObj()) }
    }

    // ── 有人在看（1.6.5）──────────────────────────────────────────────────────

    /**
     * 现在正被看着的工作区（App 在前台、界面开着这个任务）。告诉服务端之后，那个工作区的智能体进程到空闲回收的点
     * 不会回收（页面停久了再发消息也不会报 proto.sessionNotFound）；退到后台或者换了任务就说没人看了，照常回收。
     *
     * 为什么要这个：1.6.1 的空闲回收只数在飞的请求（见 patch 0003），界面开着看一个任务不产生请求，所以停久了
     * 照样被收掉。用户 2026-12-11 的要求是「后台那些还是现在这样，但是前台是不是可以调整一下」。
     */
    private var watchedWorkspace: String? = null
    private var foreground = true

    /** 界面进前台 / 退后台时调用（MainActivity 的 onStart / onStop）。 */
    fun setForeground(value: Boolean) {
        if (foreground == value) return
        foreground = value
        syncWatch()
    }

    /** 重新连上之后要把标记在新连接上再报一次（服务端可能连的是新进程，什么都没记）。 */
    private fun reapplyWatch() {
        watchedWorkspace = null
        syncWatch()
    }

    private fun syncWatch() {
        // 只有「任务页 + 真的打开着一个任务」才算有人在看；新建任务页的草稿会话没有后台，不用管。
        val desired = if (foreground && _view.value is View.Task) _session.value?.workspacePath else null
        if (desired == watchedWorkspace) return
        val previous = watchedWorkspace
        watchedWorkspace = desired
        val s = services ?: return
        scope.launch {
            // 失败不打扰用户：这只是省一次回收，报不出来就算了（老服务端本来就没有这个方法）。
            if (previous != null) runCatching { s.setWorkspaceWatch(previous, false) }
                .onFailure { Log.w(TAG, "setWorkspaceWatch(false) $previous failed", it) }
            if (desired != null) runCatching { s.setWorkspaceWatch(desired, true) }
                .onFailure { Log.w(TAG, "setWorkspaceWatch(true) $desired failed", it) }
        }
    }

    private fun startNewTask() {
        releaseCurrent()
        _view.value = View.NewTask
        _config.value = SubmissionConfig(selection = null, mode = MODE_BUILD, planEnabled = false)
        selectionTouched = false
        modeTouched = false
        if (services == null) return
        val target = _newTaskTarget.value
        listenToWorkspaceEvents(target.workspacePath, generation)
        refreshSlashCommands(target.workspacePath, generation)
        val myDraft = ++draftGeneration
        draftJob = scope.launch { prewarmDraft(target, myDraft) }
    }

    /**
     * 新建任务页上那个还没发过消息的草稿会话，换成新建的一个（用户已经选好的模型、模式不动）。
     * 插件装了、卸了、启停了之后用：会话是在那时候建的，里面能用的插件、技能是旧的（上游 invalidateDraftRuntime）。
     * 不在新建任务页上、或者这个会话已经发过消息了，就什么都不做。
     */
    fun rebuildPristineDraft() {
        val current = _session.value ?: return
        if (_view.value != View.NewTask || current !== draftSession || draftPromoted) return
        val myDraft = ++draftGeneration
        draftJob?.cancel()
        configJob?.cancel()
        _session.value = null
        current.close()
        scope.launch { current.dispatch("deleteSession", jsonObj()) }
        if (services == null) return
        draftJob = scope.launch { prewarmDraft(_newTaskTarget.value, myDraft) }
    }

    /**
     * 建一个空的草稿会话。没有任何可用模型时不建（智能体起不来，这时界面提示去配置模型）。
     * 建失败了按上游的节奏有界重试；还不行就停，等发消息时再建。
     */
    private suspend fun prewarmDraft(target: Target, myDraft: Long) {
        // 模型目录还没读到时先等它，免得把「还不知道有没有模型」当成「没有模型」。
        if (_modelView.value == null) withTimeoutOrNull(MODEL_VIEW_TIMEOUT) { _modelView.first { it != null } }
        if (myDraft != draftGeneration || !hasUsableModel) return
        var attempt = 0
        while (true) {
            val created = createDraftSession(target)
            // 等回执的这段时间里用户已经离开了新建任务页：会话建出来了就当场删掉，不留垃圾。
            if (myDraft != draftGeneration) {
                created?.let { (s, id) ->
                    // 只删这一次预热建出来的旧草稿 id（绝不碰 draftSession/新草稿）；NonCancellable + 5s 超时，
                    // 超时/断连/取消只记日志不重试，RpcClient.call 的 finally 会摘掉本地 pending，迟到响应被忽略。
                    deleteStaleDraftWithTimeout(
                        staleSessionId = id,
                        timeoutMs = DRAFT_COMPENSATION_TIMEOUT_MS,
                        sendDelete = { staleId ->
                            s.sendCommand(target.workspacePath, s.envelope("deleteSession", jsonObj(), staleId), target.projectId)
                        },
                    )
                }
                return
            }
            if (created != null) {
                val (s, id) = created
                val session = ConversationSession(id, target.workspacePath, target.projectId, scope, ::onSessionActivity)
                draftSession = session
                draftPromoted = false
                bind(session, View.NewTask)
                session.start(s)
                return
            }
            if (attempt >= PREWARM_RETRY_DELAYS.lastIndex) return
            delay(PREWARM_RETRY_DELAYS[attempt++])
        }
    }

    /** 发建会话的命令，等回执。这一段不响应取消：命令一旦发出去就必须看到结果，不然建出来的会话没人收拾。 */
    private suspend fun createDraftSession(target: Target): Pair<ZCodeServices, String>? = withContext(NonCancellable) {
        val s = services ?: return@withContext null
        try {
            val ack = s.sendCommand(target.workspacePath, s.envelope("createSession", jsonObj("workspaceId" to target.workspacePath), sessionId = null), target.projectId)
            val id = ack.sub("result")?.str("sessionId")?.takeIf { it.isNotEmpty() }
            if (ack.str("status") !in ACCEPTED_STATUSES || id == null) {
                Log.w(TAG, "draft createSession → ${ack.str("status")}: ${ack.str("reasonCode")}")
                null
            } else {
                s to id
            }
        } catch (error: Exception) {
            Log.w(TAG, "draft createSession failed", error)
            null
        }
    }

    /** 草稿会话还没建好时等它；没在建就开始建。 */
    private suspend fun awaitDraftSession(): ConversationSession? {
        if (draftSession != null && _session.value === draftSession) return draftSession
        if (draftJob?.isActive != true) {
            val target = _newTaskTarget.value
            val myDraft = ++draftGeneration
            draftJob = scope.launch { prewarmDraft(target, myDraft) }
        }
        withTimeoutOrNull(DRAFT_TIMEOUT) { draftJob?.join() }
        return draftSession?.takeIf { _session.value === it }
    }

    // ── 发送 ────────────────────────────────────────────────────────────────

    /**
     * 界面用它提交，结果经 [onDone] 回来（主线程）。提交跑在数据层的作用域里，不挂在输入框那一屏上：
     * 以前它挂在界面的协程里，一次提交要是卡住，要等到输入框离开屏幕、协程被取消才收场。
     * 结果里「没发出去」的那几种都带着一条给用户看的提示，界面要显示出来，不要悄悄吞掉。
     */
    fun launchSubmit(submission: Submission, onDone: (SubmitResult) -> Unit) {
        scope.launch { onDone(submit(submission)) }
    }

    /**
     * 提交一条消息，流程照上游（ConversationComposer.submit → SessionPane.dispatchSendTextAfterConfig）：
     * 确认有可用模型 → 会话就绪 → 队列停着消息时先要用户的选择 → 正文是界面自己消费的命令就走命令分发，
     * 否则作为普通消息发出。没发出去时草稿留在输入框里。
     */
    suspend fun submit(submission: Submission): SubmitResult {
        if (!_submitting.compareAndSet(false, true)) return SubmitResult.Blocked(null)
        try {
            val s = services ?: return SubmitResult.Blocked(null)
            val modelView = _modelView.value ?: runCatching { s.modelSelectionView() }.getOrNull()?.also { _modelView.value = it }
            if (modelView == null || modelView.objects("providers").none { it.arr("models").size > 0 }) return SubmitResult.Blocked(Notice.NoUsableModel)

            val text = submission.text.trim()
            val slash = VisibleSlashCommands.parse(text, submission.attachments.size)
            val config = _config.value
            val goalCommand = slash is VisibleSlashCommand.SendGoal || slash is VisibleSlashCommand.ResumeGoal ||
                slash is VisibleSlashCommand.EmptyGoal || slash is VisibleSlashCommand.UnsupportedGoal
            // 计划模式下不能创建、更新或恢复目标。
            if (config.planEnabled && goalCommand) return SubmitResult.Blocked(Notice.GoalInPlan)

            val session = _session.value ?: awaitDraftSession() ?: return SubmitResult.Blocked(Notice.SessionNotReady)
            try {
                withTimeout(SUBSCRIBE_TIMEOUT) { session.awaitSubscribed() }
            } catch (timeout: TimeoutCancellationException) {
                // 等订阅就绪超时**不是**「这次提交被取消」。它同样是 `CancellationException` 的子类，以前原样抛出去，
                // 界面的 onDone 永远收不到结果：没提示、草稿还在，用户看到的就是「按了没反应」（2026-12-11 查明）。
                // 按「没发出去」处理，并说清原因。
                Log.w(TAG, "the session did not become ready within $SUBSCRIBE_TIMEOUT ms")
                return SubmitResult.Blocked(Notice.Message(StringsSettings.APP_SESSION_NOT_READY.replace("{seconds}", (SUBSCRIBE_TIMEOUT / 1000).toString())))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Log.w(TAG, "the session is not ready", error)
                return SubmitResult.Blocked(Notice.SessionNotReady)
            }

            val isTask = _view.value is View.Task
            val heldQueueDisposition = submission.heldQueueDisposition
            val heldItemIds = submission.expectedHeldQueueItemIds
            val queueHeld = session.model.value?.inputRouting == "choice"
            if (queueHeld && heldQueueDisposition == null && (slash == null || slash is VisibleSlashCommand.SendGoal)) return SubmitResult.NeedsQueueChoice

            // 新建任务页上只有目标相关的命令由界面消费；压缩上下文在那里就是一条普通消息。
            val consumed = when {
                slash == null -> null
                isTask -> slash
                goalCommand -> slash
                else -> null
            }
            val outcome = if (consumed != null) {
                session.dispatchSlashCommand(consumed, config, supportsIndependentPlan, heldQueueDisposition, heldItemIds)
            } else {
                sendTextWithRecovery(session, text, submission, config)
            }
            return when (outcome) {
                is CommandOutcome.Accepted -> {
                    promoteDraft(session)
                    SubmitResult.Sent
                }

                // 等用户做选择的这段时间里队列变了：带着最新的队列再问一遍。
                is CommandOutcome.Rejected ->
                    if (outcome.reasonCode == "guard.heldQueueConfirmationStale") SubmitResult.NeedsQueueChoice else SubmitResult.Blocked(Notice.Message(outcome.userMessage))

                is CommandOutcome.Failed -> SubmitResult.Blocked(Notice.Message(outcome.message))
            }
        } finally {
            _submitting.value = false
        }
    }

    /**
     * 发一条消息；如果服务端说「找不到这个会话」（`proto.sessionNotFound`），先把会话重新拉起来再发一次。
     *
     * 什么时候会这样：页面停久了、App 在后台待久了，那个任务的后台进程已经被空闲回收（1.6.1 的 30 分钟规则，
     * 界面开着看并不产生请求）。界面手里的订阅还是「成功过」的状态，发出去的命令到服务端就找不到会话了——
     * 用户看到的是「页面不动了、发消息报 Session not found」（2026-12-11 用户反馈）。
     *
     * 为什么可以重发：被拒（`rejected`）意味着服务端**没有执行**这条命令（会话不在宿主注册表里，那条命令连队都没进），
     * 所以重新订阅、把任务拉起来之后，用一条新命令再发一次是安全的（命令 ID 每次新生成，不影响别的命令去重）。
     * 只对「找不到会话」这一种原因这么做；超时那种不重试（它可能已经生效了，见 ConversationSession.dispatch）。
     */
    private suspend fun sendTextWithRecovery(
        session: ConversationSession,
        text: String,
        submission: Submission,
        config: SubmissionConfig?,
    ): CommandOutcome = sendWithSessionRecovery(
        subscribeTimeoutMs = SUBSCRIBE_TIMEOUT,
        send = {
            session.sendText(
                text, submission.attachments, config, supportsIndependentPlan,
                submission.requestedDelivery, submission.heldQueueDisposition, submission.expectedHeldQueueItemIds,
            )
        },
        resubscribe = { session.resubscribe() },
        awaitSubscribed = { session.awaitSubscribed() },
        log = { message, error -> if (error == null) Log.w(TAG, message) else Log.w(TAG, message, error) },
    )

    /** 草稿会话收到了第一条消息，从此它是一个任务。 */
    private fun promoteDraft(session: ConversationSession) {
        if (_view.value != View.NewTask || session !== draftSession || draftPromoted) return
        draftPromoted = true
        _view.value = View.Task(session.sessionId)
        syncWatch()
        refreshTasks()
    }

    // ── 任务列表 ────────────────────────────────────────────────────────────

    /** 重新读取项目树（项目和全部任务）。 */
    fun refreshTasks() {
        val s = services ?: return
        scope.launch {
            runCatching { s.readTree() }
                .onSuccess { tree ->
                    _projects.value = tree.objects("projects").filter { !it.bool("deleted", false) }.sortedBy { it.long("position") ?: 0 }
                    _tasks.value = tree.objects("tasks")
                    pendingOpenTaskId?.let { pending ->
                        if (pendingOpenAttempts >= 3) {
                            Log.w(TAG, "notification task not found after retries: $pending")
                            _notices.tryEmit(Notice.Message(StringsSettings.NOTIFICATION_TASK_NOT_FOUND))
                            pendingOpenTaskId = null
                            pendingOpenAttempts = 0
                        } else {
                            pendingOpenAttempts++
                            openTaskById(pending)
                        }
                    }
                    ensureTaskActivity()
                }
                .onFailure { Log.w(TAG, "readTree failed", it) }
        }
    }

    // ── 任务操作 ────────────────────────────────────────────────────────────

    fun renameTask(taskId: String, title: String) = updateTask(taskId) { s, workspace -> s.renameTask(workspace, taskId, title) }

    fun setTaskPinned(taskId: String, pinned: Boolean) = updateTask(taskId) { s, workspace -> s.setTaskPinned(workspace, taskId, pinned) }

    fun archiveTask(taskId: String) = updateTask(taskId) { s, workspace -> s.archiveTask(workspace, taskId) }

    fun unarchiveTask(taskId: String) = updateTask(taskId) { s, workspace -> s.unarchiveTask(workspace, taskId) }

    fun deleteTask(taskId: String) {
        updateTask(taskId) { s, workspace -> s.deleteTask(workspace, taskId) }
        if ((_view.value as? View.Task)?.sessionId == taskId) newTask()
    }

    private fun updateTask(taskId: String, action: suspend (ZCodeServices, String) -> Unit) {
        val s = services ?: return
        val workspace = _tasks.value.firstOrNull { it.str("taskId") == taskId }?.str("workspacePath") ?: _newTaskTarget.value.workspacePath
        scope.launch {
            runCatching { action(s, workspace) }
                .onSuccess { refreshTasks() }
                .onFailure { error ->
                    Log.w(TAG, "task update failed", error)
                    _notices.emit(Notice.Message(error.message ?: StringsSettings.APP_ACTION_FAILED))
                }
        }
    }

    /** 添加项目（「打开文件夹」）。这个目录已经属于一个未删除的项目就不再建第二个（服务端在这个模式下不允许 `reuseExistingRoot`，查重由我们做）。 */
    fun addProject(path: String) {
        val s = services ?: return
        scope.launch {
            runCatching {
                _projects.value.firstOrNull { projectRootPath(it) == path }
                    ?: s.saveProject(listOf(path))
            }
                .onSuccess { refreshTasks() }
                .onFailure { error ->
                    Log.w(TAG, "addProject failed", error)
                    _notices.emit(Notice.Message(error.message ?: StringsSettings.APP_ADD_PROJECT_FAILED))
                }
        }
    }

    companion object {
        private const val TAG = "AppStore"

        /** 协作模式的三个权限档位（ZCode 的 ZCODE_AGENT_MODE_OPTIONS）。计划模式是独立的开关。 */
        const val MODE_BUILD = "build"
        const val MODE_GUARDED = "guarded"
        const val MODE_YOLO = "yolo"
        const val MODE_PLAN = "plan"

        /** 历史兼容的档位：新界面里已不提供，但旧会话回显时仍可能出现。 */
        const val MODE_EDIT = "edit"

        /** 给对话工作区配的项目叫这个名字（上游把 `~/.zcode/workspace/default` 称作「默认工作区」）。 */
        private const val DEFAULT_PROJECT_NAME = "默认工作区"

        private val ACCEPTED_STATUSES = setOf("accepted", "noop", "duplicate")

        /** 草稿会话建失败后的重试间隔（上游 PREWARM_RETRY_DELAYS_MS）。 */
        private val PREWARM_RETRY_DELAYS = longArrayOf(500, 1_000, 2_000)
        private const val MODEL_VIEW_TIMEOUT = 10_000L
        private const val DRAFT_TIMEOUT = 20_000L
        internal const val DRAFT_COMPENSATION_TIMEOUT_MS = 5_000L
        private const val SUBSCRIBE_TIMEOUT = 15_000L
        private const val INDEX_RETRY_INTERVAL = 3_000L

    }
}

/**
 * 发一条消息；服务端说「找不到这个会话」（`proto.sessionNotFound`）时，先把会话重新拉起来再发一次。
 * 抽出来是为了能单测（[AppStore.sendTextWithRecovery] 只负责把真实的会话接进来）。
 *
 * 什么时候会这样：页面停久了、App 在后台待久了，那个任务的后台进程已经被空闲回收（1.6.1 的 30 分钟规则，
 * 界面开着看并不产生请求）。界面手里的订阅还是「成功过」的状态，发出去的命令到服务端就找不到会话了——
 * 用户看到的是「页面不动了、发消息报 Session not found」（2026-12-11 用户反馈）。
 *
 * 为什么可以重发：被拒（`rejected`）意味着服务端**没有执行**这条命令（会话不在宿主注册表里，那条命令连队都没进），
 * 所以重新订阅、把任务拉起来之后，再发一次是安全的（命令 ID 每次新生成，不影响别的命令去重）。
 * 只对「找不到会话」这一种原因这么做；超时那种不重试（它可能已经生效了，见 [ConversationSession.dispatch]）。
 */
internal suspend fun sendWithSessionRecovery(
    subscribeTimeoutMs: Long,
    send: suspend () -> CommandOutcome,
    resubscribe: suspend () -> Unit,
    awaitSubscribed: suspend () -> Unit,
    log: (String, Throwable?) -> Unit,
): CommandOutcome {
    val first = send()
    if (first !is CommandOutcome.Rejected || first.reasonCode != SESSION_GONE) return first
    log("the session is gone (likely reclaimed while idle); resubscribing and sending again", null)
    try {
        resubscribe()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        // 重新订阅本身就没成（比如连接这时候断了）：不能让它冒出去把这次提交弄崩，按「没发出去」说清楚。
        log("resubscribing after the session was gone failed", error)
        return CommandOutcome.Failed(GONE_MESSAGE)
    }
    val ready = try {
        withTimeout(subscribeTimeoutMs) { awaitSubscribed() }
        true
    } catch (timeout: TimeoutCancellationException) {
        log("resubscribing after the session was gone timed out", timeout)
        false
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        log("resubscribing after the session was gone failed", error)
        false
    }
    if (!ready) return CommandOutcome.Failed(GONE_MESSAGE)
    return send()
}

/** 会话被回收、重新连也没成功时给用户看的话（说清怎么办，不让他反复按）。文案在 ui/StringsSettings，按当前界面语言取。 */
internal val GONE_MESSAGE: String get() = StringsSettings.APP_SESSION_GONE

/** 服务端「找不到这个会话」的稳定原因码（见上游 command-inbox 的 decide）。 */
internal const val SESSION_GONE = "proto.sessionNotFound"

/**
 * 预热草稿的补偿删除（P0-9）：在 [NonCancellable] 里给最多 [timeoutMs]，最多调用一次 [sendDelete]。
 * 超时、外部/内部 CancellationException、RPC/普通异常、业务拒绝 ACK 都只记日志、不重试、不向外抛；
 * [sendDelete] 被取消或结束时，RpcClient.call 的 finally 会清理本地 pending 记录，迟到响应按未知 id 丢弃。
 * 日志本身用 runCatching 包住，JVM 测试里 Log 桩抛错也不会反杀清理协程。
 */
internal suspend fun deleteStaleDraftWithTimeout(
    staleSessionId: String,
    timeoutMs: Long = AppStore.DRAFT_COMPENSATION_TIMEOUT_MS,
    sendDelete: suspend (String) -> JsonObject,
    log: (String, Throwable?) -> Unit = { message, error ->
        runCatching { if (error != null) Log.w("AppStore", message, error) else Log.w("AppStore", message) }
    },
) {
    val safeLog: (String, Throwable?) -> Unit = { message, error -> runCatching { log(message, error) } }
    withContext(NonCancellable) {
        try {
            val ack = withTimeoutOrNull(timeoutMs) { sendDelete(staleSessionId) }
            if (ack == null) {
                safeLog("draft compensation delete timed out after $timeoutMs ms for $staleSessionId", null)
            } else {
                val status = ack.str("status")
                if (status !in setOf("accepted", "noop", "duplicate")) {
                    safeLog("draft compensation delete not accepted for $staleSessionId: status=$status reason=${ack.str("reasonCode")}", null)
                }
            }
        } catch (cancelled: CancellationException) {
            safeLog("draft compensation delete cancelled for $staleSessionId", cancelled)
        } catch (error: Exception) {
            safeLog("draft compensation delete failed for $staleSessionId", error)
        }
    }
}

/** 给用户看的一条提示。数据层只说明是哪种情况，具体文字由界面层按语言给。 */
sealed interface Notice {
    /** 已经是可读文字的消息（多数来自服务端）。 */
    data class Message(val text: String) : Notice
    data object NoUsableModel : Notice
    data object SwitchFailed : Notice
    data object GoalInPlan : Notice
    data object SessionNotReady : Notice
}
