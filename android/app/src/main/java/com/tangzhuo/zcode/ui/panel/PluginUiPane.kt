package com.tangzhuo.zcode.ui.panel

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Rect
import android.net.Uri
import android.util.Base64
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.PluginUiDocument
import com.tangzhuo.zcode.data.PluginUiSession
import com.tangzhuo.zcode.data.PluginUiTarget
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.ByteArrayInputStream
import java.util.TimeZone
import java.util.UUID

/**
 * 插件界面的面板（主内容区下半部分）：一页插件自己的网页，就是桌面版开在对话侧栏里的那个面板
 * （DeckCraft 的演示文稿编辑器是这一类）。网页归 [PluginUiController]（由 [PluginUiHost] 持有，面板收起也留着），
 * 这里只负责把它显示出来，外加准备中和出错两种状态。
 *
 * 模型调了插件的带界面工具（`open_editor` 这种）时，[PluginUiHost] 会自动把这个面板展开（上游 preferredDisplayMode
 * 为 fullscreen 的工具一有结果就自动开侧栏）；插件其余的工具要面板开着才干活，所以面板收起也不关页面。
 */
@Composable
fun PluginUiPane(model: AppModel, target: PluginUiTarget, modifier: Modifier = Modifier) {
    val session = model.pluginUi.session(target)
    val phase = session?.phase?.collectAsState()?.value ?: return
    val context = LocalContext.current
    val panelColor = ZCodeTheme.colors.panel
    when (val state = phase) {
        PluginUiSession.Phase.Preparing -> Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = ZCodeTheme.colors.foregroundSubtle)
                Text(Zh.PLUGIN_UI_LOADING, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.padding(top = 8.dp))
            }
        }

        is PluginUiSession.Phase.Failed -> Box(modifier.fillMaxSize().padding(16.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(Zh.PLUGIN_UI_LOAD_FAILED, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(state.message, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.padding(top = 4.dp, bottom = 12.dp))
                ZButton(Zh.PLUGIN_UI_RETRY, onClick = { model.pluginUi.retry(target) })
            }
        }

        is PluginUiSession.Phase.Ready, PluginUiSession.Phase.Running -> {
            val controller = remember(session) { model.pluginUi.controller(context, session) } ?: return
            // 宿主送给页面的消息：在这里收下来交给 WebView（必须在主线程上）。
            LaunchedEffect(session) { session.messages.collect { controller.post(it) } }
            // 还没加载页面的时候跟面板一个颜色（系统 WebView 默认是白的）。
            SideEffect { controller.setBackground(panelColor.toArgb()) }
            // 界面这边也裁到 WebView 自己的范围里（理由见 BrowserPane）。
            AndroidView(factory = { controller.webView }, modifier = Modifier.fillMaxSize().clip(RectangleShape))
        }
    }
    // 页面里点「导出」：宿主代为保存（系统的「保存到」对话框）。
    val save = model.pluginUi.pendingSave.collectAsState().value
    if (save != null) {
        val launcher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(save.mimeType)) { uri ->
            model.pluginUi.finishSave(save, uri, context)
        }
        LaunchedEffect(save) { launcher.launch(save.name) }
    }
}

/**
 * 一页插件界面的 WebView，只能在主线程上碰。
 *
 * 外壳页面和插件网页都由 [WebViewClient.shouldInterceptRequest] 就地供给：外壳只给顶层，插件网页只给 iframe 那一个地址，
 * 别的一律 404（桌面版也只供给这两个页面）。两个页面各带自己的内容安全策略（见 [PluginSandbox]）。
 */
