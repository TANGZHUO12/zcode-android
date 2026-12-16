package com.tangzhuo.zcode.ui.panel

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZDivider
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.settings.SettingsSegmentedTabs
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.scaled

/** 固定的几个面板的名字（「查看」是安卓自己加的一条，其余是上游词条）。插件界面的标签用插件自己的名字，见 [PanelTab]。 */
fun AppModel.Panel.title(): String = when (this) {
    AppModel.Panel.Browser -> Zh.BROWSER_TITLE
    AppModel.Panel.Files -> Zh.FILE_MANAGER_TITLE
    AppModel.Panel.Treemapping -> Zh.TREEMAPPING_TITLE
    AppModel.Panel.Viewer -> Texts.PANEL_VIEWER
    AppModel.Panel.PluginUi -> ""
}

/** 面板栏上的一个标签：固定的面板之一，或者当前会话里开着的一面插件界面（[pluginKey] 是它的 [com.tangzhuo.zcode.data.PluginUiTarget.key]）。 */
data class PanelTab(val panel: AppModel.Panel, val pluginKey: String? = null, val title: String)

/**
 * 面板上面的一细条：左边在同一个标签页下的几个面板之间切换（「预览」下是浏览器，「文件」下是文件、树图和查看），
 * 右边是关闭——关掉只是回到「对话」标签页，浏览器里打开的页面和任务都照常。
 * 「预览」这一组的后面接着当前会话里开着的每一面插件界面（带界面的插件，比如 DeckCraft 的编辑器），各占一个标签。
 * 每个面板都套这一条；浏览器自己的地址栏在它下面。
 */
@Composable
fun PanelBar(model: AppModel, panel: AppModel.Panel) {
    val targets by model.pluginUi.targets.collectAsStateWithLifecycle()
    val titles by model.pluginUi.titles.collectAsStateWithLifecycle()
    val selectedKey by model.pluginUi.selected.collectAsStateWithLifecycle()
    // 标签上的名字是界面文案（面板的名字来自 Zh / Texts）：切了语言重新取，所以 key 里带上 AppLanguage.current。
    val tabs = remember(panel.tab, targets, titles, AppLanguage.current) {
        val fixed = AppModel.Panel.entries.filter { it.tab == panel.tab && it != AppModel.Panel.PluginUi }.map { PanelTab(it, title = it.title()) }
        val plugins = if (panel.tab == AppModel.ProjectTab.Preview) targets.map { PanelTab(AppModel.Panel.PluginUi, pluginKey = it.key, title = titles[it.key] ?: it.pluginId) } else emptyList()
        fixed + plugins
    }
    val current = if (panel == AppModel.Panel.PluginUi) {
        tabs.firstOrNull { it.pluginKey != null && it.pluginKey == selectedKey } ?: tabs.lastOrNull { it.pluginKey != null }
    } else {
        tabs.firstOrNull { it.panel == panel }
    } ?: tabs.first()
    Row(Modifier.fillMaxWidth().height(36.dp.scaled()).padding(start = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SettingsSegmentedTabs(
            items = tabs,
            selected = current,
            label = { it.title },
            onSelect = { tab -> if (tab.pluginKey != null) model.pluginUi.select(tab.pluginKey) else model.openPanel(tab.panel) },
            modifier = Modifier.weight(1f),
        )
        ZIconButton(ZIcons.X, onClick = model::closePanel, contentDescription = Texts.CLOSE)
    }
    ZDivider()
}

/** 面板的内容。 */
@Composable
fun PanelContent(model: AppModel, panel: AppModel.Panel) {
    when (panel) {
        AppModel.Panel.Browser -> BrowserPane(model)
        AppModel.Panel.Files -> FilesPane(model)
        AppModel.Panel.Treemapping -> TreemappingPane(model)
        AppModel.Panel.Viewer -> ViewerPane(model)
        // 当前显示的那一面；一面都没开时这里是空的（AppModel 不会在没有页面时切到这个面板）。
        AppModel.Panel.PluginUi -> model.pluginUi.current()?.let { PluginUiPane(model, it) }
    }
}
