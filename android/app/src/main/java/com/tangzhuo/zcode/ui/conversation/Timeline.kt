package com.tangzhuo.zcode.ui.conversation

import android.content.ClipData
import androidx.activity.compose.BackHandler
import androidx.compose.animation.Crossfade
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
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.text.selection.rememberSelectionState
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.buildAnnotatedString
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.ui.composer.MentionMarkdown
import com.tangzhuo.zcode.ui.composer.MentionPart
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import com.tangzhuo.zcode.data.CommandOutcome
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.PluginUiRows
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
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
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.components.ZMarkdown
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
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
 * 跟随只由下面一处驱动（免得两个滚动互相打断）。用户的滚动（手指拖动、鼠标滚轮、触控板、键盘翻页都算）一开始就停止跟随，
 * 时间线底部出现「滚动到底部」按钮；滚回底部（或点它）再恢复。长按选字期间同样停止跟随（选区出现等同滚动开始），
 * 选区消失时按同一条规矩恢复——不然选过一次字之后发新消息就不再跟底（1.6.8）。打开一个任务时直接落在最新的消息上（赶路期间先不画，免得闪一下历史开头）。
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
    // 有选区的文字块（SelectableBlock）的登记处：选区的出现、消失在这里换成跟底事件，和滚动走同一套规则（followingAfter）。
    val selections = remember { SelectionRegistry() }
    val onSelection: (Any, Boolean) -> Unit = { block, selecting ->
        selections.update(block, selecting)?.let { following = followingAfter(it, listState.canScrollForward) }
    }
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

    // 滚动的判定和跟随放在同一个协程里，按固定的顺序处理（上游 resolveFollowingAfterScroll：只有用户的滚动能改变跟随状态）。
    // 「用户的滚动」是任何不是跟随自己发起的滚动：手指拖动、鼠标滚轮、触控板、键盘翻页都算。只认 DragInteraction 是不够的——
    // 滚轮不产生它，于是滚轮滚动时跟随不插手，一停下却被「布局变了」唤醒，把人拉回底部
    // （平板连着鼠标时滚不上去，2026-12-10 用户实测）。顺序是：滚动开始 → 先停止跟随（用户正要离开底部，不等它停下）；
    // 滚动停下 → 落在底部就恢复，不在就不打扰；之后才轮到跟随。三步在同一条协程里顺序执行，
    // 所以没有「两个监听同时醒、谁先谁后」的空档，也不需要一个提前置位的标记。
    // 文字选区的出现、消失走同一套规则（followingAfter），在 onSelection 里处理：选区出现等同滚动开始，消失等同滚动停下。
    LaunchedEffect(listState) {
        var wasBusy = false
        snapshotFlow { Triple(listState.isScrollInProgress, listState.layoutInfo, following) }.collect { (busy, _, _) ->
            if (busy) {
                if (!wasBusy) following = followingAfter(FollowEvent.ScrollStarted, listState.canScrollForward)
                wasBusy = true
                return@collect
            }
            val stopped = wasBusy
            wasBusy = false
            if (stopped) following = followingAfter(FollowEvent.ScrollStopped, listState.canScrollForward)
            if (!following) return@collect
            // 布局一变就算出离贴底还差多少，一直滚到贴底为止。不能只滚一次再等布局变化来触发：
            // 整屏赶路时每次算出的距离可能相同，监听不会再次触发。
            var distance = distanceToBottom(listState)
            while (distance != 0) {
                try {
                    listState.scrollBy(distance.toFloat())
                } catch (interrupted: CancellationException) {
                    // 被用户的滚动打断，不算这个协程被取消；真被取消了（换了任务）就把异常抛出去。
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
            groups.forEachIndexed { index, group ->
                item(key = group.key) {
                    TurnGroup(
                        app = app,
                        model = model,
                        session = session,
                        rows = group.rows,
                        showReasoning = showReasoning,
                        showTodos = showTodos,
                        loadAttachment = loadAttachment,
                        lastTurn = index == groups.lastIndex,
                        onSelection = onSelection,
                    )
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
                    .clip(rememberArtStyleShape(14.dp, CircleShape))
                    .background(ZCodeTheme.colors.card)
                    .border(0.5.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(14.dp, CircleShape))
                    .zClickable(shape = rememberArtStyleShape(14.dp, CircleShape)) { following = true },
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

/** 能改变「贴不贴底」的四件事。规则在 [followingAfter]，单测在 TurnCopyLogicTest。 */
internal enum class FollowEvent { ScrollStarted, ScrollStopped, SelectionStarted, SelectionEnded }

/**
 * 跟底走一步之后的「贴不贴底」。
 *  - 滚动开始、选区出现：先停止跟随。用户正要离开底部，或者正在选字——不等它停下，免得流式输出把文字顶离手指。
 *  - 滚动停下、最后一个选区消失：贴着底部（往下已经滚不动）就恢复，不在就不打扰，等「滚动到底部」按钮或下一次滚动。
 *
 * 选区消失后必须在这里恢复（1.6.8，A128）：它不经过「滚动停下」那一步来接手，不恢复的话选过一次字之后
 * 发新消息就不再自动跟底，只冒「滚动到底部」按钮。
 */
internal fun followingAfter(event: FollowEvent, canScrollForward: Boolean): Boolean = when (event) {
    FollowEvent.ScrollStarted, FollowEvent.SelectionStarted -> false
    FollowEvent.ScrollStopped, FollowEvent.SelectionEnded -> !canScrollForward
}

/**
 * 有选区的文字块的登记处。时间线上可选文字块有很多个，选区各自出现、各自消失；对跟底来说只关心「现在有没有选区」：
 * 从没有到有报一次 [FollowEvent.SelectionStarted]，从有到没有报一次 [FollowEvent.SelectionEnded]，其余时候不报。
 * 不能让每个块各报各的：在 A 里选着字又去长按 B，B 的选区先出现、A 的要等失焦之后才自己消失，
 * A 那一下要是算成「选区结束」，就会在 B 还选着字的时候恢复跟底。
 */
internal class SelectionRegistry {
    private val active = HashSet<Any>()

    /** [token] 这个块有选区了（true）或没有了（false）。返回由此产生的跟底事件；「有没有选区」没变时返回 null。 */
    fun update(token: Any, selecting: Boolean): FollowEvent? {
        val had = active.isNotEmpty()
        if (selecting) active += token else active -= token
        val has = active.isNotEmpty()
        return when {
            had == has -> null
            has -> FollowEvent.SelectionStarted
            else -> FollowEvent.SelectionEnded
        }
    }
}

/**
 * 可选文字块：长按出系统选择手柄与浮动菜单（复制 / 全选）。
 * 选区出现、消失时用 [onSelection] 告诉时间线改跟底状态（第一个参数是这个块自己的 SelectionState，登记处靠它认人），
 * 免得流式输出把正在选的文字顶走；同时拦截返回键先取消选区，免得按一下就退出了当前会话。
 */
@Composable
private fun SelectableBlock(
    onSelection: (Any, Boolean) -> Unit,
    content: @Composable () -> Unit,
) {
    val state = rememberSelectionState()
    val hasSelection = state.selectedTexts.isNotEmpty()
    LaunchedEffect(hasSelection) { onSelection(state, hasSelection) }
    // 块自己没了（思考过程收起、换了任务）时选区跟着没了，不会经过「消失」那一步：替它注销，不然跟底再也恢复不了。
    DisposableEffect(state) {
        onDispose { if (state.selectedTexts.isNotEmpty()) onSelection(state, false) }
    }
    BackHandler(enabled = hasSelection) { state.clear() }
    SelectionContainer(state = state, content = content)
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
    onSelection: (Any, Boolean) -> Unit = { _, _ -> },
) {
    // 一轮里最后一段助手正文下面带操作栏（复制、分叉）。整轮「复制」用的是清掉产物引用指令之后的正文。
    val lastAssistantId = remember(rows) { lastAssistantRowId(rows) }
    val copyText = remember(rows) { turnCopyableAssistantText(rows) }
    val visible = remember(rows, showReasoning, showTodos) { visibleStreamRows(rows, showReasoning, showTodos) }
    // 连续的思考和工具调用折成一行（规矩见 ToolCollapse.kt）：不止一项就收起，点开展开。
    // 分组和组尾都按「去掉钩子行」之后的行算（foldableRows）：钩子收进一轮底部的按钮里，既不显示、
    // 也不切断挨着的思考和工具；一轮以钩子行收尾时，最后一组的组尾也能对上 tailRowId（改之前永远对不上）。
    // 思考耗时那处仍用完整的 rows，不然耗时数字会变。
    val foldable = remember(visible) { foldableRows(visible) }
    val grouped = remember(foldable) { groupToolRows(foldable) }
    val tailRowId = foldable.lastOrNull()?.rowId
    // 这一轮的钩子行是按钮的数据源（turnHookRows 用完整的 rows）；「在不在跑」按轮头判（上游 resolveTurnRunning），不再看整个会话。
    val hookRows = remember(rows) { turnHookRows(rows) }
    val turnIsRunning = turnRunning(rows, model.running)
    // 正文操作栏（复制/分叉那一行）出不出：出的话钩子按钮挂它里面，不出的话按需单独出一行。
    val lastAssistantRow = remember(rows) { rows.lastOrNull { it.kind == "assistantText" } }
    val hasBodyActions = lastAssistantRow != null && session != null && shouldShowAssistantActions(lastAssistantRow, lastAssistantId, copyText)
    // 工具行可能被折叠，不能只靠下面逐行分发出卡。工作区也必须属于这个 model，避免切会话瞬间串根。
    val artifactWorkspace = session?.takeIf { it.sessionId == model.sessionId }?.workspacePath
    val presentedPaths = remember(rows) { presentedPathsForTurn(rows) }
    val artifactStartedAt = remember(rows) { artifactTurnStartedAt(rows) }
    val legacyArtifactsReady = remember(rows) { legacyArtifactsFinished(rows) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (group in grouped) {
            if (group.collapsible) {
                val running = model.running && lastTurn && group.rows.last().rowId == tailRowId
                CollapsedToolGroup(app, session, group.rows, turnRows = rows, running = running, onSelection = onSelection)
                continue
            }
            for (row in group.rows) {
                when (row.kind) {
                    "userInput" -> UserBubble(app, row, onSelection = onSelection, loadAttachment = loadAttachment)
                    "assistantText" -> {
                        AssistantText(row, onSelection)
                        if (shouldShowAssistantActions(row, lastAssistantId, copyText)) {
                            if (session != null) {
                                AssistantActions(app, session, copyText, row, canFork = canForkAssistant(row), hookRows = hookRows)
                            }
                        }
                    }
                    // 耗时按紧跟在后面的那一行算（不管它显不显示）。
                    "reasoning" -> ReasoningBlock(row, rows.getOrNull(rows.indexOfFirst { it === row } + 1)?.createdAt, onSelection)
                    "toolCall" -> ToolCallRow(app, row, session, onSelection)
                    "subagent" -> SubagentRow(row)
                    "artifact" -> SimpleRow(ZIcons.File, row.json.str("displayName") ?: row.kind)
                    "timelineMarker" -> MarkerRow(row)
                    "turnHeader" -> TurnMeta(app, model, session, row)
                    else -> Unit
                }
            }
        }
        // 一轮只说完了才出卡；显式交付与旧正文引用合并去重。中途停止（A128）或流式中都不出。
        if (legacyArtifactsReady || presentedPaths.isNotEmpty()) {
            ArtifactCards(
                app,
                if (legacyArtifactsReady) turnRawAssistantText(rows) else "",
                artifactWorkspace,
                presentedPaths = presentedPaths,
                turnStartedAt = artifactStartedAt,
                filterSince = app.artifactMtimeFilterSince,
            )
        }
        // 没有正文操作栏、但该出钩子按钮的轮（一个字没说就被钩子拦掉、只有工具的那种）：
        // 所有组画完后单独出一行只含钩子按钮的操作栏（上游 ConversationTurnGroup 的兜底分支）。
        if (showStandaloneHookAction(hasBodyActions, rows, turnIsRunning)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                HookDetailsButton(hookRows)
            }
        }
    }
}

/**
 * 折起来的一组（思考和工具调用）：收起时只有一行，点开逐条展开、再点收起。
 * 整轮还在跑、而且这一组是最后一组时，组头显示当前活动项在干什么（思考的最后一行，或者工具的种类和一句简介），
 * 等整轮结束才换成统计（「思考 + 已执行 5 项」）。展开状态按这一组的首行记住：同一组里新来一条时不会重置（行号不变）。
 * [turnRows] 是这一轮完整的行：展开后思考行的耗时按「紧跟在后面的那一行」算，那一行可能没显示，所以不能只用组里的。
 */
@Composable
private fun CollapsedToolGroup(
    app: AppModel,
    session: ConversationSession?,
    work: List<ConversationRow>,
    turnRows: List<ConversationRow>,
    running: Boolean,
    onSelection: (Any, Boolean) -> Unit = { _, _ -> },
) {
    val key = remember(work) { work.first().rowId }
    var open by rememberSaveable(key) { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    // 组头的统计文字、当前活动项的种类都是界面文案：切了语言要重新取，所以把 AppLanguage.current 也放进 key。
    val summary = remember(work, AppLanguage.current) { summarizeToolGroup(work) }
    val failed = remember(work) { groupHasFailure(work) }
    val current = remember(work) { currentWorkRow(work) }
    val active = remember(work) { activeWorkRow(work) }
    val currentKind = remember(current.toolName, AppLanguage.current) { ToolDisplay.kind(current.toolName) }
    val currentIntent = remember(current.json) { ToolDisplay.intent(current).orEmpty() }
    val live = running && !open
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(
            Modifier.fillMaxWidth().clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { open = !open }.padding(horizontal = 6.dp, vertical = 6.dp),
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
                if (active != null) LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 12.dp, 1.5.dp)
                // 在跑的时候说人话（种类 + 简介），不显示工具名和原始命令。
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
                        "reasoning" -> ReasoningBlock(row, turnRows.getOrNull(turnRows.indexOfFirst { it === row } + 1)?.createdAt, onSelection)
                        else -> ToolCallRow(app, row, session, onSelection)
                    }
                }
            }
        }
    }
}

/** 消息下面的小操作：复制，点了一下变成勾，过一会儿变回去。 */
@Composable
private fun CopyButton(text: String) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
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
        contentDescription = Zh.CHAT_MESSAGE_COPY,
        onClick = {
            scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("message", text))) }
            copied = true
        },
    )
}

