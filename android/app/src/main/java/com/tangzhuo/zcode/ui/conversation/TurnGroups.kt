package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow

/** 时间线上连续的一段行：一「轮」，或者被别的轮头切开的一截。[key] 是它在列表里的 key，整个列表里一定唯一。 */
internal class TurnRows(val rows: List<ConversationRow>, val key: String)

/**
 * 以 turnHeader 为界分组；没有轮头的行按所属的轮次 ID 归组（轮次 ID 变了、而且新的一行是用户输入，才算新的一轮）。
 *
 * [TurnRows.key] 优先用这一段第一行的轮次 ID：往回翻历史、这一段最上面多出一行轮头时，这一段的身份不变。
 * 但同一轮可能被切成好几段。2026-12-09 真机上：模型用 read_document 读一张图，工具结果里的图在对话记录里是一条
 * 插进来的「用户消息」，它的轮次 ID 和前面某一段的第一行相同，中间隔着别的行，于是两段的第一行带着同一个轮次 ID。
 * LazyColumn 不许 key 重复（直接抛 IllegalArgumentException，连着崩了四次），所以重复时给后面几段加上第一行的行号。
 */
internal fun groupByTurn(rows: List<ConversationRow>): List<TurnRows> {
    val groups = ArrayList<List<ConversationRow>>()
    var current = ArrayList<ConversationRow>()
    var currentTurn: String? = null
    for (row in rows) {
        val turn = row.turnId ?: row.rowId.toString()
        if (row.kind == "turnHeader" || (turn != currentTurn && current.isNotEmpty() && row.kind == "userInput")) {
            if (current.isNotEmpty()) groups += current
            current = ArrayList()
        }
        current += row
        currentTurn = turn
    }
    if (current.isNotEmpty()) groups += current

    val used = HashSet<String>()
    return groups.map { group ->
        val first = group.first()
        val base = first.turnId ?: "row-${first.rowId}"
        var key = base
        if (!used.add(key)) {
            // 行号在这一份列表里是唯一的；万一连它也重了（重复的行），再往后编号，总之不能让列表拿到重复的 key。
            key = "$base#${first.rowId}"
            while (!used.add(key)) key = "$base#${first.rowId}#${used.size}"
        }
        TurnRows(group, key)
    }
}
