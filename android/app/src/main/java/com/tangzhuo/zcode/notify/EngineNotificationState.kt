package com.tangzhuo.zcode.notify

import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import kotlinx.serialization.json.JsonObject

/**
 * 线程内使用的「去重 / 展示门」（纯 Kotlin，不依赖任何 android.*、Compose 或 ViewModel）。
 *
 * 规则与界面侧 `TaskNotifier.show` 的放行部分完全一致：
 *  1. 必须先收到过至少一次 UI 同步（[uiSynced] 为 true）；未同步前一律拒绝（宁可少发，不在不知道开关和前台状态时乱发）。
 *  2. 「任务通知」总开关 [taskNotifications] 为 true。
 *  3. App 不在前台（[inForeground] 为 false）。
 *  4. 通知标题和正文都非空白。
 *  5. 同一个 [TaskNotice.key] 在 [DEDUPE_WINDOW_MS]（3 秒）内只放行一次；每次检查时顺手清掉已过期的记录。
 *
 * 「通知声音」开关**不在**这里出现，也不参与是否放行：声音只由外层在真正发系统通知时决定静音与否。
 * [TaskNotice.key] 本身由 `TaskNotices.kt` 生成（交互通知的 key 带 `taskId`：`interaction:<taskId>:<interactionId>`），
 * 所以不同任务里相同的 `interactionId` 不会互相触发去重。
 *
 * **线程模型**：本类不加锁，只允许在**同一个线程**内使用（例如引擎进程里负责通知的 Handler 线程或单线程执行器）。
 *
 * @param clock 毫秒时间源，默认 `System.currentTimeMillis()`；测试注入可控假时钟，无需 sleep。
 */
class NotificationDisplayGate(
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    /** 是否已经收到过至少一次 UI 同步。一旦收到就保持 true（界面之后被冻结、断线也不会退回未同步）。 */
    var uiSynced: Boolean = false
        private set

    /** 最近一次 UI 同步的「任务通知」总开关；同步前默认 false（门本身也会被 [uiSynced]=false 拦住）。 */
    var taskNotifications: Boolean = false
        private set

    /** 最近一次 UI 同步的「App 是否在前台」；同步前默认 true（同样被 [uiSynced]=false 拦住）。 */
    var inForeground: Boolean = true
        private set

    /** 最近放行过的通知：通知 key → 放行时刻（毫秒）。只在放行成功时写入，被拒绝的通知不占用去重窗口。 */
    private val recent = HashMap<String, Long>()

    /**
     * 当前 [recent] 中保存的键个数（可能含尚未触发清理的过期键）。
     * 供诊断与测试观察「过期清理」是否生效，不参与业务判断。
     */
    val recentCount: Int
        get() = recent.size

    /**
     * 收到一次 UI 设置同步：更新「任务通知」总开关和「是否在前台」，并把 [uiSynced] 置为 true。
     * 本方法永远不把 [uiSynced] 改回 false；界面重启后再次调用即可刷新开关与前台状态。
     *
     * @param taskNotifications 设置里的「任务通知」总开关。
     * @param inForeground App 界面当前是否在前台（沿用现有前台判定口径）。
     */
    fun onUiSync(taskNotifications: Boolean, inForeground: Boolean) {
        this.taskNotifications = taskNotifications
        this.inForeground = inForeground
        this.uiSynced = true
    }

    /**
     * 判断 [notice] 现在能不能展示。返回 true 时会立刻把它的 key 和 [now] 记进去重表；返回 false 时不写去重表。
     *
     * @param notice 待展示的通知候选。
     * @param now 当前时刻（毫秒），默认取构造时注入的 [clock]；测试也可直接传值。
     * @return true 表示外层应当立即把这条通知发到系统通知栏；false 表示丢弃这一条（不会稍后补发）。
     */
    fun shouldShow(notice: TaskNotice, now: Long = clock()): Boolean {
        if (notice.title.isBlank() || notice.body.isBlank()) return false
        if (!uiSynced || !taskNotifications || inForeground) return false
        pruneExpired(now)
        val last = recent[notice.key]
        if (last != null && now - last < DEDUPE_WINDOW_MS) return false
        recent[notice.key] = now
        return true
    }

    /**
     * 批量过滤通知，只保留通过 [shouldShow] 的项，保持原有顺序。同一批次内所有项共用同一个时刻 [now]，
     * 因此同一批里重复出现的相同 key 也只会放行第一条（与 `TaskNotifier` 逐条调用 `show` 的效果一致）。
     */
    fun filter(notices: List<TaskNotice>, now: Long = clock()): List<TaskNotice> {
        if (notices.isEmpty()) return emptyList()
        val accepted = ArrayList<TaskNotice>(notices.size)
        for (notice in notices) {
            if (shouldShow(notice, now)) accepted.add(notice)
        }
        return accepted
    }

    /**
     * 立即清理 [recent] 里已经过期（距现在 `>= DEDUPE_WINDOW_MS`）的记录。
     * 平时 [shouldShow] / [filter] 会自动清理；长时间没有任何通知时可由外层定时调用，避免空闲期残留旧键。
     *
     * @param now 当前时刻（毫秒），默认取注入的 [clock]。
     * @return 本次被清理掉的记录条数。
     */
    fun pruneExpired(now: Long = clock()): Int {
        val before = recent.size
        recent.entries.removeAll { now - it.value >= DEDUPE_WINDOW_MS }
        return before - recent.size
    }

    companion object {
        /** 与上游 `TASK_NOTIFICATION_DEDUPE_WINDOW_MS`、`TaskNotifier` 一致的 3 秒去重窗口。 */
        const val DEDUPE_WINDOW_MS: Long = 3_000L
    }
}

