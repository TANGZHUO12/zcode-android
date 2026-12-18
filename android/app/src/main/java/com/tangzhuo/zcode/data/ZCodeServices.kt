package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.rpc.RpcClient
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import java.util.UUID

/** 服务名（频道名），取自 ZCode 的 `packages/shared/src/channels.ts`（ServiceChannels）。 */
object Channels {
    const val File = "file"
    const val Setting = "setting"
    const val OAuth = "oauth"
    const val ZCodeTask = "zcode-task"
    const val ZCodeAgent = "zcode-agent"
    const val ZCodeSession = "zcode-session"
    const val Project = "project"
    const val ProviderSettings = "provider-settings"
    const val ModelSelection = "model-selection"
    const val UsageStats = "usage-stats"
    const val Subagents = "subagents"
    const val Broadcast = "broadcast"
    const val Bots = "bots"
    const val CodingPlanSubscription = "coding-plan-subscription"
    const val Memory = "memory"
    const val OnboardingRecord = "onboarding-record"
    const val PluginManagement = "plugin-management"
    const val Skills = "skills"
    const val Commands = "commands"
    const val Hooks = "hooks"
    const val McpSync = "mcp-sync"
    const val SettingsSync = "settings-sync"
    const val ClientScenes = "client-scenes"
    const val ClientConfig = "client-config"
}

/** 会话命令的信封（V4 command envelope，见 `packages/shared/src/zcode-protocol-v4/command.ts`）。 */
object V4Commands {
    fun envelope(
        clientId: String,
        type: String,
        payload: JsonObject,
        sessionId: JsonElement? = JsonNull,
        baseRevision: Long? = null,
        baseLogEpoch: String? = null,
    ): JsonObject = jsonObj(
        "commandId" to UUID.randomUUID().toString(),
        "clientId" to clientId,
        "sessionId" to sessionId,
        "baseRevision" to baseRevision,
        "baseLogEpoch" to baseLogEpoch,
        "type" to type,
        "payload" to payload,
        "issuedAt" to System.currentTimeMillis(),
    )
}

/**
 * ZCode 服务端各个服务的调用封装。每个函数对应一个官方界面也在用的服务方法，
 * 参数和返回值保持 ZCode 的 JSON 形状。按功能逐步补充。
 */
class ZCodeServices(val rpc: RpcClient, private val appVersion: String) : PluginUiApi {
    /** 标识这一端发出的命令；同一次连接内不变。一条连接上只能握手一次，重复握手（或者换个身份再握）会被服务端以 `fault.connection.clientChanged` 拒掉。 */
    val clientId: String = "zcode-p26-" + UUID.randomUUID()

    /** 这条连接上握手是否已经完成。 */
    var handshaked: Boolean = false
        private set

    /** 握手里服务端宣告的能力（`hello.capabilities`）；握手之前为空。 */
    var capabilities: JsonObject = jsonObj()
        private set

    /** 服务端的 hello；握手之前为空对象。 */
    var hello: JsonObject = jsonObj()
        private set

    // ── 握手 ────────────────────────────────────────────────────────────────

    /**
     * V4 会话通道的握手：先读服务端的 hello，再回送 clientHello。必须在订阅会话之前完成。
     * 返回 hello（里面有连接 ID、投递模式、服务端能力）。
     */
    suspend fun handshake(): JsonObject {
        if (handshaked) return hello
        val hello = rpc.call(Channels.ZCodeAgent, "helloConversationV4").let { it as? JsonObject }
            ?: error(StringsSettings.RPC_HELLO_NO_OBJECT)
        capabilities = hello.sub("capabilities") ?: jsonObj()
        this.hello = hello
        rpc.call(
            Channels.ZCodeAgent,
            "initializeConversationV4",
            jsonObj(
                "kind" to "clientHello",
                "protocolVersion" to hello.int("protocolVersion"),
                "clientId" to clientId,
                "clientKind" to "desktop",
                "appVersion" to appVersion,
            ),
        )
        return hello
    }

    // ── 会话（V4 conversation）────────────────────────────────────────────────

    /** 服务端推下来的全部数据帧（按工作区）。调用方按 topic 自己路由。 */
    fun conversationFrames(workspacePath: String, onListen: (() -> Unit)? = null): Flow<JsonObject> =
        rpc.events(Channels.ZCodeAgent, "onDynamicConversationFrame", jsonObj("workspacePath" to workspacePath), onListen)
            .mapNotNull { it as? JsonObject }

    /** 订阅一个会话。返回里的 ack.subscriptionId 之后用来辨认属于自己的帧。 */
    suspend fun subscribeConversation(workspacePath: String, sessionId: String): JsonObject =
        rpc.call(Channels.ZCodeAgent, "subscribeConversationV4", jsonObj("workspacePath" to workspacePath, "sessionId" to sessionId))
            .let { it as? JsonObject } ?: jsonObj()

    /**
     * 重新同步（断档之后）。[base] 是本地已经一致应用到的水位 `{logEpoch, seq}`：服务端认它就只补缺的那一段增量
     * （应答 resume），不认、或者 [forceSnapshot] 为 true 时给整份快照（应答 snapshot）。返回应答里的模式。
     * 以前这里固定是「不要增量、要全量」；2026-12-07 改成照桌面端带水位（见 TopicFeed）。
     */
    suspend fun resyncConversation(workspacePath: String, subscriptionId: String, base: JsonObject?, forceSnapshot: Boolean = false): String {
        val ack = (
            rpc.call(
                Channels.ZCodeAgent,
                "resyncConversationV4",
                jsonObj(
                    "workspacePath" to workspacePath,
                    "subscriptionId" to subscriptionId,
                    "base" to (base ?: JsonNull),
                    "forceSnapshot" to (if (forceSnapshot) JsonPrimitive(true) else null),
                ),
            ) as? JsonObject
            )?.sub("ack")
        return ack?.str("mode") ?: "snapshot"
    }

    suspend fun unsubscribeConversation(workspacePath: String, subscriptionId: String) {
        runCatching { rpc.call(Channels.ZCodeAgent, "unsubscribeConversationV4", jsonObj("workspacePath" to workspacePath, "subscriptionId" to subscriptionId)) }
    }

    /** 发一条会话命令，返回裁决结果（accepted / rejected / stale / duplicate / noop / failed）。 */
    suspend fun sendCommand(workspacePath: String, envelope: JsonObject, projectId: String? = null): JsonObject =
        rpc.call(
            Channels.ZCodeAgent,
            "sendConversationCommandV4",
            jsonObj("workspacePath" to workspacePath, "projectId" to projectId, "envelope" to envelope),
        ).let { it as? JsonObject } ?: jsonObj()

    fun envelope(type: String, payload: JsonObject, sessionId: String? = null, baseRevision: Long? = null, baseLogEpoch: String? = null): JsonObject =
        V4Commands.envelope(clientId, type, payload, sessionId?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull, baseRevision, baseLogEpoch)

    // ── 任务与项目 ──────────────────────────────────────────────────────────

    /** 左侧栏要的全部数据：项目和它们下面的任务。 */
    suspend fun readTree(): JsonObject = readProjectTree(includeDeleted = false)

    /**
     * 整个项目树。[includeDeleted] 为 true 时连软删除的项目和已删除的任务一起给（设置里的项目管理、归档管理用）；
     * 平时（侧栏）不要已删除的。
     */
    suspend fun readProjectTree(includeDeleted: Boolean): JsonObject =
        (rpc.call(Channels.Project, "readTree", jsonObj("includeDeleted" to if (includeDeleted) true else null, "includeDeletedTasks" to if (includeDeleted) true else null)) as? JsonObject)
            ?: jsonObj()

    /** 改一个已有项目的名字和 / 或置顶（上游只传要改的字段）。 */
    suspend fun updateProject(id: String, name: String? = null, pinned: Boolean? = null): JsonObject =
        (rpc.call(Channels.Project, "saveProject", jsonObj("id" to id, "name" to name, "pinned" to pinned)) as? JsonObject) ?: jsonObj()

    /**
     * 移除项目（软删除：侧栏和项目选择器里不再出现，会话保留，磁盘上的文件不动）。
     * 上游的签名是位置参数 `deleteProject(id: string, hostId?: string)`：这里必须发一个字符串，不能发 `{id}` 对象
     * （1.7.2 及之前发的是对象，服务端原样转给仓库层，绑到 SQL 参数上报「Provided value cannot be bound to SQLite parameter 3」，
     * 所以移除一直失败；1.7.3 修）。不给 hostId 就是本服务端自己持有的项目（这个 App 里项目的宿主是 `remote:server:…`）；
     * 不要写死 "local"，那会被当成别的宿主、报 `project.host-offline`。
     */
    suspend fun deleteProject(id: String) {
        rpc.call(Channels.Project, "deleteProject", JsonPrimitive(id))
    }

