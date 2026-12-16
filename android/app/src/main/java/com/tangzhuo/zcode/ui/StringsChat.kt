package com.tangzhuo.zcode.ui

/**
 * 对话页的词条（区域词条文件）：以后从 ui/conversation、ui/composer 下抽出来的散落中文都放这里
 * （对话流、输入框、提及面板、工具调用的显示文字），别再往 Texts.kt 里堆。
 * 结构和 Texts.kt 一样分三段，常量名三处一一对应、顺序也一致：
 * - StringsChatTable：中文原文，逐字照搬原来写死的那句，不改写；
 * - StringsChatEn：英文，名字和中文表一一对应；
 * - StringsChat：入口，调用点写 `StringsChat.XXX`，每条按当前语言取英文表或中文表，缺英文回落中文（[uiText]）。
 *
 * 加一条要三处一起加（[UiStringsCompletenessTest] 缺一条就红），改中文也要看一眼英文。还没翻的英文先留空串，
 * 入口会回落中文；但缺内容检查不许留着空的提交。带占位符的（{count} 这些）两边用一样的名字，在用的地方替换。
 *
 * 命名：按块加前缀，全大写蛇形——对话流 `TIMELINE_`、工具调用的显示 `TOOL_`、输入框 `COMPOSER_`、提及面板 `MENTION_`……
 * 前缀后面照句子的意思起名，别用位置。上游语言包里已经有同样一句的，用 Zh 里的，不重复加。
 * 给模型看的提示语（工具说明、发给模型的模板）不进这里：这次只做界面。
 * 下半部分的面板（浏览器 `BROWSER_`、终端 `TERMINAL_`、文件和查看面板 `FILES_` / `VIEWER_`）、外壳（`SHELL_`）
 * 和启动屏（`STARTUP_`）里写死的界面文案也收在这里；设置页的在 StringsSettings。
 */

/** 对话页文案的中文原文。 */
object StringsChatTable {
    // ---- 提及面板 ----
    /** 技能来源标签里的「工作区」（原来写死在 MentionSources.skillSourceLabel 里）。 */
    const val SKILL_SOURCE_WORKSPACE = "工作区"
    const val SKILL_SOURCE_PLUGIN = "插件"
    const val SKILL_SOURCE_USER = "用户"
    /** 输入框里 @ 面板搜文件没搜成、异常又没带原因时的那一句。 */
    const val MENTION_FILE_SEARCH_FAILED = "搜索失败"
    /** 选附件时打不开用户选的那个文件（报错经「读取附件失败：{message}」给用户看）。 */
    const val ATTACHMENT_OPEN_FAILED = "无法打开文件"

    // ---- 工具调用显示成人话（ToolDisplay.kind）：种类那一栏 ----
    const val TOOL_KIND_RUN_COMMAND = "运行命令"
    const val TOOL_KIND_READ_FILE = "读取文件"
    const val TOOL_KIND_WRITE_FILE = "写入文件"
    const val TOOL_KIND_EDIT_FILE = "修改文件"
    const val TOOL_KIND_FETCH_PAGE = "抓取网页"
    const val TOOL_KIND_SEARCH_WEB = "搜索网页"
    const val TOOL_KIND_SEND_MESSAGE = "发消息"
    const val TOOL_KIND_ASK = "询问"
    const val TOOL_KIND_TASK = "任务"
    /** 认不出的工具（插件、以后新加的）回退到这一句，不显示英文工具名。 */
    const val TOOL_KIND_FALLBACK = "调用工具"
    /** 认不出的 MCP 服务：种类写成「调用 <服务名>」。 */
    const val TOOL_KIND_CALL_SERVER = "调用 {server}"
    // 内置的几个 MCP 服务各有自己的名字（浏览器、无线调试用的是 Zh / Texts 里已有的那一句，不重复加）。
    const val TOOL_KIND_DOCUMENTS = "文档"
    const val TOOL_KIND_VERSION_CONTROL = "版本管理"
    const val TOOL_KIND_MEDIA = "媒体"
    const val TOOL_KIND_CLI = "命令行工具"

