package com.tangzhuo.zcode.ui.panel

import com.tangzhuo.zcode.ui.components.zClickable
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.runtime.key
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.background
import androidx.compose.foundation.Image
import android.webkit.WebResourceResponse
import android.util.Log
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.SystemClock
import android.os.Looper
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.RenderProcessGoneDetail
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.DoodleIconButton
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonArray
import java.io.IOException
import java.io.File
import kotlin.coroutines.resume
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec

/** 内置浏览器没法完成某个操作时带的原因码（和上游的九个错误码对齐）。 */
class BrowserFailure(val code: String, message: String) : IOException(message)

// 本地文件范围与虚拟 origin 拦截策略在 BrowserLocalScopePolicy.kt / BrowserLocalWebPolicy.kt / BrowserLocalWebAndroid.kt。
// 旧的 allowsLocalPath / browserLocalAccess（放行整个 App 目录 / Storage 档不限）已由正向白名单 + 隔离虚拟 host 替代。

/**
 * 内置浏览器的面板（主内容区下半部分；用户 2026-12-04 定「从简」，`docs/01` 第 42 条）。
 * 上面一条标签栏（多于一个标签时才显示），然后是工具条和网页。WebView 归 [BrowserSession]（AppModel 持有，面板关了也留着），
 * 这里只负责把当前标签的那一个显示出来。
 * 说明见 `docs/02` 的「内置浏览器」。
 *
 * 工具条上另有「截图」「录屏」两个按钮（1.4.2，只给用户用，实现在 [BrowserCapture]）：截的、录的只有下面的网页，
 * 不含浏览器外面的任何东西；截图按一下就存，录屏按一下开始、再按一下结束。
 * 有意不做的：跨域 iframe 里的内容、下载、上传、忽略证书校验。标签页 1.5.8 起有了（见 [BrowserSession]）。
 */
@Composable
fun BrowserPane(model: AppModel, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val session = model.browser
    // 面板第一次打开：给用户备一个标签（用户自己的；模型的标签归模型）。两个槽都被模型占着时，
    // 这里什么都不新建，下面先显示最近用过的那个（见 BrowserSession.userTab）。
    remember { session.userTab() }
    val tabs = session.tabs
    val activeId = session.activeTabId
    // 还没有显示的标签（刚打开面板、刚才那个被关掉了）：显示用户的标签，没有就显示最近用过的那个。
    LaunchedEffect(tabs.size, activeId) {
        if (tabs.none { it.id == activeId }) {
            val tab = tabs.firstOrNull { it.owner == BrowserTab.Owner.User }
                ?: session.recentTab
                ?: tabs.firstOrNull()
                ?: return@LaunchedEffect
            session.activate(tab)
        }
    }
    // 不管从哪个线程调都回到主线程再弹：安卓只许在主线程上弹提示（FileActions 那边在后台线程上弹过，一点就崩）。
    fun toast(text: String) = androidx.core.content.ContextCompat.getMainExecutor(context).execute { Toast.makeText(context, text, Toast.LENGTH_LONG).show() }
    // 别的地方（预览面板的「用内置浏览器打开」）要在这里打开的地址：落在用户的标签里。
    val pendingUrl = session.pendingUrl
    LaunchedEffect(pendingUrl) {
        pendingUrl?.let { url ->
            val tab = session.userTab()
            if (tab.owner == BrowserTab.Owner.User) {
                session.activate(tab)
                tab.controller.load(url)
            } else {
                // 两个槽都被模型占着：用户的标签建不出来，也不把模型的页面换掉。提示先关一个（标签栏上就能关）。
                model.store.notify(Notice.Message(Texts.BROWSER_TAB_LIMIT.replace("{count}", BrowserSession.MAX_TABS.toString())))
            }
            session.consumePendingUrl()
        }
    }

    Column(modifier.fillMaxSize()) {
        // 标签栏：只有一个标签时不占地方。
        if (tabs.size > 1) {
            Row(
                Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                for (tab in tabs) {
                    TabChip(tab, active = tab.id == activeId, canClose = tabs.size > 1, onActivate = { session.activate(tab) }, onClose = { session.close(tab) }, modifier = Modifier.weight(1f))
                }
                ZIconButton(
                    ZIcons.Plus,
                    onClick = {
                        try {
                            session.activate(session.newUserTab())
                        } catch (_: BrowserFailure) {
                            // 满的时候按钮是灰的，这里兜住状态没跟上的一拍：开标签失败不能崩。
                            model.store.notify(Notice.Message(Texts.BROWSER_TAB_LIMIT.replace("{count}", BrowserSession.MAX_TABS.toString())))
                        }
                    },
                    enabled = tabs.size < BrowserSession.MAX_TABS,
                    size = 28.dp,
                    iconSize = 16.dp,
                    tint = MaterialTheme.colorScheme.onSurface,
                    contentDescription = Texts.BROWSER_NEW_TAB,
                )
            }
        }
        val active = tabs.firstOrNull { it.id == activeId } ?: tabs.firstOrNull() ?: return@Column
        // 换了标签、或者这个标签的 WebView 被重建过（网页的渲染进程没了）：地址栏这些跟着重来，网页那块也换成新的。
        // AndroidView 的 factory 只在建的时候跑一次，不包 key 它不会换成另一个 WebView。
        key(active.id, active.controller.webView) { TabContent(active) { text -> toast(text) } }
    }
}

