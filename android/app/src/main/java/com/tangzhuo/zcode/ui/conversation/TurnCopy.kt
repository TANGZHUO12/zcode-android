package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.str

/**
 * 对话复制相关的纯逻辑（单测在 TurnCopyLogicTest）。
 *
 * 区分「给产物卡片提取用的原文」和「给用户剪贴板用的干净正文」：
 *  - 产物卡片要靠 `::zcode-file-citation{path="…" purpose="output"}` 找文件，必须读原文；
 *  - 用户点整轮「复制」时不应把那句内部指令一起拷进剪贴板，应按与正文展示一致的规则先清掉。
 */

/** 这一轮最后一段助手正文的 rowId；没有助手正文时返回 null。 */
internal fun lastAssistantRowId(rows: List<ConversationRow>): Long? =
    rows.lastOrNull { it.kind == "assistantText" }?.rowId

/**
 * 这一行下面要不要挂本轮底部区（产物卡片、复制、分叉）：只挂在一轮里最后一段助手正文下面。
 *
 * 说完了（complete）才挂。用户点了停止（interrupted）的那一轮也挂，但只出「复制」，而且得有正文可复制——
 * 一个字都没出来就停了，底下不该孤零零一个点不动的灰按钮（1.6.8，A128）。
 * 还在流式、失败的照旧不挂。
 */
internal fun shouldShowAssistantActions(row: ConversationRow, lastAssistantId: Long?, copyText: String): Boolean = when {
    lastAssistantId == null || row.rowId != lastAssistantId -> false
    row.state == "complete" -> true
    row.state == "interrupted" -> copyText.isNotEmpty()
    else -> false
}

/** 这一轮是不是说完了。底部区里的产物卡片和「分叉」只跟着说完了的走，中途停下的那轮只有「复制」。 */
internal fun turnFinished(row: ConversationRow): Boolean = row.state == "complete"

/** 底部区要不要出「分叉」：说完的那条才分，而且上游允许（canFork）、也找得到那条消息（entityId）。 */
internal fun canForkAssistant(row: ConversationRow): Boolean = turnFinished(row) && row.canFork && row.entityId != null

/** 这一轮全部助手正文的原文拼接（供 [ArtifactCards] 提取文件引用）。 */
internal fun turnRawAssistantText(rows: List<ConversationRow>): String =
    rows.filter { it.kind == "assistantText" }.joinToString("\n\n") { it.text }

/**
 * 这一轮全部助手正文的干净拼接（供整轮「复制」按钮）：
 * 去掉仅用于产物卡片的 `::zcode-file-citation{… purpose="output"}` 指令，跳过清完后为空的段（纯空白段也算空）。
 * 清的规则和显示正文用的是同一个 [ArtifactReferences.clean]：它不认的写法（单引号、大小写不同的 purpose）照样留在剪贴板里，
 * 和屏幕上看到的一致。
 */
internal fun turnCopyableAssistantText(rows: List<ConversationRow>): String =
    rows.asSequence()
        .filter { it.kind == "assistantText" }
        .map { ArtifactReferences.clean(it.text).trim() }
        .filter { it.isNotEmpty() }
        .joinToString("\n\n")

/** 错误横幅「复制」按钮的完整拼接（摘要、TraceID、详情，空项省略）。 */
internal fun errorBannerCopyText(summary: String, traceId: String?, detail: String?): String =
    listOfNotNull(
        summary.takeIf { it.isNotBlank() },
        traceId?.takeIf { it.isNotBlank() }?.let { "TraceID: $it" },
        detail?.takeIf { it.isNotBlank() },
    ).joinToString("\n\n")

// ── 钩子按钮（单测在 HookActionsTest；判定照上游 conversationTurnRenderUnits.ts / ConversationTurnGroup.tsx）──

/**
 * 这一轮是不是「只有时间线标记」的轮（上游 timelineOnly，/compact、切换模型那种维护轮）：
 * 可见的用户输入为空，工作行有、但全是时间线标记。工作行按上游收行的口径：轮头、用户消息、
 * 钩子行都不算工作行（上游把这三类在分发时单独收走）。
 */
internal fun turnTimelineOnly(rows: List<ConversationRow>): Boolean {
    if (rows.any { it.kind == "userInput" }) return false
    val work = rows.filter { it.kind != "turnHeader" && it.kind != "hookInvocation" }
    return work.isNotEmpty() && work.all { it.kind == "timelineMarker" }
}

/**
 * 这一轮在不在跑（上游 resolveTurnRunning）：有轮头以轮头为准——controlOnly 的维护轮不算在跑，
 * 其余看轮头的 state；没轮头（旧会话记录的兜底）先看会话状态，再看有没有还在干活的工作行。
 */
internal fun turnRunning(rows: List<ConversationRow>, sessionRunning: Boolean): Boolean {
    val header = rows.firstOrNull { it.kind == "turnHeader" }
    if (header != null) {
        if (header.json.str("executionKind") == "controlOnly") return false
        return header.json.str("state") == "running"
    }
    return sessionRunning && rows.any { isActiveWorkRow(it) }
}

/**
 * 出不出钩子按钮，三个条件同时满足（上游 hasHookActions）：不是只有时间线标记的轮、
 * 这一轮不在跑、有真正执行过的钩子。
 */
internal fun showHookAction(rows: List<ConversationRow>, running: Boolean): Boolean =
    !turnTimelineOnly(rows) && !running && hookDetailItems(turnHookRows(rows)).isNotEmpty()

/**
 * 没有正文操作栏（复制/分叉那一行）、但该出钩子按钮：这一轮所有组画完后单独出一行只含钩子按钮的
 * 操作栏（上游 ConversationTurnGroup 的兜底分支——那边这里还摆别的东西，安卓只有钩子按钮，
 * 所以「不在跑」这一半条件不单独成立：不出按钮的轮出个空行没有意义）。
 */
internal fun showStandaloneHookAction(hasBodyActions: Boolean, rows: List<ConversationRow>, running: Boolean): Boolean =
    !hasBodyActions && showHookAction(rows, running)
