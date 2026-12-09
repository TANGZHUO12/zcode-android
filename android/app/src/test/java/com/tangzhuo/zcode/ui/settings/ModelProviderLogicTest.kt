package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.EntitlementState
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.startPlanEntitlementTarget
import com.tangzhuo.zcode.data.str
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 模型设置页的纯逻辑（对照上游 useModelProviderNavigation、providerFamilyConnectionVisibility、ProviderDraftSave、ProviderModelMetadata、StatusCards）。 */
class ModelProviderLogicTest {
    private fun json(text: String): JsonObject = Json.parseToJsonElement(text.trimIndent()).jsonObject

    private fun provider(id: String, access: JsonObject, accountState: JsonObject?) =
        jsonObj("providerId" to id, "effectiveConfig" to jsonObj("access" to access), "accountState" to accountState)

    private val individual = jsonObj("type" to "zhipu-account", "accountType" to "bigmodel", "mode" to "individual-coding-plan", "entitled" to true)

    /** 手机上 2026-12-04 实测的权益快照（GLM Coding Max），只留了用到的字段。 */
    private val maxSnapshot = json(
        """
        {
          "authenticated": true,
          "context": { "scope": "personal", "productId": "product-5b41f6", "displayName": "GLM Coding Max" },
          "provider": { "id": "account:bigmodel-individual-coding-plan", "name": "BigModel - Coding Plan" },
          "remaining": { "count": 21495, "isShow": true, "percentage": 23, "nextResetTime": 1796358066244 },
          "subscription": { "identityType": "unknown", "identityMasked": null, "details": [
            { "productId": "product-5b41f6", "productName": "GLM Coding Max", "billingCycle": "monthly",
              "renewTime": "2026-12-19T00:00:00.000Z", "expireTime": "2027-01-19T02:00:00.000Z", "purchaseTime": null, "beginTime": null }
          ] },
          "quota": { "level": "max", "limits": [
            { "type": "CREDIT_LIMIT", "unit": 3, "number": 5, "usage": 28000, "currentValue": 6504, "remaining": 21495, "percentage": 23, "nextResetTime": 1796358066244, "usageDetails": [] },
            { "type": "CREDIT_LIMIT", "unit": 6, "number": 1, "usage": 140000, "currentValue": 40721, "remaining": 99278, "percentage": 29, "nextResetTime": 1796908788983, "usageDetails": [] }
          ] },
          "mcpQuota": { "aggregate": { "type": "MCP_USAGE_LIMIT", "currentValue": 0, "usage": 0, "remaining": 1000, "percentage": 0, "nextResetTime": 1796400000000, "usageDetails": [] },
                        "level": "max", "scope": { "providerFamily": "bigmodel", "targetType": "PERSONAL" }, "serverTime": 1796344778000 }
        }
        """,
    )

    private fun entitlement(snapshot: JsonObject?, loading: Boolean = false, failed: Boolean = false) = EntitlementState(snapshot = snapshot, loading = loading, failed = failed)

    // ── 列表和详情 ──────────────────────────────────────────────────────────

    @Test
    fun `signed in with BigModel only its own entries are listed`() {
        val settings = jsonObj("providerFamilyDomain" to "bigmodel", "providerFamilyConnectionSelections" to jsonObj("bigmodel" to jsonObj("kind" to "individual-coding-plan")))
        val view = jsonObj("providerOrder" to listOf("p26-mock", "new-provider"))
        val groups = modelProviderNavGroups(view, settings, listOf("bigmodel"), "bigmodel")
        assertEquals("智谱", groups[0].first)
        // 用 BigModel 账号登录后，Z.ai 的入口和它的体验套餐会隐藏。
        assertEquals(listOf(NODE_FAMILY + "bigmodel", NODE_START_PLAN + "account:bigmodel-start-plan"), groups[0].second.map { it.first })
        assertEquals("自定义供应商", groups[1].first)
        assertEquals(listOf(NODE_CUSTOM + "p26-mock", NODE_CUSTOM + "new-provider"), groups[1].second.map { it.first })
        // 这个账号还能用 Z.ai 时，Z.ai 的入口也列出来。
        assertEquals(4, modelProviderNavGroups(view, settings, listOf("bigmodel", "zai"), "bigmodel")[0].second.size)
    }

