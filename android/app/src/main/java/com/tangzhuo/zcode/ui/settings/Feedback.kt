package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.delay

enum class FeedbackKind { Pending, Success, Failure }

/**
 * 详情页底部的一条反馈（上游 ProviderDetailFeedback 的一个条目）。
 * [key] 相同的反馈原地替换（比如同一次测试从「正在测试」变成「连接成功」）。
 */
class Feedback(
    val key: String,
    val kind: FeedbackKind,
    val message: String,
    /** 右侧的动作（比如删除失败后的「重试」）。 */
    val actionLabel: String? = null,
    val onAction: (() -> Unit)? = null,
    /** 连通性测试成功时用成功色强调整条。 */
    val emphasize: Boolean = false,
) {
    /** 自动消失的时间：进行中的不消失，成功 3.5 秒，失败 8 秒（上游的约定）。null 表示不消失。 */
    val durationMillis: Long?
        get() = when (kind) {
            FeedbackKind.Pending -> null
            FeedbackKind.Success -> 3_500L
            FeedbackKind.Failure -> 8_000L
        }
}

/** 一个详情页里的全部反馈。同键替换、异键追加在后面。 */
class FeedbackList {
    private val _items = mutableStateOf<List<Feedback>>(emptyList())
    val items: List<Feedback> get() = _items.value

    fun show(feedback: Feedback) {
        _items.value = _items.value.filterNot { it.key == feedback.key } + feedback
    }

    fun dismiss(feedback: Feedback) {
        _items.value = _items.value - feedback
    }
}

/**
 * 详情页底部的反馈条（上游 ProviderDetailFeedback）：不占布局高度，悬浮在内容之上，多条纵向排开。
 */
@Composable
fun FeedbackHost(feedback: FeedbackList, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        feedback.items.forEach { item ->
            key(item.key) {
                val duration = item.durationMillis
                if (duration != null) {
                    LaunchedEffect(item) {
                        delay(duration)
                        feedback.dismiss(item)
                    }
                }
                FeedbackBar(item, onDismiss = { feedback.dismiss(item) })
            }
        }
    }
}

/**
 * 一条反馈：最小高 44、圆角 12、一圈边框。进行中和普通的成功是浮层底色；连通性测试成功是浅成功色，
 * 失败是浅错误色。左边是状态图标（进行中转圈、成功对勾、失败感叹号），右边可以带一个动作按钮，最后是关闭。
 */
@Composable
private fun FeedbackBar(item: Feedback, onDismiss: () -> Unit) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val (border, background, foreground) = when {
        item.kind == FeedbackKind.Failure -> Triple(material.error.copy(alpha = 0.30f), material.error.copy(alpha = 0.10f), material.error)
        item.emphasize -> Triple(colors.success.copy(alpha = 0.30f), colors.success.copy(alpha = 0.10f), colors.success)
        else -> Triple(material.outline, colors.menu.copy(alpha = 0.95f), material.onSurface)
    }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .background(background)
            .border(1.dp, border, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
            .padding(start = 12.dp, top = 10.dp, bottom = 10.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
            when (item.kind) {
                FeedbackKind.Pending -> LocalArtStyleSpec.current.progressIndicator(Modifier, foreground, 16.dp, 1.5.dp)
                FeedbackKind.Success -> Icon(ZIcons.CircleCheck, contentDescription = null, tint = foreground, modifier = Modifier.size(16.dp))
                FeedbackKind.Failure -> Icon(ZIcons.CircleAlert, contentDescription = null, tint = foreground, modifier = Modifier.size(16.dp))
            }
        }
        Text(item.message, style = ZCodeType.uiSm.copy(fontWeight = FontWeight.Medium), color = foreground, modifier = Modifier.weight(1f))
        if (item.actionLabel != null && item.onAction != null) {
            ZButton(item.actionLabel, onClick = item.onAction)
        }
        Box(Modifier.size(24.dp).clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable(shape = rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp)), onClick = onDismiss), contentAlignment = Alignment.Center) {
            Icon(ZIcons.X, contentDescription = Zh.COMMON_CLOSE, tint = foreground, modifier = Modifier.size(14.dp))
        }
    }
}
