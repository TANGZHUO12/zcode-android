package com.tangzhuo.zcode.ui.conversation

import com.tangzhuo.zcode.data.ConversationRow
import com.tangzhuo.zcode.data.bool
import com.tangzhuo.zcode.data.long
import com.tangzhuo.zcode.data.str
import com.tangzhuo.zcode.data.strings
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

internal const val PRESENT_FILE_TOOL = "mcp__zcode_documents__present_file"
internal const val ARTIFACT_MTIME_FILTER_BASELINE_KEY = "artifact-mtime-filter-baseline-v178"

internal data class ArtifactMtimeFilterBaseline(val value: Long, val persist: Boolean)

/** 只在首次升级时补水位；以后覆盖升级复用旧值。读不到包信息时关闭新过滤，绝不误伤历史卡片。 */
internal fun resolveArtifactMtimeFilterBaseline(stored: Long, packageUpdateTime: Long?): ArtifactMtimeFilterBaseline {
    if (stored > 0) return ArtifactMtimeFilterBaseline(stored, persist = false)
    if (packageUpdateTime == null || packageUpdateTime <= 0) return ArtifactMtimeFilterBaseline(Long.MAX_VALUE, persist = false)
    return ArtifactMtimeFilterBaseline(packageUpdateTime, persist = true)
}

/** 整轮真正完成才展示产物；用户中途停止的轮次沿用 1.6.8 的旧规则，不补出卡片。 */
internal fun turnCompletedSuccessfully(rows: List<ConversationRow>): Boolean {
    val header = rows.firstOrNull { it.kind == "turnHeader" }
    if (header != null) {
        return header.json.str("executionKind") != "controlOnly" && header.json.str("state") == "completedSuccess"
    }
    return rows.lastOrNull { it.kind == "assistantText" }?.let(::turnFinished) == true
}

/** 旧正文兜底仍看最后一段助手正文自身是否 complete；轮头成功不能替 interrupted / failed 正文翻案。 */
internal fun legacyArtifactsFinished(rows: List<ConversationRow>): Boolean =
    rows.lastOrNull { it.kind == "assistantText" }?.let(::turnFinished) == true

/** 正文兜底的「本轮」起点。只有轮头才可靠；历史窗口缺轮头时不拿最后一段正文的时间误伤旧卡片。 */
internal fun artifactTurnStartedAt(rows: List<ConversationRow>): Long? = rows.firstOrNull { it.kind == "turnHeader" }?.let { header ->
    header.json.long("startedAt") ?: header.createdAt.takeIf { it > 0 }
}

/**
 * 从本轮成功的显式交付调用取服务端 realpath。
 * MCP 的业务失败（isError=true）在上游 v4 里也可能显示成 status=success，所以必须同时解析 {ok:true, paths:[…]}。
 */
internal fun presentedPathsForTurn(rows: List<ConversationRow>): List<String> {
    if (!turnCompletedSuccessfully(rows)) return emptyList()
    val found = LinkedHashSet<String>()
    for (row in rows) {
        if (row.kind != "toolCall" || row.toolName != PRESENT_FILE_TOOL || row.status != "success") continue
        val output = row.outputText ?: continue
        val result = runCatching { Json.parseToJsonElement(output) as? JsonObject }.getOrNull() ?: continue
        if (result.bool("ok") != true) continue
        for (path in result.strings("paths")) {
            if (path.startsWith("/") && path.length > 1) found += path
        }
    }
    return found.toList()
}