    /** 把移除的项目恢复回来（同上：位置参数，发字符串）。 */
    suspend fun restoreProject(id: String): JsonObject =
        (rpc.call(Channels.Project, "restoreProject", JsonPrimitive(id)) as? JsonObject) ?: jsonObj()

    /**
     * 添加项目（相当于「打开文件夹」）。返回建好的项目。
     *
     * 「打开一个目录」（[reuseExistingRoot]）时服务端要求请求里**只能有** `roots`（恰好一个）、`reuseExistingRoot`
     * 和可选的 `hostId`，多带任何别的字段都会被拒（`project.invalid-directory-open`）。它的含义是：已经有项目
     * 包含这个目录就复用那个项目，否则新建一个只有这个目录的项目。
     */
    suspend fun saveProject(roots: List<String>, name: String? = null, reuseExistingRoot: Boolean = false): JsonObject {
        val params = if (reuseExistingRoot) {
            jsonObj("roots" to roots.take(1), "reuseExistingRoot" to true)
        } else {
            jsonObj("roots" to roots, "primaryRoot" to roots.firstOrNull(), "name" to name?.takeIf { it.isNotBlank() })
        }
        return (rpc.call(Channels.Project, "saveProject", params) as? JsonObject) ?: jsonObj()
    }

    /** 官方首次启动时准备的对话工作区目录（`~/.zcode/workspace/default`）。 */
    suspend fun ensureConversationWorkspace(): JsonObject =
        (rpc.call(Channels.File, "ensureConversationWorkspace") as? JsonObject) ?: jsonObj()

    /** 一个工作区的变化事件：任务列表变了、斜杠命令目录变了等。 */
    fun workspaceEvents(workspacePath: String): Flow<JsonObject> =
        rpc.events(Channels.ZCodeTask, "onDynamicWorkspaceEvent", JsonPrimitive(workspacePath)).mapNotNull { it as? JsonObject }

    /** 跨窗口的状态广播。`state:projects` 表示项目或任务的组织关系变了（任何工作区的都要刷新左侧栏）。 */
    fun broadcastMessages(): Flow<JsonObject> = rpc.events(Channels.Broadcast, "onMessage").mapNotNull { it as? JsonObject }

    suspend fun renameTask(workspacePath: String, taskId: String, title: String) {
        rpc.call(Channels.ZCodeTask, "renameTask", jsonObj("workspacePath" to workspacePath, "taskId" to taskId, "title" to title))
    }

    suspend fun setTaskPinned(workspacePath: String, taskId: String, pinned: Boolean) {
        rpc.call(Channels.ZCodeTask, "setTaskPinned", jsonObj("workspacePath" to workspacePath, "taskId" to taskId, "pinned" to pinned))
    }

    suspend fun archiveTask(workspacePath: String, taskId: String) {
        rpc.call(Channels.ZCodeTask, "archiveTask", jsonObj("workspacePath" to workspacePath, "taskId" to taskId))
    }

    /**
     * 永久删除已归档会话之前的预检（上游每批 20 条，协议一次最多 100 条）。
     * 返回 `{ results: ({ preview } | { error: { code } })[] }`，和传入的顺序一一对应。
     */
    suspend fun previewArchivedTaskDeletions(tasks: List<JsonObject>): JsonObject =
        (rpc.call(Channels.ZCodeTask, "previewArchivedTaskDeletions", jsonObj("tasks" to tasks)) as? JsonObject) ?: jsonObj()

    /** 永久删除一个已归档的会话（连同它的分叉和文件）。[revision] 来自预检结果；没归档的会被挡下（`status: blocked`）。 */
    suspend fun permanentlyDeleteArchivedTask(taskId: String, workspacePath: String, revision: String, operationId: String): JsonObject =
        (rpc.call(
            Channels.ZCodeTask,
            "permanentlyDeleteArchivedTask",
            jsonObj("taskId" to taskId, "workspacePath" to workspacePath, "revision" to revision, "operationId" to operationId),
        ) as? JsonObject) ?: jsonObj()

    suspend fun unarchiveTask(workspacePath: String, taskId: String) {
        rpc.call(Channels.ZCodeTask, "unarchiveTask", jsonObj("workspacePath" to workspacePath, "taskId" to taskId))
    }

    /** 从列表里隐藏（任务的数据还保留）。 */
    suspend fun deleteTask(workspacePath: String, taskId: String) {
        rpc.call(Channels.ZCodeTask, "deleteTask", jsonObj("workspacePath" to workspacePath, "taskId" to taskId))
    }

    /**
     * 标记已读 / 未读。标记已读时带上当时看到的 unreadAt（[expectedUnreadAt]）：只有 unreadAt 还是那个值才清掉，
     * 不会把打开之后才到达的新未读一起清了。
     */
    suspend fun setTaskUnread(workspacePath: String, taskId: String, unread: Boolean, expectedUnreadAt: Long? = null): JsonObject? =
        (rpc.call(
            Channels.ZCodeTask,
            "setTaskUnread",
            jsonObj("workspacePath" to workspacePath, "taskId" to taskId, "unread" to unread, "expectedUnreadAt" to expectedUnreadAt),
        ) as? JsonObject)

    /** 重启一个任务的后台进程。旧版本的服务端没有这个方法，会报方法不存在。 */
    suspend fun restartSessionRuntime(workspacePath: String, sessionId: String) {
        rpc.call(Channels.ZCodeAgent, "restartSessionRuntime", jsonObj("workspacePath" to workspacePath, "sessionId" to sessionId))
    }

    /** 智能体进程意外退出的事件（内存不足等）。参数是原因，例如 native_out_of_memory。 */
    fun runtimeExited(): Flow<JsonElement?> = rpc.events(Channels.ZCodeAgent, "onAgentRuntimeExited")

    /**
     * 告诉服务端「这个工作区现在有没有人正看着」（App 在前台、界面开着这个任务）。
     * 有人在看的，到空闲回收的点不回收、重新计时；退到后台或换了任务就说没人看了，按原来的规矩回收
     * （服务端见 zcodeAgentProcessManager 的 watchedWorkspaceKeys）。老服务端没有这个方法，调用失败不影响别的。
     */
    suspend fun setWorkspaceWatch(workspacePath: String, watched: Boolean) {
        rpc.call(Channels.ZCodeAgent, "setWorkspaceWatch", jsonObj("workspacePath" to workspacePath, "watched" to watched))
    }

    // ── 模型 ────────────────────────────────────────────────────────────────

    /**
     * 可选的模型目录：服务商、各自的模型、每个模型支持的推理强度档位。传入当前选择时，
     * 服务端还会算出它是否仍然可用。这是输入框里模型列表的唯一来源。
     */
    suspend fun modelSelectionView(selection: JsonObject? = null): JsonObject =
        (rpc.call(Channels.ModelSelection, "getView", jsonObj("selection" to selection)) as? JsonObject) ?: jsonObj()

    /** 模型目录变化的事件；收到后重新调 [modelSelectionView]。 */
    fun modelSelectionChanges(): Flow<JsonElement> = rpc.events(Channels.ModelSelection, "onDidChange")

    /**
     * 套餐权益快照：还剩多少额度（5 小时 / 每周 / 工具调用 / MCP）、订阅信息。
     * 套餐类服务商（`account:` 开头）必须带上 [accountAccess]（问的是哪一家的哪一种套餐）才会返回数据，
     * 否则服务端当作「没有配置」；[preferredProviderId] 和 [accountAccess] 的算法见 `usageEntitlementTarget`。
     * 不带任何参数只用来判断登录状态。参数照上游 `hooks/useUsageEntitlement.ts`。
     */
    /**
     * 应用用量（本地智能体的 SQLite 统计）。[range] 是 all、7d 或 30d。返回的摘要、热力图、每日各模型的用量、模型和工具的汇总。
     * 「近 7 日」实际是 8 个自然日（今天在内）。需要有一个活跃的工作区（智能体在跑）。
     */
    suspend fun appUsageSnapshot(range: String, timeZone: String): JsonObject =
        (rpc.call(Channels.UsageStats, "getAppUsageSnapshot", jsonObj("range" to range, "timeZone" to timeZone)) as? JsonObject) ?: jsonObj()

