package com.tangzhuo.zcode.ui.conversation

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.AppStore
import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.data.AttachmentUploader
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.settings.SettingsSection
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZSizes
import com.tangzhuo.zcode.ui.composer.AttachmentMetadata
import com.tangzhuo.zcode.ui.composer.EditTarget
import com.tangzhuo.zcode.ui.composer.cancelEdit
import com.tangzhuo.zcode.ui.composer.finishEdit
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.composer.ComposerStore
import com.tangzhuo.zcode.ui.composer.FileSearch
import com.tangzhuo.zcode.ui.composer.MentionCategory
import com.tangzhuo.zcode.ui.composer.MentionNode
import com.tangzhuo.zcode.ui.composer.MentionPanel
import com.tangzhuo.zcode.ui.composer.PanelNavigation
import com.tangzhuo.zcode.ui.composer.PromptTrigger
import com.tangzhuo.zcode.ui.composer.buildPlusPanel
import com.tangzhuo.zcode.ui.composer.buildSlashPanel
import com.tangzhuo.zcode.ui.composer.buildTriggerPanel
import com.tangzhuo.zcode.ui.composer.mentionColor
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeColors
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.rememberSketchShape
import com.tangzhuo.zcode.ui.theme.sketchBorder
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.launch
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Checkbox
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.SubmissionConfig
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.pathStr
import com.tangzhuo.zcode.data.pathStrings
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZRadiusMd
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.composer.editBarText
import com.tangzhuo.zcode.ui.composer.toMentionItem

/** 当前生效的选择。 */
private data class Choice(val providerId: String?, val modelId: String?, val thought: String?, val mode: String, val planEnabled: Boolean)

/**
 * 消息输入区，照 ZCode 桌面版的 Composer（上游 ChatPromptEditor + ConversationComposer）：
 *
 *  - 附件条在最上面（有附件时）；
 *  - 多行输入框，正文里的提及显示成带颜色的标签；
 *  - 下面一条工具条：左边是「+」、模型、推理强度、模式，右边是发送（运行中且没有草稿时是停止）。
 *
 * 「+」号菜单和 `/` `@` `$` `#` 的面板开在输入框上方。发送时只带上已经上传完的附件；
 * 没发出去（被拒、要先选队列怎么处理）时草稿原样保留。
 */