/** 一个标签的内容：工具条、进度条、网页。 */
@Composable
private fun TabContent(tab: BrowserTab, toast: (String) -> Unit) {
    val controller = tab.controller
    val scope = rememberCoroutineScope()
    val recordingSince = controller.recordingSince
    val pageUrl = controller.url
    val progress = controller.progress
    val panelColor = ZCodeTheme.colors.panel
    // 还没加载页面的时候跟面板一个颜色（系统 WebView 默认是白的）。
    SideEffect { controller.setBackground(panelColor.toArgb()) }
    // 地址栏：页面地址变了就跟着变；用户正在输入时不打扰（输入框里的内容和页面地址不同就是正在输入）。
    var address by remember { mutableStateOf("") }
    LaunchedEffect(pageUrl) {
        val current = pageUrl.orEmpty()
        if (current != "about:blank" && address.isBlank()) address = current
    }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            val canGoBack = controller.webView.canGoBack()
            val canGoForward = controller.webView.canGoForward()
            ZIconButton(ZIcons.ArrowLeft, onClick = { controller.userGo("back") }, enabled = canGoBack, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.BROWSER_BACK)
            ZIconButton(ZIcons.ArrowRight, onClick = { controller.userGo("forward") }, enabled = canGoForward, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.BROWSER_FORWARD)
            ZIconButton(ZIcons.RotateCcw, onClick = { controller.userGo("reload") }, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.BROWSER_RELOAD)
            ZTextField(
                value = address,
                onValueChange = { address = it },
                modifier = Modifier.weight(1f),
                placeholder = Zh.BROWSER_ADDRESS_PLACEHOLDER,
                singleLine = true,
                mono = true,
                onSearch = { controller.navigate(address) },
            )
            ZIconButton(ZIcons.CornerDownLeft, onClick = { controller.navigate(address) }, size = 28.dp, iconSize = 16.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.BROWSER_ADDRESS_PLACEHOLDER)
            // 截图：按一下就把网页当前的画面存成一张图（只有网页，不含浏览器外面）。只有网页显示着才截得到。
            DoodleIconButton(
                DoodleIcon.BrowserScreenshot,
                onClick = {
                    scope.launch {
                        val saved = runCatching { controller.saveScreenshot() }
                        toast(saved.fold({ Texts.BROWSER_SCREENSHOT_SAVED.replace("{path}", BrowserCapturePlan.displayPath(it.path)) }, { Texts.BROWSER_CAPTURE_FAILED.replace("{reason}", it.message ?: "") }))
                    }
                },
                enabled = recordingSince == null,
                size = 28.dp,
                iconSize = 20.dp,
                contentDescription = Texts.BROWSER_SCREENSHOT,
            )
            // 录屏：按一下开始、再按一下结束；录的时候显示已经录了多久。面板收起、App 切到后台时自动结束并保存。
            if (recordingSince != null) RecordingClock(recordingSince)
            DoodleIconButton(
                DoodleIcon.BrowserRecord,
                onClick = {
                    if (recordingSince != null) {
                        controller.stopRecording()
                    } else {
                        toast(Texts.BROWSER_RECORD_STARTED)
                        controller.startRecording { result ->
                            toast(
                                result.fold(
                                    { Texts.BROWSER_RECORD_SAVED.replace("{path}", BrowserCapturePlan.displayPath(it.path)) },
                                    { Texts.BROWSER_RECORD_FAILED.replace("{reason}", it.message ?: "") },
                                ),
                            )
                        }
                    }
                },
                size = 28.dp,
                iconSize = 20.dp,
                selected = recordingSince != null,
                contentDescription = if (recordingSince != null) Texts.BROWSER_RECORD_STOP else Texts.BROWSER_RECORD,
            )
        }
        if (progress in 1..99) LocalArtStyleSpec.current.linearProgress(Modifier.fillMaxWidth().height(2.dp), progress / 100f, ZCodeTheme.colors.brand)
        // 界面这边也裁到 WebView 自己的范围里（WebView 自己那边也设了，两头都做）：
        // 系统 WebView 没加载过页面时，会把它所在裁剪区域里的东西整个清掉；而 Compose 放原生 View 的容器默认不裁剪，
        // 这个区域就是整个窗口——面板一开整屏变白、连左侧栏都没了（2026-12-04 用户实测）。
        // 这里不给它 onRelease 去销毁 WebView：WebView 归 BrowserController，面板关了也留着，模型还能接着用。
        AndroidView(factory = { controller.webView }, modifier = Modifier.fillMaxWidth().weight(1f).clip(RectangleShape))
    }
}

