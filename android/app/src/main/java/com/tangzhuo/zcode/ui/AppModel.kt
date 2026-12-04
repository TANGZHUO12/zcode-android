package com.tangzhuo.zcode.ui

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tangzhuo.zcode.data.AccountStore
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.data.CommandStore
import com.tangzhuo.zcode.data.DynamicWorkflowStore
import com.tangzhuo.zcode.data.McpStore
import com.tangzhuo.zcode.data.MemoryStore
import com.tangzhuo.zcode.data.HookStore
import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.ProjectTreeStore
import com.tangzhuo.zcode.data.ProviderStore
import com.tangzhuo.zcode.data.SettingsScope
import com.tangzhuo.zcode.data.SettingsStore
import com.tangzhuo.zcode.data.ThemeMode
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.SkillStore
import com.tangzhuo.zcode.data.SubagentStore
import com.tangzhuo.zcode.data.UiPrefs
import com.tangzhuo.zcode.data.UserInstructionsStore
import com.tangzhuo.zcode.data.SavedWorkflowStore
import com.tangzhuo.zcode.data.UsageStatsStore
import com.tangzhuo.zcode.engine.EngineController
import com.tangzhuo.zcode.engine.EnginePrefs
import com.tangzhuo.zcode.engine.FileAccessScope
import com.tangzhuo.zcode.engine.EnginePaths
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.notify.TaskNotifier
import com.tangzhuo.zcode.notify.isRunning
import com.tangzhuo.zcode.rpc.ZCodeConnection
import com.tangzhuo.zcode.ui.composer.ComposerCatalog
import com.tangzhuo.zcode.ui.composer.ComposerStore
import com.tangzhuo.zcode.ui.composer.MentionItem
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.tangzhuo.zcode.ui.panel.BrowserSession
import com.tangzhuo.zcode.ui.panel.PluginUiHost
import com.tangzhuo.zcode.ui.panel.pluginUiHostContext
import com.tangzhuo.zcode.data.PluginUiSession
import com.tangzhuo.zcode.data.PluginUiTarget
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.composer.MentionSources
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import com.tangzhuo.zcode.ui.panel.browserLocalAccess
import com.tangzhuo.zcode.ui.panel.WhiteboardStore
import com.tangzhuo.zcode.ui.settings.AgentBehaviorSettings
import com.tangzhuo.zcode.ui.settings.SettingsSection
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * 整个应用共用的对象：引擎管理、与服务端的连接、数据仓库，以及少量界面状态。
 * 放在 ViewModel 里，这样旋转屏幕等配置变化重建界面时它们都还在。
 */
class AppModel(private val application: Application) : ViewModel() {
    /** 主界面之外的全屏页面。登录页不在这里：它是盖在整屏上的（见 [loginPageOpen]）。 */
    enum class Page { Main, Settings, Workflows, Plugins }

    /**
     * 在主内容区下半部分打开的面板（桌面版是右侧栏上的一排标签）。顺序就是面板栏里标签的顺序。
     * 右侧终端栏和模型调用轨迹不做了（`docs/01` 第 50 条），变更对比也不做了（第 51 条）。
     */
    enum class Panel {
        Browser,
        Preview,
        Files,
        Treemapping,

        /** 插件自己的界面（带界面的插件，比如 DeckCraft 的演示文稿编辑器）。当前会话里开着的每一面是面板栏上的一个标签。 */
        PluginUi,
    }

    val engine = EngineController(application)
    val connection = ZCodeConnection(engine, viewModelScope)
    val store = AppStore(engine, connection, EnginePaths.homeDir(application).path, viewModelScope)

    /** 输入框面板要用的候选数据（技能、插件、子智能体目录，文件搜索）。 */
    val catalog = ComposerCatalog(store, viewModelScope)

    /** 每个输入框的草稿和附件：新建任务页一份，每个任务一份。 */
    val composers = ComposerStore(viewModelScope)

    /** 各个工作区的画板。 */
    val whiteboards = WhiteboardStore()

