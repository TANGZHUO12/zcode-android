package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.SubmissionConfig
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.ZRadius
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.composer.ContextSegment
import com.tangzhuo.zcode.ui.composer.ContextUsage
import com.tangzhuo.zcode.ui.composer.QuotaMeter
import com.tangzhuo.zcode.ui.composer.ToolbarLevel
import com.tangzhuo.zcode.ui.composer.ToolbarWidths
import com.tangzhuo.zcode.ui.composer.codingPlanQuotaMeters
import com.tangzhuo.zcode.ui.composer.contextHitRatePercent
import com.tangzhuo.zcode.ui.composer.fitToolbar
import com.tangzhuo.zcode.ui.composer.formatPercent
import com.tangzhuo.zcode.ui.composer.formatQuotaResetTime
import com.tangzhuo.zcode.ui.composer.formatTokens
import com.tangzhuo.zcode.ui.composer.quotaUnavailable
import com.tangzhuo.zcode.ui.composer.quotaUnavailableMessage
import com.tangzhuo.zcode.ui.composer.parseContextUsage
import com.tangzhuo.zcode.ui.composer.thoughtLabel
import com.tangzhuo.zcode.ui.composer.thoughtProgress
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.serialization.json.JsonObject
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.semantics.semantics
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.pathStrings
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.components.zClickable
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

/**
 * 输入框工具条上的三个控件，照上游 V4 的排布：
 *
 * ```
 * [+] [模式] [计划]            [上下文用量圈] [模型 思考强度] [停止] [发送]
 * ```
 *
 * 左边是协作模式（上游 V4ComposerModeSwitch）：图标加模式名，自主模式是蓝色、完全访问是警告色；开着计划模式时旁边多一个「计划」标记。
 * 右边先是上下文用量圈（上游 ChatContextUsage），再是模型和思考强度合在一起的按钮（上游 ModelConfigSelect）。
 * 手机上屏幕窄，放不下时按上游 fitComposerToolbar 的先后逐级收起（见 [ToolbarLevel]）。
 */

// ── 工具条整体 ──────────────────────────────────────────────────────────────

/**
 * 输入框下面的一条工具条：左边是「+」、模式、计划标记，右边是上下文用量圈、模型与思考强度、停止、发送。
 * 放不下时按 [ToolbarLevel] 逐级收起（先收模式，再收计划标记，再把思考文字换成色条，最后模型只留图标）。
 */
@Composable
internal fun ComposerToolbar(
    model: AppModel,
    config: SubmissionConfig,
    modelView: JsonObject?,
    usage: JsonObject?,
    showStop: Boolean,
    yoloAcknowledged: Boolean,
    leading: @Composable () -> Unit,
    trailing: @Composable () -> Unit,
) {
    val store = model.store
    val contextUsage = remember(usage) { parseContextUsage(usage) }
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    val thought = config.selection?.pathStr("options", "reasoningLevel")
    val name = config.selection?.str("modelId") ?: Zh.CHAT_TOOLBAR_MODEL_LABEL
    val hasPlan = config.planEnabled && store.supportsIndependentPlan
    // 各块在完整状态下要多宽：文字量出来，图标和留白按固定的算。
    // 样式要先取好再进 remember：它是运行时能换的（外观页的「界面字体」），换了就重量一遍。
    // 界面语言也一样能换：模式、计划、思考档位的文字换了语言长短就变了，所以 key 里也带上 AppLanguage.current。
    val labelStyle = ZCodeType.uiBase
    val widths = remember(config, hasPlan, showStop, labelStyle, AppLanguage.current) {
        fun px(dp: Int) = with(density) { dp.dp.roundToPx() }
        fun textWidth(text: String) = measurer.measure(AnnotatedString(text), style = labelStyle, maxLines = 1, softWrap = false).size.width
        val nameWidth = minOf(textWidth(name), px(132))
        ToolbarWidths(
            plus = px(28),
            modeFull = px(8 + 16 + 4 + 4 + 14 + 8) + textWidth(modeLabel(config.mode)),
            modeIcon = px(28),
            plan = px(1 + 4 + 8 + 16 + 4 + 8) + textWidth(Zh.MODE_PLAN),
            planIcon = px(1 + 4 + 28),
            ring = px(28),
            modelFull = px(8 + 16 + 4 + 4 + 4 + 14 + 6) + nameWidth + textWidth(thoughtLabel(thought)),
            modelBar = px(8 + 16 + 4 + 4 + 4 + 14 + 6) + nameWidth,
            modelIcon = px(8 + 16 + 4 + 4 + 4 + 14 + 6),
            tail = px(32 + if (showStop) 32 + 8 else 0),
            gap = px(4),
        )
    }
    BoxWithConstraints(Modifier.fillMaxWidth().padding(top = 4.dp)) {
        val fit = remember(widths, maxWidth, hasPlan, contextUsage) {
            fitToolbar(with(density) { maxWidth.roundToPx() }, widths, hasPlan, contextUsage != null)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            leading()
            ModeButton(store, config, store.supportsIndependentPlan, yoloAcknowledged, model::acknowledgeYolo, compact = fit >= ToolbarLevel.CompactMode)
            if (hasPlan) PlanMarker(onRemove = { store.selectMode(config.mode, false) }, compact = fit >= ToolbarLevel.CompactPlan)
            Spacer(Modifier.weight(1f))
            contextUsage?.let { ContextUsageButton(model, it) }
            ModelButton(store, config, modelView, fit)
            trailing()
        }
    }
}