    @Test
    fun `signed out all four entries are listed`() {
        val groups = modelProviderNavGroups(jsonObj("providerOrder" to emptyList<String>()), null, emptyList(), null)
        assertEquals(
            listOf(NODE_FAMILY + "zai", NODE_FAMILY + "bigmodel", NODE_START_PLAN + "account:zai-start-plan", NODE_START_PLAN + "account:bigmodel-start-plan"),
            groups[0].second.map { it.first },
        )
        assertTrue(groups[1].second.isEmpty())
    }

    @Test
    fun `start plan rows fall back to the login channel`() {
        // 上游 resolveStartPlanFamilyFromOAuthProvider：国内登录（zai_cn）没有关联 BigModel 时 Start 固定属于 BigModel。
        assertEquals("bigmodel", startPlanFamilyDomain(null, "zai_cn"))
        assertEquals("zai", startPlanFamilyDomain(null, "zai"))
        assertEquals("bigmodel", startPlanFamilyDomain(null, "bigmodel"))
        assertNull(startPlanFamilyDomain(null, null))
        // 账号设置里有区域时以它为准（zai_cn 也能被设置成 zai）。
        assertEquals("zai", startPlanFamilyDomain("zai", "zai_cn"))
        val view = jsonObj("providerOrder" to emptyList<String>())
        // 区域还是空的：付费的两行都列着，体验套餐只列登录渠道给的那一行（不再同时出现两个 Start 入口）。
        val groups = modelProviderNavGroups(view, null, emptyList(), startPlanFamilyDomain(null, "zai_cn"))
        assertEquals(
            listOf(NODE_FAMILY + "zai", NODE_FAMILY + "bigmodel", NODE_START_PLAN + "account:bigmodel-start-plan"),
            groups[0].second.map { it.first },
        )
    }

    @Test
    fun `the start plan is queried with its own identity`() {
        val startPlanAccess = jsonObj("type" to "zhipu-account", "accountType" to "bigmodel", "mode" to "start-plan", "entitled" to true)
        val available = provider("account:bigmodel-start-plan", startPlanAccess, jsonObj("availability" to "available", "entitled" to true))
        val disconnected = provider("account:zai-start-plan", startPlanAccess, jsonObj("availability" to "unavailable", "unavailableReason" to "not-connected"))
        val paid = provider("account:bigmodel-individual-coding-plan", individual, jsonObj("availability" to "available", "entitled" to true))
        val view = jsonObj("providers" to listOf(available, disconnected, paid))
        val target = startPlanEntitlementTarget(view, "account:bigmodel-start-plan")!!
        assertEquals("account:bigmodel-start-plan", target.providerId)
        // 家族取服务商 ID 里的那一段，套餐身份是 start-plan（服务端只认这个才走体验套餐的余额接口）。
        assertEquals("bigmodel", target.accountAccess.str("family"))
        assertEquals("start-plan", target.accountAccess.str("planKind"))
        // 没连上（查询也没用）和付费套餐都不问。
        assertNull(startPlanEntitlementTarget(view, "account:zai-start-plan"))
        assertNull(startPlanEntitlementTarget(view, "account:bigmodel-individual-coding-plan"))
        assertNull(startPlanEntitlementTarget(view, "p26-mock"))
        // 明确没有权益的仍要问：过期标记只在它的快照里。
        val notEntitled = provider("account:bigmodel-start-plan", startPlanAccess, jsonObj("availability" to "unavailable", "unavailableReason" to "not-entitled"))
        assertEquals("start-plan", startPlanEntitlementTarget(jsonObj("providers" to listOf(notEntitled)), "account:bigmodel-start-plan")!!.accountAccess.str("planKind"))
        assertNull(startPlanEntitlementTarget(jsonObj("providers" to listOf(provider("account:bigmodel-start-plan", startPlanAccess, jsonObj("availability" to "unavailable", "unavailableReason" to "credential-failed")))), "account:bigmodel-start-plan"))
    }

