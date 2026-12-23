package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** 三种类型：`stdio` 是在本机起一个进程，`http` 和 `sse` 是连远程的服务器。 */
const val MCP_TYPE_STDIO = "stdio"
const val MCP_TYPE_HTTP = "http"
const val MCP_TYPE_SSE = "sse"

/** 协议版本的三种选择；「自动」存的时候不写。 */
const val MCP_PROTOCOL_AUTO = "auto"
const val MCP_PROTOCOL_LEGACY = "legacy"
const val MCP_PROTOCOL_MODERN = "2026-07-28"

/**
 * 「新建 / 编辑 MCP 服务器」表单（上游 `mcpSettingsShared.ts` 的 FormState）。每个字段都是文字，保存时再拼成配置。
 * @property args 参数，空格分开的一行
 * @property env 环境变量，一段 JSON 对象（只有 stdio 用）
 * @property headers 请求头，一段 JSON 对象（只有 http / sse 用）
 */
data class McpForm(
    val name: String = "",
    val type: String = MCP_TYPE_STDIO,
    val command: String = "",
    val args: String = "",
    val url: String = "",
    val env: String = "",
    val headers: String = "",
    val timeoutMs: String = "",
    val protocolVersion: String = MCP_PROTOCOL_AUTO,
    /** 表单里不显示、但保存时原样带回的字段（OAuth 授权之类）。 */
    val carried: JsonObject = jsonObj(),
) {
    /** 能不能保存：名字要有；stdio 要有命令，http / sse 要有地址。 */
    fun canSave(): Boolean = name.isNotBlank() && if (type == MCP_TYPE_STDIO) command.isNotBlank() else url.isNotBlank()

    /**
     * 拼成服务端的配置。环境变量、请求头不是合法的 JSON 对象，或者超时不是正整数时，这一项就不写（上游就是这样悄悄丢掉的）。
     */
    fun toConfig(): JsonObject = JsonObject(
        carried.filterKeys { it !in WRITTEN_KEYS } + jsonObj(
            "type" to type,
            "command" to command.trim().ifEmpty { null },
            "args" to if (type == MCP_TYPE_STDIO) args.trim().split(Regex("\\s+")).filter(String::isNotEmpty) else null,
            "url" to url.trim().ifEmpty { null },
            "env" to jsonObjectOrNull(env),
            "headers" to jsonObjectOrNull(headers),
            "timeoutMs" to timeoutMs.trim().toIntOrNull()?.takeIf { it > 0 },
            "protocolVersion" to protocolVersion.takeIf { it != MCP_PROTOCOL_AUTO },
        ),
    )

    companion object {
        /** 表单会重写的那些键；其余的键编辑时原样带回。 */
        private val WRITTEN_KEYS = setOf("type", "command", "args", "url", "env", "headers", "timeoutMs", "protocolVersion", "enabled", "enable")

        /** 从一条目录记录装进表单。 */
        fun fromRecord(record: JsonObject): McpForm {
            val config = record.sub("config") ?: jsonObj()
            return McpForm(
                name = record.str("name").orEmpty(),
                // 类型这么认（上游 jsonDraftToForm）：写的是 sse 就是 sse；有命令的是 stdio；其余都当 http。
                type = if (config.str("type") == MCP_TYPE_SSE) MCP_TYPE_SSE else if (config.str("command") != null) MCP_TYPE_STDIO else MCP_TYPE_HTTP,
                command = config.str("command").orEmpty(),
                args = config.objectsOrStrings("args").joinToString(" "),
                url = config.str("url").orEmpty(),
                env = config["env"]?.takeIf { it is JsonObject }?.let(::prettyJson) ?: "",
                headers = config["headers"]?.takeIf { it is JsonObject }?.let(::prettyJson) ?: "",
                timeoutMs = config.str("timeoutMs") ?: "",
                protocolVersion = config.str("protocolVersion")?.takeIf { it == MCP_PROTOCOL_LEGACY || it == MCP_PROTOCOL_MODERN } ?: MCP_PROTOCOL_AUTO,
                carried = config,
            )
        }
    }
}

private fun JsonObject.objectsOrStrings(key: String): List<String> =
    when (val value = this[key]) {
        is JsonArray -> value.mapNotNull { (it as? JsonPrimitive)?.content }
        else -> emptyList()
    }

/** 一段文字是合法的 JSON 对象就返回它；不是（或者是空）返回 null。 */
fun jsonObjectOrNull(text: String): JsonObject? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    return try {
        Json.parseToJsonElement(trimmed) as? JsonObject
    } catch (_: IllegalArgumentException) {
        null
    }
}

/** JSON 模式解析出来的：服务器名字和它的配置。 */
data class McpJson(val name: String, val config: JsonObject)

/**
 * JSON 模式的一段文本 → 名字和配置（上游 `jsonDraftToForm`）。认三种写法：
 * `{"mcpServers": {"名字": {…}}}`、只有一对的 `{"名字": {…}}`、或者光秃秃的一份配置（这时用 [fallbackName]）。
 * 失败返回一句原因。
 */
