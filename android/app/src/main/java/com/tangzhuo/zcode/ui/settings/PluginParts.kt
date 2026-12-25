package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZCheckbox
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.components.ZMenu
import com.tangzhuo.zcode.ui.components.ZMenuDivider
import com.tangzhuo.zcode.ui.components.ZMenuItem
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * 插件的卡片、徽标、按钮、菜单和几个弹窗（上游 `PluginStoreCard.tsx`、`PluginStoreSourcesDialog.tsx`、
 * `AddMarketplaceSourceDialog.tsx`、`PluginConfigControls.tsx`、`PluginUninstallConfirmDialog.tsx`）。
 * 设置里的插件页和插件市场页共用这一套。
 */

/** 卡片、详情、菜单共用的一组动作（上游 `PluginStoreActions`）。为 null 的动作界面上就不出现。 */
class PluginActions(
    val onOpenDetail: (String) -> Unit,
    val onInstall: (StorePluginItem) -> Unit,
    val onUninstall: (String) -> Unit,
    val onUpdate: (String) -> Unit,
    val onSetEnabled: ((String, Boolean) -> Unit)? = null,
    val onResetConfig: ((String) -> Unit)? = null,
    val onTrustWorkspacePlugin: ((String) -> Unit)? = null,
)

/** 一个条目身上正在进行的操作。 */
class PluginItemBusy(val any: Boolean = false, val installing: Boolean = false, val updating: Boolean = false, val trusting: Boolean = false)

/** 从仓库的「忙」记录里挑出这一个条目的。 */
fun PluginStore.State.itemBusy(item: StorePluginItem): PluginItemBusy = PluginItemBusy(
    any = isPluginBusy(item.id, item.name, item.marketplace),
    installing = "install:${item.name}@${item.marketplace}" in busy || "restore:${item.id}" in busy,
    updating = "update:${item.id}" in busy,
    trusting = "trust:${item.id}" in busy,
)

/** 插件头像里的图标。插件自己的图标是网络图片，这里没有加载，一律是中性的方块图标（和账户头像一样的已知缺口）。 */
@Composable
fun PluginAvatarIcon(modifier: Modifier = Modifier, size: Dp = 18.dp) {
    Icon(ZIcons.Blocks, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = modifier.size(size))
}

/** 徽标：浅底色的小胶囊，一个图标加一行小字。[hint] 不为空时点一下用对话框显示这句说明（触屏没有悬停）。 */
@Composable
private fun Pill(text: String, icon: ImageVector, tint: Color, hint: String? = null) {
    var open by remember { mutableStateOf(false) }
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(999.dp))
    Row(
        Modifier
            .clip(shape)
            .background(tint.copy(alpha = 0.12f))
            .then(if (hint != null) Modifier.zClickable(shape = shape) { open = true } else Modifier)
            .padding(horizontal = 6.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(12.dp))
        Text(text, style = ZCodeType.uiSm, color = tint, maxLines = 1)
    }
    if (open) {
        ZDialog(onDismissRequest = { open = false }) {
            Text(hint.orEmpty(), style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
            Row(Modifier.align(Alignment.End)) { ZButton(Zh.COMMON_CLOSE, onClick = { open = false }) }
        }
    }
}

/** 目录条目声明 `requiresPaidPlan` 时的徽标。说的是「要付费套餐才好用」，不是收费商品，也不挡安装。 */
@Composable
fun PluginPaidPlanBadge(item: StorePluginItem) {
    if (item.listing?.bool("requiresPaidPlan") != true) return
    Pill(Zh.SETTINGS_PLUGINS_STORE_PAID_PLAN_BADGE, ZIcons.Crown, ZCodeTheme.colors.warningForeground, Zh.SETTINGS_PLUGINS_STORE_REQUIRES_PAID_PLAN)
}

