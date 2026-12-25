package com.tangzhuo.zcode.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 一个会话的投影：服务端是事实源，先给一份完整快照，之后只给增量；这里把增量重放到快照上，
 * 得到界面要画的当前状态。规则见 `docs/协议/01-会话与任务协议.md` §5.5.3。
 *
 * 增量有这几种：
 *  - `row.appended`        追加一行
 *  - `row.upserted`        整行替换（行不在已加载的窗口里则忽略）
 *  - `row.removed`         从某一行情截断（编辑 / 重试）
 *  - `row.delta`           给某一行的某个字段追加文本（流式输出）
 *  - `state.updated`       顶层状态补丁：按顶层键整体替换，不做深合并
 *  - 工作流、插件界面通知  只在协商了对应能力时才会下发，这里忽略
 * 行按 rowId 升序排列，就是对话的时间线。
 */
class ConversationReducer {
    private val rows = HashMap<Long, JsonObject>()
    private val state = HashMap<String, JsonElement>()

    /** 已应用到的序号，等于上一帧的 toSeq；-1 表示还没有快照。 */
    var seq: Long = -1
        private set
    var logEpoch: String = ""
        private set

    val hasSnapshot: Boolean get() = seq >= 0

    /** 整个会话的第一行（快照给的）；本地窗口的第一行等于它就说明到顶了。 */
    private var firstRowId: Long? = null

    /** 已经加载到会话的最开头，再往前没有更早的消息了。 */
    var atTop: Boolean = false
        private set

    /** 丢掉本地状态（重新订阅之前）。 */
    fun reset() {
        rows.clear()
        state.clear()
        seq = -1
        logEpoch = ""
        firstRowId = null
        atTop = false
    }

    fun applySnapshot(snapshot: JsonObject) {
        rows.clear()
        state.clear()
        seq = snapshot.long("seq") ?: 0
        logEpoch = snapshot.str("logEpoch") ?: ""
        val window = snapshot.sub("rows")
        window?.objects("window")?.forEach { row -> row.long("rowId")?.let { rows[it] = row } }
        firstRowId = window?.long("firstRowId")
        atTop = atTop(window)
        snapshot.forEach { (key, value) -> if (key != "rows") state[key] = value }
    }

    /** 窗口是空的，或者窗口的第一行就是整个会话的第一行：到顶了。 */
    private fun atTop(window: JsonObject?): Boolean {
        if (rows.isEmpty()) return true
        val first = firstRowId ?: return true
        return rows.keys.min() == first
    }

    /**
     * 往前插一页更早的行（上游 conversationRowsRangeV4 的结果）。[hasMore] 表示这一页之前还有没有。
     * 新行必须都比现在已加载的第一行更早；对不上就返回 false（纪元可能变了），调用方去重新要快照。
     */
    fun prependRows(older: List<JsonObject>, hasMore: Boolean): Boolean {
        if (!hasSnapshot) return false
        val loaded = rows.keys.minOrNull() ?: return false
        for (row in older) {
            val id = row.long("rowId") ?: return false
            if (id >= loaded) return false
        }
        older.forEach { row -> row.long("rowId")?.let { rows[it] = row } }
        if (!hasMore) atTop = true
        return true
    }

    /**
     * 应用一批增量。帧必须按序号连续应用：本帧的 fromSeq 要等于本地的 seq。
     * 出现断档或认不出的增量时返回 false，调用方应向服务端重新要一份快照。
     */
    fun applyDeltas(fromSeq: Long, toSeq: Long, deltas: List<JsonObject>): Boolean {
        if (!hasSnapshot || fromSeq != seq) return false
        for (delta in deltas) {
            val row = delta.sub("row")
            when (delta.str("op")) {
                OP_ROW_APPENDED -> row?.long("rowId")?.let { rows[it] = row }

                OP_ROW_UPSERTED -> row?.long("rowId")?.let { if (rows.containsKey(it)) rows[it] = row }

                OP_ROW_REMOVED -> {
                    val fromRowId = delta.long("fromRowId") ?: return false
                    rows.keys.retainAll { it < fromRowId }
                    if (rows.isEmpty()) atTop = true
                }

                OP_ROW_DELTA -> if (!applyTextDelta(delta)) return false

                OP_STATE_UPDATED -> delta.sub("patch")?.forEach { (key, value) -> state[key] = value }

                // 状态里还没有 workflowRuns、这次的更新又不够完整时保持「没有这个键」。
                OP_WORKFLOW_RUN_UPDATED -> applyWorkflowRunUpdated(state["workflowRuns"], delta)?.let { state["workflowRuns"] = it }
                OP_WORKFLOW_RUN_REMOVED -> applyWorkflowRunRemoved(state["workflowRuns"], delta)?.let { state["workflowRuns"] = it }

                OP_PLUGIN_UI_RESOURCE_UPDATED, OP_PLUGIN_UI_RESOURCE_LIST_CHANGED, OP_PLUGIN_UI_INSTANCE_CLOSED, OP_PLUGIN_UI_APP_TOOL_CALL,
                -> Unit

                else -> return false
            }
        }
        seq = toSeq
        return true
    }

