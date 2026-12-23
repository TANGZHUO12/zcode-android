package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * 「工作流」页的纯逻辑（对照上游 `settings/saved-workflows/` 下的 `savedWorkflowArgsForm.ts`、
 * `savedWorkflowRunHistory.ts`、`savedWorkflowLaunchPrompt.ts`、`useSavedWorkflowLauncher.ts`）。规格见 `docs/design/工作流-实现规格.md`。
 */

// ── 参数声明（工作流文件顶部的 args）──────────────────────────────────────────

/** 实参的四种类型。 */
enum class ArgType(val key: String) {
    STRING("string"), NUMBER("number"), BOOLEAN("boolean"), JSON("json");

    companion object {
        fun fromKey(key: String?): ArgType = entries.firstOrNull { it.key == key } ?: STRING
    }
}

/**
 * 一个参数的声明。[defaultText] 是默认值的文字写法（布尔是 `true` / `false`，对象和数组是压缩的 JSON），没有默认值是 null。
 * 详情页的表格直接改这份文字。
 */
class ArgSpec(val name: String, val type: ArgType, val required: Boolean, val defaultText: String?, val description: String) {
    val hasDefault: Boolean get() = defaultText != null

    fun copy(
        name: String = this.name,
        type: ArgType = this.type,
        required: Boolean = this.required,
        defaultText: String? = this.defaultText,
        description: String = this.description,
    ) = ArgSpec(name, type, required, defaultText, description)
}

/** JSON 里的一个值写成文字（给表格里的默认值用）；字符串给的是不带引号的内容。 */
fun defaultToText(value: JsonElement?): String? = when (value) {
    null, is JsonNull -> null
    is JsonPrimitive -> value.content
    else -> value.toString()
}

/** 工作流的 `args` 读成声明表。 */
fun parseArgSpecs(args: JsonObject?): List<ArgSpec> = args.orEmpty().map { (name, raw) ->
    val spec = raw as? JsonObject
    ArgSpec(name, ArgType.fromKey(spec?.str("type")), spec?.bool("required") == true, defaultToText(spec?.get("default")), spec?.str("description").orEmpty())
}

enum class ArgRowError { EMPTY_NAME, DUPLICATE_NAME, INVALID_DEFAULT }

/** 行错误 → (名字输入框是否错误, 默认值输入框是否错误)：只标真正出错的输入框，不整行泛红。 */
internal fun argRowInputErrors(error: ArgRowError?): Pair<Boolean, Boolean> = when (error) {
    ArgRowError.EMPTY_NAME, ArgRowError.DUPLICATE_NAME -> true to false
    ArgRowError.INVALID_DEFAULT -> false to true
    null -> false to false
}

/** 声明表写成的 `args`：空表是 null（文件顶部就没有这个键，不是 `args: {}`）；[errors] 是出错的行。 */
class ArgsBuild(val args: JsonObject?, val errors: Map<Int, ArgRowError>)

/** 文字 → 数：不是有限的数返回 null；整数不带小数点（`3` 不写成 `3.0`，和上游一样）。 */
internal fun numberLiteral(text: String): JsonPrimitive? {
    val value = text.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return null
    return if (value == value.toLong().toDouble()) JsonPrimitive(value.toLong()) else JsonPrimitive(value)
}

/** 默认值的文字按类型读成值：空文字是没有默认值；读不了是 [ArgRowError.INVALID_DEFAULT]。 */
private fun parseDefaultText(type: ArgType, text: String): Pair<JsonElement?, ArgRowError?> {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null to null
    return when (type) {
        ArgType.STRING -> JsonPrimitive(trimmed) to null
        ArgType.NUMBER -> numberLiteral(trimmed)?.let { it to null } ?: (null to ArgRowError.INVALID_DEFAULT)
        ArgType.BOOLEAN -> when (trimmed) {
            "true" -> JsonPrimitive(true) to null
            "false" -> JsonPrimitive(false) to null
            else -> null to ArgRowError.INVALID_DEFAULT
        }
        ArgType.JSON -> runCatching { Json.parseToJsonElement(trimmed) }.getOrNull()?.let { it to null } ?: (null to ArgRowError.INVALID_DEFAULT)
    }
}