// ── 协作模式 ────────────────────────────────────────────────────────────────

/** 协作模式的中文名（ZCode 语言包的 mode.label.glm.*）。按钮上只显示权限模式，计划是旁边独立的标记。 */
internal fun modeLabel(mode: String): String = when (mode) {
    AppStore.MODE_GUARDED -> Zh.MODE_LABEL_GLM_GUARDED
    AppStore.MODE_YOLO -> Zh.MODE_LABEL_GLM_YOLO
    AppStore.MODE_EDIT -> Zh.MODE_LABEL_GLM_EDIT
    else -> Zh.MODE_LABEL_GLM_BUILD
}

private fun modeDescription(mode: String): String = when (mode) {
    AppStore.MODE_GUARDED -> Zh.MODE_DESCRIPTION_GLM_GUARDED
    AppStore.MODE_YOLO -> Zh.MODE_DESCRIPTION_GLM_YOLO
    else -> Zh.MODE_DESCRIPTION_GLM_BUILD
}

/** 模式的图标（上游 resolveModeOptionIcon）：变更前确认是手，自主模式是带勾的盾，完全访问是带感叹号的盾。 */
private fun modeIcon(mode: String): ImageVector = when (mode) {
    AppStore.MODE_GUARDED -> ZIcons.ShieldCheck
    AppStore.MODE_YOLO -> ZIcons.ShieldAlert
    else -> ZIcons.Hand
}

/** 模式按钮：收起状态下只留图标。菜单第一项是「计划模式」的勾选，下面是三种权限的单选。 */
@Composable
internal fun ModeButton(
    store: AppStore,
    config: SubmissionConfig,
    supportsPlan: Boolean,
    yoloAcknowledged: Boolean,
    onYoloAcknowledged: () -> Unit,
    compact: Boolean,
) {
    var open by remember { mutableStateOf(false) }
    var confirmYolo by remember { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    // 上游 modeTriggerColor：自主模式蓝色、完全访问警告色，让用户一眼看出当前的风险级别。
    val tint = when (config.mode) {
        AppStore.MODE_GUARDED -> colors.iconBlue
        AppStore.MODE_YOLO -> colors.warning
        else -> MaterialTheme.colorScheme.onSurface
    }
    Box {
        Row(
            Modifier
                .height(ZSizes.control)
                .then(if (compact) Modifier.width(ZSizes.control) else Modifier.padding(start = 8.dp, end = 8.dp))
                .semantics { contentDescription = Zh.CHAT_TOOLBAR_MODE_LABEL }
                .zClickable(shape = rememberArtStyleShape(8.dp, ZRadius)) { open = true },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(modeIcon(config.mode), contentDescription = null, tint = tint, modifier = Modifier.size(ZSizes.icon))
            if (!compact) {
                Text(modeLabel(config.mode), style = ZCodeType.uiBase, color = tint, maxLines = 1)
                Icon(ZIcons.ChevronDown, contentDescription = null, tint = tint, modifier = Modifier.size(ZSizes.iconSm))
            }
        }
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            if (supportsPlan) {
                ModeMenuRow(
                    selected = false,
                    checked = config.planEnabled,
                    icon = ZIcons.Lightbulb,
                    label = Zh.MODE_LABEL_GLM_PLAN,
                    description = Zh.MODE_DESCRIPTION_GLM_PLAN,
                ) {
                    open = false
                    store.selectMode(config.mode, !config.planEnabled)
                }
                ZMenuDivider()
            }
            listOf(AppStore.MODE_BUILD, AppStore.MODE_GUARDED, AppStore.MODE_YOLO).forEach { mode ->
                ModeMenuRow(selected = mode == config.mode, checked = false, icon = modeIcon(mode), label = modeLabel(mode), description = modeDescription(mode)) {
                    open = false
                    if (mode == AppStore.MODE_YOLO && !yoloAcknowledged) confirmYolo = true else store.selectMode(mode, config.planEnabled)
                }
            }
        }
    }
    if (confirmYolo) {
        YoloConfirmationDialog(
            onDismiss = { confirmYolo = false },
            onConfirm = {
                confirmYolo = false
                onYoloAcknowledged()
                store.selectMode(AppStore.MODE_YOLO, config.planEnabled)
            },
        )
    }
}

