package com.tangzhuo.zcode.ui.conversation

import androidx.compose.animation.Crossfade
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.buildAnnotatedString
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.ui.composer.MentionMarkdown
import com.tangzhuo.zcode.ui.composer.MentionPart
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.horizontalScroll
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.LinearEasing
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import com.tangzhuo.zcode.data.CommandOutcome
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.PluginUiRows
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.settings.AgentBehaviorSettings
import com.tangzhuo.zcode.ui.composer.EditTarget
import com.tangzhuo.zcode.ui.composer.beginEditUserQuery
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.components.ZMarkdown
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.verticalScroll
import com.tangzhuo.zcode.data.objects
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.sub
import kotlinx.coroutines.launch
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.isActive
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.components.zClickable

/**
 * 对话时间线。行按 rowId 升序，同一轮的行归成一组。
 *
 * 贴着底部看的时候自动跟随新内容（上游的 following / stickToBottom）：内容一变，就把超出视口底部的部分滚进来。
 * 这里是瞬时滚动、不播动画：`animateScrollToItem` 会先把目标那一组对齐到视口顶部再动画，流式输出时会闪一下，
 * 而且对高过一屏的那一轮会卡在它的开头，看不到最新的文字。
 * 跟随只由下面一处驱动（免得两个滚动互相打断）。用户往上翻就停止跟随，时间线底部出现「滚动到底部」按钮；
 * 滚回底部（或点它）再恢复。打开一个任务时直接落在最新的消息上（赶路期间先不画，免得闪一下历史开头）。
 */
