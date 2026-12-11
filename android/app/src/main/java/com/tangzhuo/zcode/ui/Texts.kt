package com.tangzhuo.zcode.ui

/**
 * 界面文案。取自 ZCode 的中文语言包（`packages/ui/src/i18n/locales/zh-CN.ts`），
 * 每个常量后面注明词条 id，方便对照和以后做多语言。
 */
object Texts {
    const val NEW_TASK = "新建任务" // taskList.untitled / workspaceSidebar.newConversation
    const val TASK_LIST = "任务列表" // taskList.title
    // ---- Q25 版的外壳（左侧 dock、项目列表页、个人中心）自己的文案，Mac 版没有对应的词条 ----
    const val PROJECT_LIST = "项目列表"
    const val ACCOUNT_CENTER = "个人中心"
    /** 项目列表页右边下拉的占位：还没打开这个项目里的哪个任务。 */
    const val PICK_TASK = "选择任务"
    const val PROJECT_EMPTY_TASKS = "这个项目里还没有任务"
    const val TASK_COUNT = "{count} 个任务"
    /** 项目列表页的第一个标签页。另外两个（预览、文件）用的是面板的名字。 */
    const val TAB_CONVERSATION = "对话"
    /** 登录：授权网页在 App 内的页面里打开（不再是「浏览器授权登录」），这两个是那一页上的文案。 */
    const val OAUTH_LOGIN = "授权登录"
    const val OAUTH_BACK = "返回"
    /** 选项目的菜单里那一项（原来在侧栏「任务列表」标题右边是一个加号）。 */
    const val NEW_WORKSPACE = "新建工作区"
    const val PROJECT_PICK_PROMPT = "选择项目"
    // 设置 → 常规最底下的版本号（用户 2026-12-04 要求加的；Mac 版这一页没有）。
    const val APP_VERSION = "版本 {version}"
    // 版本号旁边的检查更新（用户 2026-12-06 要求加的）：清单在腾讯云 COS 上，下载后交给系统安装器。
    const val UPDATE_CHECK = "检查更新"
    const val UPDATE_DESCRIPTION = "有新版本时可以在这里下载并安装"
    const val UPDATE_CHECKING = "正在检查…"
    const val UPDATE_UP_TO_DATE = "已是最新版本"
    const val UPDATE_AVAILABLE = "发现新版本 {version}"
    const val UPDATE_DOWNLOAD = "下载更新"
    const val UPDATE_DOWNLOADING = "正在下载更新…"
    const val UPDATE_DOWNLOADED = "下载完成。点「安装更新」后系统会弹确认框，点「安装」才会更新"
    const val UPDATE_INSTALL = "安装更新"
    const val UPDATE_FAILED = "检查更新失败"
    const val UPDATE_OPEN_PERMISSION = "去打开"
    const val UPDATE_NEED_PERMISSION = "要安装更新，需要先在「设置 → 权限 → 开发」里打开「安装自己编出来的 App」。"
    // 自动提示更新（用户 2026-12-09 要求）：关掉重开的时候发现有新版本弹一次；同一个新版本只提示一次，装了新版本之后重新计数。
    const val UPDATE_PROMPT_TITLE = "发现新版本 {version}"
    const val UPDATE_PROMPT_BODY = "可以现在更新；以后也能到「设置 → 常规」里更新。这个版本只提醒这一次。"
    const val UPDATE_PROMPT_LATER = "以后再说"
    const val UPDATE_PROMPT_GO = "去更新"
    // 工作流详情里的脚本（安卓版自己的：Mac 版是一个限高的只读代码块，这里长的先只显示前面几十行）。
    const val SHOW_ALL_LINES = "展开全部"
    const val SHOW_FEWER_LINES = "只显示前面几行"
    const val PLUGIN_MARKET = "插件市场" // workspace.openPluginsSettings
    const val RENAME_TASK = "重命名任务" // taskList.rename
    const val PIN_TASK = "置顶任务" // taskList.pin
    const val UNPIN_TASK = "取消置顶任务" // taskList.unpin
    const val ARCHIVE_TASK = "归档任务" // taskList.archive
    const val UNARCHIVE_TASK = "取消归档任务" // taskList.unarchive
    const val MARK_UNREAD = "标记为未读" // taskList.markAsUnread
    const val ARCHIVED_TASKS = "已归档任务" // 侧栏里的归档分组标题

    const val DELETE = "删除" // common.delete
    const val SAVE = "保存" // common.save
    const val CANCEL = "取消" // common.cancel
    const val CONFIRM = "确认" // common.confirm
    const val CLOSE = "关闭" // common.close
    const val COPY = "复制" // chat.message.copy
    const val SETTINGS = "设置" // settings.title
    const val MORE = "更多" // common.more

