package com.tangzhuo.zcode.data

import android.util.Log
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonObject
import kotlin.coroutines.coroutineContext

/** 一条会话命令发出去之后的结果。 */
sealed interface CommandOutcome {
    /** 服务端收下了。`noop` 和 `duplicate` 也算：前者表示已经生效，后者表示这条命令之前处理过。 */
    data class Accepted(val ack: JsonObject) : CommandOutcome {
        val status: String get() = ack.str("status") ?: "accepted"
    }

    /** 服务端拒绝了。[message] 可以直接给用户看；[reasonCode] 是稳定的错误码（`guard.*` / `proto.*` 等）。 */
    data class Rejected(val ack: JsonObject, val status: String, val reasonCode: String?, val message: String?) : CommandOutcome {
        val userMessage: String get() = message ?: reasonCode ?: status
    }

    /** 没发出去，或者没拿到裁决（连接断了、服务端出错）。[timedOut] 为 true 表示命令可能已到服务端只是回执超时，不能提示立即重发。 */
    data class Failed(val message: String, val timedOut: Boolean = false) : CommandOutcome
}

/**
 * 一次提交要带上的模型和模式。官方输入框把它们当作「下一次提交的配置」：输入框里切换只改这份意图，
 * 真正发消息时随命令一起发出（已有会话里切换模型还会立刻发一条切换命令）。
 */
data class SubmissionConfig(
    /** `{ providerId, modelId, options: { reasoningLevel } }`；为 null 表示用服务端给这个会话定的默认模型。 */
    val selection: JsonObject?,
    /** build / guarded / yolo。计划模式是独立的开关，不在这里。 */
    val mode: String,
    val planEnabled: Boolean,
) {
    /**
     * 写进命令里的样子。[includePlan] 为 false 时不带计划开关——旧服务端不支持它，
     * 带了会把整条命令拒掉。带上时 true 和 false 都要写明：不写的意思是「保持会话原来的」。
     */
    fun toJson(includePlan: Boolean = true): JsonObject = jsonObj(
        "modelSelection" to selection,
        "mode" to mode,
        "planEnabled" to if (includePlan) planEnabled else null,
    )
}

/**
 * 一个打开的会话：订阅它的数据帧，维护投影，向外发命令。
 * 订阅、缓冲、拼装、断档重同步都在 [TopicFeed] 里；这里负责把逻辑帧应用到 [ConversationReducer] 上。
 */
