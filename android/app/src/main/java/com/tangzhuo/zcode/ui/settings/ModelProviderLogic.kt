package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.EntitlementState
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.path
import com.tangzhuo.zcode.data.pathLong
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.data.toJsonElement
import com.tangzhuo.zcode.ui.DateFormat
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.formatDate
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull

/**
 * 模型设置页的纯逻辑（不依赖 Compose）：列表怎么分组、套餐的状态怎么推、表单怎么保存成配置。
 * 规则照上游 `settings/model-provider-section/` 下的 `useModelProviderNavigation.ts`、
 * `providerFamilyConnectionVisibility.ts`、`ProviderDraftSave.ts`、`ProviderModelMetadata.ts`。
 */

// ── 列表 ────────────────────────────────────────────────────────────────────

const val API_ANTHROPIC = "anthropic-messages"
const val API_CHAT_COMPLETIONS = "openai-chat-completions"
const val API_RESPONSES = "openai-responses"

/** API 格式的三个选项和先后（上游 ProviderApiFormatSelect）。每次现取：名字按当前语言取值，不能存成顶层的表。 */
fun apiFormats(): List<Pair<String, String>> = listOf(
    API_ANTHROPIC to Zh.SETTINGS_MODEL_PROVIDER_API_FORMAT_ANTHROPIC_MESSAGES,
    API_CHAT_COMPLETIONS to Zh.SETTINGS_MODEL_PROVIDER_API_FORMAT_CHAT_COMPLETIONS,
    API_RESPONSES to Zh.SETTINGS_MODEL_PROVIDER_API_FORMAT_RESPONSES,
)

/** 一家服务商这一刻是不是「账号套餐」类（Z.ai / BigModel 的套餐），不是用户自己配的 API。 */
fun isAccountProvider(provider: JsonObject?): Boolean =
    provider?.sub("effectiveConfig")?.pathStr("access", "type") == "zhipu-account"

fun isStartPlanProvider(providerId: String): Boolean = providerId.endsWith("-start-plan")

/** 当前「连接方式」对应的套餐服务商：个人套餐或团队套餐（[selection] 是 `providerFamilyConnectionSelections[区域]`）。 */
fun codingPlanProviderId(family: String, selection: JsonObject?): String =
    if (selection?.str("kind") == "team-coding-plan") "account:$family-team-coding-plan" else "account:$family-individual-coding-plan"

/**
 * 这一家的入口要不要列出来（上游 shouldShowCodingPlanForProviderFamilyDomain / shouldShowPresetProviderForActiveOAuth）：
 * 还没定区域就都列；定了区域只列本区域的，以及这个账号还能用的那几家。
 * Z.ai、BigModel 两行用账号设置里的区域；体验套餐行用 [startPlanFamilyDomain]——国内登录（zai_cn）
 * 没有关联 BigModel 时区域设置可能还是空的，体验套餐仍然属于 BigModel，两行的依据不能混。
 */
fun showsFamily(family: String, domain: String?, availableFamilies: List<String>): Boolean =
    domain == null || family == domain || family in availableFamilies

/**
 * 体验套餐属于哪一家（上游 `resolveStartPlanFamilyFromOAuthProvider`）：账号设置里已经有区域就用它，
 * 否则按登录渠道推。国内登录（zai_cn）没有关联 BigModel 时 Start Plan 固定属于 BigModel——
 * 它不是套餐家族，不能套用付费套餐的区域映射（那个映射对 zai_cn 返回 null，体验套餐就找不到归属）。
 */
fun startPlanFamilyDomain(settingsDomain: String?, loginProvider: String?): String? =
    settingsDomain?.takeIf { it == "zai" || it == "bigmodel" }
        ?: when (loginProvider) {
            "zai_cn" -> "bigmodel"
            "zai" -> "zai"
            "bigmodel" -> "bigmodel"
            else -> null
        }

/** 「智谱」组固定是这两家，先后不变（上游 PRESET_PROVIDER_SPECS）。每次现取：名字按当前语言取值，不能存成顶层的表。 */
fun presetFamilies(): List<Pair<String, String>> = listOf("zai" to Zh.LOGIN_API_KEY_PROVIDER_ZAI, "bigmodel" to Zh.LOGIN_API_KEY_PROVIDER_BIGMODEL)

/** 列表里一项的键：详情页和面包屑靠它找回是哪一项。 */
const val NODE_FAMILY = "family:"
const val NODE_START_PLAN = "plan:"
const val NODE_CUSTOM = "custom:"

/**
 * 列表的两组：「智谱」（Z.ai、BigModel，加上列得出来的体验套餐）和「自定义供应商」（按用户排的先后）。
 * 自定义的顺序取 `providerOrder`。[startPlanDomain] 只用来过滤体验套餐那几行（见 [startPlanFamilyDomain]）。
 */
