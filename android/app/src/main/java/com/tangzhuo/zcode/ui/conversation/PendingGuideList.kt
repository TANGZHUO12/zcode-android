package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.pathLong
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 等着「引导」进当前这一轮的消息（上游 `v4/ConversationPendingGuideList.tsx`）：模型正在跑的时候用户又发了一条，
 * 智能体决定在下一次工具调用之后把它插进去，这条消息先在输入框上方显示成一个右对齐的用户气泡，
 * 下面一行小字「等待引导当前任务…」。它们不在队列面板里（那里只放排队到下一轮的）。
 * 只有「复制」能用：不能编辑、删除或改成排队（上游也没给入口）。被插进这一轮之后这里就没了，
 * 时间线里出现一条普通的用户消息。
 */
@Composable
internal fun PendingGuideList(model: AppModel, conversation: ConversationModel, session: ConversationSession) {
    val colors = ZCodeTheme.colors
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        for (item in conversation.guideItems) {
            // 把排队项合成一条用户消息行给气泡用；行号用负的，免得和真的行撞上。
            val row = ConversationRow(
                jsonObj(
                    "rowId" to -((item.pathLong("order", "admissionSeq") ?: 0L) + 1),
                    "kind" to "userInput",
                    "text" to item.str("text"),
                    "attachments" to item["attachments"],
                    "entityId" to item.str("queueItemId"),
                ),
            )
            UserBubble(model, row) { ref ->
                val refText = ref.str("ref") ?: return@UserBubble null
                runCatching { model.store.activeServices?.readAttachment(session.workspacePath, session.sessionId, refText) }.getOrNull()
            }
            Text(
                Zh.CHAT_MESSAGE_TURN_STEER_PENDING, style = ZCodeType.uiSm, color = colors.foregroundSubtlest, modifier = Modifier.align(Alignment.End),
            )
        }
    }
}