/** 模式菜单里的一行：勾选位、图标、名字和说明（上游的项高 52、顶端对齐）。 */
@Composable
private fun ModeMenuRow(selected: Boolean, checked: Boolean, icon: ImageVector, label: String, description: String, onClick: () -> Unit) {
    val material = MaterialTheme.colorScheme
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .zClickable(shape = rememberArtStyleShape(6.dp, ZRadiusMd), onClick = onClick)
            .padding(start = 8.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(Modifier.width(ZSizes.icon).padding(top = 1.dp), contentAlignment = Alignment.Center) {
            if (checked) Checkbox(checked = true, onCheckedChange = null, modifier = Modifier.size(16.dp))
            else if (selected) Icon(ZIcons.Check, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(ZSizes.iconSm))
        }
        Spacer(Modifier.width(6.dp))
        Icon(icon, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(18.dp))
        Column(Modifier.padding(start = 8.dp)) {
            Text(label, style = ZCodeType.uiBase, color = material.onSurface)
            Text(description, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
        }
    }
}

/** 计划模式的标记：一条竖线加「计划」按钮，点一下取消计划模式。收起状态下只留图标。 */
@Composable
internal fun PlanMarker(onRemove: () -> Unit, compact: Boolean) {
    val subtle = ZCodeTheme.colors.foregroundSubtle
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(Modifier.width(1.dp).height(12.dp).background(MaterialTheme.colorScheme.outline))
        Row(
            Modifier
                .height(ZSizes.control)
                .then(if (compact) Modifier.width(ZSizes.control) else Modifier.padding(start = 8.dp, end = 8.dp))
                .semantics { contentDescription = Zh.CHAT_PLAN_REMOVE_MARKER }
                .zClickable(shape = rememberArtStyleShape(8.dp, ZRadius), onClick = onRemove),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(ZIcons.Lightbulb, contentDescription = null, tint = subtle, modifier = Modifier.size(ZSizes.icon))
            if (!compact) Text(Zh.MODE_PLAN, style = ZCodeType.uiBase, color = subtle, maxLines = 1)
        }
    }
}

// ── 上下文用量 ──────────────────────────────────────────────────────────────

/**
 * 上下文用量圈（上游 ChatContextUsage）：28 的按钮里一个 14 的圆环，用掉的占比画成弧。
 * 点开是面板：上下文容量、各来源占比、平均缓存命中率、套餐剩余额度。
 */
@Composable
internal fun ContextUsageButton(model: AppModel, usage: ContextUsage, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    val label = Zh.CHAT_CONTEXT_USAGE.replace("{used}", formatTokens(usage.usedTokens)).replace("{total}", formatTokens(usage.maxTokens))
    Box(modifier) {
        Box(
            Modifier
                .size(ZSizes.control)
                .semantics { contentDescription = label }
                .zClickable(shape = rememberArtStyleShape(8.dp, ZRadius)) { open = true },
            contentAlignment = Alignment.Center,
        ) {
            ContextRing(usage.percent, Modifier.size(14.dp))
        }
        if (open) {
            Popup(
                popupPositionProvider = AboveAnchorPositionProvider(with(LocalDensity.current) { 8.dp.roundToPx() }),
                onDismissRequest = { open = false },
                properties = PopupProperties(focusable = true),
            ) {
                Column(
                    Modifier
                        .shadow(4.dp, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
                        .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
                        .background(ZCodeTheme.colors.menu)
                        .border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
                        .widthIn(max = 320.dp)
                        .padding(12.dp),
                ) {
                    ContextUsagePanel(model, usage)
                }
            }
        }
    }
}

/**
 * 把弹层放在触发它的控件上方，水平方向居中（用户 2026-12-04 定：右缘对齐用量圈时整个面板偏在左边）；
 * 上方放不下就放到控件下面，上下出界就收回窗口里。
 */
private class AboveAnchorPositionProvider(private val margin: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val x = ((windowSize.width - popupContentSize.width) / 2).coerceIn(margin, (windowSize.width - margin - popupContentSize.width).coerceAtLeast(margin))
        val above = anchorBounds.top - popupContentSize.height
        val y = (if (above >= margin) above else anchorBounds.bottom).coerceIn(margin, (windowSize.height - margin - popupContentSize.height).coerceAtLeast(margin))
        return IntOffset(x, y)
    }
}