    /**
     * 个人 / 团队套餐的用量（官方接口）。对套餐类服务商必须带 [accountAccess]（`usageEntitlementTarget` 算出来的），
     * 否则服务端当作没有配置。额度那部分失败是整体失败。
     */
    suspend fun codingPlanUsageSnapshot(range: String, target: EntitlementTarget, timeZone: String): JsonObject =
        (rpc.call(
            Channels.UsageStats,
            "getCodingPlanUsageSnapshot",
            jsonObj(
                "range" to range, "customStartDate" to null, "customEndDate" to null,
                "preferredProviderId" to target.providerId, "accountAccess" to target.accountAccess, "timeZone" to timeZone,
            ),
        ) as? JsonObject) ?: jsonObj()

    suspend fun entitlementSnapshot(preferredProviderId: String? = null, accountAccess: JsonObject? = null): JsonObject =
        (rpc.call(
            Channels.UsageStats,
            "getEntitlementSnapshot",
            jsonObj(
                "includeSubscription" to true,
                "preferredProviderId" to preferredProviderId,
                "accountAccess" to accountAccess,
                "allowDisabledPreferredProvider" to true,
                "requirePreferredProvider" to true,
                "allowEnvApiKey" to false,
            ),
        ) as? JsonObject) ?: jsonObj()

    // ── 历史分页与任务实时状态 ──────────────────────────────────────────────

    /** 取更早的一页消息：rowId 小于 [beforeRowId] 的行，最多 [limit] 条（上限 200）。返回里 hasMore 说明之前还有没有。 */
    suspend fun conversationRows(workspacePath: String, sessionId: String, beforeRowId: Long?, limit: Int): JsonObject =
        (rpc.call(
            Channels.ZCodeAgent,
            "conversationRowsRangeV4",
            jsonObj("workspacePath" to workspacePath, "sessionId" to sessionId, "beforeRowId" to beforeRowId, "limit" to limit),
        ) as? JsonObject) ?: jsonObj()

    /**
     * 订阅一个工作区的任务实时状态（谁在运行、谁在等确认）。`existing-only`：只观察已经在跑的智能体，
     * 智能体没起来时订阅会失败，由调用方等它起来后再订。
     */
    suspend fun subscribeSessionsIndex(workspacePath: String): JsonObject =
        (rpc.call(Channels.ZCodeAgent, "subscribeSessionsIndexV4", jsonObj("workspacePath" to workspacePath, "runtimePolicy" to "existing-only")) as? JsonObject)
            ?: jsonObj()

    /** 任务实时状态的重新同步，规矩同 [resyncConversation]。 */
    suspend fun resyncSessionsIndex(workspacePath: String, subscriptionId: String, base: JsonObject?, forceSnapshot: Boolean = false): String {
        val ack = (
            rpc.call(
                Channels.ZCodeAgent,
                "resyncSessionsIndexV4",
                jsonObj(
                    "workspacePath" to workspacePath,
                    "subscriptionId" to subscriptionId,
                    "base" to (base ?: JsonNull),
                    "forceSnapshot" to (if (forceSnapshot) JsonPrimitive(true) else null),
                ),
            ) as? JsonObject
            )?.sub("ack")
        return ack?.str("mode") ?: "snapshot"
    }

    suspend fun unsubscribeSessionsIndex(workspacePath: String, subscriptionId: String) {
        runCatching { rpc.call(Channels.ZCodeAgent, "unsubscribeSessionsIndexV4", jsonObj("workspacePath" to workspacePath, "subscriptionId" to subscriptionId)) }
    }

    /** 任务实时状态的下行帧（按工作区）。调用方按 topic 自己筛。 */
    fun sessionsIndexFrames(workspacePath: String, onListen: (() -> Unit)? = null): Flow<JsonObject> =
        rpc.events(Channels.ZCodeAgent, "onDynamicSessionsIndexFrame", jsonObj("workspacePath" to workspacePath), onListen).mapNotNull { it as? JsonObject }

    // ── 某一轮的文件改动 ────────────────────────────────────────────────────

    /** 某一轮改了哪些文件（路径、增删行数、工具名、补丁）。[target] 必须是那一轮的 turnHeader 行。 */
    suspend fun conversationFileChanges(workspacePath: String, sessionId: String, rowId: Long, entityId: String, baseRevision: Long, baseLogEpoch: String): JsonObject =
        fileQuery("conversationFileChangesV4", workspacePath, sessionId, rowId, entityId, baseRevision, baseLogEpoch)

    /** 撤销某一轮的文件改动之前的预检：哪些能安全撤销、哪些不能、哪些被忽略。 */
    suspend fun conversationFileRewindPreview(workspacePath: String, sessionId: String, rowId: Long, entityId: String, baseRevision: Long, baseLogEpoch: String): JsonObject =
        fileQuery("conversationFileRewindPreviewV4", workspacePath, sessionId, rowId, entityId, baseRevision, baseLogEpoch)

    private suspend fun fileQuery(method: String, workspacePath: String, sessionId: String, rowId: Long, entityId: String, baseRevision: Long, baseLogEpoch: String): JsonObject =
        (rpc.call(
            Channels.ZCodeAgent,
            method,
            jsonObj(
                "workspacePath" to workspacePath,
                "sessionId" to sessionId,
                "target" to jsonObj("rowId" to rowId, "entityId" to entityId),
                "baseRevision" to baseRevision,
                "baseLogEpoch" to baseLogEpoch,
            ),
        ) as? JsonObject) ?: jsonObj()

    // ── 输入框要用的目录 ────────────────────────────────────────────────────

    /** 工作区的呈现信息：当前模式和斜杠命令目录。官方界面进入一个工作区时读它。 */
    suspend fun readWorkspacePresentation(workspacePath: String): JsonObject =
        (rpc.call(Channels.ZCodeSession, "readWorkspacePresentation", jsonObj("workspacePath" to workspacePath)) as? JsonObject) ?: jsonObj()

    /** 对话里可以引用的技能目录。带上会话 ID 时读的是这个会话创建时冻结的那一份。 */
    suspend fun skillReferenceCatalog(workspacePath: String, sessionId: String?): List<JsonObject> =
        catalog("getSkillReferenceCatalog", workspacePath, sessionId, "skills")

    /** 可以引用的插件目录。同名冲突的插件在这里带着非空的 conflictingPluginIds，面板里可见但不可选。 */
    suspend fun pluginReferenceCatalog(workspacePath: String, sessionId: String?): List<JsonObject> =
        catalog("getPluginReferenceCatalog", workspacePath, sessionId, "plugins")

    private suspend fun catalog(method: String, workspacePath: String, sessionId: String?, key: String): List<JsonObject> =
        (rpc.call(Channels.ZCodeAgent, method, jsonObj("workspacePath" to workspacePath, "sessionId" to sessionId)) as? JsonObject)
            ?.objects(key) ?: emptyList()

    // ── 插件界面（MCP Apps 的宿主这一侧，上游 zcodeAgentService 的 mcp/ui* 方法）─────────────
    // 这一组都打到持有这个会话的智能体进程：实例凭证、网页、页面发起的工具调用都由它校验归属再转给插件的 MCP 服务。

    /**
     * 给一个插件面板签发实例凭证：`{ runtimeId, generation, appIdentity, token }`。之后读网页、页面调工具都要带上它。
     * 智能体会先等这个会话和它的 MCP 连接就绪（最长约 30 秒），连不上时拒绝。
     * [scopeId] 是沙箱作用域：面板是 `surface:<id>`，工具卡片是 `tool:<调用 id>`。
     */
    override suspend fun openPluginUiInstance(workspacePath: String, sessionId: String, pluginId: String, serverName: String, scopeId: String, resourceUri: String): JsonObject =
        pluginUi(
            "openMcpUiInstance",
            jsonObj("sessionId" to sessionId, "pluginId" to pluginId, "serverName" to serverName, "scopeId" to scopeId, "resourceUri" to resourceUri, "ownerWebContentsId" to 1),
            workspacePath,
        )