/**
 * 声明表 → 要写回文件的 `args`。名字只要求非空且唯一；说明空着不写，`required` 只在为真时写，没有默认值不写 `default`。
 * 出错的行不写进去，下标和原因放在 [ArgsBuild.errors] 里。
 */
fun buildArgsDeclaration(rows: List<ArgSpec>): ArgsBuild {
    val args = LinkedHashMap<String, JsonElement>()
    val errors = LinkedHashMap<Int, ArgRowError>()
    val seen = mutableSetOf<String>()
    rows.forEachIndexed { index, row ->
        val name = row.name.trim()
        when {
            name.isEmpty() -> {
                errors[index] = ArgRowError.EMPTY_NAME
                return@forEachIndexed
            }
            !seen.add(name) -> {
                errors[index] = ArgRowError.DUPLICATE_NAME
                return@forEachIndexed
            }
        }
        val (default, defaultError) = parseDefaultText(row.type, row.defaultText.orEmpty())
        if (defaultError != null) {
            errors[index] = defaultError
            return@forEachIndexed
        }
        args[name] = jsonObj(
            "type" to row.type.key,
            "description" to row.description.trim().takeIf { it.isNotEmpty() },
            "required" to if (row.required) true else null,
            "default" to default,
        )
    }
    return ArgsBuild(args.takeIf { it.isNotEmpty() }?.let { JsonObject(it) }, errors)
}

// ── 元数据（详情页的「基本信息」）────────────────────────────────────────────

/** 详情页「基本信息」的草稿。 */
class MetaDraft(val description: String, val whenToUse: String, val args: List<ArgSpec>)

fun metaDraft(meta: JsonObject?): MetaDraft =
    MetaDraft(meta?.str("description").orEmpty(), meta?.str("whenToUse").orEmpty(), parseArgSpecs(meta?.sub("args")))

class MetaBuild(val meta: JsonObject?, val descriptionRequired: Boolean, val errors: Map<Int, ArgRowError>)

/** 草稿 → 要写回文件的元数据。说明去空白后不能为空（空的话 [meta] 是 null、[descriptionRequired] 是真）；使用时机空着就不写这个键。 */
fun buildMeta(draft: MetaDraft): MetaBuild {
    val args = buildArgsDeclaration(draft.args)
    val description = draft.description.trim()
    val meta = jsonObj(
        "description" to description,
        "whenToUse" to draft.whenToUse.trim().takeIf { it.isNotEmpty() },
        "args" to args.args,
    )
    return MetaBuild(meta.takeIf { description.isNotEmpty() }, description.isEmpty(), args.errors)
}

/** 草稿和打开时的元数据有没有差别（两边都按同一种写法写出来再比，免得只是格式不同的同一份东西被当成改过）。 */
fun isMetaDirty(baseline: JsonObject?, draft: MetaDraft): Boolean {
    val built = buildMeta(draft).meta ?: return true
    val base = buildMeta(metaDraft(baseline)).meta ?: return true
    return built != base
}

// ── 实参（运行时用户填的值）──────────────────────────────────────────────────

enum class LaunchFieldError { REQUIRED, INVALID_NUMBER, INVALID_JSON }

/** 实参袋和出错的字段。 */
class LaunchArgs(val args: JsonObject, val errors: Map<String, LaunchFieldError>)

/**
 * 用户填的实参 → 实参袋。布尔永远有值；其余类型空文本是「不传」（有默认值的由服务端回填）；
 * 必填、没有默认值又空着才报错。一次收齐全部错误，不是逐个报。
 */
