package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.CliStore
import com.tangzhuo.zcode.data.formatBytes

/**
 * 「设置 → CLI」页的纯逻辑（不依赖 Compose 和 Android SDK，单测直接覆盖）：
 * - 列表 JSON / Store 状态 → 界面模型
 * - 按钮显隐（清除登录只给 hasAuth、使用方式只给 enabled && modes 非空、坏记录只给清除记录）
 * - 元信息行、关态停用说明、两档文案、工具详细介绍、各类确认框与进度文案
 */

internal const val CLI_SECTION_TITLE = "CLI"
internal const val CLI_INTRO_TITLE = "命令行扩展工具"
internal const val CLI_INTRO_BODY =
    "给模型和终端按需安装官方 Linux 版命令行工具。安装、开关、切换使用方式和删除都在这里由你自己管，模型不能自己装，也不能删。"
internal const val CLI_INTRO_NOTE_PREFIX =
    "每个工具装在 App 自己的目录里，只能读写当前工作区、自己家和本项目依赖目录，"
internal const val CLI_INTRO_NOTE_BOLD = "不能碰下载文件夹"
internal const val CLI_INTRO_NOTE_SUFFIX =
    "、其他项目和 App 凭据。关掉开关后模型和终端都不能用它，对应的使用说明也会从「技能」里消失（打开开关后回来），程序、登录态和已装数据会保留；删除工具不会动工作区里的文件。"

internal const val CLI_INSTALLED_HEADER = "已装"
internal const val CLI_LOADING_TEXT = "正在读…"
internal const val CLI_EMPTY_INSTALLED_TEXT =
    "还没有装任何工具。点下面的条目看介绍，按需要在这里直接安装。不装不影响 App 原本的功能。"
internal const val CLI_BROKEN_WARNING = "程序文件已经不在了（装了一半，或者被删过），只剩一条记录"
internal const val CLI_AVAILABLE_HEADER = "能装的"
internal const val CLI_AVAILABLE_SUBTITLE_ALL = "下面这些工具按需要点开看介绍再装。不装不影响 App 原本的功能。"
internal const val CLI_AVAILABLE_SUBTITLE_PARTIAL = "点开下面条目看介绍再装。不装不影响 App 原本的功能。"
internal const val CLI_ALL_INSTALLED_TEXT = "清单里的工具都已经装好了。"
internal const val CLI_MODE_SECTION_TITLE = "使用方式"
internal const val CLI_INSTALLING_TITLE = "正在下载并安装…"
internal const val CLI_INSTALLING_BUTTON_TEXT = "正在下载安装…"
internal const val CLI_INSTALLING_HINT = "大包最多允许下载 10 分钟；核对校验值并装好后会自动删掉下载包。"
internal const val CLI_MEMORY_ADVICE =
    "适合 12 GB 内存及以上的手机；内存小的手机可能带不动（ffmpeg 做 4K 软编时尤其吃内存）。"
/** 外置 Python 的那一句（1.6.8）：以前和 ffmpeg 共用一句，Python 的介绍和确认框里就带着「ffmpeg 做 4K 软编」——那是别的工具的事。 */
internal const val CLI_MEMORY_ADVICE_PYTHON =
    "适合 12 GB 内存及以上的手机；内存小的手机跑大表或重计算时可能带不动。"

data class CliInstalledCard(
    val tool: CliStore.Tool,
    val displayName: String,
    val versionLabel: String,
    val metaLine: String,
    val enabled: Boolean,
    val disabledHint: String?,
    val showModeSelector: Boolean,
    val modeLines: List<String>,
    val modeOptions: List<Pair<String, String>>,
    val selectedMode: String?,
    val modeNotice: String?,
    val showClearLogin: Boolean,
    val clearLoginEnabled: Boolean,
    val deleteLabel: String,
    val busy: Boolean,
)

data class CliBrokenCard(
    val broken: CliStore.BrokenTool,
    val displayName: String,
    val warningText: String,
    val actionLabel: String,
    val busy: Boolean,
)