/** 已安装条目的「可更新」徽标。 */
@Composable
fun PluginUpdateBadge(item: StorePluginItem) {
    if (!canUpdatePlugin(item)) return
    Pill(Zh.SETTINGS_PLUGINS_LIST_UPDATE_AVAILABLE, ZIcons.Download, ZCodeTheme.colors.successSurfaceForeground)
}

/** 项目里的插件等信任时的徽标。 */
@Composable
fun PluginTrustPendingBadge(item: StorePluginItem) {
    if (!isWorkspaceTrustPending(item)) return
    Pill(Zh.SETTINGS_PLUGINS_WORKSPACE_TRUST_PENDING, ZIcons.ShieldAlert, ZCodeTheme.colors.warningSurfaceForeground, Zh.SETTINGS_PLUGINS_WORKSPACE_TRUST_PENDING_HINT)
}

/** 菜单的触发按钮：ghost 的图标按钮，或者带一圈边框的方框（上游列表卡片的「…」）。进行中换成转圈。 */
@Composable
private fun MenuTrigger(outline: Boolean, busy: Boolean, label: String, onClick: () -> Unit) {
    val tint = MaterialTheme.colorScheme.onSurface
    if (!outline) {
        ZIconButton(ZIcons.MoreHorizontal, onClick = onClick, enabled = !busy, tint = tint, contentDescription = label)
        return
    }
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Box(Modifier.size(28.dp).clip(shape).border(1.dp, MaterialTheme.colorScheme.outline, shape).zClickable(enabled = !busy, shape = shape, onClick = onClick), contentAlignment = Alignment.Center) {
        if (busy) LocalArtStyleSpec.current.progressIndicator(Modifier, ZCodeTheme.colors.foregroundSubtle, 14.dp, 1.5.dp)
        else Icon(ZIcons.MoreHorizontal, contentDescription = label, tint = tint, modifier = Modifier.size(16.dp))
    }
}

/**
 * 已安装条目的「…」菜单：启用 / 停用（[showEnabledAction] 时，卡片上不重复给，详情页给）、卸载。
 * 待信任的项目插件不给启停（智能体强制停用它）。分隔线只在卸载前面确实还有别的项时才画。
 */
@Composable
fun PluginItemMenu(item: StorePluginItem, enabled: Boolean, actions: PluginActions, busy: PluginItemBusy, showEnabledAction: Boolean, outline: Boolean = false) {
    var open by remember { mutableStateOf(false) }
    val canToggle = showEnabledAction && item.info != null && actions.onSetEnabled != null && !isWorkspaceTrustPending(item)
    MenuTrigger(outline, busy.any, Zh.SETTINGS_PLUGINS_STORE_MENU_LABEL) { open = true }
    ZMenu(expanded = open, onDismissRequest = { open = false }) {
        if (canToggle) {
            ZMenuItem(text = if (enabled) Zh.SETTINGS_PLUGINS_STORE_MENU_DISABLE else Zh.SETTINGS_PLUGINS_STORE_MENU_ENABLE, icon = ZIcons.Power, enabled = !busy.any) {
                open = false
                actions.onSetEnabled.invoke(item.id, !enabled)
            }
        }
        if (item.installed) {
            if (canToggle) ZMenuDivider()
            ZMenuItem(text = Zh.SETTINGS_PLUGINS_DETAIL_UNINSTALL, danger = true, icon = ZIcons.Trash2, enabled = !busy.any) {
                open = false
                actions.onUninstall(item.id)
            }
        }
    }
}

/** 安装 / 恢复按钮（没装的条目）。目录最新版要求更高的插件 API 版本时，换成点不动的「需要更新 ZCode」。 */
@Composable
fun PluginInstallButton(item: StorePluginItem, actions: PluginActions, busy: PluginItemBusy, large: Boolean = false) {
    if (isStoreItemInstallBlocked(item)) {
        ZButton(BrandText.PLUGIN_REQUIRES_UPDATE, onClick = {}, secondary = true, enabled = false, large = large)
        return
    }
    ZButton(
        text = if (busy.installing) Zh.SETTINGS_PLUGINS_MARKETPLACE_INSTALLING else Zh.SETTINGS_PLUGINS_STORE_INSTALL,
        onClick = { actions.onInstall(item) },
        secondary = true,
        enabled = !busy.installing,
        loading = busy.installing,
        large = large,
    )
}