    const val SEND = "发送" // chat.send
    const val STOP = "停止生成" // chat.stop
    const val THINKING = "正在思考" // chat.reasoning.thinking
    const val NEED_PERMISSION = "需要权限" // chat.permission.title
    const val AWAITING_APPROVAL = "等待确认" // chat.permission.awaitingApproval
    const val ALLOW = "允许" // chat.permission.approve
    const val ALLOW_ALWAYS = "始终允许" // chat.permission.approveAlways
    const val DENY = "拒绝" // chat.permission.deny
    const val SELECT_MODEL = "选择模型" // chat.toolbar.model.label
    const val THOUGHT_LEVEL = "推理强度" // chat.toolbar.thoughtLevel.label
    const val SWITCH_MODE = "切换模式" // chat.toolbar.mode.label
    const val ATTACHMENT = "附件" // chat.composer.attachment
    const val ADD = "添加" // chat.composer.addSection
    const val ENQUEUE = "加入队列" // chat.queue.enqueue
    const val QUEUE_TITLE = "待发送消息" // chat.queue.title

    // 输入框的占位文字（lib/chatPlaceholder.ts 按状态挑一条）
    const val PLACEHOLDER_NEW_TASK = "向 ZCode 提问，使用 @ 添加上下文，使用 / 选择命令或能力" // chat.placeholder.newTask
    const val PLACEHOLDER_FOLLOW_UP = "提出后续修改要求" // chat.placeholder.followUpAsk
    const val PLACEHOLDER_QUEUE = "继续输入以排队后续修改" // chat.placeholder.followUpQueue

    // 「+」号菜单
    const val ACTION_MENU = "添加上下文" // chat.composer.actionMenu
    const val GOAL = "目标" // chat.goalBanner.label
    const val ADD_WORKFLOW = "工作流" // chat.composer.addWorkflow
    const val SHORTCUT_CONTEXT = "添加上下文" // chat.composer.contextShortcut
    const val SHORTCUT_CAPABILITY = "选择能力" // chat.composer.capabilityShortcut
    const val SHORTCUT_SKILL = "选择技能" // chat.composer.skillShortcut
    const val CONTEXT_SEARCH_HINT = "输入内容以搜索插件、文件和对话" // chat.composer.contextSearchHint

    // 提及面板
    const val MENTION_TITLE = "提及" // chat.mention.title
    const val MENTION_SEARCH_HINT = "输入内容以搜索插件、文件或对话" // chat.mention.searchHint
    const val SESSIONS_SEARCH_HINT = "输入内容以搜索近期会话" // chat.mention.sessions.searchHint
    const val SKILLS_SEARCH_HINT = "输入内容以搜索技能" // chat.mention.skills.searchHint
    const val MENTION_EMPTY_RESULTS = "没有匹配的提及结果" // chat.mention.emptyResults
    const val CATEGORY_LOADING = "搜索中..." // chat.mention.category.loading
    const val GROUP_FILES = "文件" // chat.mention.files.title
    const val GROUP_FILES_EMPTY = "没有匹配的文件" // chat.mention.files.empty
    const val GROUP_SKILLS = "技能" // chat.mention.skills.title
    const val GROUP_SKILLS_EMPTY = "没有匹配的技能" // chat.mention.skills.empty
    const val GROUP_SUBAGENTS = "子智能体" // chat.mention.subagents.title
    const val GROUP_SUBAGENTS_EMPTY = "没有匹配的子智能体" // chat.mention.subagents.empty
    const val GROUP_SESSIONS = "会话" // chat.mention.sessions.title
    const val GROUP_SESSIONS_EMPTY = "没有匹配的近期会话" // chat.mention.sessions.empty
    const val GROUP_PLUGINS = "插件" // chat.mention.plugins.title
    const val GROUP_PLUGINS_EMPTY = "没有可引用的插件" // chat.mention.plugins.empty
    const val PLUGIN_CONFLICT = "同名插件冲突，暂不可引用" // chat.mention.plugins.conflict
    const val UNGROUPED_TASKS = "未分组任务" // project.tasks
    const val SLASH_TITLE = "命令与能力" // chat.slash.title
    const val SLASH_SEARCH_HINT = "输入内容以搜索命令、技能或子智能体" // chat.slash.searchHint
    const val GROUP_COMMANDS = "命令" // chat.slash.commands.title
    const val SLASH_EMPTY_UNAVAILABLE = "没有匹配的命令" // chat.slash.emptyUnavailable
    const val SLASH_EMPTY_RESULTS = "没有匹配的 slash command" // chat.slash.emptyResults
    const val STROKE_COUNT = "{count} 条笔画" // chat.mention.whiteboards.strokeCount

