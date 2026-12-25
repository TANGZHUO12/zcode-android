package com.tangzhuo.zcode.data

import android.content.Context
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * 密码箱的箱子核心（1.7.4）：密码槽（6 位数字密码 → 慢速派生）+ 设备槽（AndroidKeyStore AES-256-GCM）
 * 各包一份箱主密钥 VMK，**两把都要**才能开箱；每条一个随机 DEK，条目内容（名字 / 类别 / 账号 / 网址 / 备注 / 密码）
 * 整包用 DEK 加密；文件带整箱 HMAC。结构、AAD、派生参数和 Mac 上的参考实现
 * （`~/Desktop/密码箱/原型/vault-core.mjs`）逐字节一致，单测对照 `数据/test-vectors.json`。
 *
 * 规矩（和方案 5.1 / 5.3 一致）：
 *  - 文件 `files/vault/vault.json`：除随机 id、时间戳、槽位参数外没有明文，连条目名字都是密文；
 *  - 密码只为 6 位数字（固定），口令派生默认 PBKDF2-HMAC-SHA256（安卓自带），参数写在文件里，开箱时从文件读；
 *    同时支持读 scrypt 槽位（纯 Kotlin 实现，给测试向量和以后兼容用）；
 *  - 输错退避的次数和等待时间也记在箱子里，用设备钥匙加密封在 `lockout` 字段里（不进 HMAC，但只有本机设备钥匙
 *    能解开 / 伪造），重启 App 不清零；
 *  - 打开箱子不改写文件（只有输错 / 清零退避计数时才写）；写盘一律原子写（临时文件 0600 → fsync → rename），
 *    目录 0700，失败不留临时文件。
 */
object VaultCrypto {
    const val FORMAT = "zcode-vault"
    const val VERSION = 1
    const val KEY_BYTES = 32
    const val IV_BYTES = 12
    const val TAG_BYTES = 16
    const val TAG_BITS = TAG_BYTES * 8
    const val LOCKOUT_AAD = "zcode-vault/lockout/v1"

    /**
     * 新箱子的默认口令派生参数：PBKDF2-HMAC-SHA256。21 万次是安卓上常见的起点；
     * 目标开箱不超过 1 秒，真机实测后在这里调（参数写进箱子文件，旧箱子按文件里的参数开，不受影响）。
     */
    val DEFAULT_KDF = VaultKdf(alg = "pbkdf2-sha256", iterations = 210_000, dkLen = KEY_BYTES)

    private val random = SecureRandom()

    fun randomBytes(size: Int): ByteArray = ByteArray(size).also { random.nextBytes(it) }

    fun randomHex(bytes: Int): String = hex(randomBytes(bytes))

    fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }

    fun unhex(text: String): ByteArray {
        if (text.length % 2 != 0) throw VaultError("十六进制长度不对")
        return ByteArray(text.length / 2) { index ->
            text.substring(index * 2, index * 2 + 2).toInt(16).toByte()
        }
    }

    fun b64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    fun unb64(text: String): ByteArray = Base64.getDecoder().decode(text)

    fun slotAad(name: String): String = "zcode-vault/slot/$name/v$VERSION"

    fun dekAad(id: String): String = "zcode-vault/dek/$id/v$VERSION"

    fun itemAad(id: String): String = "zcode-vault/item/$id/v$VERSION"

    /** AES-256-GCM 加密，返回 { iv, ct, tag }（都是 base64）。默认随机 IV；测试向量可以传固定 IV。 */
    fun seal(key: ByteArray, plaintext: ByteArray, aad: String, iv: ByteArray = randomBytes(IV_BYTES)): VaultBox {
        require(iv.size == IV_BYTES) { "IV 要是 12 字节" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        val sealed = cipher.doFinal(plaintext)
        if (sealed.size < TAG_BYTES) throw VaultError("加密结果不完整")
        val ct = sealed.copyOfRange(0, sealed.size - TAG_BYTES)
        val tag = sealed.copyOfRange(sealed.size - TAG_BYTES, sealed.size)
        return VaultBox(b64(iv), b64(ct), b64(tag))
    }

    /** AES-256-GCM 解密；密钥不对、标签不对、AAD 不对、密文被改，统一抛 [VaultAuthError]。 */
    fun unseal(key: ByteArray, box: VaultBox, aad: String): ByteArray {
        try {
            val iv = unpack(box.iv)
            val ct = unpack(box.ct)
            val tag = unpack(box.tag)
            if (iv.size != IV_BYTES || tag.size != TAG_BYTES) throw VaultAuthError()
            val combined = ByteArray(ct.size + tag.size)
            System.arraycopy(ct, 0, combined, 0, ct.size)
            System.arraycopy(tag, 0, combined, ct.size, tag.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, iv))
            cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
            return cipher.doFinal(combined)
        } catch (error: VaultAuthError) {
            throw error
        } catch (_: Exception) {
            throw VaultAuthError()
        }
    }

    private fun unpack(text: String): ByteArray = try {
        Base64.getDecoder().decode(text)
    } catch (_: Exception) {
        throw VaultAuthError()
    }

    /** 口令类（密码 / 恢复码）→ KEK。算法和参数照槽位里记的来（scrypt 或 PBKDF2-HMAC-SHA256）。 */
    fun deriveKek(secret: String, salt: ByteArray, kdf: VaultKdf): ByteArray {
        return when (kdf.alg) {
            "pbkdf2-sha256" -> {
                if (kdf.iterations <= 0 || kdf.dkLen <= 0) throw VaultError("PBKDF2 参数不对")
                val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                val spec = PBEKeySpec(secret.toCharArray(), salt, kdf.iterations, kdf.dkLen * 8)
                factory.generateSecret(spec).encoded
            }
            "scrypt" -> {
                if (kdf.n <= 1 || (kdf.n and (kdf.n - 1)) != 0 || kdf.r <= 0 || kdf.p <= 0 || kdf.dkLen <= 0) {
                    throw VaultError("scrypt 参数不对")
                }
                scrypt(secret.toByteArray(Charsets.UTF_8), salt, kdf.n, kdf.r, kdf.p, kdf.dkLen)
            }
            else -> throw VaultError("不认识的派生算法 ${kdf.alg}")
        }
    }

    /** 由 VMK 派生出两把用途分开的钥匙：一把只用来包 DEK，一把只用来给整个文件算 HMAC。 */
    fun subkeys(vmk: ByteArray, fileSalt: ByteArray): Subkeys = Subkeys(
        wrapKey = hkdfSha256(vmk, fileSalt, "zcode-vault/wrap/v1", KEY_BYTES),
        macKey = hkdfSha256(vmk, fileSalt, "zcode-vault/mac/v1", KEY_BYTES),
    )

    data class Subkeys(val wrapKey: ByteArray, val macKey: ByteArray)

    /** 文件里参与 HMAC 的部分（有序、逐字节确定）。 */
    fun macInput(vault: VaultFile): String {
        val slots = vault.slots.keys.sorted().map { name ->
            val slot = vault.slots.getValue(name)
            listOf("slot", name, slot.kdf?.toCompactJson() ?: "", slot.box.iv, slot.box.ct, slot.box.tag).joinToString("|")
        }
        val items = vault.items.sortedBy { it.id }.map { item ->
            listOf(
                "item", item.id, item.createdAt.toString(), item.updatedAt.toString(),
                item.wrappedDek.iv, item.wrappedDek.ct, item.wrappedDek.tag,
                item.box.iv, item.box.ct, item.box.tag,
            ).joinToString("|")
        }
        // 注意：参考实现这里是 `b64(vault.fileSalt)`——fileSalt 本身已经是 base64 字符串，再按 UTF-8 编一次 base64
        // （vault-core.mjs 的 macInput）。必须照它逐字节来，测试向量才对得上。
        val saltField = b64(vault.fileSalt.toByteArray(Charsets.UTF_8))
        return (listOf(FORMAT, vault.version.toString(), vault.createdAt.toString(), saltField) + slots + items).joinToString("\n")
    }

    fun sign(vault: VaultFile, vmk: ByteArray): String {
        val keys = subkeys(vmk, unb64(vault.fileSalt))
        try {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(keys.macKey, "HmacSHA256"))
            return b64(mac.doFinal(macInput(vault).toByteArray(Charsets.UTF_8)))
        } finally {
            keys.macKey.fill(0)
            keys.wrapKey.fill(0)
        }
    }

    fun verifyMac(vault: VaultFile, vmk: ByteArray) {
        val expected = try {
            Base64.getDecoder().decode(vault.mac)
        } catch (_: Exception) {
            throw VaultAuthError()
        }
        val actual = try {
            Base64.getDecoder().decode(sign(vault, vmk))
        } catch (_: Exception) {
            throw VaultAuthError()
        }
        if (expected.size != actual.size || !MessageDigest.isEqual(expected, actual)) throw VaultAuthError()
    }

    private fun isPassphraseSlot(name: String): Boolean = name == "password" || name == "recovery"

    private fun wrapVmk(vault: VaultFile, vmk: ByteArray, name: String, kek: ByteArray): VaultFile {
        val box = seal(kek, vmk, slotAad(name))
        val slot = VaultSlot(box, if (isPassphraseSlot(name)) vault.kdf else null)
        val slots = LinkedHashMap(vault.slots)
        slots[name] = slot
        return vault.copy(slots = slots)
    }

    /** 新建一个密码箱。至少给一种开法（密码 / 设备钥匙）；密码和设备钥匙两把都要时两个都传。 */
    fun createVault(
        password: String? = null,
        deviceKey: VaultDeviceKey? = null,
        kdf: VaultKdf = DEFAULT_KDF,
        createdAt: Long = System.currentTimeMillis(),
    ): Pair<VaultFile, ByteArray> {
        if (password.isNullOrEmpty() && deviceKey == null) throw VaultError("至少要给一种开法")
        val fileSalt = randomBytes(32)
        val vmk = randomBytes(KEY_BYTES)
        var vault = VaultFile(
            format = FORMAT,
            version = VERSION,
            createdAt = createdAt,
            kdf = kdf,
            fileSalt = b64(fileSalt),
            slots = emptyMap(),
            items = emptyList(),
            mac = "",
        )
        if (!password.isNullOrEmpty()) vault = wrapVmk(vault, vmk, "password", deriveKek(password, fileSalt, kdf))
        if (deviceKey != null) {
            deviceKey.ensureForCreate()
            val box = deviceKey.wrap(vmk, slotAad("device"))
            vault = vault.copy(slots = LinkedHashMap(vault.slots).apply { put("device", VaultSlot(box, null)) })
        }
        vault = vault.copy(mac = sign(vault, vmk))
        return vault to vmk
    }

    fun unlockWithPassword(vault: VaultFile, password: String): ByteArray {
        val slot = vault.slots["password"] ?: throw VaultError("密码箱里没有密码这种开法")
        val kdf = slot.kdf ?: vault.kdf
        val kek = deriveKek(password, unb64(vault.fileSalt), kdf)
        val vmk = unseal(kek, slot.box, slotAad("password"))
        verifyMac(vault, vmk)
        return vmk
    }

    /** 设备密钥 / 指纹密钥的模拟版（测试向量用 32 字节固定钥匙）；真机走 [VaultKeys] 的 Keystore。 */
    fun unlockWithKey(vault: VaultFile, name: String, key: ByteArray): ByteArray {
        if (name != "device" && name != "biometric") throw VaultError("只有 device 和 biometric 两种钥匙槽")
        val slot = vault.slots[name] ?: throw VaultError("密码箱里没有「$name」这种开法")
        val vmk = unseal(key, slot.box, slotAad(name))
        verifyMac(vault, vmk)
        return vmk
    }

    fun payloadJson(payload: VaultItemPayload): String = buildString {
        append("{\"name\":").append(jsonString(payload.name))
        append(",\"kind\":").append(jsonString(payload.kind))
        append(",\"username\":").append(jsonString(payload.username))
        append(",\"url\":").append(jsonString(payload.url))
        append(",\"notes\":").append(jsonString(payload.notes))
        append(",\"level\":").append(jsonString(payload.level))
        append(",\"secret\":").append(jsonString(payload.secret))
        append("}")
    }

    private fun parsePayload(text: String): VaultItemPayload {
        val obj = try {
            Json.parseToJsonElement(text) as? JsonObject
        } catch (_: Exception) {
            null
        } ?: throw VaultCorruptError()
        fun str(key: String, default: String? = null): String =
            (obj[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: default ?: throw VaultCorruptError()
        return VaultItemPayload(
            name = str("name"),
            kind = str("kind", ""),
            username = str("username", ""),
            url = str("url", ""),
            notes = str("notes", ""),
            level = str("level", "normal"),
            secret = str("secret"),
        )
    }

    private fun decryptItem(vault: VaultFile, vmk: ByteArray, item: VaultItem): VaultItemPayload {
        val keys = subkeys(vmk, unb64(vault.fileSalt))
        try {
            val dek = unseal(keys.wrapKey, item.wrappedDek, dekAad(item.id))
            try {
                val plain = unseal(dek, item.box, itemAad(item.id))
                return parsePayload(plain.toString(Charsets.UTF_8))
            } finally {
                dek.fill(0)
            }
        } catch (error: VaultAuthError) {
            throw VaultAuthError()
        } finally {
            keys.wrapKey.fill(0)
            keys.macKey.fill(0)
        }
    }

    private fun encryptItem(vault: VaultFile, vmk: ByteArray, id: String, createdAt: Long, updatedAt: Long, payload: VaultItemPayload): VaultItem {
        val keys = subkeys(vmk, unb64(vault.fileSalt))
        val dek = randomBytes(KEY_BYTES)
        try {
            return VaultItem(
                id = id,
                createdAt = createdAt,
                updatedAt = updatedAt,
                wrappedDek = seal(keys.wrapKey, dek, dekAad(id)),
                box = seal(dek, payloadJson(payload).toByteArray(Charsets.UTF_8), itemAad(id)),
            )
        } finally {
            keys.wrapKey.fill(0)
            keys.macKey.fill(0)
            dek.fill(0)
        }
    }

    private fun metaOf(id: String, createdAt: Long, updatedAt: Long, payload: VaultItemPayload): VaultItemMeta = VaultItemMeta(
        id = id, createdAt = createdAt, updatedAt = updatedAt,
        name = payload.name, kind = payload.kind, username = payload.username,
        url = payload.url, notes = payload.notes, level = payload.level,
    )

    fun itemPayload(vault: VaultFile, vmk: ByteArray, id: String): VaultItemPayload {
        val item = vault.items.firstOrNull { it.id == id } ?: throw VaultError("没有这条")
        return decryptItem(vault, vmk, item)
    }

    /** 已解锁时列出条目（不含密码）。 */
    fun listItems(vault: VaultFile, vmk: ByteArray): List<VaultItemMeta> = vault.items.map { item ->
        val payload = decryptItem(vault, vmk, item)
        metaOf(item.id, item.createdAt, item.updatedAt, payload)
    }

    /** 读一条的密码（只在界面进程里用；模型侧没有这个接口）。 */
    fun revealItem(vault: VaultFile, vmk: ByteArray, id: String): String = itemPayload(vault, vmk, id).secret

    fun normalizeName(name: String?): String = (name ?: "").trim()

    fun nameKey(name: String?): String = normalizeName(name).lowercase()

    /**
     * 存一条。名字在密码箱里唯一（不分大小写）；[mode] = "create" 重名报错，"upsert" 覆盖同名（id 和 createdAt 不变）。
     * 返回新的 vault 与这条的元数据（不含密码）以及是否覆盖了同名的。
     */
    fun putItem(
        vault: VaultFile,
        vmk: ByteArray,
        input: VaultPutInput,
        mode: String = "create",
        now: Long = System.currentTimeMillis(),
    ): Pair<VaultFile, VaultPutResult> {
        val clean = normalizeName(input.name)
        if (clean.isEmpty()) throw VaultError("名字不能为空")
        if (input.secret.isEmpty()) throw VaultError("密码不能为空")
        if (input.level != "normal" && input.level != "high") throw VaultError("level 只能是 normal 或 high")
        val existing = listItems(vault, vmk).firstOrNull { nameKey(it.name) == nameKey(clean) }
        if (existing != null && mode != "upsert") throw VaultError("已经有一条叫「${existing.name}」")
        val payload = VaultItemPayload(
            name = clean, kind = input.kind, username = input.username, url = input.url,
            notes = input.notes, level = input.level, secret = input.secret,
        )
        val item = if (existing != null) {
            encryptItem(vault, vmk, existing.id, existing.createdAt, now, payload)
        } else {
            encryptItem(vault, vmk, randomHex(16), now, now, payload)
        }
        val items = if (existing != null) vault.items.map { if (it.id == existing.id) item else it } else vault.items + item
        val updated = vault.copy(items = items).let { it.copy(mac = sign(it, vmk)) }
        return updated to VaultPutResult(metaOf(item.id, item.createdAt, item.updatedAt, payload), overwrote = existing != null)
    }

    fun deleteItem(vault: VaultFile, vmk: ByteArray, id: String): VaultFile {
        if (vault.items.none { it.id == id }) throw VaultError("没有这条")
        val updated = vault.copy(items = vault.items.filter { it.id != id })
        return updated.copy(mac = sign(updated, vmk))
    }

    /** 按 id 改一条（保留 id 和 createdAt）；名字和别的条目重名（不分大小写）就报错。 */
    fun updateItem(
        vault: VaultFile,
        vmk: ByteArray,
        id: String,
        input: VaultPutInput,
        now: Long = System.currentTimeMillis(),
    ): Pair<VaultFile, VaultItemMeta> {
        val existing = vault.items.firstOrNull { it.id == id } ?: throw VaultError("没有这条")
        val clean = normalizeName(input.name)
        if (clean.isEmpty()) throw VaultError("名字不能为空")
        if (input.secret.isEmpty()) throw VaultError("密码不能为空")
        if (input.level != "normal" && input.level != "high") throw VaultError("level 只能是 normal 或 high")
        val duplicate = listItems(vault, vmk).firstOrNull { it.id != id && nameKey(it.name) == nameKey(clean) }
        if (duplicate != null) throw VaultError("已经有一条叫「${duplicate.name}」")
        val payload = VaultItemPayload(
            name = clean, kind = input.kind, username = input.username, url = input.url,
            notes = input.notes, level = input.level, secret = input.secret,
        )
        val item = encryptItem(vault, vmk, id, existing.createdAt, now, payload)
        val updated = vault.copy(items = vault.items.map { if (it.id == id) item else it })
        val signed = updated.copy(mac = sign(updated, vmk))
        return signed to metaOf(id, existing.createdAt, now, payload)
    }

    /** 改主密码：只重新包 VMK，条目一个字节不动。 */
    fun changePassword(vault: VaultFile, oldPassword: String, newPassword: String): VaultFile {
        val vmk = unlockWithPassword(vault, oldPassword)
        try {
            val kek = deriveKek(newPassword, unb64(vault.fileSalt), vault.kdf)
            val box = seal(kek, vmk, slotAad("password"))
            val slots = LinkedHashMap(vault.slots)
            slots["password"] = VaultSlot(box, vault.kdf.copy())
            val updated = vault.copy(slots = slots)
            return updated.copy(mac = sign(updated, vmk))
        } finally {
            vmk.fill(0)
        }
    }

    // ── 输错退避 ─────────────────────────────────────────────────────────────

    fun lockoutJson(lockout: VaultLockout): String =
        "{\"failures\":${lockout.failures},\"lockedUntil\":${lockout.lockedUntilMs}}"

    fun parseLockout(text: String): VaultLockout {
        val obj = try {
            Json.parseToJsonElement(text) as? JsonObject
        } catch (_: Exception) {
            null
        } ?: throw VaultCorruptError()
        val failures = (obj["failures"] as? JsonPrimitive)?.content?.toIntOrNull() ?: throw VaultCorruptError()
        val lockedUntil = (obj["lockedUntil"] as? JsonPrimitive)?.content?.toLongOrNull() ?: throw VaultCorruptError()
        return VaultLockout(failures.coerceAtLeast(0), lockedUntil.coerceAtLeast(0L))
    }

    fun sealLockout(deviceKey: VaultDeviceKey, lockout: VaultLockout): VaultBox =
        deviceKey.wrap(lockoutJson(lockout).toByteArray(Charsets.UTF_8), LOCKOUT_AAD)

    fun openLockout(vault: VaultFile, deviceKey: VaultDeviceKey): VaultLockout {
        val box = vault.lockout ?: return VaultLockout()
        val plain = try {
            deviceKey.unwrap(box, LOCKOUT_AAD)
        } catch (error: VaultDeviceKeyMissing) {
            throw error
        } catch (error: VaultDeviceKeyError) {
            throw error
        } catch (_: Exception) {
            throw VaultCorruptError()
        }
        return parseLockout(plain.toString(Charsets.UTF_8))
    }

    // ── 文件格式 ─────────────────────────────────────────────────────────────

    fun parseVault(text: String): VaultFile {
        val root = try {
            Json.parseToJsonElement(text) as? JsonObject
        } catch (_: Exception) {
            null
        } ?: throw VaultError("不是密码箱文件")
        fun obj(element: JsonElement?): JsonObject = element as? JsonObject ?: throw VaultError("密码箱文件缺字段")
        fun str(o: JsonObject, key: String): String =
            (o[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: throw VaultError("密码箱文件缺字段")
        fun long(o: JsonObject, key: String): Long =
            (o[key] as? JsonPrimitive)?.content?.toLongOrNull() ?: throw VaultError("密码箱文件缺字段")
        fun box(o: JsonObject): VaultBox = VaultBox(str(o, "iv"), str(o, "ct"), str(o, "tag"))
        fun kdf(o: JsonObject): VaultKdf {
            val alg = str(o, "alg")
            return when (alg) {
                "scrypt" -> VaultKdf(
                    alg = alg,
                    n = (o["n"] as? JsonPrimitive)?.content?.toIntOrNull() ?: throw VaultError("派生参数缺字段"),
                    r = (o["r"] as? JsonPrimitive)?.content?.toIntOrNull() ?: throw VaultError("派生参数缺字段"),
                    p = (o["p"] as? JsonPrimitive)?.content?.toIntOrNull() ?: throw VaultError("派生参数缺字段"),
                    dkLen = (o["dkLen"] as? JsonPrimitive)?.content?.toIntOrNull() ?: throw VaultError("派生参数缺字段"),
                )
                "pbkdf2-sha256" -> VaultKdf(
                    alg = alg,
                    iterations = (o["iterations"] as? JsonPrimitive)?.content?.toIntOrNull() ?: throw VaultError("派生参数缺字段"),
                    dkLen = (o["dkLen"] as? JsonPrimitive)?.content?.toIntOrNull() ?: throw VaultError("派生参数缺字段"),
                )
                else -> throw VaultError("不认识的派生算法 $alg")
            }
        }
        if (str(root, "format") != FORMAT) throw VaultError("不是密码箱文件")
        val version = (root["version"] as? JsonPrimitive)?.content?.toIntOrNull() ?: throw VaultError("密码箱文件缺字段")
        if (version != VERSION) throw VaultError("不认识的密码箱版本 $version")
        val createdAt = long(root, "createdAt")
        val kdfValue = kdf(obj(root["kdf"]))
        val fileSalt = str(root, "fileSalt")
        val slotsObject = root["slots"] as? JsonObject ?: throw VaultError("密码箱文件缺字段")
        val slots = LinkedHashMap<String, VaultSlot>()
        for ((name, element) in slotsObject) {
            val slotObject = obj(element)
            val slotKdf = slotObject["kdf"]?.let { kdf(obj(it)) }
            slots[name] = VaultSlot(box(slotObject), slotKdf)
        }
        val itemsArray = root["items"] as? JsonArray ?: throw VaultError("密码箱文件缺字段")
        val items = itemsArray.map { element ->
            val item = obj(element)
            VaultItem(
                id = str(item, "id"),
                createdAt = long(item, "createdAt"),
                updatedAt = long(item, "updatedAt"),
                wrappedDek = box(obj(item["wrappedDek"])),
                box = box(obj(item["box"])),
            )
        }
        val mac = str(root, "mac")
        val lockout = root["lockout"]?.takeIf { it !is JsonNull }?.let { box(obj(it)) }
        return VaultFile(
            format = FORMAT, version = version, createdAt = createdAt, kdf = kdfValue,
            fileSalt = fileSalt, slots = slots, items = items, mac = mac, lockout = lockout,
        )
    }

    fun serializeVault(vault: VaultFile): String {
        val sb = StringBuilder()
        sb.append("{\n")
        sb.append("  \"format\": ").append(jsonString(vault.format)).append(",\n")
        sb.append("  \"version\": ").append(vault.version).append(",\n")
        sb.append("  \"createdAt\": ").append(vault.createdAt).append(",\n")
        sb.append("  \"kdf\": ").append(prettyKdf(vault.kdf, "  ")).append(",\n")
        sb.append("  \"fileSalt\": ").append(jsonString(vault.fileSalt)).append(",\n")
        sb.append("  \"slots\": ")
        if (vault.slots.isEmpty()) {
            sb.append("{}")
        } else {
            sb.append("{\n")
            val entries = vault.slots.entries.toList()
            entries.forEachIndexed { index, (name, slot) ->
                sb.append("    ").append(jsonString(name)).append(": {\n")
                sb.append("      \"iv\": ").append(jsonString(slot.box.iv)).append(",\n")
                sb.append("      \"ct\": ").append(jsonString(slot.box.ct)).append(",\n")
                sb.append("      \"tag\": ").append(jsonString(slot.box.tag))
                if (slot.kdf != null) {
                    sb.append(",\n      \"kdf\": ").append(prettyKdf(slot.kdf, "      "))
                }
                sb.append("\n    }")
                if (index < entries.size - 1) sb.append(",")
                sb.append("\n")
            }
            sb.append("  }")
        }
        sb.append(",\n")
        sb.append("  \"items\": ")
        if (vault.items.isEmpty()) {
            sb.append("[]")
        } else {
            sb.append("[\n")
            vault.items.forEachIndexed { index, item ->
                sb.append("    {\n")
                sb.append("      \"id\": ").append(jsonString(item.id)).append(",\n")
                sb.append("      \"createdAt\": ").append(item.createdAt).append(",\n")
                sb.append("      \"updatedAt\": ").append(item.updatedAt).append(",\n")
                sb.append("      \"wrappedDek\": {\n")
                appendBoxBody(sb, item.wrappedDek, "        ")
                sb.append("      },\n")
                sb.append("      \"box\": {\n")
                appendBoxBody(sb, item.box, "        ")
                sb.append("      }\n")
                sb.append("    }")
                if (index < vault.items.size - 1) sb.append(",")
                sb.append("\n")
            }
            sb.append("  ]")
        }
        if (vault.lockout != null) {
            sb.append(",\n  \"lockout\": {\n")
            appendBoxBody(sb, vault.lockout, "    ")
            sb.append("  }")
        }
        sb.append(",\n  \"mac\": ").append(jsonString(vault.mac)).append("\n}\n")
        return sb.toString()
    }

    private fun appendBoxBody(sb: StringBuilder, box: VaultBox, indent: String) {
        sb.append(indent).append("\"iv\": ").append(jsonString(box.iv)).append(",\n")
        sb.append(indent).append("\"ct\": ").append(jsonString(box.ct)).append(",\n")
        sb.append(indent).append("\"tag\": ").append(jsonString(box.tag)).append("\n")
    }

    private fun prettyKdf(kdf: VaultKdf, indent: String): String {
        val inner = "$indent  "
        return when (kdf.alg) {
            "scrypt" -> buildString {
                append("{\n")
                append(inner).append("\"alg\": \"scrypt\",\n")
                append(inner).append("\"n\": ").append(kdf.n).append(",\n")
                append(inner).append("\"r\": ").append(kdf.r).append(",\n")
                append(inner).append("\"p\": ").append(kdf.p).append(",\n")
                append(inner).append("\"dkLen\": ").append(kdf.dkLen).append("\n")
                append(indent).append("}")
            }
            "pbkdf2-sha256" -> buildString {
                append("{\n")
                append(inner).append("\"alg\": \"pbkdf2-sha256\",\n")
                append(inner).append("\"iterations\": ").append(kdf.iterations).append(",\n")
                append(inner).append("\"dkLen\": ").append(kdf.dkLen).append("\n")
                append(indent).append("}")
            }
            else -> throw VaultError("不认识的派生算法 ${kdf.alg}")
        }
    }

    fun jsonString(text: String): String = buildString {
        append('"')
        for (ch in text) {
            when (ch) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                '\b' -> append("\\b")
                '\u000c' -> append("\\f")
                else -> if (ch.code < 0x20) append("\\u%04x".format(ch.code)) else append(ch)
            }
        }
        append('"')
    }

    // ── 内部算法（安卓没有现成的 scrypt / HKDF）────────────────────────────────

    /** HKDF-SHA256（RFC 5869）：extract + expand。 */
    internal fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: String, length: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(if (salt.isEmpty()) ByteArray(32) else salt, "HmacSHA256"))
        val prk = mac.doFinal(ikm)
        mac.init(SecretKeySpec(prk, "HmacSHA256"))
        val infoBytes = info.toByteArray(Charsets.UTF_8)
        val out = ByteArray(length)
        var previous = ByteArray(0)
        var position = 0
        var counter = 1
        while (position < length) {
            mac.reset()
            mac.update(previous)
            mac.update(infoBytes)
            mac.update(counter.toByte())
            previous = mac.doFinal()
            val take = minOf(previous.size, length - position)
            System.arraycopy(previous, 0, out, position, take)
            position += take
            counter++
        }
        return out
    }

    internal fun pbkdf2HmacSha256(password: ByteArray, salt: ByteArray, iterations: Int, dkLen: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(password, "HmacSHA256"))
        val hLen = 32
        val blocks = (dkLen + hLen - 1) / hLen
        val out = ByteArray(blocks * hLen)
        var offset = 0
        for (block in 1..blocks) {
            mac.reset()
            mac.update(salt)
            mac.update(byteArrayOf((block ushr 24).toByte(), (block ushr 16).toByte(), (block ushr 8).toByte(), block.toByte()))
            var u = mac.doFinal()
            var t = u.copyOf()
            for (iteration in 2..iterations) {
                mac.reset()
                u = mac.doFinal(u)
                for (i in t.indices) t[i] = (t[i].toInt() xor u[i].toInt()).toByte()
            }
            System.arraycopy(t, 0, out, offset, hLen)
            offset += hLen
        }
        return out.copyOf(dkLen)
    }

    /** scrypt（RFC 7914）纯 Kotlin 实现，只给读旧箱子 / 测试向量用；新箱子默认走 PBKDF2。 */
    internal fun scrypt(password: ByteArray, salt: ByteArray, n: Int, r: Int, p: Int, dkLen: Int): ByteArray {
        val blockSize = 128 * r
        val words = 32 * r
        val b = pbkdf2HmacSha256(password, salt, 1, p * blockSize)
        val x = IntArray(words)
        val y = IntArray(words)
        val v = IntArray(n * words)
        for (index in 0 until p) {
            val base = index * blockSize
            for (word in 0 until words) x[word] = leInt(b, base + word * 4)
            romix(x, y, v, n, r)
            for (word in 0 until words) putLeInt(b, base + word * 4, x[word])
        }
        return pbkdf2HmacSha256(password, b, 1, dkLen)
    }

    private fun romix(x: IntArray, y: IntArray, v: IntArray, n: Int, r: Int) {
        val words = 32 * r
        for (i in 0 until n) {
            System.arraycopy(x, 0, v, i * words, words)
            blockMix(x, y, r)
            System.arraycopy(y, 0, x, 0, words)
        }
        for (i in 0 until n) {
            val j = x[(2 * r - 1) * 16] and (n - 1)
            val offset = j * words
            for (k in 0 until words) x[k] = x[k] xor v[offset + k]
            blockMix(x, y, r)
            System.arraycopy(y, 0, x, 0, words)
        }
    }

    private fun blockMix(input: IntArray, output: IntArray, r: Int) {
        val x = IntArray(16)
        System.arraycopy(input, (2 * r - 1) * 16, x, 0, 16)
        for (i in 0 until 2 * r) {
            val offset = i * 16
            for (k in 0 until 16) x[k] = x[k] xor input[offset + k]
            salsa20_8(x)
            val target = if (i % 2 == 0) (i / 2) * 16 else (r + i / 2) * 16
            System.arraycopy(x, 0, output, target, 16)
        }
    }

    private fun salsa20_8(x: IntArray) {
        val orig = x.copyOf()
        for (round in 0 until 4) {
            x[4] = x[4] xor rotl(x[0] + x[12], 7)
            x[8] = x[8] xor rotl(x[4] + x[0], 9)
            x[12] = x[12] xor rotl(x[8] + x[4], 13)
            x[0] = x[0] xor rotl(x[12] + x[8], 18)
            x[9] = x[9] xor rotl(x[5] + x[1], 7)
            x[13] = x[13] xor rotl(x[9] + x[5], 9)
            x[1] = x[1] xor rotl(x[13] + x[9], 13)
            x[5] = x[5] xor rotl(x[1] + x[13], 18)
            x[14] = x[14] xor rotl(x[10] + x[6], 7)
            x[2] = x[2] xor rotl(x[14] + x[10], 9)
            x[6] = x[6] xor rotl(x[2] + x[14], 13)
            x[10] = x[10] xor rotl(x[6] + x[2], 18)
            x[3] = x[3] xor rotl(x[15] + x[11], 7)
            x[7] = x[7] xor rotl(x[3] + x[15], 9)
            x[11] = x[11] xor rotl(x[7] + x[3], 13)
            x[15] = x[15] xor rotl(x[11] + x[7], 18)

            x[1] = x[1] xor rotl(x[0] + x[3], 7)
            x[2] = x[2] xor rotl(x[1] + x[0], 9)
            x[3] = x[3] xor rotl(x[2] + x[1], 13)
            x[0] = x[0] xor rotl(x[3] + x[2], 18)
            x[6] = x[6] xor rotl(x[5] + x[4], 7)
            x[7] = x[7] xor rotl(x[6] + x[5], 9)
            x[4] = x[4] xor rotl(x[7] + x[6], 13)
            x[5] = x[5] xor rotl(x[4] + x[7], 18)
            x[11] = x[11] xor rotl(x[10] + x[9], 7)
            x[8] = x[8] xor rotl(x[11] + x[10], 9)
            x[9] = x[9] xor rotl(x[8] + x[11], 13)
            x[10] = x[10] xor rotl(x[9] + x[8], 18)
            x[12] = x[12] xor rotl(x[15] + x[14], 7)
            x[13] = x[13] xor rotl(x[12] + x[15], 9)
            x[14] = x[14] xor rotl(x[13] + x[12], 13)
            x[15] = x[15] xor rotl(x[14] + x[13], 18)
        }
        for (i in 0 until 16) x[i] = x[i] + orig[i]
    }

    private fun rotl(value: Int, bits: Int): Int = (value shl bits) or (value ushr (32 - bits))

    private fun leInt(bytes: ByteArray, offset: Int): Int =
        (bytes[offset].toInt() and 0xff) or
            ((bytes[offset + 1].toInt() and 0xff) shl 8) or
            ((bytes[offset + 2].toInt() and 0xff) shl 16) or
            ((bytes[offset + 3].toInt() and 0xff) shl 24)

    private fun putLeInt(bytes: ByteArray, offset: Int, value: Int) {
        bytes[offset] = value.toByte()
        bytes[offset + 1] = (value ushr 8).toByte()
        bytes[offset + 2] = (value ushr 16).toByte()
        bytes[offset + 3] = (value ushr 24).toByte()
    }
}