fun modelProviderNavGroups(
    view: JsonObject?,
    settings: JsonObject?,
    availableFamilies: List<String>,
    startPlanDomain: String?,
): List<Pair<String, List<Pair<String, ProviderNavItem>>>> {
    val domain = settings?.str("providerFamilyDomain")
    val presets = presetFamilies()
    val zhipu = presets.filter { showsFamily(it.first, domain, availableFamilies) }.map { (family, label) ->
        NODE_FAMILY + family to ProviderNavItem.Family(family, label)
    } + presets.filter { showsFamily(it.first, startPlanDomain, availableFamilies) }.map {
        NODE_START_PLAN + "account:${it.first}-start-plan" to ProviderNavItem.StartPlan("account:${it.first}-start-plan")
    }
    val custom = view?.strings("providerOrder").orEmpty().map { NODE_CUSTOM + it to ProviderNavItem.Custom(it) }
    return listOf(Zh.SETTINGS_MODEL_PROVIDER_PRESET_TITLE to zhipu, Zh.SETTINGS_MODEL_PROVIDER_CUSTOM_TITLE to custom)
}

/** 列表里的一个入口。 */
sealed interface ProviderNavItem {
    /** 这一家（zai / bigmodel）：详情是它当前「连接方式」对应的那个套餐。 */
    data class Family(val family: String, val label: String) : ProviderNavItem

    /** 体验套餐。 */
    data class StartPlan(val providerId: String) : ProviderNavItem

    /** 自定义供应商。 */
    data class Custom(val providerId: String) : ProviderNavItem
}

/** 详情页要显示的东西（由列表项的键和账号设置算出来）。 */
sealed interface ProviderDetail {
    /**
     * 一家的套餐。[providerId] 是当前连接方式对应的那个套餐服务商（没选过就是个人套餐）；
     * [connected] 表示已经选过连接方式，没选过时详情里是「未连接」。
     */
    data class Family(val family: String, val label: String, val providerId: String, val connected: Boolean) : ProviderDetail

    data class StartPlan(val providerId: String) : ProviderDetail

    data class Custom(val providerId: String) : ProviderDetail
}

fun providerDetail(nodeKey: String, view: JsonObject?, settings: JsonObject?): ProviderDetail? = when {
    nodeKey.startsWith(NODE_FAMILY) -> {
        val family = nodeKey.removePrefix(NODE_FAMILY)
        val label = presetFamilies().firstOrNull { it.first == family }?.second ?: return null
        val selection = (settings?.get("providerFamilyConnectionSelections") as? JsonObject)?.get(family) as? JsonObject
        ProviderDetail.Family(family, label, codingPlanProviderId(family, selection), connected = selection?.str("kind")?.let { it != "start-plan" } == true)
    }

    nodeKey.startsWith(NODE_START_PLAN) -> nodeKey.removePrefix(NODE_START_PLAN).let { ProviderDetail.StartPlan(it) }

    nodeKey.startsWith(NODE_CUSTOM) -> {
        val providerId = nodeKey.removePrefix(NODE_CUSTOM)
        // 供应商被删了（比如在另一台设备上）：详情不复存在，回到列表。
        if (view?.strings("providerOrder")?.contains(providerId) == true) ProviderDetail.Custom(providerId) else null
    }

    else -> null
}

/** 服务商显示的名字：自己起的名字优先，没有就用模板的中文名。 */
fun providerLabel(provider: JsonObject, view: JsonObject?): String {
    provider.str("providerName")?.takeIf { it.isNotBlank() }?.let { return it }
    val templateId = provider.str("templateId") ?: return provider.str("providerId").orEmpty()
    return view?.objects("providerTemplates")?.firstOrNull { it.str("templateId") == templateId }?.let(::templateLabel) ?: provider.str("providerId").orEmpty()
}

/** 模板的名字：取界面语言的那一份（上游 templateNameMap 是按语言分的），没有就取任意一个。 */
fun templateLabel(template: JsonObject): String {
    val names = template.sub("templateNameMap")
    names?.str(AppLanguage.current.tag)?.takeIf { it.isNotBlank() }?.let { return it }
    return names?.values?.firstOrNull()?.let { (it as? JsonPrimitive)?.contentOrNull }
        ?: template.str("templateId").orEmpty()
}

// ── 套餐的状态 ──────────────────────────────────────────────────────────────

enum class CodingPlanStatus { Disconnected, Checking, NotPurchased, Purchased, Unavailable }

/** 一家套餐服务商当前的状态（上游 resolveCodingPlanEntitlementState）。 */
data class CodingPlanState(
    val status: CodingPlanStatus,
    /** 状态文字和这个状态默认的不一样时用它（比如已开通但这一次刷新失败）。 */
    val statusLabel: String?,
    /** 套餐等级的名字（「GLM Coding Max」），没开通是 null。 */
    val planLevel: String?,
    val renewTime: String?,
    val expireTime: String?,
    val snapshot: JsonObject?,
)

/**
 * 由服务商目录里的账号状态和权益快照推出套餐的状态。[loading] 是服务商目录还没读完。
 *
 * 能不能查权益先看账号：账号明确拥有这家套餐、或者账号状态还在核对中才能查；否则
 * 「没获得资格」是未开通，「凭据失效」是获取失败，其余是没连接。
 */
