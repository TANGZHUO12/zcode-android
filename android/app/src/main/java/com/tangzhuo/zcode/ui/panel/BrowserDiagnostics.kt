package com.tangzhuo.zcode.ui.panel

import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.abs

/**
 * 内置浏览器调试三件套（1.7.4）：控制台 / 网络 / DOM 的纯逻辑部分。
 *
 * 硬要求（`文档/01` 第五、六节）：脱敏、条数 / 体积上限都在数据离开页面、进入桥之前强制做；
 * 缓冲只放内存（每个标签一份），导航 / 关标签 / 重建 WebView 时清空；页面里的文字只当数据，不当指令。
 *
 * 这里不依赖 Android API（能被 JVM 单测直接跑）：页面里注入脚本负责采集和第一道脱敏（BrowserDebugScripts），
 * 原生 `onConsoleMessage` 的条目进 [NativeConsoleBuffer]，两边在 [BrowserDiagnostics] 里合并 / 去重 / 过滤 / 限量 / 再脱敏。
 * 网络拿不到请求体 / 响应体（WebView 的 shouldInterceptRequest 没有响应回调），这里不采集、也不重发请求。
 */
internal object DiagnosticLimits {
    const val MAX_CONSOLE = 100
    const val MAX_ERRORS = 30
    const val MAX_NETWORK = 100
    const val MAX_RESOURCES = 100
    const val DEFAULT_LIMIT = 50
    const val MAX_LIMIT = 100
    const val MAX_MESSAGE = 1000
    const val MAX_STACK = 1200
    const val MAX_URL = 400
    const val MAX_HEADER_VALUE = 120
    const val MIN_HTML = 100
    const val MAX_HTML_DEFAULT = 4000
    const val MAX_HTML = 16000
    const val MAX_TEXT = 1000
    /** 控制台 / 网络报告总长度的硬上限（默认 8 KB；大一点由主线定，不能没有上限）。 */
    const val MAX_REPORT_CHARS = 8000
    const val DEFAULT_EVAL_CHARS = 8000
    const val MAX_EVAL_CHARS = 16000
    const val MAX_EVAL_CODE = 8000
    const val DEDUPE_WINDOW_MS = 15_000L
    const val MATCH_WINDOW_MS = 3_000L
}

/** 统一脱敏规则（和注入脚本里的规则保持一致；这里是数据离开 App 前的最后一道）。 */
internal object DiagnosticRedaction {
    private const val SENSITIVE_QUERY_KEY =
        "access_token|refresh_token|id_token|token|auth|authorization|password|passwd|pwd|secret|client_secret|api[_-]?key|apikey|key|signature|sig|session|sessionid|session_id|sid|jsessionid|code|ticket|otp|cookie|set-cookie"
    private const val SENSITIVE_VALUE_KEY =
        "access_token|refresh_token|id_token|token|auth|authorization|password|passwd|pwd|secret|client_secret|api[_-]?key|apikey|x-api-key|signature|sig|session|sessionid|session_id|sid|jsessionid|ticket|otp|cookie|set-cookie"

    private val SENSITIVE_HEADER = Regex("(?:authorization|proxy-authorization|cookie|set-cookie|token|secret|api[-_]?key|password|passwd|session)", RegexOption.IGNORE_CASE)
    private val BEARER = Regex("\\b(Bearer|Basic)\\s+[A-Za-z0-9._~+/=-]+", RegexOption.IGNORE_CASE)
    private val JWT = Regex("\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{4,}\\b")
    private val QUERY_PARAM = Regex("([?&#](?:$SENSITIVE_QUERY_KEY)=)([^&#\\s\"'<>]+)", RegexOption.IGNORE_CASE)
    private val PAIR = Regex("([\"']?(?:$SENSITIVE_VALUE_KEY)[\"']?\\s*[:=]\\s*)([\"']?)([^\"'&\\s,;}\\]]+)", RegexOption.IGNORE_CASE)
    private val USERINFO = Regex("^([a-z][a-z0-9+.-]*://)([^/@\\s]+)@", RegexOption.IGNORE_CASE)
    private val EMAIL = Regex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
    private val PHONE = Regex("(^|[^\\d])1[3-9]\\d{9}(?!\\d)")

