package com.tangzhuo.zcode.ui.conversation

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 钩子按钮和浮窗（照上游 `v4/ConversationHookDetailsAction.tsx`）：一轮底部的锚形小按钮，
 * 点开是贴着按钮上方弹出的小卡片，列出这一轮真正执行过的钩子。
 * 没有执行过的钩子时整个按钮都不出（上游 items 为空时 return null）。
 * 浮窗的结构逐字照 ComposerToolbar 里能正常工作的那处 Popup：包住按钮的 Box 里 `if (open)` 再调，不在别处常驻。
 */
@Composable
internal fun HookDetailsButton(rows: List<ConversationRow>) {
    val items = remember(rows) { hookDetailItems(rows) }
    if (items.isEmpty()) return
    var open by remember { mutableStateOf(false) }
    Box {
        // 和旁边「复制」按钮同款：28dp 按钮、14dp 锚形线条图标，不变色（用户定的，官方是 24dp）。
        ZIconButton(
            ZIcons.Anchor,
            iconSize = 14.dp,
            tint = ZCodeTheme.colors.foregroundSubtle,
            contentDescription = Zh.CHAT_HOOKS_LABEL,
            onClick = { open = true },
        )
        if (open) {
            Popup(
                popupPositionProvider = HookPopupPositionProvider(
                    sideOffset = with(LocalDensity.current) { 6.dp.roundToPx() },
                    margin = with(LocalDensity.current) { 16.dp.roundToPx() },
                ),
                onDismissRequest = { open = false },
                properties = PopupProperties(focusable = true),
            ) {
                HookDetailsCard(items)
            }
        }
    }
}

/**
 * 浮窗卡片（上游 PopoverContent 的 rounded-xl、bg-popover、border、shadow-md、p-0）：
 * 宽 320（窄屏最多窗口宽减 32），最高 320 里面滚动；标题「钩子」+ 分割线，下面是列表（上下内边距 2）。
 */
@Composable
private fun HookDetailsCard(items: List<HookDetailItem>) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val width = minOf(320.dp, LocalConfiguration.current.screenWidthDp.dp - 32.dp)
    Column(
        Modifier
            .shadow(4.dp, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .background(colors.menu)
            .border(1.dp, material.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .width(width),
    ) {
        Text(
            Zh.CHAT_HOOKS_LABEL,
            style = ZCodeType.uiBaseMedium,
            color = material.onSurface,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
        )
        Box(Modifier.fillMaxWidth().height(1.dp).background(material.outline))
        Column(
            Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState()).padding(vertical = 2.dp),
        ) {
            for (item in items) HookDetailItemRow(item)
        }
    }
}

/** 浮窗列表的一行（上游 HookDetailItemRow）：左边事件名（等宽、正文色），右边来源、耗时、异常状态（淡灰小字、靠右、放不下折行）。 */
@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun HookDetailItemRow(item: HookDetailItem) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            item.eventName,
            style = ZCodeType.uiSm.copy(fontFamily = ZCodeType.mono),
            color = material.onSurface,
            modifier = Modifier.weight(1f),
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(hookSourceLabel(item.sourceKind), style = ZCodeType.uiXs, color = colors.foregroundSubtle)
            item.durationMs?.let { Text(hookDurationText(it), style = ZCodeType.uiXs, color = colors.foregroundSubtlest) }
            item.status?.let {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    HookStatusIcon(it)
                    Text(hookStatusLabel(it), style = ZCodeType.uiXs, color = colors.foregroundSubtle)
                }
                // 被阻止的后面跟「：原因」（上游 reason span，警告色、可折行）。冒号跟着语言走：中文全角，英文半角加空格。
                item.blockReason?.let { reason -> Text(StringsChat.HOOK_BLOCK_REASON.replace("{reason}", reason), style = ZCodeType.uiXs, color = colors.warning) }
            }
        }
    }
}

/** 状态图标和颜色（上游 HookStatusIcon，都是 14dp）：运行中会转圈，被阻止/超时是警告色，取消淡灰，失败红。 */
@Composable
private fun HookStatusIcon(status: String) {
    val colors = ZCodeTheme.colors
    when (status) {
        "running" -> {
            // 上游 animate-spin：转圈。
            val angle by rememberInfiniteTransition(label = "hookStatus").animateFloat(
                0f, 360f, infiniteRepeatable(tween(durationMillis = 1000, easing = LinearEasing)), label = "angle",
            )
            Icon(ZIcons.LoaderCircle, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp).rotate(angle))
        }
        "blocked" -> Icon(ZIcons.ShieldAlert, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp))
        "timedOut" -> Icon(ZIcons.ClockAlert, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp))
        "cancelled" -> Icon(ZIcons.CircleSlash2, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp))
        // failed（以及万一冒出来的别的值）都走这里（上游最后一个分支 CircleXIcon text-destructive）。
        else -> Icon(ZIcons.CircleX, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(14.dp))
    }
}

/**
 * 浮窗位置（上游 PopoverContent 的 align="start"、side="top"、sideOffset=6、collisionPadding=16）：
 * 左缘对齐按钮，悬在按钮上方 [sideOffset]；上方放不下翻到按钮下方；两头都放不下就收回窗口里，四周各留 [margin]。
 * 结构照 ComposerToolbar 的 AboveAnchorPositionProvider，水平方向改成对齐按钮左缘（官方 align="start"，那边是居中）。
 */
private class HookPopupPositionProvider(private val sideOffset: Int, private val margin: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val x = anchorBounds.left.coerceIn(margin, (windowSize.width - margin - popupContentSize.width).coerceAtLeast(margin))
        val above = anchorBounds.top - sideOffset - popupContentSize.height
        val y = (if (above >= margin) above else anchorBounds.bottom + sideOffset)
            .coerceIn(margin, (windowSize.height - margin - popupContentSize.height).coerceAtLeast(margin))
        return IntOffset(x, y)
    }
}
