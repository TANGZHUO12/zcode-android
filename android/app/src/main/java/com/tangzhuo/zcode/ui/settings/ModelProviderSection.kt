package com.tangzhuo.zcode.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.AccountState
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.EntitlementState
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZRadius
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.launch

/** 上游 OFFICIAL_PROVIDER_TEMPLATE_IDS：「添加供应商」里归到「智谱」一组的模板，顺序固定。 */
private val OFFICIAL_TEMPLATES = listOf("bigmodel-api", "zai-api", "bigmodel-standard-api", "zai-standard-api")

/**
 * 设置里的「模型设置」（上游 `ModelProviderSection.tsx` 和 `SectionLayout.tsx`）。
 *
 * Mac 版是左边一栏服务商、右边一栏详情。手机屏窄，改成两级：先是一张服务商列表（照 Mac 版左栏的内容：
 * 「智谱」和「自定义供应商」两组，每行是图标、名称、状态点），点一行进详情；详情的内容和 Mac 版右栏一样——
 * 一家的套餐是「头部（图标、名称、连接方式）+ 状态卡 + 用量 + 模型」，自定义供应商是服务商卡。
 * 返回键回上一级，顶栏的面包屑点一下也回列表。
 */
@Composable
fun ModelProviderSection(model: AppModel) {
    val store = model.providers
    val view by store.view.collectAsStateWithLifecycle()
    val settings by model.account.settings.collectAsStateWithLifecycle()
    val families by store.families.collectAsStateWithLifecycle()
    val account by model.account.state.collectAsStateWithLifecycle()
    // 体验套餐行的家族：账号设置里没有区域时按登录渠道推（国内登录固定属于 BigModel）。
    val startPlanDomain = startPlanFamilyDomain(settings?.str("providerFamilyDomain"), (account as? AccountState.SignedIn)?.providerId)
    var detailKey by rememberSaveable { mutableStateOf<String?>(null) }
    var templates by rememberSaveable { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val breadcrumb = LocalSettingsBreadcrumb.current
    // 换一个详情、或者进了添加供应商页，上一处的反馈条就不带了。
    val feedback = remember(detailKey, templates) { FeedbackList() }

    val detail = detailKey?.let { providerDetail(it, view, settings) }
    // 详情指向的自定义供应商没了（比如在别处删了）：回到列表。
    LaunchedEffect(detailKey, view) {
        val key = detailKey
        if (key != null && view != null && providerDetail(key, view, settings) == null) detailKey = null
    }

    fun backToList() {
        detailKey = null
        templates = false
    }

    val crumb = when {
        templates -> Zh.SETTINGS_MODEL_PROVIDER_TEMPLATE_PICKER_TITLE
        detail != null -> detailTitle(detail, view)
        else -> null
    }
    DisposableEffect(crumb) {
        breadcrumb?.value = if (crumb != null) listOf(SettingsBreadcrumbItem(crumb, onClick = ::backToList)) else emptyList()
        onDispose { breadcrumb?.value = emptyList() }
    }
    BackHandler(enabled = detailKey != null || templates, onBack = ::backToList)

    fun refresh() = scope.launch {
        refreshing = true
        try {
            // 上游的顺序：先刷新账号资料，再重读服务商目录，最后强制重查套餐权益。
            runCatching { model.store.activeServices?.refreshAccountProfile() }
            store.refreshNow()
            store.refreshEntitlement(force = true)
            // 体验套餐是另一份快照（还没在看体验套餐时什么都不做）。
            store.refreshStartPlanEntitlement(force = true)
        } finally {
            refreshing = false
        }
    }

    if (templates) {
        ProviderTemplatePicker(
            model = model,
            feedback = feedback,
            onBack = ::backToList,
            onCreated = { providerId ->
                templates = false
                detailKey = NODE_CUSTOM + providerId
            },
        )
        return
    }

    val header: @Composable () -> Unit = {
        SectionHeader(refreshing, onRefresh = ::refresh, onAdd = { templates = true })
    }
    if (detail == null) {
        ProviderListPage(model, view, families, settings, startPlanDomain, header) { detailKey = it }
    } else {
        Box(Modifier.fillMaxSize()) {
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 104.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                header()
                when (detail) {
                    is ProviderDetail.Custom -> {
                        val provider = view?.objects("providers")?.firstOrNull { it.str("providerId") == detail.providerId }
                        if (provider == null) {
                            PlanLoadingCard()
                        } else {
                            val providerId = detail.providerId
                            ProviderCard(
                                model = model,
                                provider = provider,
                                feedback = feedback,
                                nameEditable = true,
                                onDelete = {
                                    scope.launch {
                                        runCatching { store.deleteProvider(providerId) }
                                            .onSuccess { detailKey = null }
                                            .onFailure { feedback.show(Feedback("delete-provider", FeedbackKind.Failure, it.message ?: it.toString())) }
                                    }
                                },
                            )
                        }
                    }

                    is ProviderDetail.Family -> PlanDetailPage(model, detail.providerId, startPlan = false, connected = detail.connected, view = view, settings = settings, feedback = feedback)
                    is ProviderDetail.StartPlan -> PlanDetailPage(model, detail.providerId, startPlan = true, connected = false, view = view, settings = settings, feedback = feedback)
                }
            }
            FeedbackHost(feedback, Modifier.align(Alignment.BottomCenter).padding(horizontal = 16.dp, vertical = 12.dp))
        }
    }
}