data class VaultBox(val iv: String, val ct: String, val tag: String)

data class VaultKdf(
    val alg: String,
    val n: Int = 0,
    val r: Int = 0,
    val p: Int = 0,
    val iterations: Int = 0,
    val dkLen: Int = 32,
) {
    fun toCompactJson(): String = when (alg) {
        "scrypt" -> "{\"alg\":\"scrypt\",\"n\":$n,\"r\":$r,\"p\":$p,\"dkLen\":$dkLen}"
        "pbkdf2-sha256" -> "{\"alg\":\"pbkdf2-sha256\",\"iterations\":$iterations,\"dkLen\":$dkLen}"
        else -> throw VaultError("不认识的派生算法 $alg")
    }
}

data class VaultSlot(val box: VaultBox, val kdf: VaultKdf? = null)

data class VaultItem(
    val id: String,
    val createdAt: Long,
    val updatedAt: Long,
    val wrappedDek: VaultBox,
    val box: VaultBox,
)

data class VaultFile(
    val format: String,
    val version: Int,
    val createdAt: Long,
    val kdf: VaultKdf,
    val fileSalt: String,
    val slots: Map<String, VaultSlot>,
    val items: List<VaultItem>,
    val mac: String,
    val lockout: VaultBox? = null,
)

data class VaultItemPayload(
    val name: String,
    val kind: String,
    val username: String,
    val url: String,
    val notes: String,
    val level: String,
    val secret: String,
)