/** 圆环：底环 25% 不透明，用量弧 70% 不透明，从正上方起顺时针画，两端圆头（上游 components/ai-elements/context.tsx）。 */
@Composable
private fun ContextRing(percent: Float, modifier: Modifier = Modifier) {
    val color = ZCodeTheme.colors.foregroundSubtle
        Canvas(modifier) {
            val stroke = 4f * size.width / 24f
            val inset = stroke / 2
            val arcSize = Size(size.width - stroke, size.height - stroke)
            drawArc(color, startAngle = 0f, sweepAngle = 360f, useCenter = false, alpha = 0.25f, style = Stroke(stroke), topLeft = Offset(inset, inset), size = arcSize)
            if (percent > 0f) {
                drawArc(
                    color,
                    startAngle = -90f,
                    sweepAngle = 360f * percent,
                    useCenter = false,
                    alpha = 0.7f,
                    style = Stroke(stroke, cap = StrokeCap.Round),
                    topLeft = Offset(inset, inset),
                    size = arcSize,
                )
            }
        }
}

/** 来源的固定顺序对应的深浅：占比最大的最深（上游 CONTEXT_PROGRESS_TONE_COLORS：主色和底色按 78 / 58 / 42 / 28% 混合）。 */
private val SEGMENT_MIX = floatArrayOf(1f, 0.78f, 0.58f, 0.42f, 0.28f)

@Composable
private fun segmentColor(tone: Int): Color {
    val colors = ZCodeTheme.colors
    return lerp(MaterialTheme.colorScheme.background, colors.usageChart1, SEGMENT_MIX[tone.coerceIn(0, SEGMENT_MIX.lastIndex)])
}

private fun breakdownLabel(source: String): String = when (source) {
    "messages" -> Zh.CHAT_CONTEXT_USAGE_BREAKDOWN_MESSAGES
    "system_prompt" -> Zh.CHAT_CONTEXT_USAGE_BREAKDOWN_SYSTEM_PROMPT
    "meta_user_context" -> Zh.CHAT_CONTEXT_USAGE_BREAKDOWN_META_USER_CONTEXT
    "skills" -> Zh.CHAT_CONTEXT_USAGE_BREAKDOWN_SKILLS
    "tool_prompt" -> Zh.CHAT_CONTEXT_USAGE_BREAKDOWN_TOOL_PROMPT
    "system_tool_schemas" -> Zh.CHAT_CONTEXT_USAGE_BREAKDOWN_SYSTEM_TOOLS
    "mcp_tool_schemas" -> Zh.CHAT_CONTEXT_USAGE_BREAKDOWN_MCP_TOOLS
    else -> source
}

@Composable
private fun ContextUsagePanel(model: AppModel, usage: ContextUsage) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val mono = ZCodeType.uiSm.copy(fontFamily = ZCodeType.mono)
    // 连接了套餐才有「剩余额度」这一段；数据由 ProviderStore 统一取和缓存。
    val connected by model.providers.target.collectAsStateWithLifecycle()
    val hitRate = contextHitRatePercent(usage.hitRate)
    Column(Modifier.width(288.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(Zh.CHAT_CONTEXT_USAGE_TITLE, style = ZCodeType.uiBase.copy(fontWeight = FontWeight.Medium), color = material.onSurface)
            Text(
                "${formatTokens(usage.usedTokens)}/${formatTokens(usage.maxTokens)} (${formatPercent(usage.percent)})",
                style = mono,
                color = colors.foregroundSubtle,
                modifier = Modifier.weight(1f),
                textAlign = TextAlign.End,
            )
        }
        // 分段的进度条：有来源明细就按来源分段，没有就整条。
        Row(Modifier.fillMaxWidth().height(8.dp).clip(rememberArtStyleShape(4.dp, RoundedCornerShape(4.dp))).background(colors.surface)) {
            val segments = if (usage.segments.isEmpty()) listOf(ContextSegment("", 1f, 0)) else usage.segments
            segments.forEach { segment ->
                Box(Modifier.weight(segment.share.coerceAtLeast(0.02f)).fillMaxHeight().background(segmentColor(segment.tone)))
            }
        }
        if (usage.segments.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                usage.segments.forEach { segment ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.size(8.dp).clip(rememberArtStyleShape(2.dp, RoundedCornerShape(2.dp))).background(segmentColor(segment.tone)).border(1.dp, material.outline, rememberArtStyleShape(2.dp, RoundedCornerShape(2.dp))))
                        Text(breakdownLabel(segment.source), style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Text(formatPercent(segment.share), style = mono, color = material.onSurface)
                    }
                }
            }
        }
        // 缓存命中率只在做得很高时才显示（不到 78% 不显示，免得分散对容量的注意）。
        if (hitRate != null) {
            Row(
                Modifier.fillMaxWidth().then(if (usage.segments.isNotEmpty()) Modifier.padding(top = 6.dp).drawBehind {
                    drawLine(material.outline, Offset(0f, 0f), Offset(size.width, 0f), strokeWidth = 1.dp.toPx())
                } else Modifier),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(Zh.CHAT_CONTEXT_USAGE_CACHE_HIT_RATE, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                Text(formatPercent(hitRate), style = mono, color = material.onSurface)
            }
        }
        // 连接了套餐才有「剩余额度」这一段（没连接时整段不出现，上游 hasChatCodingPlanUsageRemaining）。
        if (connected != null) QuotaSection(model)
    }
}