    /** 收回一个实例。[onlyIfIdle] 为 true 时智能体那边还有进行中的调用就不收（返回 `{ closed: false }`）。 */
    override suspend fun closePluginUiInstance(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, onlyIfIdle: Boolean): JsonObject? =
        (rpc.call(
            Channels.ZCodeAgent,
            "closeMcpUiInstance",
            jsonObj(
                "workspacePath" to workspacePath, "instance" to instance, "sessionId" to sessionId, "pluginId" to pluginId, "serverName" to serverName,
                "onlyIfIdle" to if (onlyIfIdle) true else null,
            ),
        ) as? JsonObject)

    /** 取面板的网页（`ui://` 资源）：`{ contents: [{ uri, mimeType, text | blob, _meta? }] }`。只有宿主自己取网页用它；页面读资源走 [readPluginUiResource]。 */
    override suspend fun readPluginUiDocument(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, uri: String): JsonObject =
        pluginUi("readMcpResource", jsonObj("instance" to instance, "sessionId" to sessionId, "pluginId" to pluginId, "serverName" to serverName, "uri" to uri), workspacePath)

    /** 页面发起的工具调用（`tools/call`）。和模型调用工具走同一套审批，不产生对话记录。[callId] 由宿主生成，取消时用它。 */
    override suspend fun callPluginUiTool(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, toolName: String, arguments: JsonElement?, callId: String): JsonObject =
        pluginUi(
            "callMcpToolForUi",
            jsonObj(
                "instance" to instance, "sessionId" to sessionId, "pluginId" to pluginId, "serverName" to serverName, "toolName" to toolName,
                "arguments" to arguments, "callId" to callId,
            ),
            workspacePath,
        )

    override suspend fun cancelPluginUiToolCall(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, callId: String): JsonObject? =
        (rpc.call(
            Channels.ZCodeAgent,
            "cancelMcpToolCallForUi",
            jsonObj("workspacePath" to workspacePath, "instance" to instance, "sessionId" to sessionId, "pluginId" to pluginId, "serverName" to serverName, "callId" to callId),
        ) as? JsonObject)

    /** 页面读自己这个服务的资源（`resources/read`）：只能读同一个插件的，单次总量不超过 8 MiB、类型要在白名单里（智能体那边查）。 */
    override suspend fun readPluginUiResource(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, uri: String): JsonObject =
        pluginUi("readMcpResourceForUi", jsonObj("instance" to instance, "sessionId" to sessionId, "pluginId" to pluginId, "serverName" to serverName, "uri" to uri), workspacePath)

    override suspend fun listPluginUiResources(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, cursor: String?): JsonObject =
        pluginUi("listMcpResourcesForUi", jsonObj("instance" to instance, "sessionId" to sessionId, "pluginId" to pluginId, "serverName" to serverName, "cursor" to cursor), workspacePath)

    override suspend fun listPluginUiResourceTemplates(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, cursor: String?): JsonObject =
        pluginUi("listMcpResourceTemplatesForUi", jsonObj("instance" to instance, "sessionId" to sessionId, "pluginId" to pluginId, "serverName" to serverName, "cursor" to cursor), workspacePath)

    /** 订阅 / 退订插件服务的资源变更通知（ZCode 的扩展；服务不支持时智能体那边会拒绝）。 */
    override suspend fun subscribePluginUiResource(workspacePath: String, instance: JsonObject, sessionId: String, pluginId: String, serverName: String, scopeId: String, uri: String, subscribe: Boolean): JsonObject? =
        (rpc.call(
            Channels.ZCodeAgent,
            if (subscribe) "subscribeMcpResourceForUi" else "unsubscribeMcpResourceForUi",
            jsonObj(
                "workspacePath" to workspacePath,
                "instance" to instance,
                "sessionId" to sessionId,
                "pluginId" to pluginId,
                "serverName" to serverName,
                "scopeId" to scopeId,
                "generation" to instance.long("generation"),
                "uri" to uri,
            ),
        ) as? JsonObject)

    private suspend fun pluginUi(method: String, params: JsonObject, workspacePath: String): JsonObject =
        (rpc.call(Channels.ZCodeAgent, method, JsonObject(params + ("workspacePath" to JsonPrimitive(workspacePath)))) as? JsonObject) ?: jsonObj()

    suspend fun listSubagents(workspacePath: String): List<JsonObject> =
        (rpc.call(Channels.Subagents, "list", jsonObj("workspacePath" to workspacePath)) as? JsonObject)?.objects("agents") ?: emptyList()