/** 页头（上游 SectionLayout 的说明行）：左边一句说明，右边「刷新」和「添加供应商」。 */
@Composable
private fun SectionHeader(refreshing: Boolean, onRefresh: () -> Unit, onAdd: () -> Unit) {
    val colors = ZCodeTheme.colors
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(
            Zh.SETTINGS_MODEL_PROVIDER_DESCRIPTION,
            style = ZCodeType.uiBase.copy(lineHeight = 24.sp),
            color = colors.foregroundSubtle,
            modifier = Modifier.weight(1f),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(
                Modifier.size(28.dp).clip(rememberArtStyleShape(8.dp, ZRadius)).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(8.dp, ZRadius)).zClickable(enabled = !refreshing, shape = rememberArtStyleShape(8.dp, ZRadius), onClick = onRefresh),
                contentAlignment = Alignment.Center,
            ) {
                if (refreshing) LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 16.dp, 1.5.dp)
                else Icon(ZIcons.RefreshCcw, contentDescription = Zh.SETTINGS_MODEL_PROVIDER_REFRESH, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(16.dp))
            }
            ZButton(Zh.SETTINGS_MODEL_PROVIDER_ADD_PROVIDER_ACTION, icon = ZIcons.Plus, primary = true, onClick = onAdd)
        }
    }
}

/** 面包屑上详情的名字（上游左栏行的标签）。 */
private fun detailTitle(detail: ProviderDetail, view: JsonObject?): String = when (detail) {
    is ProviderDetail.Family -> detail.label
    is ProviderDetail.StartPlan -> START_PLAN_LABEL
    is ProviderDetail.Custom -> view?.objects("providers")?.firstOrNull { it.str("providerId") == detail.providerId }?.let { providerLabel(it, view) } ?: detail.providerId
}

/** 体验套餐那一行的名字。上游是写死的英文品牌名，这里照写。 */
internal const val START_PLAN_LABEL = "Start Plan"

/** 列表页：页头加一张卡片，里面是「智谱」和「自定义供应商」两组。 */
@Composable
private fun ProviderListPage(model: AppModel, view: JsonObject?, families: List<String>, settings: JsonObject?, startPlanDomain: String?, header: @Composable () -> Unit, onOpen: (String) -> Unit) {
    val groups = remember(view, settings, families, startPlanDomain) { modelProviderNavGroups(view, settings, families, startPlanDomain) }
    val selections = settings?.get("providerFamilyConnectionSelections") as? JsonObject
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        header()
        if (view == null) {
            PlanLoadingCard()
            return@Column
        }
        SettingsCard {
            val colors = ZCodeTheme.colors
            groups.forEach { (title, items) ->
                // 没有自定义供应商时，这一组连标题一起不显示（上游如此）。
                if (items.isEmpty()) return@forEach
                Column(Modifier.background(colors.card).padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(title, style = ZCodeType.uiSm.copy(fontWeight = FontWeight.SemiBold), color = colors.foregroundSubtlest, modifier = Modifier.padding(start = 8.dp, top = 4.dp, bottom = 4.dp))
                    items.forEach { (key, item) ->
                        val providers = view.objects("providers")
                        val provider = when (item) {
                            // 状态点亮不亮看当前「连接方式」对应的那一个；还没选连接方式时没有状态点。
                            is ProviderNavItem.Family -> (selections?.get(item.family) as? JsonObject)?.let { selection -> providers.firstOrNull { it.str("providerId") == codingPlanProviderId(item.family, selection) } }
                            is ProviderNavItem.StartPlan -> providers.firstOrNull { it.str("providerId") == item.providerId }
                            is ProviderNavItem.Custom -> providers.firstOrNull { it.str("providerId") == item.providerId }
                        }
                        val logo = when (item) {
                            // 这一家的图标取它个人套餐服务商的（上游 resolveModelProviderNavLogo）。
                            is ProviderNavItem.Family -> providers.firstOrNull { it.str("providerId") == "account:${item.family}-individual-coding-plan" }?.sub("effectiveConfig")?.sub("logo")
                            else -> provider?.sub("effectiveConfig")?.sub("logo")
                        }
                        val label = when (item) {
                            is ProviderNavItem.Family -> item.label
                            is ProviderNavItem.StartPlan -> START_PLAN_LABEL
                            is ProviderNavItem.Custom -> provider?.let { providerLabel(it, view) } ?: item.providerId
                        }
                        ProviderRow(logo, label, provider, onClick = { onOpen(key) })
                    }
                }
            }
        }
    }
}