/** 一条额度的名字和颜色（上游 quotaMeters：三条主额度各用一种图表色，ZCode MCP 用第五种）。 */
private fun quotaLabel(key: String): String = when (key) {
    "fiveHour" -> Zh.SIDEBAR_USAGE_PLAN_FIVE_HOUR
    "weekly" -> Zh.SIDEBAR_USAGE_PLAN_WEEKLY
    "tool" -> Zh.SIDEBAR_USAGE_PLAN_TOOL_CALLS
    else -> Zh.SIDEBAR_USAGE_PLAN_ZCODE_MCP
}

@Composable
private fun quotaColor(key: String): Color {
    val colors = ZCodeTheme.colors
    return when (key) {
        "fiveHour" -> colors.usageChart1
        "weekly" -> colors.usageChart2
        "tool" -> colors.usageChart3
        else -> colors.usageChart5
    }
}

/**
 * 「剩余额度」（上游 ChatCodingPlanUsageRemainingPanel）：头部是标题和刷新状态，下面是额度卡的网格——
 * 5 小时、每周、工具调用各一张，ZCode MCP 一张，最多三列。
 */
@Composable
private fun QuotaSection(model: AppModel) {
    val entitlement by model.providers.entitlement.collectAsStateWithLifecycle()
    val colors = ZCodeTheme.colors
    val outline = MaterialTheme.colorScheme.outline
    // 打开面板时读一次；一分钟内反复打开不重复请求。
    LaunchedEffect(Unit) { model.providers.refreshEntitlement() }
    // 头部右侧的状态（上游 CodingPlanUsageHeaderAction）：更新中是转圈，更新完的一秒里是绿色的勾。
    var wasLoading by remember { mutableStateOf(false) }
    var showUpdated by remember { mutableStateOf(false) }
    LaunchedEffect(entitlement.loading, entitlement.failed) {
        if (entitlement.loading) {
            showUpdated = false
            wasLoading = true
        } else if (wasLoading) {
            wasLoading = false
            if (!entitlement.failed) {
                showUpdated = true
                delay(1_000)
                showUpdated = false
            }
        }
    }
    val snapshot = entitlement.snapshot
    val meters = codingPlanQuotaMeters(snapshot)
    val cards = meters.filter { it.key != "mcp" } + meters.filter { it.key == "mcp" }
    val columns = cards.size.coerceIn(1, 3)
    Column(Modifier.padding(top = 12.dp).drawBehind {
        drawLine(outline, Offset(0f, 0f), Offset(size.width, 0f), strokeWidth = 1.dp.toPx())
    }) {
        Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(Zh.SIDEBAR_USAGE_PLAN_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            // 「更多」：去设置的使用统计，直接落在「个人套餐」那一页（上游剩余额度面板标题行上的链接按钮）。
            Row(
                Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { model.openUsageStats(codingPlan = true) }.padding(horizontal = 4.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(Zh.SIDEBAR_USAGE_PLAN_OPEN, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                Icon(ZIcons.ChevronRight, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(12.dp))
            }
            when {
                entitlement.loading -> Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                    LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 14.dp, 1.5.dp)
                }

                showUpdated -> Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                    Icon(ZIcons.Check, contentDescription = Zh.SIDEBAR_USAGE_PLAN_UPDATED, tint = colors.success, modifier = Modifier.size(14.dp))
                }

                // 有旧快照但这次没更新成功：一个警告图标。触屏没有悬停提示，点一下用提示条说明原因。
                entitlement.failed && snapshot != null -> Box(
                    Modifier.size(24.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { model.store.notify(Notice.Message(Zh.SIDEBAR_USAGE_PLAN_UPDATE_FAILED)) },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(ZIcons.Info, contentDescription = Zh.SIDEBAR_USAGE_PLAN_UPDATE_FAILED, tint = colors.warning, modifier = Modifier.size(14.dp))
                }
            }
        }
        when {
            entitlement.loading && snapshot == null -> Row(Modifier.padding(8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 14.dp, 1.5.dp)
                Text(Zh.SIDEBAR_USAGE_PLAN_LOADING, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            }

            snapshot != null && quotaUnavailable(snapshot) -> QuotaNotice(model, if (entitlement.failed && entitlement.snapshot == null) Zh.SIDEBAR_USAGE_PLAN_UPDATE_FAILED else quotaUnavailableMessage(snapshot))

            snapshot != null && cards.isNotEmpty() -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                cards.chunked(columns).forEach { row ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        row.forEach { QuotaMeterCard(model, it, Modifier.weight(1f)) }
                    }
                }
            }
        }
    }
}