/** 行内「更新」：已安装且可更新的条目原地触发更新。 */
@Composable
fun PluginUpdateButton(item: StorePluginItem, actions: PluginActions, busy: PluginItemBusy, large: Boolean = false) {
    if (!canUpdatePlugin(item)) return
    ZButton(Zh.SETTINGS_PLUGINS_DETAIL_UPDATE, onClick = { actions.onUpdate(item.id) }, secondary = true, enabled = !busy.any, loading = busy.updating, icon = ZIcons.Download, large = large)
}

/** 「信任」：项目里的插件信任之后新会话才会加载它。只在项目视图里出现。 */
@Composable
fun PluginTrustButton(item: StorePluginItem, actions: PluginActions, busy: PluginItemBusy, large: Boolean = false) {
    if (!isWorkspaceTrustPending(item) || actions.onTrustWorkspacePlugin == null) return
    ZButton(Zh.SETTINGS_PLUGINS_WORKSPACE_TRUST_TRUST, onClick = { actions.onTrustWorkspacePlugin.invoke(item.id) }, secondary = true, enabled = !busy.any, loading = busy.trusting, icon = ZIcons.ShieldCheck, large = large)
}

/**
 * 插件卡片（上游 `PluginStoreCard`）：头像、名字和徽标、一行描述，右边按状态是「信任 / 更新 / … / 开关」或者「安装」。
 * 点主体进详情。设置里的管理列表和市场里的网格用的是同一张卡片。
 */
@Composable
fun PluginCard(item: StorePluginItem, enabled: Boolean, actions: PluginActions, busy: PluginItemBusy = PluginItemBusy()) {
    ResourceListRow(
        name = item.displayName,
        modifier = Modifier.clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))),
        iconContent = { PluginAvatarIcon() },
        badges = {
            PluginPaidPlanBadge(item)
            PluginUpdateBadge(item)
            PluginTrustPendingBadge(item)
        },
        description = if (item.orphaned) null else item.description,
        // 孤立的插件：黄色的一行提示顶替描述。
        detail = if (item.orphaned) ({
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 2.dp)) {
                Icon(ZIcons.TriangleAlert, contentDescription = null, tint = ZCodeTheme.colors.warning, modifier = Modifier.size(12.dp))
                Text(Zh.SETTINGS_PLUGINS_STORE_SOURCE_MISSING, style = ZCodeType.uiSm, color = ZCodeTheme.colors.warning, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }) else null,
        onClick = { actions.onOpenDetail(item.id) },
        actions = {
            if (item.installed) {
                PluginTrustButton(item, actions, busy)
                PluginUpdateButton(item, actions, busy)
                if (item.info?.str("packageStatus") != "missing") PluginItemMenu(item, enabled, actions, busy, showEnabledAction = false, outline = true)
                // 待信任时智能体已经强制停用它，开关只表达「不会运行」，不能操作。
                if (item.info != null && actions.onSetEnabled != null) {
                    ZSwitch(checked = enabled, enabled = !busy.any && !isWorkspaceTrustPending(item), onCheckedChange = { actions.onSetEnabled.invoke(item.id, it) })
                }
            } else {
                PluginInstallButton(item, actions, busy)
            }
        },
    )
}

