package com.tangzhuo.zcode.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions

/**
 * 密码箱核心的 Kotlin 实现对照 Mac 上参考实现的测试向量（`~/Desktop/密码箱/数据/test-vectors.json`）逐字节验证，
 * 外加箱子文件、设备钥匙槽、每条 DEK、HMAC、原子写、输错退避（记在箱子里）的测试。
 */
class VaultStoreTest {
    @get:Rule
    val temporary = TemporaryFolder()

    // ── 测试向量（固定输入 → 确定的输出）────────────────────────────────────

    private val password = "测试主密码"
    private val fileSaltHex = "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20"
    private val vmkHex = "2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40"
    private val deviceKeyHex = "4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60"
    private val dekHex = "6162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f80"
    private val itemId = "00112233445566778899aabbccddeeff"
    private val createdAt = 1700000000000L
    private val payloadJson = """{"name":"NAS 登录","kind":"password","username":"admin","url":"https://nas.local","notes":"内网","level":"normal","secret":"nas-密码-!@#"}"""
    private val kekScryptHex = "b73a6300833213b814fdf644d6aa3118f29cf2541b1a0b404a31614be8d69750"
    private val kekPbkdf2Hex = "b5a3fb6c13c3c52ebc6c9eef58d6fa6a4388c553dde854da36cdfa5da88fb85c"
    private val wrapKeyHex = "7b5120b89a88f0cbc6a841655a8216c9eefe52929a665dd8b65a0e932fe9a456"
    private val macKeyHex = "b10ca39343672c507688581d88e532ddb46e719a10edb472f773c0c54b84f5e5"
    private val macBase64 = "4MJCFN2jkvJ/+p6qWe4QdKqI169OVPjIns800ja0Ppg="
    private val macInput = "zcode-vault\n1\n1700000000000\nQVFJREJBVUdCd2dKQ2dzTURRNFBFQkVTRXhRVkZoY1lHUm9iSEIwZUh5QT0=\nslot|device||kZKTlJWWl5iZmpuc|zU11GlsfCpBbffM5zqAGMZm0DUSZ05kxrnnO76bDIlY=|oANJ44DBBxseeDD72MjK3A==\nslot|password|{\"alg\":\"scrypt\",\"n\":1024,\"r\":8,\"p\":1,\"dkLen\":32}|gYKDhIWGh4iJiouM|zYGIxvy6XSZJcnD9qh+jdD2INXztqXelvzOsoY7RpfQ=|GeBPZOWi1ufW1uZNK1l3aQ==\nitem|00112233445566778899aabbccddeeff|1700000000000|1700000000000|oaKjpKWmp6ipqqus|sCN2GqMXowF5YfL/ONIhgH6YzU1O0v81io7w/iuur2M=|ffuUvbHYnmVlb3Gew91GHQ==|sbKztLW2t7i5uru8|aQ9IBamrB12KHTe1E0lHSiaYjZ4d+ffLDUY4+HvsfrATzK/OsmJ1hflq7w8VUrys9Anorz0q/434j18rMkf6C8aRT21FSVUkzJwnh2cVUX+9qyEr6ZQ7zL8q2i9D+UQWMPw+UnLprzBjZF8VmtmefK+8itStyQS2zguy+qUxpUGssH9Bpvbma+4MQTh2vZGl|lLRytV4JGNDGbBpaYr334A=="