    @Test
    fun `a family resolves to the plan its connection mode points at`() {
        val unselected = jsonObj("providerFamilyDomain" to "bigmodel", "providerFamilyConnectionSelections" to jsonObj())
        val family = providerDetail(NODE_FAMILY + "bigmodel", null, unselected) as ProviderDetail.Family
        assertEquals("account:bigmodel-individual-coding-plan", family.providerId)
        assertEquals("BigModel", family.label)
        assertFalse(family.connected)
        val selected = providerDetail(NODE_FAMILY + "bigmodel", null, jsonObj("providerFamilyDomain" to "bigmodel", "providerFamilyConnectionSelections" to jsonObj("bigmodel" to jsonObj("kind" to "individual-coding-plan"))))
        assertTrue((selected as ProviderDetail.Family).connected)
        assertEquals(ProviderDetail.StartPlan("account:bigmodel-start-plan"), providerDetail(NODE_START_PLAN + "account:bigmodel-start-plan", null, null))
        // 自定义供应商被删了：详情不复存在。
        assertNull(providerDetail(NODE_CUSTOM + "gone", jsonObj("providerOrder" to listOf("other")), null))
        assertEquals(ProviderDetail.Custom("other"), providerDetail(NODE_CUSTOM + "other", jsonObj("providerOrder" to listOf("other")), null))
    }

    // ── 套餐的状态 ──────────────────────────────────────────────────────────

    @Test
    fun `a purchased plan comes from the subscription list`() {
        val state = codingPlanState(provider("account:bigmodel-individual-coding-plan", individual, jsonObj("availability" to "available", "entitled" to true)), entitlement(maxSnapshot), loading = false)
        assertEquals(CodingPlanStatus.Purchased, state.status)
        assertEquals("GLM Coding Max", state.planLevel)
        assertEquals("2026-12-19T00:00:00.000Z", state.renewTime)
        assertNull(state.statusLabel)
        // 状态卡的标题是后端给的套餐名，经 formatQuotaModelDisplayName 整理。
        assertEquals("GLM Coding Max", codingPlanCardTitle(state, startPlan = false))
        assertTrue(isMaxPlanLevel("GLM Coding Max"))
        assertFalse(isMaxPlanLevel("GLM Coding Pro"))
        assertEquals("编程套餐", codingPlanCardTitle(state.copy(status = CodingPlanStatus.NotPurchased), startPlan = false))
    }

    @Test
    fun `the plan status follows the account state first`() {
        val notConnected = provider("account:zai-individual-coding-plan", individual, jsonObj("availability" to "unavailable", "entitled" to false, "unavailableReason" to "not-connected"))
        assertEquals(CodingPlanStatus.Disconnected, codingPlanState(notConnected, entitlement(null), loading = false).status)
        assertEquals(CodingPlanStatus.Checking, codingPlanState(notConnected, entitlement(null), loading = true).status)
        // 服务端明确说没有资格是「未开通」，不是没连上。
        val notEntitled = provider("account:bigmodel-start-plan", individual, jsonObj("availability" to "unavailable", "entitled" to false, "unavailableReason" to "not-entitled"))
        assertEquals(CodingPlanStatus.NotPurchased, codingPlanState(notEntitled, entitlement(null), loading = false).status)
        // 凭据失效是获取失败。
        val credentialFailed = provider("account:bigmodel-individual-coding-plan", individual, jsonObj("availability" to "unavailable", "unavailableReason" to "credential-failed"))
        assertEquals(CodingPlanStatus.Unavailable, codingPlanState(credentialFailed, entitlement(null), loading = false).status)
        // 目录还没到。
        assertEquals(CodingPlanStatus.Checking, codingPlanState(null, entitlement(null), loading = true).status)
    }

    @Test
    fun `with a usable account the snapshot decides`() {
        val connected = provider("account:bigmodel-individual-coding-plan", individual, jsonObj("availability" to "available", "entitled" to true))
        // 还在查、手里又没有订阅：查询中。
        assertEquals(CodingPlanStatus.Checking, codingPlanState(connected, entitlement(null, loading = true), loading = false).status)
        assertEquals(CodingPlanStatus.Unavailable, codingPlanState(connected, entitlement(null, failed = true), loading = false).status)
        // 服务端明确说没套餐：未开通。其它未知情况：获取失败。
        assertEquals(CodingPlanStatus.NotPurchased, codingPlanState(connected, entitlement(json("""{"unavailableReason": "no_plan", "subscription": null, "quota": null, "remaining": null, "provider": null}""")), loading = false).status)
        assertEquals(CodingPlanStatus.Unavailable, codingPlanState(connected, entitlement(json("""{"authenticated": true, "subscription": {"details": []}, "quota": null, "remaining": null, "provider": {"id": "x"}}""")), loading = false).status)
        // 已开通但这一次没刷新成功：状态不变，文字换成「获取失败」。
        val stale = codingPlanState(connected, entitlement(maxSnapshot, failed = true), loading = false)
        assertEquals(CodingPlanStatus.Purchased, stale.status)
        assertEquals("获取失败", stale.statusLabel)
    }

