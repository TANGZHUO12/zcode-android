package com.tangzhuo.zcode.ui.conversation

import android.content.ClipData
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.Notice
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.icons.ZIcons
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZIconButton
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType

/**
 * 出错时的横幅，照上游 ChatErrorBanner：一行提示（模型不可用这类稳定错误码换成中文说明，其余显示服务端的原话），
 * 右边按情况是「展开详情」「复制」「关闭」。错误随会话状态出现和消失，不自动隐藏；关掉的同一个错误不再弹。
 * 「反馈问题」不做（用户决定不做反馈中心）。
 */
@Composable
fun ChatErrorBanner(model: AppModel, conversation: ConversationModel, sessionId: String, modifier: Modifier = Modifier) {
    val error = conversation.lastError ?: return
    val code = error.str("code")
    val fingerprint = "$sessionId|$code|${error.long("at")}|${error.str("message")}"
    val dismissed by model.dismissedErrors.collectAsStateWithLifecycle()
    if (fingerprint in dismissed) return
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var showDetail by remember(fingerprint) { mutableStateOf(false) }
    val text = when (code) {
        "model_config_missing", "MODEL_CONFIG_MISSING", "ModelConfigMissing" -> Zh.CHAT_ERROR_NO_AVAILABLE_MODEL
        "ZCODE_RUNTIME_MODEL_UNAVAILABLE" -> Zh.ZCODE_ERROR_ZCODE_RUNTIME_MODEL_UNAVAILABLE
        else -> error.str("message").orEmpty()
    }
    val detail = error.str("detail")?.takeIf { it.isNotBlank() }
    Row(
        modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(colors.surface).padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(ZIcons.Info, contentDescription = null, tint = material.onSurface, modifier = Modifier.size(16.dp))
        Text(text, style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 4.dp))
        if (detail != null) ZButton(Zh.CHAT_ERROR_EXPAND_DETAILS, onClick = { showDetail = true })
        ZButton(Zh.CHAT_ERROR_COPY_FULL, onClick = {
            val full = errorBannerCopyText(text, error.str("traceId"), detail)
            scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("error", full))) }
            model.store.notify(Notice.Message(Zh.CHAT_ERROR_COPY_FULL_COPIED))
        })
        ZIconButton(ZIcons.X, onClick = { model.dismissError(fingerprint) })
    }
    if (showDetail && detail != null) {
        ZDialog(onDismissRequest = { showDetail = false }, title = Zh.CHAT_ERROR_EXPAND_DETAILS) {
            SelectionContainer {
                Text(
                    detail,
                    style = ZCodeType.uiSm.copy(fontFamily = FontFamily.Monospace, color = material.onSurface),
                    modifier = Modifier.widthIn(max = 560.dp).heightIn(max = 360.dp).verticalScroll(rememberScrollState()),
                )
            }
        }
    }
}

/** 智能体进程意外退出了：正在运行的任务和子智能体都断了。只有「关闭」一个按钮。 */
@Composable
fun RuntimeExitBanner(model: AppModel, modifier: Modifier = Modifier) {
    val cause by model.store.runtimeExit.collectAsStateWithLifecycle()
    val current = cause ?: return
    val colors = ZCodeTheme.colors
    Row(
        modifier.fillMaxWidth().clip(rememberArtStyleShape(12.dp, RoundedCornerShape(12.dp))).background(colors.surface).padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            if (current == "native_out_of_memory") Zh.CHAT_RUNTIME_EXIT_OUT_OF_MEMORY else Zh.CHAT_RUNTIME_EXIT_GENERIC,
            style = ZCodeType.uiBase,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f),
        )
        ZButton(Zh.CHAT_RUNTIME_EXIT_DISMISS, onClick = model.store::dismissRuntimeExit)
    }
}

/** 会话的订阅断了：整块时间线换成错误说明和「重新连接」。 */
@Composable
fun SubscriptionErrorPanel(message: String?, onReconnect: () -> Unit, modifier: Modifier = Modifier) {
    val material = MaterialTheme.colorScheme
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            SelectionContainer {
                Text(
                    message ?: Zh.CHAT_ERROR_CONNECTION_LOST,
                    style = ZCodeType.uiBase.copy(fontFamily = FontFamily.Monospace, color = material.error),
                    modifier = Modifier.padding(horizontal = 24.dp),
                )
            }
            ZButton(Zh.WORKSPACE_SIDEBAR_RECONNECT, onClick = onReconnect)
        }
    }
}