/**
 * 引擎进程侧任务通知的**纯 Kotlin 状态机**（对照 `TaskNotifier` 的基线与已见集合规则，复用 [terminalNotices]、
 * [interactionNotices]、[TaskNotice]，文案与触发规则完全不变）。
 *
 * 设计要点：
 *  - **不依赖平台**：代码里不出现任何 `android.*`、Compose、ViewModel 或协程；只接收/返回 `String`、`List`、`Map`、
 *    `kotlinx.serialization.json.JsonObject` 与 [TaskNotice]。Android 通知栏的实际发送由外层（引擎进程服务）完成。
 *  - **单线程使用**：本类内部不加锁，必须与 [gate] 一起放在**同一个线程**里调用。
 *  - **时间可注入**：构造参数 [clock] 传给默认创建的 [gate]，测试用假时钟验证 3 秒去重与过期清理。
 *  - **不排队、不补发、不双发**：本类没有任何「待发送队列」。所有事件方法只**同步返回这一次事件当下应展示的通知**
 *    （已过 [gate] 去重/前台/开关检查）；返回后基线立即推进。被门拦下或首同步前发生的边沿都不会攒起来稍后重发。
 *  - **外层接线方式**：
 *      1. Node/桥订阅各工作区 `sessions-index` 后调用 [onSessionsSnapshot] / [onSessionsDeltas] / [onSessionUpserted]；
 *         收到 `session.removed` 时调用 [removeSession]（或把整条 delta 传给 [onSessionsDeltas]）。
 *      2. 会话 `pendingInteractions` 更新时调用 [onPendingInteractions]（注意：交互列表是会话快照/模型里的
 *         `{ interactionId, payload: { kind, ... } }` 结构，与 `interactionNotices` 入参一致）。
 *      3. 界面每次同步设置/前台/当前会话时调用 [syncUiState]（只需调它一次后 [isUiSynced] 就为 true）。
 *      4. 把各方法返回的每个 [TaskNotice] 立即发到现有 `task_notifications` 渠道：通知 id/tag 用 [TaskNotice.key]，
 *         点击打开 [TaskNotice.taskId]，静音用 `!notificationSound`。
 *
 * @param clock 毫秒时间源，默认 `System.currentTimeMillis()`；未显式传 [gate] 时会用它构造默认的 [NotificationDisplayGate]。
 * @param gate 去重/展示门，默认用 [clock] 新建；测试可注入共享的假时钟或自定义门。
 */