    // 附件
    const val ATTACHMENTS_MAX = "最多只能添加 {count} 个附件" // chat.attachments.maxFiles
    const val ATTACHMENT_TOO_LARGE = "附件不能超过 {sizeMb} MB" // chat.attachments.maxFileSize
    const val ATTACHMENT_READ_FAILED = "读取附件失败：{message}" // chat.attachments.readFailed
    const val REMOVE_ATTACHMENT = "移除附件" // chat.attachments.remove
    const val UPLOAD_WAITING_SESSION = "正在等待会话" // chat.attachments.upload.waitingSession
    const val UPLOAD_QUEUED = "等待上传" // chat.attachments.upload.queued
    const val UPLOAD_UPLOADING = "正在上传 {progress}%" // chat.attachments.upload.uploading
    const val UPLOAD_COMMITTING = "正在完成上传" // chat.attachments.upload.committing
    const val UPLOAD_READY = "上传完成" // chat.attachments.upload.ready
    const val UPLOAD_FAILED = "上传失败：{message}" // chat.attachments.upload.failed
    const val UPLOAD_RETRY = "重试上传" // chat.attachments.upload.retry

    // 协作模式菜单和计划标记（mode.label.* / mode.description.*）
    const val MODE_BUILD = "变更前确认" // mode.label.glm.build
    const val MODE_BUILD_DESCRIPTION = "改文件前先问我。" // mode.description.glm.build
    const val MODE_GUARDED = "自主模式" // mode.label.glm.guarded
    const val MODE_GUARDED_DESCRIPTION = "在有风险时询问" // mode.description.glm.guarded
    const val MODE_YOLO = "完全访问" // mode.label.glm.yolo
    const val MODE_YOLO_DESCRIPTION = "减少确认次数。" // mode.description.glm.yolo
    const val MODE_EDIT = "自动编辑" // mode.label.glm.edit
    const val MODE_PLAN = "计划模式" // mode.label.glm.plan
    const val MODE_PLAN_DESCRIPTION = "编辑前先出计划。" // mode.description.glm.plan
    const val PLAN_MARKER = "计划" // mode.plan
    const val REMOVE_PLAN_MARKER = "取消下一次提交的计划模式" // chat.plan.removeMarker

    // 队列停着消息时的确认框
    const val QUEUE_CONFIRM_TITLE = "发送消息？" // chat.queue.sendConfirm.title
    const val QUEUE_CONFIRM_CLEAR = "清空队列" // chat.queue.sendConfirm.clear
    const val QUEUE_CONFIRM_KEEP = "发送消息" // chat.queue.sendConfirm.keep
    const val QUEUE_CONFIRM_DESCRIPTION = "你即将发送一条消息。要清除之前已排队的 {count} 条消息吗？" // chat.queue.sendConfirm.description

    // 队列面板
    const val QUEUE_RUN_NOW = "立即" // chat.queue.runNow
    const val QUEUE_EDIT = "编辑" // chat.queue.edit
    const val QUEUE_REMOVE = "移除待发送消息" // chat.queue.remove
    const val QUEUE_RESUME = "继续" // chat.queue.resume

    // 提示
    const val NOTICE_SWITCH_FAILED = "切换连接失败，请重新选择后重试。" // chat.toolbar.connection.switchFailed
    const val NOTICE_NO_MODEL = "当前没有可用模型。请开通编程套餐或配置自定义模型。" // chat.error.noAvailableModel
    const val NOTICE_CONFIGURE = "配置" // chat.error.setModels
    const val NOTICE_GOAL_IN_PLAN = "Goal 无法在 Plan 模式下使用，请切换模式。" // chat.goal.planModeBlocked
    const val NOTICE_SESSION_NOT_READY = "会话还没有准备好，请稍后重试" // 自拟：上游遇到这种情况只记日志

    const val LOGIN = "连接使用" // app.login
    const val LOGIN_TITLE = "欢迎来到 ZCode" // login.title
    const val LOGIN_DESCRIPTION = "登录 Z.AI，开始使用 ZCode" // login.description
    const val BROWSER_LOGIN = "浏览器授权登录" // login.singleLogin.browserButton
    const val NOT_SIGNED_IN = "未登录"

    const val FILES_CHANGED = "个文件已更改" // chat.changeSummary.filesChanged
    const val TASK_FAILED = "任务出错"
    const val NOT_AVAILABLE_YET = "这部分还在开发中"

