package com.tangzhuo.zcode.data

import kotlinx.serialization.json.JsonObject

/** 只认用户级 ZCode 配置里、与当前配对完全一致的 nas；启停字段不影响所有权，其它任何改动都不接管。 */
fun isAppNasMcp(record: JsonObject, expectedMcp: JsonObject?): Boolean {
    if (expectedMcp == null || record.str("name") != NasPrefs.MCP_NAME) return false
    if (record.str("scope") != "user" || record.str("projectPath") != null) return false
    val location = record.sub("location")
    if (location != null && (location.str("source") != "zcode" || location.str("scope") != "user")) return false
    val config = record.sub("config") ?: return false
    val normalized = JsonObject(config.filterKeys { it != "enabled" && it != "enable" })
    return normalized == expectedMcp
}