    // ---- 折叠起来的那一组思考和工具调用（ToolCollapse.summarizeToolGroup）：只数个数，不按工具名分类 ----
    /** 带数量的英文要分单复数，所以 one / other 各一条；中文两条一样。 */
    const val TOOL_GROUP_EXECUTED_ONE = "已执行 {count} 项"
    const val TOOL_GROUP_EXECUTED_OTHER = "已执行 {count} 项"
    const val TOOL_GROUP_REASONING_EXECUTED_ONE = "思考 + 已执行 {count} 项"
    const val TOOL_GROUP_REASONING_EXECUTED_OTHER = "思考 + 已执行 {count} 项"
    /** 组头后面补的那半句（「已执行 3 项，2 个出错」），英文不分单复数，一条就够。 */
    const val TOOL_GROUP_FAILED_SUFFIX = "，{count} 个出错"

    // ---- 对话流（Timeline）：轮头的来历、居中的时间线标记 ----
    const val TIMELINE_ORIGIN_BACKGROUND_RESULT = "后台任务结果"
    const val TIMELINE_ORIGIN_GOAL_CONTINUATION = "目标续跑"
    const val TIMELINE_ORIGIN_EDIT_RERUN = "编辑后重跑"
    const val TIMELINE_MARKER_MODEL_CHANGE = "切换模型：{model}"
    const val TIMELINE_MARKER_GOAL = "目标：{objective}"
    const val TIMELINE_MARKER_FORK_CREATED = "从这里分叉出新任务"
    const val TIMELINE_MARKER_FORK_NOTICE = "由另一个任务分叉而来"
    const val TIMELINE_MARKER_WORKTREE_CREATED = "已创建工作树：{path}"

    // ---- 钩子浮窗、活动面板 ----
    /** 被阻止的钩子后面跟的「：原因」（上游 reason span）。 */
    const val HOOK_BLOCK_REASON = "：{reason}"
    /** 活动面板里一行列出几个子智能体时的分隔符。 */
    const val STATUS_ACTOR_SEPARATOR = "、"

    // ---- 等用户处理的卡片（Interactions）----
    const val INTERACTION_ANSWER_PLACEHOLDER = "输入你的回答"

    // ---- 撤销文件改动前预检里「不能安全撤销」的原因（FileSummary.rewindReason）----
    const val REWIND_REASON_BASH_IGNORED = "bash/shell 修改已忽略"
    const val REWIND_REASON_CHECKPOINT_MISSING = "缺少 checkpoint"
    const val REWIND_REASON_CHECKPOINT_UNREADABLE = "无法读取 checkpoint"
    const val REWIND_REASON_EXTERNAL_MODIFIED = "当前文件已被外部修改"
    const val REWIND_REASON_FILE_READ_FAILED = "无法读取当前文件"
    const val REWIND_REASON_UNSUPPORTED_CHECKPOINT = "旧 checkpoint 无法安全还原"

    // ---- 浏览器面板：用户按「截图」「录屏」失败时，提示里「没截到：{reason}」的原因 ----
    const val BROWSER_PAGE_NOT_SHOWN = "浏览器里的页面现在没在显示（App 要在前台，浏览器面板要打开着）"
    const val BROWSER_NO_FRAME_RECORDED = "没有录到任何画面：录屏时浏览器里的页面要在屏幕上显示着"
    /** 「存到下载文件夹」没存成时，原因跟在后面（原文是 Texts.FILE_SAVE_FAILED 后面直接拼的一对全角括号）。 */
    const val FILE_SAVE_FAILED_WITH_REASON = "{message}（{reason}）"

