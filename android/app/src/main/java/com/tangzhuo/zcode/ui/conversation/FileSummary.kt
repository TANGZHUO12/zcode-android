package com.tangzhuo.zcode.ui.conversation

import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.data.CommandOutcome
import com.tangzhuo.zcode.data.AppLanguage
import com.tangzhuo.zcode.data.ConversationModel
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.objects
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.StringsChat
import com.tangzhuo.zcode.ui.BrandDisplay
import com.tangzhuo.zcode.ui.BrandText
import com.tangzhuo.zcode.ui.EnTable
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.ZhTable
import com.tangzhuo.zcode.ui.components.ZButton
import com.tangzhuo.zcode.ui.components.ZDialog
import com.tangzhuo.zcode.ui.components.ZRadius
import com.tangzhuo.zcode.ui.components.zClickable
import com.tangzhuo.zcode.ui.composer.AttachmentMetadata
import com.tangzhuo.zcode.ui.icons.ZIcons
import com.tangzhuo.zcode.ui.plural
import com.tangzhuo.zcode.ui.theme.rememberArtStyleShape
import com.tangzhuo.zcode.ui.theme.ZCodeTheme
import com.tangzhuo.zcode.ui.theme.ZCodeType
import com.tangzhuo.zcode.ui.theme.LocalArtStyleSpec
import kotlinx.coroutines.launch

/**
 * 一轮结束时的文件改动摘要，照上游 ConversationFileSummaryPanel：
 * 折叠时一行「N 个文件已更改 +新增 -删除」，右边是「撤销」；点开看文件列表。
 * 撤销前会做预检：能安全撤销的、不能的（被别的程序改过等）、忽略的（bash 改的）分三组列出来，有不安全的就一个都不写。
 */