@Composable
fun Timeline(
    app: AppModel,
    model: ConversationModel,
    modifier: Modifier = Modifier,
    loadAttachment: suspend (JsonObject) -> ByteArray? = { null },
) {
    val listState = rememberLazyListState()
    val groups = remember(model.rows) { groupByTurn(model.rows) }
    val session = app.store.session.collectAsStateWithLifecycle().value
    // 「显示思考过程」「显示待办」（设置里「行为与工具」的两项）只管这里怎么画：每一轮里哪些行要显示。
    val settings by app.settings.settings.collectAsStateWithLifecycle()
    val showReasoning = AgentBehaviorSettings.showReasoning(settings)
    val showTodos = AgentBehaviorSettings.showTodos(settings)
    // 是不是贴着底部跟随新内容。
    var following by remember { mutableStateOf(true) }
    // 用户的手指在拖、或者松手后的惯性还没停。这段时间跟随不插手；停稳之后先判定还跟不跟，再轮到跟随。
    var userScrolling by remember { mutableStateOf(false) }
    // 打开任务后有没有落到过底部。
    var settled by remember { mutableStateOf(false) }

    // 离顶不到三组时提前加载更早的一页（上游是提前两个视口预取，不是撞到顶才拉）。
    // 每组的键用它所属的轮次，往前插了历史之后原来在最上面那一组还认得出来，滚动位置不会跳。
    // 跟随状态下第一项本来就可能看得见，那是在底部，不用加载。
    LaunchedEffect(listState, model.atTop, session?.sessionId) {
        snapshotFlow { Triple(listState.layoutInfo.visibleItemsInfo.firstOrNull()?.index ?: 0, following, model.atTop) }.distinctUntilChanged()
            .collect { (first, isFollowing, atTop) ->
                if (first <= 2 && !atTop && session != null && !isFollowing) session.loadOlder()
            }
    }

    // 换了一个任务：从最新的消息开始看；等落到底部再画出来（最多等一会儿，别因为落不下去一直空着）。
    LaunchedEffect(listState, session?.sessionId) {
        following = true
        settled = false
        withTimeoutOrNull(SETTLE_TIMEOUT) {
            snapshotFlow { listState.layoutInfo.totalItemsCount to listState.canScrollForward }.first { (count, more) -> count > 0 && !more }
        }
        settled = true
    }

    // 用户一次滚动停下来之后看一眼（上游 resolveFollowingAfterScroll：只有用户的滚动能改变跟随状态）：
    // 落在底部就继续跟随，不在底部就不打扰。
    LaunchedEffect(listState) {
        listState.interactionSource.interactions.collect { interaction ->
            when (interaction) {
                is DragInteraction.Start -> userScrolling = true
                is DragInteraction.Stop, is DragInteraction.Cancel -> {
                    snapshotFlow { listState.isScrollInProgress }.first { !it }
                    following = !listState.canScrollForward
                    userScrolling = false
                }

                else -> Unit
            }
        }
    }

    // 跟随：布局一变就算出离贴底还差多少，一直滚到贴底为止。不能只滚一次再等布局变化来触发：
    // 整屏赶路时每次算出的距离可能相同，监听不会再次触发。
    LaunchedEffect(listState, following) {
        if (!following) return@LaunchedEffect
        snapshotFlow { Triple(listState.isScrollInProgress, userScrolling, listState.layoutInfo) }.collect { (busy, byUser, _) ->
            // following 要现读：用户滚动的判定可能刚把它改成 false，而这个协程要等到下一帧重组才被取消。
            if (busy || byUser || !following) return@collect
            var distance = distanceToBottom(listState)
            while (distance != 0) {
                try {
                    listState.scrollBy(distance.toFloat())
                } catch (interrupted: CancellationException) {
                    // 被用户的手指打断，不算这个协程被取消；真被取消了（换了任务、停止跟随）就把异常抛出去。
                    if (!coroutineContext.isActive) throw interrupted
                    return@collect
                }
                distance = distanceToBottom(listState)
            }
        }
    }

    val showBackToBottom = !following && listState.canScrollForward
    Box(modifier) {
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().alpha(if (settled) 1f else 0f),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 12.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            groups.forEachIndexed { index, rows ->
                item(key = rows.first().turnId ?: "row-${rows.first().rowId}") {
                    TurnGroup(app, model, session, rows, showReasoning, showTodos, loadAttachment, lastTurn = index == groups.lastIndex)
                }
            }
            if (model.running) item(key = "working") { WorkingIndicator() }
        }
        if (showBackToBottom) {
            // 上游 ConversationBackToBottomButton：28 的圆形描边按钮，居中悬在输入区上方 16。
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 16.dp)
                    .size(28.dp)
                    .clip(CircleShape)
                    .background(ZCodeTheme.colors.card)
                    .border(0.5.dp, MaterialTheme.colorScheme.outline, CircleShape)
                    .zClickable(shape = CircleShape) { following = true },
                contentAlignment = Alignment.Center,
            ) {
                Icon(ZIcons.ArrowDown, contentDescription = Zh.CHAT_SCROLL_TO_BOTTOM, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(16.dp))
            }
        }
    }
}

/** 打开任务后等「落到最底部」最多这么久。 */
private val SETTLE_TIMEOUT = 1_500L

/**
 * 离「贴着底部」还要往下滚多少。正数：下面还有内容；负数：内容变短了，底部空出一截；
 * 0：已经贴着，或者那个方向根本滚不动（不然会在这里空转）。
 */
private fun distanceToBottom(listState: LazyListState): Int {    val info = listState.layoutInfo
    val viewportEnd = info.viewportEndOffset - info.afterContentPadding
    val last = info.visibleItemsInfo.lastOrNull() ?: return 0
    val distance = if (last.index >= info.totalItemsCount - 1) {
        last.offset + last.size - viewportEnd
    } else {
        // 最后一项还在视口外面，只能往下走：它紧挨在视口下面时只差组间距那一点；
        // 当前这一组高过一屏、它离得还远时，整屏整屏地赶。
        val hidden = viewportEnd - last.offset - last.size
        if (hidden >= 0) hidden + 1 else info.viewportSize.height
    }
    return when {
        distance > 0 && !listState.canScrollForward -> 0
        distance < 0 && !listState.canScrollBackward -> 0
        else -> distance
    }
}