data class CliAvailableCard(
    val item: CliStore.Available,
    val displayName: String,
    val versionLabel: String,
    val summary: String,
    val footerLine: String,
    val installingThis: Boolean,
    val otherInstalling: Boolean,
)

data class CliJobBanner(
    val name: String,
    val displayName: String,
    val title: String,
    val progressText: String,
    val progressFraction: Float?,
    val hintText: String,
)

data class CliPageModel(
    val loadingInitial: Boolean,
    val showEmptyInstalled: Boolean,
    val installedCards: List<CliInstalledCard>,
    val brokenCards: List<CliBrokenCard>,
    val availableSubtitle: String?,
    val availableCards: List<CliAvailableCard>,
    val showAllInstalledNote: Boolean,
    val jobBanner: CliJobBanner?,
    val error: String?,
    val notice: String?,
)

data class CliDetailSection(
    val heading: String,
    val paragraphs: List<String>,
)

data class CliToolDetail(
    val title: String,
    val subtitle: String,
    val sections: List<CliDetailSection>,
)

data class CliConfirmDialog(
    val title: String,
    val description: String,
    val confirmLabel: String,
    val danger: Boolean,
)

/** 从 `/cli/list` 的原始 JSON 文本直接构造界面模型（单测和调试入口）。 */
fun parseCliListToPageModel(jsonText: String): CliPageModel {
    val snapshot = CliStore.parseList(jsonText)
    return buildCliPageModel(
        CliStore.State(
            tools = snapshot.tools,
            broken = snapshot.broken,
            available = snapshot.available,
            job = snapshot.job?.takeIf { it.active },
        ),
    )
}

/** 把 [CliStore.State] 转成「设置 → CLI」页的展示模型。 */
fun buildCliPageModel(state: CliStore.State): CliPageModel {
    val activeJob = state.job?.takeIf { it.active }
    val installedCards = state.tools.map { tool ->
        val busyAction = state.busy[tool.name]
        val busy = busyAction != null
        val showMode = cliShowModeSelector(tool)
        CliInstalledCard(
            tool = tool,
            displayName = tool.displayName,
            versionLabel = cliVersionLabel(tool.version),
            metaLine = cliInstalledMetaLine(tool),
            enabled = tool.enabled,
            disabledHint = if (tool.enabled) null else cliDisabledHint(tool),
            showModeSelector = showMode,
            modeLines = if (showMode) cliModeExplanationLines(tool) else emptyList(),
            modeOptions = if (showMode) tool.modes.map { it.id to it.label } else emptyList(),
            selectedMode = if (showMode) tool.mode else null,
            modeNotice = if (showMode) state.modeNotices[tool.name] else null,
            showClearLogin = cliShowClearLogin(tool),
            clearLoginEnabled = cliClearLoginEnabled(tool, busy),
            deleteLabel = when (busyAction) {
                CliStore.ACTION_REMOVE -> "删除中…"
                null -> "删除"
                else -> "处理中…"
            },
            busy = busy,
        )
    }

    val brokenCards = state.broken.map { broken ->
        val busy = broken.name in state.busy
        CliBrokenCard(
            broken = broken,
            displayName = broken.displayName,
            warningText = CLI_BROKEN_WARNING,
            actionLabel = if (busy) "处理中…" else "清除记录",
            busy = busy,
        )
    }

    val availableCards = state.available.map { item ->
        val installingThis = activeJob?.name == item.name || state.busy[item.name] == CliStore.ACTION_INSTALL
        val otherInstalling = activeJob != null && activeJob.name != item.name
        CliAvailableCard(
            item = item,
            displayName = item.displayName,
            versionLabel = cliVersionLabel(item.version),
            // 三个已知工具按定稿文案展示摘要，其余未来工具直接展示引擎返回的 description。
            summary = CliStore.defaultSummary(item.name).ifBlank { item.description },
            footerLine = cliAvailableFooterLine(item),
            installingThis = installingThis,
            otherInstalling = otherInstalling,
        )
    }

    val loadingInitial = state.loading && state.tools.isEmpty() && state.broken.isEmpty()
    val showEmptyInstalled = !loadingInitial && state.tools.isEmpty() && state.broken.isEmpty()
    val availableSubtitle = when {
        availableCards.isEmpty() -> null
        availableCards.size >= 3 -> CLI_AVAILABLE_SUBTITLE_ALL
        else -> CLI_AVAILABLE_SUBTITLE_PARTIAL
    }
    val showAllInstalledNote = !state.loading && availableCards.isEmpty() && state.tools.isNotEmpty()

    return CliPageModel(
        loadingInitial = loadingInitial,
        showEmptyInstalled = showEmptyInstalled,
        installedCards = installedCards,
        brokenCards = brokenCards,
        availableSubtitle = availableSubtitle,
        availableCards = availableCards,
        showAllInstalledNote = showAllInstalledNote,
        jobBanner = activeJob?.let { cliJobBanner(it, state.available, state.tools) },
        error = state.error,
        notice = state.notice,
    )
}