/** 卸载确认框。卸载是破坏性的彻底清除；是异步的，失败时保持弹窗，等结果再收起。 */
@Composable
fun PluginUninstallDialog(pluginName: String, pending: Boolean, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    ZDialog(onDismissRequest = { if (!pending) onDismiss() }, title = Zh.SETTINGS_PLUGINS_UNINSTALL_CONFIRM_TITLE.replace("{name}", pluginName)) {
        Text(Zh.SETTINGS_PLUGINS_UNINSTALL_CONFIRM_DESCRIPTION, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
        Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZButton(Zh.COMMON_CANCEL, onClick = onDismiss, enabled = !pending)
            ZButton(Zh.SETTINGS_PLUGINS_UNINSTALL_CONFIRM, onClick = onConfirm, danger = true, loading = pending)
        }
    }
}

private val sourceTimeFormat: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")

/** 市场源的时间：ISO 串 → 本地时间的「年-月-日 时:分」；解析不了原样显示。 */
fun formatSourceTime(value: String?): String {
    if (value.isNullOrBlank()) return ""
    return runCatching { sourceTimeFormat.format(Instant.parse(value).atZone(ZoneId.systemDefault())) }.getOrDefault(value)
}

/** 市场源管理（上游 `PluginStoreSourcesDialog`）：每个源一行，名字、插件数、更新时间、刷新失败的原因，右边是刷新和移除。 */
@Composable
fun PluginSourcesDialog(
    marketplaces: List<JsonObject>,
    isBusy: (String) -> Boolean,
    onDismiss: () -> Unit,
    onUpdate: (String) -> Unit,
    onRemove: (String) -> Unit,
) {
    val colors = ZCodeTheme.colors
    ZDialog(onDismissRequest = onDismiss, title = Zh.SETTINGS_PLUGINS_STORE_SOURCES_TITLE) {
        Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val sorted = sortMarketplaceSources(marketplaces)
            if (sorted.isEmpty()) {
                Text(Zh.SETTINGS_PLUGINS_STORE_SOURCES_EMPTY, style = ZCodeType.uiBase, color = colors.foregroundSubtle, modifier = Modifier.padding(vertical = 8.dp))
            }
            sorted.forEach { marketplace ->
                val id = marketplace.str("id").orEmpty()
                val updating = isBusy(PluginStore.marketplaceOperationKey(id))
                val removing = isBusy("marketplace:remove:$id")
                val failure = marketplace.sub("refreshFailure")
                Row(Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).padding(horizontal = 8.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(resolveMarketplaceDisplayName(id, listOf(marketplace), Zh.SETTINGS_PLUGINS_MARKETPLACE_CLAUDE_CODE_PLUGINS), style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        val meta = buildString {
                            append(Zh.SETTINGS_PLUGINS_STORE_SOURCES_PLUGIN_COUNT.replace("{count}", (marketplace.long("pluginCount") ?: 0L).toString()))
                            if (marketplace.str("lastUpdated") != null) append(" · ").append(Zh.SETTINGS_PLUGINS_STORE_SOURCES_LAST_UPDATED.replace("{time}", formatSourceTime(marketplace.str("lastUpdated"))))
                        }
                        Text(meta, style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        // Claude 官方市场（GitHub 源）拉不下来不提示：手机上没有 git，它总是拉不下来。
                        if (failure != null && id != PluginStore.CLAUDE_MARKETPLACE) {
                            Text(
                                Zh.SETTINGS_PLUGINS_STORE_SOURCES_REFRESH_FAILED.replace("{time}", formatSourceTime(failure.str("failedAt"))) + ": " + failure.str("message").orEmpty(),
                                style = ZCodeType.uiBase,
                                color = MaterialTheme.colorScheme.error,
                            )
                        }
                    }
                    ZIconButton(ZIcons.RefreshCw, onClick = { onUpdate(id) }, enabled = !updating && !removing, tint = MaterialTheme.colorScheme.onSurface, contentDescription = Zh.SETTINGS_PLUGINS_STORE_SOURCES_UPDATE)
                    if (isRemovableMarketplace(marketplace)) {
                        ZIconButton(ZIcons.Trash2, onClick = { onRemove(id) }, enabled = !removing && !updating, tint = MaterialTheme.colorScheme.error, contentDescription = Zh.SETTINGS_PLUGINS_STORE_SOURCES_REMOVE)
                    }
                }
            }
        }
    }
}