    // 设置里的「权限」分区：ZCode 桌面版没有这一页，是安卓平台自己的，照涂鸦版 DSH 的「设置 → 权限设置」
    // （`涂鸦DSH-P26/DSH-Android/app/src/main/java/io/github/jackwener/dsh/feature/settings/PermissionsSection.kt`）。
    const val PERMISSIONS = "权限"
    const val PERMISSION_GROUP_BASICS = "基础能力"
    const val PERMISSION_GROUP_FILES = "文件"
    const val PERMISSION_GROUP_BACKGROUND = "后台运行"
    // 「开发」组：在手机上编安卓 App（用户 2026-12-05 定：放在权限页里，写明是干什么的，不做安卓开发就不需要开）。
    const val PERMISSION_GROUP_DEVELOPMENT = "开发"
    const val PERMISSION_INSTALL_APPS = "安装自己编出来的 App"
    const val PERMISSION_INSTALL_APPS_DESC = "让 ZCode 能安装你在手机上编出来的安卓 App。只在要在这台手机上开发安卓 App 时需要开，不做安卓开发不用开。开了之后每次安装仍会弹出系统的确认框，由你点「安装」"
    const val PERMISSION_NETWORK = "网络访问"
    const val PERMISSION_NETWORK_DESC = "模型 API · 插件下载 · MCP"
    const val PERMISSION_REQUIRED = "必需"
    const val PERMISSION_BACKGROUND_SERVICE = "后台常驻"
    const val PERMISSION_BACKGROUND_SERVICE_DESC = "引擎前台服务 · 任务进行时自动开启"
    const val PERMISSION_ALWAYS_ON = "常开"
    const val PERMISSION_NOTIFICATIONS_DESC = "任务完成、出错或需要确认时提醒你"
    const val PERMISSION_BATTERY = "电池优化豁免"
    const val PERMISSION_BATTERY_DESC = "锁屏和后台时也能执行任务、调用模型"
    const val PERMISSION_FILES = "所有文件访问"
    const val PERMISSION_FILES_DESC = "让 ZCode 能碰 App 之外的文件（能碰多少见下面一行）"
    // 文件访问范围（用户 2026-12-04 定，docs/01 第 41 条）。这里的话如实写明每一档挡得住什么、挡不住什么。
    const val FILE_ACCESS_SCOPE = "文件访问范围"
    const val FILE_ACCESS_SCOPE_DOWNLOADS = "仅 Download 文件夹"
    const val FILE_ACCESS_SCOPE_STORAGE = "整个存储"
    const val FILE_ACCESS_SCOPE_DOWNLOADS_DESC = "ZCode 只能读写工作区和 Download 文件夹。读、写、编辑工具会被硬性拦截；Bash 命令访问别处会被拒绝，但刻意绕过的写法挡不住。"
    const val FILE_ACCESS_SCOPE_STORAGE_DESC = "ZCode 可以读写手机上的所有文件，不做限制。"
    // 说明下面单独一行的提醒（和浏览器控制的开关一样，用户 2026-12-04 要求写明会重启引擎）。
    const val FILE_ACCESS_SCOPE_RESTART_HINT = "更换范围会重启引擎，正在运行的任务会中断。"
    const val FILE_ACCESS_SCOPE_NEEDS_ALL_FILES = "先打开上面的「所有文件访问」，才能选择范围"
    const val FILE_ACCESS_SCOPE_RESTARTING = "正在重启引擎，让新的范围生效…"
    const val FILE_ACCESS_SCOPE_RESTART_TITLE = "有任务正在运行"
    const val FILE_ACCESS_SCOPE_RESTART_DESC = "更换文件访问范围要重启引擎，正在运行的任务会中断。现在更换吗？"
    const val PERMISSION_RECENTS_LOCK = "在最近任务里把 ZCode 的卡片锁住，一键清理时不会被结束"
    const val PERMISSION_OPEN_SETTINGS = "去设置"

    // 新建工作区（用户 2026-12-04 定，docs/01 第 42 条）。名称、选择文件夹、创建、取消这些上游有词条，用 Zh 里的。
    const val NEW_WORKSPACE_LOCATION = "工作区建在 App 自己的目录下。"
    const val NEW_WORKSPACE_IMPORT = "从文件夹导入"
    const val NEW_WORKSPACE_IMPORT_DESC = "把这个文件夹里的内容复制进新工作区。"
    const val NEW_WORKSPACE_IMPORT_LIMITED = "文件访问范围是「仅 Download 文件夹」，只能从 Download 里选。"
    const val NEW_WORKSPACE_IMPORT_PICKED = "已选：{path}"
    const val NEW_WORKSPACE_IMPORT_REPICK = "换一个文件夹"
    const val NEW_WORKSPACE_IMPORT_NONE = "打开「所有文件访问」后，可以把外部文件夹的内容导进来。"
    const val NEW_WORKSPACE_CREATING = "正在创建…"
    const val NEW_WORKSPACE_IMPORTING = "正在导入，已复制 {count} 个文件…"
    const val NEW_WORKSPACE_CREATE_FAILED = "项目没能建起来"
    const val NEW_WORKSPACE_FAILED = "创建失败：{reason}"
    const val NEW_WORKSPACE_UP = "上一级"
    const val NEW_WORKSPACE_CHOOSE = "选这个文件夹"
    const val NEW_WORKSPACE_NO_FOLDERS = "这里没有能打开的子文件夹"