    @Test
    fun `the start plan status comes from its own snapshot`() {
        // 已领取、在有效期内：余额接口给的是体验套餐自己的快照（订阅详情加每日额度）。
        // 以前这里拿的是付费套餐那一份，没有付费套餐时就显示成「获取失败」。
        val startSnapshot = json(
            """
            {
              "authenticated": true, "context": { "scope": "personal" },
              "provider": { "id": "account:bigmodel-start-plan", "name": "BigModel - Start Plan" },
              "subscription": { "identityType": "unknown", "identityMasked": null, "details": [
                { "productId": "zcode-v3-start-plan", "productName": "ZCode V3 Start Plan", "billingCycle": "daily",
                  "renewTime": null, "expireTime": "2026-12-15T00:00:00.000Z", "entitlements": [] }
              ] },
              "quota": { "limits": [
                { "type": "TOKENS_LIMIT", "unit": 3, "number": 5, "remaining": 900, "percentage": 10, "usageDetails": [] }
              ] }
            }
            """,
        )
        val access = jsonObj("type" to "zhipu-account", "accountType" to "bigmodel", "mode" to "start-plan", "entitled" to true)
        val available = provider("account:bigmodel-start-plan", access, jsonObj("availability" to "available", "entitled" to true))
        val state = codingPlanState(available, entitlement(startSnapshot), loading = false)
        assertEquals(CodingPlanStatus.Purchased, state.status)
        assertEquals("ZCode V3 Start Plan", state.planLevel)
        assertEquals("2026-12-15T00:00:00.000Z", state.expireTime)
        assertTrue(hasDisplayableLimits(state.snapshot))
        // 标题仍叫「体验套餐」；只有快照里是付费套餐的名字时才露出那个名字（上游 resolveCodingPlanStatusCardTitle）。
        assertEquals("体验套餐", codingPlanCardTitle(state, startPlan = true))
        assertEquals("GLM Coding Max", codingPlanCardTitle(state.copy(planLevel = "GLM Coding Max"), startPlan = true))
        // 过期标记也来自这一份：服务端说没有套餐、快照里带着 startPlanExpired 才写「体验套餐已过期」。
        val notEntitled = provider("account:bigmodel-start-plan", access, jsonObj("availability" to "unavailable", "entitled" to false, "unavailableReason" to "not-entitled"))
        val expired = json("""{"authenticated": true, "unavailableReason": "no_plan", "startPlanExpired": true, "subscription": null, "quota": null}""")
        val expiredState = codingPlanState(notEntitled, entitlement(expired), loading = false)
        assertEquals(CodingPlanStatus.NotPurchased, expiredState.status)
        assertEquals("体验套餐已过期", expiredState.statusLabel)
    }

    @Test
    fun `subscription time renews first then expires`() {
        // 2026-12-04 05:00 UTC。
        val now = java.time.ZonedDateTime.of(2026, 12, 4, 5, 0, 0, 0, java.time.ZoneOffset.UTC)
        assertEquals("续费 12月19日", subscriptionTimeLabel("2026-12-19T00:00:00.000Z", "2027-01-19T02:00:00.000Z", now))
        // 没有续费时间才写到期时间；不是今年就带上年份。
        assertEquals("到期 2027年1月19日", subscriptionTimeLabel(" ", "2027-01-19T02:00:00.000Z", now))
        assertNull(subscriptionTimeLabel(null, null, now))
        // 解析不了的日期原样显示。
        assertEquals("续费 2026-12-19", subscriptionTimeLabel("2026-12-19", null, now))
    }

