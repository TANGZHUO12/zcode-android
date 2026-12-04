package com.tangzhuo.zcode.ui.panel

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZDivider
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.settings.SettingsSegmentedTabs
import com.tangzhuo.zcode.ui.theme.ZCodeTheme

/** 面板的名字（都是上游词条）。 */
fun AppModel.Panel.title(): String = when (this) {
    AppModel.Panel.Browser -> Zh.BROWSER_TITLE
    AppModel.Panel.Preview -> Zh.CHAT_PREVIEW_CARDS_PREVIEW_IN_SIDE_PANE
    AppModel.Panel.Files -> Zh.FILE_MANAGER_TITLE
    AppModel.Panel.Treemapping -> Zh.TREEMAPPING_TITLE
}

/**
 * 面板上面的一细条：左边在几个面板之间切换（桌面版是右侧栏上的一排标签），右边是关闭。
 * 每个面板都套这一条；浏览器自己的地址栏在它下面。
 */
@Composable
fun PanelBar(model: AppModel, panel: AppModel.Panel) {
    Row(Modifier.fillMaxWidth().height(36.dp).padding(start = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SettingsSegmentedTabs(
            items = AppModel.Panel.entries,
            selected = panel,
            label = { it.title() },
            onSelect = model::openPanel,
            modifier = Modifier.weight(1f),
        )
        ZIconButton(ZIcons.X, onClick = model::closePanel)
    }
    ZDivider()
}

/** 面板的内容。 */
@Composable
fun PanelContent(model: AppModel, panel: AppModel.Panel) {
    when (panel) {
        AppModel.Panel.Browser -> BrowserPane(model)
        AppModel.Panel.Preview -> PreviewPane(model)
        AppModel.Panel.Files -> FilesPane(model)
        AppModel.Panel.Treemapping -> TreemappingPane(model)
    }
}