/** 拿不到额度时的提示条（上游 CodingPlanUsageNotice）：警告色的信息图标、原因、右边的刷新按钮。 */
@Composable
private fun QuotaNotice(model: AppModel, message: String) {
    val colors = ZCodeTheme.colors
    Row(
        Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.surface).padding(start = 10.dp, top = 8.dp, bottom = 8.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(ZIcons.Info, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp))
        Text(message, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Box(Modifier.size(24.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { model.providers.refreshEntitlement(force = true) }, contentAlignment = Alignment.Center) {
            Icon(ZIcons.RefreshCw, contentDescription = Zh.SIDEBAR_USAGE_PLAN_REFRESH, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp))
        }
    }
}

/**
 * 一张额度卡（上游 ChatCodingPlanUsageMeter）：名字、等宽字体的剩余百分比（放得下时带「· 重置时间」）、6 高的进度条。
 * 重置时间当天只写时分，否则写日期。剩余不足 10% 时保留一位小数。
 */
@Composable
private fun QuotaMeterCard(model: AppModel, meter: QuotaMeter, modifier: Modifier = Modifier) {
    val colors = ZCodeTheme.colors
    val mono = ZCodeType.uiSm.copy(fontFamily = ZCodeType.mono)
    val measurer = rememberTextMeasurer()
    val remaining = meter.remainingPercent
    val value = if (remaining == null) "--" else formatPercent(remaining / 100f, if (remaining >= 10) 0 else 1)
    val reset = formatQuotaResetTime(meter.resetTime)
    val color = quotaColor(meter.key)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth().height(20.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(quotaLabel(meter.key), style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            // MCP 这条的说明触屏上没有悬停：点信息图标用提示条告诉用户。
            if (meter.key == "mcp") {
                Icon(
                    ZIcons.Info,
                    contentDescription = Zh.SIDEBAR_USAGE_PLAN_ZCODE_MCP_DESCRIPTION,
                    tint = colors.foregroundSubtle,
                    modifier = Modifier.size(14.dp).clip(rememberArtStyleShape(4.dp, CircleShape)).zClickable { model.store.notify(Notice.Message(Zh.SIDEBAR_USAGE_PLAN_ZCODE_MCP_DESCRIPTION)) },
                )
            }
        }
        BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
            // 「值 · 时间」放得下才带时间（放不下时上游把时间藏起来）。
            val fullWidth = remember(value, reset) {
                reset?.let {
                    measurer.measure(
                        buildAnnotatedString {
                            append(value)
                            withStyle(SpanStyle(fontSize = 10.sp)) { append(" · $reset") }
                        },
                        style = mono,
                    ).size.width
                } ?: 0
            }
            val withReset = reset != null && fullWidth <= constraints.maxWidth
            Text(
                if (withReset) buildAnnotatedString {
                    append(value)
                    withStyle(SpanStyle(fontSize = 10.sp, color = colors.foregroundSubtle)) { append(" · $reset") }
                } else AnnotatedString(value),
                style = mono,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Clip,
            )
        }
        val fraction = ((remaining ?: 0f) / 100f).coerceIn(0f, 1f)
        Box(Modifier.fillMaxWidth().height(6.dp).clip(rememberArtStyleShape(3.dp, RoundedCornerShape(3.dp))).background(colors.surfaceHover)) {
            if (fraction > 0f) Box(Modifier.widthIn(min = 6.dp).fillMaxWidth(fraction).fillMaxHeight().background(color))
        }
    }
}

// ── 模型与思考强度 ──────────────────────────────────────────────────────────