    private val vaultFile = """{
  "format": "zcode-vault",
  "version": 1,
  "createdAt": 1700000000000,
  "kdf": {
    "alg": "scrypt",
    "n": 1024,
    "r": 8,
    "p": 1,
    "dkLen": 32
  },
  "fileSalt": "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=",
  "slots": {
    "password": {
      "iv": "gYKDhIWGh4iJiouM",
      "ct": "zYGIxvy6XSZJcnD9qh+jdD2INXztqXelvzOsoY7RpfQ=",
      "tag": "GeBPZOWi1ufW1uZNK1l3aQ==",
      "kdf": {
        "alg": "scrypt",
        "n": 1024,
        "r": 8,
        "p": 1,
        "dkLen": 32
      }
    },
    "device": {
      "iv": "kZKTlJWWl5iZmpuc",
      "ct": "zU11GlsfCpBbffM5zqAGMZm0DUSZ05kxrnnO76bDIlY=",
      "tag": "oANJ44DBBxseeDD72MjK3A=="
    }
  },
  "items": [
    {
      "id": "00112233445566778899aabbccddeeff",
      "createdAt": 1700000000000,
      "updatedAt": 1700000000000,
      "wrappedDek": {
        "iv": "oaKjpKWmp6ipqqus",
        "ct": "sCN2GqMXowF5YfL/ONIhgH6YzU1O0v81io7w/iuur2M=",
        "tag": "ffuUvbHYnmVlb3Gew91GHQ=="
      },
      "box": {
        "iv": "sbKztLW2t7i5uru8",
        "ct": "aQ9IBamrB12KHTe1E0lHSiaYjZ4d+ffLDUY4+HvsfrATzK/OsmJ1hflq7w8VUrys9Anorz0q/434j18rMkf6C8aRT21FSVUkzJwnh2cVUX+9qyEr6ZQ7zL8q2i9D+UQWMPw+UnLprzBjZF8VmtmefK+8itStyQS2zguy+qUxpUGssH9Bpvbma+4MQTh2vZGl",
        "tag": "lLRytV4JGNDGbBpaYr334A=="
      }
    }
  ],
  "mac": "4MJCFN2jkvJ/+p6qWe4QdKqI169OVPjIns800ja0Ppg="
}
"""

    private fun seq(start: Int, length: Int) = ByteArray(length) { ((start + it) and 0xff).toByte() }

    @Test
    fun `test vectors - KDF and subkeys match byte for byte`() {
        val salt = VaultCrypto.unhex(fileSaltHex)
        val vmk = VaultCrypto.unhex(vmkHex)
        val scryptKdf = VaultKdf(alg = "scrypt", n = 1024, r = 8, p = 1, dkLen = 32)
        val pbkdf2Kdf = VaultKdf(alg = "pbkdf2-sha256", iterations = 1000, dkLen = 32)
        assertEquals(kekScryptHex, VaultCrypto.hex(VaultCrypto.deriveKek(password, salt, scryptKdf)))
        assertEquals(kekPbkdf2Hex, VaultCrypto.hex(VaultCrypto.deriveKek(password, salt, pbkdf2Kdf)))
        val keys = VaultCrypto.subkeys(vmk, salt)
        assertEquals(wrapKeyHex, VaultCrypto.hex(keys.wrapKey))
        assertEquals(macKeyHex, VaultCrypto.hex(keys.macKey))
        assertEquals("zcode-vault/slot/password/v1", VaultCrypto.slotAad("password"))
        assertEquals("zcode-vault/slot/device/v1", VaultCrypto.slotAad("device"))
        assertEquals("zcode-vault/dek/$itemId/v1", VaultCrypto.dekAad(itemId))
        assertEquals("zcode-vault/item/$itemId/v1", VaultCrypto.itemAad(itemId))
        assertEquals(
            payloadJson,
            VaultCrypto.payloadJson(
                VaultItemPayload(
                    name = "NAS 登录", kind = "password", username = "admin",
                    url = "https://nas.local", notes = "内网", level = "normal", secret = "nas-密码-!@#",
                ),
            ),
        )
    }

