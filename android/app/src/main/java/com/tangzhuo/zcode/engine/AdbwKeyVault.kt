package com.tangzhuo.zcode.engine

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Process
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import com.tangzhuo.zcode.ui.StringsSettings
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.security.KeyStore
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 无线调试本机私钥的保险箱（用户 2026-12-11 定：私钥用硬件密钥库加密后再存）。
 *
 * 加密用的是安卓密钥库（`AndroidKeyStore`）里的一把 AES-256 钥匙——在有安全芯片（TEE）的设备上它存在硬件里、取不出来。
 * 密钥库只有 Java 这一侧调得到，而要用私钥的是同一个进程里的 Node（引擎）。所以 [EngineService] 在启动 Node 之前
 * 先把 [Server] 起起来：一个本机套接字，Node 那一头是 `engine/adbwifi/keyvault.mjs`。
 *
 * 谁能用：**只有本进程**。每来一个连接先看对方的凭据（进程号），不是自己的一律不理、什么都不回。
 * 模型起的进程就算找到了这个套接字文件，连上来也拿不到东西。
 *
 * 这一层不落盘、不记日志里的内容：私钥明文只在 Node 的内存里和这里的 `doFinal` 里出现。
 */
object AdbwKeyVault {
    private const val TAG = "zcode-adbw"
    private const val ALIAS = "zcode_adbw_identity_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12
    private const val TAG_BITS = 128

    /** 密钥库里那把钥匙；第一次用的时候生成。 */
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(spec)
        return generator.generateKey()
    }

    /** 加密。输出 = IV（12 字节）+ 密文 + 认证标记（16 字节）。 */
    fun wrap(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        return cipher.iv + cipher.doFinal(plain)
    }

    /** 解密 [wrap] 的输出。密钥库里的钥匙变了（恢复出厂、换了设备）、或者内容被改过，都会抛异常。 */
    fun unwrap(sealed: ByteArray): ByteArray {
        require(sealed.size > IV_BYTES + TAG_BITS / 8) { "内容不完整" }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, sealed, 0, IV_BYTES))
        return cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
    }

    /**
     * 给 Node 用的那个本机套接字。[name] 用 App 私有目录下的一个路径当名字（只取它的唯一性，不占别的文件）。
     *
     * 安卓的 `LocalServerSocket` 把名字放在**抽象命名空间**里，不在磁盘上建文件（2026-12-11 模拟器上实测：给它一个路径，
     * 出来的套接字在 `/proc/net/unix` 里是 `@/data/user/0/…`，磁盘上没有东西）。所以进程被杀也不会留下残骸，
     * 别的进程连「有这么个通道」都看不到；看到了也过不了下面的进程号检查。
     */
    class Server(name: String) {
        private val server: LocalServerSocket
        private val closed = AtomicBoolean(false)

        init {
            server = LocalServerSocket(name)
            Thread({ serve() }, "zcode-adbw-keyvault").apply {
                isDaemon = true
                start()
            }
        }

        /** 交给 Node 的名字（环境变量 ZCODE_ADBW_KEYVAULT）。 */
        val name: String = name

        private fun serve() {
            while (!closed.get()) {
                val client = try {
                    server.accept()
                } catch (error: Exception) {
                    if (closed.get()) break
                    Log.w(TAG, "keyvault: accept failed: ${error.javaClass.simpleName}")
                    continue
                }
                try {
                    client.use { handle(it) }
                } catch (error: Exception) {
                    Log.w(TAG, "keyvault: request failed: ${error.javaClass.simpleName}")
                }
            }
        }

        private fun handle(client: LocalSocket) {
            // 只认本进程：来连的进程号必须就是自己。别的进程连上来什么都不回。
            val peer = runCatching { client.peerCredentials.pid }.getOrDefault(-1)
            if (peer != Process.myPid()) {
                Log.w(TAG, "keyvault: refused a connection from pid $peer")
                return
            }
            val line = BufferedReader(InputStreamReader(client.inputStream, Charsets.UTF_8)).readLine() ?: return
            if (line.length > MAX_REQUEST_CHARS) return
            val request = runCatching { JSONObject(line) }.getOrNull() ?: return
            val reply = try {
                val data = Base64.getDecoder().decode(request.getString("data"))
                val result = when (request.getString("op")) {
                    "wrap" -> wrap(data)
                    "unwrap" -> unwrap(data)
                    else -> throw IllegalArgumentException("unknown op")
                }
                JSONObject().put("ok", true).put("data", Base64.getEncoder().encodeToString(result))
            } catch (error: Exception) {
                // 不把异常的原文回给对方、也不记进日志：里面可能带着和私钥有关的细节。回给对方的那句会经引擎回到设置页
                // （adbw.vaultRefused 的 reason），所以是给用户看的：文案在 ui/StringsSettings，按 App 里选的界面语言取
                // （这个进程里的语言由 EngineService 启动时恢复，见那边的 onCreate）。
                Log.w(TAG, "keyvault: ${request.opt("op")} failed: ${error.javaClass.simpleName}")
                JSONObject().put("ok", false).put("error", StringsSettings.ADBW_VAULT_FAILED.replace("{error}", error.javaClass.simpleName))
            }
            val output = client.outputStream
            output.write((reply.toString() + "\n").toByteArray(Charsets.UTF_8))
            output.flush()
        }

        fun close() {
            if (!closed.compareAndSet(false, true)) return
            runCatching { server.close() }
        }
    }

    private const val MAX_REQUEST_CHARS = 256 * 1024
}