    /** 截断到不超过 [max] 个字（包含末尾的省略提示）。 */
    fun truncate(value: String, max: Int): String {
        if (max <= 0 || value.length <= max) return value
        val suffix = "…(+${value.length - max})"
        val keep = (max - suffix.length).coerceAtLeast(0)
        return value.substring(0, keep) + suffix
    }

    /** 文本脱敏：Bearer / Basic、JWT、URL 参数、key=value / JSON 片段里的敏感值；可选 PII 遮罩。 */
    fun redactText(value: String, maskPii: Boolean = false): String {
        var s = value
        s = BEARER.replace(s) { "${it.groupValues[1]} ***" }
        s = JWT.replace(s, "[JWT]")
        s = QUERY_PARAM.replace(s, "\$1***")
        s = PAIR.replace(s, "\$1\$2***")
        if (maskPii) {
            s = EMAIL.replace(s, "[email]")
            s = PHONE.replace(s, "\$1[phone]")
        }
        return s
    }

    /** URL 脱敏：userinfo、查询串 / 片段里的敏感参数、超长截断。 */
    fun redactUrl(raw: String, maxUrl: Int = DiagnosticLimits.MAX_URL): String {
        if (raw.isEmpty()) return ""
        var s = redactText(raw, false)
        s = USERINFO.replace(s, "\$1***@")
        val cut = s.indexOf('?')
        val hash = s.indexOf('#')
        val end = when {
            cut >= 0 -> cut
            hash >= 0 -> hash
            else -> s.length
        }
        val base = s.substring(0, end)
        val rest = if (end < s.length) redactText(s.substring(end), false) else ""
        s = base + rest
        if (maxUrl > 0 && s.length > maxUrl) s = s.substring(0, maxUrl - 1) + "…"
        return s
    }

    fun isSensitiveHeader(name: String): Boolean = SENSITIVE_HEADER.containsMatchIn(name)

    fun redactHeaderValue(name: String, value: String): String =
        if (isSensitiveHeader(name)) "***" else truncate(redactText(value, false), DiagnosticLimits.MAX_HEADER_VALUE)

    fun redactHeaders(headers: JsonObject?): JsonObject {
        val out = LinkedHashMap<String, JsonElement>()
        headers?.forEach { (name, value) ->
            val text = (value as? JsonPrimitive)?.content ?: ""
            out[name] = JsonPrimitive(redactHeaderValue(name, text))
        }
        return JsonObject(out)
    }
}

/** 原生 `onConsoleMessage` 的级别归一（页面脚本那边也归一到同一套）。 */
internal fun normalizeDiagnosticLevel(level: String): String = when (level.lowercase()) {
    "error" -> "error"
    "warn", "warning" -> "warn"
    "debug" -> "debug"
    else -> "log"
}

/** 原生 `onConsoleMessage` 的一条记录（已经脱敏、截断过）。 */
internal data class NativeConsoleEntry(
    val seq: Int,
    val time: Long,
    val level: String,
    val message: String,
    val source: String,
    val line: Int,
    val count: Int,
)

/**
 * 原生控制台的环形缓冲（每个标签一份，只放内存）。回调可能很频繁、也可能不在主线程：
 * 所有方法都加锁，只做脱敏 / 截断 / 追加，不碰 View 和 Compose 状态。
 * 相同（level + message + source + line）在 [dedupeWindowMs] 内合并成一条并累加 count。
 */
