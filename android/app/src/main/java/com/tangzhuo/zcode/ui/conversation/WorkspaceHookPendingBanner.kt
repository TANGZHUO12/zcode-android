package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.settings.SettingsSection
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 「N 个工作区 Hook 待审核」的提示（上游 `v4/WorkspaceHookPendingBanner.tsx`）：工作区里有还没审核过的钩子时，
 * 智能体不会在本会话启用它们，输入框上方出这一条。待审核的数量来自会话快照里的 `workspaceHookAdmission`
 * （`{ pendingCount, bundleDigest }`）。「去审核」去设置的钩子页；「忽略」只是不再提醒这一批
 * （按会话加这批钩子的指纹记，只在内存里；不改智能体那边的审核状态，上游也是这样）。
 *
 * 和上游不一样的、手机上的：上游是工具条上的一个图标加浮层；这里直接是一条横幅（触屏没有悬停）。
 */
@Composable
internal fun WorkspaceHookPendingBanner(model: AppModel, sessionId: String, admission: JsonObject) {
    val count = admission.long("pendingCount") ?: 0
    if (count <= 0) return
    val key = "$sessionId:${admission.str("bundleDigest").orEmpty()}"
    var dismissed by remember(key) { mutableStateOf(key in dismissedKeys) }
    if (dismissed) return
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().padding(start = 8.dp, end = 4.dp, bottom = 2.dp).clip(rememberArtStyleShape(8.dp, RoundedCornerShape(8.dp)))
            .background(colors.warning.copy(alpha = 0.12f)).padding(start = 10.dp, top = 4.dp, bottom = 4.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(ZIcons.Anchor, contentDescription = null, tint = colors.warning, modifier = Modifier.size(14.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(Zh.CHAT_WORKSPACE_HOOK_PENDING_LABEL, style = ZCodeType.uiBaseMedium, color = material.onSurface)
            Text(Zh.CHAT_WORKSPACE_HOOK_PENDING_MESSAGE.replace("{count}", count.toString()), style = ZCodeType.uiSm, color = colors.foregroundSubtle)
        }
        Text(
            Zh.CHAT_WORKSPACE_HOOK_PENDING_REVIEW, style = ZCodeType.uiSm, color = material.onSurface,
            modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { model.openSettings(SettingsSection.Hooks) }.padding(horizontal = 8.dp, vertical = 6.dp),
        )
        Text(
            Zh.CHAT_WORKSPACE_HOOK_PENDING_DISMISS, style = ZCodeType.uiSm, color = colors.foregroundSubtle,
            modifier = Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { dismissedKeys = dismissedKeys + key; dismissed = true }.padding(horizontal = 8.dp, vertical = 6.dp),
        )
    }
}

/** 忽略过的（会话加这批钩子的指纹）。只在内存里，重启 App 之后再出现一次。 */
private var dismissedKeys by mutableStateOf<Set<String>>(emptySet())
