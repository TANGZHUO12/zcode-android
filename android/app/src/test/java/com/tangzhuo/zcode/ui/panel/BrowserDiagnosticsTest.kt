package com.tangzhuo.zcode.ui.panel

import com.tangzhuo.zcode.data.arr
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.str
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 调试三件套（1.7.4）的 Kotlin 纯逻辑：强制脱敏、去重、条数 / 体积上限、合并 / 过滤、DOM 脱敏、eval 上限。
 * 注入脚本本身在 tools/test-browser-bridge.mjs 的 vm 测试里跑；原生 onConsoleMessage 的线程 / 覆盖要真机验。
 */
class BrowserDiagnosticsTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text) as JsonObject

    @Test
    fun `redaction masks tokens passwords jwts headers and urls`() {
        val text = DiagnosticRedaction.redactText(
            "Authorization: Bearer abc.def.ghi password=hunter2 \"token\":\"JSONSECRET\" " +
                "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef",
        )
        assertFalse(text.contains("abc.def.ghi"))
        assertFalse(text.contains("hunter2"))
        assertFalse(text.contains("JSONSECRET"))
        assertTrue(text.contains("***"))
        assertTrue(DiagnosticRedaction.redactText("Bearer abc.def.ghi").contains("Bearer ***"))
        assertTrue(text.contains("password=***"))
        assertTrue(text.contains("[JWT]"))
        assertEquals("token=***&x=1", DiagnosticRedaction.redactText("token=tok123&x=1"))

        val pii = DiagnosticRedaction.redactText("mail user@example.test phone 13800138000", maskPii = true)
        assertTrue(pii.contains("[email]"))
        assertTrue(pii.contains("[phone]"))
        assertFalse(pii.contains("user@example.test"))
        assertFalse(pii.contains("13800138000"))
        assertFalse(DiagnosticRedaction.redactText("mail user@example.test").contains("[email]"))

        val url = DiagnosticRedaction.redactUrl("https://user:pass@example.test/a?access_token=SECRET&page=1#code=SE2")
        assertTrue(url, url.startsWith("https://***@"))
        assertFalse(url.contains("SECRET"))
        assertFalse(url.contains("SE2"))
        assertTrue(url.contains("access_token=***"))
        assertEquals(400, DiagnosticRedaction.redactUrl("https://example.test/" + "a".repeat(500)).length)
        // 截断后的长度不超过上限（含省略提示）。
        assertEquals(1000, DiagnosticRedaction.truncate("x".repeat(5000), 1000).length)
    }

    @Test
    fun `native console buffer redacts dedupes caps and clears`() {
        var now = 1_000L
        val buffer = NativeConsoleBuffer(maxEntries = 3, dedupeWindowMs = 15_000L, clock = { now })
        buffer.add("error", "boom token=SECRET123", "https://x.test/app.js?token=SECRET", 42)
        var snap = buffer.snapshot()
        assertEquals(1, snap.size)
        assertEquals("error", snap[0].level)
        assertFalse(snap[0].message.contains("SECRET123"))
        assertTrue(snap[0].message.contains("token=***"))
        assertFalse(snap[0].source.contains("SECRET"))
        assertEquals(42, snap[0].line)
        assertEquals(1, snap[0].count)

        // 同一个窗口里的相同记录合并，level 归一（ERROR / error）。
        buffer.add("ERROR", "boom token=SECRET123", "https://x.test/app.js?token=SECRET", 42)
        assertEquals(1, buffer.snapshot().size)
        assertEquals(2, buffer.snapshot()[0].count)
        // 过了去重窗口重新记一条。
        now += 20_000
        buffer.add("error", "boom token=SECRET123", "https://x.test/app.js?token=SECRET", 42)
        assertEquals(2, buffer.snapshot().size)

        // 环形上限 3：丢最旧的，dropped 计数。
        now += 20_000
        buffer.add("log", "a", "", 0)
        now += 20_000
        buffer.add("log", "b", "", 0)
        snap = buffer.snapshot()
        assertEquals(3, snap.size)
        assertEquals(1, buffer.dropped())
        assertEquals("a", snap[1].message)
        assertEquals("b", snap[2].message)

        // 单条不超过 1000 字。
        buffer.add("log", "z".repeat(5000), "", 0)
        assertTrue(buffer.snapshot().last().message.length <= 1000)

        buffer.clear()
        assertTrue(buffer.snapshot().isEmpty())
        assertEquals(0, buffer.dropped())
    }

    @Test
    fun `console report merges native and script duplicates, filters, limits and caps size`() {
        val native = listOf(
            NativeConsoleEntry(seq = 1, time = 1000, level = "log", message = "hello", source = "", line = 0, count = 1),
            NativeConsoleEntry(seq = 2, time = 2000, level = "error", message = "boom", source = "https://app.test/a.js", line = 42, count = 1),
        )
        val script = json(
            """{
              "console":[
                {"t":1000,"level":"info","message":"hello","count":1},
                {"t":1200,"level":"warn","message":"careful","count":2}
              ],
              "errors":[
                {"t":2000,"kind":"error","message":"boom","source":"https://app.test/a.js","line":42,"col":1,"stack":"Error: boom\n token=SECRET","count":1}
              ],
              "dropped":{"console":0,"errors":0}
            }""",
        )
        val report = BrowserDiagnostics.buildConsoleReport(
            url = "https://app.test/?token=SECRET",
            native = native,
            nativeDropped = 2,
            script = script,
            limit = 50,
            level = "all",
        )
        assertEquals("https://app.test/?token=***", report.str("url"))
        val entries = report.arr("entries").map { it as JsonObject }
        // 3 条：hello（native 与 script 合并成一条 native）、careful（warn）、boom（脚本的 exception 保留 stack，和原生 error 合并）。
        assertEquals(3, entries.size)
        assertEquals("native", entries[0].str("kind"))
        assertEquals("native", entries[0].str("origin"))
        assertEquals("hello", entries[0].str("message"))
        assertEquals("warn", entries[1].str("level"))
        assertEquals(2, entries[1].str("count")?.toInt())
        assertEquals("exception", entries[2].str("kind"))
        assertEquals("script", entries[2].str("origin"))
        assertTrue(entries[2].str("stack")!!.contains("boom"))
        assertFalse(entries[2].str("stack")!!.contains("SECRET"))
        assertEquals(1, report.str("errors")?.toInt())
        assertEquals(2, report.str("dropped")?.toInt())
        assertEquals(false, report.bool("truncated"))
        assertTrue(report.toString().length <= DiagnosticLimits.MAX_REPORT_CHARS)
        // 序号重排成 1..n。
        assertEquals(listOf(1, 2, 3), entries.map { it.str("seq")?.toInt() })

        // 只看 error；limit 只留最新几条并标 truncated。
        val errorsOnly = BrowserDiagnostics.buildConsoleReport("https://app.test/", native, 0, script, 50, "error")
        assertEquals(1, errorsOnly.arr("entries").size)
        val limited = BrowserDiagnostics.buildConsoleReport("https://app.test/", native, 0, script, 2, "all")
        val limitedEntries = limited.arr("entries").map { it as JsonObject }
        assertEquals(2, limitedEntries.size)
        assertEquals("warn", limitedEntries[0].str("level"))
        assertEquals("exception", limitedEntries[1].str("kind"))
        assertEquals(true, limited.bool("truncated"))

        // 结果体积上限：20 条 900 字的消息裁到 8 KB 以内，保留较新的条目并标 truncated。
        val bigConsole = (0 until 20).joinToString(",") { i ->
            """{"t":${i * 10},"level":"log","message":"${"x".repeat(900)}","count":1}"""
        }
        val bigScript = json("""{"console":[$bigConsole],"errors":[],"dropped":{"console":0,"errors":0}}""")
        val big = BrowserDiagnostics.buildConsoleReport("https://app.test/", emptyList(), 0, bigScript, 100, "all")
        assertTrue(big.toString().length <= DiagnosticLimits.MAX_REPORT_CHARS)
        assertEquals(true, big.bool("truncated"))
        val kept = big.arr("entries")
        assertTrue(kept.isNotEmpty())
        // 留下来的最后一条是最新的（t=190）。
        assertEquals(190, (kept.last() as JsonObject).str("time")?.toInt())
    }

    @Test
    fun `network report normalizes fetch xhr resources, filters failed and never includes bodies`() {
        val script = json(
            """{
              "network":[
                {"t":1000,"source":"fetch","method":"post","url":"https://api.test/x?token=SECRET",
                 "status":500,"ok":false,"durationMs":12,
                 "reqHeaders":{"Authorization":"Bearer TOP","Accept":"application/json"},
                 "resHeaders":{"content-type":"application/json","set-cookie":"sid=SECRET"},
                 "size":128,"error":null},
                {"t":1200,"source":"xhr","method":"GET","url":"https://api.test/y",
                 "status":0,"ok":false,"durationMs":3,
                 "reqHeaders":{},"resHeaders":{},"size":null,"error":"network_error_or_cors_or_aborted"}
              ],
              "resources":[
                {"t":1100,"name":"https://cdn.test/app.js?access_token=SECRET2","initiatorType":"script",
                 "startTime":10,"durationMs":25,"transferSize":1234,"count":2}
              ],
              "dropped":{"network":0,"resources":1}
            }""",
        )
        val report = BrowserDiagnostics.buildNetworkReport("https://app.test/", script, 50, "all")
        assertEquals("响应体/请求体不采集；跨域 iframe/Worker 看不到", report.str("note"))
        assertEquals(1, report.str("dropped")?.toInt())
        val entries = report.arr("entries").map { it as JsonObject }
        assertEquals(3, entries.size)
        // 按时间排序：fetch(1000) → resource(1100) → xhr(1200)。
        val fetch = entries[0]
        assertEquals("fetch", fetch.str("kind"))
        assertEquals("POST", fetch.str("method"))
        assertFalse(fetch.str("url")!!.contains("SECRET"))
        assertTrue(fetch.str("url")!!.contains("token=***"))
        assertEquals(500, fetch.str("status")?.toInt())
        assertEquals(false, fetch.bool("ok"))
        assertEquals(128, fetch.str("size")?.toInt())
        val reqHeaders = fetch["requestHeaders"] as JsonObject
        assertEquals("***", reqHeaders.str("Authorization"))
        assertEquals("application/json", reqHeaders.str("Accept"))
        val resHeaders = fetch["responseHeaders"] as JsonObject
        assertEquals("***", resHeaders.str("set-cookie"))
        assertFalse(fetch.containsKey("body"))
        assertFalse(fetch.containsKey("responseBody"))

        val resource = entries[1]
        assertEquals("resource", resource.str("kind"))
        assertTrue(resource["status"] is JsonNull)
        assertTrue(resource["ok"] is JsonNull)
        assertFalse(resource.str("url")!!.contains("SECRET2"))
        assertEquals("script", resource.str("initiatorType"))
        assertEquals(2, resource.str("count")?.toInt())
        assertEquals(1234, resource.str("size")?.toInt())

        val xhr = entries[2]
        assertEquals("xhr", xhr.str("kind"))
        assertEquals(0, xhr.str("status")?.toInt())
        assertEquals("network_error_or_cors_or_aborted", xhr.str("error"))
        assertTrue(xhr["size"] is JsonNull)

        // failed 只看失败 / 网络错误（resource 没有状态不算）；resource 只看资源。
        val failed = BrowserDiagnostics.buildNetworkReport("https://app.test/", script, 50, "failed")
        assertEquals(listOf("fetch", "xhr"), failed.arr("entries").map { (it as JsonObject).str("kind") })
        val onlyResources = BrowserDiagnostics.buildNetworkReport("https://app.test/", script, 50, "resource")
        assertEquals(1, onlyResources.arr("entries").size)
        assertEquals("resource", (onlyResources.arr("entries")[0] as JsonObject).str("kind"))

        // limit 只留最新一条并标 truncated。
        val limited = BrowserDiagnostics.buildNetworkReport("https://app.test/", script, 1, "all")
        val limitedEntries = limited.arr("entries").map { it as JsonObject }
        assertEquals(1, limitedEntries.size)
        assertEquals("xhr", limitedEntries[0].str("kind"))
        assertEquals(true, limited.bool("truncated"))

        // 体积上限。
        val many = (0 until 20).joinToString(",") { i ->
            """{"t":${i * 10},"source":"fetch","method":"GET","url":"https://api.test/$i/${"p".repeat(500)}","status":200,"ok":true,"durationMs":1,"reqHeaders":{},"resHeaders":{},"size":1,"error":null}"""
        }
        val bigScript = json("""{"network":[$many],"resources":[],"dropped":{"network":0,"resources":0}}""")
        val big = BrowserDiagnostics.buildNetworkReport("https://app.test/", bigScript, 100, "all")
        assertTrue(big.toString().length <= DiagnosticLimits.MAX_REPORT_CHARS)
        assertEquals(true, big.bool("truncated"))
        assertNotNull(big.arr("entries").lastOrNull())
    }

    @Test
    fun `dom result is sanitized again before leaving the app`() {
        val page = json(
            """{
              "ok":true,"tag":"input","id":"pw","classes":["form"],
              "rect":{"x":1,"y":2,"width":3,"height":4},
              "computed":{"display":"block","color":"rgb(1, 2, 3)"},
              "attributes":[
                {"name":"type","value":"password"},
                {"name":"value","value":"hunter2"},
                {"name":"href","value":"https://x.test/?token=SECRET"}
              ],
              "text":"token=SECRET","outerHTML":"<input value=hunter2 token=SECRET>",
              "outerHTMLTruncated":false,"highlighted":true,
              "selector":"input#pw","url":"https://x.test/"
            }""",
        )
        val out = BrowserDiagnostics.sanitizeDomResult(page, "https://app.test/?token=SECRET", "input#pw")
        assertEquals("https://app.test/?token=***", out.str("url"))
        assertEquals("input#pw", out.str("selector"))
        assertEquals("input", out.str("tag"))
        assertEquals(true, out.bool("highlighted"))
        val attrs = out.arr("attributes").map { it as JsonObject }
        assertEquals("***", attrs.first { it.str("name") == "value" }.str("value"))
        assertEquals("https://x.test/?token=***", attrs.first { it.str("name") == "href" }.str("value"))
        assertFalse(out.str("text")!!.contains("SECRET"))
        assertFalse(out.str("outerHTML")!!.contains("SECRET"))
        assertFalse(out.str("outerHTML")!!.contains("hunter2"))

        val summary = json(
            """{
              "ok":true,"title":"T token=SECRET","viewport":{"width":1,"height":2,"dpr":3},
              "counts":{"elements":5},"text":"hi token=SECRET","textTruncated":false,
              "html":"<a href=/?token=SECRET>","htmlTruncated":false,"htmlLength":20
            }""",
        )
        val sanitized = BrowserDiagnostics.sanitizeDomResult(summary, "https://app.test/", null)
        assertFalse(sanitized.str("title")!!.contains("SECRET"))
        assertFalse(sanitized.str("text")!!.contains("SECRET"))
        assertFalse(sanitized.str("html")!!.contains("SECRET"))
        assertEquals("https://app.test/", sanitized.str("url"))

        val missing = BrowserDiagnostics.sanitizeDomResult(json("""{"ok":false,"reason":"not_found","selector":"#x"}"""), "https://app.test/", "#x")
        assertEquals(false, missing.bool("ok"))
        assertEquals("not_found", missing.str("reason"))
    }

    @Test
    fun `limits keep eval and dom bounded`() {
        assertEquals(8000, DiagnosticLimits.MAX_EVAL_CODE)
        assertEquals(8000, DiagnosticLimits.DEFAULT_EVAL_CHARS)
        assertEquals(16000, DiagnosticLimits.MAX_EVAL_CHARS)
        assertEquals(4000, DiagnosticLimits.MAX_HTML_DEFAULT)
        assertEquals(16000, DiagnosticLimits.MAX_HTML)
        assertEquals(100, DiagnosticLimits.MAX_CONSOLE)
        assertEquals(100, DiagnosticLimits.MAX_NETWORK)
        assertEquals(8000, DiagnosticLimits.MAX_REPORT_CHARS)
    }
}
