package com.tangzhuo.zcode.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * 给引擎的密码箱桥（协议 / 参数上限 / 限流 / 输错退避 / 不返回密码）的单测。
 * 直接喂一行 JSON 给 [VaultBridge.handleLine]，不依赖安卓套接字。
 */
class VaultBridgeTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val pin = "123456"
    private val keyBytes = ByteArray(32) { (0x41 + it).toByte() }
    private val key = RawVaultDeviceKey(keyBytes)
    private val kdf = VaultKdf(alg = "pbkdf2-sha256", iterations = 1000, dkLen = 32)
    private val id = "0123456789abcdef0123456789abcdef"
    private var clock = 1_700_000_000_000L
    private val prompts = mutableListOf<VaultPromptRequest>()
    private var answer: suspend (VaultPromptRequest) -> VaultPinOutcome = { VaultPinOutcome.Entered(pin) }

    @Before
    fun setUp() {
        clock = 1_700_000_000_000L
        prompts.clear()
        answer = { VaultPinOutcome.Entered(pin) }
    }

    private fun createStore(name: String = "vault"): VaultStore {
        val store = VaultStore(File(File(temporary.root, name), "vault.json"))
        store.create(pin, key, kdf, clock)
        return store
    }

    private fun bridgeOn(
        store: VaultStore,
        deviceKey: VaultDeviceKey = key,
        maxEntries: Int = VaultBridge.MAX_ENTRIES,
    ): VaultBridge = VaultBridge(
        store = store,
        deviceKey = deviceKey,
        prompt = { request ->
            prompts += request
            answer(request)
        },
        clock = { clock },
        maxEntries = maxEntries,
    )

    private fun req(op: String, vararg fields: Pair<String, Any?>): String = buildJsonObject {
        put("id", id)
        put("op", op)
        for ((name, value) in fields) {
            when (value) {
                null -> put(name, JsonNull)
                is String -> put(name, value)
                is Boolean -> put(name, value)
                is Int -> put(name, value)
                is Long -> put(name, value)
                else -> put(name, value.toString())
            }
        }
    }.toString()

    private fun parse(reply: String): JsonObject = Json.parseToJsonElement(reply) as JsonObject

    private fun string(obj: JsonObject, name: String): String = (obj.getValue(name) as JsonPrimitive).content

    private fun okId(reply: String): JsonObject {
        val obj = parse(reply)
        assertTrue("应当成功：$reply", (obj.getValue("ok") as JsonPrimitive).content == "true")
        assertEquals(id, string(obj, "id"))
        return obj.getValue("result") as JsonObject
    }

    private fun errorName(reply: String): String {
        val obj = parse(reply)
        assertEquals("应当失败：$reply", "false", (obj.getValue("ok") as JsonPrimitive).content)
        val error = string(obj, "error")
        val message = string(obj, "message")
        assertTrue("message 要是中文：$reply", message.any { it.code in 0x4e00..0x9fff })
        if (error != "locked_out") assertFalse("只有 locked_out 才带 retryAfterSeconds：$reply", obj.containsKey("retryAfterSeconds"))
        return error
    }

    private fun advance(ms: Long = 10_000L) {
        clock += ms
    }

    private suspend fun call(bridge: VaultBridge, line: String): String = bridge.handleLine(line)

    @Test
    fun `validation rejects bad requests without popping the dialog`() = runBlocking {
        val bridge = bridgeOn(createStore())
        val badLines = listOf(
            "not json",
            """{"id":"short","op":"list"}""",
            """{"id":"$id","op":"nope"}""",
            req("save", "name" to "x"),
            req("save", "secret" to "s"),
            req("save", "name" to "   ", "secret" to "s"),
            req("save", "name" to "a".repeat(65), "secret" to "s"),
            req("save", "name" to "a", "secret" to "s".repeat(4097)),
            req("save", "name" to "a", "secret" to "s", "kind" to "k".repeat(257)),
            req("save", "name" to "a", "secret" to "s", "username" to "k".repeat(257)),
            req("save", "name" to "a", "secret" to "s", "url" to "k".repeat(257)),
            req("save", "name" to "a", "secret" to "s", "notes" to "k".repeat(257)),
            req("save", "name" to 5, "secret" to "s"),
            req("save", "name" to "a", "secret" to null),
            req("save", "name" to "a", "secret" to "s", "kind" to 7),
            req("delete", "name" to ""),
            req("delete", "name" to "a".repeat(65)),
            req("delete"),
        )
        for (line in badLines) {
            val reply = call(bridge, line)
            assertEquals("应当拒绝：$line -> $reply", "invalid", errorName(reply))
            if (line == "not json" || line.contains("\"short\"")) assertEquals("", string(parse(reply), "id"))
            else assertEquals(id, string(parse(reply), "id"))
        }
        assertTrue("参数不对时不该弹输入窗", prompts.isEmpty())

        // 边界值（64 / 4096 / 256）是允许的。
        val saved = call(
            bridge,
            req(
                "save",
                "name" to "名".repeat(64),
                "secret" to "s".repeat(4096),
                "kind" to "k".repeat(256),
                "username" to "u".repeat(256),
                "url" to "l".repeat(256),
                "notes" to "n".repeat(256),
            ),
        )
        assertEquals(64, string(okId(saved), "name").length)
        assertEquals(1, prompts.size)
    }

    @Test
    fun `list and save responses only return metadata and never the password`() = runBlocking {
        val bridge = bridgeOn(createStore())
        val secretA = "SECRET-UNIQUE-AAAA-密码"
        val secretB = "SECRET-UNIQUE-BBBB-密码"
        val savedA = call(
            bridge,
            req(
                "save",
                "name" to "NAS 登录",
                "secret" to secretA,
                "kind" to "password",
                "username" to "admin",
                "url" to "https://nas.local",
                "notes" to "内网",
            ),
        )
        assertFalse(savedA.contains(secretA))
        // 固定的 32 位 id 里正好含有 "123456" 这几个字，所以查密码时先把回显的 id 去掉再看。
        assertFalse(savedA.replace(id, "").contains(pin))
        val resultA = okId(savedA)
        assertEquals(setOf("entryId", "name", "overwrote"), resultA.keys)
        assertEquals("NAS 登录", string(resultA, "name"))
        assertEquals("false", (resultA.getValue("overwrote") as JsonPrimitive).content)
        val entryIdA = string(resultA, "entryId")
        assertEquals(32, entryIdA.length)
        advance()

        val savedB = call(bridge, req("save", "name" to "GitHub 令牌", "secret" to secretB, "username" to "octo"))
        assertFalse(savedB.contains(secretB))
        val entryIdB = string(okId(savedB), "entryId")
        assertFalse(entryIdA == entryIdB)
        advance()

        val listReply = call(bridge, req("list", "approved" to true))
        // 模型自己带 approved 也没用：每个请求都要真用户输密码（prompt 次数继续增加）。
        assertEquals(3, prompts.size)
        assertFalse(listReply.contains(secretA))
        assertFalse(listReply.contains(secretB))
        assertFalse(listReply.contains("https://nas.local"))
        assertFalse(listReply.contains("内网"))
        assertFalse(listReply.replace(id, "").contains(pin))
        val entries = okId(listReply).getValue("entries") as kotlinx.serialization.json.JsonArray
        assertEquals(2, entries.size)
        for (entry in entries) {
            val obj = entry as JsonObject
            assertEquals(setOf("entryId", "name", "kind", "username"), obj.keys)
        }
        val first = entries[0] as JsonObject
        assertEquals(entryIdA, string(first, "entryId"))
        assertEquals("NAS 登录", string(first, "name"))
        assertEquals("password", string(first, "kind"))
        assertEquals("admin", string(first, "username"))

        // 每个请求都弹一次输入窗，且窗里只有操作和名字（不含密码 / 备注）。
        assertEquals(listOf("save", "save", "list"), prompts.map { it.op })
        assertEquals("NAS 登录", prompts[0].name)
    }

    @Test
    fun `save overwrites same name case-insensitively and reports overwrote`() = runBlocking {
        val store = createStore()
        val bridge = bridgeOn(store)
        val first = okId(call(bridge, req("save", "name" to "NAS 登录", "secret" to "old-secret")))
        val firstId = string(first, "entryId")
        advance()
        val second = okId(call(bridge, req("save", "name" to "  nas 登录 ", "secret" to "new-secret")))
        assertEquals("true", (second.getValue("overwrote") as JsonPrimitive).content)
        assertEquals(firstId, string(second, "entryId"))
        assertEquals("nas 登录", string(second, "name"))
        advance()
        val list = okId(call(bridge, req("list")))
        assertEquals(1, (list.getValue("entries") as kotlinx.serialization.json.JsonArray).size)
        val session = store.unlockWithPin(pin, key, clock)
        assertEquals("new-secret", session.reveal(firstId))
        session.close()
    }

    @Test
    fun `delete needs the exact name (case-insensitive) and fails cleanly when missing`() = runBlocking {
        val bridge = bridgeOn(createStore())
        call(bridge, req("save", "name" to "NAS 登录", "secret" to "s"))
        advance()
        val missing = call(bridge, req("delete", "name" to "没有这个"))
        assertEquals("invalid", errorName(missing))
        advance()
        val deleted = okId(call(bridge, req("delete", "name" to "nas 登录")))
        assertEquals(setOf("deleted"), deleted.keys)
        assertEquals("true", (deleted.getValue("deleted") as JsonPrimitive).content)
        advance()
        val list = okId(call(bridge, req("list")))
        assertTrue((list.getValue("entries") as kotlinx.serialization.json.JsonArray).isEmpty())
    }

    @Test
    fun `cancel returns user_cancelled and stores nothing`() = runBlocking {
        val store = createStore()
        val bridge = bridgeOn(store)
        answer = { VaultPinOutcome.Cancelled }
        val reply = call(bridge, req("save", "name" to "A", "secret" to "s"))
        assertEquals("user_cancelled", errorName(reply))
        assertEquals(1, prompts.size)
        advance()
        answer = { VaultPinOutcome.Entered(pin) }
        val session = store.unlockWithPin(pin, key, clock)
        assertTrue(session.list().isEmpty())
        session.close()
    }

    @Test
    fun `wrong pin counts five attempts then locks out and remembers the wait without prompting`() = runBlocking {
        val store = createStore()
        val bridge = bridgeOn(store)
        answer = { VaultPinOutcome.Entered("000000") }
        // 前 4 次：wrong_pin，不带 retryAfterSeconds。
        for (attempt in 1..4) {
            val reply = call(bridge, req("list"))
            assertEquals("wrong_pin", errorName(reply))
            assertFalse(parse(reply).containsKey("retryAfterSeconds"))
            advance()
        }
        // 第 5 次：locked_out，30 秒。
        val fifth = call(bridge, req("list"))
        val fifthJson = parse(fifth)
        assertEquals("locked_out", errorName(fifth))
        assertEquals("30", (fifthJson.getValue("retryAfterSeconds") as JsonPrimitive).content)
        assertEquals(5, prompts.size)
        val lockedUntil = clock + 30_000L

        // 等待期间：不再弹输入窗（模型拿不到窗口），直接 locked_out，剩余秒数递减。
        answer = { VaultPinOutcome.Entered(pin) }
        val during = call(bridge, req("list"))
        assertEquals("locked_out", errorName(during))
        assertEquals("30", (parse(during).getValue("retryAfterSeconds") as JsonPrimitive).content)
        assertEquals(5, prompts.size)
        advance(10_000)
        val later = call(bridge, req("list"))
        assertEquals("locked_out", errorName(later))
        assertEquals("20", (parse(later).getValue("retryAfterSeconds") as JsonPrimitive).content)
        assertEquals(5, prompts.size)

        // 重启（新 bridge、同一份箱子文件）也还锁着。
        val restarted = bridgeOn(store)
        val stillLocked = call(restarted, req("list"))
        assertEquals("locked_out", errorName(stillLocked))
        assertEquals(5, prompts.size)

        // 等够之后输对密码才放行。
        clock = lockedUntil
        advance(1)
        val opened = call(restarted, req("list"))
        okId(opened)
        assertEquals(6, prompts.size)
        val status = store.lockoutStatus(key, clock)
        assertEquals(0, status.failures)
        assertEquals(0L, status.retryAfterSeconds)
    }

    @Test
    fun `at least ten seconds between requests`() = runBlocking {
        val bridge = bridgeOn(createStore())
        okId(call(bridge, req("list")))
        assertEquals(1, prompts.size)
        assertEquals("rate_limited", errorName(call(bridge, req("list"))))
        advance(9_999)
        assertEquals("rate_limited", errorName(call(bridge, req("list"))))
        assertEquals(1, prompts.size)
        advance(1)
        okId(call(bridge, req("list")))
        assertEquals(2, prompts.size)
    }

    @Test
    fun `only one request at a time`() = runBlocking {
        val bridge = bridgeOn(createStore())
        val enteredPrompt = CompletableDeferred<Unit>()
        val release = CompletableDeferred<VaultPinOutcome>()
        answer = {
            enteredPrompt.complete(Unit)
            release.await()
        }
        val first = async(start = CoroutineStart.UNDISPATCHED) { bridge.handleLine(req("list")) }
        enteredPrompt.await()
        val second = bridge.handleLine(req("list"))
        assertEquals("rate_limited", errorName(second))
        release.complete(VaultPinOutcome.Entered(pin))
        okId(first.await())
        assertEquals(1, prompts.size)
    }

    @Test
    fun `entry limit and required constants match the spec`() = runBlocking {
        assertEquals(64, VaultBridge.MAX_NAME_CHARS)
        assertEquals(4096, VaultBridge.MAX_SECRET_CHARS)
        assertEquals(256, VaultBridge.MAX_FIELD_CHARS)
        assertEquals(500, VaultBridge.MAX_ENTRIES)
        assertEquals(10_000L, VaultBridge.MIN_INTERVAL_MS)
        assertEquals("zcode_vault", VaultBridge.SOCKET_NAME)

        val bridge = bridgeOn(createStore(), maxEntries = 2)
        okId(call(bridge, req("save", "name" to "A", "secret" to "s")))
        advance()
        okId(call(bridge, req("save", "name" to "B", "secret" to "s")))
        advance()
        // 已经有 2 条：新增第 3 条不行（弹窗问过之后才发现满，返回 invalid）。
        val full = call(bridge, req("save", "name" to "C", "secret" to "s"))
        assertEquals("invalid", errorName(full))
        assertEquals(3, prompts.size)
        advance()
        // 覆盖已有的同名条目可以（不增加条数）。
        val overwrite = okId(call(bridge, req("save", "name" to "a", "secret" to "s2")))
        assertEquals("true", (overwrite.getValue("overwrote") as JsonPrimitive).content)
    }

    @Test
    fun `not enabled and missing or mismatched device key are reported without prompting`() = runBlocking {
        val empty = VaultStore(File(File(temporary.root, "empty"), "vault.json"))
        val bridge = bridgeOn(empty)
        assertEquals("not_enabled", errorName(call(bridge, req("list"))))
        assertTrue(prompts.isEmpty())

        val store = createStore("mismatch")
        val before = store.file.readBytes()
        class MissingKey : VaultDeviceKey {
            override fun ensureForCreate() = Unit
            override fun wrap(plaintext: ByteArray, aad: String): VaultBox = throw VaultDeviceKeyMissing()
            override fun unwrap(box: VaultBox, aad: String): ByteArray = throw VaultDeviceKeyMissing()
        }
        val missing = bridgeOn(store, MissingKey())
        assertEquals("internal", errorName(call(missing, req("list"))))
        assertTrue(prompts.isEmpty())
        assertTrue(before.contentEquals(store.file.readBytes()))

        val wrong = bridgeOn(store, RawVaultDeviceKey(ByteArray(32) { 0x77 }))
        val wrongReply = call(wrong, req("list"))
        assertEquals("internal", errorName(wrongReply))
        assertTrue(parse(wrongReply).getValue("message").let { (it as JsonPrimitive).content.contains("设备钥匙") })
        assertTrue(prompts.isEmpty())
        assertTrue(
            "设备钥匙不对时箱子文件不应被改写",
            before.contentEquals(store.file.readBytes()),
        )
    }

    @Test
    fun `process check accepts only this app's engine process`() {
        assertTrue(VaultBridgeServer.engineProcessMatches("com.tangzhuo.zcode.android:engine", "com.tangzhuo.zcode.android:engine"))
        assertFalse(VaultBridgeServer.engineProcessMatches("com.tangzhuo.zcode.android", "com.tangzhuo.zcode.android:engine"))
        assertFalse(VaultBridgeServer.engineProcessMatches("com.tangzhuo.zcode.android:media", "com.tangzhuo.zcode.android:engine"))
        assertFalse(VaultBridgeServer.engineProcessMatches("com.other.app:engine", "com.tangzhuo.zcode.android:engine"))
        assertFalse(VaultBridgeServer.engineProcessMatches(null, "com.tangzhuo.zcode.android:engine"))
        assertFalse(VaultBridgeServer.engineProcessMatches("", "com.tangzhuo.zcode.android:engine"))
    }
}
