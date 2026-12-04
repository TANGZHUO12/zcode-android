package com.tangzhuo.zcode.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.InstructionsReadState
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.USER_INSTRUCTIONS_MAX_BYTES
import com.tangzhuo.zcode.data.UserInstructionsStore
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZTextField
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import kotlinx.coroutines.launch

/**
 * 设置里的「个性化」（上游 `PersonalizationSection.tsx`）：编辑用户指令文件 `~/.zcode/AGENTS.md`。
 * 智能体在新建会话和压缩上下文之后读它，指令对本机所有的会话生效。它不是一个设置键而是一个文件，
 * 所以是显式的「保存 / 取消」，不像别的设置那样改完即存。
 *
 * Mac 版只在本机是桌面端时才给编辑器——那是防止网页远控把指令写到别的机器上。这里是 App 自己的服务端，
 * 写的就是本机文件，直接给编辑器。
 */
@Composable
fun PersonalizationSection(model: AppModel) {
    val store = model.instructions
    val state by store.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    // 进来重读一遍：文件可能在别处被改过。
    LaunchedEffect(Unit) { store.load() }

    SettingsSectionFrame(model, Zh.SETTINGS_PERSONALIZATION_TITLE, needsSettings = false) {
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Text(Zh.SETTINGS_PERSONALIZATION_DESCRIPTION, style = ZCodeType.uiBase.copy(lineHeight = 24.sp), color = ZCodeTheme.colors.foregroundSubtle)
            if (state.readState == InstructionsReadState.Error) {
                SettingsErrorCard(Zh.SETTINGS_PERSONALIZATION_LOAD_FAILED) { scope.launch { store.load() } }
            }
            // 编辑器直接铺在页面上、不在卡片里（上游如此）；指令是自然语言，不用等宽字体。
            ZTextField(
                value = state.draft,
                onValueChange = store::setDraft,
                modifier = Modifier.fillMaxWidth().heightIn(min = 256.dp, max = 420.dp),
                singleLine = false,
                minLines = 10,
                enabled = state.canEdit,
                placeholder = Zh.SETTINGS_PERSONALIZATION_PLACEHOLDER,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                // 超限时左边是提示，平时左边空着。
                Text(
                    if (state.overLimit) Zh.SETTINGS_PERSONALIZATION_SIZE_OVER_LIMIT else "",
                    style = ZCodeType.uiBase,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    "${UserInstructionsStore.formatKb(state.draftBytes)} / ${UserInstructionsStore.formatKb(USER_INSTRUCTIONS_MAX_BYTES)}",
                    style = ZCodeType.uiSm,
                    color = if (state.overLimit) MaterialTheme.colorScheme.error else ZCodeTheme.colors.foregroundSubtlest,
                )
            }
            // 上游 SettingsFormActions：靠右一排。保存只在有修改、没超限时可用；取消把草稿恢复成文件的内容。
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
                ZButton(
                    Zh.COMMON_SAVE,
                    primary = true,
                    large = true,
                    enabled = state.canSave,
                    loading = state.saving,
                    onClick = {
                        scope.launch {
                            val saved = store.save()
                            model.store.notify(Notice.Message(if (saved) Zh.SETTINGS_PERSONALIZATION_SAVED else Zh.SETTINGS_PERSONALIZATION_SAVE_FAILED))
                        }
                    },
                )
                ZButton(Zh.COMMON_CANCEL, large = true, enabled = state.dirty && !state.saving, onClick = { store.setDraft(state.baseline) })
                if (state.dirty && !state.overLimit) {
                    Text(Zh.SETTINGS_PERSONALIZATION_UNSAVED, style = ZCodeType.uiBase, color = ZCodeTheme.colors.foregroundSubtle)
                }
            }
        }
    }
}
