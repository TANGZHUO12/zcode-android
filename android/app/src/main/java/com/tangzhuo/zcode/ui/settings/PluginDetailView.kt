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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.PluginStore
import com.tangzhuo.zcode.data.objects
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.sub
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 插件详情（上游 `PluginStoreDetailView.tsx`）：设置里的插件页点一行、市场页点一张卡片，进来的都是它。
 * 上面是头像、名字、徽标和动作；下面是简介、示例提示词、它带的组件、信息区；没装的还有「含常驻代码」的说明，
 * 装了的带「高级信息」折叠区（由调用方注入）。
 *
 * 手机上没有的两样：Hero 横幅图和示例提示词前面的文档小图标是网络图片 / 桌面素材，这里不显示（没有图片加载），
 * 示例提示词只画胶囊。「打开插件界面」只在桌面版的会话侧栏市场里有，这里也不提供。
 */
@Composable
fun PluginDetailView(
    item: StorePluginItem,
    enabled: Boolean,
    actions: PluginActions,
    busy: PluginItemBusy,
    describe: PluginStore.DescribeEntry?,
    onRetryDescribe: () -> Unit,
    onUsePrompt: (StorePluginItem, String) -> Unit,
    onOpenUrl: (String) -> Unit,
    advanced: (@Composable () -> Unit)?,
) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val prompts = localizedList(item.listing, "examplePrompts", "examplePromptsI18n")
    // 装了的组件清单看运行时信息；没装的按需向服务端要（describe）。
    val describeMetadata = (describe as? PluginStore.DescribeEntry.Loaded)?.data?.sub("metadata")
    val groups = when {
        item.info != null -> componentGroups(item.info.objects("components"))
        describe is PluginStore.DescribeEntry.Loaded -> componentGroups(describe.data.objects("components"))
        else -> emptyList()
    }
    // 滚动交给外面的页面（设置页的内容区、市场页）：这里不再套一层。
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(24.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            PluginDetailAvatar()
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(item.displayName, style = ZCodeType.uiXl.copy(fontWeight = FontWeight.Medium), color = material.onSurface, modifier = Modifier.weight(1f, fill = false))
                PluginPaidPlanBadge(item)
                PluginTrustPendingBadge(item)
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PluginTrustButton(item, actions, busy, large = true)
                PluginUpdateButton(item, actions, busy, large = true)
                if (item.installed) {
                    PluginItemMenu(item, enabled, actions, busy, showEnabledAction = true)
                    ZButton(Zh.SETTINGS_PLUGINS_STORE_TRY_NOW, onClick = { onUsePrompt(item, "") }, primary = true, icon = ZIcons.MessagesSquare, large = true)
                } else {
                    PluginInstallButton(item, actions, busy, large = true)
                }
            }
            item.description?.let { Text(it, style = ZCodeType.uiBase, color = colors.foregroundSubtle) }
            if (item.orphaned) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(ZIcons.TriangleAlert, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp))
                    Text(Zh.SETTINGS_PLUGINS_STORE_SOURCE_MISSING, style = ZCodeType.uiBase, color = colors.warning)
                }
            }
            if (isStoreItemInstallBlocked(item)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(ZIcons.TriangleAlert, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp))
                    Text(BrandText.PLUGIN_INCOMPATIBLE_HINT, style = ZCodeType.uiBase, color = colors.warning)
                }
            }
        }

        if (prompts.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                prompts.forEach { prompt ->
                    // 照上游压在彩色横幅上的那种深色半透明胶囊：插件名、示例提示词、一个箭头；点了开一个新任务把它预填进去。
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(rememberArtStyleShape(24.dp, RoundedCornerShape(24.dp)))
                            .background(Color.Black.copy(alpha = 0.75f))
                            .zClickable(shape = rememberArtStyleShape(24.dp, RoundedCornerShape(24.dp))) { onUsePrompt(item, prompt) }
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(item.displayName, style = ZCodeType.uiBaseMedium, color = Color.White.copy(alpha = 0.70f), modifier = Modifier.weight(1f, fill = false), maxLines = 1)
                        Text(prompt, style = ZCodeType.uiBase, color = Color.White, modifier = Modifier.weight(2f))
                        Box(Modifier.size(32.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(999.dp))).background(Color.White.copy(alpha = 0.15f)), contentAlignment = Alignment.Center) {
                            Icon(ZIcons.ArrowRight, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }
        }

        when {
            item.info == null && describe !is PluginStore.DescribeEntry.Error && groups.isEmpty() -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(vertical = 8.dp)) {
                LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 14.dp, 1.5.dp)
                Text(Zh.SETTINGS_PLUGINS_MARKETPLACE_COMPONENTS_LOADING, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
            }
            item.info == null && describe is PluginStore.DescribeEntry.Error -> Row(
                Modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(colors.warning.copy(alpha = 0.10f)).border(1.dp, colors.warning.copy(alpha = 0.30f), rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(Zh.SETTINGS_PLUGINS_MARKETPLACE_COMPONENTS_ERROR, style = ZCodeType.uiBase, color = colors.foregroundSubtle, modifier = Modifier.weight(1f))
                ZButton(Zh.SETTINGS_PLUGINS_MARKETPLACE_COMPONENTS_RETRY, onClick = onRetryDescribe, outline = true, icon = ZIcons.RefreshCw)
            }
            else -> groups.forEach { group -> ComponentSection(group) }
        }

        val infoRows = pluginInfoRows(item, describeMetadata)
        if (infoRows.isNotEmpty()) {
            StoreSection(Zh.SETTINGS_PLUGINS_STORE_INFO_TITLE) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    infoRows.forEach { PluginInfoLine(it, onOpenUrl) }
                }
            }
        }

        // 已安装的扩展权限区是桌面专属（授权门面只在桌面宿主里注册）；没装的显示安装前的说明。
        if (!item.installed) PluginStoreExtensionNotice(item)

        if (isUiPluginItem(item)) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(Zh.SETTINGS_PLUGINS_STORE_UI_CAPABILITY, style = ZCodeType.uiLg.copy(fontWeight = FontWeight.SemiBold), color = material.onSurface)
                item.info?.objects("uiSurfaces").orEmpty().forEach { surface ->
                    Text(localizedSurfaceTitle(surface), style = ZCodeType.uiBase, color = colors.foregroundSubtle)
                }
            }
        }

        if (actions.onResetConfig != null) {
            ZButton(Zh.SETTINGS_PLUGINS_SCOPE_RESTORE_USER_DEFAULT, onClick = { actions.onResetConfig.invoke(item.id) }, outline = true, enabled = !busy.any, icon = ZIcons.RotateCcw)
        }

        advanced?.invoke()
    }
}