internal class NativeConsoleBuffer(
    private val maxEntries: Int = DiagnosticLimits.MAX_CONSOLE,
    private val dedupeWindowMs: Long = DiagnosticLimits.DEDUPE_WINDOW_MS,
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    private class Inner(
        var seq: Int,
        var time: Long,
        var lastTime: Long,
        var level: String,
        var message: String,
        var source: String,
        var line: Int,
        var count: Int,
    )

    private val entries = ArrayList<Inner>()
    private var nextSeq = 0
    private var droppedCount = 0

    @Synchronized
    fun add(level: String, message: String, source: String, line: Int) {
        val cleanLevel = normalizeDiagnosticLevel(level)
        val cleanMessage = DiagnosticRedaction.truncate(
            DiagnosticRedaction.redactText(message, false),
            DiagnosticLimits.MAX_MESSAGE,
        )
        val cleanSource = if (source.isBlank()) "" else DiagnosticRedaction.redactUrl(source)
        val cleanLine = if (line > 0) line else 0
        val now = clock()
        for (i in entries.indices.reversed()) {
            val entry = entries[i]
            if (
                entry.level == cleanLevel && entry.message == cleanMessage &&
                entry.source == cleanSource && entry.line == cleanLine &&
                now - entry.lastTime <= dedupeWindowMs
            ) {
                entry.count += 1
                entry.lastTime = now
                return
            }
        }
        entries.add(Inner(++nextSeq, now, now, cleanLevel, cleanMessage, cleanSource, cleanLine, 1))
        if (entries.size > maxEntries) {
            entries.removeAt(0)
            droppedCount += 1
        }
    }

    @Synchronized
    fun snapshot(): List<NativeConsoleEntry> =
        entries.map { NativeConsoleEntry(it.seq, it.time, it.level, it.message, it.source, it.line, it.count) }

    @Synchronized
    fun dropped(): Int = droppedCount

    @Synchronized
    fun clear() {
        entries.clear()
        nextSeq = 0
        droppedCount = 0
    }
}

/** 把页面脚本回的 JSON、原生缓冲合并成给模型的报告（合并 / 去重 / 过滤 / 限量 / 体积上限 / 再脱敏）。 */
internal object BrowserDiagnostics {
    private const val NETWORK_NOTE = "响应体/请求体不采集；跨域 iframe/Worker 看不到"

    private class MergedConsole(
        var time: Long,
        var level: String,
        var kind: String,
        var message: String,
        var source: String,
        var line: Int,
        var count: Int,
        var origin: String,
        var stack: String,
    )

    private class MergedNetwork(
        var time: Long,
        var kind: String,
        var method: String?,
        var url: String,
        var status: Int?,
        var ok: Boolean?,
        var durationMs: Long,
        var size: Long?,
        var error: String?,
        var requestHeaders: JsonObject,
        var responseHeaders: JsonObject,
        var initiatorType: String?,
        var startTime: Long?,
        var count: Int,
    )

    private fun JsonObject.longField(key: String, fallback: Long = 0L): Long =
        (this[key] as? JsonPrimitive)?.content?.toLongOrNull() ?: fallback

    private fun JsonObject.intField(key: String, fallback: Int = 0): Int =
        (this[key] as? JsonPrimitive)?.content?.toIntOrNull() ?: fallback

