package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject

/**
 * 已保存的工作流（从侧栏进的那个独立页面）的接口。读、改、删、移都是 `zcode-agent` 频道上 `zcodeAgentService` 的方法；
 * 运行和「提升为全局」是会话命令（先建会话，再发命令）。规格见 `docs/design/工作流-实现规格.md`。
 *
 * 独立服务器模式下和 Mac 版不一样的两点（规格的 §10、§11）：项目的坐标只用 `workspacePath`，不合成 workspaceIdentity
 * （合成了会被当成远程项目，那一组永远加载不出来）；「本地项目」就是本服务端的全部已打开项目。
 */
class SavedWorkflowStore {
    private var services: ZCodeServices? = null

    fun bind(services: ZCodeServices) {
        this.services = services
    }

    fun unbind() {
        services = null
    }

    private fun service(): ZCodeServices = services ?: throw IllegalStateException(StringsSettings.SERVER_ZCODE_NOT_CONNECTED)

    /** 一个能运行工作流的项目。按字段比较：页面靠「项目列表没变」来判断要不要重读，按引用比较会让它一直重读。 */
    data class Project(val id: String, val name: String, val workspacePath: String)

    /** 一组工作流读到的东西：全局是一组，每个项目一组（[project] 为 null 是全局组）。 */
    class Group(val project: Project?, val workflows: List<JsonObject>, val invalid: List<JsonObject>, val runs: List<JsonObject>, val dir: String?) {
        val global: Boolean get() = project == null
    }

    sealed interface Launch {
        /** 启动成功：[sessionId] 是刚建的会话，切过去它就活起来。 */
        class Started(val sessionId: String) : Launch

        /** 被拒：[reason] 是原因码（`launchErrorText` 认得的那几个，认不得的是 generic），[message] 是服务端的原话。 */
        class Rejected(val reason: String, val message: String?) : Launch
    }

    /** 项目档带工作区路径，全局档带 `scope: "global"`。 */
    private fun params(project: Project?, vararg extra: Pair<String, Any?>): JsonObject =
        if (project == null) jsonObj("scope" to "global", *extra) else jsonObj("workspacePath" to project.workspacePath, *extra)

    /** 一个组的清单和运行历史（上游每组各读一次；运行历史固定取最近 50 条）。 */
    suspend fun list(project: Project?): Group {
        val listed = service().listSavedWorkflows(params(project))
        // 运行历史读不到不影响清单（老版本的智能体上它会静默回空）。
        val runs = runCatching { service().listSavedWorkflowRuns(params(project, "limit" to 50)) }.getOrNull()
        return Group(project, listed.objects("workflows"), listed.objects("invalid"), runs?.objects("runs").orEmpty(), listed.str("dir"))
    }

    /** 一个工作流的详情：成了带 `name / path / scope / meta / script`，没成带 `reason`（`detail` 可能有）。 */
    suspend fun detail(project: Project?, name: String): JsonObject = service().getSavedWorkflow(params(project, "name" to name))

    /** 只改文件顶部的元数据，脚本正文原样不动。 */
    suspend fun updateMeta(project: Project?, name: String, meta: JsonObject): JsonObject =
        service().updateSavedWorkflowMeta(params(project, "name" to name, "meta" to meta))

    suspend fun delete(project: Project?, name: String): JsonObject = service().deleteSavedWorkflow(params(project, "name" to name))

    /** 把一个全局工作流移进某个项目：[project] 既是载体也是目标。 */
    suspend fun move(project: Project, name: String): JsonObject = service().moveSavedWorkflow(params(project, "name" to name))

    /**
     * 运行：先建一个空会话（不带第一条输入，用运行时的缺省模型和模式，和 Mac 版一样不复用输入框里的配置），
     * 再发启动命令。启动被拒或出错就把刚建的空会话收回（它里面一行都没有，留着就是侧栏里一个空任务）。
     * [args] 没有内容时不带这个键。
     */
    suspend fun launch(project: Project, name: String, global: Boolean, args: JsonObject?): Launch {
        val s = service()
        var created: String? = null
        try {
            val createAck = s.sendCommand(project.workspacePath, s.envelope("createSession", jsonObj("workspaceId" to project.workspacePath)), project.id)
            val sessionId = createAck.sub("result")?.str("sessionId")?.takeIf { it.isNotEmpty() }
            if (createAck.str("status") !in ACCEPTED_STATUSES || sessionId == null) {
                return Launch.Rejected("generic", createAck.str("message"))
            }
            created = sessionId
            val ack = s.sendCommand(
                project.workspacePath,
                s.envelope("startSavedWorkflow", jsonObj("name" to name, "scope" to if (global) "global" else "project", "args" to args), sessionId = sessionId),
            )
            val result = ack.sub("result")
            if (ack.str("status") in ACCEPTED_STATUSES && result?.str("type") == "startSavedWorkflow") return Launch.Started(sessionId)
            discard(s, project, sessionId)
            return Launch.Rejected(launchRejectionReason(ack.str("reasonCode")) ?: "generic", ack.str("message") ?: result?.str("message"))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            created?.let { discard(s, project, it) }
            return Launch.Rejected("generic", error.message)
        }
    }

    /** 「提升为全局」：在项目里建一个新会话，第一条消息就是那条完整的指令（自动发送）。成功返回新会话的 id。 */
    suspend fun promote(project: Project, prompt: String): String? {
        val s = service()
        val ack = s.sendCommand(
            project.workspacePath,
            s.envelope("createSession", jsonObj("workspaceId" to project.workspacePath, "firstInput" to jsonObj("text" to prompt))),
            project.id,
        )
        return ack.sub("result")?.str("sessionId")?.takeIf { ack.str("status") in ACCEPTED_STATUSES && it.isNotEmpty() }
    }

    /** 收回一个空会话；收不回也无碍（它里面没有任何内容）。 */
    private suspend fun discard(s: ZCodeServices, project: Project, sessionId: String) {
        runCatching { s.sendCommand(project.workspacePath, s.envelope("deleteSession", jsonObj(), sessionId = sessionId), project.id) }
    }

    private companion object {
        val ACCEPTED_STATUSES = setOf("accepted", "noop")
    }
}

/** 启动命令被拒时的原因码：能力缺席是 `unsupported`；以拒绝前缀打头、后缀在词表里的就是那个词；其它都不是原因码（返回 null，界面按通用错误显示）。 */
fun launchRejectionReason(reasonCode: String?): String? = when {
    reasonCode == "fault.command.capabilityUnsupported" -> "unsupported"
    reasonCode?.startsWith("fault.command.savedWorkflowStartRejected.") == true ->
        reasonCode.removePrefix("fault.command.savedWorkflowStartRejected.").takeIf { it in LAUNCH_REJECTIONS }
    else -> null
}

private val LAUNCH_REJECTIONS = setOf("invalid_name", "not_found", "invalid_args", "compile_failed", "session_busy", "start_failed")