    // 下半部分面板的开关键和内置浏览器（docs/01 第 42 条）。浏览器面板自己的文案（标题、后退、前进、刷新、地址栏）上游有词条，用 Zh 里的。
    const val PANEL_TOGGLE = "打开或收起下方的面板"
    const val BROWSER_CONTROL_DESC = "让新会话可以用内置浏览器打开和操作网页。模型打开网页时会自动展开下方的浏览器面板，可以用任务标题栏的面板开关收起。"
    // 开关下面单独一行的提醒（用户 2026-12-04 要求）。
    const val BROWSER_CONTROL_RESTART_HINT = "修改这个开关会重启引擎，正在运行的任务会中断。"
    const val BROWSER_CONTROL_RESTART_DESC = "开关内置浏览器控制要重启引擎，正在运行的任务会中断。现在切换吗？"
    // 浏览器面板工具条上的「截图」「录屏」两个按钮（1.4.2）。只给用户用，不做成给模型的工具（用户 2026-12-06 定）。
    // 产物写进当前会话工作区的 `.zcode/artifacts/<会话ID>/`（见 BrowserOutputDir），提示里给出完整路径。
    const val BROWSER_SCREENSHOT = "截图"
    const val BROWSER_SCREENSHOT_SAVED = "已截图，存在本次会话的文件夹里：{path}"
    const val BROWSER_CAPTURE_FAILED = "没截到：{reason}"
    const val BROWSER_RECORD = "录屏"
    const val BROWSER_RECORD_STOP = "结束录屏"
    const val BROWSER_RECORD_STARTED = "开始录屏，只录浏览器里的网页；再按一下结束"
    const val BROWSER_RECORD_SAVED = "录屏已保存，存在本次会话的文件夹里：{path}"
    const val BROWSER_RECORD_FAILED = "录屏没做成：{reason}"

    // 项目管理里「最近活动」的相对时间：分钟和小时用上游的词条（common.minutesAgo / hoursAgo），周和月上游是用运行库现拼的，没进语言包。
    const val TIME_DAYS_AGO = "{count} 天前"
    const val TIME_WEEKS_AGO = "{count} 周前"
    const val TIME_MONTHS_AGO = "{count} 个月前"

    // MCP 表单的 JSON 模式解析失败时的三句话：上游是写在代码里的中文（`settings/mcpSettingsShared.ts` 的 jsonDraftToForm），没进语言包。
    const val MCP_JSON_ONE_SERVER = "JSON 模式暂时只支持一次编辑一个 MCP server"
    const val MCP_JSON_NOT_SERVER = "JSON 内容不是有效的 MCP server 配置对象"
    const val MCP_JSON_NEED_NAME = "JSON 模式需要提供 server 名称"

    // ---- 安卓自有的设置：界面字体（用户 2026-12-08 提的「增加一个跟随系统」） ----
    const val SETTINGS_UI_FONT = "界面字体"
    const val SETTINGS_UI_FONT_DESCRIPTION = "界面上显示的字体；代码块不受影响。"
    const val SETTINGS_UI_FONT_DOODLE = "涂鸦体"
    const val SETTINGS_UI_FONT_SYSTEM = "跟随系统"

