package com.tangzhuo.zcode.data

import android.content.Context
import android.content.SharedPreferences
import kotlinx.serialization.json.JsonObject

/**
 * 「设置 → NAS 辅助」在这台手机上存的东西（1.5.8，用户 2026-12-08 定：这一版只做局域网）。
 *
 * 连着的那台 NAS：地址、钥匙、配合方式、总开关。钥匙是配对时 NAS 交出来的，和 MCP 配置里那个请求头是同一把；
 * 配对成功后这里存一份，设置页用它体检、改设置、修、清空，不用每次回去翻 MCP 配置。
 * 配对本身写进 MCP 服务器（用户级，名字 nas）——模型能看到 NAS 的工具靠的就是那一条。
 */
class NasPrefs(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences("zcode-nas", Context.MODE_PRIVATE)

    /** 工具站的地址（像 http://192.168.1.5:8787，不带 /mcp）。 */
    var base: String
        get() = prefs.getString(KEY_BASE, "").orEmpty()
        set(value) = prefs.edit().putString(KEY_BASE, value.trimEnd('/')).apply()

    var token: String
        get() = prefs.getString(KEY_TOKEN, "").orEmpty()
        set(value) = prefs.edit().putString(KEY_TOKEN, value).apply()

    /** 配对时 NAS 上机器的名字（体检、状态里显示用）；拿不到就是空串。 */
    var name: String
        get() = prefs.getString(KEY_NAME, "").orEmpty()
        set(value) = prefs.edit().putString(KEY_NAME, value).apply()

    /** 配合方式：necessary（必要配合，默认）/ strong（强配合）。 */
    var mode: String
        get() = prefs.getString(KEY_MODE, MODE_NECESSARY)?.takeIf { it == MODE_STRONG || it == MODE_NECESSARY } ?: MODE_NECESSARY
        set(value) = prefs.edit().putString(KEY_MODE, value).apply()

    /** 总开关（默认关）。关着的时候 MCP 那条 nas 也是停用的。 */
    var enabled: Boolean
        get() = prefs.getBoolean(KEY_ENABLED, false)
        set(value) = prefs.edit().putBoolean(KEY_ENABLED, value).apply()

    /** 配过对了（有地址和钥匙）。 */
    val paired: Boolean get() = base.isNotEmpty() && token.isNotEmpty()

    /** 上次下载 NAS 工具站压缩包的时刻（毫秒）；0 = 没下载过。20 分钟内只能下一次。 */
    var lastDownloadAt: Long
        get() = prefs.getLong(KEY_LAST_DOWNLOAD, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_DOWNLOAD, value).apply()

    /** 同一 UI 进程内观察 MCP 页回写；不新增存储，也不改跨进程缓存语义。 */
    fun observeChanges(onChange: () -> Unit): () -> Unit {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> onChange() }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        return { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }

    /** 忘记这台 NAS：地址、钥匙、名称都清掉，开关关掉。 */
    fun forget() {
        prefs.edit().remove(KEY_BASE).remove(KEY_TOKEN).remove(KEY_NAME).putBoolean(KEY_ENABLED, false).apply()
    }

    /** 引擎启动对账用：只读当前配对和开关；期望配置含钥匙，只能写进秘密目录的一次性交接文件。 */
    fun startupState(): JsonObject {
        val hasPairing = paired
        return jsonObj(
            "active" to (hasPairing && enabled),
            "paired" to hasPairing,
            "expectedMcp" to if (hasPairing) mcpConfig(base, token, mode) else null,
        )
    }

    companion object {
        const val MODE_NECESSARY = "necessary"
        const val MODE_STRONG = "strong"
        /** MCP 服务器的名字（模型看到的工具是 mcp__nas__…）。 */
        const val MCP_NAME = "nas"

        /** 唯一的 App NAS MCP 配置形状；配对、运行时重开和启动对账都以它核对所有权。 */
        fun mcpConfig(base: String, token: String, mode: String): JsonObject = jsonObj(
            "type" to "http",
            "url" to "${base.trimEnd('/')}/mcp",
            "headers" to jsonObj(
                "Authorization" to "Bearer $token",
                "X-Nas-Mode" to if (mode == MODE_STRONG) "strong" else null,
            ),
            "timeoutMs" to 90_000,
        )
        private const val KEY_BASE = "base"
        private const val KEY_TOKEN = "token"
        private const val KEY_NAME = "name"
        private const val KEY_MODE = "mode"
        private const val KEY_ENABLED = "enabled"
        private const val KEY_LAST_DOWNLOAD = "last_download_at"
    }
}
