package com.tangzhuo.zcode.data

import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 查套餐权益时用哪个身份（对照上游 useProviderFamilyEntitlements、resolveAccountProviderInspectionAccess）。 */
class UsageEntitlementTest {
    private fun settings(domain: String? = "bigmodel", vararg selections: Pair<String, JsonObject>): JsonObject =
        jsonObj("providerFamilyDomain" to domain, "providerFamilyConnectionSelections" to JsonObject(selections.toMap()))

    /** 服务商目录里的一项（形状照手机上实测的）。 */
    private fun provider(id: String, access: JsonObject, accountState: JsonObject?) =
        jsonObj("providerId" to id, "effectiveConfig" to jsonObj("access" to access), "accountState" to accountState)

    private val individual = jsonObj("type" to "zhipu-account", "accountType" to "bigmodel", "mode" to "individual-coding-plan", "entitled" to true)
    private val team = jsonObj("type" to "zhipu-account", "accountType" to "bigmodel", "mode" to "team-coding-plan", "entitled" to true)
    private val available = jsonObj("availability" to "available", "entitled" to true)
    private val individualId = "account:bigmodel-individual-coding-plan"

    private val connected = jsonObj("providers" to listOf(provider(individualId, individual, available)))

    @Test
    fun `the identity follows the region and the connection mode`() {
        val target = usageEntitlementTarget(connected, settings("bigmodel", "bigmodel" to jsonObj("kind" to "individual-coding-plan")))
        // 这就是手机上实测能拿到额度的那组参数。
        assertEquals(individualId, target?.providerId)
        assertEquals(jsonObj("type" to "zhipu-account", "family" to "bigmodel", "planKind" to "individual-coding-plan"), target?.accountAccess)
    }

    @Test
    fun `nothing to ask without a region a provider or a usable account`() {
        // 还没定区域；区域不是 zai / bigmodel。
        assertNull(usageEntitlementTarget(connected, null))
        assertNull(usageEntitlementTarget(connected, settings("openai")))
        // 目录还没读出来。
        assertNull(usageEntitlementTarget(null, settings()))
        // 账号连着 BigModel，却去问 Z.ai（目录里没有 Z.ai 的服务商）。
        assertNull(usageEntitlementTarget(connected, settings("zai")))
    }

    @Test
    fun `an unavailable account is not asked`() {
        val notConnected = jsonObj("providers" to listOf(provider(individualId, individual, jsonObj("availability" to "unavailable", "entitled" to false, "unavailableReason" to "not-connected"))))
        assertNull(usageEntitlementTarget(notConnected, settings()))
        // 服务商的访问类别和连接方式对不上（问的是团队，服务商却是个人套餐）。
        assertNull(usageEntitlementTarget(connected, settings(selections = arrayOf("bigmodel" to jsonObj("kind" to "team-coding-plan")))))
    }

    @Test
    fun `a team plan carries its product organization and project`() {
        val view = jsonObj("providers" to listOf(provider("account:bigmodel-team-coding-plan", team, available)))
        // 团队的商品、组织、项目缺了任何一个都不问。
        assertNull(usageEntitlementTarget(view, settings(selections = arrayOf("bigmodel" to jsonObj("kind" to "team-coding-plan")))))
        val full = settings(selections = arrayOf("bigmodel" to jsonObj("kind" to "team-coding-plan", "productId" to "p1", "organizationId" to "o1", "projectId" to "j1")))
        assertEquals(
            jsonObj("type" to "zhipu-account", "family" to "bigmodel", "planKind" to "team-coding-plan", "productId" to "p1", "organizationId" to "o1", "projectId" to "j1"),
            usageEntitlementTarget(view, full)?.accountAccess,
        )
    }
}
