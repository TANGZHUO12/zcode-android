package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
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
                LocalArtStyleSpec.current.progressIndicator(Modifier.padding(8.dp), ZCodeTheme.colors.foregroundSubtle, 40.dp, 4.dp)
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
                val hasQueue = !blocking && conversation.queuedItems.isNotEmpty()
                val hasGuides = !blocking && conversation.guideItems.isNotEmpty()
                // 底部这几块都随内容长（状态胶囊、排队、等待引导）：不封顶的话，带 weight 的时间线会被挤成 0，
                // 输入框也会被顶出屏幕。这里量出这一块最多能用多高，按比例封顶，多出来的在各自里面滚。
                // 胶囊面板最多占六成；旁边还有排队 / 引导时让到五成，三块加起来不超过八成，时间线和输入框都留得住。
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    val panelMax = maxHeight * (if (hasQueue || hasGuides) 0.5f else 0.6f)
                    val listMax = maxHeight * 0.15f
                    Column(Modifier.fillMaxWidth()) {
                        if (!blocking) StatusCapsules(model, conversation, session, Modifier.heightIn(max = panelMax).padding(horizontal = 12.dp, vertical = 4.dp))
                        if (hasQueue) QueuePanel(model, conversation, session, session.sessionId, Modifier.heightIn(max = listMax).padding(horizontal = 12.dp, vertical = 4.dp).verticalScroll(rememberScrollState()))
                        if (hasGuides) Box(Modifier.fillMaxWidth().heightIn(max = listMax).verticalScroll(rememberScrollState())) {
                            PendingGuideList(model, conversation, session)
                        }
                    }
                }
                // 要用户处理的卡片（审批、提问、计划确认）也随内容长：1.7.2 及之前它不限高、不能滚，长计划一来，
                // 上面带权重的时间线被挤成 0、卡片自己又被屏幕裁掉，只能看到最上面一截。这里最多给七成，多出来的在卡片里滚
                // （InteractionCard 里带 verticalScroll），时间线和输入框都留得住。
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    PendingInteractionCard(conversation, session, Modifier.heightIn(max = maxHeight * 0.7f))
                }
            }
        }
        RuntimeExitBanner(model, Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
        conversation?.lastError?.let { ChatErrorBanner(model, conversation, session.sessionId, Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) }
        Composer(model, onOpenWhiteboard = model::openWhiteboard)
    }
}