/**
 * 「添加插件市场」（上游 `AddMarketplaceSourceDialog`）：风险说明、来源地址、风险确认的勾选、添加按钮。
 * 必须勾选风险确认、地址不为空才能添加；失败时保留输入和弹窗，错误显示在弹窗里。桌面版的「选择目录」和拖放手机上没有。
 */
@Composable
fun AddMarketplaceSourceDialog(error: String?, adding: Boolean, onDismiss: () -> Unit, onAdd: (String) -> Unit) {
    var source by remember { mutableStateOf("") }
    // 风险确认只属于这一次弹框，关掉再开不沿用上次的勾选。
    var acknowledged by remember { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    ZDialog(onDismissRequest = { if (!adding) onDismiss() }, title = Zh.SETTINGS_PLUGINS_MARKETPLACES_ADD) {
        // 风险提示、报错与输入区自己滚动，「添加」固定留在弹窗底部；
        // 错误文本吃满高度时，小屏上也不会把按钮挤出窗口。
        Column(
            Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                Zh.SETTINGS_PLUGINS_MARKETPLACES_RISK_WARNING,
                style = ZCodeType.uiBase,
                color = colors.warningSurfaceForeground,
                modifier = Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(colors.warningSurface).padding(12.dp),
            )
            if (error != null) {
                Text(error, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.error, modifier = Modifier.fillMaxWidth().heightIn(max = 240.dp).verticalScroll(rememberScrollState()))
            }
            ZTextField(value = source, onValueChange = { source = it }, modifier = Modifier.fillMaxWidth(), placeholder = Zh.SETTINGS_PLUGINS_MARKETPLACES_SOURCE, enabled = !adding)
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZCheckbox(checked = acknowledged, onCheckedChange = { acknowledged = it }, enabled = !adding)
                Text(Zh.SETTINGS_PLUGINS_MARKETPLACES_RISK_ACKNOWLEDGEMENT, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f).padding(top = 4.dp))
            }
        }
        Row(Modifier.align(Alignment.End)) {
            ZButton(Zh.PLUGIN_CREATOR_ADD_MARKETPLACE, onClick = { onAdd(source.trim()) }, primary = true, icon = ZIcons.Plus, enabled = acknowledged && source.isNotBlank() && !adding, loading = adding)
        }
    }
}