    @Test
    fun `display names keep the vendor form`() {
        assertEquals("GLM Coding Max", quotaDisplayName("GLM Coding Max"))
        // 「GLM-」开头、中间没有空格的保持连字符写法。
        assertEquals("GLM-coding-pro", quotaDisplayName("glm-coding-pro"))
        assertEquals("GLM Coding Pro", quotaDisplayName("glm coding pro"))
        assertEquals("GLM-5-Turbo", quotaDisplayName("glm-5-turbo"))
        assertEquals("GLM-5.3", quotaDisplayName("model:GLM-5.3".removePrefix("model:")))
        assertEquals("GLM Coding Max", quotaDisplayName("  glm   CODING   max "))
        assertEquals("", quotaDisplayName("  "))
    }

    // ── 用量卡 ──────────────────────────────────────────────────────────────

    @Test
    fun `usage cards are the limits the snapshot actually has`() {
        val cards = planUsageCards(maxSnapshot)
        assertEquals(listOf("fiveHour", "weekly", "serverMcp"), cards.map { it.key })
        assertEquals(listOf("5 小时剩余", "每周剩余", "ZCode MCP"), cards.map { it.title })
        assertEquals(listOf("dateTime", "date", "date"), cards.map { it.resetFormat })
        assertEquals(listOf(true, true, false), cards.map { it.showModels })
        // 接口给的 percentage 是已用，这里反过来。
        assertEquals(77.0, limitRemainingPercent(cards[0].limit)!!, 0.0001)
        assertEquals(71.0, limitRemainingPercent(cards[1].limit)!!, 0.0001)
        assertEquals(100.0, limitRemainingPercent(cards[2].limit)!!, 0.0001)
        assertTrue(hasDisplayableLimits(maxSnapshot))
        // 没有 percentage 时按剩余除以总量；都没有就是「--」。
        assertEquals(25.0, limitRemainingPercent(json("""{"remaining": 25, "number": 100}"""))!!, 0.0001)
        assertNull(limitRemainingPercent(json("""{"remaining": 25}""")))
        assertNull(limitRemainingPercent(null))
    }

    @Test
    fun `unknown limits fall back to generic cards and mcp alone is not enough`() {
        val onlyMcp = jsonObj("quota" to jsonObj("limits" to emptyList<Unit>()), "mcpQuota" to jsonObj("aggregate" to json("""{"percentage": 10}""")))
        assertFalse(hasDisplayableLimits(onlyMcp))
        assertEquals(listOf("serverMcp"), planUsageCards(onlyMcp).map { it.key })
        val odd = jsonObj("quota" to jsonObj("limits" to listOf(json("""{"type": "TIME_LIMIT", "unit": 9, "percentage": 40}"""), json("""{"type": "OTHER", "remaining": 3, "number": 4}"""), json("""{"type": "X"}"""))))
        assertTrue(hasDisplayableLimits(odd))
        assertEquals(listOf("工具调用", "Token 总量"), planUsageCards(odd).map { it.title })
        assertEquals(listOf(false, true), planUsageCards(odd).map { it.showModels })
    }

    @Test
    fun `card text formats`() {
        assertEquals("200K", compactCount(200_000))
        assertEquals("1M", compactCount(1_000_000))
        assertEquals("1.5M", compactCount(1_500_000))
        assertEquals("999", compactCount(999))
        // 模型代码先去掉 model: 前缀、把连字符换成空格，再整理大小写（上游 formatModelCode）。
        assertEquals("GLM 5.3 / GLM-5-Turbo", limitModels(json("""{"usageDetails": [{"modelCode": "model:glm-5.3"}, {"displayName": "GLM-5-Turbo", "modelCode": "x"}, {"modelCode": "glm-5.3"}]}""")))
        // 重置时间：dateTime 当天只写时分、跨天带日期；date 只写日期。
        val resetAt = java.time.Instant.ofEpochMilli(1796358066244L).atZone(java.time.ZoneId.systemDefault())
        val clock = String.format(java.util.Locale.US, "%02d:%02d", resetAt.hour, resetAt.minute)
        assertEquals(clock, quotaResetLabel(1796358066244, "dateTime", now = 1796358066244L - 3_600_000L))
        assertEquals("${resetAt.monthValue}月${resetAt.dayOfMonth}日 $clock", quotaResetLabel(1796358066244, "dateTime", now = 1796358066244L - 86_400_000L))
        assertEquals("${resetAt.monthValue}月${resetAt.dayOfMonth}日", quotaResetLabel(1796358066244, "date", now = 1796358066244L - 86_400_000L))
        assertNull(quotaResetLabel(0, "date", 0))
    }

