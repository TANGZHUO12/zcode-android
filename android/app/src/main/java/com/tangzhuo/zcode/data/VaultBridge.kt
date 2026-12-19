package com.tangzhuo.zcode.data

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Process
import android.util.Log
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.concurrent.atomic.AtomicBoolean

/** 模型（引擎）请求界面弹输入窗的内容：只有操作和名字，绝不带密码。 */
data class VaultPromptRequest(val op: String, val name: String = "")

sealed interface VaultPinOutcome {
    data object Cancelled : VaultPinOutcome
    data class Entered(val pin: String) : VaultPinOutcome
}

/**
 * 给引擎用的密码箱桥（1.7.4，用户定）：跑在**界面进程**里，抽象命名空间套接字名 `zcode_vault`。
 * 只接受本 App 自己的 `:engine` 进程连进来（uid + pid 核对，核不上直接关）；一行一个 JSON，请求 → 响应 → 关。
 *
 * 规矩：
 *  - 每个请求都由界面自己弹输入窗（[prompt]），绝不接受「引擎说用户已批准」之类的说法（协议里也没有这个字段）；
 *  - 同一时刻只允许一个请求；两次请求之间至少隔 10 秒（防弹窗骚扰）；
 *  - 响应里永远不带密码、箱主密钥或任何解密材料：`list` 只有 entryId / name / kind / username；
 *  - 名字 1–64 字、密码 1–4096 字、类别 / 账号 / 网址 / 备注 ≤256 字、最多 500 条。
 *
 * 这个类里只有协议和校验（不依赖 Android 套接字），单测直接喂一行请求。【真正收连接的是 [VaultBridgeServer]】
 */