    // ---- 应用文档（设置里归档管理后面那一页；安卓自有，用户 2026-12-08 提的） ----
    const val SETTINGS_DOCUMENTS_TITLE = "应用文档"
    const val APP_DOCS_INTRO = "管理各个工作区里的文件。工作区本身、项目配置（.zcode）、版本记录（.git）和依赖（node_modules 这些）受保护，这里删不了；依赖请到「项目管理」里清理。"
    const val APP_DOCS_NO_WORKSPACES = "还没有工作区。"
    const val APP_DOCS_OPEN_WORKSPACE = "打开工作区 {name}"
    const val APP_DOCS_DEFAULT = "默认工作区"
    const val APP_DOCS_REMOVED_PROJECT = "项目已移除，文件还在"
    const val APP_DOCS_NO_PROJECT = "没有对应的项目"
    const val APP_DOCS_MODIFIED_AT = "修改于 {time}"
    const val APP_DOCS_SIZE = "共 {size}"
    const val APP_DOCS_SIZE_UNKNOWN = "大小还没算"
    const val APP_DOCS_COMPUTE_SIZE = "计算大小"
    const val APP_DOCS_COMPUTING = "正在计算…"
    const val APP_DOCS_BACK = "回到上一级"
    const val APP_DOCS_SEARCH = "搜索当前文件夹"
    const val APP_DOCS_SORT_LABEL = "排序"
    const val APP_DOCS_SORT_NAME = "按名称"
    const val APP_DOCS_SORT_SIZE = "按大小"
    const val APP_DOCS_SORT_TIME = "按修改时间"
    const val APP_DOCS_SHOW_HIDDEN = "显示隐藏文件"
    const val APP_DOCS_SYMLINK = "链接"
    const val APP_DOCS_BUSY = "有任务正在这个工作区里运行，暂时不能删除文件。"
    const val APP_DOCS_PROTECTED_ROOT = "工作区本身，不能删"
    const val APP_DOCS_PROTECTED_CONFIG = "项目配置，受保护"
    const val APP_DOCS_PROTECTED_GIT = "版本记录，受保护"
    const val APP_DOCS_PROTECTED_DEPENDENCY = "依赖，请到「项目管理」里清理"
    const val APP_DOCS_EMPTY_FOLDER = "这个文件夹是空的"
    const val APP_DOCS_NO_MATCH = "没有符合条件的文件"
    const val APP_DOCS_DELETE = "删除"
    const val APP_DOCS_DELETE_ONE = "删除 {name}"
    const val APP_DOCS_DELETE_TITLE = "删除「{name}」？"
    const val APP_DOCS_DELETE_FILE = "文件，{size}\n位置：{path}\n删除后不可恢复。"
    const val APP_DOCS_DELETE_DIR = "文件夹，共 {count} 个文件，{size}\n位置：{path}\n删除后不可恢复。"
    const val APP_DOCS_DELETED = "已删除「{name}」，腾出 {size}。"
    const val APP_DOCS_DELETE_FAILED = "没有删成：{reason}"

    // ---- 浏览器的标签页（1.5.8） ----
    const val BROWSER_NEW_TAB = "新建标签页"
    const val BROWSER_CLOSE_TAB = "关闭 {title}"
    const val BROWSER_TAB_LIMIT = "最多同时开 {count} 个标签页，先关一个"

    // ---- 命令行增强保护（设置 → 权限；1.5.8，用户 2026-12-08：「护栏是红线……可以再加一层护栏」） ----
    const val NATIVE_GUARD = "命令行增强保护"
    const val NATIVE_GUARD_DESC = "给模型跑的命令、终端和它们起的程序再加一层保护：按文件的真实位置检查访问（引擎原有的那一层只检查命令文本），并且不让重启、关机、格式化这类命令启动。它挡得住误操作和一般的绕法，挡不住存心钻研的人。"
    const val NATIVE_GUARD_RESTART_DESC = "换这个开关要重启引擎，正在运行的任务会中断。现在换吗？"

    // 对外无线调试（1.6.5；用户 2026-12-11 定：不是开关，是在这里「配一次以后一直用」，只连一台）
    const val PERMISSION_GROUP_DEBUG = "对外调试"
    const val ADBW = "无线调试"
    const val ADBW_DESC = "让模型像电脑上的 adb 一样，通过无线调试操作你的另一台安卓设备（手机或平板）：看日志、跑命令、传文件、装 App。在这里配对一次，之后一直能用；只能连一台。模型的每一步操作都要你点确认。"
    const val ADBW_NOT_PAIRED = "还没有配对设备"
    const val ADBW_PAIRED = "已配对的设备"
    const val ADBW_CONNECTED = "已连接"
    const val ADBW_NOT_CONNECTED = "没连着（模型用到时会自动连）"
    const val ADBW_PAIR = "配对设备"
    const val ADBW_REPAIR = "重新配对"
    const val ADBW_FORGET = "忘记"
    const val ADBW_FORGET_TITLE = "忘记这台设备？"
    const val ADBW_FORGET_DESC = "忘掉之后，模型就不能再操作那台设备，直到你在这里重新配对。对方设备上还记着这台手机，可以在它的开发者选项 → 无线调试里删掉。"
    const val ADBW_PAIR_DESC = "配对：在那台设备上打开「设置 → 开发者选项 → 无线调试 → 使用配对码配对设备」，把那个窗口上显示的地址、端口和 6 位配对码填进来。配对码一次有效，窗口关了就要重新打开。\n" +
        "已经配过对（那台手机的「已配对的设备」里能看到涂鸦zcode）、只是重开了无线调试的：配对码留空，地址填「无线调试」主页上显示的 IP:端口，点连接就行。"
    const val ADBW_FIELD_ADDRESS = "IP 地址和端口"
    const val ADBW_FIELD_ADDRESS_HINT = "比如 192.168.1.5:37215。配对时填配对窗口上那个；只连接时填「无线调试」主页上那个"
    const val ADBW_FIELD_CODE = "6 位配对码（已配对过的留空）"
    const val ADBW_CONNECT = "连接"
    const val ADBW_BUSY = "正在配对并连接，最长要等一分钟左右…"
    const val ADBW_ENGINE_DOWN = "引擎没在运行，暂时配不了。"