data class VaultItemMeta(
    val id: String,
    val createdAt: Long,
    val updatedAt: Long,
    val name: String,
    val kind: String,
    val username: String,
    val url: String,
    val notes: String,
    val level: String,
)

data class VaultPutInput(
    val name: String,
    val secret: String,
    val kind: String = "password",
    val username: String = "",
    val url: String = "",
    val notes: String = "",
    val level: String = "normal",
)

data class VaultPutResult(val meta: VaultItemMeta, val overwrote: Boolean)

data class VaultLockout(val failures: Int = 0, val lockedUntilMs: Long = 0L)

/** 输错退避：连续错 5 次等 30 秒，接着 1 分钟、5 分钟、15 分钟，最长 1 小时。 */
object VaultLockoutPolicy {
    val WAITS_SECONDS = longArrayOf(30, 60, 300, 900, 3600)

    fun waitSecondsFor(failures: Int): Long = when {
        failures < 5 -> 0L
        else -> WAITS_SECONDS[(failures - 5).coerceAtMost(WAITS_SECONDS.size - 1)]
    }
}

data class VaultLockStatus(val failures: Int, val lockedUntilMs: Long, val retryAfterSeconds: Long)

open class VaultError(message: String) : Exception(message)

/** 密钥不对、密文被改、文件被改：统一报这一个，不告诉调用方到底是哪一种。 */
open class VaultAuthError : VaultError("密码箱打不开：密钥不对，或者文件被改过")

