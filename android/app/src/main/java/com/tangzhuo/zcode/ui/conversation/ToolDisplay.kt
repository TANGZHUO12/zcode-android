package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.sub
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * 工具调用显示成「人话」（1.5.9，用户 2026-12-08 提：「桌面版执行任务时有简介，而不是一堆命令符英文」）。
 *
 * 照桌面端的做法（`packages/ui/src/ToolCallBlocks/renderers/execute.tsx`）：命令那一行显示的是**模型给这次调用写的一句意图**
 * （`input.description`，工具说明里明确要求「用平实的话说它做什么，不要照抄命令、参数和路径」），原始命令只在展开后看得到；
 * 别的工具则在行尾给「对象」——读的是哪个文件、搜的是什么词、打开的是哪个网址。种类那一栏是中文（「运行命令」「读取文件」），
 * 不是工具名原文。
 *
 * **和「折叠组头不按工具名分类」那条规矩（docs/01 A24）不冲突**：那条说的是折叠后的统计文字不能按工具名归类
 * （新加的工具会漏、会算错）。这里是把**单个**工具的名字翻成人话，**认不出的工具一律回退到「调用工具」**，
 * 永远不漏，也不参与任何统计——只是换个说法显示。
 *
 * 纯逻辑，单测在 `ToolDisplayTest.kt`。
 */
internal object ToolDisplay {
    /** 种类那一栏：几个字，中文。认不出的（MCP、插件、以后新加的）回退到「调用工具」，不显示英文工具名。 */
    fun kind(toolName: String?): String {
        val name = toolName.orEmpty()
        if (name.isEmpty()) return "调用工具"
        // MCP 工具的写法是 mcp__<服务>__<工具>：服务名就是它的种类（文档、浏览器、Python、NAS…）。
        // 内置的几个服务都有中文名，名单和 data/BuiltinMcp.kt 的 SERVER_NAMES 对齐（1.6.8 补上 zcode_adbw、zcode_cli、zcode_media：
        // 1.6.5、1.6.6 加服务时都漏了这里，对话里显示成「调用 zcode_adbw」这种；单测钉着以后新加服务漏不了）。
        // zcode_git 是 1.6.1 及之前的版本管理工具，1.6.2 起换成了真的 git 命令；这一行留着是为了旧对话还能照原样显示。
        if (name.startsWith("mcp__")) {
            val server = name.removePrefix("mcp__").substringBefore("__")
            return when {
                server.startsWith("zcode_documents") -> "文档"
                server.startsWith("zcode_browser") -> "浏览器"
                server.startsWith("zcode_git") -> "版本管理"
                server.startsWith("zcode_python") -> "Python"
                server == "zcode_adbw" -> "无线调试"
                server == "zcode_media" -> "媒体"
                server == "zcode_cli" -> "命令行工具"
                server == "nas" -> "NAS"
                server.isEmpty() -> "调用工具"
                else -> "调用 $server"
            }
        }
        return when (name) {
            "Bash", "bash", "Shell" -> "运行命令"
            "Read" -> "读取文件"
            "Write" -> "写入文件"
            "Edit", "MultiEdit", "NotebookEdit", "ApplyPatch" -> "修改文件"
            "Glob", "Grep" -> "搜索"
            "WebFetch" -> "抓取网页"
            "WebSearch" -> "搜索网页"
            "Agent", "Task" -> "子智能体"
            "Skill" -> "技能"
            "TodoWrite", "TodoRead" -> "待办"
            "SendMessage", "RespondToCoordinator" -> "发消息"
            "AskUserQuestion" -> "询问"
            "EnterPlanMode", "ExitPlanMode" -> "计划"
            "TaskOutput", "TaskStop" -> "任务"
            "CreateWorkflow", "AmendWorkflow", "FillWorkflowHole" -> "工作流"
            else -> "调用工具"
        }
    }

    /**
     * 这一行的「简介」：优先模型写的意图（[Bash] 的 `description`），其次是它的对象（文件名、搜索词、网址、技能名）。
     * 都没有就给 null（不显示，而不是把一整段参数糊上来）。
     */
    fun intent(row: ConversationRow): String? {
        val input = inputOf(row)
        // 模型写的意图：工具说明里要求它是「平实的话」，不是命令。
        field(input, "description")?.let { return clip(it) }
        // 子智能体：它自己就要求 description（3-5 个词说明派它去干什么）。
        field(input, "summary")?.let { return clip(it) }
        field(input, "file_path")?.let { return fileName(it) }
        field(input, "path")?.let { return fileName(it) }
        field(input, "notebook_path")?.let { return fileName(it) }
        field(input, "pattern")?.let { return clip(it) }
        field(input, "query")?.let { return clip(it) }
        field(input, "url")?.let { return clip(it) }
        field(input, "skill")?.let { return it }
        field(input, "name")?.let { return clip(it) }
        // 没有结构化字段（老数据只有 inputText）：命令类工具的第一行就是它的对象，其他工具不猜。
        if (input == null && isCommandTool(row.toolName)) return clip(firstLine(row.inputText))
        return null
    }

    /** 原始命令：只在展开前当次要小字显示一行（命令类工具才有；别的工具的参数展开后自己看，不糊在标题上）。 */
    fun command(row: ConversationRow): String? {
        val input = inputOf(row)
        field(input, "command")?.let { return clip(firstLine(it)) }
        field(input, "cmd")?.let { return clip(firstLine(it)) }
        // 老数据只有 inputText：命令类工具的那一行就是命令。
        return if (input == null && isCommandTool(row.toolName)) clip(firstLine(row.inputText)).takeIf { it.isNotEmpty() } else null
    }

    /** 一行完整的说明（组头用）：「运行命令 · 检查登录接口的报错」。 */
    fun line(row: ConversationRow): String {
        val kind = kind(row.toolName)
        val intent = intent(row).orEmpty()
        return if (intent.isEmpty()) kind else "$kind · $intent"
    }

    /** 命令行、脚本类工具：它们的 `inputText` 就是命令本身。 */
    private fun isCommandTool(toolName: String?): Boolean = toolName in setOf("Bash", "bash", "Shell")

    /** 行的结构化输入。可能是对象；也可能没有（流式阶段只有 inputText）。 */
    private fun inputOf(row: ConversationRow): JsonObject? = row.json.sub("input")

    /** 取一个字符串字段；空串当没有。 */
    private fun field(input: JsonObject?, name: String): String? {
        val value = input?.get(name) ?: return null
        val text = runCatching { value.jsonPrimitive.content }.getOrNull() ?: return null
        return text.trim().takeIf { it.isNotEmpty() }
    }

    private fun fileName(path: String): String = path.substringAfterLast('/').ifEmpty { path }

    /** 一行、太长截断（简介不是给人读全文的，全文在展开里）。 */
    private fun clip(text: String, limit: Int = 80): String {
        val line = text.lineSequence().firstOrNull()?.trim().orEmpty()
        return if (line.length <= limit) line else line.take(limit - 1) + "…"
    }

    private fun firstLine(text: String?): String = text.orEmpty().lineSequence().firstOrNull()?.trim().orEmpty()
}