    // ---- 终端（设置 → 钩子后面那一项；1.5.8，用户 2026-12-08 定）----
    const val SETTINGS_TERMINAL_TITLE = "终端"
    const val TERMINAL_ENABLE = "启用终端"
    const val TERMINAL_ENABLE_DESC = "打开之后，项目页会多一个「终端」标签，可以在里面直接敲命令。终端和模型跑命令守同一套护栏：挡得住误操作和一般的绕法，挡不住存心钻研的人。"
    const val TERMINAL_CHECKING = "正在检查这台手机能不能开终端…"
    const val TERMINAL_CHECK_OK = "可以开"
    const val TERMINAL_CHECK_ENGINE_DOWN = "引擎还没起来，等它起来再试"
    const val TERMINAL_RECHECK = "重新检查"
    const val TERMINAL_UNAVAILABLE_HINT = "这台手机开不了完整终端，所以开关是灰的。别的功能不受影响。"
    const val TERMINAL_INTRO = "在这里打开终端，并调它的字体和字号。"
    const val TERMINAL_APPEARANCE_TITLE = "终端外观"
    const val TERMINAL_APPEARANCE_DESC = "只影响终端里的字，不影响界面其它地方。"
    const val TERMINAL_FONT = "终端字体"
    const val TERMINAL_FONT_DESC = "终端用的字体（写字体名，留空就用系统的等宽字体）。"
    const val TERMINAL_FONT_PLACEHOLDER = "例如 monospace"
    const val TERMINAL_FONT_SIZE = "终端字号"
    const val TERMINAL_FONT_SIZE_DESC = "终端里的字有多大（10–32）。和界面字号互相独立：改界面字号不会让终端重排。"
    const val TERMINAL_LIMITS = "终端里的命令和模型跑命令受同一套检查；它挡得住不小心，挡不住刻意绕过。"
    const val TAB_TERMINAL = "终端"

    // ---- NAS 辅助（设置 → NAS 辅助；1.5.8，用户 2026-12-08 定：只做局域网） ----
    const val SETTINGS_NAS_TITLE = "NAS 辅助"
    const val NAS_INTRO = "让手机上的模型借用 NAS 干活：手机上装不上的东西（Kotlin、git、pandas 这些）在 NAS 上跑，模型还在手机上。先按「使用说明」把 NAS 上的盒子装好，再在这里配对。"
    const val NAS_GUIDE = "使用说明"
    const val NAS_GUIDE_TITLE = "怎么把手机连上 NAS"
    const val NAS_GUIDE_CLOSE = "知道了"
    const val NAS_ENABLE = "用 NAS 帮手机干活"
    const val NAS_ENABLE_DESC = "关掉之后模型就当没有 NAS 这回事。"
    const val NAS_NOT_PAIRED_HINT = "还没连上 NAS？按「使用说明」在 NAS 上装好盒子，然后填一次地址（或者把网页上的配对码粘进来）。"
    const val NAS_ADDRESS = "NAS 的地址"
    const val NAS_ADDRESS_DESC = "在 NAS 管理页面的地址栏里能看到，像 192.168.1.5 这样。手机要和 NAS 连同一个 Wi-Fi。"
    const val NAS_ADDRESS_PLACEHOLDER = "192.168.1.5"
    const val NAS_ADDRESS_EMPTY = "先填 NAS 的地址"
    const val NAS_CONNECT = "连接"
    const val NAS_PAIRING = "正在连接…"
    const val NAS_PAIRING_CLOSED = "现在不是配对时间：到 NAS 的容器管理器里把 zcode-nas 重启一下，再点「连接」"
    const val NAS_NOT_A_STATION = "这个地址上不是 NAS 工具站，检查一下地址和端口"
    const val NAS_PAIRING_FAILED = "NAS 没有交出钥匙，重试一次"
    const val NAS_CODE_HINT = "或者在 NAS 工具站的网页上点「复制配对码」，粘到下面："
    const val NAS_CODE = "配对码"
    const val NAS_CODE_DESC = "以 zcode-nas:// 开头的一整段。"
    const val NAS_CODE_EMPTY = "先粘贴配对码"
    const val NAS_CODE_INVALID = "配对码不完整，重新复制一次"
    const val NAS_CODE_VERSION = "配对码是更新版本生成的，先升级 App"
    const val NAS_MODE = "配合方式"
    const val NAS_MODE_DESC = "必要配合：能手机就手机，不行再找 NAS。强配合：NAS 明显更强的活直接在 NAS 上做。"
    const val NAS_MODE_NECESSARY = "必要配合（默认）"
    const val NAS_MODE_STRONG = "强配合"
    const val NAS_MODE_CHANGED = "已改配合方式。已经开着的任务用的还是旧说明，新建一个任务才生效。"
    const val NAS_STATUS = "连接状态"
    const val NAS_STATUS_UNKNOWN = "还没检查。点「测试连接」试一下。"
    const val NAS_TEST = "测试连接"
    const val NAS_TESTING = "正在测试…"
    const val NAS_TTL = "工具保留多久"
    const val NAS_TTL_DESC = "模型在 NAS 上装的工具会留着，到了时间没用就自动清掉，不占 NAS 的地方。"
    const val NAS_TTL_DAY = "1 天"
    const val NAS_TTL_3DAY = "3 天"
    const val NAS_TTL_7DAY = "7 天"
    const val NAS_TTL_30DAY = "30 天"
    const val NAS_TTL_NEVER = "不自动清"
    const val NAS_TTL_CHANGED = "已改工具保留时长。"
    const val NAS_BOX = "盒子状态"
    const val NAS_BOX_UNKNOWN = "点「体检」看看它健不健康。"
    const val NAS_CHECK = "体检"
    const val NAS_CHECKING = "正在体检…"
    const val NAS_REPAIR = "修"
    const val NAS_REPAIRING = "正在修…"
    const val NAS_REPAIRED = "修过了。再看看体检结论。"
    const val NAS_CLEANUP = "清理"
    const val NAS_CLEANING = "正在重置…"
    const val NAS_CLEANED = "已经重置回空盒子，装的工具都没了，下次要用会再装。"
    const val NAS_CLEANUP_TITLE = "重置回空盒子？"
    const val NAS_CLEANUP_DESC = "模型在 NAS 上装的工具全都会删掉，要用的时候会再装。任务文件、NAS 上原来的东西、手机上的东西都不受影响。"
    const val NAS_NEED_REBUILD = "这个盒子自己修不好了。到 NAS 的容器管理器里把 zcode-nas 停掉再重建（一两分钟），然后重新配对一次。"
    const val NAS_FORGET = "忘记这台 NAS"
    const val NAS_OPEN_SOURCE = "开源地址"
    const val NAS_OPEN = "打开"

