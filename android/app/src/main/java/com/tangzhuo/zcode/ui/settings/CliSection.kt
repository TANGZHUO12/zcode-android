package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.CliStore
import com.tangzhuo.zcode.engine.EngineState
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.DoodleImage
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZDivider
import com.tangzhuo.zcode.ui.components.ZSelect
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.DoodleIcon
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.ArtSurface
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import com.tangzhuo.zcode.ui.theme.artSurface
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.DoodleTheme
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.rememberSketchShape
import com.tangzhuo.zcode.ui.theme.sketchBorder
import kotlinx.coroutines.launch

/**
 * 设置 → CLI（1.6.7）：给模型和终端按需安装官方 Linux 版命令行工具。清单在引擎那边（`engine/cli/state.mjs`），界面不写死名单，
 * 引擎报几个就画几张卡；本文件里按工具名分支的地方只有图标映射（[CliToolIcon]，没画过图标的用分区的通用图标）。
 *
 * 安装、开关、切换使用方式、清除登录和删除全部在这里由用户自己管，模型不能自己装也不能删。
 * 所有管理请求经引擎进程内存里的独立管理令牌（[EngineState.Ready.cliAdminToken]）走 `/cli/` 路径，
 * 安装为异步任务 + 轮询进度，避免大包下载撞读超时。
 */
