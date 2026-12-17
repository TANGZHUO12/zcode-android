package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strOrNull
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID

/** 钩子能挂的七个事件（上游 `shared/src/hooks.ts` 的 HookEvent，顺序固定）。事件名是原样的英文，界面不翻译。 */
val HOOK_EVENTS = listOf("SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse", "PostToolUseFailure", "Stop")

/** 两种运行方式：`process` 是直接起一个进程（命令 + 参数），`command` 是交给 shell 执行一行命令。 */
const val HOOK_TYPE_PROCESS = "process"
const val HOOK_TYPE_COMMAND = "command"

private fun JsonObject.location() = sub("location")

/** 钩子在哪个层级：用户级的还是项目里的；没写按用户级算。 */
fun hookScope(hook: JsonObject): String = hook.location()?.str("scope") ?: "user"

/**
 * 能新建、编辑、删除的 ZCode 钩子。没写 editable 时看来源是不是 zcode。
 * 右边那对括号不能省：Kotlin 里 `?:` 比 `==` 结合得紧，写成 `a ?: b == c` 实际是 `(a ?: b) == c`——
 * 服务端返回的钩子都带 `editable`（能改的是 true），少了括号它就成了「true 和 "zcode" 相等吗」，永远是 false，
 * 用户自己建的钩子于是被分到「旧版」里、只有「导入」没有「删除」（1.0 起就有，1.7.0 修）。
 */
fun isEditableHook(hook: JsonObject): Boolean = hook.bool("editable") ?: ((hook.location()?.str("source") ?: "zcode") == "zcode")

/** ZCode 自带的只读钩子：留在「已安装」里，不能改，项目里的那种要先信任才会执行。 */
fun isReadOnlyZCodeHook(hook: JsonObject): Boolean = hook.bool("editable") == false && (hook.location()?.str("source") ?: "zcode") == "zcode"

/** 旧版钩子：从 `.claude`、`.agents` 这类兼容目录读来的，智能体并不执行它们；导入之后才生效。 */
fun isLegacyHook(hook: JsonObject): Boolean = !isEditableHook(hook) && !isReadOnlyZCodeHook(hook)

/** 只有项目里的钩子带 `workspaceHook` 元数据；它的信任状态不是「已持久信任」时，要先信任才会执行。 */
fun requiresHookTrust(hook: JsonObject): Boolean = hook.sub("workspaceHook")?.str("trustState").let { it != null && it != "trusted_persistent" }

/** 入口脚本已经不在了或读不了：这时连信任都不能做。 */
fun hookScriptUnavailable(hook: JsonObject): Boolean = hook.sub("workspaceHook")?.bool("scriptUnavailable") == true

/** 行上显示的命令：命令加参数（process 型才有参数）。 */
fun hookCommandText(hook: JsonObject): String = listOf(hook.str("command").orEmpty(), hook.strings("args").joinToString(" ")).filter(String::isNotBlank).joinToString(" ")


/** 一个作用域里的钩子分成两组（上游 HooksSection 的 `groupHookSections`）：[installed] 是 ZCode 自己的（可编辑的和只读的），[legacy] 是旧版的。 */
data class HookGroups(val installed: List<JsonObject>, val legacy: List<JsonObject>)

/**
 * 按作用域挑出这一页的钩子并搜索。搜索会匹配界面上没显示的字段（匹配器、参数、所在目录），所以结果有时看着不沾边（上游如此）。
 */
fun groupHooks(hooks: List<JsonObject>, scope: String, query: String): HookGroups {
    val mine = hooks.filter { hookScope(it) == scope }
    fun matches(hook: JsonObject) = matchesResourceQuery(
        query,
        hook.str("event"), hook.str("type"), hook.str("matcher"), hook.str("command"),
        hook.strings("args").takeIf { it.isNotEmpty() }?.joinToString(" "),
        hook.location()?.str("directoryPath"),
    )
    return HookGroups(
        installed = mine.filter { !isLegacyHook(it) && matches(it) },
        legacy = mine.filter { isLegacyHook(it) && matches(it) },
    )
}

/** 插件自带的一条钩子，连同它所属的插件和这个插件在哪个层级（用户级的还是项目里的；不知道就是 null）。 */
class PluginHook(val plugin: JsonObject, val hook: JsonObject, val pluginScope: String?)

