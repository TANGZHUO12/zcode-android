package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.ui.Zh
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 钩子页的纯逻辑（对照上游 `store/hooksStore.ts`、`HookForm.tsx`、`HooksSection.tsx`）。 */
class HookLogicTest {
    private fun hook(vararg pairs: Pair<String, Any?>) = jsonObj(*pairs)

    private fun zcodeHook(scope: String = "user", projectPath: String? = null) =
        jsonObj("source" to "zcode", "scope" to scope, "directoryPath" to "", "projectPath" to projectPath)

    @Test
    fun `hooks are sorted by where they come from and whether they can be edited`() {
        // 没写 editable：来源是 zcode（或者没写）的能编辑。
        assertTrue(isEditableHook(hook("event" to "Stop")))
        assertTrue(isEditableHook(hook("event" to "Stop", "location" to zcodeHook())))
        assertFalse(isEditableHook(hook("event" to "Stop", "location" to jsonObj("source" to "claude"))))
        assertFalse(isEditableHook(hook("event" to "Stop", "editable" to false, "location" to zcodeHook())))
        // 写了 editable 就以它为准：true 是用户自己的钩子，能编辑、能删除，不是「旧版」（1.7.0 修的运算符优先级）。
        assertTrue(isEditableHook(hook("event" to "Stop", "editable" to true, "location" to zcodeHook())))
        assertTrue(isEditableHook(hook("event" to "Stop", "editable" to true, "location" to zcodeHook("project"))))
        assertFalse(isLegacyHook(hook("event" to "Stop", "editable" to true, "location" to zcodeHook())))
        assertTrue(isLegacyHook(hook("event" to "Stop", "editable" to false, "location" to jsonObj("source" to "claude"))))
        // ZCode 自己的只读钩子留在「已安装」里（没写来源也算 ZCode 的）；别的来源的是「旧版」。
        assertTrue(isReadOnlyZCodeHook(hook("event" to "Stop", "editable" to false, "location" to zcodeHook())))
        assertTrue(isReadOnlyZCodeHook(hook("event" to "Stop", "editable" to false)))
        assertTrue(isLegacyHook(hook("event" to "Stop", "location" to jsonObj("source" to "claude", "scope" to "user"))))
        assertTrue(isLegacyHook(hook("event" to "Stop", "editable" to false, "location" to jsonObj("source" to "agents"))))
        assertFalse(isLegacyHook(hook("event" to "Stop")))
        assertEquals("user", hookScope(hook()))
        assertEquals("project", hookScope(hook("location" to zcodeHook("project", "/repo"))))
    }

    @Test
    fun `only project hooks carrying a workspace marker need trust`() {
        val pending = hook("workspaceHook" to jsonObj("trustState" to "pending_trust"))
        val trusted = hook("workspaceHook" to jsonObj("trustState" to "trusted_persistent"))
        assertTrue(requiresHookTrust(pending))
        assertFalse(requiresHookTrust(trusted))
        assertFalse(requiresHookTrust(hook()))
        assertFalse(hookScriptUnavailable(pending))
        assertTrue(hookScriptUnavailable(hook("workspaceHook" to jsonObj("trustState" to "blocked_untrusted", "scriptUnavailable" to true))))
    }

    @Test
    fun `the row shows the command followed by its arguments`() {
        assertEquals("bash -lc echo hi", hookCommandText(hook("command" to "bash", "args" to listOf("-lc", "echo hi"))))
        assertEquals("echo done", hookCommandText(hook("command" to "echo done")))
        assertEquals("", hookCommandText(hook()))
    }