/** 以 turnHeader 为界分组；没有轮头的行按所属的轮次 ID 归组。 */
private fun groupByTurn(rows: List<ConversationRow>): List<List<ConversationRow>> {
    val groups = ArrayList<List<ConversationRow>>()
    var current = ArrayList<ConversationRow>()
    var currentTurn: String? = null
    for (row in rows) {
        val turn = row.turnId ?: row.rowId.toString()
        if (row.kind == "turnHeader" || (turn != currentTurn && current.isNotEmpty() && row.kind == "userInput")) {
            if (current.isNotEmpty()) groups += current
            current = ArrayList()
        }
        current += row
        currentTurn = turn
    }
    if (current.isNotEmpty()) groups += current
    return groups
}

@Composable
private fun TurnGroup(
    app: AppModel,
    model: ConversationModel,
    session: ConversationSession?,
    rows: List<ConversationRow>,
    showReasoning: Boolean,
    showTodos: Boolean,
    loadAttachment: suspend (JsonObject) -> ByteArray?,
    /** 这是不是时间线上的最后一轮：整轮还在跑的时候，只有最后一轮的最后一组算「还在跑」（见 ToolCollapse.kt）。 */
    lastTurn: Boolean = true,
) {
    // 一轮里最后一段助手正文下面带操作栏（复制、分叉）。
    val lastAssistant = rows.lastOrNull { it.kind == "assistantText" }
    val visible = remember(rows, showReasoning, showTodos) { visibleStreamRows(rows, showReasoning, showTodos) }
    // 连续的思考和工具调用折成一行（规矩见 ToolCollapse.kt）：不止一项就收起，点开展开。
    val grouped = remember(visible) { groupToolRows(visible) }
    val tailRowId = visible.lastOrNull()?.rowId
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (group in grouped) {
            if (group.collapsible) {
                val running = model.running && lastTurn && group.rows.last().rowId == tailRowId
                CollapsedToolGroup(app, session, group.rows, turnRows = rows, running = running)
                continue
            }
            for (row in group.rows) {
                when (row.kind) {
                    "userInput" -> UserBubble(app, row, loadAttachment)
                    "assistantText" -> {
                        AssistantText(row)
                        if (row == lastAssistant && row.state == "complete") {
                            // 这一轮说完了：正文里引用到的、还在工作区里的文件列成产物卡片（1.5.9，Artifacts.kt）。
                            // 相对路径按这个会话的工作区补全。
                            ArtifactCards(app, rows.filter { it.kind == "assistantText" }.joinToString("\n\n") { it.text }, session?.workspacePath)
                            if (session != null) {
                                AssistantActions(app, session, rows.filter { it.kind == "assistantText" }.joinToString("\n\n") { it.text }, row)
                            }
                        }
                    }
                    // 耗时按紧跟在后面的那一行算（不管它显不显示）。
                    "reasoning" -> ReasoningBlock(row, rows.getOrNull(rows.indexOfFirst { it === row } + 1)?.createdAt)
                    "toolCall" -> ToolCallRow(app, row, session)
                    "subagent" -> SubagentRow(row)
                    "artifact" -> SimpleRow(ZIcons.File, row.json.str("displayName") ?: row.kind)
                    "hookInvocation" -> SimpleRow(ZIcons.Zap, row.json.str("hookEventName") ?: "Hook")
                    "timelineMarker" -> MarkerRow(row)
                    "turnHeader" -> TurnMeta(app, model, session, row)
                    else -> Unit
                }
            }
        }
    }
}

/**
 * 折起来的一组（思考和工具调用）：收起时只有一行，点开逐条展开、再点收起。
 * 整轮还在跑、而且这一组是最后一组时，组头显示当前活动项在干什么（思考的最后一行，或者工具的中文种类和一句简介），
 * 等整轮结束才换成统计（「思考 + 已执行 5 项」）。展开状态按这一组的首行记住：同一组里新来一条时不会重置（行号不变）。
 * [turnRows] 是这一轮完整的行：展开后思考行的耗时按「紧跟在后面的那一行」算，那一行可能没显示，所以不能只用组里的。
 */