    // ---- 终端 ----
    /** 终端面板上「引擎还没起来」的说明。 */
    const val TERMINAL_SERVICE_DOWN_HINT = "终端服务还没起来。等引擎就绪，或者到「设置 → 终端」里看一下。"
    /** 终端自检（AppModel.probeTerminal）带回来的原因，显示在设置 → 终端的开关下面。 */
    const val TERMINAL_SERVICE_DOWN = "终端服务还没起来"
    const val TERMINAL_SERVICE_NO_ANSWER = "终端服务没有回答"
    const val TERMINAL_GUARD_MISSING = "护栏没装上，不能开"
    const val TERMINAL_PHONE_UNSUPPORTED = "这台手机开不了终端"
    const val TERMINAL_PHONE_UNSUPPORTED_REASON = "这台手机开不了终端：{reason}"
    const val TERMINAL_SERVICE_UNREADABLE_ANSWER = "终端服务回答看不懂：{reason}"

    // ---- 文件、查看面板 ----
    /** 文件面板根目录读不出来时，原因跟在「读取失败」后面（原文是 Zh.WORKSPACE_FILE_TREE_READ_FAILED 后面直接拼的全角冒号）。 */
    const val FILES_READ_FAILED_DETAIL = "{message}：{reason}"
    const val VIEWER_AUDIO_PLAY = "播放"
    /** 音频文件名后面括号里的三句（原文是直接拼在文件名后面的全角括号；英文前面带一个空格）。 */
    const val VIEWER_AUDIO_FAILED_SUFFIX = "（这个文件放不了：格式不支持，或者文件坏了）"
    const val VIEWER_AUDIO_PREPARING_SUFFIX = "（正在准备…）"
    const val VIEWER_AUDIO_DURATION_SUFFIX = "（{seconds} 秒）"
    const val VIEWER_AUDIO_EDIT_HINT = "音频处理（裁剪、混音、转码）让模型用 media 技能里的 audio_edit。"

    // ---- 外壳：项目列表页「已归档任务」后面括号里的个数 ----
    const val SHELL_ARCHIVED_COUNT = "{label}（{count}）"

    // ---- 启动屏（MainActivity）：标题下面的一行状态、引擎停了之后的按钮 ----
    const val STARTUP_ENGINE_STOPPED = "引擎已停止"
    const val STARTUP_CONNECTING = "正在连接 ZCode…"
    const val STARTUP_STARTING = "正在启动 ZCode…"
    const val STARTUP_ATTEMPT = "第 {count} 次尝试"
    const val STARTUP_SETUP_RETRYING = "准备失败，正在重试：{reason}"
    const val STARTUP_START_ENGINE = "启动引擎"
}

/** 对话页文案的英文。 */
object StringsChatEn {
    // ---- 提及面板 ----
    const val SKILL_SOURCE_WORKSPACE = "Workspace"
    const val SKILL_SOURCE_PLUGIN = "Plugin"
    const val SKILL_SOURCE_USER = "User"
    const val MENTION_FILE_SEARCH_FAILED = "Search failed"
    const val ATTACHMENT_OPEN_FAILED = "Couldn't open the file"

    // ---- 工具调用显示成人话（ToolDisplay.kind）：种类那一栏 ----
    const val TOOL_KIND_RUN_COMMAND = "Run command"
    const val TOOL_KIND_READ_FILE = "Read file"
    const val TOOL_KIND_WRITE_FILE = "Write file"
    const val TOOL_KIND_EDIT_FILE = "Edit file"
    const val TOOL_KIND_FETCH_PAGE = "Fetch page"
    const val TOOL_KIND_SEARCH_WEB = "Search web"
    const val TOOL_KIND_SEND_MESSAGE = "Send message"
    const val TOOL_KIND_ASK = "Ask"
    const val TOOL_KIND_TASK = "Task"
    const val TOOL_KIND_FALLBACK = "Tool call"
    const val TOOL_KIND_CALL_SERVER = "Tool call: {server}"
    const val TOOL_KIND_DOCUMENTS = "Documents"
    const val TOOL_KIND_VERSION_CONTROL = "Version control"
    const val TOOL_KIND_MEDIA = "Media"
    const val TOOL_KIND_CLI = "CLI tools"