    private fun applyTextDelta(delta: JsonObject): Boolean {
        val rowId = delta.long("rowId") ?: return false
        val row = rows[rowId] ?: return true // 行不在已加载的窗口里：忽略，不算错误
        val append = delta.str("append") ?: return false
        val updated = when (delta.str("path")) {
            "text" -> row.withText("text", JsonPrimitive((row.str("text") ?: "") + append))
            "inputText" -> row.withText("inputText", JsonPrimitive((row.str("inputText") ?: "") + append))
            "summaryText" -> row.withText("summaryText", JsonPrimitive((row.str("summaryText") ?: "") + append))
            "output.text" -> {
                val output = row.sub("output") ?: return true
                row.withText("output", JsonObject(output + ("text" to JsonPrimitive((output.str("text") ?: "") + append))))
            }
            else -> return false
        }
        rows[rowId] = updated
        return true
    }

    private fun JsonObject.withText(key: String, value: JsonElement): JsonObject = JsonObject(this + (key to value))

    fun buildModel(sessionId: String): ConversationModel {
        val view = JsonObject(state)
        return ConversationModel(
        sessionId = sessionId,
        revision = view["revision"].longOrNull() ?: 0,
        logEpoch = logEpoch,
        rows = rows.keys.sorted().map { ConversationRow(rows.getValue(it)) },
        phase = view.pathStr("control", "phase") ?: PHASE_DRAFT,
        canStop = view.pathObj("control")?.bool("canStop") ?: false,
        sessionEnded = view.pathObj("control")?.bool("sessionEnded") ?: false,
        activeWorks = view.pathObj("control")?.objects("activeWorks") ?: emptyList(),
        inputRouting = view.pathStr("inputRouting", "mode") ?: "startNow",
        title = view.pathStr("meta", "title") ?: "",
        mode = view.pathStr("config", "mode") ?: "build",
        planEnabled = view.pathStr("config", "planEnabled") == "true",
        /** 运行中追问的投递方式：queue（排队）/ guide（引导到下一次工具调用后）。它只是智能体同步「交互行为」设置的结果。 */
        followupMode = view.pathStr("config", "followupMode"),
        provider = view.pathStr("config", "provider"),
        model = view.pathStr("config", "model"),
        thought = view.pathStr("config", "thought"),
        thoughtLevels = view.pathObj("config")?.strings("thoughtLevels") ?: emptyList(),
        contextUsedTokens = view.pathLong("usage", "contextWindow", "usedTokens") ?: 0,
        contextMaxTokens = view.pathLong("usage", "contextWindow", "maxTokens") ?: 0,
        atTop = atTop,
        pendingInteractions = state["pendingInteractions"].objectsOrEmpty(),
        queueItems = view.pathObj("queue")?.objects("items") ?: emptyList(),
        queueAutoDrain = view.pathObj("queue")?.bool("autoDrain") ?: true,
        queuePauseReason = view.pathStr("queue", "pauseReason"),
        lastError = view.pathObj("control", "lastError"),
        planItems = view.pathObj("plan")?.objects("items") ?: emptyList(),
        goal = view["goal"] as? JsonObject,
        goalIterations = view.pathObj("goal")?.long("iteration") ?: 0,
        backgroundWorks = state["backgroundWorks"].objectsOrEmpty(),
        subagentsRunning = view.pathObj("subagents")?.objects("running") ?: emptyList(),
        availability = state["availability"] as? JsonObject,
        rawState = view,
        )
    }