fun codingPlanState(provider: JsonObject?, entitlement: EntitlementState, loading: Boolean): CodingPlanState {
    val account = provider?.sub("accountState")
    val availability = account?.str("availability")
    val reason = account?.str("unavailableReason")
    val entitled = account?.bool("entitled") == true
    val startPlan = provider?.str("providerId")?.let(::isStartPlanProvider) == true
    fun none(status: CodingPlanStatus, label: String? = null) = CodingPlanState(status, label, null, null, null, null)

    val canInspect = entitled || availability == "pending" || (startPlan && availability == "unknown")
    if (!canInspect && loading) return none(CodingPlanStatus.Checking)
    if (!canInspect) {
        if (availability == "unavailable") {
            when (reason) {
                // 服务端明确说没有套餐：这是「未开通」，不是连接出了问题。
                "not-entitled" -> return none(CodingPlanStatus.NotPurchased, if (startPlan && entitlement.snapshot?.bool("startPlanExpired") == true) Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_STATUS_EXPIRED else null)
                // 凭据失效算权益没查到，可以重试或重新登录。
                "credential-failed" -> return none(CodingPlanStatus.Unavailable)
            }
        }
        return none(if (startPlan && availability == "unknown") CodingPlanStatus.Unavailable else CodingPlanStatus.Disconnected)
    }

    val snapshot = entitlement.snapshot
    val details = snapshot?.sub("subscription")?.objects("details").orEmpty()
    // 刷新时会保留上一份快照；没有有效订阅时才显示查询中。
    if (entitlement.loading && details.isEmpty()) return none(CodingPlanStatus.Checking)
    if (snapshot == null && entitlement.failed) return none(CodingPlanStatus.Unavailable)

    val current = details.firstOrNull()
    val planLevel = current?.str("productName") ?: snapshot?.sub("quota")?.str("level") ?: current?.str("productId")
    val data = CodingPlanState(CodingPlanStatus.Purchased, null, planLevel, current?.str("renewTime"), current?.str("expireTime"), snapshot)
    if (current != null) return if (entitlement.failed) data.copy(statusLabel = Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_UNAVAILABLE) else data

    // 订阅列表里没有当前的：服务端明确说没套餐才是未开通，其它未知情况只能显示暂不可用。
    val outcome = if (snapshot?.str("unavailableReason") == "no_plan") "inactive" else if (details.isNotEmpty()) "active" else "unknown"
    return when (outcome) {
        "inactive" -> none(CodingPlanStatus.NotPurchased, if (startPlan && snapshot?.bool("startPlanExpired") == true) Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_STATUS_EXPIRED else null)
        "unknown" -> none(CodingPlanStatus.Unavailable)
        else -> data
    }
}

/** 套餐等级的最高档（名字里带 MAX）：已经到顶，按钮从「升级」换成「续期」。 */
fun isMaxPlanLevel(planLevel: String): Boolean = Regex("(^|[\\s_-])MAX($|[\\s_-])", RegexOption.IGNORE_CASE).containsMatchIn(planLevel)

/**
 * 模型、套餐等级的显示名（上游 formatQuotaModelDisplayName）：压缩空白；「GLM-5-Turbo」这样的保持连字符写法；
 * 其余把连字符和下划线换成空格，每个词首字母大写（GLM、API、MCP、AI 全大写，数字不变）。
 * 例如「GLM Coding Max」原样，「glm-5-turbo」→「GLM-5-Turbo」。
 */
fun quotaDisplayName(value: String): String {
    val compact = value.replace(Regex("\\s+"), " ").trim()
    if (Regex("^GLM-\\S+$", RegexOption.IGNORE_CASE).containsMatchIn(compact)) {
        return compact.split("-").mapIndexed { index, part ->
            when {
                index == 0 -> "GLM"
                part.equals("turbo", ignoreCase = true) -> "Turbo"
                else -> part
            }
        }.joinToString("-")
    }
    val normalized = compact.replace(Regex("[_-]+"), " ")
    if (normalized.isEmpty()) return ""
    return normalized.split(" ").joinToString(" ") { part ->
        when {
            part.uppercase() in setOf("GLM", "API", "MCP", "AI") -> part.uppercase()
            Regex("^\\d+(\\.\\d+)?$").containsMatchIn(part) -> part
            else -> part.first().uppercaseChar() + part.substring(1).lowercase()
        }
    }
}

/**
 * 状态卡上的标题：没开通写「编程套餐」/「体验套餐」，开通了写套餐等级。
 * 体验套餐快照里的 `productName` 是「ZCode V3 Start Plan」这样的产品名，卡片标题仍写「体验套餐」；
 * 它偶尔承载付费套餐的权益快照时才露出那个套餐名（上游 resolveCodingPlanStatusCardTitle）。
 */