/** 列表里的一行：图标 16、名称、状态点。 */
@Composable
private fun ProviderRow(logo: JsonObject?, label: String, statusProvider: JsonObject?, onClick: () -> Unit) {
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Row(
        Modifier.fillMaxWidth().heightIn(min = 36.dp).clip(shape).border(1.dp, Color.Transparent, shape).zClickable(shape = shape, onClick = onClick).padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        ProviderLogo(logo, Modifier.size(16.dp))
        Text(label, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        // 没有状态服务商时这一格空着，和有的行右缘对齐。
        Box(Modifier.size(8.dp), contentAlignment = Alignment.Center) { if (statusProvider != null) ProviderStatusDot(statusProvider, Modifier.size(8.dp)) }
    }
}

/**
 * 一家（或体验套餐）的详情（上游 Detail.tsx 的套餐分支）：
 * 头部（图标、名称、这一家的「连接方式」）、状态卡、状态卡的补充内容、能用的时候再接一张服务商卡。
 */
@Composable
private fun PlanDetailPage(
    model: AppModel,
    providerId: String,
    startPlan: Boolean,
    /** 这一家已经选过连接方式。 */
    connected: Boolean,
    view: JsonObject?,
    settings: JsonObject?,
    feedback: FeedbackList,
) {
    val store = model.providers
    val paidEntitlement by store.entitlement.collectAsStateWithLifecycle()
    val startPlanEntitlement by store.startPlanEntitlement.collectAsStateWithLifecycle()
    val startPlanTarget by store.startPlanTarget.collectAsStateWithLifecycle()
    // 体验套餐那一行问的是它自己那份权益。
    LaunchedEffect(startPlan, providerId) {
        if (startPlan) store.selectStartPlan(providerId)
    }
    val entitlement = if (startPlan) {
        // 刚进这一行、查询身份还没切过来时先当查询中，别拿上一份（或者空的）快照闪一下「获取失败」。
        if (startPlanTarget?.providerId == providerId) startPlanEntitlement else EntitlementState(loading = true)
    } else {
        paidEntitlement
    }
    val provider = view?.objects("providers")?.firstOrNull { it.str("providerId") == providerId }
    val state = codingPlanState(provider, entitlement, view == null)
    // 两家的名字按当前语言取值：语言一变这个 remember 的键就变，跟着重取。
    val presets = remember(AppLanguage.current) { presetFamilies() }
    val family = providerFamily(providerId) ?: presets.first().first
    // 头部的图标取这家个人套餐服务商的（上游 resolveModelProviderNavLogo）。
    val logo = view?.objects("providers")?.firstOrNull { it.str("providerId") == "account:$family-individual-coding-plan" }?.sub("effectiveConfig")?.sub("logo")
        ?: provider?.sub("effectiveConfig")?.sub("logo")
    val title = if (startPlan) START_PLAN_LABEL else presets.firstOrNull { it.first == family }?.second ?: family
    // 体验套餐那一行没有「连接方式」；这一家只剩「个人套餐」可选而且已经选了时也不显示（上游的规则）。
    val trailing: (@Composable () -> Unit)? = if (!startPlan && !connected) {
        { ConnectionModeSwitch(model, family, settings) }
    } else null

    val accountAvailable = provider?.sub("accountState")?.str("availability") == "available"
    // 模型列表只属于当前确实能用的套餐：编程套餐要已开通，体验套餐要账号状态可用。
    val planModelsVisible = if (startPlan) accountAvailable else state.status == CodingPlanStatus.Purchased
    val credentialFailed = provider?.sub("accountState")?.str("unavailableReason") == "credential-failed"
    val statusBadge = state.statusLabel ?: when (state.status) {
        CodingPlanStatus.Disconnected -> if (startPlan) Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_STATUS_LOGIN_REQUIRED else Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_DISCONNECTED
        CodingPlanStatus.NotPurchased -> if (startPlan) Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_STATUS_NO_PLAN else Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_NOT_PURCHASED
        CodingPlanStatus.Checking -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_CHECKING
        CodingPlanStatus.Unavailable -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_UNAVAILABLE
        CodingPlanStatus.Purchased -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_PURCHASED
    }
    val accessDescription = if (startPlan) null else planAccessDescription(state.status, credentialFailed)

    val statusSection: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            PlanStatusCard(
                model = model,
                providerId = providerId,
                startPlan = startPlan,
                provider = provider,
                state = state,
                entitlement = entitlement,
            )
            if (accessDescription != null) PlanAccessBanner(statusBadge, accessDescription)
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        FamilyHeader(logo, title, trailing)
        if (planModelsVisible && provider != null) {
            ProviderCard(model, provider, feedback, headerVisible = false, headerActionsVisible = false, readOnlyEndpoints = true, statusSection = statusSection)
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                statusSection()
                // 套餐能用、但服务商的配置还没到。
                if (planModelsVisible) PlanPlaceholderCard(title, Zh.SETTINGS_MODEL_PROVIDER_ACCOUNT_PROVIDER_CONFIG_MISSING)
            }
        }
    }
}