    @Test
    fun `test vectors - the vault file opens and every expected value matches`() {
        val vault = VaultCrypto.parseVault(vaultFile)
        val vmk = VaultCrypto.unhex(vmkHex)
        val salt = VaultCrypto.unhex(fileSaltHex)
        val deviceKey = VaultCrypto.unhex(deviceKeyHex)
        val dek = VaultCrypto.unhex(dekHex)

        // 文件格式逐字节一致（再序列化出来的就是 vector 里的 vaultFile 原文）。
        assertEquals(vaultFile, VaultCrypto.serializeVault(vault))
        assertEquals(macInput, VaultCrypto.macInput(vault))
        assertEquals(macBase64, vault.mac)
        assertEquals(macBase64, VaultCrypto.sign(vault, vmk))
        VaultCrypto.verifyMac(vault, vmk)

        // 固定 IV 的 AES-256-GCM 密文 / tag 和参考实现逐字节一致。
        val scryptKdf = VaultKdf(alg = "scrypt", n = 1024, r = 8, p = 1, dkLen = 32)
        val kek = VaultCrypto.deriveKek(password, salt, scryptKdf)
        assertEquals(vault.slots.getValue("password").box, VaultCrypto.seal(kek, vmk, VaultCrypto.slotAad("password"), seq(0x81, 12)))
        assertEquals(vault.slots.getValue("device").box, VaultCrypto.seal(deviceKey, vmk, VaultCrypto.slotAad("device"), seq(0x91, 12)))
        val keys = VaultCrypto.subkeys(vmk, salt)
        val item = vault.items.single()
        assertEquals(item.wrappedDek, VaultCrypto.seal(keys.wrapKey, dek, VaultCrypto.dekAad(itemId), seq(0xa1, 12)))
        assertEquals(
            item.box,
            VaultCrypto.seal(dek, payloadJson.toByteArray(Charsets.UTF_8), VaultCrypto.itemAad(itemId), seq(0xb1, 12)),
        )

        // 用密码 / 设备钥匙都能打开，并读出 expect 里的值。
        val viaPassword = VaultCrypto.unlockWithPassword(vault, password)
        val viaDevice = VaultCrypto.unlockWithKey(vault, "device", deviceKey)
        assertTrue(viaPassword.contentEquals(vmk))
        assertTrue(viaDevice.contentEquals(vmk))
        val meta = VaultCrypto.listItems(vault, vmk).single()
        assertEquals("NAS 登录", meta.name)
        assertEquals("admin", meta.username)
        assertEquals("nas-密码-!@#", VaultCrypto.revealItem(vault, vmk, itemId))
        assertEquals(payloadJson, VaultCrypto.unseal(dek, item.box, VaultCrypto.itemAad(itemId)).toString(Charsets.UTF_8))

        // 密文被改 / 密钥不对 / AAD 不对都打不开。
        val moved = item.copy(box = item.box.copy(ct = item.box.ct.dropLast(1) + "A"))
        assertFailsWith(VaultAuthError::class.java) { VaultCrypto.unseal(dek, moved.box, VaultCrypto.itemAad(itemId)) }
        assertFailsWith(VaultAuthError::class.java) { VaultCrypto.unseal(dek, item.box, VaultCrypto.itemAad("other")) }
        assertFailsWith(VaultAuthError::class.java) { VaultCrypto.unlockWithPassword(vault, "错误密码") }
        assertFailsWith(VaultAuthError::class.java) { VaultCrypto.unlockWithKey(vault, "device", ByteArray(32)) }
    }

    // ── 建箱 / 存条目 / 原子写 / 锁着时 ─────────────────────────────────────

    private val kdf = VaultKdf(alg = "pbkdf2-sha256", iterations = 1000, dkLen = 32)
    private val keyBytes = seq(0x41, 32)

    private fun newStore(name: String = "vault"): VaultStore {
        val dir = File(temporary.root, name)
        return VaultStore(File(dir, "vault.json"))
    }

    @Test
    fun `create writes a 0600 file in a 0700 dir atomically with no plaintext inside`() {
        val store = newStore()
        val key = RawVaultDeviceKey(keyBytes)
        val now = 1_700_000_000_000L
        store.create("123456", key, kdf, now)
        val file = store.file
        val dir = file.parentFile!!
        assertTrue(file.isFile)
        assertEquals(PosixFilePermissions.fromString("rw-------"), Files.getPosixFilePermissions(file.toPath()))
        assertEquals(PosixFilePermissions.fromString("rwx------"), Files.getPosixFilePermissions(dir.toPath()))
        assertEquals(listOf("vault.json"), dir.list()!!.toList())

        // 存一条（中文名 / 密码 / 账号 / 备注都是唯一串，密文里不该出现任何明文）。
        val secret = "SECRET-UNIQUE-f3a9c2b7d1e4-密码"
        val session = store.unlockWithPin("123456", key, now)
        val saved = session.put(
            VaultPutInput(name = "NAS 登录", secret = secret, kind = "password", username = "admin-user-77", url = "https://nas.local", notes = "内网备注-88"),
            now = now + 1,
        )
        assertEquals(32, saved.meta.id.length)
        assertFalse(saved.overwrote)
        session.close()

        val text = file.readText(Charsets.UTF_8)
        for (plain in listOf("NAS 登录", secret, "admin-user-77", "https://nas.local", "内网备注-88", "123456")) {
            assertFalse("明文「$plain」出现在箱子文件里了", text.contains(plain))
        }
        assertEquals(listOf("vault.json"), dir.list()!!.toList())

        // 重新读（模拟重启）：密码 + 设备钥匙都在才开得了。
        val reopened = VaultStore(file)
        val session2 = reopened.unlockWithPin("123456", RawVaultDeviceKey(keyBytes), now + 2)
        val meta = session2.list().single()
        assertEquals("NAS 登录", meta.name)
        assertEquals("admin-user-77", meta.username)
        assertEquals(secret, session2.reveal(saved.meta.id))
        session2.close()
    }