    /** 服务端设置的读写。设置页各页都用它；账号相关的几项（服务商区域、连接方式）也在这一份里。 */
    val settings = SettingsStore(viewModelScope)

    /** 账号：登录态和登录流程。登录地址用系统浏览器打开；账号变了之后重读模型目录。 */
    val account = AccountStore(
        viewModelScope,
        openUrl = { url ->
            runCatching { application.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                .onFailure { android.util.Log.w("AppModel", "cannot open browser", it) }
        },
        onProvidersChanged = { store.refreshModelView() },
        settingsStore = settings,
    )

    /** 模型与服务商设置，外加当前套餐的权益快照（输入框的用量面板、侧栏的套餐徽标都用它）。配置变了之后重读模型目录。 */
    val providers = ProviderStore(viewModelScope) { store.refreshModelView() }

    /** 个性化的用户指令（`~/.zcode/AGENTS.md`）的草稿。放在应用级的对象里：保存的中途切走分区，草稿也不丢。 */
    val instructions = UserInstructionsStore(viewModelScope)

    /** 动态工作流的灰度快照；用户在设置里改了模式，由它同步给智能体。 */
    val dynamicWorkflow = DynamicWorkflowStore(viewModelScope)

    /** 工作区记忆的开关和有记忆的工作区目录（设置里「记忆」一页用）。 */
    val memory = MemoryStore(viewModelScope, settings)

    /** 设置 → 使用统计（应用用量、个人套餐）。 */
    val usageStats = UsageStatsStore()

    /** 侧栏「工作流」那个页面的接口（已保存的工作流）。 */
    val workflows = SavedWorkflowStore()

    /** 插件管理（已装的插件、市场目录、装卸更启停），外加当前作用域（插件、MCP、技能、命令、钩子、子智能体共用）。 */
    val plugins = PluginStore()

    /** 设置里「技能」「命令」「钩子」三页各自的数据。 */
    val skills = SkillStore()
    val commands = CommandStore()
    val hooks = HookStore()
    val subagents = SubagentStore()
    val mcp = McpStore()

    /** 设置里「项目管理」「归档管理」的数据：一份带已删除项的项目树和它上面的写操作。 */
    val projectTree = ProjectTreeStore()

    /** 用户从账户菜单点了「连接使用」：打开登录页。登录成功后自动关。 */
    private val _loginPageOpen = MutableStateFlow(false)
    val loginPageOpen: StateFlow<Boolean> = _loginPageOpen.asStateFlow()

    private val prefs = application.getSharedPreferences("zcode-ui", Context.MODE_PRIVATE)

    /** 只属于这台设备的界面偏好：界面主题、界面字号、代码主题和显示方式、任务通知。 */
    val uiPrefs = UiPrefs(application)

    /** 界面主题（上游存在本地的 `zcode-theme`：system / zai-dark / zai-light）。 */
    val themeMode: StateFlow<ThemeMode> get() = uiPrefs.theme

    private val _inForeground = MutableStateFlow(false)

    /** 界面现在是不是在用户眼前（Activity 已开始、还没停止）。任务通知只在它为 false 时发。 */
    val inForeground: StateFlow<Boolean> = _inForeground.asStateFlow()

    /** 任务通知：任务跑完、出错，或者当前任务在等人确认时发系统通知；点通知回到这里打开那个任务。 */
    val taskNotifier = TaskNotifier(
        context = application,
        openIntent = { taskId ->
            Intent(application, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_TASK_ID, taskId)
        },
        activity = store.activity,
        session = store.session,
        prefs = uiPrefs,
        inForeground = inForeground,
        scope = viewModelScope,
    )

    private val _settingsSection = MutableStateFlow(SettingsSection.fromKey(prefs.getString("settings-section", null)))

    /** 设置页当前看的分区。上次看的是哪个记在本地，下次打开设置还落在那里（上游记在 localStorage）。 */
    val settingsSection: StateFlow<SettingsSection> = _settingsSection.asStateFlow()

    /** 本端的编辑身份：编辑排队消息时用它加锁，别的设备就知道是谁在改。 */
    val editorId: String = java.util.UUID.randomUUID().toString()

    private val _resourceScope = MutableStateFlow<SettingsScope>(SettingsScope.User)

    /**
     * 设置页里「用户级 / 项目级」资源的当前作用域：插件、MCP、技能、命令、钩子、子智能体共用。
     * 默认是「用户」（上游的规矩：打开页面先看到用户级的）。
     */
    val resourceScope: StateFlow<SettingsScope> = _resourceScope.asStateFlow()

    fun selectResourceScope(scope: SettingsScope) {
        _resourceScope.value = scope
    }

    /**
     * 「用户」作用域下各页要一个目录当锚点时用它（上游的「本机 = 基础服务 + 锚点项目」）：
     * 当前任务所在的目录；不在任务里就是新建任务页选定的项目。
     */
    fun anchorWorkspacePath(): String? = store.session.value?.workspacePath ?: store.newTaskTarget.value.workspacePath

    private val _sidebarVisible = MutableStateFlow(true)
    val sidebarVisible: StateFlow<Boolean> = _sidebarVisible.asStateFlow()

    /** 现在有没有任务在跑。 */
    private val _taskRunning = MutableStateFlow(false)
    val taskRunning: StateFlow<Boolean> = _taskRunning.asStateFlow()

    /** 文件访问范围（`docs/01` 第 41 条）。它在引擎启动时定下，由护栏在每个智能体进程里强制执行。 */
    private val _fileAccessScope = MutableStateFlow(EnginePrefs.fileAccessScope(application))
    val fileAccessScope: StateFlow<FileAccessScope> = _fileAccessScope.asStateFlow()

    private val _page = MutableStateFlow(Page.Main)
    val page: StateFlow<Page> = _page.asStateFlow()

    private val _panel = MutableStateFlow<Panel?>(null)
    val panel: StateFlow<Panel?> = _panel.asStateFlow()

    /** 画板弹窗是否开着。画板不占下面的面板位，是一个盖在整屏约 70% 区域上的弹窗（用户 2026-12-04 定）。 */
    private val _whiteboardOpen = MutableStateFlow(false)
    val whiteboardOpen: StateFlow<Boolean> = _whiteboardOpen.asStateFlow()

    /** 用户关掉过的错误横幅（会话 + 错误码 + 时间 + 原话）。同一个错误不再弹，新错误照样弹。 */
    private val _dismissedErrors = MutableStateFlow<Set<String>>(emptySet())
    val dismissedErrors: StateFlow<Set<String>> = _dismissedErrors.asStateFlow()

    private val _yoloAcknowledged = MutableStateFlow(false)
    val yoloAcknowledged: StateFlow<Boolean> = _yoloAcknowledged.asStateFlow()

    /**
     * 内置浏览器的常驻部分（WebView、和引擎里那条桥的连接、模型发来的命令）。模型打开新页面而面板没开时
     * 自动把浏览器面板展开（照上游打开网址时展开右侧面板），用户可以再关上。
     */
    val browser = BrowserSession(viewModelScope, reveal = { _panel.value = Panel.Browser }, localAccess = { browserLocalAccess(application) })

    /**
     * 插件界面（「带界面的插件」的宿主，见 [PluginUiHost]）：模型调了插件的带界面工具（DeckCraft 的 open_editor 这种）之后，
     * 插件自己的网页开在下屏面板里。面板收起也不关页面：插件其余的工具要面板开着才干活。
     */
    val pluginUi: PluginUiHost = PluginUiHost(
        scope = viewModelScope,
        api = { store.activeServices },
        hostContext = { target ->
            // 尺寸取这一面 WebView 现在的视口；WebView 还没建出来时先给 0。
            val viewport = pluginUi.viewport(target)
            pluginUiHostContext(isDarkTheme(), viewport.first, viewport.second)
        },
        callbacks = object : PluginUiSession.Callbacks {
            override fun openLink(url: String): Boolean = openInSystemBrowser(url)

            override suspend fun saveFile(name: String, mimeType: String, base64: String): Boolean = pluginUi.saveFile(name, mimeType, base64)
        },
        isDark = { isDarkTheme() },
        titleOf = { target -> pluginUiTitle(target) },
        reveal = { _panel.value = Panel.PluginUi },
    )

    /** 上一次给会话补发 setFollowupMode 的时刻。 */
    private var followupSyncSentAt = 0L

    init {
        engine.start()
        // 插件装了、卸了、启停了：新建任务页上干净的草稿会话换成新的，让新的插件、技能马上能用（上游 invalidateDraftRuntime）。
        viewModelScope.launch { plugins.revision.drop(1).debounce(300).collect { store.rebuildPristineDraft() } }
        // 引擎就绪了就去连内置浏览器的那条桥；面板关着也连着（见 BrowserSession）。
        viewModelScope.launch {
            engine.state.collect { state ->
                (state as? EngineState.Ready)?.takeIf { it.browserPort > 0 }?.let { browser.connect(it.browserPort, it.browserToken) }
            }
        }
        // 连上服务端就读设置、恢复登录态、读服务商设置，断了就作废。
        viewModelScope.launch {
            store.ready.collect { ready ->
                if (ready) store.activeServices?.let { s ->
                    settings.bind(s)
                    account.bind(s)
                    providers.bind(s, settings.settings)
                    instructions.bind(s)
                    dynamicWorkflow.bind(s, settings.settings)
                    memory.bind(s)
                    plugins.bind(s)
                    skills.bind(s)
                    commands.bind(s)
                    hooks.bind(s)
                    subagents.bind(s)
                    mcp.bind(s)
                    usageStats.bind(s)
                    workflows.bind(s)
                    projectTree.bind(s) { store.refreshTasks() }
                } else {
                    settings.unbind()
                    account.unbind()
                    providers.unbind()
                    instructions.unbind()
                    dynamicWorkflow.unbind()
                    memory.unbind()
                    plugins.unbind()
                    skills.unbind()
                    commands.unbind()
                    hooks.unbind()
                    subagents.unbind()
                    mcp.unbind()
                    usageStats.unbind()
                    workflows.unbind()
                    projectTree.unbind()
                }
            }
        }
        syncFollowupModeToSession()
        watchPluginUiRows()
        // 换会话：别的会话的插件页面收掉；面板正停在插件界面上而没有可显示的了，就收起。
        viewModelScope.launch {
            store.session.collect { current ->
                pluginUi.onSessionChanged(current?.sessionId)
                if (pluginUi.current() == null && _panel.value == Panel.PluginUi) closePanel()
            }
        }
        // 服务端断开过（引擎重启、登出）：之前签发的实例都作废了，插件页面重来。
        viewModelScope.launch { store.ready.collect { ready -> if (!ready) pluginUi.reset() } }
        // 有任务在跑就让引擎进程保持设备唤醒：安卓一休眠，跑着的任务就被挂起了。这是安卓上必须处理的事，不是设置项。
        // 权限页换「文件访问范围」时要重启引擎，也看这个状态决定要不要先问一句。
        viewModelScope.launch {
            combine(store.ready, store.activity) { ready, activity -> ready && activity.values.any(::isRunning) }
                .distinctUntilChanged()
                .collect { running ->
                    _taskRunning.value = running
                    if (store.ready.value) engine.setTaskRunning(running)
                }
        }
    }

    /**
     * 插件界面：看着当前会话的行（上游 usePluginUiSidePaneModel 的 feed 和工具卡片的自动打开）。
     * 带界面的工具调用出了成功的结果就自动开面板；开着的页面按最新的行更新要喂给它的内容。
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun watchPluginUiRows() = viewModelScope.launch {
        store.session.flatMapLatest { current -> current?.model?.map { model -> if (model == null) null else Triple(current.sessionId, current.workspacePath, model.rows) } ?: flowOf(null) }
            .collect { update -> update?.let { (sessionId, workspacePath, rows) -> pluginUi.onRows(sessionId, workspacePath, rows) } }
    }

    /**
     * 「交互行为」：设置是用户的事实源，会话里的 followupMode 只是智能体同步的结果。设置变了、或者换到一个
     * 还不是这个模式的会话，就补发一条 setFollowupMode（上游 SessionPane 的 followupModeSyncKey 那一段）。
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun syncFollowupModeToSession() = viewModelScope.launch {
        store.session
            .flatMapLatest { current -> if (current == null) flowOf<ConversationSession?>(null) else current.model.map { model -> if (model == null) null else current } }
            .combine(settings.settings) { current, s -> current to AgentBehaviorSettings.followupMode(s) }
            .collectLatest { (current, wanted) ->
                if (current == null || wanted == null) return@collectLatest
                while (true) {
                    val model = current.model.value ?: return@collectLatest
                    if (model.followupMode == wanted) return@collectLatest
                    val now = System.currentTimeMillis()
                    // 运行中版本号变得很快，会话一次没改过来时别每个版本号都发一遍：两次之间留够间隔。
                    if (now - followupSyncSentAt >= FOLLOWUP_SYNC_INTERVAL_MS) {
                        followupSyncSentAt = now
                        current.setFollowupMode(wanted)
                        return@collectLatest
                    }
                    delay(FOLLOWUP_SYNC_INTERVAL_MS - (now - followupSyncSentAt))
                }
            }
    }

    fun setInForeground(value: Boolean) {
        _inForeground.value = value
    }

    /** 点了任务通知：回到主界面并打开那个任务。 */
    fun openTaskFromNotification(taskId: String) {
        _page.value = Page.Main
        store.openTaskById(taskId)
    }

    fun openLoginPage() {
        _loginPageOpen.value = true
    }

    fun closeLoginPage() {
        _loginPageOpen.value = false
    }

    /** 登出之后重启引擎（上游是重启整个 App）：正在运行的任务会被中断，账号相关的进程全部重来。 */
    fun restartEngine() = engine.restart()

    /** 「开启内置浏览器控制」：引擎启动时读它决定要不要把浏览器工具登记成启用，所以换了要重启引擎。 */
    private val _browserControlEnabled = MutableStateFlow(EnginePrefs.browserControlEnabled(application))
    val browserControlEnabled: StateFlow<Boolean> = _browserControlEnabled.asStateFlow()

    fun setBrowserControlEnabled(enabled: Boolean) {
        if (_browserControlEnabled.value == enabled) return
        EnginePrefs.setBrowserControlEnabled(application, enabled)
        _browserControlEnabled.value = enabled
        engine.restart()
    }

    /** 换文件访问范围：存下来并重启引擎让它生效。调用方先确认过（有任务在跑时会中断）。 */
    fun setFileAccessScope(scope: FileAccessScope) {
        if (_fileAccessScope.value == scope) return
        EnginePrefs.setFileAccessScope(application, scope)
        _fileAccessScope.value = scope
        engine.restart()
    }

    fun setThemeMode(mode: ThemeMode) = uiPrefs.setTheme(mode)

    fun toggleSidebar() {
        _sidebarVisible.value = !_sidebarVisible.value
    }

    fun open(page: Page) {
        _page.value = page
    }

    fun back() {
        _page.value = Page.Main
    }

    /** 上一次打开过的面板：开关键点开时回到它。 */
    var lastPanel: Panel = Panel.Browser
        private set

    private val _previewPath = MutableStateFlow<String?>(null)
    /** 预览面板正在看的文件的绝对路径；还没看过任何文件时是 null。 */
    val previewPath: StateFlow<String?> = _previewPath.asStateFlow()

    private val _recentPreviews = MutableStateFlow<List<String>>(emptyList())
    /** 最近在预览面板里看过的文件（新的在前，最多 8 个）。 */
    val recentPreviews: StateFlow<List<String>> = _recentPreviews.asStateFlow()

    private val usageCodingPlanIntent = MutableStateFlow(false)

    /** 剩余额度的「更多」：打开设置的使用统计，并且直接落在「个人套餐」那一页（上游 setPendingSettingsUsageCodingPlanIntent）。 */
    fun openUsageStats(codingPlan: Boolean) {
        usageCodingPlanIntent.value = codingPlan
        openSettings(SettingsSection.Usage)
    }

    /** 使用统计页进来时问一次：是不是要直接落在「个人套餐」；问过就清掉。 */
    fun consumeUsageCodingPlanIntent(): Boolean = usageCodingPlanIntent.value.also { usageCodingPlanIntent.value = false }

    /** 在内置浏览器里打开一个地址（预览面板的「用内置浏览器打开」用）。 */
    fun openInBrowser(url: String) = browser.load(url)

    /** 在预览面板里看一个文件（文件面板里点文件、或树图里选中之后用）。 */
    fun openPreview(path: String) {
        _recentPreviews.value = (listOf(path) + _recentPreviews.value).distinct().take(8)
        _previewPath.value = path
        openPanel(Panel.Preview)
    }

    fun openPanel(panel: Panel) {
        // 插件界面那一页要有开着的插件页面才切得过去。
        if (panel == Panel.PluginUi && pluginUi.current() == null) return
        _page.value = Page.Main
        _panel.value = panel
        lastPanel = panel
    }

    /** 开关键：没开就打开上次的那个面板，开着就收起。上一次是插件界面而现在没有开着的插件页面时，退回浏览器。 */
    fun togglePanel() {
        if (_panel.value == null) openPanel(if (lastPanel == Panel.PluginUi && pluginUi.current() == null) Panel.Browser else lastPanel) else closePanel()
    }

    fun closePanel() {
        _panel.value = null
    }

    /** 打开设置页。[section] 不为空时先切到这个分区（比如没有可用模型时的「配置」按钮直奔模型设置）。 */
    fun openSettings(section: SettingsSection? = null) {
        if (section != null) selectSettingsSection(section)
        _page.value = Page.Settings
    }

    /** 在设置页里换一个分区（搜索结果跳转也走这里）。 */
    fun selectSettingsSection(section: SettingsSection) {
        prefs.edit().putString("settings-section", section.key).apply()
        _settingsSection.value = section
    }

    /** 市场页打开时要不要直接弹出「添加插件市场」（设置页「添加 ▾」菜单里的那一项是跳到市场页再弹）。 */
    private val _pluginStoreAddMarketplace = MutableStateFlow(false)
    val pluginStoreAddMarketplace: StateFlow<Boolean> = _pluginStoreAddMarketplace.asStateFlow()

    /** 打开插件市场页。[addMarketplace] 为 true 时进去就弹出「添加插件市场」。 */
    /** 侧栏的「工作流」页。 */
    fun openWorkflows() {
        _page.value = Page.Workflows
    }

    /**
     * 在某个项目里新建任务，并把一段话预填进输入框（不自动发送）：工作流页的「通过对话创建」「在对话里修订」用。
     * 输入框的草稿是各项目共用的，所以先把原来的内容换掉。
     */
    fun newTaskWithPrefill(projectId: String, text: String) {
        _page.value = Page.Main
        closePanel()
        store.newTaskIn(projectId)
        composers.scope(ComposerStore.DRAFT).draft.onValueChange(TextFieldValue(text, TextRange(text.length)))
    }

    /** 工作流在新会话里启动成功了：回到主界面并切到那个会话（启动卡在会话顶部，切过去它才活起来）。 */
    fun openWorkflowSession(sessionId: String, workspacePath: String, projectId: String?) {
        _page.value = Page.Main
        closePanel()
        store.openTask(sessionId, workspacePath, projectId)
        store.refreshTasks()
    }

    fun openPluginStore(addMarketplace: Boolean = false) {
        _pluginStoreAddMarketplace.value = addMarketplace
        _page.value = Page.Plugins
    }

    fun consumePluginStoreAddMarketplace() {
        _pluginStoreAddMarketplace.value = false
    }

    /** 新建一个任务，把一个技能作为提及放进输入框——技能页的「新建技能」用（上游是新建会话并带上 initialPrompt）。 */
    fun newTaskWithMention(item: MentionItem) {
        _page.value = Page.Main
        store.newTask()
        val draft = composers.scope(ComposerStore.DRAFT).draft
        draft.anchor()
        draft.insertMention(item)
    }

    /**
     * 新建一个任务，输入框里先放进一个插件的提及、后面跟着一段示例提示词——插件市场页的「立即试用」用。
     * 只是预填，不自动发送（上游是新建会话并带上 initialPrompt 和 initialPromptMention）。
     */
    fun newTaskWithPluginTry(item: MentionItem, prompt: String) {
        _page.value = Page.Main
        store.newTask()
        val draft = composers.scope(ComposerStore.DRAFT).draft
        draft.anchor()
        draft.insertMention(item)
        val text = prompt.trim()
        if (text.isNotEmpty()) {
            // 提及后面已经带了一个空格，光标就在空格后面。
            val next = draft.text + text
            draft.onValueChange(TextFieldValue(next, TextRange(next.length)))
        }
    }

    /** 「+」号菜单里的「画板」：打开画板弹窗。 */
    fun openWhiteboard() {
        _whiteboardOpen.value = true
    }

    fun closeWhiteboard() {
        _whiteboardOpen.value = false
    }

    /** 当前输入框的作用域名（新建任务页是 draft，任务页是会话 ID）。 */
    fun activeComposerKey(): String = (store.view.value as? AppStore.View.Task)?.sessionId ?: ComposerStore.DRAFT

    fun acknowledgeYolo() {
        _yoloAcknowledged.value = true
    }

    fun dismissError(fingerprint: String) {
        // 只留最近二十条，免得越攒越多。
        _dismissedErrors.value = (_dismissedErrors.value + fingerprint).let { all -> all.drop((all.size - 20).coerceAtLeast(0)).toSet() }
    }

    override fun onCleared() {
        connection.client?.close()
        engine.close()
        browser.destroy()
        pluginUi.destroy()
    }

    /** 界面现在是不是深色：设置里选的「跟随系统」看系统的夜间模式。 */
    private fun isDarkTheme(): Boolean = when (uiPrefs.theme.value) {
        ThemeMode.System ->
            (application.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        ThemeMode.Dark -> true
        ThemeMode.Light -> false
    }

    /** 用系统浏览器打开一个网页地址。 */
    private fun openInSystemBrowser(url: String): Boolean =
        runCatching { application.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess

    /**
     * 一面插件界面的标题：清单里这一面的名字（按语言取），没有就取插件的名字。读不到返回空，面板栏先用插件 id。
     * 上游 resolvePluginUiSurfaceTitle / resolvePluginDisplayName。
     */
    private suspend fun pluginUiTitle(target: PluginUiTarget): String? {
        val services = store.activeServices ?: return null
        val plugins = runCatching { services.listPlugins(target.workspacePath).objects("plugins") }.getOrNull() ?: return null
        val plugin = plugins.firstOrNull { it.str("id") == target.pluginId } ?: return null
        val surface = target.surfaceId?.let { id -> plugin.objects("uiSurfaces").firstOrNull { it.str("id") == id }?.get("title") }
        if (surface is JsonObject) return MentionSources.localizedText(null, surface)
        if (surface is JsonPrimitive) surface.contentOrNull?.let { return it }
        return MentionSources.localizedText(plugin.str("displayName"), plugin.sub("displayNameI18n")) ?: plugin.str("name") ?: target.pluginId
    }

    companion object {
        /** 两次补发 setFollowupMode 之间至少隔这么久。 */
        private const val FOLLOWUP_SYNC_INTERVAL_MS = 2_000L
    }
}