@SuppressLint("SetJavaScriptEnabled")
class PluginUiController(
    context: Context,
    val session: PluginUiSession,
    document: PluginUiDocument,
    private val dark: Boolean,
    /** WebView 的尺寸变了（主线程上）。 */
    onViewport: (Int, Int) -> Unit = { _, _ -> },
) {
    private val sandboxId: String = UUID.randomUUID().toString()
    private val appIdentity = document.appIdentity
    private val shellHost = Uri.parse(PluginSandbox.shellOrigin(appIdentity)).host
    private val pluginHost = Uri.parse(PluginSandbox.pluginOrigin(appIdentity)).host
    private val pluginPath = "/instance/$sandboxId/index.html"
    private val meta = PluginSandbox.resourceMeta(document.meta)
    private val shellHtml = PluginSandbox.shellHtml(appIdentity, sandboxId, meta?.permissions.orEmpty()).toByteArray(Charsets.UTF_8)
    private val pluginHtml = PluginSandbox.withGraphicsLimitsShim(PluginSandbox.withTheme(document.html, dark)).toByteArray(Charsets.UTF_8)
    private val shellHeaders = mapOf(
        "Content-Security-Policy" to PluginSandbox.buildShellCsp(PluginSandbox.pluginOrigin(appIdentity)),
        "Cache-Control" to "no-store",
    )
    private val pluginHeaders = mapOf(
        "Content-Security-Policy" to PluginSandbox.buildPluginCsp(meta, PluginSandbox.shellOrigin(appIdentity)),
        "Cache-Control" to "no-store",
        "X-Content-Type-Options" to "nosniff",
    )

    private val page = object {
        /** 插件网页经外壳转来的消息（JSON 文本）。系统在别的线程上调它。 */
        @JavascriptInterface
        fun onPageMessage(text: String) {
            session.onPageMessage(text)
        }
    }

    init {
        // 可调试的包（调试包、诊断包）才打开 WebView 的远程调试，用来直接到插件页面的执行环境里查问题；正式包不开。
        if ((context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
    }

    val webView: WebView = WebView(context).apply {
        // 只在自己 bounds 里画（理由见 BrowserPane）。
        addOnLayoutChangeListener { view, _, _, right, bottom, _, _, _, _ ->
            view.clipBounds = Rect(0, 0, right, bottom)
            onViewport(right, bottom)
        }
        settings.javaScriptEnabled = true
        // 插件可以把偏好设置存在自己的源里；源的主机名带 appIdentity，和别的插件、别的工作区隔离。
        settings.domStorageEnabled = true
        settings.cacheMode = WebSettings.LOAD_NO_CACHE
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setSupportMultipleWindows(false)
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setGeolocationEnabled(false)
        addJavascriptInterface(page, "ZcodeHost")
        // 下载一律不接（桌面版在会话层直接拦掉）；页面自己的导出走 ui/download-file。
        setDownloadListener(object : android.webkit.DownloadListener {
            override fun onDownloadStart(url: String?, userAgent: String?, contentDisposition: String?, mimetype: String?, contentLength: Long) = Unit
        })
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // 顶层只许停在两个沙箱源里（上游 guestPolicy：其它导航一律拦）。
                val host = request.url.host
                return !(host == shellHost || host == pluginHost)
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url
                return when (url.host) {
                    shellHost -> if (request.isForMainFrame) respond(shellHtml, shellHeaders) else null
                    pluginHost -> if (url.path == pluginPath) respond(pluginHtml, pluginHeaders) else notFound()
                    else -> null
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                if (request.isForMainFrame) Log.w(TAG, "shell failed to load: ${error.errorCode} ${error.description}")
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                Log.d(TAG, "page ${consoleMessage.messageLevel()}: ${consoleMessage.message()}")
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                // 这里没有接系统权限那一套：页面声明的摄像头、麦克风、定位一律不给。
                request.deny()
            }

            override fun onJsAlert(view: WebView, url: String, message: String, result: android.webkit.JsResult): Boolean {
                Toast.makeText(view.context, message, Toast.LENGTH_SHORT).show()
                result.confirm()
                return true
            }
        }
        loadUrl(PluginSandbox.shellUrl(appIdentity, sandboxId))
    }

    /** 把宿主的一条消息（JSON 文本）交给外壳，外壳再转给插件网页。 */
    fun post(message: String) {
        webView.postWebMessage(WebMessage(message), Uri.parse("*"))
    }

    /** 没加载页面时 WebView 的底色。 */
    fun setBackground(color: Int) {
        webView.setBackgroundColor(color)
    }

    fun destroy() {
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.removeJavascriptInterface("ZcodeHost")
        webView.stopLoading()
        webView.destroy()
    }

    private fun respond(body: ByteArray, headers: Map<String, String>): WebResourceResponse =
        WebResourceResponse("text/html", "utf-8", 200, "OK", headers, ByteArrayInputStream(body))

    private fun notFound(): WebResourceResponse = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private companion object {
        const val TAG = "PluginUi"
    }
}

/** 握手时告诉页面的宿主环境（上游 buildPluginUiHostContext）。手机上：触屏、没有悬停，平台报 mobile；语言报界面语言（不是系统语言）。 */
internal fun pluginUiHostContext(dark: Boolean, width: Int, height: Int): JsonObject = jsonObj(
    "theme" to if (dark) "dark" else "light",
    "locale" to AppLanguage.current.tag,
    "displayMode" to "fullscreen",
    "availableDisplayModes" to JsonArray(listOf(JsonPrimitive("fullscreen"))),
    // 这块面板就是全屏的：页面自己占满，高度不用跟随内容。
    "containerDimensions" to jsonObj("width" to width, "maxHeight" to height),
    "safeAreaInsets" to jsonObj("top" to 0, "right" to 0, "bottom" to 0, "left" to 0),
    "platform" to "mobile",
    "userAgent" to "zcode",
    "timeZone" to TimeZone.getDefault().id,
    "deviceCapabilities" to jsonObj("hover" to false, "touch" to true),
)

/** 页面请求保存的一份文件（内容是 base64）。 */
class PluginUiSaveRequest(val name: String, val mimeType: String, private val base64: String) {
    /** 保存结果的回执。 */
    val done = kotlinx.coroutines.CompletableDeferred<Boolean>()

    fun writeTo(context: Context, uri: Uri): Boolean = runCatching {
        // 上游的单项上限。
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        require(bytes.size <= MAX_BYTES) { "file is too large" }
        context.contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: error("cannot open $uri")
        true
    }.getOrDefault(false)

    companion object {
        const val MAX_BYTES = 50 * 1024 * 1024
    }
}