fun collectLaunchArgs(specs: List<ArgSpec>, values: Map<String, String>): LaunchArgs {
    val args = LinkedHashMap<String, JsonElement>()
    val errors = LinkedHashMap<String, LaunchFieldError>()
    for (spec in specs) {
        val raw = values[spec.name].orEmpty()
        if (spec.type == ArgType.BOOLEAN) {
            args[spec.name] = JsonPrimitive(raw == "true")
            continue
        }
        val text = raw.trim()
        if (text.isEmpty()) {
            if (spec.required && !spec.hasDefault) errors[spec.name] = LaunchFieldError.REQUIRED
            continue
        }
        when (spec.type) {
            ArgType.STRING -> args[spec.name] = JsonPrimitive(raw)
            ArgType.NUMBER -> numberLiteral(text)?.let { args[spec.name] = it } ?: run { errors[spec.name] = LaunchFieldError.INVALID_NUMBER }
            ArgType.JSON -> runCatching { Json.parseToJsonElement(text) }.getOrNull()?.let { args[spec.name] = it }
                ?: run { errors[spec.name] = LaunchFieldError.INVALID_JSON }
            ArgType.BOOLEAN -> Unit
        }
    }
    return LaunchArgs(JsonObject(args), errors)
}

// ── 运行历史 ────────────────────────────────────────────────────────────────

enum class RunBadge { NEVER, RUNNING, COMPLETED, ERRORED, STOPPED }

/** 运行状态归成四种（老状态 failed / cancelled 折进同义的两种）；没有运行记录是 [RunBadge.NEVER]。 */
fun runBadge(status: String?): RunBadge = when (status) {
    null -> RunBadge.NEVER
    "pending", "running" -> RunBadge.RUNNING
    "completed" -> RunBadge.COMPLETED
    "errored", "failed" -> RunBadge.ERRORED
    else -> RunBadge.STOPPED
}

/** 每个工作流最近的一次运行。运行历史是最多 50 条、不带名字过滤的列表，同一个名字取创建时间最新的那条。 */
fun lastRunByName(runs: List<JsonObject>): Map<String, JsonObject> =
    runs.filter { it.str("name") != null }.groupBy { it.str("name").orEmpty() }.mapValues { (_, group) -> group.maxBy { it.long("createdAt") ?: 0L } }

/** 一次运行的时长：还在跑的按现在算。 */
fun runDurationMs(run: JsonObject, now: Long): Long {
    val created = run.long("createdAt") ?: return 0L
    val end = if (runBadge(run.str("status")) == RunBadge.RUNNING) now else run.long("updatedAt") ?: now
    return maxOf(0L, end - created)
}

/** 时长：满一分钟是「1 分 20 秒」，不满是「30 秒」。 */
fun runDurationLabel(ms: Long): String {
    val total = (ms / 1000.0).roundToLong()
    val minutes = total / 60
    val seconds = total % 60
    return if (minutes > 0) {
        Zh.WORKFLOWS_HUB_TIME_DURATION_MINUTES.replace("{minutes}", minutes.toString()).replace("{seconds}", seconds.toString())
    } else {
        Zh.WORKFLOWS_HUB_TIME_DURATION_SECONDS.replace("{seconds}", seconds.toString())
    }
}

/** 用掉的 Token 数：满一百万是 `1.2M`，满一千是 `12.3k`，否则是整数；没有数据是「—」。 */
fun runTokensLabel(spent: Double?): String {
    val value = spent ?: return "—"
    if (value.isNaN() || value.isInfinite()) return "—"
    return when {
        value >= 1_000_000 -> String.format(Locale.ROOT, "%.1fM", value / 1_000_000)
        value >= 1_000 -> String.format(Locale.ROOT, "%.1fk", value / 1_000)
        else -> Math.round(value).toString()
    }
}

/** 历史行里的实参小标签：`key=value`，字符串原样，其它是压缩的 JSON。 */
fun runArgChips(args: JsonObject?): List<String> = args.orEmpty().map { (key, value) ->
    val text = if (value is JsonPrimitive && value.isString) value.content else value.toString()
    "$key=$text"
}