    // ---- 折叠起来的那一组思考和工具调用（ToolCollapse.summarizeToolGroup）：只数个数，不按工具名分类 ----
    const val TOOL_GROUP_EXECUTED_ONE = "Ran {count} step"
    const val TOOL_GROUP_EXECUTED_OTHER = "Ran {count} steps"
    const val TOOL_GROUP_REASONING_EXECUTED_ONE = "Reasoning + ran {count} step"
    const val TOOL_GROUP_REASONING_EXECUTED_OTHER = "Reasoning + ran {count} steps"
    const val TOOL_GROUP_FAILED_SUFFIX = ", {count} failed"

    // ---- 对话流（Timeline）：轮头的来历、居中的时间线标记 ----
    const val TIMELINE_ORIGIN_BACKGROUND_RESULT = "Background task result"
    const val TIMELINE_ORIGIN_GOAL_CONTINUATION = "Goal continuation"
    const val TIMELINE_ORIGIN_EDIT_RERUN = "Rerun after edit"
    const val TIMELINE_MARKER_MODEL_CHANGE = "Switched model: {model}"
    const val TIMELINE_MARKER_GOAL = "Goal: {objective}"
    const val TIMELINE_MARKER_FORK_CREATED = "New task forked from here"
    const val TIMELINE_MARKER_FORK_NOTICE = "Forked from another task"
    const val TIMELINE_MARKER_WORKTREE_CREATED = "Worktree created: {path}"

    // ---- 钩子浮窗、活动面板 ----
    const val HOOK_BLOCK_REASON = ": {reason}"
    const val STATUS_ACTOR_SEPARATOR = ", "

    // ---- 等用户处理的卡片（Interactions）----
    const val INTERACTION_ANSWER_PLACEHOLDER = "Enter your answer"

    // ---- 撤销文件改动前预检里「不能安全撤销」的原因（FileSummary.rewindReason）----
    const val REWIND_REASON_BASH_IGNORED = "bash/shell changes ignored"
    const val REWIND_REASON_CHECKPOINT_MISSING = "Checkpoint missing"
    const val REWIND_REASON_CHECKPOINT_UNREADABLE = "Checkpoint can't be read"
    const val REWIND_REASON_EXTERNAL_MODIFIED = "File was modified externally"
    const val REWIND_REASON_FILE_READ_FAILED = "Current file can't be read"
    const val REWIND_REASON_UNSUPPORTED_CHECKPOINT = "This checkpoint is too old to restore safely"

    // ---- 浏览器面板：用户按「截图」「录屏」失败时，提示里「没截到：{reason}」的原因 ----
    const val BROWSER_PAGE_NOT_SHOWN = "The page in the browser isn't on screen right now (the app must be in the foreground with the browser panel open)"
    const val BROWSER_NO_FRAME_RECORDED = "No frames were recorded: the browser page must be on screen while recording"
    const val FILE_SAVE_FAILED_WITH_REASON = "{message} ({reason})"

    // ---- 终端 ----
    const val TERMINAL_SERVICE_DOWN_HINT = "The terminal service isn't up yet. Wait for the engine to be ready, or check Settings → Terminal."
    const val TERMINAL_SERVICE_DOWN = "The terminal service isn't up yet"
    const val TERMINAL_SERVICE_NO_ANSWER = "The terminal service did not respond"
    const val TERMINAL_GUARD_MISSING = "Guard rails aren't installed, so it can't be turned on"
    const val TERMINAL_PHONE_UNSUPPORTED = "The terminal can't run on this phone"
    const val TERMINAL_PHONE_UNSUPPORTED_REASON = "The terminal can't run on this phone: {reason}"
    const val TERMINAL_SERVICE_UNREADABLE_ANSWER = "Couldn't understand the terminal service's answer: {reason}"