    /** 在一个根目录下搜文件。宿主侧先建好文件索引再匹配，返回不超过 limit 条的候选。 */
    suspend fun searchWorkspaceFiles(rootPath: String, query: String, limit: Int? = null, refresh: Boolean = false): List<JsonObject> =
        (rpc.call(
            Channels.File,
            "searchWorkspaceFiles",
            jsonObj("rootPath" to rootPath, "query" to query, "limit" to limit, "refresh" to if (refresh) true else null),
        ) as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()

    /** 一个任务的全部目录：主目录加上项目的附加目录。文件引用要在这些目录里搜。 */
    suspend fun resolveSessionDirectories(workspacePath: String, taskId: String): JsonObject =
        (rpc.call(Channels.Project, "resolveSessionDirectories", jsonObj("workspacePath" to workspacePath, "taskId" to taskId)) as? JsonObject) ?: jsonObj()

    suspend fun readProjects(): List<JsonObject> = (rpc.call(Channels.Project, "readProjects", jsonObj()) as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()

    // ── 附件上传事务 ────────────────────────────────────────────────────────
    // 三个步骤都在 zcode-agent 频道上，参数都带着会话 ID：上传是挂在会话上的。见 AttachmentUploader。

    suspend fun attachmentBegin(
        workspacePath: String,
        sessionId: String,
        uploadId: String,
        fileName: String,
        mime: String,
        totalBytes: Int,
        totalChunks: Int,
        checksum: String,
    ): JsonObject = attachmentCall(
        "attachmentBeginV4",
        jsonObj(
            "workspacePath" to workspacePath,
            "sessionId" to sessionId,
            "uploadId" to uploadId,
            "fileName" to fileName,
            "mime" to mime,
            "totalBytes" to totalBytes,
            "totalChunks" to totalChunks,
            "checksum" to checksum,
        ),
    )

    suspend fun attachmentChunk(workspacePath: String, sessionId: String, uploadId: String, chunkIndex: Int, dataBase64: String): JsonObject = attachmentCall(
        "attachmentChunkV4",
        jsonObj("workspacePath" to workspacePath, "sessionId" to sessionId, "uploadId" to uploadId, "chunkIndex" to chunkIndex, "dataBase64" to dataBase64),
    )

    /** 提交后返回 `{ ref }`，ref 就是随消息发出的附件引用。 */
    suspend fun attachmentCommit(workspacePath: String, sessionId: String, uploadId: String): JsonObject =
        attachmentCall("attachmentCommitV4", jsonObj("workspacePath" to workspacePath, "sessionId" to sessionId, "uploadId" to uploadId))

    suspend fun attachmentAbort(workspacePath: String, sessionId: String, uploadId: String) {
        rpc.call(Channels.ZCodeAgent, "attachmentAbortV4", jsonObj("workspacePath" to workspacePath, "sessionId" to sessionId, "uploadId" to uploadId))
    }

    private suspend fun attachmentCall(method: String, params: JsonObject): JsonObject =
        (rpc.call(Channels.ZCodeAgent, method, params) as? JsonObject) ?: jsonObj()

    /** 把一个已经发出去的附件的内容读回来（分块，每块不超过 512 KiB）。用来在气泡里显示图片。 */
    suspend fun readAttachment(workspacePath: String, sessionId: String, ref: String): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        var offset = 0
        while (true) {
            val chunk = rpc.call(
                Channels.ZCodeAgent,
                "attachmentReadV4",
                jsonObj("workspacePath" to workspacePath, "sessionId" to sessionId, "ref" to ref, "offset" to offset, "limit" to 512 * 1024),
            ) as? JsonObject ?: break
            val data = chunk.str("dataBase64") ?: break
            java.util.Base64.getDecoder().decode(data).let(out::write)
            // nextOffset 为空表示读完了。
            val next = chunk.long("nextOffset") ?: break
            if (next <= offset) break
            offset = next.toInt()
        }
        return out.toByteArray()
    }

    // ── 设置 ────────────────────────────────────────────────────────────────

    suspend fun getSettings(): JsonObject = (rpc.call(Channels.Setting, "get") as? JsonObject) ?: jsonObj()

    /** 把 App 的全局运行时偏好同步给所有已经在跑的工作区；不会为此启动空闲的智能体（上游 zcodeAgentService / botsService 的同名方法）。 */
    suspend fun syncRuntimePreferences(channel: String, preferences: JsonObject) {
        rpc.call(channel, "syncAppRuntimePreferences", preferences)
    }

    /** 向别的窗口广播一条消息（[channel] 是广播频道名，不是服务频道）。 */
    suspend fun broadcast(channel: String, payload: JsonObject) {
        rpc.call(Channels.Broadcast, "send", jsonObj("channel" to channel, "payload" to payload))
    }

    /**
     * 只改传进来的这几项设置（其余保持不变）。[expected] 是并发校验用的旧值：账号相关的设置
     * （`providerFamilyDomain`、`providerFamilyConnectionSelections`、`providerFamilyDomainUpdatedAt`）必须带，
     * 服务端会拿它和当时的值比对，不一致就拒绝（`Account connection CAS required`）。
     */
    suspend fun updateSettings(changes: JsonObject, expected: JsonObject? = null): JsonObject =
        (rpc.call(Channels.Setting, "update", changes, expected) as? JsonObject) ?: jsonObj()

    // ── 个性化（用户指令文件 ~/.zcode/AGENTS.md，上游 ISettingService）────────

    /** 用户指令文件的内容和路径：`{ content, filePath }`。文件还不存在时 content 是空串。 */
    suspend fun getUserInstructions(): JsonObject = (rpc.call(Channels.Setting, "getUserInstructions") as? JsonObject) ?: jsonObj()

    /**
     * 整份覆盖用户指令文件，返回 `{ filePath }`。服务端会再校验一次 100 KB 的上限（超了报 `user_instructions_too_large`），
     * 写入是加锁的原子替换。智能体在新建会话和压缩上下文之后读这个文件。
     */
    suspend fun saveUserInstructions(content: String): JsonObject =
        (rpc.call(Channels.Setting, "saveUserInstructions", JsonPrimitive(content)) as? JsonObject) ?: jsonObj()

    // ── 动态工作流（上游 ICodingPlanSubscriptionService、IZCodeAgentService）────

    /**
     * 动态工作流的灰度快照：`{ mode, enabled, source, offeredMode, userMode? }`。
     * `offeredMode` 是服务端提供的默认模式（设置页里标「默认」的那一项），`mode` 是算上用户的选择之后实际生效的模式。
     * 平时不要带 [forceRefresh]：服务端把远端配置缓存一小时，界面单独强制重取会让它和智能体拿到的策略对不上。
     */
    suspend fun dynamicWorkflowClientConfig(forceRefresh: Boolean = false): JsonObject =
        (rpc.call(Channels.CodingPlanSubscription, "getDynamicWorkflowClientConfig", jsonObj("forceRefresh" to if (forceRefresh) true else null)) as? JsonObject)
            ?: jsonObj()

    /**
     * 用户在设置里改了动态工作流的模式之后告诉智能体（上游 zcodeAgentService.syncDynamicWorkflowUserMode）：
     * 它记下这个选择并给在线的智能体重发策略，不等智能体应答。[mode] 为空表示跟随服务端提供的默认模式。
     */
    suspend fun syncDynamicWorkflowUserMode(mode: String?) {
        rpc.call(Channels.ZCodeAgent, "syncDynamicWorkflowUserMode", jsonObj("mode" to mode))
    }

    // ── 记忆（上游 IMemoryService、IOnboardingRecordService）──────────────────

    /**
     * 有工作区记忆的目录：`[{ id, label, updatedAt, files: [{ name, path, kind, size, updatedAt }] }]`。
     * 记忆功能没开过、或者还没有任何记忆时是空数组。
     */
    suspend fun listProjectMemories(): List<JsonObject> =
        (rpc.call(Channels.Memory, "listProjectMemories") as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()

    /** 用户手动改了偏好之后回写引导记录（上游 onboardingRecordService.updateRecordPreferences）。只影响引导记录，不影响运行。 */
    suspend fun updateOnboardingRecordPreferences(memoryEnabled: Boolean) {
        rpc.call(Channels.OnboardingRecord, "updateRecordPreferences", jsonObj("memoryEnabled" to memoryEnabled))
    }

    /** 官方下发的客户端配置（上游 IClientConfigService.getSnapshot）：插件商店的分类排序、界面插件的推荐名单等。 */
    suspend fun clientConfigSnapshot(): JsonObject =
        (rpc.call(Channels.ClientConfig, "getSnapshot", jsonObj()) as? JsonObject) ?: jsonObj()

    // ── 插件管理（上游 IPluginManagementService）────────────────────────────
    // 事实源在智能体那边（~/.zcode/cli/plugins/ 下的缓存和 installed_plugins.json），服务端只是转发。
    // 装了、卸了、启停了都只对新会话生效：一个会话的插件集在它创建时就定下来了。

    /** 一个作用域里的插件（已装的 + 内置的）：`{ plugins: ZCodePluginInfo[], diagnostics }`。[configScope] 是 user 或 workspace。 */
    suspend fun listPlugins(workspacePath: String, configScope: String = "user"): JsonObject =
        (rpc.call(Channels.PluginManagement, "listPlugins", jsonObj("workspacePath" to workspacePath, "configScope" to configScope)) as? JsonObject) ?: jsonObj()

    /** 插件总览：`{ marketplaces, availablePlugins, installedPlugins, restorableBuiltins, diagnostics, capability }`——市场目录。 */
    suspend fun pluginsOverview(workspacePath: String, configScope: String = "user"): JsonObject =
        (rpc.call(Channels.PluginManagement, "getPluginsOverview", jsonObj("workspacePath" to workspacePath, "configScope" to configScope)) as? JsonObject) ?: jsonObj()

    suspend fun setPluginEnabled(workspacePath: String, pluginId: String, enabled: Boolean, scope: String) {
        rpc.call(Channels.PluginManagement, "setPluginEnabled", jsonObj("workspacePath" to workspacePath, "pluginId" to pluginId, "enabled" to enabled, "scope" to scope))
    }

    /** 从市场装一个插件，连它依赖的插件一起装。返回 `{ installedPlugins, dependencyClosure, diagnostics }`。 */
    suspend fun installPlugin(workspacePath: String, pluginName: String, marketplace: String, scope: String): JsonObject =
        (rpc.call(
            Channels.PluginManagement,
            "installPlugin",
            jsonObj("workspacePath" to workspacePath, "pluginName" to pluginName, "marketplace" to marketplace, "scope" to scope),
        ) as? JsonObject) ?: jsonObj()

    /** 卸载一个插件。[removeCache] 为 true 时连下载的缓存一起删。 */
    suspend fun uninstallPlugin(workspacePath: String, pluginId: String, removeCache: Boolean): JsonObject =
        (rpc.call(Channels.PluginManagement, "uninstallPlugin", jsonObj("workspacePath" to workspacePath, "pluginId" to pluginId, "removeCache" to removeCache)) as? JsonObject)
            ?: jsonObj()

    /** 把一个已装的插件更新到市场里的最新版。 */
    suspend fun updatePlugin(workspacePath: String, pluginId: String): JsonObject =
        (rpc.call(Channels.PluginManagement, "updatePlugin", jsonObj("workspacePath" to workspacePath, "pluginId" to pluginId)) as? JsonObject) ?: jsonObj()

    /** 恢复一个被卸掉（抑制掉）的内置插件。返回 `{ pluginId, diagnostics }`。 */
    suspend fun restoreBuiltinPlugin(workspacePath: String, pluginId: String): JsonObject =
        (rpc.call(Channels.PluginManagement, "restoreBuiltinPlugin", jsonObj("workspacePath" to workspacePath, "pluginId" to pluginId)) as? JsonObject) ?: jsonObj()

    /** 信任项目目录里声明的插件（信任之前智能体强制停用它）。返回 `{ accepted, reasonCode? }`。 */
    suspend fun setWorkspacePluginTrust(workspacePath: String, pluginRoot: String, declarationDigest: String): JsonObject =
        (rpc.call(
            Channels.PluginManagement,
            "setWorkspacePluginTrust",
            jsonObj("workspacePath" to workspacePath, "pluginRoot" to pluginRoot, "declarationDigest" to declarationDigest, "trusted" to true),
        ) as? JsonObject) ?: jsonObj()

    /** 保存一个插件的配置。[options] 是这次改了的键；[clearOptionKeys] 是要清掉、恢复继承的键。 */
    suspend fun configurePlugin(workspacePath: String, pluginId: String, options: JsonObject, scope: String, clearOptionKeys: List<String>): JsonObject =
        (rpc.call(
            Channels.PluginManagement,
            "configurePlugin",
            jsonObj("workspacePath" to workspacePath, "pluginId" to pluginId, "options" to options, "scope" to scope, "clearOptionKeys" to clearOptionKeys.takeIf { it.isNotEmpty() }),
        ) as? JsonObject) ?: jsonObj()

    /** 把一个插件在工作区里的配置恢复成用户级的默认。 */
    suspend fun resetPluginConfig(workspacePath: String, pluginId: String, scope: String): JsonObject =
        (rpc.call(Channels.PluginManagement, "resetPluginConfig", jsonObj("workspacePath" to workspacePath, "pluginId" to pluginId, "scope" to scope)) as? JsonObject) ?: jsonObj()

    /** 添加一个市场源：GitHub 仓库、Git 地址、zip 的地址。返回新的市场列表。 */
    suspend fun addPluginMarketplace(workspacePath: String, source: String): JsonObject =
        (rpc.call(Channels.PluginManagement, "addPluginMarketplace", jsonObj("workspacePath" to workspacePath, "source" to source)) as? JsonObject) ?: jsonObj()

    suspend fun removePluginMarketplace(workspacePath: String, marketplace: String): JsonObject =
        (rpc.call(Channels.PluginManagement, "removePluginMarketplace", jsonObj("workspacePath" to workspacePath, "marketplace" to marketplace)) as? JsonObject) ?: jsonObj()

    /** 重新拉市场的目录。[marketplace] 为 null 是全部市场。 */
    suspend fun updatePluginMarketplace(workspacePath: String, marketplace: String?): JsonObject =
        (rpc.call(Channels.PluginManagement, "updatePluginMarketplace", jsonObj("workspacePath" to workspacePath, "marketplace" to marketplace)) as? JsonObject) ?: jsonObj()

    /** 还没装的插件带哪些组件（MCP、技能、命令、子智能体、钩子）：`{ components, diagnostics?, metadata? }`。 */
    suspend fun describePlugin(workspacePath: String, pluginName: String, marketplace: String): JsonObject =
        (rpc.call(Channels.PluginManagement, "describePlugin", jsonObj("workspacePath" to workspacePath, "pluginName" to pluginName, "marketplace" to marketplace)) as? JsonObject)
            ?: jsonObj()

    // ── 技能（上游 ISkillsService）──────────────────────────────────────────
    // 用户级技能在 ~/.zcode/skills，工作区级在 <工作区>/.zcode/skills，另有启用着的插件自带的。

    /** 一个工作区能看到的技能：`{ skills: SkillSummary[], capability: { userScopeAvailable }, diagnostics }`。[workspacePath] 是工作区目录。 */
    suspend fun listSkills(workspacePath: String?): JsonObject =
        (rpc.call(Channels.Skills, "list", jsonObj("workspacePath" to workspacePath, "provider" to "glm")) as? JsonObject) ?: jsonObj()

    /** 启用或停用一个技能。写的是 `~/.zcode/cli/config.json` 里按 SKILL.md 路径记的开关；插件自带的技能不能单独停。 */
    suspend fun setSkillEnabled(workspacePath: String?, skillId: String, scope: String?, enabled: Boolean) {
        rpc.call(Channels.Skills, "setEnabled", jsonObj("workspacePath" to workspacePath, "provider" to "glm", "scope" to scope, "skillId" to skillId, "enabled" to enabled))
    }

    /** 从磁盘上删掉一个技能目录（插件自带的会被拒）。 */
    suspend fun deleteSkill(workspacePath: String?, skillId: String) {
        rpc.call(Channels.Skills, "deleteSkill", jsonObj("workspacePath" to workspacePath, "skillId" to skillId))
    }

    // ── 子智能体设置（上游 ISubagentsService）──────────────────────────────
    // 用户级的是 ~/.zcode/agents/<名字>.md，项目级的是 <工作区>/.zcode/agents/<名字>.md；启用状态和模型覆盖记在 v2/agents-state.json。

    /**
     * 设置页要的完整列表。用户页只看用户级的（[userOnly] 为 true，带 `settingsUserOnly`），项目页看那个项目的全部。
     * 返回 `{ agents, userAgents, pluginAgents, capability: { userScopeAvailable }, diagnostics }`；内置的 general-purpose 和 Explore 总在。
     */
    suspend fun listSubagentSettings(workspacePath: String, userOnly: Boolean): JsonObject =
        (rpc.call(
            Channels.Subagents,
            "list",
            jsonObj("workspacePath" to workspacePath, "provider" to "zcode", "mode" to if (userOnly) "settingsUserOnly" else "allRuntimeScopes"),
        ) as? JsonObject) ?: jsonObj()

    /** 新建一个子智能体。[scope] 是 user 或 workspace；项目级的要带项目的目录。返回 `{ agent }`。 */
    suspend fun createSubagent(config: JsonObject, scope: String, workspacePath: String?): JsonObject =
        (rpc.call(Channels.Subagents, "createAgent", jsonObj("config" to config, "provider" to "zcode", "scope" to scope, "workspacePath" to workspacePath)) as? JsonObject)
            ?: jsonObj()

    /** 保存对一个子智能体的修改。[oldFilePath] 是它现在的文件。 */
    suspend fun updateSubagent(agentId: String, config: JsonObject, oldFilePath: String, scope: String, workspacePath: String?): JsonObject =
        (rpc.call(
            Channels.Subagents,
            "updateAgent",
            jsonObj("agentId" to agentId, "config" to config, "oldFilePath" to oldFilePath, "provider" to "zcode", "scope" to scope, "workspacePath" to workspacePath),
        ) as? JsonObject) ?: jsonObj()

    suspend fun deleteSubagent(agentId: String, filePath: String) {
        rpc.call(Channels.Subagents, "deleteAgent", jsonObj("agentId" to agentId, "filePath" to filePath))
    }

    suspend fun setSubagentEnabled(agentId: String, enabled: Boolean) {
        rpc.call(Channels.Subagents, "setEnabled", jsonObj("agentId" to agentId, "enabled" to enabled))
    }

    /** 给内置的子智能体（general-purpose、Explore）单独指定模型和推理档位；[modelSelection] 为空表示跟随默认。 */
    suspend fun setBuiltInSubagentModelOverride(agentName: String, modelSelection: JsonObject?) {
        rpc.call(Channels.Subagents, "setBuiltInModelOverride", jsonObj("agentName" to agentName, "modelSelection" to modelSelection))
    }

    /** 插件带来的子智能体只能改模型和推理档位。 */
    suspend fun setPluginSubagentModelOverride(agentId: String, modelSelection: JsonObject?) {
        rpc.call(Channels.Subagents, "setPluginAgentModelOverride", jsonObj("agentId" to agentId, "modelSelection" to modelSelection))
    }

    // ── 命令（上游 ICommandsService）────────────────────────────────────────
    // 用户级命令是 ~/.zcode/commands/<名字>.md，项目级是 <工作区>/.zcode/commands/<名字>.md。

    /** 一个作用域能用的命令：`{ commands, userCommands, pluginCommands, capability }`。用户作用域不传目录（上游的规矩）。 */
    suspend fun listCommands(workspacePath: String?): JsonObject =
        (rpc.call(Channels.Commands, "list", jsonObj("workspacePath" to workspacePath, "agentSource" to "zcodeAgent")) as? JsonObject) ?: jsonObj()

    /** 新建一个命令文件。[config] 是 `{ name, prompt, description?, argumentHint? }`；[storageLevel] 是 user 或 project。 */
    suspend fun writeCommandFile(config: JsonObject, storageLevel: String, workspacePath: String?): JsonObject =
        (rpc.call(
            Channels.Commands,
            "writeCommandFile",
            jsonObj("config" to config, "agentSource" to "zcodeAgent", "storageLevel" to storageLevel, "workspacePath" to workspacePath),
        ) as? JsonObject) ?: jsonObj()

    /** 改一个命令文件（改名时 [oldFilePath] 是原来的文件）。 */
    suspend fun updateCommandFile(commandId: String, oldFilePath: String, config: JsonObject, storageLevel: String, workspacePath: String?): JsonObject =
        (rpc.call(
            Channels.Commands,
            "updateCommandFile",
            jsonObj("agentSource" to "zcodeAgent", "commandId" to commandId, "config" to config, "oldFilePath" to oldFilePath, "storageLevel" to storageLevel, "workspacePath" to workspacePath),
        ) as? JsonObject) ?: jsonObj()

    suspend fun deleteCommandFile(commandId: String, filePath: String) {
        rpc.call(Channels.Commands, "deleteCommandFile", jsonObj("agentSource" to "zcodeAgent", "commandId" to commandId, "filePath" to filePath))
    }

    /** 启用或停用一个命令。开关记在 `~/.zcode/cli/config.json` 里（按文件路径）。 */
    suspend fun setCommandEnabled(commandId: String, filePath: String, enabled: Boolean) {
        rpc.call(Channels.Commands, "setCommandEnabled", jsonObj("agentSource" to "zcodeAgent", "commandId" to commandId, "filePath" to filePath, "enabled" to enabled))
    }

    // ── 从外部 Agent 导入（上游 ISettingsSyncService）──────────────────────
    // 扫描这台设备上别的 AI 工具的配置目录（Claude Code、Codex、OpenCode…），把它们已有的技能 / 命令 / MCP 服务器复制过来。

    /** 扫描有哪些可导入的：`{ agents: [{ agent, discovered, categories: [{ category, sourceRoots: [{ scope, path, skills | commands | mcpServers }] }] }] }`。 */
    suspend fun settingsSyncDetect(workspacePath: String?, category: String): JsonObject =
        (rpc.call(Channels.SettingsSync, "detect", jsonObj("workspacePath" to workspacePath, "categories" to listOf(category), "intent" to "manualImport")) as? JsonObject)
            ?: jsonObj()

    /** 导入选中的那些。返回 `{ successCount, skippedCount, failedCount, taskResults }`。 */
    suspend fun settingsSyncImport(workspacePath: String?, selections: List<JsonObject>): JsonObject =
        (rpc.call(Channels.SettingsSync, "importSelected", jsonObj("workspacePath" to workspacePath, "selections" to selections)) as? JsonObject) ?: jsonObj()

    // ── MCP 服务器（上游 IMcpSyncService）──────────────────────────────────
    // 用户级的记在 ~/.zcode/cli/config.json 的 mcp.servers，工作区级的在 <工作区>/.zcode/config.json；智能体会盯着这些文件，改完就重连。

    /** 用户级和工作区级的 MCP 服务器目录：`{ servers: [{ source, scope, name, config, enabled, projectPath?, location?, file? }] }`。 */
    suspend fun loadMcpServers(workspacePath: String?): JsonObject =
        (rpc.call(Channels.McpSync, "loadMcpFromUserDirectory", jsonObj("workspacePath" to workspacePath)) as? JsonObject) ?: jsonObj()

    /**
     * 问智能体每个服务器的连接状态：`{ statuses: { <名字>: { status, transport, toolCount, updatedAt, error?, failureKind?, authorization? } } }`。
     * [connect] 为 true 会真的去连一遍；false 只看运行态的快照。
     */
    suspend fun mcpServerStatuses(workspacePath: String, connect: Boolean): JsonObject =
        (rpc.call(Channels.McpSync, "listWorkspaceMcpServerStatuses", jsonObj("workspacePath" to workspacePath, "mode" to if (connect) "connect" else "status")) as? JsonObject)
            ?: jsonObj()

    /**
     * 写一条服务器记录：[action] 是 upsert（新建或覆盖，带 [config]）、delete、set-enabled（带 [enabled]）。
     * 用户级的不带 [projectPath]；[location] 是这条记录原来在哪个文件里（从 `.agents/mcp.json` 读来的启停要写回原处）。
     */
    suspend fun saveMcpServer(action: String, name: String, config: JsonObject?, projectPath: String?, enabled: Boolean? = null, location: JsonObject? = null) {
        rpc.call(
            Channels.McpSync,
            "saveMcpToUserDirectory",
            jsonObj("action" to action, "source" to "zcodeagentmcp", "name" to name, "config" to config, "projectPath" to projectPath, "enabled" to enabled, "location" to location),
        )
    }

    /** 信任（或撤销信任）工作区里的一个 MCP 服务器。信任不会启用它，只在新建或重启会话时生效。 */
    suspend fun setMcpWorkspaceTrust(workspacePath: String, serverName: String, declarationDigest: String, trusted: Boolean): JsonObject? =
        (rpc.call(
            Channels.McpSync,
            "setWorkspaceMcpTrust",
            jsonObj("workspacePath" to workspacePath, "serverName" to serverName, "declarationDigest" to declarationDigest, "trusted" to trusted),
        ) as? JsonObject)

    // ── 钩子（上游 IHooksService）──────────────────────────────────────────
    // 用户级钩子在 ~/.zcode/cli/config.json 的 hooks 里，项目级在 <工作区>/.zcode/config.json（要先信任才执行）。

    /** 一个作用域里的钩子：`{ hooks: Hook[], hooksEnabled, workspaceHookSnapshot?, trustStoreCorrupt? }`。[scope] 传 "user" 只看用户级的。 */
    suspend fun loadHooks(workspacePath: String, scope: String?): JsonObject =
        (rpc.call(Channels.Hooks, "loadHooks", jsonObj("workspacePath" to workspacePath, "scope" to scope)) as? JsonObject) ?: jsonObj()

    /** 整份保存一个作用域里的钩子（新建、编辑、删除、启停、导入都是改完整列表再保存）。 */
    suspend fun saveHooks(workspacePath: String, scope: String?, hooks: List<JsonObject>) {
        rpc.call(Channels.Hooks, "saveHooks", jsonObj("workspacePath" to workspacePath, "scope" to scope, "hooks" to hooks))
    }

    /** 信任一个项目级的钩子（不经过会话里的审核流程）。 */
    suspend fun grantWorkspaceHookTrust(workspacePath: String, workspaceIdentity: String?, bundleDigest: String, hookDeclarationDigest: String): JsonObject? =
        (rpc.call(
            Channels.Hooks,
            "grantWorkspaceHookTrust",
            jsonObj("workspacePath" to workspacePath, "workspaceIdentity" to workspaceIdentity, "bundleDigest" to bundleDigest, "hookDeclarationDigest" to hookDeclarationDigest),
        ) as? JsonObject)

    // ── 登录（上游 IOAuthService，协议文档 §8.1、§8.2）─────────────────────

    /** 可以用来登录的渠道：`[{ id, displayName, enabled, order }]`。 */
    suspend fun oauthProviders(): List<JsonObject> = (rpc.call(Channels.OAuth, "getProviders") as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()

    /** 只查本地缓存的登录态（不发网络请求）：`{ status: "authenticated" | "signed-out" | "reauthentication-required", userInfo?, reason? }`。 */
    suspend fun restoreCachedSession(): JsonObject = (rpc.call(Channels.OAuth, "restoreCachedSessionState") as? JsonObject) ?: jsonObj()

    /** 刷新账号资料和它可用的服务商区域（上游 oauthService.refreshAccountProfile）。 */
    suspend fun refreshAccountProfile(): JsonObject = (rpc.call(Channels.OAuth, "refreshAccountProfile") as? JsonObject) ?: jsonObj()

    /** 当前登录的渠道，没登录是 null。 */
    suspend fun activeOAuthProvider(): String? = (rpc.call(Channels.OAuth, "getActiveProvider") as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull

    /** 账号能用哪几家服务商：`{ loginProvider, userId, sessionRevision, families: ["zai" | "bigmodel"] }`。 */
    suspend fun accountAvailability(): JsonObject = (rpc.call(Channels.OAuth, "getAccountAvailability") as? JsonObject) ?: jsonObj()

    /** 登录态变化的事件，值是 "signed-in" 或 "signed-out"。 */
    fun oauthSessionChanges(): Flow<JsonElement> = rpc.events(Channels.OAuth, "onDidChangeSession")

    /** 发起登录：返回 `{ provider, authorizeUrl, state }`。用系统浏览器打开 authorizeUrl，然后每秒调一次 [pollPendingOAuth]。 */
    suspend fun startOAuthWithPolling(providerId: String): JsonObject =
        (rpc.call(Channels.OAuth, "startOAuthWithPolling", JsonPrimitive(providerId)) as? JsonObject) ?: jsonObj()

    /**
     * 浏览器把授权结果送回来了（`zcode://oauth/callback?state=…&code=…`）。返回 `{ kind: "session" | "attribution" | "duplicate", provider, userInfo? }`；
     * 对不上或者已过期会抛错。
     */
    suspend fun handleOAuthCallback(url: String): JsonObject? = rpc.call(Channels.OAuth, "handleCallback", JsonPrimitive(url)) as? JsonObject

    /** 问一次「用户在浏览器里授权完了没有」。还没好返回 null；好了返回 `{ kind: "session", provider, userInfo }`。 */
    suspend fun pollPendingOAuth(): JsonObject? = rpc.call(Channels.OAuth, "pollPendingOAuth") as? JsonObject

    /** 用户放弃登录时取消等待中的授权。 */
    suspend fun cancelPendingOAuth(providerId: String? = null) {
        if (providerId == null) rpc.call(Channels.OAuth, "cancelPending") else rpc.call(Channels.OAuth, "cancelPending", JsonPrimitive(providerId))
    }

    suspend fun logoutOAuth(providerId: String? = null) {
        if (providerId == null) rpc.call(Channels.OAuth, "logout") else rpc.call(Channels.OAuth, "logout", JsonPrimitive(providerId))
    }

    // ── 模型与服务商设置（上游 IProviderSettingsService，协议文档 §8.3）──────

    /** 服务商设置的完整视图：模板、顺序、每家服务商的配置和模型。 */
    suspend fun providerSettingsView(): JsonObject = (rpc.call(Channels.ProviderSettings, "getView") as? JsonObject) ?: jsonObj()

    /** 服务商配置变了（别处改了、账号状态变了）。值是最新的视图。 */
    fun providerSettingsChanges(): Flow<JsonElement> = rpc.events(Channels.ProviderSettings, "onDidChange")

    /** 强制重读配置、重建服务商目录；登录、登出之后都要调一次，账号附带的套餐才会进（出）目录。返回最新视图。 */
    suspend fun refreshProviderSettings(reason: String): JsonObject =
        (rpc.call(Channels.ProviderSettings, "refresh", JsonPrimitive(reason)) as? JsonObject) ?: jsonObj()

    /**
     * 新建自定义服务商。可以带着模板（`templateId`）、名字（`providerName`）和初始配置（`initialConfig`）。
     * 返回 `{ providerId, view }`。
     */
    suspend fun createPersonalProvider(input: JsonObject): JsonObject =
        (rpc.call(Channels.ProviderSettings, "createPersonalProvider", input) as? JsonObject) ?: jsonObj()

    /** 保存一家服务商的个人配置（接口地址、接口格式、API Key、模型清单）。[metadata] 是名字（`providerName`）和是否启用（`enabled`）。返回最新视图。 */
    suspend fun savePersonalProviderOverlay(providerId: String, config: JsonObject, metadata: JsonObject? = null): JsonObject =
        (rpc.call(Channels.ProviderSettings, "savePersonalProviderOverlay", JsonPrimitive(providerId), config, metadata) as? JsonObject) ?: jsonObj()

    suspend fun deletePersonalProvider(providerId: String): JsonObject =
        (rpc.call(Channels.ProviderSettings, "deletePersonalProvider", JsonPrimitive(providerId)) as? JsonObject) ?: jsonObj()

    /** 在一家服务商下加一个自定义模型。返回最新视图。 */
    suspend fun addPersonalModel(providerId: String, modelId: String, config: JsonObject, useRecommendedConfig: Boolean = true): JsonObject =
        (rpc.call(Channels.ProviderSettings, "addPersonalModel", JsonPrimitive(providerId), JsonPrimitive(modelId), config, JsonPrimitive(useRecommendedConfig)) as? JsonObject) ?: jsonObj()

    /**
     * 保存一个模型的配置（「添加模型 / 编辑模型」弹窗的保存）。[input] 是 `SavePersonalModelDraftInput`：
     * `{ providerId, originalModelId, nextModelId, personalConfig, useRecommendedConfig?, basedOnRevision? }`。返回最新视图。
     */
    suspend fun savePersonalModelDraft(input: JsonObject): JsonObject =
        (rpc.call(Channels.ProviderSettings, "savePersonalModelDraft", input) as? JsonObject) ?: jsonObj()

    /**
     * 解析一个模型最终的配置（内置的推荐值和个人填的值合起来，缺的项用推荐值补上）。
     * [input] 是 `ResolveModelConfigInput`：`{ providerId, modelId, originalModelId?, personalConfig? }`。
     */
    suspend fun resolveModelConfig(input: JsonObject): JsonObject =
        (rpc.call(Channels.ProviderSettings, "resolveModelConfig", input) as? JsonObject) ?: jsonObj()

    suspend fun setPersonalModelEnabled(providerId: String, modelId: String, enabled: Boolean): JsonObject =
        (rpc.call(Channels.ProviderSettings, "setPersonalModelEnabled", JsonPrimitive(providerId), JsonPrimitive(modelId), JsonPrimitive(enabled)) as? JsonObject) ?: jsonObj()

    suspend fun deletePersonalModel(providerId: String, modelId: String): JsonObject =
        (rpc.call(Channels.ProviderSettings, "deletePersonalModel", JsonPrimitive(providerId), JsonPrimitive(modelId)) as? JsonObject) ?: jsonObj()

    /** 测一个模型的连通性：`{ success }` 或 `{ success: false, error: { message, code? } }`。要带一个工作区路径，没有打开的项目就用对话工作区。 */
    suspend fun testModelConnectivity(workspacePath: String, providerId: String, modelId: String): JsonObject =
        (rpc.call(Channels.ProviderSettings, "testModelConnectivity", jsonObj("workspacePath" to workspacePath, "providerId" to providerId, "modelId" to modelId)) as? JsonObject) ?: jsonObj()

    // ── 已保存的工作流（SavedWorkflowStore；上游 IZCodeAgentService 的 listSavedWorkflows 一组）────

    /** 一个组的工作流清单：`{ workflows, invalid, dir }`。项目档带 `workspacePath`，全局档带 `scope: "global"`。 */
    suspend fun listSavedWorkflows(params: JsonObject): JsonObject = (rpc.call(Channels.ZCodeAgent, "listSavedWorkflows", params) as? JsonObject) ?: jsonObj()

    /** 运行历史：`{ runs, truncated? }`，一次最多 50 条。 */
    suspend fun listSavedWorkflowRuns(params: JsonObject): JsonObject = (rpc.call(Channels.ZCodeAgent, "listSavedWorkflowRuns", params) as? JsonObject) ?: jsonObj()

    /** 一个工作流的详情：成了带 `name / path / scope / meta / script`，没成带 `reason`。 */
    suspend fun getSavedWorkflow(params: JsonObject): JsonObject = (rpc.call(Channels.ZCodeAgent, "getSavedWorkflow", params) as? JsonObject) ?: jsonObj()

    suspend fun updateSavedWorkflowMeta(params: JsonObject): JsonObject = (rpc.call(Channels.ZCodeAgent, "updateSavedWorkflowMeta", params) as? JsonObject) ?: jsonObj()

    suspend fun deleteSavedWorkflow(params: JsonObject): JsonObject = (rpc.call(Channels.ZCodeAgent, "deleteSavedWorkflow", params) as? JsonObject) ?: jsonObj()

    /** 把一个全局工作流移进项目：成了 `{ ok, from, to }`，没成 `{ ok: false, reason }`。 */
    suspend fun moveSavedWorkflow(params: JsonObject): JsonObject = (rpc.call(Channels.ZCodeAgent, "moveSavedWorkflow", params) as? JsonObject) ?: jsonObj()

    // ── 文件面板（上游 IFileService：fileService.readdir / readTextFile / readMediaPreview）──────────

    /** 一个目录下的条目 `{ name, path, type: "directory" | "file", isSymbolicLink }`，目录在前；带点开头的隐藏条目。 */
    suspend fun fileReaddir(path: String): List<JsonObject> =
        (rpc.call(Channels.File, "readdir", jsonObj("path" to path, "includeHidden" to true)) as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()

    /** 文本文件的一段 `{ path, content, offset, bytesRead, totalBytes, truncated, isBinary }`；最多读 256 KB。 */
    suspend fun fileReadText(path: String): JsonObject =
        (rpc.call(Channels.File, "readTextFile", jsonObj("path" to path, "length" to 262_144)) as? JsonObject) ?: jsonObj()

    /** 图片等媒体 `{ path, mediaType, dataBase64, totalBytes }`。 */
    suspend fun fileReadMedia(path: String): JsonObject =
        (rpc.call(Channels.File, "readMediaPreview", jsonObj("path" to path)) as? JsonObject) ?: jsonObj()
}