/** 上次运行离现在多久：刚刚 / N 分钟前 / N 小时前 / N 天前（和项目页那个 relativeTime 不是一回事，那个管「多久没用」）。 */
fun runRelativeTime(ts: Long?, now: Long): String? {
    val value = ts ?: return null
    val distance = abs(value - now)
    val amount = when {
        distance < 60_000L -> return Zh.AUTOMATIONS_TIME_JUST_NOW
        distance < 3_600_000L -> Zh.AUTOMATIONS_TIME_MINUTES.replace("{value}", (distance / 60_000.0).roundToLong().toString())
        distance < 86_400_000L -> Zh.AUTOMATIONS_TIME_HOURS.replace("{value}", (distance / 3_600_000.0).roundToLong().toString())
        else -> Zh.AUTOMATIONS_TIME_DAYS.replace("{value}", (distance / 86_400_000.0).roundToLong().toString())
    }
    return Zh.AUTOMATIONS_TIME_AGO.replace("{amount}", amount)
}

// ── 失败原因的文字 ─────────────────────────────────────────────────────────

/** 读、存、删失败的原因（上游 `workflows.hub.reason.*`）；不认识的原因原样给出。 */
fun reasonText(reason: String?): String = when (reason) {
    "invalid_name" -> Zh.WORKFLOWS_HUB_REASON_INVALID_NAME
    "not_found" -> Zh.WORKFLOWS_HUB_REASON_NOT_FOUND
    "parse_error" -> Zh.WORKFLOWS_HUB_REASON_PARSE_ERROR
    "read_error" -> Zh.WORKFLOWS_HUB_REASON_READ_ERROR
    else -> reason.orEmpty()
}

/** 启动被拒的原因（上游 `workflows.hub.launch.error.*`）；不在词表里的一律是通用的「启动失败」。 */
fun launchErrorText(reason: String?): String = when (reason) {
    "required" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_REQUIRED
    "invalid_number" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_INVALID_NUMBER
    "invalid_json" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_INVALID_JSON
    "invalid_name" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_INVALID_NAME
    "not_found" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_NOT_FOUND
    "invalid_args" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_INVALID_ARGS
    "compile_failed" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_COMPILE_FAILED
    "session_busy" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_SESSION_BUSY
    "start_failed" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_START_FAILED
    "unsupported" -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_UNSUPPORTED
    else -> Zh.WORKFLOWS_HUB_LAUNCH_ERROR_GENERIC
}

/** 「运行于 / 移到项目」默认选哪个：活动项目在候选里就是它，否则第一个。 */
fun <T> defaultTarget(activeId: String?, candidates: List<T>, id: (T) -> String): T? =
    candidates.firstOrNull { id(it) == activeId } ?: candidates.firstOrNull()

// ── 带去对话里的那几句话（上游写死在 savedWorkflowLaunchPrompt.ts 里的中文原文）──────────

/** 「通过对话创建」预填的开头（只预填、不自动发送）。 */
fun createPrompt(global: Boolean): String =
    if (global) "帮我设计一个工作流，跑通后用 SaveWorkflow 保存为全局工作流（scope: \"global\"）：" else "帮我设计一个工作流，跑通后保存到本项目："

/** 「在对话里修订」预填的开头（只预填、不自动发送）。 */
fun revisePrompt(name: String, path: String, global: Boolean): String =
    "请修订已保存的工作流「$name」（$path）：" + if (global) "它是全局工作流，保存时保持 scope: \"global\"。" else ""

/** 「提升为全局」：一条完整的指令，作为新会话的第一条消息自动发送。 */
fun promotePrompt(name: String, path: String): String = listOf(
    "请把已保存的项目工作流「$name」（$path）提升为全局工作流。全局工作流对所有项目可见、在任何项目里都能运行，所以它不能依赖本仓库的任何东西。请按下面的步骤做：",
    "1. 读取这个文件，理解它的因果结构（哪些子代理、什么顺序、什么交接）。",
    "2. 找出所有引用本仓库的地方：具体路径、命令、目录结构、命名约定、分支名等。",
    "3. 把它们抽成 `args` 声明（带说明与合理默认值），或改成不依赖项目的中性表述；保持因果结构不变。",
    "4. 用 SaveWorkflow 以 scope: \"global\" 保存。名字可以沿用，也可以取一个更贴切的名字。不要改动原来的项目工作流文件。",
    "5. 最后用几句话总结你概括了什么、哪些点被抽成了参数。",
    "如果这个工作流本质上就绑定在这个项目上、无法有意义地概括，请说明原因并停下，不要保存。",
).joinToString("\n")