class VaultNotFound : VaultError("密码箱还没有开启")

class VaultWrongPin(val failures: Int) : VaultError("密码不对")

class VaultLockedOut(val retryAfterSeconds: Long, val failures: Int, val lockedUntilMs: Long) :
    VaultError("输错次数太多，请稍后再试")

class VaultCorruptError : VaultError("密码箱文件被改过或者坏了")

/** 会话已经锁定（[VaultStore.VaultSession.close] 之后）：专用类型，调用方不靠中文消息判断。 */
class VaultClosedError : VaultError("密码箱已经锁上了")

class VaultDeviceKeyMissing : VaultError("这台手机上的设备钥匙不见了")

class VaultDeviceKeyError : VaultError("设备钥匙对不上")

/** 设备钥匙（真机是 AndroidKeyStore 里的 AES-256-GCM 钥匙，测试用 32 字节固定钥匙）。 */
interface VaultDeviceKey {
    /** 只在建新箱子时调：先查后用，已存在就复用，绝不重新生成。 */
    fun ensureForCreate()

    fun wrap(plaintext: ByteArray, aad: String): VaultBox

    fun unwrap(box: VaultBox, aad: String): ByteArray
}

/**
 * 箱子文件的读写。文件固定为 `files/vault/vault.json`（目录 0700、文件 0600），只由界面进程读写。
 * 原子写：同目录临时文件（0600）→ 写入 → fsync → rename；失败时旧文件完好，临时文件清掉。
 */
