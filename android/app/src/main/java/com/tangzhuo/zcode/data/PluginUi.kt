package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID

/**
 * 插件界面（「带界面的插件」）：模型调了插件的带界面工具（比如 DeckCraft 的 open_editor）之后，
 * 插件自己的网页开在我们的下屏面板里；网页通过这里和它的 MCP 服务通信。
 * 上游对应三处：`packages/ui/src/plugin-ui/`（宿主控制器和投喂）、`packages/services/src/plugin-ui-bridge/`（桥）、
 * `packages/desktop/src/main/pluginSandbox/`（沙箱）。这里和 [PluginUiSession] 是前两处的逻辑；沙箱（WebView）在 `ui/panel/PluginSandbox.kt`。
 */

/** 要打开的一个插件面板：哪个会话里的哪个插件的哪一面（上游 availability 为 session 的 plugin-ui 侧栏标签）。 */
data class PluginUiTarget(
    val sessionId: String,
    val workspacePath: String,
    val pluginId: String,
    /** 插件 MCP 服务在运行时的名字（`plugin:<插件名>:<服务名>`）。 */
    val serverName: String,
    val resourceUri: String,
    /** 清单 `ui.surfaces[].id`；工具没有声明面板身份时是空的，按那一次调用单开一页。 */
    val surfaceId: String? = null,
    val toolCallId: String? = null,
) {
    /** 沙箱作用域（上游 buildPluginSandboxScopeId）：面板是 `surface:<id>`，一次调用是 `tool:<调用 id>`。 */
    val scopeId: String get() = surfaceId?.let { "surface:$it" } ?: "tool:${toolCallId.orEmpty()}"

    /** 同一个会话里同一面只开一页。 */
    val key: String get() = "$sessionId\u0000$pluginId\u0000$serverName\u0000$resourceUri\u0000$scopeId"
}

/** 工具行里带着的界面声明（上游 readPluginUiPresentation）：`display` 是 `mcp_tool` 且带 `ui`。 */
data class PluginUiPresentation(val pluginId: String, val serverName: String, val resourceUri: String, val ui: JsonObject)

/** 工具行里和插件界面有关的判定，都是上游 `packages/ui/src/plugin-ui/domain/pluginUiToolFeed.ts` 的移植。 */
object PluginUiRows {
    fun presentation(row: ConversationRow): PluginUiPresentation? {
        if (row.kind != "toolCall") return null
        val display = row.json.sub("display") ?: return null
        val ui = display.sub("ui") ?: return null
        if (display.str("kind") != "mcp_tool") return null
        return PluginUiPresentation(ui.str("pluginId") ?: return null, display.str("serverName") ?: return null, ui.str("resourceUri") ?: return null, ui)
    }

    /**
     * 这一行该不该自动打开面板（上游 usePluginUiToolCallModel：工具声明了全屏打开，并且这一行有了成功的结果；
     * 失败、被停止、插件自己报错的行不开）。桌面版里没声明全屏的工具显示成对话里的内联卡片，这里没有卡片，
     * 所以只有声明了全屏的才开。
     */
    fun openRequest(row: ConversationRow, sessionId: String, workspacePath: String): PluginUiTarget? {
        if (row.status != "success") return null
        val shown = presentation(row) ?: return null
        if (shown.ui.str("preferredDisplayMode") != "fullscreen" || shown.ui.bool("isError") == true) return null
        return target(sessionId, workspacePath, shown, row.toolCallId)
    }

    fun target(sessionId: String, workspacePath: String, shown: PluginUiPresentation, toolCallId: String?): PluginUiTarget =
        PluginUiTarget(sessionId, workspacePath, shown.pluginId, shown.serverName, shown.resourceUri, shown.ui.str("surface"), toolCallId)

    /** 这一行归不归这个面板：面板看声明了这一面的所有调用，一次调用的那页只看它自己。 */
    fun belongsTo(row: ConversationRow, target: PluginUiTarget): PluginUiPresentation? {
        val shown = presentation(row) ?: return null
        if (shown.pluginId != target.pluginId || shown.serverName != target.serverName || shown.resourceUri != target.resourceUri) return null
        if (target.surfaceId != null) {
            if (shown.ui.str("surface") != target.surfaceId) return null
        } else if (row.toolCallId != target.toolCallId) {
            return null
        }
        return shown
    }

