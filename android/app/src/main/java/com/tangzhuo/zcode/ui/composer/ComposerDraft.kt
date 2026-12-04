package com.tangzhuo.zcode.ui.composer

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue

/**
 * 输入框里的一份草稿：正文，以及正文里的提及节点。
 *
 * 输入框控件每次报上来改动，都先经 [DraftText] 处理（重新安放提及、整块删除、把光标挪出节点）
 * 再写回去，所以这里存的就是「输入框应当显示的内容」。对应上游的 Lexical 编辑器加 MentionPlugin、
 * SlashCommandPlugin 里和文字有关的那部分状态。
 */
class ComposerDraft(initial: String = "") {
    var value: TextFieldValue by mutableStateOf(TextFieldValue(initial, TextRange(initial.length)))
        private set

    /** 正文里的提及节点，按位置升序。 */
    var nodes: List<MentionNode> by mutableStateOf(emptyList<MentionNode>())
        private set

    /** 光标处正在输入的触发符词元。它不为 null 时，输入框上方就开着对应的面板。 */
    var token: TokenSnapshot? by mutableStateOf(null)
        private set

    /** 用户按 Esc 关掉的那个词元的写法。它的写法变了才允许面板再弹出来。 */
    private var dismissedSignature: String? = null

    /** 打开「+」号菜单那一刻的选区：从菜单里选了东西就插回这里。 */
    var anchorSelection: TextRange = value.selection
        private set

    val text: String get() = value.text

    /** 光标位置（选区两端中靠后的那端）。 */
    val caret: Int get() = value.selection.end

    val isEmpty: Boolean get() = value.text.isEmpty() && nodes.isEmpty()

    /** 发出去的正文：提及换成它们的 Markdown。 */
    val markdown: String get() = DraftText.markdown(value.text, nodes)

    fun onValueChange(next: TextFieldValue) {
        if (next == value) return
        if (next.text == value.text) {
            // 只是光标或选区动了：文字和提及都不变，只重新判断光标处是不是触发符词元。
            val (start, end) = DraftText.normalizeSelection(nodes, next.selection.start, next.selection.end)
            value = TextFieldValue(value.text, TextRange(start, end))
            updateToken(false)
            return
        }
        val result = DraftText.applyEdit(value.text, nodes, next.text, next.selection.start, next.selection.end)
        nodes = result.nodes
        value = TextFieldValue(result.text, TextRange(result.selectionStart, result.selectionEnd))
        updateToken(true)
    }

    private fun updateToken(textChanged: Boolean) {
        val collapsed = value.selection.start == value.selection.end
        val active = if (collapsed) DraftText.reconcileToken(token, value.text, nodes, caret, textChanged) else null
        when {
            // 光标离开了词元：之前的「关掉」不作数了。
            active == null -> {
                dismissedSignature = null
                token = null
            }
            active.active.signature == dismissedSignature -> token = null
            else -> {
                dismissedSignature = null
                token = active
            }
        }
    }

    /** 用户按 Esc 关掉面板：同一个词元的写法不再弹出来。 */
    fun dismissToken() {
        dismissedSignature = token?.active?.signature
        token = null
    }

    /** 「+」号菜单要打开了：记下现在的选区。 */
    fun anchor() {
        anchorSelection = value.selection
    }

    /** 从「+」号菜单里插进一个提及，替换掉打开菜单时选中的文字，光标落在它后面的空格之后。 */
    fun insertMention(item: MentionItem) {
        val bounded = TextRange(anchorSelection.start.coerceIn(0, text.length), anchorSelection.end.coerceIn(0, text.length))
        apply(DraftText.insertMention(value.text, nodes, bounded.min, bounded.max, item))
    }

    /** 触发符面板里选中了一项：把光标处的词元换成它。面板没开着时什么都不做。 */
    fun replaceToken(item: MentionItem): Boolean {
        val snapshot = token ?: return false
        apply(DraftText.replaceToken(value.text, nodes, snapshot, item))
        return true
    }

    /** 触发符面板里选中了界面自己的命令：只把词元删掉。 */
    fun removeToken(candidate: String): Boolean {
        val snapshot = token ?: return false
        apply(DraftText.removeToken(value.text, nodes, snapshot, candidate))
        return true
    }

    /** 发送成功后清空。 */
    fun clear() {
        nodes = emptyList()
        token = null
        dismissedSignature = null
        value = TextFieldValue()
    }

    /** 记下现在的内容，之后可以原样还原。 */
    class Snapshot(val value: TextFieldValue, val nodes: List<MentionNode>)

    fun snapshot() = Snapshot(value, nodes)

    fun restore(snapshot: Snapshot) {
        nodes = snapshot.nodes
        value = snapshot.value
        token = null
        dismissedSignature = null
    }

    /** 用一段纯文字替换全部内容（没有提及）。 */
    fun setText(text: String) {
        nodes = emptyList()
        token = null
        dismissedSignature = null
        value = TextFieldValue(text, TextRange(text.length))
    }

    private fun apply(result: DraftResult) {
        nodes = result.nodes
        value = TextFieldValue(result.text, TextRange(result.selectionStart, result.selectionEnd))
        token = null
        dismissedSignature = null
    }
}
