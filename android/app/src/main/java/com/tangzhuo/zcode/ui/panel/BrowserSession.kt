package com.tangzhuo.zcode.ui.panel

import android.content.Context
import android.os.SystemClock
import androidx.annotation.MainThread
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.engine.BrowserBridgeClient
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

/** 浏览器里的一个标签页：一个 WebView，加上它是谁的。 */
class BrowserTab internal constructor(
    val id: String,
    /** 用户的（界面上的「+」建的），还是模型的（哪个模型进程建的）。 */
    val owner: Owner,
    /** 建它的模型进程（每个 MCP 进程启动时生成一个，随每条命令带来）；用户的标签是 null。 */
    val clientId: String?,
    internal val controller: BrowserController,
) {
    enum class Owner { User, Model }

    /** 最后一次被看到或者被动过的时间：关掉当前标签之后显示最近用过的那个。 */
    internal var lastActiveAt: Long = SystemClock.uptimeMillis()

    internal fun touch() {
        lastActiveAt = SystemClock.uptimeMillis()
    }
}

/**
 * 内置浏览器的常驻部分：和引擎里那条桥的连接、标签页、模型发来的命令的分发。由 AppModel 持有，
 * 面板（[BrowserPane]）只负责把当前标签的 WebView 显示出来。面板关着的时候它照样在，模型还能接着操作。
 *
 * 标签页是「两槽 + 所有权」（用户 2026-12-08 提的，照桌面版的经验精简）：
 *  - 手机上一共最多开 [MAX_TABS] 个，再多内存吃不住；
 *  - 用户在界面上建的标签是用户的，模型建的（`browser_tabs new`、`browser_open` 的 `newTab`）是模型的；
 *    模型**只动得了自己的标签**：关不掉、切不了用户正在看的页面（`browser_tabs` 里越权会回 `not_owned`）；
 *  - 每个模型进程记着自己的「当前标签」，别的工具（读、点、输、截图）都落在它上面，不用每一步都报标签 ID；
 *  - 用户正看着自己的页面时，模型 `browser_open` 不把面板抢过去：页面在模型的标签里照常加载。
 *    面板没开、或者面板上显示的本来就是模型的标签时，才展开面板、切过去（用户可以再关上）——
 *    照上游 `packages/ui/src/hooks/useAppPanels.ts` 的 `revealSidePaneForCurrentOwner`；
 *  - 用户还没有自己的标签、两个槽又都被模型占着时，面板显示最近用过的那个标签：不新建，也不关模型的页面
 *    （打开面板不能失败，见 [userTab]）；
 *  - 点、输、截图不展开面板；截图面板没显示时走离屏渲染。
 *
 * 说明见 `docs/02` 的「内置浏览器」。
 */