    /**
     * 要喂给页面的内容（上游 reducePluginUiSurfaceFeed）：[PluginUiFeed.latest] 是最新的一行（把入参给页面），
     * [PluginUiFeed.result] 是最后一次成功的结果——运行中、失败、被停止、插件自己报错的行不覆盖它。
     */
    fun feed(rows: List<ConversationRow>, target: PluginUiTarget): PluginUiFeed {
        var latest: PluginUiFeedEntry? = null
        var result: PluginUiFeedEntry? = null
        for (row in rows) {
            val shown = belongsTo(row, target) ?: continue
            val entry = PluginUiFeedEntry(row.rowId, row.toolCallId.orEmpty(), row.status.orEmpty(), row.json.sub("input"), null)
            val currentLatest = latest
            if (currentLatest == null || row.rowId > currentLatest.rowId || (row.rowId == currentLatest.rowId && row.status != currentLatest.status)) latest = entry
            val currentResult = result
            if (row.status == "success" && shown.ui.bool("isError") != true && (currentResult == null || row.rowId > currentResult.rowId)) {
                val toolResult = toolResult(row, shown.ui)
                if (toolResult != null) result = entry.copy(toolResult = toolResult)
            }
        }
        return PluginUiFeed(latest, result)
    }

    /** 工具行 → 给页面的 `ui/notifications/tool-result`（上游 buildPluginUiToolResult）。 */
    fun toolResult(row: ConversationRow, ui: JsonObject): JsonObject? {
        val rawContent = parseJsonText(ui.str("content"))
        val content: JsonElement =
            if (rawContent is JsonArray) JsonArray(rawContent.filter { it is JsonObject }) else JsonArray(listOf(jsonObj("type" to "text", "text" to (row.outputText ?: ""))))
        return jsonObj(
            "content" to content,
            "structuredContent" to parseJsonText(ui.str("structuredContent")),
            "isError" to if (row.status == "error" || ui.bool("isError") == true) true else null,
            "_meta" to (parseJsonText(ui.str("widgetMeta")) as? JsonObject)?.takeIf { it.isNotEmpty() },
        )
    }

    /** `display.ui` 里的结构化内容是一段 JSON 文本，超限时会被智能体省略；解析不了就当没有。 */
    private fun parseJsonText(text: String?): JsonElement? = text?.takeIf { it.isNotEmpty() }?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() }
}

/** 一页面板要显示的一行。 */
data class PluginUiFeedEntry(val rowId: Long, val toolCallId: String, val status: String, val input: JsonObject?, val toolResult: JsonObject?)

data class PluginUiFeed(val latest: PluginUiFeedEntry? = null, val result: PluginUiFeedEntry? = null)

/** 插件网页和它的实例凭证。[meta] 是资源项上的 `_meta`（边框、后台保留、WASM 放宽这些声明）。 */
class PluginUiDocument(val html: String, val instance: JsonObject, val meta: JsonObject?) {
    val appIdentity: String get() = instance.str("appIdentity").orEmpty()
}

/** 插件界面宿主要用的服务端调用（[ZCodeServices] 实现；测试里给假实现）。 */
interface PluginUiApi {
    suspend fun openPluginUiInstance(workspacePath: String, sessionId: String, pluginId: String, serverName: String, scopeId: String, resourceUri: String): JsonObject
    suspend fun closePluginUiInstance(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, onlyIfIdle: Boolean = false): JsonObject?
    suspend fun readPluginUiDocument(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, uri: String): JsonObject
    suspend fun callPluginUiTool(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, toolName: String, arguments: JsonElement?, callId: String): JsonObject
    suspend fun cancelPluginUiToolCall(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, callId: String): JsonObject?
    suspend fun readPluginUiResource(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, uri: String): JsonObject
    suspend fun listPluginUiResources(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, cursor: String? = null): JsonObject
    suspend fun listPluginUiResourceTemplates(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, cursor: String? = null): JsonObject
    suspend fun subscribePluginUiResource(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, scopeId: String, uri: String, subscribe: Boolean): JsonObject?
}

/**
 * 一页插件界面的宿主逻辑（上游 `pluginUiHostController.ts` 里的 AppBridge 那一半）：签发实例、取网页、
 * 把页面发来的 MCP Apps 消息（JSON-RPC）转到智能体，再把结果送回页面。不碰界面：
 * 页面怎么装进沙箱、消息怎么过 WebView，见 `ui/panel/PluginUiPane.kt`。
 *
 * 时序（上游的握手）：页面先发 `ui/initialize`，宿主回能力和环境；页面再发 `ui/notifications/initialized`，
 * 之后宿主才把工具的入参和结果喂给它（[updateFeed]）。
 */