class VaultStore(val file: File) {
    constructor(context: Context) : this(vaultFile(context))

    private val lock = Any()

    fun exists(): Boolean = synchronized(lock) { file.isFile }

    private fun <T> locked(block: () -> T): T = synchronized(lock) { block() }

    fun readVault(): VaultFile = locked {
        if (!file.isFile) throw VaultNotFound()
        val text = try {
            file.readText(Charsets.UTF_8)
        } catch (_: Exception) {
            throw VaultError("密码箱文件读不了")
        }
        VaultCrypto.parseVault(text)
    }

    fun writeVault(vault: VaultFile) = locked { writeVaultLocked(vault) }

    private fun writeVaultLocked(vault: VaultFile) {
        ensurePrivateDir(file.parentFile ?: throw VaultError("密码箱目录不存在"))
        atomicWrite(file, VaultCrypto.serializeVault(vault))
    }

    /** 建箱并直接带回已解锁的会话（只派生一次密码；输两遍 6 位数字密码由界面保证）。 */
    fun createAndOpen(pin: String, deviceKey: VaultDeviceKey, kdf: VaultKdf = VaultCrypto.DEFAULT_KDF, now: Long = System.currentTimeMillis()): VaultSession = locked {
        if (file.exists()) throw VaultError("密码箱已经开启了")
        requireSixDigits(pin)
        val (vault, vmk) = VaultCrypto.createVault(password = pin, deviceKey = deviceKey, kdf = kdf, createdAt = now)
        try {
            val withLockout = vault.copy(lockout = VaultCrypto.sealLockout(deviceKey, VaultLockout()))
            writeVaultLocked(withLockout)
            VaultSession(this, withLockout, vmk, deviceKey)
        } catch (error: Exception) {
            vmk.fill(0)
            throw error
        }
    }

