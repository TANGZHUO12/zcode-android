package com.tangzhuo.zcode.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.zip.CRC32

/**
 * V4 数据帧的拼装。服务端推送的外层是传输帧（TopicWireFrame），内层的 `frame` 才是主题帧：
 *
 *  - `kind = "complete"`：`frame` 字段就是完整的主题帧。
 *  - `kind = "fragment"`：主题帧太大（上限 1 MiB）时被拆成多片，每片带 `logicalFrameId`、
 *    `fragmentIndex` / `fragmentCount` 和 base64 的 `dataBase64`。按逻辑帧收集，到齐后按序号拼接、
 *    校验长度和 CRC32，再做 JSON 解析。
 *
 * 对应 ZCode 的 `packages/shared/src/zcode-protocol-v4/wire-assembler.ts`。校验失败（长度、校验和、
 * JSON）时丢弃这一帧并返回 null，调用方会因为没有前进而发现断档，转去重新要快照。
 */
class WireAssembler(
    private val maxFragments: Int = 1024,
    /** 重组后逻辑帧的上限（PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes）。 */
    private val maxLogicalBytes: Int = 16 * 1024 * 1024,
) {
    private class Assembly(val count: Int, val parts: Array<ByteArray?>) {
        var received = 0
    }

    private val assemblies = LinkedHashMap<String, Assembly>()

    /** 收到一片传输帧；拼完整时返回主题帧，还没到齐返回 null，格式不对也返回 null。 */
    fun accept(wire: JsonObject): JsonObject? = when (wire.str("kind")) {
        KIND_COMPLETE -> wire.sub("frame")

        KIND_FRAGMENT -> {
            val key = assemblyKey(wire) ?: return null
            val count = wire.int("fragmentCount") ?: return null
            val index = wire.int("fragmentIndex") ?: return null
            val logicalBytes = wire.long("logicalBytes") ?: return null
            val data = runCatching { Base64.getDecoder().decode(wire.str("dataBase64") ?: "") }.getOrNull() ?: return null
            if (count !in 1..maxFragments || index !in 0 until count || logicalBytes !in 1..maxLogicalBytes.toLong()) {
                assemblies.remove(key)
                return null
            }
            // 同一时刻最多拼这么多帧：服务端是顺序发送的，堆积过多说明对端已经换了纪元，旧的不会再到齐。
            if (key !in assemblies && assemblies.size >= MAX_PENDING_ASSEMBLIES) assemblies.remove(assemblies.keys.first())
            val assembly = assemblies.getOrPut(key) { Assembly(count, arrayOfNulls(count)) }
            if (assembly.count != count) {
                assemblies.remove(key)
                return null
            }
            if (assembly.parts[index] == null) assembly.received++
            assembly.parts[index] = data
            if (assembly.received < count) return null
            assemblies.remove(key)
            val bytes = ByteArrayOutputStream()
            assembly.parts.forEach { bytes.write(it ?: return null) }
            val assembled = bytes.toByteArray()
            val expectedChecksum = wire.sub("checksum")?.str("value")
            if (assembled.size.toLong() != logicalBytes || checksum(assembled) != expectedChecksum) return null
            runCatching { Json.parseToJsonElement(assembled.toString(Charsets.UTF_8)) as? JsonObject }.getOrNull()
        }

        else -> null
    }

    fun reset() = assemblies.clear()

    /** 拼装键：同一连接上可能同时有多个订阅、多个主题的帧在传，用三元组区分。 */
    private fun assemblyKey(wire: JsonObject): String? {
        val logicalId = wire.str("logicalFrameId") ?: return null
        return wire.str("topic") + "\u0000" + wire.str("subscriptionId") + "\u0000" + logicalId
    }

    private fun checksum(bytes: ByteArray): String = CRC32().apply { update(bytes) }.value.toString(16).padStart(8, '0')

    companion object {
        const val KIND_COMPLETE = "complete"
        const val KIND_FRAGMENT = "fragment"
        private const val MAX_PENDING_ASSEMBLIES = 64
    }
}
