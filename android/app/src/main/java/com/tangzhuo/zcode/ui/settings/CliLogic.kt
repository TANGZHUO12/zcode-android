package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.CliStore
import com.tangzhuo.zcode.data.formatBytes
import com.tangzhuo.zcode.ui.DateFormat
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.formatDate
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId

/**
 * 「设置 → CLI」页的纯逻辑（不依赖 Compose 和 Android SDK，单测直接覆盖）：
 * - 列表 JSON / Store 状态 → 界面模型
 * - 按钮显隐（清除登录只给 hasAuth、使用方式只给 enabled && modes 非空、坏记录只给清除记录）
 * - 元信息行、关态停用说明、两档文案、工具详细介绍、各类确认框与进度文案
 *
 * 页上的文案都在 ui/StringsSettings（`StringsSettings.CLI_*`），这里只管按数据挑哪一条、把占位符填上；
 * 中文原文一张表、英文一张表，按当前界面语言取。
 */

internal const val CLI_SECTION_TITLE = "CLI"
// 下面三个名字现有单测（CliLogicTest）按它们断言，留着当词条的别名；别的地方一律直接写 StringsSettings.XXX。
internal val CLI_BROKEN_WARNING: String get() = StringsSettings.CLI_BROKEN_WARNING
internal val CLI_AVAILABLE_SUBTITLE_ALL: String get() = StringsSettings.CLI_AVAILABLE_SUBTITLE_ALL
internal val CLI_INSTALLING_TITLE: String get() = StringsSettings.CLI_INSTALLING_TITLE

/** 把两档的大小（MB）填进带 {dlMb} / {instMb} 的那条词条。 */
private fun String.withSizes(dlMb: Int, instMb: Int): String = replace("{dlMb}", dlMb.toString()).replace("{instMb}", instMb.toString())

/** 把工具名填进带 {name} 的那条词条。 */
private fun String.withName(name: String): String = replace("{name}", name)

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
    /** 挂在这张卡片底下的可选子项区块标题（按父工具动态生成）；没有子项时 null。 */
    val subOptionTitle: String? = null,
    /** 挂在这张卡片底下的可选子项（如 JDK 的 SQLLine、Python 的 ocr / latex）；没有就是空的。 */
    val subOptions: List<CliSubOption> = emptyList(),
    /** 兼容旧接口的字段：所有 CLI 版本/附件钉死，不提供“更新”；此值恒为 false，卡片只保留普通“重装”入口。 */
    val updateAvailable: Boolean = false,
    val updateActionLabel: String = StringsSettings.CLI_REINSTALL_BUTTON,
    val updateHint: String? = null,
) {
    /** 只有一个子项时直接取它（单数旧的调用方式）；多个子项用 [subOptions]。 */
    val subOption: CliSubOption? get() = subOptions.singleOrNull()
}

/**
 * 依赖另一个工具的子项（如「JDK（外置）」底下的 SQLLine、「Python（外置）」底下的 ocr / latex）：
 * 已装给 [installed]（开关、档位、卸载和普通已装卡片同形），没装给 [available]（安装入口、详情和「能装的」卡片同形）。
 * [hint] 只在它依赖的父工具装着但被关掉时有（「需要先打开 <父工具> 才能使用」，按父工具动态生成）。
 */
data class CliSubOption(
    val installed: CliInstalledCard? = null,
    val available: CliAvailableCard? = null,
    val hint: String? = null,
) {
    val tool: CliStore.Tool? get() = installed?.tool
    val item: CliStore.Available? get() = available?.item
}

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

/** 一个工具挂在哪个父工具底下：清单里的 requires；离线没报时按 CliStore 的离线默认表兜底。没有父工具就是 null。 */
internal fun CliStore.Tool.requiredParentName(): String? =
    requires?.trim()?.takeIf { it.isNotEmpty() } ?: CliStore.defaultRequires(name)

internal fun CliStore.Available.requiredParentName(): String? =
    requires?.trim()?.takeIf { it.isNotEmpty() } ?: CliStore.defaultRequires(name)

/** 父工具卡片底下子项区块的小标题：按父工具显示名动态生成（去「（外置）」/「 (external)」后缀），不写死工具名。 */
fun cliSubOptionTitle(parent: CliStore.Tool): String {
    val displayName = parent.displayName.ifBlank { parent.name }
    val shortName = displayName.removeSuffix("（外置）").removeSuffix(" (external)").trim().ifEmpty { displayName.trim() }
    return StringsSettings.CLI_SUBOPTION_TITLE.withName(shortName)
}

/** 父工具关着时子项上的提示：按父工具显示名动态生成；父工具开着时没有提示。 */
fun cliSubOptionHint(parent: CliStore.Tool): String? {
    if (parent.enabled) return null
    val displayName = parent.displayName.ifBlank { parent.name }
    return StringsSettings.CLI_SUBOPTION_NEEDS_PARENT.withName(displayName)
}