/** 详情页的大头像：64 的圆角方框，底色是卡片底色，中间一个 28 的图标。 */
@Composable
internal fun PluginDetailAvatar() {
    Box(Modifier.size(64.dp).clip(rememberArtStyleShape(16.dp, RoundedCornerShape(16.dp))).background(ZCodeTheme.colors.surface), contentAlignment = Alignment.Center) {
        PluginAvatarIcon(size = 28.dp)
    }
}

/** 界面的标题是一个字符串，或者按语言的映射（上游 resolvePluginUiSurfaceTitle）。 */
private fun localizedSurfaceTitle(surface: JsonObject): String = when (val title = surface["title"]) {
    is JsonPrimitive -> title.content
    is JsonObject -> localizedText(title, null).orEmpty()
    else -> ""
}

private fun sectionTitle(kind: String): String = when (kind) {
    "mcp" -> Zh.SETTINGS_PLUGINS_STORE_SECTION_MCP
    "skill" -> Zh.SETTINGS_PLUGINS_STORE_SECTION_SKILLS
    "command" -> Zh.SETTINGS_PLUGINS_STORE_SECTION_COMMANDS
    "agent" -> Zh.SETTINGS_PLUGINS_STORE_SECTION_AGENTS
    else -> Zh.SETTINGS_PLUGINS_STORE_SECTION_HOOKS
}