    private fun JsonElement?.objectsOrEmpty(): List<JsonObject> = (this as? kotlinx.serialization.json.JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()

    companion object {
        const val OP_ROW_APPENDED = "row.appended"
        const val OP_ROW_UPSERTED = "row.upserted"
        const val OP_ROW_REMOVED = "row.removed"
        const val OP_ROW_DELTA = "row.delta"
        const val OP_STATE_UPDATED = "state.updated"
        const val OP_WORKFLOW_RUN_UPDATED = "workflowRun.updated"
        const val OP_WORKFLOW_RUN_REMOVED = "workflowRun.removed"
        const val OP_PLUGIN_UI_RESOURCE_UPDATED = "pluginUi.resourceUpdated"
        const val OP_PLUGIN_UI_RESOURCE_LIST_CHANGED = "pluginUi.resourceListChanged"
        const val OP_PLUGIN_UI_INSTANCE_CLOSED = "pluginUi.instanceClosed"
        const val OP_PLUGIN_UI_APP_TOOL_CALL = "pluginUi.appToolCall"

        const val PHASE_DRAFT = "draft"
        const val PHASE_RUNNING = "running"
        const val PHASE_PREWARMING = "prewarming"
    }
}

/** 界面直接使用的会话状态。 */
data class ConversationModel(
    val sessionId: String,
    val revision: Long,
    /** 日志纪元：行定位命令必须带上它，会话被重建之后它会变。 */
    val logEpoch: String,
    val rows: List<ConversationRow>,
    /** draft / prewarming / running / completedSuccess / completedInterrupted / error */
    val phase: String,
    val canStop: Boolean,
    val sessionEnded: Boolean,
    val activeWorks: List<JsonObject>,
    /** startNow / enqueue / guide / reject / choice */
    val inputRouting: String,
    val title: String,
    val mode: String,
    val planEnabled: Boolean,
    val followupMode: String?,
    val provider: String?,
    val model: String?,
    val thought: String?,
    val thoughtLevels: List<String>,
    val contextUsedTokens: Long,
    val contextMaxTokens: Long,
    /** 更早的消息已经全部加载完了。 */
    val atTop: Boolean,
    val pendingInteractions: List<JsonObject>,
    val queueItems: List<JsonObject>,
    val queueAutoDrain: Boolean,
    val queuePauseReason: String?,
    val lastError: JsonObject?,
    val availability: JsonObject?,
    val rawState: JsonObject,
    /** 待办清单（snapshot.plan.items：id、content、pending / inProgress / completed）。 */
    val planItems: List<JsonObject>,
    /** 当前目标（snapshot.goal：objective、summaryTitle、status、iteration…）。 */
    val goal: JsonObject?,
    val goalIterations: Long,
    /** 后台任务：后台命令、子智能体、工作流。 */
    val backgroundWorks: List<JsonObject>,
    /** 正在运行的子智能体（snapshot.subagents.running）。 */
    val subagentsRunning: List<JsonObject>,
) {
    /** 投递方式是「引导」的排队项：不在队列面板里，而是在输入框上方显示成等待引导的用户气泡。 */
    val guideItems: List<JsonObject> get() = queueItems.filter { it.pathStr("delivery", "admitted") == "guide" }

    /** 队列面板里的排队项（排队到下一轮的，不含引导的）。 */
    val queuedItems: List<JsonObject> get() = queueItems.filter { it.pathStr("delivery", "admitted") != "guide" }

    /** 这一轮里工作流运行的记录（snapshot.workflowRuns.runs）：runId、状态、参与者（actors）、节点（nodes）等。 */
    val workflowRuns: List<JsonObject> get() = (rawState["workflowRuns"] as? JsonObject)?.objects("runs") ?: emptyList()

    val running: Boolean get() = phase == ConversationReducer.PHASE_RUNNING || phase == ConversationReducer.PHASE_PREWARMING

    /** 首个「正在执行的前台任务」的 ID，停止时带上它就不会误杀别的客户端刚发起的执行。 */
    val foregroundExecutionId: String? get() = activeWorks.firstNotNullOfOrNull { it.str("foregroundExecutionId") }

    /** 第一条待处理的交互（权限审批、提问等），界面在输入框的位置显示它。 */
    val pendingInteraction: JsonObject? get() = pendingInteractions.firstOrNull()

    val contextFraction: Float?
        get() = if (contextMaxTokens > 0) (contextUsedTokens.toFloat() / contextMaxTokens).coerceIn(0f, 1f) else null
}

/**
 * 时间线上的一行。公共字段和各行常用的字段在这里取出，其余的通过 [json] 按需读取。
 * 行的种类见协议文档 §5.5.2。
 */
class ConversationRow(val json: JsonObject) {
    val rowId: Long = json.long("rowId") ?: 0
    val kind: String = json.str("kind") ?: "unreadable"
    val turnId: String? = json.str("productTurnId") ?: json.str("turnId")
    val entityId: String? = json.str("entityId")
    val createdAt: Long = json.long("createdAt") ?: 0

    val actions: JsonObject? get() = json.sub("actions")
    val canFork: Boolean get() = actions?.bool("canFork") ?: false
    val canEdit: Boolean get() = actions?.bool("canEdit") ?: false
    val canRetry: Boolean get() = actions?.bool("canRetry") ?: false

    // userInput / assistantText / reasoning
    val text: String = json.str("text") ?: ""
    val state: String? = json.str("state")
    val isStreaming: Boolean get() = state == "streaming"

