package com.tangzhuo.zcode.rpc

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.Base64

/**
 * RpcCodec 与官方 `@zcode/rpc` 逐字节兼容的验证。
 *
 * `OFFICIAL` 里的参考字节不是手写的：用官方的 `serialize()`（`packages/rpc/src/serialization.ts`）对同样的值
 * 序列化得到，生成脚本留在 `tools/rpc-vectors.mts`。两边各编一遍、再互解一遍。
 */
class RpcCodecTest {
    private fun hex(text: String) = ByteArray(text.length / 2) { text.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    private val errorBody = Json.parseToJsonElement(
        """{"name":"Error","message":"boom \"quoted\" \\ back","code":"X_1","data":{"detail":[1,2]}}""",
    )

    private val callArgs = Json.parseToJsonElement(
        """{"workspacePath":"/a/b","n":-5,"big":9007199254740991,"flag":true,"nil":null,"list":[1,"x",false]}""",
    )
    private val listenArg = Json.parseToJsonElement("""{"workspacePath":"/data/user/0/com.tangzhuo.zcode/files/home"}""")
    private val eventBody = Json.parseToJsonElement("""{"topic":"conversation/sess_1","text":"中文😀 emoji","nested":{"a":[1,2,{"b":null}]}}""")

    /**
     * 名称 → (头部值, 正文值)。正文的三种形态都在这里：
     *  - 调用（100）：参数是数组，哪怕只有一个参数也要包一层；
     *  - 事件订阅（102）的单个参数、事件触发（204）与应答（202）的载荷：直接是值本身；
     *  - 没有内容：未定义。
     */
    private fun vectors(): List<Triple<String, List<Any?>, Any?>> = listOf(
        Triple("request", listOf(100, 1, "zcode-agent", "helloConversationV4"), null),
        Triple("requestWithArgs", listOf(100, Int.MAX_VALUE, "zcode-agent", "sendConversationCommandV4"), listOf(callArgs)),
        Triple("listen", listOf(102, 300, "zcode-agent", "onDynamicConversationFrame"), listenArg),
        Triple("eventFire", listOf(204, 300), eventBody),
        Triple("promiseError", listOf(202, 1), errorBody),
        Triple("dispose", listOf(103, 7), null),
        Triple("largeInt", listOf(6, 123456789), null),
        Triple("negativeInt", listOf(6, -1), null),
        Triple("vqlMulti", listOf(6, 16384), null),
    )

    private fun official(name: String) = when (name) {
        "request" -> "040406640601010b7a636f64652d6167656e74011368656c6c6f436f6e766572736174696f6e563400"
        "requestWithArgs" -> "0404066406ffffffff07010b7a636f64652d6167656e74011973656e64436f6e766572736174696f6e436f6d6d616e645634040105627b22776f726b737061636550617468223a222f612f62222c226e223a2d352c22626967223a393030373139393235343734303939312c22666c6167223a747275652c226e696c223a6e756c6c2c226c697374223a5b312c2278222c66616c73655d7d"
        "listen" -> "0404066606ac02010b7a636f64652d6167656e74011a6f6e44796e616d6963436f6e766572736174696f6e4672616d65053e7b22776f726b737061636550617468223a222f646174612f757365722f302f636f6d2e74616e677a68756f2e7a636f64652f66696c65732f686f6d65227d"
        "eventFire" -> "040206cc0106ac0205597b22746f706963223a22636f6e766572736174696f6e2f736573735f31222c2274657874223a22e4b8ade69687f09f988020656d6f6a69222c226e6573746564223a7b2261223a5b312c322c7b2262223a6e756c6c7d5d7d7d"
        "promiseError" -> "040206ca01060105597b226e616d65223a224572726f72222c226d657373616765223a22626f6f6d205c2271756f7465645c22205c5c206261636b222c22636f6465223a22585f31222c2264617461223a7b2264657461696c223a5b312c325d7d7d"
        "dispose" -> "04020667060700"
        "largeInt" -> "0402060606959aef3a00"
        "negativeInt" -> "0402060606ffffffff0f00"
        "vqlMulti" -> "040206060680800100"
        else -> error("no official vector named $name")
    }

    private fun encode(header: List<Any?>, body: Any?) = RpcCodec.encode(header) + RpcCodec.encode(body)

    @Test
    fun `encodes the same bytes as the official serializer`() {
        for ((name, header, body) in vectors()) {
            assertArrayEquals(name, hex(official(name)), encode(header, body))
        }
    }

    @Test
    fun `decodes the official bytes back to the same values`() {
        for ((name, header, body) in vectors()) {
            val values = RpcCodec.decodeAll(hex(official(name)))
            assertEquals(name, header, values[0])
            assertEquals(name, body ?: JsonNull, RpcCodec.toJson(values[1]))
        }
    }

    @Test
    fun `call arguments are wrapped in an array but event arguments are not`() {
        // channel.call(method, arg)：正文是参数数组，里面一个对象。
        val call = RpcCodec.decodeAll(hex(official("requestWithArgs")))
        assertEquals(listOf(callArgs), call[1])
        // channel.listen(event, arg)：正文就是这个参数本身。
        val listen = RpcCodec.decodeAll(hex(official("listen")))
        assertEquals(listenArg, listen[1])
    }

    @Test
    fun `binary values survive a round trip`() {
        val bytes = byteArrayOf(0, 1, 2, -1, -128, 127)
        val decoded = RpcCodec.decodeAll(RpcCodec.encode(listOf(201, 5, bytes)))
        val list = decoded[0] as List<*>
        assertArrayEquals(bytes, list[2] as ByteArray)
        val asJson = RpcCodec.toJson(decoded[0]) as JsonArray
        assertEquals(
            JsonObject(mapOf("\$bytes" to JsonPrimitive(Base64.getEncoder().encodeToString(bytes)))),
            asJson[2],
        )
        assertArrayEquals(bytes, with(RpcCodec) { asJson[2].bytesOrNull() })
    }

    @Test
    fun `truncated or malformed input is rejected`() {
        val full = hex(official("requestWithArgs"))
        // 少一个字节：长度前缀声明的长度超过实际数据。
        try {
            RpcCodec.decodeAll(full.copyOf(full.size - 1))
            fail("expected a protocol exception")
        } catch (expected: RpcProtocolException) {
        }
        // 未知类型标签 7。
        try {
            RpcCodec.decodeAll(byteArrayOf(7, 0))
            fail("expected a protocol exception")
        } catch (expected: RpcProtocolException) {
        }
        // 变长整数超过 5 个字节。
        try {
            RpcCodec.decodeAll(byteArrayOf(6, 0x80.toByte(), 0x80.toByte(), 0x80.toByte(), 0x80.toByte(), 0x80.toByte(), 0x01))
            fail("expected a protocol exception")
        } catch (expected: RpcProtocolException) {
        }
    }

    @Test
    fun `a message carries exactly one header and one body`() {
        val message = encode(listOf(100, 9, "s", "m"), "x")
        assertEquals(2, RpcCodec.decodeAll(message).size)
        assertTrue(RpcCodec.decodeAll(message)[1] is String)
    }
}