fun codingPlanCardTitle(state: CodingPlanState, startPlan: Boolean): String {
    val fallback = if (startPlan) Zh.SETTINGS_MODEL_PROVIDER_PLAN_CARD_START_PLAN else Zh.SETTINGS_MODEL_PROVIDER_PLAN_CARD_CODING_PLAN
    if (state.status != CodingPlanStatus.Purchased) return fallback
    val level = state.planLevel?.trim().orEmpty()
    if (startPlan && isStartPlanEntitlementName(level)) return fallback
    val display = if (Regex("^GLM[\\s_-]+CODING\\b", RegexOption.IGNORE_CASE).containsMatchIn(level)) quotaDisplayName(level) else level.uppercase()
    return display.ifBlank { fallback }
}

/** 上游 isStartPlanEntitlementName：「Start」「Start Plan」「… Start Plan」都是体验套餐自己的权益名。 */
private fun isStartPlanEntitlementName(planLevel: String): Boolean {
    val normalized = planLevel.trim().lowercase()
    return normalized == "start" || normalized == "start plan" || normalized.endsWith(" start plan")
}

/** 订阅时间的文字：有续费时间写「续费 12月19日」，否则有到期时间写「到期 …」，都没有返回 null（当年不写年份，按 UTC 算；日期的写法见 [formatDate]）。 */
fun subscriptionTimeLabel(renewTime: String?, expireTime: String?, now: java.time.ZonedDateTime = java.time.ZonedDateTime.now(java.time.ZoneOffset.UTC)): String? {
    val (kind, value) = renewTime?.trim()?.takeIf { it.isNotEmpty() }?.let { "renew" to it }
        ?: expireTime?.trim()?.takeIf { it.isNotEmpty() }?.let { "expire" to it } ?: return null
    // 日期解析不了时原样显示服务端给的字符串。
    val date = runCatching { java.time.ZonedDateTime.parse(value).withZoneSameInstant(java.time.ZoneOffset.UTC) }.getOrNull()
    val sameYear = date?.year == now.year
    val text = if (date == null) value else formatDate(date.toLocalDate(), if (sameYear) DateFormat.MONTH_DAY else DateFormat.YEAR_MONTH_DAY)
    val template = if (kind == "renew") Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_RENEWS_AT else Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_EXPIRES_AT
    return template.replace("{date}", text)
}

// ── 服务商的连接设置 ────────────────────────────────────────────────────────

/** 服务商详情页上能改的四项。 */
data class ProviderDraft(val name: String, val apiFormat: String, val baseUrl: String, val apiKey: String)

/** 接口地址规范化：去掉首尾空白和末尾的斜杠。 */
fun normalizeBaseUrl(value: String): String = value.trim().replace(Regex("/+$"), "")

/** 这家服务商是不是用 API Key 认证的（另外一种是登录账号的套餐）：是才有「API Key」这一栏。 */
fun isApiKeyAccess(access: JsonObject?): Boolean = access?.str("type") in setOf("api-key", "zhipu-coding-plan-api-key")

/**
 * 服务商的表单和当前配置有没有差别（上游 resolvePendingProviderDraftSave）。
 * 返回「要保存的个人配置」和「名字、是否启用这类附加信息」；没有改动返回 null。
 *
 * 只动改过的那一项：接口类型或地址变了才碰 `api`，Key 变了才碰 `access`，没动过的部分
 * （比如模板带的请求头）原样保留。地址清空表示删掉个人填的地址。[nameConfirmed] 为 false 时
 * 正在输入的名字不算数（名字只在确认后保存）。
 */
fun resolveProviderDraftSave(
    provider: JsonObject,
    draft: ProviderDraft,
    readOnlyEndpoints: Boolean,
    nameConfirmed: Boolean,
    enabled: Boolean? = null,
): Pair<JsonObject, JsonObject?>? {
    val config = provider.sub("effectiveConfig") ?: jsonObj()
    val personal = provider.sub("personalConfig") ?: jsonObj()
    val access = config.sub("access")
    val label = draft.name.trim()
    val baseUrl = normalizeBaseUrl(draft.baseUrl)
    val labelChanged = nameConfirmed && label != provider.str("providerName").orEmpty()
    val typeChanged = !readOnlyEndpoints && draft.apiFormat != (config.sub("api")?.str("type") ?: API_ANTHROPIC)
    val urlChanged = !readOnlyEndpoints && baseUrl != (config.sub("api")?.str("baseUrl") ?: "")
    val keyChanged = isApiKeyAccess(access) && draft.apiKey != (access?.str("apiKey") ?: "")
    val enabledChanged = enabled != null && enabled != provider.bool("enabled", true)
    if (!labelChanged && !typeChanged && !urlChanged && !keyChanged && !enabledChanged) return null

    val apiChanges = LinkedHashMap<String, Any?>()
    if (typeChanged || (urlChanged && config.sub("api")?.str("type") == null)) apiChanges["type"] = draft.apiFormat
    if (urlChanged) apiChanges["baseUrl"] = baseUrl.ifEmpty { null }
    var savedPersonal = personal
    if (keyChanged && access != null) {
        savedPersonal = JsonObject(
            savedPersonal + ("access" to JsonObject((savedPersonal.sub("access") ?: jsonObj()) + mapOf("type" to JsonPrimitive(access.str("type")), "apiKey" to JsonPrimitive(draft.apiKey)))),
        )
    }
    if (typeChanged || urlChanged) {
        // 地址清空要把这个键删掉（而不是留着旧值），所以先取出旧对象再按改动覆盖。
        val merged = LinkedHashMap(personal.sub("api") ?: jsonObj())
        for ((key, value) in apiChanges) if (value != null) merged[key] = value.toJsonElement() else merged.remove(key)
        savedPersonal = JsonObject(savedPersonal + ("api" to JsonObject(merged)))
    }
    // 没动配置（只切了开关）时也要把个人配置原样带上：服务端要的是一份完整的个人配置。
    val metadata = jsonObj("providerName" to if (labelChanged) label else null, "enabled" to if (enabledChanged) enabled else null).takeIf { it.isNotEmpty() }
    return (if (typeChanged || urlChanged || keyChanged) savedPersonal else personal) to metadata
}