@Composable
internal fun CliSection(model: AppModel) {
    val ready = model.engine.state.collectAsState().value as? EngineState.Ready
    val state by model.cli.state.collectAsState()
    val scope = rememberCoroutineScope()

    var detailItem by remember { mutableStateOf<CliStore.Available?>(null) }
    var confirmInstall by remember { mutableStateOf<CliStore.Available?>(null) }
    var confirmReinstall by remember { mutableStateOf<CliStore.Tool?>(null) }
    var confirmRemove by remember { mutableStateOf<RemoveTarget?>(null) }
    var confirmClear by remember { mutableStateOf<CliStore.Tool?>(null) }

    val port = ready?.cliPort ?: 0
    val adminToken = ready?.cliAdminToken.orEmpty()

    // 进页面、引擎重启（端口或管理令牌变化）、切界面语言时重读一次；如果当前没有进行中的安装任务，顺手清掉上次留下的提示语。
    // 切语言也要重读：两档的名字和说明、离线的默认文案是解析清单的时候按当时的语言取的，重读一遍才换成新语言。
    LaunchedEffect(port, adminToken, AppLanguage.current) {
        if (state.job?.active != true) model.cli.clearNotice()
        model.cli.load(port, adminToken)
    }

    // 正在看介绍页的工具如果后台装好了，自动收起介绍页。
    LaunchedEffect(state.tools) {
        val viewing = detailItem ?: return@LaunchedEffect
        if (state.tools.any { it.name == viewing.name }) detailItem = null
    }

    // 模型里带着文案（按钮的字、停用说明），切了语言要重新生成一份。
    val page = remember(state, AppLanguage.current) { buildCliPageModel(state) }

    SettingsSectionFrame(
        model = model,
        title = CLI_SECTION_TITLE,
        needsSettings = false,
        actions = {
            SettingsRefreshButton(
                refreshing = state.loading,
                label = Zh.COMMON_REFRESH,
                enabled = port > 0 && adminToken.isNotEmpty(),
            ) {
                scope.launch { model.cli.load(port, adminToken) }
            }
        },
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
            // 顶部说明卡
            CliCard(seed = 20) {
                Text(StringsSettings.CLI_INTRO_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(StringsSettings.CLI_INTRO_BODY, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    text = buildAnnotatedString {
                        append(StringsSettings.CLI_INTRO_NOTE_PREFIX)
                        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)) {
                            append(StringsSettings.CLI_INTRO_NOTE_BOLD)
                        }
                        append(StringsSettings.CLI_INTRO_NOTE_SUFFIX)
                    },
                    style = ZCodeType.uiXs,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            // 进行中的安装进度卡片
            page.jobBanner?.let { banner ->
                CliInstallProgressCard(banner)
            }

            // 错误条与成功提示条
            page.error?.let { message ->
                InlineNoticeBar(message, NoticeTone.Error)
            }
            page.notice?.let { message ->
                CliSuccessBanner(message)
            }

            // 「已装」分组
            Text(StringsSettings.CLI_INSTALLED_HEADER, style = ZCodeType.uiBaseSemiBold, color = MaterialTheme.colorScheme.onSurface)
            if (page.loadingInitial) {
                Text(StringsSettings.CLI_LOADING_TEXT, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else if (page.showEmptyInstalled) {
                Text(StringsSettings.CLI_EMPTY_INSTALLED_TEXT, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }

            page.installedCards.forEachIndexed { index, card ->
                CliInstalledToolCard(
                    card = card,
                    seed = 30 + index,
                    onToggle = { enabled ->
                        scope.launch { model.cli.setEnabled(port, adminToken, card.tool.name, enabled) }
                    },
                    onSelectMode = { mode ->
                        scope.launch { model.cli.setMode(port, adminToken, card.tool.name, mode) }
                    },
                    onClearLogin = { confirmClear = card.tool },
                    onDelete = { confirmRemove = RemoveTarget.Installed(card.tool) },
                    onReinstall = { tool -> confirmReinstall = tool },
                    onSubToggle = { tool, enabled ->
                        scope.launch { model.cli.setEnabled(port, adminToken, tool.name, enabled) }
                    },
                    onSubSelectMode = { tool, mode ->
                        scope.launch { model.cli.setMode(port, adminToken, tool.name, mode) }
                    },
                    onSubDelete = { tool -> confirmRemove = RemoveTarget.Installed(tool) },
                    onSubOpenDetail = { item -> detailItem = item },
                    onSubInstall = { item -> confirmInstall = item },
                )
            }

            // 坏记录卡片（注册表里有，程序目录不在了）
            page.brokenCards.forEachIndexed { index, card ->
                CliBrokenToolCard(
                    card = card,
                    seed = 60 + index,
                    onClearRecord = { confirmRemove = RemoveTarget.Broken(card.broken) },
                )
            }

            // 「能装的」分组
            if (page.availableCards.isNotEmpty()) {
                ZDivider(modifier = Modifier.padding(top = 4.dp))
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(StringsSettings.CLI_AVAILABLE_HEADER, style = ZCodeType.uiBaseSemiBold, color = MaterialTheme.colorScheme.onSurface)
                    page.availableSubtitle?.let { subtitle ->
                        Text(subtitle, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                page.availableCards.forEachIndexed { index, card ->
                    CliAvailableToolCard(
                        card = card,
                        seed = 80 + index,
                        onClick = { detailItem = card.item },
                    )
                }
            } else if (page.showAllInstalledNote) {
                ZDivider(modifier = Modifier.padding(top = 4.dp))
                Text(StringsSettings.CLI_ALL_INSTALLED_TEXT, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtle)
            }
        }
    }

    // 工具详情介绍弹窗
    detailItem?.let { item ->
        val activeJob = state.job?.takeIf { it.active }
        val installingThis = activeJob?.name == item.name || state.busy[item.name] == CliStore.ACTION_INSTALL
        val otherInstalling = activeJob != null && activeJob.name != item.name
        val conflictText = activeJob?.takeIf { otherInstalling }?.let { cliBusyInstallConflictText(it, state.available, state.tools) }
        val activeBanner = activeJob?.takeIf { installingThis }?.let { cliJobBanner(it, state.available, state.tools) }
        // 父工具装着但关着时，子项的详情里也不给点安装：提示要先打开对应父工具。
        val blockedText = cliSubOptionBlockedHint(page, item)
        CliToolDetailDialog(
            item = item,
            installingThis = installingThis,
            otherInstalling = otherInstalling,
            activeBanner = activeBanner,
            conflictText = conflictText,
            blockedText = blockedText,
            onDismiss = { detailItem = null },
            onInstallClick = {
                detailItem = null
                confirmInstall = item
            },
        )
    }

    // 安装确认框（主操作按钮，非红色危险按钮）。对话框的文案按当前语言生成，切了语言要重新生成（下面几个 remember 同理）。
    confirmInstall?.let { item ->
        val dialog = remember(item, AppLanguage.current) { cliInstallConfirmDialog(item) }
        ZDialog(onDismissRequest = { confirmInstall = null }, title = dialog.title) {
            Text(
                dialog.description,
                style = ZCodeType.uiBase,
                color = MaterialTheme.colorScheme.onSurface,
                // 英文长说明或大字号下，说明自己滚动，「取消 / 安装」固定在底部。
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
            )
            Row(modifier = Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Zh.COMMON_CANCEL, onClick = { confirmInstall = null })
                ZButton(dialog.confirmLabel, primary = true, onClick = {
                    val target = item
                    confirmInstall = null
                    scope.launch { model.cli.install(port, adminToken, target.name) }
                })
            }
        }
    }

    // 已装工具的「重装」确认框（所有 CLI 版本/附件钉死，不提供“更新”；同版本重复安装保持 already，不做附件修复）。
    confirmReinstall?.let { target ->
        ZDialog(onDismissRequest = { confirmReinstall = null }, title = cliReinstallTitle(target)) {
            Text(StringsSettings.CLI_REINSTALL_CONFIRM_DESC, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
            Row(modifier = Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(Zh.COMMON_CANCEL, onClick = { confirmReinstall = null })
                ZButton(StringsSettings.CLI_REINSTALL_BUTTON, primary = true, onClick = {
                    val name = target.name
                    confirmReinstall = null
                    scope.launch { model.cli.install(port, adminToken, name) }
                })
            }
        }
    }

    // 卸载 / 清除坏记录确认框（已装的按工具挑文案，没写专门文案的工具用通用的那条；坏记录单独一条。文案在 CliLogic.kt）
    confirmRemove?.let { target ->
        val dialog = remember(target, AppLanguage.current) {
            when (target) {
                is RemoveTarget.Installed -> cliRemoveConfirmDialog(target.tool)
                is RemoveTarget.Broken -> cliBrokenRemoveConfirmDialog(target.broken)
            }
        }
        ConfirmDialog(
            title = dialog.title,
            description = dialog.description,
            confirmLabel = dialog.confirmLabel,
            onDismiss = { confirmRemove = null },
            onConfirm = {
                scope.launch {
                    when (target) {
                        is RemoveTarget.Installed -> model.cli.remove(port, adminToken, target.tool.name, broken = false)
                        is RemoveTarget.Broken -> model.cli.remove(port, adminToken, target.broken.name, broken = true)
                    }
                }
            },
        )
    }

    // 清除登录确认框（仅 hasAuth 工具，如 libtv）
    confirmClear?.let { tool ->
        val dialog = remember(tool, AppLanguage.current) { cliClearLoginConfirmDialog(tool) }
        ConfirmDialog(
            title = dialog.title,
            description = dialog.description,
            confirmLabel = dialog.confirmLabel,
            onDismiss = { confirmClear = null },
            onConfirm = {
                scope.launch { model.cli.clearHome(port, adminToken, tool.name) }
            },
        )
    }
}

private sealed interface RemoveTarget {
    data class Installed(val tool: CliStore.Tool) : RemoveTarget
    data class Broken(val broken: CliStore.BrokenTool) : RemoveTarget
}

/** 涂鸦皮肤的圆角描边卡片；传 [onClick] 时整张卡片可点。 */
@Composable
private fun CliCard(
    seed: Int,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = rememberSketchShape(12.dp, seed = seed, wobble = 0.8.dp)
    val base = Modifier
        .fillMaxWidth()
        .artSurface(
            surface = ArtSurface.Card,
            shape = shape,
            fill = ZCodeTheme.colors.card,
            border = DoodleTheme.colors.inkSoft,
            borderWidth = 1.1.dp,
        )
    Column(
        modifier = (if (onClick != null) base.zClickable(shape = shape, onClick = onClick) else base).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
        content = content,
    )
}

/** 单个工具的涂鸦贴纸图标。 */
@Composable
private fun CliToolIcon(name: String, size: Dp = 28.dp) {
    val icon = when (name) {
        "libtv" -> DoodleIcon.ToolLibtv
        "python" -> DoodleIcon.ToolPython
        "ffmpeg" -> DoodleIcon.ToolFfmpeg
        "rust" -> DoodleIcon.ToolRust
        "curl" -> DoodleIcon.ToolCurl
        "jdk" -> DoodleIcon.ToolJdk
        "dart" -> DoodleIcon.ToolDart
        "r" -> DoodleIcon.ToolR
        // GNU Octave（1.7.0，界面上叫「科学计算」）：一台手绘的计算器。
        "octave" -> DoodleIcon.ToolOctave
        // PHP（1.7.x）：一枚手绘的椭圆 PHP 标志。
        "php" -> DoodleIcon.ToolPhp
        // ImageMagick（1.7.x）：一支手绘的魔法棒加一张小图。
        "imagemagick" -> DoodleIcon.ToolImagemagick
        // C#（1.7.x）：一枚手绘的 C# 徽章。
        "dotnet" -> DoodleIcon.ToolDotnet
        // SQLLine（1.7.4）：JDK 卡片底下的子项，1.7.4 起单独画了图标（数据库圆柱 + 终端窗口 + 小表格）。
        "sqlline" -> DoodleIcon.ToolSqlline
        // SSH（外置，1.7.4）：图标由 LibTV 流水线生成（DoodleIcon.ToolSsh）。
        "ssh" -> DoodleIcon.ToolSsh
        // 1.7.5：OCR / LaTeX 是 Python（外置）下面的两个子项；两张图都由 LibTV 流水线生成。
        "ocr" -> DoodleIcon.ToolOcr
        "latex" -> DoodleIcon.ToolLatex
        else -> DoodleIcon.SetCli
    }
    DoodleImage(icon = icon, size = size)
}

@Composable
private fun CliSuccessBanner(message: String) {
    val color = ZCodeTheme.colors.success
    val rounded = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(rounded)
            .background(color.copy(alpha = 0.10f))
            .border(1.dp, color.copy(alpha = 0.30f), rounded)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(message, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
private fun CliInstallProgressCard(banner: CliJobBanner) {
    CliCard(seed = 25) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CliToolIcon(banner.name, size = 28.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(banner.title, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(banner.progressText, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        LocalArtStyleSpec.current.linearProgress(
            Modifier.fillMaxWidth().height(6.dp).clip(rememberArtStyleShape(3.dp, RoundedCornerShape(3.dp))),
            banner.progressFraction,
            ZCodeTheme.colors.brand,
        )
        Text(banner.hintText, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun CliInstalledToolCard(
    card: CliInstalledCard,
    seed: Int,
    onToggle: (Boolean) -> Unit,
    onSelectMode: (String) -> Unit,
    onClearLogin: () -> Unit,
    onDelete: () -> Unit,
    onSubToggle: (CliStore.Tool, Boolean) -> Unit,
    onSubSelectMode: (CliStore.Tool, String) -> Unit,
    onSubDelete: (CliStore.Tool) -> Unit,
    onSubOpenDetail: (CliStore.Available) -> Unit,
    onSubInstall: (CliStore.Available) -> Unit,
    onReinstall: (CliStore.Tool) -> Unit,
) {
    CliCard(seed = seed) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CliToolIcon(card.tool.name, size = 28.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        card.displayName,
                        style = ZCodeType.uiBaseMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (card.versionLabel.isNotEmpty()) {
                        Text(card.versionLabel, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                    }
                }
                Text(card.metaLine, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            ZSwitch(checked = card.enabled, enabled = !card.busy, onCheckedChange = onToggle)
        }

        card.disabledHint?.let { hint ->
            Text(hint, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtle)
        }
        card.updateHint?.let { hint ->
            Text(hint, style = ZCodeType.uiXs, color = ZCodeTheme.colors.brand)
        }

        if (card.showModeSelector) {
            ZDivider(modifier = Modifier.padding(vertical = 2.dp))
            Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                Text(
                    StringsSettings.CLI_MODE_SECTION_TITLE,
                    style = ZCodeType.uiSm.copy(fontWeight = FontWeight.Medium),
                    color = MaterialTheme.colorScheme.onSurface,
                )
                card.modeLines.forEach { line ->
                    Text(line, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                ZSelect(
                    value = card.selectedMode,
                    options = card.modeOptions,
                    onSelect = onSelectMode,
                    enabled = !card.busy,
                    modifier = Modifier.fillMaxWidth(),
                )
                card.modeNotice?.let { notice ->
                    Text(notice, style = ZCodeType.uiXs, color = ZCodeTheme.colors.success)
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ZButton(
                card.updateActionLabel,
                outline = true,
                enabled = !card.busy,
                onClick = { onReinstall(card.tool) },
            )
            if (card.showClearLogin) {
                ZButton(
                    StringsSettings.CLI_CLEAR_LOGIN,
                    outline = true,
                    enabled = card.clearLoginEnabled,
                    onClick = onClearLogin,
                )
            }
            ZButton(
                card.deleteLabel,
                danger = true,
                enabled = !card.busy,
                onClick = onDelete,
            )
        }

        if (card.subOptions.isNotEmpty()) {
            CliSubOptionSection(
                title = card.subOptionTitle ?: cliSubOptionTitle(card.tool),
                subOptions = card.subOptions,
                onToggle = onSubToggle,
                onSelectMode = onSubSelectMode,
                onDelete = onSubDelete,
                onOpenDetail = onSubOpenDetail,
                onInstall = onSubInstall,
            )
        }
    }
}

/** 卡片底下的可选子项（如 JDK 的 SQLLine、Python 的 ocr / latex）：细分隔线 + 缩进，挂在父工具下面，子项视觉沿用原来的两个组件。 */
@Composable
private fun CliSubOptionSection(
    title: String,
    subOptions: List<CliSubOption>,
    onToggle: (CliStore.Tool, Boolean) -> Unit,
    onSelectMode: (CliStore.Tool, String) -> Unit,
    onDelete: (CliStore.Tool) -> Unit,
    onOpenDetail: (CliStore.Available) -> Unit,
    onInstall: (CliStore.Available) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        ZDivider(modifier = Modifier.padding(top = 2.dp))
        Column(
            modifier = Modifier.fillMaxWidth().padding(start = 12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                title,
                style = ZCodeType.uiSm.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface,
            )
            subOptions.forEach { subOption ->
                subOption.installed?.let { card ->
                    val tool = card.tool
                    CliInstalledSubOption(
                        card = card,
                        hint = subOption.hint,
                        onToggle = { enabled -> onToggle(tool, enabled) },
                        onSelectMode = { mode -> onSelectMode(tool, mode) },
                        onDelete = { onDelete(tool) },
                    )
                }
                subOption.available?.let { card ->
                    CliAvailableSubOption(
                        card = card,
                        hint = subOption.hint,
                        onOpenDetail = { onOpenDetail(card.item) },
                        onInstall = { onInstall(card.item) },
                    )
                }
            }
        }
    }
}

@Composable
private fun CliInstalledSubOption(
    card: CliInstalledCard,
    hint: String?,
    onToggle: (Boolean) -> Unit,
    onSelectMode: (String) -> Unit,
    onDelete: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        CliToolIcon(card.tool.name, size = 24.dp)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    card.displayName,
                    style = ZCodeType.uiBaseMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (card.versionLabel.isNotEmpty()) {
                    Text(card.versionLabel, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                }
            }
            Text(card.metaLine, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        ZSwitch(checked = card.enabled, enabled = !card.busy, onCheckedChange = onToggle)
    }

    hint?.let { text ->
        Text(text, style = ZCodeType.uiXs, color = ZCodeTheme.colors.warning)
    }
    card.disabledHint?.let { text ->
        Text(text, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtle)
    }

    if (card.showModeSelector) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.fillMaxWidth()) {
            Text(
                StringsSettings.CLI_MODE_SECTION_TITLE,
                style = ZCodeType.uiSm.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface,
            )
            card.modeLines.forEach { line ->
                Text(line, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            ZSelect(
                value = card.selectedMode,
                options = card.modeOptions,
                onSelect = onSelectMode,
                enabled = !card.busy,
                modifier = Modifier.fillMaxWidth(),
            )
            card.modeNotice?.let { notice ->
                Text(notice, style = ZCodeType.uiXs, color = ZCodeTheme.colors.success)
            }
        }
    }

    Row(
        modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ZButton(card.deleteLabel, danger = true, enabled = !card.busy, onClick = onDelete)
    }
}

@Composable
private fun CliAvailableSubOption(
    card: CliAvailableCard,
    hint: String?,
    onOpenDetail: () -> Unit,
    onInstall: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().zClickable(onClick = onOpenDetail),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CliToolIcon(card.item.name, size = 24.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        card.displayName,
                        style = ZCodeType.uiBaseMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (card.versionLabel.isNotEmpty()) {
                        Text(card.versionLabel, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                    }
                }
                // 一行简介最多三行，长文案不把卡片撑坏。
                Text(
                    card.summary,
                    style = ZCodeType.uiSm,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Icon(
                ZIcons.ChevronRight,
                contentDescription = null,
                tint = ZCodeTheme.colors.foregroundSubtle,
                modifier = Modifier.size(16.dp),
            )
        }
        hint?.let { text ->
            Text(text, style = ZCodeType.uiXs, color = ZCodeTheme.colors.warning)
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ZButton(
                text = if (card.installingThis) StringsSettings.CLI_INSTALLING_BUTTON_TEXT else StringsSettings.CLI_INSTALL,
                primary = true,
                loading = card.installingThis,
                enabled = !card.installingThis && !card.otherInstalling && hint == null,
                onClick = onInstall,
            )
        }
    }
}

@Composable
private fun CliBrokenToolCard(
    card: CliBrokenCard,
    seed: Int,
    onClearRecord: () -> Unit,
) {
    CliCard(seed = seed) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CliToolIcon(card.broken.name, size = 28.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(card.displayName, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(card.warningText, style = ZCodeType.uiXs, color = ZCodeTheme.colors.warning)
            }
            ZButton(
                card.actionLabel,
                danger = true,
                enabled = !card.busy,
                onClick = onClearRecord,
            )
        }
    }
}

@Composable
private fun CliAvailableToolCard(
    card: CliAvailableCard,
    seed: Int,
    onClick: () -> Unit,
) {
    CliCard(seed = seed, onClick = onClick) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CliToolIcon(card.item.name, size = 32.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        card.displayName,
                        style = ZCodeType.uiBaseMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (card.versionLabel.isNotEmpty()) {
                        Text(card.versionLabel, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                    }
                }
                Text(card.summary, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(
                    if (card.installingThis) CLI_INSTALLING_TITLE else card.footerLine,
                    style = ZCodeType.uiXs,
                    color = if (card.installingThis) ZCodeTheme.colors.brand else ZCodeTheme.colors.foregroundSubtle,
                )
            }
            Icon(
                ZIcons.ChevronRight,
                contentDescription = null,
                tint = ZCodeTheme.colors.foregroundSubtle,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

@Composable
private fun CliToolDetailDialog(
    item: CliStore.Available,
    installingThis: Boolean,
    otherInstalling: Boolean,
    activeBanner: CliJobBanner?,
    conflictText: String?,
    blockedText: String?,
    onDismiss: () -> Unit,
    onInstallClick: () -> Unit,
) {
    val detail = remember(item, AppLanguage.current) { cliToolDetail(item) }
    ZDialog(onDismissRequest = onDismiss) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            CliToolIcon(item.name, size = 32.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(detail.title, style = ZCodeType.uiLg, color = MaterialTheme.colorScheme.onSurface)
                if (detail.subtitle.isNotEmpty()) {
                    Text(detail.subtitle, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                // 正文只吃「窗口高度 − 头部与底部按钮」的剩余空间，别再写死 380dp：
                // 否则长介绍会把底部的「取消 / 安装」整体挤出弹窗窗口（Q25 上必现）。
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            detail.sections.forEach { section ->
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        section.heading,
                        style = ZCodeType.uiSm.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    section.paragraphs.forEach { paragraph ->
                        Text(paragraph, style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }

        if (activeBanner != null) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                Text(activeBanner.progressText, style = ZCodeType.uiXs, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LocalArtStyleSpec.current.linearProgress(
                    Modifier.fillMaxWidth().height(5.dp).clip(rememberArtStyleShape(3.dp, RoundedCornerShape(3.dp))),
                    activeBanner.progressFraction,
                    ZCodeTheme.colors.brand,
                )
            }
        }

        blockedText?.let { warning ->
            Text(warning, style = ZCodeType.uiXs, color = ZCodeTheme.colors.warning)
        }

        conflictText?.let { warning ->
            Text(warning, style = ZCodeType.uiXs, color = ZCodeTheme.colors.warning)
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ZButton(Zh.COMMON_CANCEL, onClick = onDismiss)
            ZButton(
                text = if (installingThis) StringsSettings.CLI_INSTALLING_BUTTON_TEXT else StringsSettings.CLI_INSTALL,
                primary = true,
                loading = installingThis,
                enabled = !installingThis && !otherInstalling && blockedText == null,
                onClick = onInstallClick,
            )
        }
    }
}