/** 配置项的值从哪来（上游 SettingsScopeBadge）：这个作用域自己设的、继承用户级的，还是默认值。 */
@Composable
private fun OptionSourceBadge(source: String) {
    val (icon, label) = when (source) {
        "workspace" -> ZIcons.Folder to Zh.SETTINGS_SCOPE_WORKSPACE
        "user" -> ZIcons.User to Zh.SETTINGS_SCOPE_USER
        else -> ZIcons.Settings2 to Zh.SETTINGS_SCOPE_DEFAULT
    }
    Row(
        Modifier.clip(rememberArtStyleShape(8.dp, RoundedCornerShape(999.dp))).background(ZCodeTheme.colors.surface).padding(horizontal = 6.dp, vertical = 1.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Icon(icon, contentDescription = null, tint = ZCodeTheme.colors.foregroundSubtle, modifier = Modifier.size(12.dp))
        Text(label, style = ZCodeType.uiSm, color = ZCodeTheme.colors.foregroundSubtle, maxLines = 1)
    }
}

/** 配置项旁边的「清除 / 恢复」图标按钮。 */
@Composable
private fun ClearOptionButton(label: String, clearPending: Boolean, enabled: Boolean, onClick: () -> Unit) {
    ZIconButton(if (clearPending) ZIcons.RotateCcw else ZIcons.Trash2, onClick = onClick, enabled = enabled, size = 24.dp, iconSize = 14.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = label)
}

/**
 * 一个插件的配置表单（上游 `PluginConfigControls`）：按 `userConfig` 逐项给出输入框、开关或密码框，
 * 右下「保存配置」。只提交用户改过的字段（[drafts]）；`null`（JSON 的 null）表示「清掉这一项、恢复继承」。
 */
@Composable
fun PluginConfigControls(
    plugin: JsonObject,
    drafts: Map<String, JsonElement>,
    scope: String,
    saving: Boolean,
    onSetDraft: (String, JsonElement) -> Unit,
    onClearOption: (String, Boolean) -> Unit,
    onSave: () -> Unit,
) {
    val colors = ZCodeTheme.colors
    val userConfig = plugin.sub("userConfig") ?: return
    if (userConfig.isEmpty()) return
    var revealed by remember { mutableStateOf(setOf<String>()) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(Zh.SETTINGS_PLUGINS_CONFIG_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        userConfig.forEach { (key, element) ->
            val option = element as? JsonObject ?: return@forEach
            val type = option.str("type") ?: PluginOptionType.STRING
            val sensitive = option.bool("sensitive") == true
            val clearPending = drafts[key] is JsonNull
            val optionSource = plugin.sub("optionSources")?.str(key) ?: "default"
            // 清除按钮：这个键的值是当前作用域设的（或已经标记清除），而且它是密钥，或者当前在项目里（要把项目覆盖恢复成继承）。
            val canClear = (optionSource == scope || clearPending) && (sensitive || scope == PluginStore.SCOPE_WORKSPACE)
            val clearLabel = if (sensitive) {
                if (clearPending) Zh.SETTINGS_PLUGINS_CONFIG_UNDO_CLEAR_SECRET else Zh.SETTINGS_PLUGINS_CONFIG_CLEAR_SECRET
            } else if (clearPending) Zh.SETTINGS_PLUGINS_CONFIG_UNDO_RESTORE_OPTION else Zh.SETTINGS_PLUGINS_CONFIG_RESTORE_OPTION
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(option.str("title") ?: key, style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (option.bool("required") == true) Text(Zh.SETTINGS_PLUGINS_CONFIG_REQUIRED, style = ZCodeType.uiBase, color = colors.warning)
                    OptionSourceBadge(optionSource)
                }
                val value = pluginOptionValue(plugin, key, option, drafts[key]).content
                when {
                    sensitive -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        ZTextField(
                            value = value,
                            onValueChange = { onSetDraft(key, JsonPrimitive(it)) },
                            modifier = Modifier.weight(1f),
                            password = key !in revealed,
                            enabled = !saving,
                        )
                        ZIconButton(if (key in revealed) ZIcons.EyeOff else ZIcons.Eye, onClick = { revealed = if (key in revealed) revealed - key else revealed + key }, enabled = !saving, size = 24.dp, iconSize = 14.dp, tint = MaterialTheme.colorScheme.onSurface, contentDescription = if (key in revealed) Zh.SETTINGS_PLUGINS_CONFIG_HIDE_SECRET else Zh.SETTINGS_PLUGINS_CONFIG_SHOW_SECRET)
                        if (canClear) ClearOptionButton(clearLabel, clearPending, !saving) { onClearOption(key, !clearPending) }
                    }
                    type == PluginOptionType.BOOLEAN -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        // 布尔项的草稿存布尔值；开关上的值是「现在显示的值」是不是真。
                        ZSwitch(checked = value == "true", enabled = !saving, onCheckedChange = { onSetDraft(key, JsonPrimitive(it)) })
                        if (canClear) ClearOptionButton(clearLabel, clearPending, !saving) { onClearOption(key, !clearPending) }
                    }
                    else -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        ZTextField(value = value, onValueChange = { onSetDraft(key, JsonPrimitive(it)) }, modifier = Modifier.weight(1f), enabled = !saving, numeric = type == PluginOptionType.NUMBER)
                        if (canClear) ClearOptionButton(clearLabel, clearPending, !saving) { onClearOption(key, !clearPending) }
                    }
                }
            }
        }
        Row(Modifier.align(Alignment.End)) {
            ZButton(Zh.SETTINGS_PLUGINS_CONFIG_SAVE, onClick = onSave, outline = true, enabled = !saving, loading = saving, icon = ZIcons.Save, large = true)
        }
    }
}