/** 标签栏上的一个标签：图标、标题、关闭键。 */
@Composable
private fun TabChip(tab: BrowserTab, active: Boolean, canClose: Boolean, onActivate: () -> Unit, onClose: () -> Unit, modifier: Modifier = Modifier) {
    val colors = ZCodeTheme.colors
    val title = tab.controller.title ?: tab.controller.url ?: ""
    val favicon = tab.controller.favicon
    Row(
        modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).background(if (active) colors.card else colors.panel).zClickable(onClick = onActivate).padding(start = 6.dp, end = 2.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (favicon != null) {
            Image(bitmap = favicon.asImageBitmap(), contentDescription = null, modifier = Modifier.size(12.dp))
        } else {
            Icon(ZIcons.Globe, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(12.dp))
        }
        Text(title, style = ZCodeType.uiXs, color = if (active) MaterialTheme.colorScheme.onSurface else colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        ZIconButton(ZIcons.X, onClick = onClose, enabled = canClose, size = 20.dp, iconSize = 12.dp, tint = colors.foregroundSubtle, contentDescription = Texts.BROWSER_CLOSE_TAB.replace("{title}", title))
    }
}

/** 录屏进行中显示在工具条上的计时：一个红点加「分:秒」。 */
@Composable
private fun RecordingClock(since: Long) {
    var elapsed by remember(since) { mutableLongStateOf(0L) }
    LaunchedEffect(since) {
        while (true) {
            elapsed = (SystemClock.uptimeMillis() - since) / 1000
            delay(500)
        }
    }
    Text(
        text = "● ${elapsed / 60}:${(elapsed % 60).toString().padStart(2, '0')}",
        color = MaterialTheme.colorScheme.error,
        style = ZCodeType.uiSm,
        maxLines = 1,
    )
}

/**
 * 持有 WebView，在主线程上执行打开、读、点、输、滚、转 PDF、截图（命令的分发在 [BrowserSession]），
 * 以及用户按「截图」「录屏」时做的事（见 [BrowserCapture]）。
 * @param sessionTarget 当前会话的工作区 + 会话 ID（用户标签和模型标签的本地工作区范围、截图产物路径都用它）。
 * @param isUserTab 是否为用户自己的标签。模型标签的本地范围由 [BrowserSession] 在每条模型命令前经 `setModelLocalScope` 给出。
 * @param onShownChanged WebView 被放进窗口 / 从窗口里拿出来了。
 */
@SuppressLint("SetJavaScriptEnabled")
class BrowserController(
    /** 建 WebView 用的上下文。名字不叫 context：在下面 WebView 的 apply 块里，context 指的是 WebView 自己的 getContext()。 */
    private val appContext: Context,
    /** 当前会话的产物写在哪，每次现问（用户随时会切任务）；没有会话时返回 null。 */
    private val sessionTarget: () -> SessionRef?,
    /** 录屏的循环跑在它上面（由 [BrowserSession] 给，比面板活得久）。 */
    private val scope: CoroutineScope,
    private val isUserTab: Boolean,
    private val onShownChanged: (Boolean) -> Unit,
) {
    var url by mutableStateOf<String?>(null)
        private set
    var progress by mutableIntStateOf(100)
        private set

    /** 一次导航什么时候算完：`open` 等它。 */
    private var loaded: CompletableDeferred<Unit>? = null

    /** 页面的标题和图标（标签页上显示）。 */
    var title by mutableStateOf<String?>(null)
        private set
    var favicon by mutableStateOf<Bitmap?>(null)
        private set

    /** 这一次导航里主框架出的错（网络错误、404 / 500 这些）；没有就是 null。模型从 browser_read / browser_state 里看得到。 */
    var lastError by mutableStateOf<String?>(null)
        private set

    /**
     * 模型标签当前生效的本地范围：与用户标签同源，是界面当前打开的任务的工作区（用户 2026-12-25 定，见 BrowserLocalWebPolicy.kt 文件头）；
     * 初始为 false，每条模型命令执行前由 [BrowserSession] 更新；界面没有打开任务时不放行本地文件。
     */
    @Volatile
    private var modelWorkspacePath: String? = null
    @Volatile
    private var modelAllowLocalFiles: Boolean = false

    private val localWebGuard = BrowserLocalWebGuard({
        if (isUserTab) {
            defaultBrowserLocalScope(appContext, sessionTarget()?.workspacePath, allowLocalFiles = true)
        } else {
            defaultBrowserLocalScope(appContext, modelWorkspacePath, allowLocalFiles = modelAllowLocalFiles)
        }
    })

    /** 只由 BrowserSession 对模型标签调用；用户标签不经过模型命令改范围。 */
    internal fun setModelLocalScope(workspacePath: String?, allowLocalFiles: Boolean) {
        modelWorkspacePath = workspacePath
        modelAllowLocalFiles = allowLocalFiles
    }

    /**
     * 现在的这个 WebView。网页的渲染进程没了会换成一个新的（见 [rebuild]），所以界面那边要用 `key` 包着它：
     * 实例换了，界面才会跟着换成新的那一个。
     */
    var webView by mutableStateOf(buildWebView())
        private set

    /** 截图、录屏、转 PDF（实现在 BrowserCapture），跟着当前的 WebView 走。 */
    private var capture: BrowserCapture = newCapture()

    /**
     * 调试三件套（1.7.4）的原生控制台环形缓冲：只放内存，导航 / 重建 / 销毁时清空。
     * 页面脚本那边的缓冲也在 WebView 自己里面（新文档自动清空）；两边的合并和脱敏在 [BrowserDiagnostics] 里做。
     */
    private val nativeConsole = NativeConsoleBuffer()

    private fun newCapture(): BrowserCapture = BrowserCapture(webView.context, webView, scope, evaluate = { script -> evaluate(script) }, sessionTarget = sessionTarget)

    private fun buildWebView(): WebView = WebView(appContext).apply {
        BrowserLocalWebGuard.ensureServiceWorkerPolicy()
        // 只在自己 bounds 里画（理由见 BrowserPane）。「裁剪到自身范围」那个开关不是公开接口，所以跟着布局把裁剪区域设成自己的大小。
        addOnLayoutChangeListener { view, _, _, right, bottom, _, _, _, _ -> view.clipBounds = Rect(0, 0, right, bottom) }
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        // P0-1：主 WebView 关闭 file:// 直接访问；本地 HTML 一律先转虚拟 https origin 由拦截器按 policy 供字节，不清 Cookie/存储/登录态。
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setSupportMultipleWindows(false)
        settings.setGeolocationEnabled(false)
        addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) {
                onShownChanged(true)
            }

            override fun onViewDetachedFromWindow(view: View) {
                onShownChanged(false)
            }
        })
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                onShouldOverrideLoad(view, request.url)

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                localWebGuard.intercept(request)

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                if (isDisallowedLocalPageUrl(url)) {
                    blockDisallowedLocalPage(view, url)
                    return
                }
                this@BrowserController.url = url
                this@BrowserController.lastError = null
                // 换了页面：上一页的控制台缓冲清掉（只放内存）；脚本状态随新文档自动重置，这里尽早注入一次。
                nativeConsole.clear()
                injectDebugScript()
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (isDisallowedLocalPageUrl(url)) {
                    blockDisallowedLocalPage(view, url)
                    return
                }
                this@BrowserController.url = url
                loaded?.complete(Unit)
                loaded = null
                // onPageStarted 那一次可能落在旧文档上（或者还没准备好）：结束时再兜底装一次（脚本自己幂等）。
                injectDebugScript()
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                // 单页应用 pushState / 历史后退前进也会走这里：本地页面若已不在当前允许范围立即拦下。
                if (isDisallowedLocalPageUrl(url)) {
                    blockDisallowedLocalPage(view, url)
                    return
                }
                this@BrowserController.url = url
            }

            // 证书出错时这里什么都不做：系统默认取消加载（不放开，这是 Google Play 的规定）。

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                this@BrowserController.lastError = "${error.errorCode}: ${error.description}"
                loaded?.completeExceptionally(BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "${error.errorCode}: ${error.description}"))
                loaded = null
            }

            /** 服务器/拦截器回的错误（403、404、500 这些）记下来；本地虚拟主框架 4xx 直接让 open 失败关闭抛 NAVIGATION_BLOCKED。 */
            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (!request.isForMainFrame) return
                this@BrowserController.lastError = "HTTP ${response.statusCode}"
                if (BrowserVirtualOriginMap.isLocalVirtualHost(request.url.host)) {
                    loaded?.completeExceptionally(
                        BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "local page request refused: HTTP ${response.statusCode}")
                    )
                    loaded = null
                }
            }

            /**
             * 网页的渲染进程没了（被系统回收，或者页面把它弄崩了）。不接这个回调的话整个 App 会跟着崩。
             * 返回 true 表示「处理了」：换一个新的 WebView，把刚才的地址重新打开（旧的那个不能再碰）。
             */
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.w(TAG, "browser renderer gone (crashed=${detail.didCrash()})，重建 WebView")
                view.post { if (view === webView) rebuild() }
                return true
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                this@BrowserController.progress = newProgress
            }

            override fun onReceivedTitle(view: WebView, title: String?) {
                this@BrowserController.title = title
            }

            override fun onReceivedIcon(view: WebView, icon: Bitmap?) {
                this@BrowserController.favicon = icon
            }

            override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean {
                Toast.makeText(view.context, message, Toast.LENGTH_SHORT).show()
                result.confirm()
                return true
            }

            /**
             * 控制台 / JS 报错的基线（1.7.4）：不受页面改写，回调可能很频繁、也可能不在主线程——
             * [NativeConsoleBuffer.add] 自己加锁，只做脱敏 / 截断 / 环形追加，不碰 View 和 Compose 状态。
             * 返回 true 表示由我们处理（不再往 logcat 打）。
             */
            override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                val level = when (consoleMessage.messageLevel()) {
                    ConsoleMessage.MessageLevel.ERROR -> "error"
                    ConsoleMessage.MessageLevel.WARNING -> "warn"
                    ConsoleMessage.MessageLevel.DEBUG -> "debug"
                    ConsoleMessage.MessageLevel.LOG, ConsoleMessage.MessageLevel.TIP -> "log"
                    else -> "log"
                }
                nativeConsole.add(
                    level = level,
                    message = consoleMessage.message().orEmpty(),
                    source = consoleMessage.sourceId().orEmpty(),
                    line = consoleMessage.lineNumber(),
                )
                return true
            }
        }
    }

    /** 界面没了的时候放掉 WebView（面板关掉不放，模型还能接着用）。 */
    fun destroy() {
        recordingHandle?.stop()
        nativeConsole.clear()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.stopLoading()
        webView.destroy()
    }

    /** 换一个新的 WebView（渲染进程没了之后）。录屏跟着停，刚才的地址重新打开；页面里操作过的状态不保留。 */
    private fun rebuild() {
        val address = url
        recordingHandle?.stop()
        recordingHandle = null
        recordingSince = null
        val old = webView
        (old.parent as? ViewGroup)?.removeView(old)
        runCatching { old.stopLoading(); old.destroy() }
        webView = buildWebView()
        capture = newCapture()
        nativeConsole.clear()
        title = null
        favicon = null
        if (!address.isNullOrBlank() && address != "about:blank") load(address)
    }

    /** 没加载页面时 WebView 的底色。 */
    fun setBackground(color: Int) {
        webView.setBackgroundColor(color)
    }

    /** 用户在地址栏里输入的：带协议的原样用；以 / 开头的当本地路径（先转虚拟 URL）；没写协议的当 https。 */
    fun navigate(input: String) {
        val text = input.trim()
        if (text.isEmpty() || text.contains(" ")) return
        load(
            when {
                text.contains("://") || text.startsWith("/") || text.startsWith("file:", ignoreCase = true) -> text
                else -> "https://$text"
            },
        )
    }

    /**
     * 本地 `file://` 或裸路径先经 `toVirtualUrl` 转虚拟 https origin，失败返回 null 由入口明确拒绝（绝不直接 load file://）；
     * 已是 `.zcode-workspace.invalid` 的虚拟地址也要重新过当前 policy 与绑定；普通 http/https 原样返回。
     */
    private fun resolveEntryUrl(target: String): String? {
        val text = target.trim()
        if (text.isEmpty() || '\u0000' in text) return null
        if (text.startsWith("/") || text.startsWith("file:", ignoreCase = true)) {
            return localWebGuard.toVirtualUrlForInput(text)
        }
        if (text.startsWith("about:")) return if (text == "about:blank") text else null
        val uri = runCatching { Uri.parse(text) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (BrowserVirtualOriginMap.isLocalVirtualHost(uri.host)) {
            if (scheme != "https" || !localWebGuard.isVirtualUrlCurrentlyAllowed(uri)) return null
            val detailed = localWebGuard.currentMapper().resolveVirtualDetailed(
                uri.scheme, uri.host, uri.encodedPath, uri.port, uri.userInfo != null,
            ) ?: return null
            return localWebGuard.currentMapper().toVirtualUrl(detailed.canonicalPath)
        }
        if (scheme != "http" && scheme != "https") return null
        return text
    }

    /** 加载一个地址（地址栏、用户预览跳转、重建恢复等）；本地入口转换失败明确拒绝（不加载并把原因写进 lastError）。 */
    fun load(target: String) {
        val address = resolveEntryUrl(target)
        if (address == null) {
            noteNavigationBlocked("navigation_blocked: local path/URL is outside the allowed scope or cannot be mapped: $target")
            return
        }
        if (!isLoadable(Uri.parse(address))) {
            noteNavigationBlocked("navigation_blocked: URL scheme or virtual origin is not allowed: $target")
            return
        }
        webView.loadUrl(address)
    }

    /** `shouldOverrideUrlLoading` 统一处理：file:// 先 toVirtualUrl 转换（失败明确拒绝），虚拟 host 复核绑定与 policy，普通 http/https 放行。 */
    private fun onShouldOverrideLoad(view: WebView, uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase()
        if (BrowserVirtualOriginMap.isLocalVirtualHost(uri.host)) {
            if (scheme == "https" && localWebGuard.isVirtualUrlCurrentlyAllowed(uri)) return false
            noteNavigationBlocked("navigation_blocked: virtual local URL is unregistered or outside current allowed scope: $uri")
            return true // 拦截，绝不把未注册/越界虚拟 host 交给网络层
        }
        if (scheme == "file") {
            val virtual = localWebGuard.toVirtualUrlForInput(uri.toString())
            if (virtual != null) {
                val vUri = runCatching { Uri.parse(virtual) }.getOrNull()
                if (vUri != null && isLoadable(vUri)) {
                    view.loadUrl(virtual)
                    return true
                }
            }
            noteNavigationBlocked("navigation_blocked: file:// URL cannot be mapped into allowed virtual scope: $uri")
            return true
        }
        if (scheme == "http" || scheme == "https") return false // 普通 http/https（含 127.0.0.1）不受影响
        return !isLoadable(uri)
    }

    /** 能直接 loadUrl 的地址：普通 http/https、about:blank，和当前范围内已通过映射的虚拟 https origin；不含直接 file://。 */
    private fun isLoadable(uri: Uri): Boolean = when (uri.scheme?.lowercase()) {
        "http", "https" -> {
            if (BrowserVirtualOriginMap.isLocalVirtualHost(uri.host)) {
                uri.scheme.equals("https", ignoreCase = true) && localWebGuard.isVirtualUrlCurrentlyAllowed(uri)
            } else true
        }
        "about" -> uri.toString() == "about:blank"
        else -> false
    }

    private fun isLocalUrlStringAllowedNow(urlString: String?): Boolean {
        if (urlString.isNullOrBlank()) return false
        val uri = runCatching { Uri.parse(urlString) }.getOrNull() ?: return false
        if (uri.scheme.equals("file", ignoreCase = true)) return false
        if (BrowserVirtualOriginMap.isLocalVirtualHost(uri.host)) return localWebGuard.isVirtualUrlCurrentlyAllowed(uri)
        return true
    }

    private fun isDisallowedLocalPageUrl(url: String?): Boolean =
        BrowserLocalWebDecider.isLocalPageUrlString(url) && !isLocalUrlStringAllowedNow(url)

    /** 历史后退/前进（含 BFCache 恢复）或 pushState 落到已不允许的本地地址时：停止加载并退到空白页，拒绝读取。 */
    private fun blockDisallowedLocalPage(view: WebView, attemptedUrl: String?) {
        val message = "navigation_blocked: local page is no longer inside the workspace open in the app / the allowed Download scope"
        this@BrowserController.lastError = message
        loaded?.completeExceptionally(BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, message))
        loaded = null
        view.stopLoading()
        view.post {
            runCatching {
                view.stopLoading()
                view.loadUrl("about:blank")
            }
        }
    }

    private fun noteNavigationBlocked(message: String) {
        this@BrowserController.lastError = message
    }

    /** 模型/页面工具在观察或操作页面前调用：本地页面必须仍在当前允许范围内（Download 授权撤销或绑定变化后立即失败关闭）。 */
    private fun ensureCurrentPageAllowed() {
        val current = webView.url
        if (isDisallowedLocalPageUrl(current)) {
            blockDisallowedLocalPage(webView, current)
            throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, lastError ?: "local page is outside current allowed scope")
        }
    }

    /** 界面工具条后退/前进/刷新（非协程入口）：刷新先查本地范围；后退/前进由 doUpdateVisitedHistory/onPageStarted 与 shouldInterceptRequest 兜底。 */
    fun userGo(action: String) {
        when (action) {
            "back" -> if (webView.canGoBack()) webView.goBack()
            "forward" -> if (webView.canGoForward()) webView.goForward()
            "reload" -> {
                if (isDisallowedLocalPageUrl(webView.url)) {
                    blockDisallowedLocalPage(webView, webView.url)
                    return
                }
                webView.reload()
            }
        }
    }

    internal suspend fun open(target: String): JsonObject {
        // 所有 file:// 与裸路径入口先 toVirtualUrl；转换失败明确抛 NAVIGATION_BLOCKED，绝不静默失败或退回 file://。
        val address = resolveEntryUrl(target)
            ?: throw BrowserFailure(
                BrowserTools.NAVIGATION_BLOCKED,
                "only http, https, about:blank and local files inside the workspace open in the app or the allowed Download/storage scope can be opened: $target",
            )
        if (!isLoadable(Uri.parse(address))) {
            throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "target URL is not allowed: $target")
        }
        val done = CompletableDeferred<Unit>()
        loaded = done
        webView.loadUrl(address)
        // 页面 15 秒还没加载完就按现状返回（很多页面一直有请求在飞）；主框架直接出错/403/404 才抛 NAVIGATION_BLOCKED。
        val failure = runCatching { withTimeoutOrNull(15_000) { done.await() } }.exceptionOrNull()
        if (failure is BrowserFailure) throw failure
        delay(300)
        return state()
    }

    internal suspend fun read(maxChars: Int): JsonObject {
        ensureCurrentPageAllowed()
        val page = evaluate(BrowserScripts.read(maxChars)) ?: jsonObj()
        return JsonObject(state() + page)
    }

    /** 点击：先把元素滚到视口中间，再在它的中心点发一次真实的触摸（和桌面版用 CDP 发真事件是一个意思）。 */
    internal suspend fun click(ref: String?, selector: String?): JsonObject {
        ensureCurrentPageAllowed()
        val hit = evaluate(BrowserScripts.resolve(BrowserScripts.query(ref, selector))) ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the page did not answer")
        if (hit.str("ok") != "true") throw BrowserFailure(BrowserTools.REF_NOT_FOUND, "no element matches ${ref?.let { "ref $it" } ?: selector ?: "anything"}")
        val x = hit["x"].asNumber()?.toFloat() ?: 0f
        val y = hit["y"].asNumber()?.toFloat() ?: 0f
        tap(x, y)
        delay(400)
        return state()
    }

    internal suspend fun type(ref: String?, selector: String?, text: String, submit: Boolean): JsonObject {
        ensureCurrentPageAllowed()
        val outcome = evaluate(BrowserScripts.type(BrowserScripts.query(ref, selector), text)) ?: jsonObj()
        if (outcome.str("ok") != "true") {
            val reason = outcome.str("reason") ?: "could not type"
            throw BrowserFailure(if (reason == "not_found") BrowserTools.REF_NOT_FOUND else BrowserTools.EXECUTION_ERROR, reason)
        }
        if (submit) pressEnter()
        delay(300)
        return JsonObject(state() + jsonObj("typed" to true))
    }

    internal suspend fun scroll(deltaY: Double?, to: String?): JsonObject {
        ensureCurrentPageAllowed()
        when {
            to == "top" || to == "bottom" -> evaluate(BrowserScripts.scrollToEdge(to == "top"))
            deltaY != null -> webView.scrollBy(0, (deltaY * scale()).toInt())
            else -> throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "give either deltaY or to")
        }
        delay(150)
        val page = evaluate(BrowserScripts.state())
        return jsonObj("ok" to true, "scrollY" to page?.get("scrollY"), "url" to webView.url)
    }

    /** 正在录屏时是开始的时间；没录是 null。界面拿它显示计时和按钮状态。 */
    var recordingSince by mutableStateOf<Long?>(null)
        private set
    private var recordingHandle: BrowserCapture.RecordingHandle? = null

    /** 用户按「截图」：把浏览器里当前看得见的画面存成一张 PNG，返回文件。 */
    suspend fun saveScreenshot(): File = capture.saveScreenshot()

    /**
     * 用户按「录屏」：开始录浏览器里的画面。再按一下调 [stopRecording]；面板收起、App 切到后台时会自动结束。
     * 结束时（不管成没成）回调一次 [onFinished]。
     */
    fun startRecording(onFinished: (Result<File>) -> Unit) {
        if (recordingHandle != null) return
        recordingSince = SystemClock.uptimeMillis()
        recordingHandle = capture.startRecording { result ->
            recordingHandle = null
            recordingSince = null
            onFinished(result)
        }
    }

    fun stopRecording() {
        recordingHandle?.stop()
    }

    internal suspend fun pdf(format: String, landscape: Boolean, scale: Double?, pages: String?, margins: Boolean): JsonObject {
        ensureCurrentPageAllowed()
        return capture.pdf(format, landscape, scale, pages, margins)
    }

    /**
     * 给模型的截图（`browser_screenshot`）。浏览器面板在窗口里显示着：截的就是现在的画面（点过、填过的状态都在）。
     * 面板没显示、或者 App 在后台窗口没画：截不到，改走离屏渲染（[OffscreenPageRenderer]）——把这个地址在后台重新加载画一遍，
     * 页面里的状态不会带过来。结果里 `mode` 写明是哪一种（`visible` / `offscreen`），
     * `captureMethod` 写明图是怎么取到像素的（`pixelCopy` / `capturePicture` / `offscreen`，见 [BrowserCapturePlan.CAPTURE_PIXEL_COPY] 那三个）：
     * 面板显示着也可能拷不到窗口、退到软件绘制（WebGL、视频的区域是空的），得让模型看得出来。
     *
     * 图存成 PNG（`path`）；`images` 是随结果直接发给模型看的几张小图（整页的长图只发前几片，见 [BrowserCapturePlan.inlineSlices]），
     * 这一段不在给模型看的文字里，由工具服务（engine/browser-mcp.mjs）拆成图片内容。
     *
     * @param width 只在离屏渲染时用得上：视口多宽（CSS 像素）。面板显示着时就是面板里现在的样子。
     */
    internal suspend fun screenshot(width: Double?, fullPage: Boolean): JsonObject = withContext(Dispatchers.Main.immediate) {
        ensureCurrentPageAllowed()
        val url = webView.url
        if (url.isNullOrBlank() || url == "about:blank") throw BrowserFailure(BrowserTools.RENDERER_UNREACHABLE, "no page has been opened yet: call browser_open first")
        val title = webView.title
        // 在窗口里、窗口可见、有大小：才算显示着，能截到现在的画面。
        val onScreen = webView.isShown && webView.windowVisibility == View.VISIBLE && webView.width > 0 && webView.height > 0
        // 面板显示着却截不到、要退到离屏重载的：原因写进日志（以前这一步是悄悄退的，1.5.8 起 PixelCopy 从没跑成过也没人发现）。
        var shot = if (onScreen) runCatching { capture.shot(fullPage) }.onFailure { Log.w(TAG, "the visible page could not be captured; rendering it offscreen instead", it) }.getOrNull() else null
        val mode: String
        if (shot != null) {
            mode = "visible"
        } else {
            mode = "offscreen"
            shot = try {
                OffscreenPageRenderer(webView.context, scope, localWebGuard).render(
                    url = url,
                    cssWidth = BrowserCapturePlan.offscreenCssWidth(width),
                    fullPage = fullPage,
                    isLoadable = { candidate -> isLoadable(candidate) },
                )
            } catch (problem: Throwable) {
                throw (problem as? BrowserFailure) ?: BrowserFailure(BrowserTools.EXECUTION_ERROR, problem.message ?: problem.toString())
            }
        }
        try {
            val file = capture.outputFile("预览", title)
            val (savedWidth, savedHeight) = capture.writePng(shot.bitmap, file)
            val images = capture.inlineJpegs(shot.bitmap)
            jsonObj(
                "path" to file.absolutePath,
                "width" to savedWidth,
                "height" to savedHeight,
                "fullPage" to fullPage,
                "tiles" to shot.tiles,
                "truncated" to shot.truncated,
                "mode" to mode,
                "captureMethod" to shot.method,
                "url" to url,
                "title" to title,
                "slices" to BrowserCapturePlan.inlineSliceCount(shot.bitmap.width, shot.bitmap.height),
                "images" to JsonArray(images),
            )
        } finally {
            shot.bitmap.recycle()
        }
    }

    /** 后退、前进、刷新（界面上一直有这三个键，模型以前只能靠重新打开）。等到页面停下来（或者 15 秒）再报告现在的样子。 */
    internal suspend fun go(action: String): JsonObject {
        ensureCurrentPageAllowed()
        when (action) {
            "back" -> if (!webView.canGoBack()) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "no page to go back to") else webView.goBack()
            "forward" -> if (!webView.canGoForward()) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "no page to go forward to") else webView.goForward()
            "reload" -> webView.reload()
            else -> throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "unknown action $action (back / forward / reload)")
        }
        awaitSettled(NAVIGATE_TIMEOUT_MS)
        ensureCurrentPageAllowed()
        return JsonObject(state() + jsonObj("ok" to true))
    }

    /**
     * 等页面里出现某个元素、某段文字（现代页面点了以后是异步渲染的，死等固定的一段时间不可靠）。
     * 等到了 `ok` 是 true；到时间还没有就是 false，不报错，由模型决定下一步。
     */
    internal suspend fun wait(selector: String?, text: String?, timeoutMs: Long): JsonObject {
        val deadline = SystemClock.uptimeMillis() + timeoutMs.coerceIn(100, WAIT_MAX_MS)
        while (true) {
            ensureCurrentPageAllowed()
            val probe = evaluate(BrowserScripts.wait(selector, text))
            if (probe?.str("found") == "true") return JsonObject(state() + jsonObj("ok" to true, "waited" to true))
            val reason = probe?.str("reason")?.takeIf { it.isNotBlank() }
            if (reason != null || SystemClock.uptimeMillis() >= deadline) return JsonObject(state() + jsonObj("ok" to false, "waited" to false, "reason" to (reason ?: "timed out")))
            delay(150)
        }
    }

    // ── 调试三件套 + browser_eval（1.7.4）────────────────────────────────────────

    private fun requirePageUrl(): String {
        ensureCurrentPageAllowed()
        val current = webView.url
        if (current.isNullOrBlank() || current == "about:blank") {
            throw BrowserFailure(BrowserTools.RENDERER_UNREACHABLE, "no page has been opened yet: call browser_open first")
        }
        return current
    }

    /**
     * 确认页面里装好了捕获脚本。注入时机是 onPageStarted / onPageFinished；这里兜底再装一次，
     * 并回读确认（evaluateJavascript 不回传脚本语法错误，只能看 API 在不在）。
     */
    private suspend fun ensureDebugScript(): Boolean {
        val probe = try {
            evaluate(BrowserDebugScripts.installedProbe())
        } catch (_: BrowserFailure) {
            return false
        }
        if (probe?.get("ready")?.isJsonTrue() == true) return true
        val injected = try {
            evaluate(BrowserDebugScripts.capture())
            true
        } catch (_: BrowserFailure) {
            false
        }
        if (!injected) return false
        val again = try {
            evaluate(BrowserDebugScripts.installedProbe())
        } catch (_: BrowserFailure) {
            return false
        }
        return again?.get("ready")?.isJsonTrue() == true
    }

    /** 在 onPageStarted / onPageFinished 里尽早装捕获脚本（已经装过就不重复注入 39 KB 的脚本）。 */
    private fun injectDebugScript() {
        val view = webView
        runCatching {
            view.evaluateJavascript(BrowserDebugScripts.installedBoolean()) { raw ->
                if (raw != "true" && raw != "\"true\"" && view === webView) {
                    runCatching { view.evaluateJavascript(BrowserDebugScripts.capture(), null) }
                }
            }
        }
    }

    /**
     * `browser_console`：原生 onConsoleMessage（基线，不受页面改写）+ 注入脚本的 console / error / unhandledrejection。
     * 脚本装不上或页面卡住时至少把原生缓冲回给模型；`clear` 先返回当前内容再清空（响应里带 cleared: true）。
     */
    internal suspend fun console(limit: Int, level: String, clear: Boolean): JsonObject {
        val url = requirePageUrl()
        val script = if (ensureDebugScript()) {
            runCatching { evaluate(BrowserDebugScripts.consoleDataCall()) }.getOrNull() ?: jsonObj()
        } else {
            jsonObj()
        }
        val report = BrowserDiagnostics.buildConsoleReport(
            url = url,
            native = nativeConsole.snapshot(),
            nativeDropped = nativeConsole.dropped(),
            script = script,
            limit = limit,
            level = level,
        )
        if (clear) {
            nativeConsole.clear()
            runCatching { evaluate(BrowserDebugScripts.clearSectionCall("console")) }
        }
        return if (clear) JsonObject(report + ("cleared" to JsonPrimitive(true))) else report
    }

    /**
     * `browser_network`：fetch / XHR 包装 + Resource Timing。只采请求级元数据（脱敏头、状态、耗时、大小），
     * 不采请求体 / 响应体（WebView 的 shouldInterceptRequest 没有响应回调），也绝不自己重发请求。
     */
    internal suspend fun network(limit: Int, filter: String, clear: Boolean): JsonObject {
        val url = requirePageUrl()
        if (!ensureDebugScript()) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the debug capture script could not be installed in this page")
        }
        val script = evaluate(BrowserDebugScripts.networkDataCall()) ?: jsonObj()
        val report = BrowserDiagnostics.buildNetworkReport(url, script, limit, filter)
        if (clear) runCatching { evaluate(BrowserDebugScripts.clearSectionCall("network")) }
        return if (clear) JsonObject(report + ("cleared" to JsonPrimitive(true))) else report
    }

    /**
     * `browser_dom`：不给 selector 回页面摘要；给了就回元素信息（selector 可以直接给 browser_read 的 ref，如 e3）。
     * `highlight` 会在页面里画一个临时的固定高亮框（下次调用 / 导航清掉）；离屏截图的页面是重新加载的，高亮带不过去。
     */
    internal suspend fun dom(selector: String?, maxChars: Int, highlight: Boolean): JsonObject {
        val url = requirePageUrl()
        if (!ensureDebugScript()) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the debug capture script could not be installed in this page")
        }
        val chosen = selector?.takeIf { it.isNotBlank() }
        val cap = maxChars.coerceIn(DiagnosticLimits.MIN_HTML, DiagnosticLimits.MAX_HTML)
        val page = if (chosen == null) {
            evaluate(BrowserDebugScripts.domSummaryCall(cap))
        } else {
            val ref = chosen.takeIf { REF_PATTERN.matches(it) }
            val query = BrowserScripts.query(ref, chosen) ?: chosen
            evaluate(BrowserDebugScripts.describeElementCall(query, cap, highlight))
        }
        if (page == null) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the page did not answer")
        return BrowserDiagnostics.sanitizeDomResult(page, url, chosen)
    }

    /**
     * `browser_eval`：在页面主框架里执行任意 JS（函数体，用 return 返回）。**每次都要用户确认**（不进免确认清单，见
     * engine/browser-bridge.mjs）。同步跑，不 await Promise；代码最多 8000 字；内部走 evaluate 的 20 秒超时。
     * 异常不回成桥错误，而是 `{ok:false, error}`（错误信息脱敏 / 截断）。
     */
    internal suspend fun eval(code: String, maxChars: Int): JsonObject {
        val url = requirePageUrl()
        if (code.isBlank()) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "code is required")
        if (code.length > DiagnosticLimits.MAX_EVAL_CODE) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "code is too long (${code.length} characters; max ${DiagnosticLimits.MAX_EVAL_CODE})")
        }
        if (!ensureDebugScript()) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the debug capture script could not be installed in this page")
        }
        val cap = maxChars.coerceIn(1, DiagnosticLimits.MAX_EVAL_CHARS)
        val page = evaluate(BrowserDebugScripts.evalCall(code, cap))
            ?: jsonObj("ok" to false, "value" to JsonNull, "truncated" to false, "error" to "the page did not answer (the code may have a syntax error, or the page is stuck)")
        val ok = page["ok"]?.isJsonTrue() == true
        val error = page.str("error")?.takeIf { it.isNotBlank() && it != "null" }?.let {
            DiagnosticRedaction.truncate(DiagnosticRedaction.redactText(it, false), 2000)
        }
        val value: JsonElement = page["value"] ?: JsonNull
        val map = LinkedHashMap<String, JsonElement>()
        map["url"] = JsonPrimitive(DiagnosticRedaction.redactUrl(url))
        map["ok"] = JsonPrimitive(ok)
        map["value"] = value
        map["truncated"] = JsonPrimitive(page["truncated"]?.isJsonTrue() == true)
        map["error"] = error?.let { JsonPrimitive(it) } ?: JsonNull
        return JsonObject(map)
    }

    internal fun state(): JsonObject = jsonObj(
        "url" to webView.url,
        "title" to (title ?: webView.title),
        "canGoBack" to webView.canGoBack(),
        "canGoForward" to webView.canGoForward(),
        "lastError" to lastError,
    )

    /** 脚本回来的结果装在盒子里：这样「脚本返回的不是对象」（正常，是 null）和「超时了」才分得开。 */
    private class Answer(val json: JsonObject?)

    /**
     * 在页面里跑一段脚本；脚本返回的是一段 JSON 文字（见 BrowserScripts）。
     * 页面卡死时回调可能永远不来，所以有上限：不设的话模型后面的每一条命令都会堵在这里。
     */
    private suspend fun evaluate(script: String): JsonObject? {
        val timedOut: Answer? = withTimeoutOrNull<Answer>(EVALUATE_TIMEOUT_MS) {
            suspendCancellableCoroutine<Answer> { continuation ->
                webView.evaluateJavascript(script) { raw ->
                    val result = runCatching {
                        val outer = Json.parseToJsonElement(raw ?: "null")
                        val inner = (outer as? JsonPrimitive)?.content?.let { Json.parseToJsonElement(it) } ?: outer
                        inner as? JsonObject
                    }.getOrNull()
                    if (continuation.isActive) continuation.resume(Answer(result))
                }
            }
        }
        val answer = timedOut ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the page did not answer within ${EVALUATE_TIMEOUT_MS / 1000} seconds (it may be stuck)")
        return answer.json
    }

    /** 等到页面不在加载，最多等 [timeoutMs]。单页应用在站内跳转不重新加载页面，所以两头各留一拍，不指望「加载完成」那一下。 */
    private suspend fun awaitSettled(timeoutMs: Long) {
        delay(200)
        val deadline = SystemClock.uptimeMillis() + timeoutMs
        while (progress < 100 && SystemClock.uptimeMillis() < deadline) delay(100)
        delay(200)
    }

    /**
     * 页面的 CSS 像素换算成 WebView 的像素要乘的比例。`WebView.getScale()` 虽然标了过时，但没有替代的取法
     * （官方文档到现在还是让用它换算），所以只在这一点上压掉过时提示。
     */
    @Suppress("DEPRECATION")
    private fun scale(): Float = webView.scale

    /** 在 WebView 的 (x, y)（CSS 像素）上点一下。 */
    private fun tap(x: Float, y: Float) {
        webView.requestFocusFromTouch()
        val ratio = scale()
        val down = SystemClock.uptimeMillis()
        val up = down + 60
        val properties = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER })
        val coordinates = arrayOf(MotionEvent.PointerCoords().apply { this.x = x * ratio; this.y = y * ratio })
        MotionEvent.obtain(down, down, MotionEvent.ACTION_DOWN, 1, properties, coordinates, 0, 0, 1f, 1f, 0, 0, 0, 0).let { webView.dispatchTouchEvent(it); it.recycle() }
        MotionEvent.obtain(down, up, MotionEvent.ACTION_UP, 1, properties, coordinates, 0, 0, 1f, 1f, 0, 0, 0, 0).let { webView.dispatchTouchEvent(it); it.recycle() }
    }

    private fun pressEnter() {
        val now = SystemClock.uptimeMillis()
        webView.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, 0))
        webView.dispatchKeyEvent(KeyEvent(now, now + 40, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER, 0))
    }

    private companion object {
        private const val TAG = "BrowserPane"

        /** 在页面里跑一段脚本最多等多久。 */
        const val EVALUATE_TIMEOUT_MS = 20_000L
        const val NAVIGATE_TIMEOUT_MS = 15_000L
        /** 等页面里的元素 / 文字最多等多久。 */
        const val WAIT_MAX_MS = 60_000L
        /** browser_dom 里把 browser_read 的 ref（e0、e1…）当成选择器时的形状。 */
        val REF_PATTERN = Regex("^e\\d+$")
    }
}