    // turnHeader
    val origin: String? = json.str("origin")
    val endedAt: Long? get() = json.long("endedAt")
    val fileChanges: JsonObject? get() = json.sub("fileChanges")

    // toolCall
    val toolName: String? = json.str("toolName")
    val toolCallId: String? = json.str("toolCallId")
    /** inputStreaming / pendingApproval / running / success / error / cancelled */
    val status: String? = json.str("status")
    val inputText: String? = json.str("inputText")
    val outputText: String? get() = json.pathStr("output", "text")
    val errorMessage: String? get() = json.pathStr("error", "message")

    // subagent
    val summaryText: String? = json.str("summaryText")

    // timelineMarker
    val marker: JsonObject? get() = json.sub("marker")
}

// ── 工作流运行的增量（上游 zcode-protocol-v4/workflow-runs-delta.ts）────────────────────────────

/** 会话状态里 `workflowRuns` 这个键：`{ revision, runs[] }`。 */
private fun workflowRunsRevision(container: JsonObject?, delta: JsonObject): JsonObject? {
    val revision = maxOf(container?.long("revision") ?: 0L, delta.long("revision") ?: 0L)
    return container?.let { JsonObject(it + ("revision" to JsonPrimitive(revision))) }
}

/**
 * 一条运行记录有更新：头部（[delta] 的 `run`）里在场的键整键替换；`cleared` 里的键删掉；
 * 参与者和节点两张表先把 `removedActors / removedNodes` 里的（siteId, ordinal）去掉，再把 `actors / nodes` 里的加进去
 * （同键原地换、新键加在末尾）。还没见过的运行：带来的头部齐全才算开始，不齐全只刷新版本号。
 * @param state 当前状态里的 `workflowRuns`。返回新的。
 */
internal fun applyWorkflowRunUpdated(state: JsonElement?, delta: JsonObject): JsonElement? {
    val container = state as? JsonObject
    val runId = delta.str("runId") ?: return state
    val runs = (container ?: jsonObj()).objects("runs").toMutableList()
    val patch = delta.sub("run")
    val index = runs.indexOfFirst { it.str("runId") == runId }
    if (index < 0) {
        // 必填键按 runId 和 status 判（上游是从 schema 里派生的，这里是照它的字段推的）。
        val run = patch?.takeIf { it.str("runId") != null && it.str("status") != null } ?: return workflowRunsRevision(container, delta)
        runs += JsonObject(run + mapOf("actors" to delta.entryTable("actors"), "nodes" to delta.entryTable("nodes")))
    } else {
        val existing = runs[index]
        var merged = if (patch != null) JsonObject(existing + patch) else existing
        for (key in delta.strings("cleared")) merged = JsonObject(merged - key)
        merged = JsonObject(merged + ("actors" to mergeRunEntries(merged["actors"], delta.objects("removedActors"), delta.objects("actors"))))
        merged = JsonObject(merged + ("nodes" to mergeRunEntries(merged["nodes"], delta.objects("removedNodes"), delta.objects("nodes"))))
        runs[index] = merged
    }
    val next = JsonObject((container ?: jsonObj()) + ("runs" to JsonArray(runs)))
    return workflowRunsRevision(next, delta)
}

/** 一条运行记录被淘汰：从表里拿掉，版本号照常往前走。 */
internal fun applyWorkflowRunRemoved(state: JsonElement?, delta: JsonObject): JsonElement? {
    val container = state as? JsonObject ?: return state
    val runId = delta.str("runId") ?: return state
    val runs = container.objects("runs").filter { it.str("runId") != runId }
    return workflowRunsRevision(JsonObject(container + ("runs" to JsonArray(runs))), delta)
}

private fun JsonObject.entryTable(key: String): JsonArray = this[key] as? JsonArray ?: JsonArray(emptyList())

/** 两张表共用的键。 */
private fun runEntryKey(entry: JsonObject): Pair<String?, Long?> = entry.str("siteId") to entry.long("ordinal")

/** 先删后加；删除表一条都没命中时保持原样。 */
private fun mergeRunEntries(existing: JsonElement?, removed: List<JsonObject>, upserts: List<JsonObject>): JsonArray {
    val list = (existing as? JsonArray)?.mapNotNull { it as? JsonObject }?.toMutableList() ?: mutableListOf()
    val gone = removed.map(::runEntryKey).toSet()
    if (gone.isNotEmpty()) list.removeAll { runEntryKey(it) in gone }
    for (entry in upserts) {
        val at = list.indexOfFirst { runEntryKey(it) == runEntryKey(entry) }
        if (at >= 0) list[at] = entry else list += entry
    }
    return JsonArray(list)
}