/**
 * 插件自带的钩子（上游 `buildPluginHookRows` + `filterPluginHooksByScope`）：只看启用着的插件；
 * 插件的层级取自插件总览里已装插件那一栏——用户页只列用户级插件的，项目页只列项目级插件的，不知道层级的两边都列（行上标「作用域未知」）。
 */
fun pluginHooks(plugins: List<JsonObject>, overview: JsonObject?, scope: String, query: String): List<PluginHook> {
    val expectedScope = if (scope == "project") "workspace" else "user"
    val scopeByPlugin = overview?.objects("installedPlugins")?.mapNotNull { entry -> entry.str("id")?.let { it to entry.str("scope") } }?.toMap()
    return plugins.filter { it.bool("enabled") ?: false }
        .flatMap { plugin -> plugin.objects("hookDetails").map { detail -> PluginHook(plugin, detail, scopeByPlugin?.get(plugin.str("id").orEmpty())) } }
        .filter { item -> item.pluginScope == null || item.pluginScope == expectedScope }
        .filter { item ->
            val hook = item.hook
            matchesResourceQuery(query, hook.str("event"), hook.str("type"), hook.str("matcher"), hook.str("command"), hook.str("sourcePath"))
        }
}

/**
 * 「新建 / 编辑钩子」表单（上游 `HookForm.tsx` 的 state）。每个字段都是文字，保存时再拼成钩子。
 * @property args process 型的参数，一行一个
 * @property timeout 超时秒数；空着或不是数字按 60 算
 * @property customJson 自定义字段，一段 JSON；必须是一个对象
 */
data class HookForm(
    val event: String = HOOK_EVENTS.first(),
    val type: String = HOOK_TYPE_PROCESS,
    val matcher: String = "",
    val command: String = "",
    val args: String = "",
    val shell: String = "",
    val async: Boolean = false,
    val timeout: String = DEFAULT_TIMEOUT.toString(),
    val statusMessage: String = "",
    val customJson: String = "",
) {
    /** 自定义字段哪里不对；空着或是一个合法的 JSON 对象就没问题。 */
    fun customError(): String? {
        val text = customJson.trim()
        if (text.isEmpty()) return null
        val parsed = try {
            Json.parseToJsonElement(text)
        } catch (_: IllegalArgumentException) {
            return Zh.SETTINGS_HOOKS_CUSTOM_JSON_PARSE_ERROR
        }
        return if (parsed is JsonObject) null else Zh.SETTINGS_HOOKS_CUSTOM_JSON_OBJECT_ERROR
    }

    /** 能不能保存：命令必须填；自定义字段必须合法。命令为空时没有文案，只是按钮点不了（上游如此）。 */
    fun canSave(): Boolean = command.trim().isNotEmpty() && customError() == null

    /**
     * 拼成一个钩子。新建时 [base] 为 null；编辑时在原来的钩子上改，没出现在表单里的旧字段会被清掉
     * （比如运行方式从「进程」改成「Shell 命令」之后不该再留着参数）。
     */
    fun toHook(base: JsonObject?, workspacePath: String, projectLevel: Boolean): JsonObject {
        val location = if (projectLevel) {
            jsonObj("source" to "zcode", "scope" to "project", "directoryPath" to "", "projectPath" to workspacePath)
        } else {
            jsonObj("source" to "zcode", "scope" to "user", "directoryPath" to "")
        }
        val fields = jsonObj(
            "id" to (base?.str("id") ?: "hook-${UUID.randomUUID()}"),
            "event" to event,
            "type" to type,
            "matcher" to matcher.trim().ifEmpty { null },
            "command" to command.trim(),
            "args" to if (type == HOOK_TYPE_PROCESS) args.lines().map(String::trim).filter(String::isNotEmpty) else null,
            "async" to if (type == HOOK_TYPE_COMMAND) async else null,
            // Shell 留空：原来写的是「用系统默认」（shell = true）就保留，否则不写。
            "shell" to when {
                type != HOOK_TYPE_COMMAND -> null
                shell.isNotBlank() -> shell.trim()
                base?.get("shell") == JsonPrimitive(true) -> true
                else -> null
            },
            "statusMessage" to statusMessage.trim().ifEmpty { null },
            "timeout" to (timeout.trim().toIntOrNull() ?: DEFAULT_TIMEOUT),
            "enabled" to (base?.bool("enabled") ?: true),
            "custom" to customJson.trim().takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it) },
            "location" to location,
        )
        val kept = base?.filterKeys { it !in WRITTEN_KEYS } ?: emptyMap()
        return JsonObject(kept + fields)
    }

    companion object {
        /** 超时时间的默认值（秒）。 */
        const val DEFAULT_TIMEOUT = 60

        /** 表单管理的键：编辑时这些字段一律以表单为准，表单里空着的就是删掉；不在这里的旧字段原样保留。 */
        private val WRITTEN_KEYS = setOf("id", "event", "type", "matcher", "command", "args", "async", "shell", "statusMessage", "timeout", "enabled", "custom", "location")

        /** 从一个已有的钩子装进表单。自定义字段排成两格缩进的 JSON。 */
        fun fromHook(hook: JsonObject): HookForm {
            val custom = hook["custom"] as? JsonObject
            return HookForm(
                event = hook.str("event") ?: HOOK_EVENTS.first(),
                type = hook.str("type") ?: HOOK_TYPE_PROCESS,
                matcher = hook.str("matcher").orEmpty(),
                command = hook.str("command").orEmpty(),
                args = hook.strings("args").joinToString("\n"),
                shell = hook["shell"].strOrNull() ?: "",
                async = hook.bool("async") ?: false,
                timeout = (hook.long("timeout") ?: DEFAULT_TIMEOUT.toLong()).toString(),
                statusMessage = hook.str("statusMessage").orEmpty(),
                customJson = custom?.let(::prettyJson) ?: "",
            )
        }
    }
}

