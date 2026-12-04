package com.tangzhuo.zcode.ui.composer

/**
 * 输入框正文里的一个提及节点。它占着正文里 [start, end) 这一段展示文字，是一个拆不开的整体：
 * 光标不会停在它内部，贴着它退格或删除时整块删掉，发出去时这一段换成它的 Markdown。
 * 对应上游编辑器里的 PromptMentionNode。
 */
data class MentionNode(val item: MentionItem, val start: Int, val end: Int) {
    val label: String get() = item.displayText

    fun shift(delta: Int) = if (delta == 0) this else copy(start = start + delta, end = end + delta)

    operator fun contains(offset: Int): Boolean = offset in start until end
}

/** 一次改动之后输入框应有的内容。 */
data class DraftContent(val text: String, val nodes: List<MentionNode> = emptyList())

/**
 * 输入框草稿的文字处理：哪些文字是提及、编辑之后提及落在哪、光标能停在哪、发出去时写成什么。
 * 纯字符串逻辑，不依赖输入框控件；控件层只负责把它的结果写回去。
 */
object DraftText {
    /** 上游每插进一个提及，紧跟一个空格，方便用户接着输入。 */
    const val MENTION_TRAILING_SPACE = " "

    /** 发出去的正文：普通文字原样，提及换成各自的 Markdown（上游 $getPromptMarkdown）。 */
    fun markdown(text: String, nodes: List<MentionNode>): String {
        val out = StringBuilder(text.length + 64)
        var cursor = 0
        for (node in nodes.sortedBy { it.start }) {
            if (node.start > cursor) out.append(text, cursor, node.start)
            out.append(node.item.markdown)
            cursor = node.end
        }
        out.append(text, cursor, text.length)
        return out.toString()
    }

    /**
     * 输入框里的文字从 [oldText] 变成了 [newText]。重新安放提及节点：
     * 整个落在改动区域之外的原样保留（位置平移）；被改动碰到的退回普通文字。
     *
     * 有一处例外：删掉的恰好是某个节点尾部（贴着它退格）或头部（贴着它向前删除）的几个字符时，
     * 把整个节点一起删掉——否则标签会被删得只剩半截，变成一段没有意义的文字。
     *
     * 返回的结果里带着改动后应有的选区：传入的 [selectionStart] / [selectionEnd] 是控件报上来的选区，
     * 端点落进节点内部的会被挪到节点边缘。
     */
    fun applyEdit(oldText: String, oldNodes: List<MentionNode>, newText: String, selectionStart: Int, selectionEnd: Int): DraftResult {
        if (newText == oldText) {
            val (start, end) = normalizeSelection(oldNodes, selectionStart, selectionEnd)
            return DraftResult(oldText, oldNodes, start, end)
        }
        val prefix = commonPrefixLength(oldText, newText)
        val suffix = commonSuffixLength(oldText, newText, prefix)
        val removed = oldText.length - prefix - suffix
        val added = newText.length - prefix - suffix
        val oldEnd = oldText.length - suffix

        val trimmed = oldNodes.firstOrNull { node ->
            removed > 0 && (
                // 退格：删掉的是节点尾部的一段。
                (prefix + removed == node.end && prefix >= node.start) ||
                    // 向前删除：删掉的是节点头部的一段。
                    (prefix == node.start && prefix + removed <= node.end)
                )
        }
        if (trimmed != null) {
            val deleted = delete(oldText, oldNodes, trimmed.start, trimmed.end)
            return DraftResult(deleted.text, deleted.nodes, trimmed.start, trimmed.start)
        }

        val nodes = oldNodes.mapNotNull { node ->
            when {
                node.end <= prefix -> node
                node.start >= oldEnd -> node.shift(added - removed)
                else -> null
            }
        }
        val (start, end) = normalizeSelection(nodes, selectionStart, selectionEnd)
        return DraftResult(newText, nodes, start, end)
    }

    /** 删掉 [from, to) 这一段文字，以及和它有重叠的提及节点。 */
    fun delete(text: String, nodes: List<MentionNode>, from: Int, to: Int): DraftContent {
        val removed = to - from
        val kept = nodes.mapNotNull { node ->
            when {
                node.end <= from -> node
                node.start >= to -> node.shift(-removed)
                else -> null
            }
        }
        return DraftContent(text.removeRange(from.coerceIn(0, text.length), to.coerceIn(0, text.length)), kept)
    }

    /**
     * 在 [start, end) 处插入一个提及，紧跟一个空格，光标停在空格后面。
     * 原来选中的文字（如果有）和与它重叠的节点被替换掉。
     */
    fun insertMention(text: String, nodes: List<MentionNode>, start: Int, end: Int, item: MentionItem): DraftResult {
        val label = item.displayText
        val node = MentionNode(item, start, start + label.length)
        val delta = label.length + MENTION_TRAILING_SPACE.length - (end - start)
        val kept = nodes.mapNotNull { other ->
            when {
                other.end <= start -> other
                other.start >= end -> other.shift(delta)
                else -> null
            }
        }
        val text2 = text.substring(0, start) + label + MENTION_TRAILING_SPACE + text.substring(end)
        val caret = start + label.length + MENTION_TRAILING_SPACE.length
        return DraftResult(text2, (kept + node).sortedBy { it.start }, caret, caret)
    }