class EngineNotificationState(
    clock: () -> Long = { System.currentTimeMillis() },
    val gate: NotificationDisplayGate = NotificationDisplayGate(clock),
) {
    /** UI 最近一次同步的当前打开（活跃）会话 ID；未同步或新建任务页为 null。只有它会产生交互通知。 */
    var activeSessionId: String? = null
        private set

    /**
     * UI 最近一次同步的「通知声音」开关（默认 true，与 `UiPrefs` 默认值一致）。
     * **只供外层发通知时设置静音**（例如 `setSilent(!notificationSound)`），绝不影响这里是否产生或放行通知。
     */
    var notificationSound: Boolean = true
        private set

    /** 是否已收到过至少一次 [syncUiState]（等价于 `gate.uiSynced`）。 */
    val isUiSynced: Boolean
        get() = gate.uiSynced

    /** 各工作区的摘要基线：workspaceKey →（sessionId → 上一次 sessions-index 摘要）。重连不清空它。 */
    private val baselines = HashMap<String, Map<String, JsonObject>>()

    /** [seenInteractionIds] 所属的会话 ID；只在「当前活跃会话已建立首份基线」后等于 [activeSessionId]。 */
    private var seenSessionId: String? = null

    /** 当前活跃会话已经见过的交互 ID（只增不减）；切会话、或活跃会话变为 null 时清空重建。 */
    private var seenInteractionIds: Set<String> = emptySet()

    /**
     * 接收一次 UI 同步：更新「任务通知」开关、「通知声音」开关、「是否在前台」和 UI 当前打开的会话 ID，
     * 并标记已收到 UI 同步（[isUiSynced] 变为 true）。本方法本身**永不产生或补发通知**。
     *
     * 活跃会话与 `seen` 规则（与 `TaskNotifier` 一致）：
     *  - [activeSessionId] 传 null 或空白字符串：视为无活跃会话，立即清空 `seen` 基线。
     *  - [activeSessionId] 从别的会话切过来（含从 null 切过来）：清空旧 `seen`，等该会话第一份 pending 到达时只建基线。
     *  - [activeSessionId] 与之前相同且非空：保留 `seen`（切换前后台、改开关等普通同步不会把旧卡片重发一遍）。
     *
     * @param taskNotifications 设置里的「任务通知」总开关。
     * @param inForeground App 界面当前是否在前台。
     * @param activeSessionId UI 当前打开的会话 ID（新建任务草稿页等没有打开会话时传 null）。
     * @param notificationSound 设置里的「通知声音」开关；只存起来供外层决定静音，不影响是否发。
     */
    fun syncUiState(
        taskNotifications: Boolean,
        inForeground: Boolean,
        activeSessionId: String?,
        notificationSound: Boolean = true,
    ) {
        gate.onUiSync(taskNotifications = taskNotifications, inForeground = inForeground)
        this.notificationSound = notificationSound
        val nextActive = activeSessionId?.takeIf { it.isNotBlank() }
        if (nextActive == null || nextActive != this.activeSessionId) {
            seenSessionId = null
            seenInteractionIds = emptySet()
        }
        this.activeSessionId = nextActive
    }

    /**
     * 收到某个工作区 `sessions-index` 的**完整快照**（或重连/重订阅后的完整列表）。
     *
     *  - 按 [workspace] 独立保存摘要，以摘要里的 `sessionId` 为键（缺 `sessionId` 或空白的条目忽略）。
     *  - **该工作区第一次**快照只建立基线，返回空列表（不会把早已完成的任务通知一遍）。
     *  - 之后（包括断线重连后的新快照）：用保留下来的上一次基线调 [terminalNotices] 找「刚从非终态变成
     *    `completedSuccess` / `completedInterrupted` / `error`」的任务，然后把基线推进到本次快照。
     *    因此重连期间完成的任务会被补上，早已终态或首次出现即终态的任务不会重发。
     *  - 即使门当前关闭（未同步 / 前台 / 开关关闭），基线也照样推进，且被拦下的通知**不会排队稍后补发**。
     *  - 断线本身不需要调用任何清理方法，基线会自动保留。
     *
     * @param workspace 工作区标识（`sessions-index/<workspace>` 里的 workspaceKey）。
     * @param sessions 本次快照里的全部会话摘要列表。
     * @return 此刻应立即展示的通知（已过 [gate]）。
     */
    fun onSessionsSnapshot(workspace: String, sessions: List<JsonObject>): List<TaskNotice> {
        if (workspace.isBlank()) return emptyList()
        val current = LinkedHashMap<String, JsonObject>()
        for (session in sessions) {
            val id = session.str("sessionId")?.takeIf { it.isNotBlank() } ?: continue
            current[id] = session
        }
        return commitSummaries(workspace, current)
    }

    /**
     * 与 [onSessionsSnapshot] 相同的完整快照入口，直接接收「sessionId → 摘要」映射（调用方已聚合成 Map 时使用）。
     * 空白键会被忽略，其余规则与 [onSessionsSnapshot] 完全一致。
     */
    fun onSessionsSnapshot(workspace: String, sessions: Map<String, JsonObject>): List<TaskNotice> {
        if (workspace.isBlank()) return emptyList()
        val current = LinkedHashMap<String, JsonObject>()
        for ((id, summary) in sessions) {
            if (id.isBlank()) continue
            current[id] = summary
        }
        return commitSummaries(workspace, current)
    }

    /**
     * 收到单条 `session.upserted` 增量（或单独一条会话摘要更新）：在**保留**该工作区其余任务基线的前提下替换这一条，
     * 再与更新前的基线比较 [terminalNotices]。若该工作区还没有任何基线，则只记录基线、不发通知。
     *
     * @param workspace 工作区标识。
     * @param session 会话摘要（必须带非空 `sessionId` 字段，否则忽略）。
     * @return 此刻应立即展示的通知（已过 [gate]）。
     */
    fun onSessionUpserted(workspace: String, session: JsonObject): List<TaskNotice> {
        if (workspace.isBlank()) return emptyList()
        val id = session.str("sessionId")?.takeIf { it.isNotBlank() } ?: return emptyList()
        val next = LinkedHashMap(baselines[workspace].orEmpty())
        next[id] = session
        return commitSummaries(workspace, next)
    }

    /**
     * 收到一批 `sessions-index` 增量（形如 `{ op: "session.upserted", session: {...} }` 或
     * `{ op: "session.removed", sessionId: "..." }`）：按顺序整批应用到当前工作区基线后**一次性**与旧基线比较，
     * 与 `SessionsIndex` / `TaskNotifier` 按整批结果比对的口径一致。
     *
     *  - `session.removed` 只把任务从基线里去掉，**不产生完成通知**（实时索引移除不等于任务完成/删除）。
     *  - 未知 `op`、缺字段、错误字段类型的条目一律跳过，不会抛异常。
     *  - 该工作区还没有基线时，本批只建立基线，不通知。
     *
     * @param workspace 工作区标识。
     * @param deltas 原始增量对象列表。
     * @return 此刻应立即展示的通知（已过 [gate]）。
     */
    fun onSessionsDeltas(workspace: String, deltas: List<JsonObject>): List<TaskNotice> {
        if (workspace.isBlank()) return emptyList()
        val next = LinkedHashMap(baselines[workspace].orEmpty())
        for (delta in deltas) {
            when (delta.str("op")) {
                "session.upserted" -> {
                    val session = delta.sub("session") ?: continue
                    val id = session.str("sessionId")?.takeIf { it.isNotBlank() } ?: continue
                    next[id] = session
                }

                "session.removed" -> {
                    val id = delta.str("sessionId")?.takeIf { it.isNotBlank() } ?: continue
                    next.remove(id)
                }
            }
        }
        return commitSummaries(workspace, next)
    }

    /**
     * 供外层在收到 `session.removed`（或明确要移除某任务的实时状态投影）时主动调用：只把 [sessionId] 从
     * [workspace] 的基线摘要中移除，**不发任何通知**，也不影响其它任务、其它工作区、`seen` 或去重门。
     *
     * 移除后若同一 `sessionId` 以后再次出现在索引里，会被当成「基线里没见过的新条目」（沿用 [terminalNotices]
     * 对 `before == null` 的处理，不会因为它一出现就是终态而误发）。
     */
    fun removeSession(workspace: String, sessionId: String) {
        if (workspace.isBlank() || sessionId.isBlank()) return
        val before = baselines[workspace] ?: return
        if (sessionId !in before) return
        val next = LinkedHashMap(before)
        next.remove(sessionId)
        baselines[workspace] = next
    }

    /**
     * 彻底忘掉某个工作区的基线（例如外层永久退订、关闭某工作区索引，确认以后不再需要它的重连上下文时调用）。
     * 下次再收到该工作区的快照会重新只建第一次基线。日常断线重连**不要**调用它（重连要保留基线才能补完成通知）。
     */
    fun clearWorkspace(workspace: String) {
        if (workspace.isBlank()) return
        baselines.remove(workspace)
    }

    /**
     * 收到某会话的待处理交互列表更新（会话快照/模型的 `pendingInteractions`），只在它是 UI 同步的
     * [activeSessionId] 时才可能产生交互通知；**其它任务的调用一律忽略，也不改动当前会话的 `seen`**。
     *
     * 规则（与 `TaskNotifier` 的会话分支一致）：
     *  - 切到某活跃会话后的**第一份** pending 只用来建 `seen` 基线（把当时已经在等的交互全部标记为已见），不通知；
     *  - 之后同一活跃会话的新增交互交给 [interactionNotices]（`workspaceHookReview`、无 reason 的插件安装、
     *    空白 `interactionId`、已见过的交互等都由现有 `interactionNotices` 规则过滤）；
     *  - 处理完后 `seen` 只做并集、**只增不减**（即使某条交互被回答后从 pending 消失，也不会因再出现而重发）；
     *  - 门关闭（前台/开关关/未同步）时通知被门拦下，`seen` 依然照常推进，之后不补发；
     *  - `activeSessionId` 为 null 时清空 `seen` 并拒绝所有交互事件。
     *
     * @param sessionId 这份 pending 所属的会话 ID。
     * @param pending 该会话当前的 `pendingInteractions` 列表（每项形如 `{ interactionId, payload: { ... } }`）。
     * @param taskTitle 会话标题，交互自身没带说明文字时作为正文兜底；传 null 时尝试从已存摘要的 `title` 里取。
     * @return 此刻应立即展示的交互通知（已过 [gate]）。
     */
    fun onPendingInteractions(
        sessionId: String,
        pending: List<JsonObject>,
        taskTitle: String? = null,
    ): List<TaskNotice> {
        val active = activeSessionId ?: return emptyList()
        if (sessionId.isBlank() || sessionId != active) return emptyList()
        val ids = pending.mapNotNull { it.str("interactionId") }.toSet()
        if (seenSessionId != sessionId) {
            seenSessionId = sessionId
            seenInteractionIds = ids
            return emptyList()
        }
        val title = taskTitle ?: findSummaryTitle(sessionId)
        val candidates = interactionNotices(
            taskId = sessionId,
            seen = seenInteractionIds,
            pending = pending,
            taskTitle = title,
        )
        seenInteractionIds = seenInteractionIds + ids
        return gate.filter(candidates)
    }

    private fun commitSummaries(workspace: String, current: Map<String, JsonObject>): List<TaskNotice> {
        val before = baselines[workspace]
        baselines[workspace] = current
        if (before == null) return emptyList()
        return gate.filter(terminalNotices(before, current))
    }

    private fun findSummaryTitle(sessionId: String): String? =
        baselines.values.firstNotNullOfOrNull { it[sessionId]?.str("title") }
}
