package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.launchRejectionReason
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 「工作流」页的纯逻辑（对照上游 `settings/saved-workflows/savedWorkflowArgsForm.ts`、`savedWorkflowRunHistory.ts`、
 * `useSavedWorkflowLauncher.ts`、`savedWorkflowLaunchPrompt.ts`）。输入的形状照规格里的真实示例（docs/design/工作流-实现规格.md §5.2）。
 */
class SavedWorkflowLogicTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private fun run(status: String?, createdAt: Long, updatedAt: Long = createdAt, extra: String = ""): JsonObject =
        json("""{"runId": "r-$createdAt", "name": "release-check", "status": ${status?.let { "\"$it\"" } ?: "null"}, "createdAt": $createdAt, "updatedAt": $updatedAt$extra}""")

    // ── 参数声明 ──────────────────────────────────────────────────────────────

    @Test
    fun `arg declarations are read with their type required flag default and description`() {
        val specs = parseArgSpecs(
            json("""{"target": {"type": "string", "required": true, "description": "package name"}, "skipTests": {"type": "boolean", "default": false},
                "retries": {"type": "number", "default": 3}, "matrix": {"type": "json", "default": {"a": [1, 2]}}}"""),
        )
        assertEquals(listOf("target", "skipTests", "retries", "matrix"), specs.map { it.name })
        assertEquals(listOf(ArgType.STRING, ArgType.BOOLEAN, ArgType.NUMBER, ArgType.JSON), specs.map { it.type })
        assertTrue(specs[0].required)
        assertFalse(specs[0].hasDefault)
        assertEquals("package name", specs[0].description)
        // 默认值统一成文字：布尔、数字是原样，对象是压缩的 JSON。
        assertEquals(listOf(null, "false", "3", """{"a":[1,2]}"""), specs.map { it.defaultText })
        assertTrue(specs[1].hasDefault)
        // 类型不认识按字符串算；没有 args 就是一张空表。
        assertEquals(ArgType.STRING, parseArgSpecs(json("""{"x": {"type": "mystery"}}""")).single().type)
        assertTrue(parseArgSpecs(null).isEmpty())
    }

    @Test
    fun `the args table writes back only what is set and nothing at all when empty`() {
        val build = buildArgsDeclaration(
            listOf(
                ArgSpec("target", ArgType.STRING, required = true, defaultText = null, description = " package "),
                ArgSpec("skipTests", ArgType.BOOLEAN, required = false, defaultText = "false", description = ""),
                ArgSpec("retries", ArgType.NUMBER, required = false, defaultText = "3", description = "times"),
                ArgSpec("matrix", ArgType.JSON, required = false, defaultText = """{"a":1}""", description = ""),
            ),
        )
        assertTrue(build.errors.isEmpty())
        assertEquals(
            json(
                """{"target": {"type": "string", "required": true, "description": "package"}, "skipTests": {"type": "boolean", "default": false},
                    "retries": {"type": "number", "default": 3, "description": "times"}, "matrix": {"type": "json", "default": {"a": 1}}}""",
            ),
            build.args,
        )
        assertNull(buildArgsDeclaration(emptyList()).args)
    }

    @Test
    fun `bad rows in the args table are reported and left out`() {
        val build = buildArgsDeclaration(
            listOf(
                ArgSpec("  ", ArgType.STRING, required = false, defaultText = null, description = ""),
                ArgSpec("a", ArgType.NUMBER, required = false, defaultText = "x", description = ""),
                ArgSpec("a", ArgType.STRING, required = false, defaultText = null, description = ""),
                ArgSpec("b", ArgType.BOOLEAN, required = false, defaultText = "yes", description = ""),
                ArgSpec("c", ArgType.JSON, required = false, defaultText = "{oops", description = ""),
                ArgSpec("d", ArgType.NUMBER, required = false, defaultText = "Infinity", description = ""),
            ),
        )
        assertEquals(
            mapOf(0 to ArgRowError.EMPTY_NAME, 1 to ArgRowError.INVALID_DEFAULT, 2 to ArgRowError.DUPLICATE_NAME, 3 to ArgRowError.INVALID_DEFAULT, 4 to ArgRowError.INVALID_DEFAULT, 5 to ArgRowError.INVALID_DEFAULT),
            build.errors,
        )
        assertNull(build.args)
    }

    // ── 元数据 ────────────────────────────────────────────────────────────────

    @Test
    fun `meta needs a description drops an empty when-to-use and notices real changes only`() {
        val saved = json("""{"description": "发布前检查", "whenToUse": "要发版时", "args": {"target": {"type": "string", "required": true}}}""")
        val draft = metaDraft(saved)
        assertEquals("发布前检查", draft.description)
        assertEquals("要发版时", draft.whenToUse)
        assertEquals(1, draft.args.size)
        // 没改：两边写出来一样，不算改过。
        assertFalse(isMetaDirty(saved, draft))
        // 只多打了空格、或参数表里换了顺序写法，也不算改过。
        assertFalse(isMetaDirty(saved, metaDraft(json("""{"description": " 发布前检查 ", "whenToUse": "要发版时", "args": {"target": {"type": "string", "required": true}}}"""))))
        assertTrue(isMetaDirty(saved, MetaDraft("发布前检查 v2", "要发版时", draft.args)))

        val cleared = buildMeta(MetaDraft("发布前检查", "   ", emptyList()))
        assertEquals(json("""{"description": "发布前检查"}"""), cleared.meta)
        assertFalse(cleared.descriptionRequired)
        assertTrue(cleared.errors.isEmpty())
        val blank = buildMeta(MetaDraft("  ", "", emptyList()))
        assertNull(blank.meta)
        assertTrue(blank.descriptionRequired)
    }

    // ── 运行时填的实参 ─────────────────────────────────────────────────────────

    @Test
    fun `launch args are collected with every error at once`() {
        val specs = listOf(
            ArgSpec("target", ArgType.STRING, required = true, defaultText = null, description = ""),
            ArgSpec("skip", ArgType.BOOLEAN, required = false, defaultText = "true", description = ""),
            ArgSpec("retries", ArgType.NUMBER, required = false, defaultText = null, description = ""),
            ArgSpec("must", ArgType.NUMBER, required = true, defaultText = "2", description = ""),
            ArgSpec("matrix", ArgType.JSON, required = false, defaultText = null, description = ""),
        )
        // 空的：有默认值的交给服务端回填（不报错）；非必填的就是缺席。
        val clean = collectLaunchArgs(specs, mapOf("target" to " packages/ui ", "retries" to " 3 "))
        assertTrue(clean.errors.isEmpty())
        assertEquals(json("""{"target": " packages/ui ", "skip": false, "retries": 3}"""), clean.args)
        // 必填、没有默认值又空着；数字不是数；JSON 读不出来：一次全报出来。
        val broken = collectLaunchArgs(specs, mapOf("retries" to "abc", "matrix" to "{oops"))
        assertEquals(
            mapOf("target" to LaunchFieldError.REQUIRED, "retries" to LaunchFieldError.INVALID_NUMBER, "matrix" to LaunchFieldError.INVALID_JSON),
            broken.errors,
        )
        assertEquals(json("""{"skip": false}"""), broken.args)
        // JSON 里的值原样带过去；NaN 过不去。
        // JSON 里的值原样带过去；整数不带小数点。
        val jsonArgs = collectLaunchArgs(specs, mapOf("target" to "x", "retries" to "4", "matrix" to """{"a":[1,"two"]}""")).args
        assertEquals(json("""{"a": [1, "two"]}"""), jsonArgs["matrix"])
        assertEquals(json("""{"retries": 4}"""), json("""{"retries": ${jsonArgs["retries"]}}"""))
        assertTrue(collectLaunchArgs(specs, mapOf("target" to "x", "retries" to "Infinity")).errors.containsKey("retries"))
        assertTrue(collectLaunchArgs(emptyList(), emptyMap()).errors.isEmpty())
    }

    // ── 运行历史 ──────────────────────────────────────────────────────────────

    @Test
    fun `run statuses fold into four badges and a missing run counts as never`() {
        assertEquals(RunBadge.NEVER, runBadge(null))
        assertEquals(RunBadge.RUNNING, runBadge("pending"))
        assertEquals(RunBadge.RUNNING, runBadge("running"))
        assertEquals(RunBadge.COMPLETED, runBadge("completed"))
        assertEquals(RunBadge.ERRORED, runBadge("errored"))
        assertEquals(RunBadge.ERRORED, runBadge("failed"))
        assertEquals(RunBadge.STOPPED, runBadge("stopped"))
        assertEquals(RunBadge.STOPPED, runBadge("cancelled"))
    }

    @Test
    fun `the last run of each workflow is its newest record`() {
        // 第二条没有名字，不计入。
        val runs = listOf(
            run("errored", 10),
            run("completed", 400),
            json("""{"runId": "o", "name": "other", "status": "running", "createdAt": 5}"""),
            json("""{"runId": "n", "status": "completed", "createdAt": 9}"""),
        )
        val last = lastRunByName(runs)
        assertEquals(setOf("release-check", "other"), last.keys)
        assertEquals(400L, last["release-check"]?.long("createdAt"))
        assertEquals("o", last["other"]?.str("runId"))
        assertTrue(lastRunByName(emptyList()).isEmpty())
    }

    @Test
    fun `durations tokens chips and relative times follow the upstream wording`() {
        val now = 1_000_000L
        // 还在跑的按现在算。
        assertEquals(1_000_000L - 500L, runDurationMs(run("running", 500, updatedAt = 600), now))
        assertEquals(0L, runDurationMs(run("completed", 500, updatedAt = 400), now))
        assertEquals("30 秒", runDurationLabel(30_400))
        assertEquals("1 分 20 秒", runDurationLabel(80_400))
        assertEquals("999", runTokensLabel(999.4))
        assertEquals("38.2k", runTokensLabel(38200.0))
        assertEquals("12.3k", runTokensLabel(12_300.0))
        assertEquals("1.2M", runTokensLabel(1_230_000.0))
        assertEquals("—", runTokensLabel(null))
        assertEquals("—", runTokensLabel(Double.NaN))
        assertEquals(listOf("""target=packages/ui""", """flags={"a":1}""", "count=3", "on=true"), runArgChips(json("""{"target": "packages/ui", "flags": {"a": 1}, "count": 3, "on": true}""")))
        assertTrue(runArgChips(null).isEmpty())
        assertEquals(Zh.AUTOMATIONS_TIME_JUST_NOW, runRelativeTime(now - 30_000, now))
        assertEquals("5 分钟前", runRelativeTime(now - 5 * 60_000, now))
        assertEquals("3 小时前", runRelativeTime(now - 3 * 3_600_000, now))
        assertEquals("2 天前", runRelativeTime(now - 2 * 86_400_000, now))
        assertNull(runRelativeTime(null, now))
    }

    @Test
    fun `latest artifacts come from the newest finished run that has some`() {
        assertNull(latestArtifacts(emptyList()))
        val runs = listOf(
            run("completed", 10, extra = """, "artifacts": [{"name": "old.txt"}]"""),
            run("completed", 20),
            run("errored", 30, extra = """, "artifacts": [{"name": "broken.txt"}]"""),
            run("completed", 40, extra = """, "artifacts": [{"path": "/tmp/report.html"}]"""),
        )
        assertEquals(listOf("report.html"), latestArtifacts(runs))
    }

    // ── 原因的文字、默认选谁、带去对话里的话 ────────────────────────────────────

    @Test
    fun `known reasons get their own words and unknown ones pass through`() {
        assertEquals(Zh.WORKFLOWS_HUB_REASON_NOT_FOUND, reasonText("not_found"))
        assertEquals(Zh.WORKFLOWS_HUB_LAUNCH_ERROR_COMPILE_FAILED, launchErrorText("compile_failed"))
        assertEquals(Zh.WORKFLOWS_HUB_LAUNCH_ERROR_UNSUPPORTED, launchErrorText("unsupported"))
        assertEquals(Zh.WORKFLOWS_HUB_LAUNCH_ERROR_GENERIC, launchErrorText("something-new"))
        assertEquals("something-new", reasonText("something-new"))
        assertEquals("", reasonText(null))
    }

    @Test
    fun `the active project is the default target and otherwise the first candidate`() {
        val ids = listOf("a", "b", "c")
        assertEquals("b", defaultTarget("b", ids) { it })
        assertEquals("a", defaultTarget("zzz", ids) { it })
        assertEquals("a", defaultTarget(null, ids) { it })
        assertNull(defaultTarget("a", emptyList<String>()) { it })
    }

    @Test
    fun `the prompts prefilled for chat are the upstream ones`() {
        assertEquals("帮我设计一个工作流，跑通后保存到本项目：", createPrompt(global = false))
        assertEquals("帮我设计一个工作流，跑通后用 SaveWorkflow 保存为全局工作流（scope: \"global\"）：", createPrompt(global = true))
        assertEquals("请修订已保存的工作流「release-check」（/p/release-check.dwf.ts）：", revisePrompt("release-check", "/p/release-check.dwf.ts", global = false))
        assertTrue(revisePrompt("release-check", "/p/release-check.dwf.ts", global = true).endsWith("它是全局工作流，保存时保持 scope: \"global\"。"))
        assertTrue(promotePrompt("release-check", "/p/x.dwf.ts").startsWith("请把已保存的项目工作流「release-check」（/p/x.dwf.ts）提升为全局工作流。"))
        assertTrue(promotePrompt("release-check", "/p/x.dwf.ts").contains("不要改动原来的项目工作流文件"))
    }

    @Test
    fun `the rejection code of a launch is mapped to a reason from the known list`() {
        assertNull(launchRejectionReason(null))
        assertEquals("unsupported", launchRejectionReason("fault.command.capabilityUnsupported"))
        assertEquals("not_found", launchRejectionReason("fault.command.savedWorkflowStartRejected.not_found"))
        assertEquals("session_busy", launchRejectionReason("fault.command.savedWorkflowStartRejected.session_busy"))
        // 不在词表里的后缀、或者别的 fault：都不是原因码。
        assertNull(launchRejectionReason("fault.command.savedWorkflowStartRejected.whatever"))
        assertNull(launchRejectionReason("fault.command.somethingElse"))
    }

}