    @Test
    fun `opening the vault does not rewrite the file`() {
        val store = newStore()
        val key = RawVaultDeviceKey(keyBytes)
        val now = 1_700_000_000_000L
        store.create("123456", key, kdf, now)
        val first = store.unlockWithPin("123456", key, now)
        first.put(VaultPutInput(name = "A", secret = "s1"), now = now + 1)
        first.close()
        val bytes = store.file.readBytes()

        val second = store.unlockWithPin("123456", key, now + 2)
        assertEquals("A", second.list().single().name)
        second.close()
        assertTrue("正常打开箱子不应改写文件", bytes.contentEquals(store.file.readBytes()))
    }

    @Test
    fun `item names are unique case-insensitively and update keeps id and createdAt`() {
        val store = newStore()
        val key = RawVaultDeviceKey(keyBytes)
        store.create("123456", key, kdf)
        val session = store.unlockWithPin("123456", key)
        val first = session.put(VaultPutInput(name = "NAS 登录", secret = "s1"), "create", 1000L)
        assertFailsWith(VaultError::class.java) {
            session.put(VaultPutInput(name = "  nas 登录 ", secret = "s2"), "create", 2000L)
        }
        val overwritten = session.put(VaultPutInput(name = "nas 登录", secret = "s2"), "upsert", 3000L)
        assertTrue(overwritten.overwrote)
        assertEquals(first.meta.id, overwritten.meta.id)
        assertEquals(1000L, overwritten.meta.createdAt)
        assertEquals(3000L, overwritten.meta.updatedAt)
        assertEquals("s2", session.reveal(first.meta.id))

        val second = session.put(VaultPutInput(name = "Other", secret = "s3"), "create", 4000L)
        assertFailsWith(VaultError::class.java) {
            session.update(second.meta.id, VaultPutInput(name = "NAS 登录", secret = "s4"), 5000L)
        }
        val updated = session.update(second.meta.id, VaultPutInput(name = "Other 2", secret = "s5"), 6000L)
        assertEquals(second.meta.id, updated.id)
        assertEquals(4000L, updated.createdAt)
        assertEquals("Other 2", updated.name)
        assertEquals("s5", session.reveal(second.meta.id))

        session.delete(first.meta.id)
        assertEquals(listOf("Other 2"), session.list().map { it.name })
        assertFailsWith(VaultError::class.java) { session.reveal(first.meta.id) }
        session.close()
    }

    @Test
    fun `each item gets its own random DEK and ciphertext`() {
        val store = newStore()
        val key = RawVaultDeviceKey(keyBytes)
        store.create("123456", key, kdf)
        val session = store.unlockWithPin("123456", key)
        session.put(VaultPutInput(name = "A", secret = "same-secret"), now = 1)
        session.put(VaultPutInput(name = "B", secret = "same-secret"), now = 2)
        session.close()
        val vault = store.readVault()
        assertEquals(2, vault.items.size)
        assertNotNull(vault.items[0].wrappedDek)
        assertNotEquals(vault.items[0].wrappedDek, vault.items[1].wrappedDek)
        assertNotEquals(vault.items[0].box, vault.items[1].box)
        assertNotEquals(vault.items[0].box.ct, vault.items[1].box.ct)
        // 同样的密码内容，密文也不一样（每条一把钥匙 + 随机 IV）。
        assertNotEquals(vault.items[0].box.iv, vault.items[1].box.iv)
    }

