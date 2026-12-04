package com.tangzhuo.zcode.ui.composer

import com.tangzhuo.zcode.ui.conversation.AttachmentScope
import kotlinx.coroutines.CoroutineScope

/**
 * 每个输入框一份草稿和附件，按作用域保存：新建任务页一份，每个任务一份。
 * 切走再切回来，没发出去的内容还在（本次运行内有效；上游还会把正文写盘，跨启动恢复，这里先不做）。
 */
class ComposerStore(private val scope: CoroutineScope) {
    private val scopes = HashMap<String, ComposerScope>()

    fun scope(key: String): ComposerScope = scopes.getOrPut(key) { ComposerScope(ComposerDraft(), AttachmentScope(scope)) }

    companion object {
        /** 新建任务页的作用域名。任务页用会话 ID。 */
        const val DRAFT = "draft"
    }
}