    /** 建箱（只要文件建好就关掉会话）。 */
    fun create(pin: String, deviceKey: VaultDeviceKey, kdf: VaultKdf = VaultCrypto.DEFAULT_KDF, now: Long = System.currentTimeMillis()): VaultFile {
        val session = createAndOpen(pin, deviceKey, kdf, now)
        try {
            return session.vaultSnapshot()
        } finally {
            session.close()
        }
    }

    /** 读退避状态（同时核对设备钥匙在不在 / 对不对）；不改写文件。 */
    fun lockoutStatus(deviceKey: VaultDeviceKey, now: Long = System.currentTimeMillis()): VaultLockStatus = locked {
        val vault = readVault()
        verifyDeviceKey(vault, deviceKey)
        val lockout = VaultCrypto.openLockout(vault, deviceKey)
        remainingLockout(lockout, now)
    }

    fun unlockWithPin(pin: String, deviceKey: VaultDeviceKey, now: Long = System.currentTimeMillis()): VaultSession = locked {
        val vault = readVault()
        // 先把设备槽解出来：设备钥匙丢了 / 对不上时立刻报错，不重写箱子、也不消耗密码尝试次数。
        val deviceVmk = verifyDeviceKey(vault, deviceKey)
        val lockout = VaultCrypto.openLockout(vault, deviceKey)
        val status = remainingLockout(lockout, now)
        if (status.retryAfterSeconds > 0) {
            deviceVmk.fill(0)
            throw VaultLockedOut(status.retryAfterSeconds, status.failures, status.lockedUntilMs)
        }
        if (!PIN_PATTERN.matches(pin)) {
            deviceVmk.fill(0)
            recordFailure(vault, deviceKey, lockout, now)
        }
        val slot = vault.slots["password"] ?: run {
            deviceVmk.fill(0)
            throw VaultCorruptError()
        }
        val passwordVmk = try {
            val kek = VaultCrypto.deriveKek(pin, VaultCrypto.unb64(vault.fileSalt), slot.kdf ?: vault.kdf)
            VaultCrypto.unseal(kek, slot.box, VaultCrypto.slotAad("password"))
        } catch (error: VaultAuthError) {
            deviceVmk.fill(0)
            recordFailure(vault, deviceKey, lockout, now)
        } catch (error: VaultError) {
            deviceVmk.fill(0)
            throw error
        } catch (_: Exception) {
            deviceVmk.fill(0)
            recordFailure(vault, deviceKey, lockout, now)
        }
        try {
            if (!MessageDigest.isEqual(deviceVmk, passwordVmk)) throw VaultAuthError()
            try {
                VaultCrypto.verifyMac(vault, passwordVmk)
            } catch (_: VaultAuthError) {
                throw VaultCorruptError()
            }
            // 密码对了：把退避计数清零（只有之前错过才写盘；正常打开不改写文件）。
            if (lockout.failures != 0 || lockout.lockedUntilMs != 0L) {
                val cleared = vault.copy(lockout = VaultCrypto.sealLockout(deviceKey, VaultLockout()))
                writeVaultLocked(cleared)
                VaultSession(this, cleared, passwordVmk, deviceKey)
            } else {
                VaultSession(this, vault, passwordVmk, deviceKey)
            }
        } catch (error: Exception) {
            passwordVmk.fill(0)
            throw error
        } finally {
            deviceVmk.fill(0)
        }
    }

