package com.tangzhuo.zcode.ui.panel

import android.content.Context
import androidx.annotation.MainThread
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.engine.BrowserBridgeClient
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 内置浏览器的常驻部分：和引擎里那条桥的连接、WebView、模型发来的命令的分发。由 AppModel 持有，
 * 面板（[BrowserPane]）只负责把这里的 WebView 显示出来。
 *
 * 面板关着的时候它照样在：模型还能接着操作已经打开的页面。只有「打开新页面」而面板没开时才自动把面板展开
 * （照上游 `packages/ui/src/hooks/useAppPanels.ts` 的 `revealSidePaneForCurrentOwner`：桌面版在打开网址时展开右侧面板，
 * 点击、输入这些不展开），用户可以再关上。说明见 `docs/02` 的「内置浏览器」。
 */
class BrowserSession(
    private val scope: CoroutineScope,
    private val reveal: () -> Unit,
    private val main: CoroutineDispatcher = Dispatchers.Main.immediate,
    /** 浏览器能看的本地文件范围（见 [browserLocalAccess]）。 */
    private val localAccess: () -> Pair<List<String>, Boolean>,
    /**
     * 这条桥顺带转的另一类命令：`install_apk`（引擎里的 `zc install` 请求安装自己编出来的 App）。
     * 只有界面进程能开系统的安装会话，所以借这条现成的桥。没给就不支持，回了 installation_unsupported。
     */
    private val installApk: (suspend (JsonObject) -> JsonObject)? = null,
) {
    /** 别的地方要在浏览器面板里打开的地址；面板看到它就加载，然后清掉。 */
    var pendingUrl by mutableStateOf<String?>(null)
        private set

    /** 在浏览器面板里打开一个地址（面板没开就展开），比如预览面板的「用内置浏览器打开」。 */
    fun load(url: String) {
        pendingUrl = url
        reveal()
    }

    fun consumePendingUrl() {
        pendingUrl = null
    }

    private val bridge = BrowserBridgeClient(scope)

    /** 现在的 WebView；面板第一次打开时才建，之后面板关了也留着（所以只能在主线程上碰）。 */
    private val current = MutableStateFlow<BrowserController?>(null)

    /** WebView 现在有没有被显示在面板里。 */
    private val shown = MutableStateFlow(false)

    private var pumping: Job? = null

    /** 引擎就绪了就连桥（桥断了、引擎重启后再调一次会重连），然后开始一条一条地执行模型发来的命令。 */
    fun connect(port: Int, token: String) {
        bridge.start(port, token)
        if (pumping == null) pumping = scope.launch(main) { pump() }
    }

    /** 面板一组合就调：没有 WebView 就建一个。 */
    @MainThread
    fun ensureController(context: Context): BrowserController =
        current.value ?: BrowserController(context, localAccess, scope) { shown.value = it }.also { current.value = it }

    /** 界面没了（Activity 销毁）：WebView 一起放掉，下次打开面板再建。 */
    @MainThread
    fun destroy() {
        current.value?.destroy()
        current.value = null
        shown.value = false
    }

    /** 一条一条地执行命令（同一页面上的操作本来就该排队），结果或原因都经桥回去。 */
    private suspend fun pump() {
        for (command in bridge.commands) {
            val id = command.str("id") ?: continue
            val outcome = runCatching { execute(command) }
            outcome.fold(
                onSuccess = { bridge.reply(id, true, it) },
                onFailure = { failure ->
                    val code = (failure as? BrowserFailure)?.code ?: BrowserTools.EXECUTION_ERROR
                    bridge.reply(id, false, error = jsonObj("code" to code, "message" to (failure.message ?: failure.toString())))
                },
            )
        }
    }

    private suspend fun execute(command: JsonObject): JsonObject {
        val args = command.sub("args") ?: jsonObj()
        val tool = command.str("tool")
        // 安装请求和网页无关，不用等 WebView：交给外面给的处理器（AppModel 里接的是 ApkInstaller）。
        if (tool == INSTALL_TOOL) {
            val install = installApk ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "this build cannot install apps")
            return withContext(Dispatchers.IO) { install(args) }
        }
        // 转 PDF 要先把整页滚一遍截下来：和打开网页一样等面板把 WebView 放上来（WebView 不在窗口里就截不到画面）。
        // 截图也想先截面板里现在的样子，所以同样把面板展开等一下；等不到（App 在后台）不报错，往下会改走离屏渲染。
        val controller = if (tool == BrowserTools.OPEN || tool == BrowserTools.PDF || tool == BrowserTools.SCREENSHOT) {
            // 打开新页面：面板没开就展开，等面板把 WebView 放上来（界面在后台时放不上来，按「够不到」回报）。
            reveal()
            withTimeoutOrNull(if (tool == BrowserTools.SCREENSHOT) SHOW_TIMEOUT_FOR_SHOT_MS else SHOW_TIMEOUT_MS) { shown.first { it } }
            current.value
        } else {
            current.value
        } ?: throw BrowserFailure(BrowserTools.RENDERER_UNREACHABLE, "no page has been opened yet: call browser_open first")
        return when (tool) {
            BrowserTools.OPEN -> controller.open(args.str("url").orEmpty())
            BrowserTools.READ -> controller.read(args["maxChars"].asNumber()?.toInt()?.takeIf { it > 0 } ?: 8000)
            BrowserTools.CLICK -> controller.click(args.str("ref"), args.str("selector"))
            BrowserTools.TYPE -> controller.type(args.str("ref"), args.str("selector"), args.str("text").orEmpty(), args["submit"] == JsonPrimitive(true))
            BrowserTools.SCROLL -> controller.scroll(args["deltaY"].asNumber(), args.str("to"))
            BrowserTools.STATE -> controller.state()
            BrowserTools.PDF -> controller.pdf(
                format = args.str("format") ?: "a4",
                landscape = args["landscape"].isJsonTrue(),
                scale = args["scale"].asNumber(),
                pages = args.str("pages"),
                margins = args["margins"].isJsonTrue(),
            )
            BrowserTools.SCREENSHOT -> controller.screenshot(args["width"].asNumber(), args["fullPage"].isJsonTrue())
            else -> throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "unknown tool $tool")
        }
    }

    private companion object {
        /** 等面板把 WebView 放上来的最长时间。 */
        const val SHOW_TIMEOUT_MS = 15_000L
        /** 截图等多久：面板开着就是一转眼的事；等不到多半是 App 在后台，不白等——下面还有离屏渲染这条路。 */
        const val SHOW_TIMEOUT_FOR_SHOT_MS = 4_000L

        /** 引擎那边 `zc install` 发来的命令名（engine/build-tools/cli.mjs）。 */
        const val INSTALL_TOOL = "install_apk"
    }
}