class PluginUiSession(
    val target: PluginUiTarget,
    private val api: PluginUiApi,
    private val scope: CoroutineScope,
    /** 宿主环境（主题、语言、尺寸），握手时现问。 */
    private val hostContext: () -> JsonObject,
    private val callbacks: Callbacks,
) {
    interface Callbacks {
        /** 页面请求打开一个链接（只放行 http / https）。返回打没打开。 */
        fun openLink(url: String): Boolean

        /** 页面请求保存一份文件（内容是 base64）。返回存没存上。 */
        suspend fun saveFile(name: String, mimeType: String, base64: String): Boolean
    }

    sealed interface Phase {
        data object Preparing : Phase

        /** 智能体没签发实例，或者插件没给出网页。[message] 给界面显示。 */
        data class Failed(val message: String) : Phase

        data class Ready(val document: PluginUiDocument) : Phase

        /** 页面握手完成。 */
        data object Running : Phase
    }

    private val _phase = MutableStateFlow<Phase>(Phase.Preparing)
    val phase: StateFlow<Phase> = _phase.asStateFlow()

    private val outgoing = Channel<String>(Channel.UNLIMITED)

    /** 要送到页面去的消息（JSON 文本），面板收下来交给 WebView。 */
    val messages: Flow<String> = outgoing.receiveAsFlow()

    /** 进行中的调用：消息 id → 宿主给的 callId 和它的协程。 */
    private val calls = HashMap<JsonElement, Call>()
    private var document: PluginUiDocument? = null
    private var feed: PluginUiFeed = PluginUiFeed()
    private var fedLatest: Long? = null
    private var fedResult: Long? = null
    private var closed = false

    private class Call(val callId: String, val job: Job)

    /** 取到的网页；还没取到或是失败了就是空。沙箱（WebView）从这里拿。 */
    val ready: PluginUiDocument? get() = document

    /** 签发实例、取网页。失败时状态变成 Failed，返回空。 */
    suspend fun prepare(): PluginUiDocument? {
        if (document != null || _phase.value is Phase.Failed) return document
        val t = target
        try {
            val instance = api.openPluginUiInstance(t.workspacePath, t.sessionId, t.pluginId, t.serverName, t.scopeId, t.resourceUri)
            val result = api.readPluginUiDocument(t.workspacePath, instance, t.sessionId, t.pluginId, t.serverName, t.resourceUri)
            val (html, meta) = pickHtml(result, t.resourceUri)
            return PluginUiDocument(html, instance, meta).also {
                document = it
                _phase.value = Phase.Ready(it)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            _phase.value = Phase.Failed(error.message ?: error.toString())
            return null
        }
    }

    /** 这一页要显示的内容（会话里有了新的调用）。握手完成之前只记着，完成了再喂。 */
    fun updateFeed(next: PluginUiFeed) {
        feed = next
        if (_phase.value is Phase.Running) sendFeed()
    }

    /** 页面发来的一条消息（JSON 文本，由沙箱的外壳页面转过来）。可能在后台线程上被调。 */
    fun onPageMessage(text: String) {
        if (closed) return
        // 消息可能有好几 MiB（资源分片），解析和后面的调用都不占主线程。
        scope.launch(Dispatchers.Default) {
            val message = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return@launch
            if (message.str("jsonrpc") != "2.0") return@launch
            val method = message.str("method") ?: return@launch
            val params = message.sub("params") ?: jsonObj()
            val id = message["id"]
            if (id == null || id is JsonNull) {
                onNotification(method, params)
                return@launch
            }
            val response = try {
                jsonObj("jsonrpc" to "2.0", "id" to id, "result" to onRequest(method, params, id))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                jsonObj("jsonrpc" to "2.0", "id" to id, "error" to errorObject(error))
            } finally {
                calls.remove(id)
            }
            send(response)
        }
    }

    /** 关掉这一页：收回来回中的调用，收回实例（智能体那边会退订资源、放掉这一页）。 */
    fun close() {
        if (closed) return
        closed = true
        calls.values.forEach { it.job.cancel() }
        calls.clear()
        document?.instance?.let { instance ->
            val t = target
            // 收回用独立的作用域：关页面的时候界面那个作用域可能正在销毁。
            CoroutineScope(Dispatchers.Default).launch {
                runCatching { api.closePluginUiInstance(t.workspacePath, instance, t.sessionId, t.pluginId, t.serverName) }
            }
        }
        outgoing.close()
    }

    // ── 页面 → 宿主 ──────────────────────────────────────────────────────────

    private fun onNotification(method: String, params: JsonObject) {
        when (method) {
            "ui/notifications/initialized" -> {
                if (_phase.value is Phase.Ready) _phase.value = Phase.Running
                sendFeed()
            }

            // 页面撤回一次还没回的调用（SDK 的取消通知）。
            "notifications/cancelled" -> params.str("requestId")?.let { requestId -> calls[JsonPrimitive(requestId)]?.let(::cancel) }
        }
    }

    private suspend fun onRequest(method: String, params: JsonObject, id: JsonElement): JsonElement {
        val current = document ?: throw IllegalStateException("plugin page is not ready")
        val instance = current.instance
        val t = target
        suspend fun call(name: String, arguments: JsonElement?): JsonObject {
            val callId = "ui-${UUID.randomUUID()}"
            calls[id] = Call(callId, coroutineContext[Job] ?: Job())
            try {
                return api.callPluginUiTool(t.workspacePath, instance, t.sessionId, t.pluginId, t.serverName, name, arguments, callId)
            } finally {
                calls.remove(id)
            }
        }
        return when (method) {
            "ui/initialize" -> initializeResult(params)

            "tools/call" -> call(params.str("name").orEmpty(), params["arguments"] as? JsonObject)

            "resources/read" -> api.readPluginUiResource(t.workspacePath, instance, t.sessionId, t.pluginId, t.serverName, params.str("uri").orEmpty())
            "resources/list" -> api.listPluginUiResources(t.workspacePath, instance, t.sessionId, t.pluginId, t.serverName, params.str("cursor"))
            "resources/templates/list" -> api.listPluginUiResourceTemplates(t.workspacePath, instance, t.sessionId, t.pluginId, t.serverName, params.str("cursor"))
            "resources/subscribe", "resources/unsubscribe" ->
                api.subscribePluginUiResource(
                    t.workspacePath, instance, t.sessionId, t.pluginId, t.serverName, t.scopeId, params.str("uri").orEmpty(), method.endsWith("subscribe"),
                ) ?: jsonObj()

            "ui/open-link" -> {
                val url = params.str("url").orEmpty()
                // 只放行网页地址（上游 pluginUiHostAppHandlers）：文件和自定义协议不开。
                if (!(url.startsWith("http://") || url.startsWith("https://")) || !callbacks.openLink(url)) throw OpenLinkRefused()
                jsonObj()
            }

            "ui/download-file" -> {
                val resource = (params.arr("contents").firstOrNull() as? JsonObject)?.sub("resource")
                val saved = resource != null &&
                    callbacks.saveFile(resource.str("name") ?: "download", resource.str("mimeType") ?: "application/octet-stream", resource.str("blob").orEmpty())
                if (saved) jsonObj() else jsonObj("isError" to true)
            }

            // 这块面板就是全屏的，页面要别的模式也给不了。
            "ui/request-display-mode" -> jsonObj("mode" to "fullscreen")

            // 页面想往下一轮里带的话没处放（输入框里是用户的草稿）；先收下不处理。
            "ui/update-model-context" -> jsonObj()
            "logging/setLevel" -> jsonObj()
            "ping" -> jsonObj()

            else -> throw UnsupportedMethod(method)
        }
    }

    /** `ui/initialize` 的应答（上游 AppBridge 的初始化 + buildPluginUiHostCapabilities / buildPluginUiHostContext）。 */
    private fun initializeResult(params: JsonObject): JsonObject = jsonObj(
        // 上游：页面报的协议版本在支持列表里就回显，否则回宿主的最新版。
        "protocolVersion" to (params.str("protocolVersion") ?: PROTOCOL_VERSION),
        "hostInfo" to jsonObj("name" to "zcode", "version" to HOST_VERSION),
        "hostCapabilities" to hostCapabilities(),
        "hostContext" to hostContext(),
    )

    // ── 宿主 → 页面 ──────────────────────────────────────────────────────────

    private fun sendFeed() {
        val latest = feed.latest
        if (latest != null && fedLatest != latest.rowId) {
            fedLatest = latest.rowId
            if (latest.status in CANCELLED_STATUSES) {
                send(notification("ui/notifications/tool-cancelled", jsonObj()))
            } else {
                latest.input?.let { send(notification("ui/notifications/tool-input", jsonObj("arguments" to it))) }
            }
        }
        val result = feed.result
        if (result != null && result.toolResult != null && fedResult != result.rowId) {
            fedResult = result.rowId
            send(notification("ui/notifications/tool-result", result.toolResult))
        }
    }

    private fun send(message: JsonObject) {
        if (!closed) outgoing.trySend(Json.encodeToString(JsonObject.serializer(), message))
    }

    private fun cancel(call: Call) {
        val instance = document?.instance ?: return
        call.job.cancel()
        val t = target
        scope.launch(Dispatchers.Default) { runCatching { api.cancelPluginUiToolCall(t.workspacePath, instance, t.sessionId, t.pluginId, t.serverName, call.callId) } }
    }

    private class UnsupportedMethod(method: String) : IllegalStateException("method not supported: $method")
    private class OpenLinkRefused : IllegalStateException("link was not opened")

    private fun errorObject(error: Throwable): JsonObject = jsonObj(
        "code" to if (error is UnsupportedMethod) METHOD_NOT_FOUND else INTERNAL_ERROR,
        "message" to (error.message ?: error.toString()),
    )

    companion object {
        /** MCP Apps 的协议版本（@modelcontextprotocol/ext-apps 2.0.0）。 */
        const val PROTOCOL_VERSION = "2026-01-26"
        const val HOST_VERSION = "1.0"

        /** 面板网页的上限（上游 MCP_APPS_HTML_MAX_BYTES）。 */
        const val HTML_MAX_BYTES = 16 * 1024 * 1024

        private const val METHOD_NOT_FOUND = -32601
        private const val INTERNAL_ERROR = -32603
        private val CANCELLED_STATUSES = setOf("cancelled", "stopped")

        /** 宿主声明的能力（上游 buildPluginUiHostCapabilities，去掉这里没有的：采样、发消息、界面状态）。 */
        fun hostCapabilities(): JsonObject = jsonObj(
            "openLinks" to jsonObj(),
            "serverTools" to jsonObj(),
            "serverResources" to jsonObj("listChanged" to true),
            "logging" to jsonObj(),
            "downloadFile" to jsonObj(),
            "experimental" to jsonObj("zcode/csp" to jsonObj("flags" to JsonArray(listOf(JsonPrimitive("unsafeEval"), JsonPrimitive("wasmUnsafeEval"))))),
        )

        /**
         * 从 `resources/read` 的结果里挑出网页（上游 pickHtmlResource）：先找地址对得上的，再找第一个是 HTML 的；
         * 必须是文本（base64 的不接受），不超过 16 MiB。挑不出来时抛异常，原因给界面（文案在 ui/StringsSettings）。
         */
        fun pickHtml(result: JsonObject, uri: String): Pair<String, JsonObject?> {
            val contents = result.objects("contents")
            fun isHtml(content: JsonObject) = content.str("mimeType")?.substringBefore(';')?.trim()?.lowercase() == "text/html"
            val content = contents.firstOrNull { it.str("uri") == uri && isHtml(it) } ?: contents.firstOrNull(::isHtml)
                ?: throw IllegalStateException(
                    if (contents.isEmpty()) {
                        StringsSettings.PLUGIN_UI_NO_PAGE.replace("{uri}", uri)
                    } else {
                        StringsSettings.PLUGIN_UI_NOT_PAGE.replace("{type}", contents.firstOrNull()?.str("mimeType") ?: StringsSettings.PLUGIN_UI_NO_MIME_TYPE)
                    },
                )
            val html = content.str("text") ?: throw IllegalStateException(StringsSettings.PLUGIN_UI_NO_HTML_TEXT)
            if (html.toByteArray(Charsets.UTF_8).size > HTML_MAX_BYTES) throw IllegalStateException(StringsSettings.PLUGIN_UI_TOO_LARGE)
            return html to content.sub("_meta")
        }

        private fun notification(method: String, params: JsonObject): JsonObject = jsonObj("jsonrpc" to "2.0", "method" to method, "params" to params)
    }
}