/** 推理强度档位的按钮、菜单和完全访问的确认框。 */
@Composable
internal fun ModelButton(
    store: AppStore,
    config: SubmissionConfig,
    modelView: JsonObject?,
    level: ToolbarLevel,
    modifier: Modifier = Modifier,
) {
    var open by remember { mutableStateOf(false) }
    val providerId = config.selection?.str("providerId")
    val modelId = config.selection?.str("modelId")
    val thought = config.selection?.pathStr("options", "reasoningLevel")
    val providers = modelView?.objects("providers").orEmpty().filter { provider -> provider.objects("models").any { it.pathStr("config", "enabled") == "true" } }
    val model = providers.firstOrNull { it.str("providerId") == providerId }?.objects("models")?.firstOrNull { it.str("modelId") == modelId }
    val levels = model?.pathStrings("config", "optionSpecs", "reasoningLevel", "values").orEmpty()
    val progress = thoughtProgress(levels, thought)
    Box(modifier) {
        Row(
            Modifier
                .height(ZSizes.control)
                .then(Modifier.padding(start = 8.dp, end = 6.dp))
                .semantics { contentDescription = Zh.CHAT_TOOLBAR_MODEL_LABEL }
                .zClickable(shape = rememberArtStyleShape(8.dp, ZRadius)) { open = true },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(ZIcons.Package, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(ZSizes.icon))
            if (level < ToolbarLevel.ModelIconOnly) {
                Text(
                    modelId ?: Zh.CHAT_TOOLBAR_MODEL_LABEL,
                    style = ZCodeType.uiBase,
                    color = if (modelId == null) ZCodeTheme.colors.foregroundSubtle else MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 132.dp),
                )
            }
            if (level >= ToolbarLevel.CompactThought) {
                // 窄的时候思考档位用一个 4×16 的小竖条表示：从下往上按档位填绿色（上游 ComposerThoughtIndicator）。
                Box(Modifier.size(4.dp, 16.dp).clip(rememberArtStyleShape(2.dp, RoundedCornerShape(2.dp))).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f))) {
                    Box(Modifier.fillMaxWidth().fillMaxHeight(progress).align(Alignment.BottomStart).background(ZCodeTheme.colors.success))
                }
            } else {
                Text(thoughtLabel(thought), style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1)
            }
            Icon(ZIcons.ChevronDown, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(ZSizes.iconSm))
        }
        ZMenu(expanded = open, onDismissRequest = { open = false }) {
            ModelMenu(store, providers, providerId, modelId, thought)
        }
    }
}

/**
 * 模型菜单（上游 ComposerModelMenu）：只有一家服务商时直接是模型列表；有多家时左边一栏选服务商。
 * 上面是模型（带搜索），下面是「思考强度」滑杆。[currentProviderId]、[currentModelId]、[thought] 是现在选中的。
 */
@Composable
private fun ModelMenu(store: AppStore, providers: List<JsonObject>, currentProviderId: String?, currentModelId: String?, thought: String?) {
    var chosenProvider by remember { mutableStateOf(currentProviderId ?: providers.firstOrNull()?.str("providerId")) }
    var query by remember { mutableStateOf("") }
    val provider = providers.firstOrNull { it.str("providerId") == chosenProvider }
    Column(Modifier.width(288.dp)) {
        if (providers.size > 1) {
            Row {
                Column(Modifier.width(116.dp)) {
                    providers.forEach { item ->
                        ModelMenuRow(
                            label = item.str("providerName") ?: item.str("providerId").orEmpty(),
                            selected = item.str("providerId") == chosenProvider,
                        ) {
                            chosenProvider = item.str("providerId")
                            query = ""
                        }
                    }
                }
                val outline = MaterialTheme.colorScheme.outline
                Column(
                    Modifier
                        .weight(1f)
                        .padding(start = 8.dp)
                        .drawBehind { drawLine(outline, Offset.Zero, Offset(0f, size.height), strokeWidth = 1.dp.toPx()) },
                ) {
                    ModelMenuModels(store, provider, currentProviderId, currentModelId, thought, query) { query = it }
                }
            }
        } else {
            ModelMenuModels(store, provider, currentProviderId, currentModelId, thought, query) { query = it }
        }
    }
}