private fun sectionIcon(kind: String): ImageVector = when (kind) {
    "mcp" -> ZIcons.Server
    "skill" -> ZIcons.WandSparkles
    "command" -> ZIcons.Terminal
    "agent" -> ZIcons.Bot
    else -> ZIcons.Anchor
}

/** 一个组件分区：标题行（图标、名字、数量）加一条细线，下面每一项是图标槽、等宽的名字和一行描述。 */
@Composable
private fun ComponentSection(group: PluginComponentGroup) {
    val colors = ZCodeTheme.colors
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(sectionIcon(group.kind), contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
            Text(sectionTitle(group.kind), style = ZCodeType.uiLg.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurface)
            Text(group.count.toString(), style = ZCodeType.uiBase, color = colors.foregroundSubtle)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(MaterialTheme.colorScheme.outline))
        group.items.forEach { (name, description) ->
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(28.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.surface), contentAlignment = Alignment.Center) {
                    Icon(sectionIcon(group.kind), contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(name, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    description?.let { Text(it, style = ZCodeType.uiBase, color = colors.foregroundSubtle, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                }
            }
        }
    }
}

/** 安装前的「含常驻代码」说明（上游 PluginStoreExtensionNotice）：只看目录里的扩展摘要。 */
@Composable
private fun PluginStoreExtensionNotice(item: StorePluginItem) {
    val notice = pluginExtensionNotice(item) ?: return
    val colors = ZCodeTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(Zh.SETTINGS_PLUGINS_STORE_EXTENSION_TITLE, style = ZCodeType.uiLg.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(MaterialTheme.colorScheme.outline))
        Spacer(Modifier.height(4.dp))
        Text(BrandText.PLUGIN_EXTENSION_DESC, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
        Text(Zh.SETTINGS_PLUGINS_STORE_EXTENSION_GRANTS_TITLE, style = ZCodeType.uiBaseMedium, color = MaterialTheme.colorScheme.onSurface)
        if (notice.grants.isEmpty()) {
            Text(Zh.SETTINGS_PLUGINS_STORE_EXTENSION_NO_GRANTS, style = ZCodeType.uiBase, color = colors.foregroundSubtle)
        } else {
            // App 认识的档位在纯逻辑里已经换成中文说法，不认识的原样显示、不藏起来。
            notice.grants.forEach { grant ->
                Text(grant, style = ZCodeType.uiBase, color = colors.foregroundSubtle, modifier = Modifier.padding(start = 12.dp))
            }
        }
        if (notice.fullAccess) {
            Text(
                Zh.EXTENSIONS_GRANTS_DIALOG_FULL_ACCESS_BODY,
                style = ZCodeType.uiBase,
                color = colors.warningSurfaceForeground,
                modifier = Modifier.fillMaxWidth().clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp))).background(colors.warningSurface).padding(horizontal = 12.dp, vertical = 8.dp),
            )
        }
        Text(Zh.SETTINGS_PLUGINS_STORE_EXTENSION_CONSENT_NOTE, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
    }
}

/** 诊断里属于这个插件、级别是 warning 的那些（详情页的高级区里列出来）。 */
fun pluginWarningsFor(diagnostics: List<JsonObject>, pluginId: String?): List<JsonObject> =
    if (pluginId == null) emptyList() else diagnostics.filter { it.str("pluginId") == pluginId && it.str("severity") == "warning" }

/** 这个条目的「可更新」记录（更新横幅用）。 */
fun updateBannerText(item: StorePluginItem): String? {
    if (!canUpdatePlugin(item)) return null
    val meta = item.installedMeta
    return if (meta?.str("updateStatus") == "update-available") {
        Zh.SETTINGS_PLUGINS_DETAIL_UPDATE_AVAILABLE.replace("{version}", meta.str("latestVersion").orEmpty())
    } else {
        Zh.SETTINGS_PLUGINS_DETAIL_VERSION_CHANGED
    }
}