/** 子项详情页里的提示：父工具装着但关着时，和子项卡片上一样要求先打开父工具。 */
fun cliSubOptionBlockedHint(page: CliPageModel, item: CliStore.Available): String? {
    val parentName = item.requiredParentName() ?: return null
    val parentCard = page.installedCards.firstOrNull { it.tool.name == parentName } ?: return null
    return parentCard.subOptions.firstOrNull { it.item?.name == item.name || it.tool?.name == item.name }?.hint
}

private fun cliInstalledCardOf(tool: CliStore.Tool, state: CliStore.State): CliInstalledCard {
    val busyAction = state.busy[tool.name]
    val busy = busyAction != null
    val showMode = cliShowModeSelector(tool)
    return CliInstalledCard(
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
            CliStore.ACTION_REMOVE -> StringsSettings.CLI_DELETING
            null -> StringsSettings.CLI_DELETE
            else -> StringsSettings.CLI_WORKING
        },
        busy = busy,
        updateAvailable = false,
        updateActionLabel = StringsSettings.CLI_REINSTALL_BUTTON,
        updateHint = null,
    )
}

/** 设置页「重装」确认框标题：所有 CLI 版本/附件钉死，不提供“更新”。 */
fun cliReinstallTitle(tool: CliStore.Tool): String =
    StringsSettings.CLI_REINSTALL_CONFIRM_TITLE.replace("{name}", tool.displayName)

private fun cliAvailableCardOf(item: CliStore.Available, state: CliStore.State, activeJob: CliStore.InstallJob?): CliAvailableCard {
    val installingThis = activeJob?.name == item.name || state.busy[item.name] == CliStore.ACTION_INSTALL
    val otherInstalling = activeJob != null && activeJob.name != item.name
    return CliAvailableCard(
        item = item,
        displayName = item.displayName,
        versionLabel = cliVersionLabel(item.version),
        // 写了定稿简介的工具（CliStore.defaultSummary）按定稿文案展示摘要，没写的直接展示引擎返回的 description。
        summary = CliStore.defaultSummary(item.name).ifBlank { item.description },
        footerLine = cliAvailableFooterLine(item),
        installingThis = installingThis,
        otherInstalling = otherInstalling,
    )
}

/**
 * 某个父工具卡片底下的子项列表：按 requires 归属通用查找，已装的排在前面，没装的排在后面；
 * 同一个子项既在已装又在「能装的」里时只保留已装的那一张。父工具关着时每个子项都带「先打开父工具」的提示。
 */
private fun cliSubOptionsOf(
    parent: CliStore.Tool,
    state: CliStore.State,
    activeJob: CliStore.InstallJob?,
): List<CliSubOption> {
    val hint = cliSubOptionHint(parent)
    val seen = HashSet<String>()
    val result = ArrayList<CliSubOption>()
    for (child in state.tools) {
        if (child.requiredParentName() != parent.name || !seen.add(child.name)) continue
        result += CliSubOption(installed = cliInstalledCardOf(child, state), hint = hint)
    }
    for (item in state.available) {
        if (item.requiredParentName() != parent.name || !seen.add(item.name)) continue
        result += CliSubOption(available = cliAvailableCardOf(item, state, activeJob), hint = hint)
    }
    return result
}

/** 把 [CliStore.State] 转成「设置 → CLI」页的展示模型。 */
fun buildCliPageModel(state: CliStore.State): CliPageModel {
    val activeJob = state.job?.takeIf { it.active }

    // 有父工具的子项（requires 非空）不在顶层「已装」里单列：父工具装着时挂到它卡片底下，父工具没装时哪儿都不出现。
    val installedCards = state.tools.filter { it.requiredParentName() == null }.map { tool ->
        val subOptions = cliSubOptionsOf(tool, state, activeJob)
        val card = cliInstalledCardOf(tool, state)
        if (subOptions.isEmpty()) {
            card
        } else {
            card.copy(subOptionTitle = cliSubOptionTitle(tool), subOptions = subOptions)
        }
    }

    val brokenCards = state.broken.map { broken ->
        val busy = broken.name in state.busy
        CliBrokenCard(
            broken = broken,
            displayName = broken.displayName,
            warningText = StringsSettings.CLI_BROKEN_WARNING,
            actionLabel = if (busy) StringsSettings.CLI_WORKING else StringsSettings.CLI_CLEAR_RECORD,
            busy = busy,
        )
    }

    // 依赖父工具的子项不在「能装的」里出现：父工具装着时它在上面的子项里，父工具没装时它哪儿都不出现。
    val availableCards = state.available.filter { it.requiredParentName() == null }.map { item ->
        cliAvailableCardOf(item, state, activeJob)
    }

    val loadingInitial = state.loading && state.tools.isEmpty() && state.broken.isEmpty()
    val showEmptyInstalled = !loadingInitial && state.tools.isEmpty() && state.broken.isEmpty()
    val availableSubtitle = when {
        availableCards.isEmpty() -> null
        availableCards.size >= 3 -> StringsSettings.CLI_AVAILABLE_SUBTITLE_ALL
        else -> StringsSettings.CLI_AVAILABLE_SUBTITLE_PARTIAL
    }
    // 「全装了」要连子项也没得装才算：父工具在、子项还没装时，它虽然不在「能装的」里，仍然是可装的子项。
    val hasPendingSubOption = state.available.any { it.requiredParentName() != null }
    val showAllInstalledNote = !state.loading && availableCards.isEmpty() && !hasPendingSubOption && state.tools.isNotEmpty()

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
    parts += StringsSettings.CLI_TOTAL_SIZE.replace("{size}", formatBytes(tool.totalBytes.coerceAtLeast(0L)))
    if (tool.hasAuth) {
        parts += if (tool.homeBytes > 0L) StringsSettings.CLI_CREDENTIALS_SIZE.replace("{size}", formatBytes(tool.homeBytes)) else StringsSettings.CLI_NOT_LOGGED_IN
    } else if (tool.homeBytes > 0L) {
        parts += StringsSettings.CLI_OWN_DATA_SIZE.replace("{size}", formatBytes(tool.homeBytes))
    }
    cliInstalledDate(tool.installedAt)?.let { parts += StringsSettings.CLI_INSTALLED_AT.replace("{date}", it) }
    return parts.joinToString(" · ")
}