@Composable
fun FileSummaryBar(model: AppModel, conversation: ConversationModel, session: ConversationSession, row: ConversationRow) {
    val changes = row.fileChanges ?: return
    val files = changes.long("files") ?: 0
    if (files <= 0) return
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val scope = rememberCoroutineScope()
    val reverted = changes.str("state") == "reverted"
    val canRewind = row.actions?.bool("canRewindFiles") == true && !reverted
    // 正在运行、或者还有要用户处理的事时不能撤销。
    val locked = conversation.running || conversation.pendingInteractions.isNotEmpty()
    var expanded by remember(row.rowId) { mutableStateOf(false) }
    var details by remember(row.rowId) { mutableStateOf<JsonObject?>(null) }
    var loading by remember(row.rowId) { mutableStateOf(false) }
    // 这里面可能存着界面文案（没带原因的失败用上游那句「加载失败」顶上）：切了语言就清掉，别留着旧语言的那句。
    var detailError by remember(row.rowId, AppLanguage.current) { mutableStateOf<String?>(null) }
    var preview by remember(row.rowId) { mutableStateOf<JsonObject?>(null) }
    var previewState by remember(row.rowId) { mutableStateOf<String?>(null) }
    var applying by remember(row.rowId) { mutableStateOf(false) }
    var dialogError by remember(row.rowId) { mutableStateOf<String?>(null) }

    fun loadDetails() {
        val entityId = row.entityId ?: return
        val services = model.store.activeServices ?: return
        val revision = conversation.revision
        loading = true
        detailError = null
        scope.launch {
            runCatching { services.conversationFileChanges(session.workspacePath, session.sessionId, row.rowId, entityId, revision, conversation.logEpoch) }
                .onSuccess { details = it }
                .onFailure { detailError = it.message ?: Zh.FILE_TREE_ERROR }
            loading = false
        }
    }

    fun openRewindDialog() {
        val entityId = row.entityId ?: return
        val services = model.store.activeServices ?: return
        val revision = conversation.revision
        preview = null
        dialogError = null
        previewState = "loading"
        scope.launch {
            runCatching { services.conversationFileRewindPreview(session.workspacePath, session.sessionId, row.rowId, entityId, revision, conversation.logEpoch) }
                .onSuccess { preview = it; previewState = null }
                .onFailure { previewState = "error" }
        }
    }

    Column(Modifier.widthIn(max = 720.dp).fillMaxWidth()) {
        Row(
            Modifier.clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { expanded = !expanded; if (!expanded) Unit else if (details == null) loadDetails() }.padding(horizontal = 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(
                ZIcons.ChevronRight,
                contentDescription = null,
                tint = colors.foregroundSubtlest,
                modifier = Modifier.size(12.dp).rotate(if (expanded) 90f else 0f),
            )
            Text(plural(files, one = Zh.CHAT_CHANGE_SUMMARY_FILES_CHANGED_ONE, other = Zh.CHAT_CHANGE_SUMMARY_FILES_CHANGED_OTHER), style = ZCodeType.uiBaseMedium, color = material.onSurface)
            Text("+${changes.long("additions") ?: 0}", style = ZCodeType.uiSm, color = colors.success)
            Text("-${changes.long("deletions") ?: 0}", style = ZCodeType.uiSm, color = material.error)
            if (reverted) {
                Text(Zh.CHAT_CHANGE_SUMMARY_REVERTED, style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.clip(rememberArtStyleShape(8.dp, ZRadius)).background(colors.tag).padding(horizontal = 6.dp, vertical = 1.dp))
            }
            Spacer(Modifier.weight(1f))
            if (canRewind) {
                ZButton(
                    Zh.CHAT_CHANGE_SUMMARY_REWIND,
                    icon = ZIcons.Undo2,
                    enabled = !locked && !loading && !applying && preview == null,
                    onClick = { openRewindDialog() },
                )
            }
        }
        if (expanded) {
            when {
                loading && details == null -> Row(Modifier.padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 12.dp, 1.5.dp)
                    Text(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_LOADING, style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                }

                details == null -> Text(detailError ?: Zh.CHAT_CHANGE_SUMMARY_DIFF_UNAVAILABLE, style = ZCodeType.uiSm, color = colors.foregroundSubtle, modifier = Modifier.padding(6.dp))

                else -> Column(Modifier.padding(start = 12.dp, top = 2.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    val loaded = details ?: return@Column
                    loaded.objects("items").forEach { item ->
                        val path = item.str("path").orEmpty()
                        // 点一行去预览面板看这个文件（上游是在编辑器里打开；手机上没有编辑器）。路径是相对工作区的就补全。
                        val absolute = if (path.startsWith("/")) path else session.workspacePath.trimEnd('/') + "/" + path
                        Row(Modifier.fillMaxWidth().clip(rememberArtStyleShape(6.dp, RoundedCornerShape(6.dp))).zClickable { model.openPreview(absolute) }.padding(horizontal = 6.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(attachmentIcon("text/plain"), contentDescription = null, tint = colors.foregroundSubtle, modifier = Modifier.size(16.dp))
                            Text(AttachmentMetadata.fileName(path), style = ZCodeType.uiBaseMedium, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 6.dp))
                            Text(directoryOf(path), style = ZCodeType.uiBase, color = colors.foregroundSubtlest, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 4.dp))
                            val added = item.long("additions") ?: 0
                            val removed = item.long("deletions") ?: 0
                            if (added > 0) Text("+$added", style = ZCodeType.uiSm, color = colors.success)
                            if (removed > 0) Text("-$removed", style = ZCodeType.uiSm, color = material.error)
                        }
                    }
                }
            }
        }
    }

    if (previewState != null || preview != null) {
        ZDialog(onDismissRequest = { preview = null; previewState = null; dialogError = null }, title = Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_TITLE) {
            Text(
                BrandDisplay.fileSummaryRewindDialogDescription(
                    zhText = ZhTable.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION,
                    enText = EnTable.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_DESCRIPTION,
                    english = BrandDisplay.isEnglishUi(),
                    brandName = BrandText.APP_NAME,
                ),
                style = ZCodeType.uiBase, color = material.onSurface,
            )
            val current = preview
            when {
                previewState == "loading" -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LocalArtStyleSpec.current.progressIndicator(Modifier, colors.foregroundSubtle, 14.dp, 1.5.dp)
                    Text(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_LOADING, style = ZCodeType.uiBase, color = material.onSurface)
                }

                previewState == "error" -> Text(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_ERROR, style = ZCodeType.uiBase, color = material.error)
                current == null -> Text(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_NO_PREVIEW, style = ZCodeType.uiBase, color = material.onSurface)
                else -> RewindPreviewList(
                    current,
                    // 弹窗里：预览列表吃剩余高度并自己滚动，「确认回滚」固定留在底部。
                    Modifier.widthIn(max = 520.dp).weight(1f, fill = false).verticalScroll(rememberScrollState()),
                )
            }
            dialogError?.let { Text(it, style = ZCodeType.uiBase, color = material.error) }
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ZButton(
                    Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_CONFIRM,
                    icon = if (applying) null else ZIcons.Undo2,
                    danger = true,
                    enabled = current?.bool("canApply") == true && !applying && previewState == null,
                    onClick = {
                        applying = true
                        dialogError = null
                        scope.launch {
                            when (val outcome = session.applyFileRewind(row)) {
                                is CommandOutcome.Accepted -> {
                                    preview = null
                                }

                                is CommandOutcome.Rejected -> dialogError = outcome.message ?: outcome.userMessage
                                is CommandOutcome.Failed -> dialogError = outcome.message
                            }
                            applying = false
                        }
                    },
                )
            }
        }
    }
}