@Composable
private fun CollapsedToolGroup(app: AppModel, session: ConversationSession?, work: List<ConversationRow>, turnRows: List<ConversationRow>, running: Boolean) {
    val key = remember(work) { work.first().rowId }
    var open by rememberSaveable(key) { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    val summary = remember(work) { summarizeToolGroup(work) }
    val failed = remember(work) { groupHasFailure(work) }
    val current = remember(work) { currentWorkRow(work) }
    val active = remember(work) { activeWorkRow(work) }
    val currentKind = remember(current.toolName) { ToolDisplay.kind(current.toolName) }
    val currentIntent = remember(current.json) { ToolDisplay.intent(current).orEmpty() }
    val live = running && !open
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).zClickable { open = !open }.padding(horizontal = 6.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(
                when {
                    failed -> ZIcons.CircleAlert
                    open -> ZIcons.CircleCheck
                    live && current.kind == "reasoning" -> ZIcons.Brain
                    else -> ZIcons.Wrench
                },
                contentDescription = null,
                tint = if (failed) MaterialTheme.colorScheme.error else colors.foregroundSubtlest,
                modifier = Modifier.size(14.dp),
            )
            if (!live) {
                Text(
                    summary,
                    style = ZCodeType.uiBase,
                    color = colors.foregroundSubtle,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            } else if (current.kind == "reasoning") {
                // 思考还在往外冒字：组头是滚动的最后一行；思考已经停了、后面还没来下一条：把它最后一行定住显示。
                val line = reasoningStreamingSummary(current.text)
                if (current.isStreaming && line.isNotEmpty()) {
                    StreamingSummary(line, Modifier.weight(1f))
                } else {
                    Text(
                        if (line.isEmpty()) summary else line,
                        style = ZCodeType.uiBase,
                        color = colors.foregroundSubtle,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            } else {
                if (active != null) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = colors.foregroundSubtle)
                // 在跑的时候说人话（中文种类 + 简介），不显示工具名和原始命令。
                Text(currentKind, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
                if (currentIntent.isNotBlank()) {
                    Text(currentIntent, style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                } else {
                    Spacer(Modifier.weight(1f))
                }
            }
            Icon(
                ZIcons.ChevronRight,
                contentDescription = if (open) Zh.CHAT_TOOL_CALL_COLLAPSE_DETAILS else Zh.CHAT_TOOL_CALL_EXPAND_DETAILS,
                tint = colors.foregroundSubtlest,
                modifier = Modifier.size(14.dp).rotate(if (open) 90f else 0f),
            )
        }
        if (open) {
            Column(Modifier.padding(start = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                for (row in work) {
                    when (row.kind) {
                        "reasoning" -> ReasoningBlock(row, turnRows.getOrNull(turnRows.indexOfFirst { it === row } + 1)?.createdAt)
                        else -> ToolCallRow(app, row, session)
                    }
                }
            }
        }
    }
}

/** 消息下面的小操作：复制，点了一下变成勾，过一会儿变回去。 */
@Composable
private fun CopyButton(text: String) {
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1200)
            copied = false
        }
    }
    ZIconButton(
        if (copied) ZIcons.Check else ZIcons.Copy,
        iconSize = 14.dp,
        enabled = text.isNotEmpty(),
        tint = if (copied) ZCodeTheme.colors.success else ZCodeTheme.colors.foregroundSubtle,
        onClick = {
            clipboard.setText(AnnotatedString(text))
            copied = true
        },
    )
}

/** 助手正文下方的操作栏：复制（整轮的正文合在一起）、分叉（从这条消息另开一个任务）。 */
@Composable
private fun AssistantActions(app: AppModel, session: ConversationSession, copyText: String, row: ConversationRow) {
    val scope = rememberCoroutineScope()
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        CopyButton(copyText)
        if (row.canFork && row.entityId != null) {
            ZIconButton(ZIcons.TrendingUpDown, iconSize = 14.dp, tint = ZCodeTheme.colors.foregroundSubtle, onClick = {
                scope.launch {
                    val outcome = session.forkAssistant(row)
                    val newId = (outcome as? CommandOutcome.Accepted)?.ack?.sub("result")?.str("sessionId")
                    if (outcome is CommandOutcome.Accepted && newId != null) {
                        app.openTask(newId, session.workspacePath, session.projectId)
                    } else {
                        app.store.notify(Notice.Message(Zh.CHAT_MESSAGE_FORK_FAILED))
                    }
                }
            })
        }
    }
}