@Composable
fun Composer(model: AppModel, modifier: Modifier = Modifier, onOpenWhiteboard: () -> Unit = {}) {
    val store = model.store
    val catalog = model.catalog
    val view by store.view.collectAsStateWithLifecycle()
    val session by store.session.collectAsStateWithLifecycle()
    val ready by store.ready.collectAsStateWithLifecycle()
    val submitting by store.submitting.collectAsStateWithLifecycle()
    val tasks by store.tasks.collectAsStateWithLifecycle()
    val projects by store.projects.collectAsStateWithLifecycle()
    val config by store.config.collectAsStateWithLifecycle()
    val modelView by store.modelView.collectAsStateWithLifecycle()
    val slashCommands by store.slashCommands.collectAsStateWithLifecycle()
    val skills by catalog.skills.collectAsStateWithLifecycle()
    val plugins by catalog.plugins.collectAsStateWithLifecycle()
    val subagents by catalog.subagents.collectAsStateWithLifecycle()
    val yoloAcknowledged by model.yoloAcknowledged.collectAsStateWithLifecycle()
    val conversation = session?.model?.collectAsStateWithLifecycle()?.value
    val isTask = view is AppStore.View.Task

    // 每个输入框（新建任务页一份、每个任务一份）有自己的草稿和附件。
    val scopeKey = (view as? AppStore.View.Task)?.sessionId ?: ComposerStore.DRAFT
    val composer = remember(scopeKey) { model.composers.scope(scopeKey) }
    val draft = composer.draft
    val attachments = composer.attachments
    val workspacePath = session?.workspacePath ?: store.newTaskTarget.value.workspacePath
    val projectId = session?.projectId ?: store.newTaskTarget.value.projectId
    val sessionId = session?.sessionId

    // 附件挂在会话上上传：会话建好了或者换了会话，通知附件这一层。
    LaunchedEffect(session, ready) {
        attachments.attach(session?.workspacePath, sessionId, if (ready) store.activeServices?.let { AttachmentUploader(it) } else null)
    }

    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val focus = remember { FocusRequester() }

    var plusOpen by rememberSaveable { mutableStateOf(false) }

    // 队列里停着消息时要用户先选「清空还是保留」；这里存着当时队列里的消息 ID。
    var queueChoice by remember { mutableStateOf<List<String>?>(null) }

    val token = draft.token
    val trigger = token?.trigger
    val query = token?.query.orEmpty()

    BackHandler(enabled = plusOpen) { plusOpen = false }
    // 菜单开着的时候用户又在输入：插入位置已经不是当时选的那里了，关掉菜单。
    LaunchedEffect(draft.value.text) { if (plusOpen) plusOpen = false }

    // 面板打开时才去查目录；每开一次重新查一遍。
    LaunchedEffect(trigger, plusOpen, workspacePath, sessionId) {
        if (trigger == PromptTrigger.Slash || trigger == PromptTrigger.Skill || plusOpen) catalog.loadSkills(workspacePath, sessionId)
        if (trigger == PromptTrigger.Slash) catalog.loadSubagents(workspacePath)
        if (trigger == PromptTrigger.Mention || plusOpen) catalog.loadPlugins(workspacePath, sessionId)
    }

    var files by remember { mutableStateOf(FileSearch()) }
    val needFiles = trigger == PromptTrigger.Mention || (plusOpen && trigger == null)
    LaunchedEffect(needFiles, query, workspacePath, sessionId, projectId) {
        if (!needFiles) return@LaunchedEffect
        files = files.copy(loading = true, error = null)
        try {
            // 没有查询词时只预览一批；输入了查询词再收窄。
            files = FileSearch(catalog.searchFiles(workspacePath, sessionId, projectId, query, if (query.isBlank()) MENTION_FILES_PREVIEW else MENTION_FILES_PER_GROUP))
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            files = FileSearch(error = error.message ?: StringsChat.MENTION_FILE_SEARCH_FAILED)
        }
    }

    var conflict by remember { mutableStateOf<JsonObject?>(null) }
    // 编辑成功之后要问一句的：别的排队项用的是不同的模型或模式（见 QueueConfigApply）。
    var queueApplyPlan by remember { mutableStateOf<QueueConfigApplyPlan?>(null) }

    /**
     * 提交对一条消息的编辑（上游 submitComposerEdit）。排队消息原地保存，不带版本号；
     * 已发出的用户消息用编辑重跑命令，对话从那里分出一支。[rewindFiles] 为 true 时顺带把那之后改的文件回滚。
     */
    fun submitEdit(target: EditTarget, text: String, refs: List<JsonObject>, rewindFiles: Boolean = false) {
        val open = session ?: return
        val configNow = config
        val includePlan = store.supportsIndependentPlan
        scope.launch {
            val outcome = when (target) {
                is EditTarget.QueueItem -> {
                    val item = open.model.value?.queueItems?.firstOrNull { it.str("queueItemId") == target.queueItemId }
                    if (item == null) {
                        finishEdit(model, scopeKey)
                        model.store.notify(Notice.Message(Zh.CHAT_COMPOSER_EDIT_INVALID_QUEUE_ITEM_REMOVED))
                        return@launch
                    }
                    // 目标消息和普通消息不能互改。
                    val wasGoal = item.str("kind") == "sendGoalCommand"
                    val nowGoal = text.startsWith("/goal") || text.startsWith("/target")
                    if (wasGoal != nowGoal) {
                        model.store.notify(Notice.Message(if (wasGoal) Zh.CHAT_COMPOSER_EDIT_KIND_MISMATCH_GOAL else Zh.CHAT_COMPOSER_EDIT_KIND_MISMATCH_TEXT))
                        return@launch
                    }
                    open.editQueueItem(target.queueItemId, text, target.editorId, refs, configNow, includePlan)
                }

                is EditTarget.UserQuery -> {
                    val row = open.model.value?.rows?.firstOrNull { it.rowId == target.rowId }
                    if (row == null) {
                        finishEdit(model, scopeKey)
                        return@launch
                    }
                    open.editUserQuery(row, text, refs, configNow, if (rewindFiles) "rewind" else "preserve")
                }
            }
            val lockLost = outcome is com.tangzhuo.zcode.data.CommandOutcome.Rejected && target is EditTarget.QueueItem && outcome.reasonCode == "guard.queueEditLockLost"
            when {
                outcome is com.tangzhuo.zcode.data.CommandOutcome.Accepted || lockLost -> {
                    finishEdit(model, scopeKey)
                    draft.clear()
                    attachments.clear()
                    // 别的排队项是用不同的模型或模式排进去的：问一句要不要也改过来（上游 promptApplyEditConfigToQueue）。
                    queueApplyPlan = planQueueConfigApply(open.model.value?.queuedItems.orEmpty(), configNow.selection, configNow.mode, (target as? EditTarget.QueueItem)?.queueItemId)
                }

                // 连同文件一起重置时文件有冲突：让用户选只重置对话，还是取消。
                outcome is com.tangzhuo.zcode.data.CommandOutcome.Rejected && target is EditTarget.UserQuery &&
                    outcome.ack.sub("result")?.str("disposition") == "blocked" -> outcome.ack.sub("result")?.sub("preview")?.let { conflict = it }

                else -> model.store.notify(Notice.Message(Zh.CHAT_COMPOSER_EDIT_SAVE_FAILED))
            }
        }
    }

    // 编辑目标失效的提示：这条用户消息已经不是最后一条了，发送会作为新消息。
    // 存下来的是界面文案：切了语言要按新语言重取一次，所以 key 里带上 AppLanguage.current。
    LaunchedEffect(conversation?.rows, composer.editing, AppLanguage.current) {
        val target = composer.editing as? EditTarget.UserQuery ?: return@LaunchedEffect
        val lastUser = conversation?.rows?.lastOrNull { it.kind == "userInput" }
        if (lastUser != null && lastUser.rowId != target.rowId) composer.editInvalid = Zh.CHAT_COMPOSER_EDIT_INVALID_NOT_LATEST
    }

    // 进入编辑时把焦点放回输入框。
    LaunchedEffect(composer.editing) { if (composer.editing != null) focus.requestFocus() }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris: List<Uri> ->
        for (uri in uris) scope.launch {
            readAttachment(context, uri)
                .onSuccess { attachment ->
                    if (!attachments.add(attachment)) {
                        store.notify(Notice.Message(Texts.ATTACHMENTS_MAX.replace("{count}", AttachmentMetadata.MAX_ATTACHMENTS.toString())))
                    }
                }
                .onFailure { store.notify(Notice.Message(attachmentReadError(it))) }
        }
    }

    val skillsFor = catalog.skillsFor(workspacePath, sessionId)
    val pluginsFor = catalog.pluginsFor(workspacePath, sessionId)
    val subagentsFor = catalog.subagentsFor(workspacePath)
    val commands = slashCommands[workspacePath].orEmpty()
    // 面板里的标题、空态、来源标签都是界面文案：切了语言整个重建，所以 key 里带上 AppLanguage.current。
    val panel = remember(token, plusOpen, skills, plugins, subagents, files, tasks, projects, workspacePath, isTask, draft.isEmpty, commands, AppLanguage.current) {
        when {
            plusOpen -> buildPlusPanel(
                emptyDraft = draft.isEmpty, isDraft = !isTask, commands = commands, plugins = pluginsFor, files = files, tasks = tasks, workspacePath = workspacePath,
                onAttach = {
                    plusOpen = false
                    picker.launch(arrayOf("*/*"))
                },
                onWhiteboard = {
                    plusOpen = false
                    onOpenWhiteboard()
                },
                insert = { item ->
                    plusOpen = false
                    draft.insertMention(item)
                },
            )

            token != null && trigger == PromptTrigger.Slash ->
                buildSlashPanel(query, commands, skillsFor, subagentsFor) { draft.replaceToken(it.toMentionItem()) }

            token != null && trigger != null ->
                buildTriggerPanel(trigger, query, pluginsFor, skillsFor, files, tasks, projects, workspacePath) { draft.replaceToken(it) }

            else -> null
        }
    }

    val signature = if (plusOpen) "+" else token?.active?.signature.orEmpty()
    var selected by remember(signature) { mutableIntStateOf(0) }
    LaunchedEffect(panel, query) {
        val open = panel ?: return@LaunchedEffect
        selected = if (open.isSlash) open.initialSelection(query) else PanelNavigation.coerce(selected, open.entries)
    }

    fun choose(index: Int): Boolean {
        val entry = panel?.entries?.getOrNull(index) ?: return false
        if (entry.disabled) return false
        entry.choose()
        focus.requestFocus()
        return true
    }

    fun closePanel() {
        if (plusOpen) plusOpen = false else draft.dismissToken()
    }

    fun submit(heldQueueDisposition: String? = null, expectedQueueIds: List<String>? = null, requestedDelivery: String? = null) {
        if (!ready || submitting) return
        val text = draft.markdown.trim()
        val refs = attachments.readyRefs()
        if (text.isEmpty() && refs.isEmpty()) return
        if (attachments.unready.isNotEmpty()) return
        // 正在编辑一条消息：发的不是新消息，是那条消息的修改。目标已经失效的，退回普通发送。
        composer.editing?.let { if (composer.editInvalid != null) finishEdit(model, scopeKey) }
        composer.editing?.let { submitEdit(it, text, refs); return }
        val attachmentCount = attachments.items.size
        store.launchSubmit(AppStore.Submission(text, refs, requestedDelivery, heldQueueDisposition, expectedQueueIds)) { result ->
            when (result) {
                AppStore.SubmitResult.Sent ->
                    // 等回执的这段时间里用户没有再改草稿，才清空。
                    if (draft.markdown.trim() == text && attachments.items.size == attachmentCount) {
                        draft.clear()
                        attachments.clear()
                    }

                AppStore.SubmitResult.NeedsQueueChoice -> queueChoice = session?.model?.value?.queuedItems?.mapNotNull { it.str("queueItemId") }.orEmpty()

                // 没发出去（连接断了、会话没就绪、服务端拒了、等不到确认）：草稿还在输入框里，这里必须把原因告诉用户。
                // 以前这里什么都不做，用户看到的只是「按了发送没反应」。
                is AppStore.SubmitResult.Blocked -> result.notice?.let { model.store.notify(it) }
            }
        }
    }

    val running = conversation?.running == true
    val hasDraft = !draft.isEmpty || attachments.items.isNotEmpty()
    val hasHistory = conversation?.rows?.isNotEmpty() == true
    val canSend = ready && !submitting && hasDraft && attachments.unready.isEmpty() && config.selection != null &&
        (!isTask || conversation?.inputRouting != "reject")
    val showStop = conversation?.canStop == true && !hasDraft

    // 上游只在新建任务的页面上做这个检查（useDraftModelReadinessGate）。
    val noModel = ready && modelView != null && !store.hasUsableModel && !isTask

    // 两侧留 8dp（上游输入区的 px-2）。
    Column(modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp)) {
        if (noModel) {
            NoModelBanner(Modifier.padding(bottom = 8.dp), onConfigure = { model.openSettings(SettingsSection.ModelProvider) })
        }
        panel?.let { open ->
            // 候选面板排在输入框卡片之后量：高度不够时它先让位（最多到 0），输入框卡片始终完整。
            Box(Modifier.weight(1f, fill = false)) {
                MentionPanel(
                    rows = open.rows,
                    selectedIndex = selected,
                    hasActiveQuery = open.hasActiveQuery,
                    emptyText = open.emptyText,
                    description = open.description,
                    onSelect = { choose(it) },
                    modifier = Modifier.fillMaxWidth().padding(bottom = 4.dp),
                )
            }
        }

        // 形状和描边由当前 ArtStyleSpec 分发：涂鸦是手画卡片（主笔加补笔），国风是干净切角、一笔墨线。
        val shape = rememberSketchShape(ZSizes.radius2xl, seed = 4, wobble = 1.dp)
        val doodle = DoodleTheme.colors
        Column(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(ZCodeTheme.colors.card)
                .sketchBorder(shape, doodle.ink, width = 1.4.dp, echo = doodle.inkEcho, seed = 4),
        ) {
            // 新建任务的页面上，卡片顶上多一行项目选择（上游草稿态的 contextHeader，四周内边距 6）。
            if (!isTask) DraftProjectMenu(model, projectId, Modifier.padding(start = 6.dp, end = 6.dp, top = 6.dp))
            Column(Modifier.padding(8.dp)) {
                composer.editing?.let { target ->
                    EditBar(
                        text = composer.editBarText(),
                        canResetFiles = target is EditTarget.UserQuery && composer.editInvalid == null,
                        resetEnabled = !submitting && attachments.unready.isEmpty(),
                        onReset = { submitEdit(target, draft.markdown.trim(), attachments.readyRefs(), rewindFiles = true) },
                        onCancel = { cancelEdit(model, scopeKey, session) },
                    )
                }
                AttachmentRow(attachments.items, onRemove = attachments::remove, onRetry = attachments::retry)
                BasicTextField(
                    value = draft.value,
                    onValueChange = { if (!plusOpen) draft.onValueChange(it) },
                    textStyle = ZCodeType.body.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Default),
                    visualTransformation = mentionStyling(draft.nodes),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 40.dp, max = 200.dp)
                        .focusRequester(focus)
                        .onKeyEvent { event ->
                            if (event.type != KeyEventType.KeyDown) {
                                false
                            } else {
                                val open = panel
                                when (event.key) {
                                    // 回车只用来选中面板里的候选。平时回车就是换行，发送用按钮（用户 2026-12-04 定）：
                                    // 安卓的输入法会先把回车键截走、直接往输入框里提交换行，应用这边收不到，不能靠回车发送。
                                    Key.Enter, Key.NumPadEnter -> open != null && open.entries.isNotEmpty() && !event.isShiftPressed && choose(selected)

                                    Key.Tab -> open != null && choose(selected)
                                    Key.DirectionUp -> open != null && open.entries.isNotEmpty() && run { selected = PanelNavigation.next(selected, -1, open.entries, wrap = !open.isSlash); true }
                                    Key.DirectionDown -> open != null && open.entries.isNotEmpty() && run { selected = PanelNavigation.next(selected, 1, open.entries, wrap = !open.isSlash); true }
                                    Key.Escape -> open != null && run { closePanel(); true }
                                    Key.Spacebar -> plusOpen && choose(selected)
                                    else -> false
                                }
                            }
                        },
                    decorationBox = { inner ->
                        Box(Modifier.padding(horizontal = 8.dp, vertical = 10.dp)) {
                            if (draft.isEmpty) Text(placeholder(hasHistory, running), style = ZCodeType.body, color = ZCodeTheme.colors.foregroundSubtlest)
                            inner()
                        }
                    },
                )
                // 工作区里有没审核过的钩子时，输入框上方出一条提示（待审核数在会话快照的 workspaceHookAdmission 里）。
                conversation?.let { current ->
                    (current.rawState["workspaceHookAdmission"] as? JsonObject)?.let { WorkspaceHookPendingBanner(model, current.sessionId, it) }
                }
                ComposerToolbar(
                    model = model,
                    config = config,
                    modelView = modelView,
                    usage = conversation?.rawState?.sub("usage"),
                    showStop = showStop,
                    yoloAcknowledged = yoloAcknowledged,
                    leading = {
                        ZIconButton(ZIcons.Plus, onClick = {
                            // 再点一下「+」收起菜单。菜单是嵌在输入框上方的，不用透明的弹层去接「点外面关闭」：
                            // 那种弹层会把菜单自己也盖住，点哪一行都只是把菜单关掉。返回键由下面的 BackHandler 接。
                            if (plusOpen) {
                                plusOpen = false
                            } else {
                                draft.anchor()
                                plusOpen = true
                            }
                        }, selected = plusOpen)
                    },
                    trailing = {
                        if (showStop) {
                            CircleButton(ZIcons.Square, ZCodeTheme.colors.tag, MaterialTheme.colorScheme.onSurface, Texts.STOP) {
                                scope.launch { session?.stop(conversation.foregroundExecutionId) }
                            }
                        }
                        // 主色底上的字跟随已解析主题的 onPrimary：涂鸦是原来的黑/白反色，国风是 onCinnabar。
                        val sendTint = if (canSend) MaterialTheme.colorScheme.onPrimary else ZCodeTheme.colors.foregroundSubtlest
                        CircleButton(
                            ZIcons.ArrowUp,
                            if (canSend) ZCodeTheme.colors.brand else ZCodeTheme.colors.tag,
                            sendTint,
                            if (running && hasDraft) Texts.ENQUEUE else Texts.SEND,
                            canSend,
                        ) { submit() }
                    },
                )
            }
        }
    }

    queueApplyPlan?.let { plan ->
        // 「应用到排队消息？」：确认就把这些排队项的模型 / 模式改过来；「仅本条」什么都不发。
        ZDialog(onDismissRequest = { queueApplyPlan = null }, title = Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_TITLE) {
            Text(queueApplyDescription(plan), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_CANCEL, outline = true, onClick = { queueApplyPlan = null })
                ZButton(Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_CONFIRM, onClick = {
                    queueApplyPlan = null
                    val open = session ?: return@ZButton
                    scope.launch {
                        val outcome = open.dispatch("applyQueueItemsConfig", jsonObj("queueItemIds" to plan.queueItemIds, "modelSelection" to plan.modelSelection, "mode" to plan.mode))
                        if (outcome !is com.tangzhuo.zcode.data.CommandOutcome.Accepted) model.store.notify(Notice.Message(Zh.CHAT_COMPOSER_EDIT_APPLY_QUEUE_FAILED))
                    }
                })
            }
        }
    }
    conflict?.let { preview ->
        ZDialog(onDismissRequest = { conflict = null }, title = Zh.CHAT_EDIT_WORKSPACE_CONFLICT_TITLE) {
            Text(Zh.CHAT_EDIT_WORKSPACE_CONFLICT_DESCRIPTION, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
            RewindPreviewList(preview)
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Zh.COMMON_CANCEL, onClick = { conflict = null })
                ZButton(
                    Zh.CHAT_EDIT_WORKSPACE_CONFLICT_CONVERSATION_ONLY,
                    primary = true,
                    onClick = {
                        conflict = null
                        composer.editing?.let { submitEdit(it, draft.markdown.trim(), attachments.readyRefs()) }
                    },
                )
            }
        }
    }

    queueChoice?.let { queueIds ->
        ZDialog(onDismissRequest = { queueChoice = null }, title = Texts.QUEUE_CONFIRM_TITLE) {
            Text(Texts.QUEUE_CONFIRM_DESCRIPTION.replace("{count}", queueIds.size.toString()), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Texts.CANCEL, onClick = { queueChoice = null })
                ZButton(Texts.QUEUE_CONFIRM_CLEAR, onClick = {
                    queueChoice = null
                    submit(heldQueueDisposition = "clearQueueAndSend", expectedQueueIds = queueIds)
                })
                ZButton(
                    Texts.QUEUE_CONFIRM_KEEP,
                    primary = true,
                    onClick = {
                        queueChoice = null
                        submit(heldQueueDisposition = "keepQueueAndSend", expectedQueueIds = queueIds)
                    },
                )
            }
        }
    }
}