    @Test
    fun `tampering with items or mac is detected on unlock`() {
        val store = newStore()
        val key = RawVaultDeviceKey(keyBytes)
        store.create("123456", key, kdf)
        val session = store.unlockWithPin("123456", key)
        session.put(VaultPutInput(name = "A", secret = "sa"), now = 1)
        session.put(VaultPutInput(name = "B", secret = "sb"), now = 2)
        session.close()
        val original = store.readVault()

        // 两条的密文互换：MAC 对不上，解锁发现。
        val swapped = original.copy(items = listOf(original.items[1].copy(box = original.items[0].box), original.items[0]))
        store.writeVault(swapped)
        assertFailsWith(VaultCorruptError::class.java) { store.unlockWithPin("123456", key).close() }

        // 删掉一条：MAC 对不上。
        store.writeVault(original.copy(items = original.items.drop(1)))
        assertFailsWith(VaultCorruptError::class.java) { store.unlockWithPin("123456", key).close() }

        // 改 MAC：对不上。
        store.writeVault(original.copy(mac = "AAAA"))
        assertFailsWith(VaultCorruptError::class.java) { store.unlockWithPin("123456", key).close() }
        // 直接按原样写回去（锁着时文件还可能被读出来，这里是测试用 writeVault 写回）。
        store.writeVault(original)
        val good = store.unlockWithPin("123456", key)
        assertEquals(2, good.list().size)
        good.close()
    }

    @Test
    fun `a missing device key does not rewrite the vault or count as a wrong pin`() {
        val store = newStore()
        val key = RawVaultDeviceKey(keyBytes)
        store.create("123456", key, kdf)
        val before = store.file.readBytes()
        class MissingKey : VaultDeviceKey {
            override fun ensureForCreate() = Unit
            override fun wrap(plaintext: ByteArray, aad: String): VaultBox = throw VaultDeviceKeyMissing()
            override fun unwrap(box: VaultBox, aad: String): ByteArray = throw VaultDeviceKeyMissing()
        }
        assertFailsWith(VaultDeviceKeyMissing::class.java) { store.unlockWithPin("123456", MissingKey()) }
        assertFailsWith(VaultDeviceKeyMissing::class.java) { store.lockoutStatus(MissingKey()) }
        assertTrue("设备钥匙丢了时箱子文件不应被改写", before.contentEquals(store.file.readBytes()))

        // 换一把钥匙（别的手机）：对不上，同样不改写、不算输错密码。
        val wrong = RawVaultDeviceKey(seq(0x77, 32))
        assertFailsWith(VaultDeviceKeyError::class.java) { store.unlockWithPin("123456", wrong) }
        assertTrue(before.contentEquals(store.file.readBytes()))
        val status = store.lockoutStatus(key)
        assertEquals(0, status.failures)
    }

    @Test
    fun `atomic write keeps the old target and leaves no temp file when the write fails`() {
        val dir = File(temporary.root, "atomic")
        dir.mkdirs()
        // 让目标位置是一个非空目录：写到临时文件后会改名失败，原来的目标原样不动、临时文件要清掉。
        val target = File(dir, "vault.json")
        target.mkdirs()
        File(target, "keep").writeText("old")
        VaultStore.ensurePrivateDir(dir)
        val failed = runCatching { VaultStore.atomicWrite(target, "new") }.isFailure
        assertTrue("目标写不进去时应当失败", failed)
        assertTrue(target.isDirectory)
        assertEquals("old", File(target, "keep").readText())
        assertEquals(listOf("vault.json"), dir.list()!!.toList())

        // 正常写：替换、0600、不留临时文件。
        target.deleteRecursively()
        VaultStore.atomicWrite(target, "new")
        assertEquals("new", target.readText())
        assertEquals(listOf("vault.json"), dir.list()!!.toList())
        assertEquals(PosixFilePermissions.fromString("rw-------"), Files.getPosixFilePermissions(target.toPath()))
    }

    // ── 输错退避（记在箱子里；重启不清零）────────────────────────────────────