/**
 * 「装于」后面写的那个日期（按 [language] 的写法，中文「2026年12月16日」、英文「Dec 16, 2026」）。
 * [installedAt] 是引擎写的时刻（UTC 的 ISO 写法，比如 `2026-12-15T19:25:51.300Z`），要按设备所在的时区 [zone] 换成当地的日期。
 * 以前是直接截前 10 位：那是 UTC 的日期，凌晨装的在东八区会显示成前一天（用户 2026-12-16 报的）。
 * 解析不了（不是个带时区的时刻）返回 null，那一行就不写「装于」：宁可少一句，也不写一个错的日期。
 */
internal fun cliInstalledDate(
    installedAt: String?,
    zone: ZoneId = ZoneId.systemDefault(),
    language: AppLanguage = AppLanguage.current,
): String? {
    val text = installedAt?.trim().orEmpty()
    if (text.isEmpty()) return null
    val instant = runCatching { Instant.parse(text) }.getOrElse { runCatching { OffsetDateTime.parse(text).toInstant() }.getOrNull() } ?: return null
    return formatDate(instant.atZone(zone).toLocalDate(), DateFormat.YEAR_MONTH_DAY, language)
}

/** 开关关闭时的停用说明：规则一致，说明模型与终端都不能用且对应技能会同步隐藏；差别只在「留着」的是什么（登录态 / 项目依赖 / 数据）。 */
fun cliDisabledHint(tool: CliStore.Tool): String = when {
    tool.name == "libtv" || tool.hasAuth -> StringsSettings.CLI_DISABLED_HINT_AUTH

    tool.name == "python" -> StringsSettings.CLI_DISABLED_HINT_PYTHON

    tool.name == "ffmpeg" -> StringsSettings.CLI_DISABLED_HINT_FFMPEG

    else -> StringsSettings.CLI_DISABLED_HINT_OTHER
}

/** 档位的名字，不带「（默认）」标记（用于说明前缀和切换轻提示）。是默认档、带不带标记由 ModeOption 按数据管，这里不切字符串。 */
fun cliModeShortName(option: CliStore.ModeOption): String = option.name

/** 生成卡片里「使用方式」下方的两行说明（数据驱动，缺 shortDesc 时自动补默认文案）。 */
fun cliModeExplanationLines(tool: CliStore.Tool): List<String> =
    tool.modes.mapNotNull { option ->
        val desc = option.shortDesc.ifBlank { CliStore.defaultModeShortDesc(tool.name, option.id) }
        if (desc.isBlank()) null else StringsSettings.CLI_MODE_LINE.replace("{name}", cliModeShortName(option)).replace("{desc}", desc)
    }

/** 向上取整估算 MB（27,907,178 B → 27；27,394,787 B → 27；54,513,760 B → 52）。 */
fun cliApproxMb(bytes: Long): Int =
    ((bytes.coerceAtLeast(1L) + 1_048_575L) / 1_048_576L).toInt().coerceAtLeast(1)

/** 「能装的」卡片底部小字：`下载约 XX MB · 装好约 YY MB · 需要登录/不用登录 · 点开看介绍`。 */
fun cliAvailableFooterLine(item: CliStore.Available): String {
    val parts = ArrayList<String>(4)
    if (item.downloadBytes > 0L) parts += StringsSettings.CLI_DOWNLOAD_SIZE.replace("{size}", cliApproxMb(item.downloadBytes).toString())
    if (item.installedBytes > 0L) parts += StringsSettings.CLI_INSTALLED_SIZE.replace("{size}", cliApproxMb(item.installedBytes).toString())
    parts += if (item.hasAuth) StringsSettings.CLI_NEEDS_LOGIN else StringsSettings.CLI_NO_LOGIN
    parts += StringsSettings.CLI_TAP_FOR_DETAILS
    return parts.joinToString(" · ")
}