/** 顶栏的「添加 ▾」菜单（上游 `PluginAddMenu`）：「创建插件」和「添加插件市场」。 */
@Composable
fun PluginAddMenu(creatorAvailable: Boolean, secondary: Boolean, large: Boolean, onCreate: () -> Unit, onAddMarketplace: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    val material = MaterialTheme.colorScheme
    val shape = rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))
    Row(
        Modifier
            .height(if (large) 32.dp else 28.dp)
            .clip(shape)
            .background(if (secondary) ZCodeTheme.colors.tag else Color.Transparent)
            .zClickable(shape = shape) { open = true }
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(Zh.PLUGIN_CREATOR_ADD, style = ZCodeType.uiBaseMedium, color = material.onSurface)
        Icon(ZIcons.ChevronDown, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(14.dp))
    }
    ZMenu(expanded = open, onDismissRequest = { open = false }) {
        // 「创建插件」要官方的 plugin-creator 技能在；没装时点不了（上游 creator.available）。
        ZMenuItem(text = Zh.PLUGIN_CREATOR_CREATE, icon = ZIcons.Sparkles, enabled = creatorAvailable) {
            open = false
            onCreate()
        }
        ZMenuItem(text = Zh.PLUGIN_CREATOR_ADD_MARKETPLACE, icon = ZIcons.Plus) {
            open = false
            onAddMarketplace()
        }
    }
}

/** 「全部更新（N）」：只在有可更新的插件时出现。 */
@Composable
fun PluginUpdateAllButton(count: Int, updating: Boolean, onClick: () -> Unit) {
    if (count == 0) return
    ZButton(Zh.SETTINGS_PLUGINS_UPDATE_ALL.replace("{count}", count.toString()), onClick = onClick, outline = true, enabled = !updating, loading = updating, icon = ZIcons.Download)
}

/** 详情页里的「一行信息」：左边标签，右边是值，或者一个用系统浏览器打开的外链图标。 */
@Composable
fun PluginInfoLine(row: PluginInfoRow, onOpenUrl: (String) -> Unit) {
    val colors = ZCodeTheme.colors
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(row.label, style = ZCodeType.uiBase, color = colors.foregroundSubtle, modifier = Modifier.width(96.dp))
        if (row.url) {
            ZIconButton(ZIcons.ExternalLink, onClick = { onOpenUrl(row.value) }, size = 24.dp, iconSize = 14.dp, tint = colors.foregroundSubtle, contentDescription = row.label + ": " + row.value)
        } else {
            Text(row.value, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
    }
}

/** 详情页底部「高级信息」的折叠区（上游 PluginStoreAdvancedSection）：标题行点开点收。 */
@Composable
fun PluginAdvancedSection(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    var open by remember { mutableStateOf(false) }
    val colors = ZCodeTheme.colors
    Column(modifier.fillMaxWidth().padding(top = 16.dp)) {
        Row(
            Modifier.fillMaxWidth().zClickable(shape = RectangleShape) { open = !open }.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // 收着时箭头朝右，展开后转 90 度朝下。
            Icon(ZIcons.ChevronRight, contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(14.dp).rotate(if (open) 90f else 0f))
            Text(Zh.SETTINGS_PLUGINS_DETAIL_MORE_DETAILS, style = ZCodeType.uiBaseMedium, color = colors.foregroundSubtle)
        }
        if (open) Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { content() }
    }
}

/** 高级区里的「标签: 等宽的值」一行（上游 PluginDetailRow / PluginDetailInlineValue）。 */
@Composable
fun PluginDetailValue(label: String, value: String?) {
    if (value == null) return
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = ZCodeType.uiXs, color = ZCodeTheme.colors.foregroundSubtle)
        Text(value, style = ZCodeType.monoSm, color = MaterialTheme.colorScheme.onSurface)
    }
}