    @Test
    fun `hooks are grouped for one scope and searched even on fields the row does not show`() {
        val mine = hook("id" to "1", "event" to "PreToolUse", "matcher" to "Bash", "location" to zcodeHook())
        val mineElsewhere = hook("id" to "2", "event" to "Stop", "location" to zcodeHook("project", "/other"))
        val legacy = hook("id" to "3", "event" to "Stop", "location" to jsonObj("source" to "claude", "scope" to "user", "directoryPath" to "/home/.claude"))
        val groups = groupHooks(listOf(mine, mineElsewhere, legacy), "user", "")
        assertEquals(listOf("1"), groups.installed.map { it.str("id") })
        assertEquals(listOf("3"), groups.legacy.map { it.str("id") })
        // 匹配器和所在目录界面上不显示，但能搜到。
        assertEquals(listOf("1"), groupHooks(listOf(mine, legacy), "user", "bash").installed.map { it.str("id") })
        assertEquals(listOf("3"), groupHooks(listOf(mine, legacy), "user", ".claude").legacy.map { it.str("id") })
        assertTrue(groupHooks(listOf(mine), "user", "nothing").installed.isEmpty())
    }

    @Test
    fun `a hook exactly as the server returns it lands in installed where it can be edited and deleted`() {
        // 服务端 loadHooks 返回的原样（2026-12-17 从平板上取下来的）：能改的带 editable=true，所在目录是解析后的真实路径。
        // 1.7.0 之前这一条被分到「旧版」里，只有「导入」、没有「删除」——用户说「钩子删不掉」就是它。
        val served = hook(
            "id" to "hook-zcode-user-0", "event" to "UserPromptSubmit", "type" to "command", "command" to "echo hook-ran", "timeout" to 60,
            "enabled" to true, "editable" to true,
            "configuredState" to jsonObj("sourceRootEnabled" to true, "declarationEnabled" to true, "runtimeHooksEnabled" to true, "configuredEnabled" to true, "sourcePath" to "/home/.zcode/cli/config.json"),
            "location" to jsonObj("source" to "zcode", "scope" to "user", "directoryPath" to "/home/.zcode/cli"),
        )
        val readOnly = hook("id" to "hook-zcode-user-1", "event" to "Stop", "editable" to false, "location" to zcodeHook())
        val legacy = hook("id" to "hook-claude-user-0", "event" to "Stop", "editable" to false, "location" to jsonObj("source" to "claude", "scope" to "user"))
        val groups = groupHooks(listOf(served, readOnly, legacy), "user", "")
        assertEquals(listOf("hook-zcode-user-0", "hook-zcode-user-1"), groups.installed.map { it.str("id") })
        assertEquals(listOf("hook-claude-user-0"), groups.legacy.map { it.str("id") })
        assertTrue(isEditableHook(served))
        assertFalse(isReadOnlyZCodeHook(served))
        assertTrue(isReadOnlyZCodeHook(readOnly))
    }

    @Test
    fun `plugin hooks come only from enabled plugins and follow the plugin scope`() {
        fun plugin(id: String, enabled: Boolean, hooks: List<JsonObject>) = jsonObj("id" to id, "name" to id, "enabled" to enabled, "hookDetails" to hooks)
        val hookA = jsonObj("event" to "SessionStart", "sourcePath" to "hooks/hooks.json")
        val hookB = jsonObj("event" to "Stop")
        val plugins = listOf(plugin("a@official", true, listOf(hookA)), plugin("b@official", false, listOf(hookB)), plugin("c@official", true, listOf(hookB)))
        val overview = jsonObj("installedPlugins" to listOf(jsonObj("id" to "a@official", "scope" to "user"), jsonObj("id" to "c@official", "scope" to "workspace")))
        val userPage = pluginHooks(plugins, overview, "user", "")
        assertEquals(listOf("a@official"), userPage.map { it.plugin.str("id") })
        assertEquals("user", userPage.single().pluginScope)
        assertEquals(listOf("c@official"), pluginHooks(plugins, overview, "project", "").map { it.plugin.str("id") })
        // 总览拿不到时层级未知：两边都留。
        assertEquals(2, pluginHooks(plugins, null, "user", "").size)
        assertEquals(2, pluginHooks(plugins, null, "project", "").size)
        assertEquals(listOf("a@official"), pluginHooks(plugins, overview, "user", "hooks.json").map { it.plugin.str("id") })
    }