/**
 * 「添加供应商」（上游 ProviderTemplatePicker）：左上角返回，标题，然后分「智谱」「其他」两组的模板列表——
 * 「其他」的第一格是「创建自定义供应商」。点一个模板就按它创建一家新的，并直接进到它的详情。
 */
@Composable
private fun ProviderTemplatePicker(model: AppModel, feedback: FeedbackList, onBack: () -> Unit, onCreated: (String) -> Unit) {
    val view = model.providers.view.collectAsStateWithLifecycle().value
    val templates = view?.objects("providerTemplates").orEmpty()
    val official = templates.filter { it.str("templateId") in OFFICIAL_TEMPLATES }.sortedBy { OFFICIAL_TEMPLATES.indexOf(it.str("templateId")) }
    val others = templates.filter { it.str("templateId") !in OFFICIAL_TEMPLATES }
    var creating by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun create(input: JsonObject) {
        creating = true
        scope.launch {
            try {
                runCatching { model.providers.createProvider(input.str("templateId"), input.str("providerName")) }
                    .onSuccess(onCreated)
                    .onFailure {
                        feedback.show(
                            Feedback(
                                "create-provider",
                                FeedbackKind.Failure,
                                Zh.SETTINGS_MODEL_PROVIDER_TEMPLATE_CREATE_FAILED,
                                actionLabel = Zh.SETTINGS_MODEL_PROVIDER_TEMPLATE_CREATE_RETRY,
                                onAction = { create(input) },
                            ),
                        )
                    }
            } finally {
                creating = false
            }
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(24.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable(shape = rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp)), onClick = onBack), contentAlignment = Alignment.Center) {
                Icon(ZIcons.ArrowLeft, contentDescription = Zh.SETTINGS_MODEL_PROVIDER_TEMPLATE_PICKER_BACK, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
            }
            Text(Zh.SETTINGS_MODEL_PROVIDER_TEMPLATE_PICKER_TITLE, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
        }
        if (view == null) {
            PlanLoadingCard()
            return@Column
        }
        TemplateGroup(Zh.SETTINGS_MODEL_PROVIDER_TEMPLATE_GROUP_ZHIPU, null, official, view, creating, ::create)
        TemplateGroup(Zh.SETTINGS_MODEL_PROVIDER_TEMPLATE_GROUP_OTHER, Zh.SETTINGS_MODEL_PROVIDER_NEW_PROVIDER_NAME, others, view, creating, ::create)
        // 给底部的反馈条留出位置。
        Box(Modifier.height(72.dp)) { FeedbackHost(feedback) }
    }
}

@Composable
private fun TemplateGroup(title: String, customLabel: String?, templates: List<JsonObject>, view: JsonObject?, creating: Boolean, onCreate: (JsonObject) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(title, style = ZCodeType.uiBaseMedium, color = ZCodeTheme.colors.foregroundSubtle)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (customLabel != null) TemplateRow(customLabel, null, creating) { onCreate(jsonObj("providerName" to customLabel)) }
            templates.forEach { template ->
                TemplateRow(templateLabel(template), template.sub("config")?.sub("logo"), creating) { onCreate(jsonObj("templateId" to template.str("templateId"))) }
            }
        }
    }
}

/** 模板页的一行：36 的图标位（没有模板图标的是一个加号）、名称、右箭头。最小高 64。 */
@Composable
private fun TemplateRow(label: String, logo: JsonObject?, disabled: Boolean, onClick: () -> Unit) {
    val colors = ZCodeTheme.colors
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).clip(shape).border(1.dp, MaterialTheme.colorScheme.outline, shape).background(colors.surface).zClickable(enabled = !disabled, shape = shape, onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(36.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).then(if (logo == null) Modifier.background(colors.hover) else Modifier), contentAlignment = Alignment.Center) {
            if (logo == null) Icon(ZIcons.Plus, contentDescription = null, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(16.dp))
            else ProviderLogo(logo, Modifier.size(32.dp))
        }
        Text(label, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Icon(ZIcons.ChevronRight, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(16.dp))
    }
}