    @Test
    fun `lockout waits grow from 30 seconds to one hour and persist across restarts`() {
        assertEquals(0L, VaultLockoutPolicy.waitSecondsFor(0))
        assertEquals(0L, VaultLockoutPolicy.waitSecondsFor(4))
        assertEquals(30L, VaultLockoutPolicy.waitSecondsFor(5))
        assertEquals(60L, VaultLockoutPolicy.waitSecondsFor(6))
        assertEquals(300L, VaultLockoutPolicy.waitSecondsFor(7))
        assertEquals(900L, VaultLockoutPolicy.waitSecondsFor(8))
        assertEquals(3600L, VaultLockoutPolicy.waitSecondsFor(9))
        assertEquals(3600L, VaultLockoutPolicy.waitSecondsFor(20))

        val store = newStore()
        val key = RawVaultDeviceKey(keyBytes)
        var clock = 1_700_000_000_000L
        store.create("123456", key, kdf, clock)

        // 前 4 次错：不等，次数累加。
        for (attempt in 1..4) {
            val error = runCatching { store.unlockWithPin("000000", key, clock) }.exceptionOrNull()
            assertTrue("第 $attempt 次应当是 WrongPin，实际 $error", error is VaultWrongPin)
            assertEquals(attempt, (error as VaultWrongPin).failures)
            clock += 1000
        }
        // 第 5 次错：等 30 秒。
        var error = runCatching { store.unlockWithPin("000000", key, clock) }.exceptionOrNull()
        assertTrue(error is VaultLockedOut)
        var locked = error as VaultLockedOut
        assertEquals(30L, locked.retryAfterSeconds)
        assertEquals(5, locked.failures)
        assertEquals(clock + 30_000L, locked.lockedUntilMs)
        var lockedUntil = locked.lockedUntilMs

        // 重启 App（新 VaultStore 实例）：计数和等待还在箱子里。
        val restarted = VaultStore(store.file)
        assertFalse(store.file.readText().contains(lockedUntil.toString()))
        val status = restarted.lockoutStatus(key, clock + 10_000L)
        assertEquals(5, status.failures)
        assertEquals(20L, status.retryAfterSeconds)
        // 等待期间就算输对密码也不让开，而且不会消耗次数。
        val during = runCatching { restarted.unlockWithPin("123456", key, clock + 10_000L) }.exceptionOrNull()
        assertTrue(during is VaultLockedOut)
        assertEquals(20L, (during as VaultLockedOut).retryAfterSeconds)

        // 之后越错等越久：6→1 分钟，7→5 分钟，8→15 分钟，9 及以后→最长 1 小时。
        var paused = restarted
        val expectedWaits = listOf(60L, 300L, 900L, 3600L, 3600L)
        for ((index, waitSeconds) in expectedWaits.withIndex()) {
            clock = lockedUntil + 1
            val failure = runCatching { paused.unlockWithPin("000000", key, clock) }.exceptionOrNull()
            assertTrue("第 ${index + 6} 次应当是 LockedOut，实际 $failure", failure is VaultLockedOut)
            locked = failure as VaultLockedOut
            assertEquals(waitSeconds, locked.retryAfterSeconds)
            assertEquals(index + 6, locked.failures)
            assertEquals(clock + waitSeconds * 1000L, locked.lockedUntilMs)
            lockedUntil = locked.lockedUntilMs
        }

        // 等够了、输对密码：清零计数（写进箱子，新实例读到也是 0）。
        clock = lockedUntil + 1
        val session = paused.unlockWithPin("123456", key, clock)
        assertEquals(0, session.list().size)
        session.close()
        val after = VaultStore(store.file).lockoutStatus(key, clock)
        assertEquals(0, after.failures)
        assertEquals(0L, after.retryAfterSeconds)
        // 再错一次从 1 开始重新算。
        val again = runCatching { VaultStore(store.file).unlockWithPin("000000", key, clock) }.exceptionOrNull()
        assertTrue(again is VaultWrongPin)
        assertEquals(1, (again as VaultWrongPin).failures)
    }

    @Test
    fun `a correct pin before the fifth failure clears the count`() {
        val store = newStore()
        val key = RawVaultDeviceKey(keyBytes)
        val clock = 1_700_000_000_000L
        store.create("123456", key, kdf, clock)
        repeat(3) { i ->
            val error = runCatching { store.unlockWithPin("000000", key, clock + i) }.exceptionOrNull()
            assertTrue(error is VaultWrongPin)
        }
        val session = store.unlockWithPin("123456", key, clock + 10)
        session.close()
        val status = store.lockoutStatus(key, clock + 11)
        assertEquals(0, status.failures)
        assertEquals(0L, status.retryAfterSeconds)
        // 文件里也不该有明文计数 / 时间戳。
        assertFalse(store.file.readText().contains("lockedUntil"))
    }

    private fun <T : Throwable> assertFailsWith(type: Class<T>, block: () -> Unit): T {
        try {
            block()
        } catch (error: Throwable) {
            if (type.isInstance(error)) return type.cast(error)
            fail("期望 ${type.simpleName}，实际 ${error.javaClass.simpleName}：${error.message}")
        }
        fail("期望抛出 ${type.simpleName}，但没有抛异常")
        throw AssertionError("unreachable")
    }
}
