package com.tangzhuo.zcode.ui.panel

import android.content.Context
import android.net.Uri
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.PluginUiApi
import com.tangzhuo.zcode.data.PluginUiFeed
import com.tangzhuo.zcode.data.PluginUiRows
import com.tangzhuo.zcode.data.PluginUiSession
import com.tangzhuo.zcode.data.PluginUiTarget
import com.tangzhuo.zcode.data.str
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject

/**
 * 插件界面的总管，由 AppModel 持有（上游是 pluginUiPageManager 加会话作用域的侧栏标签）：
 * 当前会话里开着的几面、每一面的宿主逻辑（[PluginUiSession]）和 WebView（[PluginUiController]，面板收起也留着）。
 *
 * 只保留当前会话的页面：上游隐藏的页面留五分钟才回收，手机上内存紧（一个 DeckCraft 页面就是几十兆的 WASM），换会话就收掉。
 * 以后回到那个会话，工具行上有「打开」可以再开。
 */
class PluginUiHost(
    private val scope: CoroutineScope,
    private val api: () -> PluginUiApi?,
    /** 宿主环境，握手时现问（见 [pluginUiHostContext]）。 */
    private val hostContext: (PluginUiTarget) -> JsonObject,
    private val callbacks: PluginUiSession.Callbacks,
    private val isDark: () -> Boolean,
    private val titleOf: suspend (PluginUiTarget) -> String?,
    /** 把下屏面板展开到插件界面上。 */
    private val reveal: () -> Unit,
    private val main: CoroutineDispatcher = Dispatchers.Main.immediate,
) {
    private val _targets = MutableStateFlow<List<PluginUiTarget>>(emptyList())

    /** 当前会话里开着的几面，先开的在前。 */
    val targets: StateFlow<List<PluginUiTarget>> = _targets.asStateFlow()

    private val _selected = MutableStateFlow<String?>(null)

    /** 面板正在显示的那一面（[PluginUiTarget.key]）。 */
    val selected: StateFlow<String?> = _selected.asStateFlow()

    private val _titles = MutableStateFlow<Map<String, String>>(emptyMap())

    /** 每一面的标题（面板栏的标签用），按 [PluginUiTarget.key]。 */
    val titles: StateFlow<Map<String, String>> = _titles.asStateFlow()

    private val _pendingSave = MutableStateFlow<PluginUiSaveRequest?>(null)

    /** 页面正等着保存的一份文件：面板拿到它去弹系统的「保存到」对话框。 */
    val pendingSave: StateFlow<PluginUiSaveRequest?> = _pendingSave.asStateFlow()

    private val sessions = HashMap<String, PluginUiSession>()
    private val controllers = HashMap<String, PluginUiController>()
    private val feeds = HashMap<String, PluginUiFeed>()

    /** 每一面的 WebView 现在的视口（像素），握手时告诉页面。主线程上写，别的线程上读，所以用并发map。 */
    private val viewports = java.util.concurrent.ConcurrentHashMap<String, Pair<Int, Int>>()

    /** 还没出结果的那些调用（带全屏界面的工具）；出了成功的结果就自动开面板。 */
    private val runningCalls = HashSet<Pair<String, String>>()

    fun current(): PluginUiTarget? = _selected.value?.let { key -> _targets.value.firstOrNull { it.key == key } }

    fun title(key: String): String = _titles.value[key] ?: _targets.value.firstOrNull { it.key == key }?.pluginId ?: ""

    /** 打开一面（已经开着就切过去），并把下屏面板展开。 */
    fun open(target: PluginUiTarget) {
        if (_targets.value.none { it.key == target.key }) _targets.value = _targets.value + target
        _selected.value = target.key
        session(target)
        if (target.key !in _titles.value) {
            scope.launch { titleOf(target)?.let { title -> _titles.value = _titles.value + (target.key to title) } }
        }
        reveal()
    }

    fun select(key: String) {
        if (_targets.value.any { it.key == key }) {
            _selected.value = key
            reveal()
        }
    }

    /** 关掉一面：收回实例、放掉 WebView。 */
    fun close(key: String) {
        closePage(key)
        _targets.value = _targets.value.filterNot { it.key == key }
        if (_selected.value == key) _selected.value = _targets.value.lastOrNull()?.key
    }

    /** 这一面的宿主逻辑；还没有就建一个，并开始签发实例、取网页。没连上服务端时返回空。 */
    fun session(target: PluginUiTarget): PluginUiSession? {
        sessions[target.key]?.let { return it }
        val services = api() ?: return null
        val session = PluginUiSession(target, services, scope, { hostContext(target) }, callbacks)
        sessions[target.key] = session
        feeds[target.key]?.let(session::updateFeed)
        scope.launch { session.prepare() }
        return session
    }

    /** 出错了之后的「重新加载」：这一页从头再来。 */
    fun retry(target: PluginUiTarget) {
        closePage(target.key)
        session(target)
    }

    /** 这一面的 WebView；网页还没取到时返回空。只能在主线程上调。 */
    fun controller(context: Context, session: PluginUiSession): PluginUiController? {
        val document = session.ready ?: return null
        val key = session.target.key
        return controllers[key] ?: PluginUiController(context, session, document, isDark()) { width, height -> viewports[key] = width to height }
            .also { controllers[key] = it }
    }

    /** 某一面的 WebView 现在的视口；还没建出来是 0 × 0。 */
    fun viewport(target: PluginUiTarget): Pair<Int, Int> = viewports[target.key] ?: 0 to 0

    /**
     * 当前会话的行变了（[rows] 是会话的全部行）：
     * - 带全屏界面的工具调用先是运行中、然后出了成功的结果 → 自动打开面板（上游 preferredDisplayMode 为 fullscreen 的工具）；
     *   打开页面时已经在历史里的结果不触发，工具行上有「打开」；
     * - 开着的每一面按最新的行更新要喂给页面的内容。
     */
    fun onRows(sessionId: String, workspacePath: String, rows: List<ConversationRow>) {
        for (row in rows) {
            if (row.kind != "toolCall") continue
            val target = PluginUiRows.openRequest(row, sessionId, workspacePath)
            val callId = row.toolCallId ?: continue
            if (target == null) {
                val shown = PluginUiRows.presentation(row)
                // 还没出结果、但会开面板的调用记下来。
                if (shown != null && shown.ui.str("preferredDisplayMode") == "fullscreen" && shown.ui.str("surface") != null && row.status != "error" && row.status != "cancelled") {
                    runningCalls.add(sessionId to callId)
                }
                continue
            }
            if (runningCalls.remove(sessionId to callId)) open(target)
        }
        for (target in _targets.value) {
            if (target.sessionId != sessionId) continue
            val feed = PluginUiRows.feed(rows, target)
            if (feeds[target.key] != feed) {
                feeds[target.key] = feed
                sessions[target.key]?.updateFeed(feed)
            }
        }
    }

    /** 换会话了：别的会话的页面都收掉。 */
    fun onSessionChanged(sessionId: String?) {
        _targets.value.filter { it.sessionId != sessionId }.forEach { closePage(it.key) }
        _targets.value = _targets.value.filter { it.sessionId == sessionId }
        if (_selected.value !in _targets.value.map { it.key }) _selected.value = null
        runningCalls.retainAll { it.first == sessionId }
        feeds.keys.retainAll { key -> _targets.value.any { it.key == key } }
    }

    /** 服务端断开过（引擎重启）：之前的实例凭证都作废了，页面重来。开着的那几面留着。 */
    fun reset() {
        sessions.values.forEach { it.close() }
        sessions.clear()
        scope.launch(main) {
            controllers.values.forEach { it.destroy() }
            controllers.clear()
        }
        runningCalls.clear()
    }

    fun destroy() = reset()

    private fun closePage(key: String) {
        sessions.remove(key)?.close()
        feeds.remove(key)
        viewports.remove(key)
        scope.launch(main) { controllers.remove(key)?.destroy() }
    }

    /** 页面请求保存文件：挂起来等面板把系统的「保存到」对话框点完（面板没开着就等不到，按取消算）。 */
    suspend fun saveFile(name: String, mimeType: String, base64: String): Boolean {
        val request = PluginUiSaveRequest(name, mimeType, base64)
        _pendingSave.value = request
        return try {
            withTimeoutOrNull(SAVE_WAIT_MS) { request.done.await() } ?: false
        } finally {
            _pendingSave.compareAndSet(request, null)
        }
    }

    /** 「保存到」对话框回来了（[uri] 为空是用户取消）。 */
    fun finishSave(request: PluginUiSaveRequest, uri: Uri?, context: Context) {
        scope.launch {
            val saved = uri != null && withContext(Dispatchers.IO) { request.writeTo(context, uri) }
            request.done.complete(saved)
            _pendingSave.compareAndSet(request, null)
        }
    }

    private companion object {
        const val SAVE_WAIT_MS = 5 * 60 * 1000L
    }
}