    // ── 服务商的连接设置 ────────────────────────────────────────────────────

    /** 手机上实测的 p26-mock。 */
    private val mock = json(
        """
        {
          "providerId": "p26-mock", "providerName": "P26 Mock", "enabled": true, "executable": true,
          "personalConfig": { "group": "standard-personal", "access": { "type": "api-key", "apiKey": "mock-key" },
                              "api": { "type": "openai-chat-completions", "baseUrl": "http://127.0.0.1:18787/v1", "headers": {"x-extra": "1"} }, "personalModelIds": ["mock-model"] },
          "effectiveConfig": { "group": "standard-personal", "access": { "type": "api-key", "apiKey": "mock-key" },
                               "api": { "type": "openai-chat-completions", "baseUrl": "http://127.0.0.1:18787/v1", "headers": {"x-extra": "1"} } }
        }
        """,
    )

    private val mockDraft = ProviderDraft(name = "P26 Mock", apiFormat = API_CHAT_COMPLETIONS, baseUrl = "http://127.0.0.1:18787/v1", apiKey = "mock-key")

    @Test
    fun `an unchanged draft saves nothing`() {
        assertNull(resolveProviderDraftSave(mock, mockDraft, readOnlyEndpoints = false, nameConfirmed = false))
        // 正在输入的名字不算数。
        assertNull(resolveProviderDraftSave(mock, mockDraft.copy(name = "新名字"), readOnlyEndpoints = false, nameConfirmed = false))
        // 只读的地址和格式改了也不存。
        assertNull(resolveProviderDraftSave(mock, mockDraft.copy(baseUrl = "http://x/", apiFormat = API_ANTHROPIC), readOnlyEndpoints = true, nameConfirmed = false))
        // 开关没变。
        assertNull(resolveProviderDraftSave(mock, mockDraft, readOnlyEndpoints = false, nameConfirmed = false, enabled = true))
    }

    @Test
    fun `only the changed leaf is saved and the rest is kept`() {
        val (config, metadata) = resolveProviderDraftSave(mock, mockDraft.copy(baseUrl = "http://10.0.0.2:18787/v1/"), readOnlyEndpoints = false, nameConfirmed = false)!!
        assertNull(metadata)
        val api = config["api"] as JsonObject
        assertEquals("http://10.0.0.2:18787/v1", api["baseUrl"].toString().trim('"'))
        assertEquals(API_CHAT_COMPLETIONS, api["type"].toString().trim('"'))
        // 模板带的请求头原样保留。
        assertEquals("{\"x-extra\":\"1\"}", api["headers"].toString())
        assertEquals("{\"type\":\"api-key\",\"apiKey\":\"mock-key\"}", config["access"].toString())
        assertEquals("[\"mock-model\"]", config["personalModelIds"].toString())
    }

    @Test
    fun `switching the switch only sends the config as it is`() {
        val (config, metadata) = resolveProviderDraftSave(mock, mockDraft, readOnlyEndpoints = false, nameConfirmed = false, enabled = false)!!
        assertEquals(mock["personalConfig"], config)
        assertEquals(jsonObj("enabled" to false), metadata)
    }

    @Test
    fun `a confirmed name is saved with the config`() {
        val (config, metadata) = resolveProviderDraftSave(mock, mockDraft.copy(name = "  我的模型 "), readOnlyEndpoints = false, nameConfirmed = true)!!
        assertEquals(mock["personalConfig"], config)
        assertEquals(jsonObj("providerName" to "我的模型"), metadata)
        // 只读的服务商换了 Key：Key 不受只读限制。
        val (keyConfig, _) = resolveProviderDraftSave(mock, mockDraft.copy(apiKey = "sk-new", baseUrl = "http://other"), readOnlyEndpoints = true, nameConfirmed = false)!!
        assertEquals("{\"type\":\"api-key\",\"apiKey\":\"sk-new\"}", keyConfig["access"].toString())
        assertEquals("http://127.0.0.1:18787/v1", (keyConfig["api"] as JsonObject)["baseUrl"].toString().trim('"'))
    }