private const val MENTION_FILES_PREVIEW = 10
private const val MENTION_FILES_PER_GROUP = 3

/** 占位文字按状态换（上游 lib/chatPlaceholder.ts）：运行中、还没有消息、已有消息三种。 */
private fun placeholder(hasHistory: Boolean, running: Boolean): String = when {
    running -> Texts.PLACEHOLDER_QUEUE
    !hasHistory -> Texts.PLACEHOLDER_NEW_TASK
    else -> Texts.PLACEHOLDER_FOLLOW_UP
}

private fun attachmentReadError(error: Throwable): String = when (error) {
    is AttachmentUploader.TooLargeException -> Texts.ATTACHMENT_TOO_LARGE.replace("{sizeMb}", (AttachmentUploader.MAX_BYTES / (1024 * 1024)).toString())
    else -> Texts.ATTACHMENT_READ_FAILED.replace("{message}", error.message ?: "unknown")
}

/** 输入框顶上的编辑条：在编辑什么、「对话 + 文件重置」、取消。 */
@Composable
private fun EditBar(text: String, canResetFiles: Boolean, resetEnabled: Boolean, onReset: () -> Unit, onCancel: () -> Unit) {
    val material = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 4.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(ZIcons.Pencil, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(14.dp))
        Text(text, style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 6.dp))
        if (canResetFiles) ZButton(Zh.CHAT_EDIT_RESET_CONVERSATION_AND_FILES, enabled = resetEnabled, onClick = onReset)
        ZButton(Zh.COMMON_CANCEL, onClick = onCancel)
    }
}

