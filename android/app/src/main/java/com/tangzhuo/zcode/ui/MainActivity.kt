package com.tangzhuo.zcode.ui

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.addCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.tangzhuo.zcode.data.AccountState
import com.tangzhuo.zcode.data.BASE_UI_FONT_SIZE_PX
import com.tangzhuo.zcode.data.ThemeMode
import com.tangzhuo.zcode.engine.EnginePaths
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.rpc.ZCodeConnection
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDivider
import com.tangzhuo.zcode.ui.account.WelcomeScreen
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.conversation.ConversationPane
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.panel.PanelBar
import com.tangzhuo.zcode.ui.panel.WhiteboardDialog
import com.tangzhuo.zcode.ui.panel.PanelContent
import com.tangzhuo.zcode.ui.settings.PluginStorePage
import com.tangzhuo.zcode.ui.settings.SettingsPage
import com.tangzhuo.zcode.ui.settings.WorkflowsPage
import com.tangzhuo.zcode.ui.shell.Sidebar
import com.tangzhuo.zcode.ui.shell.WorkspaceHeader
import com.tangzhuo.zcode.ui.shell.WorkspaceShell
import com.tangzhuo.zcode.ui.shell.rememberShellLayoutState
import com.tangzhuo.zcode.ui.theme.CodeStyle
import com.tangzhuo.zcode.ui.theme.LocalCodeStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import java.io.File

/**
 * ZCode 的安卓原生界面入口。原生部分只负责拉起引擎、申请权限；界面按 ZCode 桌面版来做。
 */
class MainActivity : ComponentActivity() {
    private val model: AppModel by viewModels { viewModelFactory { initializer { AppModel(application) } } }

    private val requestNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        takeOAuthCallback(intent)
        takeNotificationTask(intent)
        enableEdgeToEdge()
        setContent {
            // 主题跟用户的设置走（上游存在本地的 zcode-theme）：跟随系统，或者固定深色 / 浅色。
            val themeMode by model.themeMode.collectAsStateWithLifecycle()
            val systemDark = isSystemInDarkTheme()
            val dark = when (themeMode) {
                ThemeMode.System -> systemDark
                ThemeMode.Dark -> true
                ThemeMode.Light -> false
            }
            // 界面字号和代码的显示方式是这台设备自己的偏好（外观页里调）。浅色界面用浅色代码主题，深色界面用深色的。
            val uiFontSizePx by model.uiPrefs.uiFontSizePx.collectAsStateWithLifecycle()
            val lightCodeTheme by model.uiPrefs.lightCodeTheme.collectAsStateWithLifecycle()
            val darkCodeTheme by model.uiPrefs.darkCodeTheme.collectAsStateWithLifecycle()
            val wrapCodeLines by model.uiPrefs.wrapCodeLines.collectAsStateWithLifecycle()
            val codeFontSizePx by model.uiPrefs.codeFontSizePx.collectAsStateWithLifecycle()
            val codeStyle = remember(lightCodeTheme, darkCodeTheme, wrapCodeLines, codeFontSizePx, dark) {
                CodeStyle(if (dark) darkCodeTheme else lightCodeTheme, wrapCodeLines, codeFontSizePx)
            }
            ZCodeTheme(darkTheme = dark, uiFontScale = uiFontSizePx / BASE_UI_FONT_SIZE_PX.toFloat()) {
                CompositionLocalProvider(LocalCodeStyle provides codeStyle) {
                    Surface(Modifier.fillMaxSize()) { ZCodeApp(model) }
                }
            }
        }
        // 在其它页面按返回键回到主界面；在主界面按返回键回到桌面（引擎继续在后台运行）。
        onBackPressedDispatcher.addCallback(this) {
            if (model.page.value != AppModel.Page.Main) model.back() else goHome()
        }
        if (savedInstanceState == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    override fun onStart() {
        super.onStart()
        // App 在前台时用户正看着界面，任务通知一条都不发。
        model.setInForeground(true)
    }

    override fun onStop() {
        model.setInForeground(false)
        super.onStop()
    }

    @Deprecated("Called by the platform")
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        takeOAuthCallback(intent)
        takeNotificationTask(intent)
    }

    /** 点了任务通知：回到主界面并打开那个任务。 */
    private fun takeNotificationTask(intent: Intent) {
        val taskId = intent.getStringExtra(EXTRA_TASK_ID) ?: return
        // 只处理一次：旋转屏幕之类的重建不会再把它当成又点了一次。
        intent.removeExtra(EXTRA_TASK_ID)
        model.openTaskFromNotification(taskId)
    }

    /** 浏览器授权完成后用 zcode://oauth/callback 把结果送回来（launchMode 是 singleTask，会走到已有的这个 Activity）。 */
    private fun takeOAuthCallback(intent: Intent) {
        val uri = intent.data ?: return
        if (uri.scheme == "zcode" && uri.host == "oauth" && uri.path == "/callback") {
            model.account.handleCallback(uri.toString())
            // 只处理一次：旋转屏幕之类的重建不会再把它当成一次新的回调。
            intent.data = null
        }
    }

