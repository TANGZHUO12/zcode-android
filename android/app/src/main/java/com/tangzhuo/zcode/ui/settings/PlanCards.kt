package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.EntitlementState
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.DateFormat
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZLinkButton
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.formatDate
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import com.tangzhuo.zcode.ui.theme.ArtSurface
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.artSurface

/**
 * 一家的头部（上游 ProviderFamilyHeader）：图标 20 加名称，右边是「连接方式」。
 * [trailing] 为 null 时不占位。
 */
@Composable
internal fun FamilyHeader(logo: JsonObject?, title: String, trailing: (@Composable () -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ProviderLogo(logo, Modifier.size(20.dp))
        Text(title, style = ZCodeType.uiLg.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        if (trailing != null) trailing()
    }
}

/**
 * 「连接方式」下拉（上游 ProviderFamilyPlanModeSwitch）：左边小标题「连接方式」，右边是下拉。
 * 选项是这一家能选的套餐。只剩一个选项而且已经选中时整个控件不显示（传 null 进来）。
 */
@Composable
internal fun ConnectionModeSwitch(model: AppModel, family: String, settings: JsonObject?) {
    val selection = (settings?.get("providerFamilyConnectionSelections") as? JsonObject)?.get(family) as? JsonObject
    val selected = selection?.str("kind")?.let { it == "individual-coding-plan" }
    val colors = ZCodeTheme.colors
    var switching by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(Zh.SETTINGS_MODEL_PROVIDER_CONNECTION_MODE, style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 1)
        ZSelect(
            value = if (selected == true) "individual" else null,
            options = listOf("individual" to Zh.SETTINGS_MODEL_PROVIDER_CONNECTION_MODE_CODING_PLAN),
            placeholder = Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_PURCHASE_SELECT_PLAN,
            enabled = !switching,
            onSelect = { value ->
                switching = true
                model.account.selectConnection(family) { switching = false }
            },
            modifier = Modifier.widthIn(min = 96.dp, max = 200.dp),
        )
    }
}

/** 详情还没读出来时的卡片（上游 ModelProviderLoadingCard）：转圈加「加载中...」。 */
@Composable
internal fun PlanLoadingCard() {
    val cardShape = rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))
    Row(
        Modifier.fillMaxWidth().artSurface(ArtSurface.Card, cardShape, ZCodeTheme.colors.surface, DoodleTheme.colors.inkSoft, 1.1.dp).padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        LocalArtStyleSpec.current.progressIndicator(Modifier, ZCodeTheme.colors.foregroundSubtle, 16.dp, 1.5.dp)
        Text(Zh.COMMON_LOADING, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
    }
}

/** 这家还没有可显示的服务商配置时的占位（上游 PresetProviderPlaceholderCard）。 */
@Composable
internal fun PlanPlaceholderCard(title: String, message: String) {
    Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(16.dp, RoundedCornerShape(16.dp))).background(MaterialTheme.colorScheme.background.copy(alpha = 0.5f)).padding(12.dp)) {
        Text(title, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
        Text(message, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.padding(top = 4.dp))
    }
}

/**
 * 套餐的状态卡（上游 CodingPlanStatusPanel 里的一张 PlanStatusCardSurface）：
 * 标题是套餐等级（没开通时是「编程套餐」/「体验套餐」）；下面一行状态（已开通、续费时间、「管理」「解绑」，
 * 或者「未连接」「未开通」「查询中」「获取失败」）；右边是主操作（登录 / 重试 / 订阅 / 升级 / 续期）；
 * 开通之后下面还有一截用量。手机上按钮放到标题下面占满一行。
 *
 * [entitlement] 必须是这张卡对应的那份快照：付费套餐给付费那份，体验套餐给体验套餐那份（两者的额度
 * 和过期标记互不相干）。
 */