// ── 模型的配置 ──────────────────────────────────────────────────────────────

/**
 * 「添加 / 编辑模型」弹窗的表单（上游 ProviderModelMetadata.ts 的 draft）。
 * 数值和文本类的输入是字符串，空表示没填；开关类是三态，null 表示没动过、跟随继承值。
 */
data class ModelForm(
    val modelId: String = "",
    val contextWindow: String = "",
    val maxOutputTokens: String = "",
    val supportsImage: Boolean? = null,
    val supportsVideo: Boolean? = null,
    val supportsPdf: Boolean? = null,
    val supportsJsonSchemaOutput: Boolean? = null,
    val supportsNativeWebSearch: Boolean? = null,
    val supportsMidConversationSystem: Boolean? = null,
    /** 推理等级，从低到高，每行一个。 */
    val reasoningLevels: String = "",
    val reasoningMap: String = "",
    /** 智能配置：没填的参数跟随 ZCode 内置的推荐值。 */
    val smart: Boolean = true,
)

private fun JsonObject.intAt(vararg path: String): Long? = pathLong(*path)?.takeIf { it > 0 }
private fun JsonObject.flagAt(vararg path: String): Boolean? = (path(*path) as? JsonPrimitive)?.booleanOrNull

/** 一份模型配置里表单用得到的继承值（内置推荐，或者通用默认）。 */
data class ModelInherited(
    val contextWindow: Long?,
    val maxOutputTokens: Long?,
    val supportsImage: Boolean,
    val supportsVideo: Boolean,
    val supportsPdf: Boolean,
    val supportsJsonSchemaOutput: Boolean,
    val supportsNativeWebSearch: Boolean,
    val supportsMidConversationSystem: Boolean,
    val reasoningLevels: List<String>,
    val reasoningMap: String,
) {
    companion object {
        fun of(config: JsonObject?): ModelInherited {
            val properties = config?.sub("properties") ?: jsonObj()
            val input = properties.sub("inputFormat") ?: jsonObj()
            val reasoning = config?.sub("optionSpecs")?.sub("reasoningLevel")
            return ModelInherited(
                contextWindow = properties.intAt("contextWindow"),
                maxOutputTokens = config?.sub("optionSpecs")?.sub("maxOutputTokens")?.intAt("max"),
                supportsImage = input.flagAt("supportsImage") == true,
                supportsVideo = input.flagAt("supportsVideo") == true,
                supportsPdf = input.flagAt("supportsPdf") == true,
                supportsJsonSchemaOutput = properties.flagAt("supportsJsonSchemaOutput") == true,
                supportsNativeWebSearch = properties.flagAt("supportsNativeWebSearch") == true,
                supportsMidConversationSystem = properties.flagAt("supportsMidConversationSystem") == true,
                reasoningLevels = reasoning?.strings("values").orEmpty(),
                reasoningMap = reasoning?.str("map").orEmpty(),
            )
        }
    }
}

/** 推理等级的输入：一行一个或用逗号隔开，从低到高。 */
fun parseReasoningLevels(text: String): List<String> =
    text.split('\n', ',', '，', '、').map { it.trim() }.filter { it.isNotEmpty() }

/**
 * 编辑一个已有模型时表单的初始值（上游 createProviderModelDraftValues）：数值和推理映射取个人填过的值，
 * 输入类型、模型能力、推理等级取最终生效的值。
 */
fun editModelForm(model: JsonObject): ModelForm {
    val personal = model.sub("personalExactConfig") ?: jsonObj()
    val effective = model.sub("effectiveConfig") ?: jsonObj()
    val inherited = ModelInherited.of(effective)
    return ModelForm(
        modelId = model.str("modelId").orEmpty(),
        contextWindow = personal.intAt("properties", "contextWindow")?.toString().orEmpty(),
        maxOutputTokens = personal.sub("optionSpecs")?.sub("maxOutputTokens")?.intAt("max")?.toString().orEmpty(),
        supportsImage = inherited.supportsImage,
        supportsVideo = inherited.supportsVideo,
        supportsPdf = inherited.supportsPdf,
        supportsJsonSchemaOutput = inherited.supportsJsonSchemaOutput,
        supportsNativeWebSearch = inherited.supportsNativeWebSearch,
        supportsMidConversationSystem = inherited.supportsMidConversationSystem,
        reasoningLevels = inherited.reasoningLevels.joinToString("\n"),
        reasoningMap = personal.sub("optionSpecs")?.sub("reasoningLevel")?.str("map").orEmpty(),
        smart = model.bool("useRecommendedConfig", true),
    )
}