    private fun goHome() {
        runCatching {
            startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    companion object {
        /** 任务通知被点击时带给这个界面的参数：要打开的任务 ID。 */
        const val EXTRA_TASK_ID = "com.tangzhuo.zcode.extra.TASK_ID"
    }
}

/**
 * 根界面：引擎没起来时显示启动屏；起来之后进入工作区或其它全屏页面；需要登录时整屏换成登录页。
 * 提示消息浮在最上面。
 */
@Composable
private fun ZCodeApp(model: AppModel) {
    val engine by model.engine.state.collectAsStateWithLifecycle()
    val connection by model.connection.state.collectAsStateWithLifecycle()
    val ready by model.store.ready.collectAsStateWithLifecycle()
    val initError by model.store.initError.collectAsStateWithLifecycle()
    val page by model.page.collectAsStateWithLifecycle()
    val whiteboardOpen by model.whiteboardOpen.collectAsStateWithLifecycle()
    val account by model.account.state.collectAsStateWithLifecycle()
    val accountRestored by model.account.restored.collectAsStateWithLifecycle()
    val accountSettings by model.account.settings.collectAsStateWithLifecycle()
    val modelView by model.store.modelView.collectAsStateWithLifecycle()
    val loginPageOpen by model.loginPageOpen.collectAsStateWithLifecycle()
    // 启动时要不要显示登录页（上游 useProviderAvailabilityLoginEntryGuard）：等登录态、设置和模型目录都读到了再判断。
    val startupWelcome = accountSettings != null && modelView != null && model.account.shouldShowWelcomeAtStartup(model.store.hasUsableModel)
    val needReauthentication = account is AccountState.ReauthRequired
    val showWelcome = accountRestored && (loginPageOpen || startupWelcome || needReauthentication)
    // 用户自己点开的登录页可以用返回键关掉；启动时必须登录的那种关不了。
    BackHandler(enabled = loginPageOpen && !startupWelcome && !needReauthentication) { model.closeLoginPage() }
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(model) { model.store.notices.collect { snackbar.showSnackbar(noticeText(it), duration = SnackbarDuration.Short) } }

    Box(Modifier.fillMaxSize().safeDrawingPadding()) {
        when {
            showWelcome -> WelcomeScreen(model, onClose = model::closeLoginPage)

            engine is EngineState.Ready && ready -> when (page) {
                AppModel.Page.Main -> Workspace(model)
                AppModel.Page.Settings -> SettingsPage(model)
                AppModel.Page.Plugins -> PluginStorePage(model)
                AppModel.Page.Workflows -> WorkflowsPage(model)
            }

            else -> StartupScreen(engine, connection, initError, onStart = model.engine::start)
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter))
    }
    // 画板是应用内的弹窗，盖在整屏约 70% 的区域上（侧栏也在它下面）。
    if (whiteboardOpen) WhiteboardDialog(model)
}

/** 工作区：左侧栏、顶栏、对话区；面板在主内容区的下半部分展开（终端例外，在右侧栏）。 */
@Composable
private fun Workspace(model: AppModel) {
    val sidebarVisible by model.sidebarVisible.collectAsStateWithLifecycle()
    val panel by model.panel.collectAsStateWithLifecycle()
    val layout = rememberShellLayoutState()
    val currentPanel = panel
    WorkspaceShell(
        sidebarVisible = sidebarVisible,
        sidebar = {
            Sidebar(
                model,
                onOpenSettings = { model.openSettings() },
            )
        },
        header = { WorkspaceHeader(model) },
        conversation = { ConversationPane(model) },
        layout = layout,
        panel = if (currentPanel != null) ({ PanelContent(model, currentPanel) }) else null,
        // 每个面板上面都有那一条「切换 + 关闭」（浏览器的地址栏在它下面）。
        panelBar = if (currentPanel != null) ({ PanelBar(model, currentPanel) }) else ({}),
    )
}

/**
 * 启动屏。引擎启动中、连接服务端中、首次准备中共用同一块居中的区域（标题、转圈、一行状态），
 * 所以从点开到进入界面只有这一个转圈。引擎停了（不会自动重启）才换成「启动引擎」按钮和日志尾巴。
 */
@Composable
private fun StartupScreen(engine: EngineState, connection: ZCodeConnection.State, initError: String?, onStart: () -> Unit) {
    val stopped = engine is EngineState.Down && !engine.autoRestart
    val text = when {
        stopped -> (engine as EngineState.Down).reason ?: "引擎已停止"
        engine is EngineState.Ready -> "正在连接 ZCode…"
        else -> "正在启动 ZCode…"
    }
    // 引擎好了但一直进不去时，把原因摆出来：它会自动重试，不显示的话用户只看到转圈。
    val detail = when {
        engine !is EngineState.Ready -> null
        connection is ZCodeConnection.State.Failed -> (connection as ZCodeConnection.State.Failed).reason
        connection is ZCodeConnection.State.Connecting -> "第 ${(connection as ZCodeConnection.State.Connecting).attempt} 次尝试"
        else -> initError?.let { "准备失败，正在重试：$it" }
    }
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("ZCode", style = ZCodeType.settingsTitle)
        if (stopped) {
            ZButton("启动引擎", primary = true, onClick = onStart, modifier = Modifier.padding(top = 24.dp))
        } else {
            CircularProgressIndicator(Modifier.padding(top = 24.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(text, style = ZCodeType.body, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 16.dp))
        if (detail != null) {
            Text(
                detail,
                style = ZCodeType.uiSm,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
        if (stopped) {
            val context = LocalContext.current
            val log = remember(text) { engineLogTail(context) }
            if (log.isNotBlank()) {
                Text(
                    log,
                    modifier = Modifier.fillMaxWidth().padding(top = 24.dp),
                    style = ZCodeType.uiXs.copy(fontFamily = FontFamily.Monospace, fontSize = 10.sp, lineHeight = 14.sp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

private fun engineLogTail(context: android.content.Context): String = runCatching {
    File(EnginePaths.logsDir(context), "engine.log").useLines { lines -> lines.toList().takeLast(30).joinToString("\n") }
}.getOrDefault("")
