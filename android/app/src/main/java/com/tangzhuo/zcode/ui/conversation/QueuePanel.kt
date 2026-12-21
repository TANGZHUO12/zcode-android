package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.composer.EditTarget
import com.tangzhuo.zcode.ui.composer.beginEditQueueItem
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** 一行 36dp（上游：px-1.5 py-1 加上 24 高的按钮）。 */
private val ROW_HEIGHT = 36.dp

/**
 * 排队中的消息，照上游 ConversationQueuePanel：没有标题；队列暂停时顶上一条横幅；
 * 每行是拖拽把手、正文（附件名跟在后面）、立即发送、编辑、移除。
 * 正在被本端编辑的行只提示「正在下方编辑」；被别的设备锁住的行不能操作。
 */
@Composable
fun QueuePanel(model: AppModel, conversation: ConversationModel, session: ConversationSession, scopeKey: String, modifier: Modifier = Modifier) {
    val items = conversation.queuedItems
    if (items.isEmpty()) return
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val editorId = model.editorId
    val editingQueueId = (model.composers.scope(scopeKey).editing as? EditTarget.QueueItem)?.queueItemId
    var dragging by remember { mutableFloatStateOf(-1f) }

    Column(
        modifier
            .fillMaxWidth()
            .clip(rememberArtStyleShape(16.dp, RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)))
            .background(colors.surface)
            .border(1.dp, material.outline, rememberArtStyleShape(16.dp, RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)))
            .padding(4.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        if (!conversation.queueAutoDrain) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 40.dp).clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).border(1.dp, material.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
                    .padding(start = 12.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    pausedText(conversation.queuePauseReason),
                    style = ZCodeType.uiBase,
                    color = material.onSurface,
                    modifier = Modifier.weight(1f),
                )
                ZButton(Zh.CHAT_QUEUE_RESUME, onClick = { scope.launch { session.setAutoDrain(true) } })
            }
        }
        items.forEachIndexed { index, item ->
            val dispatchLocked = item.sub("dispatch")?.let { it.str("state") != "queued" } == true
            val editLock = item.sub("editLock")
            val editingHere = editingQueueId == item.str("queueItemId")
            val lockedByOther = editLock != null && !(editingHere && editLock.str("editorId") == editorId)
            val isCompact = item.str("kind") == "compact"
            val rowLocked = dispatchLocked || lockedByOther || editingHere
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(ROW_HEIGHT)
                    .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp)))
                    .background(if (editingHere) colors.hover else colors.surface)
                    .alpha(if (editingHere) 0.6f else 1f)
                    .padding(start = 4.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                // 拖拽把手：按住上下拖，松手时发排序命令。
                val rowHeightPx = with(LocalDensity.current) { ROW_HEIGHT.toPx() }
                var accumulated by remember(item.str("queueItemId")) { mutableFloatStateOf(0f) }
                Icon(
                    ZIcons.GripVertical,
                    contentDescription = Zh.CHAT_QUEUE_DRAG,
                    tint = if (rowLocked) colors.foregroundSubtlest else colors.foregroundSubtle,
                    modifier = Modifier
                        .size(28.dp)
                        .padding(6.dp)
                        .alpha(if (rowLocked) 0.4f else 1f)
                        .pointerInput(item.str("queueItemId"), rowLocked, items.size) {
                            if (rowLocked) return@pointerInput
                            detectDragGestures(
                                onDragStart = {
                                    accumulated = 0f
                                    dragging = index.toFloat()
                                },
                                onDrag = { change, amount ->
                                    change.consume()
                                    accumulated += amount.y
                                },
                                onDragEnd = {
                                    dragging = -1f
                                    val steps = (accumulated / rowHeightPx).roundToInt()
                                    val target = (index + steps).coerceIn(0, items.size - 1)
                                    if (target != index) {
                                        // 向下挪：放到目标位置的下一项前面（没有下一项就放到队尾）；向上挪：放到目标项前面。
                                        val before = if (target > index) items.getOrNull(target + 1)?.str("queueItemId") else items[target].str("queueItemId")
                                        scope.launch { session.reorderQueueItem(item.str("queueItemId").orEmpty(), before) }
                                    }
                                },
                                onDragCancel = { dragging = -1f },
                            )
                        },
                )
                Column(Modifier.weight(1f)) {
                    Text(
                        if (isCompact) "/compact" else item.str("text").orEmpty(),
                        style = if (isCompact) ZCodeType.uiBase.copy(fontFamily = FontFamily.Monospace) else ZCodeType.uiBase,
                        fontWeight = FontWeight.Normal,
                        color = material.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val names = item.objects("attachments").mapNotNull { it.str("fileName") }
                    if (names.isNotEmpty()) {
                        Text(names.joinToString(", "), style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                when {
                    editingHere -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Icon(ZIcons.Pencil, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(14.dp))
                        Text(Zh.CHAT_COMPOSER_EDIT_IN_COMPOSER_HINT, style = ZCodeType.uiSm, color = material.onSurface)
                    }

                    lockedByOther -> {
                        Text(Zh.CHAT_QUEUE_EDIT_LOCKED_BY_OTHER, style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        ZButton(Zh.CHAT_QUEUE_RELEASE_EDIT, onClick = { scope.launch { session.releaseQueueItemEdit(item.str("queueItemId").orEmpty()) } })
                    }

                    else -> {
                        ZButton(
                            Zh.CHAT_QUEUE_SEND_NOW,
                            icon = ZIcons.ArrowUpFromLine,
                            enabled = !dispatchLocked,
                            onClick = { scope.launch { session.sendQueuedNow(item.str("queueItemId").orEmpty(), null) } },
                        )
                        if (!isCompact) {
                            ZIconButton(ZIcons.Pencil, iconSize = 16.dp, tint = material.onSurface, onClick = { beginEditQueueItem(model, scopeKey, item, session) })
                        }
                        ZIconButton(ZIcons.Trash2, iconSize = 16.dp, tint = material.onSurface, onClick = { scope.launch { session.deleteQueueItem(item.str("queueItemId").orEmpty()) } })
                    }
                }
            }
        }
    }
}

/** 队列为什么停了：用户中断、出错、或者没说明原因。 */
private fun pausedText(reason: String?): String = when (reason) {
    "stopped" -> Zh.CHAT_QUEUE_PAUSED_STOPPED
    "error" -> Zh.CHAT_QUEUE_PAUSED_ERROR
    else -> Zh.CHAT_QUEUE_PAUSED_GENERIC
}
