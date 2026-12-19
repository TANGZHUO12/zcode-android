package com.tangzhuo.zcode.data

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 设备钥匙：AndroidKeyStore 里的一把 AES-256-GCM 钥匙（硬件支持时存在 TEE 里，取不出来）。
 * 和 [AdbwKeyVault] 的用法一致：AES/GCM/NoPadding，128 位认证标记，IV 由 Cipher 随机生成。
 * 区别是这里把 Cipher 的结果拆成三个 base64 字段 `{ iv, ct, tag }` 存进箱子的设备槽（和参考实现一致）。
 *
 * App 更新的规矩（用户 2026-12-19 定）：别名 [ALIAS] **先查后用，已存在就复用，绝不重新生成**；
 * 只有建新箱子（[ensureForCreate]）时才允许在没有钥匙时生成一把。箱子已存在而钥匙不见了，
 * 由 [VaultStore] 直接报错，不重写箱子。
 */
object VaultKeys : VaultDeviceKey {
    const val ALIAS = "zcode_vault_device_v1"

    private const val KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TAG_BITS = 128

    private fun existingKey(): SecretKey? {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        if (!store.containsAlias(ALIAS)) return null
        return (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
    }

    private fun hasAlias(): Boolean = try {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        store.containsAlias(ALIAS)
    } catch (_: Exception) {
        false
    }

    /** 先查后用：已经在就返回它；没有才生成。生成路径只给建新箱子用。 */
    override fun ensureForCreate() {
        synchronized(this) {
            if (existingKey() != null) return
            // 别名在但取不出 AES 钥匙：绝不重新生成覆盖它，直接报错。
            if (hasAlias()) throw VaultDeviceKeyError()
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
            generator.init(spec)
            generator.generateKey()
        }
    }

    fun hasKey(): Boolean = runCatching { existingKey() != null }.getOrDefault(false)

    override fun wrap(plaintext: ByteArray, aad: String): VaultBox {
        val key = existingKey() ?: throw VaultDeviceKeyMissing()
        try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
            val iv = cipher.iv
            val sealed = cipher.doFinal(plaintext)
            if (sealed.size < TAG_BITS / 8) throw VaultDeviceKeyError()
            val ct = sealed.copyOfRange(0, sealed.size - TAG_BITS / 8)
            val tag = sealed.copyOfRange(sealed.size - TAG_BITS / 8, sealed.size)
            return VaultBox(
                iv = Base64.getEncoder().encodeToString(iv),
                ct = Base64.getEncoder().encodeToString(ct),
                tag = Base64.getEncoder().encodeToString(tag),
            )
        } catch (error: VaultError) {
            throw error
        } catch (_: Exception) {
            throw VaultDeviceKeyError()
        }
    }

    override fun unwrap(box: VaultBox, aad: String): ByteArray {
        val key = existingKey() ?: throw VaultDeviceKeyMissing()
        try {
            val iv = Base64.getDecoder().decode(box.iv)
            val ct = Base64.getDecoder().decode(box.ct)
            val tag = Base64.getDecoder().decode(box.tag)
            if (iv.size != VaultCrypto.IV_BYTES || tag.size != TAG_BITS / 8) throw VaultDeviceKeyError()
            val combined = ByteArray(ct.size + tag.size)
            System.arraycopy(ct, 0, combined, 0, ct.size)
            System.arraycopy(tag, 0, combined, ct.size, tag.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
            cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
            return cipher.doFinal(combined)
        } catch (error: VaultError) {
            throw error
        } catch (_: Exception) {
            throw VaultDeviceKeyError()
        }
    }
}

/**
 * 测试向量 / 单元测试用的固定 32 字节设备钥匙：和原型里的 `deviceKey` 一样是普通 AES-256-GCM 钥匙。
 * 真机不走这个类。
 */
class RawVaultDeviceKey(private val key: ByteArray) : VaultDeviceKey {
    override fun ensureForCreate() = Unit

    override fun wrap(plaintext: ByteArray, aad: String): VaultBox = VaultCrypto.seal(key, plaintext, aad)

    override fun unwrap(box: VaultBox, aad: String): ByteArray = VaultCrypto.unseal(key, box, aad)
}