    @Test
    fun `a new hook gets a fresh id the user location and the fields of its run type`() {
        val form = HookForm(
            event = "PostToolUse", type = HOOK_TYPE_PROCESS, matcher = " Write, Edit ", command = " bash ",
            args = "\n  -lc  \n\n echo hi\n", statusMessage = "检查中", timeout = " 30 ",
        )
        assertTrue(form.canSave())
        val created = form.toHook(base = null, workspacePath = "/repo", projectLevel = false)
        assertTrue(created.str("id")!!.startsWith("hook-"))
        assertEquals("PostToolUse", created.str("event"))
        assertEquals("process", created.str("type"))
        assertEquals("Write, Edit", created.str("matcher"))
        assertEquals("bash", created.str("command"))
        assertEquals(listOf("-lc", "echo hi"), created.strings("args"))
        assertEquals("检查中", created.str("statusMessage"))
        assertEquals(30L, created.long("timeout"))
        assertEquals(true, created.bool("enabled"))
        assertEquals(zcodeHook(), created["location"])
        assertFalse("async" in created)
        assertFalse("shell" in created)

        val project = HookForm(type = HOOK_TYPE_COMMAND, command = "echo done", async = true, shell = "/bin/sh").toHook(null, "/repo", projectLevel = true)
        assertEquals("command", project.str("type"))
        assertEquals(true, project.bool("async"))
        assertEquals("/bin/sh", project.str("shell"))
        assertFalse("args" in project)
        assertEquals(zcodeHook("project", "/repo"), project["location"])
        // 没写的东西不写进去：匹配器、状态消息、自定义字段都空着。
        assertFalse("matcher" in project)
        assertFalse("statusMessage" in project)
        assertFalse("custom" in project)
    }

    @Test
    fun `editing a hook replaces the form fields and drops the ones the new run type does not use`() {
        val original = hook(
            "id" to "hook-keep", "event" to "PreToolUse", "type" to "process", "command" to "bash", "args" to listOf("-lc", "x"),
            "timeout" to 15, "enabled" to false, "custom" to jsonObj("onError" to "deny"), "location" to zcodeHook(), "someFutureField" to 1,
        )
        val form = HookForm.fromHook(original)
        assertEquals("PreToolUse", form.event)
        assertEquals("process", form.type)
        assertEquals("-lc\nx", form.args)
        assertEquals("15", form.timeout)
        assertFalse(form.async)
        val edited = form.copy(type = HOOK_TYPE_COMMAND, command = "echo", shell = "").toHook(original, "/repo", projectLevel = false)
        assertEquals("hook-keep", edited.str("id"))
        assertEquals("command", edited.str("type"))
        // 原来的参数不能留着；停用状态和表单里没有的未知字段原样保留。
        assertFalse("args" in edited)
        assertEquals(false, edited.bool("enabled"))
        assertEquals(1, (edited["someFutureField"] as JsonPrimitive).intOrNull)
        assertEquals("deny", edited.sub("custom")?.str("onError"))
    }

    @Test
    fun `an empty shell keeps the old use-the-system-default marker but never creates one`() {
        val original = hook("id" to "h", "type" to "command", "command" to "echo", "shell" to true)
        val edited = HookForm.fromHook(original).toHook(original, "/w", projectLevel = false)
        assertEquals(true, (edited["shell"] as JsonPrimitive).booleanOrNull)
        val created = HookForm(type = HOOK_TYPE_COMMAND, command = "echo").toHook(null, "/w", projectLevel = false)
        assertFalse("shell" in created)
    }

    @Test
    fun `a bad timeout falls back to sixty seconds`() {
        assertEquals(60L, HookForm(command = "x", timeout = "abc").toHook(null, "/w", projectLevel = false).long("timeout"))
        assertEquals(60L, HookForm(command = "x", timeout = "").toHook(null, "/w", projectLevel = false).long("timeout"))
        assertEquals(5L, HookForm(command = "x", timeout = " 5 ").toHook(null, "/w", projectLevel = false).long("timeout"))
    }

