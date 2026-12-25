package com.tangzhuo.zcode.ui

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.addCallback
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.tangzhuo.zcode.data.AccountState
import com.tangzhuo.zcode.data.BASE_UI_FONT_SIZE_PX
import com.tangzhuo.zcode.data.ThemeMode
import com.tangzhuo.zcode.engine.EnginePaths
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.rpc.ZCodeConnection
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.components.UniversalBrandMark
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.account.OAuthPage
import com.tangzhuo.zcode.ui.account.WelcomeScreen
import com.tangzhuo.zcode.ui.shell.AppShell
import com.tangzhuo.zcode.ui.panel.WhiteboardDialog
import com.tangzhuo.zcode.ui.settings.UpdatePromptDialog
import com.tangzhuo.zcode.ui.theme.CodeStyle
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import com.tangzhuo.zcode.ui.theme.LocalCodeStyle
import com.tangzhuo.zcode.ui.theme.LocalResolvedArtStyle
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.fontFamily
import com.tangzhuo.zcode.ui.theme.spec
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
        // 系统状态栏照常显示（时间、电量这些是系统的），不做全屏；App 的内容都在它下面（下面根布局的 safeDrawingPadding）。
        // 这里先开启 edge-to-edge 让首帧就铺满；具体状态栏/导航栏的图标深浅和导航条底色由 setContent 里按当前
        // ArtStyle 解析出的系统栏样式更新（见下面 DisposableEffect），不写死成某套主题的颜色。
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
            // 美术风格和界面字体：字体显式选过就用显式选择，没选过跟当前美术风格 spec 提供的默认字体
            // （时尚涂鸦→涂鸦体，水彩极简→系统字体；新国风体需显式选）。换字体/切风格不用重启，重组一次就换过来。
            val artStyle by model.uiPrefs.artStyle.collectAsStateWithLifecycle()
            val fontOverride by model.uiPrefs.fontOverride.collectAsStateWithLifecycle()
            val artSpec = remember(artStyle) { artStyle.spec() }
            val uiFont = fontOverride?.fontFamily() ?: artSpec.defaultFont
            ZCodeTheme(darkTheme = dark, uiFontScale = uiFontSizePx / BASE_UI_FONT_SIZE_PX.toFloat(), uiFont = uiFont, artStyle = artStyle) {
                CompositionLocalProvider(LocalCodeStyle provides codeStyle) {
                    // 根布局铺的是当前主题的 background 色，和各页面自己的底色是同一个：状态栏、导航条露出来的就是它，
                    // 不会和页面差一个色号（Surface 默认取的是 surface 色，比 background 亮一档）。
                    val resolved = LocalResolvedArtStyle.current
                    val view = LocalView.current
                    DisposableEffect(resolved.dark, resolved.navigationBarScrim, view) {
                        // 系统栏按当前主题的解析结果更新：Light/Dark 图标深浅跟 resolved.dark，Android 10 的导航条
                        // scrim 用当前主题的 navigationBarScrim（涂鸦保持原白/灰，水彩用暖纸白/墨蓝灰）。
                        val scrim = resolved.navigationBarScrim.toArgb()
                        enableEdgeToEdge(
                            statusBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT) { resolved.dark },
                            navigationBarStyle = SystemBarStyle.auto(scrim, scrim) { resolved.dark },
                        )
                        WindowCompat.getInsetsController(window, view).apply {
                            isAppearanceLightStatusBars = !resolved.dark
                            isAppearanceLightNavigationBars = !resolved.dark
                        }
                        onDispose {}
                    }
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { ZCodeApp(model) }
                }
            }
        }
        // 系统的返回键：页面里的二级页先自己接；都没接住时，不在新建任务页就回上一页，在新建任务页就回桌面（引擎继续在后台运行）。
        onBackPressedDispatcher.addCallback(this) {
            if (model.page.value != AppModel.Page.NewTask) model.back() else goHome()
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
 * 根界面：引擎没起来时显示启动屏；起来之后进入带 dock 的外壳；需要登录时整屏换成登录页。
 * 提示消息浮在最上面。
 */
@Composable
private fun ZCodeApp(model: AppModel) {
    val engine by model.engine.state.collectAsStateWithLifecycle()
    val connection by model.connection.state.collectAsStateWithLifecycle()
    val ready by model.store.ready.collectAsStateWithLifecycle()
    val initError by model.store.initError.collectAsStateWithLifecycle()
    val whiteboardOpen by model.whiteboardOpen.collectAsStateWithLifecycle()
    val oauthPage by model.oauthPage.collectAsStateWithLifecycle()
    val account by model.account.state.collectAsStateWithLifecycle()
    val accountRestored by model.account.restored.collectAsStateWithLifecycle()
    val loginPageOpen by model.loginPageOpen.collectAsStateWithLifecycle()
    // 启动时要不要显示登录页（上游 useProviderAvailabilityLoginEntryGuard）：AppModel 按登录态、设置、模型目录判，
    // 用户过过登录页（跳过 / 存好 API Key / 登录成功）之后不再弹回来，登出了才重新拦。
    // 1.7.1 之前是每次重组都重判，「暂时跳过」关不掉登录页。
    val startupWelcome by model.account.startupLoginGuard.required.collectAsStateWithLifecycle()
    val needReauthentication = account is AccountState.ReauthRequired
    val showWelcome = accountRestored && (loginPageOpen || startupWelcome || needReauthentication)
    // 用户自己点开的登录页可以用返回键关掉；启动时必须登录的那种关不了。
    BackHandler(enabled = loginPageOpen && !startupWelcome && !needReauthentication) { model.closeLoginPage() }
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(model) { model.store.notices.collect { snackbar.showSnackbar(noticeText(it), duration = SnackbarDuration.Short) } }
    // 自动提示更新（用户 2026-12-09）：关掉重开、主界面出来之后查一次，运行中途不查；停在登录页的时候不查。
    LaunchedEffect(ready, accountRestored, showWelcome) {
        if (ready && accountRestored && !showWelcome) model.updates.checkOnLaunch()
    }

    Box(Modifier.fillMaxSize().safeDrawingPadding()) {
        when {
            showWelcome -> WelcomeScreen(model, onClose = model::closeLoginPage)

            engine is EngineState.Ready && ready -> AppShell(model)

            else -> StartupScreen(engine, connection, initError, onStart = model.engine::retry)
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter))
        // 登录的授权页盖在登录页上面（Q25 版：授权网页在 App 内打开）。
        oauthPage?.let { OAuthPage(model, it) }
    }
    // 画板是应用内的弹窗，盖在整屏约 70% 的区域上（dock 和页面都在它下面）。
    if (whiteboardOpen) WhiteboardDialog(model)
    // 打开的时候发现有新版本：弹一次（只提示一次，规矩在 UpdateStore.checkOnLaunch）。
    UpdatePromptDialog(model)
}