fun cliVersionLabel(version: String): String =
    version.trim().removePrefix("v").removePrefix("V").takeIf { it.isNotEmpty() }?.let { "v$it" } ?: ""

/** 「使用方式」区块只对「开关开着且声明了 modes」的工具展开（libtv 无 modes 不显示）。 */
fun cliShowModeSelector(tool: CliStore.Tool): Boolean = tool.enabled && tool.modes.isNotEmpty()

/** 「清除登录」只给需要登录的工具（hasAuth = true）显示；Python 和 ffmpeg 绝不显示。 */
fun cliShowClearLogin(tool: CliStore.Tool): Boolean = tool.hasAuth

/** 「清除登录」在未登录（homeBytes == 0）或正在处理中时置灰。 */
fun cliClearLoginEnabled(tool: CliStore.Tool, busy: Boolean): Boolean =
    tool.hasAuth && !busy && tool.homeBytes > 0L

/** 已装工具卡片的元信息行：按 hasAuth 分两条分支，不需要登录的工具绝不显示「还没登录」。 */
fun cliInstalledMetaLine(tool: CliStore.Tool): String {
    val parts = ArrayList<String>(3)
    parts += "共 ${formatBytes(tool.totalBytes.coerceAtLeast(0L))}"
    if (tool.hasAuth) {
        parts += if (tool.homeBytes > 0L) "凭据和缓存 ${formatBytes(tool.homeBytes)}" else "还没登录"
    } else if (tool.homeBytes > 0L) {
        parts += "自身数据 ${formatBytes(tool.homeBytes)}"
    }
    tool.installedAt?.trim()?.take(10)?.takeIf { it.isNotEmpty() }?.let { parts += "装于 $it" }
    return parts.joinToString(" · ")
}

/** 开关关闭时的停用说明：三工具规则一致，说明模型与终端都不能用且对应技能会同步隐藏。 */
fun cliDisabledHint(tool: CliStore.Tool): String = when {
    tool.name == "libtv" || tool.hasAuth ->
        "已停用（模型和终端都不能用，程序和登录态留着；对应的使用说明也会从「技能」里消失，打开开关后回来）"

    tool.name == "python" ->
        "已停用（模型和终端都不能用，程序和项目依赖留着；对应的使用说明也会从「技能」里消失，打开开关后回来）"

    tool.name == "ffmpeg" ->
        "已停用（模型和终端都不能用，程序留着；对应的使用说明也会从「技能」里消失，打开开关后回来）"

    else ->
        "已停用（模型和终端都不能用，程序和数据留着；对应的使用说明也会从「技能」里消失，打开开关后回来）"
}

/** 去掉「（默认）」后缀后的简短档位名（用于说明前缀和切换轻提示）。 */
fun cliModeShortName(option: CliStore.ModeOption): String = option.label.removeSuffix("（默认）")