/**
 * 助手正文下方的操作栏：复制（整轮的正文合在一起）、分叉（从这条消息另开一个任务）、钩子（收进浮窗的锚形按钮）。
 * [canFork] 为假时只出「复制」：中途停下（interrupted）的那一轮不出分叉，分叉只从说完的那条分（1.6.8，A128）。
 * 钩子按钮自己判空（没有执行过的钩子不出，见 HookDetailsButton），不再判「在不在跑」——
 * 能挂到这里，正文已经说完（上游同样由正文 complete 间接保证）；图标间距 4dp（官方 gap-1）。
 */
@Composable
private fun AssistantActions(app: AppModel, session: ConversationSession, copyText: String, row: ConversationRow, canFork: Boolean, hookRows: List<ConversationRow>) {
    val scope = rememberCoroutineScope()
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        CopyButton(copyText)
        if (canFork) {
            ZIconButton(ZIcons.TrendingUpDown, iconSize = 14.dp, tint = ZCodeTheme.colors.foregroundSubtle, contentDescription = Zh.CHAT_MESSAGE_FORK, onClick = {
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
        HookDetailsButton(hookRows)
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
    "backgroundResult" -> StringsChat.TIMELINE_ORIGIN_BACKGROUND_RESULT
    "goalContinuation" -> StringsChat.TIMELINE_ORIGIN_GOAL_CONTINUATION
    "editRerun" -> StringsChat.TIMELINE_ORIGIN_EDIT_RERUN
    "workflowLaunch" -> Zh.CHAT_TOOL_CALL_WORKFLOW_RAN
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

            row.canEdit && row.entityId != null -> ZIconButton(
                ZIcons.Pencil,
                iconSize = 14.dp,
                tint = ZCodeTheme.colors.foregroundSubtle,
                contentDescription = Zh.CHAT_MESSAGE_EDIT,
                onClick = { beginEditUserQuery(app, scopeKey, row) },
            )
        }
    }
}

/**
 * [onSelection] 必须排在 [loadAttachment] 前面：`PendingGuideList` 用尾随 lambda 调这个函数，尾随 lambda 绑到最后一个参数上；
 * 放在后面的话 lambda 会绑到它身上，`loadAttachment` 就没人传了，必然编译不过（1.6.8，A128）。
 */
@Composable
internal fun UserBubble(
    app: AppModel,
    row: ConversationRow,
    onSelection: (Any, Boolean) -> Unit = { _, _ -> },
    loadAttachment: suspend (JsonObject) -> ByteArray?,
) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth()) {
        Spacer(Modifier.weight(1f).widthIn(min = 32.dp))
        Column(Modifier.widthIn(max = 560.dp), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val refs = row.json.objects("attachments")
            if (refs.isNotEmpty()) SentAttachments(refs, loadAttachment)
            Box(
                Modifier
                    .clip(rememberArtStyleShape(12.dp, RoundedCornerShape(topStart = 12.dp, topEnd = 4.dp, bottomStart = 12.dp, bottomEnd = 12.dp)))
                    .background(colors.surface)
                    .border(1.dp, material.outline, rememberArtStyleShape(12.dp, RoundedCornerShape(topStart = 12.dp, topEnd = 4.dp, bottomStart = 12.dp, bottomEnd = 12.dp)))
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            ) {
                SelectableBlock(onSelection) {
                    Text(mentionText(row.text), style = ZCodeType.uiBase, color = material.onBackground)
                }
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
private fun AssistantText(row: ConversationRow, onSelection: (Any, Boolean) -> Unit = { _, _ -> }) {
    Column(Modifier.widthIn(max = 720.dp)) {
        val shown = remember(row.text) { ArtifactReferences.clean(row.text) }
        if (shown.isNotEmpty()) {
            SelectableBlock(onSelection) {
                ZMarkdown(shown, Modifier.fillMaxWidth(), streaming = row.isStreaming)
            }
        }
        if (row.isStreaming) {
            Text("▍", style = ZCodeType.body, color = MaterialTheme.colorScheme.onSurface)
        } else if (row.text.isEmpty() && row.state == "failed") {
            SelectableBlock(onSelection) {
                Text(row.json.pathStr("error", "message") ?: Texts.TASK_FAILED, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.error)
            }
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
private fun ReasoningBlock(row: ConversationRow, nextCreatedAt: Long?, onSelection: (Any, Boolean) -> Unit = { _, _ -> }) {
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
                .clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp)))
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
                SelectableBlock(onSelection) {
                    Text(
                        row.text,
                        style = ZCodeType.uiBase.copy(color = colors.foregroundSubtle),
                        modifier = Modifier.padding(start = 6.dp, top = 4.dp, end = 6.dp),
                    )
                }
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
private fun ToolCallRow(app: AppModel, row: ConversationRow, session: ConversationSession?, onSelection: (Any, Boolean) -> Unit = { _, _ -> }) {
    var expanded by rememberSaveable(row.rowId) { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val status = row.status
    val kindLabel = remember(row.toolName, AppLanguage.current) { ToolDisplay.kind(row.toolName) }
    val intent = remember(row.json) { ToolDisplay.intent(row).orEmpty() }
    val command = remember(row.json) { ToolDisplay.command(row) }
    // 这个工具带界面（插件的 open_editor 这种）而且有了成功的结果：行尾给一个「打开」，把插件界面开到下屏面板里。
    // 自动打开只在结果刚出来那一下；换过会话再回来，或者自己关掉了，从这里再开。
    val pluginUi = remember(row.json) {
        session?.takeIf { row.status == "success" }?.let { PluginUiRows.presentation(row)?.takeIf { it.ui.bool("isError") != true }?.let { shown -> shown to PluginUiRows.target(it.sessionId, it.workspacePath, shown, row.toolCallId) } }
    }
    Column(Modifier.widthIn(max = 720.dp).fillMaxWidth()) {
        Row(
            Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { expanded = !expanded }.padding(horizontal = 6.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            when (status) {
                "success" -> Icon(ZIcons.CircleCheck, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
                "error" -> Icon(ZIcons.CircleAlert, contentDescription = null, tint = material.error, modifier = Modifier.size(14.dp))
                "cancelled" -> Icon(ZIcons.Minus, contentDescription = null, tint = colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
                "pendingApproval" -> Icon(ZIcons.CircleAlert, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp))
                else -> LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 12.dp, 1.5.dp)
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
                    modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { app.pluginUi.open(pluginUi.second) }.padding(horizontal = 6.dp, vertical = 6.dp),
                )
            }
        }
        if (expanded) ToolCallBody(row, onSelection)
    }
}

@Composable
private fun ToolCallBody(row: ConversationRow, onSelection: (Any, Boolean) -> Unit = { _, _ -> }) {
    val colors = ZCodeTheme.colors
    val mono = ZCodeType.monoSm.copy(color = MaterialTheme.colorScheme.onSurface)
    SelectableBlock(onSelection) {
        Column(
            Modifier.padding(start = 12.dp, top = 4.dp, bottom = 4.dp).fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.surface).padding(12.dp),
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
}

@Composable
private fun SubagentRow(row: ConversationRow) {
    SimpleRow(ZIcons.Bot, "${row.json.str("subagentType") ?: Zh.CHAT_TOOL_CALL_AGENT_LABEL}${row.summaryText?.takeIf { it.isNotBlank() }?.let { " · " + firstLine(it) } ?: ""}")
}

@Composable
private fun SimpleRow(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String) {
    Row(Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { }.padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(icon, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtlest, modifier = Modifier.size(14.dp))
        Text(text, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** 时间线标记：压缩、切换模型、目标等，一行居中的弱提示。 */
@Composable
private fun MarkerRow(row: ConversationRow) {
    val marker = row.marker ?: return
    val text = when (marker.str("type")) {
        "compact" -> Zh.CHAT_CONTEXT_COMPACTION_COMPLETED
        "modelChange" -> StringsChat.TIMELINE_MARKER_MODEL_CHANGE.replace("{model}", marker.str("toModel") ?: "")
        "goalSet" -> StringsChat.TIMELINE_MARKER_GOAL.replace("{objective}", marker.str("objective") ?: "")
        "forkCreated" -> StringsChat.TIMELINE_MARKER_FORK_CREATED
        "forkNotice" -> StringsChat.TIMELINE_MARKER_FORK_NOTICE
        "worktreeCreated" -> StringsChat.TIMELINE_MARKER_WORKTREE_CREATED.replace("{path}", marker.str("path") ?: "")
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
        LocalArtStyleSpec.current.progressIndicator(Modifier, ZCodeTheme.colors.foregroundSubtle, 12.dp, 1.5.dp)
        Text(Texts.THINKING, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle)
    }
}

private fun firstLine(text: String?): String = text?.lineSequence()?.firstOrNull()?.trim().orEmpty()

private const val MAX_OUTPUT_CHARS = 20_000