    // ---- 文件、查看面板 ----
    const val FILES_READ_FAILED_DETAIL = "{message}: {reason}"
    const val VIEWER_AUDIO_PLAY = "Play"
    // 音频文件名后面括号里的三句：英文前面带一个空格。
    const val VIEWER_AUDIO_FAILED_SUFFIX = " (can't play this file: the format isn't supported, or the file is damaged)"
    const val VIEWER_AUDIO_PREPARING_SUFFIX = " (preparing…)"
    const val VIEWER_AUDIO_DURATION_SUFFIX = " ({seconds}s)"
    const val VIEWER_AUDIO_EDIT_HINT = "For audio editing (trimming, mixing, transcoding), have the model use audio_edit in the media skill."

    // ---- 外壳：项目列表页「已归档任务」后面括号里的个数 ----
    const val SHELL_ARCHIVED_COUNT = "{label} ({count})"

    // ---- 启动屏（MainActivity）：标题下面的一行状态、引擎停了之后的按钮 ----
    const val STARTUP_ENGINE_STOPPED = "Engine stopped"
    const val STARTUP_CONNECTING = "Connecting to ZCode…"
    const val STARTUP_STARTING = "Starting ZCode…"
    const val STARTUP_ATTEMPT = "Attempt {count}"
    const val STARTUP_SETUP_RETRYING = "Setup failed, retrying: {reason}"
    const val STARTUP_START_ENGINE = "Start engine"
}