/** 轮头：官方只在有意义时显示。这里显示非用户发起的轮次和带文件改动的轮次。 */
/** 轮头：非用户发起的轮次显示来历；这一轮改了文件的话，下面是文件改动摘要。 */
@Composable
private fun TurnMeta(app: AppModel, model: ConversationModel, session: ConversationSession?, row: ConversationRow) {
    val origin = row.origin
    if (origin != null && origin != "userInput") {
        val colors = ZCodeTheme.colors
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            ZDividerLike()
            Text(originLabel(origin), style = ZCodeType.uiXs, color = colors.foregroundSubtlest)
            ZDividerLike()
        }
    }
    if (session != null && row.fileChanges != null) FileSummaryBar(app, model, session, row)
}

@Composable
private fun RowScope.ZDividerLike(): Unit = Box(Modifier.height(1.dp).background(MaterialTheme.colorScheme.outline).weight(1f))

private fun originLabel(origin: String): String = when (origin) {
    "backgroundResult" -> "后台任务结果"
    "goalContinuation" -> "目标续跑"
    "editRerun" -> "编辑后重跑"
    "workflowLaunch" -> "工作流"
    else -> origin
}

/** 用户消息：右对齐的气泡，右上角是小圆角。附件排在气泡上方，正文里的提及画成带颜色的标记。 */
/** 用户气泡下面的小操作：复制；这条消息能改的话还有「编辑」（上游只有最后一条用户消息能编辑）。 */
@Composable
private fun UserActions(app: AppModel, row: ConversationRow) {
    val scopeKey = app.activeComposerKey()
    val editingThis = (app.composers.scope(scopeKey).editing as? EditTarget.UserQuery)?.rowId == row.rowId
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        Spacer(Modifier.weight(1f))
        CopyButton(row.text)
        when {
            editingThis -> Row(Modifier.padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Icon(ZIcons.Pencil, contentDescription = null, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(14.dp))
                Text(Zh.CHAT_COMPOSER_EDIT_IN_COMPOSER_HINT, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface)
            }

            row.canEdit && row.entityId != null -> ZIconButton(ZIcons.Pencil, iconSize = 14.dp, tint = ZCodeTheme.colors.foregroundSubtle, onClick = {
                beginEditUserQuery(app, scopeKey, row)
            })
        }
    }
}

@Composable
internal fun UserBubble(app: AppModel, row: ConversationRow, loadAttachment: suspend (JsonObject) -> ByteArray?) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth()) {
        Spacer(Modifier.weight(1f).widthIn(min = 32.dp))
        Column(Modifier.widthIn(max = 560.dp), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val refs = row.json.objects("attachments")
            if (refs.isNotEmpty()) SentAttachments(refs, loadAttachment)
            Box(
                Modifier
                    .clip(RoundedCornerShape(topStart = 12.dp, topEnd = 4.dp, bottomStart = 12.dp, bottomEnd = 12.dp))
                    .background(colors.surface)
                    .border(1.dp, material.outline, RoundedCornerShape(topStart = 12.dp, topEnd = 4.dp, bottomStart = 12.dp, bottomEnd = 12.dp))
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            ) {
                Text(mentionText(row.text), style = ZCodeType.uiBase, color = material.onBackground)
            }
            UserActions(app, row)
        }
    }
}

/** 正文里的提及：文件、会话、技能等各自用自己的颜色（上游把链接形式的提及画成标记）。 */
@Composable
private fun mentionText(text: String): AnnotatedString {
    val colors = ZCodeTheme.colors
    val textColor = MaterialTheme.colorScheme.onBackground
    return remember(text, colors, textColor) {
        buildAnnotatedString {
            for (part in MentionMarkdown.parse(text)) {
                when (part) {
                    is MentionPart.Text -> withStyle(SpanStyle(color = textColor)) { append(part.text) }
                    is MentionPart.File -> styled(colors.fileNode, part.label)
                    is MentionPart.Directory -> styled(colors.fileNode, part.label)
                    is MentionPart.Skill -> styled(colors.skillNode, MentionMarkdown.skillDisplayLabel(part.label))
                    is MentionPart.Command -> styled(colors.commandNode, part.label.replaceFirstChar { it.uppercase() })
                    is MentionPart.Subagent -> styled(colors.subagentNode, part.label)
                    is MentionPart.Session -> styled(colors.sessionNode, part.label)
                    is MentionPart.Plugin -> styled(colors.pluginNode, part.label)
                    is MentionPart.Element -> styled(colors.fileNode, part.label)
                }
            }
        }
    }
}

