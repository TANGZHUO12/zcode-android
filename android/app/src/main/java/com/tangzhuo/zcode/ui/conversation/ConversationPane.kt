package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.data.TopicFeed
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import kotlinx.serialization.json.JsonObject

/** 主内容区：新建任务的空白页（见 DraftEmptyState.kt），或一个打开的会话。 */
@Composable
fun ConversationPane(model: AppModel, modifier: Modifier = Modifier) {
    val view by model.store.view.collectAsStateWithLifecycle()
    when (view) {
        AppStore.View.NewTask -> DraftPane(model, modifier)
        is AppStore.View.Task -> SessionPane(model, modifier)
    }
}

/**
 * 打开的会话。从下往上（照上游的叠放顺序）：输入框、运行时退出横幅、出错横幅、需要用户处理的卡片、
 * 排队中的消息、状态胶囊、时间线。有阻塞的交互（要审批、要回答）时，队列和状态不显示。
 */
@Composable
private fun SessionPane(model: AppModel, modifier: Modifier = Modifier) {
    val session = model.store.session.collectAsStateWithLifecycle().value ?: return
    val conversation = session.model.collectAsStateWithLifecycle().value
    val subscription = session.status.collectAsStateWithLifecycle().value
    val services = model.store.activeServices
    Column(modifier.fillMaxSize()) {
        when {
            subscription is TopicFeed.Status.Failed -> Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                SubscriptionErrorPanel((subscription as TopicFeed.Status.Failed).message, onReconnect = session::resubscribe)
            }

            conversation == null -> Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.padding(8.dp), color = ZCodeTheme.colors.foregroundSubtle)
            }

            else -> {
                val open = session
                Timeline(
                    app = model,
                    model = conversation,
                    modifier = Modifier.weight(1f),
                    loadAttachment = { ref: JsonObject ->
                        val refText = ref.str("ref")
                        if (refText == null || services == null) null else runCatching { services.readAttachment(open.workspacePath, open.sessionId, refText) }.getOrNull()
                    },
                )
                val blocking = conversation.pendingInteraction != null
                if (!blocking) StatusCapsules(model, conversation, session, Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
                if (!blocking && conversation.queuedItems.isNotEmpty()) QueuePanel(model, conversation, session, session.sessionId, Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
                if (!blocking && conversation.guideItems.isNotEmpty()) PendingGuideList(model, conversation, session)
                PendingInteractionCard(conversation, session)
            }
        }
        RuntimeExitBanner(model, Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
        conversation?.lastError?.let { ChatErrorBanner(model, conversation, session.sessionId, Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) }
        Composer(model, onOpenWhiteboard = model::openWhiteboard)
    }
}