/** 对话页文案入口：调用点一律从这里取，切语言不用改调用点。 */
object StringsChat {
    val SKILL_SOURCE_WORKSPACE get() = uiText(StringsChatTable.SKILL_SOURCE_WORKSPACE, StringsChatEn.SKILL_SOURCE_WORKSPACE)
    val SKILL_SOURCE_PLUGIN get() = uiText(StringsChatTable.SKILL_SOURCE_PLUGIN, StringsChatEn.SKILL_SOURCE_PLUGIN)
    val SKILL_SOURCE_USER get() = uiText(StringsChatTable.SKILL_SOURCE_USER, StringsChatEn.SKILL_SOURCE_USER)
    val MENTION_FILE_SEARCH_FAILED get() = uiText(StringsChatTable.MENTION_FILE_SEARCH_FAILED, StringsChatEn.MENTION_FILE_SEARCH_FAILED)
    val ATTACHMENT_OPEN_FAILED get() = uiText(StringsChatTable.ATTACHMENT_OPEN_FAILED, StringsChatEn.ATTACHMENT_OPEN_FAILED)
    val TOOL_KIND_RUN_COMMAND get() = uiText(StringsChatTable.TOOL_KIND_RUN_COMMAND, StringsChatEn.TOOL_KIND_RUN_COMMAND)
    val TOOL_KIND_READ_FILE get() = uiText(StringsChatTable.TOOL_KIND_READ_FILE, StringsChatEn.TOOL_KIND_READ_FILE)
    val TOOL_KIND_WRITE_FILE get() = uiText(StringsChatTable.TOOL_KIND_WRITE_FILE, StringsChatEn.TOOL_KIND_WRITE_FILE)
    val TOOL_KIND_EDIT_FILE get() = uiText(StringsChatTable.TOOL_KIND_EDIT_FILE, StringsChatEn.TOOL_KIND_EDIT_FILE)
    val TOOL_KIND_FETCH_PAGE get() = uiText(StringsChatTable.TOOL_KIND_FETCH_PAGE, StringsChatEn.TOOL_KIND_FETCH_PAGE)
    val TOOL_KIND_SEARCH_WEB get() = uiText(StringsChatTable.TOOL_KIND_SEARCH_WEB, StringsChatEn.TOOL_KIND_SEARCH_WEB)
    val TOOL_KIND_SEND_MESSAGE get() = uiText(StringsChatTable.TOOL_KIND_SEND_MESSAGE, StringsChatEn.TOOL_KIND_SEND_MESSAGE)
    val TOOL_KIND_ASK get() = uiText(StringsChatTable.TOOL_KIND_ASK, StringsChatEn.TOOL_KIND_ASK)
    val TOOL_KIND_TASK get() = uiText(StringsChatTable.TOOL_KIND_TASK, StringsChatEn.TOOL_KIND_TASK)
    val TOOL_KIND_FALLBACK get() = uiText(StringsChatTable.TOOL_KIND_FALLBACK, StringsChatEn.TOOL_KIND_FALLBACK)
    val TOOL_KIND_CALL_SERVER get() = uiText(StringsChatTable.TOOL_KIND_CALL_SERVER, StringsChatEn.TOOL_KIND_CALL_SERVER)
    val TOOL_KIND_DOCUMENTS get() = uiText(StringsChatTable.TOOL_KIND_DOCUMENTS, StringsChatEn.TOOL_KIND_DOCUMENTS)
    val TOOL_KIND_VERSION_CONTROL get() = uiText(StringsChatTable.TOOL_KIND_VERSION_CONTROL, StringsChatEn.TOOL_KIND_VERSION_CONTROL)
    val TOOL_KIND_MEDIA get() = uiText(StringsChatTable.TOOL_KIND_MEDIA, StringsChatEn.TOOL_KIND_MEDIA)
    val TOOL_KIND_CLI get() = uiText(StringsChatTable.TOOL_KIND_CLI, StringsChatEn.TOOL_KIND_CLI)
    val TOOL_GROUP_EXECUTED_ONE get() = uiText(StringsChatTable.TOOL_GROUP_EXECUTED_ONE, StringsChatEn.TOOL_GROUP_EXECUTED_ONE)
    val TOOL_GROUP_EXECUTED_OTHER get() = uiText(StringsChatTable.TOOL_GROUP_EXECUTED_OTHER, StringsChatEn.TOOL_GROUP_EXECUTED_OTHER)
    val TOOL_GROUP_REASONING_EXECUTED_ONE get() = uiText(StringsChatTable.TOOL_GROUP_REASONING_EXECUTED_ONE, StringsChatEn.TOOL_GROUP_REASONING_EXECUTED_ONE)
    val TOOL_GROUP_REASONING_EXECUTED_OTHER get() = uiText(StringsChatTable.TOOL_GROUP_REASONING_EXECUTED_OTHER, StringsChatEn.TOOL_GROUP_REASONING_EXECUTED_OTHER)
    val TOOL_GROUP_FAILED_SUFFIX get() = uiText(StringsChatTable.TOOL_GROUP_FAILED_SUFFIX, StringsChatEn.TOOL_GROUP_FAILED_SUFFIX)
    val TIMELINE_ORIGIN_BACKGROUND_RESULT get() = uiText(StringsChatTable.TIMELINE_ORIGIN_BACKGROUND_RESULT, StringsChatEn.TIMELINE_ORIGIN_BACKGROUND_RESULT)
    val TIMELINE_ORIGIN_GOAL_CONTINUATION get() = uiText(StringsChatTable.TIMELINE_ORIGIN_GOAL_CONTINUATION, StringsChatEn.TIMELINE_ORIGIN_GOAL_CONTINUATION)
    val TIMELINE_ORIGIN_EDIT_RERUN get() = uiText(StringsChatTable.TIMELINE_ORIGIN_EDIT_RERUN, StringsChatEn.TIMELINE_ORIGIN_EDIT_RERUN)
    val TIMELINE_MARKER_MODEL_CHANGE get() = uiText(StringsChatTable.TIMELINE_MARKER_MODEL_CHANGE, StringsChatEn.TIMELINE_MARKER_MODEL_CHANGE)
    val TIMELINE_MARKER_GOAL get() = uiText(StringsChatTable.TIMELINE_MARKER_GOAL, StringsChatEn.TIMELINE_MARKER_GOAL)
    val TIMELINE_MARKER_FORK_CREATED get() = uiText(StringsChatTable.TIMELINE_MARKER_FORK_CREATED, StringsChatEn.TIMELINE_MARKER_FORK_CREATED)
    val TIMELINE_MARKER_FORK_NOTICE get() = uiText(StringsChatTable.TIMELINE_MARKER_FORK_NOTICE, StringsChatEn.TIMELINE_MARKER_FORK_NOTICE)
    val TIMELINE_MARKER_WORKTREE_CREATED get() = uiText(StringsChatTable.TIMELINE_MARKER_WORKTREE_CREATED, StringsChatEn.TIMELINE_MARKER_WORKTREE_CREATED)
    val HOOK_BLOCK_REASON get() = uiText(StringsChatTable.HOOK_BLOCK_REASON, StringsChatEn.HOOK_BLOCK_REASON)
    val STATUS_ACTOR_SEPARATOR get() = uiText(StringsChatTable.STATUS_ACTOR_SEPARATOR, StringsChatEn.STATUS_ACTOR_SEPARATOR)
    val INTERACTION_ANSWER_PLACEHOLDER get() = uiText(StringsChatTable.INTERACTION_ANSWER_PLACEHOLDER, StringsChatEn.INTERACTION_ANSWER_PLACEHOLDER)
    val REWIND_REASON_BASH_IGNORED get() = uiText(StringsChatTable.REWIND_REASON_BASH_IGNORED, StringsChatEn.REWIND_REASON_BASH_IGNORED)
    val REWIND_REASON_CHECKPOINT_MISSING get() = uiText(StringsChatTable.REWIND_REASON_CHECKPOINT_MISSING, StringsChatEn.REWIND_REASON_CHECKPOINT_MISSING)
    val REWIND_REASON_CHECKPOINT_UNREADABLE get() = uiText(StringsChatTable.REWIND_REASON_CHECKPOINT_UNREADABLE, StringsChatEn.REWIND_REASON_CHECKPOINT_UNREADABLE)
    val REWIND_REASON_EXTERNAL_MODIFIED get() = uiText(StringsChatTable.REWIND_REASON_EXTERNAL_MODIFIED, StringsChatEn.REWIND_REASON_EXTERNAL_MODIFIED)
    val REWIND_REASON_FILE_READ_FAILED get() = uiText(StringsChatTable.REWIND_REASON_FILE_READ_FAILED, StringsChatEn.REWIND_REASON_FILE_READ_FAILED)
    val REWIND_REASON_UNSUPPORTED_CHECKPOINT get() = uiText(StringsChatTable.REWIND_REASON_UNSUPPORTED_CHECKPOINT, StringsChatEn.REWIND_REASON_UNSUPPORTED_CHECKPOINT)
    val BROWSER_PAGE_NOT_SHOWN get() = uiText(StringsChatTable.BROWSER_PAGE_NOT_SHOWN, StringsChatEn.BROWSER_PAGE_NOT_SHOWN)
    val BROWSER_NO_FRAME_RECORDED get() = uiText(StringsChatTable.BROWSER_NO_FRAME_RECORDED, StringsChatEn.BROWSER_NO_FRAME_RECORDED)
    val FILE_SAVE_FAILED_WITH_REASON get() = uiText(StringsChatTable.FILE_SAVE_FAILED_WITH_REASON, StringsChatEn.FILE_SAVE_FAILED_WITH_REASON)
    val TERMINAL_SERVICE_DOWN_HINT get() = uiText(StringsChatTable.TERMINAL_SERVICE_DOWN_HINT, StringsChatEn.TERMINAL_SERVICE_DOWN_HINT)
    val TERMINAL_SERVICE_DOWN get() = uiText(StringsChatTable.TERMINAL_SERVICE_DOWN, StringsChatEn.TERMINAL_SERVICE_DOWN)
    val TERMINAL_SERVICE_NO_ANSWER get() = uiText(StringsChatTable.TERMINAL_SERVICE_NO_ANSWER, StringsChatEn.TERMINAL_SERVICE_NO_ANSWER)
    val TERMINAL_GUARD_MISSING get() = uiText(StringsChatTable.TERMINAL_GUARD_MISSING, StringsChatEn.TERMINAL_GUARD_MISSING)
    val TERMINAL_PHONE_UNSUPPORTED get() = uiText(StringsChatTable.TERMINAL_PHONE_UNSUPPORTED, StringsChatEn.TERMINAL_PHONE_UNSUPPORTED)
    val TERMINAL_PHONE_UNSUPPORTED_REASON get() = uiText(StringsChatTable.TERMINAL_PHONE_UNSUPPORTED_REASON, StringsChatEn.TERMINAL_PHONE_UNSUPPORTED_REASON)
    val TERMINAL_SERVICE_UNREADABLE_ANSWER get() = uiText(StringsChatTable.TERMINAL_SERVICE_UNREADABLE_ANSWER, StringsChatEn.TERMINAL_SERVICE_UNREADABLE_ANSWER)
    val FILES_READ_FAILED_DETAIL get() = uiText(StringsChatTable.FILES_READ_FAILED_DETAIL, StringsChatEn.FILES_READ_FAILED_DETAIL)
    val VIEWER_AUDIO_PLAY get() = uiText(StringsChatTable.VIEWER_AUDIO_PLAY, StringsChatEn.VIEWER_AUDIO_PLAY)
    val VIEWER_AUDIO_FAILED_SUFFIX get() = uiText(StringsChatTable.VIEWER_AUDIO_FAILED_SUFFIX, StringsChatEn.VIEWER_AUDIO_FAILED_SUFFIX)
    val VIEWER_AUDIO_PREPARING_SUFFIX get() = uiText(StringsChatTable.VIEWER_AUDIO_PREPARING_SUFFIX, StringsChatEn.VIEWER_AUDIO_PREPARING_SUFFIX)
    val VIEWER_AUDIO_DURATION_SUFFIX get() = uiText(StringsChatTable.VIEWER_AUDIO_DURATION_SUFFIX, StringsChatEn.VIEWER_AUDIO_DURATION_SUFFIX)
    val VIEWER_AUDIO_EDIT_HINT get() = uiText(StringsChatTable.VIEWER_AUDIO_EDIT_HINT, StringsChatEn.VIEWER_AUDIO_EDIT_HINT)
    val SHELL_ARCHIVED_COUNT get() = uiText(StringsChatTable.SHELL_ARCHIVED_COUNT, StringsChatEn.SHELL_ARCHIVED_COUNT)
    val STARTUP_ENGINE_STOPPED get() = uiText(StringsChatTable.STARTUP_ENGINE_STOPPED, StringsChatEn.STARTUP_ENGINE_STOPPED)
    val STARTUP_CONNECTING get() = uiText(StringsChatTable.STARTUP_CONNECTING, StringsChatEn.STARTUP_CONNECTING)
    val STARTUP_STARTING get() = uiText(StringsChatTable.STARTUP_STARTING, StringsChatEn.STARTUP_STARTING)
    val STARTUP_ATTEMPT get() = uiText(StringsChatTable.STARTUP_ATTEMPT, StringsChatEn.STARTUP_ATTEMPT)
    val STARTUP_SETUP_RETRYING get() = uiText(StringsChatTable.STARTUP_SETUP_RETRYING, StringsChatEn.STARTUP_SETUP_RETRYING)
    val STARTUP_START_ENGINE get() = uiText(StringsChatTable.STARTUP_START_ENGINE, StringsChatEn.STARTUP_START_ENGINE)
}