    private fun verifyDeviceKey(vault: VaultFile, deviceKey: VaultDeviceKey): ByteArray {
        val slot = vault.slots["device"] ?: throw VaultDeviceKeyMissing()
        return try {
            deviceKey.unwrap(slot.box, VaultCrypto.slotAad("device"))
        } catch (error: VaultDeviceKeyMissing) {
            throw error
        } catch (error: VaultDeviceKeyError) {
            throw error
        } catch (_: Exception) {
            throw VaultDeviceKeyError()
        }
    }

    private fun remainingLockout(lockout: VaultLockout, now: Long): VaultLockStatus {
        val remainingMs = lockout.lockedUntilMs - now
        val seconds = if (remainingMs > 0) ((remainingMs + 999) / 1000) else 0L
        return VaultLockStatus(
            failures = lockout.failures,
            lockedUntilMs = if (remainingMs > 0) lockout.lockedUntilMs else 0L,
            retryAfterSeconds = seconds,
        )
    }

    private fun recordFailure(vault: VaultFile, deviceKey: VaultDeviceKey, lockout: VaultLockout, now: Long): Nothing {
        val failures = (lockout.failures + 1).coerceAtMost(9_999)
        val wait = VaultLockoutPolicy.waitSecondsFor(failures)
        val lockedUntil = if (wait > 0) now + wait * 1000L else 0L
        val updated = vault.copy(lockout = VaultCrypto.sealLockout(deviceKey, VaultLockout(failures, lockedUntil)))
        writeVaultLocked(updated)
        if (wait > 0) throw VaultLockedOut(wait, failures, lockedUntil)
        throw VaultWrongPin(failures)
    }

    /** 解锁后的一次会话：VMK 只在内存里，[close] 时清零。每次操作都重新读盘并核对 HMAC，避免两个操作互相覆盖。 */
    class VaultSession internal constructor(
        private val store: VaultStore,
        initial: VaultFile,
        private val vmk: ByteArray,
        private val deviceKey: VaultDeviceKey,
    ) : Closeable {
        @Volatile
        private var vault: VaultFile = initial

        @Volatile
        private var closed = false

        private fun ensureOpen() {
            if (closed) throw VaultClosedError()
        }

        private fun reload(): VaultFile = store.locked {
            ensureOpen()
            val current = store.readVault()
            try {
                VaultCrypto.verifyMac(current, vmk)
            } catch (_: VaultAuthError) {
                throw VaultCorruptError()
            }
            vault = current
            current
        }

        fun list(): List<VaultItemMeta> = store.locked {
            VaultCrypto.listItems(reload(), vmk)
        }

        fun item(id: String): VaultItemPayload = store.locked {
            VaultCrypto.itemPayload(reload(), vmk, id)
        }

        fun reveal(id: String): String = store.locked {
            VaultCrypto.revealItem(reload(), vmk, id)
        }

        fun put(input: VaultPutInput, mode: String = "create", now: Long = System.currentTimeMillis()): VaultPutResult = store.locked {
            val current = reload()
            val (updated, result) = VaultCrypto.putItem(current, vmk, input, mode, now)
            store.writeVaultLocked(updated)
            vault = updated
            result
        }

        fun delete(id: String): VaultFile = store.locked {
            val current = reload()
            val updated = VaultCrypto.deleteItem(current, vmk, id)
            store.writeVaultLocked(updated)
            vault = updated
            updated
        }

        fun update(id: String, input: VaultPutInput, now: Long = System.currentTimeMillis()): VaultItemMeta = store.locked {
            val current = reload()
            val (updated, meta) = VaultCrypto.updateItem(current, vmk, id, input, now)
            store.writeVaultLocked(updated)
            vault = updated
            meta
        }

        fun vaultSnapshot(): VaultFile = store.locked { reload() }

        /**
         * 和读写共用同一把 store 锁：close 返回时要么排在正在进行的写入之后（那次写入已完整落盘），
         * 要么排在它前面（本次及之后的所有操作都在锁内先被 ensureOpen 拒绝，不写盘）。
         * closed=true 与 vmk.fill(0) 在同一临界区完成，重复 close 幂等。
         */
        override fun close() {
            store.locked {
                if (!closed) {
                    closed = true
                    vmk.fill(0)
                }
            }
        }

        @Suppress("unused")
        private val keepDeviceKey = deviceKey
    }

    companion object {
        const val DIR_NAME = "vault"
        const val FILE_NAME = "vault.json"
        val PIN_PATTERN = Regex("[0-9]{6}")

        fun vaultDir(context: Context): File = File(context.filesDir, DIR_NAME)

        fun vaultFile(context: Context): File = File(vaultDir(context), FILE_NAME)

        fun requireSixDigits(pin: String) {
            if (!PIN_PATTERN.matches(pin)) throw VaultError("密码要是 6 位数字")
        }

        /** 目录 0700；已存在也把权限收紧。 */
        internal fun ensurePrivateDir(dir: File) {
            if (!dir.exists()) {
                try {
                    Files.createDirectories(
                        dir.toPath(),
                        PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")),
                    )
                } catch (_: Exception) {
                    dir.mkdirs()
                }
            }
            runCatching { Files.setPosixFilePermissions(dir.toPath(), PosixFilePermissions.fromString("rwx------")) }
        }

        /** 原子写：同目录临时文件（0600）→ 写入 → fsync → rename。失败时旧文件完好、临时文件清掉。 */
        internal fun atomicWrite(target: File, text: String) {
            val dir = target.parentFile ?: throw VaultError("密码箱目录不存在")
            ensurePrivateDir(dir)
            val perms = PosixFilePermissions.fromString("rw-------")
            val tmp = try {
                Files.createTempFile(
                    dir.toPath(),
                    ".${target.name}.",
                    ".tmp",
                    PosixFilePermissions.asFileAttribute(perms),
                ).toFile()
            } catch (error: Exception) {
                throw VaultError("密码箱文件写不了：${error.javaClass.simpleName}")
            }
            try {
                runCatching { Files.setPosixFilePermissions(tmp.toPath(), perms) }
                try {
                    FileOutputStream(tmp).use { output ->
                        output.write(text.toByteArray(Charsets.UTF_8))
                        output.flush()
                        output.fd.sync()
                    }
                } catch (error: Exception) {
                    throw VaultError("密码箱文件写不了：${error.javaClass.simpleName}")
                }
                try {
                    Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
                } catch (_: AtomicMoveNotSupportedException) {
                    Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
                }
                runCatching { Files.setPosixFilePermissions(target.toPath(), perms) }
            } finally {
                if (tmp.exists()) tmp.delete()
            }
        }
    }
}
