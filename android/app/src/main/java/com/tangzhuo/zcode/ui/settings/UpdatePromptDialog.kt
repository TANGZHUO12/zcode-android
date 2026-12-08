package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.UpdateStore
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Texts
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 自动提示更新的那个框（用户 2026-12-09）：关掉重开的时候发现有新版本，弹一次。
 * 「以后再说」关掉，之后在同一个版本上不再提示；「去更新」转到设置的「常规」页，那里有「下载更新」。
 * 什么时候弹、弹过还弹不弹，都由 [UpdateStore.checkOnLaunch] 管。
 */
@Composable
internal fun UpdatePromptDialog(model: AppModel) {
    val info by model.updates.prompt.collectAsStateWithLifecycle()
    val current = info ?: return
    ZDialog(onDismissRequest = model.updates::dismissPrompt, title = Texts.UPDATE_PROMPT_TITLE.replace("{version}", current.versionName)) {
        Text(Texts.UPDATE_PROMPT_BODY, style = ZCodeType.uiBase, color = MaterialTheme.colorScheme.onSurface)
        if (current.changelog.isNotBlank()) {
            Text(
                current.changelog,
                style = ZCodeType.uiSm,
                color = ZCodeTheme.colors.foregroundSubtle,
                maxLines = 6,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ZButton(Texts.UPDATE_PROMPT_LATER, onClick = model.updates::dismissPrompt)
            ZButton(
                Texts.UPDATE_PROMPT_GO,
                primary = true,
                onClick = {
                    model.updates.acceptPrompt()
                    model.openSettings(SettingsSection.General)
                },
            )
        }
    }
}