/** 生成卡片里「使用方式」下方的两行说明（数据驱动，缺 shortDesc 时自动补默认文案）。 */
fun cliModeExplanationLines(tool: CliStore.Tool): List<String> =
    tool.modes.mapNotNull { option ->
        val desc = option.shortDesc.ifBlank { CliStore.defaultModeShortDesc(tool.name, option.id) }
        if (desc.isBlank()) null else "${cliModeShortName(option)}：$desc"
    }

/** 向上取整估算 MB（27,907,178 B → 27；27,394,787 B → 27；54,513,760 B → 52）。 */
fun cliApproxMb(bytes: Long): Int =
    ((bytes.coerceAtLeast(1L) + 1_048_575L) / 1_048_576L).toInt().coerceAtLeast(1)

/** 「能装的」卡片底部小字：`下载约 XX MB · 装好约 YY MB · 需要登录/不用登录 · 点开看介绍`。 */
fun cliAvailableFooterLine(item: CliStore.Available): String {
    val parts = ArrayList<String>(4)
    if (item.downloadBytes > 0L) parts += "下载约 ${cliApproxMb(item.downloadBytes)} MB"
    if (item.installedBytes > 0L) parts += "装好约 ${cliApproxMb(item.installedBytes)} MB"
    parts += if (item.hasAuth) "需要登录" else "不用登录"
    parts += "点开看介绍"
    return parts.joinToString(" · ")
}