    // ---- NAS 工具站的下载（设置 → NAS 辅助）----
    const val NAS_DOWNLOAD = "下载 NAS 工具站"
    const val NAS_DOWNLOAD_DESC = "一个压缩包（约 275 KB）。解压到 NAS 上一个文件夹，按里面的说明部署，就能让手机借 NAS 干活。20 分钟内只能下一次。"
    const val NAS_DOWNLOAD_BUTTON = "选择文件夹并下载"
    const val NAS_DOWNLOADING = "正在下载…"
    const val NAS_DOWNLOADED = "下载好了。解压之后按里面的「使用说明.txt」部署。"
    const val NAS_DOWNLOAD_FAILED = "下载没成功，检查一下网络再试"
    const val NAS_DOWNLOAD_WAIT = "刚下载过，再过 {minutes} 分钟可以再下"

    // ---- 「查看」面板和对话里的产物卡片（1.5.9，用户 2026-12-08 定：文档在「文件」标签页里看，产物要能拿得走）----
    const val PANEL_VIEWER = "查看"
    const val VIEWER_LEGACY_FORMAT = "这是旧版 Office 格式（.doc / .xls / .ppt），这里画不出来。先在电脑上另存为新格式（.docx / .xlsx / .pptx）再看。"
    const val FILE_SHARE = "分享"
    const val FILE_SAVE_TO_DOWNLOADS = "存到下载文件夹"
    const val FILE_SAVED_TO_DOWNLOADS = "已存到手机的「下载」文件夹（内部存储 › Download）：{name}"
    const val FILE_SAVE_NEED_PERMISSION = "没有存储权限，没存成。请到「设置 → 权限」打开「所有文件访问」后再试。"
    const val FILE_ALREADY_IN_DOWNLOADS = "这个文件已经在下载文件夹里了。"
    const val FILE_GONE = "这个文件不在了（可能被改名或删掉了）。"
    const val FILE_SHARE_FAILED = "没有可以分享过去的应用。"
    const val FILE_SAVE_FAILED = "没存成"
    // 「行为与工具 → 动态工作流」里「关闭」那一项的说明。上游那句写的是「自动化页也不再显示『工作流』」：
    // 桌面版那一页叫「自动化」，这个 App 里没有自动化、只有「工作流」页，照抄会让人以为有定时自动化（用户 2026-12-09 指出）。
    const val DYNAMIC_WORKFLOW_DISABLED_DESCRIPTION = "禁用动态工作流。不能创建新的工作流，「工作流」页里已有的工作流仍能查看；对话历史中已有的工作流不受影响。"
    const val ARTIFACTS_TITLE = "这次生成的文件"
    const val ARTIFACT_OPEN = "查看"
}