/** 智能配置关掉时，把继承值填进空着的输入框（上游 ProviderModelDraftState：关掉后保存的是整份固定配置）。 */
fun ModelForm.materialize(inherited: ModelInherited): ModelForm = copy(
    contextWindow = contextWindow.ifBlank { inherited.contextWindow?.toString().orEmpty() },
    maxOutputTokens = maxOutputTokens.ifBlank { inherited.maxOutputTokens?.toString().orEmpty() },
    reasoningLevels = reasoningLevels.ifBlank { inherited.reasoningLevels.joinToString("\n") },
    reasoningMap = reasoningMap.ifBlank { inherited.reasoningMap },
)

/** 校验表单，返回第一条错误的文案；没问题返回 null（上游 validateModelMetadata）。 */
fun validateModelForm(form: ModelForm, inherited: ModelInherited): String? {
    if (form.modelId.trim().isEmpty()) return Zh.SETTINGS_MODEL_PROVIDER_MODEL_METADATA_INVALID_ID
    val materialized = form.materialize(inherited)
    if (materialized.contextWindow.toLongOrNull()?.takeIf { it > 0 } == null) return Zh.SETTINGS_MODEL_PROVIDER_MODEL_METADATA_INVALID_CONTEXT_WINDOW
    if (materialized.maxOutputTokens.toLongOrNull()?.takeIf { it > 0 } == null) return Zh.SETTINGS_MODEL_PROVIDER_MODEL_METADATA_INVALID_MAX_OUTPUT_TOKENS
    val levels = parseReasoningLevels(materialized.reasoningLevels)
    if (levels.isEmpty() || levels.size != levels.distinct().size) return Zh.SETTINGS_MODEL_PROVIDER_MODEL_METADATA_INVALID_REASONING_LEVEL_VALUES
    if (materialized.reasoningMap.isBlank()) return Zh.SETTINGS_MODEL_PROVIDER_MODEL_METADATA_INVALID_REASONING_LEVEL_MAP
    return null
}

/**
 * 把表单变成要保存的个人配置。智能配置开着时只写和继承值不同的项（其余跟随推荐值）；
 * 关掉时整份写死。[issues] 非空表示表单还不合法，这时返回 null。
 */
fun buildModelConfig(form: ModelForm, inherited: ModelInherited): JsonObject? {
    if (validateModelForm(form, inherited) != null) return null
    val materialized = form.materialize(inherited)
    val whole = !form.smart
    val contextWindow = materialized.contextWindow.toLongOrNull()
    val maxOutputTokens = materialized.maxOutputTokens.toLongOrNull()
    val levels = parseReasoningLevels(materialized.reasoningLevels)
    fun <T> keep(value: T, inheritedValue: T) = value.takeIf { whole || it != inheritedValue }
    // 开关类没动过时值为空，表示跟随推荐值；整份写死时要把它落实成推荐值。
    fun pick(value: Boolean?, inheritedValue: Boolean) = if (whole) value ?: inheritedValue else value?.takeIf { it != inheritedValue }
    return sparse(
        "properties" to sparse(
            "contextWindow" to keep(contextWindow, inherited.contextWindow),
            "inputFormat" to sparse(
                "supportsImage" to pick(form.supportsImage, inherited.supportsImage),
                "supportsVideo" to pick(form.supportsVideo, inherited.supportsVideo),
                "supportsPdf" to pick(form.supportsPdf, inherited.supportsPdf),
            ),
            "supportsJsonSchemaOutput" to pick(form.supportsJsonSchemaOutput, inherited.supportsJsonSchemaOutput),
            "supportsNativeWebSearch" to pick(form.supportsNativeWebSearch, inherited.supportsNativeWebSearch),
            "supportsMidConversationSystem" to pick(form.supportsMidConversationSystem, inherited.supportsMidConversationSystem),
        ),
        "optionSpecs" to sparse(
            "reasoningLevel" to sparse(
                "values" to keep(levels, inherited.reasoningLevels),
                "map" to keep(materialized.reasoningMap, inherited.reasoningMap),
            ),
            "maxOutputTokens" to sparse("max" to keep(maxOutputTokens, inherited.maxOutputTokens)),
        ),
    )
}

/** 同 jsonObj，但值是空对象的键也省略（模型的个人配置是稀疏的：没写的项表示跟随推荐值）。 */
private fun sparse(vararg pairs: Pair<String, Any?>): JsonObject = JsonObject(
    pairs.mapNotNull { (key, value) ->
        val element = value.toJsonElement()
        when {
            element is JsonNull -> null
            element is JsonObject && element.isEmpty() -> null
            else -> key to element
        }
    }.toMap(),
)

