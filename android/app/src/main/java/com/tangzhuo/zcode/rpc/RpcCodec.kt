package com.tangzhuo.zcode.rpc

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import java.io.ByteArrayOutputStream
import java.util.Base64

/**
 * ZCode 的 `@zcode/rpc` 二进制序列化，与 `packages/rpc/src/serialization.ts` 逐字节兼容。
 *
 * 格式：`[1 字节类型标签] [变长整数长度（需要时）] [数据]`
 * 标签：0 未定义、1 字符串、2 / 3 二进制、4 数组（长度 + 各元素）、5 JSON 文本、6 整数（变长整数）。
 */
internal object RpcCodec {
    private const val UNDEFINED = 0
    private const val STRING = 1
    private const val BUFFER = 2
    private const val VSBUFFER = 3
    private const val ARRAY = 4
    private const val OBJECT = 5
    private const val INT = 6

    /** 二进制值转成 JSON 时的包装标记，用来和普通字符串区分。 */
    private const val BYTES_KEY = "\$bytes"

    private val json = Json

    /** 值的类型：null、String、Int、ByteArray、JsonElement，或这些值组成的 List。 */
    fun encode(value: Any?): ByteArray {
        val out = ByteArrayOutputStream()
        write(out, value)
        return out.toByteArray()
    }

    private fun write(out: ByteArrayOutputStream, value: Any?) {
        when (value) {
            null -> out.write(UNDEFINED)
            is String -> {
                val bytes = value.toByteArray(Charsets.UTF_8)
                out.write(STRING)
                writeVql(out, bytes.size)
                out.write(bytes)
            }
            is Int -> {
                out.write(INT)
                writeVql(out, value)
            }
            is ByteArray -> {
                out.write(BUFFER)
                writeVql(out, value.size)
                out.write(value)
            }
            is JsonElement -> {
                val bytes = value.toString().toByteArray(Charsets.UTF_8)
                out.write(OBJECT)
                writeVql(out, bytes.size)
                out.write(bytes)
            }
            is List<*> -> {
                out.write(ARRAY)
                writeVql(out, value.size)
                value.forEach { write(out, it) }
            }
            is Boolean -> write(out, JsonPrimitive(value))
            is Long -> if (value in Int.MIN_VALUE..Int.MAX_VALUE) write(out, value.toInt()) else write(out, JsonPrimitive(value))
            is Double -> write(out, JsonPrimitive(value))
            else -> throw IllegalArgumentException("cannot serialize ${value::class.java.name}")
        }
    }

    /** 变长整数：每字节 7 位，最高位表示后面还有。负数按 32 位补码编成 5 个字节，和 JS 的 `>>>` 行为一致。 */
    private fun writeVql(out: ByteArrayOutputStream, value: Int) {
        if (value == 0) {
            out.write(0)
            return
        }
        var rest = value
        while (rest != 0) {
            var byte = rest and 0x7F
            rest = rest ushr 7
            if (rest != 0) byte = byte or 0x80
            out.write(byte)
        }
    }

    /** 解码一条消息里的全部值（消息 = 头部值 + 正文值）。 */
    fun decodeAll(data: ByteArray): List<Any?> {
        val reader = Reader(data)
        val values = ArrayList<Any?>(2)
        while (!reader.exhausted) values += reader.read()
        return values
    }

    private class Reader(private val data: ByteArray) {
        private var pos = 0

        val exhausted: Boolean get() = pos >= data.size

        fun read(): Any? {
            val type = u8()
            return when (type) {
                UNDEFINED -> null
                STRING -> String(bytes(), Charsets.UTF_8)
                BUFFER, VSBUFFER -> bytes()
                ARRAY -> List(readVql()) { read() }
                OBJECT -> json.parseToJsonElement(String(bytes(), Charsets.UTF_8))
                INT -> readVql()
                else -> throw RpcProtocolException("unknown value type $type")
            }
        }

        private fun u8(): Int {
            if (pos >= data.size) throw RpcProtocolException("unexpected end of message")
            return data[pos++].toInt() and 0xFF
        }

        private fun readVql(): Int {
            var value = 0
            var shift = 0
            while (true) {
                val byte = u8()
                value = value or ((byte and 0x7F) shl shift)
                if (byte and 0x80 == 0) return value
                shift += 7
                if (shift > 28) throw RpcProtocolException("malformed variable-length integer")
            }
        }

        private fun bytes(): ByteArray {
            val length = readVql()
            if (length < 0 || pos + length > data.size) throw RpcProtocolException("truncated value")
            return data.copyOfRange(pos, pos + length).also { pos += length }
        }
    }

    /** 把解码出来的值转成 JSON，交给上层按 JsonElement 处理。 */
    fun toJson(value: Any?): JsonElement = when (value) {
        null -> JsonNull
        is JsonElement -> value
        is String -> JsonPrimitive(value)
        is Int -> JsonPrimitive(value)
        is ByteArray -> JsonObject(mapOf(BYTES_KEY to JsonPrimitive(Base64.getEncoder().encodeToString(value))))
        is List<*> -> JsonArray(value.map { toJson(it) })
        else -> throw IllegalArgumentException("unexpected decoded value ${value::class.java.name}")
    }

    fun JsonElement.bytesOrNull(): ByteArray? =
        (this as? JsonObject)?.get(BYTES_KEY)?.let { (it as? JsonPrimitive)?.contentOrNull }?.let { Base64.getDecoder().decode(it) }

    fun JsonElement.stringOrNull(): String? = (this as? JsonPrimitive)?.contentOrNull

    fun JsonElement.intOrNull(): Int? = (this as? JsonPrimitive)?.contentOrNull?.toIntOrNull()

    fun JsonElement.longOrNull(): Long? = (this as? JsonPrimitive)?.contentOrNull?.toLongOrNull()

    fun JsonElement.boolOrNull(): Boolean? = (this as? JsonPrimitive)?.booleanOrNull

    fun JsonElement.objOrNull(): JsonObject? = this as? JsonObject

    fun JsonElement.arrayOrNull(): JsonArray? = this as? JsonArray
}

class RpcProtocolException(message: String) : RuntimeException(message)