/** 点开「能装的」卡片后的详细介绍内容（三工具照文案草稿，其余工具按后端字段兜底）。 */
fun cliToolDetail(item: CliStore.Available): CliToolDetail {
    val ver = cliVersionLabel(item.version)
    val dlMb = cliApproxMb(item.downloadBytes.takeIf { it > 0L } ?: CliStore.defaultDownloadBytes(item.name))
    val instMb = cliApproxMb(item.installedBytes.takeIf { it > 0L } ?: CliStore.defaultInstalledBytes(item.name))

    return when (item.name) {
        "libtv" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(ver.takeIf { it.isNotEmpty() }, "官方 Linux 版").joinToString(" · "),
            sections = listOf(
                CliDetailSection(
                    "这是什么",
                    listOf("LibTV 官方的 Linux 命令行工具，装在 App 自己的目录里，带着护栏运行。"),
                ),
                CliDetailSection(
                    "能干什么",
                    listOf("让模型在对话里直接操作 LibTV：查看工作区和画布、建节点生成图片或视频、查看进度，并把产物下载到当前工作区。"),
                ),
                CliDetailSection(
                    "要不要登录",
                    listOf("需要登录。装好后，在对话里让模型跑登录命令（浏览器授权或手机号验证码），由你自己完成登录。登录凭据存在它自己的独立目录里，模型读不到；以后随时可以在这里点「清除登录」退出，不用删程序。"),
                ),
                CliDetailSection(
                    "占多大地方",
                    listOf("下载约 $dlMb MB，装好约占 $instMb MB（装完自动删掉下载包），平时只会多出少量缓存。"),
                ),
                CliDetailSection(
                    "怎么用",
                    listOf("装完当场就能用，不用重启引擎。「技能」里会自动多出一份使用说明，关掉开关或卸载时会一起消失（打开开关后回来）。之后在对话里直接让模型操作 LibTV 就行。"),
                ),
            ),
        )

        "python" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(ver.takeIf { it.isNotEmpty() }, "官方 Linux 版").joinToString(" · "),
            sections = listOf(
                CliDetailSection(
                    "这是什么",
                    listOf("一套完整的官方 Linux 版 CPython 3.13，装在 App 的扩展工具目录里，受窄权限护栏约束（只能碰当前工作区、自己家和本项目依赖目录，不能碰下载文件夹）。"),
                ),
                CliDetailSection(
                    "和内置 Python 有什么区别",
                    listOf(
                        "• 内置 Python（原本就有）：App 自带，模型用 python_run 跑。启动极快，预装了 numpy、pandas、openpyxl、Pillow 和四个免 pip 包组，但没有 pip，也不能起子进程。",
                        "• 外置 Python（这一份）：完整命令行 Python，自带 pip，能装内置清单外的纯 Python 包和兼容预编译包，也能在终端和 shell 管道里直接跑。",
                        "• 装好后两套共存，默认「省着用」（平时走内置，做不了再找外置），也可以切到「大活优先」。「技能」里会自动多出一份分工说明，关掉开关或卸载时会一起消失（打开开关后回来）。",
                    ),
                ),
                CliDetailSection(
                    "占多大地方与依赖管理",
                    listOf("下载约 $dlMb MB，装好本体约占 $instMb MB（装完自动删掉下载包，不留 pip 下载缓存）。以后按项目装的第三方包统一归在「设置 → 项目管理 → 项目依赖」里，和 node_modules、Go、JDK 一起看占用和一键清理；卸载外置 Python 时不会跟着删各项目已装的包。"),
                ),
                CliDetailSection(
                    "设备内存建议",
                    listOf(CLI_MEMORY_ADVICE_PYTHON),
                ),
                CliDetailSection(
                    "哪些装不了",
                    listOf("需要现场编译 C / Rust 源码的包、依赖桌面图形窗口（如 tkinter / PyQt）或 GPU 的包在手机上装不了也跑不了。"),
                ),
                CliDetailSection(
                    "要不要登录",
                    listOf("不需要登录，装完当场就能用，不用重启引擎。"),
                ),
            ),
        )

        "ffmpeg" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                "官方 Linux 版",
                item.license ?: "GPL-3.0",
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(
                    "这是什么",
                    listOf("独立的命令行音视频处理工具（来源：FFmpeg-Builds 官方月末稳定构建，GPL-3.0 协议，仅安装 ffmpeg 这一个程序，不含 ffprobe / ffplay），受窄权限护栏约束，不碰下载文件夹。"),
                ),
                CliDetailSection(
                    "和内置媒体工具有什么区别",
                    listOf(
                        "• 内置 15 个媒体工具（原本就有）：走手机系统硬件编解码，常规 1080p 剪辑、转码、烧硬字幕省电不发烫，还能直接看抽帧图；限制是只出 H.264 MP4、默认 1080p 封顶、不出 MP3 / GIF、不支持无损快剪和软字幕轨。",
                        "• 外置 ffmpeg（这一份）：补齐无损快剪与换封装（-c copy）、MP3 / GIF / MKV / WebM / H.265、软字幕轨、4K 与超大文件流式处理、不变调变速、画中画 / 去水印等高级滤镜，以及批量命令行处理。",
                        "• 注意：ffmpeg 在手机上只能 CPU 软编，重编码比内置更耗电、4K 软编很吃内存（可达 1 GB 以上）。装好后默认「省着用」（平时用内置，做不了再用它），也可以切到「大活优先」。「技能」里会自动多出一份使用和分工说明，关掉开关或卸载时会一起消失（打开开关后回来）。",
                    ),
                ),
                CliDetailSection(
                    "占多大地方",
                    listOf("下载完整官方包约 $dlMb MB，只提取安装 ffmpeg 一个程序，装好约占 $instMb MB（装完自动删掉下载包和临时文件）。"),
                ),
                CliDetailSection(
                    "设备内存建议",
                    listOf(CLI_MEMORY_ADVICE),
                ),
                CliDetailSection(
                    "要不要登录",
                    listOf("不需要登录，装完当场就能用，不用重启引擎。"),
                ),
            ),
        )

        else -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(ver.takeIf { it.isNotEmpty() }, "官方 Linux 版", item.license).joinToString(" · "),
            sections = buildList {
                if (item.description.isNotBlank()) add(CliDetailSection("这是什么", listOf(item.description)))
                if (item.downloadBytes > 0L || item.installedBytes > 0L) {
                    val sizeParts = buildList {
                        if (item.downloadBytes > 0L) add("下载约 $dlMb MB")
                        if (item.installedBytes > 0L) add("装好约占 $instMb MB")
                    }
                    add(CliDetailSection("占多大地方", listOf("${sizeParts.joinToString("，")}（装完自动删掉下载包）。")))
                }
                item.memoryNote?.let { add(CliDetailSection("设备内存建议", listOf(it))) }
                add(
                    CliDetailSection(
                        "要不要登录",
                        listOf(if (item.hasAuth) "需要登录，登录凭据存在它自己的独立目录里，模型读不到。" else "不需要登录，装完当场就能用，不用重启引擎。"),
                    ),
                )
            },
        )
    }
}