/** 导入一个旧版钩子：复制一份，换个新 ID、启用，位置改成 ZCode 自己的同一层级（上游 hooksStore 的 importHook）。 */
fun importedHook(source: JsonObject, workspacePath: String): JsonObject = JsonObject(
    source + jsonObj(
        "id" to "hook-${UUID.randomUUID()}",
        "enabled" to true,
        "location" to if (hookScope(source) == "project") {
            jsonObj("source" to "zcode", "scope" to "project", "directoryPath" to "", "projectPath" to workspacePath)
        } else {
            jsonObj("source" to "zcode", "scope" to "user", "directoryPath" to "")
        },
    ),
)

/**
 * 信任一个钩子没收下时的说法（上游 `workspaceHookTrustState.ts` 按原因码取词条）。
 * 这里走的是不经会话的「预先信任」，服务端只可能回这几种原因（`ZCodeWorkspaceHookTrustGrantReasonCode`）。
 */
fun hookTrustFailureMessage(reasonCode: String?): String = when (reasonCode) {
    "workspace_hooks_blocked_by_policy" -> Zh.SETTINGS_HOOKS_REVIEW_REASON_BLOCKED_BY_POLICY
    "workspace_hooks_bundle_changed" -> Zh.SETTINGS_HOOKS_REVIEW_REASON_BUNDLE_CHANGED
    "workspace_hooks_snapshot_mismatch" -> Zh.SETTINGS_HOOKS_REVIEW_REASON_SNAPSHOT_MISMATCH
    "workspace_hooks_policy_requires_pretrust" -> Zh.SETTINGS_HOOKS_REVIEW_REASON_POLICY_REQUIRES_PRETRUST
    "workspace_hooks_trust_store_corrupt" -> Zh.SETTINGS_HOOKS_REVIEW_REASON_TRUST_STORE_CORRUPT
    "workspace_hooks_config_unreadable" -> Zh.SETTINGS_HOOKS_REVIEW_REASON_CONFIG_UNREADABLE
    "workspace_hook_script_unavailable" -> Zh.SETTINGS_HOOKS_REVIEW_SCRIPT_UNAVAILABLE
    else -> Zh.SETTINGS_HOOKS_REVIEW_REASON_REJECTED
}

/**
 * 把一段 JSON 排成两格缩进的样子，给人在表单里看和改：对象和数组里一层缩进两格，叶子是原样的字面量。
 */
internal fun prettyJson(element: JsonElement, depth: Int = 0): String {
    val pad = "  ".repeat(depth)
    val inner = "  ".repeat(depth + 1)
    return when (element) {
        is JsonObject -> if (element.isEmpty()) "{}" else element.entries.joinToString(",\n", "{\n", "\n$pad}") { (key, value) -> "$inner${Json.encodeToString(JsonPrimitive.serializer(), JsonPrimitive(key))}: ${prettyJson(value, depth + 1)}" }
        is JsonArray -> if (element.isEmpty()) "[]" else element.joinToString(",\n", "[\n", "\n$pad]") { "$inner${prettyJson(it, depth + 1)}" }
        else -> Json.encodeToString(JsonElement.serializer(), element)
    }
}