/** 点开「能装的」卡片后的详细介绍内容（写了专门介绍的工具照定稿文案，其余工具按后端字段兜底）。 */
fun cliToolDetail(item: CliStore.Available): CliToolDetail {
    val ver = cliVersionLabel(item.version)
    val dlMb = cliApproxMb(item.downloadBytes.takeIf { it > 0L } ?: CliStore.defaultDownloadBytes(item.name))
    val instMb = cliApproxMb(item.installedBytes.takeIf { it > 0L } ?: CliStore.defaultInstalledBytes(item.name))
    val linux = StringsSettings.CLI_OFFICIAL_LINUX

    return when (item.name) {
        "libtv" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(ver.takeIf { it.isNotEmpty() }, linux).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_LIBTV_WHAT)),
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT_CAN_DO, listOf(StringsSettings.CLI_DETAIL_LIBTV_CAN_DO)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_LIBTV_LOGIN)),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_LIBTV_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(StringsSettings.CLI_DETAIL_HOW_TO_USE, listOf(StringsSettings.CLI_DETAIL_LIBTV_HOW)),
            ),
        )

        "python" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(ver.takeIf { it.isNotEmpty() }, linux).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_PYTHON_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_PYTHON_DIFF,
                    listOf(
                        StringsSettings.CLI_DETAIL_PYTHON_BUILTIN,
                        StringsSettings.CLI_DETAIL_PYTHON_EXTERNAL,
                        StringsSettings.CLI_DETAIL_PYTHON_COEXIST,
                    ),
                ),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_PYTHON_SIZE_DEPS_HEADING,
                    listOf(StringsSettings.CLI_DETAIL_PYTHON_SIZE.withSizes(dlMb, instMb)),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(StringsSettings.CLI_MEMORY_ADVICE_PYTHON)),
                CliDetailSection(StringsSettings.CLI_DETAIL_PYTHON_CANT_INSTALL_HEADING, listOf(StringsSettings.CLI_DETAIL_PYTHON_LIMITS)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        "ffmpeg" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                item.license ?: "GPL-3.0",
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_FFMPEG_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_FFMPEG_DIFF,
                    listOf(
                        StringsSettings.CLI_DETAIL_FFMPEG_BUILTIN,
                        StringsSettings.CLI_DETAIL_FFMPEG_EXTERNAL,
                        StringsSettings.CLI_DETAIL_FFMPEG_NOTE,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_FFMPEG_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(StringsSettings.CLI_MEMORY_ADVICE)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        "jdk" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                item.license ?: "GPL-2.0-with-classpath-exception",
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_JDK_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_JDK_DIFF,
                    listOf(
                        StringsSettings.CLI_DETAIL_JDK_PROJECT,
                        StringsSettings.CLI_DETAIL_JDK_EXTERNAL,
                        StringsSettings.CLI_DETAIL_JDK_COEXIST,
                        StringsSettings.CLI_DETAIL_JDK_SQLINE,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_JDK_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(StringsSettings.CLI_MEMORY_ADVICE_JDK)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 Dart（1.6.9）：App 里没有内置 Dart，所以没有「和内置工具什么关系」那一节，也不提两档。
        "dart" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                item.license ?: "BSD-3-Clause",
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_DART_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_DART_CAN_DO,
                        StringsSettings.CLI_DETAIL_DART_EXE,
                        StringsSettings.CLI_DETAIL_DART_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_DART_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(StringsSettings.CLI_MEMORY_ADVICE_DART)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 R（1.7.0）：App 里同样没有内置 R，照 Dart 的样子来（没有「和内置工具什么关系」那一节，不提两档）；
        // 「能干什么」里多一条说清哪些包装不了（没有编译器、预装库只读），这条限制用户最容易踩。
        "r" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                // 兜底的许可照清单里 r 条目的 license 抄（引擎没报的时候才用）。
                item.license ?: "GPL-2.0-or-later / GPL-3.0",
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_R_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_R_CAN_DO,
                        StringsSettings.CLI_DETAIL_R_ENTRY,
                        StringsSettings.CLI_DETAIL_R_LIMITS,
                        StringsSettings.CLI_DETAIL_R_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_R_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(StringsSettings.CLI_MEMORY_ADVICE_R)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 PHP（1.7.x）：App 里没有内置 PHP，照 R / Octave 的结构来。
        // 「能干什么」下面四条：能干的 + 扩展、入口、用不了的、只有开关不分两档；清单的 memoryNote 已填（建议 8 GB），
        // 详情页固定有「设备内存建议」一节，引擎没给时用 CLI_MEMORY_ADVICE_PHP 兜底。
        "php" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                // 兜底的许可照清单里 php 条目的 license 抄（引擎没报的时候才用）。
                item.license ?: "PHP-3.01",
            ).joinToString(" · "),
            sections = buildList {
                add(CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_PHP_WHAT)))
                add(
                    CliDetailSection(
                        StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                        listOf(
                            StringsSettings.CLI_DETAIL_PHP_CAN_DO,
                            StringsSettings.CLI_DETAIL_PHP_ENTRY,
                            StringsSettings.CLI_DETAIL_PHP_LIMITS,
                            StringsSettings.CLI_DETAIL_PHP_SWITCH,
                        ),
                    ),
                )
                add(CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_PHP_SIZE.withSizes(dlMb, instMb))))
                add(
                    CliDetailSection(
                        StringsSettings.CLI_DETAIL_MEMORY,
                        listOf(item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_PHP),
                    ),
                )
                add(CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)))
            },
        )

        // 外置 ImageMagick（1.7.x）：有两档，只管模型平时先用内置还是先用外置，装的内容不分档。
        // 「能干什么」下面四条：能力（不含普通 PDF 优先）、入口（shell 主函数 imagemagick / 8 个映射函数与 cli_run 的 program）、PDF 与 PS/EPS 路由及 Ghostscript 加固、两档说明。
        "imagemagick" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                // 兜底的许可照清单里 imagemagick 条目的 license 抄（引擎没报的时候才用）。
                item.license ?: "ImageMagick License",
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_IMAGEMAGICK_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_IMAGEMAGICK_CAN_DO,
                        StringsSettings.CLI_DETAIL_IMAGEMAGICK_ENTRY,
                        StringsSettings.CLI_DETAIL_IMAGEMAGICK_LIMITS,
                        StringsSettings.CLI_DETAIL_IMAGEMAGICK_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_IMAGEMAGICK_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(StringsSettings.CLI_MEMORY_ADVICE_IMAGEMAGICK)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 C# / .NET SDK（1.7.x）：App 里没有内置 .NET，只有开关；会编译，编出来的程序在工作区里直接跑。
        // 「能干什么」下面六条：能力、会编译、NuGet 源、入口、下载源只有微软、只有开关不分两档。
        "dotnet" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                // 兜底的许可照清单里 dotnet 条目的 license 抄（引擎没报的时候才用）。
                item.license ?: "MIT",
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_DOTNET_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_DOTNET_CAN_DO,
                        StringsSettings.CLI_DETAIL_DOTNET_COMPILE,
                        StringsSettings.CLI_DETAIL_DOTNET_NUGET,
                        StringsSettings.CLI_DETAIL_DOTNET_ENTRY,
                        StringsSettings.CLI_DETAIL_DOTNET_LIMITS,
                        StringsSettings.CLI_DETAIL_DOTNET_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_DOTNET_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(StringsSettings.CLI_MEMORY_ADVICE_DOTNET)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 SQLLine（1.7.4）：JDK（外置）卡片底下的可选子项，借 JDK 的 java 运行；有两档（和内置 Python 的 sqlite3 重叠）。
        // 照 PHP / C# 的五节结构；「能干什么」下面六条：能力、怎么用（只能非交互）、入口、限制、要先装并打开 JDK、两档说明。
        "sqlline" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                // 兜底的许可照清单里 sqlline 条目的 license 抄（引擎没报的时候才用）。
                item.license ?: StringsSettings.CLI_LICENSE_SQLINE,
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_SQLINE_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_SQLINE_CAN_DO,
                        StringsSettings.CLI_DETAIL_SQLINE_HOW,
                        StringsSettings.CLI_DETAIL_SQLINE_ENTRY,
                        StringsSettings.CLI_DETAIL_SQLINE_LIMITS,
                        StringsSettings.CLI_DETAIL_SQLINE_JDK,
                        StringsSettings.CLI_DETAIL_SQLINE_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_SQLINE_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_MEMORY,
                    listOf(item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_SQLINE),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 SSH（1.7.4）：OpenSSH 客户端，做法 A 只当普通工具；只能密钥认证、没有终端、只能 IPv4；只有开关不分两档。
        "ssh" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                // 兜底的许可照清单里 ssh 条目的 license 抄（引擎没报的时候才用）。
                item.license ?: StringsSettings.CLI_LICENSE_SSH,
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_SSH_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_SSH_CAN_DO,
                        StringsSettings.CLI_DETAIL_SSH_ENTRY,
                        StringsSettings.CLI_DETAIL_SSH_LIMITS,
                        StringsSettings.CLI_DETAIL_SSH_RISK,
                        StringsSettings.CLI_DETAIL_SSH_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_SSH_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_MEMORY,
                    listOf(item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_SSH),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 OCR（1.7.5）：Python（外置）卡片下的子项，借外置 Python 运行；有两档；项目依赖 ocr-site 首次运行时离线解压。
        "ocr" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                item.license ?: StringsSettings.CLI_LICENSE_OCR,
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_OCR_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_OCR_CAN_DO,
                        StringsSettings.CLI_DETAIL_OCR_ENTRY,
                        StringsSettings.CLI_DETAIL_OCR_LIMITS,
                        StringsSettings.CLI_DETAIL_OCR_PYTHON,
                        StringsSettings.CLI_DETAIL_OCR_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_OCR_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_MEMORY,
                    listOf(item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_OCR),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 LaTeX（1.7.5）：Python（外置）卡片下的子项，借外置 Python 运行；只有开关不分两档；项目依赖 latex-texmf 首次运行时离线解压。
        "latex" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                item.license ?: StringsSettings.CLI_LICENSE_LATEX,
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_LATEX_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_LATEX_CAN_DO,
                        StringsSettings.CLI_DETAIL_LATEX_ENTRY,
                        StringsSettings.CLI_DETAIL_LATEX_LIMITS,
                        StringsSettings.CLI_DETAIL_LATEX_PYTHON,
                        StringsSettings.CLI_DETAIL_LATEX_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_LATEX_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_MEMORY,
                    listOf(item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_LATEX),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 GNU Octave（1.7.0，界面上叫「科学计算」）：App 里没有内置 Octave，照 R 的结构来。
        // 「能干什么」下面五条：数值计算、只能算不能画图（要图存成 CSV 交给内置 Python 画）、入口、用不了的、只有开关不分两档。
        "octave" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                // 兜底的许可照清单里 octave 条目的 license 抄（引擎没报的时候才用）。
                item.license ?: "GPL-3.0-or-later",
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_OCTAVE_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_OCTAVE_CAN_DO,
                        StringsSettings.CLI_DETAIL_OCTAVE_NO_PLOT,
                        StringsSettings.CLI_DETAIL_OCTAVE_ENTRY,
                        StringsSettings.CLI_DETAIL_OCTAVE_LIMITS,
                        StringsSettings.CLI_DETAIL_OCTAVE_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_OCTAVE_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(StringsSettings.CLI_MEMORY_ADVICE_OCTAVE)),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        // 外置 Pandoc（1.7.7）：独立工具，说明按「能干什么 / 限制 / 大小 / 内存」分节写，
        // 不再把整段清单简介塞进一节，小屏弹窗里才读得完、按钮也留得住。
        "pandoc" -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(
                ver.takeIf { it.isNotEmpty() },
                linux,
                item.license ?: StringsSettings.CLI_LICENSE_PANDOC,
            ).joinToString(" · "),
            sections = listOf(
                CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(StringsSettings.CLI_DETAIL_PANDOC_WHAT)),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_WHAT_CAN_DO,
                    listOf(
                        StringsSettings.CLI_DETAIL_PANDOC_CAN_DO,
                        StringsSettings.CLI_DETAIL_PANDOC_LIMITS,
                        StringsSettings.CLI_DETAIL_PANDOC_PDF,
                        StringsSettings.CLI_DETAIL_PANDOC_SWITCH,
                    ),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_SIZE, listOf(StringsSettings.CLI_DETAIL_PANDOC_SIZE.withSizes(dlMb, instMb))),
                CliDetailSection(
                    StringsSettings.CLI_DETAIL_MEMORY,
                    listOf(item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_PANDOC),
                ),
                CliDetailSection(StringsSettings.CLI_DETAIL_LOGIN, listOf(StringsSettings.CLI_DETAIL_NO_LOGIN)),
            ),
        )

        else -> CliToolDetail(
            title = item.displayName,
            subtitle = listOfNotNull(ver.takeIf { it.isNotEmpty() }, linux, item.license).joinToString(" · "),
            sections = buildList {
                if (item.description.isNotBlank()) add(CliDetailSection(StringsSettings.CLI_DETAIL_WHAT, listOf(item.description)))
                if (item.downloadBytes > 0L || item.installedBytes > 0L) {
                    val sizeParts = buildList {
                        if (item.downloadBytes > 0L) add(StringsSettings.CLI_DETAIL_DOWNLOAD.withSizes(dlMb, instMb))
                        if (item.installedBytes > 0L) add(StringsSettings.CLI_DETAIL_INSTALLED_SIZE.withSizes(dlMb, instMb))
                    }
                    add(
                        CliDetailSection(
                            StringsSettings.CLI_DETAIL_SIZE,
                            listOf(StringsSettings.CLI_DETAIL_SIZE_LINE.replace("{parts}", sizeParts.joinToString(StringsSettings.CLI_LIST_COMMA))),
                        ),
                    )
                }
                item.memoryNote?.let { add(CliDetailSection(StringsSettings.CLI_DETAIL_MEMORY, listOf(it))) }
                add(
                    CliDetailSection(
                        StringsSettings.CLI_DETAIL_LOGIN,
                        listOf(if (item.hasAuth) StringsSettings.CLI_DETAIL_LOGIN_REQUIRED else StringsSettings.CLI_DETAIL_NO_LOGIN),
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
    // 带 {advice} 的那几条：先把大小填上，再把这一句内存建议填进去。
    fun withAdvice(text: String, advice: String) = text.withSizes(dlMb, instMb).replace("{advice}", advice)
    val description = when (item.name) {
        "libtv" -> StringsSettings.CLI_INSTALL_DESC_LIBTV.withSizes(dlMb, instMb)

        "python" -> withAdvice(StringsSettings.CLI_INSTALL_DESC_PYTHON, StringsSettings.CLI_MEMORY_ADVICE_PYTHON)

        "ffmpeg" -> withAdvice(StringsSettings.CLI_INSTALL_DESC_FFMPEG, StringsSettings.CLI_MEMORY_ADVICE)

        "jdk" -> withAdvice(StringsSettings.CLI_INSTALL_DESC_JDK, StringsSettings.CLI_MEMORY_ADVICE_JDK)

        "dart" -> withAdvice(StringsSettings.CLI_INSTALL_DESC_DART, StringsSettings.CLI_MEMORY_ADVICE_DART)

        "r" -> withAdvice(StringsSettings.CLI_INSTALL_DESC_R, StringsSettings.CLI_MEMORY_ADVICE_R)

        "octave" -> withAdvice(StringsSettings.CLI_INSTALL_DESC_OCTAVE, StringsSettings.CLI_MEMORY_ADVICE_OCTAVE)

        // 清单的 memoryNote 已填（建议 8 GB）；引擎没给时用 CLI_MEMORY_ADVICE_PHP 兜底，和 R / Octave 一样固定出现。
        "php" -> withAdvice(
            StringsSettings.CLI_INSTALL_DESC_PHP,
            item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_PHP,
        )

        "imagemagick" -> withAdvice(StringsSettings.CLI_INSTALL_DESC_IMAGEMAGICK, StringsSettings.CLI_MEMORY_ADVICE_IMAGEMAGICK)

        "dotnet" -> withAdvice(StringsSettings.CLI_INSTALL_DESC_DOTNET, StringsSettings.CLI_MEMORY_ADVICE_DOTNET)

        "sqlline" -> withAdvice(
            StringsSettings.CLI_INSTALL_DESC_SQLINE,
            item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_SQLINE,
        )

        "ssh" -> withAdvice(
            StringsSettings.CLI_INSTALL_DESC_SSH,
            item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_SSH,
        )

        "ocr" -> withAdvice(
            StringsSettings.CLI_INSTALL_DESC_OCR,
            item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_OCR,
        )

        "latex" -> withAdvice(
            StringsSettings.CLI_INSTALL_DESC_LATEX,
            item.memoryNote?.takeIf { it.isNotBlank() } ?: StringsSettings.CLI_MEMORY_ADVICE_LATEX,
        )

        else -> {
            val advice = item.memoryNote.orEmpty()
            val head = if (advice.isEmpty()) {
                StringsSettings.CLI_INSTALL_SIZE_DEFAULT.withSizes(dlMb, instMb)
            } else {
                StringsSettings.CLI_INSTALL_SIZE_DEFAULT_WITH_ADVICE.withSizes(dlMb, instMb).replace("{advice}", advice)
            }
            head + StringsSettings.CLI_INSTALL_TAIL_DEFAULT
        }
    }
    return CliConfirmDialog(
        title = StringsSettings.CLI_INSTALL_TITLE.withName(item.displayName),
        description = description,
        confirmLabel = StringsSettings.CLI_INSTALL,
        danger = false,
    )
}

/** 卸载确认框：写了专门文案的工具各用各的（说清哪些东西不受影响、留下的数据去哪了），其余工具一条通用的（要登录的除外）。 */
fun cliRemoveConfirmDialog(tool: CliStore.Tool): CliConfirmDialog {
    val title = StringsSettings.CLI_REMOVE_TITLE.withName(tool.displayName)
    val confirmLabel = StringsSettings.CLI_DELETE
    return when (tool.name) {
        "libtv" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_LIBTV, confirmLabel = confirmLabel, danger = true)

        "python" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_PYTHON, confirmLabel = confirmLabel, danger = true)

        "ffmpeg" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_FFMPEG, confirmLabel = confirmLabel, danger = true)

        "jdk" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_JDK, confirmLabel = confirmLabel, danger = true)

        "dart" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_DART, confirmLabel = confirmLabel, danger = true)

        "r" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_R, confirmLabel = confirmLabel, danger = true)

        "octave" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_OCTAVE, confirmLabel = confirmLabel, danger = true)

        "php" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_PHP, confirmLabel = confirmLabel, danger = true)

        "imagemagick" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_IMAGEMAGICK, confirmLabel = confirmLabel, danger = true)

        "dotnet" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_DOTNET, confirmLabel = confirmLabel, danger = true)

        "sqlline" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_SQLINE, confirmLabel = confirmLabel, danger = true)

        "ssh" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_SSH, confirmLabel = confirmLabel, danger = true)

        "ocr" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_OCR, confirmLabel = confirmLabel, danger = true)

        "latex" -> CliConfirmDialog(title = title, description = StringsSettings.CLI_REMOVE_DESC_LATEX, confirmLabel = confirmLabel, danger = true)

        else -> CliConfirmDialog(
            title = title,
            description = if (tool.hasAuth) {
                StringsSettings.CLI_REMOVE_DESC_LIBTV
            } else {
                StringsSettings.CLI_REMOVE_DESC_OTHER.withName(tool.displayName)
            },
            confirmLabel = confirmLabel,
            danger = true,
        )
    }
}