/**
 * 启动屏。引擎启动中、连接服务端中、首次准备中共用同一块居中的区域（标题、转圈、一行状态），
 * 所以从点开到进入界面只有这一个转圈。引擎停了（不会自动重启）才换成「启动引擎」按钮和日志尾巴。
 */
@Composable
private fun StartupScreen(engine: EngineState, connection: ZCodeConnection.State, initError: String?, onStart: () -> Unit) {
    val stopped = (engine is EngineState.Down && !engine.autoRestart) || engine is EngineState.Failed
    // 这一行状态和下面的按钮是界面文案，在 StringsChat；引擎自己给的原因（reason、连接失败的原因）原样显示。
    val text = when {
        engine is EngineState.Failed -> engine.reason
        stopped -> (engine as EngineState.Down).reason ?: StringsChat.STARTUP_ENGINE_STOPPED
        engine is EngineState.Ready -> StringsChat.STARTUP_CONNECTING
        else -> StringsChat.STARTUP_STARTING
    }
    // 引擎好了但一直进不去时，把原因摆出来：它会自动重试，不显示的话用户只看到转圈。
    val detail = when {
        engine !is EngineState.Ready -> null
        connection is ZCodeConnection.State.Failed -> (connection as ZCodeConnection.State.Failed).reason
        connection is ZCodeConnection.State.Connecting -> StringsChat.STARTUP_ATTEMPT.replace("{count}", (connection as ZCodeConnection.State.Connecting).attempt.toString())
        else -> initError?.let { StringsChat.STARTUP_SETUP_RETRYING.replace("{reason}", it) }
    }
    Column(
        Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        UniversalBrandMark(size = 96.dp, contentDescription = BrandText.APP_NAME)
        Text(BrandText.APP_NAME, style = ZCodeType.settingsTitle, modifier = Modifier.padding(top = 20.dp))
        if (stopped) {
            ZButton(StringsChat.STARTUP_START_ENGINE, primary = true, onClick = onStart, modifier = Modifier.padding(top = 24.dp))
        } else {
            val spec = LocalArtStyleSpec.current
            spec.progressIndicator(Modifier.padding(top = 24.dp), MaterialTheme.colorScheme.onSurfaceVariant, 40.dp, 4.dp)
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
