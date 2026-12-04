package com.tangzhuo.zcode.ui.composer

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.viewModelScope
import com.tangzhuo.zcode.data.CommandOutcome
import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.ConversationSession
import com.tangzhuo.zcode.data.Notice
import kotlinx.serialization.json.JsonObject
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.ui.AppModel
import com.tangzhuo.zcode.ui.Zh
import com.tangzhuo.zcode.ui.conversation.AttachmentScope
import com.tangzhuo.zcode.ui.conversation.ComposerAttachment
import kotlinx.coroutines.launch

/** 输入框正在编辑的东西（上游 composer-edit-mode）：一条排队中的消息，或者一条已经发出的用户消息。 */
sealed interface EditTarget {
    data class QueueItem(val queueItemId: String, val editorId: String) : EditTarget
    data class UserQuery(val rowId: Long, val entityId: String) : EditTarget
}

/** 一个输入框的东西：草稿（正文和提及）、附件，以及编辑状态。 */
class ComposerScope(val draft: ComposerDraft, val attachments: AttachmentScope) {
    /** 不为 null 表示输入框正在编辑 [editing] 指的那条消息。 */
    var editing: EditTarget? by mutableStateOf(null)

    /** 进入编辑之前输入框里的草稿，退出编辑时还原。 */
    var restoreDraft: (() -> Unit)? = null

    /** 目标已经失效（不是最后一条了、排队消息没了、锁被别的设备解除了）：发送时按新消息处理。 */
    var editInvalid: String? by mutableStateOf(null)

    /** 有一次提交或者附件上传还没结束。 */
    val busy: Boolean get() = attachments.unready.isNotEmpty()
}

/** 编辑排队消息之前先加锁；锁到了再把它的内容装进输入框。 */
fun beginEditQueueItem(model: AppModel, scopeKey: String, item: JsonObject, session: ConversationSession) {
    val scope = model.composers.scope(scopeKey)
    if (scope.editing != null || scope.busy) {
        model.store.notify(Notice.Message(Zh.CHAT_COMPOSER_EDIT_BUSY))
        return
    }
    val id = item.str("queueItemId") ?: return
    val editorId = model.editorId
    model.viewModelScope.launch {
        when (val outcome = session.lockQueueItemEdit(id, editorId)) {
            is CommandOutcome.Accepted -> enterEdit(scope, item.str("text").orEmpty(), EditTarget.QueueItem(id, editorId))
            is CommandOutcome.Rejected -> model.store.notify(Notice.Message(lockFailedText(outcome.reasonCode)))
            is CommandOutcome.Failed -> model.store.notify(Notice.Message(lockFailedText(null)))
        }
    }
}

/** 编辑一条已经发出的用户消息：改完重新发送，对话从这里分出一支。 */
fun beginEditUserQuery(model: AppModel, scopeKey: String, row: ConversationRow) {
    val scope = model.composers.scope(scopeKey)
    if (scope.editing != null || scope.busy) {
        if (scope.busy) model.store.notify(Notice.Message(Zh.CHAT_COMPOSER_EDIT_BUSY))
        return
    }
    val entityId = row.entityId ?: return
    enterEdit(scope, row.text, EditTarget.UserQuery(row.rowId, entityId))
}

private fun enterEdit(scope: ComposerScope, text: String, target: EditTarget) {
    val savedDraft = scope.draft.snapshot()
    val savedAttachments = scope.attachments.stash()
    scope.restoreDraft = {
        scope.draft.restore(savedDraft)
        scope.attachments.unstash(savedAttachments)
    }
    scope.draft.setText(text)
    scope.editInvalid = null
    scope.editing = target
}

/** 取消编辑：还原原来的草稿；编辑的是排队消息时顺便放开它的锁。 */
fun cancelEdit(model: AppModel, scopeKey: String, session: ConversationSession?) {
    val scope = model.composers.scope(scopeKey)
    val target = scope.editing ?: return
    scope.restoreDraft?.invoke()
    scope.restoreDraft = null
    scope.editing = null
    scope.editInvalid = null
    if (target is EditTarget.QueueItem) target.queueItemId.let { id -> model.viewModelScope.launch { session?.releaseQueueItemEdit(id) } }
}

/** 编辑提交成功：不还原草稿（它的内容已经进了被编辑的那条消息），输入框回到空的原草稿。 */
fun finishEdit(model: AppModel, scopeKey: String) {
    val scope = model.composers.scope(scopeKey)
    scope.restoreDraft?.invoke()
    scope.restoreDraft = null
    scope.editing = null
    scope.editInvalid = null
}

/** 输入框里的编辑状态文案。 */
fun ComposerScope.editBarText(): String = when (val target = editing) {
    null -> ""
    is EditTarget.QueueItem -> editInvalid ?: Zh.CHAT_COMPOSER_EDIT_EDITING_QUEUE_ITEM
    is EditTarget.UserQuery -> editInvalid ?: Zh.CHAT_COMPOSER_EDIT_EDITING_USER_QUERY
}

private fun lockFailedText(reasonCode: String?): String = when (reasonCode) {
    "guard.queueItemReserved" -> Zh.CHAT_COMPOSER_EDIT_LOCK_FAILED_RESERVED
    "guard.queueItemEditLocked" -> Zh.CHAT_COMPOSER_EDIT_LOCK_FAILED_LOCKED
    else -> Zh.CHAT_COMPOSER_EDIT_LOCK_FAILED_GENERIC
}

private fun AttachmentScope.stash(): List<ComposerAttachment> {
    val saved = items.toList()
    items.clear()
    return saved
}

private fun AttachmentScope.unstash(saved: List<ComposerAttachment>) {
    items.clear()
    items.addAll(saved)
}