/** 坏记录清除确认框。 */
fun cliBrokenRemoveConfirmDialog(broken: CliStore.BrokenTool): CliConfirmDialog = CliConfirmDialog(
    title = StringsSettings.CLI_CLEAR_RECORD_TITLE.withName(broken.displayName),
    description = StringsSettings.CLI_CLEAR_RECORD_DESC,
    confirmLabel = StringsSettings.CLI_CLEAR_RECORD,
    danger = true,
)

/** 清除登录确认框（仅 hasAuth 工具）。 */
fun cliClearLoginConfirmDialog(tool: CliStore.Tool): CliConfirmDialog = CliConfirmDialog(
    title = StringsSettings.CLI_CLEAR_LOGIN_TITLE.withName(tool.displayName),
    description = StringsSettings.CLI_CLEAR_LOGIN_DESC,
    confirmLabel = StringsSettings.CLI_CLEAR,
    danger = true,
)

/** 清单里放宽了下载总时限的工具（分钟）：列表 / 清单里带了 downloadTimeoutMs 时以那个为准，这里是没有字段时的离线准值。 */
private val CLI_DOWNLOAD_TIMEOUT_MINUTES: Map<String, Int> = mapOf(
    "dotnet" to 20,
    "ocr" to 15,
    "latex" to 30,
)

