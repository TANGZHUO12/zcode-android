package com.tangzhuo.zcode.ui.conversation

import kotlin.math.ceil

/**
 * 思考行标题上的流式摘要和耗时（上游 `components/ai-elements/reasoning.tsx` 的
 * `resolveReasoningStreamingSummary`，以及 `ConversationRowView.tsx` 的 `durationSeconds`）。
 */

/** 流式摘要：思考文本的最后一个非空行（去掉首尾空白）；没有就返回空串。 */
fun reasoningStreamingSummary(text: String): String =
    text.replace("\r\n?", "\n").lines().lastOrNull { it.isNotBlank() }?.trim().orEmpty()

/**
 * 思考用了几秒。思考行自己没有耗时字段，用同一轮里下一行的创建时间减这一行的；
 * 不足一秒的当作没有数据（界面显示「持续了几秒」）。至少算 1 秒。
 */
fun reasoningDurationSeconds(startedAt: Long, endedAt: Long?): Int? {
    if (endedAt == null || startedAt <= 0L || endedAt <= startedAt) return null
    val millis = endedAt - startedAt
    if (millis < 1_000L) return null
    return ceil(millis / 1_000.0).toInt().coerceAtLeast(1)
}