    /**
     * 触发符面板里选中了一项：把光标处的「触发符 + 查询词」换成这个提及。
     * 已经打出来的后半截（输入 `/go`、光标后是 `al`，选中 goal）也一起换掉。
     */
    fun replaceToken(text: String, nodes: List<MentionNode>, token: TokenSnapshot, item: MentionItem): DraftResult {
        val tail = PromptTriggers.tokenTailLength(token.active, text.substring(token.end, lineEnd(text, token.end)), item.label, item.value, item.markdown)
        return insertMention(text, nodes, token.start, token.end + tail, item)
    }

    /** 触发符面板里选中了一项：只把「触发符 + 查询词」删掉，不插入任何东西（界面自己的命令）。 */
    fun removeToken(text: String, nodes: List<MentionNode>, token: TokenSnapshot, candidate: String): DraftResult {
        val tail = PromptTriggers.tokenTailLength(token.active, text.substring(token.end, lineEnd(text, token.end)), candidate)
        val removed = delete(text, nodes, token.start, token.end + tail)
        return DraftResult(removed.text, removed.nodes, token.start, token.start)
    }

    // ── 光标 ──────────────────────────────────────────────────────────────

    /** 光标不能停在节点内部：落在里面的挪到离它近的那一端。 */
    fun normalizeCaret(nodes: List<MentionNode>, caret: Int): Int {
        val node = nodes.firstOrNull { caret in it } ?: return caret
        return if (caret - node.start <= node.end - caret) node.start else node.end
    }

    /**
     * 选区的两个端点落在节点内部时向外扩到节点边缘（选中了半个节点等于选中整个节点）。
     * 光标（起点等于终点）只做挪动，不扩大选区。
     */
    fun normalizeSelection(nodes: List<MentionNode>, start: Int, end: Int): Pair<Int, Int> {
        if (start == end) return normalizeCaret(nodes, start).let { it to it }
        val from = nodes.firstOrNull { start in it }?.start ?: start
        val to = nodes.firstOrNull { end in it }?.end ?: end
        return from to to
    }

    // ── 触发符词元 ────────────────────────────────────────────────────────

    /**
     * 光标处正在输入的那个词元：触发符加上后面的查询词。对应上游的 ActivePromptInputTokenSnapshot。
     * 光标左右移动时词元保持不变（不随光标重新计算查询词），面板里的候选才不会来回跳。
     */
    fun token(text: String, nodes: List<MentionNode>, caret: Int): TokenSnapshot? {
        val lineStart = lineBegin(text, caret)
        val active = PromptTriggers.extract(text.substring(lineStart, caret)) ?: return null
        val start = caret - active.query.length - 1
        // 词元不能跨过提及节点（节点里的文字不算用户敲出来的查询词）。
        if (nodes.any { it.end > start && it.start < caret }) return null
        return TokenSnapshot(active.trigger, active.query, start, caret, text.substring(start, caret))
    }

    /** 文字没变、只是光标动了：还停在原来的词元里就沿用原来的词元；否则重新识别。 */
    fun reconcileToken(previous: TokenSnapshot?, text: String, nodes: List<MentionNode>, caret: Int, textChanged: Boolean): TokenSnapshot? {
        if (textChanged || previous == null) return token(text, nodes, caret)
        if (text.substring(previous.start, previous.end) != previous.tokenText) return token(text, nodes, caret)
        if (caret < previous.start + 1 || caret > previous.end) return null
        return previous
    }

    /** 光标所在的这一行里，光标前面的文字从哪里开始。上游的触发符识别只看当前文字节点，不会跨行。 */
    fun lineBegin(text: String, caret: Int): Int {
        if (caret <= 0) return 0
        val newline = text.lastIndexOf('\n', caret - 1)
        return if (newline < 0) 0 else newline + 1
    }

    private fun lineEnd(text: String, caret: Int): Int = text.indexOf('\n', caret).let { if (it < 0) text.length else it }

    private fun commonPrefixLength(a: String, b: String): Int {
        val limit = minOf(a.length, b.length)
        var i = 0
        while (i < limit && a[i] == b[i]) i++
        return i
    }

    private fun commonSuffixLength(a: String, b: String, prefix: Int): Int {
        val limit = minOf(a.length, b.length) - prefix
        var i = 0
        while (i < limit && a[a.length - 1 - i] == b[b.length - 1 - i]) i++
        return i
    }
}

/** 光标处的触发符词元。 */
data class TokenSnapshot(
    val trigger: PromptTrigger,
    val query: String,
    /** 触发符在正文里的位置。 */
    val start: Int,
    /** 词元的末尾（识别时的光标位置）。 */
    val end: Int,
    val tokenText: String,
) {
    val active: ActiveTrigger get() = ActiveTrigger(trigger, query)
}

/** 一次改动之后输入框应有的内容和选区。 */
data class DraftResult(val text: String, val nodes: List<MentionNode>, val selectionStart: Int, val selectionEnd: Int)