/** 上下文窗口徽标的文字（上游用英文的紧凑计数）：1000 → 1K，200000 → 200K，1500000 → 1.5M。 */
fun compactCount(value: Long): String = when {
    value < 1_000L -> value.toString()
    value < 1_000_000L -> (value / 1000.0).let { if (it % 1.0 == 0.0) "${it.toInt()}K" else String.format(java.util.Locale.US, "%.1fK", it) }
    value < 1_000_000_000L -> (value / 1_000_000.0).let { if (it % 1.0 == 0.0) "${it.toInt()}M" else String.format(java.util.Locale.US, "%.1fM", it) }
    else -> String.format(java.util.Locale.US, "%.1fB", value / 1_000_000_000.0)
}

// ── 模型行上的小规则 ────────────────────────────────────────────────────────

/**
 * 模型行下面那句「模型配置不完整」：上下文窗口、输入类型的各项、输出文本里有一项没定就是配置不完整；
 * 文字优先用服务端给的第一条问题。完整返回 null。
 */
fun modelConfigIssue(model: JsonObject): String? {
    val properties = model.sub("effectiveConfig")?.sub("properties")
    val input = properties?.sub("inputFormat")
    val missingInput = input == null || listOf("supportsText", "supportsImage", "supportsVideo", "supportsAudio", "supportsPdf").any { input[it] == null }
    val incomplete = properties?.get("contextWindow") == null || missingInput || properties.sub("outputFormat")?.get("supportsText") == null
    if (!incomplete) return null
    return model.objects("issues").firstOrNull()?.str("message")?.takeIf { it.isNotBlank() } ?: Zh.SETTINGS_MODEL_PROVIDER_MODEL_CONFIG_INCOMPLETE
}

/** 模型行上要不要显示「视觉」徽标：模型支持图片输入才显示；套餐下的 GLM-5.3 的图片输入是服务端桥接的，不标（上游 modelVisionBadge.ts）。 */
fun showsVisionBadge(modelId: String, supportsImage: Boolean?, access: JsonObject?): Boolean {
    if (supportsImage != true) return false
    val type = access?.str("type")
    val mode = access?.str("mode")
    val bridged = type == "zhipu-coding-plan-api-key" || (type == "zhipu-account" && mode in setOf("individual-coding-plan", "team-coding-plan", "start-plan"))
    return !(bridged && modelId.equals("glm-5.3", ignoreCase = true))
}

/** 连通性测试失败时给用户看的原因（上游 ProviderFormControls 的 testModel 文案映射）。 */
fun connectivityFailureReason(result: JsonObject): String {
    val error = result.sub("error")
    return when (error?.str("code")) {
        "provider-unavailable" -> Zh.SETTINGS_MODEL_PROVIDER_TEST_MODEL_PROVIDER_UNAVAILABLE
        "model-unavailable" -> Zh.SETTINGS_MODEL_PROVIDER_TEST_MODEL_MODEL_UNAVAILABLE
        else -> error?.str("message")?.takeIf { it.isNotBlank() } ?: Zh.SETTINGS_MODEL_PROVIDER_TEST_MODEL_FAILED
    }
}

// ── 套餐卡下面的用量卡 ──────────────────────────────────────────────────────

/** 用量区的一张卡（上游 CodingPlanUsageSummaryCards 的一张）。 */
data class PlanUsageCard(
    val key: String,
    val title: String,
    val limit: JsonObject,
    /** 重置时间怎么写：date 是「12月10日」，dateTime 是当天写「17:01」、跨天写「12月10日 00:00」。 */
    val resetFormat: String,
    /** 模型名那一行显不显示（工具调用那一类不显示）。 */
    val showModels: Boolean,
)

private val TOKEN_LIMIT_TYPES = setOf("TOKENS_LIMIT", "CREDIT_LIMIT")

/** 找一条额度（上游 findCodingPlanQuotaLimit）：智谱返回 CREDIT_LIMIT、BigModel 返回 TOKENS_LIMIT，两者等价。 */
private fun List<JsonObject>.findLimit(type: String, unit: Long, number: Long? = null): JsonObject? = firstOrNull { limit ->
    val sameCategory = if (type in TOKEN_LIMIT_TYPES) limit.str("type") in TOKEN_LIMIT_TYPES else limit.str("type") == type
    sameCategory && limit.long("unit") == unit && (number == null || limit.long("number") == number)
}