private fun AnnotatedString.Builder.styled(color: Color, label: String) = withStyle(SpanStyle(color = color, fontWeight = FontWeight.Medium)) { append(label) }

/** 气泡里的附件：图片显示缩略图，其它显示名字。 */
@Composable
private fun SentAttachments(refs: List<JsonObject>, loadAttachment: suspend (JsonObject) -> ByteArray?) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        refs.forEach { ref -> SentAttachmentCard(ref, loadAttachment) }
    }
}

/** 助手正文：Markdown。流式输出时末尾带一个光标。模型引用产物用的那句指令（`::zcode-file-citation{…}`）不显示，产物由卡片列出。 */
@Composable
private fun AssistantText(row: ConversationRow) {
    Column(Modifier.widthIn(max = 720.dp)) {
        val shown = remember(row.text) { ArtifactReferences.clean(row.text) }
        if (shown.isNotEmpty()) ZMarkdown(shown, Modifier.fillMaxWidth(), streaming = row.isStreaming)
        if (row.isStreaming) {
            Text("▍", style = ZCodeType.body, color = MaterialTheme.colorScheme.onSurface)
        } else if (row.text.isEmpty() && row.state == "failed") {
            Text(row.json.pathStr("error", "message") ?: Texts.TASK_FAILED, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.error)
        }
    }
}

/**
 * 思考过程，照上游 `components/ai-elements/reasoning.tsx` 和 `ConversationRowView.tsx` 的 `ReasoningRowView`：
 * 输出中和输出完都默认收起，标题行只有一条——脑图标、状态标签、输出中的流式摘要、箭头。
 *
 * 流式摘要是思考文本的最后一个非空行，单行、不换行；比一行宽时两头各 16dp 渐隐，并且内容一变就滚到最右
 * （旧内容往左走，最新的字始终在右边）。输出中标签是「正在思考」（带扫光），结束后是「思考」加耗时。
 * 点标题行展开全文；输出结束自动收起，但用户自己点过开合的就尊重他的选择。文本还是空的时候整行不显示。
 */
@Composable
private fun ReasoningBlock(row: ConversationRow, nextCreatedAt: Long?) {
    if (row.isStreaming && row.text.isEmpty()) return
    var expanded by rememberSaveable(row.rowId) { mutableStateOf(false) }
    var userToggled by rememberSaveable(row.rowId) { mutableStateOf(false) }
    LaunchedEffect(row.isStreaming) {
        if (!row.isStreaming && !userToggled) expanded = false
    }
    val colors = ZCodeTheme.colors
    val seconds = if (row.isStreaming) null else reasoningDurationSeconds(row.createdAt, nextCreatedAt)
    Column(Modifier.widthIn(max = 720.dp).fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(6.dp))
                .zClickable {
                    userToggled = true
                    expanded = !expanded
                }
                .padding(horizontal = 6.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(ZIcons.Brain, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
            if (row.isStreaming) {
                ShimmerText(Zh.CHAT_REASONING_THINKING)
            } else {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(Zh.CHAT_REASONING_THOUGHT, style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 1)
                    val duration = if (seconds != null) Zh.CHAT_REASONING_DURATION_SECONDS.replace("{seconds}", seconds.toString()) else Zh.CHAT_REASONING_DURATION_FEW_SECONDS
                    Text(duration, style = ZCodeType.uiBase, color = colors.foregroundSubtlest, maxLines = 1)
                }
            }
            if (row.isStreaming && !expanded) StreamingSummary(reasoningStreamingSummary(row.text), Modifier.weight(1f))
            Icon(
                ZIcons.ChevronRight,
                contentDescription = null,
                tint = colors.foregroundSubtlest,
                modifier = Modifier.size(12.dp).rotate(if (expanded) 90f else 0f),
            )
        }
        Crossfade(expanded, label = "reasoning") { open ->
            if (open && row.text.isNotEmpty()) {
                Text(
                    row.text,
                    style = ZCodeType.uiBase.copy(color = colors.foregroundSubtle),
                    modifier = Modifier.padding(start = 6.dp, top = 4.dp, end = 6.dp),
                )
            }
        }
    }
}