/** 默认的下载总时限（分钟）：清单没报 downloadTimeoutMs 又不在上面的映射里时用。 */
private const val CLI_DOWNLOAD_TIMEOUT_MINUTES_DEFAULT = 10

/**
 * 下载总时限（分钟）：优先从清单 / 列表带回来的 downloadTimeoutMs（毫秒）换算；没有时按准确映射兜底，
 * 不把 OCR / LaTeX 都显示成 10 分钟。
 */
internal fun cliDownloadTimeoutMinutes(name: String, downloadTimeoutMs: Long? = null): Int {
    val ms = downloadTimeoutMs?.takeIf { it > 0L }
    if (ms != null) return ((ms + 59_999L) / 60_000L).toInt().coerceAtLeast(1)
    return CLI_DOWNLOAD_TIMEOUT_MINUTES[name] ?: CLI_DOWNLOAD_TIMEOUT_MINUTES_DEFAULT
}

/** 从安装任务名对应的清单 / 已装条目里取 downloadTimeoutMs；没有就是 null（走离线映射）。 */
private fun cliDownloadTimeoutMsOf(name: String, available: List<CliStore.Available>, tools: List<CliStore.Tool>): Long? =
    available.firstOrNull { it.name == name }?.downloadTimeoutMs
        ?: tools.firstOrNull { it.name == name }?.downloadTimeoutMs