    private fun JsonObject.boolField(key: String): Boolean? =
        (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toBooleanStrictOrNull()

    private fun JsonObject.nullableLong(key: String): Long? =
        (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content?.toLongOrNull()

    private fun JsonObject.text(key: String): String =
        (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: ""

    private fun JsonObject.stringOrNull(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content?.takeIf { it.isNotBlank() && it != "null" }

    private fun levelsMatch(entryLevel: String, wanted: String): Boolean = when (wanted.lowercase()) {
        "error" -> entryLevel == "error"
        "warn" -> entryLevel == "warn"
        "log" -> entryLevel == "log" || entryLevel == "debug"
        else -> true
    }

    private fun enterText(value: String, max: Int): String =
        DiagnosticRedaction.truncate(DiagnosticRedaction.redactText(value, false), max)

    /**
     * `browser_console` 的结果：原生 onConsoleMessage + 注入脚本的 console / error / unhandledrejection。
     * 相同的 native / script 条目合并成一条；脚本的 exception 优先保留（有 stack）。
     */
    fun buildConsoleReport(
        url: String,
        native: List<NativeConsoleEntry>,
        nativeDropped: Int,
        script: JsonObject,
        limit: Int,
        level: String,
    ): JsonObject {
        val merged = ArrayList<MergedConsole>()
        for (item in script.objects("console")) {
            val message = enterText(item.text("message"), DiagnosticLimits.MAX_MESSAGE)
            val lvl = normalizeDiagnosticLevel(item.str("level") ?: "log")
            val source = item.text("source").let { if (it.isBlank()) "" else DiagnosticRedaction.redactUrl(it) }
            merged += MergedConsole(
                time = item.longField("t"),
                level = lvl,
                kind = "console",
                message = message,
                source = source,
                line = item.intField("line", 0),
                count = item.intField("count", 1).coerceAtLeast(1),
                origin = "script",
                stack = "",
            )
        }
        for (item in script.objects("errors")) {
            val rawKind = item.str("kind") ?: "error"
            val kind = if (rawKind.equals("unhandledrejection", true)) "unhandledrejection" else "exception"
            val source = item.text("source").let { if (it.isBlank()) "" else DiagnosticRedaction.redactUrl(it) }
            merged += MergedConsole(
                time = item.longField("t"),
                level = "error",
                kind = kind,
                message = enterText(item.text("message"), DiagnosticLimits.MAX_MESSAGE),
                source = source,
                line = item.intField("line", 0),
                count = item.intField("count", 1).coerceAtLeast(1),
                origin = "script",
                stack = enterText(item.text("stack"), DiagnosticLimits.MAX_STACK),
            )
        }
        for (entry in native) {
            val candidate = MergedConsole(
                time = entry.time,
                level = normalizeDiagnosticLevel(entry.level),
                kind = "native",
                message = enterText(entry.message, DiagnosticLimits.MAX_MESSAGE),
                source = if (entry.source.isBlank()) "" else DiagnosticRedaction.redactUrl(entry.source),
                line = entry.line,
                count = entry.count.coerceAtLeast(1),
                origin = "native",
                stack = "",
            )
            val matchIndex = merged.indexOfLast { existing ->
                existing.origin == "script" &&
                    existing.level == candidate.level &&
                    existing.message == candidate.message &&
                    abs(existing.time - candidate.time) <= DiagnosticLimits.MATCH_WINDOW_MS &&
                    sameConsoleSource(existing, candidate)
            }
            if (matchIndex < 0) {
                merged += candidate
                continue
            }
            val existing = merged[matchIndex]
            val count = maxOf(existing.count, candidate.count)
            val time = minOf(existing.time, candidate.time)
            if (existing.kind == "exception" || existing.kind == "unhandledrejection") {
                existing.count = count
                existing.time = time
                if (existing.source.isEmpty() && candidate.source.isNotEmpty()) {
                    existing.source = candidate.source
                    existing.line = candidate.line
                }
            } else {
                // 控制台消息以原生回调为准（不受页面改写影响），保留合并后的次数。
                merged[matchIndex] = candidate.also {
                    it.count = count
                    it.time = time
                }
            }
        }
        merged.sortBy { it.time }
        val wanted = level.ifBlank { "all" }
        val filtered = merged.filter { levelsMatch(it.level, wanted) }
        var truncated = false
        val cappedLimit = limit.coerceIn(1, DiagnosticLimits.MAX_LIMIT)
        val selected = if (filtered.size > cappedLimit) {
            truncated = true
            filtered.takeLast(cappedLimit).toMutableList()
        } else {
            filtered.toMutableList()
        }
        val scriptDropped = (script["dropped"] as? JsonObject)?.let {
            it.intField("console") + it.intField("errors")
        } ?: 0
        val dropped = nativeDropped + scriptDropped
        val urlRedacted = DiagnosticRedaction.redactUrl(url)

        fun render(): JsonObject {
            val entries = JsonArray(selected.mapIndexed { index, entry -> consoleEntryJson(index + 1, entry) })
            val errors = selected.count { it.level == "error" }
            val map = LinkedHashMap<String, JsonElement>()
            map["url"] = JsonPrimitive(urlRedacted)
            map["entries"] = entries
            map["errors"] = JsonPrimitive(errors)
            map["dropped"] = JsonPrimitive(dropped)
            map["truncated"] = JsonPrimitive(truncated)
            return JsonObject(map)
        }

        var result = render()
        while (selected.isNotEmpty() && result.toString().length > DiagnosticLimits.MAX_REPORT_CHARS) {
            selected.removeAt(0)
            truncated = true
            result = render()
        }
        return result
    }

    private fun sameConsoleSource(a: MergedConsole, b: MergedConsole): Boolean {
        if (a.source.isEmpty() || b.source.isEmpty()) return true
        if (a.source != b.source) return false
        return a.line == 0 || b.line == 0 || a.line == b.line
    }

    private fun consoleEntryJson(seq: Int, entry: MergedConsole): JsonObject {
        val map = LinkedHashMap<String, JsonElement>()
        map["seq"] = JsonPrimitive(seq)
        map["time"] = JsonPrimitive(entry.time)
        map["level"] = JsonPrimitive(entry.level)
        map["kind"] = JsonPrimitive(entry.kind)
        map["message"] = JsonPrimitive(enterText(entry.message, DiagnosticLimits.MAX_MESSAGE))
        map["source"] = JsonPrimitive(if (entry.source.isBlank()) "" else DiagnosticRedaction.redactUrl(entry.source))
        map["line"] = JsonPrimitive(entry.line.coerceAtLeast(0))
        map["count"] = JsonPrimitive(entry.count.coerceAtLeast(1))
        map["origin"] = JsonPrimitive(entry.origin)
        if (entry.stack.isNotBlank()) map["stack"] = JsonPrimitive(enterText(entry.stack, DiagnosticLimits.MAX_STACK))
        return JsonObject(map)
    }

    /**
     * `browser_network` 的结果：fetch / XHR 包装（状态、耗时、脱敏头）+ Resource Timing（只有名字 / 耗时 / 大小）。
     * 不采集请求体 / 响应体；不重发请求。
     */
    fun buildNetworkReport(url: String, script: JsonObject, limit: Int, filter: String): JsonObject {
        val merged = ArrayList<MergedNetwork>()
        for (item in script.objects("network")) {
            val kind = (item.str("source") ?: "fetch").let { if (it == "xhr") "xhr" else "fetch" }
            val status = item.intField("status", 0)
            val error = item.stringOrNull("error")?.let { enterText(it, 300) }
            val ok = item.boolField("ok") ?: (status in 200..299)
            val requestHeaders = DiagnosticRedaction.redactHeaders(item["reqHeaders"] as? JsonObject)
            val responseHeaders = DiagnosticRedaction.redactHeaders(item["resHeaders"] as? JsonObject)
            merged += MergedNetwork(
                time = item.longField("t"),
                kind = kind,
                method = (item.str("method") ?: "GET").uppercase(),
                url = DiagnosticRedaction.redactUrl(item.text("url")),
                status = status,
                ok = ok,
                durationMs = item.longField("durationMs").coerceAtLeast(0),
                size = item.nullableLong("size")?.coerceAtLeast(0),
                error = error,
                requestHeaders = requestHeaders,
                responseHeaders = responseHeaders,
                initiatorType = null,
                startTime = null,
                count = 1,
            )
        }
        for (item in script.objects("resources")) {
            merged += MergedNetwork(
                time = item.longField("t"),
                kind = "resource",
                method = null,
                url = DiagnosticRedaction.redactUrl(item.text("name")),
                status = null,
                ok = null,
                durationMs = item.longField("durationMs").coerceAtLeast(0),
                size = item.nullableLong("transferSize")?.coerceAtLeast(0),
                error = null,
                requestHeaders = JsonObject(emptyMap()),
                responseHeaders = JsonObject(emptyMap()),
                initiatorType = item.text("initiatorType"),
                startTime = item.longField("startTime"),
                count = item.intField("count", 1).coerceAtLeast(1),
            )
        }
        merged.sortBy { it.time }
        val wanted = filter.ifBlank { "all" }.lowercase()
        val filtered = when (wanted) {
            "fetch", "xhr", "resource" -> merged.filter { it.kind == wanted }
            "failed" -> merged.filter { it.ok == false || it.error != null }
            else -> merged
        }
        var truncated = false
        val cappedLimit = limit.coerceIn(1, DiagnosticLimits.MAX_LIMIT)
        val selected = if (filtered.size > cappedLimit) {
            truncated = true
            filtered.takeLast(cappedLimit).toMutableList()
        } else {
            filtered.toMutableList()
        }
        val scriptDropped = (script["dropped"] as? JsonObject)?.let {
            it.intField("network") + it.intField("resources")
        } ?: 0
        val urlRedacted = DiagnosticRedaction.redactUrl(url)

        fun render(): JsonObject {
            val entries = JsonArray(selected.mapIndexed { index, entry -> networkEntryJson(index + 1, entry) })
            val map = LinkedHashMap<String, JsonElement>()
            map["url"] = JsonPrimitive(urlRedacted)
            map["entries"] = entries
            map["note"] = JsonPrimitive(NETWORK_NOTE)
            map["dropped"] = JsonPrimitive(scriptDropped)
            map["truncated"] = JsonPrimitive(truncated)
            return JsonObject(map)
        }

        var result = render()
        while (selected.isNotEmpty() && result.toString().length > DiagnosticLimits.MAX_REPORT_CHARS) {
            selected.removeAt(0)
            truncated = true
            result = render()
        }
        return result
    }

    private fun networkEntryJson(seq: Int, entry: MergedNetwork): JsonObject {
        val map = LinkedHashMap<String, JsonElement>()
        map["seq"] = JsonPrimitive(seq)
        map["time"] = JsonPrimitive(entry.time)
        map["kind"] = JsonPrimitive(entry.kind)
        map["method"] = entry.method?.let { JsonPrimitive(it) } ?: JsonNull
        map["url"] = JsonPrimitive(entry.url)
        map["status"] = entry.status?.let { JsonPrimitive(it) } ?: JsonNull
        map["ok"] = entry.ok?.let { JsonPrimitive(it) } ?: JsonNull
        map["durationMs"] = JsonPrimitive(entry.durationMs)
        map["size"] = entry.size?.let { JsonPrimitive(it) } ?: JsonNull
        map["error"] = entry.error?.let { JsonPrimitive(it) } ?: JsonNull
        if (entry.kind == "resource") {
            map["initiatorType"] = JsonPrimitive(entry.initiatorType.orEmpty())
            map["startTime"] = JsonPrimitive(entry.startTime ?: 0L)
            map["count"] = JsonPrimitive(entry.count)
        } else {
            map["requestHeaders"] = entry.requestHeaders
            map["responseHeaders"] = entry.responseHeaders
        }
        return JsonObject(map)
    }

    /** DOM 结果离开 App 前的最后一道：重新脱敏 / 截断，URL 统一用当前页地址（脱敏后）。 */
    fun sanitizeDomResult(page: JsonObject, url: String, selector: String?): JsonObject {
        val out = LinkedHashMap<String, JsonElement>()
        out["url"] = JsonPrimitive(DiagnosticRedaction.redactUrl(url))
        if (selector != null) out["selector"] = JsonPrimitive(selector)
        val ok = page.boolField("ok") ?: false
        out["ok"] = JsonPrimitive(ok)
        if (!ok) {
            page["reason"]?.let { out["reason"] = it }
            page.stringOrNull("message")?.let { out["message"] = JsonPrimitive(enterText(it, 500)) }
            return JsonObject(out)
        }
        fun textOf(element: JsonElement?): String = (element as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: ""
        if (selector == null) {
            page["title"]?.let { out["title"] = JsonPrimitive(enterText(textOf(it), 200)) }
            page["viewport"]?.let { out["viewport"] = it }
            page["counts"]?.let { out["counts"] = it }
            page["text"]?.let { out["text"] = JsonPrimitive(DiagnosticRedaction.redactText(textOf(it), false)) }
            page["textTruncated"]?.let { out["textTruncated"] = it }
            page["html"]?.let { out["html"] = JsonPrimitive(DiagnosticRedaction.redactText(textOf(it), false)) }
            page["htmlTruncated"]?.let { out["htmlTruncated"] = it }
            page["htmlLength"]?.let { out["htmlLength"] = it }
            return JsonObject(out)
        }
        page["tag"]?.let { out["tag"] = it }
        page["id"]?.let { out["id"] = JsonPrimitive(enterText(textOf(it), 200)) }
        page["classes"]?.let { out["classes"] = it }
        page["rect"]?.let { out["rect"] = it }
        page["computed"]?.let { value ->
            val computed = LinkedHashMap<String, JsonElement>()
            (value as? JsonObject)?.forEach { (name, element) ->
                computed[name] = JsonPrimitive(enterText(textOf(element), 120))
            }
            out["computed"] = JsonObject(computed)
        }
        val attributes = page["attributes"]
        val isPassword = (page.str("tag") == "input") && (attributes as? JsonArray)?.any { attr ->
            val obj = attr as? JsonObject ?: return@any false
            obj.str("name").equals("type", true) && obj.str("value").equals("password", true)
        } == true
        if (attributes is JsonArray) {
            val sanitized = attributes.map { attr ->
                val obj = attr as? JsonObject ?: return@map attr
                val name = obj.str("name").orEmpty()
                val rawValue = obj.str("value").orEmpty()
                val lower = name.lowercase()
                val value = when {
                    lower in URL_ATTRIBUTES -> DiagnosticRedaction.redactUrl(rawValue)
                    lower == "value" && isPassword -> "***"
                    else -> enterText(rawValue, 200)
                }
                val map = LinkedHashMap<String, JsonElement>()
                map["name"] = JsonPrimitive(name)
                map["value"] = JsonPrimitive(value)
                JsonObject(map)
            }
            out["attributes"] = JsonArray(sanitized)
        }
        page["text"]?.let { out["text"] = JsonPrimitive(DiagnosticRedaction.redactText(textOf(it), false)) }
        page["outerHTML"]?.let { element ->
            val raw = textOf(element)
            val clean = if (isPassword) {
                HTML_VALUE_ATTRIBUTE.replace(raw) { match -> match.groupValues[1] + match.groupValues[2] + "***" }
            } else {
                raw
            }
            out["outerHTML"] = JsonPrimitive(DiagnosticRedaction.redactText(clean, false))
        }
        page["outerHTMLTruncated"]?.let { out["outerHTMLTruncated"] = it }
        page["highlighted"]?.let { out["highlighted"] = it }
        return JsonObject(out)
    }

    private val URL_ATTRIBUTES = setOf("href", "src", "action", "data-url", "formaction")
    private val HTML_VALUE_ATTRIBUTE = Regex("(\\bvalue\\s*=\\s*)([\"']?)[^\"'\\s>]*", RegexOption.IGNORE_CASE)
}