    @Test
    fun `clearing the address removes the key instead of keeping the old value`() {
        val (config, _) = resolveProviderDraftSave(mock, mockDraft.copy(baseUrl = "   "), readOnlyEndpoints = false, nameConfirmed = false)!!
        assertFalse((config["api"] as JsonObject).containsKey("baseUrl"))
        assertEquals("https://a.b/v1", normalizeBaseUrl("  https://a.b/v1///  "))
    }

    // ── 模型的配置 ──────────────────────────────────────────────────────────

    /** 手机上实测的 p26-mock 的 mock-model。 */
    private val mockModel = json(
        """
        {
          "kind": "candidate", "modelId": "mock-model", "builtin": false, "useRecommendedConfig": true,
          "effectiveBuiltinConfig": { "enabled": true,
            "properties": { "requiresMfjsToolSchema": false, "contextWindow": 1000000, "inputFormat": { "supportsText": true, "supportsImage": false, "supportsVideo": false, "supportsAudio": false, "supportsPdf": false },
                           "outputFormat": { "supportsText": true }, "supportsToolCall": true, "supportsJsonSchemaOutput": false, "supportsNativeWebSearch": false, "supportsMidConversationSystem": false },
            "optionSpecs": { "reasoningLevel": { "values": ["disabled", "enabled"], "map": "{'a': reasoningLevel}" }, "maxOutputTokens": { "max": 128000, "map": "{'max_completion_tokens': maxOutputTokens}" } } },
          "personalExactConfig": { "properties": { "contextWindow": 200000, "inputFormat": { "supportsImage": true } }, "optionSpecs": { "maxOutputTokens": { "max": 64000 } } },
          "effectiveConfig": { "properties": { "requiresMfjsToolSchema": false, "contextWindow": 200000, "inputFormat": { "supportsText": true, "supportsImage": true, "supportsVideo": false, "supportsAudio": false, "supportsPdf": false },
                                             "outputFormat": { "supportsText": true }, "supportsToolCall": true, "supportsJsonSchemaOutput": false, "supportsNativeWebSearch": false, "supportsMidConversationSystem": false },
                               "optionSpecs": { "reasoningLevel": { "values": ["disabled", "enabled"], "map": "{'a': reasoningLevel}" }, "maxOutputTokens": { "max": 64000, "map": "{'max_completion_tokens': maxOutputTokens}" } } },
          "issues": []
        }
        """,
    )

    @Test
    fun `editing starts from what the user filled and what is in effect`() {
        val form = editModelForm(mockModel)
        assertEquals("mock-model", form.modelId)
        // 数值取个人填过的。
        assertEquals("200000", form.contextWindow)
        assertEquals("64000", form.maxOutputTokens)
        // 推理映射个人没填过，是空的；档位取生效的。
        assertEquals("", form.reasoningMap)
        assertEquals("disabled\nenabled", form.reasoningLevels)
        // 开关类取生效的值。
        assertEquals(true, form.supportsImage)
        assertEquals(false, form.supportsPdf)
        assertEquals(false, form.supportsJsonSchemaOutput)
        assertTrue(form.smart)
    }

    @Test
    fun `validation reports the first problem`() {
        val inherited = ModelInherited.of(mockModel["effectiveBuiltinConfig"] as JsonObject)
        val base = ModelForm(modelId = "m", reasoningLevels = "low\nhigh", reasoningMap = "{}")
        assertEquals("模型 ID 不能为空", validateModelForm(base.copy(modelId = "  "), inherited))
        // 智能配置开着：留空的用推荐值，不算错。
        assertNull(validateModelForm(base, inherited))
        assertEquals("上下文窗口必须是正整数", validateModelForm(base.copy(contextWindow = "-1"), inherited))
        assertEquals("最大输出 Token 必须是正整数", validateModelForm(base.copy(maxOutputTokens = "abc"), inherited))
        assertEquals("推理档位不能为空或重复", validateModelForm(base.copy(reasoningLevels = "low, low"), inherited))
        // 智能配置开着时档位留空表示跟随推荐值；关掉、又没有推荐值可补，才是空的。
        assertNull(validateModelForm(base.copy(reasoningLevels = " "), inherited))
        assertEquals("推理档位不能为空或重复", validateModelForm(base.copy(contextWindow = "1000", maxOutputTokens = "100", reasoningLevels = " ", smart = false), ModelInherited.of(null)))
        // 推理映射同理：智能配置下留空跟随推荐值；关掉、又没有推荐值才是无效的。
        assertNull(validateModelForm(base.copy(reasoningMap = " "), inherited))
        assertEquals("推理参数映射无效", validateModelForm(base.copy(contextWindow = "1000", maxOutputTokens = "100", reasoningMap = " ", smart = false), ModelInherited.of(null)))
        // 关掉智能配置又没有推荐值可补：必填。
        assertNull(validateModelForm(base.copy(contextWindow = "", smart = false), inherited))
        assertEquals("上下文窗口必须是正整数", validateModelForm(base.copy(contextWindow = "", smart = false), ModelInherited.of(null)))
    }