class BrowserSession(
    private val scope: CoroutineScope,
    /** 建标签页（WebView）用的上下文：模型的标签可能在面板从没打开过的时候就要建。只用它的 applicationContext。 */
    private val context: Context,
    private val reveal: () -> Unit,
    private val main: CoroutineDispatcher = Dispatchers.Main.immediate,
    /**
     * 当前会话的工作区 + 会话 ID：截图、录屏、转 PDF、文档截图都写进它下面的 `.zcode/artifacts/<会话ID>/`（见 [BrowserOutputDir]）。
     * 每次现问：用户随时会切任务；没有会话（浏览器面板在没有任务的页面上用）返回 null，退回 App 专属的外部目录。
     */
    private val sessionTarget: () -> SessionRef?,
    /** `document_screenshot` 能读的目录（工作区、下载文件夹那些，见 [DocumentViewer.roots]）。 */
    private val documentRoots: () -> List<String>,
    /**
     * 这条桥顺带转的另一类命令：`install_apk`（引擎里的 `zc install` 请求安装自己编出来的 App）。
     * 只有界面进程能开系统的安装会话，所以借这条现成的桥。没给就不支持，回了 installation_unsupported。
     */
    private val installApk: (suspend (JsonObject) -> JsonObject)? = null,
) {
    /** 别的地方要在浏览器面板里打开的地址；面板看到它就在用户的标签里加载，然后清掉。 */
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

    private val appContext = context.applicationContext
    private val bridge = BrowserBridgeClient(scope)

    /** 现在开着的标签页（最多 [MAX_TABS] 个）。 */
    val tabs = mutableStateListOf<BrowserTab>()

    /** 面板上正显示的标签；还没显示过、或者都关了就是 null。 */
    var activeTabId by mutableStateOf<String?>(null)
        private set

    val activeTab: BrowserTab?
        get() = tabs.firstOrNull { it.id == activeTabId }

    /** 最近用过的那个标签：关掉当前标签之后、或者两个槽都被模型占着时，面板显示它。 */
    val recentTab: BrowserTab?
        get() = tabs.maxByOrNull { it.lastActiveAt }

    /** 哪些标签的 WebView 此刻真的在窗口里。 */
    private val shown = mutableStateListOf<String>()

    /** 每个模型进程当前在用哪个标签（进程 ID → 标签 ID）。 */
    private val modelCurrent = HashMap<String, String>()

    private var nextTabNumber = 1
    private var pumping: Job? = null

    /** 引擎就绪了就连桥（桥断了、引擎重启后再调一次会重连），然后开始一条一条地执行模型发来的命令。 */
    fun connect(port: Int, token: String) {
        bridge.start(port, token)
        if (pumping == null) pumping = scope.launch(main) { pump() }
    }

    /**
     * 用户的标签：有就用那个（地址栏、预览面板的「用内置浏览器打开」都落在它上）；没有、还有空位就建一个。
     * 两个槽都被模型占着时返回最近用过的那个标签：不新建，也不去关模型正在用的页面——
     * 打开面板这个动作不能失败（1.6.0 正式包在这里崩过一次）。
     */
    @MainThread
    fun userTab(): BrowserTab =
        userTabOrRecent(tabs, isUser = { it.owner == BrowserTab.Owner.User }, canCreate = tabs.size < MAX_TABS) { it.lastActiveAt }
            ?: addTab(BrowserTab.Owner.User, null)

    /** 用户按「+」：再建一个标签。开到上限了抛 [BrowserFailure]（[BrowserTools.TOO_MANY_TABS]）。 */
    @MainThread
    fun newUserTab(): BrowserTab = addTab(BrowserTab.Owner.User, null)

    @MainThread
    private fun addTab(owner: BrowserTab.Owner, clientId: String?): BrowserTab {
        if (tabs.size >= MAX_TABS) throw BrowserFailure(BrowserTools.TOO_MANY_TABS, "at most $MAX_TABS tabs can be open at once: close one first")
        var controller: BrowserController? = null
        val created = BrowserController(
            appContext = appContext,
            sessionTarget = sessionTarget,
            scope = scope,
            isUserTab = owner == BrowserTab.Owner.User,
        ) { isShown -> controller?.let { shownChanged(it, isShown) } }
        controller = created
        val tab = BrowserTab("t${nextTabNumber++}", owner, clientId, created)
        tabs += tab
        return tab
    }

    private fun shownChanged(controller: BrowserController, isShown: Boolean) {
        val tab = tabs.firstOrNull { it.controller === controller } ?: return
        if (isShown) {
            shown.remove(tab.id)
            shown += tab.id
            tab.touch()
        } else {
            shown.remove(tab.id)
        }
    }

    /** 用户点标签栏上的某一个。 */
    @MainThread
    fun activate(tab: BrowserTab) {
        if (tab !in tabs) return
        activeTabId = tab.id
        tab.touch()
        if (tab.owner == BrowserTab.Owner.Model) tab.clientId?.let { modelCurrent[it] = tab.id }
    }

    /** 关一个标签（用户在界面上关，或者模型关自己的）。最后一个不关：界面上得留一页。 */
    @MainThread
    fun close(tab: BrowserTab) {
        if (tabs.size <= 1 || tab !in tabs) return
        tabs.remove(tab)
        tab.controller.destroy()
        modelCurrent.entries.removeAll { it.value == tab.id }
        if (activeTabId == tab.id) activeTabId = recentTab?.id
    }

    /** 界面没了（Activity 销毁）：WebView 一起放掉，下次打开面板再建。 */
    @MainThread
    fun destroy() {
        tabs.forEach { it.controller.destroy() }
        tabs.clear()
        modelCurrent.clear()
        shown.clear()
        activeTabId = null
    }

    /** 模型这一路当前该用哪个标签：它自己上一次用的那个；还没有就现建一个自己的（用户的标签它不动）。 */
    private fun modelTab(clientId: String?): BrowserTab {
        clientId?.let { id -> modelCurrent[id] }?.let { current -> tabs.firstOrNull { it.id == current } }?.let { return it }
        return addTab(BrowserTab.Owner.Model, clientId).also { tab -> clientId?.let { modelCurrent[it] = tab.id } }
    }

    private fun isMine(tab: BrowserTab, clientId: String?): Boolean =
        tab.owner == BrowserTab.Owner.Model && (clientId == null || tab.clientId == clientId)

    /** 模型能不能看见用户的页面正显示在面板上：能的话就不去抢。 */
    private fun userIsWatching(): Boolean = activeTab?.owner == BrowserTab.Owner.User && activeTabId?.let { it in shown } == true

    /** 等这个标签的 WebView 被放进窗口，最多等 [timeoutMs]；界面在后台时放不上来，返回 false。 */
    private suspend fun awaitShown(tab: BrowserTab, timeoutMs: Long): Boolean {
        val deadline = SystemClock.uptimeMillis() + timeoutMs
        while (tab.id !in shown && SystemClock.uptimeMillis() < deadline) delay(100)
        return tab.id in shown
    }

    /**
     * 一条一条地执行命令（同一页面上的操作本来就该排队），结果或原因都经桥回去。
     * 每条命令有时限：到点这一条就取消、按超时回，后面的接着来。以前没有上限，页面卡死一次，后面全堵住；
     * 而且桥那边超时只是让模型别等了，界面这边的操作几秒后还是会真的发生。
     */
    private suspend fun pump() {
        for (command in bridge.commands) {
            val id = command.str("id") ?: continue
            val timeout = timeoutFor(command.str("tool"))
            val outcome = runCatching {
                withTimeoutOrNull(timeout) { execute(command) }
                    ?: throw BrowserFailure(TIMEOUT, "the operation did not finish within ${timeout / 1000} seconds")
            }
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
        val rawArgs = command.sub("args") ?: jsonObj()
        // 剥掉桥内部上下文参数后再交给工具处理（工具只看自己的参数，绝不从 args 里读工作区）。
        val args = JsonObject(rawArgs.filterKeys { it != BROWSER_HOST_CONTEXT_ARG_KEY })
        val tool = command.str("tool")
        // 安装请求和网页无关，不用等 WebView：交给外面给的处理器（AppModel 里接的是 ApkInstaller）。
        if (tool == INSTALL_TOOL) {
            val install = installApk ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "this build cannot install apps")
            return withContext(Dispatchers.IO) { install(args) }
        }
        // 文档工具保持原有固定 documentRoots 范围与 appassets.androidplatform.net 渲染，不随网页本地 scope 放宽或收紧。
        if (tool == BrowserTools.DOCUMENT_SCREENSHOT) return documentScreenshot(args)
        if (tool == BrowserTools.DOCUMENT_PDF) return documentPdf(args)

        val clientId = command.str("clientId")?.takeIf { it.isNotBlank() }
        if (tool == BrowserTools.TABS) return tabsCommand(clientId, args)

        val tab = if (tool == BrowserTools.OPEN && args["newTab"] == JsonPrimitive(true)) addTab(BrowserTab.Owner.Model, clientId) else modelTab(clientId)
        if (tool == BrowserTools.OPEN && clientId != null) modelCurrent[clientId] = tab.id
        // 模型标签的本地范围与用户标签同源：界面当前打开的任务的工作区（用户 2026-12-25 定，口径见 BrowserLocalWebPolicy.kt 文件头）。
        // 不从工具 args 取工作区；路径策略照旧拒绝 App 私有目录、秘密目录和别的工作区。界面没有打开任务时不放行本地文件。
        val localWorkspace = sessionTarget()?.workspacePath?.takeIf { it.isNotBlank() }
        tab.controller.setModelLocalScope(localWorkspace, localWorkspace != null)

        when (tool) {
            BrowserTools.OPEN -> {
                // 用户正看着自己的页面：不抢。页面在模型的标签里照常加载（WebView 不在窗口里也能加载）。
                if (!userIsWatching()) {
                    activate(tab)
                    reveal()
                    awaitShown(tab, SHOW_TIMEOUT_MS)
                }
            }
            // 转 PDF 要先把整页滚一遍截下来，WebView 必须在窗口里。它没有离屏这条路：用户在看自己的页面时如实告诉模型，
            // 让它改用截图（截图在后台也能做），而不是把用户正看的那一页换掉。
            BrowserTools.PDF -> {
                if (tab.id !in shown) {
                    if (userIsWatching()) {
                        throw BrowserFailure(BrowserTools.RENDERER_UNREACHABLE, "the page is not on screen because the user is looking at another tab: use browser_screenshot (it works in the background) or ask the user to open the browser panel")
                    }
                    activate(tab)
                    reveal()
                    if (!awaitShown(tab, SHOW_TIMEOUT_MS)) {
                        throw BrowserFailure(BrowserTools.RENDERER_UNREACHABLE, "the page is not on screen: bring the app to the foreground and open the browser panel")
                    }
                }
            }
            else -> Unit
        }

        val controller = tab.controller
        val result = when (tool) {
            BrowserTools.OPEN -> controller.open(args.str("url").orEmpty())
            BrowserTools.READ -> controller.read(args["maxChars"].asNumber()?.toInt()?.takeIf { it > 0 } ?: 8000)
            BrowserTools.CLICK -> controller.click(args.str("ref"), args.str("selector"))
            BrowserTools.TYPE -> controller.type(args.str("ref"), args.str("selector"), args.str("text").orEmpty(), args["submit"] == JsonPrimitive(true))
            BrowserTools.SCROLL -> controller.scroll(args["deltaY"].asNumber(), args.str("to"))
            BrowserTools.STATE -> controller.state()
            BrowserTools.NAVIGATE -> controller.go(args.str("action").orEmpty())
            BrowserTools.WAIT -> controller.wait(args.str("selector"), args.str("text"), args["timeoutMs"].asNumber()?.toLong()?.takeIf { it > 0 } ?: DEFAULT_WAIT_MS)
            BrowserTools.PDF -> controller.pdf(
                format = args.str("format") ?: "a4",
                landscape = args["landscape"].isJsonTrue(),
                scale = args["scale"].asNumber(),
                pages = args.str("pages"),
                margins = args["margins"].isJsonTrue(),
            )
            BrowserTools.SCREENSHOT -> controller.screenshot(args["width"].asNumber(), args["fullPage"].isJsonTrue())
            // 1.7.4 调试三件套（只读）+ 执行页面 JS（每次审批，由 ZCode 的权限清单决定，这里只负责执行）。
            BrowserTools.CONSOLE -> controller.console(
                limit = args["limit"].asNumber()?.toInt()?.coerceIn(1, DiagnosticLimits.MAX_LIMIT) ?: DiagnosticLimits.DEFAULT_LIMIT,
                level = args.str("level") ?: "all",
                clear = args["clear"].isJsonTrue(),
            )
            BrowserTools.NETWORK -> controller.network(
                limit = args["limit"].asNumber()?.toInt()?.coerceIn(1, DiagnosticLimits.MAX_LIMIT) ?: DiagnosticLimits.DEFAULT_LIMIT,
                filter = args.str("filter") ?: "all",
                clear = args["clear"].isJsonTrue(),
            )
            BrowserTools.DOM -> controller.dom(
                selector = args.str("selector")?.trim()?.takeIf { it.isNotEmpty() },
                maxChars = args["maxChars"].asNumber()?.toInt()?.coerceIn(DiagnosticLimits.MIN_HTML, DiagnosticLimits.MAX_HTML) ?: DiagnosticLimits.MAX_HTML_DEFAULT,
                highlight = args["highlight"].isJsonTrue(),
            )
            BrowserTools.EVAL -> controller.eval(
                code = args.str("code").orEmpty(),
                maxChars = args["maxChars"].asNumber()?.toInt()?.coerceIn(1, DiagnosticLimits.MAX_EVAL_CHARS) ?: DiagnosticLimits.DEFAULT_EVAL_CHARS,
            )
            else -> throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "unknown tool $tool")
        }
        // 每个结果都带上标签 ID，模型核对得上自己刚才动的是哪一页。
        tab.touch()
        return JsonObject(result + ("tabId" to JsonPrimitive(tab.id)))
    }

    /**
     * 这次画出来的图放哪：当前会话的 `.zcode/artifacts/<会话ID>/`，没有会话时退回 App 专属的外部目录
     * （和浏览器截图、录屏、PDF 同一套，见 [BrowserOutputDir]）。
     */
    private fun artifactsDir(): File = BrowserOutputDir(appContext).resolve(sessionTarget())

    /**
     * `document_pdf`（1.6.1）：把一份文档（PDF / Word / Excel / PPT）或一张图片转成 PDF 文件。
     *
     * 文件范围校验和 [documentScreenshot] 是**同一段**：只读 [documentRoots] 里的文件，范围外回 NAVIGATION_BLOCKED，
     * 话术也一模一样。真正的渲染和写文件在 [DocumentPdfExport]（离屏 WebView 画每一页 + 系统的 PdfDocument）；
     * 输出只写进本次会话的产物目录（[artifactsDir]，也就是 `.zcode/artifacts/<会话ID>/`）。
     */
    private suspend fun documentPdf(args: JsonObject): JsonObject = withContext(main) {
        val path = args.str("path")?.trim().orEmpty()
        if (path.isEmpty()) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "缺少 path 参数：要看的文档的绝对路径")
        if (!File(path).isFile) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "找不到这个文件：$path")
        if (DocumentViewer.isLegacy(path)) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "旧版 Office 格式（.doc / .xls / .ppt）画不出来：先在电脑上另存为新格式")
        }
        val image = DocumentViewer.isImage(path)
        if (!image && !DocumentViewer.isDocument(path)) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "这个工具只画 PDF、Word、Excel、PPT 和图片（png / jpg / webp / gif）")
        }
        val real = runCatching { File(path).canonicalPath }.getOrNull()
            ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "路径看不懂：$path")
        val roots = documentRoots()
        if (roots.none { real == it || real.startsWith(it.trimEnd('/') + "/") }) {
            throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "只画工作区和下载文件夹里的文档：$path")
        }
        DocumentPdfExport(context, scope, roots, artifactsDir()).export(real, args)
    }

    /**
     * `document_screenshot`：把一份文档的某一页、或者一张图片，画成图（1.5.9 只能画文档第一页；1.6.0 起可以指定页，也能看图片）。
     * 文档用查看文档的那套网页库（[DocumentViewer]）离屏渲染；**图片不走 WebView**，直接用系统解码器读——
     * 走网页那条路时页面高度会塌成 0、画出来是一张白图（2026-12-09 真机），而且照片的方向也要靠解码器按 EXIF 摆正。
     * 图存成 PNG，同时随结果给模型一张压过的 JPEG。
     * 只读 [documentRoots] 里的文件；别的路径直接拒绝（和文件护栏同一套范围）。
     */
    private suspend fun documentScreenshot(args: JsonObject): JsonObject = withContext(main) {
        val path = args.str("path")?.trim().orEmpty()
        if (path.isEmpty()) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "缺少 path 参数：要看的文档的绝对路径")
        if (!File(path).isFile) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "找不到这个文件：$path")
        if (DocumentViewer.isLegacy(path)) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "旧版 Office 格式（.doc / .xls / .ppt）画不出来：先在电脑上另存为新格式")
        }
        val image = DocumentViewer.isImage(path)
        if (!image && !DocumentViewer.isDocument(path)) {
            throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "这个工具只画 PDF、Word、Excel、PPT 和图片（png / jpg / webp / gif）")
        }
        val real = runCatching { File(path).canonicalPath }.getOrNull()
            ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "路径看不懂：$path")
        val roots = documentRoots()
        if (roots.none { real == it || real.startsWith(it.trimEnd('/') + "/") }) {
            throw BrowserFailure(BrowserTools.NAVIGATION_BLOCKED, "只画工作区和下载文件夹里的文档：$path")
        }
        if (image) return@withContext imageScreenshot(path, args)
        val page = DocumentViewer.shotPage((args["page"] as? JsonPrimitive)?.content?.toDoubleOrNull())
        val renderer = OffscreenPageRenderer(context, scope)
        // 宽度夹在 240–960：离屏显示器的高度是宽度的 2.1 倍，再宽就超过网页贴图的上限了（浏览器截图那条路也是夹到 960）。
        val width = args["width"].asNumber()?.toInt()?.takeIf { it in 240..960 } ?: 960
        val shot = renderer.render(
            url = DocumentViewer.url(real, page, shot = true),
            cssWidth = width,
            fullPage = false,
            isLoadable = { it.host == DocumentViewer.HOST },
            intercept = { request -> DocumentViewer.serve(request, context, roots) },
            waitFor = DocumentViewer.READY_SCRIPT,
        )
        try {
            val name = File(path).name
            val label = if (page > 1) "文档第${page}页-$name" else "文档首屏-$name"
            val file = withContext(Dispatchers.IO) { DocumentViewer.savePng(artifactsDir(), shot.bitmap, label) }
            val picture = DocumentViewer.inlineJpeg(shot.bitmap)
            jsonObj(
                "path" to file.absolutePath,
                "width" to shot.bitmap.width,
                "height" to shot.bitmap.height,
                "document" to name,
                // 看的是第几页（PDF 的页码 / PPT 的幻灯片号 / Excel 的工作表序号 / Word 的第几屏）。
                "page" to JsonPrimitive(page),
                "mode" to "offscreen",
                "images" to JsonArray(listOfNotNull(picture)),
            )
        } finally {
            shot.bitmap.recycle()
        }
    }

    /**
     * 看一张图片（1.6.0）：不走 WebView，直接用系统解码器读，按 [width] 参数（240–960，默认 960）等比缩放，
     * 再按 EXIF 把手机拍的照片摆正。为什么不用网页：把一张图放进网页里时页面高度会塌成 0、画出来是一张白图
     * （2026-12-09 真机），而解码器还能顺便处理照片方向。图存成 PNG，同时给模型一张压过的 JPEG。
     */
    private suspend fun imageScreenshot(path: String, args: JsonObject): JsonObject = withContext(Dispatchers.IO) {
        val bitmap = DocumentViewer.loadImage(File(path), args["width"].asNumber()?.toInt() ?: 960)
            ?: throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "这张图打不开（文件可能损坏，或者不是 png / jpg / webp / gif）")
        try {
            val name = File(path).name
            val file = DocumentViewer.savePng(artifactsDir(), bitmap, "图片-$name")
            val picture = DocumentViewer.inlineJpeg(bitmap)
            jsonObj(
                "path" to file.absolutePath,
                "width" to bitmap.width,
                "height" to bitmap.height,
                "document" to name,
                "mode" to "image",
                "images" to JsonArray(listOfNotNull(picture)),
            )
        } finally {
            bitmap.recycle()
        }
    }

    /** `browser_tabs`：列出、新建、关闭、切换。模型只能动自己的标签。 */
    private fun tabsCommand(clientId: String?, args: JsonObject): JsonObject {
        // 报了标签 ID 就只认那个（找不到就是找不到，不悄悄换成别的）；没报才是「我这个进程当前用的」。
        fun find(id: String?): BrowserTab? {
            if (id != null) return tabs.firstOrNull { it.id == id }
            val current = clientId?.let { modelCurrent[it] } ?: return null
            return tabs.firstOrNull { it.id == current }
        }
        fun describe(tab: BrowserTab) = jsonObj(
            "tabId" to tab.id,
            "title" to (tab.controller.title ?: tab.controller.url),
            "url" to tab.controller.url,
            "active" to (tab.id == activeTabId),
            "owner" to tab.owner.name.lowercase(),
        )
        fun listing() = jsonObj("tabs" to JsonArray(tabs.map(::describe)), "activeTabId" to activeTabId, "maxTabs" to MAX_TABS)
        return when (args.str("action") ?: "list") {
            "list" -> listing()
            "new" -> {
                val tab = addTab(BrowserTab.Owner.Model, clientId)
                clientId?.let { modelCurrent[it] = tab.id }
                // 面板上显示的本来就是模型的标签（或者还没显示过）：跟着切到新的；用户在看自己的页面时不抢。
                if (tabs.size == 1 || activeTab?.owner == BrowserTab.Owner.Model) activate(tab)
                JsonObject(describe(tab) + listing())
            }
            "close" -> {
                val tab = find(args.str("tabId")) ?: throw BrowserFailure(BrowserTools.RENDERER_UNREACHABLE, "there is no tab of yours to close")
                if (!isMine(tab, clientId)) throw BrowserFailure(BrowserTools.NOT_OWNED, "this tab is not yours: only close tabs you opened")
                if (tabs.size <= 1) throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "the last tab cannot be closed")
                close(tab)
                listing()
            }
            "activate" -> {
                val tab = find(args.str("tabId")) ?: throw BrowserFailure(BrowserTools.REF_NOT_FOUND, "no tab with this id")
                if (!isMine(tab, clientId)) throw BrowserFailure(BrowserTools.NOT_OWNED, "this tab is not yours: only activate tabs you opened")
                clientId?.let { modelCurrent[it] = tab.id }
                if (activeTab?.owner == BrowserTab.Owner.Model) activate(tab)
                JsonObject(describe(tab) + listing())
            }
            else -> throw BrowserFailure(BrowserTools.EXECUTION_ERROR, "unknown action: list, new, close or activate")
        }
    }

    companion object {
        /** 同时最多开几个标签。手机上一块屏，两三个 WebView 就到内存上限了（桌面版是 32，那边不照搬）。 */
        const val MAX_TABS = 2

        /**
         * 桥内部上下文的参数键，与 engine/browser-mcp.mjs 的 BROWSER_HOST_CONTEXT_KEY 同名：界面执行工具前一律剥掉。
         * 2026-12-25 起界面不再用它核对发起命令的会话（见 execute），字段保留只为桥协议不变。
         */
        const val BROWSER_HOST_CONTEXT_ARG_KEY = "__zcodeBrowserHostContext"

        /** 等面板把 WebView 放上来的最长时间。 */
        private const val SHOW_TIMEOUT_MS = 15_000L
        /** `browser_wait` 不给时限时等多久。 */
        private const val DEFAULT_WAIT_MS = 10_000L
        private const val TIMEOUT = "timeout"

        /**
         * 没有用户标签时打开面板该用哪个：有空位就返回 null（调用方新建一个用户的）；两个槽都被模型
         * 占着就返回最近用过的那个（不新建、也不动模型的页面）。有用户标签时直接返回它。
         * 抽成纯函数方便单测（真的标签要 WebView，造不出来）。
         */
        internal fun <T> userTabOrRecent(
            tabs: List<T>,
            isUser: (T) -> Boolean,
            canCreate: Boolean,
            lastActiveAt: (T) -> Long,
        ): T? {
            tabs.firstOrNull(isUser)?.let { return it }
            return if (canCreate) null else tabs.maxByOrNull(lastActiveAt)
        }

        /**
         * 每条命令在界面这边的上限，比桥那边的超时短一点：到点先由这边取消（那次操作就不会在几秒后真的发生了），
         * 再把超时回给模型。
         */
        internal fun timeoutFor(tool: String?): Long = when (tool) {
            BrowserTools.SCREENSHOT -> 55_000L
            BrowserTools.PDF -> 80_000L
            // 转文档要一页一页地开离屏 WebView（见 DocumentPdfExport），比整页转 PDF 还慢；桥那边是 180 秒。
            BrowserTools.DOCUMENT_PDF -> 175_000L
            BrowserTools.WAIT -> 65_000L
            else -> 25_000L
        }

        /** 引擎那边 `zc install` 发来的命令名（engine/build-tools/cli.mjs）。 */
        private const val INSTALL_TOOL = "install_apk"
    }
}