/** 右半边：「模型」标题、搜索框、模型列表（最高 240、可滚动），然后是「思考强度」。 */
@Composable
private fun ModelMenuModels(
    store: AppStore,
    provider: JsonObject?,
    currentProviderId: String?,
    currentModelId: String?,
    thought: String?,
    query: String,
    onQuery: (String) -> Unit,
) {
    val colors = ZCodeTheme.colors
    val providerId = provider?.str("providerId")
    val models = provider?.objects("models").orEmpty().filter { it.pathStr("config", "enabled") == "true" }
    val visible = models.filter { it.str("modelId").orEmpty().contains(query.trim(), ignoreCase = true) }
    Column {
        Text(Zh.CHAT_TOOLBAR_COMBINED_MODELS, style = ZCodeType.uiXs, color = colors.foregroundSubtlest, modifier = Modifier.padding(start = 4.dp, top = 4.dp, bottom = 2.dp))
        ZTextField(value = query, onValueChange = onQuery, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), placeholder = Zh.CHAT_TOOLBAR_MODEL_SEARCH_PLACEHOLDER)
        if (visible.isEmpty()) {
            Text(Zh.CHAT_TOOLBAR_MODEL_EMPTY, style = ZCodeType.uiBase, color = colors.foregroundSubtlest, modifier = Modifier.padding(horizontal = 4.dp, vertical = 8.dp))
        } else {
            // 这里不能用惰性列表：下拉菜单量宽度时要问内容的固有尺寸，惰性列表不支持，会直接崩。
            Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
                visible.forEach { model ->
                    ModelMenuRow(label = model.str("modelId").orEmpty(), selected = providerId == currentProviderId && model.str("modelId") == currentModelId) {
                        // 换模型时保留当前档位；新模型不支持就取它的第一档。
                        val levels = model.pathStrings("config", "optionSpecs", "reasoningLevel", "values")
                        store.selectModel(providerId.orEmpty(), model.str("modelId").orEmpty(), levels.firstOrNull { it == thought } ?: levels.firstOrNull() ?: "")
                    }
                }
            }
        }
        ZMenuDivider()
        // 思考强度跟着「这家服务商里当前选中的模型」走；刚切到别家还没选模型时只显示标题。
        val current = models.firstOrNull { providerId == currentProviderId && it.str("modelId") == currentModelId }
        val levels = current?.pathStrings("config", "optionSpecs", "reasoningLevel", "values").orEmpty()
        Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(Zh.CHAT_TOOLBAR_COMBINED_EFFORT, style = ZCodeType.uiBase.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface)
            Text(if (current != null) thoughtLabel(thought) else "—", style = ZCodeType.uiSm, color = colors.foregroundSubtle)
        }
        // 只有一档就没有可调的范围，只显示标题（上游的做法）；多档才是滑杆。
        if (levels.size > 1 && current != null && providerId != null && currentModelId != null) {
            val index = levels.indexOf(thought).coerceAtLeast(0)
            Slider(
                value = index.toFloat(),
                // 拖动过程中会连续报出中间值：换算成档位，和当前一样就不重复发切换命令。
                onValueChange = { level -> levels[level.roundToInt().coerceIn(0, levels.lastIndex)].takeIf { it != thought }?.let { store.selectModel(providerId, currentModelId, it) } },
                valueRange = 0f..(levels.size - 1).toFloat(),
                steps = levels.size - 2,
                modifier = Modifier.fillMaxWidth().height(32.dp),
                colors = SliderDefaults.colors(
                    thumbColor = MaterialTheme.colorScheme.onSurface,
                    activeTrackColor = colors.success,
                    inactiveTrackColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f),
                ),
            )
        }
    }
}

/** 菜单里的一行：文字占满，选中的在右端打勾（上游的行高 32）。 */
@Composable
private fun ModelMenuRow(label: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 32.dp).zClickable(shape = rememberArtStyleShape(6.dp, ZRadiusMd), onClick = onClick).padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        if (selected) Icon(ZIcons.Check, contentDescription = null, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(ZSizes.iconSm))
    }
}

/** 完全访问的确认框，文案是 ZCode 的 mode.yoloConfirmation（上游词条，直接用 Zh）。 */
@Composable
private fun YoloConfirmationDialog(onDismiss: () -> Unit, onConfirm: () -> Unit) {
    var acknowledged by remember { mutableStateOf(false) }
    ZDialog(onDismissRequest = onDismiss, title = Zh.MODE_YOLO_CONFIRMATION_TITLE) {
        Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(Zh.MODE_YOLO_CONFIRMATION_DESCRIPTION, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
        listOf(
            Zh.MODE_YOLO_CONFIRMATION_FILES to Zh.MODE_YOLO_CONFIRMATION_FILES_DESCRIPTION,
            Zh.MODE_YOLO_CONFIRMATION_COMMANDS to Zh.MODE_YOLO_CONFIRMATION_COMMANDS_DESCRIPTION,
            Zh.MODE_YOLO_CONFIRMATION_NETWORK to Zh.MODE_YOLO_CONFIRMATION_NETWORK_DESCRIPTION,
        ).forEach { (title, detail) ->
            Column {
                Text(title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(detail, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
            }
        }
        Row(Modifier.fillMaxWidth().zClickable { acknowledged = !acknowledged }, verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = acknowledged, onCheckedChange = { acknowledged = it })
            Text(Zh.MODE_YOLO_CONFIRMATION_ACKNOWLEDGEMENT, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface)
        }
        }
        Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZButton(Zh.COMMON_CANCEL, onClick = onDismiss)
            ZButton(Zh.MODE_YOLO_CONFIRMATION_CONFIRM, primary = true, enabled = acknowledged, onClick = onConfirm)
        }
    }
}