    @Test
    fun `smart config only writes what differs from the recommendation`() {
        val inherited = ModelInherited.of(mockModel["effectiveBuiltinConfig"] as JsonObject)
        // 什么都没改：空的个人配置（全部跟随推荐值）。
        assertEquals(0, buildModelConfig(ModelForm(modelId = "m", reasoningLevels = "disabled\nenabled", reasoningMap = "{'a': reasoningLevel}"), inherited)!!.size)
        val changed = buildModelConfig(ModelForm(modelId = "m", contextWindow = "200000", supportsImage = true, reasoningLevels = "low\nhigh", reasoningMap = "{'a': reasoningLevel}"), inherited)!!
        assertEquals("{\"properties\":{\"contextWindow\":200000,\"inputFormat\":{\"supportsImage\":true}},\"optionSpecs\":{\"reasoningLevel\":{\"values\":[\"low\",\"high\"]}}}", changed.toString())
    }

    @Test
    fun `turning smart config off writes the whole thing`() {
        val inherited = ModelInherited.of(mockModel["effectiveBuiltinConfig"] as JsonObject)
        val whole = buildModelConfig(ModelForm(modelId = "m", supportsImage = true, reasoningLevels = "disabled\nenabled", reasoningMap = "{'a': reasoningLevel}", smart = false), inherited)!!
        assertEquals(
            "{\"properties\":{\"contextWindow\":1000000,\"inputFormat\":{\"supportsImage\":true,\"supportsVideo\":false,\"supportsPdf\":false},\"supportsJsonSchemaOutput\":false,\"supportsNativeWebSearch\":false,\"supportsMidConversationSystem\":false},\"optionSpecs\":{\"reasoningLevel\":{\"values\":[\"disabled\",\"enabled\"],\"map\":\"{'a': reasoningLevel}\"},\"maxOutputTokens\":{\"max\":128000}}}",
            whole.toString(),
        )
        // 不合法的表单不给配置。
        assertNull(buildModelConfig(ModelForm(modelId = ""), inherited))
    }

    @Test
    fun `model row rules`() {
        assertNull(modelConfigIssue(mockModel))
        val incomplete = jsonObj("modelId" to "x", "effectiveConfig" to jsonObj("properties" to jsonObj("inputFormat" to jsonObj("supportsText" to true))), "issues" to listOf(jsonObj("message" to "上下文窗口缺失")))
        assertEquals("上下文窗口缺失", modelConfigIssue(incomplete))
        assertEquals("模型配置不完整", modelConfigIssue(JsonObject(incomplete - "issues")))
        // 视觉徽标：支持图片才有；套餐下的 GLM-5.3 例外。
        val plan = jsonObj("type" to "zhipu-account", "mode" to "individual-coding-plan")
        assertFalse(showsVisionBadge("glm-5.3", true, plan))
        assertTrue(showsVisionBadge("GLM-5.3-Flash", true, plan))
        assertFalse(showsVisionBadge("any", false, plan))
        assertTrue(showsVisionBadge("glm-5.3", true, jsonObj("type" to "api-key")))
        // 测试失败的原因。
        assertEquals("该供应商当前不可用，无法测试连接", connectivityFailureReason(json("""{"success": false, "error": {"code": "provider-unavailable", "message": "x"}}""")))
        assertEquals("超时了", connectivityFailureReason(json("""{"success": false, "error": {"message": "超时了"}}""")))
        assertEquals("连接失败", connectivityFailureReason(json("""{"success": false}""")))
        // 分组和数字格式。
        assertEquals(listOf("low", "medium", "high"), parseReasoningLevels(" low\nmedium, high、"))
    }
}
