package com.tangzhuo.zcode.ui.account

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Message
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AccountState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * App 内的授权页（Q25 版，用户 2026-12-05 实测后改）。点「授权登录」后，Z.ai 的授权网页在 App 自己的这一页里打开
 * （系统的 WebView，只是这一个网页，不是拿 WebView 做 App 的界面）。
 *
 * 原来的做法是交给系统浏览器，等网页跳回 `zcode://oauth/callback`。Q25 上的 Chrome 对这种自定义协议的跳转不会自动执行
 * ——系统日志里一次都没出现过这个地址的启动——用户输完密码停在浏览器里回不来，只能从最近任务里切回来，再靠轮询补登。
 * 现在网页一跳到回调地址，这里当场就接住交给账号那边，登录立刻完成、这一页自己关掉。
 *
 * 顶条上留了「刷新」和「在浏览器中打开」：想用浏览器里存的密码，或者网页在 App 里打不开，就交还给系统浏览器，
 * 之后的流程和原来一样（回到 App 后由深链或轮询收尾）。系统返回键：网页还能后退就后退，否则关掉这一页（放弃这次登录）。
 */
@Composable
fun OAuthPage(model: AppModel, url: String) {
    val state by model.account.state.collectAsStateWithLifecycle()
    var loading by remember { mutableStateOf(true) }
    var progress by remember { mutableIntStateOf(0) }
    var currentUrl by remember { mutableStateOf(url) }
    var failed by remember { mutableStateOf<String?>(null) }
    var webView by remember { mutableStateOf<WebView?>(null) }

    // 登录成功这一页就没有必要留着了。
    LaunchedEffect(state) { if (state is AccountState.SignedIn) model.closeOauthPage() }

    /** 返回键和左上角的箭头：网页还能后退就后退，否则关掉这一页。 */
    fun back() {
        val view = webView
        if (view != null && view.canGoBack()) view.goBack() else model.closeOauthPage()
    }

    // 在登录页自己的返回处理之后组合，所以系统的返回键先走到这里。
    BackHandler { back() }

    val material = MaterialTheme.colorScheme
    val doodle = DoodleTheme.colors
    Column(Modifier.fillMaxSize().background(material.background)) {
        Row(Modifier.fillMaxWidth().height(40.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            ZIconButton(ZIcons.ArrowLeft, onClick = ::back, contentDescription = Texts.OAUTH_BACK)
            Text(
                hostOf(currentUrl),
                style = ZCodeType.uiBaseMedium,
                color = doodle.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
            )
            ZIconButton(ZIcons.RefreshCw, onClick = { failed = null; webView?.reload() }, contentDescription = Zh.COMMON_RETRY)
            ZIconButton(ZIcons.ExternalLink, onClick = { model.openOauthInBrowser(currentUrl) }, contentDescription = Zh.CHAT_PREVIEW_CARDS_OPEN_EXTERNAL)
        }
        if (loading) LinearProgressIndicator(progress = { progress / 100f }, modifier = Modifier.fillMaxWidth().height(2.dp))
        failed?.let { reason ->
            Column(Modifier.fillMaxWidth().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(Zh.LOGIN_OAUTH_LOGIN_FAILURE, style = ZCodeType.uiLg, color = doodle.ink)
                Text(reason, style = ZCodeType.uiBase, color = material.onSurfaceVariant, textAlign = TextAlign.Center)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ZButton(Zh.COMMON_RETRY, onClick = { failed = null; webView?.reload() })
                    ZButton(Zh.CHAT_PREVIEW_CARDS_OPEN_EXTERNAL, outline = true, onClick = { model.openOauthInBrowser(currentUrl) })
                }
            }
        }
        // 网页只在自己的范围里画。系统的 WebView 没加载过页面时会把它所在裁剪区域里的东西整个清掉，而 Compose 放原生 View 的
        // 容器默认不裁剪，所以两头都裁（见 docs/03「系统 WebView 放进 Compose 必须裁剪到它自己的范围」）。
        AndroidView(
            modifier = Modifier.fillMaxWidth().weight(1f).clip(RectangleShape),
            factory = { context ->
                makeWebView(
                    context,
                    model,
                    onLoading = { loading = it },
                    onProgress = { progress = it },
                    onUrl = { currentUrl = it; failed = null },
                    onFailed = { loading = false; failed = it },
                ).also { view -> view.loadUrl(url) }
            },
            update = { view -> webView = view },
            onRelease = { view -> view.destroy() },
        )
    }
}

/** 顶条上显示的主机名（比如 zchat.z.ai）；解析不出来就显示「连接使用」。 */
private fun hostOf(url: String): String = runCatching { android.net.Uri.parse(url).host }.getOrNull()?.takeIf { it.isNotBlank() } ?: Zh.APP_LOGIN

/**
 * 登录用的 WebView：开 JavaScript 和本地存储；网页要新开窗口（有的登录流程会 window.open）也在同一个页面里打开；
 * 主框架一跳到回调地址就交给账号那边，别的非网页协议（应用链接、应用商店）不在 App 里打开。
 */
@SuppressLint("SetJavaScriptEnabled")
private fun makeWebView(
    context: android.content.Context,
    model: AppModel,
    onLoading: (Boolean) -> Unit,
    onProgress: (Int) -> Unit,
    onUrl: (String) -> Unit,
    onFailed: (String?) -> Unit,
): WebView = WebView(context).apply {
    with(settings) {
        javaScriptEnabled = true
        domStorageEnabled = true
        // 网页用 window.open 打开新页面时，交给 onCreateWindow。
        setSupportMultipleWindows(true)
        javaScriptCanOpenWindowsAutomatically = true
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
    setBackgroundColor(android.graphics.Color.TRANSPARENT)
    // 只在布局给它的范围里画（见上面）。
    addOnLayoutChangeListener { view: View, _, _, right, bottom, _, _, _, _ -> view.clipBounds = Rect(0, 0, right, bottom) }
    webChromeClient = object : WebChromeClient() {
        override fun onProgressChanged(view: WebView, newProgress: Int) {
            onProgress(newProgress)
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            // 给网页一个临时的空 WebView 接住它要打开的地址，再让主 WebView 去加载，然后把这个临时的销毁。
            val probe = WebView(view.context)
            probe.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(temp: WebView, request: WebResourceRequest): Boolean {
                    view.loadUrl(request.url.toString())
                    temp.destroy()
                    return true
                }
            }
            (resultMsg.obj as? WebView.WebViewTransport)?.webView = probe
            resultMsg.sendToTarget()
            return true
        }
    }
    webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val target = request.url
            // 授权完成：网页跳回了 ZCode 的回调地址。交给账号那边，这一页不加载它。
            if (target.scheme == "zcode" && target.host == "oauth" && target.path == "/callback") {
                model.account.handleCallback(target.toString())
                return true
            }
            val scheme = target.scheme
            if (scheme == "http" || scheme == "https") {
                onUrl(target.toString())
                return false
            }
            // 别的协议（应用链接、应用商店这些）不在 App 里打开。
            return true
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            onLoading(true)
        }

        override fun onPageFinished(view: WebView, url: String) {
            onLoading(false)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) onFailed(error.description?.toString()?.takeIf { it.isNotBlank() })
        }
    }
}