    @Test
    fun `custom fields must be a JSON object and the command must not be blank`() {
        assertNull(HookForm(command = "x").customError())
        assertNull(HookForm(command = "x", customJson = "  ").customError())
        assertNull(HookForm(command = "x", customJson = """{"onError": "deny"}""").customError())
        assertEquals(Zh.SETTINGS_HOOKS_CUSTOM_JSON_PARSE_ERROR, HookForm(command = "x", customJson = "{oops").customError())
        assertEquals(Zh.SETTINGS_HOOKS_CUSTOM_JSON_OBJECT_ERROR, HookForm(command = "x", customJson = "[1, 2]").customError())
        assertEquals(Zh.SETTINGS_HOOKS_CUSTOM_JSON_OBJECT_ERROR, HookForm(command = "x", customJson = "null").customError())
        assertFalse(HookForm(command = "   ").canSave())
        assertFalse(HookForm(command = "x", customJson = "[]").canSave())
        assertTrue(HookForm(command = "x", customJson = "{}").canSave())
        val saved = HookForm(command = "x", customJson = """ {"onError":"deny"} """).toHook(null, "/w", projectLevel = false)
        assertEquals("deny", saved.sub("custom")?.str("onError"))
    }

    @Test
    fun `custom fields are shown as indented JSON and survive a round trip`() {
        val custom = JsonObject(
            mapOf(
                "onError" to JsonPrimitive("deny"),
                "nested" to JsonArray(listOf(JsonPrimitive(1), JsonObject(mapOf("a" to JsonPrimitive(true))))),
            ),
        )
        assertEquals("{\n  \"onError\": \"deny\",\n  \"nested\": [\n    1,\n    {\n      \"a\": true\n    }\n  ]\n}", prettyJson(custom))
        assertEquals("{}", prettyJson(jsonObj()))
        assertEquals("[]", prettyJson(JsonArray(emptyList())))
        assertEquals("\"x\"", prettyJson(JsonPrimitive("x")))
        val original = hook("command" to "x", "custom" to custom)
        assertEquals(custom, HookForm.fromHook(original).toHook(original, "/w", projectLevel = false).sub("custom"))
    }

    @Test
    fun `importing a legacy hook copies it with a new id enabled and moved into ZCode's own location`() {
        val legacy = hook("id" to "old", "event" to "Stop", "command" to "echo", "enabled" to false, "location" to jsonObj("source" to "claude", "scope" to "project", "projectPath" to "/repo"))
        val imported = importedHook(legacy, "/repo")
        assertNotEquals("old", imported.str("id"))
        assertTrue(imported.str("id")!!.startsWith("hook-"))
        assertEquals(true, imported.bool("enabled"))
        assertEquals("echo", imported.str("command"))
        assertEquals(zcodeHook("project", "/repo"), imported["location"])
        assertEquals(zcodeHook(), importedHook(JsonObject(legacy + ("location" to jsonObj("source" to "claude"))), "/w")["location"])
    }

    @Test
    fun `each reason a trust grant can fail has its own message`() {
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_REASON_BLOCKED_BY_POLICY, hookTrustFailureMessage("workspace_hooks_blocked_by_policy"))
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_REASON_BUNDLE_CHANGED, hookTrustFailureMessage("workspace_hooks_bundle_changed"))
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_REASON_SNAPSHOT_MISMATCH, hookTrustFailureMessage("workspace_hooks_snapshot_mismatch"))
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_REASON_POLICY_REQUIRES_PRETRUST, hookTrustFailureMessage("workspace_hooks_policy_requires_pretrust"))
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_REASON_TRUST_STORE_CORRUPT, hookTrustFailureMessage("workspace_hooks_trust_store_corrupt"))
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_REASON_CONFIG_UNREADABLE, hookTrustFailureMessage("workspace_hooks_config_unreadable"))
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_SCRIPT_UNAVAILABLE, hookTrustFailureMessage("workspace_hook_script_unavailable"))
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_REASON_REJECTED, hookTrustFailureMessage("something-else"))
        assertEquals(Zh.SETTINGS_HOOKS_REVIEW_REASON_REJECTED, hookTrustFailureMessage(null))
    }

    @Test
    fun `the seven events are in the upstream order`() {
        assertEquals(
            listOf("SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse", "PostToolUseFailure", "Stop"),
            HOOK_EVENTS,
        )
    }
}