/** 安装进度横幅模型。 */
fun cliJobBanner(
    job: CliStore.InstallJob,
    available: List<CliStore.Available>,
    tools: List<CliStore.Tool>,
): CliJobBanner {
    val displayName = resolveToolDisplayName(job.name, available, tools)
    val timeoutMs = cliDownloadTimeoutMsOf(job.name, available, tools)
    return CliJobBanner(
        name = job.name,
        displayName = displayName,
        title = StringsSettings.CLI_INSTALLING_TITLE,
        progressText = cliInstallProgressText(job, displayName),
        progressFraction = cliInstallProgressFraction(job),
        hintText = StringsSettings.CLI_INSTALLING_HINT.replace("{minutes}", cliDownloadTimeoutMinutes(job.name, timeoutMs).toString()),
    )
}

/** 安装进度文字：按阶段显示已下载 MB / 总大小 / 百分比或校验、解压、切换阶段。 */
fun cliInstallProgressText(job: CliStore.InstallJob, displayName: String): String = when (job.phase) {
    CliStore.PHASE_DOWNLOAD -> when {
        job.total > 0L -> {
            val clamped = job.received.coerceIn(0L, job.total)
            val percent = ((clamped * 100L) / job.total).toInt()
            StringsSettings.CLI_PROGRESS_DOWNLOAD
                .withName(displayName)
                .replace("{received}", formatBytes(clamped))
                .replace("{total}", formatBytes(job.total))
                .replace("{percent}", percent.toString())
        }

        job.received > 0L -> StringsSettings.CLI_PROGRESS_DOWNLOADED.withName(displayName).replace("{received}", formatBytes(job.received))
        else -> StringsSettings.CLI_PROGRESS_CONNECTING.withName(displayName)
    }

    CliStore.PHASE_VERIFY -> StringsSettings.CLI_PROGRESS_VERIFY.withName(displayName)
    CliStore.PHASE_UNPACK -> StringsSettings.CLI_PROGRESS_UNPACK.withName(displayName)
    CliStore.PHASE_SWAP -> StringsSettings.CLI_PROGRESS_SWAP.withName(displayName)
    CliStore.PHASE_DONE -> StringsSettings.CLI_PROGRESS_DONE.withName(displayName)
    CliStore.PHASE_FAILED -> CliStore.installFailureMessage(job.error)
    else -> StringsSettings.CLI_PROGRESS_GENERIC.withName(displayName)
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
    return StringsSettings.CLI_BUSY_CONFLICT.withName(displayName)
}

private fun resolveToolDisplayName(
    name: String,
    available: List<CliStore.Available>,
    tools: List<CliStore.Tool>,
): String =
    available.firstOrNull { it.name == name }?.displayName
        ?: tools.firstOrNull { it.name == name }?.displayName
        ?: CliStore.defaultDisplayName(name, null)
