package com.tangzhuo.zcode.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64
import java.util.zip.CRC32
import kotlin.math.ceil

/** 分片拼装：按上游 TopicWireFrameAssembler 的规则（到齐、校验长度和 CRC32、解析 JSON）验证。 */
class WireAssemblerTest {
    private val topicFrame = Json.parseToJsonElement(
        """{"topic":"conversation/sess_1","subscriptionId":"sub-1","fromSeq":0,"toSeq":9,"sentAt":1,"payload":{"kind":"deltas","deltas":[]}}""",
    ) as JsonObject

    private fun checksum(bytes: ByteArray) = CRC32().apply { update(bytes) }.value.toString(16).padStart(8, '0')

    /** 照上游的格式把一个主题帧拆成若干片：384 KiB 的倍数不要求，这里只要片数。 */
    private fun fragments(frame: JsonObject, count: Int, logicalId: String = "lf-1", subscription: String = "sub-1"): List<JsonObject> {
        val bytes = frame.toString().toByteArray()
        val size = ceil(bytes.size / count.toDouble()).toInt()
        return (0 until count).map { index ->
            val part = bytes.copyOfRange(index * size, minOf((index + 1) * size, bytes.size))
            jsonObj(
                "wireVersion" to 3,
                "kind" to "fragment",
                "logicalFrameId" to logicalId,
                "logicalFrameOrdinal" to 1,
                "topic" to "conversation/sess_1",
                "subscriptionId" to subscription,
                "fragmentIndex" to index,
                "fragmentCount" to count,
                "logicalBytes" to bytes.size,
                "checksum" to jsonObj("algorithm" to "crc32", "value" to checksum(bytes)),
                "dataBase64" to Base64.getEncoder().encodeToString(part),
            )
        }
    }

    /** 改写或添加几个字段，得到一个新的传输帧（测试里用它伪造出问题的分片）。 */
    private fun JsonObject.with(vararg pairs: Pair<String, Any?>): JsonObject {
        val map = LinkedHashMap(this)
        for ((key, value) in pairs) map[key] = value.toJsonElement()
        return JsonObject(map)
    }

    private fun complete(frame: JsonObject) = jsonObj("wireVersion" to 3, "kind" to "complete", "topic" to "t", "subscriptionId" to "s", "frame" to frame)

    @Test
    fun `a complete frame is returned as is`() {
        assertEquals(topicFrame, WireAssembler().accept(complete(topicFrame)))
    }

    @Test
    fun `fragments assemble in order`() {
        val assembler = WireAssembler()
        val parts = fragments(topicFrame, 3)
        assertNull(assembler.accept(parts[0]))
        assertNull(assembler.accept(parts[1]))
        assertEquals(topicFrame, assembler.accept(parts[2]))
    }

    @Test
    fun `fragments assemble out of order and only once`() {
        val assembler = WireAssembler()
        val parts = fragments(topicFrame, 4)
        assertNull(assembler.accept(parts[2]))
        assertNull(assembler.accept(parts[0]))
        assertNull(assembler.accept(parts[3]))
        assertEquals(topicFrame, assembler.accept(parts[1]))
        // 拼完后状态清掉：重复送同一片不会得到第二份结果。
        assertNull(assembler.accept(parts[1]))
    }

    @Test
    fun `a wrong checksum is rejected and the assembly is dropped`() {
        val assembler = WireAssembler()
        val parts = fragments(topicFrame, 2)
        assertNull(assembler.accept(parts[0]))
        val tampered = parts[1].with("checksum" to jsonObj("algorithm" to "crc32", "value" to "00000000"))
        assertNull(assembler.accept(tampered))
        // 校验失败后这一帧已被丢弃：再送最后一片不会拼出结果。
        assertNull(assembler.accept(parts[1]))
    }

    @Test
    fun `a wrong length is rejected`() {
        val assembler = WireAssembler()
        val parts = fragments(topicFrame, 2)
        val lied = parts[1].with("logicalBytes" to 999_999)
        assertNull(assembler.accept(parts[0]))
        assertNull(assembler.accept(lied))
    }

    @Test
    fun `malformed fragments are rejected without touching other assemblies`() {
        val assembler = WireAssembler()
        val good = fragments(topicFrame, 2, logicalId = "good")
        assertNull(assembler.accept(good[0]))
        val bad = good[1].with("dataBase64" to "%%%not-base64%%%", "logicalFrameId" to "bad")
        assertNull(assembler.accept(bad))
        assertNull(assembler.accept(good[1].with("fragmentCount" to 5000, "logicalFrameId" to "too-many")))
        assertNull(assembler.accept(good[1].with("fragmentIndex" to 7, "logicalFrameId" to "bad-index")))
        assertEquals(topicFrame, assembler.accept(good[1]))
    }

    @Test
    fun `frames of different subscriptions never mix`() {
        val assembler = WireAssembler()
        val a = fragments(topicFrame, 2, logicalId = "shared-id", subscription = "sub-a")
        val b = fragments(topicFrame, 2, logicalId = "shared-id", subscription = "sub-b")
        assertNull(assembler.accept(a[0]))
        assertNull(assembler.accept(b[0]))
        assertEquals(topicFrame, assembler.accept(b[1]))
        assertEquals(topicFrame, assembler.accept(a[1]))
    }

    @Test
    fun `reset forgets half received frames`() {
        val assembler = WireAssembler()
        val parts = fragments(topicFrame, 2)
        assertNull(assembler.accept(parts[0]))
        assembler.reset()
        assertNull(assembler.accept(parts[1]))
    }

    @Test
    fun `big frames survive a real round trip`() {
        // 接近单帧上限的内容：超过 1 MiB 的帧才会被服务端拆片，这里确认多片拼装后字节完全一致。
        val big = topicFrame.with("payload" to jsonObj("kind" to "snapshot", "snapshot" to jsonObj("text" to "中文😀".repeat(110_000))))
        assertTrue(big.toString().toByteArray().size > 1 shl 20)
        val assembler = WireAssembler()
        val parts = fragments(big, 5)
        var result: JsonObject? = null
        for (part in parts) result = assembler.accept(part) ?: result
        assertEquals(big, result)
    }
}