/** 没有任何可用模型时的横幅：说明原因，给一个去配置的按钮。 */
@Composable
private fun NoModelBanner(modifier: Modifier = Modifier, onConfigure: () -> Unit) {
    val colors = ZCodeTheme.colors
    Row(
        modifier.fillMaxWidth().clip(rememberArtStyleShape(ZSizes.radiusXl, RoundedCornerShape(ZSizes.radiusXl))).background(colors.destructiveSurface).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(Texts.NOTICE_NO_MODEL, style = ZCodeType.uiBase, color = colors.destructiveSurfaceForeground, modifier = Modifier.weight(1f))
        ZButton(Texts.NOTICE_CONFIGURE, onClick = onConfigure, modifier = Modifier.padding(start = 12.dp))
    }
}

@Composable
private fun CircleButton(icon: ImageVector, background: Color, tint: Color, description: String, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        Modifier.size(32.dp).clip(rememberArtStyleShape(12.dp, CircleShape)).background(background).zClickable(enabled = enabled, shape = rememberArtStyleShape(12.dp, CircleShape), onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = description, tint = tint, modifier = Modifier.size(16.dp))
    }
}

/** 正文里的提及：按类别着色、中等字重；命令标签每个词的首字母大写显示（上游的 capitalize 样式）。 */
private class MentionTextStyling(private val nodes: List<MentionNode>, private val colors: ZCodeColors) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        if (nodes.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
        val source = text.text
        val shown = StringBuilder(source.length)
        for (index in source.indices) {
            val command = nodes.any { index in it && it.item.category == MentionCategory.Commands }
            val char = source[index]
            shown.append(if (command && (index == 0 || source[index - 1] == ' ')) char.uppercaseChar() else char)
        }
        val builder = AnnotatedString.Builder().apply { append(shown.toString()) }
        for (node in nodes) {
            builder.addStyle(SpanStyle(color = mentionColor(node.item.category, colors), fontWeight = FontWeight.Medium), node.start, node.end)
        }
        return TransformedText(builder.toAnnotatedString(), OffsetMapping.Identity)
    }
}

@Composable
private fun mentionStyling(nodes: List<MentionNode>): VisualTransformation {
    val colors = ZCodeTheme.colors
    return remember(nodes, colors) { MentionTextStyling(nodes, colors) }
}