/** 安装确认框（确认按钮为主操作样式，非危险红色）。 */
fun cliInstallConfirmDialog(item: CliStore.Available): CliConfirmDialog {
    val dlMb = cliApproxMb(item.downloadBytes.takeIf { it > 0L } ?: CliStore.defaultDownloadBytes(item.name))
    val instMb = cliApproxMb(item.installedBytes.takeIf { it > 0L } ?: CliStore.defaultInstalledBytes(item.name))
    val description = when (item.name) {
        "libtv" ->
            "需要联网下载约 $dlMb MB，装好约占 $instMb MB（装完自动删掉下载包）。装完当场能用，不用重启引擎；「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失；第一次用前需要自己登录 LibTV 账号。"

        "python" ->
            "需要联网下载约 $dlMb MB，装好本体约占 $instMb MB（装完自动删掉下载包）。${CLI_MEMORY_ADVICE_PYTHON}装完当场能用，不用重启引擎；默认「省着用」，「技能」里会多出一份分工说明，关掉开关或卸载时会一起消失。"

        "ffmpeg" ->
            "需要联网下载约 $dlMb MB，只安装 ffmpeg 程序（约占 $instMb MB，装完自动删掉下载包）。${CLI_MEMORY_ADVICE}装完当场能用，不用重启引擎；默认「省着用」，「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。"

        else -> buildString {
            append("需要联网下载约 $dlMb MB，装好约占 $instMb MB（装完自动删掉下载包）。")
            item.memoryNote?.let { append(it) }
            append("装完当场能用，不用重启引擎；「技能」里会多出一份使用说明，关掉开关或卸载时会一起消失。")
        }
    }
    return CliConfirmDialog(
        title = "安装「${item.displayName}」？",
        description = description,
        confirmLabel = "安装",
        danger = false,
    )
}

/** 卸载确认框：区分 libtv / Python（外置）/ ffmpeg，明确说明各自不受影响的内置能力和项目依赖去向。 */
fun cliRemoveConfirmDialog(tool: CliStore.Tool): CliConfirmDialog = when (tool.name) {
    "libtv" -> CliConfirmDialog(
        title = "删除「${tool.displayName}」？",
        description = "会把它的程序、登录凭据、缓存，以及「技能」里对应的那份使用说明一起删掉，删了以后要用得在这里重新装、重新登录。工作区里的文件不受影响。",
        confirmLabel = "删除",
        danger = true,
    )

    "python" -> CliConfirmDialog(
        title = "删除「${tool.displayName}」？",
        description = "会把外置 Python 程序、它自己目录里的数据，以及「技能」里对应的那份使用规划一起删掉。App 自带的内置 Python 和工作区里的文件不受影响；各项目之前装过的第三方包留在「项目管理 → 项目依赖」里，按需要单独清理。",
        confirmLabel = "删除",
        danger = true,
    )

    "ffmpeg" -> CliConfirmDialog(
        title = "删除「${tool.displayName}」？",
        description = "会把 ffmpeg 程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。App 自带的 15 个内置媒体工具和工作区里的文件都不受影响。",
        confirmLabel = "删除",
        danger = true,
    )

    else -> CliConfirmDialog(
        title = "删除「${tool.displayName}」？",
        description = if (tool.hasAuth) {
            "会把它的程序、登录凭据、缓存，以及「技能」里对应的那份使用说明一起删掉，删了以后要用得在这里重新装、重新登录。工作区里的文件不受影响。"
        } else {
            "会把「${tool.displayName}」程序、它自己目录里的数据，以及「技能」里对应的那份使用说明一起删掉。工作区里的文件不受影响。"
        },
        confirmLabel = "删除",
        danger = true,
    )
}