private fun JsonObject.number(key: String): Double? = (get(key) as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()?.takeIf { it.isFinite() }

/** 这条额度有没有可展示的数字（上游 isDisplayableUsageLimit）。 */
private fun displayableLimit(limit: JsonObject): Boolean = limit.number("percentage") != null || limit.number("remaining") != null || limit.number("currentValue") != null || limit.number("usage") != null

/** 快照里有没有可展示的额度（官方 MCP 的那条不算在里面）。 */
fun hasDisplayableLimits(snapshot: JsonObject?): Boolean {
    val limits = snapshot?.sub("quota")?.objects("limits").orEmpty()
    return limits.findLimit("TOKENS_LIMIT", 3, 5) != null || limits.findLimit("TOKENS_LIMIT", 6) != null || limits.findLimit("TIME_LIMIT", 5, 1) != null || limits.any(::displayableLimit)
}

/**
 * 用量区的几张卡（上游 CodingPlanUsageSummaryCards）：5 小时剩余、每周剩余、工具调用、ZCode MCP，哪条有数据哪张才出现；
 * 四张都没有时拿前三条能显示的额度顶上，叫「工具调用」或「Token 总量」。
 */
fun planUsageCards(snapshot: JsonObject?): List<PlanUsageCard> {
    val limits = snapshot?.sub("quota")?.objects("limits").orEmpty()
    val standard = listOfNotNull(
        limits.findLimit("TOKENS_LIMIT", 3, 5)?.let { PlanUsageCard("fiveHour", Zh.SETTINGS_USAGE_ENTITLEMENT_FIVE_HOUR_USAGE, it, "dateTime", true) },
        limits.findLimit("TOKENS_LIMIT", 6)?.let { PlanUsageCard("weekly", Zh.SETTINGS_USAGE_ENTITLEMENT_WEEKLY_USAGE, it, "date", true) },
        limits.findLimit("TIME_LIMIT", 5, 1)?.let { PlanUsageCard("monthlyTool", Zh.SETTINGS_USAGE_ENTITLEMENT_MONTHLY_MCP_USAGE, it, "date", false) },
        snapshot?.sub("mcpQuota")?.sub("aggregate")?.let { PlanUsageCard("serverMcp", Zh.SETTINGS_USAGE_ENTITLEMENT_SERVER_MCP_USAGE, it, "date", false) },
    )
    if (standard.isNotEmpty()) return standard
    return limits.filter(::displayableLimit).take(3).mapIndexed { index, limit ->
        val tool = limit.str("type") == "TIME_LIMIT"
        PlanUsageCard("generic-$index", if (tool) Zh.SETTINGS_USAGE_ENTITLEMENT_MONTHLY_MCP_USAGE else Zh.SETTINGS_MODEL_PROVIDER_PLAN_CARD_USAGE_TOTAL_TOKENS, limit, "date", !tool)
    }
}

/** 还剩百分之几（上游 resolveLimitRemainingPercentage）：接口给的 percentage 是已用，这里反过来；没有就按剩余除以总量。 */
fun limitRemainingPercent(limit: JsonObject?): Double? {
    val used = limit?.number("percentage")?.coerceIn(0.0, 100.0)
    if (used != null) return (100.0 - used).coerceIn(0.0, 100.0)
    val remaining = limit?.number("remaining")
    val total = limit?.number("number")
    return if (remaining != null && total != null && total > 0) (remaining / total * 100).coerceIn(0.0, 100.0) else null
}

private fun modelCodeName(code: String): String = code.replace(Regex("^model:", RegexOption.IGNORE_CASE), "").replace(Regex("[_-]+"), " ").trim().ifEmpty { code }

/** 这条额度覆盖哪些模型（上游 formatLimitModels）：按模型的明细里取显示名，没有就把模型代码整理一下，去重后用「 / 」连起来。 */
fun limitModels(limit: JsonObject): String =
    limit.objects("usageDetails").map { detail -> detail.str("displayName")?.trim()?.takeIf { it.isNotEmpty() } ?: modelCodeName(detail.str("modelCode").orEmpty().trim()) }
        .map(::quotaDisplayName).filter { it.isNotEmpty() }.distinct().joinToString(" / ")

/** 重置时间的文字（上游 formatQuotaResetTime）。 */
fun quotaResetLabel(resetTime: Long?, format: String, now: Long = System.currentTimeMillis()): String? {
    val time = resetTime?.takeIf { it > 0 } ?: return null
    val at = java.time.Instant.ofEpochMilli(time).atZone(java.time.ZoneId.systemDefault())
    val today = java.time.Instant.ofEpochMilli(now).atZone(java.time.ZoneId.systemDefault())
    val clock = String.format(java.util.Locale.US, "%02d:%02d", at.hour, at.minute)
    val date = formatDate(at.toLocalDate(), DateFormat.MONTH_DAY)
    val sameDay = at.year == today.year && at.dayOfYear == today.dayOfYear
    return when (format) {
        "dateTime" -> if (sameDay) clock else "$date $clock"
        else -> date
    }
}

/** 套餐卡右边的「管理」打开的地址（上游 CODING_PLAN_PROVIDER_SPECS 的 purchaseUrl）。 */
fun planManageUrl(family: String): String =
    if (family == "zai") "https://z.ai/manage-apikey/subscription" else "https://open.bigmodel.cn/coding-plan/personal/overview"

/** 购买页：用户定了不走内嵌网页，直接用系统浏览器打开（上游内嵌页的地址去掉 embedded 参数）。 */
fun planPurchaseUrl(family: String): String = "https://zcode.z.ai/coding-plan?provider=$family&lang=cn"

/** 服务商 ID（`account:bigmodel-individual-coding-plan` 这样的）属于哪一家。 */
fun providerFamily(providerId: String): String? = providerId.removePrefix("account:").substringBefore('-').takeIf { it == "zai" || it == "bigmodel" }