@Composable
internal fun PlanStatusCard(
    model: AppModel,
    providerId: String,
    startPlan: Boolean,
    provider: JsonObject?,
    state: CodingPlanState,
    entitlement: EntitlementState,
) {
    val store = model.providers
    val view = store.view.collectAsStateWithLifecycle().value
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val focus = LocalFocusManager.current
    // 两家的名字按当前语言取值：语言一变这个 remember 的键就变，跟着重取。
    val presets = remember(AppLanguage.current) { presetFamilies() }
    val family = providerFamily(providerId) ?: presets.first().first
    val providerName = presets.firstOrNull { it.first == family }?.second ?: family

    val status = state.status
    val isPurchased = status == CodingPlanStatus.Purchased
    val isDisconnected = status == CodingPlanStatus.Disconnected
    val isChecking = status == CodingPlanStatus.Checking
    val isNotPurchased = status == CodingPlanStatus.NotPurchased
    val isUnavailable = status == CodingPlanStatus.Unavailable
    val credentialFailed = provider?.sub("accountState")?.str("unavailableReason") == "credential-failed"
    val reloginOnFailure = !startPlan && credentialFailed
    // 这一家名下有已生效的付费套餐时，体验套餐那行不再给升级入口。
    val hasActivePaidPlan = view?.objects("providers")?.any { item ->
        item.str("providerId") in setOf("account:$family-individual-coding-plan", "account:$family-team-coding-plan") &&
            item.sub("accountState")?.str("availability") == "available" && item.sub("accountState")?.bool("entitled") == true
    } == true
    val upgradeActionVisible = !startPlan || !hasActivePaidPlan
    val canUpgrade = upgradeActionVisible && isPurchased && !isChecking
    val canManage = !isDisconnected && !isChecking && isPurchased
    val canDisconnect = !startPlan && !isDisconnected && !isChecking && !isUnavailable
    val inlineDisconnect = canDisconnect && !isPurchased

    // 体验套餐的权益是单独查的那一份；重试、登录后重读、用量区的「刷新权益」都得走它。
    fun refreshPlanEntitlement() {
        if (startPlan) store.refreshStartPlanEntitlement(force = true) else store.refreshEntitlement(force = true)
    }

    fun login() {
        focus.clearFocus()
        // 这一家已经登录的，点「连接」只是重新读一遍（上游：家族已登录时不发起新的登录）。
        if (family in store.families.value) {
            store.refresh("model-provider-plan-login")
            refreshPlanEntitlement()
        } else {
            model.openLoginPage()
        }
    }

    fun retry() {
        store.refresh("model-provider-plan-retry")
        refreshPlanEntitlement()
    }

    val loginLabel = when {
        startPlan && isUnavailable -> Zh.CHAT_ERROR_ACTION_RELOGIN
        startPlan -> Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_LOGIN
        else -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_CONNECT.replace("{provider}", providerName)
    }
    val action: (@Composable () -> Unit)? = when {
        isUnavailable && reloginOnFailure -> {
            { ZButton(Zh.LOGIN_EXPIRED_ACTION, primary = true, large = true, modifier = Modifier.fillMaxWidth(), onClick = { model.openLoginPage() }) }
        }

        isUnavailable -> {
            { ZButton(Zh.COMMON_RETRY, primary = true, large = true, modifier = Modifier.fillMaxWidth(), onClick = ::retry) }
        }

        isDisconnected -> {
            { ZButton(loginLabel, primary = true, large = true, modifier = Modifier.fillMaxWidth(), onClick = ::login) }
        }

        canUpgrade -> {
            {
                ZButton(
                    if (state.planLevel?.let(::isMaxPlanLevel) == true) Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_RENEW else Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_UPGRADE,
                    primary = true,
                    icon = ZIcons.Rocket,
                    large = true,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { model.account.openExternal(planPurchaseUrl(family)) },
                )
            }
        }

        // 体验套餐不做领取（见 1.6.1 方案 2.4b）：这里的主操作不出现。
        !startPlan && isNotPurchased && !isChecking -> {
            { ZButton(Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_SUBSCRIBE, primary = true, large = true, modifier = Modifier.fillMaxWidth(), onClick = { model.account.openExternal(planPurchaseUrl(family)) }) }
        }

        else -> null
    }

    val statusBadge = when {
        isChecking -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_CHECKING
        state.statusLabel != null -> state.statusLabel
        startPlan && isDisconnected -> Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_STATUS_LOGIN_REQUIRED
        startPlan && isNotPurchased -> Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_STATUS_NO_PLAN
        else -> when (status) {
            CodingPlanStatus.Disconnected -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_DISCONNECTED
            CodingPlanStatus.NotPurchased -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_NOT_PURCHASED
            CodingPlanStatus.Unavailable -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_UNAVAILABLE
            else -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_PURCHASED
        }
    }
    val timeLabel = subscriptionTimeLabel(state.renewTime, state.expireTime)
    val meta: @Composable () -> Unit = {
        when {
            // 体验套餐开通了：只有过期时间和（特定条件下的）刷新入口，没有「管理」「解绑」。
            isPurchased && startPlan -> StartPlanMeta(state, entitlement, onRefresh = ::retry)

            isPurchased -> {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    // 有别的内容（时间、管理、解绑）时不再重复写「已开通」。
                    if (timeLabel == null && !canManage && !canDisconnect) Text(Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_PURCHASED, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
                    timeLabel?.let { MetaText(it) }
                    if (timeLabel != null && canManage) MetaDot()
                    if (canManage) ZLinkButton(Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_MANAGE, onClick = { model.account.openExternal(planManageUrl(family)) })
                    if ((timeLabel != null || canManage) && canDisconnect) MetaDot()
                    if (canDisconnect) ZLinkButton(Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_DISCONNECT, onClick = { model.account.logout {} })
                }
            }

            // 没开通、但账号连着这一家：状态前面带信息图标，后面跟一个「解绑」。
            inlineDisconnect -> {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(ZIcons.Info, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(12.dp))
                    MetaText(statusBadge)
                    ZLinkButton(Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_DISCONNECT, onClick = { model.account.logout {} })
                }
            }

            else -> {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (isChecking) LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 12.dp, 1.5.dp)
                    if (isNotPurchased) Icon(ZIcons.Info, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(12.dp))
                    MetaText(statusBadge)
                }
            }
        }
    }

    val snapshot = state.snapshot
    val usageVisible = isPurchased && (startPlan || hasDisplayableLimits(snapshot))
    val title = codingPlanCardTitle(state, startPlan)

    Column(
        Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(colors.surface).border(1.dp, material.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Column {
            Text(title, style = ZCodeType.uiLg.copy(lineHeight = 20.sp), color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            meta()
        }
        if (action != null) {
            Box(Modifier.fillMaxWidth().padding(top = 12.dp)) { action() }
        }
        // 已开通但这次没刷新成功：状态下面再补一行警告。
        if (isPurchased && state.statusLabel == Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_UNAVAILABLE) {
            Text(Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_STATUS_UNAVAILABLE, style = ZCodeType.uiBase, color = colors.warning)
        }
        if (usageVisible) {
            Box(Modifier.fillMaxWidth().height(1.dp).background(material.outline))
            if (startPlan) StartPlanBalance(snapshot, checking = entitlement.loading) else PlanUsage(model, snapshot)
        }
    }
}

@Composable
private fun MetaText(text: String) {
    Text(text, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun MetaDot() {
    Text("·", style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
}

/**
 * 开通之后的用量区（上游 CodingPlanUsageSummaryCards）：小标题「剩余额度」，下面每条额度一张卡。
 * Mac 版窗口里是一排；手机上排成两列。
 */
@Composable
internal fun PlanUsage(model: AppModel, snapshot: JsonObject?) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val cards = planUsageCards(snapshot).map { card ->
        card to when (card.key) {
            "fiveHour" -> colors.usageChart1
            "weekly" -> colors.usageChart2
            "monthlyTool" -> colors.usageChart3
            "serverMcp" -> colors.usageChart5
            else -> colors.usageChart1
        }
    }
    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(Zh.SETTINGS_USAGE_QUOTA_TITLE, style = ZCodeType.uiBaseMedium, color = material.onSurface)
        cards.chunked(2).forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { (card, color) -> UsageMetricCard(model, card, color, Modifier.weight(1f)) }
                // 单数的一行让最后一张只占一半，和上一行对齐。
                if (row.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}

/** 一张额度卡（上游 PlanUsageMetricCard）：标题、覆盖的模型、剩余百分比、重置时间、进度条。 */
@Composable
private fun UsageMetricCard(model: AppModel, card: PlanUsageCard, color: Color, modifier: Modifier = Modifier) {
    val material = MaterialTheme.colorScheme
    val colors = ZCodeTheme.colors
    val remaining = limitRemainingPercent(card.limit)
    val models = if (card.showModels) limitModels(card.limit) else ""
    Column(modifier.clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.surface).padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(card.title, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            // 官方 MCP 那条的说明触屏上没有悬停：点信息图标用提示说明。
            if (card.key == "serverMcp") {
                Icon(
                    ZIcons.Info,
                    contentDescription = Zh.SIDEBAR_USAGE_PLAN_ZCODE_MCP_DESCRIPTION,
                    tint = colors.foregroundSubtle,
                    modifier = Modifier.size(16.dp).clip(rememberArtStyleShape(4.dp, CircleShape)).zClickable(shape = rememberArtStyleShape(4.dp, CircleShape)) { model.store.notify(Notice.Message(Zh.SIDEBAR_USAGE_PLAN_ZCODE_MCP_DESCRIPTION)) },
                )
            }
        }
        if (models.isNotBlank()) Text(models, style = ZCodeType.uiXs, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(
            if (remaining == null) "--" else String.format(java.util.Locale.US, if (remaining >= 10) "%.0f%%" else "%.1f%%", remaining),
            style = ZCodeType.uiLg.copy(lineHeight = 18.sp),
            color = material.onSurface,
        )
        quotaResetLabel(card.limit.long("nextResetTime"), card.resetFormat)?.let { reset ->
            Text(reset, style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Box(Modifier.fillMaxWidth().padding(top = 4.dp).height(6.dp).clip(rememberArtStyleShape(3.dp, RoundedCornerShape(3.dp))).background(colors.tag)) {
            Box(Modifier.widthIn(min = if ((remaining ?: 0.0) > 0) 6.dp else 0.dp).fillMaxWidth(((remaining ?: 0.0) / 100).toFloat().coerceIn(0f, 1f)).fillMaxHeight().background(color))
        }
    }
}

/**
 * 体验套餐的状态行（上游 StartPlanStatusMeta）：待生效的时间、刷新权益（刚生效、余额还没刷出来时）、过期时间。
 */
@Composable
private fun StartPlanMeta(state: CodingPlanState, entitlement: EntitlementState, onRefresh: () -> Unit) {
    val detail = state.snapshot?.sub("subscription")?.objects("details")?.firstOrNull()
    val entitlements = detail?.objects("entitlements").orEmpty()
    val now = System.currentTimeMillis()
    val effectiveTimes = entitlements.mapNotNull { it.long("effectiveTime")?.takeIf { time -> time > 0 } }
    val pending = effectiveTimes.firstOrNull { it > now }
    val hasQuota = entitlements.any { item -> item.str("entitlementId")?.lowercase()?.let { id -> state.snapshot?.sub("quota")?.objects("limits").orEmpty().any { it.str("type").equals(id, true) } } == true }
    val refreshable = !hasQuota && effectiveTimes.any { it in 1..now }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        pending?.let {
            Text(Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_PENDING_UNTIL.replace("{date}", startPlanDateTime(it, now)), style = ZCodeType.uiBase, color = ZCodeTheme.colors.success, maxLines = 1)
        }
        if (refreshable) {
            if (pending != null) MetaDot()
            val colors = ZCodeTheme.colors
            Row(
                Modifier.clip(rememberArtStyleShape(20.dp, RoundedCornerShape(20.dp))).background(colors.success.copy(alpha = 0.14f)).border(1.dp, colors.success.copy(alpha = 0.30f), rememberArtStyleShape(20.dp, RoundedCornerShape(20.dp)))
                    .zClickable(shape = rememberArtStyleShape(20.dp, RoundedCornerShape(20.dp)), enabled = !entitlement.loading) { onRefresh() }
                    .padding(horizontal = 10.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (entitlement.loading) LocalArtStyleSpec.current.progressIndicator(Modifier, colors.success, 12.dp, 1.5.dp)
                else Icon(ZIcons.RefreshCw, contentDescription = null, tint = colors.success, modifier = Modifier.size(12.dp))
                Text(Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_REFRESH_ENTITLEMENT, style = ZCodeType.uiBaseMedium, color = colors.success)
            }
        }
        state.expireTime?.trim()?.takeIf { it.isNotEmpty() }?.let { expire ->
            if (pending != null || refreshable) MetaDot()
            Text(Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_EXPIRES_AT.replace("{date}", startPlanDateTime(java.time.Instant.parse(expire).toEpochMilli(), now)), style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1)
        }
    }
}

/** 「12月5日 00:00」，不是今年就带上年份（日期的写法按语言，见 [formatDate]；时刻固定补零）。 */
private fun startPlanDateTime(time: Long, now: Long): String {
    val at = java.time.Instant.ofEpochMilli(time).atZone(java.time.ZoneId.systemDefault())
    val year = java.time.Instant.ofEpochMilli(now).atZone(java.time.ZoneId.systemDefault()).year
    val date = formatDate(at.toLocalDate(), if (at.year == year) DateFormat.MONTH_DAY else DateFormat.YEAR_MONTH_DAY)
    return "$date " + String.format(java.util.Locale.US, "%02d:%02d", at.hour, at.minute)
}

/**
 * 体验套餐的「今日余额」（上游 StartPlanBalanceCard）：标题，加每个模型额度一张小卡——模型名、剩余百分比、
 * 重置时间、进度条、「剩余 / 总量」。
 */
@Composable
private fun StartPlanBalance(snapshot: JsonObject?, checking: Boolean) {
    val material = MaterialTheme.colorScheme
    val colors = ZCodeTheme.colors
    val limits = snapshot?.sub("quota")?.objects("limits").orEmpty()
    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(Zh.SETTINGS_MODEL_PROVIDER_START_PLAN_BALANCE_TITLE, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, modifier = Modifier.weight(1f))
            if (checking) LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 14.dp, 1.5.dp)
        }
        limits.forEach { limit ->
            val total = limit.long("number") ?: limit.long("unit") ?: 0L
            val remaining = limit.long("remaining") ?: 0L
            val ratio = if (total > 0) (remaining.toDouble() / total).coerceIn(0.0, 1.0) else 0.0
            Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.surface).padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(limitModels(limit).ifBlank { limit.str("type").orEmpty() }, style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    Text(
                        if (ratio >= 0.1) "${(ratio * 100).toInt()}%" else String.format(java.util.Locale.US, "%.1f%%", ratio * 100),
                        style = ZCodeType.uiLg.copy(lineHeight = 18.sp),
                        color = material.onSurface,
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        StringsSettings.PLAN_QUOTA_REMAINING_TOTAL
                            .replace("{remaining}", java.text.NumberFormat.getIntegerInstance(java.util.Locale.US).format(remaining))
                            .replace("{total}", java.text.NumberFormat.getIntegerInstance(java.util.Locale.US).format(total)),
                        style = ZCodeType.uiXs, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                    )
                    quotaResetLabel(limit.long("nextResetTime"), "date")?.let { Text(it, style = ZCodeType.uiXs, color = colors.foregroundSubtle, maxLines = 1) }
                }
                Box(Modifier.fillMaxWidth().padding(top = 4.dp).height(6.dp).clip(rememberArtStyleShape(3.dp, RoundedCornerShape(3.dp))).background(colors.tag)) {
                    Box(Modifier.fillMaxWidth(ratio.toFloat()).fillMaxHeight().background(colors.success))
                }
            }
        }
    }
}

/** 状态卡下面的访问提示（上游 CodingPlanAccessBanner）：标题是状态文字，下面一句说明。用在没连接、没开通，或者登录失效的时候。 */
@Composable
internal fun PlanAccessBanner(title: String, description: String) {
    Column(
        Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(ZCodeTheme.colors.surface).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).padding(16.dp),
    ) {
        Text(title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        Text(description, style = ZCodeType.uiSm.copy(lineHeight = 24.sp), color = ZCodeTheme.colors.foregroundSubtle)
    }
}

/** 状态卡下面那句说明（上游 resolveCodingPlanAccessBanner）。 */
fun planAccessDescription(status: CodingPlanStatus, credentialFailed: Boolean): String? = when {
    status == CodingPlanStatus.Disconnected -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_DESCRIPTION_DISCONNECTED
    status == CodingPlanStatus.NotPurchased -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_DESCRIPTION_NOT_PURCHASED
    status == CodingPlanStatus.Unavailable && credentialFailed -> Zh.SETTINGS_MODEL_PROVIDER_CODING_PLAN_DESCRIPTION_CREDENTIAL_FAILED
    else -> null
}
