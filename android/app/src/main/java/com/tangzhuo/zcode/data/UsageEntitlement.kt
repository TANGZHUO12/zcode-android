package com.tangzhuo.zcode.data

import kotlinx.serialization.json.JsonObject

/** 查询套餐权益时用的身份：问哪一家服务商、以哪一种套餐的身份问。 */
data class EntitlementTarget(val providerId: String, val accountAccess: JsonObject)

/**
 * 当前「连接方式」对应的套餐服务商和查询身份（上游 `useCodingPlanEntitlements.ts` 的
 * `useProviderFamilyEntitlements`、`lib/accountProviderAccess.ts` 的 `resolveAccountProviderInspectionAccess`、
 * 以及 `resolveEntitlementAccountAccess`）。
 *
 * [settings] 是服务端的设置：`providerFamilyDomain` 是区域（zai / bigmodel），
 * `providerFamilyConnectionSelections[区域].kind` 是连接方式（个人套餐 / 团队套餐）。
 * 这家账号服务商现在不可用（没登录、没开通）就返回 null——这时没有什么可问的。
 */
fun usageEntitlementTarget(view: JsonObject?, settings: JsonObject?): EntitlementTarget? {
    val family = settings?.str("providerFamilyDomain")?.takeIf { it == "zai" || it == "bigmodel" } ?: return null
    val selection = (settings["providerFamilyConnectionSelections"] as? JsonObject)?.get(family) as? JsonObject
    val team = selection?.str("kind") == "team-coding-plan"
    val providerId = if (team) "account:$family-team-coding-plan" else "account:$family-individual-coding-plan"
    val provider = view?.objects("providers")?.firstOrNull { it.str("providerId") == providerId } ?: return null
    val access = provider.sub("effectiveConfig")?.sub("access") ?: return null
    if (access.str("type") != "zhipu-account") return null
    val accountType = access.str("accountType") ?: return null
    // 问的始终是这种套餐本身（个人 / 团队），不让服务端把它换成请求时当前生效的另一种。
    val planKind = if (team) "team-coding-plan" else "individual-coding-plan"
    if (access.str("mode") != planKind) return null
    val accountState = provider.sub("accountState")
    // 账号不可用时只有一种情况还值得问：体验套餐「没有获得资格」，为的是读出过期的原因。
    if (accountState?.str("availability") == "unavailable") return null
    if (accountState == null && access.bool("entitled") != true) return null
    // 团队套餐的查询身份还包括是哪个商品、哪个组织、哪个项目；缺了服务端不认。
    val scope = if (team) listOf("productId", "organizationId", "projectId").map { selection?.str(it)?.takeIf { it.isNotBlank() } ?: return null } else emptyList()
    return EntitlementTarget(
        providerId,
        jsonObj(
            "type" to "zhipu-account",
            "family" to accountType,
            "planKind" to planKind,
            "productId" to scope.getOrNull(0),
            "organizationId" to scope.getOrNull(1),
            "projectId" to scope.getOrNull(2),
        ),
    )
}

/**
 * 体验套餐的查询身份（上游 `buildStartPlanEntitlementOptions` 和它用的
 * `resolveAccountProviderInspectionAccess`）。体验套餐不是「当前连接方式」选出来的那种付费套餐，
 * 身份只能从它自己的服务商 ID 推出来：`planKind` 固定是 start-plan，家族取 ID 里的那一段
 * （`account:bigmodel-start-plan` → bigmodel）。
 *
 * 账号明确没有这项权益（`unavailableReason = not-entitled`）时仍然查：过期标记
 * （快照里的 `startPlanExpired`）只在这时读得到，状态卡要据此写「体验套餐已过期」。
 * 其它不可用原因（凭据失效、没连上）查询也没有意义，返回 null。
 */
fun startPlanEntitlementTarget(view: JsonObject?, providerId: String): EntitlementTarget? {
    if (!providerId.startsWith("account:") || !providerId.endsWith("-start-plan")) return null
    val family = providerId.removePrefix("account:").removeSuffix("-start-plan")
    if (family != "zai" && family != "bigmodel") return null
    val provider = view?.objects("providers")?.firstOrNull { it.str("providerId") == providerId } ?: return null
    val access = provider.sub("effectiveConfig")?.sub("access") ?: return null
    // 体验套餐是登录账号的套餐；非账号类型（用户自己配的 API Key）没有权益可查。
    if (access.str("type") != "zhipu-account") return null
    val mode = access.str("mode")
    // 闲时套餐的权益接口和体验套餐不是一条（上游 resolveAccountProviderInspectionAccess 也排除它）。
    if (mode == "off-peak") return null
    val accountState = provider.sub("accountState")
    // 账号不可用时只有「明确没有体验套餐权益」这一种还值得问（为了读过期的原因），其余不可用原因不问。
    if (accountState?.str("availability") == "unavailable" && !(mode == "start-plan" && accountState.str("unavailableReason") == "not-entitled")) return null
    if (accountState == null && access.bool("entitled") != true) return null
    return EntitlementTarget(providerId, jsonObj("type" to "zhipu-account", "family" to family, "planKind" to "start-plan"))
}