/** 坏记录清除确认框。 */
fun cliBrokenRemoveConfirmDialog(broken: CliStore.BrokenTool): CliConfirmDialog = CliConfirmDialog(
    title = "清除「${broken.displayName}」的记录？",
    description = "程序文件本来就不在了，只会清掉这条失效记录以及残留的缓存和技能。工作区里的文件不受影响。",
    confirmLabel = "清除记录",
    danger = true,
)

/** 清除登录确认框（仅 hasAuth 工具）。 */
fun cliClearLoginConfirmDialog(tool: CliStore.Tool): CliConfirmDialog = CliConfirmDialog(
    title = "清除「${tool.displayName}」的登录凭据？",
    description = "会退出登录、清掉它自己存的缓存。程序还在，不用重装，下次用要先重新登录。工作区里的文件不受影响。",
    confirmLabel = "清除",
    danger = true,
)

/** 安装进度横幅模型。 */
fun cliJobBanner(
    job: CliStore.InstallJob,
    available: List<CliStore.Available>,
    tools: List<CliStore.Tool>,
): CliJobBanner {
    val displayName = resolveToolDisplayName(job.name, available, tools)
    return CliJobBanner(
        name = job.name,
        displayName = displayName,
        title = CLI_INSTALLING_TITLE,
        progressText = cliInstallProgressText(job, displayName),
        progressFraction = cliInstallProgressFraction(job),
        hintText = CLI_INSTALLING_HINT,
    )
}

/** 安装进度文字：按阶段显示已下载 MB / 总大小 / 百分比或校验、解压、切换阶段。 */
fun cliInstallProgressText(job: CliStore.InstallJob, displayName: String): String = when (job.phase) {
    CliStore.PHASE_DOWNLOAD -> when {
        job.total > 0L -> {
            val clamped = job.received.coerceIn(0L, job.total)
            val percent = ((clamped * 100L) / job.total).toInt()
            "正在下载「$displayName」：${formatBytes(clamped)} / ${formatBytes(job.total)}（$percent%）"
        }

        job.received > 0L -> "正在下载「$displayName」：已下载 ${formatBytes(job.received)}"
        else -> "正在连接下载「$displayName」…"
    }

    CliStore.PHASE_VERIFY -> "正在核对「$displayName」校验值…"
    CliStore.PHASE_UNPACK -> "正在解压「$displayName」…"
    CliStore.PHASE_SWAP -> "正在安装「$displayName」并配置技能…"
    CliStore.PHASE_DONE -> "「$displayName」已装好"
    CliStore.PHASE_FAILED -> CliStore.installFailureMessage(job.error)
    else -> "正在下载并安装「$displayName」…"
}

/** 下载阶段且总字节数已知时返回 0f..1f 进度比例；校验/解压/未知总大小返回 null（不确定进度条）。 */
fun cliInstallProgressFraction(job: CliStore.InstallJob): Float? =
    if (job.phase == CliStore.PHASE_DOWNLOAD && job.total > 0L) {
        (job.received.coerceIn(0L, job.total).toFloat() / job.total.toFloat()).coerceIn(0f, 1f)
    } else {
        null
    }

/** 已有另一个工具正在安装时的互斥提示。 */
fun cliBusyInstallConflictText(
    activeJob: CliStore.InstallJob,
    available: List<CliStore.Available>,
    tools: List<CliStore.Tool>,
): String {
    val displayName = resolveToolDisplayName(activeJob.name, available, tools)
    return "正在装「$displayName」，等它装完再试。同一时刻只能装一个。"
}

private fun resolveToolDisplayName(
    name: String,
    available: List<CliStore.Available>,
    tools: List<CliStore.Tool>,
): String =
    available.firstOrNull { it.name == name }?.displayName
        ?: tools.firstOrNull { it.name == name }?.displayName
        ?: CliStore.defaultDisplayName(name, null)