/** 插件自己的警告诊断（比如声明的技能路径扫描出来是空的）。 */
@Composable
fun PluginWarningList(warnings: List<JsonObject>) {
    val colors = ZCodeTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        warnings.forEach { warning ->
            Row(
                Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.warning.copy(alpha = 0.10f)).border(1.dp, colors.warning.copy(alpha = 0.40f), rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(ZIcons.TriangleAlert, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp).padding(top = 1.dp))
                Text(warning.str("message").orEmpty(), style = ZCodeType.uiSm, color = MaterialTheme.colorScheme.onSurface)
            }
        }
    }
}

/** 插件带的钩子明细（上游 PluginHookDetails）：事件、匹配器、能不能运行、命令和各项参数、来源。 */
@Composable
fun PluginHookDetails(hooks: List<JsonObject>) {
    val colors = ZCodeTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(Zh.SETTINGS_PLUGINS_DETAIL_HOOKS, style = ZCodeType.uiXs.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface)
        if (hooks.isEmpty()) {
            Text(Zh.SETTINGS_PLUGINS_DETAIL_NONE, style = ZCodeType.uiBase, color = colors.foregroundSubtle, modifier = Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.surface).padding(horizontal = 12.dp, vertical = 8.dp))
        }
        hooks.forEach { hook ->
            Column(Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.surface).padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(hook.str("event").orEmpty(), style = ZCodeType.monoSm, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).padding(horizontal = 6.dp, vertical = 2.dp))
                    Text(hook.str("matcher") ?: Zh.SETTINGS_PLUGINS_DETAIL_HOOK_DEFAULT_MATCHER, style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).border(1.dp, MaterialTheme.colorScheme.outline, rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).padding(horizontal = 6.dp, vertical = 2.dp))
                    Text(if (hook.bool("runnable") == true) Zh.SETTINGS_PLUGINS_DETAIL_HOOK_RUNNABLE else Zh.SETTINGS_PLUGINS_DETAIL_HOOK_DIAGNOSTIC_ONLY, style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).background(colors.tag).padding(horizontal = 6.dp, vertical = 2.dp))
                }
                val args = hook.strings("args")
                PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_HOOK_COMMAND, listOf(hook.str("command").orEmpty(), args.joinToString(" ")).filter(String::isNotBlank).joinToString(" "))
                hook.long("timeoutMs")?.let { PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_HOOK_TIMEOUT_MS, "${it}ms") }
                hook.long("timeout")?.let { PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_HOOK_TIMEOUT, it.toString()) }
                hook["async"]?.let { PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_HOOK_ASYNC, it.jsonText()) }
                hook["shell"]?.let { PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_HOOK_SHELL, it.jsonText()) }
                hook.str("statusMessage")?.let { PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_HOOK_STATUS_MESSAGE, it) }
                hook.str("sourcePath")?.let { PluginDetailValue(Zh.SETTINGS_PLUGINS_DETAIL_HOOK_SOURCE_PATH, it) }
            }
        }
    }
}

/** JSON 值显示用的文字：字符串不带引号，布尔和数字照原样。 */
private fun JsonElement.jsonText(): String = (this as? JsonPrimitive)?.content ?: toString()

/** 一块带标题和细线的小分区（上游 StoreSection）：标题下面一条 1 的线。 */
@Composable
fun StoreSection(title: String, trailing: (@Composable () -> Unit)? = null, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = ZCodeType.uiLg.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            trailing?.invoke()
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(ZCodeTheme.colors.surface))
        Spacer(Modifier.height(8.dp))
        content()
    }
}