class VaultBridge(
    private val store: VaultStore,
    private val deviceKey: VaultDeviceKey,
    private val prompt: suspend (VaultPromptRequest) -> VaultPinOutcome,
    private val clock: () -> Long = System::currentTimeMillis,
    private val minIntervalMs: Long = MIN_INTERVAL_MS,
    private val maxEntries: Int = MAX_ENTRIES,
) {
    private val busy = AtomicBoolean(false)
    private val rateLock = Any()
    private var lastPromptAt: Long? = null

    suspend fun handleLine(line: String): String {
        return try {
            handle(line)
        } catch (_: Exception) {
            errorJson("", "internal", "密码箱桥内部错误")
        }
    }

    private suspend fun handle(line: String): String {
        if (line.length > MAX_REQUEST_CHARS) return errorJson("", "invalid", "请求太长了")
        val root = try {
            Json.parseToJsonElement(line) as? JsonObject
        } catch (_: Exception) {
            null
        } ?: return errorJson("", "invalid", "请求不是 JSON 对象")

        val rawId = stringField(root, "id")
        val id = rawId?.takeIf { ID_PATTERN.matches(it) } ?: return errorJson("", "invalid", "id 要是 32 位十六进制")
        val op = stringField(root, "op")
        if (op != "save" && op != "list" && op != "delete") return errorJson(id, "invalid", "不认识的操作")

        var cleanName = ""
        var secret = ""
        var kind = "password"
        var username = ""
        var url = ""
        var notes = ""

        if (op == "save" || op == "delete") {
            if (!root.containsKey("name")) return errorJson(id, "invalid", "缺少 name")
            val rawName = stringField(root, "name") ?: return errorJson(id, "invalid", "name 不是字符串")
            cleanName = VaultCrypto.normalizeName(rawName)
            if (cleanName.length !in 1..MAX_NAME_CHARS) return errorJson(id, "invalid", "名字要 1–$MAX_NAME_CHARS 个字")
        }
        if (op == "save") {
            if (!root.containsKey("secret")) return errorJson(id, "invalid", "缺少 secret")
            secret = stringField(root, "secret") ?: return errorJson(id, "invalid", "secret 不是字符串")
            if (secret.isEmpty()) return errorJson(id, "invalid", "密码不能为空")
            if (secret.length > MAX_SECRET_CHARS) return errorJson(id, "invalid", "密码太长了（最多 $MAX_SECRET_CHARS 个字）")
            val optional = listOf(
                "kind" to "类别",
                "username" to "账号",
                "url" to "网址",
                "notes" to "备注",
            )
            val values = HashMap<String, String>()
            for ((key, label) in optional) {
                if (!root.containsKey(key) || root[key] == null || root[key] is JsonNull) {
                    values[key] = ""
                    continue
                }
                if (root[key] == null || (root[key] as? JsonPrimitive)?.isString != true) {
                    return errorJson(id, "invalid", "$label 不是字符串")
                }
                val value = (root[key] as JsonPrimitive).content
                if (value.length > MAX_FIELD_CHARS) return errorJson(id, "invalid", "$label 太长了（最多 $MAX_FIELD_CHARS 个字）")
                values[key] = value
            }
            kind = values.getValue("kind").ifBlank { "password" }
            username = values.getValue("username")
            url = values.getValue("url")
            notes = values.getValue("notes")
        }

        if (!store.exists()) return errorJson(id, "not_enabled", "密码箱还没有开启")
        val status = try {
            store.lockoutStatus(deviceKey, clock())
        } catch (_: VaultNotFound) {
            return errorJson(id, "not_enabled", "密码箱还没有开启")
        } catch (_: VaultDeviceKeyMissing) {
            return errorJson(id, "internal", "这台手机上的设备钥匙不见了，密码箱打不开")
        } catch (_: VaultDeviceKeyError) {
            return errorJson(id, "internal", "设备钥匙对不上，密码箱打不开")
        } catch (_: VaultError) {
            return errorJson(id, "internal", "密码箱文件打不开")
        } catch (_: Exception) {
            return errorJson(id, "internal", "密码箱操作失败")
        }
        if (status.retryAfterSeconds > 0) {
            return errorJson(id, "locked_out", lockedOutMessage(status.retryAfterSeconds), retryAfterSeconds = status.retryAfterSeconds)
        }

        if (!busy.compareAndSet(false, true)) return errorJson(id, "rate_limited", "已经有一个请求在等您输入密码箱密码，请稍后")
        try {
            val now = clock()
            val allowed = synchronized(rateLock) {
                val last = lastPromptAt
                if (last != null && now >= last && now - last < minIntervalMs) {
                    false
                } else {
                    lastPromptAt = now
                    true
                }
            }
            if (!allowed) return errorJson(id, "rate_limited", "请求太频繁了，请稍后再试")

            val outcome = try {
                prompt(VaultPromptRequest(op = op, name = cleanName))
            } catch (_: Exception) {
                return errorJson(id, "internal", "输入窗没能打开")
            }
            if (outcome !is VaultPinOutcome.Entered) return errorJson(id, "user_cancelled", "用户取消了")

            val session = try {
                store.unlockWithPin(outcome.pin, deviceKey, clock())
            } catch (error: VaultLockedOut) {
                return errorJson(id, "locked_out", lockedOutMessage(error.retryAfterSeconds), retryAfterSeconds = error.retryAfterSeconds)
            } catch (_: VaultWrongPin) {
                return errorJson(id, "wrong_pin", "密码不对")
            } catch (_: VaultDeviceKeyMissing) {
                return errorJson(id, "internal", "这台手机上的设备钥匙不见了，密码箱打不开")
            } catch (_: VaultDeviceKeyError) {
                return errorJson(id, "internal", "设备钥匙对不上，密码箱打不开")
            } catch (_: VaultCorruptError) {
                return errorJson(id, "internal", "密码箱文件打不开：可能被改过或坏了")
            } catch (_: VaultNotFound) {
                return errorJson(id, "not_enabled", "密码箱还没有开启")
            } catch (_: VaultError) {
                return errorJson(id, "internal", "密码箱打不开")
            } catch (_: Exception) {
                return errorJson(id, "internal", "密码箱操作失败")
            }

            val reply = try {
                val result = when (op) {
                    "list" -> {
                        val entries = session.list().map { meta ->
                            buildJsonObject {
                                put("entryId", meta.id)
                                put("name", meta.name)
                                put("kind", meta.kind)
                                put("username", meta.username)
                            }
                        }
                        buildJsonObject { put("entries", JsonArray(entries)) }
                    }
                    "save" -> {
                        val metas = session.list()
                        val existing = metas.any { VaultCrypto.nameKey(it.name) == VaultCrypto.nameKey(cleanName) }
                        if (!existing && metas.size >= maxEntries) {
                            return errorJson(id, "invalid", "密码箱最多存 $maxEntries 条，已经满了")
                        }
                        val saved = try {
                            session.put(
                                VaultPutInput(
                                    name = cleanName,
                                    secret = secret,
                                    kind = kind,
                                    username = username,
                                    url = url,
                                    notes = notes,
                                ),
                                mode = "upsert",
                                now = clock(),
                            )
                        } catch (_: VaultError) {
                            return errorJson(id, "invalid", "条目存不进去")
                        } catch (_: Exception) {
                            return errorJson(id, "internal", "保存失败")
                        }
                        buildJsonObject {
                            put("entryId", saved.meta.id)
                            put("name", saved.meta.name)
                            put("overwrote", saved.overwrote)
                        }
                    }
                    "delete" -> {
                        val target = session.list().firstOrNull { VaultCrypto.nameKey(it.name) == VaultCrypto.nameKey(cleanName) }
                            ?: return errorJson(id, "invalid", "没有这条")
                        try {
                            session.delete(target.id)
                        } catch (_: Exception) {
                            return errorJson(id, "internal", "删除失败")
                        }
                        buildJsonObject { put("deleted", true) }
                    }
                    else -> return errorJson(id, "invalid", "不认识的操作")
                }
                buildJsonObject {
                    put("id", id)
                    put("ok", true)
                    put("result", result)
                }.toString()
            } catch (_: VaultError) {
                errorJson(id, "internal", "密码箱操作失败")
            } catch (_: Exception) {
                errorJson(id, "internal", "密码箱操作失败")
            } finally {
                session.close()
            }
            return reply
        } finally {
            busy.set(false)
        }
    }

    private fun errorJson(id: String, error: String, message: String, retryAfterSeconds: Long? = null): String = buildJsonObject {
        put("id", id)
        put("ok", false)
        put("error", error)
        put("message", message)
        if (error == "locked_out" && retryAfterSeconds != null) put("retryAfterSeconds", retryAfterSeconds)
    }.toString()

    private fun stringField(obj: JsonObject, key: String): String? =
        (obj[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun lockedOutMessage(seconds: Long): String = "输错次数太多，请 $seconds 秒后再试"

    companion object {
        const val SOCKET_NAME = "zcode_vault"
        const val MAX_NAME_CHARS = 64
        const val MAX_SECRET_CHARS = 4096
        const val MAX_FIELD_CHARS = 256
        const val MAX_ENTRIES = 500
        const val MIN_INTERVAL_MS = 10_000L
        const val MAX_REQUEST_CHARS = 64 * 1024
        val ID_PATTERN = Regex("[0-9a-fA-F]{32}")
    }
}

/**
 * 真正的本机套接字服务（界面进程里起）。名字是抽象命名空间里的 `zcode_vault`（磁盘上不建文件），
 * 安卓的 LocalServerSocket 就是这么建的；Node 那一头连 `\0zcode_vault`。
 *
 * 每个连接先核凭据：uid 必须是本 App、pid 必须是本 App 的 `:engine` 进程（读 /proc/<pid>/cmdline 核对），
 * 核不上什么都不回直接关。请求内容和密码都不记日志。
 */
class VaultBridgeServer(
    private val bridge: VaultBridge,
    private val engineProcessName: String,
    private val appUid: Int = Process.myUid(),
    private val ownPid: Int = Process.myPid(),
) {
    private val closed = AtomicBoolean(false)
    private var server: LocalServerSocket? = null

    fun start(): Boolean {
        return try {
            val listening = LocalServerSocket(VaultBridge.SOCKET_NAME)
            server = listening
            Thread({ serve(listening) }, "zcode-vault-bridge").apply {
                isDaemon = true
                start()
            }
            true
        } catch (error: Exception) {
            Log.w(TAG, "vault bridge unavailable: ${error.javaClass.simpleName}")
            false
        }
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        runCatching { server?.close() }
        server = null
    }

    private fun serve(listening: LocalServerSocket) {
        while (!closed.get()) {
            val client = try {
                listening.accept()
            } catch (error: Exception) {
                if (closed.get()) break
                Log.w(TAG, "vault bridge accept failed: ${error.javaClass.simpleName}")
                continue
            }
            Thread({ handle(client) }, "zcode-vault-conn").apply {
                isDaemon = true
                start()
            }
        }
    }

    private fun handle(client: LocalSocket) {
        try {
            client.use { socket ->
                if (!isEngineCaller(socket)) {
                    Log.w(TAG, "vault bridge refused a connection")
                    return
                }
                val line = try {
                    BufferedReader(InputStreamReader(socket.inputStream, Charsets.UTF_8)).readLine()
                } catch (_: Exception) {
                    null
                } ?: return
                if (line.length > VaultBridge.MAX_REQUEST_CHARS) return
                val reply = runBlocking { bridge.handleLine(line) }
                try {
                    socket.outputStream.write((reply + "\n").toByteArray(Charsets.UTF_8))
                    socket.outputStream.flush()
                } catch (_: Exception) {
                    // 对端已经关了：没什么可做的
                }
            }
        } catch (error: Exception) {
            Log.w(TAG, "vault bridge request failed: ${error.javaClass.simpleName}")
        }
    }

    private fun isEngineCaller(socket: LocalSocket): Boolean {
        val credentials = runCatching { socket.peerCredentials }.getOrNull() ?: return false
        val uid = runCatching { credentials.uid }.getOrDefault(-1)
        val pid = runCatching { credentials.pid }.getOrDefault(-1)
        if (uid != appUid) return false
        if (pid <= 0 || pid == ownPid) return false
        return engineProcessMatches(readProcessName(pid), engineProcessName)
    }

    private fun readProcessName(pid: Int): String? = runCatching {
        java.io.File("/proc/$pid/cmdline").readBytes().toString(Charsets.UTF_8).substringBefore('\u0000').trim()
    }.getOrNull()

    companion object {
        private const val TAG = "zcode-vault"

        internal fun engineProcessMatches(actual: String?, expected: String): Boolean {
            if (actual.isNullOrEmpty() || expected.isEmpty()) return false
            return actual == expected
        }
    }
}
