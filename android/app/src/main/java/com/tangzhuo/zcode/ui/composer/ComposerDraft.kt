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
        // 写回输入框时带上组合区（输入法还在拼、还没上屏的那一段），见 [compositionOf]。
        if (next.text == value.text) {
            // 只是光标或选区动了：文字和提及都不变，只重新判断光标处是不是触发符词元。
            val (start, end) = DraftText.normalizeSelection(nodes, next.selection.start, next.selection.end)
            value = TextFieldValue(value.text, TextRange(start, end), compositionOf(next.composition, value.text))
            updateToken(false)
            return
        }
        val result = DraftText.applyEdit(value.text, nodes, next.text, next.selection.start, next.selection.end)
        nodes = result.nodes
        value = TextFieldValue(result.text, TextRange(result.selectionStart, result.selectionEnd), compositionOf(next.composition, result.text))
        updateToken(true)
    }

    /**
     * 写回输入框时组合区怎么带。
     *
     * 用输入法打中文（拼音、注音、假名……）时，正在拼的那几个字母处在「组合中」：控件靠 `TextFieldValue.composition`
     * 知道哪一段是组合区，再告诉输入法。这里原来每次都新建一个不带组合区的值：控件一看组合区没了，就重启输入法
     * （`restartInput`），正在拼的拼音被当成已经上屏的英文字母提交掉，于是只能打英文。
     * 用户反馈「小企鹅输入法（Fcitx5）在这个输入框里只能打英文，不能打中文」（2026-12-07 查明）。
     *
     * 规则：正文没变时位置不变；正文被改动过时，组合区两端还在正文里就沿用，否则丢掉、交给输入法重建。
     * 组合区不会落进提及节点里：节点是整体替换进去的，输入法不会在节点里拼字。
     */
    private fun compositionOf(next: TextRange?, text: String): TextRange? =
        if (next == null || next.min < 0 || next.max > text.length) null else next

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