/** 撤销预检的三组：可安全撤销、不能安全撤销、已忽略。 */
@Composable
fun RewindPreviewList(
    preview: JsonObject,
    modifier: Modifier = Modifier.widthIn(max = 520.dp).heightIn(max = 320.dp).verticalScroll(rememberScrollState()),
) {
    val colors = ZCodeTheme.colors
    val material = MaterialTheme.colorScheme
    val safe = preview.objects("safeFiles")
    val unsafe = preview.objects("unsafeFiles")
    val ignored = preview.objects("ignoredFiles")
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        PreviewGroup(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_SAFE_TITLE.replace("{count}", safe.size.toString()), colors.success) {
            safe.forEach { item ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(AttachmentMetadata.fileName(item.str("path").orEmpty()), style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    Text(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_OPERATION_COUNT.replace("{count}", (item.long("operationCount") ?: 0).toString()), style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                }
            }
        }
        PreviewGroup(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_UNSAFE_TITLE.replace("{count}", unsafe.size.toString()), material.error) {
            unsafe.forEach { item ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(AttachmentMetadata.fileName(item.str("path").orEmpty()), style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    Text(rewindReason(item.str("reason"), item.str("message")), style = ZCodeType.uiSm, color = material.error)
                }
            }
        }
        if (ignored.isNotEmpty()) {
            PreviewGroup(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_IGNORED_TITLE.replace("{count}", ignored.size.toString()), colors.foregroundSubtle) {
                ignored.forEach { item ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(AttachmentMetadata.fileName(item.str("path").orEmpty()), style = ZCodeType.uiBase, color = material.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Text(rewindReason(item.str("reason"), null), style = ZCodeType.uiSm, color = colors.foregroundSubtle)
                    }
                }
            }
        }
        if (preview.bool("canApply") != true) {
            Text(Zh.CHAT_CHANGE_SUMMARY_REWIND_DIALOG_CANNOT_APPLY, style = ZCodeType.uiBase, color = material.error)
        }
    }
}

@Composable
private fun PreviewGroup(title: String, accent: Color, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, style = ZCodeType.uiBaseMedium, color = accent)
        content()
    }
}

private fun rewindReason(reason: String?, message: String?): String = message ?: when (reason) {
    "bash_ignored" -> StringsChat.REWIND_REASON_BASH_IGNORED
    "checkpoint_missing" -> StringsChat.REWIND_REASON_CHECKPOINT_MISSING
    "checkpoint_unreadable" -> StringsChat.REWIND_REASON_CHECKPOINT_UNREADABLE
    "external_modified" -> StringsChat.REWIND_REASON_EXTERNAL_MODIFIED
    "file_read_failed" -> StringsChat.REWIND_REASON_FILE_READ_FAILED
    "unsupported_checkpoint" -> StringsChat.REWIND_REASON_UNSUPPORTED_CHECKPOINT
    else -> reason ?: ""
}

private fun directoryOf(path: String): String {
    val slash = path.replace('\\', '/').lastIndexOf('/')
    return if (slash <= 0) "" else path.substring(0, slash + 1)
}