/** 「正在思考」：文字上有一道从左到右来回移动的亮光（上游 animated-gradient-text）。 */
@Composable
private fun ShimmerText(text: String) {
    val colors = ZCodeTheme.colors
    val transition = rememberInfiniteTransition(label = "thinking")
    val band by transition.animateFloat(0f, 1f, infiniteRepeatable(tween(durationMillis = 1400, easing = LinearEasing)), label = "band")
    // 亮带的位置从左往右走：两端暗、中间亮。
    val brush = remember(band, colors) { Brush.horizontalGradient(0f to colors.foregroundSubtlest, band to colors.foregroundSubtle, 1f to colors.foregroundSubtlest) }
    Text(text, style = ZCodeType.uiBase.copy(brush = brush), color = colors.foregroundSubtle, maxLines = 1)
}

/** 流式摘要：单行、不换行，超过宽度时两头渐隐，并且内容一变就滚到最右。 */
@Composable
private fun StreamingSummary(text: String, modifier: Modifier = Modifier) {
    if (text.isEmpty()) {
        Spacer(modifier)
        return
    }
    val colors = ZCodeTheme.colors
    val style = ZCodeType.uiBase
    val scroll = rememberScrollState()
    // 滚动范围随内容变化；每次变化都滚到最右，让最新的字留在可见范围里。
    LaunchedEffect(scroll) {
        snapshotFlow { scroll.maxValue }.collect { scroll.scrollTo(scroll.maxValue) }
    }
    BoxWithConstraints(modifier) {
        val measurer = rememberTextMeasurer()
        val textWidth = measurer.measure(AnnotatedString(text), style = style, maxLines = 1, softWrap = false).size.width
        val overflowing = textWidth > constraints.maxWidth
        val fade = with(LocalDensity.current) { 16.dp.toPx() }
        Text(
            text,
            style = style,
            color = colors.foregroundSubtlest,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier
                .fillMaxWidth()
                .clipToBounds()
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                .drawWithContent {
                    drawContent()
                    if (overflowing && size.width > fade * 2) {
                        val stop = fade / size.width
                        // 用「只保留相交部分」的混合把两头擦掉，露出底下的渐隐。
                        drawRect(Brush.horizontalGradient(0f to Color.Transparent, stop to Color.Black), blendMode = BlendMode.DstIn)
                        drawRect(Brush.horizontalGradient(1f - stop to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
                    }
                }
                .horizontalScroll(scroll, enabled = false),
        )
    }
}

/** 工具调用行：图标、工具名和一行摘要；点开看输入和输出。 */
@Composable
private fun ToolCallRow(app: AppModel, row: ConversationRow, session: ConversationSession?) {
    var expanded by rememberSaveable(row.rowId) { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val status = row.status
    val kindLabel = remember(row.toolName) { ToolDisplay.kind(row.toolName) }
    val intent = remember(row.json) { ToolDisplay.intent(row).orEmpty() }
    val command = remember(row.json) { ToolDisplay.command(row) }
    // 这个工具带界面（插件的 open_editor 这种）而且有了成功的结果：行尾给一个「打开」，把插件界面开到下屏面板里。
    // 自动打开只在结果刚出来那一下；换过会话再回来，或者自己关掉了，从这里再开。
    val pluginUi = remember(row.json) {
        session?.takeIf { row.status == "success" }?.let { PluginUiRows.presentation(row)?.takeIf { it.ui.bool("isError") != true }?.let { shown -> shown to PluginUiRows.target(it.sessionId, it.workspacePath, shown, row.toolCallId) } }
    }
    Column(Modifier.widthIn(max = 720.dp).fillMaxWidth()) {
        Row(
            Modifier.clip(RoundedCornerShape(6.dp)).zClickable { expanded = !expanded }.padding(horizontal = 6.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            when (status) {
                "success" -> Icon(ZIcons.CircleCheck, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
                "error" -> Icon(ZIcons.CircleAlert, contentDescription = null, tint = material.error, modifier = Modifier.size(14.dp))
                "cancelled" -> Icon(ZIcons.Minus, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
                "pendingApproval" -> Icon(ZIcons.CircleAlert, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp))
                else -> CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = colors.foregroundSubtle)
            }
            Text(kindLabel, style = ZCodeType.uiBaseMedium, color = material.onSurface)
            if (intent.isNotBlank()) {
                Text(intent, style = ZCodeType.uiSm, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            }
            // 原始命令：能看见，但不占主导（模型写的简介才是这一行的主体）。
            if (command != null && command != intent) {
                Text(command, style = ZCodeType.uiXs.copy(fontFamily = ZCodeType.mono), color = colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            }
            if (pluginUi != null) {
                Text(
                    Zh.PLUGIN_UI_OPEN,
                    style = ZCodeType.uiBaseMedium,
                    color = colors.brand,
                    maxLines = 1,
                    modifier = Modifier.clip(RoundedCornerShape(6.dp)).zClickable { app.pluginUi.open(pluginUi.second) }.padding(horizontal = 6.dp, vertical = 6.dp),
                )
            }
        }
        if (expanded) ToolCallBody(row)
    }
}

@Composable
private fun ToolCallBody(row: ConversationRow) {
    val colors = ZCodeTheme.colors
    val mono = ZCodeType.monoSm.copy(color = MaterialTheme.colorScheme.onSurface)
    Column(
        Modifier.padding(start = 12.dp, top = 4.dp, bottom = 4.dp).fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(colors.surface).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        row.errorMessage?.let { Text(it, style = mono, color = MaterialTheme.colorScheme.error) }
        row.outputText?.takeIf { it.isNotBlank() }?.let { output ->
            Text(
                output.trimEnd().take(MAX_OUTPUT_CHARS),
                style = mono,
                modifier = Modifier.fillMaxWidth().heightIn(max = 260.dp).verticalScroll(rememberScrollState()),
            )
        }
    }
}

@Composable
private fun SubagentRow(row: ConversationRow) {
    SimpleRow(ZIcons.Bot, "${row.json.str("subagentType") ?: "子智能体"}${row.summaryText?.takeIf { it.isNotBlank() }?.let { " · " + firstLine(it) } ?: ""}")
}

@Composable
private fun SimpleRow(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String) {
    Row(Modifier.clip(RoundedCornerShape(6.dp)).zClickable { }.padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(icon, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
        Text(text, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** 时间线标记：压缩、切换模型、目标等，一行居中的弱提示。 */
@Composable
private fun MarkerRow(row: ConversationRow) {
    val marker = row.marker ?: return
    val text = when (marker.str("type")) {
        "compact" -> "上下文已压缩"
        "modelChange" -> "切换模型：${marker.str("toModel") ?: ""}"
        "goalSet" -> "目标：${marker.str("objective") ?: ""}"
        "forkCreated" -> "从这里分叉出新任务"
        "forkNotice" -> "由另一个任务分叉而来"
        "worktreeCreated" -> "已创建工作树：${marker.str("path") ?: ""}"
        else -> return
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        ZDividerLike()
        Text(text, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtlest, maxLines = 2, overflow = TextOverflow.Ellipsis)
        ZDividerLike()
    }
}

@Composable
private fun WorkingIndicator() {
    Row(Modifier.padding(start = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = ZCodeTheme.colors.foregroundSubtle)
        Text(Texts.THINKING, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
    }
}

private fun firstLine(text: String?): String = text?.lineSequence()?.firstOrNull()?.trim().orEmpty()

private const val MAX_OUTPUT_CHARS = 20_000