class ConversationSession(
    val sessionId: String,
    val workspacePath: String,
    /** 这个会话所属的项目；界面查文件候选时要带上它（项目可能有附加目录）。 */
    val projectId: String?,
    private val scope: CoroutineScope,
    private val onActivity: () -> Unit = {},
    /** 等一条命令的回执最多多久（[dispatch]）。测试里调短。 */
    private val commandTimeoutMs: Long = COMMAND_TIMEOUT_MS,
    /** 往前翻一页历史最多等多久（[loadOlder]）。测试里调短。 */
    private val olderPageTimeoutMs: Long = OLDER_PAGE_TIMEOUT_MS,
    /** 警告日志出口；默认已用 runCatching 包住 Log.w，调用处还会再包一层防测试注入的 Log 抛错。 */
    private val logWarn: (String, Throwable?) -> Unit = { message, error ->
        runCatching { if (error != null) Log.w(TAG, message, error) else Log.w(TAG, message) }
    },
) {
    private val reducer = ConversationReducer()
    private var services: ZCodeServices? = null
    private var plan: TopicFeed.Plan? = null

    private val _model = MutableStateFlow<ConversationModel?>(null)

    /** 会话的当前状态；订阅成功之前为 null。 */
    val model: StateFlow<ConversationModel?> = _model.asStateFlow()

    private val _errors = MutableSharedFlow<String>(extraBufferCapacity = 16)

    /** 命令被拒或订阅失败时的提示。 */
    val errors: SharedFlow<String> = _errors.asSharedFlow()

    private val _loadingOlder = MutableStateFlow(false)

    /** 正在加载更早的一页消息。 */
    val loadingOlder: StateFlow<Boolean> = _loadingOlder.asStateFlow()

    private val feed = TopicFeed(TOPIC_PREFIX + sessionId, scope, ::apply, onSubscriptionLost = { resubscribe() })

    /**
     * 正在重建（或者正排着队）。**用布尔标记、不用 Job**：`modelJob = scope.launch { … finally { modelJob = null } }`
     * 这种写法在 `Main.immediate` 上会先同步执行完协程体（第一份不延迟），finally 里已经清成 null，
     * 然后 launch 才返回 Job 把 null 覆盖成「一个已完成的 Job」——闸门从此永远关着，之后每一帧都被丢掉，
     * 界面停在第一份、一直转圈（2026-12-07 用户实测「半分钟一点没动弹」）。
     */
    @Volatile
    private var publishing = false

    /** 这一轮重建期间又有新帧进来了：这一轮结束之后还要再来一轮，不然窗口里最后那几帧会丢。 */
    @Volatile
    private var republish = false

    /** 订阅的状态：订阅失败时界面显示「连接已断开」和重新连接的按钮。 */
    val status: StateFlow<TopicFeed.Status> = feed.status

    /** 连接建立或重建后调用：开始收帧并订阅。 */
    fun start(services: ZCodeServices) {
        this.services = services
        reducer.reset()
        _model.value = null
        val workspace = workspacePath
        val id = sessionId
        val newPlan = TopicFeed.Plan(
            wire = services.conversationFrames(workspace),
            subscribe = { services.subscribeConversation(workspace, id).sub("ack")?.str("subscriptionId").orEmpty() },
            resync = { subscription, base, forceSnapshot -> services.resyncConversation(workspace, subscription, base, forceSnapshot) },
            unsubscribe = { subscription -> services.unsubscribeConversation(workspace, subscription) },
        )
        plan = newPlan
        feed.start(newPlan)
    }

    /** 等到服务端确认订阅。发首条消息之前先等它，命令才不会跑在会话还没就绪的时候。 */
    suspend fun awaitSubscribed() = feed.awaitSubscribed()

    fun close() {
        feed.close(plan)
    }

    /** 订阅断了之后重新订阅。 */
    fun resubscribe() {
        services?.let(::start)
    }

    private fun apply(frame: TopicFrame) {
        val payload = frame.payload
        when (payload.str("kind")) {
            TopicFeed.KIND_SNAPSHOT -> payload.sub("snapshot")?.let(reducer::applySnapshot)

            TopicFeed.KIND_DELTAS -> if (!reducer.applyDeltas(frame.fromSeq, frame.toSeq, payload.objects("deltas"))) {
                // 帧是连续的但增量应用不了（认不出的操作等）：本地状态不再可信，换一份快照重来。
                feed.requestSnapshot("applyFailed")
                return
            }
        }
        publishModel()
    }

    /**
     * 把投影层现在的样子建成模型交给界面。每来一帧就重建整个模型太贵：解锁之后积压的帧一齐涌进来时会有成千上万帧，
     * 那样界面线程要被占住好几秒。所以连着来帧的时候合并重建（最多每 [MODEL_COALESCE_MS] 毫秒一次）；
     * 第一份不等（界面正等着它从转圈里出来）。
     *
     * 规矩只有两条，别改：
     *  1. 闸门是 [publishing]，在 launch **之前**置位、在 finally 里放开——不能被 launch 的返回值覆盖；
     *  2. 窗口里来的帧不丢更新（它们的增量已经进了 reducer），只打一个 [republish] 标记，这一轮结束再补一轮。
     */
    private fun publishModel() {
        if (publishing) {
            republish = true
            return
        }
        publishing = true
        scope.launch {
            try {
                while (true) {
                    republish = false
                    // 第一份不延迟（界面正等着从转圈里出来）；之后每 MODEL_COALESCE_MS 最多重建一次。
                    if (_model.value != null) delay(MODEL_COALESCE_MS)
                    val wasRunning = _model.value?.running
                    val model = reducer.buildModel(sessionId)
                    _model.value = model
                    if (model.running != wasRunning) onActivity()
                    if (!republish) break
                }
            } finally {
                publishing = false
                // 收尾前一刻又来了帧：补一次（这时闸门已经放开，直接调）。
                if (republish) publishModel()
            }
        }
    }

    /**
     * 加载更早的一页消息，插到时间线最前面（上游 conversationRowsRangeV4）。
     * 已经到顶、或者正在加载时返回 false。
     */
    suspend fun loadOlder(): Boolean {
        val services = services ?: return false
        val current = _model.value ?: return false
        if (current.atTop || _loadingOlder.value) return false
        val first = current.rows.firstOrNull()?.rowId ?: return false
        _loadingOlder.value = true
        try {
            val page = try {
                withTimeoutOrNull(olderPageTimeoutMs) {
                    services.conversationRows(workspacePath, sessionId, beforeRowId = first, limit = OLDER_PAGE)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                // RPC 失败 / 连接关闭：静默恢复，复位 loadingOlder；日志桩抛错也不能反杀协程。
                runCatching { logWarn("loadOlder failed: ${error.javaClass.simpleName}", null) }
                return false
            }
            if (page == null) {
                // withTimeoutOrNull 超时返回 null；若其实是外层取消触发的 null，先 ensureActive 原样抛出取消。
                coroutineContext.ensureActive()
                runCatching { logWarn("loadOlder timed out after $olderPageTimeoutMs ms", null) }
                return false
            }
            // 取回来的时候纪元变了（会话被重建过）：手里的行已经不作数，重新要快照。
            if (page.str("atLogEpoch")?.let { it != feed.logEpoch } == true) {
                feed.requestSnapshot("logEpochChanged")
                return false
            }
            val older = page.objects("rows")
            val applied = reducer.prependRows(older, page.bool("hasMore") ?: older.isNotEmpty())
            // prependRows 返回 false（含空快照/删光行后空窗口不匹配）：沿用一次强制快照，不循环重试、不改空窗口 atTop。
            if (applied) _model.value = reducer.buildModel(sessionId) else feed.requestSnapshot("olderRowsMismatch")
            return applied
        } finally {
            _loadingOlder.value = false
        }
    }

    // ── 命令 ────────────────────────────────────────────────────────────────

    /**
     * 发一条会话命令并返回结果。需要带版本号的命令（服务端用它判断这条命令是否已经过期）
     * 在这里带上；行定位命令还要带日志纪元。
     *
     * 等回执有时限：服务端不回（忙不过来、那条请求丢了）的时候不能让调用方一直等——发消息的那条协程一挂起，
     * 「正在提交」就一直是真，发送按钮一直点不动，直到输入框离开屏幕才随协程取消而复位
     * （长任务里偶发的「按了发送没反应，切个页面回来才能发」，2026-12-10 用户反馈）。
     */
    suspend fun dispatch(
        type: String,
        payload: JsonObject,
        baseRevision: Long? = null,
        baseLogEpoch: String? = null,
        targetSessionId: String? = sessionId,
    ): CommandOutcome {
        val services = services ?: return CommandOutcome.Failed(StringsSettings.SERVER_NOT_CONNECTED)
        val envelope = services.envelope(type, payload, targetSessionId, baseRevision, baseLogEpoch)
        val ack = try {
            withTimeoutOrNull(commandTimeoutMs) { services.sendCommand(workspacePath, envelope, projectId) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.w(TAG, "command $type failed", error)
            return CommandOutcome.Failed(error.message ?: StringsSettings.COMMAND_SEND_FAILED)
        }
        if (ack == null) {
            Log.w(TAG, "command $type: no acknowledgement within $commandTimeoutMs ms")
            // 超时不等于没生效：命令可能已经到了服务端，只是回执没回来。所以让用户先看一眼，别直接重发。
            return CommandOutcome.Failed(StringsSettings.COMMAND_NO_ACK.replace("{seconds}", (commandTimeoutMs / 1000).toString()), timedOut = true)
        }
        val status = ack.str("status") ?: "failed"
        return when (status) {
            "accepted", "noop", "duplicate" -> CommandOutcome.Accepted(ack)
            else -> {
                Log.w(TAG, "command $type → $status: ${ack.str("reasonCode")}")
                CommandOutcome.Rejected(ack, status, ack.str("reasonCode"), ack.str("message"))
            }
        }
    }

    private suspend fun sendAndReport(type: String, payload: JsonObject, baseRevision: Long? = null): Boolean =
        when (val outcome = dispatch(type, payload, baseRevision)) {
            is CommandOutcome.Accepted -> true
            is CommandOutcome.Rejected -> fail(outcome.userMessage)
            is CommandOutcome.Failed -> fail(outcome.message)
        }

    private suspend fun fail(message: String): Boolean {
        _errors.emit(message)
        return false
    }

    private fun target(row: ConversationRow) = jsonObj("rowId" to row.rowId, "entityId" to row.entityId)

    /** 行定位命令（编辑、重试、分叉、撤销改动）：带当前版本号和日志纪元。 */
    suspend fun dispatchAtRow(type: String, row: ConversationRow, payload: JsonObject): CommandOutcome {
        val outcome = dispatch(type, payload, baseRevision = model.value?.revision, baseLogEpoch = feed.logEpoch)
        if (outcome is CommandOutcome.Rejected) Log.w(TAG, "$type → ${outcome.reasonCode}: ${outcome.message}")
        return outcome
    }

    /** 发一条消息。附件是已经上传完的引用；模型和模式是这次提交的配置。 */
    suspend fun sendText(
        text: String,
        attachments: List<JsonObject> = emptyList(),
        config: SubmissionConfig? = null,
        includePlan: Boolean = true,
        requestedDelivery: String? = null,
        heldQueueDisposition: String? = null,
        expectedHeldQueueItemIds: List<String>? = null,
    ): CommandOutcome = dispatch(
        "sendText",
        jsonObj(
            "text" to text,
            "attachments" to attachments.takeIf { it.isNotEmpty() },
            "requestedDelivery" to requestedDelivery,
            "heldQueueDisposition" to heldQueueDisposition,
            "expectedHeldQueueItemIds" to expectedHeldQueueItemIds,
            *(config?.toJson(includePlan)?.toList()?.toTypedArray() ?: emptyArray()),
        ),
    )

    /**
     * 消息正文是一条界面自己消费的斜杠命令时走这里（上游 SessionPane 的 dispatchSlashCommand）。
     * 「目标」带着这次提交的模型和模式；「压缩」只用模型；恢复目标是带版本号的命令。
     */
    suspend fun dispatchSlashCommand(
        command: VisibleSlashCommand,
        config: SubmissionConfig?,
        includePlan: Boolean = true,
        heldQueueDisposition: String? = null,
        expectedHeldQueueItemIds: List<String>? = null,
    ): CommandOutcome = when (command) {
        is VisibleSlashCommand.Compact -> dispatch("compact", jsonObj("modelSelection" to config?.selection))

        is VisibleSlashCommand.SendGoal -> dispatch(
            "sendGoalCommand",
            jsonObj(
                "text" to command.objective,
                "displayText" to command.displayText,
                "heldQueueDisposition" to heldQueueDisposition,
                "expectedHeldQueueItemIds" to expectedHeldQueueItemIds,
                *(config?.toJson(includePlan)?.toList()?.toTypedArray() ?: emptyArray()),
            ),
        )

        is VisibleSlashCommand.ResumeGoal -> dispatch("resumeGoal", jsonObj(), baseRevision = model.value?.revision)

        // 光敲了 /goal 没写目标，或者用了界面还不支持的子命令：不发任何东西，由调用方按「已消费」处理。
        is VisibleSlashCommand.EmptyGoal, is VisibleSlashCommand.UnsupportedGoal -> CommandOutcome.Accepted(jsonObj("status" to "noop"))
    }

    /** 停止当前执行。[expectedForegroundExecutionId] 是正在跑的那一轮的 ID：带上它就不会误杀别的客户端刚发起的执行。 */
    suspend fun stop(expectedForegroundExecutionId: String? = null) =
        sendAndReport("stop", jsonObj("expectedForegroundExecutionId" to expectedForegroundExecutionId))

    /** 取消一个后台任务（后台命令、子智能体、工作流）。 */
    suspend fun cancelBackgroundWork(workId: String) = sendAndReport("cancelBackgroundWork", jsonObj("workId" to workId))

    /**
     * 停止一个正在运行的子智能体。两个 ID 都取自 subagents.running[].stopControl。
     * 直接返回 [CommandOutcome]（accepted/noop/duplicate 都映射为 Accepted），不走会往 `_errors` 发「没有的话再发一次」的 sendAndReport：
     * ACK 超时可能命令已生效，由停止按钮协调器按上游口径保留 pending 等权威投影收口，并设有界兜底超时。
     */
    suspend fun stopSubagent(taskId: String, executionId: String): CommandOutcome =
        dispatch("stopSubagent", jsonObj("taskId" to taskId, "executionId" to executionId))

    /** 回答一个待处理的交互：权限审批选某个选项，或回答提问。 */
    suspend fun resolveInteraction(interactionId: String, optionId: String?, freeText: String? = null) = sendAndReport(
        "resolveInteraction",
        jsonObj("interactionId" to interactionId, "answer" to jsonObj("optionId" to optionId, "freeText" to freeText?.takeIf { it.isNotBlank() })),
    )

    /** 提问有多道题时，整份一起提交。 */
    suspend fun resolveInteractionWithContent(interactionId: String, action: String, content: JsonObject) = sendAndReport(
        "resolveInteraction",
        jsonObj("interactionId" to interactionId, "answer" to jsonObj("action" to action, "content" to content)),
    )

    /** 用户开始处理交互后，暂停它的自动应答倒计时。 */
    suspend fun snoozeInteraction(interactionId: String) = sendAndReport("snoozeInteractionAutoResolution", jsonObj("interactionId" to interactionId))

    suspend fun rename(title: String) = sendAndReport("renameSession", jsonObj("title" to title))

    /** 已有会话切换模型或推理强度。这条命令要带当前版本号，版本过期会被拒绝。 */
    suspend fun switchModelConfig(provider: String, model: String, thought: String, baseRevision: Long): CommandOutcome =
        dispatch("switchModelConfig", jsonObj("provider" to provider, "model" to model, "thought" to thought), baseRevision = baseRevision)

    /**
     * 切换运行中追问的投递方式（queue 排队 / guide 引导到下一次工具调用后）。设置里的「交互行为」是用户的事实源，
     * 会话里的值只是同步的结果，所以设置变了、而会话里还不是这个模式时补发这一条。要带当前版本号。
     */
    suspend fun setFollowupMode(mode: String): CommandOutcome =
        dispatch("setFollowupMode", jsonObj("mode" to mode), baseRevision = model.value?.revision)

    /** 编辑一条用户消息并重跑。[workspaceMode]：preserve 只改对话，rewind 同时把那之后改的文件回滚。 */
    suspend fun editUserQuery(row: ConversationRow, newText: String, attachments: List<JsonObject>, config: SubmissionConfig?, workspaceMode: String) =
        dispatchAtRow(
            "editUserQuery",
            row,
            jsonObj(
                "target" to target(row),
                "newText" to newText,
                "attachments" to attachments.takeIf { it.isNotEmpty() },
                "workspaceMode" to workspaceMode,
                *(config?.toJson()?.toList()?.toTypedArray() ?: emptyArray()),
            ),
        )

    /** 重试某一轮。 */
    suspend fun retryTurn(row: ConversationRow) = dispatchAtRow("retryTurn", row, jsonObj("target" to target(row)))

    /** 从一条助手消息分叉出新任务。 */
    suspend fun forkAssistant(row: ConversationRow) = dispatchAtRow("forkAssistant", row, jsonObj("target" to target(row)))

    /** 撤销某一轮的文件改动。 */
    suspend fun applyFileRewind(row: ConversationRow) = dispatchAtRow("applyFileRewind", row, jsonObj("target" to target(row)))

    /** 暂停 / 恢复目标循环。 */
    suspend fun pauseGoal() = dispatch("pauseGoal", jsonObj(), baseRevision = model.value?.revision)
    suspend fun resumeGoal() = dispatch("resumeGoal", jsonObj(), baseRevision = model.value?.revision)

    // ── 队列（上游 ConversationQueuePanel 和 SessionPane 里的对应处理）────────

    /** 立即发送一条排队消息。 */
    suspend fun sendQueuedNow(queueItemId: String, config: SubmissionConfig?) =
        dispatch("sendQueuedNow", jsonObj("queueItemId" to queueItemId, "modelSelection" to config?.selection), baseRevision = model.value?.revision)

    suspend fun deleteQueueItem(queueItemId: String) =
        dispatch("deleteQueueItem", jsonObj("queueItemId" to queueItemId), baseRevision = model.value?.revision)

    /** 把一条排队消息挪到另一条前面；[beforeQueueItemId] 为空表示挪到队尾。 */
    suspend fun reorderQueueItem(queueItemId: String, beforeQueueItemId: String?) =
        dispatch("reorderQueueItem", jsonObj("queueItemId" to queueItemId, "beforeQueueItemId" to beforeQueueItemId), baseRevision = model.value?.revision)

    /** 队列自动发送的开关。停止之后队列是暂停的，要恢复就打开它。 */
    suspend fun setAutoDrain(autoDrain: Boolean) =
        dispatch("setAutoDrain", jsonObj("autoDrain" to autoDrain), baseRevision = model.value?.revision)

    /** 编辑排队消息之前先加锁，别的客户端就改不了它。 */
    suspend fun lockQueueItemEdit(queueItemId: String, editorId: String) =
        dispatch("lockQueueItemEdit", jsonObj("queueItemId" to queueItemId, "editorId" to editorId))

    /** 放开编辑锁（取消编辑，或者替别的客户端解锁）。 */
    suspend fun releaseQueueItemEdit(queueItemId: String) = dispatch("releaseQueueItemEdit", jsonObj("queueItemId" to queueItemId))

    /** 原地保存排队消息的修改。带上 editorId 时服务端顺带放开编辑锁。 */
    suspend fun editQueueItem(queueItemId: String, newText: String, editorId: String, attachments: List<JsonObject>, config: SubmissionConfig?, includePlan: Boolean) =
        dispatch(
            "editQueueItem",
            jsonObj(
                "queueItemId" to queueItemId,
                "newText" to newText,
                "editorId" to editorId,
                "attachments" to attachments.takeIf { it.isNotEmpty() },
                *(config?.toJson(includePlan)?.toList()?.toTypedArray() ?: emptyArray()),
            ),
        )

    companion object {
        private const val TAG = "ConversationSession"
        const val TOPIC_PREFIX = "conversation/"

        /** 往前加载历史时一页取多少行（协议上限 200）。 */
        const val OLDER_PAGE = 60

        /** 往前翻一页历史最多等 15 秒；超时返回 false 并复位 loadingOlder。 */
        const val OLDER_PAGE_TIMEOUT_MS = 15_000L

        /**
         * 连着来帧的时候，两次重建模型之间至少隔这么久。50ms 是 20fps：流式输出看起来仍然是连着走的，
         * 重建次数只有每帧一次的 1/2~1/5（buildModel 要重建所有行的包装对象，长会话里一次十几毫秒）。
         */
        const val MODEL_COALESCE_MS = 50L

        /**
         * 等一条命令的回执最多多久。和「等订阅就绪」的上限一样（AppStore 的 SUBSCRIBE_TIMEOUT）：平时回执是毫秒级的，
         * 智能体忙着跑工具时会慢一些；过了这个时间界面按「没发出去」处理并说明原因，不让用户干等。
         */
        const val COMMAND_TIMEOUT_MS = 15_000L
    }
}