fun parseMcpJson(text: String, fallbackName: String): Result<McpJson> {
    val parsed = try {
        Json.parseToJsonElement(text)
    } catch (_: IllegalArgumentException) {
        return Result.failure(IllegalArgumentException(Zh.SETTINGS_MCP_FORM_JSON_PARSE_ERROR))
    }
    var name = fallbackName.trim()
    var config: JsonElement = parsed
    if (parsed is JsonObject && parsed["mcpServers"] is JsonObject) {
        val entries = parsed.sub("mcpServers")!!.filterValues { it is JsonObject }
        if (entries.size != 1) return Result.failure(IllegalArgumentException(Texts.MCP_JSON_ONE_SERVER))
        name = entries.keys.first()
        config = entries.values.first()
    } else if (parsed is JsonObject && "type" !in parsed && "command" !in parsed && "url" !in parsed) {
        val entries = parsed.filterValues { it is JsonObject }
        if (entries.size == 1) {
            name = entries.keys.first()
            config = entries.values.first()
        }
    }
    if (config !is JsonObject) return Result.failure(IllegalArgumentException(Texts.MCP_JSON_NOT_SERVER))
    if (name.isEmpty()) return Result.failure(IllegalArgumentException(Texts.MCP_JSON_NEED_NAME))
    return Result.success(McpJson(name, config))
}

/** JSON 模式草稿的纯状态：dirty 表示用户已在 JSON 编辑器里改过内容。 */
data class McpJsonDraft(val text: String, val dirty: Boolean)

/**
 * 从表单切进 JSON 模式时的草稿计算（纯函数）：
 * - 用户还没改过 JSON 草稿：用当前表单内容生成 JSON（保留用户在表单里填的值，避免切过去变成空白把表单输入「冲掉」）；
 * - 用户已经改过 JSON 草稿（哪怕当前处于解析错误态）：原样保留用户文本，绝不用表单序列化结果覆盖草稿。
 */
fun mcpJsonDraftOnEnterJson(current: McpJsonDraft, form: McpForm): McpJsonDraft {
    if (current.dirty || current.text.isNotEmpty()) return current
    return McpJsonDraft(text = prettyJson(form.toConfig()), dirty = false)
}

/** 这条记录怎么连：有命令是 stdio；否则看 type；再否则有地址是 http；都没有显示「?」。 */
fun mcpTransport(config: JsonObject): String = config.str("command")?.let { MCP_TYPE_STDIO } ?: config.str("type") ?: config.str("url")?.let { MCP_TYPE_HTTP } ?: "?"

/** 行上的描述：用户级的显示「类型 · 地址」或「类型 · 命令 参数」；项目级的只显示类型（上游如此）。 */
fun mcpDescription(record: JsonObject): String {
    val config = record.sub("config") ?: jsonObj()
    val transport = mcpTransport(config)
    if (record.str("scope") != "user") return transport
    val target = config.str("url") ?: listOf(config.str("command").orEmpty(), config.objectsOrStrings("args").joinToString(" ")).filter(String::isNotBlank).joinToString(" ")
    return if (target.isBlank()) transport else "$transport · $target"
}

/** 连接状态点的颜色属于哪一档（上游 McpServerList 的 statusDotClass）。 */
enum class McpStatusTone { Connected, Connecting, Error, Attention, Idle }

fun mcpStatusTone(record: JsonObject, status: JsonObject?): McpStatusTone {
    val trust = status?.sub("workspaceTrust")
    val kind = status?.str("status")
    return when {
        status == null -> McpStatusTone.Idle
        kind == "connected" -> McpStatusTone.Connected
        kind == "connecting" -> McpStatusTone.Connecting
        kind == "error" -> McpStatusTone.Error
        // 等授权（attention）、没信任（untrusted）、或者信任信息里说还没信任的，都是「要注意」。
        kind == "attention" || kind == "untrusted" || (trust != null && trust.bool("trusted") != true) -> McpStatusTone.Attention
        else -> McpStatusTone.Idle
    }
}

/** 失败的一句话（词条 `settings.mcp.failure.<原因>`）；不认识的原因用通用的一句。 */
fun mcpFailureLabel(kind: String?): String = when (kind) {
    "runtime_unavailable" -> Zh.SETTINGS_MCP_FAILURE_RUNTIME_UNAVAILABLE
    "process_start_failed" -> Zh.SETTINGS_MCP_FAILURE_PROCESS_START_FAILED
    "tool_list_failed" -> Zh.SETTINGS_MCP_FAILURE_TOOL_LIST_FAILED
    "status_unavailable" -> Zh.SETTINGS_MCP_FAILURE_STATUS_UNAVAILABLE
    else -> Zh.SETTINGS_MCP_STATUS_ERROR_REASON
}

/** 这条记录现在启没启用：先看记录自己的 `enabled`，再看配置里的（新写法 `enabled`、老写法 `enable`）；都没写就是启用。 */
fun mcpEnabled(record: JsonObject): Boolean {
    val config = record.sub("config")
    return record.bool("enabled") ?: config?.bool("enabled") ?: config?.bool("enable") ?: true
}

/** 目录记录是不是这个作用域的：用户页看用户级（含早年的「通用」），项目页看那个项目的。 */
fun mcpInScope(record: JsonObject, userScope: Boolean, projectPath: String?): Boolean {
    val scope = record.str("scope")
    return if (userScope) scope == "user" || scope == "common" else scope == "workspace" && (record.str("projectPath") == null || record.str("projectPath") == projectPath)
}
